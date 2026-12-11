import type { Listing, AiScore, ListingFields, GeoPoint, ContactType } from './types.js';
import { dedupKey } from './state.js';
import { writeJsonAtomic, readJsonResilient } from './atomic.js';
import { acquireStoreLock } from './store-lock.js';
import type { WalkInfo } from './walk.js';
import type { MonthlyCost } from './budget.js';
import type { PurchaseInfo } from './purchase.js';
import type { TransitInfo } from './transit.js';

export type ListingStatus = 'new' | 'favorite' | 'dismissed' | 'contacted';

/** Record persistito per ogni annuncio: contenuto + voto AI + stato utente. */
export interface GalleryReview {
  at: string;
  sig: string;
  /** Quante foto e quante planimetrie ha visto l'AI. */
  photos: number;
  plans: number;
  /** Cosa ha visto, in poche righe: entra nel voto al posto della descrizione della sola copertina. */
  summary: string;
  /** Il voto prima di questa occhiata, per mostrare di quanto è cambiato. */
  scoreBefore?: number | null;
  /** Le planimetrie copiate in locale (`/thumbs/…`, sono anche in `photos`): la scheda le segna. */
  planimetrie?: string[];
}

export interface StoredListing {
  key: string; // dedupKey (source:id)
  listing: Listing;
  ai: AiScore | null;
  fields: ListingFields | null; // campi normalizzati estratti dall'AI (schema unico)
  visionSummary: string | null; // descrizione foto (stadio vision, Fase 2)
  photos: string[]; // url immagini
  channel: string; // 'email' | 'fb-group' | 'fb-marketplace' | 'subito' | ...
  firstSeen: string; // ISO
  lastSeen: string; // ISO
  status: ListingStatus;
  notified: boolean;
  /** Slug della città a cui appartiene l'annuncio (ricerca, gruppo FB o campo AI). */
  city?: string | null;
  /** Posizione, se nota. */
  geo?: GeoPoint | null;
  /** Percorso a piedi fino al riferimento della città (`core/walk.ts`), solo con via o civico. */
  walk?: WalkInfo | null;
  /**
   * Scarto deciso da una regola del profilo, non dall'utente. Finché c'è, le regole possono
   * rimettere l'annuncio fra i nuovi se il profilo cambia; una scelta manuale lo cancella.
   */
  auto?: AutoDecision | null;
  /** Casa buona con un vincolo sull'inquilino che ti esclude: vale la pena chiedere. */
  askOwner?: { reason: string } | null;
  /** Lo stesso post pubblicato altrove (altri gruppi FB): gli indirizzi dei doppioni. */
  alsoIn?: string[];
  /** Solo sui servizi a pagamento: la stessa casa pubblicata da altri, trovata nell'archivio. */
  sameHouse?: string[];
  /** Il portale dice che l'annuncio non c'è più (vedi `core/gone.ts`). Sparisce se ricompare. */
  goneAt?: string;
  /** Ultimo controllo con esito certo, per non riaprire la stessa pagina a ogni scansione. */
  goneCheckedAt?: string;
  /**
   * Chi pubblica, come lo sapeva il codice quando l'AI ha dato il voto (`null` = non si sapeva).
   * Se poi cambia (portale letto dopo, servizio riconosciuto), il voto va rifatto.
   */
  scoredContact?: ContactType | null;
  /**
   * I minuti a piedi che l'AI conosceva quando ha dato il voto (`null` = nessuno). Se poi arriva il
   * percorso vero, il voto va rifatto: senza, l'AI stimava da sola («1,5-2 km, 20-25 min» per 14 min).
   */
  scoredWalkMin?: number | null;
  /** Come `scoredWalkMin`, coi minuti coi mezzi (1.10.0): arrivati dopo il voto = voto da rifare. */
  scoredTransitMin?: number | null;
  /**
   * Quando l'utente (UI o agente) ha scelto lo stato a mano. Da lì le regole non toccano più
   * l'annuncio, nemmeno se lo stato scelto è «nuovo»: rimetterlo fra i nuovi è una scelta.
   */
  manualAt?: string;
  /** Perché l'hai scartata a mano (facoltativo, 1.12.0). Solo per te: l'AI di voto non lo legge. */
  manualReason?: string;
  /** Il conto al mese col budget tutto compreso (`core/budget.ts`), rifatto dalle regole. */
  cost?: MonthlyCost | null;
  /** Per le case in vendita: rata, costi d'acquisto, €/m² rispetto alla zona (`core/purchase.ts`), rifatti dalle regole. */
  purchase?: PurchaseInfo | null;
  /**
   * Affitti (1.16.0): €/m² della casa rispetto agli affitti vicini dell'archivio, come `purchase.perM2`
   * per la vendita. Solo un'informazione per la scheda: non entra nel voto. Rifatto da `applyRules`.
   */
  perM2?: { own: number; zona: number; confronti: number; diffPct: number } | null;
  /** Il primo prezzo visto, se poi è cambiato: per i ribassi (soprattutto di chi vende). */
  firstPrice?: number;
  /** Le foto del portale copiate tutte per la scheda (`copyGalleries`): firma di quelle copiate. */
  photosSig?: string;
  /** Fra `photos`, le copie locali delle planimetrie (la scheda le mostra intere, su bianco). */
  planimetrie?: string[];
  /** Coi mezzi fino al riferimento (`core/transit.ts`), solo con posizione precisa. */
  transit?: TransitInfo | null;
  /** La coppia (`transitKey`) per cui Transitous ha risposto «nessun percorso»: non si richiede. */
  transitNone?: string;
  /**
   * La seconda occhiata dell'AI alle foto (fino a `fotoExtra.max`) e alle planimetrie, data solo alle
   * case col voto alto (`core/gallery.ts`). `sig` = quali foto ha visto: se il portale le cambia, si rifà.
   */
  gallery?: GalleryReview | null;
  /** Cosa l'annuncio non dice e serve ai requisiti (`core/requirements.ts`): da chiedere. Rifatto dalle regole. */
  daChiedere?: string[];
  /** Km fuori dall'area disegnata, quando resta visibile perché vicina a piedi o coi mezzi. */
  outsideKm?: number;
  /** Appunti dell'utente: mai letti dall'AI di voto, mai toccati da regole e scansioni. */
  note?: { text: string; at: string } | null;
  /** Aggiunto a mano incollando il link: le regole non lo nascondono mai. */
  addedByUser?: boolean;
  /** Solo per gli aggiunti a mano: la regola che lo scarterebbe, come avviso. */
  warning?: string;
  /**
   * Il testo che l'AI legge è cambiato dopo il voto (pagina dell'annuncio letta dopo, testo della
   * copia doppione su un altro portale): il voto si rifà una volta, poi il segno sparisce. 1.10.4.
   */
  textChanged?: boolean;
  /**
   * I criteri che l'AI legge (`criteria.md`) sono cambiati dopo il voto: chi cerca, i requisiti, il
   * budget. Il voto si rifà una volta, poi il segno sparisce. 1.10.7.
   */
  criteriaChanged?: boolean;
}

export interface AutoDecision {
  rule: 'tipo' | 'locali' | 'stanza' | 'prezzo' | 'area' | 'inquilino' | 'doppione' | 'servizio' | 'citta' | 'voto' | 'rimosso' | 'info' | 'requisito';
  reason: string;
  at: string; // ISO
}

type Patch = Partial<Pick<StoredListing, 'ai' | 'fields' | 'visionSummary' | 'photos' | 'notified' | 'channel' | 'city' | 'geo' | 'scoredContact' | 'scoredWalkMin' | 'scoredTransitMin'>>;

const DEFAULT_PATH = 'state/listings.json';
/** Lunghezza massima degli appunti su un annuncio. */
export const NOTE_MAX = 2000;
/** Il motivo di uno scarto a mano: una frase. */
export const REASON_MAX = 300;

/**
 * L'annuncio rivisto da un'altra fonte con la stessa chiave (es. un alert email di un annuncio
 * già raccolto dal portale): i dati nuovi vincono, ma quelli che mancano non cancellano i vecchi.
 * Senza, una mail con titolo = testo del link e niente descrizione impoveriva il record.
 */
/** Il testo di prima era tagliato («…» in fondo) e quello di adesso lo continua. */
export function readWhole(before: string | null | undefined, after: string | null | undefined): boolean {
  if (!before || !after || !before.endsWith('…') || after.length <= before.length) return false;
  return after.startsWith(before.slice(0, -1));
}

function mergeListing(prev: Listing | undefined, next: Listing): Listing {
  if (!prev) return next;
  const keep = <T>(n: T | null | undefined, p: T | null | undefined): T | null | undefined =>
    n == null || n === '' ? p : n;
  // La riga «COSTI:» viene dalla scheda, che si apre una volta sola: l'elenco della scansione dopo
  // non ce l'ha, e le spese del budget non devono sparire.
  const costi = prev.desc?.split('\n').find((l) => l.startsWith('COSTI:'));
  if (costi && next.desc != null && !next.desc.includes('COSTI:')) next = { ...next, desc: `${next.desc}\n${costi}` };
  return {
    ...prev,
    ...next,
    title: next.title?.trim() ? next.title : prev.title,
    price: keep(next.price, prev.price) ?? null,
    rooms: keep(next.rooms, prev.rooms),
    sizeSqm: keep(next.sizeSqm, prev.sizeSqm),
    zone: keep(next.zone, prev.zone),
    thumb: keep(next.thumb, prev.thumb),
    desc: (next.desc?.length ?? 0) >= (prev.desc?.length ?? 0) ? next.desc : prev.desc,
    geo: keep(next.geo, prev.geo),
    // La card di Idealista non dice chi pubblica se non c'è il logo: lo sa la pagina letta prima.
    advertiser: keep(next.advertiser, prev.advertiser),
    // Foto, planimetrie e scheda di Immobiliare e Idealista vengono dalla pagina, letta una volta:
    // l'elenco della scansione dopo non le ha, e non devono sparire.
    ...keepList('photoUrls', next, prev),
    ...keepList('floorplanUrls', next, prev),
    ...(next.facts || prev.facts ? { facts: { ...prev.facts, ...next.facts } } : {}),
  };
}

function keepList(k: 'photoUrls' | 'floorplanUrls', next: Listing, prev: Listing): Partial<Listing> {
  const v = next[k]?.length ? next[k] : prev[k];
  return v?.length ? { [k]: v } : {};
}

/** Chiavi che inquinerebbero Object.prototype se usate come indice (input da URL /:key). */
function unsafeKey(k: string): boolean {
  return k === '__proto__' || k === 'constructor' || k === 'prototype';
}

/**
 * Persistenza degli annunci trovati (contenuto + voto + stato), su JSON.
 * Ingloba il ruolo dedup di SeenStore: `isNew` = non ancora in archivio.
 * La UI legge da qui (`all`) e aggiorna lo stato (`setStatus`).
 */
export class ListingStore {
  private items: Record<string, StoredListing>;
  private path: string;
  private releaseLock?: () => void;

  private constructor(items: Record<string, StoredListing>, path: string) {
    this.items = items;
    this.path = path;
  }

  static async load(path: string = process.env.LISTINGS_PATH ?? DEFAULT_PATH, options: { exclusive?: boolean } = {}): Promise<ListingStore> {
    // File assente → store vuoto; file corrotto → .bak o errore forte (mai wipe silenzioso).
    const release = options.exclusive ? acquireStoreLock(path) : undefined;
    try {
      const items = await readJsonResilient<Record<string, StoredListing>>(path, {});
      const store = new ListingStore(items, path);
      store.releaseLock = release;
      return store;
    } catch (e) { release?.(); throw e; }
  }

  /** Rilascia il possesso dopo lo spegnimento ordinato; il crash lascia il PID recuperabile. */
  close(): void { this.releaseLock?.(); this.releaseLock = undefined; }

  /** Confine di durabilità: il run può annullare anche lo stato RAM se il save fallisce. */
  checkpoint(): Record<string, StoredListing> { return structuredClone(this.items); }

  restoreCheckpoint(snapshot: Record<string, StoredListing>): void { this.items = structuredClone(snapshot); }

  isNew(l: Listing): boolean {
    return !(dedupKey(l) in this.items);
  }

  get size(): number {
    return Object.keys(this.items).length;
  }

  all(): StoredListing[] {
    return Object.values(this.items);
  }

  get(key: string): StoredListing | undefined {
    if (unsafeKey(key)) return undefined;
    return this.items[key];
  }

  /**
   * Crea o aggiorna il record. Preserva `firstSeen` e lo `status` scelto dall'utente;
   * aggiorna `lastSeen` e i campi passati in `patch`. Se non c'è thumb esplicito e
   * l'annuncio ne ha uno, lo usa come prima foto.
   */
  upsert(l: Listing, nowIso: string, patch: Patch = {}): StoredListing {
    const key = dedupKey(l);
    const prev = this.items[key];
    const rec: StoredListing = {
      key,
      listing: mergeListing(prev?.listing, l),
      ai: patch.ai ?? prev?.ai ?? null,
      fields: patch.fields ?? prev?.fields ?? null,
      visionSummary: patch.visionSummary ?? prev?.visionSummary ?? null,
      photos: patch.photos ?? prev?.photos ?? (l.thumb ? [l.thumb] : []),
      channel: patch.channel ?? prev?.channel ?? l.source,
      firstSeen: prev?.firstSeen ?? nowIso,
      lastSeen: nowIso,
      status: prev?.status ?? 'new',
      notified: patch.notified ?? prev?.notified ?? false,
    };
    // Campi facoltativi: elencati uno per uno, altrimenti la scansione successiva li perderebbe.
    const city = patch.city ?? prev?.city;
    if (city) rec.city = city;
    const geo = patch.geo ?? prev?.geo;
    if (geo) rec.geo = geo;
    if (prev?.auto) rec.auto = prev.auto;
    if (prev?.askOwner) rec.askOwner = prev.askOwner;
    if (prev?.alsoIn?.length) rec.alsoIn = prev.alsoIn;
    if (prev?.sameHouse?.length) rec.sameHouse = prev.sameHouse;
    if (prev?.manualAt) rec.manualAt = prev.manualAt;
    if (prev?.manualReason) rec.manualReason = prev.manualReason;
    if (prev?.note) rec.note = prev.note;
    if (prev?.addedByUser) rec.addedByUser = true;
    if (prev?.warning) rec.warning = prev.warning;
    if (prev?.outsideKm) rec.outsideKm = prev.outsideKm;
    if (prev?.cost) rec.cost = prev.cost;
    if (prev?.purchase) rec.purchase = prev.purchase;
    if (prev?.perM2) rec.perM2 = prev.perM2;
    const was = prev?.firstPrice ?? prev?.listing.price;
    if (was != null && rec.listing.price != null && was !== rec.listing.price) rec.firstPrice = was;
    // Prezzo sceso (1.16.0, idea presa da Flatsearch): il voto aveva letto il prezzo di prima e si rifà
    // una volta. Anche per quelle scartate dal voto (`revotable`): più economica può passare il minimo.
    // Il prezzo che sale no: la casa resta dov'è, il voto non migliora.
    const dropped = prev?.listing.price != null && rec.listing.price != null && rec.listing.price < prev.listing.price;
    if (dropped && prev?.ai && !patch.ai) {
      if (prev.status !== 'dismissed') rec.textChanged = true;
      else if (prev.auto?.rule === 'voto' && !prev.manualAt) rec.criteriaChanged = true;
    }
    if (prev?.transit) rec.transit = prev.transit;
    if (prev?.transitNone) rec.transitNone = prev.transitNone;
    if (prev?.gallery) rec.gallery = prev.gallery;
    if (prev?.photosSig) rec.photosSig = prev.photosSig;
    if (prev?.planimetrie?.length) rec.planimetrie = prev.planimetrie;
    // Un voto dato adesso ha letto il testo di adesso: il segno «testo cambiato» non serve più.
    if (prev?.textChanged && !patch.ai) rec.textChanged = true;
    // 1.13.2: un post salvato tagliato («…», Facebook fino alla 1.13.1 a 500 caratteri) e riletto
    // intero: il voto aveva letto metà testo, si rifà una volta. Solo questo caso, non ogni testo
    // diverso: un post FB cambia di poco a ogni lettura e si rivoterebbe a ogni scansione.
    if (!patch.ai && prev?.ai && prev.status !== 'dismissed' && readWhole(prev.listing.desc, rec.listing.desc)) rec.textChanged = true;
    if (prev?.criteriaChanged && !patch.ai) rec.criteriaChanged = true;
    if (patch.scoredContact !== undefined) rec.scoredContact = patch.scoredContact;
    else if (prev && 'scoredContact' in prev) rec.scoredContact = prev.scoredContact;
    // I minuti a piedi restano: senza, ogni scansione li ricalcolava (dalla cache, ma per niente).
    if (prev?.walk) rec.walk = prev.walk;
    if (patch.scoredWalkMin !== undefined) rec.scoredWalkMin = patch.scoredWalkMin;
    else if (prev && 'scoredWalkMin' in prev) rec.scoredWalkMin = prev.scoredWalkMin;
    if (patch.scoredTransitMin !== undefined) rec.scoredTransitMin = patch.scoredTransitMin;
    else if (prev && 'scoredTransitMin' in prev) rec.scoredTransitMin = prev.scoredTransitMin;
    this.items[key] = rec;
    return rec;
  }

  /**
   * Aggiorna lo stato utente (favorite/dismissed/contacted). Ritorna false se la key non esiste.
   * Una scelta manuale (UI o agente) cancella la decisione automatica: da lì in poi le regole
   * non la toccano più. `askOwner` resta: è un'informazione ("chiedi se affittano a te"), non uno stato.
   */
  setStatus(key: string, status: ListingStatus, nowIso: string = new Date().toISOString(), reason?: string | null): boolean {
    if (unsafeKey(key)) return false;
    const rec = this.items[key];
    if (!rec) return false;
    rec.status = status;
    rec.manualAt = nowIso;
    delete rec.auto;
    // Il motivo vale per lo scarto: rimessa fra le altre, la casa non ce l'ha più.
    const why = status === 'dismissed' ? reason?.trim().replace(/\s+/g, ' ').slice(0, REASON_MAX) : '';
    if (why) rec.manualReason = why;
    else delete rec.manualReason;
    return true;
  }

  /** Appunti dell'utente (vuoto = tolti). Ritorna false se la key non esiste. Non tocca lo stato. */
  setNote(key: string, text: string, nowIso: string = new Date().toISOString()): boolean {
    if (unsafeKey(key)) return false;
    const rec = this.items[key];
    if (!rec) return false;
    const t = text.trim().slice(0, NOTE_MAX);
    if (t) rec.note = { text: t, at: nowIso };
    else delete rec.note;
    return true;
  }

  /** Svuota l'archivio (per ri-valutare tutto da zero al prossimo run). */
  clear(): void {
    this.items = {};
  }

  /** Rimuove i record che NON passano il predicato. Ritorna quanti ne ha tolti. */
  prune(keep: (rec: StoredListing) => boolean): number {
    let removed = 0;
    for (const key of Object.keys(this.items)) {
      if (!keep(this.items[key])) {
        delete this.items[key];
        removed++;
      }
    }
    return removed;
  }

  /** Applica una trasformazione in-place a ogni record (es. azzerare prezzi brevi). */
  forEach(fn: (rec: StoredListing) => void): void {
    for (const rec of Object.values(this.items)) fn(rec);
  }

  // Serializza i save concorrenti (server + endpoint + run): niente interleaving di syscall.
  private saveChain: Promise<void> = Promise.resolve();
  private mutationChain: Promise<void> = Promise.resolve();
  private pendingMutations = 0;

  /** Comprende anche le operazioni accodate: una scansione non deve sorpassarle. */
  get isMutating(): boolean { return this.pendingMutations > 0; }

  /** Una mutazione API è confermata solo dopo save; gli errori ripristinano RAM prima della prossima. */
  async mutateAndSave<T>(mutate: () => T): Promise<T> {
    this.pendingMutations++;
    const run = this.mutationChain.then(async () => {
      const checkpoint = this.checkpoint();
      try {
        const result = mutate();
        await this.save();
        return result;
      } catch (e) {
        this.restoreCheckpoint(checkpoint);
        throw e;
      }
    });
    this.mutationChain = run.then(() => {}, () => {});
    try { return await run; }
    finally { this.pendingMutations--; }
  }

  async save(): Promise<void> {
    const run = this.saveChain.then(() => this.writeNow());
    this.saveChain = run.catch(() => {}); // la catena prosegue anche se un save fallisce
    return run;
  }

  private async writeNow(): Promise<void> {
    await writeJsonAtomic(this.path, this.items);
  }
}
