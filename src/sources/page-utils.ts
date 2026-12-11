import type { Page, Response } from 'playwright';
import { goneFromResponse } from '../core/gone.js';

/**
 * La pagina di verifica di Cloudflare («Ci siamo quasi…», «Esecuzione della verifica di sicurezza»,
 * «Just a moment…»). In un browser vero si risolve da sola in pochi secondi e porta alla pagina
 * chiesta: visto l'11/12 su Wikicasa e Bakeca (che durante la verifica risponde 429, titolo
 * «Verifica»). Leggerla subito vuol dire scambiarla per un blocco o per «pagina senza dati».
 */
const CHALLENGE_TITLE = /^\s*(ci siamo quasi|just a moment|un momento|verifica|attention required)/i;

/** Basta il titolo: tutte le verifiche viste lo hanno così, e non serve leggere la pagina. */
export async function isChallenge(page: Page): Promise<boolean> {
  try {
    return CHALLENGE_TITLE.test(await page.title());
  } catch {
    return false;
  }
}

/**
 * Se la pagina è una verifica, aspetta (fino a `ms`) che il browser la risolva e ritorna la
 * risposta della pagina vera che arriva dopo; altrimenti `res` com'era. Una verifica che non si
 * risolve resta sulla pagina: la riconosce `assertNotBlocked`.
 */
export async function waitChallenge(page: Page, res: Response | null, ms = 25_000): Promise<Response | null> {
  if (!(await isChallenge(page))) return res;
  let last = res;
  const onResponse = (r: Response) => {
    if (r.frame() === page.mainFrame() && r.request().isNavigationRequest()) last = r;
  };
  page.on('response', onResponse);
  try {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      await page.waitForTimeout(1000);
      if (!(await isChallenge(page))) break;
    }
    await page.waitForLoadState('domcontentloaded').catch(() => {});
  } finally {
    page.off('response', onResponse);
  }
  return last;
}

/** Naviga in modo tollerante e prova a chiudere i banner cookie. */
export async function gotoResilient(page: Page, url: string): Promise<Response | null> {
  const res = await waitChallenge(page, await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 }));

  // Banner cookie: click best-effort, non blocca se non c'è.
  for (const label of ['Accetta tutto', 'Accetta', 'Accetto', 'Consenti', 'Accept', 'OK']) {
    const btn = page.getByRole('button', { name: new RegExp(`^${label}`, 'i') }).first();
    if (await btn.isVisible().catch(() => false)) {
      await btn.click().catch(() => {});
      break;
    }
  }
  await page.waitForTimeout(1500);
  return res;
}

/**
 * Scrolla fino in fondo e ASPETTA che il contenuto lazy cresca (fino a ~2.5s), invece di
 * scrollare a step fissi "alla cieca". Chiamare più volte per feed lazy (FB): ogni chiamata
 * carica un blocco in più. Ritorna quando l'altezza non cresce più (fine feed) o al timeout.
 */
export async function autoScroll(page: Page): Promise<void> {
  const before = await page.evaluate(() => document.body.scrollHeight);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page
    .waitForFunction((h) => document.body.scrollHeight > (h as number), before, { timeout: 2500 })
    .catch(() => {}); // nessuna crescita = probabile fine feed
  await page.waitForTimeout(400);
}

/** Lanciata quando una pagina mostra un blocco anti-bot (DataDome/Akamai/challenge). */
export class BlockedError extends Error {
  constructor(public host: string) {
    super(`BLOCCATO (anti-bot) su ${host}`);
    this.name = 'BlockedError';
  }
}

const BLOCK_MARKERS = [
  'access denied',
  'accesso negato',
  'accesso bloccato',
  'unusual traffic',
  'are you a robot',
  'verifica di sicurezza',
  'pardon our interruption',
  'datadome',
  'captcha',
];

/**
 * Rileva le pagine di blocco anti-bot e lancia `BlockedError`, così un blocco NON viene
 * confuso con "0 risultati" (che sarebbe silenzioso). Da chiamare dopo il `goto`.
 */
export async function assertNotBlocked(page: Page): Promise<void> {
  const sig = await page.evaluate(() => ({
    title: (document.title || '').toLowerCase(),
    body: (document.body?.innerText || '').slice(0, 800).toLowerCase(),
    url: location.href.toLowerCase(),
  }));
  const hay = `${sig.title} ${sig.body} ${sig.url}`;
  if (BLOCK_MARKERS.some((m) => hay.includes(m))) {
    let host = 'sconosciuto';
    try {
      host = new URL(sig.url).hostname;
    } catch {
      /* url non parsabile */
    }
    throw new BlockedError(host);
  }
}

/** La pagina dell'annuncio dice che non c'è più (vedi `core/gone.ts`): non è un errore di lettura. */
export class GoneError extends Error {
  constructor(url: string) {
    super(`annuncio tolto dal portale: ${url}`);
    this.name = 'GoneError';
  }
}

/**
 * Solleva `GoneError` se la pagina appena aperta è quella «annuncio non più disponibile». Il 09/12
 * due annunci tolti di fila fermavano la lettura delle pagine come se il portale bloccasse.
 * Con un'altra risposta d'errore solleva un errore che dice il codice HTTP, per il log.
 */
export async function assertListingPage(page: Page, source: string, res: Response | null): Promise<void> {
  const status = res?.status() ?? null;
  if (status != null && status < 400) return;
  const text = await page.evaluate('document.body ? document.body.innerText.slice(0, 4000) : ""').then(String).catch(() => '');
  if (goneFromResponse(source, status, text)) throw new GoneError(page.url());
  throw new Error(`HTTP ${status ?? '?'}`);
}

/** Riga messa quando la scheda è stata letta ma non indica spese: segna «letta», non si riapre. */
export const NO_COSTS = 'COSTI: non indicate nella scheda';
