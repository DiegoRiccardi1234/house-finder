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

test('goneFromResponse (1.16.0): Bakeca e Wikicasa col codice 410, Casa.it col 404 «Pagina non trovata»', () => {
  assert.equal(goneFromResponse('bakeca', 410, 'Annunci simili'), true);
  assert.equal(goneFromResponse('bakeca', 200, ''), false);
  assert.equal(goneFromResponse('wikicasa', 410, ''), true);
  assert.equal(goneFromResponse('wikicasa', 403, ''), null);
  assert.equal(goneFromResponse('casa', 404, 'Pagina non trovata'), true);
  assert.equal(goneFromResponse('casa', 403, 'datadome'), null);
  assert.equal(goneFromResponse('casa', 403, 'x', true), false);
});

test('goneFromResponse: 403 con l\'annuncio mostrato = vivo (prima pagina di una sessione Immobiliare, 09/12)', () => {
  assert.equal(goneFromResponse('immobiliare', 403, 'Bilocale via Giuseppe Piazzi 16', true), false);
  assert.equal(goneFromResponse('idealista', 403, 'Bilocale', true), false);
  // Il testo «tolto» vince anche se la pagina ha ancora il riquadro dell'annuncio.
  assert.equal(goneFromResponse('immobiliare', 404, 'non è presente sul nostro sito o non è più disponibile', true), true);
  // 429 senza annuncio: non si sa.
  assert.equal(goneFromResponse('idealista', 429, 'Too many requests', false), null);
  // Subito decide solo col codice.
  assert.equal(goneFromResponse('subito', 403, '', true), null);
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

test('goneCandidates: nessun tetto per scansione (1.10.4: Idealista non veniva mai controllata)', () => {
  const list = Array.from({ length: 150 }, (_, i) => rec(`idealista:${i}`));
  assert.equal(goneCandidates(list, ['idealista'], new Set(), '2026-12-09T10:00:00.000Z').length, 150);
});

test('markGone: tre risposte incerte di fila da un portale = lo si lascia stare; gli altri continuano', async () => {
  const { markGone } = await import('../src/core/gone.js');
  const visits: string[] = [];
  const ctx = {
    newPage: async () => {
      return {
        goto: async (u: string) => {
          visits.push(u);
          return { status: () => (u.includes('immobiliare') ? 403 : u.endsWith('subito:9') ? 410 : 200) };
        },
        // Il testo della pagina sì, il riquadro dell'annuncio no (`LISTING_SHOWN`).
        evaluate: async (e: string) => (String(e).includes('innerText') ? 'pagina qualsiasi' : false),
        waitForTimeout: async () => {},
      close: async () => {},
      };
    },
  };
  const list = [...Array.from({ length: 6 }, (_, i) => rec(`immobiliare:${i}`)), rec('subito:8'), rec('subito:9')];
  const logs: string[] = [];
  const gone = await markGone(ctx as never, list, '2026-12-09T10:00:00.000Z', (m) => logs.push(m));
  assert.equal(gone, 1);
  assert.equal(visits.filter((v) => v.includes('immobiliare')).length, 3);
  assert.equal(list[7]!.goneAt, '2026-12-09T10:00:00.000Z');
  // Non decisi: i 3 aperti con risposta incerta e i 3 lasciati stare.
  assert.match(logs.at(-1)!, /6 alla prossima: immobiliare non risponde \(HTTP 403\)/);
});

test('markGone: sessione bloccata = sessione nuova e si riprovano le pagine incerte', async () => {
  const { markGone } = await import('../src/core/gone.js');
  const now = '2026-12-09T10:00:00.000Z';
  // La prima sessione risponde 403 senza annuncio dalla terza pagina in poi; la nuova risponde 200.
  const session = (n: number) => {
    let opened = 0;
    return {
      newPage: async () => ({
        goto: async () => ({ status: () => (n === 0 && ++opened > 2 ? 403 : 200) }),
        evaluate: async (e: string) => (String(e).includes('innerText') ? 'pagina' : false),
        waitForTimeout: async () => {},
      close: async () => {},
      }),
    };
  };
  let renewals = 0;
  const list = Array.from({ length: 8 }, (_, i) => rec(`immobiliare:${i}`));
  const logs: string[] = [];
  await markGone(session(0) as never, list, now, (m) => logs.push(m), undefined, async () => session(++renewals) as never);
  assert.equal(renewals, 1);
  assert.equal(list.filter((r) => r.goneCheckedAt === now).length, 8);
  assert.match(logs.at(-1)!, /0 tolti dal portale · 1 sessione nuova del browser$/);
});

test('markGone: una sessione nuova che non decide niente non se ne apre un\'altra', async () => {
  const { markGone } = await import('../src/core/gone.js');
  const now = '2026-12-09T10:00:00.000Z';
  const blocked = {
    newPage: async () => ({
      goto: async () => ({ status: () => 403 }),
      evaluate: async (e: string) => (String(e).includes('innerText') ? 'pagina' : false),
      waitForTimeout: async () => {},
      close: async () => {},
    }),
  };
  let renewals = 0;
  const list = Array.from({ length: 8 }, (_, i) => rec(`immobiliare:${i}`));
  await markGone(blocked as never, list, now, () => {}, undefined, async () => { renewals++; return blocked as never; });
  assert.equal(renewals, 1);
  assert.equal(list.filter((r) => r.goneCheckedAt === now).length, 0);
});

test('markGone: 403 con l\'annuncio mostrato = vivo, il controllo va avanti (Immobiliare, 09/12)', async () => {
  const { markGone } = await import('../src/core/gone.js');
  const ctx = {
    newPage: async () => ({
      goto: async () => ({ status: () => 403 }),
      evaluate: async (e: string) => (String(e).includes('innerText') ? 'Bilocale via Giuseppe Piazzi 16' : true),
      waitForTimeout: async () => {},
      close: async () => {},
    }),
  };
  const list = Array.from({ length: 6 }, (_, i) => rec(`immobiliare:${i}`));
  const now = '2026-12-09T10:00:00.000Z';
  const gone = await markGone(ctx as never, list, now);
  assert.equal(gone, 0);
  assert.equal(list.filter((r) => r.goneCheckedAt === now).length, 6);
});

test('assertListingPage: annuncio tolto = GoneError (non un blocco), altri errori col codice HTTP', async () => {
  const { assertListingPage, GoneError } = await import('../src/sources/page-utils.js');
  const page = (text: string) => ({ url: () => 'https://www.immobiliare.it/annunci/1/', evaluate: async () => text }) as never;
  const res = (status: number) => ({ status: () => status }) as never;
  await assertListingPage(page(''), 'immobiliare', res(200));
  await assert.rejects(assertListingPage(page('La pagina che stai cercando non è presente sul nostro sito o non è più disponibile.'), 'immobiliare', res(404)), GoneError);
  await assert.rejects(assertListingPage(page('Mansarda corso Dante'), 'immobiliare', res(403)), /HTTP 403/);
  await assert.rejects(assertListingPage(page('Ci dispiace, questo annuncio non è più pubblicato'), 'idealista', res(404)), GoneError);
});
