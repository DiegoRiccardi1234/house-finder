import type { GeoPoint, Listing, SearchProfile, Source } from './types.js';
import { dedupKey, groupCityOf, textSignature } from './state.js';
import { applyRules, areaNote, checkRules, cityOf } from './rules.js';
import { budgetLimits } from './budget.js';
import { bboxOf, geocodeAddress, streetFromText } from './geocode.js';
import { FOTO_EXTRA, loadProfile, type Commute, type Profile } from '../config/profile.js';
import { FB_MAX_POST_AGE_DAYS } from '../config/facebook.js';
import { citySlugOf, labelOf } from '../config/cities.js';
import { matches, isResidential } from './match.js';
import { ListingStore, type StoredListing } from './store.js';
import { scoreBatch, configured as aiConfigured, DESC_MAX, type ScoreResult } from '../ai/score.js';
import { describePhotos, reviewGallery, visionConfigured } from '../ai/vision.js';
import { cacheThumbs, isCachedThumb, pruneThumbs, readThumbDataUri } from './thumbs.js';
import { galleryPicks, gallerySig, galleryTargets, photoNote } from './gallery.js';
import { beginScoringTask, endScoringTask } from '../ai/endpoint-health.js';
import { knownContact, paidServiceNames, publisherNote } from './contact.js';
import { minutesOf, pairKey, walkable, walkMeters, type WalkInfo } from './walk.js';
import { transitKey, transitLabel, transitTrip, type TransitInfo } from './transit.js';
import { haversineKm } from './geo.js';
import { readImmobiliareDetail } from '../sources/immobiliare.js';
import { GoneError } from '../sources/page-utils.js';
import { applyIdealistaMedia, fetchDetail as fetchIdealistaDetail } from '../sources/idealista.js';
import { applyBakecaDetail, readBakecaDetail } from '../sources/bakeca.js';
import { portalSearchArea } from './search-area.js';
import { closeBrowserImages } from './browser-images.js';
import { applyWikicasaDetail, readWikicasaDetail } from '../sources/wikicasa.js';
import { applyCasaDetail, readCasaDetail } from '../sources/casa.js';

/**
 * Pipeline importabile: raccoglie annunci dai canali, li de-duplica, li valuta con l'AI e
 * li persiste in `ListingStore`. Nessun `process.exit`, nessuna notifica: quelle stanno nei
 * wrapper CLI (`src/index.ts`, `scripts/fb-run.ts`) e nel server. Il log è iniettabile
 * (`opts.log`) così il server può streammarlo in SSE; default = `console.log`.
 */

export type LogFn = (msg: string) => void;
export type ChannelId = 'email' | 'subito' | 'immobiliare' | 'idealista' | 'bakeca' | 'wikicasa' | 'casa' | 'facebook';
export type RunOutcome = 'succeeded' | 'partial' | 'failed';

const SCRAPER_CHANNELS: ChannelId[] = ['subito', 'immobiliare', 'idealista', 'bakeca', 'wikicasa', 'casa'];

export interface RunOptions {
  store: ListingStore;
  log?: LogFn;
  /** Se valutare con l'AI. Default: `aiConfigured()` (true se c'è OPENROUTER_API_KEY). */
  score?: boolean;
  /** Se descrivere le foto (stadio vision) prima del reasoning. Default: `visionConfigured()`. */
  vision?: boolean;
  /**
   * Come trovare la posizione di un indirizzo. Default: OpenStreetMap (Nominatim).
   * `false` = non cercare (test, prove offline).
   */
  geocode?: false | ((address: string, city: string, bbox: [number, number, number, number] | null) => Promise<GeoPoint | null>);
  /**
   * Come calcolare i metri a piedi fra annuncio e riferimento. Default: routing OSM (`core/walk.ts`).
   * `false` = non calcolare (test, prove offline).
   */
  walk?: false | ((from: GeoPoint, to: { lat: number; lng: number }) => Promise<number | null>);
  /**
   * Come calcolare il viaggio coi mezzi. Default: Transitous (`core/transit.ts`).
   * `false` = non calcolare (test, prove offline).
   */
  transit?: false | ((from: GeoPoint, to: { lat: number; lng: number }, c: Commute) => Promise<TransitInfo | 'none' | null>);
  /** Se aprire le pagine degli annunci spariti dai risultati per sapere se sono tolti. Default sì. */
  checkGone?: boolean;
  /**
   * «Interrompi scansione»: si guarda fra un pezzo e l'altro (una pagina, un gruppo di voti, un
   * gruppo Facebook, una posizione). Quello che è già letto si salva; il resto lo fa la scansione dopo,
   * perché fermarla l'ha deciso chi la guarda.
   */
  signal?: AbortSignal;
}

/** Chi guarda ha chiesto di fermare la scansione. */
const stopRequested = (opts: { signal?: AbortSignal }): boolean => opts.signal?.aborted === true;

export interface RunResult {
  channel: ChannelId;
  collected: number; // annunci grezzi raccolti (pre-dedup)
  unique: number; // dopo dedup nel run
  fresh: number; // nuovi rispetto all'archivio
  newRecords: StoredListing[]; // record creati come nuovi in questo run (per la notifica CLI)
  errors: string[];
  outcome?: RunOutcome;
  /** Non definito prima del salvataggio; false impedisce notifiche di dati non persistiti. */
  persisted?: boolean;
}

export interface RunSummary {
  runId: string;
  channels: ChannelId[];
  results: RunResult[];
  startedAt: string;
  finishedAt: string;
  outcome?: RunOutcome;
  /** Fermata da chi la guardava prima della fine: quello che c'è è salvato, il resto alla prossima. */
  stopped?: boolean;
}

function resolveLog(opts: RunOptions): LogFn {
  return opts.log ?? ((m) => console.log(m));
}
function resolveScore(opts: RunOptions): boolean {
  return opts.score ?? aiConfigured();
}
function empty(channel: ChannelId, errors: string[] = []): RunResult {
  return { channel, collected: 0, unique: 0, fresh: 0, newRecords: [], errors, outcome: errors.length ? 'failed' : 'succeeded' };
}

function resultOutcome(result: RunResult): RunOutcome {
  if (result.persisted === false) return 'failed';
  return result.errors.length ? (result.unique ? 'partial' : 'failed') : 'succeeded';
}

/**
 * Copia in locale le miniature del run (vedi `core/thumbs.ts` per il perché).
 * I nuovi le prendono sempre; i già-visti solo se in archivio hanno ancora un URL remoto —
 * self-heal una volta sola per annuncio, senza ri-scaricare a ogni run quello che è già in cache.
 * Ritorna: dedupKey → percorso `/thumbs/…`.
 */
async function cachePhotos(
  unique: Listing[],
  freshKeys: Set<string>,
  store: ListingStore,
  channel: ChannelId,
  log: LogFn,
): Promise<Map<string, string>> {
  const targets = unique.filter((l) => {
    if (!l.thumb) return false;
    if (freshKeys.has(dedupKey(l))) return true;
    const saved = store.get(dedupKey(l))?.photos[0];
    // `.avif`: copia di Subito scaricata prima che si chiedesse il JPEG (vedi `jpegVariant`).
    return !isCachedThumb(saved) || saved!.endsWith('.avif');
  });
  const out = new Map<string, string>();
  if (!targets.length) return out;

  const byUrl = await cacheThumbs(targets.map((l) => l.thumb as string));
  for (const l of targets) {
    const p = byUrl.get(l.thumb as string);
    if (p) out.set(dedupKey(l), p);
  }
  log(`[${channel}] miniature: ${out.size}/${targets.length} copiate in locale`);
  return out;
}

/**
 * Passo comune: dedup nel run → scoring dei nuovi e di chi ha `ai:null` → upsert nel store.
 * I già valutati conservano l'AI; tutti preservano lo `status` scelto dall'utente.
 * NON salva: salva l'orchestratore (`runPipeline`) una volta sola.
 */
export async function ingest(
  listings: Listing[],
  channel: ChannelId,
  opts: RunOptions,
  hints: { cityByKey?: Map<string, string>; manual?: boolean } = {},
): Promise<RunResult> {
  const log = resolveLog(opts);
  const doScore = resolveScore(opts);
  const store = opts.store;
  const errors: string[] = [];

  // Scarta i non-residenziali (posti auto/box/garage) prima di tutto.
  const residential = listings.filter(isResidential);
  const dropped = listings.length - residential.length;
  if (dropped) log(`[${channel}] scartati ${dropped} non-residenziali (posti auto/box/…)`);

  const byKey = new Map<string, Listing>();
  for (const l of residential) if (!byKey.has(dedupKey(l))) byKey.set(dedupKey(l), l);
  const { kept, merged } = mergeRepostedFb([...byKey.values()], store);
  if (merged) log(`[${channel}] ${merged} post identici in altri gruppi: uniti all'annuncio già trovato`);
  const unique = kept;
  const freshKeys = new Set(unique.filter((l) => store.isNew(l)).map(dedupKey));
  const needAi = unique.filter((l) => freshKeys.has(dedupKey(l)) || !store.get(dedupKey(l))?.ai);

  log(`[${channel}] raccolti ${listings.length} · unici ${unique.length} · nuovi ${freshKeys.size}`);

  // Le regole che si decidono senza AI (prezzo e locali dichiarati, posizione del portale fuori
  // area, stanza dal testo, servizio a pagamento): chi le viola non costa foto né voto. Il 02/12
  // 70 stanze su 191 post FB erano passate dall'AI per essere scartate subito dopo. `applyRules`,
  // a fine ingest, arriva allo stesso esito perché guarda gli stessi dati.
  const preProfile = doScore && needAi.length ? loadProfile() : null;
  const preDismissed = new Set<string>();
  // Posizione trovata dal titolo prima del voto: entra nel record, così non si cerca due volte.
  const preGeo = new Map<string, GeoPoint>();
  // Aggiunto a mano: lo si valuta sempre, qualunque cosa dicano le regole.
  if (preProfile && !hints.manual) {
    // Inserzionisti già visti dichiararsi servizio a pagamento, in archivio o in questa raccolta.
    const paid = paidServiceNames([...store.all().map((r) => r.listing), ...unique]);
    const geocode = opts.geocode === false ? null : (opts.geocode ?? defaultGeocode);
    let fromTitle = 0, titled = 0;
    for (const l of needAi) {
      const key = dedupKey(l);
      const prev = store.get(key);
      if (prev?.manualAt) continue; // scelto a mano: si valuta comunque
      const rec = provisionalRecord(l, key, channel, prev, hints.cityByKey?.get(key));
      // Senza posizione la regola dell'area non decide, e l'annuncio va all'AI per essere scartato
      // subito dopo: il 06/12 su C 189 Idealista (l'elenco non dà coordinate), tutti con via e civico
      // nel titolo. Con il civico la posizione è precisa quanto quella che l'AI leggerebbe dal testo.
      const address = !rec.geo && geocode && !stopRequested(opts) ? titleAddress(l.title) : null;
      if (address && geocode) {
        titled++;
        if (titled === LONG_QUEUE) log(`[${channel}] posizione dal titolo prima del voto: molti indirizzi nuovi, ~1 al secondo (poi restano in memoria)…`);
        const { cityLabel, bbox } = searchArea(rec, preProfile);
        const point = await geocode(address, cityLabel, bbox);
        if (point) {
          rec.geo = point;
          preGeo.set(key, point);
          fromTitle++;
        }
      }
      if (checkRules(rec, preProfile, paid)) preDismissed.add(key);
    }
    if (titled) log(`[${channel}] posizione dal titolo prima del voto: ${fromTitle}/${titled} indirizzi`);
    if (preDismissed.size) log(`[${channel}] ${preDismissed.size} scartati dalle regole prima dell'AI (niente voto)`);
  }
  const scoreTargets = needAi.filter((l) => !preDismissed.has(dedupKey(l)));

  // Prima di tutto il resto: le foto in locale. Serve al vision (i provider non arrivano alle CDN
  // hotlink-bloccate) e all'archivio (gli URL Facebook scadono in pochi giorni).
  const photoOf = await cachePhotos(unique, freshKeys, store, channel, log);

  let scores = new Map<string, ScoreResult>();
  let visions = new Map<string, string>();
  if (doScore && scoreTargets.length && stopRequested(opts)) {
    // Fermata da te: si salvano senza voto, li vota la scansione dopo (`rescoreTargets`).
    log(`[${channel}] scansione fermata: ${scoreTargets.length} annunci salvati senza voto, li valuto alla prossima`);
  } else if (doScore && scoreTargets.length) {
    // Stadio 1 (vision): descrive le foto, se attivo. Plus non bloccante.
    if (opts.vision ?? visionConfigured()) {
      try {
        visions = await describePhotos(scoreTargets, log, photoOf, opts.signal);
        if (visions.size) log(`[${channel}] vision: ${visions.size} foto descritte`);
      } catch (e) {
        log(`[${channel}] vision fallita: ${(e as Error).message}`);
      }
    }

    // Stadio 2 (reasoning): la descrizione foto entra nel `desc` così il voto ne tiene conto.
    const byUrl = recordsByUrl(store.all());
    const profileForAi = preProfile ?? loadProfile();
    const enriched = scoreTargets.map((l) => {
      const key = dedupKey(l);
      const v = visions.get(key);
      const prev = store.get(key);
      // Dentro o fuori dall'area: con la posizione di adesso (anche quella appena trovata dal titolo).
      const rec = provisionalRecord(l, key, channel, prev, hints.cityByKey?.get(key));
      const area = areaNote({ ...rec, geo: preGeo.get(key) ?? rec.geo, walk: prev?.walk, transit: prev?.transit, fields: prev?.fields ?? null }, profileForAi);
      // FOTO prima del testo: la descrizione si taglia (`DESC_MAX`), e in coda andava persa.
      return forAi(l, v, prev?.walk, prev?.transit, prev ? portalCopiesOf(prev, byUrl).map((c) => c.listing) : [], area);
    });
    try {
      log(`[${channel}] valuto ${enriched.length} annunci con l'AI…`);
      scores = await scoreBatch(enriched, log, { resetPenalties: false, signal: opts.signal });
      const missing = enriched.filter((l) => !scores.has(dedupKey(l))).length;
      if (missing && stopRequested(opts)) {
        log(`[${channel}] scansione fermata: ${missing}/${enriched.length} annunci salvati senza voto, li valuto alla prossima`);
      } else if (missing) {
        const msg = `Valutazione AI assente per ${missing}/${enriched.length} annunci; riproverò alla prossima scansione`;
        log(`[${channel}] ${msg}`);
        errors.push(msg);
      }
    } catch (e) {
      const msg = `AI scoring fallito: ${(e as Error).message}`;
      log(`[${channel}] ${msg}`);
      errors.push(msg);
    }
  }

  const now = new Date().toISOString();
  const newRecords: StoredListing[] = [];
  for (const l of unique) {
    const key = dedupKey(l);
    const isFresh = freshKeys.has(key);
    const res = scores.get(key);
    // Copia locale se c'è, altrimenti l'URL remoto: meglio un hotlink che una card vuota.
    const local = photoOf.get(key);
    const photo = local ?? l.thumb ?? null;
    const city = hints.cityByKey?.get(key) ?? citySlugOf(groupCityOf(l)) ?? citySlugOf(res?.fields?.citta) ?? undefined;
    // La posizione del portale vince sulla ricerca dell'indirizzo, ma non se è solo il quartiere e
    // l'archivio ha già un punto più preciso (via o civico trovato da noi).
    const prevGeo = store.get(key)?.geo;
    const geo = (l.geo && !(GEO_RANK[l.geo.precision] < GEO_RANK[prevGeo?.precision ?? 'zone']) ? l.geo : undefined) ?? preGeo.get(key);
    const rec = isFresh
      ? store.upsert(l, now, {
          channel,
          ai: res?.ai ?? null,
          fields: res?.fields ?? null,
          visionSummary: visions.get(key) ?? null,
          ...(res ? { scoredContact: knownContact(l), scoredWalkMin: null, scoredTransitMin: null } : {}),
          photos: photo ? [photo] : [],
          notified: false,
          ...(city ? { city } : {}),
          ...(geo ? { geo } : {}),
        })
      : // già-visto: recupera solo l'AI mancante; preserva status/channel/notified.
        // `photos` solo se abbiamo appena messo in cache la foto (self-heal degli URL scaduti).
        store.upsert(l, now, {
          ...(local ? { photos: [local] } : {}),
          ...(res ? { ai: res.ai, fields: res.fields, visionSummary: visions.get(key), scoredContact: knownContact(l), scoredWalkMin: store.get(key)?.walk?.min ?? null, scoredTransitMin: store.get(key)?.transit?.min ?? null } : {}),
          ...(city ? { city } : {}),
          ...(geo ? { geo } : {}),
        });
    if (isFresh) newRecords.push(rec);
    // Prima di regole, piedi e mezzi: un annuncio scelto da te non si nasconde e si misura sempre.
    if (hints.manual) {
      rec.addedByUser = true;
      rec.manualAt = now;
      if (rec.status === 'dismissed') rec.status = 'new';
      delete rec.auto;
    }
  }

  // Posizione e regole dopo il voto: servono l'indirizzo estratto e il conflitto inquilino.
  const profile = loadProfile();
  await locateListings(store, profile, log, channel, opts.geocode, opts.signal);
  const rules = applyRules(store.all(), profile, now);
  if (rules.dismissed || rules.restored || rules.ask) {
    log(`[${channel}] regole del profilo: ${rules.dismissed} scartati in automatico · ${rules.restored} rimessi fra i nuovi · ${rules.ask} da chiedere`);
  }
  // Dopo le regole: il percorso a piedi serve solo a chi resta visibile (o è fuori solo per l'area).
  const walked = await walkListings(store, profile, log, channel, opts.walk, opts.signal);
  const rode = await transitListings(store, profile, log, channel, opts.transit, opts.signal);
  // Minuti nuovi possono salvare chi è fuori dal disegno ma vicino davvero: le regole si rifanno.
  if (profile.commute && (walked || rode)) {
    const again = applyRules(store.all(), profile, now);
    if (again.restored || again.dismissed) log(`[${channel}] dopo piedi e mezzi: ${again.restored} rimessi fra i nuovi · ${again.dismissed} scartati`);
  }

  return { channel, collected: listings.length, unique: unique.length, fresh: freshKeys.size, newRecords, errors, outcome: errors.length ? 'partial' : 'succeeded' };
}

/** Il record come sarà prima del voto: solo i dati del portale/post, niente campi AI. */
export function provisionalRecord(l: Listing, key: string, channel: ChannelId, prev: StoredListing | undefined, cityHint?: string): StoredListing {
  const city = cityHint ?? citySlugOf(groupCityOf(l)) ?? prev?.city ?? null;
  return {
    key,
    listing: l,
    ai: null,
    fields: null,
    visionSummary: null,
    photos: [],
    channel,
    firstSeen: prev?.firstSeen ?? '',
    lastSeen: prev?.lastSeen ?? '',
    status: 'new',
    notified: false,
    city,
    geo: l.geo ?? prev?.geo ?? null,
    ...(prev?.goneAt ? { goneAt: prev.goneAt } : {}),
  };
}

/**
 * Lo stesso post pubblicato in più gruppi Facebook diventa un annuncio solo.
 *
 * Il doppione non arriva a foto e AI (costano), e il suo indirizzo finisce in `alsoIn`
 * dell'annuncio tenuto, così dalla card si vede dove altro è stato pubblicato.
 */
export function mergeRepostedFb(listings: Listing[], store: ListingStore): { kept: Listing[]; merged: number } {
  const isFb = (source: string) => source === 'fb-group' || source === 'fb-marketplace';
  const owner = new Map<string, string>(); // firma → dedupKey dell'annuncio tenuto
  for (const rec of store.all()) {
    if (!isFb(rec.listing.source)) continue;
    const sig = textSignature(rec.listing);
    if (sig && !owner.has(sig)) owner.set(sig, rec.key);
  }
  const kept: Listing[] = [];
  let merged = 0;
  for (const l of listings) {
    const key = dedupKey(l);
    const sig = isFb(l.source) ? textSignature(l) : null;
    const first = sig ? owner.get(sig) : undefined;
    // Già in archivio con la sua chiave: si tiene com'è (è lui il "primo" per quella firma).
    if (!sig || !first || first === key || store.get(key)) {
      if (sig && !first) owner.set(sig, key);
      kept.push(l);
      continue;
    }
    merged++;
    const target = store.get(first);
    if (target && target.listing.url !== l.url) {
      target.alsoIn = Array.from(new Set([...(target.alsoIn ?? []), l.url])).slice(0, 10);
    }
  }
  return { kept, merged };
}

/**
 * Nessun tetto per scansione (dalla 1.10.2): ogni scansione finisce posizioni, minuti a piedi e coi
 * mezzi e voti di tutto quello che serve, anche se ci mette di più (1 richiesta al secondo). Con i
 * tetti restavano decine di case in lista a metà (senza posizione, senza minuti, senza voto) per giorni.
 */
const GEOCODE_PER_RUN = Infinity;

/**
 * Trova la posizione degli annunci che ancora non ce l'hanno, a partire dall'indirizzo che l'AI
 * ha letto nel testo. Best-effort: un fallimento lascia l'annuncio "posizione da verificare".
 */
export async function locateListings(
  store: ListingStore,
  profile: Profile,
  log: LogFn,
  channel: string,
  geocode: RunOptions['geocode'] = defaultGeocode,
  signal?: AbortSignal,
): Promise<number> {
  if (geocode === false) return 0;
  // L'indirizzo letto dall'AI; se manca, la via scritta nel titolo (l'AI a volte la salta).
  const addressOf = (r: StoredListing): string | null => r.fields?.indirizzo?.trim() || streetFromText(r.listing.title);
  // Senza indirizzo e senza alcuna posizione: il quartiere, che vale come posizione approssimata
  // (la regola dell'area scarta un quartiere solo se è lontano anche col margine).
  const zoneQuery = (r: StoredListing): string | null => {
    if (r.geo) return null;
    const z = (r.fields?.zona ?? r.listing.zone ?? '').trim();
    if (z.length < 3) return null;
    const city = cityOf(r, profile);
    return citySlugOf(z) && citySlugOf(z) === (city ?? citySlugOf(r.fields?.citta ?? '')) ? null : z;
  };
  const targets = store
    .all()
    // Anche le posizioni "di quartiere", nostre o del portale: un indirizzo scritto nell'annuncio
    // può renderle precise (la cache risponde subito per quelle già rifatte, senza rete).
    .filter((r) => (!r.geo || r.geo.precision === 'zone') && r.status !== 'dismissed' && (addressOf(r) || zoneQuery(r)))
    .sort((a, b) => Number(Boolean(a.geo)) - Number(Boolean(b.geo))) // prima chi non ha nessuna posizione
    .slice(0, GEOCODE_PER_RUN);
  let found = 0;
  let tried = 0;
  for (const rec of targets) {
    if (signal?.aborted) break;
    tried++;
    const { cityLabel, bbox } = searchArea(rec, profile);
    const address = addressOf(rec);
    let hit = await geocode(address ?? zoneQuery(rec)!, cityLabel, bbox);
    let fromZone = !address;
    // Via scritta ma che la mappa non conosce (03/12: «Via Rosario di Santa Fè, 27», assente da
    // OpenStreetMap): meglio il quartiere che niente, così l'area e i minuti a piedi valgono almeno
    // come stima. Prima l'annuncio restava senza posizione, con voto 90 e fuori da ogni filtro.
    if (!hit && address && zoneQuery(rec)) {
      hit = await geocode(zoneQuery(rec)!, cityLabel, bbox);
      fromZone = true;
    }
    // Dal solo quartiere non si ricava mai più di una posizione approssimata, qualunque cosa trovi.
    const point = hit && fromZone ? { ...hit, precision: 'zone' as const } : hit;
    // Mai peggiorare: un quartiere trovato da noi non sostituisce quello del portale.
    if (point && (!rec.geo || GEO_RANK[point.precision] > GEO_RANK[rec.geo.precision])) {
      rec.geo = point;
      found++;
    }
  }
  if (targets.length) log(`[${channel}] ${progressLine('posizione dagli indirizzi:', found, tried, targets.length, 'trovate')}`);
  return found;
}

/**
 * Riga di log di una coda (posizioni, piedi, mezzi): «percorso a piedi: 12/14 calcolati». Fermata
 * da te prima di iniziare: «percorso a piedi: 46 alla prossima (scansione fermata)», non «0/0».
 */
function progressLine(what: string, found: number, tried: number, total: number, done: string): string {
  const left = total - tried;
  if (!left) return `${what} ${found}/${tried} ${done}`;
  if (!tried) return `${what} ${left} alla prossima (scansione fermata)`;
  return `${what} ${found}/${tried} ${done} (scansione fermata: altri ${left} alla prossima)`;
}

/** Dove cercare un indirizzo dell'annuncio: la città e il riquadro della sua zona (area o dintorni del riferimento). */
function searchArea(rec: StoredListing, profile: Profile): { cityLabel: string; bbox: [number, number, number, number] | null } {
  const city = cityOf(rec, profile);
  const zone = city ? profile.zones.find((z) => z.city === city) : undefined;
  const bbox = zone?.area?.polygon ? bboxOf(zone.area.polygon) : zone?.riferimento ? bboxOf(around(zone.riferimento), 0) : null;
  return { cityLabel: city ? labelOf(city) : (rec.fields?.citta ?? ''), bbox };
}

/**
 * La via col civico scritta nel titolo («Monolocale in Via Saluzzo, 1, San Salvario, Torino» →
 * «via saluzzo 1»), solo se il civico c'è. Senza civico una via lunga (un corso) darebbe un punto a
 * metà strada: per scartare prima del voto non basta, e se ne occupa l'AI come sempre.
 */
export function titleAddress(title: string | null | undefined): string | null {
  const street = streetFromText(title);
  return street && /\d/.test(street.split(' ').pop() ?? '') ? street : null;
}

/** Un quadrato di ~15 km attorno al riferimento, quando non c'è un'area disegnata. */
function around(p: { lat: number; lng: number }): [number, number][] {
  const d = 15 / 111;
  const dl = 15 / (111 * Math.cos((p.lat * Math.PI) / 180));
  return [[p.lat - d, p.lng - dl], [p.lat + d, p.lng - dl], [p.lat + d, p.lng + dl], [p.lat - d, p.lng + dl]];
}

// GEOCODE=off spegne la ricerca degli indirizzi (test e prove offline: niente rete).
const defaultGeocode = (address: string, city: string, bbox: [number, number, number, number] | null) =>
  process.env.GEOCODE === 'off' ? Promise.resolve(null) : geocodeAddress(address, city, bbox);

// Stesso interruttore per il percorso a piedi: anche lui è rete verso OpenStreetMap.
const defaultWalk = (from: GeoPoint, to: { lat: number; lng: number }) =>
  process.env.GEOCODE === 'off' ? Promise.resolve(null) : walkMeters(from, to);

/** Nessun tetto (vedi `GEOCODE_PER_RUN`). */
const WALK_PER_RUN = Infinity;
/** Oltre questa coda il log dice quanto ci vorrà, poi l'avanzamento ogni 100. */
const LONG_QUEUE = 60;

/** Il punto di riferimento della città dell'annuncio (la sede di lavoro), come `distanceOf` della UI. */
export function referenceOf(rec: StoredListing, profile: Profile): { lat: number; lng: number } | null {
  const city = cityOf(rec, profile);
  return (city ? profile.zones.find((z) => z.city === city) : profile.zones.find((z) => z.riferimento))?.riferimento ?? null;
}

/**
 * Minuti a piedi fino al riferimento per gli annunci visibili con via o civico. Si rifà solo se
 * la posizione o il riferimento sono cambiati. Best-effort, come la ricerca degli indirizzi.
 */
export async function walkListings(
  store: ListingStore,
  profile: Profile,
  log: LogFn,
  channel: string,
  walk: RunOptions['walk'] = defaultWalk,
  signal?: AbortSignal,
): Promise<number> {
  if (walk === false) return 0;
  const todo: { rec: StoredListing; ref: { lat: number; lng: number }; pair: string }[] = [];
  for (const rec of store.all()) {
    if (rec.status === 'dismissed' && rec.auto?.rule !== 'area') continue;
    const ref = referenceOf(rec, profile);
    if (!walkable(rec.geo) || !ref) {
      if (rec.walk) rec.walk = null; // posizione peggiorata o riferimento tolto: niente minuti vecchi
      continue;
    }
    const pair = pairKey(rec.geo, ref);
    if (rec.walk?.pair !== pair) todo.push({ rec, ref, pair });
  }
  let found = 0;
  if (todo.length > LONG_QUEUE) log(`[${channel}] percorso a piedi: ${todo.length} da calcolare, ~${Math.ceil(todo.length / 60)} min (solo la prima volta, poi restano in memoria)`);
  let tried = 0;
  for (const [i, { rec, ref, pair }] of todo.slice(0, WALK_PER_RUN).entries()) {
    if (signal?.aborted) break;
    tried++;
    if (i && i % 100 === 0) log(`[${channel}] percorso a piedi: ${i}/${todo.length}…`);
    const m = await walk(rec.geo!, ref);
    rec.walk = m == null ? null : { m, min: minutesOf(m), pair };
    if (m != null) found++;
  }
  if (todo.length) log(`[${channel}] ${progressLine('percorso a piedi:', found, tried, Math.min(todo.length, WALK_PER_RUN), 'calcolati')}`);
  return found;
}

/**
 * Il tetto d'affitto da chiedere ai portali quando c'è un budget tutto compreso: il massimo che
 * passa le regole (spese a zero). `null` = nessun budget, valgono i tetti delle ricerche.
 */
export function portalPriceCap(p: Profile): number | null {
  return p.budget ? Math.floor(budgetLimits(p.budget).hard) : null;
}

// Stesso interruttore: anche Transitous è rete.
const defaultTransit = (from: GeoPoint, to: { lat: number; lng: number }, c: Commute) =>
  process.env.GEOCODE === 'off' ? Promise.resolve(null) : transitTrip(from, to, c);

/** Nessun tetto (vedi `GEOCODE_PER_RUN`). */
const TRANSIT_PER_RUN = Infinity;

/**
 * Viaggio coi mezzi fino al riferimento, per chi ha via o civico ed è visibile o fuori solo per
 * l'area (lì decide se resta). Prima chi è fuori area, poi i più lontani a piedi. Best-effort.
 */
export async function transitListings(
  store: ListingStore,
  profile: Profile,
  log: LogFn,
  channel: string,
  transit: RunOptions['transit'] = defaultTransit,
  signal?: AbortSignal,
): Promise<number> {
  const c = profile.commute;
  if (transit === false || !c) return 0;
  const todo: { rec: StoredListing; ref: { lat: number; lng: number }; pair: string }[] = [];
  for (const rec of store.all()) {
    const areaOnly = rec.status === 'dismissed' && rec.auto?.rule === 'area';
    if (rec.status === 'dismissed' && !areaOnly) continue;
    const ref = referenceOf(rec, profile);
    if (!walkable(rec.geo) || !ref) {
      if (rec.transit) rec.transit = null;
      continue;
    }
    // Chi è a 5 minuti a piedi non ha bisogno dei mezzi.
    if (!areaOnly && rec.walk && rec.walk.min <= Math.min(10, c.aPiediMax)) continue;
    // Fuori area e più lontano di quanto i mezzi coprano nel tempo massimo (~18 km/h in linea d'aria): inutile chiedere.
    if (areaOnly && haversineKm(rec.geo!, ref) > (c.mezziMax * 18) / 60) continue;
    const pair = transitKey(rec.geo, ref, c);
    if (rec.transit?.pair === pair || rec.transitNone === pair) continue;
    todo.push({ rec, ref, pair });
  }
  // Prima i visibili oltre la soglia a piedi (il voto dipende dai mezzi: 06/12, Monfalcone 157 rivalutato
  // a 33 min a piedi senza mezzi, 88 → 50), poi i fuori area (decide se tornano in lista), poi gli altri.
  // Dentro ogni gruppo i più vicini a piedi.
  const rank = (r: StoredListing): number =>
    r.status !== 'dismissed' && (r.walk?.min ?? 999) > c.aPiediMax ? 0 : r.status === 'dismissed' ? 1 : 2;
  todo.sort((a, b) => rank(a.rec) - rank(b.rec) || (a.rec.walk?.min ?? 999) - (b.rec.walk?.min ?? 999));
  let found = 0;
  if (todo.length > LONG_QUEUE) log(`[${channel}] mezzi pubblici: ${todo.length} da calcolare, ~${Math.ceil(todo.length / 60)} min (solo la prima volta, poi restano in memoria)`);
  let tried = 0;
  for (const [i, { rec, ref, pair }] of todo.slice(0, TRANSIT_PER_RUN).entries()) {
    if (signal?.aborted) break;
    tried++;
    if (i && i % 100 === 0) log(`[${channel}] mezzi pubblici: ${i}/${todo.length}…`);
    const t = await transit(rec.geo!, ref, c);
    if (t === 'none') {
      rec.transit = null;
      rec.transitNone = pair;
    } else {
      rec.transit = t;
      delete rec.transitNone;
      if (t) found++;
    }
  }
  if (todo.length) log(`[${channel}] ${progressLine('mezzi pubblici:', found, tried, todo.length, 'calcolati')}`);
  return found;
}

/** Risultato dell'email + commit differito: le mail si marcano lette SOLO dopo un save riuscito. */
interface EmailRun {
  result: RunResult;
  /** Marca `\Seen` le mail dei portali se `saved` è true; chiude SEMPRE la connessione. */
  finalize: (saved: boolean) => Promise<void>;
}

/**
 * Legge le mail non lette (IMAP Virgilio), estrae gli annunci. NON marca lette qui: ritorna un
 * `finalize(saved)` che l'orchestratore chiama DOPO il salvataggio, così un crash/save fallito
 * non lascia mail "lette" ma annunci mai persistiti (che andrebbero persi).
 */
export async function runEmail(opts: RunOptions): Promise<EmailRun> {
  const log = resolveLog(opts);
  const { Mailbox } = await import('../sources/email/imap.js');
  const { emailSources } = await import('../sources/email/index.js');
  const { createEmailLinkResolver } = await import('../sources/email/tracking-links.js');
  const noop: EmailRun = { result: empty('email', ['IMAP non configurato']), finalize: async () => {} };

  if (!Mailbox.configured()) {
    log('[email] IMAP non configurato (IMAP_USER/IMAP_PASS) → salto.');
    return noop;
  }

  const box = new Mailbox();
  const collected: Listing[] = [];
  const processed: number[] = [];
  const errors: string[] = [];
  const resolver = createEmailLinkResolver();
  await box.open();
  try {
    const msgs = await box.fetchUnread();
    for (const msg of msgs) {
      const src = emailSources.find((s) => s.matchesSender(msg.from));
      if (!src) continue; // mittente non-portale → NON toccare (resta non letta, è posta personale)
      try {
        const resolved = src.resolve ? await src.resolve(msg.html, msg.text, resolver) : null;
        const listings = resolved?.listings ?? src.parse(msg.html, msg.text);
        if (!listings.length) throw new Error('nessun annuncio riconosciuto: formato email da verificare');
        collected.push(...listings);
        if (resolved && !resolved.complete) throw new Error(`estrazione parziale: ${resolved.unresolved} link annuncio non risolti`);
        processed.push(msg.uid); // Solo mail con estrazione riuscita, dopo la persistenza.
      } catch (e) {
        const error = `email UID ${msg.uid} (${src.name}): ${(e as Error).message}; lasciata non letta`;
        errors.push(error);
        log(`[email] ${error}`);
      }
    }
    log(`[email] ${msgs.length} non lette · ${processed.length} da portali`);
    log(`[email] redirect: ${resolver.stats.requests}/120 HEAD · ${resolver.stats.cacheHits} in cache${resolver.stats.exhausted ? ' · limite raggiunto, mail incomplete lasciate non lette' : ''}`);
    const result = await ingest(collected, 'email', opts);
    result.errors.push(...errors);
    result.outcome = resultOutcome(result);
    const finalize = async (saved: boolean): Promise<void> => {
      try {
        if (saved && processed.length) {
          await box.markSeen(processed);
          log(`[email] ${processed.length} marcate lette (dopo salvataggio)`);
        } else if (!saved && processed.length) {
          log('[email] salvataggio non riuscito → mail NON marcate lette (verranno riprocessate)');
        }
      } finally {
        await box.close();
      }
    };
    return { result, finalize };
  } catch (e) {
    await box.close();
    throw e;
  }
}

/**
 * Scraper browser headed (solo PC): Subito / Immobiliare / Idealista.
 * Import dinamico di Playwright (il resto della pipeline resta leggero). Filtra le `sources`
 * per nome-canale e applica il filtro `matches` del profilo. Un `RunResult` per canale.
 */
/**
 * Ricerche con la stessa chiave aprono le stesse pagine: stesso portale, stesso indirizzo, stessa
 * gemella «solo privati», stessa area. Il 14/12 Wikicasa e Casa.it (i locali non stanno
 * nell'indirizzo) leggevano due volte le stesse pagine, per i monolocali e per i bilocali. Un
 * indirizzo che non si costruisce non si unisce a niente: la ricerca fallisce da sola, come prima.
 */
export function sharedReadKey(source: Pick<Source, 'name' | 'buildUrl'>, s: SearchProfile): string {
  let url: string;
  try {
    url = source.buildUrl(s);
  } catch {
    url = `?${s.id}`;
  }
  return `${source.name}|${s.privati ? 'privati' : ''}|${url}|${s.area ? JSON.stringify(s.area) : ''}`;
}

export async function runScrapers(channels: ChannelId[], opts: RunOptions): Promise<RunResult[]> {
  const log = resolveLog(opts);
  const wanted = channels.filter((c) => SCRAPER_CHANNELS.includes(c));
  if (!wanted.length) return [];

  const { loadSearches } = await import('../config/searches.js');
  const { sources } = await import('../sources/index.js');
  const { launchBrowser, newContext } = await import('./browser.js');

  const active = sources.filter((s) => wanted.includes(s.name as ChannelId));
  if (!active.length) {
    log(`[scrapers] nessuno scraper registrato per: ${wanted.join(', ')}`);
    return wanted.map((c) => empty(c, ['scraper non registrato']));
  }

  const { describePages, depthKey, pagingPlan, readToDepth, loadDepthMarks, saveDepthMarks } = await import('../sources/paging.js');
  const depth = await loadDepthMarks();
  let depthChanged = false;
  const searches = loadSearches();
  // Tetto di prezzo sui portali: quello alto del budget, così entrano anche le case «di poco sopra».
  const fullProfile = loadProfile();
  const portalCap = portalPriceCap(fullProfile);
  // Per decidere quali schede aprire: le stesse regole senza AI di `ingest` (prezzo, locali, area…).
  const paidNames = paidServiceNames(opts.store.all().map((r) => r.listing));
  const collectedBy = new Map<ChannelId, Listing[]>();
  // La città della ricerca che ha trovato l'annuncio: è l'informazione più affidabile che c'è.
  const cityByKey = new Map<string, string>();
  const errorsBy = new Map<ChannelId, string[]>();
  const succeededBy = new Map<ChannelId, number>();
  for (const s of active) collectedBy.set(s.name as ChannelId, []);

  // La ricerca come la riceve il portale: tetto di prezzo alto e, per chi sa farlo, l'area.
  const searchFor = (source: (typeof active)[number], variant: SearchProfile): SearchProfile => {
    const capped = portalCap ? { ...variant, maxPrice: Math.max(variant.maxPrice, portalCap) } : variant;
    // 1.17.0: chi sa cercare in un'area (Immobiliare, Idealista, Casa.it col disegno, Wikicasa coi
    // quartieri) cerca solo lì; Subito e Bakeca no (`Source.area`): perderebbero i privati.
    const area = source.area ? portalSearchArea(fullProfile, variant.city) : null;
    return area ? { ...capped, area } : capped;
  };
  // Con `cercaPrivati` ogni ricerca ha una gemella «solo privati» (vedi `SearchProfile.privati`).
  const variantsOf = (profile: SearchProfile): SearchProfile[] => (fullProfile.cercaPrivati ? [profile, { ...profile, privati: true }] : [profile]);
  // Le ricerche che aprono le stesse pagine si leggono una volta (`sharedReadKey`).
  const sameReads = new Map<string, SearchProfile[]>();
  for (const profile of searches) for (const source of active) for (const variant of variantsOf(profile)) {
    if (variant.privati && source.privati === 'no') continue;
    const s = searchFor(source, variant);
    const k = sharedReadKey(source, s);
    sameReads.set(k, [...(sameReads.get(k) ?? []), s]);
  }
  const readDone = new Map<string, { label: string; listings: Listing[] }>();

  const browser = await launchBrowser();
  try {
    // `let`: la lettura delle pagine la rinnova quando un portale blocca la sessione (`renewCtx`).
    let ctx = await newContext(browser); // dentro il try: se lancia, il browser viene comunque chiuso
    try {
      for (const profile of searches) {
        if (stopRequested(opts)) break;
        const variants = variantsOf(profile);
        for (const source of active) for (const variant of variants) {
          if (stopRequested(opts)) break;
          if (variant.privati && source.privati === 'no') continue; // il portale non sa cercare solo privati
          const ch = source.name as ChannelId;
          const label = variant.privati ? `${profile.id} (solo privati)` : profile.id;
          try {
            const search = searchFor(source, variant);
            const readKey = sharedReadKey(source, search);
            const group = sameReads.get(readKey) ?? [search];
            // Interessa a una delle ricerche che leggono queste pagine: conta per lo stop e per le schede.
            const wanted = (l: Listing) => group.some((s) => matches(l, s));
            const prior = readDone.get(readKey);
            let listings: Listing[];
            if (prior) {
              listings = prior.listings;
              log(`[${ch}] ${label}: stesse pagine di ${prior.label}, lette una volta · ${listings.length} raccolti`);
            } else {
              // La prima volta a fondo, poi fino alle pagine già viste (vedi `pagingPlan`). Con più
              // ricerche sulle stesse pagine: a fondo se lo è una di loro, e il segno vale per tutte.
              const keys = group.map((s) => depthKey(source.name, s));
              const plans = keys.map((k) => pagingPlan(depth, k));
              const plan = plans.find((p) => p.deep) ?? plans[0]!;
              let pages = '';
              listings = await source.fetch(search, ctx, {
                maxPages: plan.maxPages,
                signal: opts.signal,
                isKnown: (l) => !opts.store.isNew(l),
                isRelevant: wanted,
                stopOnKnown: plan.stopOnKnown,
                // Subito, Bakeca e Casa.it filtrano davvero; gli altri mettono i privati in testa: alla prima agenzia si smette.
                ...(variant.privati && (source.privati ?? 'ordine') === 'ordine' ? { stopWhen: (l: Listing) => l.advertiser?.company === true } : {}),
                wantsDetail: (l) => (search.contratto === 'vendita' ? (l.contratto = 'vendita') : true) && opts.store.isNew(l) && wanted(l)
                  && !checkRules(provisionalRecord(l, dedupKey(l), ch, undefined, profile.city), fullProfile, paidNames),
                report: (r) => {
                  pages = describePages(r) + (plan.deep ? ', prima lettura a fondo' : '');
                  if (plan.deep && readToDepth(r)) {
                    for (const k of keys) depth[k] = new Date().toISOString();
                    depthChanged = true;
                  }
                  if (r.error) {
                    const es = errorsBy.get(ch) ?? [];
                    es.push(`${label}: ${r.error} (le pagine prima sono state lette)`);
                    errorsBy.set(ch, es);
                  }
                },
              });
              readDone.set(readKey, { label, listings });
              log(`[${ch}] ${label}: ${pages} · ${listings.length} raccolti`);
            }
            succeededBy.set(ch, (succeededBy.get(ch) ?? 0) + 1);
            const bucket = collectedBy.get(ch)!;
            for (const l of listings) {
              // Trovata da una ricerca di acquisto: le regole e l'AI la leggono come vendita.
              if (search.contratto === 'vendita') l.contratto = 'vendita';
              if (!matches(l, search)) continue;
              bucket.push(l);
              if (!cityByKey.has(dedupKey(l))) cityByKey.set(dedupKey(l), profile.city);
            }
          } catch (e) {
            const msg = `${label}: ${(e as Error).message}`;
            log(`[${ch}] ERRORE ${msg}`);
            const es = errorsBy.get(ch) ?? [];
            es.push(msg);
            errorsBy.set(ch, es);
          }
        }
      }
      if (depthChanged) await saveDepthMarks(depth);
      // Pagine mai lette per intero: annunci in lista (letti prima della 1.10.4, quando di Immobiliare
      // si prendevano solo le spese e di Idealista non le etichette) e copie doppione di una casa in
      // lista, il cui testo va all'AI con quello della copia tenuta. Tutti, una volta (`detailRead`).
      // Tre pagine di fila non lette = portale che blocca: si smette e si riprova alla scansione dopo.
      // Dalla 1.12.0 la stessa pagina dà anche foto e planimetrie (`mediaRead`).
      // Il testo cambiato rifà il voto una volta (`textChanged`), della casa e della copia che l'ha assorbita.
      const owners = copyOwners(opts.store.all());
      const unread = (src: string) => opts.store.all()
        .filter((r) => r.listing.source === src && (
          (!r.listing.detailRead && (r.status !== 'dismissed' || owners.has(r.listing.url)))
          // Lette prima della 1.12.0 senza foto e planimetrie: si riaprono una volta, solo quelle in lista.
          || (!r.listing.mediaRead && r.status !== 'dismissed')));
      const changed = (r: StoredListing, before: string | null | undefined) => {
        if (r.listing.desc === before) return;
        if (r.status !== 'dismissed' && r.ai) r.textChanged = true;
        const owner = owners.get(r.listing.url);
        if (owner?.ai) owner.textChanged = true;
      };
      // Sessione nuova (cookie puliti) al posto di quella bloccata: le ricerche sono già finite.
      const renewCtx = async () => {
        await ctx.close().catch(() => {});
        ctx = await newContext(browser);
        return ctx;
      };
      const readAll = (src: string, read1: (r: StoredListing) => Promise<boolean>, renew: () => Promise<void>) =>
        readListingPages(src, unread(src), read1, { log, stop: () => stopRequested(opts), changed, renew });
      if (active.some((s) => s.name === 'immobiliare') && !stopRequested(opts)) {
        let page = await ctx.newPage();
        try {
          await readAll('immobiliare', async (r) => {
            r.listing.desc = await readImmobiliareDetail(page, r.listing.url, r.listing.desc, r.listing);
            return true;
          }, async () => {
            await renewCtx();
            page = await ctx.newPage();
          });
        } finally {
          await page.close().catch(() => {});
        }
      }
      if (active.some((s) => s.name === 'idealista') && !stopRequested(opts)) {
        await readAll('idealista', async (r) => {
          const full = await fetchIdealistaDetail(ctx, r.listing.url);
          if (!full.text) return false;
          // La pagina ha il testo completo: sostituisce lo snippet dell'elenco.
          r.listing.desc = full.text;
          if (full.advertiser) r.listing.advertiser = full.advertiser;
          applyIdealistaMedia(r.listing, full.media);
          return true;
        }, async () => { await renewCtx(); });
      }
      // Bakeca, Wikicasa e Casa.it (1.16.0): stessa lettura, una pagina riusata e rinnovata se il portale blocca.
      const detailReaders = [
        ['bakeca', readBakecaDetail, applyBakecaDetail],
        ['wikicasa', readWikicasaDetail, applyWikicasaDetail],
        ['casa', readCasaDetail, applyCasaDetail],
      ] as const;
      for (const [src, read, apply] of detailReaders) {
        if (!active.some((s) => s.name === src) || stopRequested(opts)) continue;
        let page = await ctx.newPage();
        try {
          await readAll(src, async (r) => {
            apply(r.listing, await read(page, r.listing.url));
            return true;
          }, async () => {
            await renewCtx();
            page = await ctx.newPage();
          });
        } finally {
          await page.close().catch(() => {});
        }
      }
      // Gli annunci visibili che questa ricerca non ha più trovato: tolti o solo scivolati giù?
      // Solo per i portali che hanno risposto, altrimenti «non trovato» non vuol dire niente.
      // Scansione fermata: le ricerche non lette a fondo non dicono niente su cosa manca.
      if (opts.checkGone !== false && !stopRequested(opts)) {
        try {
          const { GONE_SOURCES, goneCandidates, markGone } = await import('./gone.js');
          const answered = active.map((s) => s.name).filter((n) => succeededBy.get(n as ChannelId) && (GONE_SOURCES as readonly string[]).includes(n));
          const seen = new Set([...collectedBy.values()].flat().map(dedupKey));
          const now = new Date().toISOString();
          await markGone(ctx, goneCandidates(opts.store.all(), answered, seen, now), now, log, opts.signal, renewCtx);
        } catch (e) {
          log(`[controllo] annunci tolti: non riuscito (${(e as Error).message})`);
        }
      }
    } finally {
      await ctx.close();
    }
  } finally {
    await browser.close();
  }

  const results: RunResult[] = [];
  for (const source of active) {
    const ch = source.name as ChannelId;
    const r = await ingest(collectedBy.get(ch) ?? [], ch, opts, { cityByKey });
    r.errors.push(...(errorsBy.get(ch) ?? []));
    r.outcome = resultOutcome(r);
    if (r.outcome === 'failed' && succeededBy.get(ch)) r.outcome = 'partial';
    results.push(r);
  }
  return results;
}

/**
 * L'annuncio come lo legge l'AI: chi pubblica (se lo sa il codice), poi la descrizione delle foto,
 * poi il testo, poi il testo delle copie su altri portali. Tutto in testa perché la descrizione si
 * taglia (`DESC_MAX` in `ai/score.ts`).
 */
export function forAi(l: Listing, vision?: string | null, walk?: WalkInfo | null, transit?: TransitInfo | null, copies: Listing[] = [], area?: string | null): Listing {
  const mezzi = transit ? `MEZZI: ${transitLabel(transit)}${transit.preferita ? ' (linea preferita, diretta)' : ''} fino al riferimento (orari del trasporto pubblico, calcolato dall'app)` : null;
  // Prima riga per chi compra: la griglia del voto e i campi da estrarre cambiano (`score.ts`).
  const sale = l.contratto === 'vendita' ? 'RICERCA: ACQUISTO (prezzo = prezzo della casa)' : null;
  // AREA (dentro o fuori dal disegno, `areaNote`) prima dei minuti: la zona si giudica con quella.
  const head = [sale, publisherNote(l), area ?? null, walkNote(walk), mezzi, vision ? `FOTO: ${vision}` : null].filter(Boolean);
  // La stessa casa su un altro portale: il suo testo può dire quello che qui manca (via Piazzi 16:
  // «transitorio 12 mesi» solo su Idealista). Il testo proprio si accorcia per farci stare la copia.
  // La copia prende tutto lo spazio che resta (09/12: con 1000 caratteri fissi, «transitorio 12 mesi» di
  // via Piazzi restava fuori).
  const withText = copies.filter((c) => c.desc?.trim());
  const own = withText.length && l.desc ? l.desc.slice(0, OWN_MAX_WITH_COPIES) : l.desc;
  const used = [...head, own].filter(Boolean).join('\n').length;
  const room = withText.length ? Math.max(COPY_MIN, Math.floor((DESC_MAX - used) / withText.length) - 40) : 0;
  const others = withText.map((c) => `STESSA CASA SU ${sourceName(c.source).toUpperCase()}: ${c.desc!.trim().slice(0, room)}`);
  const lines = [...head, own, ...others].filter(Boolean);
  return head.length || others.length ? { ...l, desc: lines.join('\n') } : l;
}

/** Con una copia doppione: il testo proprio si accorcia a tanto, la copia prende il resto di `DESC_MAX` (almeno `COPY_MIN`). */
const OWN_MAX_WITH_COPIES = 1600;
const COPY_MIN = 600;
const SOURCE_NAME: Record<string, string> = { subito: 'Subito', immobiliare: 'Immobiliare', idealista: 'Idealista', bakeca: 'Bakeca', wikicasa: 'Wikicasa', casa: 'Casa.it' };
const sourceName = (s: string): string => SOURCE_NAME[s] ?? s;
const isFbSource = (s: string): boolean => s === 'fb-group' || s === 'fb-marketplace';

/**
 * Le copie della stessa casa su altri portali, scartate come doppione di `owner` (`alsoIn`).
 * Le ripubblicazioni Facebook dello stesso autore no: hanno lo stesso testo.
 */
export function portalCopiesOf(owner: StoredListing, byUrl: ReadonlyMap<string, StoredListing>): StoredListing[] {
  return (owner.alsoIn ?? [])
    .map((u) => byUrl.get(u))
    .filter((c): c is StoredListing => Boolean(c && c !== owner && !isFbSource(c.listing.source) && c.auto?.rule === 'doppione'));
}

/** Indirizzo dell'annuncio → record, per trovare le copie dei doppioni. */
export function recordsByUrl(records: Iterable<StoredListing>): Map<string, StoredListing> {
  const m = new Map<string, StoredListing>();
  for (const r of records) m.set(r.listing.url, r);
  return m;
}

/**
 * Legge per intero le pagine `todo` di un portale, una volta (`detailRead`). Un annuncio tolto è una
 * risposta (`goneAt`), non un errore. Tre pagine di fila non lette = la sessione del browser è
 * bloccata: con `renew` se ne apre una nuova e si riprovano quelle tre. Il 09/12 Immobiliare bloccava
 * la sessione dopo ~45 pagine, e una sessione nuova leggeva subito le stesse pagine. Ci si arrende
 * solo se una sessione nuova non legge niente (blocco vero, alla scansione dopo).
 * Esportata per la prova a secco sull'archivio vero.
 */
export async function readListingPages(
  src: string,
  todo: StoredListing[],
  read1: (r: StoredListing) => Promise<boolean>,
  o: {
    log: (m: string) => void;
    stop?: () => boolean;
    changed?: (r: StoredListing, before: string | null | undefined) => void;
    renew?: () => Promise<void>;
  },
): Promise<{ read: number; gone: number; left: number; lastError: string; renewed: number }> {
  const stop = o.stop ?? (() => false);
  if (!todo.length) return { read: 0, gone: 0, left: 0, lastError: '', renewed: 0 };
  if (todo.length > 30) o.log(`[${src}] pagine da leggere per intero: ${todo.length} (qualche secondo l'una, una volta sola)…`);
  let read = 0, gone = 0, renewed = 0, answeredSinceRenew = 0;
  let lastError = '';
  let failed: StoredListing[] = []; // pagine non lette di fila
  const queue = [...todo];
  const retried = new Set<StoredListing>();
  for (let i = 0; i < queue.length; i++) {
    if (stop()) break;
    const r = queue[i]!;
    const before = r.listing.desc;
    let ok = false;
    try {
      ok = await read1(r);
    } catch (e) {
      // Annuncio tolto: è una risposta, non un blocco. Lo scartano le regole a fine canale.
      if (e instanceof GoneError) {
        const at = new Date().toISOString();
        r.goneAt = at;
        r.goneCheckedAt = at;
        gone++;
        answeredSinceRenew++;
        failed = [];
        continue;
      }
      lastError = (e as Error).message;
    }
    if (!ok) {
      failed.push(r);
      if (failed.length < 3) continue;
      // Sessione nuova solo se quella di adesso ha letto qualcosa: altrimenti è un blocco vero.
      if (!o.renew || (renewed > 0 && answeredSinceRenew === 0)) break;
      await o.renew();
      renewed++;
      answeredSinceRenew = 0;
      for (const f of failed) if (!retried.has(f)) { retried.add(f); queue.push(f); }
      failed = [];
      continue;
    }
    failed = [];
    answeredSinceRenew++;
    r.listing.detailRead = true;
    o.changed?.(r, before);
    read++;
  }
  const left = todo.length - read - gone;
  const why = stop() ? 'scansione fermata' : `il portale non risponde${lastError ? `, ultima risposta: ${lastError.slice(0, 80)}` : ''}`;
  const fresh = renewed ? ` · ${renewed} ${renewed === 1 ? 'sessione nuova' : 'sessioni nuove'} del browser` : '';
  o.log(`[${src}] pagine degli annunci in lista e delle copie: ${read}/${todo.length} lette${gone ? ` · ${gone} tolti dal portale` : ''}${fresh}${left ? ` (${left} alla prossima: ${why})` : ''}`);
  return { read, gone, left, lastError, renewed };
}

/** Copia doppione (indirizzo) → la casa in lista che l'ha assorbita. */
export function copyOwners(records: Iterable<StoredListing>): Map<string, StoredListing> {
  const m = new Map<string, StoredListing>();
  for (const r of records) {
    if (r.status === 'dismissed') continue;
    for (const u of r.alsoIn ?? []) m.set(u, r);
  }
  return m;
}

/** I minuti a piedi veri, per l'AI: il prompt le dice di usarli e di non stimarli quando mancano. */
export function walkNote(walk?: WalkInfo | null): string | null {
  if (!walk) return null;
  return `A PIEDI: ${walk.min} min fino al riferimento (${(walk.m / 1000).toFixed(1).replace('.', ',')} km di percorso, calcolato dall'app)`;
}

/** Minuti di differenza oltre i quali un voto dato con un'altra distanza va rifatto. */
const WALK_RESCORE_MIN = 5;

/** Il voto è stato dato senza i minuti a piedi veri, o con minuti molto diversi da quelli di ora. */
function walkChanged(r: StoredListing): boolean {
  if (!r.walk) return false;
  return r.scoredWalkMin == null || Math.abs(r.scoredWalkMin - r.walk.min) >= WALK_RESCORE_MIN;
}

/** Come `walkChanged`, coi minuti coi mezzi: «a 40 min a piedi» con un bus da 14 è un'altra casa. */
function transitChanged(r: StoredListing): boolean {
  if (!r.transit) return false;
  return r.scoredTransitMin == null || Math.abs(r.scoredTransitMin - r.transit.min) >= WALK_RESCORE_MIN;
}

/** Quanti voti rifare al massimo in una scansione. */
const RESCORE_PER_RUN = Infinity;
/** Quanti annunci in lista mai valutati votare al massimo in una scansione. */
const UNSCORED_PER_RUN = Infinity;

/**
 * Annunci visibili il cui «chi pubblica» è cambiato dopo il voto: il portale letto dopo (1.9.7),
 * un servizio a pagamento riconosciuto dopo. L'AI li rivaluta una volta, col dato giusto.
 * Deciso da Diego il 02/12: solo questi, non tutto l'archivio. Dal 03/12 anche quelli votati senza
 * i minuti a piedi veri (calcolati solo dopo il voto, perché servono l'indirizzo letto dall'AI).
 */
export function rescoreTargets(records: Iterable<StoredListing>, limit = RESCORE_PER_RUN, unscoredLimit = UNSCORED_PER_RUN): StoredListing[] {
  const out: StoredListing[] = [];
  const unscored: StoredListing[] = [];
  for (const r of records) {
    // Fra gli scartati solo quelli per voto segnati coi criteri nuovi (`markCriteriaChanged`).
    if (r.status === 'dismissed' && !(r.criteriaChanged && revotable(r))) continue;
    if (!r.ai) {
      unscored.push(r);
      continue;
    }
    const now = knownContact(r.listing);
    const contactChanged = now != null && r.scoredContact !== now;
    if (!contactChanged && !walkChanged(r) && !transitChanged(r) && !r.textChanged && !r.criteriaChanged) continue;
    out.push(r);
  }
  // Mai valutati ma in lista: scartati per l'area prima del voto e rimessi dai minuti a piedi o coi
  // mezzi (06/12 su C: 70 schede senza voto). Prima i più vicini.
  const near = (r: StoredListing) => Math.min(r.transit?.min ?? Infinity, r.walk?.min ?? Infinity);
  unscored.sort((a, b) => near(a) - near(b) || a.key.localeCompare(b.key));
  return [
    ...out.sort((a, b) => (b.ai?.score ?? 0) - (a.ai?.score ?? 0)).slice(0, limit),
    ...unscored.slice(0, unscoredLimit),
  ];
}

/**
 * I criteri che l'AI legge sono cambiati (profilo salvato): gli annunci in lista già votati si
 * rivotano una volta alla scansione dopo. Il 09/12 Diego ha aggiunto «monolocale solo se diviso» e
 * i 79 monolocali in lista tenevano il voto dato coi criteri vecchi. Ritorna quanti ne ha segnati.
 *
 * Dalla 1.15.0 anche gli scartati in automatico per il voto (`revotable`): con criteri più larghi
 * devono poter tornare. Il 10/12 Diego ha allargato area e minuti coi mezzi, e le 34 case di
 * Cenisia scartate col voto vecchio non sarebbero mai state rivotate.
 */
export function markCriteriaChanged(records: Iterable<StoredListing>, nowMs = Date.now()): number {
  let n = 0;
  for (const r of records) {
    if (!r.ai) continue;
    if (r.status === 'dismissed' && !revotable(r, nowMs)) continue;
    r.criteriaChanged = true;
    n++;
  }
  return n;
}

/**
 * Scartata dall'app solo per il voto (non a mano, non per altre regole) e ancora vista sul portale
 * negli ultimi `FB_MAX_POST_AGE_DAYS` giorni: con criteri nuovi vale la pena rivotarla.
 */
export function revotable(r: StoredListing, nowMs = Date.now()): boolean {
  if (r.status !== 'dismissed' || r.auto?.rule !== 'voto' || r.manualAt || !r.ai) return false;
  const seen = Date.parse(r.lastSeen);
  return Number.isFinite(seen) && nowMs - seen <= FB_MAX_POST_AGE_DAYS * 86_400_000;
}

/** Rifà il voto di `rescoreTargets`. Ritorna quanti ne ha rifatti. Non lancia. */
export async function rescoreChanged(store: ListingStore, log: LogFn, signal?: AbortSignal): Promise<number> {
  const targets = rescoreTargets(store.all());
  const profile = loadProfile();
  if (!targets.length || !aiConfigured()) return 0;
  const fresh = targets.filter((r) => !r.ai).length;
  const texts = targets.filter((r) => r.ai && r.textChanged).length;
  const criteria = targets.filter((r) => r.ai && r.criteriaChanged).length;
  const why = [texts ? `testo: ${texts}` : '', criteria ? `criteri: ${criteria}` : ''].filter(Boolean).join(', ');
  if (targets.length > fresh) log(`[rivaluto] ${targets.length - fresh} annunci: chi pubblica, i minuti a piedi o coi mezzi, il testo o i tuoi criteri sono cambiati dopo il voto${why ? ` (${why})` : ''}`);
  if (fresh) log(`[rivaluto] ${fresh} annunci in lista ancora senza voto (rimessi dai minuti a piedi o coi mezzi)`);
  const byUrl = recordsByUrl(store.all());
  try {
    const scores = await scoreBatch(targets.map((r) => forAi(r.listing, photoNote(r), r.walk, r.transit, portalCopiesOf(r, byUrl).map((c) => c.listing), areaNote(r, profile))), log, { resetPenalties: false, signal });
    let done = 0;
    for (const r of targets) {
      const res = scores.get(r.key);
      if (!res) continue;
      const before = r.ai?.score;
      r.ai = res.ai;
      r.fields = res.fields;
      r.scoredContact = knownContact(r.listing);
      r.scoredWalkMin = r.walk?.min ?? null;
      r.scoredTransitMin = r.transit?.min ?? null;
      delete r.textChanged;
      delete r.criteriaChanged;
      done++;
      log(`[rivaluto] ${r.listing.title.slice(0, 50)}: ${before ?? '-'} → ${res.ai.score}`);
    }
    return done;
  } catch (e) {
    log(`[rivaluto] non riuscito: ${(e as Error).message}`);
    return 0;
  }
}

/**
 * La seconda occhiata alle foto (`core/gallery.ts`): per le case in lista col voto alto l'AI guarda
 * fino a `fotoExtra.max` foto e le planimetrie in una richiesta, poi il voto si rifà con quello che ha
 * visto. Le immagini si copiano in locale (Subito blocca l'hotlink) e restano per la scheda.
 * Ritorna quante case ha rivotato. Non lancia: una casa non guardata tiene il voto che aveva.
 */
export async function reviewGalleries(store: ListingStore, profile: Profile, log: LogFn, signal?: AbortSignal): Promise<number> {
  if (!visionConfigured()) return 0;
  const targets = galleryTargets(store.all(), profile);
  if (!targets.length) return 0;
  const { soglia, max } = profile.fotoExtra ?? FOTO_EXTRA;
  log(`[foto] ${targets.length} case col voto da ${soglia} in su: guardo fino a ${max} foto e la planimetria…`);
  const seen: StoredListing[] = [];
  let done = 0;
  for (const r of targets) {
    if (signal?.aborted) break;
    const { photos, plans } = galleryPicks(r, max);
    try {
      const local = await cacheThumbs([...photos, ...plans]);
      const src = async (u: string): Promise<string> => {
        const p = local.get(u);
        return (p ? await readThumbDataUri(p) : null) ?? u;
      };
      const summary = await reviewGallery(await Promise.all(photos.map(src)), await Promise.all(plans.map(src)), log);
      if (summary) {
        const planimetrie = plans.map((u) => local.get(u)).filter((p): p is string => !!p);
        r.gallery = {
          at: new Date().toISOString(),
          sig: gallerySig(photos, plans),
          photos: photos.length,
          plans: plans.length,
          summary,
          // Il voto dell'AI, senza il calo delle regole: si confronta col voto nuovo, anche lui senza.
          scoreBefore: r.ai?.rawScore ?? r.ai?.score ?? null,
          ...(planimetrie.length ? { planimetrie } : {}),
        };
        // La scheda le mostra tutte: prima la copertina, poi le foto e le planimetrie in locale.
        const copies = [...photos, ...plans].map((u) => local.get(u)).filter((p): p is string => !!p);
        r.photos = [...new Set([...r.photos.slice(0, 1), ...copies])];
        // Le altre foto le ricopia `copyGalleries`, subito dopo.
        delete r.photosSig;
        seen.push(r);
      }
    } catch (e) {
      log(`[foto] ${r.listing.title.slice(0, 50)}: non riuscito (${(e as Error).message.slice(0, 80)})`);
    }
    done++;
    if (done % 5 === 0 || done === targets.length) log(`[foto] ${done}/${targets.length} case guardate`);
  }
  if (!seen.length) return 0;
  const byUrl = recordsByUrl(store.all());
  try {
    const scores = await scoreBatch(seen.map((r) => forAi(r.listing, photoNote(r), r.walk, r.transit, portalCopiesOf(r, byUrl).map((c) => c.listing), areaNote(r, profile))), log, { resetPenalties: false, signal });
    let n = 0;
    for (const r of seen) {
      const res = scores.get(r.key);
      if (!res) continue;
      r.ai = res.ai;
      r.fields = res.fields;
      r.scoredContact = knownContact(r.listing);
      r.scoredWalkMin = r.walk?.min ?? null;
      r.scoredTransitMin = r.transit?.min ?? null;
      n++;
      log(`[foto] ${r.listing.title.slice(0, 50)}: ${r.gallery?.scoreBefore ?? '-'} → ${res.ai.score} (${r.gallery?.photos} foto${r.gallery?.plans ? ' + planimetria' : ''})`);
    }
    return n;
  } catch (e) {
    log(`[foto] voto non rifatto: ${(e as Error).message}`);
    return 0;
  }
}

/**
 * Tutte le foto e le planimetrie del portale, copiate in locale per le case in lista: si sfogliano
 * sulla scheda senza aprire l'annuncio (Diego, 09/12). Niente AI, solo download (Subito blocca
 * l'hotlink). Le case scartate tornano alla sola copertina: le altre copie le pota `pruneThumbs`.
 * Ritorna quante case ha cambiato.
 */
export async function copyGalleries(store: ListingStore, log: LogFn, signal?: AbortSignal): Promise<number> {
  let changed = 0;
  for (const r of store.all()) {
    if (r.status === 'dismissed' && (r.photos.length > 1 || r.photosSig)) {
      r.photos = r.photos.slice(0, 1);
      delete r.photosSig;
      delete r.planimetrie;
      changed++;
    }
  }
  const todo = store.all().filter((r) => {
    if (r.status === 'dismissed') return false;
    const urls = [...(r.listing.photoUrls ?? []), ...(r.listing.floorplanUrls ?? [])];
    return urls.length > 0 && r.photosSig !== gallerySig(r.listing.photoUrls ?? [], r.listing.floorplanUrls ?? []);
  });
  if (todo.length) log(`[foto] copio tutte le foto di ${todo.length} case in lista, per sfogliarle sulla scheda…`);
  let done = 0, files = 0;
  for (const r of todo) {
    if (signal?.aborted) break;
    const photos = r.listing.photoUrls ?? [];
    const plans = r.listing.floorplanUrls ?? [];
    const local = await cacheThumbs([...photos, ...plans]);
    const copies = photos.map((u) => local.get(u)).filter((p): p is string => !!p);
    const planCopies = plans.map((u) => local.get(u)).filter((p): p is string => !!p);
    if (copies.length || planCopies.length) {
      // La copertina resta la prima se nessuna foto si è copiata; altrimenti la prima foto, più grande.
      r.photos = [...new Set([...(copies.length ? [] : r.photos.slice(0, 1)), ...copies, ...planCopies])];
      if (planCopies.length) r.planimetrie = planCopies;
      else delete r.planimetrie;
      files += copies.length + planCopies.length;
    }
    // Firmata anche se qualcuna non si è copiata: si riprova solo se il portale cambia le foto.
    r.photosSig = gallerySig(photos, plans);
    changed++;
    done++;
    if (done % 10 === 0 || done === todo.length) log(`[foto] ${done}/${todo.length} case · ${files} foto copiate`);
  }
  return changed;
}

/** Quanto è precisa una posizione: serve a non sostituirne una buona con una peggiore. */
const GEO_RANK = { zone: 0, street: 1, address: 2 } as const;

/** Scraper Facebook (gruppi + Marketplace) su context loggato. Richiede una sessione salvata. */
export async function runFacebook(opts: RunOptions): Promise<RunResult> {
  const log = resolveLog(opts);
  const { existsSync } = await import('node:fs');
  const { FB_STATE_PATH, FB_MAX_SCROLL, loadFbConfig } = await import('../config/facebook.js');

  if (!existsSync(FB_STATE_PATH)) {
    log(`[facebook] sessione assente (${FB_STATE_PATH}). Lancia: npm run fb:from-brave (o fb:login)`);
    return empty('facebook', [`sessione assente: ${FB_STATE_PATH}`]);
  }

  const { launchBrowser, launchPersistentProfile, newContext } = await import('./browser.js');
  const { isLoggedIn, isBrowserClosed, fbProfileDir, claimProfile, alignProfileWithState, saveFbState } = await import('../sources/fb-session.js');
  const { scrapeGroups } = await import('../sources/facebook-groups.js');
  const { scrapeMarketplace } = await import('../sources/facebook-marketplace.js');
  const { groups, market } = loadFbConfig();

  const collected: Listing[] = [];
  const errors: string[] = [];
  const onError = (message: string) => {
    errors.push(message);
    log(`[facebook] ${message}`);
  };

  // Con il profilo dell'app (creato da "Accedi da qui") si scansiona da lì: è il dispositivo che
  // Facebook conosce, e i cookie che Facebook rinnova durante la visita restano nel profilo invece
  // di andare persi a fine scansione. Senza profilo, tutto come prima: browser + file di sessione.
  type Ctx = Awaited<ReturnType<typeof newContext>>;
  let ctx: Ctx | null = null;
  let closeAll: () => Promise<void> = async () => {};
  let persistent = false;
  let release: (() => void) | null = null;
  const profileDir = fbProfileDir();
  if (existsSync(profileDir)) {
    release = claimProfile(profileDir);
    if (!release) {
      log('[facebook] il profilo del browser dell\'app è occupato da un accesso in corso: uso la sessione salvata.');
    } else {
      try {
        const opened = await launchPersistentProfile(profileDir, { headless: process.env.HEADLESS === '1' });
        const pctx = opened.ctx;
        ctx = pctx;
        persistent = true;
        closeAll = () => pctx.close();
      } catch (e) {
        release();
        release = null;
        log(`[facebook] non riesco ad aprire il profilo del browser dell'app (${(e as Error).message.split('\n')[0]}): uso la sessione salvata.`);
      }
    }
  }

  try {
    if (!ctx) {
      // Stesso browser del login (Chrome/Edge installato): la sessione resta legata a un dispositivo noto.
      const browser = await launchBrowser({ preferInstalled: true });
      try {
        const sctx = await newContext(browser, { storageState: FB_STATE_PATH });
        ctx = sctx;
        closeAll = async () => {
          await sctx.close().catch(() => {});
          await browser.close();
        };
      } catch (e) {
        await browser.close().catch(() => {});
        throw e;
      }
    }
    // Il file dice quale account usare (può venire da un altro browser): il profilo si adegua.
    if (persistent && (await alignProfileWithState(ctx, FB_STATE_PATH))) {
      log('[facebook] nel profilo dell\'app ho messo la sessione salvata (account diverso o assente).');
    }
    if (!(await isLoggedIn(ctx))) {
      log('[facebook] sessione scaduta/non valida. Rilancia: npm run fb:from-brave (o fb:login)');
      return empty('facebook', ['sessione scaduta']);
    }
    // Gruppi e Marketplace isolati: uno che fallisce non fa saltare l'altro. Il browser chiuso
    // invece ferma tutto: quello che è già stato letto si tiene, il resto non si può leggere.
    let closed = false;
    // Come i portali (1.10.0): un gruppo non letto a fondo nelle ultime 24 ore si scorre tutto
    // (`fbGroupDeep`), le altre volte ci si ferma ai post già in archivio. I post ripubblicati in altri gruppi non hanno una chiave loro: si uniscono
    // all'annuncio con lo stesso testo (`mergeRepostedFb`), e contano come già visti. Non basta
    // `alsoIn`: tiene 10 indirizzi, e il 10/12 due stanze ripubblicate ogni giorno ne erano fuori.
    const { loadDepthMarks, saveDepthMarks, fbGroupDeep, fbGroupDepthKey } = await import('../sources/paging.js');
    const depth = await loadDepthMarks();
    let depthChanged = false;
    const archived = opts.store.all().filter((r) => r.listing.source.startsWith('fb-'));
    const merged = new Set(archived.flatMap((r) => r.alsoIn ?? []));
    const signatures = new Set(archived.map((r) => textSignature(r.listing)).filter(Boolean));
    const fbPaging = {
      isKnown: (l: Listing) => !opts.store.isNew(l) || merged.has(l.url) || signatures.has(textSignature(l)),
      deep: (g: { url: string }) => fbGroupDeep(depth, g.url),
      onRead: (g: { name: string; url: string }, r: { passes: number; stop: 'known' | 'end' }) => {
        const deep = fbGroupDeep(depth, g.url);
        if (deep && r.stop === 'end') {
          depth[fbGroupDepthKey(g.url)] = new Date().toISOString();
          depthChanged = true;
        }
        log(`[fb-group] ${g.name}: ${r.passes} passate di scroll (${r.stop === 'known' ? 'poi già visti' : deep ? 'lettura completa del giorno' : 'fino in fondo'})`);
      },
    };
    try {
      collected.push(...(await scrapeGroups(ctx, groups, FB_MAX_SCROLL, onError, opts.signal, loadProfile().searches.some((s) => s.contratto === 'vendita'), fbPaging)));
      if (depthChanged) await saveDepthMarks(depth);
    } catch (e) {
      closed = isBrowserClosed(e);
      onError(closed ? (e as Error).message : `gruppi falliti: ${(e as Error).message}`);
    }
    if (!closed && !stopRequested(opts)) {
      try {
        collected.push(...(await scrapeMarketplace(ctx, market, FB_MAX_SCROLL, onError, opts.signal)));
      } catch (e) {
        closed = isBrowserClosed(e);
        onError(closed ? (e as Error).message : `marketplace fallito: ${(e as Error).message}`);
      }
    }
    // Riporta nel file i cookie rinnovati, ma solo se si è ancora dentro: un profilo uscito a metà
    // non deve sovrascrivere una sessione buona.
    if (!closed && persistent && (await isLoggedIn(ctx).catch(() => false))) {
      await saveFbState(ctx, FB_STATE_PATH).catch((e) => log(`[facebook] sessione non riesportata: ${(e as Error).message}`));
    }
  } finally {
    await closeAll().catch(() => {});
    release?.();
  }
  const result = await ingest(collected, 'facebook', opts);
  result.errors.push(...errors);
  result.outcome = resultOutcome(result);
  return result;
}

/**
 * Orchestratore: lancia i canali richiesti ISOLATI (uno che fallisce non abbatte gli altri),
 * salva l'archivio DOPO OGNI canale (durabilità incrementale) e aggrega i `RunResult`.
 * Usato sia dal server sia dai wrapper CLI.
 */
/**
 * Aggiunge un annuncio dal link incollato dall'utente: lo apre col browser dell'app, poi passa da
 * `ingest` come quelli delle scansioni (foto, voto AI, posizione, minuti, regole) e salva.
 * Già in archivio: lo riporta fra i visibili, senza riaprire la pagina.
 */
export async function runAddListing(url: string, opts: RunOptions): Promise<RunSummary> {
  const log = resolveLog(opts);
  const startedAt = new Date().toISOString();
  const runId = `add_${Date.now().toString(36)}`;
  const { identifyListingUrl, fetchSingle } = await import('../sources/single.js');
  const ref = identifyListingUrl(url);
  const channel = ref.source as ChannelId;
  const store = opts.store;
  const checkpoint = store.checkpoint();
  const existing = store.get(`${ref.source}:${ref.id}`);
  let result: RunResult;
  if (existing) {
    log(`[aggiungi] già in archivio: «${existing.listing.title}». Lo rimetto fra i visibili.`);
    existing.addedByUser = true;
    existing.manualAt = new Date().toISOString();
    if (existing.status === 'dismissed') existing.status = 'new';
    delete existing.auto;
    applyRules(store.all(), loadProfile(), existing.manualAt);
    result = { channel, collected: 1, unique: 1, fresh: 0, newRecords: [], errors: [], outcome: 'succeeded' };
  } else {
    log(`[aggiungi] apro ${ref.url}`);
    const { launchBrowser, newContext } = await import('./browser.js');
    const browser = await launchBrowser();
    let listing: Listing;
    try {
      const ctx = await newContext(browser);
      try {
        listing = await fetchSingle(ctx, ref);
      } finally {
        await ctx.close();
      }
    } finally {
      await browser.close();
    }
    log(`[aggiungi] letto: «${listing.title}»${listing.price != null ? `, ${listing.price} €` : ''}`);
    beginScoringTask();
    try {
      result = await ingest([listing], channel, opts, { manual: true });
    } finally {
      endScoringTask();
    }
  }
  try {
    await store.save();
    result.persisted = true;
  } catch (e) {
    store.restoreCheckpoint(checkpoint);
    result.persisted = false;
    result.errors.push(`salvataggio fallito: ${(e as Error).message}`);
  }
  result.outcome = resultOutcome(result);
  return { runId, channels: [channel], results: [result], startedAt, finishedAt: new Date().toISOString(), outcome: result.outcome };
}

export async function runPipeline(channels: ChannelId[], opts: RunOptions): Promise<RunSummary> {
  const { loadSearches } = await import('../config/searches.js');
  if (!loadSearches().length) {
    throw Object.assign(new Error('Configura almeno una ricerca prima di avviare la scansione.'), { code: 'PROFILE_NOT_CONFIGURED' });
  }
  beginScoringTask();
  try {
    return await executePipeline(channels, opts);
  } finally {
    endScoringTask();
  }
}

async function executePipeline(channels: ChannelId[], opts: RunOptions): Promise<RunSummary> {
  const log = resolveLog(opts);
  const startedAt = new Date().toISOString();
  const runId = `run_${Date.now().toString(36)}`;
  const results: RunResult[] = [];
  const scraperChannels = channels.filter((c) => SCRAPER_CHANNELS.includes(c));

  let saveFailed = false;
  const save = async (label: string, affected: RunResult[], checkpoint: ReturnType<ListingStore['checkpoint']>): Promise<boolean> => {
    try {
      await opts.store.save();
      for (const result of affected) result.persisted = true;
      return true;
    } catch (e) {
      saveFailed = true;
      opts.store.restoreCheckpoint(checkpoint);
      const message = `salvataggio fallito: ${(e as Error).message}`;
      log(`[${label}] ERRORE ${message}`);
      for (const result of affected) {
        result.errors.push(message);
        result.persisted = false;
        result.outcome = 'failed';
        result.newRecords = [];
        result.fresh = 0;
      }
      return false;
    }
  };

  if (channels.includes('email') && !stopRequested(opts)) {
    const checkpoint = opts.store.checkpoint();
    try {
      const { result, finalize } = await runEmail(opts);
      results.push(result);
      const saved = await save('email', [result], checkpoint);
      try {
        await finalize(saved); // markSeen SOLO dopo un save riuscito
      } catch (e) {
        const message = `finalizzazione email fallita: ${(e as Error).message}`;
        log(`[email] ERRORE ${message}`);
        result.errors.push(message);
        result.outcome = resultOutcome(result);
      }
    } catch (e) {
      log(`[email] ERRORE canale: ${(e as Error).message}`);
      results.push(empty('email', [`email: ${(e as Error).message}`]));
    }
  }

  if (scraperChannels.length && !stopRequested(opts)) {
    const checkpoint = opts.store.checkpoint();
    const channelResults: RunResult[] = [];
    try {
      channelResults.push(...(await runScrapers(scraperChannels, opts)));
    } catch (e) {
      log(`[scrapers] ERRORE canale: ${(e as Error).message}`);
      for (const c of scraperChannels) channelResults.push(empty(c, [`scrapers: ${(e as Error).message}`]));
    }
    results.push(...channelResults);
    await save('scrapers', channelResults, checkpoint);
  }

  if (channels.includes('facebook') && !stopRequested(opts)) {
    const checkpoint = opts.store.checkpoint();
    let result: RunResult;
    try {
      result = await runFacebook(opts);
    } catch (e) {
      log(`[facebook] ERRORE canale: ${(e as Error).message}`);
      result = empty('facebook', [`facebook: ${(e as Error).message}`]);
    }
    results.push(result);
    await save('facebook', [result], checkpoint);
  }

  // Voti dati senza sapere chi pubblica davvero: si rifanno (pochi, solo i visibili).
  if (!saveFailed && !stopRequested(opts) && (opts.score ?? aiConfigured())) {
    const checkpoint = opts.store.checkpoint();
    const n = await rescoreChanged(opts.store, log, opts.signal);
    if (n) {
      applyRules(opts.store.all(), loadProfile(), new Date().toISOString());
      await save('rivaluto', [], checkpoint);
    }
  }

  // Le case col voto alto: più foto e la planimetria, poi il voto si rifà (fino a 5 foto, 09/12).
  if (!saveFailed && !stopRequested(opts) && (opts.score ?? aiConfigured()) && (opts.vision ?? visionConfigured())) {
    const checkpoint = opts.store.checkpoint();
    const profile = loadProfile();
    const n = await reviewGalleries(opts.store, profile, log, opts.signal);
    if (n) {
      const r = applyRules(opts.store.all(), profile, new Date().toISOString());
      if (r.dismissed || r.restored) log(`[foto] dopo il voto nuovo: ${r.dismissed} scartati · ${r.restored} rimessi fra i nuovi`);
      await save('foto', [], checkpoint);
    }
  }

  // Tutte le foto delle case in lista, da sfogliare sulla scheda (senza AI).
  if (!saveFailed && !stopRequested(opts)) {
    const checkpoint = opts.store.checkpoint();
    if (await copyGalleries(opts.store, log, opts.signal)) await save('foto in scheda', [], checkpoint);
  }

  await closeBrowserImages(); // il browser delle foto di Bakeca, se si è aperto: non aspetta l'inattività

  // Le miniature degli annunci potati resterebbero su disco per sempre. Best-effort: una pulizia
  // fallita non è mai un buon motivo per far fallire un run.
  if (!saveFailed) {
    try {
      const removed = await pruneThumbs(opts.store.all().flatMap((r) => r.photos));
      if (removed) log(`🧹 miniature non più referenziate: ${removed} rimosse`);
    } catch {
      /* ignora */
    }
  }

  const finishedAt = new Date().toISOString();
  const totFresh = results.reduce((n, r) => n + r.fresh, 0);
  const stopped = stopRequested(opts);
  // Fermata da te non è «riuscita»: manca del lavoro, anche se nessun canale ha sbagliato.
  const outcome: RunOutcome = stopped
    ? (results.length && results.every((r) => r.outcome === 'failed') ? 'failed' : 'partial')
    : results.every((r) => r.outcome === 'succeeded')
      ? 'succeeded'
      : results.every((r) => r.outcome === 'failed') ? 'failed' : 'partial';
  const label = stopped ? '⏹ fermata da te' : outcome === 'succeeded' ? '✅ completata' : outcome === 'partial' ? '⚠️ completata con problemi' : '❌ fallita';
  log(`${label} · Run ${runId} · nuovi salvati: ${totFresh} · in memoria: ${opts.store.size}${stopped ? ' · il resto lo finisce la prossima scansione' : ''}`);
  return { runId, channels, results, startedAt, finishedAt, outcome, ...(stopped ? { stopped: true } : {}) };
}
