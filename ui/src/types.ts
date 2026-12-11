// DTO scritti a mano che rispecchiano i tipi backend (src/core/store.ts, types.ts).
// Tenuti minimi: se il backend cambia forma, aggiornare qui.

export type ChannelId = 'email' | 'subito' | 'immobiliare' | 'idealista' | 'bakeca' | 'wikicasa' | 'casa' | 'facebook';
export type ListingStatus = 'new' | 'favorite' | 'dismissed' | 'contacted';

export interface Listing {
  source: string;
  id: string;
  url: string;
  title: string;
  price: number | null;
  rooms?: number | null;
  sizeSqm?: number | null;
  zone?: string | null;
  thumb?: string | null;
  desc?: string | null;
  /** Chi pubblica, dichiarato dal portale (Subito, Immobiliare, Idealista). */
  advertiser?: { company: boolean; name: string | null } | null;
  /** In vendita (trovata da una ricerca di acquisto). Assente = affitto. */
  contratto?: 'vendita';
  /** Quando è stato pubblicato, se la fonte lo dice (post dei gruppi Facebook). ISO. */
  postedAt?: string | null;
  /** Il telefono di chi pubblica, se il portale lo scrive (Bakeca, Wikicasa, Casa.it). */
  phone?: string | null;
}

export interface AiScore {
  score: number;
  verdict: string;
  pros: string[];
  cons: string[];
  worthVisit: boolean;
  /** Il voto dell'AI prima del calo delle regole (`penalty`). */
  rawScore?: number;
  /** Calo delle regole: oggi la casa fuori dall'area di poco. */
  penalty?: { points: number; reason: string };
}

export type Furnished = 'sì' | 'parziale' | 'no';
export type ContactType = 'privato' | 'agenzia' | 'servizio';

export interface ListingFields {
  citta: string | null;
  zona: string | null;
  tipologia: string | null;
  prezzo: number | null;
  spese: string | null;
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
  tipo_contratto: string | null;
  vincoli_inquilino: string[];
  contatto: ContactType | null;
  riassunto: string | null;
  indirizzo?: string | null;
  conflitto_inquilino?: 'no' | 'si' | 'forse' | null;
  motivo_conflitto?: string | null;
  rendita_catastale?: number | null;
  anno_costruzione?: number | null;
  vendita_flags?: string[];
}

/** I conti di una casa in vendita (`core/purchase.ts`). Stime. */
export interface PurchaseInfo {
  prestito: number;
  rata: number;
  costi: { imposte: number | null; impostaMutuo: number; notaio: number; agenzia: number; totale: number; note: string[] };
  contanti: number;
  alMese: number;
  condominio: number | null;
  perM2?: { own: number; zona: number; confronti: number; diffPct: number } | null;
  affittoZona?: { mensile: number; confronti: number } | null;
}

export interface GeoPoint {
  lat: number;
  lng: number;
  precision: 'address' | 'street' | 'zone';
  source: 'portal' | 'geocode';
}

export interface AutoDecision {
  rule: 'tipo' | 'locali' | 'stanza' | 'prezzo' | 'area' | 'inquilino' | 'doppione' | 'servizio' | 'citta' | 'voto' | 'rimosso' | 'info' | 'requisito';
  reason: string;
  at: string;
}

export interface StoredListing {
  key: string;
  listing: Listing;
  ai: AiScore | null;
  fields: ListingFields | null;
  visionSummary: string | null;
  /** La seconda occhiata dell'AI: più foto e la planimetria, solo sulle case col voto alto. */
  gallery?: { at: string; photos: number; plans: number; summary: string; scoreBefore?: number | null; planimetrie?: string[] } | null;
  photos: string[];
  channel: string;
  firstSeen: string;
  lastSeen: string;
  status: ListingStatus;
  notified: boolean;
  city?: string | null;
  geo?: GeoPoint | null;
  /** Scartato da una regola del profilo, non da te. */
  auto?: AutoDecision | null;
  /** Casa buona ma con un vincolo che ti esclude: chiedi se affittano anche a te. */
  askOwner?: { reason: string } | null;
  alsoIn?: string[];
  sameHouse?: string[];
  goneAt?: string;
  /** Calcolata dal server: distanza in linea d'aria dal punto di riferimento. */
  distanceKm?: number | null;
  /** Calcolati dal server: minuti a piedi fino al riferimento (percorso OSM o stima dalla linea d'aria). */
  walkMin?: number | null;
  walkEstimated?: boolean;
  /** Il conto al mese col budget tutto compreso. */
  cost?: MonthlyCost | null;
  purchase?: PurchaseInfo | null;
  /** Affitti: €/m² contro gli affitti vicini dell'archivio (solo informazione, non entra nel voto). */
  perM2?: { own: number; zona: number; confronti: number; diffPct: number } | null;
  /** Mai aperta sul portale: la scheda la segna «nuova» (calcolato dal server in lettura). */
  fresh?: boolean;
  /** Fra `photos`, le copie delle planimetrie. */
  planimetrie?: string[];
  /** Il primo prezzo visto, se poi è cambiato. */
  firstPrice?: number;
  /** Coi mezzi fino al riferimento (orari GTT, Transitous). */
  transit?: { min: number; transfers: number; lines: string[]; preferita?: boolean } | null;
  /** Cosa l'annuncio non dice e serve ai tuoi requisiti: da chiedere. */
  daChiedere?: string[];
  /** Perché l'hai scartata a mano (facoltativo). */
  manualReason?: string;
  /** Km fuori dall'area disegnata: resta perché vicina a piedi o coi mezzi. */
  outsideKm?: number;
  /** I tuoi appunti. */
  note?: { text: string; at: string } | null;
  /** Aggiunto da te incollando il link. */
  addedByUser?: boolean;
  /** Solo sugli aggiunti da te: la regola che lo scarterebbe. */
  warning?: string;
}

export interface MonthlyCost {
  affitto: number;
  spese: number | null;
  utenze: number;
  totale: number;
  sopra: number;
}

export interface ChannelMeta {
  id: ChannelId;
  label: string;
  available: boolean;
  reason: string;
}

export interface Meta {
  /** Serve a riconoscere che dopo un aggiornamento a rispondere è il server NUOVO. */
  version: string;
  /** Ha già detto cosa cerca? Il server lo dichiarava da subito e nessuno lo leggeva. */
  profileConfigured: boolean;
  aiConfigured: boolean;
  aiProvider: string;
  imapConfigured: boolean;
  fbSessionExists: boolean;
  browsersInstalled: boolean;
  channels: ChannelMeta[];
}

export interface Stats {
  total: number;
  byStatus: Record<ListingStatus, number>;
  byChannel: Record<string, number>;
  bySource: Record<string, number>;
  scored: number;
  withFields: number;
  withPhotos: number;
  avgScore: number | null;
  worthVisit: number;
  scoreBuckets: { '0-24': number; '25-49': number; '50-74': number; '75-100': number };
  withPrice: number;
  avgPrice: number | null;
  byCity: Record<string, number>;
  firstSeen: string | null;
  lastSeen: string | null;
}

export interface ChainStep {
  provider: string;
  model: string;
  uptime5m: number | null;
  penalty: number;
  state: 'healthy' | 'unknown' | 'penalized';
}

export interface AiHealth {
  configured: boolean;
  provider: string | null;
  model: string | null;
  probe: 'openrouter' | 'none';
  chain: ChainStep[];
  reason?: string;
}

export type KeyState = 'missing' | 'ok' | 'invalid';

export interface ProviderInfo {
  id: string;
  label: string;
  free: boolean;
  signup: string;
  hint: string;
  needsEndpoint: boolean;
  keyOptional: boolean;
  configured: boolean;
  keyState: KeyState;
  baseUrl: string;
  isPrimary: boolean;
  caps: { json: 'native' | 'prefill' | 'prompt'; vision: boolean; health: 'openrouter' | 'none' };
}

export interface ProvidersState {
  primary: string;
  providers: ProviderInfo[];
}

export interface ModelChoice {
  id: string;
  /** Fra i primi della catena: è il gruppo "Consigliati per questo compito". */
  recommended: boolean;
  free: boolean;
  /** `null` dove il provider non pubblica la salute (tutti tranne OpenRouter). */
  uptime5m: number | null;
  penalty: number;
}

export interface TaskModels {
  label: string;
  /** Il modello fissato a mano; `null` = automatico. */
  pinned: string | null;
  /** Chi sceglierebbe da solo. Arriva sempre, anche con un pin attivo. */
  auto: string | null;
  candidates: ModelChoice[];
}

export interface ModelsState {
  configured: boolean;
  provider: string | null;
  publishesHealth?: boolean;
  tasks: { reasoning?: TaskModels; vision?: TaskModels };
}

export interface CityOption {
  slug: string;
  label: string;
  region: string;
}

export interface SearchRow {
  id: string;
  city: string;
  label: string;
  maxPrice: number;
  minRooms?: number;
  maxRooms?: number;
  tipo?: SearchKind;
  /** Affitto (assente) o acquisto: con `vendita` `maxPrice` è il prezzo della casa. */
  contratto?: 'affitto' | 'vendita';
}

export type SearchKind = 'monolocale' | 'stanza' | 'bilocale' | 'trilocale' | 'quattro' | 'condivisa' | 'qualsiasi';

/** [lat, lng] */
export type LatLng = [number, number];

export interface Landmark {
  label: string;
  address: string;
  lat: number;
  lng: number;
}

export interface Tenant {
  occupazione: 'lavoratore' | 'studente' | 'altro';
  genere?: 'donna' | 'uomo' | null;
  animali?: boolean | null;
  fumatore?: boolean | null;
}

/** Cosa ha capito l'AI da una frase, prima che l'utente la confermi. */
export interface AssistResult {
  profile: Partial<Profile>;
  /** Quello che nella frase non c'era: si chiede, non si inventa. */
  missing: string[];
  city: string | null;
}

export interface ZoneSuggestion {
  city: string;
  zones: string[];
  source: 'incluso' | 'ai' | 'nessuna';
  detail?: string;
  /** Nessun elenco incluso, ma l'AI può proporli: si chiede col pulsante. */
  aiAvailable?: boolean;
}

export interface CityZones {
  city: string;
  keep: string[];
  avoid: string[];
  area?: { polygon: LatLng[] } | null;
  riferimento?: Landmark | null;
}

export interface Profile {
  searches: SearchRow[];
  zones: CityZones[];
  musts: string[];
  notes: string;
  tenant?: Tenant | null;
  askThreshold?: number;
  budget?: Budget | null;
  commute?: Commute | null;
  /** AAAA-MM-GG. */
  ingresso?: string | null;
  /** Sotto questo voto: scartata. Assente = 10. */
  votoMinimo?: number | null;
  /** Dalle case con voto da `soglia` in su l'AI guarda fino a `max` foto e la planimetria. Assente = 60 e 5. */
  fotoExtra?: { soglia: number; max: number } | null;
  /** Una ricerca in più per portale con i soli privati. */
  cercaPrivati?: boolean | null;
  mutuo?: Mutuo | null;
  requisiti?: Requisiti | null;
}

export interface Requisiti {
  arredato?: 'obbligatorio' | null;
  escludiSeminterrato?: boolean | null;
  escludiAste?: boolean | null;
  escludiNudaProprieta?: boolean | null;
  escludiOccupato?: boolean | null;
}

/** Il mutuo dei conti di chi compra (stime modificabili). */
export interface Mutuo {
  anticipoPct: number;
  tasso: number;
  anni: number;
  primaCasa: boolean;
}

/** Al mese tutto compreso: affitto + spese condominiali + utenze stimate. */
export interface Budget {
  totale: number;
  utenze: number;
  /** % su affitto + spese oltre cui si scarta; sotto, avviso «sopra budget». */
  tolleranza: number;
}

export interface Commute {
  aPiediMax: number;
  mezziMax: number;
  cambiMax: number;
  arrivo: string;
  lineePreferite?: string[];
  escludiExtraurbani?: boolean;
  fuoriArea?: 'piedi-o-mezzi' | 'piedi-o-preferite';
}

/** Un criterio da aggiungere al profilo, proposto dal motivo di uno scarto (`core/suggest.ts`). */
export type CriterionSuggestion =
  | { kind: 'requisito'; patch: Requisiti; label: string }
  | { kind: 'must'; text: string; label: string };

export interface ProfileState {
  profile: Profile;
  /** Il testo generato che legge l'AI: si mostra, non si modifica. */
  generated: string;
  configured: boolean;
  /** Righe incomplete non salvate: prima sparivano in silenzio. */
  skipped?: string[];
  /** Voci troppo lunghe non salvate (criteri oltre 500 caratteri, quartieri oltre 200). */
  tooLong?: string[];
  /** false = scansione in corso: le regole nuove le applica lei quando finisce. */
  rulesApplied?: boolean;
}

export interface MailConfig {
  host: string;
  port: number;
  user: string;
  folder: string;
  configured: boolean;
  /** La password arriva dal `.env` e non da qui: spiega perché il campo è vuoto ma funziona. */
  fromEnv: boolean;
  defaults: { host: string; port: number; folder: string };
}

export interface FbSession {
  exists: boolean;
  accountId: string | null;
  expiresAt: string | null;
  /** Brave installato con un profilo: si può prendere la sessione da lì. */
  braveAvailable?: boolean;
}

export type JobId = 'fb-login' | 'install-browsers';

export interface JobState {
  running: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  lines: string[];
  outcome: 'ok' | 'error' | null;
  message: string | null;
}

export interface UpdateInfo {
  current: string;
  latest: string | null;
  updateAvailable: boolean;
  releaseUrl: string | null;
  notes: string;
  /** `false` = GitHub non ha risposto. Diverso da "sei aggiornato": va detto. */
  checked: boolean;
  /** `false` fuori dal bundle: dai sorgenti si aggiorna con `git pull`. */
  frozen: boolean;
  detail: string | null;
}

export type UpdateStep = 'idle' | 'download' | 'verify' | 'replace' | 'restart' | 'done' | 'error';

export interface UpdateProgress {
  step: UpdateStep;
  pct: number;
  detail: string | null;
  ts: number | null;
  busy: boolean;
  lockStale: boolean;
}

export interface SaveKeyResult {
  ok: boolean;
  configured: boolean;
  keyState: KeyState;
  models?: string[];
  recommended?: string | null;
  error?: string;
}

export interface SearchProfile {
  id: string;
  city: 'torino' | 'bari';
  label: string;
  maxPrice: number;
  minRooms?: number;
  maxRooms?: number;
  contratto?: 'affitto' | 'vendita';
}

/** Quello che il server manda a fine scansione, e che la pagina buttava via. */
export interface RunSummary {
  runId: string;
  channels: string[];
  outcome?: 'succeeded' | 'partial' | 'failed';
  /** Fermata da chi la guardava: il letto è salvato, il resto lo fa la scansione dopo. */
  stopped?: boolean;
  results: Array<{ channel: string; collected: number; unique: number; fresh: number; errors: string[]; persisted?: boolean; outcome?: 'succeeded' | 'partial' | 'failed' }>;
}

/** Il riassunto in tre numeri, quelli che interessano a chi guarda. */
export interface RunEsito {
  nuovi: number;
  visti: number;
  canali: number;
  outcome: 'succeeded' | 'partial' | 'failed';
  errors: string[];
  stopped: boolean;
}

export type SseEvent =
  | { type: 'state'; status: RunStatus }
  | { type: 'log'; line: string }
  | { type: 'done'; summary: RunSummary }
  | { type: 'error'; message: string };

export interface RunStatus {
  running: boolean;
  runId: string | null;
  channels: string[];
  startedAt: string | null;
  /** Chiesto lo stop: sta finendo il pezzo in corso e salvando. Assente sui server vecchi. */
  stopping?: boolean;
  summary: RunSummary | null;
}

export interface ListingFilters {
  channel: string;
  /** '' tutti · 'active' da vedere (esclusi gli scartati) · 'ask' da chiedere · o uno stato preciso */
  status: string;
  city: string;
  minScore: number;
  sort: 'score' | 'recent' | 'price' | 'distance';
  q: string;
  arredato: string; // '' | 'sì' | 'no'
  soloPrivati: boolean;
  /** Solo le case mai aperte sul portale. */
  soloNuove: boolean;
  /** Solo le case già aperte sul portale: il contrario di `soloNuove`, mai tutti e due accesi. */
  soloViste: boolean;
  /** '' tutte · 'affitto' · 'vendita': si sceglie solo se le ricerche hanno tutti e due. */
  contratto: '' | 'affitto' | 'vendita';
  priceMin: string;
  priceMax: string;
  sqmMin: string;
  sqmMax: string;
  /** Locali scelti: 1, 2, 3, 4 (= 4 o più). */
  rooms: number[];
  bagni: string; // '' | '1' | '2'
  piano: string[]; // 'terra' | 'intermedio' | 'ultimo'
  ascensore: boolean;
  aria: boolean;
  autonomo: boolean;
  days: string; // '' | '1' | '3' | '7' | '14'
  /** Minuti a piedi al massimo dal riferimento. */
  maxWalk: string;
  inArea: boolean;
  /** Con distanza o area: tieni anche chi non ha una posizione nota. */
  withoutGeo: boolean;
}
