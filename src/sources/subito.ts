import type { GeoPoint, Listing, SearchProfile, Source } from '../core/types.js';
import { SUBITO_IMG_RULE } from '../core/img-fetch.js';
import { gotoResilient, assertNotBlocked } from './page-utils.js';
import { paginate } from './paging.js';
import { readNextData } from './nextdata.js';

import { cityPath } from '../config/cities.js';

// --- mappatura item Subito (__NEXT_DATA__.props.pageProps.initialState.items.originalList) ---

interface SubitoFeatureValue {
  key?: string;
  value?: string;
}
export interface SubitoItem {
  urn?: string;
  subject?: string;
  body?: string; // descrizione libera completa
  urls?: { default?: string };
  features?: Record<string, { values?: SubitoFeatureValue[] }>;
  geo?: { town?: { value?: string }; city?: { value?: string }; map?: { latitude?: string; longitude?: string; zoom?: string } };
  images?: Array<{ cdnBaseUrl?: string }>;
  /** Visto dal vivo il 02/12: `company` true per agenzie e servizi, `shopName` il nome del negozio. */
  advertiser?: { company?: boolean; name?: string; shopName?: string };
}

function featureValue(it: SubitoItem, uri: string): SubitoFeatureValue | undefined {
  return it.features?.[uri]?.values?.[0];
}

// Il `cdnBaseUrl` grezzo del __NEXT_DATA__ non è servibile (400): serve il ?rule= che il frontend
// applica alle card. Verificato dal vivo: questo rende un'immagine 200 (anche senza referer).
// La regola vive in `core/img-fetch.ts` perché la riapplica anche chi ripara gli URL già salvati.
function subitoThumb(it: SubitoItem): string | null {
  const base = it.images?.[0]?.cdnBaseUrl;
  return base ? `${base}?rule=${SUBITO_IMG_RULE}` : null;
}

function toNum(v: string | undefined): number | null {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Descrizione = testo libero (`body`) + una riga "SCHEDA" coi campi strutturati utili. Esportata per i test. */
export function buildDesc(it: SubitoItem): string | null {
  const label = (uri: string) => featureValue(it, uri)?.value?.trim();
  const feats: string[] = [];
  const arred = label('/furnished');
  if (arred) feats.push(`Arredato: ${arred}`);
  // `/nosalesman` = l'inserzionista non vuole essere contattato da agenzie. Scritto «No agenzie»
  // l'AI lo leggeva come «è un privato», anche sugli annunci di agenzie e servizi (02/12).
  const nosales = label('/nosalesman');
  if (nosales) feats.push(`Non vuole essere contattato da agenzie: ${nosales}`);
  const asc = label('/elevator');
  if (asc) feats.push(`Ascensore: ${asc}`);
  const risc = label('/heating');
  if (risc) feats.push(`Riscaldamento: ${risc}`);
  const classe = label('/energy_class');
  if (classe) feats.push(`Classe energetica: ${classe}`);
  const cond = label('/building_condition');
  if (cond) feats.push(`Stato: ${cond}`);
  const aria = label('/air_conditioning');
  if (aria) feats.push(`Aria condizionata: ${aria}`);

  const scheda = feats.length ? `SCHEDA: ${feats.join(' · ')}` : '';
  const desc = [it.body?.trim() || '', scheda].filter(Boolean).join('\n');
  return desc || null;
}

/**
 * Le foto e la scheda di Subito, già nell'elenco (verificato dal vivo il 09/12: 3-6 foto per annuncio,
 * `/furnished` «Sì», `/floor` «2»). Subito non separa le planimetrie dalle foto.
 */
export function subitoGallery(it: SubitoItem): Pick<Listing, 'photoUrls' | 'facts'> {
  const out: Pick<Listing, 'photoUrls' | 'facts'> = {};
  const photos = (it.images ?? []).map((i) => i?.cdnBaseUrl).filter((u): u is string => !!u).map((u) => `${u}?rule=${SUBITO_IMG_RULE}`);
  if (photos.length) out.photoUrls = photos;
  const arredato = furnishedFact(featureValue(it, '/furnished')?.value);
  const piano = featureValue(it, '/floor')?.value?.trim();
  if (arredato || piano) out.facts = { ...(arredato ? { arredato } : {}), ...(piano ? { piano } : {}) };
  return out;
}

/** «Sì», «No», «Parzialmente»: solo una risposta chiara diventa un dato. */
export function furnishedFact(v: string | null | undefined): 'sì' | 'parziale' | 'no' | undefined {
  const s = v?.trim().toLowerCase() ?? '';
  if (/parzial|in parte/.test(s)) return 'parziale';
  if (/^non\b|^no\b/.test(s)) return 'no';
  if (/^s[iì](?![a-z])|^arredat/.test(s)) return 'sì';
  return undefined;
}

/** Mappa un item Subito grezzo in Listing. Esportata per i test. */
export function mapItem(it: SubitoItem): Listing | null {
  const url = it.urls?.default;
  if (!url) return null;
  const idMatch = url.match(/-(\d+)\.htm/);
  const id = idMatch ? idMatch[1] : it.urn ?? url;

  return {
    source: 'subito',
    id: String(id),
    url,
    title: it.subject ?? 'Annuncio Subito',
    price: toNum(featureValue(it, '/price')?.key),
    rooms: toNum(featureValue(it, '/room')?.key),
    sizeSqm: toNum(featureValue(it, '/size')?.key),
    zone: it.geo?.town?.value ?? it.geo?.city?.value ?? null,
    thumb: subitoThumb(it),
    desc: buildDesc(it),
    geo: subitoGeo(it),
    ...subitoGallery(it),
    advertiser: typeof it.advertiser?.company === 'boolean'
      ? { company: it.advertiser.company, name: it.advertiser.shopName?.trim() || it.advertiser.name?.trim() || null }
      : null,
  };
}

/**
 * Coordinate di Subito. Verificato dal vivo (26/11): la maggior parte degli annunci non le ha; con
 * `zoom` 13 il punto è il centro della città (inutile, e pericoloso: cadrebbe sempre nello stesso
 * posto), con zoom 18 è l'indirizzo. Si tiene solo da zoom 16 in su.
 */
export function subitoGeo(it: SubitoItem): GeoPoint | null {
  const m = it.geo?.map;
  const lat = Number(m?.latitude);
  const lng = Number(m?.longitude);
  const zoom = Number(m?.zoom);
  if (!m || !Number.isFinite(lat) || !Number.isFinite(lng) || !(zoom >= 16)) return null;
  return { lat, lng, precision: 'street', source: 'portal' };
}

interface SubitoNextData {
  props?: { pageProps?: { initialState?: { items?: { originalList?: SubitoItem[] } } } };
}

/** Lista vuota esplicita è valida; uno schema assente non significa zero annunci. */
export function parseNextData(data: SubitoNextData | null): Listing[] {
  const list = data?.props?.pageProps?.initialState?.items?.originalList;
  if (!Array.isArray(list)) throw new Error('subito: originalList assente o non valida (struttura cambiata o blocco silenzioso)');
  const listings = list.map((item) => item && typeof item === 'object' ? mapItem(item) : null)
    .filter((l): l is Listing => l !== null);
  if (list.length && !listings.length) throw new Error('subito: lista presente ma nessun annuncio riconosciuto (struttura cambiata)');
  return listings;
}

export const subito: Source & { pageUrl(p: SearchProfile, n: number): string } = {
  name: 'subito',
  privati: 'filtro', // `advt=0`, verificato il 09/12

  buildUrl(p) {
    // `cityPath` solleva se la città non è nell'elenco: prima qui nasceva
    // `https://www.subito.it/undefined`, cioè una scansione che gira e non trova mai niente.
    const base = `https://www.subito.it/${cityPath(p.city, 'subito', p.contratto)}`;
    const q = new URLSearchParams({ order: 'datedesc' }); // più recenti
    if (p.maxPrice) {
      q.set('ps', '0');
      q.set('pe', String(p.maxPrice));
    }
    // Verificato dal vivo (26/11): rs/re = locali minimi/massimi (Torino ≤700: da 356 a 201 annunci).
    if (p.minRooms) q.set('rs', String(p.minRooms));
    if (p.maxRooms) q.set('re', String(p.maxRooms));
    // Verificato dal vivo il 09/12: `advt=0` = solo privati, un filtro vero (le agenzie spariscono).
    if (p.privati) q.set('advt', '0');
    return `${base}?${q.toString()}`;
  },

  /** Verificato dal vivo il 06/12: `&o=2` = seconda pagina, 30 annunci l'una. */
  pageUrl(p: SearchProfile, n: number) {
    return n > 1 ? `${this.buildUrl(p)}&o=${n}` : this.buildUrl(p);
  },

  async fetch(p, ctx, opts) {
    const page = await ctx.newPage();
    try {
      return await paginate(async (n) => {
        await gotoResilient(page, subito.pageUrl(p, n));
        await page.waitForTimeout(1200);
        await assertNotBlocked(page); // blocco anti-bot → errore esplicito, non "0 risultati"
        const data = await readNextData<SubitoNextData>(page);
        if (!data) throw new Error('subito: __NEXT_DATA__ assente (struttura cambiata o blocco silenzioso)');
        return parseNextData(data);
      }, opts);
    } finally {
      await page.close();
    }
  },
};
