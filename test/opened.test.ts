import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ListingStore } from '../src/core/store.js';
import { createApp } from '../src/server/app.js';
import { copyGalleries } from '../src/core/pipeline.js';
import type { Listing } from '../src/core/types.js';

const NOW = '2026-12-09T10:00:00.000Z';
const L = (id: string, over: Partial<Listing> = {}): Listing => ({ source: 'subito', id, url: `https://www.subito.it/x-${id}.htm`, title: `Casa ${id}`, price: 600, ...over });

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'hf-opened-'));
  const store = await ListingStore.load(join(dir, 'listings.json'));
  const ai = (score: number) => ({ ai: { score, verdict: '', pros: [], cons: [], worthVisit: false } });
  store.upsert(L('1'), NOW, ai(90));
  store.upsert(L('2'), NOW, ai(80));
  store.upsert(L('3'), NOW, ai(70));
  store.upsert(L('4'), NOW, ai(60));
  store.setStatus('subito:3', 'contacted', NOW);
  // La 2 ha una copia su Immobiliare (doppione scartato) e la 4 è scartata.
  store.upsert(L('9', { source: 'immobiliare', url: 'https://www.immobiliare.it/annunci/9/' }), NOW, ai(80));
  store.get('subito:2')!.alsoIn = ['https://www.immobiliare.it/annunci/9/'];
  store.setStatus('immobiliare:9', 'dismissed', NOW);
  store.setStatus('subito:4', 'dismissed', NOW);
  await store.save();
  let running = false;
  const app = createApp({ store, stateDir: dir, profileConfigured: () => true, runPipeline: () => { running = true; return new Promise(() => {}); } });
  return { dir, store, app, start: () => { running = true; } , running: () => running };
}

test('nuove: mai aperte e non scartate; le contattate di prima partono già viste; nessun file finché non apri', async () => {
  const { dir, app } = await setup();
  const res = await request(app).get('/api/listings?status=active');
  const fresh = Object.fromEntries(res.body.map((r: { key: string; fresh: boolean }) => [r.key, r.fresh]));
  assert.deepEqual(fresh, { 'subito:1': true, 'subito:2': true, 'subito:3': false });
  assert.equal(res.headers['x-new-count'], '2');
  assert.equal(existsSync(join(dir, 'opened.json')), false);
  await rm(dir, { recursive: true, force: true });
});

test('aperta: sparisce il segno anche sulla copia, va dopo le nuove, «Solo nuove» la toglie; rimessa nuova torna', async () => {
  const { dir, app } = await setup();
  const ok = await request(app).post('/api/listings/subito:2/opened').send({ opened: true });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.urls.sort(), ['https://www.immobiliare.it/annunci/9/', 'https://www.subito.it/x-2.htm']);
  const saved = JSON.parse(await readFile(join(dir, 'opened.json'), 'utf8'));
  assert.ok(saved['https://www.subito.it/x-2.htm']);

  // Aperta la copia, anche l'originale non è più nuova (e viceversa).
  const all = (await request(app).get('/api/listings?status=active')).body as { key: string; fresh: boolean }[];
  assert.deepEqual(all.map((r) => r.key), ['subito:1', 'subito:2', 'subito:3'], 'la nuova (90) prima, poi le altre per voto');
  const only = (await request(app).get('/api/listings?soloNuove=1')).body as { key: string }[];
  assert.deepEqual(only.map((r) => r.key), ['subito:1']);

  await request(app).post('/api/listings/subito:2/opened').send({ opened: false });
  const back = (await request(app).get('/api/listings?soloNuove=1')).body as { key: string }[];
  assert.deepEqual(back.map((r) => r.key).sort(), ['subito:1', 'subito:2']);

  // Nuove in cima: aperta la 1 (90), la 2 (80) ancora nuova le passa davanti.
  await request(app).post('/api/listings/subito:1/opened').send({ opened: true });
  const order = (await request(app).get('/api/listings?status=active')).body as { key: string }[];
  assert.deepEqual(order.map((r) => r.key), ['subito:2', 'subito:1', 'subito:3']);
  assert.equal((await request(app).post('/api/listings/nope/opened').send({ opened: true })).status, 404);
  assert.equal((await request(app).post('/api/listings/subito:1/opened').send({ opened: 'sì' })).status, 400);
  await rm(dir, { recursive: true, force: true });
});

test('«Già viste»: solo le aperte (anche via copia) nel loro ordine; i conteggi non si azzerano a vicenda', async () => {
  const { dir, app } = await setup();
  await request(app).post('/api/listings/subito:2/opened').send({ opened: true });
  const res = await request(app).get('/api/listings?status=active&soloViste=1');
  // La 3 è contattata (aperta dal seme), la 2 aperta adesso: per voto, senza le nuove davanti.
  assert.deepEqual(res.body.map((r: { key: string }) => r.key), ['subito:2', 'subito:3']);
  assert.equal(res.headers['x-new-count'], '1', 'la nuova resta contata anche con «Già viste» acceso');
  assert.equal(res.headers['x-seen-count'], '2');
  const nuove = await request(app).get('/api/listings?status=active&soloNuove=1');
  assert.equal(nuove.headers['x-seen-count'], '2', 'e le già viste con «Solo nuove» acceso');
  // Fra tutti, anche scartati: la copia scartata su Immobiliare è aperta (stessa casa), la 4 scartata mai aperta no.
  const tutti = (await request(app).get('/api/listings?soloViste=1')).body as { key: string }[];
  assert.deepEqual(tutti.map((r) => r.key).sort(), ['immobiliare:9', 'subito:2', 'subito:3']);
  await rm(dir, { recursive: true, force: true });
});

test('aperta durante la scansione: si segna lo stesso (non tocca l\'archivio)', async () => {
  const { dir, app } = await setup();
  assert.equal((await request(app).post('/api/runs').send({ channels: ['subito'] })).status, 202);
  assert.equal((await request(app).patch('/api/listings/subito:1/status').send({ status: 'favorite' })).status, 409);
  const res = await request(app).post('/api/listings/subito:1/opened').send({ opened: true });
  assert.equal(res.status, 200);
  await rm(dir, { recursive: true, force: true });
});

test('foto in scheda: le scartate tornano alla copertina; host non ammessi non bloccano e la firma evita di riprovare', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hf-gal-'));
  const store = await ListingStore.load(join(dir, 'listings.json'));
  store.upsert(L('1', { photoUrls: ['https://example.com/a.jpg', 'https://example.com/b.jpg'] }), NOW, { photos: ['/thumbs/cover.jpg'] });
  store.upsert(L('2'), NOW, { photos: ['/thumbs/c.jpg', '/thumbs/d.jpg', '/thumbs/e.jpg'] });
  store.setStatus('subito:2', 'dismissed', NOW);
  const logs: string[] = [];
  assert.equal(await copyGalleries(store, (m) => logs.push(m)), 2);
  assert.deepEqual(store.get('subito:2')!.photos, ['/thumbs/c.jpg']);
  const r1 = store.get('subito:1')!;
  assert.deepEqual(r1.photos, ['/thumbs/cover.jpg'], 'nessuna copia riuscita: resta la copertina');
  assert.ok(r1.photosSig);
  assert.equal(await copyGalleries(store, () => {}), 0, 'stessa firma: niente da rifare');
  assert.match(logs.join('\n'), /copio tutte le foto di 1 case/);
  await rm(dir, { recursive: true, force: true });
});
