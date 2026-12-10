import type { BrowserContext, Page } from 'playwright';
import type { Listing } from '../core/types.js';
import type { FbGroup } from '../config/facebook.js';
import { gotoResilient, autoScroll } from './page-utils.js';
import { settleFacebookContent } from './fb-load.js';
import { BrowserClosedError, isBrowserClosed } from './fb-session.js';
import { fbItemId, parsePrice, smartTitle, cleanText, stripFbChrome, looksLikeListing, isSaleOffer, isShortTerm, parseFbDate, storiesFromFbData, mainFbGroup, type FbStory } from './fb-parse.js';
import { FB_MAX_POST_AGE_DAYS } from '../config/facebook.js';

interface RawPost {
  href: string | null;
  text: string;
  img: string | null;
  /** Testo della data del post (`aria-labelledby`: «3 ore fa»), dove c'è. Solo i post. */
  date?: string | null;
}

/**
 * Estrae post e commenti visibili dal feed del gruppo.
 *
 * Visto dal vivo il 02/12: i post del feed stanno in un contenitore con `[aria-posinset]` e NON
 * hanno `role="article"`, che resta solo sui commenti. Il vecchio estrattore leggeva quindi solo
 * commenti (46 elementi su 47 in archivio). Ora:
 * - post: testo da `[data-ad-rendering-role="story_message"]`, autore da `profile_name`, id dal
 *   link della data (`/groups/<g>/posts/<id>/`) o dalle foto (`set=pcb.<id>`). Dal 03/12 i post
 *   vengono soprattutto dai dati della pagina (`storiesFromFbData`): il DOM ne lascia ~40 per
 *   gruppo senza id e tronca il testo; qui resta come riserva;
 * - commenti: come prima, perché alcuni commenti SONO offerte; il link porta `comment_id`.
 */
async function extractPosts(page: Page): Promise<RawPost[]> {
  return page.evaluate(() => {
    const out: { href: string | null; text: string; img: string | null; date?: string | null }[] = [];
    const feed = document.querySelector('div[role="feed"]');
    if (!feed) return out;
    const groupId = location.pathname.match(/\/groups\/([^/]+)/)?.[1] ?? null;
    for (const item of Array.from(feed.children)) {
      // Niente funzioni con nome qui dentro: con tsx diventano `__name(...)`, che nella pagina non
      // esiste. Un elemento è «dentro un commento» se ha un `role=article` sopra (i post non ce l'hanno).
      const comments = Array.from(item.querySelectorAll('div[role="article"]'));
      const story = Array.from(item.querySelectorAll('[data-ad-rendering-role="story_message"]')).find((el) => !el.closest('div[role="article"]'));
      if (story && item.querySelector('[aria-posinset]')) {
        let href: string | null = null;
        for (const an of Array.from(item.querySelectorAll('a[href]')) as HTMLAnchorElement[]) {
          if (an.closest('div[role="article"]')) continue;
          const h = an.getAttribute('href') || '';
          if (/\/groups\/[^/]+\/(?:posts|permalink)\/\d+/.test(h) && !/comment_id=/.test(h)) {
            href = an.href;
            break;
          }
          const pcb = h.match(/[?&]set=pcb\.(\d+)/)?.[1];
          if (pcb && groupId && !href) href = `https://www.facebook.com/groups/${groupId}/posts/${pcb}/`;
        }
        const author = Array.from(item.querySelectorAll('[data-ad-rendering-role="profile_name"]')).find((el) => !el.closest('div[role="article"]'));
        const name = (author as HTMLElement | undefined)?.innerText?.trim().split('\n')[0] ?? '';
        const text = (story as HTMLElement).innerText?.trim() ?? '';
        const img = (Array.from(item.querySelectorAll('img[src*="scontent"]')) as HTMLImageElement[]).find((i) => !i.closest('div[role="article"]'))?.src ?? null;
        // La data: il link dell'orario ha `aria-labelledby` verso un testo come «3 ore fa» (visto il
        // 03/12), già nella pagina senza passarci sopra. Il primo link del post che ne ha uno con cifre.
        // Serve solo ai post che i dati della pagina non hanno.
        let date: string | null = null;
        for (const an of Array.from(item.querySelectorAll('a[aria-labelledby]'))) {
          if (an.closest('div[role="article"]')) continue;
          const label = document.getElementById(an.getAttribute('aria-labelledby') || '')?.textContent?.trim() ?? '';
          if (label && label.length < 60 && (/\d/.test(label) || /^(ieri|yesterday)\b/i.test(label))) {
            date = label;
            break;
          }
        }
        if (text) out.push({ href, text: name ? `${name} · post\n${text}` : text, img, date });
      }
      for (const a of comments) {
        const text = (a as HTMLElement).innerText?.trim() ?? '';
        if (!text) continue;
        let href: string | null = null;
        for (const an of Array.from(a.querySelectorAll('a[href]')) as HTMLAnchorElement[]) {
          const h = an.getAttribute('href') || '';
          if (/\/(posts|permalink)\/\d+/.test(h) || /multi_permalinks=\d+/.test(h) || /story_fbid=\d+/.test(h)) {
            href = an.href;
            break;
          }
        }
        out.push({ href, text, img: (a.querySelector('img[src*="scontent"]') as HTMLImageElement | null)?.src ?? null });
      }
    }
    return out;
  });
}

/** Prime parole di un testo, per riconoscere lo stesso post letto dal DOM e dai dati. */
const textKey = (t: string) => stripFbChrome(t).replace(/^[^\n]* · post\n/, '').replace(/\s+/g, ' ').trim().slice(0, 40).toLowerCase();

/**
 * Lettura di un gruppo fino ai post già visti (1.15.0). Il feed è in ordine cronologico: quando una
 * passata di scroll porta solo post che l'archivio ha già (o nessuna offerta entro i 30 giorni),
 * quelli dopo sono più vecchi e già letti. Prima ogni gruppo si scorreva sempre `maxScroll` volte,
 * ~50 s a gruppo anche a 2 ore dalla scansione precedente (10/12: Facebook era metà dei 18 minuti).
 */
export interface FbGroupPaging {
  /** L'offerta è già in archivio (anche come ripubblicazione unita a un altro annuncio). */
  isKnown: (l: Listing) => boolean;
  /** Il gruppo va letto tutto, senza fermarsi: mai letto a fondo o non nelle ultime 24 ore (`fbGroupDeep`). */
  deep: (g: FbGroup) => boolean;
  /** Fine lettura del gruppo: quante passate di scroll e perché si è fermata. */
  onRead?: (g: FbGroup, r: { passes: number; stop: 'known' | 'end' }) => void;
}

/** Letture minime prima di potersi fermare: il caricamento della pagina più una passata di scroll. */
export const FB_MIN_PASSES = 1;

/** Apre ogni gruppo (ordine cronologico), scrolla, estrae i post come Listing normalizzati. */
export async function scrapeGroups(
  ctx: BrowserContext,
  groups: FbGroup[],
  maxScroll: number,
  onError?: (message: string) => void,
  signal?: AbortSignal,
  /** Fra le ricerche c'è una casa da comprare: i post «vendo appartamento» restano. */
  wantsSale = false,
  /** Fermarsi ai post già in archivio, come i portali (vedi `FbGroupPaging`). */
  paging?: FbGroupPaging,
): Promise<Listing[]> {
  const out: Listing[] = [];
  for (const g of groups) {
    if (signal?.aborted) break; // scansione fermata: i gruppi già letti si tengono
    let page: Page;
    try {
      page = await ctx.newPage();
    } catch (e) {
      if (isBrowserClosed(e)) throw new BrowserClosedError();
      throw e;
    }
    // I post dai dati che la pagina carica comunque (GraphQL, scorrendo): id, data e testo intero
    // per ogni post, senza passare il mouse né cliccare. Il DOM resta per i commenti e come riserva.
    const stories = new Map<string, FbStory>();
    const pending: Promise<void>[] = [];
    const addData = (body: string) => {
      for (const s of storiesFromFbData(body)) {
        const prev = stories.get(s.id);
        if (!prev || (!prev.text && s.text)) stories.set(s.id, s);
      }
    };
    if (typeof (page as { on?: unknown }).on === 'function') {
      page.on('response', (r) => {
        if (!r.url().includes('/api/graphql')) return;
        pending.push(r.text().then(addData, () => {}));
      });
    }
    try {
      const url = g.url.replace(/\/?$/, '/') + '?sorting_setting=CHRONOLOGICAL';
      await gotoResilient(page, url);
      // Il feed: i post stanno in `[aria-posinset]` (i soli `role=article` ora sono commenti).
      try {
        await page.waitForSelector('div[role="feed"] [aria-posinset], div[role="feed"] div[role="article"]', { state: 'attached', timeout: 15_000 });
      } catch (e) {
        // Visto il 02/12: un gruppo privato a cui l'account non è iscritto non ha feed, e l'errore
        // era un timeout incomprensibile. Iscriversi è una scelta dell'utente: l'app non lo fa mai.
        const text = await page.evaluate('document.body ? document.body.innerText.slice(0, 3000) : ""').then(String).catch(() => '');
        if (/Solo i membri possono vedere|Only members can see|Iscriviti al gruppo|Join group/i.test(text)) {
          throw new Error('gruppo privato e non sei iscritto: iscriviti da Facebook oppure toglilo dall\'elenco');
        }
        throw e;
      }
      // I primi post arrivano dentro l'HTML (`<script type="application/json">`), non via GraphQL.
      if (typeof (page as { content?: unknown }).content === 'function') addData(await page.content().catch(() => ''));
      // FB VIRTUALIZZA il feed: gli article fuori schermo vengono rimossi dal DOM. Estraendo una
      // sola volta a fine scroll se ne vedono ~4. Quindi estrai DOPO OGNI scroll e accumula.
      const raw = new Map<string, RawPost>();
      let revision = 0;
      const collect = async () => {
        for (const found of await extractPosts(page)) {
          // Via i parametri di tracciamento di FB: lunghi, cambiano a ogni visita.
          const p = { ...found, href: found.href?.replace(/[?&]__cft__.*$/, '').replace(/[?&]__tn__.*$/, '') ?? null };
          const k = fbItemId(p.href) ?? p.href ?? p.text.slice(0, 100);
          const previous = raw.get(k);
          if (!previous) {
            raw.set(k, p);
            revision++;
          } else {
            const wasListing = looksLikeListing(stripFbChrome(previous.text), wantsSale);
            const isListing = looksLikeListing(stripFbChrome(p.text), wantsSale);
            const preferNew = isListing !== wasListing ? isListing : p.text.length > previous.text.length;
            const text = preferNew ? p.text : previous.text;
            const img = p.img ?? previous.img;
            const date = p.date ?? previous.date ?? null;
            if (text !== previous.text || img !== previous.img || date !== (previous.date ?? null)) {
              raw.set(k, { ...previous, text, img, date });
              revision++;
            }
          }
        }
        return revision;
      };
      // Tutte le offerte lette finora dal gruppo (dati della pagina + DOM). Si rifà dopo ogni
      // passata per sapere se ha portato qualcosa di nuovo, e alla fine per il risultato.
      const build = () => {
        // I post dai dati, solo del gruppo aperto (FB mescola post suggeriti di altri gruppi).
        const pageSlug = g.url.match(/\/groups\/([^/?#]+)/)?.[1] ?? null;
        const group = mainFbGroup([...stories.values()], pageSlug);
        const fromData = [...stories.values()].filter((s) => s.group === group && s.text.trim());
        const dataIds = new Set(fromData.map((s) => s.id));
        const dataTexts = new Set(fromData.map((s) => textKey(s.text)));
        // `parentAt`: per un commento, la data del suo post. Serve solo al filtro dei giorni: i
        // commenti dei post vecchi («Ma siete seri?» sotto un bilocale di settembre) non passano.
        const posts: (RawPost & { postedAt: string | null; parentAt?: string | null })[] = [];
        const dataDate = new Map(fromData.map((s) => [s.id, s.time ? new Date(s.time * 1000).toISOString() : null]));
        for (const s of fromData) {
          const dom = raw.get(s.id);
          posts.push({
            href: `https://www.facebook.com/groups/${pageSlug ?? s.group}/posts/${s.id}/`,
            text: s.author ? `${s.author} · post\n${s.text}` : s.text,
            img: s.img ?? dom?.img ?? null,
            postedAt: s.time ? new Date(s.time * 1000).toISOString() : parseFbDate(dom?.date),
          });
        }
        // Dal DOM: i commenti, e i post che i dati non avevano (non dovrebbe capitare, ma non si perdono).
        let noId = 0;
        for (const [k, p] of raw) {
          if (dataIds.has(k)) continue;
          const id = fbItemId(p.href);
          if (!id && dataTexts.has(textKey(p.text))) continue; // è un post già preso dai dati
          if (!id) noId++;
          const parent = id?.includes('_c') ? id.split('_c')[0]! : null;
          posts.push({ ...p, postedAt: parseFbDate(p.date), parentAt: parent ? dataDate.get(parent) ?? null : null });
        }
        const seen = new Set<string>();
        const found: Listing[] = [];
        let old = 0;
        let dated = 0;
        const cutoff = Date.now() - FB_MAX_POST_AGE_DAYS * 86_400_000;
        for (const p of posts) {
          const id = fbItemId(p.href);
          if (!id || seen.has(id)) continue;
          const clean = stripFbChrome(p.text);
          if (!looksLikeListing(clean, wantsSale)) continue; // scarta commenti/chrome/non-offerte, tiene le offerte (anche nei commenti)
          const postedAt = p.postedAt;
          if (postedAt) dated++;
          // Più vecchio del limite: la casa di solito è già presa, e l'AI costerebbe per niente.
          const age = postedAt ?? p.parentAt ?? null;
          if (age && Date.parse(age) < cutoff) {
            old++;
            continue;
          }
          seen.add(id);
          found.push({
            source: 'fb-group',
            id,
            url: p.href!,
            // Un post porta l'autore sulla prima riga («Nome · post»): il titolo viene dal testo.
            title: smartTitle(clean.replace(/^[^\n]* · post\n/, ''), { skipAuthor: true }) || `Post — ${g.name}`,
            price: isShortTerm(clean) ? null : parsePrice(clean),
            zone: null,
            desc: `[${g.name} · ${g.city}] ${cleanText(clean)}`,
            thumb: p.img,
            ...(postedAt ? { postedAt } : {}),
            ...(wantsSale && isSaleOffer(clean) ? { contratto: 'vendita' as const } : {}),
          });
        }
        return { found, stats: { fromData: fromData.length, offers: seen.size, noId, dated, old } };
      };
      const size = () => stories.size + raw.size;
      const deep = !paging || paging.deep(g);
      const before = new Set<string>();
      let passes = 0;
      let stop: 'known' | 'end' = 'end';
      await settleFacebookContent(page, collect);
      await Promise.allSettled([...pending]);
      for (const l of build().found) before.add(l.id);
      for (let i = 0; i < maxScroll; i++) {
        const grown = size();
        await autoScroll(page);
        await settleFacebookContent(page, collect);
        await Promise.allSettled([...pending]);
        passes++;
        const fresh = build().found.filter((l) => !before.has(l.id));
        for (const l of fresh) before.add(l.id);
        // Ci si ferma solo se la passata ha caricato post (una pagina lenta non conta) e fra questi
        // nessuna offerta nuova entro i 30 giorni: il resto del feed è più vecchio.
        if (!deep && passes >= FB_MIN_PASSES && size() > grown && fresh.every((l) => paging!.isKnown(l))) {
          stop = 'known';
          break;
        }
      }
      await Promise.allSettled(pending);
      const { found, stats } = build();
      out.push(...found);
      paging?.onRead?.(g, { passes, stop });
      const { fromData: nData, offers, noId, dated, old } = stats;
      console.log(`[fb-group] ${g.name}: ${raw.size} elementi · ${nData} post dai dati · ${offers} offerte con id · ${noId} senza id · ${dated} con data · ${old} oltre ${FB_MAX_POST_AGE_DAYS} giorni`);
    } catch (e) {
      if (isBrowserClosed(e)) throw new BrowserClosedError();
      console.error(`[fb-group] ${g.name} ERRORE:`, (e as Error).message);
      onError?.(`gruppo ${g.name}: ${(e as Error).message}`);
    } finally {
      if (!page.isClosed()) await page.close().catch(() => {});
    }
  }
  return out;
}
