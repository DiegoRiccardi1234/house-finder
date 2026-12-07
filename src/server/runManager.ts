import type { LogFn, RunSummary, ChannelId } from '../core/pipeline.js';

/** Eventi streammati in SSE durante una run. */
export type SseEvent =
  | { type: 'log'; line: string }
  | { type: 'done'; summary: RunSummary }
  | { type: 'state'; status: RunStatus }
  | { type: 'error'; message: string };

export class RunBusyError extends Error {
  constructor(public runId: string) {
    super(`run già in corso: ${runId}`);
    this.name = 'RunBusyError';
  }
}

export interface RunStatus {
  running: boolean;
  runId: string | null;
  channels: ChannelId[];
  startedAt: string | null;
  /** Chi guarda ha chiesto di fermarla: finisce il pezzo in corso, salva e chiude. */
  stopping: boolean;
  summary: RunSummary | null; // ultima run conclusa (quando non in corso)
}

/**
 * Guardia di concorrenza (una run alla volta) + bus SSE con buffer.
 * Chi si connette a run in corso riceve il replay del log già emesso, poi gli eventi live.
 */
export class RunManager {
  private running = false;
  private runId: string | null = null;
  private channels: ChannelId[] = [];
  private startedAt: string | null = null;
  private buffer: SseEvent[] = [];
  private lastSummary: RunSummary | null = null;
  private subscribers = new Set<(e: SseEvent) => void>();
  private controller: AbortController | null = null;

  get isRunning(): boolean {
    return this.running;
  }

  status(): RunStatus {
    return {
      running: this.running,
      runId: this.runId,
      channels: this.channels,
      startedAt: this.startedAt,
      stopping: this.running && Boolean(this.controller?.signal.aborted),
      summary: this.running ? null : this.lastSummary,
    };
  }

  /**
   * Chiede alla run in corso di fermarsi. Non la uccide: la pipeline guarda il segnale fra un pezzo
   * e l'altro (una pagina, un gruppo di voti, un gruppo Facebook), salva quello che ha già letto e
   * chiude il browser. Il 07/12 l'unico modo di fermarla era chiudere l'app a metà salvataggio.
   * Ritorna false se non c'è niente da fermare.
   */
  stop(): boolean {
    if (!this.running || !this.controller) return false;
    if (!this.controller.signal.aborted) {
      this.controller.abort();
      this.broadcast({ type: 'log', line: '⏹ Mi fermo: finisco il pezzo in corso e salvo quello che ho già letto…' });
      this.broadcast({ type: 'state', status: this.status() });
    }
    return true;
  }

  /** Iscrive un consumer SSE. Replaya il buffer corrente, poi riceve gli eventi live. Ritorna l'unsubscribe. */
  subscribe(fn: (e: SseEvent) => void): () => void {
    for (const e of this.buffer) fn(e);
    fn({ type: 'state', status: this.status() });
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }

  private static readonly MAX_BUFFER = 500;

  private broadcast(e: SseEvent): void {
    if (e.type !== 'state') {
      this.buffer.push(e);
      if (this.buffer.length > RunManager.MAX_BUFFER) this.buffer.shift(); // niente crescita illimitata
    }
    for (const fn of this.subscribers) fn(e);
  }

  /**
   * Avvia una run. `exec` riceve il log sink (che streamma in SSE) e ritorna il `RunSummary`.
   * Lancia `RunBusyError` se una run è già in corso. Non attende il completamento (fire-and-forget):
   * il chiamante risponde 202 col runId e osserva l'esito via SSE.
   */
  start(channels: ChannelId[], exec: (log: LogFn, signal: AbortSignal) => Promise<RunSummary>): string {
    if (this.running) throw new RunBusyError(this.runId ?? 'unknown');
    const runId = `run_${Date.now().toString(36)}`;
    const controller = new AbortController();
    this.running = true;
    this.runId = runId;
    this.channels = channels;
    this.startedAt = new Date().toISOString();
    this.controller = controller;
    this.buffer = [];
    this.lastSummary = null;
    this.broadcast({ type: 'state', status: this.status() });

    const log: LogFn = (line) => this.broadcast({ type: 'log', line });
    const finish = (): void => {
      this.running = false;
      this.runId = null;
      this.channels = [];
      this.startedAt = null;
      this.controller = null;
    };
    let execution: Promise<RunSummary>;
    try { execution = exec(log, controller.signal); }
    catch (e) { execution = Promise.reject(e); }
    execution
      .then((summary) => {
        this.lastSummary = summary;
        finish();
        this.broadcast({ type: 'done', summary });
        this.broadcast({ type: 'state', status: this.status() });
      })
      .catch((e: unknown) => {
        finish();
        this.broadcast({ type: 'error', message: (e as Error).message });
        this.broadcast({ type: 'state', status: this.status() });
      });

    return runId;
  }
}
