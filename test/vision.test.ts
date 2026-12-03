import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describePhotos } from '../src/ai/vision.js';
import { saveConnectionConfig } from '../src/ai/connections.js';
import { RuntimeError } from '../src/ai/runtime.js';
import { invalidateCreds, saveKey, setPrimary } from '../src/ai/credentials.js';
import { CATALOG } from '../src/ai/providers/catalog.js';
import { getProvider, invalidateRegistry } from '../src/ai/providers/registry.js';
import { clearPenalties, penaltyScore } from '../src/ai/endpoint-health.js';
import type { Listing } from '../src/core/types.js';

/** Due provider con vision e chiavi finte: la chat è sempre mockata, niente rete. */
async function withTwoProviders(fn: () => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'hf-vision-'));
  await mkdir(join(dir, 'local'), { recursive: true });
  const envNames = ['DATA_DIR', 'AI_MODEL', 'AI_PROVIDER', 'VISION_MODEL', ...CATALOG.map((s) => s.envVar)];
  const previous = new Map(envNames.map((name) => [name, process.env[name]]));
  for (const name of envNames) delete process.env[name];
  process.env.DATA_DIR = dir;
  invalidateCreds();
  invalidateRegistry();
  clearPenalties();
  try {
    await saveKey('groq', 'fake-offline-key');
    await saveKey('google', 'fake-offline-key');
    await setPrimary('groq');
    await fn();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    invalidateCreds();
    invalidateRegistry();
    clearPenalties();
    await rm(dir, { recursive: true, force: true });
  }
}

const listing = (id: string): Listing => ({
  source: 'subito', id, title: 'Casa', url: `https://example.invalid/${id}`, price: 500, thumb: `https://example.invalid/${id}.jpg`,
});

const rateLimited = () => Object.assign(new Error('Provider returned error'), { status: 429 });

test('describePhotos: primo modello in 429 → le foto passano al modello dopo, e il primo non si richiama', async (t) => {
  await withTwoProviders(async () => {
    const groqModels: string[] = [];
    let googleCalls = 0;
    t.mock.method(getProvider('groq'), 'chat', async (req: { model: string }) => {
      groqModels.push(req.model);
      throw rateLimited();
    });
    t.mock.method(getProvider('google'), 'chat', async () => {
      googleCalls++;
      return { text: 'Stanza luminosa, arredata.', finishReason: 'stop' };
    });

    const out = await describePhotos(['a', 'b', 'c', 'd'].map(listing));

    assert.equal(out.size, 4, 'tutte le foto descritte dal modello di ripiego');
    assert.equal(out.get('subito:a'), 'Stanza luminosa, arredata.');
    assert.equal(googleCalls, 4);
    // Concorrenza 3: il primo blocco può colpire groq fino a 3 volte, poi è escluso per il resto della run.
    assert.ok(groqModels.length <= 3, `groq richiamato ${groqModels.length} volte`);
    assert.ok(penaltyScore(`groq::${groqModels[0]}`) > 0, 'il 429 penalizza il modello');
  });
});

test('describePhotos: errore non di modello (es. foto illeggibile) non esclude il modello per le foto dopo', async (t) => {
  await withTwoProviders(async () => {
    let groqCalls = 0;
    t.mock.method(getProvider('groq'), 'chat', async (req: { messages: Array<{ content: Array<{ type: string; url?: string }> }> }) => {
      groqCalls++;
      const url = req.messages[0]!.content.find((p) => p.type === 'image')?.url ?? '';
      if (url.includes('/a.jpg')) throw Object.assign(new Error('bad image'), { status: 400 });
      return { text: 'Cucina moderna.', finishReason: 'stop' };
    });
    t.mock.method(getProvider('google'), 'chat', async () => {
      throw Object.assign(new Error('bad image'), { status: 400 });
    });

    const out = await describePhotos(['a', 'b'].map(listing));

    assert.equal(out.has('subito:a'), false);
    assert.equal(out.get('subito:b'), 'Cucina moderna.');
    assert.equal(groqCalls, 2);
  });
});

test('describePhotos: tutti i modelli in 429 → nessuna descrizione, niente eccezioni', async (t) => {
  await withTwoProviders(async () => {
    t.mock.method(getProvider('groq'), 'chat', async () => { throw rateLimited(); });
    t.mock.method(getProvider('google'), 'chat', async () => { throw rateLimited(); });
    const out = await describePhotos(['a', 'b'].map(listing));
    assert.equal(out.size, 0);
  });
});

test('describePhotos: connessione scelta per le foto giù → ripiego sui modelli configurati, connessione non richiamata', async (t) => {
  await withTwoProviders(async () => {
    // La connessione delle foto (qui un'API finta su google, in produzione Claude Code) fallisce sempre.
    await saveConnectionConfig({ version: 1, tasks: { vision: { connectionId: 'foto' } },
      connections: [{ id: 'foto', label: 'Foto', kind: 'api', provider: 'google', model: 'g-vision', vision: true, enabled: true }] });
    let routeCalls = 0;
    t.mock.method(getProvider('google'), 'chat', async (req: { model: string }) => {
      if (req.model === 'g-vision') routeCalls++;
      throw rateLimited();
    });
    t.mock.method(getProvider('groq'), 'chat', async () => ({ text: 'Bagno ristrutturato.', finishReason: 'stop' }));
    const lines: string[] = [];

    const out = await describePhotos(['a', 'b', 'c', 'd', 'e'].map(listing), (m) => lines.push(m));

    assert.equal(out.size, 5, 'ogni foto descritta dal ripiego');
    assert.equal(out.get('subito:e'), 'Bagno ristrutturato.');
    assert.ok(routeCalls <= 3, `connessione richiamata ${routeCalls} volte: dopo il primo blocco va esclusa`);
    assert.match(lines[0]!, /connessione del task \(ripiego: /);
  });
});

test('describePhotos: connessione scelta che risponde → nessun modello di ripiego chiamato', async (t) => {
  await withTwoProviders(async () => {
    await saveConnectionConfig({ version: 1, tasks: { vision: { connectionId: 'foto' } },
      connections: [{ id: 'foto', label: 'Foto', kind: 'api', provider: 'google', model: 'g-vision', vision: true, enabled: true }] });
    let others = 0;
    t.mock.method(getProvider('google'), 'chat', async (req: { model: string }) => {
      if (req.model !== 'g-vision') others++;
      return { text: 'NON È UNA FOTO REALE: disegno a matita.', finishReason: 'stop' };
    });
    t.mock.method(getProvider('groq'), 'chat', async () => { others++; return { text: 'x', finishReason: 'stop' }; });

    const out = await describePhotos(['a', 'b'].map(listing));

    assert.equal(out.get('subito:a'), 'NON È UNA FOTO REALE: disegno a matita.');
    assert.equal(others, 0);
  });
});

test('describePhotos: foto in formato non letto dalla connessione → solo quella salta, la connessione resta', async (t) => {
  await withTwoProviders(async () => {
    await saveConnectionConfig({ version: 1, tasks: { vision: { connectionId: 'foto' } },
      connections: [{ id: 'foto', label: 'Foto', kind: 'api', provider: 'google', model: 'g-vision', vision: true, enabled: true }] });
    let routeCalls = 0;
    t.mock.method(getProvider('google'), 'chat', async (req: { model: string; messages: Array<{ content: Array<{ type: string; url?: string }> }> }) => {
      if (req.model !== 'g-vision') throw rateLimited();
      routeCalls++;
      const url = req.messages[0]!.content.find((p) => p.type === 'image')?.url ?? '';
      if (url.includes('/a.jpg')) throw new RuntimeError('unsupported_capability');
      return { text: 'Cucina nuova.', finishReason: 'stop' };
    });
    t.mock.method(getProvider('groq'), 'chat', async () => { throw rateLimited(); });

    const out = await describePhotos(['a', 'b', 'c', 'd', 'e'].map(listing));

    assert.equal(routeCalls, 5, 'la connessione prova tutte le foto');
    assert.equal(out.size, 4);
    assert.equal(out.has('subito:a'), false);
  });
});
