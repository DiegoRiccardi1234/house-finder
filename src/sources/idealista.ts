import { encodePolyline } from '../core/search-area.js';
import type { BrowserContext } from 'playwright';
import type { Listing, SearchProfile, Source } from '../core/types.js';
import { paginate } from './paging.js';
import { gotoResilient, autoScroll, assertNotBlocked, assertListingPage, NO_COSTS } from './page-utils.js';
import { matches } from '../core/match.js';
import { cityPath, isKnownCity } from '../config/cities.js';

// Idealista è server-rendered (NO __NEXT_DATA__): si parsa il DOM.
// Card = article.item; id = data-element-id (numerico, == id nelle mail /immobili/<id>/).
// Percorso per città: <comune>-<provincia>, composto da `src/config/cities.ts`.

// La lista dà solo uno snippet troncato: per gli annunci in target apriamo la pagina dettaglio
// per il testo completo. Tutti (dalla 1.10.2): una scheda non letta è un annuncio senza spese.

/** Card grezza estratta dal DOM in-browser (serializzabile). Il mapping vive in `mapRaw` (puro, testabile). */
export interface RawCard {
  id: string | null; // data-element-id
  href: string | null; // /immobile/<id>/
  title: string;
  priceText: string; // "700€/mese"
  details: string[]; // ["2 locali", "45 m²", "4º piano…"] (tempo-mezzi già escluso)
  description: string | null; // snippet troncato dalla lista (p.item-description)
  img: string | null;
  /** Nome dell'agenzia dal logo della card (`.logo-branding img[alt]`), se c'è. */
  agency?: string | null;
}

function parsePrice(s: string): number | null {
  const m = s.match(/([\d.]+)\s*€/);
  if (!m) return null;
  const n = Number(m[1].replace(/\./g, ''));
  return Number.isFinite(n) ? n : null;
}

function firstNum(s: string | undefined): number | null {
  if (!s) return null;
  const m = s.match(/\d+/);
  return m ? Number(m[0]) : null;
}

/** Zona = penultimo segmento del titolo quando l'ultimo è la città ("…, Cit Turin, Torino" → "Cit Turin"). */
function zoneFromTitle(title: string): string | null {
  const parts = title
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 2) return null;
  // Era un confronto con due nomi scritti a mano: su una qualsiasi altra città la zona diventava
  // il nome della città stessa. Ora si chiede all'elenco.
  const last = parts[parts.length - 1] ?? '';
  if (isKnownCity(last.toLowerCase().replace(/\s+/g, '-'))) return parts[parts.length - 2] ?? null;
  return last;
}

/** Mappa una card grezza in Listing. Puro: unit-test in test/idealista.test.ts. */
export function mapRaw(r: RawCard): Listing | null {
  const id = r.id ?? r.href?.match(/immobile\/(\d+)/)?.[1] ?? null;
  if (!id || !r.href) return null;
  const url = r.href.startsWith('http') ? r.href : `https://www.idealista.it${r.href}`;
  return {
    source: 'idealista',
    id: String(id),
    url,
    title: r.title || 'Annuncio Idealista',
    price: parsePrice(r.priceText),
    rooms: firstNum(r.details.find((d) => /local/i.test(d))),
    sizeSqm: firstNum(r.details.find((d) => /m²|mq/i.test(d))),
    zone: zoneFromTitle(r.title),
    thumb: r.img,
    desc: r.description || null,
    // Il logo c'è solo per le agenzie (23 card su 30 il 03/12). Senza logo non si sa ancora: lo
    // dice la pagina dell'annuncio (`idealistaAdvertiser`), altrimenti decide l'AI.
    advertiser: r.agency?.trim() ? { company: true, name: r.agency.trim() } : null,
  };
}

/**
 * Chi pubblica, dalla pagina dell'annuncio. Visto dal vivo il 03/12 su 9 annunci di Torino:
 * `.professional-name` è «Privato Martina» o «Professionista Vendocasa San Salvario», e
 * `.advertiser-name` il solo nome. Un'etichetta diversa = non si sa (`null`): non si indovina.
 */
export function idealistaAdvertiser(professional: string | null | undefined, name: string | null | undefined): Listing['advertiser'] {
  const label = (professional ?? '').replace(/\s+/g, ' ').trim();
  const who = (name ?? '').replace(/\s+/g, ' ').trim().replace(/\s*\.$/, '') || null;
  if (/^privato\b/i.test(label)) return { company: false, name: who };
  if (/^professionista\b/i.test(label)) return { company: true, name: who };
  return null;
}

/** Senza card o un segnale di pagina vuota verificato dal vivo, non dichiarare successo. */
export function mapCards(raw: RawCard[]): Listing[] {
  const listings = raw.map(mapRaw).filter((l): l is Listing => l !== null);
  if (!listings.length) throw new Error('idealista: nessuna card riconosciuta (pagina vuota non verificata, struttura cambiata o blocco silenzioso)');
  return listings;
}

/** Testo completo dalla pagina dettaglio (descrizione + scheda) e chi pubblica. Best-effort. */
export async function fetchDetail(ctx: BrowserContext, url: string): Promise<{ text: string | null; advertiser: Listing['advertiser']; media: IdealistaMedia }> {
  const page = await ctx.newPage();
  try {
    const res = await gotoResilient(page, url);
    const detail = await page.evaluate(() => {
      const el =
        document.querySelector('.comment .adCommentsLanguage') ||
        document.querySelector('.comment p') ||
        document.querySelector('.commentsContainer .adCommentsLanguage');
      const desc = el ? (el as HTMLElement).innerText.trim() : '';
      const feats = Array.from(
        document.querySelectorAll('.details-property-feature-one li, .details-property-feature-two li'),
      )
        .map((li) => (li as HTMLElement).innerText.replace(/\s+/g, ' ').trim())
        .filter(Boolean);
      const professional = (document.querySelector('.professional-name') as HTMLElement | null)?.innerText ?? null;
      const name = (document.querySelector('.advertiser-name') as HTMLElement | null)?.innerText ?? null;
      // «Spese condominiali: 70 €/mese», «Cauzione: 2 mesi» (visto il 06/12): l'AI ne fa il campo spese.
      const costs = (document.querySelector('.price-features__container') as HTMLElement | null)?.innerText ?? '';
      // Le etichette sotto il prezzo: «Affitto stagionale» su via Piazzi 16 (09/12), dette solo lì.
      const tags = Array.from(document.querySelectorAll('.detail-info-tags .tag'))
        .map((t) => (t as HTMLElement).innerText.replace(/\s+/g, ' ').trim())
        .filter(Boolean);
      // La galleria completa, planimetrie comprese (`isPlan`): verificato dal vivo il 09/12.
      const pics = ((window as unknown as { adMultimediasInfo?: { fullScreenGalleryPics?: unknown[] } }).adMultimediasInfo?.fullScreenGalleryPics ?? [])
        .map((x) => x as { isPlan?: boolean; imageDataService?: string; src?: string })
        .map((x) => ({ plan: x.isPlan === true, url: x.imageDataService || x.src || '' }))
        .filter((x) => x.url.startsWith('https://'));
      return { desc, feats, professional, name, costs, tags, pics };
    });
    const text = idealistaDetailText(detail);
    // Prima i dati, poi il codice (come Immobiliare, che risponde 403 con l'annuncio completo).
    if (!text) await assertListingPage(page, 'idealista', res); // tolto → GoneError, altri errori col codice HTTP
    return { text, advertiser: idealistaAdvertiser(detail.professional, detail.name), media: idealistaMedia(detail.pics, detail.feats) };
  } finally {
    await page.close();
  }
}

export type IdealistaMedia = Pick<Listing, 'photoUrls' | 'floorplanUrls' | 'facts'>;

/** Foto, planimetrie e arredamento dalla pagina. Solo le etichette chiare diventano un dato. */
export function idealistaMedia(pics: Array<{ plan: boolean; url: string }>, feats: string[]): IdealistaMedia {
  const out: IdealistaMedia = {};
  const photos = pics.filter((p) => !p.plan).map((p) => p.url);
  const plans = pics.filter((p) => p.plan).map((p) => p.url);
  if (photos.length) out.photoUrls = photos;
  if (plans.length) out.floorplanUrls = plans;
  const labels = feats.map((f) => f.trim().toLowerCase());
  const arredato = labels.some((l) => /^parzialmente arredat/.test(l)) ? 'parziale'
    : labels.some((l) => /^non arredat/.test(l)) ? 'no'
    : labels.some((l) => /^arredat/.test(l)) ? 'sì' : undefined;
  if (arredato) out.facts = { arredato };
  return out;
}

/** Copia foto, planimetrie e scheda della pagina nell'annuncio. */
export function applyIdealistaMedia(l: Listing, m: IdealistaMedia): void {
  if (m.photoUrls) l.photoUrls = m.photoUrls;
  if (m.floorplanUrls) l.floorplanUrls = m.floorplanUrls;
  if (m.facts) l.facts = { ...l.facts, ...m.facts };
  l.mediaRead = true;
}

/**
 * Il testo della pagina: etichette del portale in testa (l'AI legge solo l'inizio, `DESC_MAX`), poi
 * descrizione, scheda e costi. `null` se la pagina non ha niente (un blocco, non un annuncio).
 */
export function idealistaDetailText(d: { desc: string; feats: string[]; costs: string; tags?: string[] }): string | null {
  const etichette = d.tags?.length ? `ETICHETTE DEL PORTALE: ${d.tags.join(' · ')}` : '';
  const scheda = d.feats.length ? `SCHEDA: ${d.feats.join(' · ')}` : '';
  const read = Boolean(d.desc || d.feats.length); // pagina vera, non un blocco
  // «COSTI:» anche quando la scheda non le indica: dice che la scheda è stata letta, e non si riapre.
  const costi = d.costs.trim() ? `COSTI: ${d.costs.replace(/\s+/g, ' ').trim()}` : read ? NO_COSTS : '';
  if (!read && !costi) return null;
  return [etichette, d.desc, scheda, costi].filter(Boolean).join('\n') || null;
}

/** Lo slug dei locali di Idealista, solo per un numero preciso (1-4, o 5 e più). */
export function roomsSlug(p: Pick<SearchProfile, 'minRooms' | 'maxRooms'>): string | null {
  const lo = p.minRooms ?? null, hi = p.maxRooms ?? null;
  if (lo == null) return null;
  if (lo >= 5 && (hi == null || hi >= 5)) return '5-locali-o-piu';
  if (lo !== hi) return null;
  return ({ 1: 'monolocali-1', 2: 'bilocali-2', 3: 'trilocali-3', 4: 'quadrilocali-4' } as Record<number, string>)[lo] ?? null;
}

export const idealista: Source & { pageUrl(p: SearchProfile, n: number): string } = {
  name: 'idealista',
  area: true,

  buildUrl(p) {
    return idealista.pageUrl(p, 1);
  },

  /**
   * Verificati dal vivo il 06/12 (link della pagina, non indovinati): `lista-2.htm` = seconda pagina
   * (30 annunci l'una), `con-prezzo_750,bilocali-2/` = filtro locali (Torino ≤750: da 465 a 244).
   * Il filtro si mette solo per un numero di locali preciso: più valori insieme non sono provati.
   */
  pageUrl(p: SearchProfile, n: number) {
    const filters = [p.maxPrice ? `con-prezzo_${p.maxPrice}` : null, roomsSlug(p)].filter(Boolean).join(',');
    const ordine = p.privati ? 'da-privati-asc' : 'pubblicazione-desc';
    if (p.area) {
      // 1.17.0, verificato dal vivo l'11/12 (link della pagina): `/aree/affitto-case/<filtri>/lista-2?shape=((…))`
      // = solo nel disegno (Torino ≤825 € bilocali da 268 a 28). Le pagine qui sono `lista-N` senza `.htm`.
      const kind = cityPath(p.city, 'idealista', p.contratto).split('/')[0];
      const shape = encodeURIComponent(`((${encodePolyline(p.area)}))`);
      return `https://www.idealista.it/aree/${kind}/${filters ? `${filters}/` : ''}${n > 1 ? `lista-${n}` : ''}?shape=${shape}&ordine=${ordine}`;
    }
    const base = `https://www.idealista.it/${cityPath(p.city, 'idealista', p.contratto)}`;
    const page = n > 1 ? `lista-${n}.htm` : '';
    // `da-privati-asc` (verificato dal vivo il 09/12): prima i privati, poi le agenzie; ci si ferma alla
    // prima pagina con un'agenzia (`stopWhen`).
    return `${base}${filters ? `${filters}/` : ''}${page}?ordine=${ordine}`;
  },

  async fetch(p, ctx, opts) {
    const page = await ctx.newPage();
    let listings: Listing[];
    try {
      listings = await paginate(async (n) => {
        await gotoResilient(page, idealista.pageUrl(p, n));
        await assertNotBlocked(page); // Idealista blocca via DataDome: errore esplicito, non "0 risultati"
        await autoScroll(page); // le thumbnail sono lazy
        const raw: RawCard[] = await page.evaluate(() => {
          const cards = Array.from(document.querySelectorAll('article.item'));
          return cards.map((el) => {
            const link = el.querySelector('a.item-link');
            const href = link?.getAttribute('href') ?? null;
            const title = (link?.getAttribute('title') || link?.textContent || '').replace(/\s+/g, ' ').trim();
            const priceText = (el.querySelector('.item-price')?.textContent || '').replace(/\s+/g, ' ').trim();
            const details = Array.from(el.querySelectorAll('.item-detail-char .item-detail'))
              .filter((d) => !d.classList.contains('txt-highlight-red')) // scarta il tempo-mezzi
              .map((d) => (d.textContent || '').replace(/\s+/g, ' ').trim());
            const descEl = el.querySelector('.item-description');
            const description = descEl ? (descEl.textContent || '').replace(/\s+/g, ' ').trim() : null;
            const imgEl = el.querySelector('img');
            const img = imgEl?.getAttribute('src') || imgEl?.getAttribute('data-src') || null;
            const agency = el.querySelector('.logo-branding img')?.getAttribute('alt') || null;
            return { id: el.getAttribute('data-element-id'), href, title, priceText, details, description, img, agency };
          });
        });
        // Oltre l'ultima pagina Idealista non ha card: è la fine, non una struttura cambiata.
        return n > 1 && !raw.length ? [] : mapCards(raw);
      }, opts);
    } finally {
      await page.close();
    }

    // Ibrido: testo completo dalla pagina dettaglio per gli annunci in target. Non bloccante.
    // Solo i nuovi: i già visti hanno il testo completo in archivio (`mergeListing` tiene il più lungo).
    const targets = listings.filter((l) => matches(l, p) && !opts?.isKnown?.(l));
    for (const l of targets) {
      const full = await fetchDetail(ctx, l.url).catch(() => null);
      if (full?.text) {
        l.desc = full.text;
        l.detailRead = true;
        applyIdealistaMedia(l, full.media);
      }
      if (full?.advertiser) l.advertiser = full.advertiser;
    }
    return listings;
  },
};
