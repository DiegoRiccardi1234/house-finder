import { test, type TestContext } from 'node:test';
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
  parseFbDate,
  storiesFromFbData,
  mainFbGroup,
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

test('parsePrice: spazio non separabile del Marketplace e primo importo plausibile', () => {
  // Card vere del 03/12: «600 €» (NBSP), prima davano sempre null.
  assert.equal(parsePrice('600 €\nAffittasi appartamento bilocale arredato\nTorino'), 600);
  assert.equal(parsePrice('415 € Monolocale'), 415);
  assert.equal(parsePrice('400 €\n450 €\nLOCALE IN AFFITTO'), 400); // prezzo attuale, poi quello vecchio
  assert.equal(parsePrice('in zona crocetta piano 1 €550tutto incluso'), 550); // «1 €» non è un prezzo
  assert.equal(parsePrice('Gratis\n1 €\nAffitto posto letto'), null);
  assert.equal(parsePrice('68.000 €\n85.000 €\nAlloggio'), null); // vendita: fuori scala
});

test('parseFbDate: il tooltip dell\'orario di un post (visto il 03/12)', () => {
  const now = new Date(2026, 11, 3, 14, 0);
  const at = (s: string) => { const v = parseFbDate(s, now); return v ? new Date(v) : null; };
  const d = at('Giovedì 3 dicembre 2026 alle ore 13:18')!;
  assert.deepEqual([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()], [2026, 11, 3, 13, 18]);
  assert.equal(at('Martedì 10 novembre 2026 alle ore 07:30')!.getMonth(), 10);
  assert.equal(at('5 dicembre alle ore 09:00')!.getFullYear(), 2025); // senza anno e nel futuro: l'anno scorso
  assert.equal(at('20 novembre alle ore 09:00')!.getFullYear(), 2026);
  const en = at('Thursday, December 3, 2026 at 1:18 PM')!;
  assert.deepEqual([en.getMonth(), en.getDate(), en.getHours()], [11, 3, 13]);
  // Forma relativa di `aria-labelledby` (vista: «3 ore fa»).
  const ago = (s: string) => (now.getTime() - Date.parse(parseFbDate(s, now)!)) / 3_600_000;
  assert.equal(ago('3 ore fa'), 3);
  assert.equal(ago('2 giorni fa'), 48);
  assert.equal(ago('1 settimana fa'), 168);
  assert.equal(ago('5 sett'), 840);
  assert.equal(ago('2 mesi fa'), 1440);
  assert.equal(ago('un anno fa'), 8760);
  assert.equal(ago('45 minuti fa'), 0.75);
  assert.equal(ago('6 h'), 6);
  assert.equal(ago('4 g'), 96);
  assert.equal(ago('Ieri alle ore 18:30'), 24);
  assert.equal(ago('3 weeks ago'), 504);
  assert.equal(parseFbDate('', now), null);
  assert.equal(parseFbDate('Mi piace', now), null);
  assert.equal(parseFbDate('3 camere', now), null);
  assert.equal(parseFbDate('35 dicembre 2026', now), null);
});

test('firstLine: prima riga non vuota, troncata', () => {
  assert.equal(firstLine('  \n\nCiao mondo\nseconda riga'), 'Ciao mondo');
  assert.equal(firstLine('unica'), 'unica');
  assert.ok(firstLine('x'.repeat(200), 90).length <= 90);
});

test('cleanText: compatta spazi e tronca', () => {
  assert.equal(cleanText('a\n\n  b   c'), 'a b c');
  assert.ok(cleanText('y'.repeat(1000), 500).length <= 500);
  // 1.13.2: un post lungo resta intero fino al limite dell'AI (prima si tagliava a 500).
  const long = 'Affittasi bilocale arredato. ' + 'x'.repeat(1400) + ' Spese condominiali 60 euro, solo lavoratori.';
  assert.equal(cleanText(long), long);
  assert.ok(cleanText('y'.repeat(5000)).length <= 3000);
});

test('smartTitle: post gruppo salta autore + meta', () => {
  const post = 'Mario Rossi\n· Segui\n11 h\nAffittasi bilocale arredato in Crocetta, 650€';
  assert.match(smartTitle(post, { skipAuthor: true }), /Affittasi bilocale/);
});

test('smartTitle: data estesa, «Autore» e «Nome · 2 sett» attaccato al testo (titoli veri del 06/12)', () => {
  assert.equal(smartTitle('Mario Rossi\nLunedì 30 novembre 2026 alle ore 13:27\nBilocale via Roma 600€', { skipAuthor: true }), 'Bilocale via Roma 600€');
  assert.equal(smartTitle('Autore\nMonolocale arredato', { skipAuthor: true }), 'Monolocale arredato');
  assert.equal(smartTitle('Rossella Laratro  · 1 gCiao ho una camera doppia', { skipAuthor: true }), 'Ciao ho una camera doppia');
  assert.equal(smartTitle('Francesca Felaco · 2 h · Autore Per avere info prezzo', { skipAuthor: true }), 'Per avere info prezzo');
  assert.equal(smartTitle('Bilocale arredato · 2 locali, 600 €', { skipAuthor: true }), 'Bilocale arredato · 2 locali, 600 €');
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
  assert.equal(isShortTerm('Affitto monolocale per brevi periodi per informazioni 320…'), true);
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

test('Facebook: i post più vecchi di 30 giorni non diventano annunci; senza data restano', async (t) => {
  t.mock.method(console, 'log', () => {});
  const post = (id: number, date: string | null) => ({
    href: `https://www.facebook.com/groups/1/posts/${id}/`,
    text: `Mario Rossi · post\nAffittasi bilocale arredato 600 euro al mese, zona Santa Rita`,
    img: null,
    date,
  });
  const d = (daysAgo: number) => {
    const x = new Date(Date.now() - daysAgo * 86_400_000);
    const months = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
    return `Lunedì ${x.getDate()} ${months[x.getMonth()]} ${x.getFullYear()} alle ore 10:00`;
  };
  const page = {
    goto: async () => {},
    waitForTimeout: async () => {},
    waitForSelector: async () => {},
    getByRole: () => ({ first: () => ({ isVisible: async () => false }) }),
    evaluate: async () => [post(1, d(2)), post(2, d(45)), post(3, null)],
    isClosed: () => false,
    close: async () => {},
  } as unknown as Page;
  const out = await scrapeGroups({ newPage: async () => page } as unknown as BrowserContext, [{ name: 'G', city: 'torino', url: 'https://example.invalid/' }], 0);
  assert.deepEqual(out.map((l) => l.id).sort(), ['1', '3']);
  assert.ok(out.find((l) => l.id === '1')?.postedAt);
  assert.equal(out.find((l) => l.id === '3')?.postedAt, undefined);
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

/** Una `Story` del feed come la manda FB (forma vista dal vivo il 03/12, ridotta all'osso). */
const fbStory = (id: string, group: string, text: string, time: number, extra: Record<string, unknown> = {}) => ({
  __typename: 'Story',
  post_id: id,
  comet_sections: {
    content: { story: { message: { text }, actors: [{ name: 'Mario Rossi' }], url: `https://www.facebook.com/groups/${group}/posts/${id}/` } },
    context_layout: { story: { comet_sections: { metadata: [{ story: { creation_time: time } }] } } },
    feedback: { comments: [{ message: { text: 'commento, non il post' }, creation_time: 1 }] },
  },
  attachments: [{ styles: { attachment: { all_subattachments: { nodes: [{ media: { image: { uri: `https://scontent.example/${id}.jpg` } } }] } } } }],
  ...extra,
});

test('storiesFromFbData: post con id, data, testo, autore e foto da HTML e GraphQL', () => {
  const now = Math.floor(Date.now() / 1000);
  const html = `<html><script type="application/json" data-sjs>${JSON.stringify({ require: [[{ data: { node: fbStory('11', '777', 'Affittasi bilocale 600 €', now) } }]] })}</script></html>`;
  const graphql = [JSON.stringify({ data: { node: { group_feed: { edges: [{ node: fbStory('12', '777', 'Monolocale via Roma', now - 3600) }, { node: fbStory('99', '555', 'Post suggerito da altro gruppo', now) }] } } } }), '{"label":"troncato'].join('\n');
  const all = [...storiesFromFbData(html), ...storiesFromFbData(graphql)];
  assert.deepEqual(all.map((s) => s.id).sort(), ['11', '12', '99']);
  const s = all.find((x) => x.id === '11')!;
  assert.equal(s.text, 'Affittasi bilocale 600 €');
  assert.equal(s.author, 'Mario Rossi');
  assert.equal(s.time, now);
  assert.equal(s.group, '777');
  assert.equal(s.img, 'https://scontent.example/11.jpg');
  // Il gruppo della pagina: lo slug se c'è, altrimenti il più frequente (gruppo con nome → id numerico).
  assert.equal(mainFbGroup(all, '777'), '777');
  assert.equal(mainFbGroup(all, 'affittasiatorino'), '777');
  assert.deepEqual(storiesFromFbData('niente json qui'), []);
});

test('Facebook: i post vengono dai dati della pagina; DOM solo per commenti e riserva', async (t) => {
  t.mock.method(console, 'log', () => {});
  const now = Math.floor(Date.now() / 1000);
  const html = `<script type="application/json">${JSON.stringify({ x: [
    fbStory('21', '1', 'Affittasi bilocale arredato 600 euro al mese, zona Santa Rita', now - 86_400),
    fbStory('22', '1', 'Affittasi monolocale arredato 450 euro al mese, Vanchiglia', now - 45 * 86_400),
    fbStory('23', '9', 'Affittasi trilocale 800 euro, post suggerito di un altro gruppo', now),
  ] })}</script>`;
  const page = {
    on: () => {},
    content: async () => html,
    goto: async () => {},
    waitForTimeout: async () => {},
    waitForSelector: async () => {},
    getByRole: () => ({ first: () => ({ isVisible: async () => false }) }),
    evaluate: async () => [
      // Lo stesso post 21 letto dal DOM senza link: non deve diventare un doppione né un «senza id».
      { href: null, text: 'Mario Rossi · post\nAffittasi bilocale arredato 600 euro al mese, zona Santa Rita… Altro', img: 'https://dom.example/21.jpg' },
      // Un commento che è un'offerta resta.
      { href: 'https://www.facebook.com/groups/1/posts/21/?comment_id=5', text: 'Ho anche io un bilocale in affitto a 550 euro al mese', img: null },
      // Il commento di un post di 45 giorni fa no, anche se non ha una data sua.
      { href: 'https://www.facebook.com/groups/1/posts/22/?comment_id=6', text: 'Un bilocale 1000€ al mese? Ma siete seri?', img: null },
    ],
    isClosed: () => false,
    close: async () => {},
  } as unknown as Page;
  const out = await scrapeGroups({ newPage: async () => page } as unknown as BrowserContext, [{ name: 'G', city: 'torino', url: 'https://www.facebook.com/groups/1/' }], 0);
  assert.deepEqual(out.map((l) => l.id).sort(), ['21', '21_c5']);
  const p = out.find((l) => l.id === '21')!;
  assert.equal(p.url, 'https://www.facebook.com/groups/1/posts/21/');
  assert.equal(p.price, 600);
  assert.equal(p.thumb, 'https://scontent.example/21.jpg');
  assert.equal(p.postedAt, new Date((now - 86_400) * 1000).toISOString());
});

/**
 * Gruppo finto su più passate: l'HTML porta i primi post, ogni scroll (`waitForFunction`) fa
 * arrivare il blocco GraphQL dopo. L'orologio è finto: `settleFacebookContent` aspetta 5 s veri.
 */
function feedPage(t: TestContext, batches: string[][]) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const now = Math.floor(Date.now() / 1000);
  const story = (id: string) => fbStory(id, '1', `Affittasi bilocale arredato ${500 + Number(id)} euro al mese, zona Santa Rita`, now - 3600);
  const body = (ids: string[]) => JSON.stringify({ data: { node: { group_feed: { edges: ids.map((id) => ({ node: story(id) })) } } } });
  let onResponse: ((r: unknown) => void) | null = null;
  let scrolls = 0;
  const page = {
    on: (_: string, cb: (r: unknown) => void) => { onResponse = cb; },
    content: async () => `<script type="application/json">${JSON.stringify({ x: batches[0]!.map(story) })}</script>`,
    goto: async () => {},
    waitForTimeout: async (ms: number) => t.mock.timers.tick(ms),
    waitForSelector: async () => {},
    waitForFunction: async () => {
      scrolls++;
      const ids = batches[scrolls] ?? [];
      if (ids.length) onResponse?.({ url: () => 'https://www.facebook.com/api/graphql/', text: async () => body(ids) });
    },
    getByRole: () => ({ first: () => ({ isVisible: async () => false }) }),
    evaluate: async () => [],
    isClosed: () => false,
    close: async () => {},
  } as unknown as Page;
  return { ctx: { newPage: async () => page } as unknown as BrowserContext, scrolls: () => scrolls };
}

const G1 = [{ name: 'G', city: 'torino', url: 'https://www.facebook.com/groups/1/' }];

test('Facebook: gruppo già letto a fondo, ci si ferma alla prima passata di soli post già visti (1.15.0)', async (t) => {
  t.mock.method(console, 'log', () => {});
  const { ctx, scrolls } = feedPage(t, [['1', '2'], ['3', '4'], ['5'], ['6']]);
  const known = new Set(['3', '4', '5', '6']);
  const reads: { passes: number; stop: string }[] = [];
  const out = await scrapeGroups(ctx, G1, 6, undefined, undefined, false, {
    isKnown: (l) => known.has(l.id), deep: () => false, onRead: (_, r) => reads.push(r),
  });
  assert.deepEqual(out.map((l) => l.id).sort(), ['1', '2', '3', '4']);
  assert.deepEqual(reads, [{ passes: 1, stop: 'known' }]);
  assert.equal(scrolls(), 1);
});

test('Facebook: un\'offerta nuova nella passata fa continuare; una passata vuota non ferma (1.15.0)', async (t) => {
  t.mock.method(console, 'log', () => {});
  const { ctx } = feedPage(t, [['1'], [], ['3', '4'], ['5'], ['6']]);
  const known = new Set(['4', '5', '6']);
  const reads: { passes: number; stop: string }[] = [];
  const out = await scrapeGroups(ctx, G1, 6, undefined, undefined, false, {
    isKnown: (l) => known.has(l.id), deep: () => false, onRead: (_, r) => reads.push(r),
  });
  // Passata 1 vuota (pagina lenta): si va avanti. Passata 2: il 3 è nuovo. Passata 3: solo il 5, noto.
  assert.deepEqual(reads, [{ passes: 3, stop: 'known' }]);
  assert.deepEqual(out.map((l) => l.id).sort(), ['1', '3', '4', '5']);
});

test('Facebook: gruppo mai letto a fondo, tutte le passate anche se i post sono noti (1.15.0)', async (t) => {
  t.mock.method(console, 'log', () => {});
  const { ctx, scrolls } = feedPage(t, [['1'], ['2'], ['3'], ['4']]);
  const reads: { passes: number; stop: string }[] = [];
  const out = await scrapeGroups(ctx, G1, 3, undefined, undefined, false, {
    isKnown: () => true, deep: () => true, onRead: (_, r) => reads.push(r),
  });
  assert.deepEqual(reads, [{ passes: 3, stop: 'end' }]);
  assert.equal(scrolls(), 3);
  assert.equal(out.length, 4);
});
