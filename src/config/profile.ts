import { readFileSync, existsSync } from 'node:fs';
import { writeFileAtomic } from '../core/atomic.js';
import { configReadPath, localConfigPath } from './paths.js';
import { AREA_COMMUTE_GRACE_MIN } from '../core/geo.js';

/**
 * Cosa cerchi, in una forma che un modulo può leggere e una schermata può modificare.
 *
 * Prima esistevano due file e nessuno dei due era modificabile da chi non programma:
 * `searches.json` (un array JSON con `minRooms`/`maxRooms`, mostrato grezzo nella UI) e
 * `criteria.md` (un prompt in markdown da scrivere a mano). Chi apriva quella schermata non
 * poteva sapere cosa toccare — e il pulsante "Modifica" del profilo ci atterrava sopra.
 *
 * Ora la fonte di verità è questo profilo. Da qui si **generano** gli altri due, che restano
 * quelli che il resto dell'app legge già: gli scraper continuano a usare `searches.json`, l'AI
 * continua a ricevere `criteria.md`. Nessuna parte della pipeline è stata toccata.
 *
 * Quello che NON si mette in un form è `notes`: scrivere i criteri in parole proprie è il punto
 * di forza del prodotto, non un ripiego — è lì che vivono le sfumature che nessun campo prevede
 * ("il centro solo se è sotto la metà del tetto"). Il form copre lo scheletro, le parole il resto.
 */

/** Tipo di casa scelto nel modulo. Prima si ricavava dal label con una regex ("stanza"). */
export type SearchKind = 'monolocale' | 'stanza' | 'bilocale' | 'trilocale' | 'quattro' | 'condivisa' | 'qualsiasi';

export interface SearchRow {
  id: string;
  city: string;
  label: string;
  maxPrice: number;
  minRooms?: number;
  maxRooms?: number;
  tipo?: SearchKind;
  /** Affitto (assente) o acquisto (`vendita`): con `vendita` `maxPrice` è il prezzo massimo della casa. */
  contratto?: 'affitto' | 'vendita';
}

/** Un punto [lat, lng]. */
export type LatLng = [number, number];

/** Un posto da cui misurare la distanza: il lavoro, l'università, la famiglia. */
export interface Landmark {
  label: string;
  address: string;
  lat: number;
  lng: number;
}

export interface CityZones {
  city: string;
  /** Quartieri buoni. Vuoto = nessuna preferenza, e allora la zona non filtra. */
  keep: string[];
  avoid: string[];
  /** Area disegnata sulla mappa: fuori = scartato (solo quando la posizione è nota). */
  area?: { polygon: LatLng[] } | null;
  /** Distanza mostrata su ogni annuncio da qui. */
  riferimento?: Landmark | null;
}

export type Occupation = 'lavoratore' | 'studente' | 'altro';

/**
 * Chi cerca casa. Serve a capire se un vincolo dell'annuncio ("solo studenti", "solo ragazze",
 * "no animali") esclude chi usa l'app. Tutto facoltativo tranne l'occupazione.
 */
export interface Tenant {
  occupazione: Occupation;
  genere?: 'donna' | 'uomo' | null;
  animali?: boolean | null;
  fumatore?: boolean | null;
}

export interface Profile {
  searches: SearchRow[];
  zones: CityZones[];
  /** Etichette libere: "Arredato", "Prezzo entro il tetto", … */
  musts: string[];
  /** Tutto quello che un campo non prevede, in parole tue. Finisce nel prompt così com'è. */
  notes: string;
  tenant?: Tenant | null;
  /**
   * Voto minimo della casa perché un annuncio con un vincolo che ti esclude resti in lista come
   * «Da chiedere» invece di essere scartato.
   */
  askThreshold?: number;
  /** Quanto si può spendere al mese tutto compreso (vedi `core/budget.ts`). Assente = valgono i tetti delle ricerche. */
  budget?: Budget | null;
  /** Fin dove ci si sposta per arrivare al riferimento (vedi `core/transit.ts`). */
  commute?: Commute | null;
  /** Da quando serve la casa (AAAA-MM-GG): l'AI premia chi si libera in quel periodo, non scarta nessuno. */
  ingresso?: string | null;
  /**
   * Sotto questo voto l'annuncio è scartato in automatico (resta fra gli scartati, con il motivo).
   * Assente = `LOW_SCORE` (10), cioè solo ciò che per l'AI non è nemmeno una casa adatta.
   */
  votoMinimo?: number | null;
  /** Condizioni della casa che l'app applica da sola (vedi `core/requirements.ts`). */
  requisiti?: Requisiti | null;
  /**
   * La seconda occhiata alle foto (vedi `core/gallery.ts`): dalle case con voto da `soglia` in su l'AI
   * guarda fino a `max` foto più le planimetrie e rifà il voto. Assente = `FOTO_EXTRA` (60, 5).
   */
  fotoExtra?: FotoExtra | null;
  /**
   * Una ricerca in più per portale con i soli privati (Subito filtra, Immobiliare e Idealista li
   * mettono in testa): più case da privati senza agenzia. Assente = spento.
   */
  cercaPrivati?: boolean | null;
  /** Per chi compra (1.13.0): il mutuo con cui fare i conti sulla scheda. Assente = `MUTUO`. */
  mutuo?: Mutuo | null;
}

/** Il mutuo dei conti di chi compra: stime modificabili, mai un'offerta di banca. */
export interface Mutuo {
  /** Quanto metti tu, in % del prezzo (il resto è il prestito). */
  anticipoPct: number;
  /** Tasso annuo, in %. */
  tasso: number;
  anni: number;
  /** Prima casa: imposte più basse (`core/purchase.ts`). */
  primaCasa: boolean;
}

export const MUTUO: Mutuo = { anticipoPct: 20, tasso: 3, anni: 25, primaCasa: true };

export function cleanMutuo(v: unknown): Mutuo | null {
  const m = v as Partial<Mutuo> | null;
  if (!m || typeof m !== 'object') return null;
  const dec = (x: unknown, lo: number, hi: number): number | null =>
    typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi ? Math.round(x * 100) / 100 : null;
  const anticipoPct = dec(m.anticipoPct, 0, 100);
  const tasso = dec(m.tasso, 0, 20);
  const anni = num(m.anni, 1, 40);
  if (anticipoPct == null || tasso == null || anni == null) return null;
  return { anticipoPct, tasso, anni, primaCasa: m.primaCasa !== false };
}

export interface FotoExtra {
  soglia: number;
  max: number;
}

/** Per tutti, se il profilo non dice altro: 5 foto e la planimetria dalle case da 60 in su. */
export const FOTO_EXTRA: FotoExtra = { soglia: 60, max: 5 };

export function cleanFotoExtra(v: unknown): FotoExtra | null {
  const f = v as Partial<FotoExtra> | null;
  const soglia = num(f?.soglia, 0, 100);
  const max = num(f?.max, 0, 12);
  if (!f || soglia == null || max == null) return null;
  return { soglia, max };
}

/**
 * Condizioni dure sulla casa. Si scarta solo quando l'annuncio dice esplicitamente il contrario;
 * un dato mancante tiene la casa in lista con l'etichetta «da chiedere».
 */
export interface Requisiti {
  /** «obbligatorio» = le case scritte come NON arredate sono scartate. */
  arredato?: 'obbligatorio' | null;
  /** Scarta le case al piano seminterrato o interrato. */
  escludiSeminterrato?: boolean | null;
  /** Per chi compra: scarta le case che l'annuncio dice all'asta. */
  escludiAste?: boolean | null;
  /** Per chi compra: scarta la nuda proprietà (ci vive ancora l'usufruttuario). */
  escludiNudaProprieta?: boolean | null;
  /** Per chi compra: scarta le case vendute occupate o affittate. */
  escludiOccupato?: boolean | null;
}

/** Budget al mese tutto compreso: affitto + spese condominiali + utenze stimate. */
export interface Budget {
  totale: number;
  /** Luce, gas, internet, rifiuti: l'annuncio non le dice, si stimano. */
  utenze: number;
  /** Quanto si può sforare (%, su affitto + spese) restando visibili con un avviso. */
  tolleranza: number;
}

/**
 * Fin dove ci si sposta: fuori dall'area disegnata un annuncio resta se è entro questi minuti a
 * piedi, o coi mezzi con al massimo `cambiMax` cambi, arrivando all'ora `arrivo` di un giorno feriale.
 */
export interface Commute {
  aPiediMax: number;
  mezziMax: number;
  cambiMax: number;
  /** «HH:MM». */
  arrivo: string;
  /**
   * Linee da preferire («tram 10», o solo «10»): un viaggio diretto su una di queste vale più degli
   * altri, e con `fuoriArea: 'piedi-o-preferite'` è l'unico mezzo che tiene una casa fuori dall'area.
   */
  lineePreferite?: string[];
  /** Ignora le linee extraurbane (passano di rado): non contano come «vicina coi mezzi». */
  escludiExtraurbani?: boolean;
  /**
   * Fuori dall'area disegnata una casa resta se è vicina: `piedi-o-mezzi` (assente) = a piedi o con
   * qualunque mezzo entro le soglie; `piedi-o-preferite` = a piedi, o con una linea preferita diretta.
   */
  fuoriArea?: FuoriArea;
}

export type FuoriArea = 'piedi-o-mezzi' | 'piedi-o-preferite';

export const DEFAULT_ASK_THRESHOLD = 70;
/** Valori proposti quando li si attiva dall'app (quelli scelti da Diego il 06/12). */
export const DEFAULT_BUDGET: Budget = { totale: 750, utenze: 70, tolleranza: 10 };
export const DEFAULT_COMMUTE: Commute = { aPiediMax: 30, mezziMax: 25, cambiMax: 1, arrivo: '09:00' };

const num = (v: unknown, lo: number, hi: number): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? Math.round(v) : null;

export function cleanBudget(v: unknown): Budget | null {
  const b = v as Partial<Budget> | null;
  const totale = num(b?.totale, 50, 20000);
  if (!b || totale == null) return null;
  return { totale, utenze: num(b.utenze, 0, 2000) ?? DEFAULT_BUDGET.utenze, tolleranza: num(b.tolleranza, 0, 50) ?? DEFAULT_BUDGET.tolleranza };
}

export function cleanCommute(v: unknown): Commute | null {
  const c = v as Partial<Commute> | null;
  if (!c || typeof c !== 'object') return null;
  const arrivo = typeof c.arrivo === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(c.arrivo) ? c.arrivo : DEFAULT_COMMUTE.arrivo;
  const out: Commute = {
    aPiediMax: num(c.aPiediMax, 0, 120) ?? DEFAULT_COMMUTE.aPiediMax,
    mezziMax: num(c.mezziMax, 0, 120) ?? DEFAULT_COMMUTE.mezziMax,
    cambiMax: num(c.cambiMax, 0, 5) ?? DEFAULT_COMMUTE.cambiMax,
    arrivo,
  };
  const linee = Array.isArray(c.lineePreferite)
    ? Array.from(new Set(c.lineePreferite.filter((l): l is string => typeof l === 'string').map((l) => l.trim().replace(/\s+/g, ' ')).filter((l) => l && l.length <= 30))).slice(0, 10)
    : [];
  if (linee.length) out.lineePreferite = linee;
  if (c.escludiExtraurbani === true) out.escludiExtraurbani = true;
  if (c.fuoriArea === 'piedi-o-preferite') out.fuoriArea = c.fuoriArea;
  return out;
}

export function cleanRequisiti(v: unknown): Requisiti | null {
  const r = v as Partial<Requisiti> | null;
  if (!r || typeof r !== 'object') return null;
  const out: Requisiti = {};
  if (r.arredato === 'obbligatorio') out.arredato = 'obbligatorio';
  if (r.escludiSeminterrato === true) out.escludiSeminterrato = true;
  if (r.escludiAste === true) out.escludiAste = true;
  if (r.escludiNudaProprieta === true) out.escludiNudaProprieta = true;
  if (r.escludiOccupato === true) out.escludiOccupato = true;
  return Object.keys(out).length ? out : null;
}

/** Una data AAAA-MM-GG vera, o niente. */
export function cleanDate(v: unknown): string | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? null : v;
}

export const EMPTY_PROFILE: Profile = { searches: [], zones: [], musts: [], notes: '' };

const OCCUPATIONS: readonly Occupation[] = ['lavoratore', 'studente', 'altro'];
export const SEARCH_KINDS: readonly SearchKind[] = ['monolocale', 'stanza', 'bilocale', 'trilocale', 'quattro', 'condivisa', 'qualsiasi'];

const isLat = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= -90 && n <= 90;
const isLng = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= -180 && n <= 180;

/** Un poligono valido: almeno 3 punti numerici, al massimo 200. Altrimenti nessuna area. */
export function cleanArea(v: unknown): { polygon: LatLng[] } | null {
  const poly = (v as { polygon?: unknown } | null)?.polygon;
  if (!Array.isArray(poly)) return null;
  const pts = poly
    .filter((p): p is [number, number] => Array.isArray(p) && isLat(p[0]) && isLng(p[1]))
    .map(([a, b]) => [Math.round(a * 1e6) / 1e6, Math.round(b * 1e6) / 1e6] as LatLng);
  return pts.length >= 3 && pts.length <= 200 ? { polygon: pts } : null;
}

export function cleanLandmark(v: unknown): Landmark | null {
  const r = v as Partial<Landmark> | null;
  if (!r || !isLat(r.lat) || !isLng(r.lng)) return null;
  const label = typeof r.label === 'string' && r.label.trim() ? r.label.trim().slice(0, 80) : 'Riferimento';
  const address = typeof r.address === 'string' ? r.address.trim().slice(0, 200) : '';
  return { label, address, lat: r.lat, lng: r.lng };
}

/** Normalizza un profilo letto da disco o da una richiesta: i campi nuovi non si perdono mai. */
export function normalizeProfile(saved: Partial<Profile>): Profile {
  const out: Profile = {
    searches: Array.isArray(saved.searches) ? saved.searches : [],
    zones: (Array.isArray(saved.zones) ? saved.zones : []).map((z) => {
      const area = cleanArea(z.area);
      const riferimento = cleanLandmark(z.riferimento);
      const base: CityZones = { city: z.city, keep: z.keep ?? [], avoid: z.avoid ?? [] };
      if (area) base.area = area;
      if (riferimento) base.riferimento = riferimento;
      return base;
    }),
    musts: Array.isArray(saved.musts) ? saved.musts : [],
    notes: typeof saved.notes === 'string' ? saved.notes : '',
  };
  const t = saved.tenant;
  if (t && OCCUPATIONS.includes(t.occupazione)) {
    out.tenant = {
      occupazione: t.occupazione,
      genere: t.genere === 'donna' || t.genere === 'uomo' ? t.genere : null,
      animali: typeof t.animali === 'boolean' ? t.animali : null,
      fumatore: typeof t.fumatore === 'boolean' ? t.fumatore : null,
    };
  }
  if (typeof saved.askThreshold === 'number' && saved.askThreshold >= 0 && saved.askThreshold <= 100) {
    out.askThreshold = Math.round(saved.askThreshold);
  }
  const budget = cleanBudget(saved.budget);
  if (budget) out.budget = budget;
  const commute = cleanCommute(saved.commute);
  if (commute) out.commute = commute;
  const ingresso = cleanDate(saved.ingresso);
  if (ingresso) out.ingresso = ingresso;
  const votoMinimo = num(saved.votoMinimo, 0, 100);
  if (votoMinimo != null) out.votoMinimo = votoMinimo;
  const requisiti = cleanRequisiti(saved.requisiti);
  if (requisiti) out.requisiti = requisiti;
  const fotoExtra = cleanFotoExtra(saved.fotoExtra);
  if (fotoExtra) out.fotoExtra = fotoExtra;
  if (saved.cercaPrivati === true) out.cercaPrivati = true;
  const mutuo = cleanMutuo(saved.mutuo);
  if (mutuo) out.mutuo = mutuo;
  return out;
}

const PROFILE_FILE = 'profile.json';
const SEARCHES_FILE = 'searches.json';
const CRITERIA_FILE = 'criteria.md';

let cache: Profile | null = null;

export function invalidateProfile(): void {
  cache = null;
}

/** Titolo leggibile per una città scritta in minuscolo negli id. */
export function cityLabel(city: string): string {
  return city.replace(/(^|[\s-])\p{Ll}/gu, (m) => m.toUpperCase());
}

// --- Lettura ---------------------------------------------------------------------------------

function readJson<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

/**
 * Zone da un `criteria.md` scritto a mano.
 *
 * Tollerante di proposito: chi scrive markdown libero non segue uno schema, e un parser severo
 * qui direbbe "nessuna zona" su un file pieno di zone. Quando non riconosce niente lo dichiara,
 * invece di far sparire in silenzio quello che l'utente aveva scritto.
 */
export function parseZoneLines(criteria: string): { keep: string[]; avoid: string[] } {
  const split = (s: string): string[] =>
    s
      .split(/[,;·]/)
      .map((x) => x.replace(/\.\s*$/, '').trim())
      .filter((x) => x.length > 1 && x.length < 40);

  /**
   * Taglia la cattura dove comincia l'elenco opposto.
   *
   * Il salto di riga non basta: quando TIENI e SCARTA stanno sulla **stessa** riga, `[^\n]*` si
   * mangia anche il secondo, e fra i quartieri buoni compare un "Santa Rita nord. SCARTA: Barriera".
   */
  const fino = (s: string, altro: RegExp): string => {
    const i = s.search(altro);
    return i < 0 ? s : s.slice(0, i);
  };

  const keep: string[] = [];
  const avoid: string[] = [];
  for (const m of criteria.matchAll(
    /TIENI:\s*([^\n]*(?:\n(?!\s*(?:SCARTA|NO-GO|NOTE|-\s*[A-Z]))[^\n]*)*)/gi,
  )) {
    keep.push(...split(fino(m[1] ?? '', /\b(SCARTA|NO-GO|NOTE)\s*:/i)));
  }
  for (const m of criteria.matchAll(
    /SCARTA:\s*([^\n]*(?:\n(?!\s*(?:TIENI|NO-GO|NOTE|-\s*[A-Z]))[^\n]*)*)/gi,
  )) {
    avoid.push(...split(fino(m[1] ?? '', /\b(TIENI|NO-GO|NOTE)\s*:/i)));
  }
  const uniq = (a: string[]): string[] => Array.from(new Set(a));
  return { keep: uniq(keep), avoid: uniq(avoid) };
}

/** Conserva anche le spiegazioni: sono requisiti, non decorazioni. */
export function parseMusts(criteria: string): string[] {
  const m = criteria.match(/MUST-HAVE[^\n]*:?\s*\n((?:\s*-\s*[^\n]+\n?)+)/i);
  if (!m?.[1]) return [];
  return m[1]
    .split('\n')
    .map((l) => l.replace(/^\s*-\s*/, '').trim())
    .map((l) => l.replace(/[.;]+\s*$/, '').trim())
    .filter(Boolean);
}

/**
 * Quello che il form non modella e che va conservato parola per parola.
 *
 * Sono le sezioni in coda (`NO-GO`, `NOTE`) più tutto ciò che segue: le sfumature scritte a mano,
 * che sono la parte più preziosa del file e l'unica che una migrazione può distruggere per sempre.
 */
export function parseNotes(criteria: string): string {
  // Una sezione non rappresentata dal form (TIPOLOGIA, PREFERENZE, testo libero)
  // resta nelle note, anche quando precede NO-GO. Non troncare arbitrariamente su ---.
  const blocks = criteria.split(/(?=^[A-ZÀ-Ü][A-ZÀ-Ü -]*(?:[:—(]|\b))/m);
  // Niente `\b` dopo «CITTÀ»: per JS la «À» non è una lettera, e il blocco città restava nelle note.
  return blocks.filter((block) => !/^(?:CITTÀ|CITTA|BUDGET|MUST-HAVE|ZONE)(?![A-Za-zÀ-ÿ])/i.test(block.trimStart()))
    .join('').trim();
}

/**
 * Solo la sezione ZONE, dall'intestazione alla sezione successiva.
 *
 * Restringere il campo non è pignoleria: nel formato storico anche BUDGET ha una riga per città
 * (`- Torino: bilocale ≤ 700€`), e cercare "- Torino" in tutto il file trovava quella. Il blocco
 * risultava senza TIENI/SCARTA, le zone sembravano assenti, e il ripiego finiva per ammucchiare
 * i quartieri di ogni città sotto la prima.
 */
function zoneSection(criteria: string): string {
  const righe = criteria.split('\n');
  const inizio = righe.findIndex((l) => /^ZONE\b/i.test(l));
  if (inizio < 0) return criteria;
  const out = [righe[inizio] ?? ''];
  // Si va avanti per righe. Cercare la sezione successiva con un `search` sul testo tagliato di
  // un carattere sembrava più corto, ma "ZONE" senza la Z diventa "ONE" e faceva match con sé
  // stessa: la sezione si riduceva a una lettera e le zone sparivano tutte.
  for (let i = inizio + 1; i < righe.length; i++) {
    const l = righe[i] ?? '';
    if (/^[A-ZÀ-Ü][A-ZÀ-Ü-]{2,}\b/.test(l)) break; // NO-GO, NOTE, BUDGET…
    out.push(l);
  }
  return out.join('\n');
}

/**
 * Il blocco di righe che riguarda una città dentro la sezione ZONE.
 *
 * Comincia con `- <Città>` e prosegue nelle righe rientrate finché non arriva un altro elenco,
 * una riga vuota o una sezione nuova a inizio colonna.
 */
function cityBlock(criteria: string, city: string): string {
  const nome = cityLabel(city).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const righe = zoneSection(criteria).split('\n');
  const inizio = righe.findIndex((l) => new RegExp(`^\\s*-\\s*${nome}\\b`, 'i').test(l));
  if (inizio < 0) return '';
  const blocco = [righe[inizio] ?? ''];
  for (let i = inizio + 1; i < righe.length; i++) {
    const l = righe[i] ?? '';
    if (!l.trim() || /^\s*-\s/.test(l) || /^\S/.test(l)) break;
    blocco.push(l);
  }
  return blocco.join('\n');
}

/**
 * Il profilo. Se non è mai stato salvato lo ricava dai due file storici, così chi aggiorna
 * ritrova la sua ricerca nella schermata nuova invece di un modulo vuoto.
 */
export function loadProfile(): Profile {
  if (cache) return cache;
  const saved = readJson<Partial<Profile> | null>(localConfigPath(PROFILE_FILE), null);
  if (saved && Array.isArray(saved.searches)) {
    cache = normalizeProfile(saved);
    return cache;
  }
  cache = deriveFromLegacy(
    readJson<SearchRow[]>(configReadPath(SEARCHES_FILE), []),
    readText(configReadPath(CRITERIA_FILE)),
  );
  return cache;
}

/** Ricostruisce il profilo dai due file storici. Le zone sono per città quando si capisce. */
export function deriveFromLegacy(searches: SearchRow[], criteria: string): Profile {
  // Nessuna ricerca = installazione nuova, e il `criteria.md` che si sta leggendo è il file di
  // esempio. Ricavarne irrinunciabili e note vorrebbe dire aprire la configurazione con caselle
  // già spuntate e un testo che l'utente non ha scritto — decisioni prese al posto suo, per di
  // più partendo da una casa che non è la sua.
  if (searches.length === 0) return { ...EMPTY_PROFILE };

  const cities = Array.from(new Set(searches.map((s) => s.city)));
  const zones: CityZones[] = [];

  for (const city of cities) {
    const { keep, avoid } = parseZoneLines(cityBlock(criteria, city));
    if (keep.length || avoid.length) zones.push({ city, keep, avoid });
  }
  // Nessuna riga per città riconosciuta: si tengono comunque le zone trovate, senza attribuzione.
  // Perderle sarebbe il modo peggiore di migrare — sono la parte più laboriosa da riscrivere.
  if (zones.length === 0) {
    const globali = parseZoneLines(criteria);
    if (globali.keep.length || globali.avoid.length) {
      zones.push({ city: cities[0] ?? '', ...globali });
    }
  }

  const notes = parseNotes(criteria);
  // Le condizioni scritte dentro un elenco di quartieri non sono semplici etichette.
  // Il primo passaggio le rende visibili nelle note per la revisione, senza perderle.
  const zoneText = zoneSection(criteria);
  const complexZones = /\b(?:SOLO\s+se|solo\s+se|tranne|a\s+condizione)\b/.test(zoneText)
    ? 'NOTE ZONE ORIGINALI:\n' + zoneText.trim().split('\n').map((line) => `  ${line}`).join('\n') : '';
  return { searches, zones, musts: parseMusts(criteria), notes: [complexZones, notes].filter(Boolean).join('\n\n') };
}

// --- Scrittura -------------------------------------------------------------------------------

/**
 * Il testo che legge l'AI, generato dal profilo.
 *
 * Volutamente nello stesso formato di prima: maiuscole per le sezioni, elenchi con il trattino.
 * Non è estetica — è il formato su cui i criteri sono stati tarati per mesi, e cambiarlo
 * significherebbe rimettere in discussione i voti senza volerlo.
 */
export function renderCriteria(p: Profile): string {
  const out: string[] = [];
  const cities = Array.from(new Set(p.searches.map((s) => s.city))).map(cityLabel);
  if (cities.length) out.push(`CITTÀ: ${cities.join(' oppure ')}.`, '');

  const stanzeOf = (s: SearchRow): string =>
    s.minRooms && s.maxRooms
      ? s.minRooms === s.maxRooms
        ? ` (${s.minRooms} locali)`
        : ` (${s.minRooms}-${s.maxRooms} locali)`
      : s.minRooms
        ? ` (almeno ${s.minRooms} locali)`
        : '';
  const affitti = p.searches.filter((s) => s.contratto !== 'vendita');
  const acquisti = p.searches.filter((s) => s.contratto === 'vendita');
  if (acquisti.length) {
    out.push('ACQUISTO (prezzo massimo della casa, non al mese — meglio sotto):');
    for (const s of acquisti) out.push(`- ${s.label}: ≤ ${s.maxPrice}€${stanzeOf(s)}`);
    out.push('');
  }
  if (affitti.length) {
    // Col budget tutto compreso i tetti d'affitto delle ricerche non valgono più: li sostituisce lui.
    out.push(p.budget ? 'RICERCHE:' : 'BUDGET (affitto mensile — sono i tetti, meglio sotto):');
    for (const s of affitti) {
      const stanze =
        s.minRooms && s.maxRooms
          ? s.minRooms === s.maxRooms
            ? ` (${s.minRooms} locali)`
            : ` (${s.minRooms}-${s.maxRooms} locali)`
          : s.minRooms
            ? ` (almeno ${s.minRooms} locali)`
            : '';
      out.push(p.budget ? `- ${s.label}${stanze}` : `- ${s.label}: ≤ ${s.maxPrice}€${stanze}`);
    }
    out.push('');
  }

  if (p.budget) {
    const b = p.budget;
    out.push(
      `BUDGET TUTTO COMPRESO: ${b.totale}€ al mese = affitto + spese condominiali + utenze (luce, gas, internet: stima ${b.utenze}€).`,
      `- Affitto + spese entro ${b.totale - b.utenze}€: nel budget. Fino al ${b.tolleranza}% sopra: casa ancora valida, abbassa il voto di poco (qualche punto, in proporzione) e scrivilo nei contro.`,
      "- Questo budget è il «tetto»: vale più di quanto dicono note e irrinunciabili sul prezzo (oltre la tolleranza le case le scarta già l'app).",
      "- Spese condominiali non scritte: metti «spese da chiedere» nei contro, non inventarle.",
      '',
    );
  }

  if (p.commute) {
    const c = p.commute;
    const cambi = c.cambiMax === 0 ? 'senza cambi' : c.cambiMax === 1 ? 'con al massimo 1 cambio' : `con al massimo ${c.cambiMax} cambi`;
    out.push(
      `SPOSTAMENTI fino al riferimento: a piedi fino a ${c.aPiediMax} min, oppure coi mezzi fino a ${c.mezziMax} min ${cambi} (arrivo alle ${c.arrivo} di un giorno feriale).`,
      "- Usa i minuti A PIEDI e MEZZI calcolati dall'app quando ci sono; un solo mezzo diretto vale un po' più di un cambio.",
      '- Se una delle due soglie è rispettata la casa è VICINA: non mettere la distanza a piedi né un cambio ammesso nei contro e non abbassare il voto per la distanza.',
      '  Queste soglie valgono più di quanto dicono le note sulla distanza a piedi.',
    );
    // Dentro l'area disegnata qualche minuto in più si accetta (Diego, 10/12: «30 minuti totali, se
    // la casa è buona ci sta»): un contro leggero, non un voto stroncato.
    if (p.zones.some((z) => (z.area?.polygon.length ?? 0) >= 3)) {
      out.push(`- Casa dentro l'area disegnata (riga AREA «dentro»): fino a ${AREA_COMMUTE_GRACE_MIN} min oltre le soglie è un contro leggero (pochi punti) se la casa è buona; oltre, penalizza.`);
    }
    if (c.lineePreferite?.length) {
      out.push(`- LINEE PREFERITE: ${c.lineePreferite.join(', ')}. Se la riga MEZZI usa una di queste senza cambi è un pro (scrivilo); un viaggio con cambio vale meno di uno diretto.`);
    }
    if (c.escludiExtraurbani) out.push('- Le linee extraurbane non contano (passano di rado): l\'app non le usa per i minuti coi mezzi.');
    out.push('');
  }

  const req = p.requisiti;
  if (req && (req.arredato || req.escludiSeminterrato)) {
    out.push("REQUISITI (li applica l'app: scarta solo le case che scrivono il contrario; un dato mancante NON abbassa il voto sotto 20):");
    if (req.arredato) out.push('- Arredata: arredo parziale → contro, non scartare; arredo non scritto → «arredo da chiedere» nei contro.');
    if (req.escludiSeminterrato) out.push('- Niente seminterrato o interrato. Piano terra, rialzato, ultimo piano senza ascensore: giudicali insieme al resto della casa.');
    out.push('');
  }

  if (p.ingresso) {
    const [y, m, d] = p.ingresso.split('-');
    out.push(
      `INGRESSO: la casa serve dal ${d}/${m}/${y}. Disponibile da circa un mese prima fino a un mese dopo = pro.`,
      `- «Libero subito» o disponibile molto prima: contro («potrebbe non aspettare fino al ${d}/${m}»), ma non scartare.`,
      '- Disponibile oltre due mesi dopo: contro. Disponibilità non scritta: non dire niente.',
      '',
    );
  }

  if (p.tenant) out.push(...renderTenant(p.tenant), '');

  const riferimenti = p.zones.filter((z) => z.riferimento);
  if (riferimenti.length) {
    out.push('RIFERIMENTO (la distanza da qui conta):');
    for (const z of riferimenti) {
      const r = z.riferimento!;
      out.push(`- ${cityLabel(z.city)}: ${r.label} — ${r.address}`);
    }
    out.push('');
  }

  if (p.musts.length) {
    out.push('MUST-HAVE (irrinunciabili):');
    for (const m of p.musts) out.push(`- ${m}`);
    out.push('');
  }

  const conZone = p.zones.filter((z) => z.keep.length || z.avoid.length);
  if (conZone.length) {
    out.push(
      'ZONE — filtro forte ma non assoluto: la qualità della casa pesa. Se il quartiere NON è',
      "indicato, NON scartare per zona (valuta il resto e segnala l'incertezza).",
    );
    for (const z of conZone) {
      // Una riga per elenco, con SCARTA rientrata: è il formato del file storico, ed è anche
      // quello che il lettore qui sopra sa separare senza ambiguità.
      out.push(`- ${cityLabel(z.city)} — TIENI: ${z.keep.join(', ')}.`);
      if (z.avoid.length) out.push(`  SCARTA: ${z.avoid.join(', ')}.`);
    }
    out.push('');
  }

  if (p.notes.trim()) out.push(p.notes.trim(), '');
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

const OCCUPAZIONE_TESTO: Record<Occupation, string> = {
  lavoratore: 'lavoratore (NON studente)',
  studente: 'studente',
  altro: 'né studente né lavoratore dipendente',
};

/**
 * La sezione che l'AI usa per decidere se un vincolo dell'annuncio esclude chi cerca casa.
 * Elenca solo ciò che è stato dichiarato: un campo vuoto non deve diventare un'ipotesi.
 */
export function renderTenant(t: Tenant): string[] {
  const righe = ['CHI CERCA CASA (serve a giudicare i vincoli sull\'inquilino):', `- Occupazione: ${OCCUPAZIONE_TESTO[t.occupazione]}`];
  if (t.genere) righe.push(`- Genere: ${t.genere}`);
  if (t.animali != null) righe.push(`- Animali: ${t.animali ? 'sì' : 'no'}`);
  if (t.fumatore != null) righe.push(`- Fumatore: ${t.fumatore ? 'sì' : 'no'}`);
  return righe;
}

/**
 * Salva il profilo e rigenera i due file che il resto dell'app legge già.
 *
 * Tutto sotto `data/local/`, che è gitignorato ed escluso dal pacchetto: la ricerca di chi usa
 * l'app non finisce in un commit nemmeno per sbaglio. È esattamente la separazione che era
 * documentata da sempre e che i file di esempio avevano smesso di rispettare.
 */
export async function saveProfile(p: Profile): Promise<void> {
  // Il backup originale viene creato una sola volta: i save successivi non lo sovrascrivono.
  const original = localConfigPath('criteria.legacy.md');
  if (!existsSync(localConfigPath(PROFILE_FILE)) && !existsSync(original)) {
    const text = readText(configReadPath(CRITERIA_FILE));
    if (text) await writeFileAtomic(original, text);
  }
  await writeFileAtomic(localConfigPath(PROFILE_FILE), JSON.stringify(p, null, 2) + '\n');
  await writeFileAtomic(localConfigPath(SEARCHES_FILE), JSON.stringify(p.searches, null, 2) + '\n');
  await writeFileAtomic(localConfigPath(CRITERIA_FILE), renderCriteria(p));
  cache = p;
}

/** `true` quando l'utente ha detto cosa cerca: sotto questa soglia una scansione non ha senso. */
export function profileConfigured(): boolean {
  return loadProfile().searches.length > 0;
}
