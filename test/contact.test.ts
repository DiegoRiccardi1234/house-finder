import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contactOf, isPaidService, sameHouseAs } from '../src/core/contact.js';
import type { StoredListing } from '../src/core/store.js';
import type { Listing } from '../src/core/types.js';

const listing = (over: Partial<Listing> = {}): Listing => ({ source: 'subito', id: '1', url: 'https://s/1', title: 'Bilocale', price: 450, ...over });

// Testi veri di Subito Torino, 02/12.
const INQUILINO_DIRETTO = "INQUILINO DIRETTO  non è un'agenzia immobiliare e non svolge attività di mediazione.\nE' un' inserzionista che offre un servizio informativo di accesso ad una banca dati di PRIVATI, non ci sono costi di mediazione ma un unica quota per usufruire del servizio.";
const FINALMENTE_CASA = "Finalmente casa non è un'agenzia immobiliare e non svolge attività di mediazione. E' un inserzionista che offre un servizio informativo di accesso ad una banca dati, contenente offerte di immobili di proprietari privati reperibili gratuitamente anche su altri portali. Non ci sono costi di mediazione, ma un'unica quota per usufruire del servizio";

test('servizio a pagamento: riconosciuto dai testi veri, non da un privato qualunque', () => {
  assert.equal(isPaidService(listing({ desc: INQUILINO_DIRETTO })), true);
  assert.equal(isPaidService(listing({ desc: FINALMENTE_CASA })), true);
  assert.equal(isPaidService(listing({ desc: 'Affitto il mio bilocale, no agenzie, contattatemi in privato.' })), false);
  assert.equal(isPaidService(listing({ desc: 'Agenzia Rossi propone bilocale, provvigione una mensilità.' })), false);
});

test('contatto: il testo e il portale battono l\'AI', () => {
  assert.equal(contactOf(listing({ desc: FINALMENTE_CASA, advertiser: { company: true, name: 'Finalmente Casa' } }), 'privato'), 'servizio');
  assert.equal(contactOf(listing({ advertiser: { company: true, name: 'TECNOCASA' } }), 'privato'), 'agenzia');
  assert.equal(contactOf(listing({ advertiser: { company: false, name: null } }), 'agenzia'), 'privato');
  assert.equal(contactOf(listing(), 'privato'), 'privato');
  assert.equal(contactOf(listing(), null), null);
});

const stored = (url: string, title: string, f: { locali?: number; m2?: number; prezzo?: number; contatto?: 'servizio' | 'privato'; indirizzo?: string }): StoredListing => ({
  key: url, listing: listing({ url, title, price: f.prezzo ?? null }), ai: null,
  fields: { citta: 'Torino', zona: null, tipologia: 'bilocale', prezzo: f.prezzo ?? null, spese: null, m2: f.m2 ?? null, locali: f.locali ?? null, bagni: null,
    piano: null, ascensore: null, arredato: 'sì', classe_energetica: null, riscaldamento: null, aria_condizionata: null, disponibile_da: null,
    tipo_contratto: null, vincoli_inquilino: [], contatto: f.contatto ?? null, riassunto: null, indirizzo: f.indirizzo ?? null },
  visionSummary: null, photos: [], channel: 'subito', firstSeen: 'x', lastSeen: 'x', status: 'new', notified: false,
});

test('stessa casa del servizio: stessa via, locali e m² o prezzo compatibili', () => {
  const servizio = stored('s', 'VIA GORIZIA DECOROSO BILOCALE', { locali: 2, m2: 55, prezzo: 450, contatto: 'servizio' });
  const privato = stored('p', 'Bilocale arredato', { locali: 2, m2: 54, prezzo: 500, indirizzo: 'Via Gorizia, 12', contatto: 'privato' });
  const altraVia = stored('a', 'Bilocale via Tripoli', { locali: 2, m2: 55, prezzo: 450 });
  const altroPrezzo = stored('c', 'VIA GORIZIA bilocale', { locali: 2, m2: 55, prezzo: 800 });
  const trilocale = stored('t', 'VIA GORIZIA trilocale', { locali: 3, m2: 55, prezzo: 450 });
  const altroServizio = stored('s2', 'VIA GORIZIA ATTICO', { locali: 2, m2: 55, prezzo: 470, contatto: 'servizio' });
  assert.deepEqual(sameHouseAs(servizio, [servizio, privato, altraVia, altroPrezzo, trilocale, altroServizio]), ['p']);
  // Senza m² né prezzo da confrontare non si dice niente.
  const nudo = stored('n', 'via Gorizia', { locali: 2 });
  assert.deepEqual(sameHouseAs(stored('s3', 'VIA GORIZIA', { locali: 2, contatto: 'servizio' }), [nudo]), []);
});
