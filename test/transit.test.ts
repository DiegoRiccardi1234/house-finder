import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bestItinerary, isPreferredLine, itineraryOptions, nextWeekdayArrival, pickItinerary, resetTransit, savesOutsideArea, transitKey, transitLabel, transitTrip, withinCommute } from '../src/core/transit.js';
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
  // Il tram 10 diretto (22 min) vince sul 4N + 14 col cambio (20 min): 2 minuti valgono un cambio in meno.
  assert.equal(t !== 'none' && t?.min, 22);
  assert.match(urls[0]!, /numItineraries=10/);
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
  assert.equal(t2 !== 'none' && t2?.min, 22);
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

// Risposta vera di Transitous del 09/12 (Crocetta 45.0545,7.6610 → CSI), ridotta ai campi usati.
const CROCETTA = [
  { duration: 900, transfers: 0, legs: [{ mode: 'WALK' }, { mode: 'BUS', routeShortName: '1511', agencyName: 'GTT Servizio Extraurbano' }, { mode: 'WALK' }] },
  { duration: 1500, transfers: 0, legs: [{ mode: 'WALK' }, { mode: 'TRAM', routeShortName: '10' }, { mode: 'WALK' }] },
  { duration: 1440, transfers: 0, legs: [{ mode: 'WALK' }, { mode: 'BUS', routeShortName: '4N' }, { mode: 'WALK' }] },
  { duration: 1260, transfers: 1, legs: [{ mode: 'WALK' }, { mode: 'BUS', routeShortName: '42' }, { mode: 'BUS', routeShortName: '4N' }, { mode: 'WALK' }] },
  { duration: 1530, transfers: 0, legs: [{ mode: 'WALK' }, { mode: 'TRAM', routeShortName: '10' }, { mode: 'WALK' }] },
];

test('itineraryOptions: tutti i percorsi, uno per combinazione di linee, extraurbani segnati', () => {
  const o = itineraryOptions(CROCETTA);
  assert.equal(o.length, 4, 'il tram 10 due volte conta una volta');
  assert.deepEqual(o[0], { min: 15, transfers: 0, lines: ['bus 1511 (extraurbano)'], extra: true });
  assert.equal(o.find((x) => x.lines[0] === 'tram 10')?.min, 25, 'del tram 10 resta il più rapido');
});

test('pickItinerary: linee preferite dirette prima, extraurbani esclusi a richiesta, diretto entro 10 min', () => {
  const o = itineraryOptions(CROCETTA);
  const base = { arrivo: '09:00', cambiMax: 1, mezziMax: 25 };
  // Come prima della 1.11: il più rapido, anche extraurbano.
  assert.deepEqual(pickItinerary(o, base), { min: 15, transfers: 0, lines: ['bus 1511 (extraurbano)'] });
  // Senza extraurbani: il 42 + 4N (21 min, 1 cambio) perde col 4N diretto (24 min).
  assert.deepEqual(pickItinerary(o, { ...base, escludiExtraurbani: true }), { min: 24, transfers: 0, lines: ['bus 4N'] });
  // Col tram 10 preferito: vince lui, segnato.
  assert.deepEqual(pickItinerary(o, { ...base, escludiExtraurbani: true, lineePreferite: ['tram 10'] }), { min: 25, transfers: 0, lines: ['tram 10'], preferita: true });
  // Preferita oltre il tempo massimo: non vale come preferita.
  assert.equal(pickItinerary(o, { ...base, mezziMax: 20, lineePreferite: ['10'] })?.preferita, undefined);
  // Diretto molto più lento del cambio: vince il cambio.
  const slow = itineraryOptions([
    { duration: 600, transfers: 1, legs: [{ mode: 'BUS', routeShortName: '1' }, { mode: 'BUS', routeShortName: '2' }] },
    { duration: 1500, transfers: 0, legs: [{ mode: 'BUS', routeShortName: '3' }] },
  ]);
  assert.equal(pickItinerary(slow, base)?.min, 10);
  assert.equal(pickItinerary([], base), null);
  assert.equal(pickItinerary(o, { ...base, cambiMax: 0, escludiExtraurbani: true, lineePreferite: ['99'] })?.lines[0], 'bus 4N');
});

test('isPreferredLine: «10» vale per qualunque mezzo, «tram 10» solo per il tram', () => {
  assert.equal(isPreferredLine('tram 10', ['10']), true);
  assert.equal(isPreferredLine('bus 10', ['tram 10']), false);
  assert.equal(isPreferredLine('Tram 10', ['tram  10'.replace(/\s+/g, ' ')]), true);
  assert.equal(isPreferredLine('bus 1511 (extraurbano)', ['1511']), true);
  assert.equal(isPreferredLine('bus 101', ['10']), false);
  assert.equal(isPreferredLine('tram 10', undefined), false);
});

test('savesOutsideArea: con «piedi-o-preferite» fuori area salvano solo i piedi o una preferita diretta', () => {
  const c = { aPiediMax: 30, mezziMax: 25, cambiMax: 1, arrivo: '09:00' };
  const strict = { ...c, fuoriArea: 'piedi-o-preferite' as const, lineePreferite: ['tram 10'] };
  const bus = { min: 20, transfers: 0, lines: ['bus 4N'], pair: 'p' };
  const tram = { min: 24, transfers: 0, lines: ['tram 10'], pair: 'p', preferita: true };
  assert.equal(savesOutsideArea(c, null, bus), true, 'default: come prima');
  assert.equal(savesOutsideArea(strict, null, bus), false);
  assert.equal(savesOutsideArea(strict, null, tram), true);
  assert.equal(savesOutsideArea(strict, 28, null), true, 'a piedi entro la soglia');
  assert.equal(savesOutsideArea(strict, null, { ...tram, min: 30 }), false);
});

test('transitKey: cambia con linee preferite ed extraurbani; la cache resta per i punti', async () => {
  const from = { lat: 45.0545, lng: 7.661 }, to = { lat: 45.0382, lng: 7.6523 };
  const base = { arrivo: '09:00', cambiMax: 1, mezziMax: 25 };
  assert.notEqual(transitKey(from, to, base), transitKey(from, to, { ...base, lineePreferite: ['tram 10'] }));
  assert.notEqual(transitKey(from, to, base), transitKey(from, to, { ...base, escludiExtraurbani: true }));
  resetTransit();
  const cachePath = join(tmpdir(), `transit-v2-${Date.now()}.json`);
  let calls = 0;
  const ok = (async () => { calls++; return new Response(JSON.stringify({ itineraries: CROCETTA }), { status: 200 }); }) as unknown as typeof fetch;
  const now = new Date('2026-12-09T10:00:00Z');
  const a = await transitTrip(from, to, base, { fetchFn: ok, cachePath, delayMs: 0, now });
  const b = await transitTrip(from, to, { ...base, escludiExtraurbani: true, lineePreferite: ['10'] }, { fetchFn: ok, cachePath, delayMs: 0, now });
  assert.equal(calls, 1, 'cambiare le scelte non richiede la rete');
  assert.equal(a !== 'none' && a?.lines[0], 'bus 1511 (extraurbano)');
  assert.equal(b !== 'none' && b?.preferita, true);
  assert.notEqual(a !== 'none' && a?.pair, b !== 'none' && b?.pair);
  // Solo extraurbani e li escludi: «nessun percorso».
  const onlyX = { lat: 45.06, lng: 7.6 };
  const okX = (async () => new Response(JSON.stringify({ itineraries: [CROCETTA[0]] }), { status: 200 })) as unknown as typeof fetch;
  assert.equal(await transitTrip(onlyX, to, { ...base, escludiExtraurbani: true }, { fetchFn: okX, cachePath, delayMs: 0, now }), 'none');
});

test('cache: le voci di prima della 1.11 (solo il percorso scelto) si ignorano', async () => {
  const { writeFile } = await import('node:fs/promises');
  resetTransit();
  const cachePath = join(tmpdir(), `transit-old-${Date.now()}.json`);
  const from = { lat: 45.0545, lng: 7.661 }, to = { lat: 45.0382, lng: 7.6523 };
  await writeFile(cachePath, JSON.stringify({ '45.0545,7.6610>45.0382,7.6523@09:00/1': { r: { min: 15, transfers: 0, lines: ['bus 1511'] }, at: '2026-12-08T10:00:00Z' } }));
  let calls = 0;
  const ok = (async () => { calls++; return new Response(JSON.stringify({ itineraries: CROCETTA }), { status: 200 }); }) as unknown as typeof fetch;
  await transitTrip(from, to, { arrivo: '09:00', cambiMax: 1 }, { fetchFn: ok, cachePath, delayMs: 0, now: new Date('2026-12-09T10:00:00Z') });
  assert.equal(calls, 1);
});
