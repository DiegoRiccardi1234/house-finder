import type { Page } from 'playwright';
import type { GeoPoint, Listing, SearchProfile, Source } from '../core/types.js';
import { gotoResilient, assertNotBlocked, assertListingPage, NO_COSTS } from './page-utils.js';
import { paginate } from './paging.js';
import { readNextData } from './nextdata.js';

import { cityPath } from '../config/cities.js';

interface ImmProperty {
  rooms?: string | number;
  surface?: string;
  caption?: string;
  description?: string;
  featureList?: Array<{ type?: string; label?: string }>;
  multimedia?: { photos?: Array<{ urls?: Record<string, string> }> };
  location?: { microzone?: string; locality?: string; address?: string; latitude?: number; longitude?: number; marker?: string };
}
export interface ImmResult {
  seo?: { url?: string };
  realEstate?: {
    id?: number | string;
    title?: string;
    price?: { value?: number };
    properties?: ImmProperty[];
    /** Visto dal vivo il 02/12: `agency.type` "agency" e `displayName` su tutti i 25 risultati di Torino. */
    advertiser?: { agency?: { type?: string; displayName?: string } | null };
  };
}
interface ImmNextData {
  props?: {
    pageProps?: {
      dehydratedState?: { queries?: Array<{ state?: { data?: { results?: ImmResult[] } } }> };
    };
  };
}

function firstDigits(v: string | number | undefined): number | null {
  if (v == null) return null;
  const m = String(v).match(/\d+/);
  return m ? Number(m[0]) : null;
}

/** Descrizione = caption + testo libero (quando c'è) + label strutturate (Arredato, ecc.). Esportata per i test. */
export function buildDesc(prop: ImmProperty | undefined): string | null {
  if (!prop) return null;
  const parts: string[] = [];
  if (prop.caption?.trim()) parts.push(prop.caption.trim());
  if (prop.description?.trim()) parts.push(prop.description.trim());
  const feats = (prop.featureList ?? []).map((f) => f.label?.trim()).filter((s): s is string => !!s);
  if (feats.length) parts.push(`SCHEDA: ${feats.join(' · ')}`);
  const desc = parts.join('\n');
  return desc || null;
}

/** Mappa un risultato Immobiliare grezzo in Listing. Esportata per i test. */
export function mapResult(r: ImmResult): Listing | null {
  const re = r.realEstate;
  const url = r.seo?.url;
  if (!re || !url || re.id == null) return null;
  const prop = re.properties?.[0];
  const photo = prop?.multimedia?.photos?.[0]?.urls;
  const thumb = photo ? photo.large ?? photo.medium ?? photo.small ?? Object.values(photo)[0] : null;

  return {
    source: 'immobiliare',
    id: String(re.id),
    url,
    title: re.title ?? 'Annuncio Immobiliare',
    price: re.price?.value ?? null,
    rooms: firstDigits(prop?.rooms),
    sizeSqm: firstDigits(prop?.surface),
    zone: prop?.location?.microzone ?? prop?.location?.locality ?? null,
    thumb: thumb ?? null,
    desc: buildDesc(prop),
    geo: immGeo(prop?.location),
    advertiser: immAdvertiser(re.advertiser),
    ...immListFacts(prop),
  };
}

/** «Arredato», «Non arredato», «Parzialmente arredato» fra le etichette dell'elenco. */
export function immListFacts(prop: ImmProperty | undefined): Pick<Listing, 'facts'> {
  const labels = (prop?.featureList ?? []).map((f) => f.label?.trim().toLowerCase() ?? '');
  const arredato = labels.some((l) => /^parzialmente arredat/.test(l)) ? 'parziale'
    : labels.some((l) => /^non arredat/.test(l)) ? 'no'
    : labels.some((l) => /^arredat/.test(l)) ? 'sì' : undefined;
  return arredato ? { facts: { arredato } } : {};
}

/**
 * Chi pubblica. Solo il caso visto dal vivo: un'agenzia dichiarata. Un privato non l'abbiamo mai
 * visto in questi dati, quindi senza agenzia si lascia decidere all'AI (`null`), non si indovina.
 */
export function immAdvertiser(a: NonNullable<ImmResult['realEstate']>['advertiser']): Listing['advertiser'] {
  const ag = a?.agency;
  if (ag?.type !== 'agency') return null;
  return { company: true, name: ag.displayName?.trim() || null };
}

/**
 * Coordinate della scheda. Verificato dal vivo (26/11): 4 decimali (~10 m) più il nome della via,
 * `marker: "marker"`. Senza via o con un marker diverso (area approssimata) vale come quartiere.
 */
export function immGeo(loc: ImmProperty['location']): GeoPoint | null {
  const lat = Number(loc?.latitude);
  const lng = Number(loc?.longitude);
  if (!loc || !Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return null;
  const precise = Boolean(loc.address?.trim()) && (loc.marker == null || loc.marker === 'marker');
  return { lat, lng, precision: precise ? 'street' : 'zone', source: 'portal' };
}

/** Le query Next possono cambiare ordine: cerca la lista esplicita dei risultati. */
export function parseNextData(data: ImmNextData | null): Listing[] {
  const queries = data?.props?.pageProps?.dehydratedState?.queries;
  const results = Array.isArray(queries)
    ? queries.find((q) => Array.isArray(q?.state?.data?.results))?.state?.data?.results
    : undefined;
  if (!Array.isArray(results)) throw new Error('immobiliare: results assente o non valida (struttura cambiata o blocco silenzioso)');
  const listings = results.map((r) => r && typeof r === 'object' ? mapResult(r) : null)
    .filter((l): l is Listing => l !== null);
  if (results.length && !listings.length) throw new Error('immobiliare: lista presente ma nessun annuncio riconosciuto (struttura cambiata)');
  return listings;
}

export const immobiliare: Source & { pageUrl(p: SearchProfile, n: number): string } = {
  name: 'immobiliare',
  area: true,

  buildUrl(p) {
    const base = `https://www.immobiliare.it/${cityPath(p.city, 'immobiliare', p.contratto)}`;
    const q = new URLSearchParams({ criterio: 'dataModifica', ordine: 'desc' });
    if (p.maxPrice) q.set('prezzoMassimo', String(p.maxPrice));
    // Verificato dal vivo (26/11): con 1-2 locali i risultati di Torino ≤700 € passano da 682 a 495,
    // tutti mono/bilo. Una pagina di 25 annunci ne contiene così molti più di utili.
    if (p.minRooms) q.set('localiMinimo', String(p.minRooms));
    if (p.maxRooms) q.set('localiMassimo', String(p.maxRooms));
    // Verificato dal vivo il 09/12: `noAgenzie=1` mette i privati in testa, poi le agenzie (non le
    // toglie). La scansione si ferma alla prima pagina con un'agenzia (`stopWhen`).
    if (p.privati) q.set('noAgenzie', '1');
    // 1.17.0, verificato dal vivo l'11/12: `vrt=lat,lng;lat,lng;…` = cerca solo nel disegno (Torino
    // ≤825 € bilocali da 447 a 51, tutti dentro). Scritto a mano: col `%3B` di URLSearchParams non è provato.
    const vrt = p.area ? `&vrt=${p.area.map(([lat, lng]) => `${lat},${lng}`).join(';')}` : '';
    return `${base}?${q.toString()}${vrt}`;
  },

  /** Verificato dal vivo il 06/12: `&pag=2` = seconda pagina, 25 annunci l'una. */
  pageUrl(p: SearchProfile, n: number) {
    return n > 1 ? `${this.buildUrl(p)}&pag=${n}` : this.buildUrl(p);
  },

  async fetch(p, ctx, opts) {
    const page = await ctx.newPage();
    try {
      const listings = await paginate(async (n) => {
        const res = await gotoResilient(page, immobiliare.pageUrl(p, n));
        // Oltre l'ultima pagina Immobiliare risponde 404 (visto il 06/12, pag=9 di 8): fine dei risultati.
        if (n > 1 && res?.status() === 404) return [];
        await page.waitForTimeout(1200);
        await assertNotBlocked(page); // blocco anti-bot → errore esplicito, non "0 risultati"
        const data = await readNextData<ImmNextData>(page);
        if (!data) throw new Error('immobiliare: __NEXT_DATA__ assente (struttura cambiata o blocco silenzioso)');
        return parseNextData(data);
      }, opts);
      // Spese, testo completo e contratto non sono nell'elenco (verificato il 06/12 e il 09/12): solo
      // nella scheda. Si apre per i nuovi che arrivano all'AI (de Canal 31: 500 + 100 di spese).
      const targets = opts?.wantsDetail ? listings.filter((l) => opts.wantsDetail!(l)) : [];
      for (const l of targets) {
        if (opts?.signal?.aborted) break; // le schede non lette le recupera la scansione dopo
        const text = await readImmobiliareDetail(page, l.url, l.desc, l).catch(() => null); // non letta: alla prossima
        if (text) {
          l.desc = text;
          l.detailRead = true;
        }
      }
      return listings;
    } finally {
      await page.close();
    }
  },
};

type ImmDetailEstate = { contractValue?: unknown; properties?: Record<string, unknown>[] };

type ImmMedia = Array<{ urls?: Record<string, string | null> }>;
const bigUrl = (m: { urls?: Record<string, string | null> }): string | null => m.urls?.large ?? m.urls?.medium ?? null;

/**
 * Foto in grande, planimetrie e piano dalla pagina dell'annuncio (verificato dal vivo il 09/12:
 * `multimedia.photos` 12-55 con `urls.large`, `multimedia.floorplans` a parte, `floor.value`
 * «4°, con ascensore»). L'elenco ha solo le foto piccole e niente planimetrie.
 */
export function immobiliareMedia(re: ImmDetailEstate | undefined): Pick<Listing, 'photoUrls' | 'floorplanUrls' | 'facts'> {
  const prop = re?.properties?.[0] as { multimedia?: { photos?: ImmMedia; floorplans?: ImmMedia }; floor?: { value?: unknown } } | undefined;
  const out: Pick<Listing, 'photoUrls' | 'floorplanUrls' | 'facts'> = {};
  const photos = (prop?.multimedia?.photos ?? []).map(bigUrl).filter((u): u is string => !!u);
  const plans = (prop?.multimedia?.floorplans ?? []).map(bigUrl).filter((u): u is string => !!u);
  if (photos.length) out.photoUrls = photos;
  if (plans.length) out.floorplanUrls = plans;
  if (typeof prop?.floor?.value === 'string' && prop.floor.value.trim()) out.facts = { piano: prop.floor.value.trim() };
  return out;
}

/**
 * Il testo dell'annuncio dalla sua pagina: contratto, testo completo, costi. L'elenco ha solo il
 * riassunto (~110 caratteri): il 09/12 via Piazzi 16 era votata senza sapere «CONTRATTO PER
 * STUDENTI» né «Affitto, transitorio», scritti solo qui (`detailData.realEstate`, verificato dal vivo).
 * Il contratto va in testa: l'AI legge solo l'inizio (`DESC_MAX`) e il testo da solo può superarlo.
 */
export function immobiliareDetailText(re: ImmDetailEstate | undefined, listDesc: string | null | undefined): string | null {
  const prop = re?.properties?.[0];
  if (!prop) return null;
  const base = (listDesc ?? '').split('\n').filter((l) => !l.startsWith('COSTI:')).join('\n').trim();
  const contract = typeof re?.contractValue === 'string' && re.contractValue.trim() ? `CONTRATTO: ${re.contractValue.trim()}` : '';
  const full = typeof prop.description === 'string' ? prop.description.trim() : '';
  const text = full && !base.includes(full) ? full : '';
  const costi = immobiliareCosts(prop) ?? NO_COSTS;
  return [contract, base, text, costi].filter(Boolean).join('\n');
}

/**
 * La pagina di un annuncio: testo completo, contratto e la riga «COSTI:» (spese, riscaldamento,
 * disponibilità; `NO_COSTS` se la scheda non le indica). Se non si legge, lancia.
 */
export async function readImmobiliareDetail(page: Page, url: string, listDesc: string | null | undefined, into?: Listing): Promise<string> {
  const res = await gotoResilient(page, url);
  await page.waitForTimeout(800);
  // Prima i dati, poi il codice: Immobiliare risponde 403 con l'annuncio completo (la prima pagina di
  // una sessione, visto il 09/12), e scartarla per il codice fermava la lettura dopo tre di fila.
  const d = await readNextData<{ props?: { pageProps?: { detailData?: { realEstate?: ImmDetailEstate } } } }>(page);
  const estate = d?.props?.pageProps?.detailData?.realEstate;
  const text = immobiliareDetailText(estate, listDesc);
  if (text) {
    // Foto e planimetrie insieme al testo: la pagina si apre una volta sola.
    if (into) {
      const media = immobiliareMedia(estate);
      Object.assign(into, { ...media, ...(media.facts ? { facts: { ...into.facts, ...media.facts } } : {}), mediaRead: true });
    }
    return text;
  }
  await assertListingPage(page, 'immobiliare', res); // tolto → GoneError, altri errori col codice HTTP
  await assertNotBlocked(page);
  throw new Error('immobiliare: scheda senza dati');
}

/** Le righe dei costi di Immobiliare in coda alla descrizione: l'AI ne fa spese e disponibilità. */
export function immobiliareCosts(prop: Record<string, unknown> | undefined): string | null {
  if (!prop) return null;
  const costs = (prop.costs ?? {}) as Record<string, unknown>;
  const out: string[] = [];
  if (typeof costs.condominiumExpenses === 'string') out.push(`Spese condominiali: ${costs.condominiumExpenses}`);
  if (typeof costs.heatingExpenses === 'string') out.push(`Spese riscaldamento: ${costs.heatingExpenses}`);
  const deposit = costs.deposit ?? prop.deposit;
  if (typeof deposit === 'string') out.push(`Cauzione: ${deposit}`);
  const avail = prop.availability ?? costs.availability;
  if (typeof avail === 'string') out.push(avail);
  return out.length ? `COSTI: ${out.join(' · ')}` : null;
}

