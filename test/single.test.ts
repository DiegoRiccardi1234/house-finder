import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { identifyListingUrl, immobiliareCosts, subitoAdFromFlight, UnsupportedLinkError } from '../src/sources/single.js';
import { ingest } from '../src/core/pipeline.js';
import { ListingStore } from '../src/core/store.js';
import { invalidateProfile } from '../src/config/profile.js';

test('identifyListingUrl: i tre portali con lo stesso id delle scansioni, gli altri link spiegati', () => {
  assert.deepEqual(identifyListingUrl('https://www.idealista.it/immobile/23751847/?xtmc=foo'), { source: 'idealista', id: '23751847', url: 'https://www.idealista.it/immobile/23751847/' });
  assert.deepEqual(identifyListingUrl(' https://m.subito.it/appartamenti/appartamento-torino-tunisi-131arg-torino-670641153.htm?utm=x '), {
    source: 'subito', id: '670641153', url: 'https://www.subito.it/appartamenti/appartamento-torino-tunisi-131arg-torino-670641153.htm',
  });
  assert.deepEqual(identifyListingUrl('https://www.immobiliare.it/annunci/134912951/'), { source: 'immobiliare', id: '134912951', url: 'https://www.immobiliare.it/annunci/134912951/' });
  assert.throws(() => identifyListingUrl('https://www.facebook.com/groups/1/posts/2/'), /Facebook/);
  // 1.16.0: Bakeca, Wikicasa e Casa.it, con l'id delle scansioni; Flatsearch no, con la via da seguire.
  assert.deepEqual(identifyListingUrl('https://torino.bakeca.it/dettaglio/offro-casa/bilocale-arredato-in-affitto-transitorio-a-studenti-o-trasfertisti-corso-unione-767a301377730?from-premium'), {
    source: 'bakeca', id: '767a301377730', url: 'https://torino.bakeca.it/dettaglio/offro-casa/bilocale-arredato-in-affitto-transitorio-a-studenti-o-trasfertisti-corso-unione-767a301377730',
  });
  assert.deepEqual(identifyListingUrl('https://www.wikicasa.it/annuncio/31556082'), { source: 'wikicasa', id: '31556082', url: 'https://www.wikicasa.it/annuncio/31556082' });
  assert.deepEqual(identifyListingUrl('https://www.casa.it/immobili/55427275/?x=1'), { source: 'casa', id: '55427275', url: 'https://www.casa.it/immobili/55427275/' });
  assert.throws(() => identifyListingUrl('https://www.wikicasa.it/affitto-case/torino/'), /non porta a un annuncio/);
  assert.throws(() => identifyListingUrl('https://flatsearch.it/annuncio/123'), /Flatsearch/);
  assert.throws(() => identifyListingUrl('https://www.tecnocasa.it/annuncio/1'), /tecnocasa\.it: si possono aggiungere/);
  assert.throws(() => identifyListingUrl('https://www.idealista.it/affitto-case/torino-torino/'), /non porta a un annuncio/);
  assert.throws(() => identifyListingUrl('ciao'), UnsupportedLinkError);
});

test('subitoAdFromFlight: l\'annuncio dal flusso React, anche spezzato e con graffe nelle stringhe', () => {
  const ad = { kind: 'AdItem', subject: 'Appartamento Torino [tunisi 131ARG]', body: '$49', urls: { default: 'https://www.subito.it/appartamenti/x-670641153.htm' },
    features: { '/price': { values: [{ key: '700', value: '700 €' }] } }, note: 'una } graffa e un "virgolettato"' };
  const flight = `41:["$","$L48",null,${JSON.stringify({ ad })}]`;
  const parsed = subitoAdFromFlight([flight.slice(0, 50), flight.slice(50)]);
  assert.equal(parsed?.subject, 'Appartamento Torino [tunisi 131ARG]');
  assert.equal(subitoAdFromFlight(['niente qui']), null);
});

test('immobiliareCosts: spese, cauzione e disponibilità dalla scheda (dati veri del 06/12)', () => {
  assert.equal(
    immobiliareCosts({ costs: { condominiumExpenses: '€ 50/mese', deposit: '€ 1.500' }, availability: 'Disponibile dal 15/12/2026' }),
    'COSTI: Spese condominiali: € 50/mese · Cauzione: € 1.500 · Disponibile dal 15/12/2026',
  );
  assert.equal(immobiliareCosts({}), null);
});

test('ingest manuale: valutato anche se le regole lo scarterebbero, mai nascosto, motivo come avviso', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hf-add-'));
  await mkdir(join(dir, 'local'), { recursive: true });
  const prev = process.env.DATA_DIR;
  process.env.DATA_DIR = dir;
  await writeFile(join(dir, 'local', 'profile.json'), JSON.stringify({
    searches: [{ id: 'b', city: 'torino', label: 'Torino · bilocale', maxPrice: 700, minRooms: 2, maxRooms: 2, tipo: 'bilocale' }],
    zones: [], musts: [], notes: '', budget: { totale: 750, utenze: 70, tolleranza: 10 },
  }));
  invalidateProfile();
  try {
    const store = await ListingStore.load(join(dir, 'listings.json'));
    const l = { source: 'idealista', id: '1', url: 'https://www.idealista.it/immobile/1/', title: 'Bilocale caro', price: 900, rooms: 2 };
    const r = await ingest([l], 'idealista', { store, score: false, geocode: false, walk: false, transit: false, log: () => {} }, { manual: true });
    assert.equal(r.fresh, 1);
    const rec = store.get('idealista:1')!;
    assert.equal(rec.status, 'new');
    assert.equal(rec.addedByUser, true);
    assert.ok(rec.manualAt);
    assert.match(rec.warning ?? '', /oltre il budget/);
    // Lo stesso, trovato dalle scansioni senza «manuale»: scartato dal budget.
    const other = { ...l, id: '2', url: 'https://www.idealista.it/immobile/2/' };
    await ingest([other], 'idealista', { store, score: false, geocode: false, walk: false, transit: false, log: () => {} });
    assert.equal(store.get('idealista:2')?.auto?.rule, 'prezzo');
  } finally {
    if (prev === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = prev;
    invalidateProfile();
    await rm(dir, { recursive: true, force: true });
  }
});
