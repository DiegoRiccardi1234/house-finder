import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forAi, rescoreTargets } from '../src/core/pipeline.js';
import type { StoredListing } from '../src/core/store.js';

const ai = (score: number) => ({ score, verdict: 'v', pros: [], cons: [], worthVisit: true });
const rec = (key: string, over: Partial<StoredListing> = {}, listing: Partial<StoredListing['listing']> = {}): StoredListing => ({
  key, listing: { source: 'subito', id: key, url: `https://x/${key}`, title: 'Bilocale', price: 450, ...listing },
  ai: ai(80), fields: null, visionSummary: null, photos: [], channel: 'subito',
  firstSeen: 'x', lastSeen: 'x', status: 'new', notified: false, ...over,
});
const PAID = "Finalmente casa non è un'agenzia immobiliare e non svolge attività di mediazione. E' un servizio informativo";

test('forAi: chi pubblica in testa, poi le foto, poi il testo', () => {
  const l = forAi({ source: 'subito', id: '1', url: 'u', title: 't', price: 1, desc: PAID, advertiser: { company: true, name: 'Finalmente Casa' } }, 'luminoso');
  const lines = l.desc!.split('\n');
  assert.match(lines[0]!, /^CHI PUBBLICA \(dato certo\): servizio a pagamento «Finalmente Casa»/);
  assert.equal(lines[1], 'FOTO: luminoso');
  assert.equal(forAi({ source: 'fb-group', id: '1', url: 'u', title: 't', price: 1, desc: 'ciao' }).desc, 'ciao');
});

test('rescoreTargets: visibili il cui «chi pubblica» è cambiato dopo il voto, una volta sola', () => {
  const list = [
    rec('gorizia', { status: 'favorite', ai: ai(90) }, { desc: PAID }), // vecchio: mai saputo
    rec('agenzia', {}, { advertiser: { company: true, name: 'Tecnocasa' } }),
    rec('giafatto', { scoredContact: 'agenzia' }, { advertiser: { company: true, name: 'X' } }),
    rec('ignoto', {}), // il codice non sa chi pubblica: niente da correggere
    rec('scartato', { status: 'dismissed' }, { desc: PAID }),
    rec('senzavoto', { ai: null }, { desc: PAID }),
  ];
  assert.deepEqual(rescoreTargets(list).map((r) => r.key), ['gorizia', 'agenzia']);
});
