import type { Page } from 'playwright';
import type { GeoPoint, Listing, SearchProfile, Source } from '../core/types.js';
import { gotoResilient, assertNotBlocked, assertListingPage } from './page-utils.js';
import { mergeReports, paginate, type PageReport } from './paging.js';
import { zonesInArea } from '../core/search-area.js';
import { requireCity } from '../config/cities.js';
import { furnishedWord, ldIs, ldNodes, ldNum, ldText, type LdNode } from './ld.js';

/**
 * Wikicasa (aggiunto l'11/12, scelto da Diego dopo l'analisi di Flatsearch). Verificato dal vivo l'11/12:
 *
 * - elenco `https://www.wikicasa.it/affitto-case/torino/?Ordinamento=5&PrezzoMassimo=800`
 *   (`Ordinamento=5` = più recenti), 25 per pagina, `&p=N`; oltre l'ultima pagina HTTP 404;
 * - ogni annuncio è un `RealEstateListing` ld+json (`@graph` → `mainEntity.itemListElement`):
 *   prezzo, locali, bagni, m², indirizzo con il numero, agenzia con nome e telefono;
 * - solo agenzie (tutti gli `@id` sono `urn:wikicasa:agency:N`) e nessun filtro privati né locali:
 *   la ricerca «solo privati» non si fa, i locali li filtra l'app;
 * - scheda `/annuncio/<id>`: ld+json con testo intero e coordinate dell'indirizzo, righe «Piano»,
 *   «Contratto»…, foto nel `__NUXT_DATA__`; annuncio che non c'è = HTTP 410.
 */

/** `zonePath`: il quartiere di Wikicasa («torino/zona-santa-rita»), al posto della città. */
export function wikicasaUrl(p: SearchProfile, zonePath?: string): string {
  const c = requireCity(p.city);
  const q = new URLSearchParams({ Ordinamento: '5' });
  if (p.maxPrice) q.set('PrezzoMassimo', String(p.maxPrice));
  return `https://www.wikicasa.it/${p.contratto === 'vendita' ? 'vendita' : 'affitto'}-case/${zonePath ?? c.slug}/?${q.toString()}`;
}

export interface WikicasaZone { name: string; path: string; lat: number; lng: number }

/**
 * I quartieri della città (1.17.0). Wikicasa non ha il disegno nell'indirizzo (verificato l'11/12: la
 * mappa disegnata chiama un'API, l'URL non cambia), ma ha 24 quartieri a Torino col loro centro:
 * `/api-nuxt/place/zones?cityID=1272` → `urlPartName` «torino_zona-santa-rita», `latitude`, `longitude`.
 * Il numero della città sta nel `__NUXT_DATA__` della pagina della città. Pura sul JSON: per i test.
 */
export function wikicasaZones(json: unknown): WikicasaZone[] {
  if (!Array.isArray(json)) return [];
  return json.flatMap((z: Record<string, unknown>) => {
    const part = typeof z?.urlPartName === 'string' ? z.urlPartName : null;
    const lat = Number(z?.latitude);
    const lng = Number(z?.longitude);
    if (!part || !part.includes('_') || z.searchable === false || !Number.isFinite(lat) || !Number.isFinite(lng)) return [];
    return [{ name: String(z.zoneName ?? part), path: part.replace('_', '/'), lat, lng }];
  });
}

const ZONES_EXPR = `(async () => {
  const nd = document.getElementById('__NUXT_DATA__');
  const N = nd ? JSON.parse(nd.textContent || '[]') : [];
  const g = (x) => (typeof x === 'number' ? N[x] : x);
  const city = N.find((o) => o && typeof o === 'object' && !Array.isArray(o) && 'istatCode' in o && 'cityId' in o);
  const id = city ? g(city.cityId) : null;
  if (!id) return null;
  const r = await fetch('/api-nuxt/place/zones?cityID=' + id);
  return r.ok ? await r.json() : null;
})()`;

export interface WikicasaPlace { lat: number; lng: number; address: string | null; publishMap: boolean }

export interface WikicasaListPage {
  ld: string[];
  /** 1.17.0: la posizione per id, dal `__NUXT_DATA__` dell'elenco (`placeDto` + `publishMap`). */
  places?: Record<string, WikicasaPlace>;
  /** Il testo della card per id, con gli a capo: etichette («Novità, Arredato»), titolo, zona, testo. */
  cards: Record<string, string>;
  status: number | null;
}

export const wikicasaId = (url: string): string | null => url.match(/wikicasa\.it\/annuncio\/(\d+)/)?.[1] ?? null;

/** Etichette, zona e testo dalla card: «Novità, Arredato / € 500 / Monolocale in Via… / Crocetta, San Secondo / testo». */
export function wikicasaCard(text: string | undefined): { labels: string[]; zone: string | null; desc: string | null; title: string | null } {
  const lines = (text ?? '').split('\n').map((s) => s.trim()).filter(Boolean);
  const priceAt = lines.findIndex((s) => /€/.test(s));
  const labels = (priceAt > 0 ? lines.slice(0, priceAt) : []).flatMap((s) => s.split(',')).map((s) => s.trim()).filter((s) => s && !/^\d+$/.test(s));
  const titleAt = lines.findIndex((s, i) => i > priceAt && / in /.test(s) && s.length < 120);
  const zoneLine = titleAt >= 0 ? lines[titleAt + 1] : undefined;
  const zone = zoneLine && zoneLine.length < 80 && !/\d+\s*m2|€/.test(zoneLine) ? zoneLine : null;
  const desc = lines.find((s, i) => i > titleAt && s.length >= 80) ?? null;
  return { labels, zone, desc, title: titleAt >= 0 ? lines[titleAt]! : null };
}

function sellerOf(offers: LdNode | undefined): { advertiser: Listing['advertiser']; phone: string | null } {
  const s = offers?.seller as LdNode | undefined;
  if (!s) return { advertiser: null, phone: null };
  const phone = typeof s.telephone === 'string' && s.telephone.trim() ? s.telephone.trim() : null;
  const agency = /urn:wikicasa:agency/.test(String(s['@id'] ?? '')) || ldIs(s, 'RealEstateAgent');
  return { advertiser: agency ? { company: true, name: ldText(s.name) } : null, phone };
}

/** L'indirizzo ha una via (o un civico), non è solo il comune: «Torino Torino», «Torino, Piemonte, (10100)». */
export const hasStreet = (s: string | null | undefined): boolean =>
  // Il CAP («(10100)») non è un civico.
  !!s && /\d|\b(via|corso|c\.so|piazza|p\.zza|piazzetta|largo|strada|str\.|viale|vicolo|lungo\w*|borgo|galleria|passaggio|salita)\b/i.test(s.replace(/\(?\b\d{5}\b\)?/g, ''));

/** Il titolo senza via: il tipo e la zona («Monolocale in Vanchiglia»), mai «Torino Torino». */
function titleOf(raw: string | null, zone: string | null): string {
  const where = raw?.match(/ in (.+)$/)?.[1];
  if (raw && where && hasStreet(where)) return raw;
  const tipo = raw?.match(/^(.+?) in /)?.[1] ?? (raw && !/torino|piemonte|\(\d{5}\)/i.test(raw) ? raw : 'Casa');
  const z = zone && !/^torino$/i.test(zone.trim()) ? zone.split(',')[0]!.trim() : null;
  return z ? `${tipo} in ${z}` : tipo;
}

/** La via ha un civico (il CAP non conta): solo allora la posizione del portale è quella della casa. */
const hasCivic = (s: string | null | undefined): boolean => !!s && hasStreet(s) && /\d/.test(s.replace(/\(?\b\d{5}\b\)?/g, ''));

/** La posizione dall'elenco (1.17.0): con la mappa pubblicata e la via col civico, come per la scheda. */
export function wikicasaListGeo(pl: WikicasaPlace | undefined): GeoPoint | null {
  if (!pl || !pl.publishMap || !Number.isFinite(pl.lat) || !Number.isFinite(pl.lng) || !hasCivic(pl.address)) return null;
  return { lat: pl.lat, lng: pl.lng, precision: 'street', source: 'portal' };
}

/** Un annuncio dell'elenco: l'`item` ld+json e il testo della card. Pura, esportata per i test. */
export function mapWikicasaItem(item: LdNode, cardText?: string, geo?: GeoPoint | null): Listing | null {
  const url = typeof item.url === 'string' ? item.url.split(/[?#]/)[0]! : null;
  const id = url ? wikicasaId(url) : null;
  if (!url || !id) return null;
  const home = (item.mainEntity ?? {}) as LdNode;
  const address = (home.address ?? {}) as LdNode;
  const offers = item.offers as LdNode | undefined;
  const card = wikicasaCard(cardText);
  const street = ldText(address.streetAddress);
  const { advertiser, phone } = sellerOf(offers);
  const furnished = card.labels.some((s) => /^arredato$/i.test(s)) ? ('sì' as const) : undefined;
  return {
    source: 'wikicasa',
    id,
    url,
    // «Monolocale in Via Vespucci 53»: col nome della via il titolo dà l'indirizzo alla mappa.
    title: titleOf(card.title?.replace(/,\s*[^,]+$/, '') ?? (street ? `Casa in ${street}` : null), card.zone ?? null),
    price: ldNum(offers?.price),
    rooms: ldNum(home.numberOfRooms),
    sizeSqm: ldNum((home.floorSize as LdNode | undefined)?.value),
    zone: card.zone ?? ldText(address.addressLocality),
    thumb: typeof item.image === 'string' ? item.image : null,
    desc: card.desc,
    advertiser,
    // Con la posizione già dall'elenco le regole (area) decidono prima di aprire la scheda: l'11/12
    // Wikicasa ne apriva 171 su 174, quasi tutte di case fuori area.
    ...(geo ? { geo } : {}),
    ...(phone ? { phone } : {}),
    ...(furnished ? { facts: { arredato: furnished } } : {}),
  };
}

/** La pagina dei risultati. 404 = oltre l'ultima pagina; niente ld+json = pagina cambiata o blocco. */
export function parseWikicasaPage(raw: WikicasaListPage, n = 1): Listing[] {
  if (n > 1 && raw.status === 404) return [];
  const list = ldNodes(raw.ld)
    .map((x) => (x.mainEntity as LdNode | undefined)?.itemListElement)
    .find((x): x is LdNode[] => Array.isArray(x));
  if (!list) throw new Error('wikicasa: elenco assente (struttura cambiata o blocco silenzioso)');
  const listings = list.map((e) => {
    if (!e?.item) return null;
    const id = wikicasaId(String((e.item as LdNode).url ?? '')) ?? '';
    return mapWikicasaItem(e.item as LdNode, raw.cards[id], wikicasaListGeo(raw.places?.[id]));
  })
    .filter((l): l is Listing => l !== null);
  if (list.length && !listings.length) throw new Error('wikicasa: annunci presenti ma nessuno riconosciuto (struttura cambiata)');
  return listings;
}

/**
 * Le foto dal `__NUXT_DATA__` della scheda: è un array in cui gli oggetti puntano ai valori per
 * indice. Le immagini sono `{position, imageTypeId, sha, …}`; l'indirizzo è quello dell'ld+json
 * (`https://images.wk-cdn.it/<sha>//original`). Pura, esportata per i test.
 */
export function wikicasaImages(nuxt: unknown): { photos: string[]; plans: string[] } {
  const arr = Array.isArray(nuxt) ? nuxt : [];
  const at = (i: unknown) => (typeof i === 'number' ? arr[i] : undefined);
  const found: { pos: number; sha: string; type: unknown }[] = [];
  const seen = new Set<string>();
  for (const v of arr) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const o = v as Record<string, unknown>;
    if (!('sha' in o) || !('imageTypeId' in o)) continue;
    const sha = at(o.sha);
    if (typeof sha !== 'string' || !/^[a-f0-9]{40,}$/.test(sha) || seen.has(sha)) continue;
    seen.add(sha);
    const pos = Number(at(o.position));
    found.push({ pos: Number.isFinite(pos) ? pos : 999, sha, type: at(o.imageTypeId) });
  }
  found.sort((a, b) => a.pos - b.pos);
  // L'altra forma della pagina (vista l'11/12, annuncio 26713153): niente oggetti con `sha`, ma gli
  // URL interi `images.wk-cdn.it/<sha>/webp/<taglia>.webp`, una foto dopo l'altra nell'ordine della
  // galleria (cinque taglie per foto). Si prende lo sha di ognuna, nell'ordine.
  if (!found.length) {
    for (const v of arr) {
      const m = typeof v === 'string' ? v.match(/^https:\/\/images\.wk-cdn\.it\/([a-f0-9]{40,})\//) : null;
      if (!m || seen.has(m[1]!)) continue;
      seen.add(m[1]!);
      found.push({ pos: found.length, sha: m[1]!, type: 1 });
    }
  }
  const url = (sha: string) => `https://images.wk-cdn.it/${sha}//original`;
  // L'11/12 tutte le immagini viste avevano `imageTypeId` 1: le planimetrie, se hanno un tipo loro,
  // non sono ancora state viste. Tutte foto finché non si sa.
  return { photos: found.map((f) => url(f.sha)), plans: [] };
}

const MONTHS = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];

/** «11 dic 2026» → ISO a mezzogiorno. */
export function itShortDateIso(s: string | null | undefined): string | null {
  const m = s?.trim().toLowerCase().match(/^(\d{1,2})\s+([a-z]{3})[a-z]*\.?\s+(\d{4})$/);
  const month = m ? MONTHS.indexOf(m[2]!) : -1;
  if (!m || month < 0) return null;
  return new Date(Date.UTC(Number(m[3]), month, Number(m[1]), 12)).toISOString();
}

export interface WikicasaDetailRaw {
  ld: string[];
  /** Righe della scheda: «Piano» → «7° piano», «Contratto» → «Affitto»… */
  pairs: [string, string][];
  /** Etichette in cima («Arredato», «Novità»). */
  labels: string[];
  nuxt: string | null;
}

/** L'annuncio dalla sua pagina. Pura, esportata per i test. */
export function wikicasaFromDetail(raw: WikicasaDetailRaw, url: string): Listing | null {
  const id = wikicasaId(url);
  const n = ldNodes(raw.ld).find((x) => ldIs(x, 'RealEstateListing') && wikicasaId(String(x.url ?? '')) === id);
  if (!n || !id) return null;
  const base = mapWikicasaItem({ ...n, url: `https://www.wikicasa.it/annuncio/${id}` });
  if (!base) return null;
  const home = (n.mainEntity ?? {}) as LdNode;
  const g = home.geo as LdNode | undefined;
  const lat = Number(g?.latitude);
  const lng = Number(g?.longitude);
  const address = (home.address ?? {}) as LdNode;
  const street = ldText(address.streetAddress);
  const geo: GeoPoint | null = g && Number.isFinite(lat) && Number.isFinite(lng) && hasCivic(street)
    ? { lat, lng, precision: 'street', source: 'portal' }
    : null;
  const pair = (re: RegExp) => raw.pairs.find(([k]) => re.test(k))?.[1]?.trim() || null;
  const piano = pair(/^piano$/i);
  const contratto = pair(/^contratto$/i);
  const arredatoPair = pair(/^arredat/i);
  const furnished = furnishedWord(arredatoPair) ?? (raw.labels.some((s) => /^arredato$/i.test(s.trim())) ? 'sì' : undefined);
  // Le righe utili all'AI: niente riferimenti interni, prezzo e dati che l'annuncio ha già.
  const scheda = raw.pairs
    .filter(([k, v]) => k && v && !/^(contratto|prezzo.*|superficie|locali|tipologia|rif\..*|data annuncio)$/i.test(k) && k.length < 40 && v.length < 80)
    .map(([k, v]) => `${k}: ${v.replace(/\s+/g, ' ')}`);
  const spese = pair(/spese/i);
  let images = { photos: [] as string[], plans: [] as string[] };
  try {
    images = wikicasaImages(raw.nuxt ? JSON.parse(raw.nuxt) : null);
  } catch {
    /* dati della pagina rotti: niente foto, il resto vale */
  }
  const full = ldText(n.description);
  const tipologia = pair(/^tipologia$/i) ?? 'Casa';
  const posted = itShortDateIso(pair(/^data annuncio$/i));
  return {
    ...base,
    ...(posted ? { postedAt: posted } : {}),
    // «Appartamento in Via Barletta 98»: il tipo dalla scheda, la via dall'ld+json (per la mappa).
    // Senza via (solo il comune, 11/12) il titolo dice il tipo e la zona.
    title: hasStreet(street) ? `${tipologia} in ${street}` : titleOf(tipologia, base.zone ?? null),
    desc: [contratto ? `CONTRATTO: ${contratto}` : '', full, scheda.length ? `SCHEDA: ${scheda.join(' · ')}` : '', spese ? `COSTI: ${spese}` : ''].filter(Boolean).join('\n') || null,
    geo,
    ...(images.photos.length ? { photoUrls: images.photos, thumb: base.thumb ?? images.photos[0]! } : {}),
    ...(images.plans.length ? { floorplanUrls: images.plans } : {}),
    ...((furnished || piano) ? { facts: { ...(furnished ? { arredato: furnished } : {}), ...(piano ? { piano } : {}) } } : {}),
    detailRead: true,
    mediaRead: true,
  };
}

const LIST_EXPR = `(() => {
  const ld = Array.from(document.querySelectorAll('script[type="application/ld+json"]')).map((s) => s.textContent || '');
  const cards = {};
  for (const a of Array.from(document.querySelectorAll('a[href*="/annuncio/"]'))) {
    const m = (a.getAttribute('href') || '').match(/\\/annuncio\\/(\\d+)/);
    if (!m || cards[m[1]]) continue;
    let el = a;
    for (let i = 0; i < 8 && el && !/€/.test(el.innerText || ''); i++) el = el.parentElement;
    cards[m[1]] = ((el && el.innerText) || '').slice(0, 1500);
  }
  const places = {};
  try {
    const nd = document.getElementById('__NUXT_DATA__');
    const N = nd ? JSON.parse(nd.textContent || '[]') : [];
    const g = (x) => (typeof x === 'number' ? N[x] : x);
    for (const o of N) {
      if (!o || typeof o !== 'object' || Array.isArray(o) || !('realEstateID' in o) || !('placeDto' in o)) continue;
      const pl = g(o.placeDto);
      if (!pl || typeof pl !== 'object') continue;
      places[String(g(o.realEstateID))] = { lat: Number(g(pl.latitude)), lng: Number(g(pl.longitude)), address: g(o.address) ?? null, publishMap: g(o.publishMap) === true };
    }
  } catch (e) {}
  return { ld, cards, places };
})()`;

const DETAIL_EXPR = `(() => {
  const ld = Array.from(document.querySelectorAll('script[type="application/ld+json"]')).map((s) => s.textContent || '');
  const pairs = [];
  for (const p of Array.from(document.querySelectorAll('p.tw-text-12'))) {
    const k = (p.innerText || '').trim();
    const v = p.nextElementSibling ? (p.nextElementSibling.innerText || '').trim() : '';
    if (k) pairs.push([k, v]);
  }
  const labels = Array.from(document.querySelectorAll('span, div')).filter((e) => e.children.length === 0 && /^(Arredato|Novità|Ribassato)$/i.test((e.textContent || '').trim())).slice(0, 10).map((e) => (e.textContent || '').trim());
  const nd = document.getElementById('__NUXT_DATA__');
  return { ld, pairs, labels, nuxt: nd ? nd.textContent : null };
})()`;

/** Copia nell'annuncio dell'elenco quello che dice la scheda. */
export function applyWikicasaDetail(l: Listing, d: Listing): void {
  Object.assign(l, {
    desc: d.desc ?? l.desc,
    geo: d.geo ?? l.geo,
    // La via dalla scheda (titolo «Appartamento in Via X 5»); senza via resta quello dell'elenco, con la zona.
    title: / in /.test(d.title) ? d.title : l.title,
    detailRead: true,
    mediaRead: true,
    ...(d.photoUrls ? { photoUrls: d.photoUrls } : {}),
    ...(d.floorplanUrls ? { floorplanUrls: d.floorplanUrls } : {}),
    ...(d.facts ? { facts: { ...l.facts, ...d.facts } } : {}),
    ...(d.phone ? { phone: d.phone } : {}),
    advertiser: d.advertiser ?? l.advertiser,
  });
}

export async function readWikicasaDetail(page: Page, url: string): Promise<Listing> {
  const res = await gotoResilient(page, url);
  await assertListingPage(page, 'wikicasa', res);
  await assertNotBlocked(page);
  const raw = (await page.evaluate(DETAIL_EXPR)) as WikicasaDetailRaw;
  const l = wikicasaFromDetail(raw, url);
  if (!l) throw new Error('wikicasa: scheda senza dati');
  return l;
}

export const wikicasa: Source & { pageUrl(p: SearchProfile, n: number): string } = {
  name: 'wikicasa',
  privati: 'no',
  area: true,

  buildUrl: wikicasaUrl,

  pageUrl(p: SearchProfile, n: number) {
    return n > 1 ? `${wikicasaUrl(p)}&p=${n}` : wikicasaUrl(p);
  },

  async fetch(p, ctx, opts) {
    const page = await ctx.newPage();
    try {
      const readList = (zonePath?: string) => (n: number) => async (): Promise<Listing[]> => {
        const url = wikicasaUrl(p, zonePath);
        const res = await gotoResilient(page, n > 1 ? `${url}&p=${n}` : url);
        if (n > 1 && res?.status() === 404) return [];
        await page.waitForTimeout(600);
        await assertNotBlocked(page);
        const raw = (await page.evaluate(LIST_EXPR)) as Omit<WikicasaListPage, 'status'>;
        return parseWikicasaPage({ ...raw, status: res?.status() ?? null }, n);
      };
      // Con l'area: i quartieri il cui centro cade vicino (`zonesInArea`), una lettura ciascuno. Senza
      // quartieri trovati (API cambiata) si legge la città intera, come prima: mai meno annunci.
      let zones: WikicasaZone[] = [];
      if (p.area) {
        await gotoResilient(page, wikicasaUrl(p));
        await assertNotBlocked(page);
        zones = zonesInArea(wikicasaZones(await page.evaluate(ZONES_EXPR).catch(() => null)), p.area);
      }
      let listings: Listing[];
      if (zones.length) {
        const reports: PageReport[] = [];
        const byId = new Map<string, Listing>();
        for (const z of zones) {
          if (opts?.signal?.aborted) break;
          const read = readList(z.path);
          // Un quartiere che non si apre non fa perdere gli altri: l'errore resta nel resoconto.
          const got = await paginate((n) => read(n)(), { ...opts, report: (r) => reports.push(r) })
            .catch((e: Error) => (reports.push({ pages: 0, stop: 'error', error: `${z.name}: ${e.message}` }), [] as Listing[]));
          for (const l of got) if (!byId.has(l.id)) byId.set(l.id, l);
        }
        // Nessun quartiere letto = la ricerca è fallita, come quando non si apre la città.
        if (reports.length && reports.every((r) => r.stop === 'error' && r.pages === 0)) throw new Error(reports[0]!.error ?? 'wikicasa: quartieri non letti');
        opts?.report?.(mergeReports(reports));
        listings = [...byId.values()];
      } else {
        const read = readList();
        listings = await paginate((n) => read(n)(), opts);
      }
      const targets = opts?.wantsDetail ? listings.filter((l) => opts.wantsDetail!(l)) : [];
      for (const l of targets) {
        if (opts?.signal?.aborted) break;
        const d = await readWikicasaDetail(page, l.url).catch(() => null);
        if (d) applyWikicasaDetail(l, d);
      }
      return listings;
    } finally {
      await page.close();
    }
  },
};
