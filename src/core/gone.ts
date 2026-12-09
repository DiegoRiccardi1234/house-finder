import type { BrowserContext } from 'playwright';
import type { StoredListing } from './store.js';

/**
 * Annunci tolti dal portale.
 *
 * La ricerca vede solo la prima pagina dei risultati: un annuncio che non compare più può essere
 * scivolato più in basso o essere stato tolto. Per saperlo si apre la sua pagina. Visto il 02/12:
 *
 * | portale     | tolto                                                  | attenzione                         |
 * |-------------|--------------------------------------------------------|------------------------------------|
 * | Subito      | HTTP 410                                               |                                    |
 * | Immobiliare | HTTP 404 o 403, «non è presente… o non è più disponibile» | a volte 403 con l'annuncio vivo  |
 * | Idealista   | HTTP 404, «questo annuncio non è più pubblicato»       |                                    |
 *
 * Nel dubbio (403, 5xx, timeout, testo diverso) non si decide niente: meglio un annuncio morto in
 * lista che uno vivo nascosto.
 */

/** Solo dove la risposta è stata verificata. Facebook richiederebbe la sessione: escluso. */
export const GONE_SOURCES = ['subito', 'immobiliare', 'idealista'] as const;

const GONE_TEXT: Record<string, RegExp | null> = {
  subito: null, // il 410 basta
  immobiliare: /non è presente sul nostro sito o non è più disponibile/i,
  idealista: /non è più pubblicato|non troviamo quello che stai cercando/i,
};

/**
 * Nessun tetto per scansione (dalla 1.10.4): con 20 controlli a giro e ~130 annunci in lista non
 * visti nei risultati, quelli di Idealista non venivano mai controllati (0 su 68 il 09/12) e gli
 * annunci tolti restavano in lista. Ogni pagina costa qualche secondo; il ritmo lo dà il browser.
 */
export const GONE_PER_RUN = Infinity;
/** Risposte incerte di fila dallo stesso portale oltre le quali lo si lascia stare per questo giro (blocco). */
export const GONE_MAX_UNKNOWN_IN_A_ROW = 3;
/** Lo stesso annuncio si ricontrolla dopo tanto (ore). */
export const GONE_RECHECK_HOURS = 20;

/**
 * Esito dalla risposta: `true` tolto, `false` vivo, `null` non si sa. Pura, per i test.
 */
export function goneFromResponse(source: string, status: number | null, text: string): boolean | null {
  if (status == null) return null;
  if (source === 'subito') return status === 410 ? true : status === 200 ? false : null;
  const re = GONE_TEXT[source];
  if (!re) return null;
  // Il testo decide: Immobiliare risponde 404 o 403 alla stessa pagina «non più disponibile».
  if (status === 404 || status === 410 || status === 403) return re.test(text) ? true : null;
  return status === 200 ? false : null;
}

/** Quali annunci controllare: visibili, del portale appena cercato, non visti in questa ricerca. */
export function goneCandidates(
  records: Iterable<StoredListing>,
  sources: string[],
  seenKeys: Set<string>,
  nowIso: string,
  limit = GONE_PER_RUN,
): StoredListing[] {
  const now = Date.parse(nowIso);
  const out: StoredListing[] = [];
  for (const r of records) {
    if (!sources.includes(r.listing.source) || seenKeys.has(r.key) || r.goneAt) continue;
    // Visibili: nuovi, preferiti, contattati. Gli scartati non servono a nessuno.
    if (r.status === 'dismissed') continue;
    if (r.goneCheckedAt && now - Date.parse(r.goneCheckedAt) < GONE_RECHECK_HOURS * 3_600_000) continue;
    if (!/^https?:\/\//.test(r.listing.url)) continue;
    out.push(r);
  }
  // Prima quelli non visti da più tempo: sono i più probabili.
  return out.sort((a, b) => a.lastSeen.localeCompare(b.lastSeen)).slice(0, limit);
}

/**
 * Apre la pagina di ciascun candidato e segna `goneAt` su quelli tolti. Ritorna quanti.
 * Non lancia mai: un controllo fallito lascia l'annuncio com'è.
 */
export async function markGone(
  ctx: BrowserContext,
  candidates: StoredListing[],
  nowIso: string,
  log: (m: string) => void = () => {},
  signal?: AbortSignal,
): Promise<number> {
  let gone = 0;
  let checked = 0;
  // Un portale che risponde sempre «non si sa» (anti-bot) non va interrogato per altri cento annunci.
  const unknownInARow = new Map<string, number>();
  const blocked = new Set<string>();
  // L'ultima risposta incerta per portale: nel log dice se è un blocco (403, nessuna risposta) o altro.
  const lastUnknown = new Map<string, string>();
  if (candidates.length > 30) log(`[controllo] ${candidates.length} annunci non più nei risultati: apro le pagine (qualche secondo l'una)…`);
  for (const r of candidates) {
    if (signal?.aborted) break;
    const source = r.listing.source;
    if (blocked.has(source)) continue;
    checked++;
    let status: number | null = null;
    let text = '';
    const page = await ctx.newPage().catch(() => null);
    if (!page) break;
    try {
      const res = await page.goto(r.listing.url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      status = res?.status() ?? null;
      text = await page.evaluate('document.body ? document.body.innerText.slice(0, 4000) : ""').then(String).catch(() => '');
    } catch {
      status = null;
    } finally {
      await page.close().catch(() => {});
    }
    const verdict = goneFromResponse(source, status, text);
    if (verdict == null) {
      // Non si sa: si riprova alla prossima scansione.
      const n = (unknownInARow.get(source) ?? 0) + 1;
      unknownInARow.set(source, n);
      lastUnknown.set(source, status == null ? 'nessuna risposta' : `HTTP ${status}`);
      if (n >= GONE_MAX_UNKNOWN_IN_A_ROW) blocked.add(source);
      continue;
    }
    unknownInARow.set(source, 0);
    r.goneCheckedAt = nowIso;
    if (verdict) {
      r.goneAt = nowIso;
      gone++;
    }
  }
  if (candidates.length) {
    const left = candidates.length - checked;
    const why = [blocked.size ? [...blocked].map((b) => `${b} non risponde (${lastUnknown.get(b)})`).join(', ') : '', signal?.aborted ? 'scansione fermata' : ''].filter(Boolean).join(', ');
    log(`[controllo] ${candidates.length} annunci non più nei risultati: ${gone} tolti dal portale${left ? ` (${left} alla prossima: ${why})` : ''}`);
  }
  return gone;
}
