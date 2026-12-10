import { z } from 'zod';
import type { AiScore, ContactType, Furnished, Listing, ListingFields, TenantConflict } from '../core/types.js';
import { dedupKey } from '../core/state.js';
import { loadCriteria } from '../config/criteria.js';
import { recordPenalty, beginScoringTask, endScoringTask } from './endpoint-health.js';
import { buildChainForTask } from './failover.js';
import { markKeyInvalid } from './credentials.js';
import { hasExplicitRoute, routeConfigured, taskChat } from './task-routing.js';
import { getProvider } from './providers/registry.js';
import { classifyFailure, InvalidKeyError, InvalidJsonCompletionError } from './providers/errors.js';
import { refKey, type ModelRef } from './providers/types.js';

/** Risultato per annuncio: campi normalizzati + giudizio, da UNA sola chiamata AI. */
export interface ScoreResult {
  ai: AiScore;
  fields: ListingFields;
}

// Schema di UN item: campi estratti tolleranti, ma il voto deve essere valido.
// Un item privo di voto resta da valutare: non convertirlo in uno zero definitivo.
const Item = z.object({
  id: z.string(),
  citta: z.string().nullable().catch(null),
  zona: z.string().nullable().catch(null),
  tipologia: z.string().nullable().catch(null),
  prezzo: z.coerce.number().nullable().catch(null),
  spese: z.union([z.string(), z.number()]).nullable().catch(null),
  m2: z.coerce.number().nullable().catch(null),
  locali: z.coerce.number().nullable().catch(null),
  bagni: z.coerce.number().nullable().catch(null),
  piano: z.union([z.string(), z.number()]).nullable().catch(null),
  ascensore: z.union([z.boolean(), z.string()]).nullable().catch(null),
  arredato: z.string().nullable().catch(null),
  classe_energetica: z.union([z.string(), z.number()]).nullable().catch(null),
  riscaldamento: z.string().nullable().catch(null),
  aria_condizionata: z.union([z.boolean(), z.string()]).nullable().catch(null),
  disponibile_da: z.string().nullable().catch(null),
  tipo_contratto: z.string().nullable().catch(null),
  vincoli_inquilino: z.array(z.string()).catch([]),
  contatto: z.string().nullable().catch(null),
  riassunto: z.string().nullable().catch(null),
  indirizzo: z.string().nullable().optional().catch(null),
  // Alcuni modelli rispondono true/false invece di "si"/"no": senza il booleano lo schema li
  // buttava, e un "solo studenti" restava senza conflitto (visto su C il 26/11).
  conflitto_inquilino: z.union([z.string(), z.boolean()]).nullable().optional().catch(null),
  motivo_conflitto: z.string().nullable().optional().catch(null),
  rendita_catastale: z.coerce.number().nullable().optional().catch(null),
  anno_costruzione: z.coerce.number().nullable().optional().catch(null),
  vendita_flags: z.array(z.string()).optional().catch([]),
  // "5" scritto come testo vale 5; null, vuoto o "n.d." restano da valutare (mai uno zero inventato).
  score: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : v),
    z.number().finite().min(0).max(100),
  ),
  verdict: z.string().catch(''),
  pros: z.array(z.string()).catch([]),
  cons: z.array(z.string()).catch([]),
  worthVisit: z.boolean().catch(false),
});
type ItemT = z.infer<typeof Item>;
// Array tollerante: gli elementi rotti si scartano uno a uno (safeParse), non fanno cadere tutto.
const Batch = z.object({ scores: z.array(z.unknown()).catch([]) });

const SYSTEM = [
  'Sei un assistente immobiliare che, per ogni annuncio, (1) ESTRAE campi normalizzati dalla descrizione e',
  '(2) lo VALUTA rispetto ai criteri dell\'utente. Rispondi SEMPRE in italiano e SOLO con JSON valido.',
  '',
  'ESTRAZIONE — usa SOLO ciò che è scritto nel testo/descrizione; se un dato non c\'è, metti null (NON inventare).',
  'Campi: citta, zona (SOLO il quartiere scritto nel testo; mai dedotto dalla via: "pressi piazza Derna" non è "Mirafiori Nord"), tipologia, prezzo(numero), spese, m2(numero), locali(numero), bagni(numero), piano,',
  'ascensore(true/false), arredato("sì"/"parziale"/"no"), classe_energetica, riscaldamento, aria_condizionata(true/false),',
  'disponibile_da, tipo_contratto, vincoli_inquilino(lista, es. "no studenti","solo referenziati","no animali"),',
  'contatto("privato"/"agenzia"/"servizio"; "privato" SOLO se scrive il proprietario stesso: chi si dice "non agenzia" ma offre un',
  '"servizio informativo", una "banca dati" o chiede una quota è "agenzia"; "No agenzie" nella scheda non prova niente), riassunto(1 frase),',
  'indirizzo (la via/corso/piazza scritta nel titolo o nel testo, col civico se c’è: anche senza civico va bene, es. "via Gorizia";',
  'oppure incrocio "via X angolo via Y"; SOLO se scritto; mai il quartiere da solo),',
  'conflitto_inquilino ("si"/"forse"/"no") e motivo_conflitto (max 6 parole, es. "solo studenti", "solo ragazze").',
  'Solo se la descrizione inizia con "RICERCA: ACQUISTO": anche rendita_catastale (numero, €), anno_costruzione (numero) e vendita_flags',
  '(lista, solo fra "asta", "nuda proprietà", "occupato", "spese straordinarie", "non conforme", "da costruttore", e solo se scritti nel testo).',
  '',
  'CONFLITTO INQUILINO — confronta i vincoli dell’annuncio con CHI CERCA CASA nei criteri:',
  '- "si": l’annuncio esclude chi cerca in modo esplicito (es. "solo studenti" e chi cerca lavora; "solo ragazze" e chi cerca è uomo; "no animali" e ha animali).',
  '- Il "contratto per studenti" (transitorio per studenti universitari) si firma solo con uno studente iscritto: se chi cerca non studia → "si", motivo "contratto per studenti".',
  '- "forse": vincolo ambiguo o indiretto (es. "preferibilmente studenti", "ideale per Erasmus").',
  '- "no": nessun vincolo che lo escluda. "Studenti o lavoratori", "ideale per studenti" detto come pregio, "solo referenziati" → "no".',
  '- Se CHI CERCA CASA non c’è nei criteri → sempre "no".',
  '',
  'GRIGLIA DI PUNTEGGIO (score 0-100, rispettala):',
  '- Fuori città target, tipologia sbagliata, o prezzo oltre il tetto → ≤ 20.',
  '- Un MUST-HAVE violato in modo esplicito → ≤ 25. Un must-have NON scritto nell\'annuncio → non scartare, mettilo nei cons come "da chiedere".',
  '- REQUISITI nei criteri: li applica l\'app; un dato mancante non porta lo score sotto 20.',
  '- Zona in SCARTA o chiaramente periferica / non in TIENI → ≤ 40, anche se la casa è bella.',
  '- Zona al bordo di TIENI → fino a ~75.  Zona in TIENI + must-have rispettati + entro budget → 80-100.',
  '- Ciò che non è nei MUST-HAVE (piano, ascensore, balcone, tipo di riscaldamento) non abbassa da solo lo score: giudicalo insieme al resto (stato, prezzo, luce).',
  '- Zona non indicata → non scartare per zona, segnala l\'incertezza nei cons.',
  'ACQUISTO (riga "RICERCA: ACQUISTO"): prezzo è il prezzo della casa, il tetto è quello della ricerca. Giudica anche stato e lavori da fare,',
  'classe energetica (bollette), anno, spese condominiali; asta, nuda proprietà o casa occupata vanno nei cons e pesano sul voto.',
  'Non usare i criteri dell’affitto (contratto, cauzione, disponibilità, vincoli sull’inquilino).',
  'Lo score valuta LA CASA (tipologia, zona, prezzo, arredo, stato): NON abbassarlo per i vincoli sull’inquilino,',
  'che vanno solo in conflitto_inquilino (li gestisce l’app). Se ci sono, citali nei cons.',
  '',
  'CHI PUBBLICA: se la descrizione inizia con "CHI PUBBLICA", è un dato certo: usalo per contatto e non contraddirlo nei pros.',
  'Un servizio a pagamento (chiede una quota per i contatti) è un costo in più e un rischio: mettilo nei cons e abbassa lo score',
  'quanto ritieni giusto; la casa può comunque essere buona.',
  '',
  'DISTANZA DAL RIFERIMENTO: se la descrizione ha una riga "A PIEDI" o "MEZZI", sono i minuti veri calcolati dall\'app:',
  'usali per lo score e, se li citi, citali uguali; con SPOSTAMENTI nei criteri, vicina = entro una delle due soglie.',
  'Se mancano entrambe, NON stimare minuti o km (non li puoi sapere):',
  'giudica la zona e, se serve, scrivi "distanza da verificare".',
  '',
  'AREA: la riga "AREA" dice se la casa sta nell\'area che l\'utente ha disegnato sulla mappa (dato certo, calcolato dall\'app).',
  '"dentro l\'area": la zona è quella voluta, vale come TIENI anche se il quartiere non è nella lista; non scrivere "zona non in TIENI".',
  '"fuori … il calo lo applica già l\'app": giudica la zona come al bordo di TIENI, non abbassare lo score per l\'area.',
  '',
  'CONTRATTO ED ETICHETTE: le righe "CONTRATTO:" ed "ETICHETTE DEL PORTALE:" sono dati del portale: usale per tipo_contratto',
  '(breve, es. "transitorio 12 mesi", "stagionale", "4+4", "3+2 concordato"). La durata del contratto da sola NON alza né abbassa',
  'lo score: citala nei pros o nei cons solo come informazione. I vincoli sull’inquilino che contiene ("per studenti") vanno in vincoli_inquilino.',
  'Se testo ed etichetta (o le due copie) dicono contratti diversi, in tipo_contratto metti quello scritto nel testo e cita la differenza nei cons',
  '("contratto da chiarire: 4+4 o stagionale?").',
  '',
  'STESSA CASA ALTROVE: le righe che iniziano con "STESSA CASA SU" sono il testo della stessa casa pubblicata su un altro portale:',
  'leggile come parte dell’annuncio, per estrarre i campi che qui mancano (contratto, spese, arredo, vincoli) e per il voto.',
  '',
  'FOTO: se la riga "FOTO" dice "NON È UNA FOTO REALE" (disegno, render, immagine generata), l’annuncio non mostra',
  'la casa vera: non dedurre stato o arredi da quell’immagine, mettilo nei cons ("foto non reali, verificare") e abbassa lo score.',
  'Se la riga "FOTO" inizia con "(N foto" l’app ha guardato più foto e la planimetria: vale più del testo su cucina, bagno, open space e',
  'stato. Un difetto visto lì (doccia in cucina, open space che il testo chiama bilocale, muffa) va nei cons e pesa sul voto come',
  'se fosse scritto.',
  '',
  'Dai anche: verdict (una riga), pros (max 3), cons (max 3), worthVisit (true/false).',
].join('\n');

/** Almeno un provider con credenziali: il nome resta, lo usano server e pipeline. */
export function configured(): boolean {
  return routeConfigured('scoring');
}

const CHUNK = 10; // annunci per chiamata

function isRetryable(e: unknown): boolean {
  const status = (e as { status?: number })?.status;
  if (status && status >= 500) return true;
  const msg = (e as Error)?.message ?? '';
  return /provider returned error|timeout|temporarily/i.test(msg);
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Fine parola che funziona anche con le lettere accentate (`\b` di JS non le conosce).
const END = '(?![a-zà-ù])';

export function normBool(v: boolean | string | null): boolean | null {
  if (typeof v === 'boolean') return v;
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  // Prima il no: «senza ascensore» comincia con una «s» e prima veniva letto come sì.
  if (new RegExp(`^(no|senza|false|assente|non presente)${END}`).test(s)) return false;
  if (new RegExp(`^(sì|si|yes|true|con|presente|c'è)${END}`).test(s)) return true;
  return null;
}
export function normArredato(v: string | null): Furnished | null {
  if (!v) return null;
  const s = v.toLowerCase();
  // «no» solo come parola intera: «arredato moderno», «buono», «piano» finiscono in "no".
  if (new RegExp(`non arred|(^|[^a-zà-ù])no${END}|vuoto|non ammobil|senza arred|libero da mobili`).test(s)) return 'no';
  if (/parzial|semi[- ]?arred/.test(s)) return 'parziale';
  if (new RegExp(`arred|ammobil|(^|[^a-zà-ù])(sì|si)${END}`).test(s)) return 'sì';
  return null;
}
function normContatto(v: string | null): ContactType | null {
  if (!v) return null;
  if (/servizio|a pagamento/i.test(v)) return 'servizio';
  if (/agenzia|immobiliar|agency/i.test(v)) return 'agenzia';
  if (/privat/i.test(v)) return 'privato';
  return null;
}
export function normConflict(v: string | boolean | null | undefined): TenantConflict | null {
  if (v === true) return 'si';
  if (v === false) return 'no';
  if (!v) return null;
  const s = v.trim().toLowerCase();
  if (/^(si|sì|yes|true)(?![a-zà-ù])/.test(s)) return 'si';
  if (/^(forse|maybe|probabil|ambigu)/.test(s)) return 'forse';
  if (/^(?:no(?![a-zà-ù])|non\s|false|nessun)/.test(s)) return 'no';
  // Risposta presente ma non riconosciuta («possibile», «incerto», «n/d»): è un dubbio, non un
  // «sì». Prima diventava un conflitto pieno e, col voto sotto soglia, uno scarto automatico.
  return 'forse';
}
const toStr = (v: string | number | null): string | null => (v == null ? null : String(v).trim() || null);

const SALE_FLAGS = ['asta', 'nuda proprietà', 'occupato', 'spese straordinarie', 'non conforme', 'da costruttore'];
type SaleFields = Pick<ListingFields, 'rendita_catastale' | 'anno_costruzione' | 'vendita_flags'>;

/** I campi di chi compra, solo se l'AI li ha scritti: un affitto resta com'era. */
function saleFields(it: ItemT): SaleFields {
  const out: SaleFields = {};
  if (it.rendita_catastale && it.rendita_catastale > 0 && it.rendita_catastale < 100_000) out.rendita_catastale = it.rendita_catastale;
  if (it.anno_costruzione && it.anno_costruzione >= 1500 && it.anno_costruzione <= 2100) out.anno_costruzione = Math.round(it.anno_costruzione);
  const flags = (it.vendita_flags ?? []).map((f) => f.trim().toLowerCase()).filter((f) => SALE_FLAGS.includes(f));
  if (flags.length) out.vendita_flags = [...new Set(flags)];
  return out;
}

function toResult(it: ItemT): ScoreResult {
  return {
    ai: { score: it.score, verdict: it.verdict, pros: it.pros, cons: it.cons, worthVisit: it.worthVisit },
    fields: {
      citta: it.citta,
      zona: it.zona,
      tipologia: it.tipologia,
      prezzo: it.prezzo,
      spese: toStr(it.spese),
      m2: it.m2,
      locali: it.locali,
      bagni: it.bagni,
      piano: toStr(it.piano),
      ascensore: normBool(it.ascensore),
      arredato: normArredato(it.arredato),
      classe_energetica: toStr(it.classe_energetica),
      riscaldamento: it.riscaldamento,
      aria_condizionata: normBool(it.aria_condizionata),
      disponibile_da: it.disponibile_da,
      tipo_contratto: it.tipo_contratto,
      vincoli_inquilino: it.vincoli_inquilino,
      contatto: normContatto(it.contatto),
      riassunto: it.riassunto,
      indirizzo: it.indirizzo?.trim() || null,
      // Un motivo senza esito leggibile vale come conflitto: il motivo si scrive solo in quel caso.
      conflitto_inquilino: normConflict(it.conflitto_inquilino) ?? (it.motivo_conflitto?.trim() ? 'si' : null),
      motivo_conflitto: it.motivo_conflitto?.trim() || null,
      ...saleFields(it),
    },
  };
}

/**
 * Una chiamata a un modello per un gruppo di annunci; lancia in caso di errore.
 * Troncamento e risposta vuota arrivano già come errori tipizzati dal provider
 * (`TruncatedCompletionError`/`EmptyCompletionError`): il chiamante li classifica.
 */
async function callModel(ref: ModelRef, listings: Listing[]): Promise<Map<string, ScoreResult>> {
  const reply = await getProvider(ref.provider).chat({
    model: ref.model,
    json: true,
    ...(ref.provider === 'openrouter' ? { reasoning: false } : {}),
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: buildPrompt(listings) },
    ],
  });
  try {
    return parseScoreResponse(reply.text, new Set(listings.map(dedupKey)));
  } catch (e) {
    if (e instanceof SyntaxError || e instanceof z.ZodError) throw new InvalidJsonCompletionError(ref.model);
    throw e;
  }
}

/**
 * Parsa la risposta (eventualmente "sporca") del modello in una mappa id→ScoreResult.
 * Tollerante: estrae il primo blocco JSON, scarta gli item malformati uno a uno. Esportata per i test.
 */
export function parseScoreResponse(
  content: string,
  expectedIds?: ReadonlySet<string>,
  rejected?: Map<string, string>,
): Map<string, ScoreResult> {
  const parsed = Batch.parse(extractJson(content));
  const map = new Map<string, ScoreResult>();
  const seen = new Set<string>();
  for (const raw of parsed.scores) {
    const r = Item.safeParse(raw);
    if (!r.success) {
      // Chi c'era ma è stato rifiutato, e perché: senza, un annuncio "mancante" non si sa se il
      // modello l'ha saltato o l'ha scritto male (visto su C il 04/12: 2/6 valutati, causa ignota).
      const id = (raw as { id?: unknown } | null)?.id;
      if (rejected && typeof id === 'string') {
        rejected.set(id, r.error.issues.map((i) => `${i.path.join('.') || 'item'}: ${i.message}`).slice(0, 2).join('; '));
      }
      continue;
    }
    if (!r.data.id || (expectedIds && !expectedIds.has(r.data.id))) continue;
    const id = r.data.id;
    if (seen.has(id)) {
      map.delete(id); // ID ambiguo: rivalutalo anziché scegliere uno dei duplicati.
      rejected?.set(id, 'id ripetuto nella risposta');
      continue;
    }
    seen.add(id);
    map.set(id, toResult(r.data));
  }
  return map;
}

/**
 * Un gruppo (≤CHUNK) attraverso la catena di modelli. Impara dal runtime (CLAUDE.md §79-83):
 * su troncamento/vuoto/429 **penalizza** il modello e passa al successivo (NON ritenta lo stesso);
 * ritenta lo stesso solo su errori transitori non-429 (5xx/timeout).
 */
async function callChunk(listings: Listing[], chain: ModelRef[], log: LogFn = () => {}): Promise<Map<string, ScoreResult>> {
  const warn = (m: string) => {
    console.error(m);
    log(m); // visibile anche nella UI (SSE)
  };
  const MAX_ATTEMPTS = 2; // solo per errori transitori (5xx/rete)
  const out = new Map<string, ScoreResult>();
  let pending = listings;
  const invalidProviders = new Set<ModelRef['provider']>();
  for (const ref of chain) {
    if (invalidProviders.has(ref.provider)) continue;
    const label = `${ref.provider}/${ref.model}`;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const map = await callModel(ref, pending);
        if (map.size === 0) {
          recordPenalty(refKey(ref), 'empty');
          warn(`AI [${label}] risposta VUOTA → penalizzo, passo al prossimo`);
          break;
        }
        for (const [key, value] of map) out.set(key, value);
        pending = pending.filter((l) => !out.has(dedupKey(l)));
        if (!pending.length) return out;
        recordPenalty(refKey(ref), 'json_fail');
        warn(`AI [${label}] risposta PARZIALE: ${pending.length} annunci mancanti → passo al prossimo solo per questi`);
        break;
      } catch (e) {
        if (e instanceof InvalidKeyError) {
          markKeyInvalid(ref.provider);
          invalidProviders.add(ref.provider);
          warn(`AI [${label}] key rifiutata → salto il provider`);
          break;
        }
        const reason = classifyFailure(e);
        if (reason) {
          recordPenalty(refKey(ref), reason);
          warn(`AI [${label}] ${reason} → penalizzo, passo al prossimo`);
          break; // non ritentare chi ha già fallito per una ragione strutturale o di throttle
        }
        const retry = isRetryable(e) && attempt < MAX_ATTEMPTS;
        warn(`AI [${label}] tentativo ${attempt}/${MAX_ATTEMPTS} fallito: ${(e as Error).message}` + (retry ? ' → ritento' : ''));
        if (!retry) break;
        await delay(600 * attempt);
      }
    }
  }
  return out;
}

/** Tipo minimo del log iniettabile (allineato a pipeline.LogFn). */
type LogFn = (msg: string) => void;

/**
 * Estrae+valuta TUTTI gli annunci, a gruppi di CHUNK (una chiamata per gruppo, sequenziale).
 * Ritorna mappa id(dedupKey) → { ai, fields }. Se tutto fallisce ritorna mappa vuota (l'AI è un plus).
 */
export interface ScoreOptions {
  /** false quando la pipeline ha già aperto un task condiviso tra i canali. */
  resetPenalties?: boolean;
  /** Scansione fermata: si finisce il gruppo in corso e si torna con i voti già dati. */
  signal?: AbortSignal;
}

/**
 * Un gruppo sulla connessione scelta per il task (es. Claude Code). Gli annunci che mancano nella
 * risposta si richiedono **una volta** a parte, come fa la catena API passando al modello dopo:
 * il 04/12 una risposta valida ne conteneva 2 su 6, e gli altri 4 sarebbero rimasti senza voto fino
 * alla scansione successiva. Nel log il motivo di ognuno: assente o rifiutato (e perché).
 */
async function scoreViaConnection(chunk: Listing[], log: LogFn): Promise<Map<string, ScoreResult>> {
  const out = new Map<string, ScoreResult>();
  let pending = chunk;
  for (let attempt = 1; attempt <= 2 && pending.length; attempt++) {
    const rejected = new Map<string, string>();
    try {
      const reply = await taskChat('scoring', { model: '', json: true,
        schema: z.object({ scores: z.array(z.unknown()) }),
        messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: buildPrompt(pending) }] });
      const results = parseScoreResponse(reply.text, new Set(pending.map(dedupKey)), rejected);
      for (const [key, value] of results) out.set(key, value);
    } catch (e) {
      log(`connessione non disponibile o risposta non valida (${(e as Error).message.slice(0, 120)})`);
    }
    const missing = pending.filter((l) => !out.has(dedupKey(l)));
    if (missing.length) {
      const why = missing.map((l) => `${dedupKey(l)} ${rejected.get(dedupKey(l)) ?? 'assente dalla risposta'}`);
      const next = attempt === 1 ? ' → li richiedo a parte' : '; lasciati da valutare alla prossima scansione';
      log(`${missing.length}/${pending.length} senza voto: ${why.join(' · ').slice(0, 400)}${next}`);
    }
    pending = missing;
  }
  return out;
}

export async function scoreBatch(
  listings: Listing[],
  log: LogFn = () => {},
  opts: ScoreOptions = {},
): Promise<Map<string, ScoreResult>> {
  if (!listings.length || !configured()) return new Map();
  const standalone = opts.resetPenalties ?? true;
  if (standalone) beginScoringTask();
  try {
    const out = new Map<string, ScoreResult>();
    const nChunks = Math.ceil(listings.length / CHUNK);
    for (let i = 0; i < listings.length; i += CHUNK) {
      if (opts.signal?.aborted) break;
      const idx = Math.floor(i / CHUNK) + 1;
      const chunk = listings.slice(i, i + CHUNK);
      if (hasExplicitRoute('scoring')) {
        log(`[ai] valuto gruppo ${idx}/${nChunks} (${chunk.length} annunci) — connessione del task`);
        const m = await scoreViaConnection(chunk, (msg) => log(`[ai] gruppo ${idx}/${nChunks}: ${msg}`));
        for (const [k, v] of m) out.set(k, v);
        log(`[ai] gruppo ${idx}/${nChunks}: ${m.size}/${chunk.length} valutati`);
        continue;
      }
      // Catena ricalcolata per chunk: riflette le penalità accumulate (health via cache, no rifetch).
      const chain = await buildChainForTask('reasoning');
      const head = chain[0];
      log(
        `[ai] valuto gruppo ${idx}/${nChunks} (${chunk.length} annunci) — modello ${head ? `${head.provider}/${head.model}` : '?'}`,
      );
      const m = await callChunk(chunk, chain, log);
      log(`[ai] gruppo ${idx}/${nChunks}: ${m.size}/${chunk.length} valutati`);
      for (const [k, v] of m) out.set(k, v);
    }
    return out;
  } finally {
    if (standalone) endScoringTask();
  }
}

/** Caratteri della descrizione passati all'AI per annuncio. */
export const DESC_MAX = 3000;

function buildPrompt(listings: Listing[]): string {
  const items = listings.map((l) => ({
    id: dedupKey(l),
    titolo: l.title,
    prezzo: l.price,
    m2: l.sizeSqm ?? null,
    locali: l.rooms ?? null,
    zona: l.zone ?? null,
    // 3000 dalla 1.10.4: il testo completo di Immobiliare da solo arriva a 1500, più contratto, costi e la copia doppione.
    descrizione: l.desc ? l.desc.slice(0, DESC_MAX) : null,
    url: l.url,
  }));
  return [
    'CRITERI UTENTE:',
    loadCriteria(),
    '',
    'ANNUNCI (JSON):',
    JSON.stringify(items, null, 2),
    '',
    'Rispondi con: {"scores":[{ "id", ...campi estratti..., "score","verdict","pros":[],"cons":[],"worthVisit" }]}',
    'Usa esattamente gli stessi "id" ricevuti. Un oggetto per ogni annuncio.',
  ].join('\n');
}

/**
 * Estrae il primo blocco JSON da una risposta eventualmente "sporca".
 *
 * Esportata perché la usa anche `src/ai/ask.ts`: i modelli gratuiti antepongono preamboli e
 * chiudono il JSON dentro un recinto markdown, e riscrivere questa tolleranza una seconda volta
 * avrebbe voluto dire correggerne i difetti in due posti.
 */
export function extractJson(raw: string): unknown {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : raw;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  const slice = start >= 0 && end > start ? body.slice(start, end + 1) : body;
  return JSON.parse(slice);
}
