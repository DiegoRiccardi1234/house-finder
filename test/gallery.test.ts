import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { galleryPicks, gallerySig, galleryTargets, photoNote } from '../src/core/gallery.js';
import { checkRequirements } from '../src/core/requirements.js';
import { furnishedFact, subitoGallery } from '../src/sources/subito.js';
import { immListFacts, immobiliareMedia } from '../src/sources/immobiliare.js';
import { idealistaMedia } from '../src/sources/idealista.js';
import { cleanFotoExtra, normalizeProfile, type Profile } from '../src/config/profile.js';
import { ListingStore, type StoredListing } from '../src/core/store.js';
import { galleryPrompt } from '../src/ai/vision.js';
import type { Listing } from '../src/core/types.js';

const listing = (over: Partial<Listing> = {}): Listing => ({ source: 'subito', id: '1', url: 'https://s/1', title: 'Bilocale', price: 600, ...over });

const rec = (score: number | null, over: Partial<StoredListing> = {}, l: Partial<Listing> = {}): StoredListing => ({
  key: `subito:${l.id ?? '1'}`,
  listing: listing(l),
  ai: score == null ? null : { score, verdict: '', pros: [], cons: [], worthVisit: true },
  fields: null, visionSummary: 'cover', photos: ['/thumbs/a.jpg'], channel: 'subito',
  firstSeen: '', lastSeen: '', status: 'new', notified: false, ...over,
});

const profile = (over: Partial<Profile> = {}): Profile => ({ searches: [], zones: [], musts: [], notes: '', ...over });
const urls = (n: number, p = 'https://img/') => Array.from({ length: n }, (_, i) => `${p}${i}.jpg`);

test('galleria: solo le case in lista col voto da 60 in su e con almeno due immagini', () => {
  const recs = [
    rec(75, {}, { id: 'a', photoUrls: urls(8) }),
    rec(59, {}, { id: 'b', photoUrls: urls(8) }),
    rec(90, { status: 'dismissed' }, { id: 'c', photoUrls: urls(8) }),
    rec(90, {}, { id: 'd', photoUrls: urls(1) }),
    rec(65, {}, { id: 'e', photoUrls: urls(1), floorplanUrls: ['https://img/plan.jpg'] }),
    rec(null, {}, { id: 'f', photoUrls: urls(8) }),
  ];
  assert.deepEqual(galleryTargets(recs, profile()).map((r) => r.listing.id), ['a', 'e']);
  assert.deepEqual(galleryTargets(recs, profile({ fotoExtra: { soglia: 50, max: 5 } })).map((r) => r.listing.id), ['a', 'e', 'b']);
  assert.deepEqual(galleryTargets(recs, profile({ fotoExtra: { soglia: 60, max: 0 } })), [], 'max 0 = spento');
});

test('galleria: fino a max foto e due planimetrie; già vista con le stesse foto = non si rifà', () => {
  const r = rec(80, {}, { photoUrls: urls(9), floorplanUrls: urls(3, 'https://plan/') });
  const picks = galleryPicks(r, 5);
  assert.equal(picks.photos.length, 5);
  assert.equal(picks.plans.length, 2);
  r.gallery = { at: '', sig: gallerySig(picks.photos, picks.plans), photos: 5, plans: 2, summary: 'ok' };
  assert.deepEqual(galleryTargets([r], profile()), []);
  r.listing.photoUrls = urls(9, 'https://nuove/');
  assert.equal(galleryTargets([r], profile()).length, 1, 'foto cambiate sul portale: si guarda di nuovo');
});

test('galleria: la riga FOTO dice quante immagini ha visto, altrimenti resta la copertina', () => {
  assert.equal(photoNote({ visionSummary: 'cover', gallery: null }), 'cover');
  assert.equal(photoNote({ visionSummary: 'cover', gallery: { at: '', sig: '', photos: 5, plans: 1, summary: 'doccia in cucina' } }), '(5 foto + planimetria) doccia in cucina');
  assert.equal(photoNote({ visionSummary: null, gallery: { at: '', sig: '', photos: 3, plans: 0, summary: 'luminosa' } }), '(3 foto) luminosa');
  assert.match(galleryPrompt(5, 1), /5 foto e una planimetria \(le ultime immagini\)/);
  assert.doesNotMatch(galleryPrompt(5, 0), /planimetria:/i);
});

test('profilo: fotoExtra facoltativo, valori fuori misura ignorati', () => {
  assert.deepEqual(cleanFotoExtra({ soglia: 70, max: 8 }), { soglia: 70, max: 8 });
  assert.equal(cleanFotoExtra({ soglia: 170, max: 8 }), null);
  assert.equal(cleanFotoExtra(null), null);
  assert.equal(normalizeProfile({ searches: [] }).fotoExtra, undefined);
  assert.equal(normalizeProfile({ searches: [], cercaPrivati: true }).cercaPrivati, true);
  assert.equal(normalizeProfile({ searches: [], cercaPrivati: 'sì' as never }).cercaPrivati, undefined);
});

test('Subito: tutte le foto dell\'elenco e la scheda (arredato, piano)', () => {
  const g = subitoGallery({
    images: [{ cdnBaseUrl: 'https://images.sbito.it/api/v1/sbt-ads-images-pro/images/a' }, {}, { cdnBaseUrl: 'https://images.sbito.it/api/v1/sbt-ads-images-pro/images/b' }],
    features: { '/furnished': { values: [{ value: 'Sì' }] }, '/floor': { values: [{ value: 'Seminterrato' }] } },
  });
  assert.equal(g.photoUrls?.length, 2);
  assert.match(g.photoUrls![0], /\/a\?rule=/);
  assert.deepEqual(g.facts, { arredato: 'sì', piano: 'Seminterrato' });
  assert.deepEqual(subitoGallery({}), {});
  for (const [v, want] of [['Sì', 'sì'], ['No', 'no'], ['Non arredato', 'no'], ['Parzialmente arredato', 'parziale'], ['', undefined], ['boh', undefined]] as const) {
    assert.equal(furnishedFact(v), want, v);
  }
});

test('Immobiliare: foto grandi e planimetrie dalla pagina, arredato dalle etichette dell\'elenco', () => {
  const m = immobiliareMedia({
    properties: [{
      multimedia: {
        photos: [{ urls: { small: 's', large: 'https://pwm.im-cdn.it/image/1/xxl.jpg' } }, { urls: { medium: 'https://pwm.im-cdn.it/image/2/m.jpg' } }],
        floorplans: [{ urls: { large: 'https://pic.im-cdn.it/plan/9/xxl.jpg' } }],
      },
      floor: { value: '4°, con ascensore' },
    }],
  });
  assert.deepEqual(m.photoUrls, ['https://pwm.im-cdn.it/image/1/xxl.jpg', 'https://pwm.im-cdn.it/image/2/m.jpg']);
  assert.deepEqual(m.floorplanUrls, ['https://pic.im-cdn.it/plan/9/xxl.jpg']);
  assert.deepEqual(m.facts, { piano: '4°, con ascensore' });
  assert.deepEqual(immobiliareMedia(undefined), {});
  assert.deepEqual(immListFacts({ featureList: [{ label: 'Non arredato' }] }), { facts: { arredato: 'no' } });
  assert.deepEqual(immListFacts({ featureList: [{ label: 'Arredato' }, { label: 'Balcone' }] }), { facts: { arredato: 'sì' } });
  assert.deepEqual(immListFacts({ featureList: [{ label: 'Cucina abitabile' }] }), {});
});

test('Idealista: planimetrie separate dalle foto (isPlan), arredato solo da etichette chiare', () => {
  const m = idealistaMedia([{ plan: false, url: 'https://img4.idealista.it/a.jpg' }, { plan: true, url: 'https://img4.idealista.it/p.jpg' }], ['Arredato', '2 locali']);
  assert.deepEqual(m, { photoUrls: ['https://img4.idealista.it/a.jpg'], floorplanUrls: ['https://img4.idealista.it/p.jpg'], facts: { arredato: 'sì' } });
  assert.deepEqual(idealistaMedia([], ['Cucina arredata']), {}, '«cucina arredata» non dice che la casa è arredata');
});

test('requisiti dalla scheda del portale, prima del voto; testo e scheda in disaccordo = non si scarta', () => {
  const req = { arredato: 'obbligatorio' as const, escludiSeminterrato: true };
  const pre = (facts: Listing['facts']) => rec(null, { fields: null }, { facts });
  assert.equal(checkRequirements(pre({ arredato: 'no' }), req).violation, 'non arredata: la vuoi arredata');
  assert.equal(checkRequirements(pre({ arredato: 'parziale' }), req).violation, null);
  assert.equal(checkRequirements(pre({ piano: 'Seminterrato' }), req).violation, 'piano Seminterrato: niente seminterrati');
  assert.deepEqual(checkRequirements(pre({}), req), { violation: null, daChiedere: [] }, 'prima del voto non si chiede niente');
  const both = rec(70, { fields: { arredato: 'sì' } as never }, { facts: { arredato: 'no' } });
  assert.equal(checkRequirements(both, req).violation, null, 'nel dubbio non si scarta');
  const aiOnly = rec(70, { fields: { arredato: null } as never }, { facts: { arredato: 'sì' } });
  assert.deepEqual(checkRequirements(aiOnly, req).daChiedere, [], 'la scheda lo dice: niente da chiedere');
});

test('archivio: foto, planimetrie e scheda lette dalla pagina restano quando l\'elenco torna senza', async () => {
  const store = await ListingStore.load(join(tmpdir(), `hf-gallery-${process.pid}-${Date.now()}.json`));
  store.upsert(listing({ source: 'immobiliare', photoUrls: urls(3), floorplanUrls: ['https://p/1.jpg'], facts: { piano: '2' }, mediaRead: true }), 'T1');
  const after = store.upsert(listing({ source: 'immobiliare', facts: { arredato: 'sì' } }), 'T2');
  assert.equal(after.listing.photoUrls?.length, 3);
  assert.deepEqual(after.listing.floorplanUrls, ['https://p/1.jpg']);
  assert.deepEqual(after.listing.facts, { piano: '2', arredato: 'sì' });
  assert.equal(after.listing.mediaRead, true);
  const g = { at: 'T', sig: 's', photos: 3, plans: 1, summary: 'x' };
  after.gallery = g;
  assert.deepEqual(store.upsert(listing({ source: 'immobiliare' }), 'T3').gallery, g);
});
