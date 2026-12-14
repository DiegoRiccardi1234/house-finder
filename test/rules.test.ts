import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyRules, areaNote, checkRules, fbAuthorOf, isRoomOffer } from '../src/core/rules.js';
import { ListingStore, type StoredListing } from '../src/core/store.js';
import type { ListingFields } from '../src/core/types.js';
import type { Profile } from '../src/config/profile.js';

const NOW = '2026-11-26T10:00:00.000Z';

const fields = (over: Partial<ListingFields> = {}): ListingFields => ({
  citta: 'Torino', zona: null, tipologia: 'bilocale', prezzo: null, spese: null, m2: null, locali: 2, bagni: null,
  piano: null, ascensore: null, arredato: 'sì', classe_energetica: null, riscaldamento: null, aria_condizionata: null,
  disponibile_da: null, tipo_contratto: null, vincoli_inquilino: [], contatto: null, riassunto: null, ...over,
});

function rec(over: Partial<StoredListing> = {}, f: Partial<ListingFields> = {}): StoredListing {
  return {
    key: `x:${Math.random()}`,
    listing: { source: 'fb-group', id: '1', url: 'https://fb/1', title: 'Bilocale', price: 600 },
    ai: { score: 50, verdict: '', pros: [], cons: [], worthVisit: false },
    fields: fields(f),
    visionSummary: null, photos: [], channel: 'facebook', firstSeen: NOW, lastSeen: NOW, status: 'new', notified: false,
    city: 'torino',
    ...over,
  };
}

// Un quadrato attorno al CSI (Corso Unione Sovietica 216).
const AREA: [number, number][] = [[45.02, 7.63], [45.06, 7.63], [45.06, 7.68], [45.02, 7.68]];

const profile = (over: Partial<Profile> = {}): Profile => ({
  searches: [
    { id: 'm', city: 'torino', label: 'Torino · monolocale', maxPrice: 700, minRooms: 1, maxRooms: 1, tipo: 'monolocale' },
    { id: 'b', city: 'torino', label: 'Torino · bilocale', maxPrice: 700, minRooms: 2, maxRooms: 2, tipo: 'bilocale' },
  ],
  zones: [{ city: 'torino', keep: [], avoid: [], area: { polygon: AREA } }],
  musts: [], notes: '',
  tenant: { occupazione: 'lavoratore' },
  ...over,
});

test('trilocale: scartato con motivo leggibile', () => {
  const v = checkRules(rec({}, { locali: 3, tipologia: 'trilocale' }), profile());
  assert.equal(v?.rule, 'locali');
  assert.match(v!.reason, /trilocale: cerchi monolocale o bilocale/);
});

test('locali ignoti: in dubbio non si scarta', () => {
  assert.equal(checkRules(rec({}, { locali: null, tipologia: null }), profile()), null);
});

test('stanza in casa condivisa: scartata se nessuna ricerca è di stanze', () => {
  assert.equal(checkRules(rec({}, { tipologia: 'stanza singola in appartamento condiviso', locali: null }), profile())?.rule, 'stanza');
  assert.equal(checkRules(rec({}, { tipologia: 'posto letto', locali: null }), profile())?.rule, 'stanza');
  // Un monolocale che si chiama "camera indipendente" non è una stanza in casa d'altri.
  assert.equal(isRoomOffer('camera indipendente/monolocale'), false);
  const conStanze = profile({ searches: [{ id: 's', city: 'torino', label: 'Torino · stanza', maxPrice: 650, tipo: 'stanza' }] });
  assert.equal(checkRules(rec({}, { tipologia: 'stanza singola', locali: null }), conStanze), null);
});

test('casa intera con spazi condivisi: non è una stanza', () => {
  assert.equal(isRoomOffer('bilocale con giardino condiviso'), false);
  assert.equal(isRoomOffer('trilocale ideale per condivisione'), false);
  assert.equal(isRoomOffer('appartamento condiviso, stanza singola'), true);
  assert.equal(isRoomOffer('camera in appartamento condiviso'), true);
});

test('isRoomOffer senza tipologia: il testo del post, solo con frasi forti (post veri del 02/12)', () => {
  const g = (t: string) => `[Affitti Torino Privati · torino] Mario Rossi · post ${t}`;
  // Stanze: prima passavano dall'AI.
  assert.equal(isRoomOffer(null, 'Libera subito, camera in via Susa 42 Torino', g('Libera subito, camera in via Susa 42 Torino, cerchiamo coinquilina')), true);
  assert.equal(isRoomOffer(null, 'MIRAFIORI SUD – TORINO | ULTIMA CAMERA GRANDE DISPONIBILE', g('Disponibile ultima camera grande in appartamento condiviso')), true);
  assert.equal(isRoomOffer(null, 'Ciao', g('Ciao posto letto in camera condivisa con lavoratore italiano')), true);
  assert.equal(isRoomOffer(null, 'Privato affitta', g('Privato affitta stanza doppia in appartamento condiviso')), true);
  // Frasi trovate il 03/12 fra le stanze che passavano ancora dall'AI.
  assert.equal(isRoomOffer(null, 'ZONA MILLEFONTI', g('ZONA MILLEFONTI, CAMERA CON BAGNO PRIVATO, CUCINA CONDIVISA, 3520261957')), true);
  assert.equal(isRoomOffer(null, 'Ciao', g('Ciao ho una camera doppia per 2 persone a Mirafiori nord santa Rita')), true);
  assert.equal(isRoomOffer(null, 'Propongo', g('Propongo in Zona San Paolo una stanza in un trilocale ristrutturato e completamente ARREDATO')), true);
  assert.equal(isRoomOffer(null, 'APPARTAMENTO RISTRUTTURATO CON CAMERE PRIVATE', g('APPARTAMENTO RISTRUTTURATO CON CAMERE PRIVATE PER LAVORATORI FUORI SEDE')), true);
  assert.equal(isRoomOffer(null, 'CAMERE IN AFFITTO A TORINO – ARREDAMENTO NUOVO', g('Camere singole e doppie')), true);
  assert.equal(isRoomOffer(null, 'Annuncio appena pubblicato', 'Annuncio appena pubblicato 550 € 3 camere da letto 1 bagno Solo stanza Torino'), true);
  assert.equal(isRoomOffer(null, 'Ciao', g('Si libera DAL 15 DICEMBRE una camera spaziosa in appartamento condiviso')), true);
  assert.equal(isRoomOffer(null, 'Monolocale 1 bagno Solo stanza', '375 € Monolocale 1 bagno Solo stanza Tolmezzo'), false);
  assert.equal(isRoomOffer(null, 'Camera da letto', 'Camera da letto armadio 2,80/3 metri'), false);
  // Case intere: restano all'AI.
  assert.equal(isRoomOffer(null, 'Appartamento con due camere a Torino – 1.000 €/mese', '[Torino affitti · torino] Coinquilino - Stanze e case in affitto · post Appartamento con due camere a Torino'), false);
  assert.equal(isRoomOffer(null, 'AFFITTASI BILOCALE – TORINO, ZONA SAN PAOLO', g('Bilocale arredato: camera matrimoniale, cucina, bagno')), false);
  assert.equal(isRoomOffer(null, 'Affittasi in zona Nizza', g('Affittasi appartamento con camera doppia e soggiorno')), false);
  assert.equal(isRoomOffer(null, 'Bilocale con giardino', g('Bilocale con giardino condiviso, libera da gennaio')), false);
  // Chi cerca una casa da condividere accetta le offerte in condivisione.
  const condivisa = profile({ searches: [{ id: 'c', city: 'torino', label: 'Torino · da condividere', maxPrice: 1200, minRooms: 3, tipo: 'condivisa' }] });
  assert.equal(checkRules(rec({}, { tipologia: 'posto letto in casa condivisa', locali: null }), condivisa), null);
});

test('posizione solo di quartiere: scartata solo se molto lontana dall\'area', () => {
  // Appena fuori dal bordo (~0,4 km a nord): impreciso, si tiene.
  const vicino = rec({ geo: { lat: 45.0635, lng: 7.65, precision: 'zone', source: 'geocode' } });
  assert.equal(checkRules(vicino, profile()), null);
  // Molto fuori (~4 km a est): scartato, col motivo e la distanza.
  const lontano = rec({ geo: { lat: 45.04, lng: 7.73, precision: 'zone', source: 'geocode' } });
  const v = checkRules(lontano, profile());
  assert.equal(v?.rule, 'area');
  assert.match(v!.reason, /quartiere a \d+,\d km dall'area disegnata/);
  // Dentro: nessun problema.
  assert.equal(checkRules(rec({ geo: { lat: 45.04, lng: 7.65, precision: 'zone', source: 'portal' } }), profile()), null);
});

test('riattivato a mano: le regole non lo scartano più', async () => {
  const store = await ListingStore.load(join(tmpdir(), `hf-rules-manual-${Date.now()}.json`));
  const l = { source: 'fb-group', id: 'tri', url: 'https://fb/tri', title: 'Trilocale', price: 650 };
  store.upsert(l, NOW, { fields: fields({ locali: 3, tipologia: 'trilocale' }) });
  const key = store.all()[0]!.key;
  applyRules(store.all(), profile(), NOW);
  assert.equal(store.get(key)!.status, 'dismissed');
  // L'utente lo rimette fra i nuovi: è una scelta, non un dato da correggere.
  store.setStatus(key, 'new', NOW);
  applyRules(store.all(), profile(), NOW);
  assert.equal(store.get(key)!.status, 'new');
  // E la scelta sopravvive alla scansione dopo.
  store.upsert(l, NOW);
  applyRules(store.all(), profile(), NOW);
  assert.equal(store.get(key)!.status, 'new');
  assert.ok(store.get(key)!.manualAt);
});

test('vendita o casa vacanza: non è un affitto', () => {
  assert.equal(checkRules(rec({}, { tipologia: 'appartamento in vendita' }), profile())?.rule, 'tipo');
  assert.equal(checkRules(rec({}, { tipologia: 'casa vacanza' }), profile())?.rule, 'tipo');
});

test('contratto breve o turistico: scartato anche se la tipologia è una casa (archivio di C, 04/12)', () => {
  for (const c of ['breve periodo', 'breve periodo (13-30 dicembre)', 'affitto turistico', 'affitto breve', 'vendita', 'soggiorno breve, massimo 15 giorni', 'breve termine', 'soggiorni brevi', 'brevi soggiorni']) {
    const v = checkRules(rec({}, { tipologia: 'monolocale', locali: 1, tipo_contratto: c }), profile());
    assert.equal(v?.rule, 'tipo', c);
    assert.match(v!.reason, /non è un affitto per viverci/);
  }
  // Affitti veri, anche brevi ma da viverci: restano.
  for (const c of ['transitorio', '4+4', 'transitorio fino al 31/08/2027', 'breve, minimo 90 giorni', '18 mesi', null]) {
    assert.equal(checkRules(rec({}, { tipologia: 'monolocale', locali: 1, tipo_contratto: c }), profile()), null, String(c));
  }
});

test('servizio a pagamento riconosciuto dal nome: un annuncio senza le solite frasi (corso Trapani, 04/12)', () => {
  const by = (id: string, name: string, company: boolean, desc: string) => rec({
    key: `subito:${id}`,
    listing: { source: 'subito', id, url: `https://subito/${id}`, title: 'Monolocale', price: 500, desc, advertiser: { company, name } },
  }, { locali: 1, tipologia: 'monolocale' });
  const dichiarato = by('1', 'INQUILINO DIRETTO', true, "Non siamo un'agenzia: servizio informativo con un'unica quota per usufruire del servizio.");
  const muto = by('2', 'Inquilino  Diretto', true, 'AMPIO MONOLOCALE ARREDATO, euro 320 minime spese');
  const agenzia = by('3', 'Gabetti Santa Rita', true, 'Bilocale arredato, contratto 4+4');
  const omonimo = by('4', 'Inquilino Diretto', false, 'Affitto il mio monolocale');
  applyRules([dichiarato, muto, agenzia, omonimo], profile(), NOW);
  assert.equal(dichiarato.auto?.rule, 'servizio');
  assert.equal(muto.auto?.rule, 'servizio');
  assert.match(muto.auto!.reason, /chi lo pubblica, in altri annunci/);
  assert.match(dichiarato.auto!.reason, /l'annuncio stesso dice/);
  assert.equal(muto.fields?.contatto, 'servizio');
  assert.equal(agenzia.status, 'new');
  assert.equal(omonimo.status, 'new'); // privato per il portale: il nome da solo non basta
  // Da solo, senza l'archivio che l'ha visto dichiararsi, l'annuncio muto non si riconosce.
  assert.equal(checkRules(by('5', 'INQUILINO DIRETTO', true, 'Monolocale arredato'), profile()), null);
});

test('stessa casa su due portali: ne resta una, l\'altra è un doppione col link (via Tunisi 131, 04/12)', () => {
  const on = (source: string, id: string, f: Partial<ListingFields>, over: Partial<StoredListing> = {}, score = 80) => rec({
    key: `${source}:${id}`,
    listing: { source, id, url: `https://www.${source}.it/${id}`, title: 'Bilocale', price: f.prezzo ?? 700 },
    ai: { score, verdict: '', pros: [], cons: [], worthVisit: false },
    ...over,
  }, { locali: 2, m2: 55, prezzo: 700, contatto: 'agenzia', ...f });
  const geo = { lat: 45.0351, lng: 7.65457, precision: 'street' as const, source: 'geocode' as const };

  // Via Tunisi: stessa via (una col civico, l'altra senza), stessi prezzo/locali/m². Resta il voto più alto.
  const subito = on('subito', '1', { indirizzo: 'via Tunisi' }, { geo }, 92);
  const idealista = on('idealista', '2', { indirizzo: 'Via Tunisi, 131' }, { geo }, 86);
  applyRules([subito, idealista], profile(), NOW);
  assert.equal(subito.status, 'new');
  assert.equal(idealista.auto?.rule, 'doppione');
  assert.match(idealista.auto!.reason, /è già in lista su Subito/);
  assert.deepEqual(subito.alsoIn, ['https://www.idealista.it/2']);

  // Via scritta diversa («Rismondo» / «Francesco Rismondo») ma stesso punto: è lei.
  const a = on('subito', '3', { indirizzo: 'via Rismondo', m2: 60, prezzo: 500 }, { geo });
  const b = on('idealista', '4', { indirizzo: 'Via Francesco Rismondo', m2: 60, prezzo: 500 }, { geo: { ...geo, lng: 7.6546 } });
  applyRules([a, b], profile(), NOW);
  assert.equal([a, b].filter((r) => r.status === 'new').length, 1);

  // Via Caboto (06/12, confermata da Diego): stessa via, m² 25 contro 20 → è lei.
  const cab1 = on('subito', '13', { indirizzo: 'via Caboto', locali: 1, m2: 25, contatto: 'privato' });
  const cab2 = on('immobiliare', '14', { indirizzo: 'via Caboto', locali: 1, m2: 20 });
  applyRules([cab1, cab2], profile(), NOW);
  assert.equal(cab1.status, 'new');
  assert.equal(cab2.auto?.rule, 'doppione');

  // Via De Canal (06/12 su C): un portale omette il nome, l'altro no; nessuna posizione. È lei.
  const dc1 = on('immobiliare', '15', { indirizzo: 'via Bernardo De Canal 31', prezzo: 500, m2: 55 }, {}, 83);
  const dc2 = on('idealista', '16', { indirizzo: 'via De Canal', prezzo: 500, m2: 55 }, {}, 88);
  applyRules([dc1, dc2], profile(), NOW);
  assert.deepEqual([dc1.auto?.rule, dc2.status], ['doppione', 'new']);

  // Via Osasco 32 (14/12 su C): la stessa agenzia ha due annunci identici su Idealista e due su
  // Casa.it. Diego (14/12): stessa agenzia + stesso annuncio sullo stesso portale = una scheda sola.
  const osa = (source: string, id: string, firstSeen: string, score: number) => on(source, id,
    { indirizzo: 'via Osasco 32', prezzo: 500, m2: 50 }, { firstSeen, listing: { source, id, url: `https://www.${source}.it/${id}`, title: 'Bilocale', price: 500, advertiser: { company: true, name: 'PATRIZIA MILANESI' } } }, score);
  const idOld = osa('idealista', '37657096', '2026-12-06T21:50:00Z', 52);
  const casaOld = osa('casa', '55343241', '2026-12-11T16:37:00Z', 60);
  const idNew = osa('idealista', '37803900', '2026-12-14T14:07:00Z', 72);
  const casaNew = osa('casa', '55442278', '2026-12-14T14:08:00Z', 70);
  applyRules([idOld, casaOld, idNew, casaNew], profile(), NOW);
  assert.deepEqual([idOld, casaOld, idNew, casaNew].map((r) => r.status), ['dismissed', 'dismissed', 'new', 'dismissed']);
  assert.match(casaNew.auto!.reason, /è già in lista su Idealista/);
  assert.match(idOld.auto!.reason, /l'agenzia ha ripubblicato la stessa casa: è già in lista su Idealista/);
  // Da solo sullo stesso portale vale lo stesso; con un civico diverso no.
  const r1 = osa('idealista', '1', '2026-12-06T21:50:00Z', 60), r2 = osa('idealista', '2', '2026-12-14T14:07:00Z', 70);
  applyRules([r1, r2], profile(), NOW);
  assert.deepEqual([r1.status, r2.status], ['dismissed', 'new']);
  const r3 = osa('idealista', '3', NOW, 60);
  r3.fields!.indirizzo = 'via Osasco 30';
  const r4 = osa('idealista', '4', NOW, 70);
  applyRules([r3, r4], profile(), NOW);
  assert.deepEqual([r3.status, r4.status], ['new', 'new']);

  // Via De Canal 31 (09/12): due agenzie diverse su Immobiliare restano due schede, anche se la
  // copia Idealista e Casa.it di una delle due somiglia a tutte e due.
  const dcan = (source: string, id: string, m2: number, agency: string, score: number) => on(source, id,
    { indirizzo: 'via Bernardo De Canal 31', prezzo: 500, m2 }, { listing: { source, id, url: `https://www.${source}.it/${id}`, title: 'Bilocale', price: 500, advertiser: { company: true, name: agency } } }, score);
  const attico = dcan('immobiliare', '133177996', 55, 'Attico Sistemi', 80);
  const polimm = dcan('immobiliare', '122170818', 50, 'Polimmobiliar Group', 80);
  const attId = dcan('idealista', '37024762', 55, 'Attico Sistemi', 75);
  const attCasa = dcan('casa', '54882953', 55, 'Attico Sistemi', 72);
  applyRules([polimm, attId, attico, attCasa], profile(), NOW);
  assert.deepEqual([attico.status, polimm.status, attId.status, attCasa.status], ['new', 'new', 'dismissed', 'dismissed']);

  // Case diverse: m² troppo lontani anche nella stessa via, senza m², civici diversi, o solo vicine.
  for (const [fa, fb] of [
    [{ indirizzo: 'via Caboto', locali: 1, m2: 30 }, { indirizzo: 'via Caboto', locali: 1, m2: 20 }],
    [{ indirizzo: 'via Tunisi', m2: null }, { indirizzo: 'via Tunisi', m2: 55 }],
    [{ indirizzo: 'via Tunisi 131' }, { indirizzo: 'via Tunisi 7' }],
    [{ indirizzo: 'via De Canal' }, { indirizzo: 'corso De Canal' }],
    [{ indirizzo: 'via Roma' }, { indirizzo: 'via Romagna' }],
  ] as Partial<ListingFields>[][]) {
    const x = on('subito', '5', fa!), y = on('immobiliare', '6', fb!);
    applyRules([x, y], profile(), NOW);
    assert.deepEqual([x.status, y.status], ['new', 'new'], JSON.stringify([fa, fb]));
  }

  // Lo stesso portale due volte non è un doppione fra portali (due alloggi uguali nello stesso stabile).
  const s1 = on('subito', '7', { indirizzo: 'via Tunisi' }), s2 = on('subito', '8', { indirizzo: 'via Tunisi' });
  applyRules([s1, s2], profile(), NOW);
  assert.deepEqual([s1.status, s2.status], ['new', 'new']);

  // Il privato vince sull'agenzia anche con voto più basso.
  const ag = on('immobiliare', '9', { indirizzo: 'via Tunisi' }, {}, 90);
  const pr = on('subito', '10', { indirizzo: 'via Tunisi', contatto: 'privato' }, {}, 70);
  applyRules([ag, pr], profile(), NOW);
  assert.equal(pr.status, 'new');
  assert.equal(ag.auto?.rule, 'doppione');

  // Scartata a mano su un portale: la copia sull'altro non ricompare fra i nuovi.
  const mine = on('subito', '11', { indirizzo: 'via Tunisi' }, { status: 'dismissed', manualAt: NOW });
  const other = on('idealista', '12', { indirizzo: 'via Tunisi' });
  applyRules([mine, other], profile(), NOW);
  assert.equal(mine.status, 'dismissed');
  assert.equal(other.auto?.rule, 'doppione');
  assert.match(other.auto!.reason, /l'hai già scartata su Subito/);
  assert.equal(mine.alsoIn, undefined);

  // La tenuta era scartata (voto basso) e torna visibile in questo giro: il motivo dice «in lista»
  // e il link compare (06/12: «l'hai già scartata su Immobiliare» con la copia visibile).
  const back = on('immobiliare', '15', { indirizzo: 'via Tunisi', contatto: 'privato' }, { status: 'dismissed', auto: { rule: 'voto', reason: 'x', at: NOW } }, 60);
  const copy = on('idealista', '16', { indirizzo: 'via Tunisi' }, {}, 35);
  applyRules([back, copy], profile(), NOW);
  assert.equal(back.status, 'new');
  assert.match(copy.auto!.reason, /è già in lista su Immobiliare/);
  assert.deepEqual(back.alsoIn, ['https://www.idealista.it/16']);

  // Scartata per com'è la casa (seminterrato): la copia mai votata sull'altro portale non torna in
  // lista al suo posto (09/12, Pagliani 19).
  const semi = on('idealista', '17', { indirizzo: 'via Pagliani 19', piano: 'seminterrato', arredato: 'sì' }, {}, 72);
  const unscored = on('immobiliare', '18', { indirizzo: 'via Pagliani 19' }, { ai: null, status: 'dismissed', auto: { rule: 'doppione', reason: 'x', at: NOW } });
  unscored.fields = { ...unscored.fields!, piano: null, arredato: null };
  applyRules([semi, unscored], { ...profile(), requisiti: { escludiSeminterrato: true } }, NOW);
  assert.equal(semi.auto?.rule, 'requisito');
  assert.equal(unscored.status, 'dismissed');
  assert.match(unscored.auto!.reason, /è già scartata su Idealista \(piano seminterrato/);
});

test('Facebook senza prezzo: scartato (06/12); con prezzo, o con una cifra che l\'AI deve ancora leggere, resta', () => {
  const fb = (price: number | null, f: Partial<ListingFields> | null, desc = 'ho un bilocale, scrivimi', source = 'fb-group') =>
    rec({ listing: { source, id: '1', url: 'u', title: 'Bilocale', price, desc }, fields: f ? fields(f) : null });
  assert.equal(checkRules(fb(null, { prezzo: null }), profile())?.rule, 'info');
  assert.equal(checkRules(fb(null, { prezzo: 600 }), profile()), null);
  assert.equal(checkRules(fb(600, { prezzo: null }), profile()), null);
  // Marketplace a 1 €: è un segnaposto, non l'affitto.
  assert.equal(checkRules(fb(1, { prezzo: null }, '', 'fb-marketplace'), profile())?.rule, 'info');
  assert.equal(checkRules(fb(1, { prezzo: 1 }, '', 'fb-marketplace'), profile())?.rule, 'info');
  // Prima dell'AI: senza cifre si scarta subito, con «650» si aspetta il voto. L'anno non conta.
  assert.equal(checkRules(fb(null, null, 'libero da gennaio 2027, scrivimi'), profile())?.rule, 'info');
  assert.equal(checkRules(fb(null, null, 'bilocale 650 tutto compreso'), profile()), null);
  // I portali non c'entrano.
  assert.equal(checkRules(fb(null, { prezzo: null }, '', 'subito'), profile()), null);
});

test('prezzo oltre il tetto: scartato; prezzo ignoto: tenuto', () => {
  const caro = rec({ listing: { source: 'x', id: '1', url: 'u', title: 't', price: 820 } });
  assert.match(checkRules(caro, profile())!.reason, /820 €: oltre il tetto di 700/);
  const ignoto = rec({ listing: { source: 'x', id: '1', url: 'u', title: 't', price: null } });
  assert.equal(checkRules(ignoto, profile()), null);
});

test('area: fuori solo se la posizione è precisa', () => {
  const fuori = rec({ geo: { lat: 45.07, lng: 7.68, precision: 'address', source: 'geocode' } });
  assert.equal(checkRules(fuori, profile())?.rule, 'area');
  const dentro = rec({ geo: { lat: 45.04, lng: 7.65, precision: 'street', source: 'geocode' } });
  assert.equal(checkRules(dentro, profile()), null);
  const approssimata = rec({ geo: { lat: 45.07, lng: 7.68, precision: 'zone', source: 'portal' } });
  assert.equal(checkRules(approssimata, profile()), null);
});

test('area: una via precisa entro 300 m dal bordo resta, oltre si scarta con la distanza', () => {
  // Bordo nord dell'area a 45.06: 45.062 è ~0,2 km fuori (via San Paolo 44 era a 60 m).
  const bordo = rec({ geo: { lat: 45.062, lng: 7.65, precision: 'address', source: 'geocode' } });
  assert.equal(checkRules(bordo, profile()), null);
  // 45.07 è ~1,1 km fuori.
  const v = checkRules(rec({ geo: { lat: 45.07, lng: 7.65, precision: 'address', source: 'geocode' } }), profile());
  assert.equal(v?.rule, 'area');
  assert.match(v!.reason, /a 1,1 km dal bordo/);
});

test('area: fuori di poco (300-500 m) resta col voto −10, una volta sola; ridisegnata l\'area il voto torna (10/12)', () => {
  const ai = (score: number) => ({ score, verdict: 'ok', pros: [], cons: [], worthVisit: false });
  // 45.064 è ~0,4 km a nord del bordo (45.06).
  const poco = rec({ ai: ai(80), geo: { lat: 45.064, lng: 7.65, precision: 'address', source: 'geocode' } });
  assert.equal(checkRules(poco, profile()), null);
  applyRules([poco], profile(), NOW);
  applyRules([poco], profile(), NOW);
  assert.equal(poco.status, 'new');
  assert.equal(poco.ai?.score, 70, 'il calo non si somma a ogni giro');
  assert.equal(poco.ai?.rawScore, 80);
  assert.match(poco.ai!.penalty!.reason, /fuori dall'area disegnata di 0,4 km/);
  // Col calo sotto il voto minimo: scartata, e il motivo dice il calo.
  const debole = rec({ ai: ai(45), geo: { lat: 45.064, lng: 7.65, precision: 'address', source: 'geocode' } });
  applyRules([debole], profile({ votoMinimo: 40 }), NOW);
  assert.equal(debole.auto?.rule, 'voto');
  assert.match(debole.auto!.reason, /voto 35 \(45 −10: fuori dall'area disegnata di 0,4 km\), sotto il tuo minimo di 40/);
  // Area allargata: dentro, il voto torna quello dell'AI.
  const larga = profile({ zones: [{ city: 'torino', keep: [], avoid: [], area: { polygon: [[45.02, 7.63], [45.07, 7.63], [45.07, 7.68], [45.02, 7.68]] } }] });
  applyRules([poco], larga, NOW);
  assert.equal(poco.ai?.score, 80);
  assert.equal(poco.ai?.rawScore, undefined);
  assert.equal(poco.ai?.penalty, undefined);
  // Entro 300 m: nessun calo.
  const bordo = rec({ ai: ai(80), geo: { lat: 45.062, lng: 7.65, precision: 'address', source: 'geocode' } });
  applyRules([bordo], profile(), NOW);
  assert.equal(bordo.ai?.score, 80);
});

test('esclusione esplicita («solo studenti») scartata con qualunque voto; vincolo ambiguo con voto alto «da chiedere» (09/12)', () => {
  const ai = (score: number) => ({ score, verdict: '', pros: [], cons: [], worthVisit: score >= 70 });
  const basso = rec({ ai: ai(40) }, { conflitto_inquilino: 'si', motivo_conflitto: 'solo studenti' });
  const alto = rec({ ai: ai(86) }, { conflitto_inquilino: 'si', motivo_conflitto: 'solo studenti' });
  const forseAlto = rec({ ai: ai(80) }, { conflitto_inquilino: 'forse', motivo_conflitto: 'preferibilmente studenti' });
  const forseBasso = rec({ ai: ai(40) }, { conflitto_inquilino: 'forse', motivo_conflitto: 'preferibilmente studenti' });
  const r = applyRules([basso, alto, forseAlto, forseBasso], profile(), NOW);
  assert.deepEqual(r, { dismissed: 2, restored: 0, ask: 1 });
  assert.deepEqual(basso.auto, { rule: 'inquilino', reason: 'solo studenti', at: NOW });
  assert.equal(alto.status, 'dismissed');
  assert.equal(alto.askOwner, undefined);
  assert.equal(forseAlto.status, 'new');
  assert.deepEqual(forseAlto.askOwner, { reason: 'preferibilmente studenti' });
  assert.equal(forseBasso.status, 'new');
  assert.equal(forseBasso.askOwner, undefined);
});

test('motivo del conflitto senza esito (archivio 1.9.0) vale come conflitto; «no» esplicito no', () => {
  const perso = rec({ ai: { score: 40, verdict: '', pros: [], cons: [], worthVisit: false } }, { conflitto_inquilino: null, motivo_conflitto: 'solo studenti' });
  const no = rec({}, { conflitto_inquilino: 'no', motivo_conflitto: null });
  applyRules([perso, no], profile(), NOW);
  assert.equal(perso.status, 'dismissed');
  assert.equal(perso.auto?.rule, 'inquilino');
  assert.equal(no.status, 'new');
});

test('senza «chi cerca casa» il conflitto inquilino non scarta niente', () => {
  const r = rec({}, { conflitto_inquilino: 'si' });
  applyRules([r], profile({ tenant: null }), NOW);
  assert.equal(r.status, 'new');
});

test('mai sopra l\'utente: preferiti e scarti manuali restano', () => {
  const preferito = rec({ status: 'favorite' }, { locali: 3 });
  const scartatoAMano = rec({ status: 'dismissed' }, { locali: 2 });
  applyRules([preferito, scartatoAMano], profile(), NOW);
  assert.equal(preferito.status, 'favorite');
  assert.equal(scartatoAMano.status, 'dismissed');
  assert.equal(scartatoAMano.auto, undefined);
});

test('profilo cambiato: lo scarto automatico torna fra i nuovi', () => {
  const tri = rec({}, { locali: 3 });
  applyRules([tri], profile(), NOW);
  assert.equal(tri.status, 'dismissed');
  const conTrilocali = profile({ searches: [...profile().searches, { id: 't', city: 'torino', label: 'Torino · trilocale', maxPrice: 900, minRooms: 3, maxRooms: 3 }] });
  const r = applyRules([tri], conTrilocali, NOW);
  assert.equal(r.restored, 1);
  assert.equal(tri.status, 'new');
  assert.equal(tri.auto, undefined);
});

test('store: i campi nuovi sopravvivono alla scansione successiva, setStatus toglie auto', async () => {
  const s = await ListingStore.load(join(tmpdir(), `rules-store-${process.pid}-${Date.now()}.json`));
  const l = { source: 'subito', id: '9', url: 'u', title: 'Bilocale', price: 600 };
  const r = s.upsert(l, NOW, { city: 'torino', geo: { lat: 45, lng: 7.6, precision: 'street', source: 'geocode' } });
  r.auto = { rule: 'area', reason: 'fuori', at: NOW };
  r.askOwner = { reason: 'solo studenti' };
  r.alsoIn = ['https://fb/2'];
  const again = s.upsert(l, '2026-11-27T10:00:00.000Z');
  assert.equal(again.city, 'torino');
  assert.equal(again.geo?.precision, 'street');
  assert.equal(again.auto?.rule, 'area');
  assert.deepEqual(again.alsoIn, ['https://fb/2']);
  assert.equal(s.setStatus(again.key, 'new'), true);
  assert.equal(s.get(again.key)?.auto, undefined);
  assert.deepEqual(s.get(again.key)?.askOwner, { reason: 'solo studenti' });
});

// --- Doppioni FB: lo stesso autore ripubblica la stessa casa con parole diverse ---

const post = (id: string, author: string, text: string, f: Partial<ListingFields>, over: Partial<StoredListing> = {}) =>
  rec({
    key: `fb-group:${id}`,
    listing: { source: 'fb-group', id, url: `https://fb/groups/g/posts/${id}/`, title: text, price: null,
      desc: `[Affitto da PRIVATO - TORINO · torino] ${author} · 2 g ${text}` },
    ...over,
  }, { zona: 'Crocetta', tipologia: 'bilocale', ...f });

test('fbAuthorOf: autore tra il prefisso del gruppo e il tempo, anche senza spazio dopo', () => {
  assert.equal(fbAuthorOf({ source: 'fb-group', desc: '[G · torino] Percy Franco · 1 gAffitto un bilocale' }), 'percy franco');
  assert.equal(fbAuthorOf({ source: 'fb-group', desc: '[G · torino] Salvo Emanuele · 34 min Posso proporre' }), 'salvo emanuele');
  assert.equal(fbAuthorOf({ source: 'fb-marketplace', desc: '450 € Alloggio in Crocetta' }), null);
  assert.equal(fbAuthorOf({ source: 'fb-group', desc: 'testo senza prefisso' }), null);
});

test('doppioni FB: stesso autore, stessa casa → resta il post col prezzo, gli altri scartati con link', () => {
  const a = post('1', 'Percy Franco', 'Appartamento zone la crocetta bilocale piano terra', {}, { ai: { score: 42, verdict: '', pros: [], cons: [], worthVisit: false } });
  const b = post('2', 'Percy Franco', 'Bilocale zone la crocetta piano terra prezzo 650', { prezzo: 650, zona: 'La Crocetta' });
  const c = post('3', 'Percy Franco', 'Buongiorno affitto a Torino la crocetta un bilocale', {});
  const r = applyRules([a, b, c], profile(), NOW);
  assert.equal(b.status, 'new', 'tenuto quello col prezzo');
  assert.equal(a.status, 'dismissed');
  assert.equal(a.auto?.rule, 'doppione');
  assert.equal(c.auto?.rule, 'doppione');
  assert.deepEqual(new Set(b.alsoIn), new Set([a.listing.url, c.listing.url]));
  assert.equal(r.dismissed, 2);
  // Seconda passata: stabile, niente rimbalzi nei conteggi.
  assert.deepEqual(applyRules([a, b, c], profile(), NOW), { dismissed: 0, restored: 0, ask: 0 });
  assert.equal(b.alsoIn?.length, 2);
});

test('doppioni FB: prezzi diversi, autori diversi o zona ignota → annunci distinti', () => {
  const a = post('1', 'Percy Franco', 'Bilocale crocetta 650', { prezzo: 650 });
  const b = post('2', 'Percy Franco', 'Bilocale crocetta 480', { prezzo: 480 });
  const c = post('3', 'Altra Persona', 'Bilocale crocetta', { prezzo: 650 });
  const d = post('4', 'Percy Franco', 'Bilocale', { zona: null, prezzo: 650 });
  applyRules([a, b, c, d], profile(), NOW);
  for (const x of [a, b, c, d]) assert.equal(x.status, 'new', x.key);
});

test('doppioni FB: mai sopra l\'utente, e il preferito resta il tenuto', () => {
  const fav = post('1', 'Percy Franco', 'Bilocale crocetta', {}, { status: 'favorite', manualAt: NOW });
  const dup = post('2', 'Percy Franco', 'Bilocale crocetta prezzo 650', { prezzo: 650 });
  const riattivato = post('3', 'Percy Franco', 'Bilocale la crocetta', {}, { manualAt: NOW });
  applyRules([fav, dup, riattivato], profile(), NOW);
  assert.equal(fav.status, 'favorite');
  assert.equal(dup.auto?.rule, 'doppione', 'si fonde nel preferito anche se ha più dettagli');
  assert.equal(riattivato.status, 'new', 'scelta manuale: non si tocca');
});

test('doppioni FB: se il tenuto viene scartato da un\'altra regola, il doppione torna fra i nuovi', () => {
  const a = post('1', 'Percy Franco', 'Bilocale crocetta 650', { prezzo: 650 });
  const b = post('2', 'Percy Franco', 'Bilocale crocetta', { prezzo: 650 });
  applyRules([a, b], profile(), NOW);
  assert.equal(b.auto?.rule, 'doppione');
  a.status = 'dismissed';
  a.manualAt = NOW;
  const r = applyRules([a, b], profile(), NOW);
  assert.equal(b.status, 'new');
  assert.equal(r.restored, 1);
});

test('posizione dal quartiere quando manca l\'indirizzo: approssimata, mai la città intera', async () => {
  const { locateListings } = await import('../src/core/pipeline.js');
  const conVia = rec({}, { indirizzo: 'Via Ivrea 39', zona: 'Barriera di Milano' });
  const soloZona = rec({}, { zona: 'Crocetta' });
  const soloCitta = rec({ listing: { source: 'subito', id: '2', url: 'https://s/2', title: 'BILOCALE ARREDATO', price: 450, zone: 'Torino' } });
  const asked: string[] = [];
  const geocode = async (address: string) => {
    asked.push(address);
    return { lat: 45.06, lng: 7.66, precision: 'street' as const, source: 'geocode' as const };
  };
  const store = { all: () => [conVia, soloZona, soloCitta] } as unknown as ListingStore;
  const found = await locateListings(store, profile(), () => {}, 'test', geocode);
  assert.equal(found, 2);
  assert.deepEqual(asked.sort(), ['Crocetta', 'Via Ivrea 39']);
  assert.equal(conVia.geo?.precision, 'street');
  assert.equal(soloZona.geo?.precision, 'zone');
  assert.equal(soloCitta.geo, undefined);
});

test('via che la mappa non conosce: si ripiega sul quartiere, come posizione approssimata', async () => {
  const { locateListings } = await import('../src/core/pipeline.js');
  // 03/12: «Via Rosario di Santa Fè, 27» non è in OpenStreetMap; l'annuncio restava senza posizione.
  const r = rec({}, { indirizzo: 'Via Rosario di Santa Fè, 27', zona: 'Filadelfia' });
  const asked: string[] = [];
  const geocode = async (address: string) => {
    asked.push(address);
    return address === 'Filadelfia' ? { lat: 45.04, lng: 7.66, precision: 'street' as const, source: 'geocode' as const } : null;
  };
  const store = { all: () => [r] } as unknown as ListingStore;
  assert.equal(await locateListings(store, profile(), () => {}, 'test', geocode), 1);
  assert.deepEqual(asked, ['Via Rosario di Santa Fè, 27', 'Filadelfia']);
  assert.equal(r.geo?.precision, 'zone');
});

test('servizio a pagamento: scartato col motivo, contatto corretto anche sui preferiti', () => {
  const desc = "Finalmente casa non è un'agenzia immobiliare e non svolge attività di mediazione. Un'unica quota per usufruire del servizio";
  const nuovo = rec({ listing: { source: 'subito', id: '9', url: 'https://s/9', title: 'VIA GORIZIA BILOCALE', price: 450, desc } }, { contatto: 'privato' });
  const preferito = rec({ status: 'favorite', manualAt: NOW, listing: { source: 'subito', id: '8', url: 'https://s/8', title: 'VIA GORIZIA ATTICO', price: 470, desc } }, { contatto: 'privato' });
  const r = applyRules([nuovo, preferito], profile(), NOW);
  assert.equal(nuovo.status, 'dismissed');
  assert.equal(nuovo.auto?.rule, 'servizio');
  assert.match(nuovo.auto!.reason, /quota/);
  assert.equal(preferito.status, 'favorite');
  assert.equal(preferito.fields?.contatto, 'servizio');
  assert.equal(nuovo.fields?.contatto, 'servizio');
  assert.equal(r.dismissed, 1);
});

test('altra città: scartato col nome, Torino scritto in altri modi resta', () => {
  const trieste = checkRules(rec({}, { citta: 'Trieste' }), profile());
  assert.equal(trieste?.rule, 'citta');
  assert.equal(trieste?.reason, 'a Trieste, non a Torino');
  assert.equal(checkRules(rec({}, { citta: 'Bibione' }), profile())?.rule, 'citta');
  for (const citta of ['Torino', 'torino (TO)', 'Torino centro', 'Provincia di Torino', null]) {
    assert.equal(checkRules(rec({}, { citta }), profile()), null, String(citta));
  }
});

test('voto sotto 10: scartato col giudizio dell\'AI, 10 e oltre restano', () => {
  const commento = rec({ ai: { score: 0, verdict: 'Non è un annuncio: solo una richiesta di contatto.', pros: [], cons: [], worthVisit: false } }, { tipologia: null });
  const v = checkRules(commento, profile());
  assert.equal(v?.rule, 'voto');
  assert.equal(v?.reason, 'voto 0: non è un annuncio: solo una richiesta di contatto');
  const dieci = rec({ ai: { score: 10, verdict: 'Mediocre', pros: [], cons: [], worthVisit: false } });
  assert.equal(checkRules(dieci, profile()), null);
  // Un preferito con voto basso non si tocca: è una scelta.
  const scelto = rec({ status: 'favorite', manualAt: NOW, ai: { score: 3, verdict: 'x', pros: [], cons: [], worthVisit: false } });
  applyRules([scelto], profile(), NOW);
  assert.equal(scelto.status, 'favorite');
});

test('fbAuthorOf: post principale («Nome · post»)', () => {
  assert.equal(fbAuthorOf({ source: 'fb-group', desc: '[G · torino] Vadim Smirnov · post TORINO, camera in affitto' }), 'vadim smirnov');
});

test('tolto dal portale: scartato col motivo, un preferito resta preferito', () => {
  const v = checkRules(rec({ goneAt: '2026-12-02T20:00:00.000Z' }), profile());
  assert.equal(v?.rule, 'rimosso');
  assert.match(v!.reason, /tolto dal portale \(controllato il 02\/12\)/);
  const fav = rec({ status: 'favorite', manualAt: NOW, goneAt: '2026-12-02T20:00:00.000Z' });
  applyRules([fav], profile(), NOW);
  assert.equal(fav.status, 'favorite');
});

test('post Facebook più vecchio di 30 giorni: scartato come non più disponibile; senza data o recente resta (09/12)', () => {
  const old = rec({ listing: { source: 'fb-group', id: 'o', url: 'https://fb/o', title: 'Bilocale', price: 600, postedAt: '2026-10-20T10:00:00.000Z' } });
  const fresh = rec({ listing: { source: 'fb-group', id: 'f', url: 'https://fb/f', title: 'Bilocale', price: 600, postedAt: '2026-11-20T10:00:00.000Z' } });
  const undated = rec();
  const portal = rec({ listing: { source: 'subito', id: 's', url: 'https://s/s', title: 'Bilocale', price: 600, postedAt: '2026-09-01T10:00:00.000Z' } });
  const contacted = rec({ status: 'contacted', manualAt: NOW, listing: { source: 'fb-group', id: 'c', url: 'https://fb/c', title: 'Bilocale', price: 600, postedAt: '2026-10-01T10:00:00.000Z' } });
  applyRules([old, fresh, undated, portal, contacted], profile(), NOW);
  assert.equal(old.auto?.rule, 'rimosso');
  assert.match(old.auto!.reason, /post Facebook del 20\/10, più vecchio di 30 giorni/);
  assert.deepEqual([fresh.status, undated.status, portal.status, contacted.status], ['new', 'new', 'new', 'contacted']);
});

test('doppione fra portali: la casa tenuta rifà il voto col testo della copia, una volta (09/12)', () => {
  const geo = { lat: 45.0561, lng: 7.661, precision: 'street' as const, source: 'geocode' as const };
  const on = (source: string, id: string, score: number, detailRead?: boolean) => rec({
    key: `${source}:${id}`, geo,
    listing: { source, id, url: `https://www.${source}.it/${id}`, title: 'Bilocale', price: 600, ...(detailRead ? { detailRead } : {}) },
    ai: { score, verdict: '', pros: [], cons: [], worthVisit: true },
  }, { locali: 2, m2: 44, prezzo: 600, contatto: 'agenzia', indirizzo: 'via Giuseppe Piazzi 16' });
  const imm = on('immobiliare', '1', 78);
  const ide = on('idealista', '2', 58, true);
  applyRules([imm, ide], profile(), NOW);
  assert.equal(ide.auto?.rule, 'doppione');
  assert.equal(imm.textChanged, true, 'copia già letta per intero: voto da rifare');
  delete imm.textChanged;
  applyRules([imm, ide], profile(), NOW);
  assert.equal(imm.textChanged, undefined, 'la copia era già nota: niente secondo rivoto');
  // Copia non ancora letta: il segno lo mette la lettura della pagina, non la regola.
  const imm2 = on('immobiliare', '3', 78);
  const ide2 = on('idealista', '4', 58);
  applyRules([imm2, ide2], profile(), NOW);
  assert.equal(imm2.textChanged, undefined);
});

test('votoMinimo: sotto la soglia del profilo scartato col motivo; senza, vale 10 come prima', async () => {
  const { checkRules } = await import('../src/core/rules.js');
  const p = { searches: [{ id: 'b', city: 'torino', label: 'Torino · bilocale', maxPrice: 700 }], zones: [], musts: [], notes: '' };
  const rec = (score: number) => ({
    key: 'k', listing: { source: 'subito', id: '1', url: 'u', title: 'Bilocale', price: 600 },
    ai: { score, verdict: 'Zona lontana.', pros: [], cons: [], worthVisit: false }, fields: null, visionSummary: null, photos: [],
    channel: 'subito', firstSeen: '', lastSeen: '', status: 'new' as const, notified: false, city: 'torino',
  });
  assert.equal(checkRules(rec(35), p), null, 'default 10: resta');
  assert.equal(checkRules(rec(5), p)?.rule, 'voto');
  const v = checkRules(rec(35), { ...p, votoMinimo: 40 });
  assert.equal(v?.rule, 'voto');
  assert.equal(v?.reason, 'voto 35, sotto il tuo minimo di 40: zona lontana');
  assert.equal(checkRules(rec(40), { ...p, votoMinimo: 40 }), null);
});

test('requisiti: arredato obbligatorio e niente seminterrati; dato mancante resta con «da chiedere»', async () => {
  const { checkRules, applyRules } = await import('../src/core/rules.js');
  const { isBasement } = await import('../src/core/requirements.js');
  const p = {
    searches: [{ id: 'b', city: 'torino', label: 'Torino · bilocale', maxPrice: 700 }], zones: [], musts: [], notes: '',
    requisiti: { arredato: 'obbligatorio' as const, escludiSeminterrato: true },
  };
  const rec = (fields: Record<string, unknown> | null, id = '1') => ({
    key: `subito:${id}`, listing: { source: 'subito', id, url: `u${id}`, title: 'Bilocale', price: 600 },
    ai: { score: 70, verdict: 'ok', pros: [], cons: [], worthVisit: true }, fields: fields as never, visionSummary: null, photos: [],
    channel: 'subito', firstSeen: '', lastSeen: '', status: 'new' as const, notified: false, city: 'torino',
  });
  assert.equal(checkRules(rec({ arredato: 'no' }), p)?.rule, 'requisito');
  assert.equal(checkRules(rec({ arredato: 'parziale' }), p), null);
  assert.equal(checkRules(rec({ arredato: null }), p), null, 'nel dubbio non si scarta');
  assert.equal(checkRules(rec({ arredato: 'sì', piano: 'seminterrato' }), p)?.reason, 'piano seminterrato: niente seminterrati');
  assert.equal(checkRules(rec({ arredato: 'sì', piano: 'rialzato' }), p), null);
  assert.equal(checkRules(rec({ arredato: 'sì', piano: 'terra' }), p), null, 'il piano terra lo giudica l\'AI');
  assert.equal(checkRules(rec({ arredato: 'no' }), { ...p, requisiti: undefined }), null, 'senza requisiti: come prima');
  for (const s of ['seminterrato', 'Interrato', 'piano -1', 'S1']) assert.equal(isBasement(s), true, s);
  for (const s of ['terra', 'rialzato', '1', '3° piano', 'ultimo', null]) assert.equal(isBasement(s), false, String(s));
  const list = [rec({ arredato: null }, 'a'), rec({ arredato: 'sì' }, 'b')];
  applyRules(list as never, p, '2026-12-09T10:00:00Z');
  assert.deepEqual((list[0] as { daChiedere?: string[] }).daChiedere, ['arredamento']);
  assert.equal((list[1] as { daChiedere?: string[] }).daChiedere, undefined);
});

test('areaNote: dentro, fuori di poco col calo, fuori lontano; niente con quartiere o senza area (10/12)', () => {
  const at = (lat: number, precision: 'address' | 'zone' = 'address') => rec({ geo: { lat, lng: 7.65, precision, source: 'geocode' } });
  assert.match(areaNote(at(45.04), profile())!, /^AREA: dentro l'area disegnata/);
  assert.match(areaNote(at(45.062), profile())!, /^AREA: dentro/, 'entro 300 m vale dentro');
  assert.match(areaNote(at(45.064), profile())!, /fuori dall'area disegnata di 0,4 km: il calo di 10 lo applica già l'app/);
  assert.equal(areaNote(at(45.07), profile()), "AREA: fuori dall'area disegnata di 1,1 km");
  assert.equal(areaNote(at(45.04, 'zone'), profile()), null);
  assert.equal(areaNote(rec({}), profile()), null);
  assert.equal(areaNote(at(45.04), profile({ zones: [{ city: 'torino', keep: [], avoid: [] }] })), null);
});
