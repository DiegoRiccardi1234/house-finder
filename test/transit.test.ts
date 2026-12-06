import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bestItinerary, nextWeekdayArrival, resetTransit, transitKey, transitLabel, transitTrip, withinCommute } from '../src/core/transit.js';
import { checkRules } from '../src/core/rules.js';
import { pairKey } from '../src/core/walk.js';
import type { Profile } from '../src/config/profile.js';
import type { StoredListing } from '../src/core/store.js';

// Risposta vera di Transitous del 06/12 (Torricelli → CSI), ridotta ai campi usati.
const ITS = [
  { duration: 1320, transfers: 0, legs: [{ mode: 'WALK' }, { mode: 'TRAM', routeShortName: '10' }, { mode: 'WALK' }] },
  { duration: 1200, transfers: 1, legs: [{ mode: 'WALK' }, { mode: 'BUS', routeShortName: '4N' }, { mode: 'BUS', routeShortName: '14' }, { mode: 'WALK' }] },
  { duration: 900, transfers: 0, legs: [{ mode: 'WALK' }] },
];

test('bestItinerary: il più corto entro i cambi, solo a piedi non conta', () => {
  assert.deepEqual(bestItinerary(ITS, 1), { min: 20, transfers: 1, lines: ['bus 4N', 'bus 14'] });
  assert.deepEqual(bestItinerary(ITS, 0), { min: 22, transfers: 0, lines: ['tram 10'] });
  assert.equal(bestItinerary([], 1), null);
  assert.equal(transitLabel({ min: 20, transfers: 1, lines: ['bus 4N', 'bus 14'] }), '20 min, bus 4N + bus 14 (1 cambio)');
});

test('nextWeekdayArrival: prossimo mercoledì non festivo, ora di Roma in UTC', () => {
  // Sabato 6/12: mercoledì 9/12 (l'8 è festa ma è martedì), 9:00 CET = 8:00 UTC.
  assert.equal(nextWeekdayArrival('09:00', new Date('2026-12-06T10:00:00Z')), '2026-12-09T08:00:00Z');
  // Con l'ora legale: 9:00 CEST = 7:00 UTC. Il 2 giugno è festa (mercoledì nel 2027): si salta al 9.
  assert.equal(nextWeekdayArrival('09:00', new Date('2027-06-14T10:00:00Z')), '2027-06-16T07:00:00Z');
  assert.equal(nextWeekdayArrival('09:00', new Date('2027-06-01T10:00:00Z')), '2027-06-09T07:00:00Z');
  // Mercoledì 23/12 è feriale, il 30/12 anche; Natale cade di venerdì: nessun salto qui.
  assert.equal(nextWeekdayArrival('08:30', new Date('2026-12-22T10:00:00Z')), '2026-12-23T07:30:00Z');
});

test('transitTrip: chiede una volta, poi cache; servizio giù = null senza cache', async () => {
  resetTransit();
  const cachePath = join(tmpdir(), `transit-${Date.now()}.json`);
  const urls: string[] = [];
  const ok = (async (url: string) => {
    urls.push(String(url));
    return new Response(JSON.stringify({ itineraries: ITS }), { status: 200 });
  }) as typeof fetch;
  const from = { lat: 45.0553, lng: 7.6646 }, to = { lat: 45.0389, lng: 7.6476 };
  const c = { arrivo: '09:00', cambiMax: 1 };
  const now = new Date('2026-12-06T10:00:00Z');
  const t = await transitTrip(from, to, c, { fetchFn: ok, cachePath, delayMs: 0, now });
  assert.equal(t !== 'none' && t?.min, 20);
  assert.match(urls[0]!, /fromPlace=45\.0553%2C7\.6646&toPlace=45\.0389%2C7\.6476&time=2026-12-09T08%3A00%3A00Z&arriveBy=true/);
  await transitTrip(from, to, c, { fetchFn: ok, cachePath, delayMs: 0, now });
  assert.equal(urls.length, 1, 'seconda volta dalla cache');

  resetTransit();
  const down = (async () => new Response('x', { status: 503 })) as unknown as typeof fetch;
  const cache2 = join(tmpdir(), `transit-down-${Date.now()}.json`);
  assert.equal(await transitTrip(from, to, c, { fetchFn: down, cachePath: cache2, delayMs: 0, now }), null);
  const urls2: string[] = [];
  const ok2 = (async (url: string) => { urls2.push(url); return new Response(JSON.stringify({ itineraries: ITS }), { status: 200 }); }) as unknown as typeof fetch;
  const t2 = await transitTrip(from, to, c, { fetchFn: ok2, cachePath: cache2, delayMs: 0, now });
  assert.equal(t2 !== 'none' && t2?.min, 20);
  assert.equal(urls2.length, 1, 'dopo un errore si riprova');
});

test('area: fuori dal disegno resta se vicina a piedi o coi mezzi, entro le soglie (06/12)', () => {
  const ref = { label: 'CSI', address: 'C.so Unione Sovietica 216', lat: 45.0389, lng: 7.6476 };
  const commute = { aPiediMax: 30, mezziMax: 25, cambiMax: 1, arrivo: '09:00' };
  const AREA: [number, number][] = [[45.02, 7.63], [45.035, 7.63], [45.035, 7.65], [45.02, 7.65]];
  const p: Profile = {
    searches: [{ id: 'b', city: 'torino', label: 'Torino · bilocale', maxPrice: 700, minRooms: 2, maxRooms: 2, tipo: 'bilocale' }],
    zones: [{ city: 'torino', keep: [], avoid: [], area: { polygon: AREA }, riferimento: ref }],
    musts: [], notes: '', commute,
  };
  const geo = { lat: 45.0553, lng: 7.6646, precision: 'address' as const, source: 'geocode' as const };
  const rec = (over: Partial<StoredListing>): StoredListing => ({
    key: 'k', listing: { source: 'subito', id: '1', url: 'u', title: 'Bilocale', price: 600 },
    ai: null, fields: null, visionSummary: null, photos: [], channel: 'subito', firstSeen: '', lastSeen: '', status: 'new', notified: false,
    city: 'torino', geo, ...over,
  });
  const pair = transitKey(geo, ref, commute);
  assert.equal(checkRules(rec({}), p)?.rule, 'area', 'senza minuti: regola di prima');
  assert.equal(checkRules(rec({ transit: { min: 20, transfers: 0, lines: ['tram 10'], pair } }), p), null);
  assert.equal(checkRules(rec({ transit: { min: 31, transfers: 1, lines: ['bus 4'], pair } }), p)?.rule, 'area');
  assert.equal(checkRules(rec({ transit: { min: 20, transfers: 2, lines: [], pair } }), p)?.rule, 'area');
  assert.equal(checkRules(rec({ transit: { min: 20, transfers: 0, lines: [], pair: 'vecchia' } }), p)?.rule, 'area', 'viaggio di un\'altra posizione');
  assert.equal(checkRules(rec({ walk: { min: 25, m: 2000, pair: pairKey(geo, ref) } }), p), null);
  assert.deepEqual(checkRules(rec({ transit: { min: 20, transfers: 0, lines: [], pair } }), { ...p, commute: null }), checkRules(rec({}), p));
  assert.equal(withinCommute(commute, null, null), false);
});

test('transitTrip: «nessun percorso» è una risposta, si ricorda (diversa da servizio giù)', async () => {
  resetTransit();
  const cachePath = join(tmpdir(), `transit-none-${Date.now()}.json`);
  let calls = 0;
  const empty = (async () => { calls++; return new Response(JSON.stringify({ itineraries: [] }), { status: 200 }); }) as unknown as typeof fetch;
  const from = { lat: 45.1, lng: 7.6 }, to = { lat: 45.0389, lng: 7.6476 };
  const c = { arrivo: '09:00', cambiMax: 1 };
  const now = new Date('2026-12-06T10:00:00Z');
  assert.equal(await transitTrip(from, to, c, { fetchFn: empty, cachePath, delayMs: 0, now }), 'none');
  assert.equal(await transitTrip(from, to, c, { fetchFn: empty, cachePath, delayMs: 0, now }), 'none');
  assert.equal(calls, 1);
});

test('transitListings: prima i fuori area più vicini, «nessun percorso» non si richiede, i lontanissimi no', async () => {
  const { transitListings } = await import('../src/core/pipeline.js');
  const { ListingStore } = await import('../src/core/store.js');
  const dir = await mkdtemp(join(tmpdir(), 'hf-transit-'));
  try {
    const store = await ListingStore.load(join(dir, 'listings.json'));
    const ref = { label: 'CSI', address: 'x', lat: 45.0389, lng: 7.6476 };
    const commute = { aPiediMax: 30, mezziMax: 25, cambiMax: 1, arrivo: '09:00' };
    const p: Profile = { searches: [], zones: [{ city: 'torino', keep: [], avoid: [], riferimento: ref }], musts: [], notes: '', commute };
    const add = (id: string, lat: number, walkMin: number) => {
      const r = store.upsert({ source: 'subito', id, url: id, title: id, price: 600 }, '2026-12-06T10:00:00Z');
      r.city = 'torino';
      r.geo = { lat, lng: 7.6476, precision: 'address', source: 'geocode' };
      r.walk = { min: walkMin, m: walkMin * 80, pair: 'x' };
      r.status = 'dismissed';
      r.auto = { rule: 'area', reason: 'fuori', at: '' };
      return r;
    };
    add('lontano', 45.0389 + 0.2, 300); // ~22 km: niente richiesta
    add('medio', 45.0389 + 0.04, 60);
    add('vicino', 45.0389 + 0.03, 45);
    const visibile = add('visibile', 45.0389 + 0.025, 33); // in lista, oltre i 30 min a piedi: il voto dipende dai mezzi
    visibile.status = 'new';
    delete visibile.auto;
    const asked: number[] = [];
    const fake = async (from: { lat: number }) => { asked.push(from.lat); return 'none' as const; };
    await transitListings(store, p, () => {}, 'subito', fake);
    assert.deepEqual(asked.map((x) => Math.round((x - 45.0389) * 1000)), [25, 30, 40], 'visibile oltre soglia, poi fuori area vicino, poi medio; lontano escluso');
    assert.ok(store.get('subito:vicino')?.transitNone);
    asked.length = 0;
    await transitListings(store, p, () => {}, 'subito', fake);
    assert.equal(asked.length, 0, '«nessun percorso» ricordato');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('bestItinerary: un bus extraurbano lo dice (06/12: 1511 Torino–Giaveno)', () => {
  const its = [{ duration: 840, transfers: 0, legs: [{ mode: 'WALK' }, { mode: 'BUS', routeShortName: '1511', agencyName: 'GTT Servizio Extraurbano' }, { mode: 'WALK' }] }];
  assert.deepEqual(bestItinerary(its, 1)?.lines, ['bus 1511 (extraurbano)']);
});
