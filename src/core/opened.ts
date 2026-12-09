import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from './atomic.js';
import type { StoredListing } from './store.js';

/**
 * Le case che hai già aperto sul portale (1.13.1): le altre hanno il segno «nuova» sulla scheda.
 *
 * File a parte (`state/opened.json`, indirizzo dell'annuncio → quando), non nell'archivio: durante
 * la scansione l'archivio lo scrive la run e le modifiche dalla UI sono bloccate (vincolo del 22/10),
 * ma un link si apre anche mentre la scansione gira, e il segno deve sparire lo stesso.
 *
 * La stessa casa su più portali (`alsoIn`) è una: aperta una copia, sono aperte tutte (Diego, 09/12).
 * Al primo avvio non c'è niente di aperto: le case di prima partono «nuove», tranne le contattate.
 */
export class OpenedStore {
  private constructor(private readonly path: string, private readonly items: Record<string, string>) {}

  static load(stateDir: string, seed: () => StoredListing[]): OpenedStore {
    const path = join(stateDir, 'opened.json');
    try {
      const items = JSON.parse(readFileSync(path, 'utf8')) as Record<string, string>;
      if (items && typeof items === 'object' && !Array.isArray(items)) return new OpenedStore(path, items);
    } catch {
      /* primo avvio o file illeggibile: si riparte dal seme */
    }
    const now = new Date().toISOString();
    const items: Record<string, string> = {};
    for (const r of seed()) if (r.status === 'contacted') items[r.listing.url] = now;
    // Si scrive al primo clic, non all'avvio: un avvio senza aperture non lascia file.
    return new OpenedStore(path, items);
  }

  /** Gli indirizzi aperti, allargati alle copie della stessa casa. */
  openedUrls(all: StoredListing[]): Set<string> {
    const out = new Set<string>(Object.keys(this.items));
    for (const r of all) {
      const group = [r.listing.url, ...(r.alsoIn ?? [])];
      if (group.some((u) => u in this.items)) for (const u of group) out.add(u);
    }
    return out;
  }

  /** Segna aperta (o di nuovo nuova) la casa e le sue copie. Ritorna gli indirizzi toccati. */
  async set(rec: StoredListing, all: StoredListing[], opened: boolean): Promise<string[]> {
    const urls = new Set([rec.listing.url, ...(rec.alsoIn ?? [])]);
    for (const r of all) if (r.alsoIn?.includes(rec.listing.url)) urls.add(r.listing.url);
    const now = new Date().toISOString();
    for (const u of urls) {
      if (opened) this.items[u] ??= now;
      else delete this.items[u];
    }
    await this.save();
    return [...urls];
  }

  private saving: Promise<void> = Promise.resolve();
  private save(): Promise<void> {
    // In fila: due clic ravvicinati non scrivono il file in parallelo.
    this.saving = this.saving.then(() => writeJsonAtomic(this.path, this.items)).catch(() => {});
    return this.saving;
  }
}

/** Nuova = mai aperta, e non scartata (fra gli scartati il segno non serve). */
export const isFresh = (r: StoredListing, opened: Set<string>): boolean =>
  r.status !== 'dismissed' && !opened.has(r.listing.url);
