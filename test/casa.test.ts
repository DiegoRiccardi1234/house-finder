import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { casaFromDetail, casaUrl, mapCasaItem, parseCasaPage, applyCasaDetail, type CasaItem } from '../src/sources/casa.js';

// Dati veri dell'11/12: tre annunci della ricerca «solo privati» di Torino e una scheda, telefoni sostituiti.
const fx = JSON.parse(readFileSync(new URL('./fixtures/casa-2026-12-11.json', import.meta.url), 'utf8')) as {
  list: CasaItem[];
  pdp: Parameters<typeof casaFromDetail>[0];
};

test('casaUrl: più recenti e tetto di prezzo; vendita', () => {
  assert.equal(casaUrl({ id: 'x', city: 'torino', label: '', maxPrice: 750 }), 'https://www.casa.it/affitto/residenziale/torino?sortType=date-desc&priceMax=750');
  assert.equal(casaUrl({ id: 'x', city: 'torino', label: '', maxPrice: 150000, contratto: 'vendita' }), 'https://www.casa.it/vendita/residenziale/torino?sortType=date-desc&priceMax=150000');
});

test('mapCasaItem: privato, prezzo, m², via con coordinate, foto grandi, telefono', () => {
  const l = mapCasaItem(fx.list[0]!)!;
  assert.equal(l.source, 'casa');
  assert.match(l.url, /^https:\/\/www\.casa\.it\/immobili\/\d+\/$/);
  assert.deepEqual(l.advertiser, { company: false, name: null });
  assert.equal(l.phone, '3330000000');
  assert.ok(l.price! > 0);
  assert.equal(l.geo?.precision, 'street');
  assert.match(l.thumb!, /^https:\/\/images-1\.casa\.it\/360x275\/listing\//);
  assert.match(l.photoUrls![0]!, /^https:\/\/images-1\.casa\.it\/1200x900\/listing\//);
  assert.equal(l.zone, 'Mirafiori Nord');
});

test('mapCasaItem: agenzia col nome; senza via niente coordinate', () => {
  const l = mapCasaItem({ id: 1, features: { price: { value: '400' }, mq: 30, rooms: 1, level: '3° piano' }, publisher: { publisherType: 'Agency', publisherName: 'Agenzia X' }, geoInfos: { has_street: false, lat: 45, lon: 7, city: 'Torino' }, title: { main: 'Monolocale' } })!;
  assert.deepEqual(l.advertiser, { company: true, name: 'Agenzia X' });
  assert.equal(l.geo, null);
  assert.equal(l.price, 400);
  assert.deepEqual(l.facts, { piano: '3° piano' });
});

test('parseCasaPage: lista vuota = finiti, niente dati = errore', () => {
  assert.equal(parseCasaPage({ search: { list: fx.list }, url: '' }).length, 3);
  assert.deepEqual(parseCasaPage({ search: { list: [] }, url: '' }), []);
  assert.throws(() => parseCasaPage({ search: null, url: '' }), /elenco assente/);
});

test('casaFromDetail: testo intero, arredato, piano, scheda, 18 foto, agenzia', () => {
  const d = casaFromDetail(fx.pdp, 'https://www.casa.it/immobili/55427275/')!;
  assert.equal(d.id, '55427275');
  assert.equal(d.title, 'Appartamento in Via Baltimora 160');
  assert.equal(d.price, 400);
  assert.equal(d.sizeSqm, 88);
  assert.deepEqual(d.facts, { arredato: 'sì', piano: '3°' });
  assert.match(d.desc!, /POSIZIONE COMODA E BEN SERVITA/);
  assert.match(d.desc!, /SCHEDA: .*Arredamento: completamente arredato/);
  assert.equal(d.photoUrls?.length, 18);
  assert.equal(d.advertiser?.company, true);
  assert.deepEqual(d.geo, { lat: 45.048261, lng: 7.632818, precision: 'street', source: 'portal' });
  assert.equal(casaFromDetail(null, 'x'), null);
});

test('applyCasaDetail: tiene la posizione dell\'elenco e prende testo e foto della scheda', () => {
  const l = mapCasaItem(fx.list[0]!)!;
  const geo = l.geo;
  applyCasaDetail(l, casaFromDetail(fx.pdp, 'https://www.casa.it/immobili/55427275/')!);
  assert.equal(l.geo, geo);
  assert.equal(l.detailRead, true);
  assert.equal(l.photoUrls?.length, 18);
});
