import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forAi, markCriteriaChanged, rescoreTargets } from '../src/core/pipeline.js';
import type { StoredListing } from '../src/core/store.js';

const ai = (score: number) => ({ score, verdict: 'v', pros: [], cons: [], worthVisit: true });
const rec = (key: string, over: Partial<StoredListing> = {}, listing: Partial<StoredListing['listing']> = {}): StoredListing => ({
  key, listing: { source: 'subito', id: key, url: `https://x/${key}`, title: 'Bilocale', price: 450, ...listing },
  ai: ai(80), fields: null, visionSummary: null, photos: [], channel: 'subito',
  firstSeen: 'x', lastSeen: 'x', status: 'new', notified: false, ...over,
});
const PAID = "Finalmente casa non è un'agenzia immobiliare e non svolge attività di mediazione. E' un servizio informativo";

test('forAi: chi pubblica in testa, poi le foto, poi il testo', () => {
  const l = forAi({ source: 'subito', id: '1', url: 'u', title: 't', price: 1, desc: PAID, advertiser: { company: true, name: 'Finalmente Casa' } }, 'luminoso');
  const lines = l.desc!.split('\n');
  assert.match(lines[0]!, /^CHI PUBBLICA \(dato certo\): servizio a pagamento «Finalmente Casa»/);
  assert.equal(lines[1], 'FOTO: luminoso');
  assert.equal(forAi({ source: 'fb-group', id: '1', url: 'u', title: 't', price: 1, desc: 'ciao' }).desc, 'ciao');
});

test('rescoreTargets: visibili il cui «chi pubblica» è cambiato dopo il voto, una volta sola', () => {
  const list = [
    rec('gorizia', { status: 'favorite', ai: ai(90) }, { desc: PAID }), // vecchio: mai saputo
    rec('agenzia', {}, { advertiser: { company: true, name: 'Tecnocasa' } }),
    rec('giafatto', { scoredContact: 'agenzia' }, { advertiser: { company: true, name: 'X' } }),
    rec('ignoto', {}), // il codice non sa chi pubblica: niente da correggere
    rec('scartato', { status: 'dismissed' }, { desc: PAID }),
    rec('senzavoto', { ai: null }, { desc: PAID }), // mai valutato: in coda, dalla 1.10.1
  ];
  assert.deepEqual(rescoreTargets(list).map((r) => r.key), ['gorizia', 'agenzia', 'senzavoto']);
});

test('forAi: i minuti a piedi veri in testa, prima delle foto', () => {
  const l = forAi({ source: 'idealista', id: '1', url: 'u', title: 't', price: 1, desc: 'testo' }, 'luminoso', { min: 14, m: 1081, pair: 'p' });
  assert.deepEqual(l.desc!.split('\n'), ["A PIEDI: 14 min fino al riferimento (1,1 km di percorso, calcolato dall'app)", 'FOTO: luminoso', 'testo']);
});

test('rescoreTargets: votati senza i minuti a piedi veri, o con minuti molto diversi', () => {
  const walk = (min: number) => ({ min, m: min * 80, pair: 'p' });
  const list = [
    rec('arduino', { walk: walk(14) }), // vecchio voto, senza minuti: si rifà
    rec('nuovo', { walk: walk(20), scoredWalkMin: null }),
    rec('uguale', { walk: walk(14), scoredWalkMin: 12 }), // 2 minuti: non vale una chiamata
    rec('cambiato', { walk: walk(30), scoredWalkMin: 14 }),
    rec('senzapercorso', { scoredWalkMin: null }),
    rec('scartato', { status: 'dismissed', walk: walk(5) }),
  ];
  assert.deepEqual(rescoreTargets(list).map((r) => r.key).sort(), ['arduino', 'cambiato', 'nuovo']);
});

test('store: una nuova scansione non cancella i minuti a piedi né i minuti noti al voto', async () => {
  const { ListingStore } = await import('../src/core/store.js');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const store = await ListingStore.load(join(tmpdir(), `hf-walk-${process.pid}-${Date.now()}.json`));
  const l = { source: 'subito', id: '7', url: 'https://x/7', title: 'Bilocale', price: 450 };
  const r = store.upsert(l, '2026-12-03T10:00:00Z', { scoredWalkMin: 14 });
  r.walk = { min: 14, m: 1081, pair: 'p' };
  const again = store.upsert(l, '2026-12-04T10:00:00Z');
  assert.deepEqual(again.walk, { min: 14, m: 1081, pair: 'p' });
  assert.equal(again.scoredWalkMin, 14);
});

test('rescoreTargets: minuti coi mezzi arrivati dopo il voto (1.10.0)', () => {
  const walk = { min: 40, m: 3200, pair: 'p' };
  const transit = (min: number) => ({ min, transfers: 0, lines: ['bus 1511'], pair: 't' });
  const list = [
    rec('massena', { walk, scoredWalkMin: 40, transit: transit(14) }), // votato senza mezzi: si rifà
    rec('fatto', { walk, scoredWalkMin: 40, transit: transit(14), scoredTransitMin: 14 }),
    rec('cambiato', { walk, scoredWalkMin: 40, transit: transit(24), scoredTransitMin: 14 }),
    rec('senzamezzi', { walk, scoredWalkMin: 40 }),
  ];
  assert.deepEqual(rescoreTargets(list).map((r) => r.key).sort(), ['cambiato', 'massena']);
});

test('rescoreTargets: in lista ma mai valutati (rimessi dai minuti dopo lo scarto per area), prima i più vicini', () => {
  const t = (min: number) => ({ min, transfers: 0, lines: ['bus 4'], pair: 't' });
  const list = [
    rec('lontano', { ai: undefined, transit: t(24) }),
    rec('vicino', { ai: undefined, walk: { min: 12, m: 900, pair: 'p' } }),
    rec('scartato', { ai: undefined, status: 'dismissed' }),
    rec('votato'),
  ];
  assert.deepEqual(rescoreTargets(list).map((r) => r.key), ['vicino', 'lontano']);
  assert.deepEqual(rescoreTargets(list, 10, 1).map((r) => r.key), ['vicino']);
});

test('rescoreTargets: nessun tetto, tutti i mai valutati in lista (1.10.2)', () => {
  const list = Array.from({ length: 150 }, (_, i) => rec(`n${i}`, { ai: undefined }));
  assert.equal(rescoreTargets(list).length, 150);
});

test('rescoreTargets: testo cambiato dopo il voto (pagina letta dopo, copia doppione), 1.10.4', () => {
  const list = [rec('testo', { textChanged: true }), rec('uguale'), rec('scartato', { status: 'dismissed', textChanged: true })];
  assert.deepEqual(rescoreTargets(list).map((r) => r.key), ['testo']);
});

test('forAi: il testo della stessa casa su un altro portale va in coda, il proprio si accorcia', () => {
  const own = { source: 'immobiliare', id: '1', url: 'u', title: 't', price: 600, desc: 'x'.repeat(2000) };
  const copy = { source: 'idealista', id: '2', url: 'v', title: 't', price: 600, desc: 'Contratto transitorio di 12 mesi' };
  const lines = forAi(own, null, null, null, [copy, { ...copy, desc: '' }]).desc!.split('\n');
  assert.equal(lines.length, 2);
  assert.equal(lines[0]!.length, 1600);
  assert.equal(lines[1], 'STESSA CASA SU IDEALISTA: Contratto transitorio di 12 mesi');
  assert.equal(forAi(own).desc, own.desc, 'senza copie il testo resta intero');
});

test('store: «testo cambiato» resta fino al voto nuovo', async () => {
  const { ListingStore } = await import('../src/core/store.js');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const store = await ListingStore.load(join(tmpdir(), `hf-text-${process.pid}-${Date.now()}.json`));
  const l = { source: 'immobiliare', id: '9', url: 'https://x/9', title: 'Bilocale', price: 600 };
  store.upsert(l, '2026-12-09T10:00:00Z').textChanged = true;
  assert.equal(store.upsert(l, '2026-12-09T11:00:00Z').textChanged, true);
  assert.equal(store.upsert(l, '2026-12-09T12:00:00Z', { ai: ai(70) }).textChanged, undefined);
});

test('forAi: testo proprio corto, la copia prende tutto lo spazio che resta (via Piazzi, 09/12)', () => {
  const own = { source: 'immobiliare', id: '1', url: 'u', title: 't', price: 600, desc: 'Locazione bilocale via Giuseppe Piazzi n. 16' };
  const long = 'a'.repeat(1100) + ' Contratto transitorio di 12 mesi. Libero da Gennaio 2027.';
  const copy = { source: 'idealista', id: '2', url: 'v', title: 't', price: 600, desc: long };
  const desc = forAi(own, null, null, null, [copy]).desc!;
  assert.match(desc, /Libero da Gennaio 2027\.$/);
  assert.ok(desc.length <= 3000);
});

test('criteri cambiati: gli annunci in lista già votati si rivotano una volta, gli scartati non per voto no (09/12)', () => {
  const list = [rec('a'), rec('b'), rec('scartato', { status: 'dismissed' }), rec('senzavoto', { ai: null })];
  assert.equal(markCriteriaChanged(list), 2);
  assert.deepEqual(list.filter((r) => r.criteriaChanged).map((r) => r.key), ['a', 'b']);
  assert.deepEqual(rescoreTargets(list).map((r) => r.key), ['a', 'b', 'senzavoto']);
});

test('criteri cambiati: anche gli scartati per voto, recenti e non a mano, si rivotano (1.15.0, Cenisia 10/12)', () => {
  const NOW = Date.parse('2026-12-10T20:00:00Z');
  const recent = '2026-12-10T19:00:00Z';
  const voto = (key: string, over: Partial<StoredListing> = {}) =>
    rec(key, { status: 'dismissed', auto: { rule: 'voto', reason: 'voto 22', at: recent }, lastSeen: recent, ...over });
  const list = [
    rec('inlista', { lastSeen: recent }),
    voto('cenisia'),
    voto('amano', { manualAt: recent }),
    voto('vecchio', { lastSeen: '2026-10-01T10:00:00Z' }),
    rec('area', { status: 'dismissed', auto: { rule: 'area', reason: 'fuori', at: recent }, lastSeen: recent }),
  ];
  assert.equal(markCriteriaChanged(list, NOW), 2);
  assert.deepEqual(list.filter((r) => r.criteriaChanged).map((r) => r.key).sort(), ['cenisia', 'inlista']);
  assert.deepEqual(rescoreTargets(list).map((r) => r.key).sort(), ['cenisia', 'inlista']);
});

test('forAi: la riga AREA dopo chi pubblica e prima dei minuti', () => {
  const l = forAi({ source: 'immobiliare', id: '1', url: 'u', title: 't', price: 600, desc: 'testo' }, null, { min: 48, m: 3800, pair: 'p' }, null, [], "AREA: dentro l'area disegnata dall'utente sulla mappa (zona voluta)");
  const lines = l.desc!.split('\n');
  assert.match(lines[0]!, /^AREA: dentro/);
  assert.match(lines[1]!, /^A PIEDI: 48 min/);
  assert.equal(lines[2], 'testo');
});
