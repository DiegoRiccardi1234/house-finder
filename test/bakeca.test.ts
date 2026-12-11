import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bakecaFromDetail, bakecaId, bakecaUrl, parseBakecaPage, applyBakecaDetail, type BakecaDetailRaw, type BakecaListPage } from '../src/sources/bakeca.js';
import { decodeEntities, furnishedWord } from '../src/sources/ld.js';

// Dati veri dell'11/12 (ricerca «solo privati» di Torino e due schede), telefoni sostituiti.
const fx = JSON.parse(readFileSync(new URL('./fixtures/bakeca-2026-12-11.json', import.meta.url), 'utf8')) as {
  list: BakecaListPage;
  det: Record<string, BakecaDetailRaw>;
};
const UNIONE = 'https://torino.bakeca.it/dettaglio/offro-casa/bilocale-arredato-in-affitto-transitorio-a-studenti-o-trasfertisti-corso-unione-767a301377730';

test('bakecaUrl: affitto, privati, locali e vendita come il modulo del sito', () => {
  // Più tipi insieme il sito ne perde (11/12): niente filtro, i locali li controlla l'app.
  assert.equal(bakecaUrl({ id: 'x', city: 'torino', label: '', maxPrice: 750, minRooms: 1, maxRooms: 2 }),
    'https://torino.bakeca.it/annunci/offro-casa/luogo/torino/affittoimmobile/0-750/');
  assert.equal(bakecaUrl({ id: 'x', city: 'torino', label: '', maxPrice: 750, minRooms: 1, maxRooms: 1 }),
    'https://torino.bakeca.it/annunci/offro-casa/luogo/torino/affittoimmobile/0-750/tipoimmobile/monolocale/');
  assert.equal(bakecaUrl({ id: 'x', city: 'torino', label: '', maxPrice: 750 }, false), 'https://torino.bakeca.it/annunci/offro-casa/affittoimmobile/0-750/');
  assert.equal(bakecaUrl({ id: 'x', city: 'torino', label: '', maxPrice: 750, minRooms: 2, maxRooms: 2, privati: true }),
    'https://torino.bakeca.it/annunci/offro-casa/luogo/torino/affittoimmobile/0-750/inserzionistacase/privato/tipoimmobile/bilocale/');
  assert.equal(bakecaUrl({ id: 'x', city: 'reggio-emilia', label: '', maxPrice: 200000, contratto: 'vendita' }),
    'https://reggioemilia.bakeca.it/annunci/vendita-case/luogo/reggio-emilia/prezzoimmobile/0-200000/');
});

test('bakecaId: l\'ultimo pezzo del link, anche con ?from-premium', () => {
  assert.equal(bakecaId(UNIONE), '767a301377730');
  assert.equal(bakecaId('https://torino.bakeca.it/dettaglio/offro-casa/santa-rita-stanza-singola-tvud300167104?from-premium'), 'tvud300167104');
  assert.equal(bakecaId('https://torino.bakeca.it/annunci/offro-casa/'), null);
});

test('parseBakecaPage: privato, prezzo, m², locali, data e testo senza entità HTML', () => {
  const ls = parseBakecaPage(fx.list);
  assert.equal(ls.length, 3);
  const u = ls.find((l) => l.id === '767a301377730')!;
  assert.equal(u.source, 'bakeca');
  assert.equal(u.url, UNIONE);
  assert.equal(u.price, 450);
  assert.equal(u.sizeSqm, 55);
  assert.equal(u.rooms, 2);
  assert.deepEqual(u.advertiser, { company: false, name: null });
  assert.equal(u.postedAt?.slice(0, 10), '2026-12-10');
  assert.match(u.desc!, /Corso Unione Sovietica/);
  assert.doesNotMatch(u.desc!, /&hellip;|&egrave;/);
  assert.equal(u.zone, 'Torino');
});

test('parseBakecaPage: oltre l\'ultima pagina (/nope/) niente; pagina senza dati = errore', () => {
  assert.deepEqual(parseBakecaPage({ ...fx.list, url: 'https://torino.bakeca.it/annunci/offro-casa/nope/true/' }), []);
  assert.throws(() => parseBakecaPage({ ld: [], cards: {}, url: 'https://torino.bakeca.it/annunci/offro-casa/' }), /dati della pagina assenti/);
});

test('bakecaFromDetail: testo intero, privato, arredato, quartiere; la mappa solo se c\'è', () => {
  const u = bakecaFromDetail(fx.det['767a301377730']!, UNIONE)!;
  assert.equal(u.facts?.arredato, 'sì');
  assert.equal(u.zone, 'Santa Rita/Lingotto');
  assert.deepEqual(u.advertiser, { company: false, name: null });
  assert.equal(u.geo, null); // niente mappa: l'ld+json avrebbe il centro città
  assert.match(u.desc!, /SCHEDA: Inserzionista: Privato · Arredato: Completamente arredato/);
  assert.ok(u.desc!.length > 300);
  assert.ok((u.photoUrls?.length ?? 0) >= 1);
  assert.equal(u.detailRead, true);
  assert.equal(u.phone, '3330000000');

  const t = bakecaFromDetail(fx.det['tit9299439750']!, 'https://torino.bakeca.it/dettaglio/offro-casa/via-tripoli-decoroso-bilocale-nuovo-tit9299439750')!;
  assert.deepEqual(t.geo, { lat: 45.04447, lng: 7.645386, precision: 'street', source: 'portal' });
  assert.equal(t.advertiser?.company, true);
  assert.equal(t.advertiser?.name, 'Finalmente Casa');
  assert.match(t.desc!, /Classe energetica: E/);
});

test('bakecaFromDetail: la pagina di un annuncio tolto mostra altri annunci, non li prende per buoni', () => {
  assert.equal(bakecaFromDetail({ ...fx.det['767a301377730']! }, 'https://torino.bakeca.it/dettaglio/offro-casa/altro-zzzz999999999'), null);
});

test('applyBakecaDetail: la scheda completa l\'annuncio dell\'elenco senza perdere id e link', () => {
  const l = parseBakecaPage(fx.list).find((x) => x.id === '767a301377730')!;
  applyBakecaDetail(l, bakecaFromDetail(fx.det['767a301377730']!, UNIONE)!);
  assert.equal(l.id, '767a301377730');
  assert.equal(l.detailRead, true);
  assert.equal(l.facts?.arredato, 'sì');
  assert.equal(l.zone, 'Santa Rita/Lingotto');
});

test('decodeEntities e furnishedWord', () => {
  assert.equal(decodeEntities('perch&eacute; &egrave; bello &hellip; &#39;x&#39; &amp;'), 'perché è bello … \'x\' &');
  assert.equal(furnishedWord('Completamente arredato'), 'sì');
  assert.equal(furnishedWord('Parzialmente arredato'), 'parziale');
  assert.equal(furnishedWord('Non arredato'), 'no');
  assert.equal(furnishedWord('Cucina abitabile'), undefined);
});
