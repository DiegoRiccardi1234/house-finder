import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describePhotos } from '../src/ai/vision.js';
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
