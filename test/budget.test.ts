import { test } from 'node:test';
import assert from 'node:assert/strict';
import { budgetLimits, monthlyCost, speseMensili } from '../src/core/budget.js';
import { applyRules, checkRules } from '../src/core/rules.js';
import { normalizeProfile, renderCriteria, type Profile } from '../src/config/profile.js';
import { portalPriceCap } from '../src/core/pipeline.js';
import type { StoredListing } from '../src/core/store.js';
import type { ListingFields } from '../src/core/types.js';

const NOW = '2026-12-06T10:00:00.000Z';
const B = { totale: 750, utenze: 70, tolleranza: 10 };

test('speseMensili: le forme viste negli annunci', () => {
  assert.equal(speseMensili('70 €/mese'), 70);
  assert.equal(speseMensili('circa 70 euro'), 70);
  assert.equal(speseMensili('Spese condominiali: 70 €/mese'), 70);
  assert.equal(speseMensili('incluse'), 0);
  assert.equal(speseMensili('spese comprese nel canone'), 0);
  assert.equal(speseMensili('600 € annue'), 50);
  assert.equal(speseMensili('250 (ott-apr) / 150'), 200);
  assert.equal(speseMensili('50 + riscaldamento 40'), 90);
  assert.equal(speseMensili('1.200 € all\'anno'), 100);
  assert.equal(speseMensili('cauzione 2 mesi'), null);
  // Testi veri dell'archivio di C (06/12).
  assert.equal(speseMensili('non incluse'), null);
  assert.equal(speseMensili('escluse; con tutte le spese incluse 900€'), null);
  assert.equal(speseMensili('40-45 al mese'), 43);
  assert.equal(speseMensili('condominio 50€/mese + riscaldamento centralizzato 65€/mese'), 115);
  assert.equal(speseMensili('130€/mese di acconto per condominio e riscaldamento, salvo conguaglio'), 130);
  // Righe COSTI di Immobiliare (06/12): mese e anno insieme.
  assert.equal(speseMensili('Spese condominiali: € 70/mese · Spese riscaldamento: € 720/anno'), 130);
  assert.equal(speseMensili('70 €/mese + riscaldamento 720 €/anno'), 130);
  assert.equal(speseMensili('Spese condominiali: € 50/mese · libero'), 50);
  assert.equal(speseMensili('da chiedere'), null);
  assert.equal(speseMensili(null), null);
});

test('budget: limiti e conto al mese', () => {
  assert.deepEqual(budgetLimits(B), { soft: 680, hard: 748 });
  assert.deepEqual(monthlyCost(530, '70 €/mese', B), { affitto: 530, spese: 70, utenze: 70, totale: 670, sopra: 0 });
  assert.deepEqual(monthlyCost(700, null, B), { affitto: 700, spese: null, utenze: 70, totale: 770, sopra: 20 });
  // Utenze già nelle spese: non si contano due volte.
  assert.equal(monthlyCost(500, '200€/mese forfettario (riscaldamento, luce, gas, condominio)', B).totale, 700);
  assert.equal(monthlyCost(500, '100 condominio + 100 utenze', B).utenze, 0);
  assert.equal(monthlyCost(500, '50 €/mese condominiali, utenze escluse', B).utenze, 70);
  assert.equal(monthlyCost(500, "70€/mese forfettari (condominio); riscaldamento e acqua a parte, utenze escluse", B).utenze, 70);
});

const fields = (over: Partial<ListingFields> = {}): ListingFields => ({
  citta: 'Torino', zona: null, tipologia: 'bilocale', prezzo: null, spese: null, m2: null, locali: 2, bagni: null,
  piano: null, ascensore: null, arredato: 'sì', classe_energetica: null, riscaldamento: null, aria_condizionata: null,
  disponibile_da: null, tipo_contratto: null, vincoli_inquilino: [], contatto: null, riassunto: null, ...over,
});
const rec = (price: number, spese: string | null = null): StoredListing => ({
  key: `subito:${price}:${spese}`,
  listing: { source: 'subito', id: '1', url: 'u', title: 'Bilocale', price },
  ai: { score: 70, verdict: '', pros: [], cons: [], worthVisit: true },
  fields: fields({ spese }),
  visionSummary: null, photos: [], channel: 'subito', firstSeen: NOW, lastSeen: NOW, status: 'new', notified: false, city: 'torino',
});
const profile = (over: Partial<Profile> = {}): Profile => ({
  searches: [{ id: 'b', city: 'torino', label: 'Torino · bilocale', maxPrice: 700, minRooms: 2, maxRooms: 2, tipo: 'bilocale' }],
  zones: [], musts: [], notes: '', ...over,
});

test('regola prezzo col budget: dentro, di poco sopra (visibile col conto), troppo sopra (scartato)', () => {
  const p = profile({ budget: B });
  assert.equal(checkRules(rec(600, '70 €/mese'), p), null);
  // 720 €: oltre il tetto della ricerca (700) ma entro la tolleranza del budget → resta, col conto.
  const sopra = rec(720);
  assert.equal(checkRules(sopra, p), null);
  applyRules([sopra], p, NOW);
  assert.equal(sopra.status, 'new');
  assert.deepEqual(sopra.cost, { affitto: 720, spese: null, utenze: 70, totale: 790, sopra: 40 });
  const caro = checkRules(rec(700, '60 €/mese'), p);
  assert.equal(caro?.rule, 'prezzo');
  assert.match(caro!.reason, /700 € \+ 60 € di spese, ≈ 830 € al mese con le utenze: oltre il budget di 750 €/);
  // Senza budget vale il tetto della ricerca, come prima, e nessun conto sulla scheda.
  const r = rec(720);
  assert.equal(checkRules(r, profile())?.rule, 'prezzo');
  applyRules([r], profile(), NOW);
  assert.equal(r.cost, undefined);
});

test('budget nel profilo: normalizzato, nel testo per l\'AI, tetto dei portali', () => {
  const p = normalizeProfile({ ...profile(), budget: { totale: 750, utenze: 70, tolleranza: 10 }, commute: { aPiediMax: 30, mezziMax: 25, cambiMax: 1, arrivo: '09:00' }, ingresso: '2027-01-01' });
  assert.deepEqual(p.budget, B);
  assert.equal(p.ingresso, '2027-01-01');
  assert.equal(normalizeProfile({ ...profile(), budget: { totale: 'tanto' } as never, ingresso: '2027-02-30' }).budget, undefined);
  assert.equal(normalizeProfile({ ...profile(), ingresso: '2027-02-30' }).ingresso, undefined);
  const text = renderCriteria(p);
  assert.match(text, /BUDGET TUTTO COMPRESO: 750€/);
  assert.match(text, /SPOSTAMENTI .* coi mezzi fino a 25 min con al massimo 1 cambio \(arrivo alle 09:00/);
  assert.match(text, /INGRESSO: la casa serve dal 01\/01\/2027/);
  assert.doesNotMatch(text, /≤ 700€/, 'col budget i tetti delle ricerche non si scrivono');
  assert.equal(portalPriceCap(p), 748);
  assert.equal(portalPriceCap(profile()), null);
});

test('speseFromDesc: le spese del portale dalla riga COSTI (Immobiliare e Idealista, 06/12)', async () => {
  const { speseFromDesc } = await import('../src/core/budget.js');
  assert.equal(speseFromDesc('testo\nCOSTI: Spese condominiali: € 70/mese · Spese riscaldamento: € 720/anno · Disponibile dal 15/12/2026'),
    'Spese condominiali: € 70/mese · Spese riscaldamento: € 720/anno');
  assert.equal(speseFromDesc("COSTI: Prezzo dell'immobile: 600 €/mese Prezzo al m²: 12,77 €/m² Spese condominiali: 60 €/mese Fai una controproposta"), 'Spese condominiali: 60 €/mese');
  assert.equal(speseFromDesc('COSTI: Cauzione: € 1.500'), null);
  assert.equal(speseFromDesc(null), null);
  // Il conto usa il dato del portale anche se l'AI non l'ha letto.
  const r = rec(500);
  r.listing.desc = 'x\nCOSTI: Spese condominiali: € 100/mese · libero';
  applyRules([r], profile({ budget: B }), NOW);
  assert.equal(r.cost?.totale, 670);
});

test('store: la riga COSTI della scheda resta anche quando l\'elenco torna senza', async () => {
  const { ListingStore } = await import('../src/core/store.js');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const store = await ListingStore.load(join(tmpdir(), `hf-costi-${process.pid}-${Date.now()}.json`));
  const l = { source: 'immobiliare', id: '9', url: 'u', title: 'Bilocale', price: 500, desc: 'Bel bilocale arredato.' };
  store.upsert({ ...l, desc: `${l.desc}\nCOSTI: Spese condominiali: € 100/mese` }, NOW);
  const again = store.upsert({ ...l, desc: 'Bel bilocale arredato, luminoso e silenzioso, vicino ai servizi.' }, NOW);
  assert.match(again.listing.desc ?? '', /luminoso[\s\S]*COSTI: Spese condominiali: € 100\/mese/);
});

test('speseFromDesc: righe vere delle schede Idealista e Immobiliare (07/12), e scheda senza spese', async () => {
  const { speseFromDesc, speseMensili } = await import('../src/core/budget.js');
  const ide = "x\nCOSTI: Prezzo dell'immobile: 600 €/mese Prezzo al m²: 10,91 €/m² Spese condominiali: 50 €/mese Cauzione di 2 mesi";
  assert.equal(speseMensili(speseFromDesc(ide)!), 50);
  const imm = 'x\nCOSTI: Spese condominiali: € 120/mese · Spese riscaldamento: € 1.300/anno · Disponibile dal 31/12/2026';
  assert.equal(speseMensili(speseFromDesc(imm)!), 228);
  assert.equal(speseFromDesc('x\nCOSTI: non indicate nella scheda'), null);
});

test('spostamenti: con un\'area disegnata, fino a 10 min oltre le soglie è un contro leggero (10/12)', () => {
  const commute = { aPiediMax: 30, mezziMax: 30, cambiMax: 1, arrivo: '09:00' };
  const conArea = renderCriteria(normalizeProfile({ ...profile(), commute, zones: [{ city: 'torino', keep: [], avoid: [], area: { polygon: [[45.02, 7.63], [45.06, 7.63], [45.06, 7.68]] } }] }));
  assert.match(conArea, /coi mezzi fino a 30 min/);
  assert.match(conArea, /dentro l'area disegnata \(riga AREA «dentro»\): fino a 10 min oltre le soglie è un contro leggero/);
  assert.doesNotMatch(renderCriteria(normalizeProfile({ ...profile(), commute })), /riga AREA/, 'senza area la riga non serve');
});
