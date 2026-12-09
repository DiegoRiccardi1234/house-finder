import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapRaw, mapCards, idealistaAdvertiser, idealistaDetailText, type RawCard } from '../src/sources/idealista.js';

test('idealista mapRaw: campi base + zona dal titolo', () => {
  const l = mapRaw({
    id: '36245588',
    href: '/immobile/36245588/',
    title: 'Bilocale in Via Aurelio Saffi, 24, Cit Turin, Torino',
    priceText: '700€/mese',
    details: ['2 locali', '45 m²', '4º piano con ascensore'],
    description: null,
    img: 'https://img4.idealista.it/x.jpg',
  })!;
  assert.equal(l.source, 'idealista');
  assert.equal(l.id, '36245588');
  assert.equal(l.url, 'https://www.idealista.it/immobile/36245588/');
  assert.equal(l.price, 700);
  assert.equal(l.sizeSqm, 45);
  assert.equal(l.rooms, 2);
  assert.equal(l.zone, 'Cit Turin');
  assert.equal(l.thumb, 'https://img4.idealista.it/x.jpg');
});

test('idealista mapRaw: prezzo migliaia, id da href, img nulla', () => {
  const l = mapRaw({
    id: null,
    href: '/immobile/999/',
    title: 'Trilocale, Centro, Torino',
    priceText: '1.200€/mese',
    details: ['3 locali', '80 m²'],
    description: null,
    img: null,
  })!;
  assert.equal(l.id, '999');
  assert.equal(l.price, 1200);
  assert.equal(l.rooms, 3);
  assert.equal(l.sizeSqm, 80);
  assert.equal(l.zone, 'Centro');
  assert.equal(l.thumb, null);
});

test('idealista mapRaw: card senza href/id → scartata', () => {
  const bad: RawCard = { id: null, href: null, title: '', priceText: '', details: [], description: null, img: null };
  assert.equal(mapRaw(bad), null);
});

test('idealista mapRaw: prezzo assente → null, non crasha', () => {
  const l = mapRaw({
    id: '5',
    href: '/immobile/5/',
    title: 'Monolocale in Via Test, Madonnella, Bari',
    priceText: '',
    details: [],
    description: null,
    img: null,
  })!;
  assert.equal(l.price, null);
  assert.equal(l.rooms, null);
  assert.equal(l.sizeSqm, null);
  assert.equal(l.zone, 'Madonnella'); // penultimo segmento (ultimo = città)
});

test('idealista: pagina senza card leggibili non dichiara zero risultati verificati', () => {
  assert.throws(() => mapCards([]), /pagina vuota non verificata/);
  assert.throws(() => mapCards([{ id: null, href: null, title: '', priceText: '', details: [], description: null, img: null }]), /nessuna card riconosciuta/);
  assert.equal(mapCards([{ id: '1', href: '/immobile/1/', title: 'Casa', priceText: '', details: [], description: null, img: null }]).length, 1);
});

test('idealista: chi pubblica dal logo della card e dalla pagina dell\'annuncio (visti il 03/12)', () => {
  const base = { id: '37683346', href: '/immobile/37683346/', title: 'Bilocale in Via Tunisi, 131, Filadelfia, Torino', priceText: '650€/mese', details: [], description: null, img: null };
  assert.deepEqual(mapRaw({ ...base, agency: 'Gabetti Santa Rita Mirafiori Nord Pozzo Strada' })?.advertiser, { company: true, name: 'Gabetti Santa Rita Mirafiori Nord Pozzo Strada' });
  assert.equal(mapRaw(base)?.advertiser, null); // senza logo non si sa ancora
  assert.deepEqual(idealistaAdvertiser('Privato Martina', 'Martina'), { company: false, name: 'Martina' });
  assert.deepEqual(idealistaAdvertiser('Professionista Vendocasa San Salvario', 'Vendocasa San Salvario'), { company: true, name: 'Vendocasa San Salvario' });
  assert.deepEqual(idealistaAdvertiser('Professionista ImmobiLei .', 'ImmobiLei .'), { company: true, name: 'ImmobiLei' });
  assert.equal(idealistaAdvertiser(null, null), null);
  assert.equal(idealistaAdvertiser('Inserzionista', 'Mario'), null); // etichetta mai vista: non si indovina
});

test('idealista: etichette della pagina in testa («Affitto stagionale», via Piazzi 16, 09/12)', () => {
  const t = idealistaDetailText({ desc: 'Bilocale in Crocetta', feats: ['44 m²'], costs: '', tags: ['Affitto stagionale'] });
  assert.deepEqual(t!.split('\n'), ['ETICHETTE DEL PORTALE: Affitto stagionale', 'Bilocale in Crocetta', 'SCHEDA: 44 m²', 'COSTI: non indicate nella scheda']);
  assert.equal(idealistaDetailText({ desc: 'x', feats: [], costs: 'Spese 70 €', tags: [] }), 'x\nCOSTI: Spese 70 €');
  assert.equal(idealistaDetailText({ desc: '', feats: [], costs: '' }), null, 'pagina vuota = blocco, non letta');
});
