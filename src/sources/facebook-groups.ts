import type { BrowserContext, Page } from 'playwright';
import type { Listing } from '../core/types.js';
import type { FbGroup } from '../config/facebook.js';
import { gotoResilient, autoScroll } from './page-utils.js';
import { settleFacebookContent } from './fb-load.js';
import { BrowserClosedError, isBrowserClosed } from './fb-session.js';
import { fbItemId, parsePrice, smartTitle, cleanText, stripFbChrome, looksLikeListing, isShortTerm } from './fb-parse.js';

interface RawPost {
  href: string | null;
  text: string;
  img: string | null;
}

/**
 * Estrae post e commenti visibili dal feed del gruppo.
 *
 * Visto dal vivo il 02/12: i post del feed stanno in un contenitore con `[aria-posinset]` e NON
 * hanno `role="article"`, che resta solo sui commenti. Il vecchio estrattore leggeva quindi solo
 * commenti (46 elementi su 47 in archivio). Ora:
 * - post: testo da `[data-ad-rendering-role="story_message"]`, autore da `profile_name`, id dal
 *   link della data (`/groups/<g>/posts/<id>/`, scritto da FB al passaggio del mouse, vedi
 *   `revealPermalinks`) o dalle foto (`set=pcb.<id>`);
 * - commenti: come prima, perché alcuni commenti SONO offerte; il link porta `comment_id`.
 */
async function extractPosts(page: Page): Promise<RawPost[]> {
  return page.evaluate(() => {
    const out: { href: string | null; text: string; img: string | null }[] = [];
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
        if (text) out.push({ href, text: name ? `${name} · post\n${text}` : text, img });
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

/**
 * FB scrive il permalink di un post (il link della data, `href="?__cft__…"`) solo quando ci passa
 * sopra il mouse. Solo `hover`, mai clic: si legge, non si interagisce. Senza permalink e senza
 * foto un post non ha id e si perde, quindi si fa per i post visibili che ancora non lo hanno.
 */
async function revealPermalinks(page: Page): Promise<void> {
  if (typeof (page as { locator?: unknown }).locator !== 'function') return; // pagine finte nei test
  try {
    const links = await page
      .locator('div[role="feed"] > div:has([aria-posinset]):not(:has(a[href*="/posts/"]:not([href*="comment_id"]))):not(:has(a[href*="set=pcb."])) a[href^="?"]')
      .elementHandles();
    for (const link of links.slice(0, 40)) {
      if (await link.evaluate((el) => !!(el as Element).closest('div[role="article"]'))) continue;
      await link.hover({ timeout: 1500 }).catch(() => {});
    }
  } catch {
    // Facoltativo: senza, i post con foto hanno comunque l'id.
  }
}

/** Apre ogni gruppo (ordine cronologico), scrolla, estrae i post come Listing normalizzati. */
export async function scrapeGroups(
  ctx: BrowserContext,
  groups: FbGroup[],
  maxScroll: number,
  onError?: (message: string) => void,
): Promise<Listing[]> {
  const out: Listing[] = [];
  for (const g of groups) {
    let page: Page;
    try {
      page = await ctx.newPage();
    } catch (e) {
      if (isBrowserClosed(e)) throw new BrowserClosedError();
      throw e;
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
      // FB VIRTUALIZZA il feed: gli article fuori schermo vengono rimossi dal DOM. Estraendo una
      // sola volta a fine scroll se ne vedono ~4. Quindi estrai DOPO OGNI scroll e accumula.
      const raw = new Map<string, RawPost>();
      let revision = 0;
      const collect = async () => {
        await revealPermalinks(page);
        for (const found of await extractPosts(page)) {
          // Via i parametri di tracciamento di FB: lunghi, cambiano a ogni visita.
          const p = { ...found, href: found.href?.replace(/[?&]__cft__.*$/, '').replace(/[?&]__tn__.*$/, '') ?? null };
          const k = fbItemId(p.href) ?? p.href ?? p.text.slice(0, 100);
          const previous = raw.get(k);
          if (!previous) {
            raw.set(k, p);
            revision++;
          } else {
            const wasListing = looksLikeListing(stripFbChrome(previous.text));
            const isListing = looksLikeListing(stripFbChrome(p.text));
            const preferNew = isListing !== wasListing ? isListing : p.text.length > previous.text.length;
            const text = preferNew ? p.text : previous.text;
            const img = p.img ?? previous.img;
            if (text !== previous.text || img !== previous.img) {
              raw.set(k, { ...previous, text, img });
              revision++;
            }
          }
        }
        return revision;
      };
      await settleFacebookContent(page, collect);
      for (let i = 0; i < maxScroll; i++) {
        await autoScroll(page);
        await settleFacebookContent(page, collect);
      }
      const seen = new Set<string>();
      let noId = 0;
      for (const p of raw.values()) {
        const id = fbItemId(p.href);
        if (!id) noId++;
        if (!id || seen.has(id)) continue;
        const clean = stripFbChrome(p.text);
        if (!looksLikeListing(clean)) continue; // scarta commenti/chrome/non-offerte, tiene le offerte (anche nei commenti)
        seen.add(id);
        out.push({
          source: 'fb-group',
          id,
          url: p.href!,
          // Un post porta l'autore sulla prima riga («Nome · post»): il titolo viene dal testo.
          title: smartTitle(clean.replace(/^[^\n]* · post\n/, ''), { skipAuthor: true }) || `Post — ${g.name}`,
          price: isShortTerm(clean) ? null : parsePrice(clean),
          zone: null,
          desc: `[${g.name} · ${g.city}] ${cleanText(clean)}`,
          thumb: p.img,
        });
      }
      console.log(`[fb-group] ${g.name}: ${raw.size} elementi · ${seen.size} offerte con id · ${noId} senza id`);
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
