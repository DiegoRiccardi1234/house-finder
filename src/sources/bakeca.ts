import type { Page } from 'playwright';
import type { GeoPoint, Listing, SearchProfile, Source } from '../core/types.js';
import { gotoResilient, assertNotBlocked, assertListingPage, BlockedError } from './page-utils.js';
import type { Response } from 'playwright';
import { paginate } from './paging.js';
import { requireCity } from '../config/cities.js';
import { furnishedWord, itDateIso, ldIs, ldNodes, ldNum, ldText, roomsFromWord, type LdNode } from './ld.js';

/**
 * Bakeca (aggiunto l'11/12, scelto da Diego dopo l'analisi di Flatsearch): annunci di privati che
 * altrove non ci sono (corso Unione Sovietica 450 €). Ma a Torino l'85% degli affitti (11/12) è di tre
 * servizi a pagamento (Torino Locazioni, Inquilino Diretto, Finalmente Casa), che `core/contact.ts`
 * riconosce da quello che scrivono su Subito. Verificato dal vivo l'11/12:
 *
 * - elenco `https://torino.bakeca.it/annunci/offro-casa/luogo/torino/affittoimmobile/0-800/tipoimmobile/bilocale/`
 *   (la città; senza `luogo` la provincia), più recenti in testa, 25 per pagina, `/page/N/`; oltre l'ultima pagina
 *   rimanda a `…/nope/true/` con la prima;
 * - ogni annuncio è un `Product` ld+json: id, link, titolo, prezzo, foto, chi pubblica (`Person` =
 *   privato, `RealEstateAgent` = agenzia col nome), testo tagliato («…»); m² e tipo solo nella card;
 * - in testa fino a 7 annunci «PREMIUM» fuori ordine: non fermano lo stop (non sono «già visti»
 *   finché non lo sono tutti quelli della pagina, vedi `paginate`);
 * - solo privati: `/inserzionistacase/privato/`, filtro vero (47 a Torino);
 * - vendita: `/annunci/vendita-case/prezzoimmobile/0-{max}/`;
 * - scheda: testo intero, foto (`photo[]`), telefono di chi pubblica, «Inserzionista», «Arredato»,
 *   «Quartiere», «Pubblicato il»; annuncio tolto = HTTP 410 (che mostra 20 annunci suggeriti!).
 * - Coordinate: l'ld+json mette il centro città (45.070602, 7.68671) quando l'indirizzo non c'è; la
 *   mappa della scheda (`render({ latitude, longitude })`) c'è solo quando è preciso. Si usa quella.
 */

/**
 * Tipo di casa di Bakeca per numero di locali, col nome che usano i link del sito
 * (`tipoimmobile/bilocale/`). Il codice numerico del modulo (`tipoimmobile/52/`) nel percorso viene
 * ignorato: l'11/12 dava 888 annunci con trilocali e ville sia con 50 sia con 52; col nome 202
 * monolocali e 314 bilocali, 25 bilocali su 25 in pagina.
 */
const ROOM_TYPES: Record<number, string> = { 1: 'monolocale', 2: 'bilocale', 3: 'trilocale', 4: 'quadrilocale', 5: 'cinque-o-piu-locali' };

/** Il sottodominio della città: «torino», «reggioemilia», «laquila» (senza trattini). */
export const bakecaHost = (citySlug: string): string => `${requireCity(citySlug).slug.replace(/-/g, '')}.bakeca.it`;

/**
 * `luogo/torino/` = la città sola: senza, il sottodominio dà la provincia (Torino bilocali ≤833 €:
 * 888 in città contro 1060 con Collegno, Rivoli, Settimo…, 11/12). Verificato su Torino; per una
 * città dove il nome non va bene la pagina risponde 404 e `fetch` riprova senza (`city: false`).
 */
export function bakecaUrl(p: SearchProfile, city = true): string {
  const sale = p.contratto === 'vendita';
  const parts = [`https://${bakecaHost(p.city)}/annunci/${sale ? 'vendita-case' : 'offro-casa'}/`];
  if (city) parts.push(`luogo/${requireCity(p.city).slug}/`);
  if (p.maxPrice) parts.push(`${sale ? 'prezzoimmobile' : 'affittoimmobile'}/0-${p.maxPrice}/`);
  if (p.privati) parts.push('inserzionistacase/privato/');
  // Un tipo solo: più tipi insieme («monolocale-bilocale») il sito li ignora (888, tutti). Con più
  // tipi niente filtro: i locali li controlla l'app (`matches`), con qualche pagina in più.
  if (p.minRooms && p.maxRooms && p.minRooms === p.maxRooms && ROOM_TYPES[p.minRooms]) parts.push(`tipoimmobile/${ROOM_TYPES[p.minRooms]}/`);
  return parts.join('');
}

export interface BakecaCard {
  text: string;
  premium: boolean;
}

export interface BakecaListPage {
  ld: string[];
  cards: Record<string, BakecaCard>;
  url: string;
}

/** L'id di Bakeca dal link: l'ultimo pezzo dopo il trattino («…-corso-unione-767a301377730»). */
export const bakecaId = (url: string): string | null => url.match(/\/dettaglio\/[^/?#]+\/[^?#]*-([a-z0-9]{8,})(?:[/?#]|$)/i)?.[1] ?? null;

const isProduct = (n: LdNode): boolean => ldIs(n, 'Product') && typeof n.url === 'string' && n.url.includes('/dettaglio/');

function sellerOf(n: LdNode): { advertiser: Listing['advertiser']; phone: string | null } {
  const s = (n.offers as LdNode | undefined)?.seller as LdNode | undefined;
  if (!s) return { advertiser: null, phone: null };
  const phone = typeof s.telephone === 'string' && s.telephone.trim() ? s.telephone.trim() : null;
  if (ldIs(s, 'Person')) return { advertiser: { company: false, name: null }, phone };
  return { advertiser: { company: true, name: ldText(s.name) }, phone };
}

/** Un annuncio dell'elenco (ld+json + testo della card). Pura, esportata per i test. */
export function mapBakecaItem(n: LdNode, card?: BakecaCard): Listing | null {
  const url = typeof n.url === 'string' ? n.url.split(/[?#]/)[0]! : null;
  const id = (typeof n.productID === 'string' && n.productID) || (url ? bakecaId(url) : null);
  if (!url || !id) return null;
  const text = card?.text ?? '';
  // Dopo il prezzo la card dice «Torino 48 mq . Bilocale»: prima c'è il titolo, che può dire altro.
  const tail = text.slice(Math.max(0, text.indexOf('€')));
  const sqm = Number(tail.match(/(\d+)\s*mq\b/i)?.[1]);
  const { advertiser, phone } = sellerOf(n);
  const address = n.address as LdNode | undefined;
  const sale = /Sell/i.test(String((n.offers as LdNode | undefined)?.businessFunction ?? ''));
  const postedAt = itDateIso(text);
  return {
    source: 'bakeca',
    id,
    url,
    title: ldText(n.name) ?? 'Annuncio Bakeca',
    price: ldNum((n.offers as LdNode | undefined)?.price),
    rooms: roomsFromWord(tail) ?? roomsFromWord(ldText(n.name)),
    sizeSqm: Number.isFinite(sqm) && sqm > 0 ? sqm : null,
    zone: ldText(address?.addressLocality),
    thumb: typeof n.image === 'string' ? n.image : null,
    desc: ldText(n.description),
    advertiser,
    ...(phone ? { phone } : {}),
    // Solo se c'è: un `null` qui cancellerebbe la data letta prima dalla scheda (`mergeListing`).
    ...(postedAt ? { postedAt } : {}),
    ...(sale ? { contratto: 'vendita' as const } : {}),
  };
}

/** La pagina dei risultati. Lista vuota = finiti; niente ld+json = pagina cambiata o blocco. */
export function parseBakecaPage(raw: BakecaListPage): Listing[] {
  if (/\/nope\//.test(raw.url)) return []; // oltre l'ultima pagina
  if (!raw.ld.length) throw new Error('bakeca: dati della pagina assenti (struttura cambiata o blocco silenzioso)');
  const products = ldNodes(raw.ld).filter(isProduct);
  const listings = products.map((n) => {
    const id = typeof n.productID === 'string' ? n.productID : '';
    return mapBakecaItem(n, raw.cards[id]);
  }).filter((l): l is Listing => l !== null);
  if (products.length && !listings.length) throw new Error('bakeca: annunci presenti ma nessuno riconosciuto (struttura cambiata)');
  return listings;
}

export interface BakecaDetailRaw {
  ld: string[];
  /** Il testo della pagina (le righe «Inserzionista: Privato», «Arredato: …», «Quartiere: …»). */
  text: string;
  /** Le coordinate della mappa, solo quando la scheda ha l'indirizzo. */
  lat: string | null;
  lng: string | null;
}

/**
 * Il valore di una riga «Etichetta:» del testo della scheda, che sta sulla riga dopo («Arredato:\n
 * Completamente arredato»). L'etichetta va a inizio riga e coi due punti: «arredato» compare anche nel
 * titolo («Bilocale arredato in affitto…»).
 */
const field = (text: string, label: string, colon = true): string | null => {
  const m = text.match(new RegExp(`(?:^|\\n)[ \\t]*${label}${colon ? ':' : ''}[ \\t]*\\n?[ \\t]*([^\\n]+)`));
  return m?.[1]?.trim() || null;
};

/**
 * L'annuncio dalla sua pagina. Pura, esportata per i test. Il prodotto giusto è quello con l'id del
 * link: la pagina ne contiene altri (suggeriti), e quella di un annuncio tolto solo quelli.
 */
export function bakecaFromDetail(raw: BakecaDetailRaw, url: string): Listing | null {
  const id = bakecaId(url);
  const n = ldNodes(raw.ld).find((x) => isProduct(x) && (x.productID === id || bakecaId(String(x.url)) === id));
  if (!n) return null;
  const base = mapBakecaItem(n);
  if (!base) return null;
  const amen = Array.isArray(n.amenityFeature) ? (n.amenityFeature as LdNode[]) : [];
  const amenity = (re: RegExp) => amen.find((a) => re.test(String(a.name ?? '')))?.value;
  const photos = (Array.isArray(n.photo) ? (n.photo as LdNode[]) : [])
    .map((p) => (typeof p.contentUrl === 'string' ? p.contentUrl : typeof p.url === 'string' ? p.url : null))
    .filter((u): u is string => !!u);
  const text = raw.text;
  const who = field(text, 'Inserzionista');
  const arredato = field(text, 'Arredato');
  const quartiere = field(text, 'Quartiere');
  const comune = field(text, 'Comune', false);
  const classe = field(text, 'Classe energetica')?.match(/^[A-G][+0-9]*/)?.[0] ?? null;
  const spese = field(text, 'Spese condominiali');
  const scheda = [
    who ? `Inserzionista: ${who}` : '',
    arredato ? `Arredato: ${arredato}` : '',
    classe ? `Classe energetica: ${classe}` : '',
  ].filter(Boolean);
  const lat = Number(raw.lat);
  const lng = Number(raw.lng);
  const geo: GeoPoint | null = raw.lat && raw.lng && Number.isFinite(lat) && Number.isFinite(lng)
    ? { lat, lng, precision: 'street', source: 'portal' }
    : null;
  const advertiser = who
    ? { company: !/privat/i.test(who), name: /privat/i.test(who) ? null : base.advertiser?.name ?? null }
    : base.advertiser;
  const furnished = furnishedWord(arredato);
  const sqm = ldNum(amenity(/metri/i));
  const full = ldText(n.description);
  return {
    ...base,
    url,
    rooms: base.rooms ?? roomsFromWord(String(amenity(/tipo/i) ?? '')),
    sizeSqm: base.sizeSqm ?? sqm,
    zone: quartiere ?? comune ?? base.zone,
    desc: [full, scheda.length ? `SCHEDA: ${scheda.join(' · ')}` : '', spese ? `COSTI: Spese condominiali ${spese}` : ''].filter(Boolean).join('\n') || null,
    thumb: photos[0] ?? base.thumb,
    ...(photos.length ? { photoUrls: photos } : {}),
    ...(furnished ? { facts: { arredato: furnished } } : {}),
    advertiser,
    geo,
    postedAt: itDateIso(field(text, 'Pubblicato il', false)) ?? base.postedAt ?? null,
    // L'ld+json della scheda mette il centro città: la mappa è precisa solo quando c'è (vedi sopra).
    detailRead: true,
    mediaRead: true,
  };
}

// Espressioni in stringa: tsx avvolge le funzioni con nome in `__name(…)`, che nella pagina non esiste.
const LIST_EXPR = `(() => {
  const ld = Array.from(document.querySelectorAll('script[type="application/ld+json"]')).map((s) => s.textContent || '');
  const cards = {};
  for (const a of Array.from(document.querySelectorAll('a[href*="/dettaglio/"]'))) {
    const href = a.getAttribute('href') || '';
    const m = href.match(/-([a-z0-9]{8,})(?:[?#/]|$)/i);
    if (!m || cards[m[1]]) continue;
    let el = a;
    for (let i = 0; i < 8 && el && !/€/.test(el.innerText || ''); i++) el = el.parentElement;
    cards[m[1]] = { text: ((el && el.innerText) || '').replace(/\\s+/g, ' ').trim().slice(0, 800), premium: href.includes('from-premium') };
  }
  return { ld, cards, url: location.href };
})()`;

const DETAIL_EXPR = `(() => {
  const ld = Array.from(document.querySelectorAll('script[type="application/ld+json"]')).map((s) => s.textContent || '');
  const html = document.documentElement.innerHTML;
  const m = html.match(/render\\(\\{\\s*latitude:\\s*(-?[\\d.]+),\\s*longitude:\\s*(-?[\\d.]+)/);
  return { ld, text: document.body ? document.body.innerText.slice(0, 20000) : '', lat: m ? m[1] : null, lng: m ? m[2] : null };
})()`;

/** Copia nell'annuncio dell'elenco quello che dice la scheda (testo intero, foto, telefono, mappa). */
export function applyBakecaDetail(l: Listing, d: Listing): void {
  Object.assign(l, {
    desc: d.desc ?? l.desc,
    rooms: l.rooms ?? d.rooms,
    sizeSqm: l.sizeSqm ?? d.sizeSqm,
    zone: d.zone ?? l.zone,
    thumb: l.thumb ?? d.thumb,
    advertiser: d.advertiser ?? l.advertiser,
    geo: d.geo ?? l.geo,
    postedAt: l.postedAt ?? d.postedAt,
    detailRead: true,
    mediaRead: true,
    ...(d.photoUrls ? { photoUrls: d.photoUrls } : {}),
    ...(d.facts ? { facts: { ...l.facts, ...d.facts } } : {}),
    ...(d.phone ? { phone: d.phone } : {}),
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Bakeca sta dietro Cloudflare, che a raffica di pagine risponde 429 con una pagina «Verifica»
 * (visto l'11/12 dopo ~150 pagine in 8 minuti; un minuto dopo la stessa pagina rispondeva 200).
 * Si aspetta e si riprova due volte; se resta 429 è un blocco, detto come tale (non «struttura
 * cambiata»).
 */
export async function gotoBakeca(page: Page, url: string, waits = [30_000, 60_000]): Promise<Response | null> {
  let res = await gotoResilient(page, url);
  for (const ms of waits) {
    if (res?.status() !== 429) return res;
    await sleep(ms);
    res = await gotoResilient(page, url);
  }
  if (res?.status() === 429) throw new BlockedError(new URL(url).hostname);
  return res;
}

/** La scheda di un annuncio. Tolto → `GoneError`; altro errore → lancia. */
export async function readBakecaDetail(page: Page, url: string): Promise<Listing> {
  const res = await gotoBakeca(page, url);
  // Prima il codice: la pagina di un annuncio tolto (410) contiene altri annunci, da non leggere.
  await assertListingPage(page, 'bakeca', res);
  await assertNotBlocked(page);
  const raw = (await page.evaluate(DETAIL_EXPR)) as BakecaDetailRaw;
  const l = bakecaFromDetail(raw, url.split(/[?#]/)[0]!);
  if (!l) throw new Error('bakeca: scheda senza dati');
  return l;
}

export const bakeca: Source & { pageUrl(p: SearchProfile, n: number, city?: boolean): string } = {
  name: 'bakeca',
  privati: 'filtro',

  buildUrl: (p) => bakecaUrl(p),

  pageUrl(p: SearchProfile, n: number, city = true) {
    return n > 1 ? `${bakecaUrl(p, city)}page/${n}/` : bakecaUrl(p, city);
  },

  async fetch(p, ctx, opts) {
    const page = await ctx.newPage();
    let city = true;
    try {
      const listings = await paginate(async (n) => {
        const res = await gotoBakeca(page, bakeca.pageUrl(p, n, city));
        if (n === 1 && res?.status() === 404 && city) {
          city = false; // il nome della città non va bene per Bakeca: la provincia intera
          await gotoBakeca(page, bakeca.pageUrl(p, n, city));
        }
        await page.waitForTimeout(800);
        await assertNotBlocked(page);
        // Oltre l'ultima pagina Bakeca rimanda altrove: a `/nope/` o (visto l'11/12 col tipo nel
        // percorso) alla prima pagina senza il prezzo, che darebbe case «nuove» fuori budget.
        if (n > 1 && !page.url().includes(`/page/${n}/`)) return [];
        return parseBakecaPage((await page.evaluate(LIST_EXPR)) as BakecaListPage);
      }, opts);
      // Nell'elenco il testo è tagliato e mancano foto, arredato e telefono: si apre la scheda dei nuovi.
      const targets = opts?.wantsDetail ? listings.filter((l) => opts.wantsDetail!(l)) : [];
      for (const l of targets) {
        if (opts?.signal?.aborted) break; // le schede non lette le recupera la scansione dopo
        await sleep(1000 + Math.floor(Math.random() * 1000)); // a raffica Cloudflare risponde 429
        const d = await readBakecaDetail(page, l.url).catch(() => null);
        if (d) applyBakecaDetail(l, d);
      }
      return listings;
    } finally {
      await page.close();
    }
  },
};
