import express, { type Express, type Request, type Response } from 'express';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ListingStore } from '../core/store.js';
import { writeFileAtomic } from '../core/atomic.js';
import { markCriteriaChanged, runAddListing, runPipeline as realRunPipeline, type ChannelId, type LogFn, type RunSummary } from '../core/pipeline.js';
import { identifyListingUrl } from '../sources/single.js';
import { configured as aiConfigured } from '../ai/score.js';
import { isResidential } from '../core/match.js';
import { looksLikeListing, isShortTerm } from '../sources/fb-parse.js';
import { FB_STATE_PATH } from '../config/facebook.js';
import { configReadPath, localConfigPath } from '../config/paths.js';
import { imageHeaders, isAllowedImageHost, normalizeImageUrl } from '../core/img-fetch.js';
import { THUMBS_DIR, THUMB_URL_PREFIX, thumbContentType } from '../core/thumbs.js';
import { createAiRouter } from './aiRoutes.js';
import { primaryProvider } from '../ai/credentials.js';
import { buildStats } from './stats.js';
import { RunManager, RunBusyError } from './runManager.js';
import { SearchesSchema, FbConfigSchema, StatusSchema, ReasonSchema, RunBodySchema, NoteBodySchema, AddListingSchema } from './schemas.js';
import { createUpdateRouter, type UpdateDeps } from './updateRoutes.js';
import { createSetupRouter } from './setupRoutes.js';
import { createAssistRouter } from './assistRoutes.js';
import { JobManager } from './jobs.js';
import { browsersInstalled } from './browsers.js';
import { mailConfigured } from '../config/mail.js';
import { profileConfigured, invalidateProfile, loadProfile, type Profile } from '../config/profile.js';
import { applyRules } from '../core/rules.js';
import { suggestCriterion } from '../core/suggest.js';
import { searchPlaces } from '../core/geocode.js';
import { queryListings } from './listingQuery.js';
import { APP_VERSION } from '../version.js';
import { readLock as readUpdateLock } from '../update/lock.js';
import { createAgentRouter } from './agentRoutes.js';
import { AgentError } from '../agent/service.js';
import { createConnectionRouter } from './connectionRoutes.js';
import { createChatRouter } from './chatRoutes.js';
import type { ChatService } from '../chat/service.js';
import { closeRuntimes } from '../ai/runtime.js';
import { connectionConfig, hasExplicitRoute } from '../ai/connections.js';
import { OpenedStore } from '../core/opened.js';

type RunPipelineFn = (
  channels: ChannelId[],
  opts: { store: ListingStore; log?: LogFn; score?: boolean; signal?: AbortSignal },
) => Promise<RunSummary>;

export interface AppDeps {
  store: ListingStore;
  /** Synthetic-only browser/integration fixtures can replace the chat completion. */
  chatService?: ChatService;
  /** Override isolato per le prove del primo avvio. */
  profileConfigured?: () => boolean;
  /** Override per i test (default: la pipeline reale). */
  runPipeline?: RunPipelineFn;
  /** Override per i test: aggiunta di un annuncio dal link senza browser. */
  addListing?: (url: string, log: LogFn) => Promise<RunSummary>;
  /** Override per i test (default: i file reali sotto `data/`). */
  configPaths?: { criteria: string; searches: string; facebook: string };
  /** Dove vivono lucchetto, diario e download dell'aggiornamento (default: `state/`). */
  stateDir?: string;
  /**
   * Spegnimento ordinato, fornito da `scripts/serve.ts` (che è l'unico ad avere in mano
   * l'`http.Server`). Lo usano l'icona nella tray e l'aggiornamento.
   */
  onShutdown?: () => void;
  /** Override per i test dell'aggiornamento: evita di parlare con GitHub. */
  checkUpdate?: UpdateDeps['check'];
}

type ConfigKey = 'criteria' | 'searches' | 'facebook';
const CONFIG_FILES: Record<ConfigKey, string> = {
  criteria: 'criteria.md',
  searches: 'searches.json',
  facebook: 'facebook.json',
};

const UI_DIST = fileURLToPath(new URL('../../ui/dist', import.meta.url));

// Inoltra le reject degli handler async a Express (altrimenti la richiesta resta appesa).
type AsyncHandler = (req: Request, res: Response) => unknown;
const wrap = (fn: AsyncHandler) => (req: Request, res: Response, next: (e?: unknown) => void) =>
  Promise.resolve(fn(req, res)).catch(next);

function imapConfigured(): boolean {
  return mailConfigured();
}

function requireJsonEarly(req: Request, res: Response): boolean {
  if (!req.is('application/json')) {
    res.status(415).json({ error: 'Content-Type application/json richiesto' });
    return true;
  }
  return false;
}

async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

async function writeFileSafe(path: string, content: string): Promise<void> {
  await writeFileAtomic(path, content); // tmp+rename+.bak: niente file di config troncati
}

export function createApp(deps: AppDeps): Express {
  const store = deps.store;
  const hasProfile = deps.profileConfigured ?? profileConfigured;
  const runPipeline = deps.runPipeline ?? realRunPipeline;
  // Path risolti a OGNI richiesta, non una volta all'avvio: `data/local/<file>` creato a runtime
  // (dalla prima PUT) deve valere subito. Legge dal locale se c'è, scrive SEMPRE nel locale —
  // così i file di esempio versionati non vengono mai riscritti con la config personale.
  const readCfg = (k: ConfigKey): string => deps.configPaths?.[k] ?? configReadPath(CONFIG_FILES[k]);
  const writeCfg = (k: ConfigKey): string => deps.configPaths?.[k] ?? localConfigPath(CONFIG_FILES[k]);
  const runManager = new RunManager();
  const jobs = new JobManager();
  // Solo `scripts/serve.ts` ha in mano l'`http.Server`, quindi solo lui sa spegnersi davvero.
  // Nei test non serve: si vuole verificare che l'endpoint risponda, non che il runner muoia.
  const shutdown =
    deps.onShutdown ?? (() => console.warn('[server] spegnimento richiesto ma non collegato'));

  const app = express();
  app.locals.isArchiveBusy = () => store.isMutating;
  app.use(localOnly);
  app.use(express.json());
  const stateDir = deps.stateDir ?? 'state';
  const opened = OpenedStore.load(stateDir, () => store.all());
  const updateBusy = (): boolean => { const lock = readUpdateLock(stateDir); return Boolean(lock && !lock.stale); };
  const agent = createAgentRouter({ store, stateDir,
    isBusy: () => runManager.isRunning || store.isMutating || updateBusy(),
    getRunStatus: () => runManager.status(),
    startScan: (channels) => {
      if (runManager.isRunning || store.isMutating || updateBusy()) throw new AgentError('app_busy', 409);
      if (!hasProfile()) throw new AgentError('profile_not_configured', 409);
      if (channels.includes('email') && !imapConfigured()) throw new AgentError('mail_not_configured', 409);
      if (channels.some((c) => c !== 'email') && !browsersInstalled()) throw new AgentError('browser_missing', 409);
      if (channels.includes('facebook') && !existsSync(FB_STATE_PATH)) throw new AgentError('facebook_not_configured', 409);
      return runManager.start(channels, (log) => thenPendingRules(runPipeline(channels, { store, log, score: false })));
    },
  });
  const chat = createChatRouter(store, stateDir, deps.chatService);
  app.locals.isRunRunning = () => runManager.isRunning || store.isMutating || agent.service.isApplying || chat.service.busy;
  app.locals.closeAi = () => { chat.service.close(); closeRuntimes(); };
  app.use('/api/agent', agent.router);
  app.use('/mcp', agent.mcpHandler);
  app.use('/api/chat', agent.requireUi, chat.router);
  app.use('/api/ai/connections', agent.requireUi, (req, res, next) => {
    if (req.method === 'PUT' && app.locals.isRunRunning()) {
      res.status(409).json({ error: 'app_busy', detail: 'Attendi la fine delle operazioni AI o della scansione prima di modificare le connessioni.' }); return;
    }
    res.set('Cache-Control', 'no-store'); next();
  });
  app.use('/api', createConnectionRouter());

  // --- Meta: cosa è disponibile (per abilitare canali/pulsanti nella UI) ---
  app.get('/api/meta', (_req, res) => {
    const fbSessionExists = existsSync(FB_STATE_PATH);
    const imap = imapConfigured();
    const browser = browsersInstalled();
    const configured = hasProfile();
    const needsProfile = 'ricerca non configurata — impostala da Config → La tua ricerca';
    // Senza browser i canali scraper fallirebbero al primo click: meglio dirlo qui che in uno stack
    // trace. Il messaggio indica il pulsante, non un comando: questa riga la legge chi ha scaricato
    // uno zip e non ha nessun terminale da aprire.
    const needsBrowser = browser ? '' : 'browser mancanti — installali da Config → App';
    res.json({
      // La versione qui non è decorazione: dopo un aggiornamento la pagina deve capire che a
      // risponderle è il server NUOVO. Aspettare "qualcuno risponde" non basta — il vecchio resta
      // su un istante dopo aver risposto, e su una macchina veloce lo scambio avviene fra due
      // sondaggi. Job Finder non espone la versione e infatti la sua pagina, a volte, non si
      // ricarica mai.
      version: APP_VERSION,
      // Ha già detto cosa cerca? Sotto questa soglia una scansione non ha senso, e la UI deve
      // accompagnarcelo invece di presentargli i criteri di qualcun altro.
      profileConfigured: configured,
      aiConfigured: aiConfigured(),
      aiProvider: hasExplicitRoute('scoring') ? connectionConfig().connections.find((c) =>
        c.id === connectionConfig().tasks.scoring?.connectionId)?.label ?? 'Connessione AI' : primaryProvider(),
      imapConfigured: imap,
      fbSessionExists,
      browsersInstalled: browser,
      channels: [
        {
          id: 'email',
          label: 'Portali (email)',
          available: configured && imap,
          reason: !configured ? needsProfile : imap ? '' : 'casella email non configurata — impostala da Config → Email',
        },
        { id: 'subito', label: 'Subito', available: configured && browser, reason: !configured ? needsProfile : needsBrowser },
        { id: 'immobiliare', label: 'Immobiliare (diretto)', available: configured && browser, reason: !configured ? needsProfile : needsBrowser },
        { id: 'idealista', label: 'Idealista (diretto)', available: configured && browser, reason: !configured ? needsProfile : needsBrowser },
        { id: 'bakeca', label: 'Bakeca', available: configured && browser, reason: !configured ? needsProfile : needsBrowser },
        { id: 'wikicasa', label: 'Wikicasa', available: configured && browser, reason: !configured ? needsProfile : needsBrowser },
        { id: 'casa', label: 'Casa.it', available: configured && browser, reason: !configured ? needsProfile : needsBrowser },
        {
          id: 'facebook',
          label: 'Facebook',
          available: configured && fbSessionExists && browser,
          reason: !configured ? needsProfile : !browser
            ? needsBrowser
            : fbSessionExists
              ? ''
              : 'nessuna sessione — accedi da Config → Facebook',
        },
      ],
    });
  });

  // --- Miniature copiate in locale dalla pipeline (`core/thumbs.ts`). Sono il caso normale:
  // gli URL remoti scadono (Facebook) o vogliono un `?rule=` (Subito). File immutabili: il nome
  // è l'hash del contenuto d'origine, quindi la cache del browser può tenerli per sempre. ---
  app.use(
    THUMB_URL_PREFIX,
    express.static(THUMBS_DIR, {
      maxAge: '30d',
      immutable: true,
      setHeaders: (res, filePath) => {
        const type = thumbContentType(filePath);
        if (type) res.setHeader('Content-Type', type);
      },
    }),
  );
  // Miniatura assente → 404 secco. Senza questo cadrebbe nel fallback SPA e il browser
  // riceverebbe l'index.html con stato 200 al posto di un'immagine.
  app.use(THUMB_URL_PREFIX, (_req, res) => {
    res.status(404).end();
  });

  // --- Image proxy: rifà la richiesta lato server col Referer/UA giusti (miniature Subito/FB
  // hotlink-bloccate). Resta per gli URL remoti non ancora copiati in locale.
  // Allowlist host + solo https = niente SSRF verso indirizzi interni. ---
  app.get('/api/img', async (req, res) => {
    const src = typeof req.query.src === 'string' ? req.query.src : '';
    let u: URL;
    try {
      u = new URL(normalizeImageUrl(src));
    } catch {
      return res.status(400).end();
    }
    if (u.protocol !== 'https:' || !isAllowedImageHost(u.hostname)) return res.status(400).end();
    try {
      // Redirect seguiti a mano e solo verso host ammessi: un wrapper di tracciamento del portale
      // non deve poter portare il proxy su un altro sito o su un indirizzo interno.
      let target = u;
      let upstream: globalThis.Response | null = null;
      for (let hop = 0; hop < 3; hop++) {
        upstream = await fetch(target.toString(), {
          headers: imageHeaders(target.hostname), redirect: 'manual', signal: AbortSignal.timeout(15_000),
        });
        if (upstream.status < 300 || upstream.status >= 400) break;
        const loc = upstream.headers.get('location');
        if (!loc) return res.status(502).end();
        target = new URL(loc, target);
        if (target.protocol !== 'https:' || !isAllowedImageHost(target.hostname)) return res.status(400).end();
        upstream = null;
      }
      if (!upstream || !upstream.ok) return res.status(502).end();
      // Solo immagini: una pagina HTML servita da qui girerebbe con l'origine dell'app.
      const ct = (upstream.headers.get('content-type') ?? 'image/jpeg').toLowerCase();
      if (!ct.startsWith('image/') || ct.includes('svg')) return res.status(415).end();
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (buf.length > 15 * 1024 * 1024) return res.status(413).end();
      res.setHeader('Content-Type', ct);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.end(buf);
    } catch {
      res.status(502).end();
    }
  });

  app.use('/api/ai', createAiRouter());
  // Le regole dipendono dal profilo: dopo un salvataggio si riapplicano subito. Durante una
  // scansione no (scrive lo stesso archivio): la scansione le applica comunque alla fine.
  // Profilo salvato a scansione in corso: le regole nuove si applicano appena la scansione finisce
  // (quella le applica a ogni canale, ma un salvataggio dopo l'ultimo canale restava fuori).
  let rulesPending = false;
  const reapplyRules = async (profile = loadProfile()) => {
    if (runManager.isRunning || agent.service.isApplying) {
      rulesPending = true;
      return null;
    }
    return store.mutateAndSave(() => applyRules(store.all(), profile, new Date().toISOString()));
  };
  // Criteri dell'AI cambiati a scansione in corso: la lista si segna da rivotare a fine scansione.
  let criteriaPending = false;
  const thenPendingRules = <T>(work: Promise<T>): Promise<T> => work.finally(async () => {
    if (rulesPending) {
      rulesPending = false;
      await store.mutateAndSave(() => applyRules(store.all(), loadProfile(), new Date().toISOString()))
        .catch((e) => console.warn(`[regole] non riapplicate a fine scansione: ${(e as Error).message}`));
    }
    if (criteriaPending) {
      criteriaPending = false;
      await store.mutateAndSave(() => markCriteriaChanged(store.all()))
        .catch((e) => console.warn(`[criteri] lista non segnata da rivotare: ${(e as Error).message}`));
    }
  });
  // Profilo salvato: regole subito; se cambiano i criteri che l'AI legge, la lista si rivota alla
  // scansione dopo (prima dalla 1.10.7 il voto restava quello dei criteri vecchi).
  const onProfileSaved = async (profile: Profile, o: { criteriaChanged: boolean }) => {
    const applied = await reapplyRules(profile);
    if (o.criteriaChanged) {
      if (runManager.isRunning || agent.service.isApplying) criteriaPending = true;
      else await store.mutateAndSave(() => markCriteriaChanged(store.all()));
    }
    return applied;
  };
  app.use('/api', createSetupRouter(jobs, onProfileSaved));

  /** «Riapplica regole»: rimette in lista o scarta in base al profilo attuale. Non usa l'AI. */
  app.post('/api/listings/rules', wrap(async (req, res) => {
    if (requireJsonEarly(req, res)) return;
    if (runManager.isRunning || agent.service.isApplying) return res.status(409).json({ error: 'run in corso: riprova a fine run' });
    res.json({ ok: true, ...(await reapplyRules()) });
  }));

  /** Cerca un luogo (punto di riferimento): passa dal server per la cache e lo User-Agent. */
  app.get('/api/geo/search', wrap(async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    res.json(await searchPlaces(q));
  }));
  app.use('/api', createAssistRouter());
  app.use(
    '/api/update',
    createUpdateRouter({
      stateDir: deps.stateDir ?? 'state',
      onShutdown: () => shutdown(),
      check: deps.checkUpdate,
    }),
  );

  /**
   * Spegnimento richiesto dall'icona nella tray.
   *
   * Si risponde e basta: la chiusura vera avviene DOPO, fuori da questo handler. Awaitarla qui
   * significherebbe chiedere al server di chiudersi mentre sta servendo la richiesta che glielo
   * chiede — in Trip Finder l'equivalente sollevava, l'eccezione veniva ingoiata, e il programma
   * non si spegneva affatto.
   */
  app.post('/api/system/shutdown', (req, res) => {
    if (!req.is('application/json')) {
      return res.status(415).json({ error: 'Content-Type application/json richiesto' });
    }
    res.status(202).json({ ok: true });
    setTimeout(() => shutdown(), 150);
  });

  // --- Listings ---
  app.get('/api/listings', (req, res) => {
    const all = store.all();
    const openedUrls = opened.openedUrls(all);
    const list = queryListings(all, req.query as Record<string, unknown>, loadProfile(), openedUrls);
    // Quanti ne ha tolti il profilo: la UI lo dice, così uno scarto automatico non è invisibile.
    res.setHeader('X-Auto-Dismissed', String(all.filter((r) => r.status === 'dismissed' && r.auto).length));
    // Quanti in tutto: "archivio vuoto" e "filtri troppo stretti" sono due messaggi diversi.
    res.setHeader('X-Total-Listings', String(all.length));
    // Quanti resterebbero con «Solo privati», con gli altri filtri di adesso: il tasto lo dice prima del clic.
    const priv = req.query.soloPrivati === '1' ? list.length : queryListings(all, { ...(req.query as Record<string, unknown>), soloPrivati: '1' }, loadProfile(), openedUrls).length;
    res.setHeader('X-Private-Count', String(priv));
    // Nuove (mai aperte) e già viste con gli altri filtri di adesso, per i tasti «Solo nuove» e
    // «Già viste» e il titolo della scheda: contate senza quei due tasti, se no uno azzera l'altro.
    const q = req.query as Record<string, unknown>;
    const base = q.soloNuove === '1' || q.soloViste === '1'
      ? queryListings(all, { ...q, soloNuove: '', soloViste: '' }, loadProfile(), openedUrls)
      : list;
    res.setHeader('X-New-Count', String(base.filter((r) => r.fresh).length));
    res.setHeader('X-Seen-Count', String(base.filter((r) => openedUrls.has(r.listing.url)).length));
    res.json(list);
  });

  // Hai aperto l'annuncio sul portale (o lo rimetti fra le nuove). Non si blocca durante la scansione:
  // sta in un file a parte, l'archivio non si tocca (vedi `core/opened.ts`).
  app.post('/api/listings/:key/opened', wrap(async (req, res) => {
    if (requireJson(req, res)) return;
    const rec = store.get(req.params.key);
    if (!rec) return res.status(404).json({ error: 'non trovato' });
    if (typeof req.body?.opened !== 'boolean') return res.status(400).json({ error: 'opened deve essere true o false' });
    const urls = await opened.set(rec, store.all(), req.body.opened);
    res.json({ ok: true, urls });
  }));

  /**
   * Aggregati per il tab Profilo. Esiste come endpoint perché l'alternativa è far scaricare
   * al browser mezzo megabyte di annunci per calcolarne dodici numeri, a ogni apertura.
   */
  app.get('/api/stats', (_req, res) => {
    res.json(buildStats(store.all()));
  });

  app.get('/api/listings/:key', (req, res) => {
    const rec = store.get(req.params.key);
    if (!rec) return res.status(404).json({ error: 'non trovato' });
    res.json(rec);
  });

  // Blocca le mutazioni pesanti mentre una run sta scrivendo lo store (evita race con save()).
  const rejectIfRunning = (res: Response): boolean => {
    if (runManager.isRunning || agent.service.isApplying) {
      res.status(409).json({ error: 'run in corso: riprova a fine run' });
      return true;
    }
    return false;
  };

  // Richiede Content-Type application/json: una POST cross-site "semplice" non può impostarlo
  // (scatta il preflight CORS) → mitiga la CSRF sugli endpoint distruttivi.
  const requireJson = (req: Request, res: Response): boolean => {
    if (!req.is('application/json')) {
      res.status(415).json({ error: 'Content-Type application/json richiesto' });
      return true;
    }
    return false;
  };

  app.post('/api/listings/reset', wrap(async (req, res) => {
    if (requireJson(req, res)) return;
    if (rejectIfRunning(res)) return;
    const result = await store.mutateAndSave(() => {
      const cleared = store.size;
      store.clear();
      return { ok: true, cleared };
    });
    res.json(result);
  }));

  // Re-filtro AI-free dei record già in archivio: toglie non-residenziali + rumore FB, azzera prezzi brevi.
  app.post('/api/listings/refilter', wrap(async (req, res) => {
    if (requireJson(req, res)) return;
    if (rejectIfRunning(res)) return;
    const result = await store.mutateAndSave(() => {
      const before = store.size;
      store.forEach((r) => {
        const txt = `${r.listing.title} ${r.listing.desc ?? ''}`;
        if (r.listing.price != null && isShortTerm(txt)) r.listing.price = null;
      });
      const removed = store.prune((r) => {
        if (!isResidential(r.listing)) return false;
        if (r.listing.source === 'fb-group' || r.listing.source === 'fb-marketplace') {
          // I nomi dei gruppi contengono "Camere/Stanze" e falserebbero il segnale dwelling.
          const desc = (r.listing.desc ?? '').replace(/^\[[^\]]*\]\s*/, '');
          return looksLikeListing(`${r.listing.title} ${desc}`);
        }
        return true;
      });
      return { ok: true, removed, before, after: store.size };
    });
    res.json(result);
  }));

  app.patch('/api/listings/:key/status', wrap(async (req, res) => {
    if (rejectIfRunning(res)) return;
    const parsed = StatusSchema.safeParse(req.body?.status);
    if (!parsed.success) return res.status(400).json({ error: 'status non valido' });
    const reason = ReasonSchema.safeParse(req.body?.reason);
    if (!reason.success) return res.status(400).json({ error: 'motivo troppo lungo (al massimo 300 caratteri)' });
    const notFound = new Error('non trovato');
    try {
      const record = await store.mutateAndSave(() => {
        if (!store.setStatus(req.params.key, parsed.data, undefined, reason.data)) throw notFound;
        return structuredClone(store.get(req.params.key));
      });
      // Col motivo, la proposta di criterio da aggiungere: la salva la scheda, solo se confermi.
      const suggestion = parsed.data === 'dismissed' && reason.data ? suggestCriterion(reason.data, loadProfile()) : null;
      res.json(suggestion ? { ...record, suggestion } : record);
    } catch (e) {
      if (e === notFound) return res.status(404).json({ error: 'non trovato' });
      throw e;
    }
  }));

  // Appunti tuoi sulla scheda: solo per te, l'AI di voto non li legge. Bloccati durante la scansione
  // come gli stati (vincolo del 22/10: lo store lo sta scrivendo la run).
  app.patch('/api/listings/:key/note', wrap(async (req, res) => {
    if (requireJson(req, res)) return;
    if (rejectIfRunning(res)) return;
    const parsed = NoteBodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'appunti non validi (testo, al massimo 2000 caratteri)' });
    const notFound = new Error('non trovato');
    try {
      const record = await store.mutateAndSave(() => {
        if (!store.setNote(req.params.key, parsed.data.text)) throw notFound;
        return structuredClone(store.get(req.params.key));
      });
      res.json(record);
    } catch (e) {
      if (e === notFound) return res.status(404).json({ error: 'non trovato' });
      throw e;
    }
  }));

  // Un annuncio trovato da te: parte come una scansione (log in diretta, una alla volta).
  app.post('/api/listings/add', (req, res) => {
    if (requireJson(req, res)) return;
    const parsed = AddListingSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'manca il link dell\'annuncio' });
    let ref: ReturnType<typeof identifyListingUrl>;
    try {
      ref = identifyListingUrl(parsed.data.url);
    } catch (e) {
      return res.status(400).json({ error: (e as Error).message, code: 'UNSUPPORTED_LINK' });
    }
    if (store.isMutating || agent.service.isApplying) {
      return res.status(409).json({ error: 'Salvataggio archivio in corso: riprova al termine.', code: 'ARCHIVE_BUSY' });
    }
    const updateLock = readUpdateLock(deps.stateDir ?? 'state');
    if (updateLock && !updateLock.stale) {
      return res.status(409).json({ error: 'Attendi la fine dell’aggiornamento.', code: 'UPDATE_IN_PROGRESS' });
    }
    if (!hasProfile()) {
      return res.status(400).json({ code: 'PROFILE_NOT_CONFIGURED', error: 'Configura la ricerca prima di aggiungere annunci.' });
    }
    try {
      const add = deps.addListing ?? ((url: string, log: LogFn) => runAddListing(url, { store, log }));
      const runId = runManager.start([ref.source as ChannelId], (log) => thenPendingRules(add(ref.url, log)));
      res.status(202).json({ runId, source: ref.source, id: ref.id });
    } catch (e) {
      if (e instanceof RunBusyError) return res.status(409).json({ error: 'scansione in corso: aggiungi l\'annuncio quando finisce', runId: e.runId });
      throw e;
    }
  });

  // --- Config (letta fresca dalla pipeline a ogni run: le modifiche valgono dal run successivo) ---
  app.get('/api/config/criteria', async (_req, res) => {
    res.json({ content: await readFile(readCfg('criteria'), 'utf8').catch(() => '') });
  });
  app.put('/api/config/criteria', wrap(async (req, res) => {
    if (rejectIfRunning(res)) return;
    if (typeof req.body?.content !== 'string') return res.status(400).json({ error: 'content mancante' });
    await writeFileSafe(writeCfg('criteria'), req.body.content);
    invalidateProfile();
    res.json({ ok: true });
  }));

  app.get('/api/config/searches', async (_req, res) => {
    res.json(await readJson(readCfg('searches'), []));
  });
  app.put('/api/config/searches', wrap(async (req, res) => {
    if (rejectIfRunning(res)) return;
    const parsed = SearchesSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'searches non valido', issues: parsed.error.issues });
    await writeFileSafe(writeCfg('searches'), JSON.stringify(parsed.data, null, 2) + '\n');
    invalidateProfile();
    res.json({ ok: true });
  }));

  app.get('/api/config/facebook', async (_req, res) => {
    res.json(await readJson(readCfg('facebook'), { groups: [], market: [] }));
  });
  app.put('/api/config/facebook', wrap(async (req, res) => {
    if (rejectIfRunning(res)) return;
    const parsed = FbConfigSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'facebook non valido', issues: parsed.error.issues });
    await writeFileSafe(writeCfg('facebook'), JSON.stringify(parsed.data, null, 2) + '\n');
    res.json({ ok: true });
  }));

  // --- Runs ---
  app.post('/api/runs', (req, res) => {
    const parsed = RunBodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'channels non valido' });
    if (store.isMutating || agent.service.isApplying) {
      return res.status(409).json({ error: 'Salvataggio archivio in corso: riprova al termine.', code: 'ARCHIVE_BUSY' });
    }
    const updateLock = readUpdateLock(deps.stateDir ?? 'state');
    if (updateLock && !updateLock.stale) {
      return res.status(409).json({ error: 'Attendi la fine dell’aggiornamento prima di avviare una scansione.', code: 'UPDATE_IN_PROGRESS' });
    }
    if (!hasProfile()) {
      return res.status(400).json({ code: 'PROFILE_NOT_CONFIGURED', error: 'Configura la ricerca prima di avviare una scansione.' });
    }
    const channels = parsed.data.channels as ChannelId[];
    try {
      const runId = runManager.start(channels, (log, signal) => thenPendingRules(runPipeline(channels, { store, log, signal })));
      res.status(202).json({ runId });
    } catch (e) {
      if (e instanceof RunBusyError) return res.status(409).json({ error: 'run in corso', runId: e.runId });
      throw e;
    }
  });

  // Ferma la scansione in corso: salva quello che ha già letto e chiude (vedi `RunManager.stop`).
  app.post('/api/runs/stop', (_req, res) => {
    if (!runManager.stop()) return res.status(409).json({ error: 'Nessuna scansione in corso.', code: 'NO_RUN' });
    res.status(202).json({ stopping: true });
  });

  app.get('/api/runs/current', (_req, res) => {
    res.json(runManager.status());
  });

  app.get('/api/runs/stream', (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const send = (e: unknown) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    const unsub = runManager.subscribe(send);
    const hb = setInterval(() => res.write(': ping\n\n'), 15000);
    req.on('close', () => {
      clearInterval(hb);
      unsub();
    });
  });

  // --- UI statica (build Vite), con fallback SPA ---
  if (existsSync(UI_DIST)) {
    // Gli asset di Vite hanno l'hash nel nome, quindi possono restare in cache per sempre;
    // `index.html` no, ed è quello che li nomina. Senza un `Cache-Control` esplicito il browser
    // applica una cache euristica e dopo un aggiornamento tiene l'index vecchio, che punta a file
    // che non ci sono più: la pagina esce mezza rotta e sembra un difetto del codice. È successo
    // in entrambi i progetti gemelli, con due release per venirne fuori.
    const noCacheIndex = (res: Response): void => {
      res.setHeader('Cache-Control', 'no-cache');
    };
    app.use(
      express.static(UI_DIST, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('index.html')) noCacheIndex(res);
        },
      }),
    );
    app.get(/^(?!\/api).*/, (_req, res) => {
      noCacheIndex(res);
      res.sendFile(`${UI_DIST}/index.html`);
    });
  }

  // Error-handler finale: qualsiasi reject di un handler async (via wrap) risponde 500 JSON,
  // invece di lasciare la richiesta appesa a tempo indefinito.
  app.use((err: unknown, _req: Request, res: Response, _next: (e?: unknown) => void) => {
    console.error('[server] errore non gestito:', (err as Error)?.message ?? err);
    if (!res.headersSent) res.status(500).json({ error: 'errore interno' });
  });

  catchAsyncRoutes(app);
  return app;
}

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const hostnameOf = (hostHeader: string): string | null => {
  try { return new URL(`http://${hostHeader}`).hostname; } catch { return null; }
};

/**
 * Il server è solo per questo computer. Host diverso da localhost = una pagina web che ha fatto
 * puntare il proprio dominio a 127.0.0.1 (DNS rebinding); Origin di un altro sito = una pagina
 * che prova a chiamare l'API dal browser. In entrambi i casi potrebbe leggere l'archivio o
 * mandare chiavi e password salvate verso un server suo: si rifiuta prima di qualunque route.
 * Le origini locali con un'altra porta (Vite in sviluppo) restano ammesse.
 */
export function localOnly(req: Request, res: Response, next: (e?: unknown) => void): void {
  const host = hostnameOf(req.get('host') ?? '');
  if (!host || !LOCAL_HOSTNAMES.has(host)) {
    res.status(403).json({ error: 'local_host_required' });
    return;
  }
  const origin = req.get('origin');
  if (origin && origin !== 'null') {
    let ok = false;
    try { ok = LOCAL_HOSTNAMES.has(new URL(origin).hostname); } catch { /* origine malformata */ }
    if (!ok) {
      res.status(403).json({ error: 'same_origin_required' });
      return;
    }
  } else if (origin === 'null' && !['GET', 'HEAD'].includes(req.method)) {
    // Origin "null" = iframe sandbox o file:// — mai la nostra UI.
    res.status(403).json({ error: 'same_origin_required' });
    return;
  }
  next();
}

interface LayerLike {
  handle?: ((...a: unknown[]) => unknown) & { stack?: LayerLike[] };
  route?: { stack: LayerLike[] };
}

/**
 * Express 4 non intercetta il reject di un handler `async`: la richiesta resta appesa e, senza
 * un gestore globale, Node 22 chiude il processo — scansione in corso compresa. Invece di
 * contare sul `wrap()` messo a mano route per route (in tre file mancava), si avvolgono qui
 * tutti gli handler delle route, anche nei router figli, una volta sola.
 */
export function catchAsyncRoutes(app: Express): void {
  const visit = (stack: LayerLike[] | undefined): void => {
    for (const layer of stack ?? []) {
      if (layer.route) {
        for (const l of layer.route.stack) {
          const h = l.handle;
          if (!h || h.length > 3 || (h as { __safe?: boolean }).__safe) continue;
          const safe = function (this: unknown, req: unknown, res: unknown, next: (e?: unknown) => void) {
            try {
              const out = h.call(this, req, res, next) as { catch?: (f: (e: unknown) => void) => unknown } | undefined;
              if (out && typeof out.catch === 'function') out.catch(next);
            } catch (e) {
              next(e);
            }
          };
          (safe as { __safe?: boolean }).__safe = true;
          l.handle = safe as LayerLike['handle'];
        }
      } else if (layer.handle?.stack) {
        visit(layer.handle.stack);
      }
    }
  };
  visit((app as unknown as { _router?: { stack: LayerLike[] } })._router?.stack);
}
