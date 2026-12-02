import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapItem, parseNextData, type SubitoItem } from '../src/sources/subito.js';

function item(over: Partial<SubitoItem> = {}): SubitoItem {
  return {
    subject: 'Bilocale Crocetta',
    body: 'Bel bilocale arredato in zona tranquilla.',
    urls: { default: 'https://www.subito.it/appartamenti/bilocale-crocetta-torino-123456789.htm' },
    features: {
      '/price': { values: [{ key: '650', value: '650 €' }] },
      '/room': { values: [{ key: '2', value: '2 locali' }] },
      '/size': { values: [{ key: '55', value: '55 m²' }] },
      '/furnished': { values: [{ key: 'yes', value: 'Arredato' }] },
      '/energy_class': { values: [{ key: 'C', value: 'C' }] },
    },
    geo: { town: { value: 'Torino' } },
    images: [{ cdnBaseUrl: 'https://images.sbito.it/api/v1/sbt-ads-images-pro/images/60/abc' }],
    ...over,
  };
}

test('subito mapItem: campi base da features + id da URL', () => {
  const l = mapItem(item())!;
  assert.equal(l.source, 'subito');
  assert.equal(l.id, '123456789'); // dall'URL -<id>.htm
  assert.equal(l.price, 650);
  assert.equal(l.rooms, 2);
  assert.equal(l.sizeSqm, 55);
  assert.equal(l.zone, 'Torino');
  // thumb = cdnBaseUrl + ?rule= (il base grezzo è 400; il rule lo rende servibile)
  assert.equal(l.thumb, 'https://images.sbito.it/api/v1/sbt-ads-images-pro/images/60/abc?rule=large-fixed-card-1x-auto');
  assert.match(l.desc ?? '', /bilocale arredato/i);
  assert.match(l.desc ?? '', /SCHEDA:/); // include i campi strutturati
});

test('subito mapItem: senza URL → null', () => {
  assert.equal(mapItem(item({ urls: {} })), null);
});

test('subito mapItem: prezzo/locali assenti → null (non 0)', () => {
  const l = mapItem(item({ features: {} }))!;
  assert.equal(l.price, null);
  assert.equal(l.rooms, null);
  assert.equal(l.sizeSqm, null);
});

test('subito: lista vuota esplicita valida, schema mancante o illeggibile è un errore', () => {
  const data = (originalList: SubitoItem[]) => ({ props: { pageProps: { initialState: { items: { originalList } } } } });
  assert.deepEqual(parseNextData(data([])), []);
  assert.equal(parseNextData(data([item()])).length, 1);
  assert.throws(() => parseNextData({ props: { pageProps: {} } }), /originalList assente/);
  assert.throws(() => parseNextData(data([{ subject: 'schema nuovo' }])), /nessun annuncio riconosciuto/);
});

test('subito mapItem: chi pubblica, dal dato del portale (visto dal vivo il 02/12)', () => {
  const agenzia = mapItem(item({ advertiser: { company: true, name: '', shopName: 'TECNOCASA - STUDIO SAN SALVARIO  SRL' } }))!;
  assert.deepEqual(agenzia.advertiser, { company: true, name: 'TECNOCASA - STUDIO SAN SALVARIO  SRL' });
  const privato = mapItem(item({ advertiser: { company: false, name: '' } }))!;
  assert.deepEqual(privato.advertiser, { company: false, name: null });
  assert.equal(mapItem(item())!.advertiser, null);
});
