import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contactOf, isPaidService } from '../src/core/contact.js';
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
