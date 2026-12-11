import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Page, Response } from 'playwright';
import { isChallenge, waitChallenge } from '../src/sources/page-utils.js';

/** Una pagina finta: mostra la verifica per `turns` controlli, poi la pagina vera (11/12, Wikicasa). */
function fakePage(turns: number, title = 'Ci siamo quasi...') {
  let n = 0;
  const handlers: ((r: Response) => void)[] = [];
  const real = { status: () => 200 } as unknown as Response;
  const page = {
    title: async () => (n++ < turns ? title : 'Bilocale in Via Nizza'),
    waitForTimeout: async () => {
      if (n === turns) handlers.forEach((h) => h(Object.assign(real, { frame: () => 'main', request: () => ({ isNavigationRequest: () => true }) })));
    },
    waitForLoadState: async () => {},
    mainFrame: () => 'main',
    on: (_: string, h: (r: Response) => void) => handlers.push(h),
    off: () => {},
  };
  return { page: page as unknown as Page, real };
}

test('verifica di Cloudflare: si aspetta che si risolva e si ritorna la risposta della pagina vera', async () => {
  const first = { status: () => 403 } as unknown as Response;
  const { page, real } = fakePage(3);
  const res = await waitChallenge(page, first, 10_000);
  assert.equal(res, real);
  assert.equal(await isChallenge(page), false);
});

test('pagina normale: nessuna attesa, la risposta resta quella', async () => {
  const first = { status: () => 200 } as unknown as Response;
  const { page } = fakePage(0);
  assert.equal(await waitChallenge(page, first, 10_000), first);
});

test('il 429 «Verifica» di Bakeca è una verifica', async () => {
  const { page } = fakePage(5, 'Verifica');
  assert.equal(await isChallenge(page), true);
});
