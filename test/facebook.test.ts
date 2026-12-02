import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BrowserContext } from 'playwright';
import { scrapeGroups } from '../src/sources/facebook-groups.js';
import { scrapeMarketplace } from '../src/sources/facebook-marketplace.js';
import { settleFacebookContent } from '../src/sources/fb-load.js';
import type { Page } from 'playwright';
import {
  parsePostId,
  parseMarketplaceId,
  parsePrice,
  firstLine,
  smartTitle,
  cleanText,
  stripFbChrome,
  looksLikeListing,
  isShortTerm,
} from '../src/sources/fb-parse.js';

test('parsePostId: permalink di gruppo', () => {
  assert.equal(parsePostId('https://www.facebook.com/groups/123/posts/456/'), '456');
  assert.equal(parsePostId('https://www.facebook.com/groups/nome.gruppo/permalink/789/'), '789');
  assert.equal(parsePostId('https://www.facebook.com/x?multi_permalinks=555&y=1'), '555');
  assert.equal(parsePostId('https://www.facebook.com/story.php?story_fbid=999&id=1'), '999');
  assert.equal(parsePostId('https://www.facebook.com/groups/123/'), null);
  assert.equal(parsePostId(null), null);
  assert.equal(parsePostId(undefined), null);
});

test('parseMarketplaceId', () => {
  assert.equal(parseMarketplaceId('https://www.facebook.com/marketplace/item/123456789/'), '123456789');
  assert.equal(parseMarketplaceId('https://www.facebook.com/marketplace/item/42?ref=x'), '42');
  assert.equal(parseMarketplaceId('https://www.facebook.com/groups/1/'), null);
  assert.equal(parseMarketplaceId(null), null);
});

test('parsePrice: prezzo da testo libero (ancorato a €/euro)', () => {
  assert.equal(parsePrice('Affittasi bilocale 550€ Crocetta arredato'), 550);
  assert.equal(parsePrice('€ 480 mensili'), 480);
  assert.equal(parsePrice('1.100 € spese incluse'), 1100);
  assert.equal(parsePrice('600 euro al mese'), 600);
  assert.equal(parsePrice('monolocale 35 mq luminoso'), null); // niente €/euro → nessun prezzo
  assert.equal(parsePrice('anno 2024, piano 3'), null);
  assert.equal(parsePrice(''), null);
  assert.equal(parsePrice(null), null);
});

test('parsePrice: il numero dopo un a capo o uno spazio non si attacca al prezzo', () => {
  // Card Marketplace tipica: prima riga prezzo, seconda riga le camere.
  assert.equal(parsePrice('€650\n2 camere da letto 1 bagno'), 650);
  assert.equal(parsePrice('€ 450 2 mensilità deposito'), 450);
  assert.equal(parsePrice('bilocale piano 2 450€ al mese'), 450);
  assert.equal(parsePrice('€1.200 spese incluse'), 1200);
  assert.equal(parsePrice('affitto 650,00 euro'), 650);
});

test('firstLine: prima riga non vuota, troncata', () => {
  assert.equal(firstLine('  \n\nCiao mondo\nseconda riga'), 'Ciao mondo');
  assert.equal(firstLine('unica'), 'unica');
  assert.ok(firstLine('x'.repeat(200), 90).length <= 90);
});

test('cleanText: compatta spazi e tronca', () => {
  assert.equal(cleanText('a\n\n  b   c'), 'a b c');
  assert.ok(cleanText('y'.repeat(1000), 500).length <= 500);
});

test('smartTitle: post gruppo salta autore + meta', () => {
  const post = 'Mario Rossi\n· Segui\n11 h\nAffittasi bilocale arredato in Crocetta, 650€';
  assert.match(smartTitle(post, { skipAuthor: true }), /Affittasi bilocale/);
});

test('smartTitle: non salta se la prima riga è già contenuto', () => {
  assert.match(smartTitle('Bilocale in Crocetta 650€\naltro', { skipAuthor: true }), /Bilocale in Crocetta/);
});

test('smartTitle: salta autore + saluto e prende l\'offerta', () => {
  const post = 'Mario Rossi\nCiao\nAffittasi stanza singola in Via Roma';
  assert.match(smartTitle(post, { skipAuthor: true }), /Affittasi stanza singola/);
});

test('smartTitle: marketplace salta la riga solo-prezzo', () => {
  assert.equal(smartTitle('650 €\nBilocale arredato\nTorino, TO', { skipPrice: true }), 'Bilocale arredato');
});

test('stripFbChrome: toglie etichette e barra azioni', () => {
  const s = stripFbChrome('Mario Persona più attiva ti scrivo 3 h Mi piace Rispondi Condividi 2');
  assert.doesNotMatch(s, /Persona più attiva/i);
  assert.doesNotMatch(s, /Rispondi Condividi/i);
});

test('looksLikeListing: tiene le offerte (anche nei commenti)', () => {
  assert.equal(looksLikeListing('Giulia Salve, io ho 3 stanze libere disponibili'), true);
  assert.equal(looksLikeListing('Angela Posso offrirti un monolocale zona centro'), true);
  assert.equal(looksLikeListing('Ila Stanza a un minuto dal policlinico, arredata'), true);
  assert.equal(looksLikeListing('Grazioso Monolocale vicino al centro di Torino'), true);
  assert.equal(looksLikeListing('1 camera da letto 1 bagno Appartamento'), true);
});

test('looksLikeListing: scarta commenti/chrome/non-affitti', () => {
  assert.equal(looksLikeListing('Roberto Barbero Dove? Mi piace Rispondi Condividi'), false);
  assert.equal(looksLikeListing('Persona più attiva Inviato messaggio privato'), false);
  assert.equal(looksLikeListing('ciaoo! ti ho scritto in privato'), false);
  assert.equal(looksLikeListing('Scrivimi in privato'), false);
  assert.equal(looksLikeListing('Cucina con elettrodomestici'), false); // marketplace non-affitto
  assert.equal(looksLikeListing('cameretta intera per bambini'), false);
});

test('looksLikeListing: scarta DOMANDE e VENDITE (anche se citano stanza)', () => {
  assert.equal(looksLikeListing('Ciao sono intresato per la stanza'), false); // domanda
  assert.equal(looksLikeListing('La stanza è ancora disponibile?'), false); // domanda
  assert.equal(looksLikeListing('Cerco stanza singola in zona Murat'), false); // ricerca
  assert.equal(looksLikeListing('Vendo arredamento camera da letto completa'), false); // vendita
  assert.equal(looksLikeListing('Posso offrirti un monolocale zona centro'), true); // "posso offrire" = offerta
});

test('looksLikeListing: CTA e ricerca di un inquilino non scartano offerte autentiche', () => {
  for (const offer of [
    'Affittasi bilocale arredato in Torino. Per informazioni scrivetemi in privato.',
    'Affittasi stanza singola, cerco inquilino referenziato. 550 euro al mese',
    'Affittasi stanza singola, cerco una coinquilina. 550 euro al mese',
    'Cercasi inquilino per bilocale arredato, 650 euro al mese',
    'Bilocale in centro, se interessati scrivetemi in privato.',
  ]) assert.equal(looksLikeListing(offer), true, offer);
  for (const demand of ['Cerco stanza singola in centro', 'Cercasi appartamento per coppia', 'Sono interessato alla stanza']) {
    assert.equal(looksLikeListing(demand), false, demand);
  }
});

test('isShortTerm: breve/giornaliero vs mensile', () => {
  assert.equal(isShortTerm('Affitto breve, 50€ a notte'), true);
  assert.equal(isShortTerm('Monolocale disponibile solo per affitti brevi'), true);
  assert.equal(isShortTerm('Bilocale arredato 650€ al mese'), false);
});

test('Facebook: errori di ogni target propagati al chiamante, pagine chiuse e scansione prosegue', async (t) => {
  let opened = 0;
  let closed = 0;
  const ctx = {
    newPage: async () => {
      opened++;
      return {
        goto: async () => { throw new Error('accesso negato'); },
        isClosed: () => false,
        close: async () => { closed++; },
      };
    },
  } as unknown as BrowserContext;
  t.mock.method(console, 'error', () => {});
  const errors: string[] = [];
  assert.deepEqual(await scrapeGroups(ctx, [
    { name: 'Gruppo A', city: 'torino', url: 'https://test.invalid/a' },
    { name: 'Gruppo B', city: 'torino', url: 'https://test.invalid/b' },
  ], 0, (error) => errors.push(error)), []);
  assert.deepEqual(await scrapeMarketplace(ctx, [{ name: 'Mercato', url: 'https://test.invalid/m' }], 0, (error) => errors.push(error)), []);
  assert.equal(opened, 3);
  assert.equal(closed, 3);
  assert.deepEqual(errors, ['gruppo Gruppo A: accesso negato', 'gruppo Gruppo B: accesso negato', 'marketplace Mercato: accesso negato']);
});

test('Facebook: raccoglie contenuti tardivi durante l\'attesa e lascia stabilizzare il feed', async (t) => {
  let clock = 0;
  t.mock.method(Date, 'now', () => clock);
  const page = { waitForTimeout: async (ms: number) => { clock += ms; } } as unknown as Page;
  const samples: number[] = [];
  await settleFacebookContent(page, async () => {
    const count = clock >= 4500 ? 3 : clock >= 3500 ? 2 : 1;
    samples.push(count);
    return count;
  });
  assert.ok(samples.includes(2), 'la raccolta incrementale vede anche il contenuto transitorio');
  assert.equal(samples.at(-1), 3);
  assert.ok(clock >= 6500, 'il nuovo contenuto riceve 2 secondi per stabilizzarsi');
  assert.ok(clock <= 12_000);
});

test('Facebook: caricamento continuo ha un limite, feed fermo attende almeno 5 secondi', async (t) => {
  let clock = 0;
  t.mock.method(Date, 'now', () => clock);
  const page = { waitForTimeout: async (ms: number) => { clock += ms; } } as unknown as Page;
  await settleFacebookContent(page, async () => 0);
  assert.equal(clock, 5000);
  clock = 0;
  await settleFacebookContent(page, async () => clock / 500);
  assert.equal(clock, 12_000);
});

test('Facebook: aggiorna la stessa card idratata e conserva quelle uscite dal DOM', async (t) => {
  let clock = 0;
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(console, 'log', () => {});
  const fakeContext = (kind: 'market' | 'group'): BrowserContext => {
    let samples = 0;
    const href = (id: number, suffix = '') => kind === 'market'
      ? `https://www.facebook.com/marketplace/item/${id}/${suffix}`
      : `https://www.facebook.com/groups/1/posts/${id}/${suffix}`;
    const partial = kind === 'market' ? '' : 'Mario Rossi\nCaricamento';
    const full = 'Affittasi bilocale arredato 650 euro al mese. Per informazioni scrivetemi in privato.';
    const page = {
      goto: async () => {},
      getByRole: () => ({ first: () => ({ isVisible: async () => false }) }),
      waitForTimeout: async (ms: number) => { clock += ms; },
      waitForSelector: async () => {},
      evaluate: async () => ++samples === 1
        ? [{ href: href(42), text: partial, img: null }, { href: href(43), text: 'Affittasi monolocale arredato 500 euro', img: null }]
        : samples === 2
          ? [{ href: href(42, '?ref=updated'), text: full, img: 'https://example.invalid/42.jpg' }]
          : samples === 3
            ? [{ href: href(42), text: 'Bilocale arredato', img: null }]
            : [{ href: href(42), text: 'Cerco stanza, sono interessato alla stanza. '.repeat(10), img: null }],
      isClosed: () => false,
      close: async () => {},
    } as unknown as Page;
    return { newPage: async () => page } as unknown as BrowserContext;
  };
  const market = await scrapeMarketplace(fakeContext('market'), [{ name: 'Offline', url: 'https://example.invalid/' }], 0);
  const groups = await scrapeGroups(fakeContext('group'), [{ name: 'Offline', city: 'torino', url: 'https://example.invalid/' }], 0);
  for (const records of [market, groups]) {
    assert.equal(records.length, 2);
    const hydrated = records.find((l) => l.id === '42');
    assert.match(hydrated?.desc ?? '', /Per informazioni scrivetemi/);
    assert.equal(hydrated?.price, 650);
    assert.equal(hydrated?.thumb, 'https://example.invalid/42.jpg');
    assert.ok(records.some((l) => l.id === '43'), 'preserva la card virtualizzata uscita dal DOM');
  }
});

test('fbItemId: post e commento hanno id diversi (prima il commento prendeva quello del post)', async () => {
  const { fbItemId } = await import('../src/sources/fb-parse.js');
  assert.equal(fbItemId('https://www.facebook.com/groups/1985/posts/3380645335454452/'), '3380645335454452');
  assert.equal(fbItemId('https://www.facebook.com/groups/1985/posts/3380645335454452/?comment_id=338223'), '3380645335454452_c338223');
  assert.equal(fbItemId('https://www.facebook.com/groups/1985/user/123/'), null);
});

test('looksLikeListing: «sto cercando / cerchiamo» + casa è una richiesta, non un\'offerta', () => {
  for (const demand of [
    'Salve sto cercando un posto letto/stanza a Torino zona Orbassano',
    'CERCHIAMO APPARTAMENTO IN AFFITTO A TORINO!',
    'Buongiorno, siamo una coppia e stiamo cercando una casa in affitto a Torino',
  ]) assert.equal(looksLikeListing(demand), false, demand);
  for (const offer of [
    'Libera subito, camera in via Susa 42 Torino, cerchiamo studentessa tranquilla',
    'Affittasi bilocale arredato, cerchiamo un inquilino referenziato. 650 euro',
  ]) assert.equal(looksLikeListing(offer), true, offer);
});
