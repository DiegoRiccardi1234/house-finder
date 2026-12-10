/**
 * Helper PURI per il parsing dei post/annunci Facebook (testabili senza browser).
 * La parte DOM sta in facebook-groups.ts / facebook-marketplace.ts; qui solo logica su stringhe.
 */

/** Estrae l'id di un post dal suo permalink di gruppo FB. Null se non riconosciuto. */
export function parsePostId(href: string | null | undefined): string | null {
  if (!href) return null;
  const patterns = [
    /\/groups\/[^/]+\/(?:posts|permalink)\/(\d+)/,
    /[?&]multi_permalinks=(\d+)/,
    /[?&]story_fbid=(\d+)/,
    /\/permalink\/(\d+)/,
    /\/posts\/(\d+)/,
  ];
  for (const re of patterns) {
    const m = href.match(re);
    if (m) return m[1];
  }
  return null;
}

/**
 * L'id dell'elemento di un gruppo: il post, oppure `post_c<commento>` per un commento.
 * Prima un commento prendeva l'id del suo post: post e commenti dello stesso thread si
 * sovrascrivevano a vicenda, e su 47 elementi salvati 46 erano commenti (02/12).
 */
export function fbItemId(href: string | null | undefined): string | null {
  const post = parsePostId(href);
  if (!post) return null;
  const comment = href?.match(/[?&]comment_id=(\d+)/)?.[1];
  return comment ? `${post}_c${comment}` : post;
}

const MONTHS_IT = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
const MONTHS_EN = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

const UNIT_MS: Record<string, number> = { s: 1000, min: 60_000, h: 3_600_000, g: 86_400_000, w: 7 * 86_400_000, m: 30 * 86_400_000, a: 365 * 86_400_000 };
/** «3 ore fa», «2 giorni fa», «1 sett», «5 h», «3 weeks ago», «4d»: unità ricondotte a s/min/h/g/w/m/a. */
const REL = /^(?:circa\s+)?(\d+|un|una|un')\s*(secondi|secondo|sec|s|minuti|minuto|min|ore|ora|h|giorni|giorno|gg|g|settimane|settimana|sett|w|mesi|mese|anni|anno|a|seconds?|minutes?|hours?|hr|days?|d|weeks?|months?|mo|years?|y)\b\.?(?:\s*(?:fa|ago))?$/;
const unitOf = (u: string): string | null => {
  if (/^(secondi|secondo|sec|s|seconds?)$/.test(u)) return 's';
  if (/^(minuti|minuto|min|minutes?)$/.test(u)) return 'min';
  if (/^(ore|ora|h|hours?|hr)$/.test(u)) return 'h';
  if (/^(giorni|giorno|gg|g|days?|d)$/.test(u)) return 'g';
  if (/^(settimane|settimana|sett|w|weeks?)$/.test(u)) return 'w';
  if (/^(mesi|mese|months?|mo)$/.test(u)) return 'm';
  if (/^(anni|anno|a|years?|y)$/.test(u)) return 'a';
  return null;
};

/**
 * La data di un post FB. Due forme, viste dal vivo il 03/12:
 * - relativa, nel testo che il link dell'orario indica con `aria-labelledby` («3 ore fa», «2 giorni
 *   fa», «ieri»): c'è nella pagina senza passarci sopra;
 * - estesa, nel tooltip dell'orario («Giovedì 3 dicembre 2026 alle ore 13:18»), anche senza anno (si
 *   prende quello che la mette nel passato) e in inglese.
 * Ora locale del PC. `null` se il testo non è una data.
 */
export function parseFbDate(text: string | null | undefined, now: Date = new Date()): string | null {
  const t = (text ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (/^(ieri|yesterday)\b/.test(t)) return new Date(now.getTime() - 86_400_000).toISOString();
  if (/^(adesso|ora|proprio ora|just now|now)$/.test(t)) return now.toISOString();
  const rel = t.match(REL);
  if (rel) {
    const n = /^\d+$/.test(rel[1]!) ? Number(rel[1]) : 1;
    const unit = unitOf(rel[2]!);
    if (unit) return new Date(now.getTime() - n * UNIT_MS[unit]!).toISOString();
  }
  let day: number | null = null;
  let month = -1;
  let year: number | null = null;
  const it = t.match(/(\d{1,2}) (gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre)(?: (\d{4}))?/);
  const en = t.match(/(january|february|march|april|may|june|july|august|september|october|november|december) (\d{1,2})(?:, (\d{4}))?/);
  if (it) {
    day = Number(it[1]);
    month = MONTHS_IT.indexOf(it[2]!);
    year = it[3] ? Number(it[3]) : null;
  } else if (en) {
    day = Number(en[2]);
    month = MONTHS_EN.indexOf(en[1]!);
    year = en[3] ? Number(en[3]) : null;
  }
  if (day == null || month < 0 || day < 1 || day > 31) return null;
  const hm = t.match(/(\d{1,2})[:.](\d{2})\s*(am|pm)?/);
  let h = hm ? Number(hm[1]) : 12;
  const mi = hm ? Number(hm[2]) : 0;
  if (hm?.[3] === 'pm' && h < 12) h += 12;
  if (hm?.[3] === 'am' && h === 12) h = 0;
  const build = (y: number) => new Date(y, month, day!, h, mi);
  let d = build(year ?? now.getFullYear());
  if (year == null && d.getTime() > now.getTime() + 86_400_000) d = build(now.getFullYear() - 1);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Estrae l'id di un item da un link Marketplace. */
export function parseMarketplaceId(href: string | null | undefined): string | null {
  if (!href) return null;
  const m = href.match(/\/marketplace\/item\/(\d+)/);
  return m ? m[1] : null;
}

/**
 * Primo prezzo in € da un testo libero (post FB). Null se assente.
 * Ancorato a €/euro per evitare falsi positivi (mq, anni, civici).
 * Migliaia solo col punto ("1.200"): con lo spazio o l'a capo il numero dopo si attaccava al
 * prezzo ("€650\n2 camere" diventava 6502, "piano 2 450€" diventava 2450).
 *
 * Lo spazio fra numero e € può essere non separabile: il Marketplace scrive `600 €` (visto
 * dal vivo il 03/12), e prima tutti i suoi prezzi uscivano nulli. Vale il primo importo
 * plausibile, non il primo match: in «piano 1 €550» il primo è «1 €».
 */
export function parsePrice(text: string | null | undefined): number | null {
  if (!text) return null;
  const re = /€[ \t  ]*(\d{1,3}(?:\.\d{3})+|\d{1,5})(?![\d.]\d)|(?<![\d.,])(\d{1,3}(?:\.\d{3})+|\d{1,5})(?:,\d{1,2})?[ \t  ]*(?=€|euro\b|eur\b)/gi; // € non consumato: «1 €550» deve poter ripartire da «€550»
  for (const m of text.matchAll(re)) {
    const n = Number((m[1] ?? m[2] ?? '').replace(/[^\d]/g, ''));
    if (Number.isFinite(n) && n >= 100 && n <= 10000) return n;
  }
  return null;
}

/** Prima riga non vuota, troncata: fa da "titolo" per un post senza titolo. */
export function firstLine(text: string, max = 90): string {
  const line = (text || '')
    .split('\n')
    .map((s) => s.trim())
    .find(Boolean) ?? '';
  return line.length > max ? line.slice(0, max - 1) + '…' : line;
}

const META = /^(·\s*)?(segui|follow|suggerit|iscriviti|partecipa|membro)\b/i;
/**
 * Righe che non sono il contenuto, viste il 06/12 come titolo: la data estesa del tooltip
 * («Lunedì 30 novembre 2026 alle ore 13:27»), l'etichetta «Autore» e «Nome · 2 sett».
 */
const LONG_DATE =
  /^(?:(?:luned|marted|mercoled|gioved|venerd)[iì]|sabato|domenica)?[\s,]*\d{1,2}\s+(?:gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre)(?:\s+\d{4})?(?:[\s,]+(?:alle(?:\s+ore)?\s+)?\d{1,2}[:.]\d{2})?\s*$/i;
const BADGE = /^(?:autore(?:\s+principale)?|autrice|admin|amministrat\w*|moderat\w*|nuovo membro|top fan|fan più attiv\w*|esperto del gruppo)$/i;
/**
 * «Nome Cognome · 2 sett» in testa alla riga, a volte attaccato al testo del commento
 * («Rossella Laratro · 1 gCiao ho una camera…», «Francesca Felaco · 2 h · Autore Per avere info»).
 * Si toglie il prefisso e resta il contenuto. Unità dalla più lunga, perché sono attaccate.
 */
const NAME_TIME = /^[^\d€·\n]{2,60}?\s+·\s+\d+\s*(?:settimane|settimana|sett|giorni|giorno|gg|min|ore|h|g)\.?(?:\s*·\s*(?:autore|autrice|admin)\w*)?\s*/i;
const TIMESTAMP = /^\d+\s*(h|g|gg|min|minut|ore?|settiman|sett|giorni?|d|sett\.)\b/i;
const GREETING = /^(ciao+|salve|buongiorno|buon\s?giorno|buonasera|buona\s?sera|buonaserata|grazie|hey+|ehi|raga|ragazzi)[\s!,.]*$/i;
const PRICE_ONLY = /^[€\s]*\d[\d.\s]*\s*€?\s*$/;
const nameLike = (l: string): boolean =>
  l.split(/\s+/).length <= 4 && !/[\d€]|affitt|bilocal|trilocal|monolocal|quadrilocal|stanz|camera|appartament|mq|m²|zona|vend/i.test(l);

/**
 * Titolo "sensato" da un blob di testo FB: salta la riga autore (post gruppo) e le righe meta
 * (Segui, timestamp), e per il Marketplace la riga solo-prezzo. Ritorna la prima riga di contenuto.
 */
export function smartTitle(text: string, opts: { skipAuthor?: boolean; skipPrice?: boolean } = {}, max = 90): string {
  const lines = (text || '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!lines.length) return '';
  const start = opts.skipAuthor && lines.length > 1 && nameLike(lines[0]) ? 1 : 0;
  for (let i = start; i < lines.length; i++) {
    const l = lines[i]!.replace(NAME_TIME, '').trim();
    if (!l || META.test(l) || TIMESTAMP.test(l) || LONG_DATE.test(l) || BADGE.test(l)) continue;
    if (l.length <= 15 && GREETING.test(l)) continue; // salta i saluti brevi ("Ciao", "Salve")
    if (opts.skipPrice && PRICE_ONLY.test(l)) continue;
    if (l.length < 3) continue;
    return l.length > max ? l.slice(0, max - 1) + '…' : l;
  }
  const fb = lines[0];
  return fb.length > max ? fb.slice(0, max - 1) + '…' : fb;
}

/**
 * Testo compattato e troncato, da dare al giudizio AI.
 *
 * 3000 come `DESC_MAX` dell'AI (dalla 1.13.2). Prima era 500, da quando il testo si leggeva dalla
 * pagina e arrivava comunque tagliato a «Altro…»; dal 03/12 i post arrivano interi dai dati, e il
 * limite a 500 tagliava ancora 33 annunci su 53 (10/12): spese, contratto e «solo studentesse»
 * stanno spesso in fondo al post.
 */
export function cleanText(text: string, max = 3000): string {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

/** Rimuove la chrome/meta FB (etichette e barra azioni) preservando le andate a capo. */
export function stripFbChrome(text: string): string {
  return (text || '')
    .replace(/persona (sempre )?più attiva/gi, ' ')
    .replace(/inviato messaggio privato/gi, ' ')
    .replace(/·\s*segui/gi, ' ')
    .replace(/\bmi piace\b[\s·]*rispondi[\s·]*condividi[\s\d]*/gi, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

// Deve parlare di un'abitazione (stanza/appartamento/…), altrimenti non è un annuncio casa.
const DWELLING =
  /stanz[ae]?|singol|doppia|posto\s*letto|monolocal|monovan|bilocal|trilocal|quadrilocal|appartament|\bloft\b|attico|alloggio|\bcamera\b|\bcamere\b|\blocal[ei]\b/i;
// Domanda/ricerca (NON offerta): chi cerca o commenta, non chi affitta.
// "Cerco inquilino" e "scrivetemi" sono normali frasi del locatore, non ricerche di casa.
const DEMAND =
  /\b(?:cerco|cercasi)\b(?!\s+(?:(?:un[ao]?|un')\s*)?(?:inquilin[oaie]|coinquilin[oaie]|affittuar[ioa]|locatari[oaie])\b)|in cerca|sono interess|sono intres|ti ho scritto|poss[oi]\s+(avere|venire|sapere)|potre[ib]{1,2}\s+(avere|sapere|venire)|qualcun[oa]\s+(ha|sa|cerca)|ancora\s+(disponibil|liber)|(è|e')\s*ancora\s*(liber|disponibil)|libera\?|disponibile\?|\?\s*$/i;
// «Sto cercando / cerchiamo / stiamo cercando» + un tipo di casa: chi cerca, non chi offre. Solo
// con la casa dopo, perché «cerchiamo studentesse» o «cerchiamo un inquilino» stanno nelle offerte.
// Visti il 02/12 fra i post principali dei gruppi, che prima non arrivavano.
const SEEKING_HOME =
  /\b(?:(?:sto|stiamo|stanno)\s+cercando|cerchiamo)\b[^.!?\n]{0,40}?\b(?:casa|appartament|stanz|camer|posto\s*letto|monolocal|bilocal|trilocal|alloggio|sistemazion)/i;
// Vendita (arredamento, ecc.), non affitto.
const SALE = /\bvendo\b|vendesi|in vendita|\bvend[eo]\b/i;
// Vendita di una casa (non di un divano): conta solo per chi cerca casa da comprare (1.13.0).
// La casa subito dopo il verbo (al massimo due parole in mezzo: «vendo splendido appartamento»), o
// «… in vendita» subito dopo la casa: «vendo divano e armadio del bilocale» resta una vendita di mobili.
const HOME_WORD = String.raw`(?:casa|appartament|monolocal|bilocal|trilocal|quadrilocal|villa|villett|attico|mansard|alloggio|immobile)\w*`;
const SALE_HOME = new RegExp(
  String.raw`\b(?:vendo|vendesi|vende|vendiamo)\s+(?:\S+\s+){0,2}?${HOME_WORD}|\b${HOME_WORD}\s+(?:\S+\s+){0,3}?in vendita\b`,
  'i',
);

/** Un post che vende una casa. */
export function isSaleOffer(text: string): boolean {
  return SALE_HOME.test(stripFbChrome(text));
}

/**
 * L'article (post o commento) è una vera OFFERTA di casa/stanza in affitto?
 * Tiene le offerte (anche nei commenti: "ho 3 stanze libere"); scarta saluti/chrome, DOMANDE
 * ("sono interessato per la stanza", "è ancora disponibile?"), VENDITE ("Vendo arredamento") e i
 * non-affitti del Marketplace ("Cucina con elettrodomestici").
 */
export function looksLikeListing(text: string, wantsSale = false): boolean {
  const t = stripFbChrome(text).toLowerCase();
  if (t.length < 15) return false;
  if (!DWELLING.test(t)) return false;
  // Chi compra tiene le case in vendita; tutti scartano le vendite di mobili.
  if (SALE.test(t) && !(wantsSale && SALE_HOME.test(t))) return false;
  if (DEMAND.test(t)) return false;
  if (SEEKING_HOME.test(t)) return false;
  return true;
}

/** Affitto breve/giornaliero (non un canone mensile): il prezzo non va mostrato come mensile. */
export function isShortTerm(text: string): boolean {
  return /a\s*notte|al\s*giorno|giornalier|\/\s*(notte|giorno)|affitt[oi]?\s*brev|brev[ei]\s*period|weekend|vacanz/i.test(
    text || '',
  );
}

/** Un post di gruppo letto dai dati che la pagina di FB carica (GraphQL), non dal DOM. */
export interface FbStory {
  /** `post_id`: lo stesso numero di `set=pcb.<id>` e di `/posts/<id>/`. */
  id: string;
  /** Gruppo del post, dall'url (`/groups/<g>/posts/<id>/`): numerico o lo slug. */
  group: string | null;
  text: string;
  author: string | null;
  /** `creation_time`, secondi Unix. */
  time: number | null;
  img: string | null;
}

/** I documenti JSON di una pagina FB (`<script type="application/json">`) o di una risposta GraphQL (uno per riga). */
function fbJsonDocs(raw: string): unknown[] {
  const docs: unknown[] = [];
  const parse = (s: string) => {
    try {
      docs.push(JSON.parse(s));
    } catch {
      // non è JSON (o è troncato): si salta
    }
  };
  for (const m of raw.matchAll(/<script type="application\/json"[^>]*>([\s\S]*?)<\/script>/g)) parse(m[1]!);
  for (const line of raw.split('\n')) if (line.startsWith('{')) parse(line);
  return docs;
}

/** Visita in ampiezza (il dato del post sta più in alto di quello di un post condiviso), saltando le chiavi `skip`. */
function findBfs<T>(root: unknown, skip: Set<string>, pick: (o: Record<string, unknown>) => T | null | undefined): T | null {
  const queue: unknown[] = [root];
  for (let i = 0; i < queue.length && i < 20_000; i++) {
    const o = queue[i];
    if (!o || typeof o !== 'object') continue;
    if (Array.isArray(o)) {
      queue.push(...o);
      continue;
    }
    const rec = o as Record<string, unknown>;
    const hit = pick(rec);
    if (hit != null) return hit;
    for (const [k, v] of Object.entries(rec)) if (v && typeof v === 'object' && !skip.has(k)) queue.push(v);
  }
  return null;
}

const SKIP_STORY = new Set(['feedback', 'comments', 'comment_list_renderer', 'interesting_top_level_comments']);
const SKIP_NONE = new Set<string>();

/**
 * I post di gruppo contenuti nei dati di una pagina FB: l'HTML iniziale e le risposte GraphQL che
 * la pagina carica scorrendo. Visto dal vivo il 03/12 su due gruppi: 22/22 e 25/25 post con id,
 * data esatta, url, autore e testo intero (il DOM lo tronca a «Altro…» e un post su due non ha
 * link). Solo gli oggetti `Story` del feed (`comet_sections`); i commenti (`feedback`) si saltano.
 * Il gruppo va filtrato da chi chiama: FB mette nel feed anche post suggeriti di altri gruppi.
 */
export function storiesFromFbData(raw: string): FbStory[] {
  const found = new Map<string, FbStory>();
  const queue: unknown[] = fbJsonDocs(raw);
  for (let i = 0; i < queue.length; i++) {
    const o = queue[i];
    if (!o || typeof o !== 'object') continue;
    if (Array.isArray(o)) {
      queue.push(...o);
      continue;
    }
    const rec = o as Record<string, unknown>;
    if (rec.__typename === 'Story' && typeof rec.post_id === 'string' && rec.comet_sections && !found.has(rec.post_id)) {
      const id = rec.post_id;
      const text = findBfs(rec, SKIP_STORY, (x) => {
        const m = x.message as { text?: unknown } | undefined;
        return m && typeof m.text === 'string' ? m.text : null;
      });
      const time = findBfs(rec, SKIP_STORY, (x) => (typeof x.creation_time === 'number' ? x.creation_time : null));
      const group = findBfs(rec, SKIP_STORY, (x) => {
        if (typeof x.url !== 'string') return null;
        const m = x.url.match(/\/groups\/([^/?#]+)\/(?:posts|permalink)\/(\d+)/);
        return m && m[2] === id ? m[1]! : null;
      });
      const author = findBfs(rec, SKIP_STORY, (x) => {
        const a = Array.isArray(x.actors) ? (x.actors[0] as { name?: unknown } | undefined) : undefined;
        return a && typeof a.name === 'string' ? a.name : null;
      });
      const img = findBfs(rec.attachments ?? null, SKIP_NONE, (x) => {
        for (const k of ['image', 'photo_image', 'viewer_image']) {
          const uri = (x[k] as { uri?: unknown } | undefined)?.uri;
          if (typeof uri === 'string' && /scontent|fbcdn/.test(uri)) return uri;
        }
        return null;
      });
      found.set(id, { id, group, text: text ?? '', author, time, img });
    }
    for (const v of Object.values(rec)) if (v && typeof v === 'object') queue.push(v);
  }
  return [...found.values()];
}

/**
 * Il gruppo della pagina fra quelli delle storie: lo slug dell'indirizzo se c'è fra loro, altrimenti
 * il più frequente (un gruppo con nome, `/groups/affittasiatorino/`, nei dati ha l'id numerico).
 */
export function mainFbGroup(stories: FbStory[], pageSlug: string | null): string | null {
  const count = new Map<string, number>();
  for (const s of stories) if (s.group) count.set(s.group, (count.get(s.group) ?? 0) + 1);
  if (pageSlug && count.has(pageSlug)) return pageSlug;
  let best: string | null = null;
  let n = 0;
  for (const [g, c] of count) if (c > n) [best, n] = [g, c];
  return best;
}
