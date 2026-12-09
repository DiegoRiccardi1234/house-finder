import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readListingPages } from '../src/core/pipeline.js';
import { GoneError } from '../src/sources/page-utils.js';
import type { StoredListing } from '../src/core/store.js';

const rec = (key: string): StoredListing => ({
  key, listing: { source: 'immobiliare', id: key, url: `https://x/${key}`, title: 'Bilocale', price: 450, desc: 'breve' },
  ai: null, fields: null, visionSummary: null, photos: [], channel: 'immobiliare',
  firstSeen: 'x', lastSeen: 'x', status: 'new', notified: false,
});

test('readListingPages: letti segnati, tolti con goneAt, nessuna resa per gli annunci tolti', async () => {
  const todo = ['a', 'g1', 'g2', 'g3', 'b'].map(rec);
  const logs: string[] = [];
  const changed: string[] = [];
  const res = await readListingPages('immobiliare', todo, async (r) => {
    if (r.key.startsWith('g')) throw new GoneError(r.listing.url);
    r.listing.desc = 'testo completo';
    return true;
  }, { log: (m) => logs.push(m), changed: (r) => changed.push(r.key) });
  assert.deepEqual(res, { read: 2, gone: 3, left: 0, lastError: '', renewed: 0 });
  assert.deepEqual(todo.filter((r) => r.listing.detailRead).map((r) => r.key), ['a', 'b']);
  assert.deepEqual(todo.filter((r) => r.goneAt).map((r) => r.key), ['g1', 'g2', 'g3']);
  assert.deepEqual(changed, ['a', 'b']);
  assert.match(logs.at(-1)!, /2\/5 lette · 3 tolti dal portale$/);
});

test('readListingPages: tre errori di fila fermano la lettura e il log dice l\'ultima risposta', async () => {
  const todo = ['a', 'e1', 'e2', 'e3', 'b'].map(rec);
  const logs: string[] = [];
  const res = await readListingPages('idealista', todo, async (r) => {
    if (r.key.startsWith('e')) throw new Error('HTTP 429');
    return true;
  }, { log: (m) => logs.push(m) });
  assert.equal(res.read, 1);
  assert.equal(res.left, 4);
  assert.match(logs.at(-1)!, /1\/5 lette \(4 alla prossima: il portale non risponde, ultima risposta: HTTP 429\)/);
});

test('readListingPages: sessione bloccata = sessione nuova e le tre pagine si riprovano (Immobiliare, 09/12)', async () => {
  const todo = Array.from({ length: 8 }, (_, i) => rec(`p${i}`));
  let session = 0, inSession = 0;
  const logs: string[] = [];
  const res = await readListingPages('immobiliare', todo, async () => {
    // La prima sessione si blocca dopo 3 pagine; la nuova legge tutto.
    if (session === 0 && ++inSession > 3) throw new Error('HTTP 403');
    return true;
  }, { log: (m) => logs.push(m), renew: async () => { session++; } });
  assert.equal(res.renewed, 1);
  assert.equal(res.read, 8);
  assert.equal(todo.filter((r) => r.listing.detailRead).length, 8);
  assert.match(logs.at(-1)!, /8\/8 lette · 1 sessione nuova del browser$/);
});

test('readListingPages: se la sessione nuova non legge niente ci si ferma (blocco vero)', async () => {
  const todo = Array.from({ length: 10 }, (_, i) => rec(`p${i}`));
  let renewals = 0;
  const res = await readListingPages('immobiliare', todo, async () => { throw new Error('HTTP 403'); }, {
    log: () => {},
    renew: async () => { renewals++; },
  });
  assert.equal(renewals, 1);
  assert.equal(res.read, 0);
  assert.equal(res.left, 10);
});
