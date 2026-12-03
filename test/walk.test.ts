import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { minutesOf, pairKey, resetWalker, walkMeters } from '../src/core/walk.js';
import { walkListings } from '../src/core/pipeline.js';
import { queryListings, walkOf } from '../src/server/listingQuery.js';
import type { StoredListing, ListingStore } from '../src/core/store.js';
import type { Profile } from '../src/config/profile.js';
import type { GeoPoint } from '../src/core/types.js';

const CSI = { lat: 45.03822, lng: 7.65225 };
const P: Profile = {
  searches: [{ id: 'b', city: 'torino', label: 'Torino · bilocale', maxPrice: 700 }],
  zones: [{ city: 'torino', keep: [], avoid: [], riferimento: { label: 'Lavoro', address: 'CSI', ...CSI } }],
  musts: [], notes: '',
};
const street = (lat: number, lng: number, precision: GeoPoint['precision'] = 'street'): GeoPoint => ({ lat, lng, precision, source: 'geocode' });

function row(id: string, over: Partial<StoredListing> = {}): StoredListing {
  return {
    key: `x:${id}`,
    listing: { source: 'x', id, url: `u${id}`, title: `Casa ${id}`, price: 600 },
    ai: { score: 50, verdict: '', pros: [], cons: [], worthVisit: false },
    fields: null, visionSummary: null, photos: [], channel: 'subito', firstSeen: '2026-12-03T10:00:00.000Z', lastSeen: '',
    status: 'new', notified: false, city: 'torino', ...over,
  };
}
const fakeStore = (rows: StoredListing[]) => ({ all: () => rows }) as unknown as ListingStore;

/** Risposta di routing.openstreetmap.de come vista dal vivo il 03/12 (CSI → via Barrili: 1390,7 m). */
const osrm = (distance: number) => new Response(JSON.stringify({ code: 'Ok', routes: [{ distance, duration: 1126.5 }] }), { status: 200 });

async function tempCache() {
  const dir = await mkdtemp(join(tmpdir(), 'hf-walk-'));
  return { dir, path: join(dir, 'walkcache.json') };
}

test('walkMeters: chiede le coordinate in ordine lng,lat, salva in cache e non richiede di nuovo', async () => {
  resetWalker();
  const { dir, path } = await tempCache();
  const urls: string[] = [];
  const fetchFn = (async (url: string) => { urls.push(String(url)); return osrm(1390.7); }) as typeof fetch;
  try {
    const from = { lat: 45.048, lng: 7.662 };
    assert.equal(await walkMeters(from, CSI, { fetchFn, cachePath: path, delayMs: 0 }), 1391);
    assert.equal(await walkMeters(from, CSI, { fetchFn, cachePath: path, delayMs: 0 }), 1391);
    assert.equal(urls.length, 1);
    assert.match(urls[0]!, /\/7\.662,45\.048;7\.65225,45\.03822\?overview=false$/);
    assert.ok(JSON.parse(await readFile(path, 'utf8'))[pairKey(from, CSI)]);
    assert.equal(minutesOf(1391), 17); // metri / 80
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('walkMeters: servizio giù = null senza cache (si riprova), NoRoute = null in cache, mai eccezioni', async () => {
  resetWalker();
  const { dir, path } = await tempCache();
  let calls = 0;
  const down = (async () => { calls++; throw new Error('ECONNRESET'); }) as typeof fetch;
  const noRoute = (async () => { calls++; return new Response(JSON.stringify({ code: 'NoRoute' }), { status: 200 }); }) as typeof fetch;
  try {
    assert.equal(await walkMeters({ lat: 45.1, lng: 7.6 }, CSI, { fetchFn: down, cachePath: path, delayMs: 0 }), null);
    assert.equal(await walkMeters({ lat: 45.1, lng: 7.6 }, CSI, { fetchFn: down, cachePath: path, delayMs: 0 }), null);
    assert.equal(calls, 2); // non messo in cache
    assert.equal(await walkMeters({ lat: 45.2, lng: 7.6 }, CSI, { fetchFn: noRoute, cachePath: path, delayMs: 0 }), null);
    assert.equal(await walkMeters({ lat: 45.2, lng: 7.6 }, CSI, { fetchFn: noRoute, cachePath: path, delayMs: 0 }), null);
    assert.equal(calls, 3); // NoRoute è una risposta: in cache
    const http500 = (async () => new Response('x', { status: 500 })) as typeof fetch;
    assert.equal(await walkMeters({ lat: 45.3, lng: 7.6 }, CSI, { fetchFn: http500, cachePath: path, delayMs: 0 }), null);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('walkListings: solo visibili con via o civico; si rifà solo se posizione o riferimento cambiano', async () => {
  const asked: string[] = [];
  const walk = async (from: GeoPoint) => { asked.push(`${from.lat}`); return 800; };
  const a = row('a', { geo: street(45.04, 7.65) });
  const quartiere = row('q', { geo: street(45.05, 7.66, 'zone') });
  const scartato = row('s', { geo: street(45.06, 7.66), status: 'dismissed' });
  const rows = [a, quartiere, scartato];
  await walkListings(fakeStore(rows), P, () => {}, 'test', walk);
  assert.deepEqual(asked, ['45.04']);
  assert.deepEqual(a.walk, { m: 800, min: 10, pair: pairKey(a.geo!, CSI) });
  assert.equal(quartiere.walk, undefined);
  await walkListings(fakeStore(rows), P, () => {}, 'test', walk);
  assert.equal(asked.length, 1); // stessa coppia: niente richiesta
  a.geo = street(45.041, 7.65);
  await walkListings(fakeStore(rows), P, () => {}, 'test', walk);
  assert.equal(asked.length, 2); // posizione cambiata
  a.geo = street(45.041, 7.65, 'zone');
  await walkListings(fakeStore(rows), P, () => {}, 'test', walk);
  assert.equal(a.walk, null); // solo quartiere: i minuti vecchi spariscono
  assert.equal(await walkListings(fakeStore(rows), P, () => {}, 'test', false), 0);
});

test('minuti a piedi in lettura: percorso vero se è della coppia di adesso, altrimenti stima dichiarata', () => {
  const geo = street(45.048, 7.662);
  const vero = row('v', { geo, walk: { m: 1391, min: 17, pair: pairKey(geo, CSI) } });
  const vecchio = row('o', { geo, walk: { m: 400, min: 5, pair: 'altra coppia' } });
  const quartiere = row('z', { geo: street(45.048, 7.662, 'zone') });
  assert.deepEqual(walkOf(vero, P), { min: 17, estimated: false });
  const stima = walkOf(vecchio, P)!;
  assert.equal(stima.estimated, true);
  assert.ok(stima.min >= 18 && stima.min <= 22, `stima ${stima.min}`); // ~1,33 km × 1,3 / 80
  assert.equal(walkOf(quartiere, P)!.estimated, true);
  assert.equal(walkOf(row('n'), P), null);
});

test('filtro e ordine per minuti a piedi; chi non ha posizione segue withoutGeo', () => {
  // Vicino in linea d'aria ma con il fiume in mezzo (percorso lungo) contro uno più lontano e diretto.
  const geoFiume = street(45.035, 7.66);
  const fiume = row('f', { geo: geoFiume, walk: { m: 2400, min: 30, pair: pairKey(geoFiume, CSI) } });
  const geoDiretto = street(45.045, 7.645);
  const diretto = row('d', { geo: geoDiretto, walk: { m: 1200, min: 15, pair: pairKey(geoDiretto, CSI) } });
  const ignoto = row('i');
  const all = [fiume, diretto, ignoto];
  assert.deepEqual(queryListings(all, { sort: 'distance' }, P).map((r) => r.key), ['x:d', 'x:f', 'x:i']);
  assert.deepEqual(queryListings(all, { maxWalk: '20' }, P).map((r) => r.key).sort(), ['x:d', 'x:i']);
  assert.deepEqual(queryListings(all, { maxWalk: '20', withoutGeo: '0' }, P).map((r) => r.key), ['x:d']);
  const view = queryListings(all, {}, P).find((r) => r.key === 'x:d')!;
  assert.equal(view.walkMin, 15);
  assert.equal(view.walkEstimated, false);
});
