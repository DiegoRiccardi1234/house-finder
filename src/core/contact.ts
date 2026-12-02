import type { ContactType, Listing } from './types.js';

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

/** L'annuncio è di un servizio che fa pagare l'accesso ai contatti (lo dice il testo stesso). */
export function isPaidService(l: Pick<Listing, 'title' | 'desc'>): boolean {
  return PAID_SERVICE.test(`${l.title ?? ''}\n${l.desc ?? ''}`);
}

/**
 * Il contatto vero: servizio a pagamento se il testo lo dice, poi quello dichiarato dal portale
 * (Subito sa se l'inserzionista è un'azienda), infine il parere dell'AI.
 */
export function contactOf(l: Listing, fromAi: ContactType | null | undefined): ContactType | null {
  if (isPaidService(l)) return 'servizio';
  if (l.advertiser) return l.advertiser.company ? 'agenzia' : 'privato';
  return fromAi ?? null;
}
