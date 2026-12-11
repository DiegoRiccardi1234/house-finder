import type { BrowserContext } from 'playwright';
import type { PageOptions } from '../sources/paging.js';

/**
 * Lo slug di una città dell'elenco (`src/config/cities.ts`).
 *
 * Era un'unione di due letterali, `'torino' | 'bari'`, che raccontava una verità del motore ma
 * bloccava il tipo su due valori mentre l'elenco ne ha 107. La validazione vera è a runtime, dove
 * arriva il dato: `cityPath()` solleva su una città che i portali non sanno aprire.
 */
export type City = string;

/** Un profilo di ricerca: cosa cerco, dove, entro che prezzo. */
export interface SearchProfile {
  id: string; // 'torino-bilocale'
  city: City;
  label: string; // 'Torino · bilocale per me'
  maxPrice: number; // €/mese
  minRooms?: number; // locali minimi
  maxRooms?: number; // locali massimi
  /**
   * Variante «solo privati» della stessa ricerca (`Profile.cercaPrivati`): ogni portale la chiede a modo
   * suo (`sources/*.ts` `buildUrl`). Non si salva: la crea la scansione.
   */
  privati?: boolean;
  /** Affitto (assente) o acquisto: con `vendita` `maxPrice` è il prezzo della casa, non il canone. */
  contratto?: Contratto;
  /**
   * L'area da chiedere al portale, [lat, lng] (1.17.0): quella disegnata più il margine
   * (`core/search-area.ts`). Non si salva: la mette la scansione. Assente = tutta la città.
   */
  area?: [number, number][];
}

export type Contratto = 'affitto' | 'vendita';

/** Un annuncio normalizzato, comune a tutti i portali. */
export interface Listing {
  source: string; // 'immobiliare' | 'subito' | 'casa'
  id: string; // id univoco dal portale (ricavato dall'URL)
  url: string;
  title: string;
  price: number | null; // €/mese, null se non estraibile
  rooms?: number | null; // locali
  sizeSqm?: number | null; // m²
  zone?: string | null;
  thumb?: string | null; // url immagine anteprima
  desc?: string | null; // testo libero (es. post Facebook) — dato in pasto al giudizio AI
  /** Posizione dichiarata dal portale stesso, se c'è (Immobiliare sempre, Subito a volte). */
  geo?: GeoPoint | null;
  /** Chi pubblica, dichiarato dal portale (Subito, Immobiliare, Idealista): più affidabile del parere dell'AI. */
  advertiser?: { company: boolean; name: string | null } | null;
  /** Quando è stato pubblicato, se la fonte lo dice (post FB: tooltip dell'orario). ISO. */
  postedAt?: string | null;
  /**
   * La pagina dell'annuncio è stata letta (testo completo, contratto, etichette, spese): non si
   * riapre. Dalla 1.10.4: prima Immobiliare dava all'AI solo il riassunto dell'elenco (~110 caratteri).
   */
  detailRead?: boolean;
  /**
   * Le foto della casa in grande, copertina compresa, come le dà il portale (Subito nell'elenco,
   * Immobiliare e Idealista nella pagina dell'annuncio). Servono alla seconda occhiata dell'AI
   * (`ai/vision.ts` `reviewGallery`) sulle case col voto alto. Assente = il portale non le ha date.
   */
  photoUrls?: string[];
  /** Le planimetrie, quando il portale le tiene separate dalle foto (Immobiliare, Idealista). */
  floorplanUrls?: string[];
  /** La pagina è stata letta anche per foto e planimetrie (1.12.0): le case lette prima si riaprono una volta. */
  mediaRead?: boolean;
  /**
   * Dati della scheda del portale, solo quelli scritti: una casella vuota non vuol dire «no».
   * Servono ai requisiti prima del voto (`core/requirements.ts`): una casa che si dichiara
   * «non arredata» non costa una chiamata all'AI.
   */
  facts?: ListingFacts;
  /** In vendita (trovato da una ricerca di acquisto). Assente = affitto, come prima della 1.13.0. */
  contratto?: 'vendita';
  /**
   * Il telefono di chi pubblica, quando il portale lo scrive (Bakeca, Wikicasa, Casa.it; 1.16.0).
   * Solo per la scheda (tasto «Copia»): non va all'AI.
   */
  phone?: string | null;
}

export interface ListingFacts {
  arredato?: 'sì' | 'parziale' | 'no';
  /** Il piano come lo scrive il portale («2», «Seminterrato», «4°, con ascensore»). */
  piano?: string;
}

/**
 * Un portale via scraping (OPZIONALE). Ogni adapter fa UNA cosa: da un profilo
 * produce annunci. Si testa e si aggiorna in isolamento.
 */
export interface Source {
  name: string;
  /** URL di ricerca già filtrato e ordinato per "più recenti". */
  buildUrl(p: SearchProfile): string;
  /** Apre le pagine di risultati (una sola senza `opts.maxPages`), vedi `sources/paging.ts`. */
  fetch(p: SearchProfile, ctx: BrowserContext, opts?: PageOptions): Promise<Listing[]>;
  /**
   * Come chiede «solo privati» (`SearchProfile.privati`): `filtro` = il portale li filtra davvero;
   * `ordine` (default) = li mette in testa, ci si ferma alla prima agenzia; `no` = non sa farlo
   * (Wikicasa, solo agenzie): la ricerca gemella non si fa.
   */
  privati?: 'filtro' | 'ordine' | 'no';
  /**
   * Sa cercare solo in un'area (`SearchProfile.area`, 1.17.0): Immobiliare e Idealista e Casa.it col
   * disegno, Wikicasa coi suoi quartieri. Subito e Bakeca no: verificato l'11/12, da loro molti
   * annunci non hanno posizione né quartiere, e un filtro di zona perderebbe proprio i privati.
   */
  area?: boolean;
}

/**
 * Sorgente via EMAIL (path principale): nessun browser, nessun anti-bot.
 * Legge le mail delle "ricerche salvate" dei portali e ne estrae gli annunci.
 */
export interface EmailSource {
  name: string; // 'immobiliare' | 'idealista' | ...
  /** Riconosce se una mail arriva da questo portale (dal mittente). */
  matchesSender(from: string): boolean;
  /** Estrae gli annunci dal corpo della mail. */
  parse(html: string, text: string): Listing[];
  /** Recupera solo redirect di card-annuncio; un risultato parziale NON autorizza Seen. */
  resolve?(html: string, text: string, resolver: EmailLinkResolver): Promise<EmailResolution>;
}

export interface EmailLinkResolver {
  resolve(href: string, source: string): Promise<string | null>;
}

export interface EmailResolution {
  listings: Listing[];
  complete: boolean;
  unresolved: number;
}

/** Giudizio AI su un annuncio rispetto ai criteri dell'utente. */
export interface AiScore {
  score: number; // 0-100
  verdict: string; // una riga
  pros: string[];
  cons: string[];
  worthVisit: boolean;
  /** Il voto dato dall'AI, quando `score` è stato abbassato da una regola (`penalty`). */
  rawScore?: number;
  /** Il calo applicato dalle regole (oggi: casa fuori dall'area di poco). Rifatto a ogni giro. */
  penalty?: { points: number; reason: string };
}

export type Furnished = 'sì' | 'parziale' | 'no';
/** `servizio` = inserzionista che fa pagare una quota per i contatti (vedi `core/contact.ts`). */
export type ContactType = 'privato' | 'agenzia' | 'servizio';

/**
 * Campi normalizzati estratti dall'AI dalla descrizione: schema UNICO cross-portale.
 * Tutto nullable — l'AI valorizza solo ciò che è scritto, il resto resta null (niente invenzioni).
 */
export interface ListingFields {
  citta: string | null;
  zona: string | null;
  tipologia: string | null; // bilocale, trilocale, stanza, monolocale…
  prezzo: number | null;
  spese: string | null; // condominio/riscaldamento (testo o numero)
  m2: number | null;
  locali: number | null;
  bagni: number | null;
  piano: string | null;
  ascensore: boolean | null;
  arredato: Furnished | null;
  classe_energetica: string | null;
  riscaldamento: string | null;
  aria_condizionata: boolean | null;
  disponibile_da: string | null;
  tipo_contratto: string | null; // transitorio, 4+4, studenti…
  vincoli_inquilino: string[]; // "no studenti", "solo referenziati", "no animali"…
  contatto: ContactType | null;
  riassunto: string | null;
  /** Via + civico o incrocio, SOLO se scritto nell'annuncio: serve a trovare la posizione. */
  indirizzo?: string | null;
  /**
   * Il vincolo sull'inquilino esclude chi cerca casa? Giudicato dall'AI contro «Chi cerca casa».
   * 'si' = escluso in modo esplicito ("solo studenti" e tu lavori); 'forse' = ambiguo; 'no' = nessun conflitto.
   */
  conflitto_inquilino?: TenantConflict | null;
  motivo_conflitto?: string | null;
  /** Solo per le case in vendita (1.13.0), se scritti: servono ai conti di chi compra. */
  rendita_catastale?: number | null;
  anno_costruzione?: number | null;
  /** "asta", "nuda proprietà", "occupato", "spese straordinarie", "non conforme", "da costruttore": scritti nel testo. */
  vendita_flags?: string[];
}

export type TenantConflict = 'no' | 'si' | 'forse';

/** Dove sta un annuncio, e quanto ne siamo sicuri. */
export interface GeoPoint {
  lat: number;
  lng: number;
  /** address = civico/edificio · street = via · zone = quartiere o posizione approssimata dal portale */
  precision: 'address' | 'street' | 'zone';
  /** Da dove arriva: il portale stesso o la ricerca dell'indirizzo. */
  source: 'portal' | 'geocode';
}
