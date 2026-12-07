import type { Page } from 'playwright';
import type { GeoPoint, Listing, SearchProfile, Source } from '../core/types.js';
import { gotoResilient, assertNotBlocked, NO_COSTS } from './page-utils.js';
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
  };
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

  buildUrl(p) {
    const base = `https://www.immobiliare.it/${cityPath(p.city, 'immobiliare')}`;
    const q = new URLSearchParams({ criterio: 'dataModifica', ordine: 'desc' });
    if (p.maxPrice) q.set('prezzoMassimo', String(p.maxPrice));
    // Verificato dal vivo (26/11): con 1-2 locali i risultati di Torino ≤700 € passano da 682 a 495,
    // tutti mono/bilo. Una pagina di 25 annunci ne contiene così molti più di utili.
    if (p.minRooms) q.set('localiMinimo', String(p.minRooms));
    if (p.maxRooms) q.set('localiMassimo', String(p.maxRooms));
    return `${base}?${q.toString()}`;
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
      // Le spese condominiali non sono nell'elenco (verificato il 06/12): solo nella scheda. Si apre per
      // i nuovi che arrivano all'AI, così il budget «tutto compreso» le conta (de Canal 31: 500 + 100).
      const targets = opts?.wantsDetail ? listings.filter((l) => opts.wantsDetail!(l)) : [];
      for (const l of targets) {
        if (opts?.signal?.aborted) break; // le schede non lette le recupera la scansione dopo
        const costi = await readImmobiliareCosts(page, l.url).catch(() => null); // non letta: spese da chiedere
        if (costi) l.desc = [l.desc, costi].filter(Boolean).join('\n');
      }
      return listings;
    } finally {
      await page.close();
    }
  },
};

/**
 * La riga «COSTI:» dalla scheda di un annuncio (spese, riscaldamento, disponibilità). Se la scheda
 * non le indica torna `NO_COSTS`, così non si riapre a ogni scansione; se non si legge, lancia.
 */
export async function readImmobiliareCosts(page: Page, url: string): Promise<string> {
  await gotoResilient(page, url);
  await page.waitForTimeout(800);
  await assertNotBlocked(page);
  const d = await readNextData<{ props?: { pageProps?: { detailData?: { realEstate?: { properties?: Record<string, unknown>[] } } } } }>(page);
  const prop = d?.props?.pageProps?.detailData?.realEstate?.properties?.[0];
  if (!prop) throw new Error('immobiliare: scheda senza dati');
  return immobiliareCosts(prop) ?? NO_COSTS;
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

