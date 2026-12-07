import type { Listing } from '../core/types.js';
import { dedupKey } from '../core/state.js';
import { readThumbDataUri } from '../core/thumbs.js';
import { buildChainForTask } from './failover.js';
import { hasExplicitRoute, routeConfigured, taskChat } from './task-routing.js';
import { getProvider } from './providers/registry.js';
import { refKey, type ChatRequest, type ModelRef } from './providers/types.js';
import { recordPenalty } from './endpoint-health.js';
import { classifyFailure } from './providers/errors.js';
import { RuntimeError } from './runtime.js';

/**
 * Stadio Vision: descrive la foto di anteprima di un annuncio con un modello vision.
 * La descrizione viene poi iniettata nel prompt di reasoning (`score.ts`) così il voto ne tiene conto.
 * È un plus: se fallisce (immagine non accessibile, modello giù) si prosegue senza.
 *
 * Le miniature di Subito e Facebook sono hotlink-bloccate: un provider a cui passi l'URL grezzo
 * riceve un 400/403 e non descrive niente. Per questo la pipeline copia prima le foto in locale
 * (`core/thumbs.ts`) e qui le mandiamo come **data URI base64** — l'unico modo che funziona su
 * tutti i provider senza esporre un endpoint pubblico.
 */

const MAX_IMAGES = 30; // tetto per run (costo/tempo: ~4s/immagine sui free)
const CONCURRENCY = 3;

export function visionConfigured(): boolean {
  return routeConfigured('vision');
}

const PROMPT =
  'Sei un assistente immobiliare. Descrivi in UNA frase concisa (max 25 parole), in italiano, cosa mostra ' +
  'questa foto di un annuncio in affitto: stato/ristrutturazione, luminosità, arredamento, qualità percepita. ' +
  'Se non è una foto reale dell’immobile (disegno, schizzo, render, immagine generata, planimetria, logo o testo), ' +
  'inizia con «NON È UNA FOTO REALE:» e di’ cos’è, senza giudicare stato o qualità. ' +
  'Solo la descrizione, niente preamboli.';

const MAX_MODELS = 3; // come taskChat: oltre, di solito il problema non è il modello

function requestFor(url: string, model: string): ChatRequest {
  return {
    model,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: PROMPT },
          { type: 'image', url },
        ],
      },
    ],
  } as ChatRequest;
}

/**
 * Prova i modelli della catena in ordine. Un modello che fallisce per colpa sua (429, 403,
 * timeout, risposta vuota) viene penalizzato ed escluso per il resto della run (`excluded`,
 * condiviso fra le foto): prima il primo modello in 429 lasciava senza descrizione tutte le foto.
 * Un errore che non è del modello (foto illeggibile, 5xx) passa al modello dopo ma non lo esclude.
 */
const ROUTE = 'connessione del task';

async function describeOne(
  url: string,
  chain: ModelRef[],
  excluded: Set<string>,
  errors: Map<string, number> = new Map(),
  route = false,
): Promise<string | null> {
  // Prima la connessione scelta per le foto (es. Claude in abbonamento). Se fallisce, per il resto
  // della run si passa ai modelli dei provider configurati: una foto senza descrizione abbassa il
  // voto meno di quanto costi riprovare 30 volte una connessione giù (login scaduto, limite d'uso).
  if (route && !excluded.has(ROUTE)) {
    try {
      const text = (await taskChat('vision', requestFor(url, ''))).text.trim();
      if (text) return text;
      excluded.add(ROUTE);
    } catch (error) {
      const what = `${ROUTE}: ${String((error as Error)?.message ?? error).slice(0, 60)}`;
      errors.set(what, (errors.get(what) ?? 0) + 1);
      // Formato che la connessione non legge (es. AVIF): colpa della foto, non della connessione.
      // Il 03/12 una sola foto AVIF spegneva Claude per tutte le foto dopo.
      if (!(error instanceof RuntimeError && error.code === 'unsupported_capability')) excluded.add(ROUTE);
    }
  }
  for (const ref of chain) {
    const key = refKey(ref);
    if (excluded.has(key)) continue;
    try {
      const reply = await getProvider(ref.provider).chat(requestFor(url, ref.model));
      const text = reply.text.trim();
      if (text) return text;
      recordPenalty(key, 'empty');
      excluded.add(key);
    } catch (error) {
      // Il motivo si conta, non si perde: il 02/12 un formato rifiutato (422) lasciava 47 foto
      // su 54 senza descrizione e dal log non si capiva perché.
      const what = `${ref.model}: ${String((error as Error)?.message ?? error).slice(0, 60)}`;
      errors.set(what, (errors.get(what) ?? 0) + 1);
      const reason = classifyFailure(error);
      if (reason) {
        recordPenalty(key, reason);
        excluded.add(key);
      }
    }
  }
  return null; // nessun modello ce l'ha fatta → nessuna descrizione
}

/**
 * Cosa mandare al provider: la copia locale in base64 se c'è, altrimenti l'URL remoto.
 * Il fallback serve agli annunci le cui foto non siamo riusciti a scaricare (Immobiliare e
 * Idealista non bloccano l'hotlink, quindi lì l'URL funziona ancora).
 */
async function imageSourceFor(l: Listing, cached: Map<string, string>): Promise<string | null> {
  const local = cached.get(dedupKey(l));
  if (local) {
    const dataUri = await readThumbDataUri(local);
    if (dataUri) return dataUri;
  }
  return l.thumb ?? null;
}

/**
 * Descrive le foto degli annunci che ne hanno una. Ritorna mappa dedupKey → descrizione.
 * Concorrenza limitata + tetto immagini per non saturare i free tier.
 *
 * `cached` = dedupKey → `/thumbs/…` prodotta dalla pipeline (vedi `core/thumbs.ts`).
 */
export async function describePhotos(
  listings: Listing[],
  log: (m: string) => void = () => {},
  cached: Map<string, string> = new Map(),
  signal?: AbortSignal,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!visionConfigured()) return out;

  const withPhoto = listings.filter((l) => l.thumb || cached.has(dedupKey(l))).slice(0, MAX_IMAGES);
  if (!withPhoto.length) return out;

  const explicit = hasExplicitRoute('vision');
  // La catena dei provider configurati serve anche con una connessione scelta: è il ripiego.
  const chain = await buildChainForTask('vision').then((c) => c.slice(0, MAX_MODELS)).catch(() => [] as ModelRef[]);
  if (!chain.length && !explicit) {
    log('[vision] nessun modello vision disponibile sui provider configurati — salto');
    return out;
  }
  const first = explicit ? ROUTE : `modello ${chain[0].provider}/${chain[0].model}`;
  const backups = (explicit ? chain : chain.slice(1)).map((r) => `${r.provider}/${r.model}`);
  log(`[vision] descrivo ${withPhoto.length} foto — ${first}` + (backups.length ? ` (ripiego: ${backups.join(', ')})` : ''));
  const excluded = new Set<string>();
  const errors = new Map<string, number>();
  for (let i = 0; i < withPhoto.length; i += CONCURRENCY) {
    if (signal?.aborted) break; // scansione fermata: le foto già descritte restano
    const chunk = withPhoto.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      chunk.map(async (l) => {
        const src = await imageSourceFor(l, cached);
        const d = src ? await describeOne(src, chain, excluded, errors, explicit) : null;
        return { key: dedupKey(l), d };
      }),
    );
    for (const r of results) if (r.d) out.set(r.key, r.d);
    log(`[vision] ${Math.min(i + CONCURRENCY, withPhoto.length)}/${withPhoto.length} foto`);
  }
  if (errors.size) {
    log(`[vision] errori: ${[...errors].map(([what, n]) => `${what} ×${n}`).join(' · ')}`);
  }
  if (excluded.size === chain.length + (explicit ? 1 : 0)) {
    log('[vision] tutti i modelli vision hanno fallito (limite o errore): foto senza descrizione in questa run');
  }
  return out;
}
