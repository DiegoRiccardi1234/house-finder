import { readFile } from 'node:fs/promises';
import type { GeoPoint } from './types.js';
import { writeJsonAtomic } from './atomic.js';
import { APP_VERSION } from '../version.js';

/**
 * Minuti a piedi fra un annuncio e il punto di riferimento (la sede di lavoro), con il routing
 * pedonale di OpenStreetMap. Approvato da Diego il 24/11: si mandano solo le due coordinate.
 *
 * Stesse regole d'uso del geocoder (`geocode.ts`): una richiesta alla volta, almeno 1 s fra due,
 * User-Agent dell'app senza dati personali, cache su disco. Non solleva mai: senza risposta
 * l'annuncio resta con la sola distanza in linea d'aria.
 *
 * Minuti = metri / 80, la regola usata il 24/11: la durata di OSRM per i pedoni è più lenta del
 * vero (1391 m → 19 min) e cambierebbe da un server all'altro.
 */

export const WALK_URL = 'https://routing.openstreetmap.de/routed-foot/route/v1/driving';
const CACHE_PATH = process.env.WALKCACHE_PATH ?? 'state/walkcache.json';
export const WALK_M_PER_MIN = 80;
/** Linea d'aria → percorso a piedi, per la stima quando il percorso vero non c'è. */
export const DETOUR = 1.3;

type FetchFn = typeof fetch;

export interface WalkOptions {
  fetchFn?: FetchFn;
  cachePath?: string;
  delayMs?: number;
}

/** Il percorso salvato sull'annuncio: per quale coppia di punti vale. */
export interface WalkInfo {
  min: number;
  m: number;
  /** Chiave della coppia (annuncio → riferimento): se uno dei due cambia, va rifatto. */
  pair: string;
}

interface CacheEntry { m: number | null; at: string }

const HEADERS = { 'User-Agent': `HouseFinder/${APP_VERSION} (+https://github.com/DiegoRiccardi1234/house-finder)` };

let cache: Record<string, CacheEntry> | null = null;
let cacheFile = '';
let last = 0;
let chain: Promise<unknown> = Promise.resolve();

/** Solo per i test: dimentica cache in memoria e ritmo. */
export function resetWalker(): void {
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

const r5 = (n: number) => n.toFixed(5);
/** 5 decimali ≈ 1 m: due annunci nello stesso punto condividono il percorso. */
export const pairKey = (from: Pick<GeoPoint, 'lat' | 'lng'>, to: Pick<GeoPoint, 'lat' | 'lng'>): string =>
  `${r5(from.lat)},${r5(from.lng)}>${r5(to.lat)},${r5(to.lng)}`;

export const minutesOf = (m: number): number => Math.max(1, Math.round(m / WALK_M_PER_MIN));

/** Metri a piedi da `from` a `to`, o `null` se il servizio non risponde o non trova strada. */
export async function walkMeters(
  from: Pick<GeoPoint, 'lat' | 'lng'>,
  to: Pick<GeoPoint, 'lat' | 'lng'>,
  opts: WalkOptions = {},
): Promise<number | null> {
  const path = opts.cachePath ?? CACHE_PATH;
  const store = await loadCache(path);
  const k = pairKey(from, to);
  if (store[k]) return store[k]!.m;
  let m: number | null = null;
  try {
    const url = `${WALK_URL}/${from.lng},${from.lat};${to.lng},${to.lat}?overview=false`;
    const fetchFn = opts.fetchFn ?? fetch;
    const body = await throttled(opts.delayMs ?? 1100, async () => {
      const res = await fetchFn(url, { headers: HEADERS, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as { code?: string; routes?: { distance?: number }[] };
    });
    const d = body.routes?.[0]?.distance;
    // «NoRoute» è una risposta: si salva vuota. Un formato strano no: si riprova la volta dopo.
    if (body.code === 'Ok' && typeof d === 'number' && Number.isFinite(d)) m = Math.round(d);
    else if (body.code !== 'NoRoute') return null;
  } catch {
    return null; // servizio giù o lento: niente cache, si riprova alla prossima scansione
  }
  store[k] = { m, at: new Date().toISOString() };
  await writeJsonAtomic(path, store).catch(() => {});
  return m;
}

/** Il percorso vale per una posizione abbastanza precisa: via o civico, non il solo quartiere. */
export const walkable = (geo: GeoPoint | null | undefined): geo is GeoPoint => !!geo && geo.precision !== 'zone';
