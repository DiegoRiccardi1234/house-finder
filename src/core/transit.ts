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
}

interface CacheEntry {
  r: Omit<TransitInfo, 'pair'> | null;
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
    cache = JSON.parse(await readFile(path, 'utf8')) as Record<string, CacheEntry>;
  } catch {
    cache = {};
  }
  cacheFile = path;
  return cache;
}

const r4 = (n: number) => n.toFixed(4);
/** 4 decimali ≈ 10 m: basta per i mezzi. Dentro anche ora d'arrivo e cambi, che cambiano la risposta. */
export const transitKey = (from: Pick<GeoPoint, 'lat' | 'lng'>, to: Pick<GeoPoint, 'lat' | 'lng'>, c: Pick<Commute, 'arrivo' | 'cambiMax'>): string =>
  `${r4(from.lat)},${r4(from.lng)}>${r4(to.lat)},${r4(to.lng)}@${c.arrivo}/${c.cambiMax}`;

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

/** Il viaggio più corto con al massimo `cambiMax` cambi, che usi davvero un mezzo. */
export function bestItinerary(its: MotisItinerary[], cambiMax: number): Omit<TransitInfo, 'pair'> | null {
  let best: Omit<TransitInfo, 'pair'> | null = null;
  for (const it of its) {
    const legs = it.legs ?? [];
    const rides = legs.filter((l) => l.mode && l.mode !== 'WALK' && l.mode !== 'BIKE' && l.mode !== 'CAR');
    if (!rides.length || typeof it.duration !== 'number') continue;
    const transfers = it.transfers ?? Math.max(0, rides.length - 1);
    if (transfers > cambiMax) continue;
    const min = Math.max(1, Math.round(it.duration / 60));
    if (best && best.min <= min) continue;
    // «GTT Servizio Extraurbano» (es. 1511 Torino–Giaveno, visto il 06/12): passa più di rado, va detto.
    const lines = rides.map((l) => `${MODE_LABEL[l.mode!] ?? l.mode!.toLowerCase()} ${l.routeShortName ?? l.displayName ?? ''}`.trim() + (/extraurban/i.test(l.agencyName ?? '') ? ' (extraurbano)' : ''));
    best = { min, transfers, lines };
  }
  return best;
}

/**
 * Il viaggio coi mezzi. `'none'` = il servizio ha risposto e non c'è un percorso entro i cambi
 * (si ricorda, non si richiede); `null` = servizio giù o risposta strana (si riprova la volta dopo).
 */
export async function transitTrip(
  from: Pick<GeoPoint, 'lat' | 'lng'>,
  to: Pick<GeoPoint, 'lat' | 'lng'>,
  c: Pick<Commute, 'arrivo' | 'cambiMax'>,
  opts: TransitOptions = {},
): Promise<TransitInfo | 'none' | null> {
  const path = opts.cachePath ?? CACHE_PATH;
  const store = await loadCache(path);
  const pair = transitKey(from, to, c);
  const now = opts.now ?? new Date();
  const hit = store[pair];
  if (hit && now.getTime() - Date.parse(hit.at) < CACHE_DAYS * 86_400_000) return hit.r ? { ...hit.r, pair } : 'none';
  let r: Omit<TransitInfo, 'pair'> | null;
  try {
    const q = new URLSearchParams({
      fromPlace: `${from.lat},${from.lng}`,
      toPlace: `${to.lat},${to.lng}`,
      time: nextWeekdayArrival(c.arrivo, now),
      arriveBy: 'true',
    });
    const fetchFn = opts.fetchFn ?? fetch;
    const body = await throttled(opts.delayMs ?? 1100, async () => {
      const res = await fetchFn(`${TRANSIT_URL}?${q}`, { headers: HEADERS, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as { itineraries?: MotisItinerary[] };
    });
    if (!Array.isArray(body.itineraries)) return null; // formato strano: si riprova la volta dopo
    r = bestItinerary(body.itineraries, c.cambiMax);
  } catch {
    return null; // servizio giù o lento: niente cache, si riprova alla prossima scansione
  }
  store[pair] = { r, at: now.toISOString() };
  await writeJsonAtomic(path, store).catch(() => {});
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
