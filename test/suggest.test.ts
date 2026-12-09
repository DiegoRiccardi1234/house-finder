import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestCriterion } from '../src/core/suggest.js';

const p = (musts: string[] = [], requisiti = {}) => ({ musts, requisiti });

test('motivo → criterio: requisiti per arredo e seminterrato, frase per i difetti della casa', () => {
  assert.deepEqual(suggestCriterion('Non arredata', p()), { kind: 'requisito', patch: { arredato: 'obbligatorio' }, label: 'Solo case arredate' });
  assert.equal(suggestCriterion('non arredata', p([], { arredato: 'obbligatorio' })), null, 'già nei requisiti');
  assert.equal(suggestCriterion('è un seminterrato', p())?.kind, 'requisito');
  assert.deepEqual(suggestCriterion('Doccia in cucina', p()), { kind: 'must', text: 'Niente doccia o bagno in cucina', label: 'Niente doccia o bagno in cucina' });
  assert.equal(suggestCriterion('Open space', p())?.kind, 'must');
  assert.equal(suggestCriterion('troppo rumorosa, sulla ferrovia', p())?.kind, 'must', 'scritto a mano: diventa la frase');
  assert.equal(suggestCriterion('troppo rumorosa, sulla ferrovia', p())?.label, 'Troppo rumorosa, sulla ferrovia');
});

test('motivo → niente da proporre: zona, prezzo, foto, già fra i criteri, vuoto', () => {
  for (const r of ['Zona', 'Prezzo', 'troppo cara', 'foto brutte', 'quartiere lontano', '', 'ok']) assert.equal(suggestCriterion(r, p()), null, r);
  assert.equal(suggestCriterion('doccia in cucina', p(['Niente open space; bagno separato (no doccia in cucina)'])), null);
  assert.equal(suggestCriterion('Open space', p(['Niente open space; bagno separato'])), null);
});
