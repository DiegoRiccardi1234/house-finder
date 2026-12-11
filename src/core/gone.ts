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
 * | Bakeca      | HTTP 410 (11/12)                                       | la pagina mostra annunci suggeriti |
 * | Wikicasa    | HTTP 410 (11/12)                                       |                                    |
 * | Casa.it     | HTTP 404, «Pagina non trovata» (11/12)                 | DataDome: un blocco è «non si sa»  |
 *
 * Nel dubbio (403, 5xx, timeout, testo diverso) non si decide niente: meglio un annuncio morto in
 * lista che uno vivo nascosto.
 */

/** Solo dove la risposta è stata verificata. Facebook richiederebbe la sessione: escluso. */
export const GONE_SOURCES = ['subito', 'immobiliare', 'idealista', 'bakeca', 'wikicasa', 'casa'] as const;

const GONE_TEXT: Record<string, RegExp | null> = {
  subito: null, // il 410 basta
  immobiliare: /non è presente sul nostro sito o non è più disponibile/i,
  idealista: /non è più pubblicato|non troviamo quello che stai cercando/i,
  casa: /pagina non trovata|non è più disponibile|non è più online/i,
};

/** Portali dove il codice basta: 410 tolto, 200 vivo (verificati dal vivo). */
const GONE_BY_STATUS = new Set(['subito', 'bakeca', 'wikicasa']);

/**
 * Nessun tetto per scansione (dalla 1.10.4): con 20 controlli a giro e ~130 annunci in lista non
 * visti nei risultati, quelli di Idealista non venivano mai controllati (0 su 68 il 09/12) e gli
 * annunci tolti restavano in lista. Ogni pagina costa qualche secondo; il ritmo lo dà il browser.
 */
export const GONE_PER_RUN = Infinity;
/** Risposte incerte di fila dallo stesso portale oltre le quali lo si lascia stare per questo giro (blocco). */
export const GONE_MAX_UNKNOWN_IN_A_ROW = 3;
/** Attesa dopo il caricamento di ogni pagina controllata (ms). */
export const GONE_PAGE_SETTLE_MS = 2000;
/** Lo stesso annuncio si ricontrolla dopo tanto (ore). */
export const GONE_RECHECK_HOURS = 20;

/**
 * La pagina mostra l'annuncio (espressione valutata nella pagina). Immobiliare risponde 403 anche con
 * l'annuncio completo: la prima pagina di una sessione, visto il 09/12. Senza questo segno quei 403
 * contavano come «non si sa» e dopo tre di fila il controllo lasciava stare il portale.
 */
export const LISTING_SHOWN: Record<string, string> = {
  immobiliare: `(() => { const n = document.getElementById('__NEXT_DATA__'); return !!n && (n.textContent || '').includes('"realEstate"'); })()`,
  idealista: `!!document.querySelector('.comment, .details-property-feature-one, .main-info__title')`,
  casa: `(() => { const n = document.getElementById('__NEXT_DATA__'); return !!n && (n.textContent || '').includes('"pdp"'); })()`,
};

/**
 * Esito dalla risposta: `true` tolto, `false` vivo, `null` non si sa. Pura, per i test.
 * `shown`: la pagina mostra l'annuncio (`LISTING_SHOWN`), qualunque sia il codice.
 */
export function goneFromResponse(source: string, status: number | null, text: string, shown = false): boolean | null {
  if (status == null) return null;
  if (GONE_BY_STATUS.has(source)) return status === 410 ? true : status === 200 ? false : null;
  const re = GONE_TEXT[source];
  if (!re) return null;
  // Il testo decide: Immobiliare risponde 404 o 403 alla stessa pagina «non più disponibile».
  if ((status === 404 || status === 410 || status === 403) && re.test(text)) return true;
  if (shown) return false;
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
  /** Sessione nuova del browser quando un portale blocca questa (vedi `readListingPages`). */
  renew?: () => Promise<BrowserContext>,
): Promise<number> {
  let gone = 0;
  let renewed = 0;
  // Un portale che risponde sempre «non si sa» (anti-bot) non va interrogato per altri cento annunci.
  const unknown = new Map<string, StoredListing[]>(); // risposte incerte di fila, per portale
  const blocked = new Set<string>();
  // Risposte certe dall'ultima sessione nuova: senza, una sessione nuova non serve (blocco vero).
  const answeredSinceRenew = new Map<string, number>();
  const retried = new Set<StoredListing>();
  // L'ultima risposta incerta per portale: nel log dice se è un blocco (403, nessuna risposta) o altro.
  const lastUnknown = new Map<string, string>();
  if (candidates.length > 30) log(`[controllo] ${candidates.length} annunci non più nei risultati: apro le pagine (qualche secondo l'una)…`);
  const queue = [...candidates];
  for (let i = 0; i < queue.length; i++) {
    if (signal?.aborted) break;
    const r = queue[i]!;
    const source = r.listing.source;
    if (blocked.has(source)) continue;
    let status: number | null = null;
    let text = '';
    let shown = false;
    const page = await ctx.newPage().catch(() => null);
    if (!page) break;
    try {
      const res = await page.goto(r.listing.url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      status = res?.status() ?? null;
      // Lascia girare gli script della pagina come un utente vero: chiusa subito dopo il caricamento,
      // il 09/12 Immobiliare bloccava la sessione in pochi secondi (anche una appena aperta), mentre
      // aspettando come la lettura delle pagine ne reggeva ~45.
      await page.waitForTimeout(GONE_PAGE_SETTLE_MS);
      text = await page.evaluate('document.body ? document.body.innerText.slice(0, 4000) : ""').then(String).catch(() => '');
      const expr = LISTING_SHOWN[source];
      if (expr) shown = await page.evaluate(expr).then(Boolean).catch(() => false);
    } catch {
      status = null;
    } finally {
      await page.close().catch(() => {});
    }
    const verdict = goneFromResponse(source, status, text, shown);
    if (verdict == null) {
      // Non si sa: dopo tre di fila sessione nuova e si riprovano; se non basta, alla prossima scansione.
      const run = [...(unknown.get(source) ?? []), r];
      unknown.set(source, run);
      lastUnknown.set(source, status == null ? 'nessuna risposta' : `HTTP ${status}`);
      if (run.length < GONE_MAX_UNKNOWN_IN_A_ROW) continue;
      const fresh = renew && (renewed === 0 || (answeredSinceRenew.get(source) ?? 0) > 0);
      if (!fresh) {
        blocked.add(source);
        continue;
      }
      try {
        ctx = await renew();
      } catch {
        blocked.add(source);
        continue;
      }
      renewed++;
      answeredSinceRenew.clear();
      unknown.clear();
      for (const f of run) if (!retried.has(f)) { retried.add(f); queue.push(f); }
      continue;
    }
    unknown.set(source, []);
    answeredSinceRenew.set(source, (answeredSinceRenew.get(source) ?? 0) + 1);
    r.goneCheckedAt = nowIso;
    if (verdict) {
      r.goneAt = nowIso;
      gone++;
    }
  }
  if (candidates.length) {
    const left = candidates.filter((r) => r.goneCheckedAt !== nowIso).length;
    const why = [blocked.size ? [...blocked].map((b) => `${b} non risponde (${lastUnknown.get(b)})`).join(', ') : '', signal?.aborted ? 'scansione fermata' : ''].filter(Boolean).join(', ');
    const fresh = renewed ? ` · ${renewed} ${renewed === 1 ? 'sessione nuova' : 'sessioni nuove'} del browser` : '';
    log(`[controllo] ${candidates.length} annunci non più nei risultati: ${gone} tolti dal portale${fresh}${left ? ` (${left} alla prossima: ${why || 'risposta incerta'})` : ''}`);
  }
  return gone;
}
