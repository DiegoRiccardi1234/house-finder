import { readFile } from 'node:fs/promises';
import type { GeoPoint } from './types.js';
import type { Commute } from '../config/profile.js';
import { writeJsonAtomic } from './atomic.js';
import { APP_VERSION } from '../version.js';

/**
 * Minuti coi mezzi pubblici fra un annuncio e il riferimento, con Transitous (MOTIS, dati aperti
 * GTT): gratis, senza chiave. Approvato da Diego il 06/12: si mandano solo le due coordinate e
 * l'ora d'arrivo. Verificato quel giorno: Torricelli 2 → CSI 19-20 min, bus 4N/14, nessun cambio.
 *
 * Gli orari sono quelli pubblicati (gli stessi di Google Maps, senza ritardi in tempo reale): per
 * scegliere una casa conta il viaggio di un giorno feriale qualunque, non quello di stamattina.
 *
 * Stesse regole del percorso a piedi (`walk.ts`): una richiesta alla volta, almeno 1 s fra due,
 * User-Agent dell'app senza dati personali, cache su disco, mai eccezioni.
 */

export const TRANSIT_URL = 'https://api.transitous.org/api/v5/plan';
const CACHE_PATH = process.env.TRANSITCACHE_PATH ?? 'state/transitcache.json';
/** Gli orari cambiano col cambio stagione: dopo un mese si richiede. */
const CACHE_DAYS = 30;

type FetchFn = typeof fetch;

export interface TransitOptions {
  fetchFn?: FetchFn;
  cachePath?: string;
  delayMs?: number;
  /** Per i test: «adesso». */
  now?: Date;
}

/** Il viaggio salvato sull'annuncio. */
export interface TransitInfo {
  /** Minuti dalla partenza a piedi da casa all'arrivo a piedi al riferimento. */
  min: number;
  transfers: number;
  /** «tram 10», «bus 4N». */
  lines: string[];
  /** Per quale coppia di punti e quali impostazioni vale: se cambia, va rifatto. */
  pair: string;
  /** Usa una delle linee preferite del profilo, senza cambi. */
  preferita?: boolean;
}

/** Un percorso possibile come l'ha dato il servizio, prima di applicare le scelte del profilo. */
export interface TransitOption {
  min: number;
  transfers: number;
  lines: string[];
  /** Usa almeno una linea extraurbana (passano di rado). */
  extra?: boolean;
}

/** Le impostazioni del profilo che decidono quale percorso vale. */
export type TransitPrefs = Pick<Commute, 'arrivo' | 'cambiMax'> & Partial<Pick<Commute, 'mezziMax' | 'lineePreferite' | 'escludiExtraurbani'>>;

interface CacheEntry {
  /** Tutti i percorsi trovati (dalla 1.11: prima si salvava solo il più breve, e il tram 10 si perdeva). */
  o: TransitOption[];
  at: string;
}

const HEADERS = { 'User-Agent': `HouseFinder/${APP_VERSION} (+https://github.com/DiegoRiccardi1234/house-finder)` };

let cache: Record<string, CacheEntry> | null = null;
let cacheFile = '';
let last = 0;
let chain: Promise<unknown> = Promise.resolve();

/** Solo per i test: dimentica cache in memoria e ritmo. */
export function resetTransit(): void {
  cache = null;
  cacheFile = '';
  last = 0;
  chain = Promise.resolve();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function throttled<T>(delayMs: number, work: () => Promise<T>): Promise<T> {
  const run = chain.then(async () => {
    const wait = last + delayMs - Date.now();
    if (wait > 0) await sleep(wait);
    try {
      return await work();
    } finally {
      last = Date.now();
    }
  });
  chain = run.catch(() => {});
  return run;
}

async function loadCache(path: string): Promise<Record<string, CacheEntry>> {
  if (cache && cacheFile === path) return cache;
  try {
    const all = JSON.parse(await readFile(path, 'utf8')) as Record<string, Partial<CacheEntry>>;
    // Le voci di prima della 1.11 avevano solo il percorso già scelto: si rifanno.
    cache = Object.fromEntries(Object.entries(all).filter(([, e]) => Array.isArray(e.o))) as Record<string, CacheEntry>;
  } catch {
    cache = {};
  }
  cacheFile = path;
  return cache;
}

const r4 = (n: number) => n.toFixed(4);
const coords = (from: Pick<GeoPoint, 'lat' | 'lng'>, to: Pick<GeoPoint, 'lat' | 'lng'>): string =>
  `${r4(from.lat)},${r4(from.lng)}>${r4(to.lat)},${r4(to.lng)}`;

/** La voce della cache: i percorsi grezzi dipendono solo dai punti e dall'ora d'arrivo. */
const rawKey = (from: Pick<GeoPoint, 'lat' | 'lng'>, to: Pick<GeoPoint, 'lat' | 'lng'>, arrivo: string): string =>
  `${coords(from, to)}@${arrivo}/v2`;

/**
 * Per quale coppia e quali scelte vale il percorso salvato sull'annuncio. 4 decimali ≈ 10 m. Dentro
 * anche cambi, linee preferite ed extraurbani: se cambiano si rifà la scelta (dalla cache, senza rete).
 */
export const transitKey = (from: Pick<GeoPoint, 'lat' | 'lng'>, to: Pick<GeoPoint, 'lat' | 'lng'>, c: TransitPrefs): string =>
  `${coords(from, to)}@${c.arrivo}/v2/${c.cambiMax}/${c.mezziMax ?? ''}/${c.escludiExtraurbani ? 'x' : ''}/${(c.lineePreferite ?? []).join('+')}`;

// Feste nazionali e il patrono di Torino (24/06): in quei giorni gli orari sono festivi.
const HOLIDAYS = new Set(['01-01', '01-06', '04-25', '05-01', '06-02', '06-24', '08-15', '11-01', '12-08', '12-25', '12-26']);

/**
 * Il prossimo mercoledì non festivo, all'ora d'arrivo di Torino, in UTC. Mercoledì: un feriale
 * pieno lontano dai ponti del lunedì e del venerdì.
 */
export function nextWeekdayArrival(arrivo: string, now: Date = new Date()): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  while (d.getUTCDay() !== 3 || HOLIDAYS.has(d.toISOString().slice(5, 10))) d.setUTCDate(d.getUTCDate() + 1);
  const [h, m] = arrivo.split(':').map(Number);
  const guess = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h!, m!);
  // Ora di Roma in quel momento (CET/CEST), senza librerie: la differenza fra le due letture.
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(guess));
  const romeH = Number(parts.find((p) => p.type === 'hour')!.value);
  const romeM = Number(parts.find((p) => p.type === 'minute')!.value);
  const offsetMin = (romeH * 60 + romeM) - (h! * 60 + m!);
  return new Date(guess - offsetMin * 60_000).toISOString().replace('.000', '');
}

const MODE_LABEL: Record<string, string> = {
  BUS: 'bus', TRAM: 'tram', SUBWAY: 'metro', METRO: 'metro', RAIL: 'treno', REGIONAL_RAIL: 'treno',
  REGIONAL_FAST_RAIL: 'treno', SUBURBAN: 'treno', COACH: 'pullman', FERRY: 'traghetto', FUNICULAR: 'funicolare',
};

interface MotisLeg { mode?: string; routeShortName?: string; displayName?: string; agencyName?: string }
interface MotisItinerary { duration?: number; transfers?: number; legs?: MotisLeg[] }

/**
 * Tutti i percorsi che usano davvero un mezzo, uno per combinazione di linee (il più rapido).
 * Il servizio ne dà 6-10 (`numItineraries`): verificato il 09/12, Crocetta → CSI dà bus 1511
 * extraurbano 15 min, tram 10 25 min, bus 4N 24 min, bus 42 + 4N 21 min.
 */
export function itineraryOptions(its: MotisItinerary[]): TransitOption[] {
  const byLines = new Map<string, TransitOption>();
  for (const it of its) {
    const legs = it.legs ?? [];
    const rides = legs.filter((l) => l.mode && l.mode !== 'WALK' && l.mode !== 'BIKE' && l.mode !== 'CAR');
    if (!rides.length || typeof it.duration !== 'number') continue;
    const transfers = it.transfers ?? Math.max(0, rides.length - 1);
    const min = Math.max(1, Math.round(it.duration / 60));
    // «GTT Servizio Extraurbano» (es. 1511 Torino–Giaveno, visto il 06/12): passa più di rado, va detto.
    const extra = rides.some((l) => /extraurban/i.test(l.agencyName ?? ''));
    const lines = rides.map((l) => `${MODE_LABEL[l.mode!] ?? l.mode!.toLowerCase()} ${l.routeShortName ?? l.displayName ?? ''}`.trim() + (/extraurban/i.test(l.agencyName ?? '') ? ' (extraurbano)' : ''));
    const key = lines.join('+');
    const prev = byLines.get(key);
    if (prev && prev.min <= min) continue;
    byLines.set(key, extra ? { min, transfers, lines, extra } : { min, transfers, lines });
  }
  return [...byLines.values()].sort((a, b) => a.min - b.min || a.transfers - b.transfers);
}

/** Quanto può costare in più, in minuti, evitare un cambio. */
export const DIRECT_SLACK_MIN = 10;

const lineName = (label: string): string => label.replace(/\s*\(extraurbano\)$/, '').trim().toLowerCase();

/** La linea è fra le preferite? «10» vale per «tram 10» e «bus 10»; «tram 10» solo per il tram. */
export function isPreferredLine(label: string, preferite: readonly string[] | undefined): boolean {
  const name = lineName(label);
  const short = name.split(' ').slice(1).join(' ');
  return (preferite ?? []).some((p) => {
    const want = p.trim().toLowerCase().replace(/\s+/g, ' ');
    return want.includes(' ') ? want === name : want === short;
  });
}

/**
 * Il percorso che vale per il profilo. Si scartano quelli oltre i cambi ammessi e, se chiesto, quelli
 * extraurbani. Poi, nell'ordine: una linea preferita diretta entro il tempo massimo, un mezzo diretto
 * entro il tempo massimo, il più rapido. Un viaggio diretto vale più di uno appena più corto col cambio.
 */
export function pickItinerary(options: TransitOption[], c: TransitPrefs): Omit<TransitInfo, 'pair'> | null {
  const ok = options.filter((o) => o.transfers <= c.cambiMax && !(c.escludiExtraurbani && o.extra));
  if (!ok.length) return null;
  const max = c.mezziMax ?? Infinity;
  const fastest = (list: TransitOption[]) => list.reduce((a, b) => (b.min < a.min ? b : a));
  const preferred = ok.filter((o) => o.transfers === 0 && o.min <= max && o.lines.some((l) => isPreferredLine(l, c.lineePreferite)));
  if (preferred.length) {
    const o = fastest(preferred);
    return { min: o.min, transfers: o.transfers, lines: o.lines, preferita: true };
  }
  // Diretto sì, ma non a ogni costo: al massimo 10 minuti più lento del più rapido.
  const best = fastest(ok);
  const direct = ok.filter((o) => o.transfers === 0 && o.min <= max && o.min <= best.min + DIRECT_SLACK_MIN);
  const o = direct.length ? fastest(direct) : best;
  return { min: o.min, transfers: o.transfers, lines: o.lines };
}

/** Compatibilità: il più rapido entro i cambi, senza preferenze. */
export function bestItinerary(its: MotisItinerary[], cambiMax: number): Omit<TransitInfo, 'pair'> | null {
  const ok = itineraryOptions(its).filter((o) => o.transfers <= cambiMax);
  const o = ok[0];
  return o ? { min: o.min, transfers: o.transfers, lines: o.lines } : null;
}

/**
 * Il viaggio coi mezzi. `'none'` = il servizio ha risposto e non c'è un percorso che vada bene al
 * profilo (si ricorda, non si richiede); `null` = servizio giù o risposta strana (si riprova la volta dopo).
 * I percorsi grezzi restano in cache: cambiare cambi o linee preferite non richiede la rete.
 */
export async function transitTrip(
  from: Pick<GeoPoint, 'lat' | 'lng'>,
  to: Pick<GeoPoint, 'lat' | 'lng'>,
  c: TransitPrefs,
  opts: TransitOptions = {},
): Promise<TransitInfo | 'none' | null> {
  const path = opts.cachePath ?? CACHE_PATH;
  const store = await loadCache(path);
  const pair = transitKey(from, to, c);
  const raw = rawKey(from, to, c.arrivo);
  const now = opts.now ?? new Date();
  const hit = store[raw];
  let options: TransitOption[];
  if (hit && now.getTime() - Date.parse(hit.at) < CACHE_DAYS * 86_400_000) {
    options = hit.o;
  } else {
    try {
      const q = new URLSearchParams({
        fromPlace: `${from.lat},${from.lng}`,
        toPlace: `${to.lat},${to.lng}`,
        time: nextWeekdayArrival(c.arrivo, now),
        arriveBy: 'true',
        numItineraries: '10',
      });
      const fetchFn = opts.fetchFn ?? fetch;
      const body = await throttled(opts.delayMs ?? 1100, async () => {
        const res = await fetchFn(`${TRANSIT_URL}?${q}`, { headers: HEADERS, signal: AbortSignal.timeout(15_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as { itineraries?: MotisItinerary[] };
      });
      if (!Array.isArray(body.itineraries)) return null; // formato strano: si riprova la volta dopo
      options = itineraryOptions(body.itineraries);
    } catch {
      return null; // servizio giù o lento: niente cache, si riprova alla prossima scansione
    }
    store[raw] = { o: options, at: now.toISOString() };
    await writeJsonAtomic(path, store).catch(() => {});
  }
  const r = pickItinerary(options, c);
  return r ? { ...r, pair } : 'none';
}

/** «19 min, tram 10» / «28 min, bus 4N + tram 10 (1 cambio)». */
export function transitLabel(t: Pick<TransitInfo, 'min' | 'transfers' | 'lines'>): string {
  const cambi = t.transfers ? ` (${t.transfers} ${t.transfers === 1 ? 'cambio' : 'cambi'})` : '';
  return `${t.min} min, ${t.lines.join(' + ')}${cambi}`;
}

/** Entro le soglie di spostamento? A piedi o coi mezzi. */
export function withinCommute(c: Commute, walkMin: number | null | undefined, transit: TransitInfo | null | undefined): boolean {
  if (walkMin != null && walkMin <= c.aPiediMax) return true;
  return !!transit && transit.min <= c.mezziMax && transit.transfers <= c.cambiMax;
}

/**
 * Fuori dall'area disegnata: resta? Con `fuoriArea: 'piedi-o-preferite'` vale solo il percorso a
 * piedi o una linea preferita diretta entro il tempo massimo (Diego, 09/12: «il 10 mi porta al lavoro»).
 */
export function savesOutsideArea(c: Commute, walkMin: number | null | undefined, transit: TransitInfo | null | undefined): boolean {
  if (c.fuoriArea !== 'piedi-o-preferite') return withinCommute(c, walkMin, transit);
  if (walkMin != null && walkMin <= c.aPiediMax) return true;
  return !!transit?.preferita && transit.transfers === 0 && transit.min <= c.mezziMax;
}
