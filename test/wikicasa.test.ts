import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { itShortDateIso, parseWikicasaPage, wikicasaCard, wikicasaFromDetail, wikicasaImages, wikicasaUrl, mapWikicasaItem, type WikicasaDetailRaw, type WikicasaListPage } from '../src/sources/wikicasa.js';

// Dati veri dell'11/12 (prima pagina di Torino ≤800 €, tre annunci, e una scheda), telefoni sostituiti.
const fx = JSON.parse(readFileSync(new URL('./fixtures/wikicasa-2026-12-11.json', import.meta.url), 'utf8')) as {
  list: Omit<WikicasaListPage, 'status'>;
  detail: WikicasaDetailRaw;
};

test('wikicasaUrl: più recenti, tetto di prezzo, vendita', () => {
  assert.equal(wikicasaUrl({ id: 'x', city: 'torino', label: '', maxPrice: 750 }), 'https://www.wikicasa.it/affitto-case/torino/?Ordinamento=5&PrezzoMassimo=750');
  assert.equal(wikicasaUrl({ id: 'x', city: 'torino', label: '', maxPrice: 150000, contratto: 'vendita' }), 'https://www.wikicasa.it/vendita-case/torino/?Ordinamento=5&PrezzoMassimo=150000');
});

test('parseWikicasaPage: prezzo, locali, m², via nel titolo, zona e arredato dalla card, agenzia', () => {
  const ls = parseWikicasaPage({ ...fx.list, status: 200 });
  assert.equal(ls.length, 3);
  const v = ls[0]!;
  assert.equal(v.source, 'wikicasa');
  assert.equal(v.id, '31556785');
  assert.equal(v.url, 'https://www.wikicasa.it/annuncio/31556785');
  assert.equal(v.title, 'Monolocale in Via Vespucci 53');
  assert.equal(v.price, 500);
  assert.equal(v.rooms, 1);
  assert.equal(v.sizeSqm, 20);
  assert.equal(v.zone, 'Crocetta, San Secondo');
  assert.equal(v.facts?.arredato, 'sì');
  assert.equal(v.advertiser?.company, true);
  assert.match(v.desc!, /Via Vespucci/);
});

test('parseWikicasaPage: oltre l\'ultima pagina 404 = finiti; pagina senza elenco = errore', () => {
  assert.deepEqual(parseWikicasaPage({ ld: [], cards: {}, status: 404 }, 3), []);
  assert.throws(() => parseWikicasaPage({ ld: [], cards: {}, status: 200 }), /elenco assente/);
});

test('wikicasaFromDetail: testo intero col contratto in testa, coordinate, piano, foto, data', () => {
  const d = wikicasaFromDetail(fx.detail, 'https://www.wikicasa.it/annuncio/31556082')!;
  assert.equal(d.title, 'Appartamento in Via Barletta 98');
  assert.match(d.desc!, /^CONTRATTO: Affitto\n3 BUONI MOTIVI/);
  assert.match(d.desc!, /TRANSITORIO 12 MESI/);
  assert.match(d.desc!, /SCHEDA: .*Piano: 7° piano/);
  assert.doesNotMatch(d.desc!, /Rif\. Interno|Prezzo affitto/);
  assert.deepEqual(d.geo, { lat: 45.0488, lng: 7.6403, precision: 'street', source: 'portal' });
  assert.deepEqual(d.facts, { arredato: 'sì', piano: '7° piano' });
  assert.equal(d.photoUrls?.length, 13);
  assert.equal(d.postedAt?.slice(0, 10), '2026-12-11');
  assert.equal(d.detailRead, true);
  assert.equal(wikicasaFromDetail(fx.detail, 'https://www.wikicasa.it/annuncio/1'), null);
});

test('wikicasaImages, wikicasaCard e date corte', () => {
  assert.deepEqual(wikicasaImages(null), { photos: [], plans: [] });
  assert.deepEqual(wikicasaCard('').labels, []);
  assert.equal(itShortDateIso('3 gen 2027')?.slice(0, 10), '2027-01-03');
  assert.equal(itShortDateIso('ieri'), null);
});

test('wikicasaImages (1.16.0): l\'altra forma della pagina, URL interi in ordine di galleria', () => {
  const sha = (c: string) => c.repeat(64);
  const nuxt = [
    { format: 1, storagePath: 2 }, 'webp', `https://images.wk-cdn.it/${sha('a')}/webp/original.webp`,
    `https://images.wk-cdn.it/${sha('a')}/webp/640x480.webp`,
    'https://storage.wk-cdn.it/x/26713153/1245850579_0.jpeg',
    `https://images.wk-cdn.it/${sha('b')}/webp/original.webp`,
  ];
  assert.deepEqual(wikicasaImages(nuxt).photos, [`https://images.wk-cdn.it/${sha('a')}//original`, `https://images.wk-cdn.it/${sha('b')}//original`]);
});

test('titolo senza via (1.16.0): tipo e zona, mai «Torino Torino»', () => {
  const item = (street: string) => ({ url: 'https://www.wikicasa.it/annuncio/123', mainEntity: { address: { streetAddress: street, addressLocality: 'Torino' } }, offers: { price: 500 } });
  assert.equal(mapWikicasaItem(item('Torino Torino'), 'Affitto\n500 €\nMonolocale in Torino Torino, Torino\nCentro, Quadrilatero Romano')!.title, 'Monolocale in Centro');
  assert.equal(mapWikicasaItem(item('Via Malta 36'), 'Affitto\n500 €\nLoft in Via Malta 36, Torino\nCenisia')!.title, 'Loft in Via Malta 36');
  assert.equal(mapWikicasaItem(item('Torino, Piemonte, (10100)'))!.title, 'Casa');
});
