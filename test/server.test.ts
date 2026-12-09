import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ListingStore } from '../src/core/store.js';
import { createApp } from '../src/server/app.js';
import { RunManager, RunBusyError, type SseEvent } from '../src/server/runManager.js';
import type { RunSummary } from '../src/core/pipeline.js';
import type { Listing } from '../src/core/types.js';

function L(id: string, over: Partial<Listing> = {}): Listing {
  return { source: 'immobiliare', id, url: `https://immobiliare.it/annunci/${id}`, title: `Casa ${id}`, price: 600, ...over };
}

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'tc-srv-'));
  const store = await ListingStore.load(join(dir, 'listings.json'));
  const now = '2026-07-13T00:00:00.000Z';
  store.upsert(L('1', { zone: 'Crocetta' }), now, { channel: 'email', ai: { score: 90, verdict: 'ottima', pros: [], cons: [], worthVisit: true } });
  store.upsert(L('2', { source: 'subito', url: 'https://subito.it/x-2.htm', price: 400 }), now, { channel: 'subito', ai: { score: 40, verdict: 'meh', pros: [], cons: [], worthVisit: false } });
  await store.save();
  const paths = { criteria: join(dir, 'criteria.md'), searches: join(dir, 'searches.json'), facebook: join(dir, 'facebook.json') };
  const app = createApp({ store, profileConfigured: () => true, runPipeline: async () => ({ runId: 'r', channels: [], results: [], startedAt: '', finishedAt: '' }), configPaths: paths });
  return { dir, store, app, paths };
}

test('GET /api/listings: tutti + filtri + sort', async () => {
  const { dir, app } = await setup();
  const all = await request(app).get('/api/listings');
  assert.equal(all.status, 200);
  assert.equal(all.body.length, 2);
  assert.equal(all.body[0].key, 'immobiliare:1'); // sort default = score desc

  const onlyEmail = await request(app).get('/api/listings?channel=email');
  assert.equal(onlyEmail.body.length, 1);
  assert.equal(onlyEmail.body[0].channel, 'email');

  const highScore = await request(app).get('/api/listings?minScore=50');
  assert.equal(highScore.body.length, 1);
  assert.equal(highScore.body[0].ai.score, 90);

  const byPrice = await request(app).get('/api/listings?sort=price');
  assert.equal(byPrice.body[0].listing.price, 400);
  await rm(dir, { recursive: true, force: true });
});

test('solo locale: Host di un altro dominio o Origin di un altro sito vengono rifiutati', async () => {
  const { dir, app } = await setup();
  // DNS rebinding: la pagina di un sito fa risolvere il suo dominio a 127.0.0.1.
  const rebinding = await request(app).get('/api/listings').set('Host', 'evil.example:3987');
  assert.equal(rebinding.status, 403);
  // Una pagina di un altro sito che prova a modificare la config.
  const cross = await request(app).post('/api/listings/rules').set('Origin', 'https://evil.example').send({});
  assert.equal(cross.status, 403);
  // La nostra UI (stessa origine o Vite in sviluppo su un'altra porta locale) passa.
  assert.equal((await request(app).get('/api/listings').set('Host', 'localhost:3987')).status, 200);
  assert.equal((await request(app).get('/api/listings').set('Origin', 'http://localhost:5173')).status, 200);
  await rm(dir, { recursive: true, force: true });
});

test('handler async che fallisce (anche in un router figlio): 500 JSON, nessun reject sfuggito', async () => {
  const { default: express, Router } = await import('express');
  const { catchAsyncRoutes } = await import('../src/server/app.js');
  const app = express();
  const child = Router();
  child.get('/boom', async () => { throw new Error('file rotto'); });
  app.use('/api', child);
  app.get('/top', async () => { throw new Error('altro'); });
  app.use((_e: unknown, _q: unknown, res: import('express').Response, _n: unknown) => { res.status(500).json({ error: 'errore interno' }); });
  catchAsyncRoutes(app);
  let sfuggiti = 0;
  const onRej = () => { sfuggiti++; };
  process.on('unhandledRejection', onRej);
  try {
    assert.equal((await request(app).get('/api/boom')).status, 500);
    assert.equal((await request(app).get('/top')).status, 500);
    await new Promise((r) => setImmediate(r));
    assert.equal(sfuggiti, 0);
  } finally {
    process.off('unhandledRejection', onRej);
  }
});

test('GET /api/meta: i canali scraper seguono la presenza dei browser', async () => {
  const { dir, app } = await setup();
  const res = await request(app).get('/api/meta');
  assert.equal(res.status, 200);
  assert.equal(typeof res.body.browsersInstalled, 'boolean');

  // Senza binari Playwright gli scraper fallirebbero al primo click: `available` deve dirlo,
  // e quando è false serve una `reason` che spieghi come rimediare.
  for (const id of ['subito', 'immobiliare', 'idealista']) {
    const ch = res.body.channels.find((c: { id: string }) => c.id === id);
    assert.equal(ch.available, res.body.browsersInstalled, `canale ${id}`);
    if (!ch.available) assert.match(ch.reason, /browser mancanti/);
  }
  // Facebook richiede ENTRAMBI: browser e sessione salvata (che sulla macchina di sviluppo può
  // esistere davvero, quindi si verifica la relazione, non un valore fisso).
  const fb = res.body.channels.find((c: { id: string }) => c.id === 'facebook');
  assert.equal(fb.available, res.body.browsersInstalled && res.body.fbSessionExists);
  if (!fb.available) assert.ok(fb.reason.length > 0);
  await rm(dir, { recursive: true, force: true });
});

test('filtro Facebook: include canale corrente e due varianti storiche, coerente con stats', async () => {
  const { dir, app, store } = await setup();
  try {
    for (const [i, channel] of ['facebook', 'fb-group', 'fb-marketplace'].entries()) {
      store.upsert(L(`fb${i}`, { source: i === 2 ? 'fb-marketplace' : 'fb-group' }), 'T', { channel });
    }
    const filtered = await request(app).get('/api/listings?channel=facebook');
    assert.equal(filtered.status, 200);
    assert.deepEqual(filtered.body.map((r: { channel: string }) => r.channel).sort(), ['facebook', 'fb-group', 'fb-marketplace']);
    const stats = await request(app).get('/api/stats');
    assert.equal(stats.body.byChannel.facebook + stats.body.byChannel['fb-group'] + stats.body.byChannel['fb-marketplace'], filtered.body.length);
    assert.equal((await request(app).get('/api/listings?channel=email')).body.length, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

for (const operation of ['reset', 'refilter', 'status'] as const) {
  test(`API ${operation}: fallimento save ripristina RAM e il successivo save conserva i dati`, async (t) => {
    const { dir, app, store } = await setup();
    try {
      store.upsert(L('garage', { title: 'Garage posto auto' }), 'T');
      await store.save();
      const before = store.checkpoint();
      const realSave = store.save.bind(store);
      let calls = 0;
      t.mock.method(store, 'save', async () => {
        if (++calls === 1) throw new Error('disco pieno');
        await realSave();
      });
      const response = operation === 'status'
        ? await request(app).patch('/api/listings/immobiliare:1/status').send({ status: 'favorite' })
        : await request(app).post(`/api/listings/${operation}`).send({});
      assert.equal(response.status, 500);
      assert.deepEqual(store.checkpoint(), before);
      assert.deepEqual((await ListingStore.load(join(dir, 'listings.json'))).checkpoint(), before);
      await store.save();
      assert.deepEqual((await ListingStore.load(join(dir, 'listings.json'))).checkpoint(), before);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
}

test('scansione e aggiornamento attendono anche le mutazioni archivio pendenti', async (t) => {
  const { dir, store } = await setup();
  let release: () => void = () => {};
  let entered: () => void = () => {};
  const saving = new Promise<void>((r) => { entered = r; });
  const pending = new Promise<void>((r) => { release = r; });
  const realSave = store.save.bind(store);
  t.mock.method(store, 'save', async () => { entered(); await pending; await realSave(); });
  let runs = 0;
  const app = createApp({ store, profileConfigured: () => true, runPipeline: async () => {
    runs++;
    return { runId: 'r', channels: [], results: [], startedAt: '', finishedAt: '' };
  } });
  const patch = request(app).patch('/api/listings/immobiliare:1/status').send({ status: 'favorite' }).then((res) => res);
  try {
    await saving;
    assert.equal(app.locals.isRunRunning(), true);
    const busy = await request(app).post('/api/runs').send({ channels: ['email'] });
    assert.equal(busy.status, 409);
    assert.equal(busy.body.code, 'ARCHIVE_BUSY');
    assert.equal(runs, 0);
    release();
    assert.equal((await patch).status, 200);
    assert.equal((await request(app).post('/api/runs').send({ channels: ['email'] })).status, 202);
    assert.equal(runs, 1);
  } finally {
    release();
    await patch;
    await rm(dir, { recursive: true, force: true });
  }
});

test('PATCH status: persiste, 404 senza scrivere, 400', async (t) => {
  const { dir, app, store } = await setup();
  const ok = await request(app).patch('/api/listings/immobiliare:1/status').send({ status: 'favorite' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.status, 'favorite');

  const reloaded = await ListingStore.load(join(dir, 'listings.json'));
  assert.equal(reloaded.get('immobiliare:1')?.status, 'favorite');

  const save = t.mock.method(store, 'save', async () => { throw new Error('non deve salvare'); });
  const notFound = await request(app).patch('/api/listings/nope:0/status').send({ status: 'favorite' });
  assert.equal(notFound.status, 404);
  assert.equal(save.mock.callCount(), 0);

  const bad = await request(app).patch('/api/listings/immobiliare:1/status').send({ status: 'boh' });
  assert.equal(bad.status, 400);
  await rm(dir, { recursive: true, force: true });
});

test('POST /api/listings/reset: svuota archivio', async () => {
  const { dir, app } = await setup();
  const before = await request(app).get('/api/listings');
  assert.equal(before.body.length, 2);
  const reset = await request(app).post('/api/listings/reset').send({});
  assert.equal(reset.status, 200);
  assert.equal(reset.body.cleared, 2);
  // Senza Content-Type application/json → rifiutato (guard anti-CSRF).
  assert.equal((await request(app).post('/api/listings/reset')).status, 415);
  const after = await request(app).get('/api/listings');
  assert.equal(after.body.length, 0);
  await rm(dir, { recursive: true, force: true });
});

test('config searches: round-trip + validazione', async () => {
  const { dir, app } = await setup();
  const good = [{ id: 'torino-bilocale', city: 'torino', label: 'Torino bilo', maxPrice: 700, minRooms: 2 }];
  const put = await request(app).put('/api/config/searches').send(good);
  assert.equal(put.status, 200);
  const get = await request(app).get('/api/config/searches');
  assert.deepEqual(get.body, good);

  const bad = await request(app).put('/api/config/searches').send([{ id: 'x', city: 'milano', label: 'no', maxPrice: -1 }]);
  assert.equal(bad.status, 400);
  await rm(dir, { recursive: true, force: true });
});

test('config criteria: round-trip', async () => {
  const { dir, app } = await setup();
  await request(app).put('/api/config/criteria').send({ content: 'CITTA: Torino' });
  const get = await request(app).get('/api/config/criteria');
  assert.equal(get.body.content, 'CITTA: Torino');
  await rm(dir, { recursive: true, force: true });
});

test('POST /api/runs: 202 + 409 se occupato', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tc-run-'));
  const store = await ListingStore.load(join(dir, 'listings.json'));
  let release: (s: RunSummary) => void = () => {};
  const pending = new Promise<RunSummary>((r) => (release = r));
  const app = createApp({ store, profileConfigured: () => true, runPipeline: () => pending });

  const first = await request(app).post('/api/runs').send({ channels: ['email'] });
  assert.equal(first.status, 202);
  assert.ok(first.body.runId);

  const second = await request(app).post('/api/runs').send({ channels: ['email'] });
  assert.equal(second.status, 409);

  const badBody = await request(app).post('/api/runs').send({ channels: [] });
  assert.equal(badBody.status, 400);

  release({ runId: 'x', channels: ['email'], results: [], startedAt: '', finishedAt: '' });
  await pending;
  await rm(dir, { recursive: true, force: true });
});

test('primo avvio: canali indisponibili e API rifiuta run senza chiamare la pipeline', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tc-no-profile-'));
  try {
    const store = await ListingStore.load(join(dir, 'listings.json'));
    let called = false;
    const app = createApp({ store, profileConfigured: () => false, runPipeline: async () => {
      called = true;
      throw new Error('non deve partire');
    } });
    const meta = await request(app).get('/api/meta');
    assert.ok(meta.body.channels.every((c: { available: boolean; reason: string }) => !c.available && c.reason.includes('ricerca non configurata')));
    const run = await request(app).post('/api/runs').send({ channels: ['subito'] });
    assert.equal(run.status, 400);
    assert.equal(run.body.code, 'PROFILE_NOT_CONFIGURED');
    assert.equal(called, false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('endpoint distruttivi: 409 mentre una run è in corso', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tc-guard-'));
  const store = await ListingStore.load(join(dir, 'listings.json'));
  let release: (s: RunSummary) => void = () => {};
  const pending = new Promise<RunSummary>((r) => (release = r));
  const app = createApp({ store, profileConfigured: () => true, runPipeline: () => pending });

  const started = await request(app).post('/api/runs').send({ channels: ['email'] });
  assert.equal(started.status, 202);

  assert.equal((await request(app).post('/api/listings/reset').send({})).status, 409);
  assert.equal((await request(app).post('/api/listings/refilter').send({})).status, 409);
  assert.equal((await request(app).patch('/api/listings/immobiliare:1/status').send({ status: 'favorite' })).status, 409);
  assert.equal((await request(app).put('/api/config/criteria').send({ content: 'X' })).status, 409);

  release({ runId: 'x', channels: ['email'], results: [], startedAt: '', finishedAt: '' });
  await pending;
  // A run finita l'endpoint torna disponibile.
  assert.equal((await request(app).post('/api/listings/reset').send({})).status, 200);
  await rm(dir, { recursive: true, force: true });
});

test('RunManager: guardia busy + replay buffer + done', async () => {
  const rm = new RunManager();
  const events: Array<{ type: string }> = [];
  let release: (s: RunSummary) => void = () => {};
  const pending = new Promise<RunSummary>((r) => (release = r));
  const id = rm.start(['email'], (log) => {
    log('ciao');
    return pending;
  });
  assert.ok(id);
  assert.equal(rm.isRunning, true);
  assert.throws(() => rm.start(['email'], async () => ({ runId: '', channels: [], results: [], startedAt: '', finishedAt: '' })), RunBusyError);

  rm.subscribe((e) => events.push(e)); // replay del buffer
  assert.deepEqual(events[0], { type: 'log', line: 'ciao' });

  release({ runId: 'x', channels: ['email'], results: [], startedAt: '', finishedAt: '' });
  await pending;
  await new Promise((r) => setImmediate(r));
  assert.equal(rm.isRunning, false);
  assert.ok(events.some((e) => e.type === 'done'));
});

test('RunManager: due schede e riconnessione ricevono stato corrente, anche dentro done', async () => {
  const manager = new RunManager();
  const first: SseEvent[] = [];
  const second: SseEvent[] = [];
  manager.subscribe((e) => {
    first.push(e);
    if (e.type === 'done') assert.deepEqual(manager.status(), {
      running: false, runId: null, channels: [], startedAt: null, stopping: false, summary: e.summary,
    });
  });
  assert.deepEqual(first, [{ type: 'state', status: manager.status() }]);
  let release: (s: RunSummary) => void = () => {};
  const pending = new Promise<RunSummary>((r) => { release = r; });
  const id = manager.start(['facebook'], (log) => { log('raccolta'); return pending; });
  const started = first.find((e) => e.type === 'state' && e.status.running);
  assert.ok(started?.type === 'state');
  assert.equal(started.status.runId, id);
  assert.equal(started.status.summary, null);
  manager.subscribe((e) => second.push(e));
  assert.deepEqual(second.map((e) => e.type), ['log', 'state']);
  assert.deepEqual(second.at(-1), { type: 'state', status: manager.status() });
  const summary: RunSummary = { runId: id, channels: ['facebook'], results: [], startedAt: 'T', finishedAt: 'T2' };
  release(summary);
  await pending;
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(first.at(-1), { type: 'state', status: manager.status() });
  assert.deepEqual(second.at(-1), first.at(-1));
  assert.equal(manager.status().running, false);
  const reconnected: SseEvent[] = [];
  manager.subscribe((e) => reconnected.push(e));
  assert.equal(reconnected.filter((e) => e.type === 'state').length, 1, 'nessuno stato vecchio nel replay');
  assert.deepEqual(reconnected.at(-1), { type: 'state', status: manager.status() });
});

test('RunManager.stop: segnale alla run in corso, stato «mi fermo», niente da fermare = false', async () => {
  const manager = new RunManager();
  assert.equal(manager.stop(), false, 'nessuna run');
  let signal: AbortSignal | undefined;
  let release: (s: RunSummary) => void = () => {};
  const pending = new Promise<RunSummary>((r) => { release = r; });
  manager.start(['subito'], (_log, s) => { signal = s; return pending; });
  const events: SseEvent[] = [];
  manager.subscribe((e) => events.push(e));
  assert.equal(signal?.aborted, false);
  assert.equal(manager.status().stopping, false);
  assert.equal(manager.stop(), true);
  assert.equal(manager.stop(), true, 'secondo clic: nessun errore, nessuna riga doppia');
  assert.equal(signal?.aborted, true);
  assert.equal(manager.status().stopping, true);
  assert.equal(events.filter((e) => e.type === 'log' && /Mi fermo/.test(e.line)).length, 1);
  assert.ok(events.some((e) => e.type === 'state' && e.status.stopping));
  release({ runId: 'x', channels: ['subito'], results: [], startedAt: '', finishedAt: '', stopped: true });
  await pending;
  await new Promise((r) => setImmediate(r));
  assert.equal(manager.status().stopping, false);
  assert.equal(manager.stop(), false, 'finita: niente da fermare');
});

test('POST /api/runs/stop: 409 senza scansione; 202 e segnale alla pipeline durante', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tc-stop-'));
  try {
    const store = await ListingStore.load(join(dir, 'listings.json'));
    let signal: AbortSignal | undefined;
    let release: (s: RunSummary) => void = () => {};
    const pending = new Promise<RunSummary>((r) => (release = r));
    const app = createApp({ store, profileConfigured: () => true, runPipeline: (_c, opts) => { signal = opts.signal; return pending; } });
    assert.equal((await request(app).post('/api/runs/stop').send({})).status, 409);
    assert.equal((await request(app).post('/api/runs').send({ channels: ['subito'] })).status, 202);
    assert.equal(signal?.aborted, false);
    const stop = await request(app).post('/api/runs/stop').send({});
    assert.equal(stop.status, 202);
    assert.equal(signal?.aborted, true);
    assert.equal((await request(app).get('/api/runs/current')).body.stopping, true);
    release({ runId: 'x', channels: ['subito'], results: [], startedAt: '', finishedAt: '', stopped: true });
    await pending;
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('RunManager: errore anche sincrono termina la run e rimuove il riepilogo precedente', async () => {
  const manager = new RunManager();
  const summary: RunSummary = { runId: 'old', channels: ['email'], results: [], startedAt: '', finishedAt: '' };
  manager.start(['email'], async () => summary);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(manager.status().summary, summary);
  const events: SseEvent[] = [];
  const unsubscribe = manager.subscribe((e) => {
    events.push(e);
    if (e.type === 'error') assert.equal(manager.isRunning, false);
  });
  events.length = 0;
  manager.start(['email'], () => { throw new Error('canale non disponibile'); });
  assert.equal(manager.status().summary, null);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(events.map((e) => e.type), ['state', 'error', 'state']);
  assert.equal(manager.status().summary, null);
  assert.deepEqual(events.at(-1), { type: 'state', status: manager.status() });
  unsubscribe();
});

test('PATCH note: salva, toglie, 404/400/415, bloccato durante la scansione; la scansione dopo non lo perde', async () => {
  const { dir, app, store } = await setup();
  try {
    const ok = await request(app).patch('/api/listings/immobiliare:1/note').send({ text: '  Bagno rifatto, cucina piccola  ' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.note.text, 'Bagno rifatto, cucina piccola');
    assert.equal(ok.body.status, 'new', 'gli appunti non cambiano lo stato');
    const reloaded = await ListingStore.load(join(dir, 'listings.json'));
    assert.equal(reloaded.get('immobiliare:1')?.note?.text, 'Bagno rifatto, cucina piccola');
    // Una scansione che rivede l'annuncio non cancella gli appunti.
    store.upsert(L('1', { title: 'Casa 1 aggiornata' }), '2026-07-14T00:00:00.000Z');
    assert.equal(store.get('immobiliare:1')?.note?.text, 'Bagno rifatto, cucina piccola');
    const cleared = await request(app).patch('/api/listings/immobiliare:1/note').send({ text: '' });
    assert.equal(cleared.body.note, undefined);
    assert.equal((await request(app).patch('/api/listings/nope:0/note').send({ text: 'x' })).status, 404);
    assert.equal((await request(app).patch('/api/listings/immobiliare:1/note').send({ text: 'x'.repeat(2001) })).status, 400);
    assert.equal((await request(app).patch('/api/listings/immobiliare:1/note').set('Content-Type', 'text/plain').send('x')).status, 415);
  } finally { await rm(dir, { recursive: true, force: true }); }

  const dir2 = await mkdtemp(join(tmpdir(), 'tc-note-run-'));
  try {
    const store2 = await ListingStore.load(join(dir2, 'listings.json'));
    let release: (s: RunSummary) => void = () => {};
    const pending = new Promise<RunSummary>((r) => (release = r));
    const app2 = createApp({ store: store2, profileConfigured: () => true, runPipeline: () => pending });
    assert.equal((await request(app2).post('/api/runs').send({ channels: ['email'] })).status, 202);
    assert.equal((await request(app2).patch('/api/listings/immobiliare:1/note').send({ text: 'x' })).status, 409);
    release({ runId: 'x', channels: ['email'], results: [], startedAt: '', finishedAt: '' });
    await pending;
  } finally { await rm(dir2, { recursive: true, force: true }); }
});

test('POST /api/listings/add: link riconosciuto parte come una scansione; altri link 400; una alla volta', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tc-add-'));
  try {
    const store = await ListingStore.load(join(dir, 'listings.json'));
    const urls: string[] = [];
    let release: (s: RunSummary) => void = () => {};
    const pending = new Promise<RunSummary>((r) => (release = r));
    const app = createApp({ store, profileConfigured: () => true, addListing: (url) => { urls.push(url); return pending; } });
    const bad = await request(app).post('/api/listings/add').send({ url: 'https://www.facebook.com/groups/1/posts/2' });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, 'UNSUPPORTED_LINK');
    assert.match(bad.body.error, /Facebook/);
    assert.equal((await request(app).post('/api/listings/add').send({ url: 'https://www.idealista.it/affitto-case/torino/' })).status, 400);
    const ok = await request(app).post('/api/listings/add').send({ url: 'https://www.idealista.it/immobile/23751847/?xtmc=1' });
    assert.equal(ok.status, 202);
    assert.equal(ok.body.source, 'idealista');
    assert.deepEqual(urls, ['https://www.idealista.it/immobile/23751847/']);
    assert.equal((await request(app).post('/api/listings/add').send({ url: 'https://www.subito.it/appartamenti/x-torino-670641153.htm' })).status, 409);
    assert.equal((await request(app).post('/api/runs').send({ channels: ['email'] })).status, 409, 'niente scansione mentre si aggiunge');
    release({ runId: 'x', channels: ['idealista'], results: [], startedAt: '', finishedAt: '' });
    await pending;
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('PATCH status: motivo dello scarto salvato, proposta di criterio, tolto se la rimetti', async () => {
  const { dir, app } = await setup();
  const res = await request(app).patch('/api/listings/immobiliare:1/status').send({ status: 'dismissed', reason: 'doccia in cucina' });
  assert.equal(res.status, 200);
  assert.equal(res.body.manualReason, 'doccia in cucina');
  assert.equal(res.body.suggestion?.kind, 'must');
  const reloaded = await ListingStore.load(join(dir, 'listings.json'));
  assert.equal(reloaded.get('immobiliare:1')?.manualReason, 'doccia in cucina');
  assert.equal((reloaded.get('immobiliare:1') as { suggestion?: unknown } | undefined)?.suggestion, undefined, 'la proposta non entra in archivio');
  const back = await request(app).patch('/api/listings/immobiliare:1/status').send({ status: 'new' });
  assert.equal(back.body.manualReason, undefined);
  const long = await request(app).patch('/api/listings/immobiliare:1/status').send({ status: 'dismissed', reason: 'x'.repeat(301) });
  assert.equal(long.status, 400);
  await rm(dir, { recursive: true, force: true });
});
