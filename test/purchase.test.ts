import { test } from 'node:test';
import assert from 'node:assert/strict';
import { median, mortgagePayment, pricePerSqmVsZone, purchaseCosts, valoreCatastale } from '../src/core/purchase.js';

test('rata: 150.000 € al 3% in 25 anni ≈ 711 €; tasso zero = quota fissa', () => {
  assert.equal(mortgagePayment(150000, 3, 25), 711);
  assert.equal(mortgagePayment(120000, 0, 20), 500);
  assert.equal(mortgagePayment(0, 3, 25), 0);
});

test('imposte da privato: 2% del valore catastale (minimo 1.000 €) + 50 + 50', () => {
  assert.equal(Math.round(valoreCatastale(500, true)), 57750);
  const c = purchaseCosts({ prezzo: 180000, rendita: 500, venditore: 'privato', primaCasa: true, mutuo: 0, agenzia: false });
  assert.equal(c.imposte, 1255); // 57.750 × 2% = 1.155 + 100
  const small = purchaseCosts({ prezzo: 90000, rendita: 300, venditore: 'privato', primaCasa: true, mutuo: 0, agenzia: false });
  assert.equal(small.imposte, 1100, 'minimo 1.000 € di registro');
  const seconda = purchaseCosts({ prezzo: 180000, rendita: 500, venditore: 'privato', primaCasa: false, mutuo: 0, agenzia: false });
  assert.equal(seconda.imposte, Math.round(valoreCatastale(500, false) * 0.09 + 100));
});

test('imposte da impresa: IVA 4% prima casa + 600; mutuo 0,25%; agenzia 3% + IVA; notaio stimato', () => {
  const c = purchaseCosts({ prezzo: 200000, venditore: 'impresa', primaCasa: true, mutuo: 160000, agenzia: true });
  assert.equal(c.imposte, 8600);
  assert.equal(c.impostaMutuo, 400);
  assert.equal(c.agenzia, 7320);
  assert.equal(c.notaio, 3200);
  assert.equal(c.totale, 8600 + 400 + 7320 + 3200);
});

test('rendita mancante: imposte non calcolate e detto cosa chiedere', () => {
  const c = purchaseCosts({ prezzo: 150000, primaCasa: true, mutuo: 0, agenzia: false });
  assert.equal(c.imposte, null);
  assert.ok(c.note.some((n) => /rendita catastale/.test(n)));
  assert.ok(c.note.some((n) => /privato o impresa/.test(n)));
});

test('€/m² rispetto alla zona: mediana delle vicine, solo con almeno 8 confronti', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 3);
  const near = Array.from({ length: 8 }, (_, i) => ({ prezzo: 100000 + i * 10000, m2: 50 }));
  const r = pricePerSqmVsZone({ prezzo: 120000, m2: 50 }, near)!;
  assert.equal(r.confronti, 8);
  assert.equal(r.zona, 2700);
  assert.equal(r.own, 2400);
  assert.equal(r.diffPct, -11);
  assert.equal(pricePerSqmVsZone({ prezzo: 120000, m2: 50 }, near.slice(0, 7)), null);
});
