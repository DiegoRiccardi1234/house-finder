import type { BrowserContext } from 'playwright';
import type { Listing } from '../core/types.js';
import { gotoResilient, assertNotBlocked } from './page-utils.js';
import { readNextData } from './nextdata.js';
import { buildDesc as subitoDesc, mapItem, type SubitoItem } from './subito.js';
import { immobiliareCosts, mapResult, type ImmResult } from './immobiliare.js';

export { immobiliareCosts };
import { idealistaAdvertiser } from './idealista.js';
import { bakecaId, readBakecaDetail } from './bakeca.js';
import { readWikicasaDetail } from './wikicasa.js';
import { readCasaDetail } from './casa.js';

/**
 * Un annuncio solo, dal link che incolla l'utente (chiesto da Diego il 06/12: «ho trovato questi»).
 *
 * Si riconoscono i tre portali letti dalle scansioni, con lo stesso id che usano loro: così un link
 * già in archivio è lo stesso annuncio, non un doppione. Le pagine si leggono come le scansioni
 * (browser dell'app, sola lettura). Formati verificati dal vivo il 06/12:
 * - Subito: i dati dell'annuncio nel flusso React (`self.__next_f`, oggetto `{"ad":{…}}`, stessa
 *   forma degli elenchi), il testo in `.body-text` (nei dati è un rimando);
 * - Immobiliare: `__NEXT_DATA__.props.pageProps.detailData.realEstate` (forma degli elenchi, più
 *   spese condominiali e disponibilità);
 * - Idealista: la pagina HTML, con gli stessi selettori del dettaglio delle scansioni.
 * Dalla 1.16.0 anche Bakeca, Wikicasa e Casa.it, con i lettori della scheda delle scansioni.
 * Facebook no: serve la sessione di Diego e una prova dal vivo in sola lettura, non ancora fatta.
 */

export type SinglePortal = 'subito' | 'immobiliare' | 'idealista' | 'bakeca' | 'wikicasa' | 'casa';

const PORTALS_TEXT = 'Subito, Immobiliare, Idealista, Bakeca, Wikicasa e Casa.it';

export interface ListingRef {
  source: SinglePortal;
  id: string;
  url: string;
}

export class UnsupportedLinkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedLinkError';
  }
}

/** Portale e id dal link, o un errore che spiega cosa non va. */
export function identifyListingUrl(raw: string): ListingRef {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new UnsupportedLinkError('non è un link: incolla l\'indirizzo completo dell\'annuncio (https://…)');
  }
  const host = u.hostname.replace(/^www\./, '').replace(/^m\./, '');
  const path = u.pathname;
  if (host === 'subito.it') {
    const id = path.match(/-(\d+)\.htm$/)?.[1];
    if (id) return { source: 'subito', id, url: `https://www.subito.it${path}` };
  } else if (host === 'immobiliare.it') {
    const id = path.match(/^\/annunci\/(\d+)/)?.[1];
    if (id) return { source: 'immobiliare', id, url: `https://www.immobiliare.it/annunci/${id}/` };
  } else if (host === 'idealista.it') {
    const id = path.match(/^\/immobile\/(\d+)/)?.[1];
    if (id) return { source: 'idealista', id, url: `https://www.idealista.it/immobile/${id}/` };
  } else if (/^[a-z0-9-]+\.bakeca\.it$/.test(host)) {
    const id = bakecaId(`https://${host}${path}`);
    if (id) return { source: 'bakeca', id, url: `https://${host}${path.replace(/\/$/, '')}` };
  } else if (host === 'wikicasa.it') {
    const id = path.match(/^\/annuncio\/(\d+)/)?.[1];
    if (id) return { source: 'wikicasa', id, url: `https://www.wikicasa.it/annuncio/${id}` };
  } else if (host === 'casa.it') {
    const id = path.match(/^\/immobili\/(\d+)/)?.[1];
    if (id) return { source: 'casa', id, url: `https://www.casa.it/immobili/${id}/` };
  } else if (/(^|\.)facebook\.com$|^fb\.com$/.test(host)) {
    throw new UnsupportedLinkError(`i link Facebook non si possono ancora aggiungere: per ora ${PORTALS_TEXT}`);
  } else if (/(^|\.)flatsearch\.it$/.test(host)) {
    throw new UnsupportedLinkError('questo è un link di Flatsearch: apri l\'annuncio e incolla il link del portale (Bakeca, Idealista…)');
  } else {
    throw new UnsupportedLinkError(`${host}: si possono aggiungere annunci di ${PORTALS_TEXT}`);
  }
  throw new UnsupportedLinkError('questo link non porta a un annuncio (manca il numero dell\'annuncio)');
}

/** L'oggetto `{"ad":{…}}` dal flusso React di una pagina Subito. Puro: testato sui dati veri. */
export function subitoAdFromFlight(chunks: string[]): SubitoItem | null {
  const all = chunks.join('');
  const i = all.indexOf('{"ad":{');
  if (i < 0) return null;
  let depth = 0, inStr = false, esc = false, j = i;
  for (; j < all.length; j++) {
    const c = all[j];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) { j++; break; }
  }
  try {
    return (JSON.parse(all.slice(i, j)) as { ad?: SubitoItem }).ad ?? null;
  } catch {
    return null;
  }
}

async function readSubito(ctx: BrowserContext, ref: ListingRef): Promise<Listing> {
  const page = await ctx.newPage();
  try {
    await gotoResilient(page, ref.url);
    await page.waitForTimeout(1200);
    await assertNotBlocked(page);
    const { chunks, body } = await page.evaluate(() => {
      const chunks: string[] = [];
      for (const s of Array.from(document.scripts)) {
        const m = s.textContent?.match(/^self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/s);
        if (m) try { chunks.push(JSON.parse(m[1]!) as string); } catch { /* pezzo non JSON */ }
      }
      const el = document.querySelector('.body-text[class*="description"]') as HTMLElement | null;
      return { chunks, body: el?.innerText.trim() ?? '' };
    });
    const ad = subitoAdFromFlight(chunks);
    if (!ad) throw new Error('subito: dati dell\'annuncio assenti (annuncio tolto o pagina cambiata)');
    const l = mapItem({ ...ad, body: body || (ad.body?.startsWith('$') ? '' : ad.body) });
    if (!l) throw new Error('subito: annuncio non riconosciuto');
    l.desc = subitoDesc({ ...ad, body }) ?? l.desc;
    return { ...l, id: ref.id };
  } finally {
    await page.close();
  }
}

async function readImmobiliare(ctx: BrowserContext, ref: ListingRef): Promise<Listing> {
  const page = await ctx.newPage();
  try {
    await gotoResilient(page, ref.url);
    await page.waitForTimeout(1200);
    await assertNotBlocked(page);
    const data = await readNextData<{ props?: { pageProps?: { detailData?: { realEstate?: NonNullable<ImmResult['realEstate']> } } } }>(page);
    const re = data?.props?.pageProps?.detailData?.realEstate;
    if (!re) throw new Error('immobiliare: dati dell\'annuncio assenti (annuncio tolto o pagina cambiata)');
    const l = mapResult({ realEstate: re, seo: { url: ref.url } } as ImmResult);
    if (!l) throw new Error('immobiliare: annuncio non riconosciuto');
    const costi = immobiliareCosts(re.properties?.[0] as Record<string, unknown> | undefined);
    return { ...l, desc: [l.desc, costi].filter(Boolean).join('\n') || null };
  } finally {
    await page.close();
  }
}

/** «20 m² commerciali» → 20; «1 locale» → 1. */
const firstNum = (s: string | undefined): number | null => {
  const m = s?.match(/\d+/);
  return m ? Number(m[0]) : null;
};

async function readIdealista(ctx: BrowserContext, ref: ListingRef): Promise<Listing> {
  const page = await ctx.newPage();
  try {
    await gotoResilient(page, ref.url);
    await assertNotBlocked(page);
    // Niente funzioni con nome dentro `evaluate`: tsx le avvolge in `__name(…)`, che nella pagina non
    // esiste («ReferenceError: __name is not defined», visto il 06/12). Solo callback anonime.
    const d = await page.evaluate(() => {
      const [h1, price, comment, commentP, costs, professional, name] = [
        'h1', '.info-data-price', '.comment .adCommentsLanguage', '.comment p', '.price-features__container', '.professional-name', '.advertiser-name',
      ].map((sel) => (document.querySelector(sel) as HTMLElement | null)?.innerText.trim() ?? '');
      const feats = Array.from(document.querySelectorAll('.details-property-feature-one li, .details-property-feature-two li, .details-property-feature-three li'))
        .map((li) => (li as HTMLElement).innerText.replace(/\s+/g, ' ').trim()).filter(Boolean);
      return {
        pageTitle: document.title,
        h1: h1!,
        price: price!,
        desc: comment || commentP!,
        feats,
        costs: costs!.replace(/\s+/g, ' '),
        img: (document.querySelector('meta[property="og:image"]') as HTMLMetaElement | null)?.content ?? null,
        professional: professional || null,
        name: name || null,
      };
    });
    if (!d.h1 && !d.price) throw new Error('idealista: pagina senza annuncio (tolto o pagina cambiata)');
    // «Monolocale in affitto in Via Pasquale Paoli, 40, Filadelfia, Torino — idealista, …»
    const title = d.pageTitle.split(/\s+—\s+/)[0]?.trim() || d.h1;
    const parts = title.split(',').map((s) => s.trim());
    const zone = parts.length >= 3 ? parts[parts.length - 2]! : null;
    const scheda = d.feats.length ? `SCHEDA: ${d.feats.join(' · ')}` : '';
    const costi = d.costs ? `COSTI: ${d.costs}` : '';
    const price = Number(d.price.match(/([\d.]+)\s*€/)?.[1]?.replace(/\./g, ''));
    return {
      source: 'idealista',
      id: ref.id,
      url: ref.url,
      title,
      price: Number.isFinite(price) && price > 0 ? price : null,
      rooms: firstNum(d.feats.find((f) => /local/i.test(f))),
      sizeSqm: firstNum(d.feats.find((f) => /m²|mq/i.test(f))),
      zone,
      thumb: d.img,
      desc: [d.desc, scheda, costi].filter(Boolean).join('\n') || null,
      advertiser: idealistaAdvertiser(d.professional, d.name),
    };
  } finally {
    await page.close();
  }
}

/** Apre il link e costruisce l'annuncio. Solleva con un messaggio da mostrare all'utente. */
export async function fetchSingle(ctx: BrowserContext, ref: ListingRef): Promise<Listing> {
  if (ref.source === 'subito') return readSubito(ctx, ref);
  if (ref.source === 'immobiliare') return readImmobiliare(ctx, ref);
  if (ref.source === 'idealista') return readIdealista(ctx, ref);
  const page = await ctx.newPage();
  try {
    const read = ref.source === 'bakeca' ? readBakecaDetail : ref.source === 'wikicasa' ? readWikicasaDetail : readCasaDetail;
    return { ...(await read(page, ref.url)), id: ref.id };
  } finally {
    await page.close();
  }
}
