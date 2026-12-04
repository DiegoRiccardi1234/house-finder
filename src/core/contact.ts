import type { ContactType, Listing } from './types.js';
import type { StoredListing } from './store.js';
import { firstAddress, streetFromText } from './geocode.js';

/**
 * Chi pubblica l'annuncio, deciso in codice quando c'è un dato certo, prima del parere dell'AI.
 *
 * Visto il 02/12 su Subito Torino: 28 annunci su 30 erano di inserzionisti "company", e 22 di due
 * soli (INQUILINO DIRETTO, Finalmente Casa) che si dichiarano «non un'agenzia immobiliare» ma «un
 * servizio informativo di accesso ad una banca dati… un'unica quota per usufruire del servizio»,
 * con la scheda «No agenzie: Sì». L'AI li segnava «Privato» e li metteva in cima alla classifica.
 */

/** Le frasi con cui questi servizi si presentano: chiedono una quota per darti i contatti. */
const PAID_SERVICE = new RegExp(
  [
    'servizio informativo',
    "un'?\\s*unica quota per (?:usufruire|accedere)",
    'quota (?:di|per l\\W?) ?(?:iscrizione|accesso) al servizio',
    'non svolge (?:alcuna )?attivit[àa] di (?:intermediazione|mediazione)',
    'banca dati (?:di|contenente) (?:privati|offerte|immobili)',
  ].join('|'),
  'i',
);

type PaidCheckable = Pick<Listing, 'title' | 'desc'> & Partial<Pick<Listing, 'advertiser'>>;

const normName = (s: string): string =>
  s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** Il nome dell'inserzionista, solo se il portale dice che è un'azienda. */
function companyName(l: PaidCheckable): string | null {
  const n = l.advertiser?.company && l.advertiser.name ? normName(l.advertiser.name) : '';
  return n || null;
}

/** Il testo dell'annuncio dice che è un servizio che fa pagare l'accesso ai contatti. */
function saysPaidService(l: PaidCheckable): boolean {
  return PAID_SERVICE.test(`${l.title ?? ''}\n${l.desc ?? ''}`);
}

/**
 * Gli inserzionisti (aziende) che almeno in un annuncio si dichiarano servizio a pagamento. Visto
 * il 04/12: un annuncio di INQUILINO DIRETTO senza le solite frasi era in cima alla classifica,
 * mentre altri 32 dello stesso inserzionista erano già riconosciuti. Nessun nome scritto qui: lo
 * dice l'archivio, quindi vale per ogni città.
 */
export function paidServiceNames(listings: Iterable<PaidCheckable>): Set<string> {
  const out = new Set<string>();
  for (const l of listings) {
    const n = companyName(l);
    if (n && saysPaidService(l)) out.add(n);
  }
  return out;
}

/**
 * L'annuncio è di un servizio che fa pagare l'accesso ai contatti: lo dice il testo stesso, oppure
 * lo pubblica un'azienda che in un altro annuncio si è dichiarata tale (`known`, da `paidServiceNames`).
 */
export function isPaidService(l: PaidCheckable, known?: ReadonlySet<string>): boolean {
  if (saysPaidService(l)) return true;
  const n = known?.size ? companyName(l) : null;
  return n != null && known!.has(n);
}

/**
 * Il contatto vero: servizio a pagamento se il testo (o l'inserzionista) lo dice, poi quello
 * dichiarato dal portale (Subito sa se l'inserzionista è un'azienda), infine il parere dell'AI.
 */
export function contactOf(l: Listing, fromAi: ContactType | null | undefined, known?: ReadonlySet<string>): ContactType | null {
  if (isPaidService(l, known)) return 'servizio';
  if (l.advertiser) return l.advertiser.company ? 'agenzia' : 'privato';
  return fromAi ?? null;
}

/** La via, senza civico né punteggiatura: «Via Gorizia, 12» e «VIA GORIZIA» sono la stessa. */
function streetKey(rec: StoredListing): string | null {
  const a = rec.fields?.indirizzo?.trim() || streetFromText(rec.listing.title);
  if (!a) return null;
  const k = firstAddress(a).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').replace(/\b\d+[a-z]?\b/g, ' ').replace(/\s+/g, ' ').trim();
  return k.split(' ').length >= 2 ? k : null;
}

const near = (a: number | null | undefined, b: number | null | undefined, tol: number): boolean | null =>
  a == null || b == null ? null : Math.abs(a - b) <= tol * Math.max(a, b);

/**
 * La stessa casa di un servizio a pagamento, pubblicata da qualcun altro nell'archivio: stessa via,
 * stessi locali, e almeno uno fra m² (±10%) e prezzo (±15%) che torna, senza che l'altro smentisca.
 * Questi servizi ripubblicano annunci di privati «reperibili gratuitamente anche su altri portali»:
 * se l'originale è già fra quelli raccolti, lo si mostra. Ritorna fino a 3 URL.
 */
export function sameHouseAs(service: StoredListing, others: StoredListing[], known?: ReadonlySet<string>): string[] {
  const street = streetKey(service);
  if (!street) return [];
  const rooms = service.fields?.locali ?? service.listing.rooms ?? null;
  const m2 = service.fields?.m2 ?? service.listing.sizeSqm ?? null;
  const price = service.fields?.prezzo ?? service.listing.price ?? null;
  const out: string[] = [];
  for (const o of others) {
    if (o === service || o.fields?.contatto === 'servizio' || isPaidService(o.listing, known) || streetKey(o) !== street) continue;
    const oRooms = o.fields?.locali ?? o.listing.rooms ?? null;
    if (rooms != null && oRooms != null && rooms !== oRooms) continue;
    const bySize = near(m2, o.fields?.m2 ?? o.listing.sizeSqm, 0.1);
    const byPrice = near(price, o.fields?.prezzo ?? o.listing.price, 0.15);
    if (bySize === false || byPrice === false || (bySize == null && byPrice == null)) continue;
    out.push(o.listing.url);
    if (out.length === 3) break;
  }
  return out;
}

/** Chi pubblica, solo se lo sa il codice (testo del servizio o dato del portale). Mai il parere dell'AI. */
export function knownContact(l: Listing): ContactType | null {
  return contactOf(l, null);
}

/**
 * La riga da mettere in testa alla descrizione per l'AI: un dato certo, così non lo indovina dal
 * testo (il 02/12 via Gorizia aveva 90 con «+ Privato, senza agenzia», ed era un servizio a pagamento).
 */
export function publisherNote(l: Listing): string | null {
  const c = knownContact(l);
  const name = l.advertiser?.name ? ` «${l.advertiser.name}»` : '';
  if (c === 'servizio') return `CHI PUBBLICA (dato certo): servizio a pagamento${name}, chiede una quota per dare i contatti del proprietario. Non è un privato.`;
  if (c === 'agenzia') return `CHI PUBBLICA (dato del portale): agenzia${name}.`;
  if (c === 'privato') return 'CHI PUBBLICA (dato del portale): privato.';
  return null;
}
