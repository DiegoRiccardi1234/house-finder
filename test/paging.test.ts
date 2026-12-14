import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { depthKey, describePages, fbGroupDeep, fbGroupDepthKey, loadDepthMarks, pagingPlan, paginate, readToDepth, saveDepthMarks, type PageReport } from '../src/sources/paging.js';
import { BlockedError } from '../src/sources/page-utils.js';
import { idealista, roomsSlug } from '../src/sources/idealista.js';
import { subito } from '../src/sources/subito.js';
import { immobiliare } from '../src/sources/immobiliare.js';
import type { Listing } from '../src/core/types.js';

const L = (id: string): Listing => ({ source: 'x', id, url: `u/${id}`, title: id, price: 500 });
const pages: Record<number, Listing[]> = {
  1: [L('a'), L('b')], 2: [L('c'), L('d')], 3: [L('e'), L('f')], 4: [L('g')],
};

async function run(opts: Parameters<typeof paginate>[1], read = async (n: number) => pages[n] ?? []) {
  let report: PageReport | undefined;
  const out = await paginate(read, { pauseMs: 0, ...opts, report: (r) => { report = r; } });
  return { ids: out.map((l) => l.id).join(''), report: report! };
}

test('paginate: si ferma alla prima pagina tutta già vista, al tetto, o a fine risultati', async () => {
  const known = new Set(['c', 'd', 'e']);
  assert.deepEqual(await run({ maxPages: 6, isKnown: (l) => known.has(l.id) }), { ids: 'abcd', report: { pages: 2, stop: 'known' } });
  assert.deepEqual(await run({ maxPages: 2 }), { ids: 'abcd', report: { pages: 2, stop: 'cap' } });
  assert.deepEqual(await run({ maxPages: 9 }), { ids: 'abcdefg', report: { pages: 5, stop: 'end' } });
  assert.deepEqual(await run({}), { ids: 'ab', report: { pages: 1, stop: 'cap' } }, 'senza opzioni: una pagina, come prima');
  // Oltre l'ultima il portale ripete la stessa pagina: è la fine.
  assert.deepEqual(await run({ maxPages: 6 }, async (n) => pages[Math.min(n, 2)]!), { ids: 'abcd', report: { pages: 3, stop: 'end' } });
});

test('paginate: gli annunci che la ricerca non vuole non tengono aperte le pagine (Casa.it e Wikicasa, 14/12)', async () => {
  // Portale senza filtro locali: in ogni pagina ci sono trilocali che l'app scarta prima dell'archivio,
  // quindi non sono mai «già visti». Il 14/12 Casa.it arrivava al tetto di 6 pagine con 3 case nuove.
  const mk = (id: string, rooms: number): Listing => ({ source: 'casa', id, url: id, title: id, price: 500, rooms });
  const book: Record<number, Listing[]> = {
    1: [mk('a', 2), mk('t1', 3)],
    2: [mk('b', 2), mk('t2', 4)],
    3: [mk('t3', 3)],
    4: [mk('c', 1)],
  };
  const known = new Set(['b', 'c']);
  const isKnown = (l: Listing) => known.has(l.id);
  const isRelevant = (l: Listing) => (l.rooms ?? 0) <= 2;
  assert.deepEqual(await run({ maxPages: 6, isKnown, isRelevant }, async (n) => book[n] ?? []), { ids: 'at1bt2', report: { pages: 2, stop: 'known' } });
  assert.deepEqual(await run({ maxPages: 6, isKnown }, async (n) => book[n] ?? []), { ids: 'at1bt2t3c', report: { pages: 4, stop: 'known' } }, 'senza: come prima');
  // Una pagina di soli annunci scartati non dice niente sull'età: si va avanti.
  known.add('a');
  assert.deepEqual(await run({ maxPages: 6, isKnown, isRelevant }, async (n) => [book[3]!, book[1]!][n - 1] ?? []), { ids: 't3at1', report: { pages: 2, stop: 'known' } });
});

test('paginate: un blocco dopo la prima pagina tiene quelle lette; sulla prima fallisce', async () => {
  const blocked = async (n: number) => { if (n === 3) throw new BlockedError('captcha'); return pages[n]!; };
  const r = await run({ maxPages: 6 }, blocked);
  assert.equal(r.ids, 'abcd');
  assert.equal(r.report.stop, 'error');
  assert.match(r.report.error!, /pagina 3: .*captcha/);
  await assert.rejects(paginate(async () => { throw new BlockedError('captcha'); }, { maxPages: 6, pauseMs: 0 }), /captcha/);
  assert.equal(describePages({ pages: 4, stop: 'known' }), 'pagine 1-4 (poi già viste)');
});

test('paginate: scansione fermata finisce la pagina in corso, non legge le altre e non vale come lettura a fondo', async () => {
  const ctrl = new AbortController();
  const r = await run({ maxPages: 6, signal: ctrl.signal }, async (n) => {
    if (n === 2) ctrl.abort(); // fermata mentre legge la 2
    return pages[n] ?? [];
  });
  assert.deepEqual(r, { ids: 'abcd', report: { pages: 2, stop: 'stopped' } });
  assert.equal(readToDepth(r.report), false, 'la prossima scansione la rilegge a fondo');
  assert.equal(describePages(r.report), 'pagine 1-2 (scansione fermata)');
});

test('URL di pagina e filtro locali: quelli misurati dal vivo il 06/12', () => {
  const p = { id: 'b', city: 'torino', label: 'Torino · bilocale', maxPrice: 748, minRooms: 2, maxRooms: 2 };
  assert.equal(idealista.pageUrl(p, 1), 'https://www.idealista.it/affitto-case/torino-torino/con-prezzo_748,bilocali-2/?ordine=pubblicazione-desc');
  assert.equal(idealista.pageUrl(p, 3), 'https://www.idealista.it/affitto-case/torino-torino/con-prezzo_748,bilocali-2/lista-3.htm?ordine=pubblicazione-desc');
  assert.equal(idealista.buildUrl(p), idealista.pageUrl(p, 1));
  assert.equal(roomsSlug({ minRooms: 1, maxRooms: 2 }), null, 'più valori insieme: non provato, niente filtro');
  assert.equal(roomsSlug({ minRooms: 1, maxRooms: 1 }), 'monolocali-1');
  assert.equal(roomsSlug({}), null);
  assert.match(subito.pageUrl(p, 2), /\?order=datedesc&ps=0&pe=748&rs=2&re=2&o=2$/);
  assert.equal(subito.pageUrl(p, 1), subito.buildUrl(p));
  assert.match(immobiliare.pageUrl(p, 2), /&localiMassimo=2&pag=2$/);
});

test('lettura a fondo: la prima volta senza fermarsi alle pagine note, poi a regime', async () => {
  const known = new Set(['1', '2']);
  const pages: Record<number, string[]> = { 1: ['1', '2'], 2: ['3', '4'], 3: [] };
  const read = async (n: number): Promise<Listing[]> => (pages[n] ?? []).map((id) => ({ source: 'immobiliare', id, url: id, title: id }) as Listing);
  // Pagina 1 già in archivio dalle versioni con una pagina sola: a fondo si va avanti lo stesso.
  const deep = await paginate(read, { maxPages: 12, isKnown: (l) => known.has(l.id), stopOnKnown: false, pauseMs: 0 });
  assert.deepEqual(deep.map((l) => l.id), ['1', '2', '3', '4']);
  const usual = await paginate(read, { maxPages: 6, isKnown: (l) => known.has(l.id), pauseMs: 0 });
  assert.deepEqual(usual.map((l) => l.id), ['1', '2']);

  const s = { id: 'torino-monolocale', maxPrice: 748, minRooms: 1, maxRooms: 1 };
  const key = depthKey('immobiliare', s);
  assert.deepEqual(pagingPlan({}, key), { deep: true, maxPages: 12, stopOnKnown: false });
  assert.deepEqual(pagingPlan({ [key]: '2026-12-06' }, key), { deep: false, maxPages: 6, stopOnKnown: true });
  assert.notEqual(depthKey('immobiliare', { ...s, maxPrice: 700 }), key, 'tetto diverso: si rilegge a fondo');
  assert.equal(readToDepth({ pages: 3, stop: 'end' }), true);
  assert.equal(readToDepth({ pages: 2, stop: 'error', error: 'x' }), false);

  const dir = await mkdtemp(join(tmpdir(), 'hf-depth-'));
  try {
    const path = join(dir, 'paging.json');
    assert.deepEqual(await loadDepthMarks(path), {});
    await saveDepthMarks({ [key]: '2026-12-06' }, path);
    assert.deepEqual(await loadDepthMarks(path), { [key]: '2026-12-06' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('solo privati: ogni portale a modo suo, chiave di lettura a fondo separata', () => {
  const s = { id: 'b', city: 'torino', label: 'b', maxPrice: 700, minRooms: 2, maxRooms: 2 };
  const p = { ...s, privati: true };
  assert.match(subito.buildUrl(p), /[?&]advt=0/);
  assert.doesNotMatch(subito.buildUrl(s), /advt/);
  assert.match(immobiliare.buildUrl(p), /[?&]noAgenzie=1/);
  assert.doesNotMatch(immobiliare.buildUrl(s), /noAgenzie/);
  assert.match(idealista.pageUrl(p, 2), /lista-2\.htm\?ordine=da-privati-asc$/);
  assert.match(idealista.pageUrl(s, 1), /\?ordine=pubblicazione-desc$/);
  assert.equal(depthKey('immobiliare', p), `${depthKey('immobiliare', s)}:privati`);
});

test('paginate: con stopWhen si ferma dopo la pagina con la prima agenzia, e vale come lettura a fondo', async () => {
  const mk = (id: string, company: boolean): Listing => ({ source: 'immobiliare', id, url: id, title: id, price: 500, advertiser: company ? { company: true, name: 'A' } : null });
  const pages = [[mk('1', false), mk('2', false)], [mk('3', false), mk('4', true)], [mk('5', true)]];
  let report: PageReport | undefined;
  const got = await paginate(async (n) => pages[n - 1] ?? [], { maxPages: 6, pauseMs: 0, stopWhen: (l) => l.advertiser?.company === true, report: (r) => { report = r; } });
  assert.deepEqual(got.map((l) => l.id), ['1', '2', '3', '4']);
  assert.equal(report?.stop, 'agency');
  assert.equal(readToDepth(report!), true);
  assert.match(describePages(report!), /poi solo agenzie/);
});

test('gruppi Facebook: lettura completa se mai fatta o più vecchia di 24 ore, poi stop ai già visti (1.15.0)', () => {
  const url = 'https://www.facebook.com/groups/1';
  const now = Date.parse('2026-12-10T21:00:00Z');
  assert.equal(fbGroupDepthKey(url), 'fb-group:https://www.facebook.com/groups/1/');
  assert.equal(fbGroupDeep({}, url, now), true);
  assert.equal(fbGroupDeep({ [fbGroupDepthKey(url)]: '2026-12-10T08:00:00Z' }, url, now), false);
  assert.equal(fbGroupDeep({ [fbGroupDepthKey(url)]: '2026-12-09T20:00:00Z' }, url, now), true);
  assert.equal(fbGroupDeep({ [fbGroupDepthKey(url)]: 'rotto' }, url, now), true);
});

test('stesse pagine, una lettura: Wikicasa e Casa.it non distinguono monolocali e bilocali (14/12)', async () => {
  const { sharedReadKey } = await import('../src/core/pipeline.js');
  const { wikicasa } = await import('../src/sources/wikicasa.js');
  const { casa } = await import('../src/sources/casa.js');
  const area: [number, number][] = [[45.03, 7.64], [45.06, 7.64], [45.06, 7.67]];
  const mono = { id: 'torino-monolocale', city: 'torino', label: 'm', maxPrice: 825, minRooms: 1, maxRooms: 1, area };
  const bilo = { ...mono, id: 'torino-bilocale', label: 'b', minRooms: 2, maxRooms: 2 };
  assert.equal(sharedReadKey(wikicasa, mono), sharedReadKey(wikicasa, bilo));
  assert.equal(sharedReadKey(casa, mono), sharedReadKey(casa, bilo));
  // I portali coi locali nell'indirizzo restano due letture; la gemella «solo privati» è un'altra.
  assert.notEqual(sharedReadKey(immobiliare, mono), sharedReadKey(immobiliare, bilo));
  assert.notEqual(sharedReadKey(casa, mono), sharedReadKey(casa, { ...mono, privati: true }));
  // Area o tetto diversi: pagine diverse.
  assert.notEqual(sharedReadKey(wikicasa, mono), sharedReadKey(wikicasa, { ...bilo, area: [...area, [45.03, 7.67]] }));
  assert.notEqual(sharedReadKey(casa, mono), sharedReadKey(casa, { ...bilo, maxPrice: 700 }));
});
