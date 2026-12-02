import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goneCandidates, goneFromResponse } from '../src/core/gone.js';
import type { StoredListing } from '../src/core/store.js';

test('goneFromResponse: solo le risposte verificate il 02/12 dicono «tolto»', () => {
  assert.equal(goneFromResponse('subito', 410, ''), true);
  assert.equal(goneFromResponse('subito', 200, ''), false);
  assert.equal(goneFromResponse('subito', 403, ''), null);
  assert.equal(goneFromResponse('immobiliare', 404, 'La pagina che stai cercando non è presente sul nostro sito o non è più disponibile.'), true);
  // 403 con l'annuncio vivo: visto davvero, non vuol dire tolto.
  assert.equal(goneFromResponse('immobiliare', 403, 'Mansarda corso Principe Oddone 68'), null);
  assert.equal(goneFromResponse('immobiliare', 404, 'errore qualsiasi'), null);
  assert.equal(goneFromResponse('immobiliare', 403, 'La pagina che stai cercando non è presente sul nostro sito o non è più disponibile.'), true);
  assert.equal(goneFromResponse('idealista', 404, 'Ci dispiace, questo annuncio non è più pubblicato'), true);
  assert.equal(goneFromResponse('idealista', null, ''), null);
  assert.equal(goneFromResponse('fb-group', 404, 'x'), null);
});

const rec = (key: string, over: Partial<StoredListing> = {}): StoredListing => ({
  key, listing: { source: key.split(':')[0]!, id: key, url: `https://x/${key}`, title: 't', price: 500 },
  ai: null, fields: null, visionSummary: null, photos: [], channel: 'subito',
  firstSeen: '2026-12-01T10:00:00.000Z', lastSeen: '2026-12-01T10:00:00.000Z', status: 'new', notified: false, ...over,
});

test('goneCandidates: visibili, del portale cercato, non visti ora, non ricontrollati da poco', () => {
  const now = '2026-12-02T20:00:00.000Z';
  const list = [
    rec('subito:1'),
    rec('subito:2', { status: 'favorite' }),
    rec('subito:3', { status: 'dismissed' }),
    rec('subito:4'), // visto in questa ricerca
    rec('subito:5', { goneCheckedAt: '2026-12-02T10:00:00.000Z' }), // controllato 10 ore fa
    rec('subito:6', { goneAt: '2026-12-01T10:00:00.000Z' }),
    rec('immobiliare:7'), // portale non cercato
  ];
  const keys = goneCandidates(list, ['subito'], new Set(['subito:4']), now).map((r) => r.key);
  assert.deepEqual(keys.sort(), ['subito:1', 'subito:2']);
});
