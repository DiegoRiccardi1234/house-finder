import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyRules, checkRules } from '../src/core/rules.js';
import type { StoredListing } from '../src/core/store.js';
import type { Listing, ListingFields } from '../src/core/types.js';
import { renderCriteria, type Profile } from '../src/config/profile.js';
import { cityPath } from '../src/config/cities.js';
import { looksLikeListing, isSaleOffer } from '../src/sources/fb-parse.js';
import { depthKey } from '../src/sources/paging.js';

const NOW = '2026-12-09T10:00:00.000Z';

const fields = (over: Partial<ListingFields> = {}): ListingFields => ({
  citta: 'Torino', zona: null, tipologia: 'bilocale', prezzo: null, spese: null, m2: 60, locali: 2, bagni: null,
  piano: null, ascensore: null, arredato: null, classe_energetica: 'D', riscaldamento: null, aria_condizionata: null,
  disponibile_da: null, tipo_contratto: null, vincoli_inquilino: [], contatto: 'privato', riassunto: null,
  anno_costruzione: 1970, rendita_catastale: 500, ...over,
});

let n = 0;
function rec(l: Partial<Listing> = {}, f: Partial<ListingFields> = {}, over: Partial<StoredListing> = {}): StoredListing {
  n++;
  return {
    key: `subito:${n}`,
    listing: { source: 'subito', id: String(n), url: `https://s/${n}`, title: 'Bilocale', price: 150000, contratto: 'vendita', ...l },
    ai: { score: 60, verdict: '', pros: [], cons: [], worthVisit: false },
    fields: fields(f),
    visionSummary: null, photos: [], channel: 'subito', firstSeen: NOW, lastSeen: NOW, status: 'new', notified: false,
    city: 'torino',
    ...over,
  };
}

const buy = (over: Partial<Profile> = {}): Profile => ({
  searches: [{ id: 'c', city: 'torino', label: 'Torino · bilocale da comprare', maxPrice: 200000, minRooms: 2, maxRooms: 2, contratto: 'vendita' }],
  zones: [], musts: [], notes: '',
  ...over,
});
const rent: Profile = { searches: [{ id: 'a', city: 'torino', label: 'Torino · bilocale', maxPrice: 700 }], zones: [], musts: [], notes: '' };

test('vendita: chi compra tiene le case in vendita, chi affitta le scarta, e viceversa', () => {
  assert.equal(checkRules(rec({}, { tipologia: 'appartamento in vendita' }), buy()), null);
  assert.match(checkRules(rec(), rent)!.reason, /in vendita: cerchi in affitto/);
  assert.match(checkRules(rec({ contratto: undefined, price: 600 }), buy())!.reason, /in affitto: cerchi casa da comprare/);
  assert.equal(checkRules(rec({}, { tipologia: 'casa vacanze' }), buy())?.rule, 'tipo');
});

test('vendita: il tetto è il prezzo della casa, il budget al mese non conta', () => {
  assert.equal(checkRules(rec({ price: 210000 }), buy())?.rule, 'prezzo');
  const withBudget = buy({ budget: { totale: 900, utenze: 100, tolleranza: 10 } });
  assert.equal(checkRules(rec({ price: 150000 }), withBudget), null);
});

test('vendita: aste, nuda proprietà e occupate scartate solo se il testo lo dice e il requisito c\'è', () => {
  const req = buy({ requisiti: { escludiAste: true, escludiNudaProprieta: true, escludiOccupato: true } });
  assert.match(checkRules(rec({}, { vendita_flags: ['asta'] }), req)!.reason, /asta/);
  assert.match(checkRules(rec({}, { vendita_flags: ['nuda proprietà'] }), req)!.reason, /nuda proprietà/);
  assert.match(checkRules(rec({}, { vendita_flags: ['occupato'] }), req)!.reason, /occupata/);
  assert.equal(checkRules(rec({}, { vendita_flags: ['asta'] }), buy()), null, 'senza requisito resta');
  assert.equal(checkRules(rec(), req), null, 'testo muto: resta');
  // L'arredo obbligatorio è dell'affitto: non scarta chi compra.
  assert.equal(checkRules(rec({}, { arredato: 'no' }), buy({ requisiti: { arredato: 'obbligatorio' } })), null);
});

test('vendita: conti sulla scheda e dati da chiedere', () => {
  const r = rec({}, { classe_energetica: null, anno_costruzione: null, rendita_catastale: null, spese: '80 €/mese' });
  applyRules([r], buy(), NOW);
  assert.ok(r.purchase);
  assert.equal(r.purchase!.prestito, 120000);
  assert.equal(r.purchase!.rata, 569);
  assert.equal(r.purchase!.condominio, 80);
  assert.equal(r.purchase!.alMese, 649);
  assert.equal(r.purchase!.costi.imposte, null);
  assert.deepEqual(r.daChiedere, ['classe energetica', 'anno di costruzione', 'rendita catastale']);
  assert.equal(r.cost, undefined, 'niente conto d\'affitto');
  const affitto = rec({ contratto: undefined, price: 600 });
  applyRules([affitto], rent, NOW);
  assert.equal(affitto.purchase, undefined);
});

test('vendita: €/m² rispetto alle vendite vicine e affitto equivalente', () => {
  const geo = { lat: 45.05, lng: 7.65, precision: 'address' as const, source: 'portal' as const };
  const near = (price: number, contratto?: 'vendita') => rec({ price, contratto }, { m2: 50 }, { geo });
  const vendite = Array.from({ length: 8 }, (_, i) => near(100000 + i * 10000, 'vendita'));
  const affitti = Array.from({ length: 8 }, () => near(500));
  const own = rec({ price: 120000 }, { m2: 50 }, { geo: { ...geo, lat: 45.051 } });
  const p = buy({ searches: [...buy().searches, ...rent.searches] });
  applyRules([own, ...vendite, ...affitti], p, NOW);
  assert.equal(own.purchase!.perM2?.confronti, 8);
  assert.equal(own.purchase!.perM2?.diffPct, -11);
  assert.deepEqual(own.purchase!.affittoZona, { mensile: 500, confronti: 8 });
});

test('affitto (1.16.0): €/m² rispetto agli affitti vicini, con un decimale, senza contare sé stessa', () => {
  const geo = { lat: 45.05, lng: 7.65, precision: 'address' as const, source: 'portal' as const };
  const affitti = Array.from({ length: 8 }, (_, i) => rec({ price: 500 + i * 10, contratto: undefined }, { m2: 50 }, { geo }));
  const own = rec({ price: 650, contratto: undefined }, { m2: 50 }, { geo: { ...geo, lat: 45.051 } });
  applyRules([own, ...affitti], rent, NOW);
  // Mediana di 10,0…11,4 €/m² = 10,7; la casa 13 €/m², +21%.
  assert.deepEqual(own.perM2, { own: 13, zona: 10.7, confronti: 8, diffPct: 21 });
  assert.equal(own.purchase, undefined);
  // Con sette confronti (sé stessa esclusa) non si dice niente.
  const few = rec({ price: 650, contratto: undefined }, { m2: 50 }, { geo });
  applyRules([few, ...affitti.slice(0, 7)], rent, NOW);
  assert.equal(few.perM2, undefined);
});

test('indirizzi di vendita dei portali, chiave di profondità separata', () => {
  assert.equal(cityPath('torino', 'subito', 'vendita'), 'annunci-piemonte/vendita/appartamenti/torino/torino/');
  assert.equal(cityPath('torino', 'immobiliare', 'vendita'), 'vendita-case/torino/');
  assert.equal(cityPath('torino', 'idealista', 'vendita'), 'vendita-case/torino-torino/');
  assert.equal(cityPath('torino', 'immobiliare'), 'affitto-case/torino/');
  const s = { id: 'c', maxPrice: 200000 };
  assert.notEqual(depthKey('subito', { ...s, contratto: 'vendita' }), depthKey('subito', s));
});

test('Facebook: «vendo appartamento» resta solo per chi compra, «vendo divano» mai', () => {
  const casa = 'Vendo appartamento bilocale in zona Crocetta, 60 mq, 150.000 euro trattabili';
  assert.equal(looksLikeListing(casa), false);
  assert.equal(looksLikeListing(casa, true), true);
  assert.equal(isSaleOffer(casa), true);
  assert.equal(looksLikeListing('Vendo divano e armadio per trasloco dal bilocale di via Roma', true), false);
  assert.equal(looksLikeListing('Affitto bilocale arredato zona Crocetta 600 euro al mese', true), true);
});

test('criteri per l\'AI: l\'acquisto ha il suo tetto, non «affitto mensile»', () => {
  const txt = renderCriteria(buy({ searches: [...buy().searches, ...rent.searches] }));
  assert.match(txt, /ACQUISTO \(prezzo massimo della casa/);
  assert.match(txt, /- Torino · bilocale da comprare: ≤ 200000€ \(2 locali\)/);
  assert.match(txt, /BUDGET \(affitto mensile[^\n]*\n- Torino · bilocale: ≤ 700€/);
});

test('vendita: un prezzo da affitto (390 €) non vale come prezzo della casa', () => {
  const r = rec({ price: 390 }, { prezzo: 390 });
  assert.equal(checkRules(r, buy()), null, 'resta: prezzo ignoto');
  applyRules([r], buy(), NOW);
  assert.equal(r.purchase, undefined);
});
