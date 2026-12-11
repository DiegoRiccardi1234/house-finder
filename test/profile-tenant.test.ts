import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ListingStore } from '../src/core/store.js';
import { createApp } from '../src/server/app.js';
import { invalidateProfile, normalizeProfile, renderCriteria, type Profile } from '../src/config/profile.js';
import { mergeProposal, ProfileProposalSchema } from '../src/agent/service.js';

/**
 * I campi nuovi del profilo (chi cerca casa, area, riferimento, soglia) si perdevano in tre punti:
 * la lettura da disco, il salvataggio dalla UI e la conferma di una proposta dell'agente.
 */

const AREA: [number, number][] = [[45.02, 7.63], [45.06, 7.63], [45.06, 7.68]];
const REF = { label: 'Lavoro', address: 'Corso Unione Sovietica 216', lat: 45.03822, lng: 7.65225 };

test('normalizeProfile: tiene tenant, soglia, area e riferimento validi; scarta quelli rotti', () => {
  const p = normalizeProfile({
    searches: [],
    tenant: { occupazione: 'lavoratore', genere: 'uomo', animali: false },
    askThreshold: 72,
    zones: [
      { city: 'torino', keep: [], avoid: [], area: { polygon: AREA }, riferimento: REF },
      { city: 'bari', keep: [], avoid: [], area: { polygon: [[1, 2]] }, riferimento: { label: 'x', address: '', lat: 999, lng: 0 } },
    ],
  });
  assert.deepEqual(p.tenant, { occupazione: 'lavoratore', genere: 'uomo', animali: false, fumatore: null });
  assert.equal(p.askThreshold, 72);
  assert.deepEqual(p.zones[0]!.area?.polygon, AREA);
  assert.equal(p.zones[0]!.riferimento?.label, 'Lavoro');
  assert.equal(p.zones[1]!.area, undefined);
  assert.equal(p.zones[1]!.riferimento, undefined);
  assert.equal(normalizeProfile({ searches: [], tenant: { occupazione: 'pirata' as never } }).tenant, undefined);
});

test('criteri per l\'AI: sezione CHI CERCA CASA e riferimento', () => {
  const text = renderCriteria({
    searches: [{ id: 'b', city: 'torino', label: 'Torino · bilocale', maxPrice: 700 }],
    zones: [{ city: 'torino', keep: [], avoid: [], riferimento: REF }],
    musts: [], notes: '',
    tenant: { occupazione: 'lavoratore', genere: null, animali: null, fumatore: false },
  });
  assert.match(text, /CHI CERCA CASA[^\n]*\n- Occupazione: lavoratore \(NON studente\)\n- Fumatore: no/);
  assert.match(text, /RIFERIMENTO[^\n]*\n- Torino: Lavoro — Corso Unione Sovietica 216/);
  assert.doesNotMatch(text, /Genere|Animali/);
});

test('proposta dell\'agente: non cancella chi cerca casa, soglia, area e riferimento', () => {
  const current: Profile = {
    searches: [], musts: [], notes: '',
    zones: [{ city: 'torino', keep: ['Crocetta'], avoid: [], area: { polygon: AREA }, riferimento: REF }],
    tenant: { occupazione: 'lavoratore' }, askThreshold: 65,
  };
  const merged = mergeProposal(current, { searches: [], zones: [{ city: 'torino', keep: ['Santa Rita'], avoid: [] }], musts: [], notes: 'x' });
  assert.deepEqual(merged.zones[0]!.keep, ['Santa Rita']);
  assert.deepEqual(merged.zones[0]!.area?.polygon, AREA);
  assert.equal(merged.zones[0]!.riferimento?.lat, REF.lat);
  assert.equal(merged.tenant?.occupazione, 'lavoratore');
  assert.equal(merged.askThreshold, 65);
  const senzaCitta = mergeProposal(current, { searches: [], zones: [], musts: [], notes: '' });
  assert.deepEqual(senzaCitta.zones[0]!.area?.polygon, AREA);
});

test('PUT /api/config/profile salva i campi nuovi e riapplica le regole', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hf-tenant-'));
  await mkdir(join(dir, 'local'), { recursive: true });
  const prev = process.env.DATA_DIR;
  process.env.DATA_DIR = dir;
  invalidateProfile();
  try {
    const store = await ListingStore.load(join(dir, 'listings.json'));
    const tri = store.upsert({ source: 'subito', id: '1', url: 'u', title: 'Trilocale', price: 650, rooms: 3 }, '2026-11-26T10:00:00.000Z');
    const app = createApp({ store, stateDir: dir });
    const res = await request(app).put('/api/config/profile').send({
      searches: [{ city: 'torino', label: 'Torino · bilocale', maxPrice: 700, minRooms: 2, maxRooms: 2, tipo: 'bilocale' }],
      zones: [{ city: 'torino', keep: [], avoid: [], area: { polygon: AREA }, riferimento: REF }],
      musts: [], notes: '',
      tenant: { occupazione: 'lavoratore', fumatore: false },
      askThreshold: 75,
      budget: { totale: 750, utenze: 70, tolleranza: 10 },
      commute: { aPiediMax: 30, mezziMax: 25, cambiMax: 1, arrivo: '09:00' },
      ingresso: '2027-01-01',
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.profile.budget, { totale: 750, utenze: 70, tolleranza: 10 });
    assert.equal(res.body.profile.commute.mezziMax, 25);
    assert.equal(res.body.profile.ingresso, '2027-01-01');
    assert.match(res.body.generated, /BUDGET TUTTO COMPRESO: 750€/);
    assert.equal(res.body.profile.searches[0].tipo, 'bilocale');
    assert.equal(res.body.profile.tenant.occupazione, 'lavoratore');
    assert.equal(res.body.profile.askThreshold, 75);
    assert.deepEqual(res.body.profile.zones[0].area.polygon, AREA);
    const again = await request(app).get('/api/config/profile');
    assert.equal(again.body.profile.zones[0].riferimento.label, 'Lavoro');
    assert.equal(store.get(tri.key)?.status, 'dismissed');
    assert.equal(store.get(tri.key)?.auto?.rule, 'locali');
    const list = await request(app).get('/api/listings?status=active');
    assert.equal(list.body.length, 0);
    assert.equal(list.headers['x-auto-dismissed'], '1');
  } finally {
    if (prev === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = prev;
    invalidateProfile();
    await rm(dir, { recursive: true, force: true });
  }
});

test('proposta dell\'agente: budget, spostamenti e ingresso (assenti = restano, null = tolti)', () => {
  const current: Profile = {
    searches: [], zones: [], musts: [], notes: '',
    budget: { totale: 750, utenze: 70, tolleranza: 10 }, commute: { aPiediMax: 30, mezziMax: 25, cambiMax: 1, arrivo: '09:00' }, ingresso: '2027-01-01',
  };
  const kept = mergeProposal(current, { searches: [], zones: [], musts: [], notes: '' });
  assert.deepEqual([kept.budget, kept.commute, kept.ingresso], [current.budget, current.commute, current.ingresso]);
  const changed = mergeProposal(current, { searches: [], zones: [], musts: [], notes: '', budget: { totale: 800, utenze: 70, tolleranza: 5 }, commute: null, ingresso: '2027-02-01' });
  assert.equal(changed.budget?.totale, 800);
  assert.equal(changed.commute, undefined);
  assert.equal(changed.ingresso, '2027-02-01');
  assert.equal(ProfileProposalSchema.safeParse({ searches: [], zones: [], musts: [], notes: '', commute: { aPiediMax: 30, mezziMax: 25, cambiMax: 1, arrivo: '9' } }).success, false);
});

test('1.11: linee preferite, voto minimo e requisiti si salvano; i criteri lunghi non spariscono in silenzio', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hf-111-'));
  await mkdir(join(dir, 'local'), { recursive: true });
  const prev = process.env.DATA_DIR;
  process.env.DATA_DIR = dir;
  invalidateProfile();
  try {
    const store = await ListingStore.load(join(dir, 'listings.json'));
    const app = createApp({ store, stateDir: dir });
    const lungo = 'Bilocale; monolocale solo se la cucina o la zona notte sono separate (niente open space)';
    const res = await request(app).put('/api/config/profile').send({
      searches: [{ city: 'torino', label: 'Torino · bilocale', maxPrice: 700, minRooms: 2, maxRooms: 2, tipo: 'bilocale' }],
      zones: [{ city: 'torino', keep: [], avoid: [] }],
      musts: [lungo, 'x'.repeat(501)], notes: '',
      commute: { aPiediMax: 30, mezziMax: 25, cambiMax: 1, arrivo: '09:00', lineePreferite: ['tram 10', ' tram 10 ', ''], escludiExtraurbani: true, fuoriArea: 'piedi-o-preferite' },
      votoMinimo: 40,
      requisiti: { arredato: 'obbligatorio', escludiSeminterrato: true, inventato: true },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.profile.musts, [lungo], 'una frase da 90 caratteri resta (prima spariva oltre i 60)');
    assert.equal(res.body.tooLong.length, 1, 'quella oltre i 500 è segnalata');
    assert.deepEqual(res.body.profile.commute.lineePreferite, ['tram 10']);
    assert.equal(res.body.profile.commute.escludiExtraurbani, true);
    assert.equal(res.body.profile.commute.fuoriArea, 'piedi-o-preferite');
    assert.equal(res.body.profile.votoMinimo, 40);
    assert.deepEqual(res.body.profile.requisiti, { arredato: 'obbligatorio', escludiSeminterrato: true });
    assert.match(res.body.generated, /LINEE PREFERITE: tram 10/);
    assert.match(res.body.generated, /REQUISITI/);
  } finally {
    if (prev === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = prev;
    invalidateProfile();
    await rm(dir, { recursive: true, force: true });
  }
});

test('1.11: senza i campi nuovi il profilo e i criteri restano quelli di prima', () => {
  const p = normalizeProfile({ searches: [], zones: [], musts: [], notes: '', commute: { aPiediMax: 30, mezziMax: 25, cambiMax: 1, arrivo: '09:00' } });
  assert.deepEqual(p.commute, { aPiediMax: 30, mezziMax: 25, cambiMax: 1, arrivo: '09:00' });
  assert.equal(p.votoMinimo, undefined);
  assert.equal(p.requisiti, undefined);
  assert.doesNotMatch(renderCriteria(p), /LINEE PREFERITE|REQUISITI/);
});

test('1.11: una proposta dell\'agente non cancella voto minimo e requisiti', () => {
  const current: Profile = { searches: [], zones: [], musts: [], notes: '', votoMinimo: 40, requisiti: { arredato: 'obbligatorio' } };
  const merged = mergeProposal(current, ProfileProposalSchema.parse({ searches: [], zones: [], musts: [], notes: '' }));
  assert.equal(merged.votoMinimo, 40);
  assert.deepEqual(merged.requisiti, { arredato: 'obbligatorio' });
});

test('X-Private-Count: quanti privati con i filtri di adesso, prima di premere «Solo privati»', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hf-priv-'));
  await mkdir(join(dir, 'local'), { recursive: true });
  const prev = process.env.DATA_DIR;
  process.env.DATA_DIR = dir;
  invalidateProfile();
  try {
    const store = await ListingStore.load(join(dir, 'listings.json'));
    const add = (id: string, contatto: 'privato' | 'agenzia' | null) => {
      const r = store.upsert({ source: 'subito', id, url: id, title: `Bilocale ${id}`, price: 600 }, '2026-12-09T10:00:00.000Z');
      r.fields = { contatto } as never;
    };
    add('a', 'privato'); add('b', 'agenzia'); add('c', null);
    // 1.16.0: senza voto, un'agenzia dichiarata dal portale non conta come privato.
    store.upsert({ source: 'wikicasa', id: 'd', url: 'd', title: 'Bilocale d', price: 600, advertiser: { company: true, name: 'Agenzia' } }, '2026-12-09T10:00:00.000Z');
    const app = createApp({ store, stateDir: dir });
    const all = await request(app).get('/api/listings?status=active');
    assert.equal(all.body.length, 4);
    assert.equal(all.headers['x-private-count'], '2', 'privato + contatto ignoto (nel dubbio si mostra)');
    const only = await request(app).get('/api/listings?status=active&soloPrivati=1');
    assert.equal(only.body.length, 2);
    assert.equal(only.headers['x-private-count'], '2');
  } finally {
    if (prev === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = prev;
    invalidateProfile();
    await rm(dir, { recursive: true, force: true });
  }
});

test('1.13: ricerca da comprare, mutuo e requisiti di chi compra si salvano; la proposta dell\'agente li tiene', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hf-113-'));
  await mkdir(join(dir, 'local'), { recursive: true });
  const prev = process.env.DATA_DIR;
  process.env.DATA_DIR = dir;
  invalidateProfile();
  try {
    const store = await ListingStore.load(join(dir, 'listings.json'));
    const app = createApp({ store, stateDir: dir });
    const res = await request(app).put('/api/config/profile').send({
      searches: [{ id: 'c', city: 'torino', label: 'Torino · bilocale da comprare', maxPrice: 200000, contratto: 'vendita' }],
      zones: [], musts: [], notes: '',
      mutuo: { anticipoPct: 30, tasso: 2.85, anni: 30, primaCasa: false },
      requisiti: { escludiAste: true, escludiOccupato: true },
    });
    assert.equal(res.status, 200);
    const back = (await request(app).get('/api/config/profile')).body.profile as Profile;
    assert.equal(back.searches[0]!.contratto, 'vendita');
    assert.deepEqual(back.mutuo, { anticipoPct: 30, tasso: 2.85, anni: 30, primaCasa: false });
    assert.deepEqual(back.requisiti, { escludiAste: true, escludiOccupato: true });
    const merged = mergeProposal(back, { searches: back.searches, zones: [], musts: [], notes: '' });
    assert.deepEqual(merged.mutuo, back.mutuo);
    assert.equal(ProfileProposalSchema.parse({ searches: back.searches, zones: [], musts: [], notes: '' }).searches[0]!.contratto, 'vendita');
    assert.equal(normalizeProfile({ searches: [], mutuo: { anticipoPct: 120, tasso: 3, anni: 25, primaCasa: true } }).mutuo, undefined);
  } finally {
    process.env.DATA_DIR = prev;
    invalidateProfile();
    await rm(dir, { recursive: true, force: true });
  }
});

test('PUT /api/config/profile: ridisegnare solo l\'area segna la lista da rivotare (riga AREA, 10/12)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hf-area-'));
  await mkdir(join(dir, 'local'), { recursive: true });
  const prev = process.env.DATA_DIR;
  process.env.DATA_DIR = dir;
  invalidateProfile();
  try {
    const store = await ListingStore.load(join(dir, 'listings.json'));
    const ai = { score: 70, verdict: 'v', pros: [], cons: [], worthVisit: true };
    const bi = store.upsert({ source: 'subito', id: '2', url: 'u2', title: 'Bilocale', price: 600, rooms: 2 }, '2026-12-10T10:00:00.000Z', { ai });
    const app = createApp({ store, stateDir: dir });
    const body = (polygon: [number, number][]) => ({
      searches: [{ city: 'torino', label: 'Torino · bilocale', maxPrice: 700, minRooms: 2, maxRooms: 2, tipo: 'bilocale' }],
      zones: [{ city: 'torino', keep: [], avoid: [], area: { polygon } }],
      musts: [], notes: '',
    });
    assert.equal((await request(app).put('/api/config/profile').send(body(AREA))).status, 200);
    delete store.get(bi.key)!.criteriaChanged;
    // Stesso profilo: niente da rivotare.
    await request(app).put('/api/config/profile').send(body(AREA));
    assert.equal(store.get(bi.key)?.criteriaChanged, undefined);
    // Solo il disegno cambia: il testo dei criteri è uguale, ma la lista si rivota.
    await request(app).put('/api/config/profile').send(body(AREA.map(([lat, lng]) => [lat + 0.01, lng] as [number, number])));
    assert.equal(store.get(bi.key)?.criteriaChanged, true);
  } finally {
    if (prev === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = prev;
    invalidateProfile();
    await rm(dir, { recursive: true, force: true });
  }
});
