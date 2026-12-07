import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ListingStore } from '../src/core/store.js';
import { ingest, runEmail, runPipeline, titleAddress, walkListings } from '../src/core/pipeline.js';
import type { Listing } from '../src/core/types.js';
import { Mailbox, type EmailMessage } from '../src/sources/email/imap.js';
import { invalidateMail } from '../src/config/mail.js';
import { invalidateProfile } from '../src/config/profile.js';
import { invalidateCreds } from '../src/ai/credentials.js';
import { getProvider, invalidateRegistry } from '../src/ai/providers/registry.js';
import { beginScoringTask, endScoringTask } from '../src/ai/endpoint-health.js';
import { CATALOG } from '../src/ai/providers/catalog.js';

// Collector "finto": creiamo direttamente gli annunci e li diamo in pasto a `ingest`.
// Niente IMAP / browser / rete: `score:false` bypassa l'AI.
function L(id: string, over: Partial<Listing> = {}): Listing {
  return { source: 'immobiliare', id, url: `https://x/${id}`, title: `t${id}`, price: 500, thumb: null, ...over };
}

async function freshStore() {
  const dir = await mkdtemp(join(tmpdir(), 'tc-pipe-'));
  const path = join(dir, 'listings.json');
  const store = await ListingStore.load(path);
  return { dir, path, store };
}

test('ingest: dedup nel run + conteggio nuovi', async () => {
  const { dir, store } = await freshStore();
  const r = await ingest([L('1'), L('1'), L('2')], 'immobiliare', { store, score: false });
  assert.equal(r.collected, 3);
  assert.equal(r.unique, 2);
  assert.equal(r.fresh, 2);
  assert.equal(r.newRecords.length, 2);
  await rm(dir, { recursive: true, force: true });
});

test('ingest: registra channel e photos sui nuovi', async () => {
  const { dir, store } = await freshStore();
  await ingest([L('9', { source: 'subito', thumb: 'https://img/9.jpg' })], 'subito', { store, score: false });
  const rec = store.get('subito:9');
  assert.ok(rec);
  assert.equal(rec.channel, 'subito');
  assert.deepEqual(rec.photos, ['https://img/9.jpg']);
  assert.equal(rec.ai, null);
  assert.equal(rec.notified, false);
  await rm(dir, { recursive: true, force: true });
});

test('ingest Facebook: il canale corrente raggruppa gruppi e marketplace', async () => {
  const { dir, store } = await freshStore();
  try {
    await ingest([L('g', { source: 'fb-group' }), L('m', { source: 'fb-marketplace' })], 'facebook', { store, score: false });
    assert.deepEqual(store.all().map((r) => r.channel), ['facebook', 'facebook']);
    assert.deepEqual(store.all().map((r) => r.listing.source), ['fb-group', 'fb-marketplace']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('re-run: non-nuovo, status utente preservato, lastSeen aggiornato', async () => {
  const { dir, path, store } = await freshStore();
  await ingest([L('1', { thumb: 'p.jpg' })], 'immobiliare', { store, score: false });
  await store.save();
  const firstSeen = store.get('immobiliare:1')!.firstSeen;
  store.setStatus('immobiliare:1', 'favorite');
  await store.save();

  const store2 = await ListingStore.load(path); // ricarica da disco
  const r = await ingest([L('1', { title: 'nuovo-titolo' })], 'immobiliare', { store: store2, score: false });
  assert.equal(r.fresh, 0);
  assert.equal(r.newRecords.length, 0);

  const rec = store2.get('immobiliare:1')!;
  assert.equal(rec.status, 'favorite'); // preservato
  assert.deepEqual(rec.photos, ['p.jpg']); // preservato (nessuna patch sui non-nuovi)
  assert.equal(rec.firstSeen, firstSeen); // preservato
  assert.equal(rec.listing.title, 'nuovo-titolo'); // contenuto rinfrescato
  await rm(dir, { recursive: true, force: true });
});

async function isolatedMailbox(t: TestContext, messages: EmailMessage[]) {
  const fixture = await freshStore();
  const vars = [...new Set(['DATA_DIR', 'IMAP_USER', 'IMAP_PASS', 'CUSTOM_BASE_URL', 'AI_PROVIDER', 'AI_MODEL', ...CATALOG.map((p) => p.envVar)])];
  const previous = Object.fromEntries(vars.map((key) => [key, process.env[key]]));
  for (const key of vars) delete process.env[key];
  process.env.DATA_DIR = fixture.dir;
  process.env.IMAP_USER = 'test@example.invalid';
  process.env.IMAP_PASS = 'test-only';
  await mkdir(join(fixture.dir, 'local'));
  await writeFile(join(fixture.dir, 'searches.json'), JSON.stringify([{ id: 'test', city: 'torino', label: 'Test', maxPrice: 750 }]));
  invalidateMail();
  invalidateCreds();
  invalidateRegistry();
  const seen: number[][] = [];
  let closed = 0;
  t.mock.method(Mailbox.prototype, 'open', async () => {});
  t.mock.method(Mailbox.prototype, 'fetchUnread', async () => messages);
  t.mock.method(Mailbox.prototype, 'markSeen', async (uids: number[]) => { seen.push(uids); });
  t.mock.method(Mailbox.prototype, 'close', async () => { closed++; });
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Rete vietata nel test'); });
  t.after(async () => {
    for (const key of vars) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    invalidateMail();
    invalidateCreds();
    invalidateRegistry();
    await rm(fixture.dir, { recursive: true, force: true });
  });
  return { ...fixture, seen, closed: () => closed };
}

const mail = (uid: number, html: string, from = 'alerts@idealista.it'): EmailMessage => ({ uid, html, from, text: '', subject: 'Test' });

test('email: formato sospetto e posta personale restano non letti; solo estrazione valida viene finalizzata', async (t) => {
  const fixture = await isolatedMailbox(t, [
    mail(1, '<p>Formato modificato</p>'),
    mail(2, '<a href="https://www.idealista.it/immobili/22/">Casa</a>'),
    mail(3, '<p>Personale</p>', 'amico@example.invalid'),
  ]);
  const { result, finalize } = await runEmail({ store: fixture.store, score: false, log: () => {} });
  assert.equal(result.fresh, 1);
  assert.equal(result.outcome, 'partial');
  assert.match(result.errors[0], /UID 1.*lasciata non letta/);
  assert.deepEqual(fixture.seen, []);
  await fixture.store.save();
  await finalize(true);
  assert.deepEqual(fixture.seen, [[2]]);
  assert.equal(fixture.closed(), 1);
});

test('pipeline: save fallito non notifica, non marca mail e segnala run fallita', async (t) => {
  const fixture = await isolatedMailbox(t, [mail(1, '<a href="https://www.idealista.it/immobili/22/">Casa</a>')]);
  fixture.store.upsert(L('old'), '2020-01-01T00:00:00.000Z');
  fixture.store.setStatus('immobiliare:old', 'favorite');
  await fixture.store.save();
  const before = fixture.store.checkpoint();
  t.mock.method(fixture.store, 'save', async () => { throw new Error('disco pieno'); });
  const logs: string[] = [];
  const summary = await runPipeline(['email'], { store: fixture.store, score: false, log: (line) => logs.push(line) });
  assert.equal(summary.outcome, 'failed');
  assert.equal(summary.results.length, 1);
  assert.equal(summary.results[0].persisted, false);
  assert.equal(summary.results[0].fresh, 0);
  assert.deepEqual(summary.results[0].newRecords, []);
  assert.match(summary.results[0].errors[0], /salvataggio fallito: disco pieno/);
  assert.deepEqual(fixture.seen, []);
  assert.equal(fixture.closed(), 1);
  assert.match(logs.at(-1)!, /fallita/);
  assert.equal(fixture.store.size, 1);
  assert.deepEqual(fixture.store.checkpoint(), before);
  assert.deepEqual((await ListingStore.load(fixture.path)).checkpoint(), before);
  const retry = await runEmail({ store: fixture.store, score: false, log: () => {} });
  assert.equal(retry.result.fresh, 1, 'dopo rollback gli annunci non salvati sono ancora nuovi');
  await retry.finalize(false);
  assert.deepEqual(fixture.seen, []);
  assert.equal(fixture.store.get('immobiliare:old')?.status, 'favorite');
});

test('email: wrapper recuperato si marca letto soltanto dopo salvataggio', async (t) => {
  const html = `<div><a href="https://l.settimanale.idealista.it/rts/invented-pipeline-ok">Bilocale in via Esempio</a><span>€ 650 · 50 m² · 2 locali</span></div>`;
  const fixture = await isolatedMailbox(t, [mail(41, html)]);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return new Response(null, { status: 302, headers: { location: 'https://www.idealista.it/immobile/41414/' } });
  });
  const { result, finalize } = await runEmail({ store: fixture.store, score: false, log: () => {} });
  assert.equal(result.fresh, 1);
  assert.equal(calls, 1);
  assert.deepEqual(fixture.seen, []);
  await fixture.store.save();
  await finalize(true);
  assert.deepEqual(fixture.seen, [[41]]);
});

test('email: risultati parziali salvati ma mail con wrapper irrisolto resta non letta', async (t) => {
  const html = `<a href="https://www.idealista.it/immobile/51515/">Casa</a><div><a href="https://l.settimanale.idealista.it/rts/invented-pipeline-partial">Bilocale in via Esempio</a><span>€ 650 · 50 m² · 2 locali</span></div>`;
  const fixture = await isolatedMailbox(t, [mail(51, html)]);
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 200 }));
  const { result, finalize } = await runEmail({ store: fixture.store, score: false, log: () => {} });
  assert.equal(result.fresh, 1);
  assert.equal(result.outcome, 'partial');
  assert.match(result.errors[0], /estrazione parziale.*lasciata non letta/);
  await fixture.store.save();
  await finalize(true);
  assert.deepEqual(fixture.seen, []);
  assert.ok((await ListingStore.load(fixture.path)).get('idealista:51515'));
});

test('pipeline: ricerca vuota blocca la scansione prima di aprire IMAP', async (t) => {
  const fixture = await isolatedMailbox(t, []);
  await writeFile(join(fixture.dir, 'searches.json'), '[]');
  await assert.rejects(runPipeline(['email'], { store: fixture.store, score: false }), { code: 'PROFILE_NOT_CONFIGURED' });
  assert.equal(fixture.closed(), 0);
});

test('ingest: rivaluta ai:null preservando stato utente, canale e firstSeen', async (t) => {
  const fixture = await isolatedMailbox(t, []);
  process.env.CUSTOM_BASE_URL = 'http://test.invalid';
  process.env.AI_PROVIDER = 'custom';
  process.env.AI_MODEL = 'test-26b-instruct';
  invalidateRegistry();
  t.mock.method(getProvider('custom'), 'chat', async () => ({ text: '{"scores":[{"id":"immobiliare:1","score":82}]}', finishReason: 'stop' }));
  const firstSeen = '2020-01-01T00:00:00.000Z';
  fixture.store.upsert(L('1'), firstSeen, { channel: 'email', notified: true });
  fixture.store.setStatus('immobiliare:1', 'favorite');
  const result = await ingest([L('1', { title: 'Aggiornato' })], 'immobiliare', { store: fixture.store, score: true, vision: false, log: () => {} });
  assert.equal(result.fresh, 0);
  assert.deepEqual(result.newRecords, []);
  const record = fixture.store.get('immobiliare:1')!;
  assert.equal(record.ai?.score, 82);
  assert.equal(record.status, 'favorite');
  assert.equal(record.firstSeen, firstSeen);
  assert.equal(record.channel, 'email');
  assert.equal(record.notified, true);
  assert.equal(record.listing.title, 'Aggiornato');
});

test('ingest: AI parziale resta visibile; scansione successiva recupera solo il voto mancante', async (t) => {
  const fixture = await isolatedMailbox(t, []);
  process.env.CUSTOM_BASE_URL = 'http://test.invalid';
  process.env.AI_PROVIDER = 'custom';
  process.env.AI_MODEL = 'test-26b-instruct';
  invalidateRegistry();
  let calls = 0;
  t.mock.method(getProvider('custom'), 'chat', async () => {
    calls++;
    return { text: JSON.stringify({ scores: [{ id: calls === 1 ? 'immobiliare:1' : 'immobiliare:2', score: 80 }] }), finishReason: 'stop' };
  });
  const options = { store: fixture.store, score: true, vision: false, log: () => {} };
  beginScoringTask();
  try {
    const first = await ingest([L('1'), L('2')], 'immobiliare', options);
    assert.equal(first.outcome, 'partial');
    assert.match(first.errors[0], /Valutazione AI assente per 1\/2/);
    assert.equal(fixture.store.get('immobiliare:1')?.ai?.score, 80);
    assert.equal(fixture.store.get('immobiliare:2')?.ai, null);
  } finally { endScoringTask(); }
  fixture.store.setStatus('immobiliare:2', 'contacted');
  beginScoringTask();
  try {
    const second = await ingest([L('1'), L('2')], 'immobiliare', options);
    assert.equal(second.outcome, 'succeeded');
    assert.equal(second.fresh, 0);
    assert.equal(fixture.store.get('immobiliare:2')?.ai?.score, 80);
    assert.equal(fixture.store.get('immobiliare:2')?.status, 'contacted');
    assert.equal(calls, 2);
  } finally { endScoringTask(); }
});

test('ingest: scansione fermata salva gli annunci senza voto e senza chiamare l\'AI; la scansione dopo li vota', async (t) => {
  const fixture = await isolatedMailbox(t, []);
  process.env.CUSTOM_BASE_URL = 'http://test.invalid';
  process.env.AI_PROVIDER = 'custom';
  process.env.AI_MODEL = 'test-26b-instruct';
  invalidateRegistry();
  let calls = 0;
  t.mock.method(getProvider('custom'), 'chat', async () => {
    calls++;
    return { text: JSON.stringify({ scores: [{ id: 'immobiliare:1', score: 70 }, { id: 'immobiliare:2', score: 75 }] }), finishReason: 'stop' };
  });
  const logs: string[] = [];
  const ctrl = new AbortController();
  ctrl.abort();
  const stopped = await ingest([L('1'), L('2')], 'immobiliare', { store: fixture.store, score: true, vision: false, log: (m) => logs.push(m), signal: ctrl.signal });
  assert.equal(calls, 0, 'nessuna chiamata AI dopo lo stop');
  assert.equal(stopped.fresh, 2, 'salvati comunque');
  assert.equal(stopped.outcome, 'succeeded', 'fermarla non è un errore del canale');
  assert.equal(fixture.store.get('immobiliare:1')?.ai, null);
  assert.ok(logs.some((l) => /scansione fermata: 2 annunci salvati senza voto/.test(l)));
  beginScoringTask();
  try {
    await ingest([L('1'), L('2')], 'immobiliare', { store: fixture.store, score: true, vision: false, log: () => {} });
  } finally { endScoringTask(); }
  assert.equal(calls, 1);
  assert.equal(fixture.store.get('immobiliare:2')?.ai?.score, 75);
});

test('walkListings: scansione fermata a metà coda tiene i minuti già calcolati e lascia gli altri', async () => {
  const { dir, store } = await freshStore();
  try {
    const ref = { lat: 45.03822, lng: 7.65225 };
    const profile = { zones: [{ city: 'torino', riferimento: ref }] } as unknown as Parameters<typeof walkListings>[1];
    for (const id of ['1', '2', '3']) {
      const rec = store.upsert(L(id), '2026-12-07T00:00:00.000Z', { channel: 'immobiliare', city: 'torino' });
      rec.geo = { lat: 45.04 + Number(id) / 1000, lng: 7.65, precision: 'address', source: 'geocode' };
    }
    const ctrl = new AbortController();
    const logs: string[] = [];
    let calls = 0;
    await walkListings(store, profile, (m) => logs.push(m), 'immobiliare', async () => {
      calls++;
      ctrl.abort(); // fermata durante il primo calcolo
      return 800;
    }, ctrl.signal);
    assert.equal(calls, 1);
    assert.equal(store.all().filter((r) => r.walk).length, 1);
    assert.ok(logs.some((l) => /1\/1 calcolati \(scansione fermata: altri 2 alla prossima\)/.test(l)), logs.join('\n'));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('titleAddress: via col civico dal titolo, niente senza civico', () => {
  assert.equal(titleAddress('Monolocale in Via Saluzzo, 1, San Salvario, Torino'), 'via saluzzo 1');
  assert.equal(titleAddress('Bilocale in Corso Unione Sovietica, 216, Mirafiori Nord, Torino'), 'corso unione sovietica 216');
  assert.equal(titleAddress('Monolocale a Borgo San Paolo, Torino'), null, 'solo quartiere');
  assert.equal(titleAddress('Bilocale in Corso Siracusa, Santa Rita, Torino'), null, 'via senza civico: un corso lungo darebbe un punto a caso');
});

test('ingest: posizione dal titolo prima del voto, fuori area = scartato senza AI; dentro = votato con la posizione', async (t) => {
  const fixture = await isolatedMailbox(t, []);
  process.env.CUSTOM_BASE_URL = 'http://test.invalid';
  process.env.AI_PROVIDER = 'custom';
  process.env.AI_MODEL = 'test-26b-instruct';
  invalidateRegistry();
  const AREA = [[45.02, 7.63], [45.06, 7.63], [45.06, 7.68], [45.02, 7.68]];
  await writeFile(join(fixture.dir, 'local', 'profile.json'), JSON.stringify({
    searches: [{ id: 'test', city: 'torino', label: 'Test', maxPrice: 750 }],
    zones: [{ city: 'torino', keep: [], avoid: [], area: { polygon: AREA }, riferimento: { label: 'Lavoro', address: 'CSI', lat: 45.03822, lng: 7.65225 } }],
    musts: [], notes: '',
  }));
  invalidateProfile();
  t.after(() => invalidateProfile());
  const prompts: string[] = [];
  t.mock.method(getProvider('custom'), 'chat', async (req: unknown) => {
    prompts.push(JSON.stringify(req));
    return { text: '{"scores":[{"id":"idealista:in","score":70}]}', finishReason: 'stop' };
  });
  const asked: string[] = [];
  const geocode = async (address: string) => {
    asked.push(address);
    return address === 'via fontanesi 23'
      ? { lat: 45.0700, lng: 7.7000, precision: 'address' as const, source: 'geocode' as const } // Vanchiglietta: ben fuori dal disegno
      : { lat: 45.0400, lng: 7.6500, precision: 'address' as const, source: 'geocode' as const }; // dentro
  };
  const I = (id: string, title: string): Listing => ({ source: 'idealista', id, url: `https://www.idealista.it/immobile/${id}/`, title, price: 600, rooms: 2 });
  const logs: string[] = [];
  beginScoringTask();
  try {
    await ingest([I('out', 'Bilocale in Via Fontanesi, 23, Vanchiglietta, Torino'), I('in', 'Bilocale in Via Tripoli, 10, Santa Rita, Torino'), I('zone', 'Bilocale a Borgo San Paolo, Torino')],
      'idealista', { store: fixture.store, score: true, vision: false, geocode, walk: false, transit: false, log: (m) => logs.push(m) });
  } finally { endScoringTask(); }
  assert.deepEqual(asked.slice(0, 2), ['via fontanesi 23', 'via tripoli 10'], 'solo i titoli col civico, prima del voto');
  assert.equal(prompts.length, 1);
  assert.ok(!prompts[0]!.includes('idealista:out'), 'fuori area: niente AI');
  assert.ok(prompts[0]!.includes('idealista:in') && prompts[0]!.includes('idealista:zone'), 'dentro e senza civico: all\'AI come prima');
  const out = fixture.store.get('idealista:out')!;
  assert.equal(out.ai, null);
  assert.equal(out.auto?.rule, 'area');
  assert.equal(out.geo?.precision, 'address', 'la posizione trovata resta nel record');
  assert.equal(fixture.store.get('idealista:in')?.ai?.score, 70);
  assert.ok(logs.some((l) => /posizione dal titolo prima del voto: 2\/2 indirizzi/.test(l)), logs.join('\n'));
});

test('ingest: chi viola una regola decidibile senza AI non arriva all\'AI, nemmeno alla scansione dopo', async (t) => {
  const fixture = await isolatedMailbox(t, []);
  process.env.CUSTOM_BASE_URL = 'http://test.invalid';
  process.env.AI_PROVIDER = 'custom';
  process.env.AI_MODEL = 'test-26b-instruct';
  invalidateRegistry();
  invalidateProfile(); // il tetto di 750 € del fixture, non il profilo letto da un test prima
  t.after(() => invalidateProfile());
  const prompts: string[] = [];
  t.mock.method(getProvider('custom'), 'chat', async (req: unknown) => {
    prompts.push(JSON.stringify(req));
    return { text: '{"scores":[{"id":"immobiliare:1","score":70}]}', finishReason: 'stop' };
  });
  const batch = [
    L('1'),
    L('2', { price: 1200 }), // tetto 750
    L('3', { source: 'fb-group', url: 'https://www.facebook.com/groups/1/posts/3/', title: 'Libera da gennaio', price: null, desc: '[Gruppo · torino] Anna · post Libera da gennaio stanza singola in appartamento condiviso con due ragazze' }),
  ];
  const options = { store: fixture.store, score: true, vision: false, log: () => {} };
  beginScoringTask();
  try {
    await ingest(batch, 'immobiliare', options);
    await ingest(batch, 'immobiliare', options); // già visti senza voto: la regola vale ancora, niente AI
  } finally { endScoringTask(); }
  assert.equal(prompts.length, 1, prompts.map((p) => (p.match(/(?:immobiliare|fb-group):\d/g) ?? []).join(',')).join(' | '));
  assert.ok(!prompts[0]!.includes('immobiliare:2') && !prompts[0]!.includes('fb-group:3'));
  assert.equal(fixture.store.get('immobiliare:1')?.ai?.score, 70);
  for (const [key, rule] of [['immobiliare:2', 'prezzo'], ['fb-group:3', 'stanza']] as const) {
    const r = fixture.store.get(key)!;
    assert.equal(r.ai, null);
    assert.equal(r.status, 'dismissed');
    assert.equal(r.auto?.rule, rule);
  }
});
