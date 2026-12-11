import type { Page } from 'playwright';
import type { GeoPoint, Listing, SearchProfile, Source } from '../core/types.js';
import { gotoResilient, assertNotBlocked, assertListingPage } from './page-utils.js';
import { paginate } from './paging.js';
import { readNextData } from './nextdata.js';
import { requireCity } from '../config/cities.js';
import { furnishedWord } from './ld.js';

/**
 * Casa.it, riscritto l'11/12 sui dati della pagina (prima leggeva le card dal DOM e sbagliava i
 * prezzi: era spento). Verificato dal vivo l'11/12:
 *
 * - `https://www.casa.it/affitto/residenziale/torino?sortType=date-desc&priceMax=800` rimanda a
 *   `/srp?tr=affitto&…&q=<codice città>&sortType=date-desc`; le pagine dopo sono `&page=N` su
 *   quell'indirizzo (oltre l'ultima HTTP 404), 20 annunci l'una;
 * - i dati sono in `window.__INITIAL_STATE__.search.list`: prezzo, m², locali, piano, testo
 *   (tagliato), via con coordinate, foto, chi pubblica con telefono;
 * - solo privati: `&publisher=privati` sull'indirizzo `/srp` (sul primo si perde nel rimando);
 * - vendita: `/vendita/residenziale/<città>`;
 * - scheda `/immobili/<id>/`: `__NEXT_DATA__.props.pageProps.pdp` col testo intero, la scheda
 *   («Arredamento: completamente arredato», «Piano: 3°»), i costi, tutte le foto; annuncio che non
 *   c'è = HTTP 404 «Pagina non trovata».
 * - Il sito ha DataDome (anti-bot): un blocco è un errore esplicito, non «0 annunci».
 */

const IMG = 'https://images-1.casa.it';

export function casaUrl(p: SearchProfile): string {
  if (p.area) {
    // 1.17.0, verificato dal vivo l'11/12 (il link che dà il sito dopo «Disegna»): `/srp/?…&geopolygon=
    // [{"polygon":[[lat,lng],…]}]` = solo nel disegno, anche con `&publisher=privati` e `&page=N`.
    const tr = p.contratto === 'vendita' ? 'vendita' : 'affitto';
    const poly = JSON.stringify([{ polygon: [...p.area, p.area[0]!] }]);
    const price = p.maxPrice ? `&price=-${p.maxPrice}` : '';
    return `https://www.casa.it/srp/?tr=${tr}&propertyTypeGroup=casa${price}&geopolygon=${encodeURIComponent(poly)}&sortType=date-desc`;
  }
  const c = requireCity(p.city);
  const q = new URLSearchParams({ sortType: 'date-desc' });
  if (p.maxPrice) q.set('priceMax', String(p.maxPrice));
  return `https://www.casa.it/${p.contratto === 'vendita' ? 'vendita' : 'affitto'}/residenziale/${c.slug}?${q.toString()}`;
}

export interface CasaItem {
  id?: number | string;
  uri?: string;
  channel?: string;
  features?: { mq?: number | string | null; rooms?: number | string | null; price?: { value?: string | number | null } | null; level?: string | null };
  description?: string | null;
  publisher?: { publisherType?: string | null; publisherTypeLabel?: string | null; publisherName?: string | null; publisherPhone?: string | null } | null;
  geoInfos?: { street?: string | null; district_name?: string | null; block_name?: string | null; city?: string | null; lat?: number | null; lon?: number | null; has_street?: boolean; show_address?: boolean } | null;
  title?: { main?: string | null } | null;
  media?: { items?: { uri?: string | null }[] } | null;
}

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(/\./g, '').replace(',', '.')) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** Chi pubblica: «Agency» con il nome; un privato non è un'agenzia. */
function publisherOf(pub: CasaItem['publisher']): { advertiser: Listing['advertiser']; phone: string | null } {
  if (!pub) return { advertiser: null, phone: null };
  const phone = pub.publisherPhone?.trim() || null;
  const kind = `${pub.publisherType ?? ''} ${pub.publisherTypeLabel ?? ''}`;
  if (!kind.trim()) return { advertiser: null, phone };
  const company = !/priv/i.test(kind);
  return { advertiser: { company, name: company ? pub.publisherName?.trim() || null : null }, phone };
}

/** Un annuncio dell'elenco. Pura, esportata per i test. */
export function mapCasaItem(it: CasaItem): Listing | null {
  const id = it.id != null ? String(it.id) : it.uri?.match(/\/immobili\/(\d+)/)?.[1];
  if (!id) return null;
  const g = it.geoInfos;
  const lat = Number(g?.lat);
  const lng = Number(g?.lon);
  // Solo con la via dichiarata e mostrata: senza, il punto è quello della zona.
  const geo: GeoPoint | null = g?.has_street && g.show_address !== false && Number.isFinite(lat) && Number.isFinite(lng)
    ? { lat, lng, precision: 'street', source: 'portal' }
    : null;
  const photos = (it.media?.items ?? []).map((m) => m?.uri).filter((u): u is string => !!u);
  const { advertiser, phone } = publisherOf(it.publisher);
  const piano = it.features?.level?.trim();
  return {
    source: 'casa',
    id,
    url: `https://www.casa.it/immobili/${id}/`,
    title: it.title?.main?.trim() || 'Annuncio Casa.it',
    price: num(it.features?.price?.value),
    rooms: num(it.features?.rooms),
    sizeSqm: num(it.features?.mq),
    zone: g?.block_name?.trim() || g?.district_name?.trim() || g?.city?.trim() || null,
    thumb: photos[0] ? `${IMG}/360x275${photos[0]}` : null,
    desc: it.description?.trim() || null,
    geo,
    advertiser,
    ...(phone ? { phone } : {}),
    ...(photos.length ? { photoUrls: photos.map((u) => `${IMG}/1200x900${u}`) } : {}),
    ...(piano ? { facts: { piano } } : {}),
    ...(it.channel === 'vendita' ? { contratto: 'vendita' as const } : {}),
  };
}

export interface CasaListPage {
  search: { list?: unknown; total?: number } | null;
  url: string;
}

/** La pagina dei risultati. Lista vuota esplicita = finiti; niente dati = pagina cambiata o blocco. */
export function parseCasaPage(raw: CasaListPage): Listing[] {
  const list = raw.search?.list;
  if (!Array.isArray(list)) throw new Error('casa: elenco assente (struttura cambiata o blocco silenzioso)');
  const listings = list.map((it) => (it && typeof it === 'object' ? mapCasaItem(it as CasaItem) : null)).filter((l): l is Listing => l !== null);
  if (list.length && !listings.length) throw new Error('casa: annunci presenti ma nessuno riconosciuto (struttura cambiata)');
  return listings;
}

type FeatureValue = string | number | boolean | null | { main?: unknown; integrative?: unknown };
interface CasaPdp {
  id?: number | string;
  channel?: string;
  propertyType?: { label?: string } | null;
  address?: { street?: string | null; zone?: string | null; town?: string | null; lat?: number | null; lon?: number | null } | null;
  price?: { value?: number | string | null } | null;
  size?: { value?: number | string | null } | null;
  rooms?: { value?: number | string | null } | null;
  description?: Record<string, { text?: string | null } | undefined> | null;
  features?: { featureLists?: { label?: string; items?: { label?: string; values?: FeatureValue[] }[] }[] } | null;
  media?: { gallery?: { mediaid?: string | null; type?: string | null }[] } | null;
  publisher?: CasaItem['publisher'];
}

/** «{main: '3°', integrative: ''}» → «3°»; «{main: {value: '400'}}» → «400». */
function featureText(v: FeatureValue): string {
  if (v == null) return '';
  if (typeof v !== 'object') return String(v);
  const main = v.main && typeof v.main === 'object' ? (v.main as { value?: unknown }).value : v.main;
  const extra = typeof v.integrative === 'string' ? v.integrative.trim() : '';
  return [main == null ? '' : String(main), extra].filter(Boolean).join(' ').trim();
}

/** L'annuncio dalla sua pagina. Pura, esportata per i test. */
export function casaFromDetail(pdp: CasaPdp | null | undefined, url: string): Listing | null {
  const id = pdp?.id != null ? String(pdp.id) : null;
  if (!pdp || !id) return null;
  const lists = pdp.features?.featureLists ?? [];
  const rows = (re: RegExp) => lists.filter((l) => re.test(l.label ?? '')).flatMap((l) => l.items ?? [])
    .map((i) => [i.label?.trim() ?? '', (i.values ?? []).map(featureText).filter(Boolean).join(', ')] as const)
    .filter(([k, v]) => k && v);
  const all = rows(/./);
  const pick = (re: RegExp) => all.find(([k]) => re.test(k))?.[1] ?? null;
  const scheda = rows(/caratteristic|stato|efficienza/i).filter(([k]) => !/^(superficie|locali)$/i.test(k)).map(([k, v]) => `${k}: ${v}`);
  const costi = rows(/costi/i).filter(([k]) => !/canone|prezzo/i.test(k)).map(([k, v]) => `${k}: ${v}`);
  const desc = pdp.description?.it?.text?.trim() ?? Object.values(pdp.description ?? {}).find((d) => d?.text)?.text?.trim() ?? null;
  const a = pdp.address;
  const lat = Number(a?.lat);
  const lng = Number(a?.lon);
  const street = a?.street?.trim() || null;
  const geo: GeoPoint | null = street && Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng, precision: 'street', source: 'portal' } : null;
  const gallery = pdp.media?.gallery ?? [];
  const photos = gallery.filter((g) => g.mediaid && !/plan/i.test(g.type ?? '')).map((g) => `${IMG}/1200x900/${g.mediaid}`);
  const plans = gallery.filter((g) => g.mediaid && /plan/i.test(g.type ?? '')).map((g) => `${IMG}/1200x900/${g.mediaid}`);
  const { advertiser, phone } = publisherOf(pdp.publisher);
  const furnished = furnishedWord(pick(/arredament|arredat/i));
  const piano = pick(/^piano$/i);
  return {
    source: 'casa',
    id,
    url,
    title: street ? `${pdp.propertyType?.label ?? 'Casa'} in ${street}` : `${pdp.propertyType?.label ?? 'Casa'}${a?.zone ? ` in ${a.zone}` : ''}`,
    price: num(pdp.price?.value),
    rooms: num(pdp.rooms?.value),
    sizeSqm: num(pdp.size?.value),
    zone: a?.zone?.trim() || a?.town?.trim() || null,
    thumb: photos[0]?.replace('/1200x900/', '/360x275/') ?? null,
    desc: [desc, scheda.length ? `SCHEDA: ${scheda.join(' · ')}` : '', costi.length ? `COSTI: ${costi.join(' · ')}` : ''].filter(Boolean).join('\n') || null,
    geo,
    advertiser,
    ...(phone ? { phone } : {}),
    ...(photos.length ? { photoUrls: photos } : {}),
    ...(plans.length ? { floorplanUrls: plans } : {}),
    ...((furnished || piano) ? { facts: { ...(furnished ? { arredato: furnished } : {}), ...(piano ? { piano } : {}) } } : {}),
    ...(pdp.channel === 'vendita' ? { contratto: 'vendita' as const } : {}),
    detailRead: true,
    mediaRead: true,
  };
}

/** Copia nell'annuncio dell'elenco quello che dice la scheda. */
export function applyCasaDetail(l: Listing, d: Listing): void {
  Object.assign(l, {
    desc: d.desc ?? l.desc,
    geo: l.geo ?? d.geo,
    detailRead: true,
    mediaRead: true,
    ...(d.photoUrls ? { photoUrls: d.photoUrls } : {}),
    ...(d.floorplanUrls ? { floorplanUrls: d.floorplanUrls } : {}),
    ...(d.facts ? { facts: { ...l.facts, ...d.facts } } : {}),
    ...(d.phone ? { phone: d.phone } : {}),
    advertiser: d.advertiser ?? l.advertiser,
  });
}

export async function readCasaDetail(page: Page, url: string): Promise<Listing> {
  const res = await gotoResilient(page, url);
  await assertListingPage(page, 'casa', res);
  await assertNotBlocked(page);
  const data = await readNextData<{ props?: { pageProps?: { pdp?: CasaPdp } } }>(page);
  const l = casaFromDetail(data?.props?.pageProps?.pdp, url);
  if (!l) throw new Error('casa: scheda senza dati');
  return l;
}

const LIST_EXPR = `(() => {
  const s = (window.__INITIAL_STATE__ || {}).search;
  return { search: s ? { list: s.list, total: s.total } : null, url: location.href };
})()`;

const withParam = (u: string, k: string, v: string): string => {
  const x = new URL(u);
  x.searchParams.set(k, v);
  return x.toString();
};

export const casa: Source = {
  name: 'casa',
  privati: 'filtro',
  area: true,

  buildUrl: casaUrl,

  async fetch(p, ctx, opts) {
    const page = await ctx.newPage();
    try {
      // L'indirizzo con la città rimanda a `/srp?…&q=<codice>`: le pagine e il filtro privati si mettono su quello.
      let base = '';
      const listings = await paginate(async (n) => {
        if (n === 1) {
          await gotoResilient(page, casaUrl(p));
          await assertNotBlocked(page);
          base = page.url();
          if (p.privati) {
            base = withParam(base, 'publisher', 'privati');
            await gotoResilient(page, base);
          }
        } else {
          const res = await gotoResilient(page, withParam(base, 'page', String(n)));
          if (res?.status() === 404) return []; // oltre l'ultima pagina
        }
        await page.waitForTimeout(600);
        await assertNotBlocked(page);
        return parseCasaPage((await page.evaluate(LIST_EXPR)) as CasaListPage);
      }, opts);
      const targets = opts?.wantsDetail ? listings.filter((l) => opts.wantsDetail!(l)) : [];
      for (const l of targets) {
        if (opts?.signal?.aborted) break;
        const d = await readCasaDetail(page, l.url).catch(() => null);
        if (d) applyCasaDetail(l, d);
      }
      return listings;
    } finally {
      await page.close();
    }
  },
};
