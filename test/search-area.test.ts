import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { LatLng } from '../src/config/profile.js';
import { encodePolyline, enlargedArea, portalSearchArea, zonesInArea, SEARCH_MARGIN_KM } from '../src/core/search-area.js';
import { insidePolygon, kmOutsidePolygon } from '../src/core/geo.js';
import { immobiliare } from '../src/sources/immobiliare.js';
import { idealista } from '../src/sources/idealista.js';
import { casaUrl } from '../src/sources/casa.js';
import { parseWikicasaPage, wikicasaListGeo, wikicasaUrl, wikicasaZones, type WikicasaListPage } from '../src/sources/wikicasa.js';
import { depthKey, mergeReports } from '../src/sources/paging.js';
import { sources } from '../src/sources/index.js';

// Un'area di prova attorno a Santa Rita/Crocetta (non quella di nessuno).
const AREA: LatLng[] = [[45.06, 7.645], [45.06, 7.668], [45.04, 7.668], [45.04, 7.645]];
const base = { id: 'torino-bilocale', city: 'torino', label: '', maxPrice: 825, minRooms: 2, maxRooms: 2 };

test('1.17.0 enlargedArea: contiene tutta l\'area e il margine, non molto di più', () => {
  const big = enlargedArea(AREA, 1);
  for (const [lat, lng] of AREA) assert.ok(insidePolygon({ lat, lng }, big));
  // 0,9 km fuori dal lato nord: dentro; 1,3 km: fuori.
  assert.ok(insidePolygon({ lat: 45.06 + 0.9 / 111.2, lng: 7.656 }, big));
  assert.ok(!insidePolygon({ lat: 45.06 + 1.3 / 111.2, lng: 7.656 }, big));
  // Ogni punto del bordo allargato sta a circa 1 km dall'area, mai di più.
  for (const [lat, lng] of big) assert.ok(kmOutsidePolygon({ lat, lng }, AREA) <= 1.01);
  assert.ok(big.length <= 4 * 12);
});

test('1.17.0 portalSearchArea: solo con un\'area disegnata per quella città', () => {
  const p = { zones: [{ city: 'torino', keep: [], avoid: [], area: { polygon: AREA } }] };
  assert.ok(portalSearchArea(p as never, 'torino'));
  assert.equal(portalSearchArea(p as never, 'milano'), null);
  assert.equal(portalSearchArea({ zones: [{ city: 'torino', keep: [], avoid: [] }] } as never, 'torino'), null);
  assert.equal(SEARCH_MARGIN_KM, 1);
});

test('1.17.0 encodePolyline: l\'algoritmo di Google (esempio della documentazione), chiuso sul primo punto', () => {
  const s = encodePolyline([[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);
  assert.ok(s.startsWith('_p~iF~ps|U_ulLnnqC_mqNvxq`@'));
  assert.ok(s.length > '_p~iF~ps|U_ulLnnqC_mqNvxq`@'.length); // + il lato che torna al primo punto
});

test('1.17.0 Immobiliare: `vrt=lat,lng;…` con l\'area, niente senza', () => {
  const u = immobiliare.buildUrl({ ...base, area: AREA });
  assert.match(u, /^https:\/\/www\.immobiliare\.it\/affitto-case\/torino\/\?criterio=dataModifica&ordine=desc&prezzoMassimo=825&localiMinimo=2&localiMassimo=2&vrt=45\.06,7\.645;45\.06,7\.668;45\.04,7\.668;45\.04,7\.645$/);
  assert.match(immobiliare.pageUrl({ ...base, area: AREA }, 2), /vrt=.*&pag=2$/);
  assert.doesNotMatch(immobiliare.buildUrl(base), /vrt=/);
});

test('1.17.0 Idealista: `/aree/…?shape=((…))`, pagine `lista-N` senza .htm, privati in testa', () => {
  const shape = encodeURIComponent(`((${encodePolyline(AREA)}))`);
  assert.equal(idealista.pageUrl({ ...base, area: AREA }, 1), `https://www.idealista.it/aree/affitto-case/con-prezzo_825,bilocali-2/?shape=${shape}&ordine=pubblicazione-desc`);
  assert.equal(idealista.pageUrl({ ...base, area: AREA }, 2), `https://www.idealista.it/aree/affitto-case/con-prezzo_825,bilocali-2/lista-2?shape=${shape}&ordine=pubblicazione-desc`);
  assert.match(idealista.pageUrl({ ...base, area: AREA, privati: true }, 1), /ordine=da-privati-asc$/);
  assert.match(idealista.pageUrl({ ...base, area: AREA, contratto: 'vendita' }, 1), /^https:\/\/www\.idealista\.it\/aree\/vendita-case\//);
  assert.doesNotMatch(idealista.pageUrl(base, 1), /aree|shape/);
});

test('1.17.0 Casa.it: `/srp/?…&geopolygon=[{"polygon":…}]` chiuso, senza area come prima', () => {
  const u = casaUrl({ ...base, area: AREA });
  assert.ok(u.startsWith('https://www.casa.it/srp/?tr=affitto&propertyTypeGroup=casa&price=-825&geopolygon='));
  const poly = JSON.parse(decodeURIComponent(new URL(u).searchParams.get('geopolygon')!));
  assert.deepEqual(poly, [{ polygon: [...AREA, AREA[0]] }]);
  assert.match(u, /&sortType=date-desc$/);
  assert.equal(casaUrl(base), 'https://www.casa.it/affitto/residenziale/torino?sortType=date-desc&priceMax=825');
});

test('1.17.0 Wikicasa: quartieri dall\'API, scelti col centro vicino all\'area', () => {
  const zones = wikicasaZones(JSON.parse(readFileSync(new URL('./fixtures/wikicasa-zones-2026-12-11.json', import.meta.url), 'utf8')));
  assert.equal(zones.length, 24);
  assert.deepEqual(zones.find((z) => z.name === 'Santa Rita'), { name: 'Santa Rita', path: 'torino/zona-santa-rita', lat: 45.0439798748, lng: 7.6448964059 });
  const picked = zonesInArea(zones, enlargedArea(AREA)).map((z) => z.name);
  for (const n of ['Santa Rita', 'Crocetta, San Secondo', 'Borgo San Paolo']) assert.ok(picked.includes(n), n);
  for (const n of ['Barriera di Milano', 'Vallette, Lucento', 'Madonna del Pilone, Sassi']) assert.ok(!picked.includes(n), n);
  assert.equal(wikicasaUrl(base, 'torino/zona-santa-rita'), 'https://www.wikicasa.it/affitto-case/torino/zona-santa-rita/?Ordinamento=5&PrezzoMassimo=825');
  assert.deepEqual(wikicasaZones({ error: 1 }), []);
});

test('1.17.0 Wikicasa: la posizione dall\'elenco, solo con mappa pubblicata e civico', () => {
  assert.deepEqual(wikicasaListGeo({ lat: 45.05, lng: 7.66, address: 'Via Vespucci 53', publishMap: true }), { lat: 45.05, lng: 7.66, precision: 'street', source: 'portal' });
  assert.equal(wikicasaListGeo({ lat: 45.05, lng: 7.66, address: 'Via Dante di Nanni', publishMap: true }), null);
  assert.equal(wikicasaListGeo({ lat: 45.05, lng: 7.66, address: 'Via Vespucci 53', publishMap: false }), null);
  assert.equal(wikicasaListGeo(undefined), null);
  const fx = JSON.parse(readFileSync(new URL('./fixtures/wikicasa-2026-12-11.json', import.meta.url), 'utf8')) as { list: Omit<WikicasaListPage, 'status'> };
  const ls = parseWikicasaPage({ ...fx.list, places: { '31556785': { lat: 45.0569, lng: 7.6602, address: 'Via Vespucci 53', publishMap: true } }, status: 200 });
  assert.deepEqual(ls.find((l) => l.id === '31556785')!.geo, { lat: 45.0569, lng: 7.6602, precision: 'street', source: 'portal' });
  assert.equal(ls.find((l) => l.id === '31556781')!.geo, undefined);
});

test('1.17.0 depthKey: l\'area (e ridisegnarla) fa rileggere a fondo; mergeReports', () => {
  const a = depthKey('immobiliare', base);
  const b = depthKey('immobiliare', { ...base, area: AREA });
  const c = depthKey('immobiliare', { ...base, area: [...AREA.slice(0, 3), [45.039, 7.645]] });
  assert.notEqual(a, b);
  assert.notEqual(b, c);
  assert.equal(b, depthKey('immobiliare', { ...base, area: AREA }));
  assert.deepEqual(mergeReports([{ pages: 2, stop: 'end' }, { pages: 1, stop: 'known' }]), { pages: 3, stop: 'end' });
  assert.deepEqual(mergeReports([{ pages: 1, stop: 'known' }, { pages: 1, stop: 'known' }]), { pages: 2, stop: 'known' });
  assert.deepEqual(mergeReports([{ pages: 3, stop: 'cap' }, { pages: 0, stop: 'error', error: 'x' }]), { pages: 3, stop: 'error', error: 'x' });
});

test('1.17.0 chi cerca nell\'area: Immobiliare, Idealista, Wikicasa, Casa.it; Subito e Bakeca no', () => {
  const withArea = sources.filter((s) => s.area).map((s) => s.name).sort();
  assert.deepEqual(withArea, ['casa', 'idealista', 'immobiliare', 'wikicasa']);
});
