import type { Browser, Page } from 'playwright';

/**
 * Le foto che solo un browser vero riesce a scaricare.
 *
 * Bakeca sta dietro Cloudflare, che alle richieste del server (fetch di Node, e anche
 * `context.request` di Playwright) risponde 403 con una pagina «Verifica»: guarda l'impronta
 * della connessione, non i cookie. Verificato l'11/12: la stessa foto, aperta con `page.goto` in
 * Chromium, risponde 200 image/jpeg anche senza cookie né referer. Nella scheda la foto si vede
 * lo stesso (la carica il browser di chi guarda); serve qui per la copia locale e per l'AI.
 *
 * Il browser si apre alla prima foto che lo chiede, serve le altre una alla volta e si chiude da
 * solo dopo `IDLE_MS` senza richieste. Nessuna funzione solleva: `null` = foto non presa.
 */

const BROWSER_ONLY_SUFFIXES = ['.bakeca.it'];
const IDLE_MS = 30_000;
const TIMEOUT_MS = 20_000;
const MAX_BYTES = 8 * 1024 * 1024;

export function needsBrowser(host: string): boolean {
  return BROWSER_ONLY_SUFFIXES.some((s) => host === s.slice(1) || host.endsWith(s));
}

let state: { browser: Browser; page: Page } | null = null;
let chain: Promise<unknown> = Promise.resolve();
let idle: ReturnType<typeof setTimeout> | null = null;

async function open(): Promise<{ browser: Browser; page: Page }> {
  if (state && state.browser.isConnected()) return state;
  const { launchBrowser, newContext } = await import('./browser.js');
  const browser = await launchBrowser();
  const ctx = await newContext(browser);
  state = { browser, page: await ctx.newPage() };
  return state;
}

/** Chiude il browser delle foto, se aperto. */
export async function closeBrowserImages(): Promise<void> {
  if (idle) clearTimeout(idle);
  idle = null;
  const s = state;
  state = null;
  await s?.browser.close().catch(() => {});
}

function armIdle(): void {
  if (idle) clearTimeout(idle);
  idle = setTimeout(() => void closeBrowserImages(), IDLE_MS);
  idle.unref?.();
}

/** Scarica una foto aprendola nel browser. Le richieste passano una alla volta (una pagina sola). */
export function fetchImageViaBrowser(url: string): Promise<{ type: string; body: Buffer } | null> {
  const run = chain.then(async () => {
    try {
      const { page } = await open();
      const res = await page.goto(url, { timeout: TIMEOUT_MS, waitUntil: 'load' });
      if (!res?.ok()) return null;
      const body = await res.body();
      if (!body.length || body.length > MAX_BYTES) return null;
      const type = (res.headers()['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
      return { type, body };
    } catch {
      await closeBrowserImages(); // browser morto o pagina incastrata: alla prossima se ne apre uno nuovo
      return null;
    } finally {
      armIdle();
    }
  });
  chain = run.catch(() => {});
  return run;
}
