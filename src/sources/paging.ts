import { readFile } from 'node:fs/promises';
import type { Listing } from '../core/types.js';
import { BlockedError } from './page-utils.js';
import { writeJsonAtomic } from '../core/atomic.js';

/**
 * Più pagine di risultati per ricerca, in ordine di data.
 *
 * Fino alla 1.9.13 ogni portale leggeva solo la prima pagina dei più recenti di tutta la città:
 * Immobiliare ne mostrava 25 su ~400, Idealista 30 su ~240. Il 06/12 Diego ha trovato da solo sei
 * annunci Idealista (fra cui via Pasquale Paoli, 400 €, 5 minuti a piedi) mai entrati in archivio.
 *
 * Si va avanti finché:
 * - una pagina intera è già in archivio (gli annunci sono in ordine di data: dopo ci sono i vecchi),
 *   contando solo gli annunci che la ricerca vuole (`isRelevant`);
 * - si arriva al tetto di pagine (più alto alla prima scansione di quel portale);
 * - il portale non ha più risultati (pagina vuota o uguale alla precedente);
 * - una pagina dopo la prima si blocca o fallisce: le pagine già lette restano, con l'errore detto.
 * La prima pagina che fallisce fa fallire la ricerca, come prima.
 */

export interface PageOptions {
  /** Pagine al massimo per questa ricerca. Default 1: chi non passa niente legge come prima. */
  maxPages?: number;
  /** L'annuncio è già in archivio? Serve a fermarsi presto. */
  isKnown?: (l: Listing) => boolean;
  /** Fermarsi a una pagina tutta già vista (default sì). No alla prima lettura a fondo; `isKnown` resta per altro (dettagli). */
  stopOnKnown?: boolean;
  /**
   * L'annuncio interessa alla ricerca (locali, prezzo)? Chi non interessa non entra in archivio, quindi
   * non è mai «già visto»: per lo stop conta solo chi interessa. Senza: tutti. Casa.it e Wikicasa non
   * filtrano i locali nell'indirizzo, e il 14/12 i trilocali di ogni pagina tenevano aperte tutte le
   * pagine (Casa.it al tetto di 6 con 3 case nuove).
   */
  isRelevant?: (l: Listing) => boolean;
  /** Pausa fra due pagine, per non sembrare un robot (default ~2 s, casuale). */
  pauseMs?: number;
  /** Come è andata: pagine lette e perché si è fermato. */
  report?: (r: PageReport) => void;
  /**
   * Vale la pagina di dettaglio? Nuovo e non scartato dalle regole che si decidono senza AI: le spese
   * di Immobiliare stanno solo lì, e aprirla per una casa fuori area è tempo perso.
   */
  wantsDetail?: (l: Listing) => boolean;
  /** Scansione fermata da chi la guarda: niente pagine dopo quella in corso (né schede). */
  signal?: AbortSignal;
  /**
   * Fermarsi dopo la pagina che contiene un annuncio così. Serve alle ricerche «solo privati» dei
   * portali che non filtrano ma ordinano (privati prima, agenzie dopo): dalla prima agenzia in poi
   * sono tutte agenzie, già lette dalla ricerca normale.
   */
  stopWhen?: (l: Listing) => boolean;
}

export type StopReason = 'known' | 'cap' | 'end' | 'error' | 'stopped' | 'agency';

export interface PageReport {
  pages: number;
  stop: StopReason;
  /** Solo con `stop: 'error'`: cosa è successo alla pagina dopo l'ultima letta. */
  error?: string;
}

/** Pagine di default per scansione, e alla prima scansione di un portale (archivio senza i suoi annunci). */
export const DEFAULT_MAX_PAGES = 6;
export const FIRST_SCAN_MAX_PAGES = 12;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function paginate(readPage: (n: number) => Promise<Listing[]>, opts: PageOptions = {}): Promise<Listing[]> {
  const max = Math.max(1, Math.floor(opts.maxPages ?? 1));
  const out: Listing[] = [];
  const seen = new Set<string>();
  let pages = 0;
  let stop: StopReason = 'cap';
  let error: string | undefined;
  for (let n = 1; n <= max; n++) {
    if (n > 1 && opts.signal?.aborted) {
      stop = 'stopped';
      break;
    }
    if (n > 1) await sleep(opts.pauseMs ?? 1500 + Math.floor(Math.random() * 1000));
    let list: Listing[];
    try {
      list = await readPage(n);
    } catch (e) {
      if (n === 1) throw e;
      stop = 'error';
      error = e instanceof BlockedError ? `pagina ${n}: ${(e as Error).message}` : `pagina ${n} non letta: ${(e as Error).message}`;
      break;
    }
    const fresh = list.filter((l) => !seen.has(l.id));
    pages = n;
    if (!fresh.length) {
      stop = 'end';
      break;
    }
    for (const l of fresh) seen.add(l.id);
    out.push(...fresh);
    if (opts.stopWhen && fresh.some(opts.stopWhen)) {
      stop = 'agency';
      break;
    }
    // Una pagina di soli annunci che non interessano non dice niente sull'età: si va avanti.
    const relevant = opts.isRelevant ? fresh.filter(opts.isRelevant) : fresh;
    if (opts.isKnown && opts.stopOnKnown !== false && relevant.length && relevant.every(opts.isKnown)) {
      stop = 'known';
      break;
    }
  }
  opts.report?.({ pages, stop, ...(error ? { error } : {}) });
  return out;
}

/** Riga di log: «pagine 1-4 (già viste)». */
export function describePages(r: PageReport): string {
  const range = r.pages > 1 ? `pagine 1-${r.pages}` : 'pagina 1';
  const why = { known: 'poi già viste', cap: 'tetto raggiunto', end: 'finiti i risultati', error: 'interrotto', stopped: 'scansione fermata', agency: 'poi solo agenzie' }[r.stop];
  return `${range} (${why})`;
}

/**
 * Ricerche già lette a fondo. «Fermati alla prima pagina già vista» vale solo dopo: alla prima
 * scansione con le pagine (06/12, copia di prova) l'archivio conteneva già la pagina 1 di
 * Immobiliare letta dalle versioni precedenti, e la scansione si fermava lì senza mai vedere la 2.
 * La chiave comprende tetto e locali: cambiare la ricerca (es. budget più alto) la rilegge a fondo.
 */
const DEPTH_PATH = process.env.PAGING_STATE_PATH ?? 'state/paging.json';

export type DepthMarks = Record<string, string>;

export function depthKey(source: string, s: { id: string; maxPrice: number; minRooms?: number; maxRooms?: number; privati?: boolean; contratto?: string; area?: [number, number][] }): string {
  return `${source}:${s.id}:${s.maxPrice}:${s.minRooms ?? ''}-${s.maxRooms ?? ''}${s.contratto === 'vendita' ? ':vendita' : ''}${s.privati ? ':privati' : ''}${s.area ? `:area-${areaHash(s.area)}` : ''}`;
}

/** Un'impronta corta dell'area: ridisegnarla fa rileggere a fondo la ricerca. */
function areaHash(area: [number, number][]): string {
  let h = 0;
  for (const c of area.flat().join(',')) h = (h * 31 + c.charCodeAt(0)) | 0;
  return (h >>> 0).toString(36);
}

/** Più letture (una per quartiere) dette come una: pagine sommate, il motivo più serio. */
export function mergeReports(rs: PageReport[]): PageReport {
  const pages = rs.reduce((n, r) => n + r.pages, 0);
  const err = rs.find((r) => r.stop === 'error');
  if (err) return { pages, stop: 'error', ...(err.error ? { error: err.error } : {}) };
  for (const stop of ['stopped', 'cap', 'end', 'agency'] as const) if (rs.some((r) => r.stop === stop)) return { pages, stop };
  return { pages, stop: 'known' };
}

/** Come leggere una ricerca: a fondo la prima volta, poi fino alle pagine già viste. */
export function pagingPlan(marks: DepthMarks, key: string): { deep: boolean; maxPages: number; stopOnKnown: boolean } {
  const deep = !marks[key];
  return { deep, maxPages: deep ? FIRST_SCAN_MAX_PAGES : DEFAULT_MAX_PAGES, stopOnKnown: !deep };
}

/**
 * Gruppi Facebook (1.15.0): a fondo se non letti a fondo nelle ultime 24 ore, poi ci si ferma ai
 * post già visti. Una volta al giorno si rilegge tutto perché le offerte nei commenti arrivano
 * anche sotto post vecchi, in fondo al feed (10/12: «monolocale in corso Trapani» sotto un post
 * del giorno prima), e lo stop non ci arriva.
 */
export const FB_DEEP_EVERY_MS = 24 * 3_600_000;

export const fbGroupDepthKey = (url: string): string => `fb-group:${url.replace(/\/?$/, '/')}`;

export function fbGroupDeep(marks: DepthMarks, url: string, nowMs = Date.now()): boolean {
  const at = Date.parse(marks[fbGroupDepthKey(url)] ?? '');
  return !Number.isFinite(at) || nowMs - at >= FB_DEEP_EVERY_MS;
}

/** Lettura a fondo riuscita: finiti i risultati o tetto raggiunto, senza errori. */
export const readToDepth = (r: PageReport): boolean => r.stop === 'end' || r.stop === 'cap' || r.stop === 'agency';

export async function loadDepthMarks(path = DEPTH_PATH): Promise<DepthMarks> {
  try {
    const raw = JSON.parse(await readFile(path, 'utf8')) as unknown;
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as DepthMarks) : {};
  } catch {
    return {};
  }
}

export async function saveDepthMarks(marks: DepthMarks, path = DEPTH_PATH): Promise<void> {
  try {
    await writeJsonAtomic(path, marks);
  } catch {
    /* non salvato: la prossima scansione rilegge a fondo, niente di perso */
  }
}
