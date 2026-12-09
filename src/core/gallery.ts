import { createHash } from 'node:crypto';
import { FOTO_EXTRA, type Profile } from '../config/profile.js';
import type { StoredListing } from './store.js';

/**
 * La seconda occhiata alle foto: per le case col voto alto l'AI guarda più foto e le planimetrie,
 * poi il voto si rifà (`reviewGalleries` in `core/pipeline.ts`). Deciso da Diego il 09/12: una foto
 * sola per tutte (la copertina), le altre solo da `fotoExtra.soglia` in su. La copertina di via
 * Pastrengo non mostrava la doccia in cucina.
 *
 * Qui solo le scelte, senza rete: quali case e quali foto.
 */

/** Planimetrie per casa: oltre due sono di solito la stessa in un'altra scala. */
export const MAX_PLANS = 2;

export function galleryPicks(r: StoredListing, max: number): { photos: string[]; plans: string[] } {
  return {
    photos: (r.listing.photoUrls ?? []).slice(0, max),
    plans: max > 0 ? (r.listing.floorplanUrls ?? []).slice(0, MAX_PLANS) : [],
  };
}

/** Quali immagini ha visto l'AI: se il portale cambia le foto, l'occhiata si rifà. */
export function gallerySig(photos: string[], plans: string[]): string {
  return createHash('sha1').update([...photos, '|', ...plans].join('\n')).digest('hex').slice(0, 12);
}

/**
 * Le case in lista da guardare meglio: voto da `soglia` in su, almeno due immagini (la copertina
 * da sola l'AI l'ha già vista) e un'occhiata mai data a queste foto. Prima le più alte.
 */
export function galleryTargets(records: Iterable<StoredListing>, profile: Profile): StoredListing[] {
  const { soglia, max } = profile.fotoExtra ?? FOTO_EXTRA;
  if (max <= 0) return [];
  const out: StoredListing[] = [];
  for (const r of records) {
    if (r.status === 'dismissed' || !r.ai || r.ai.score < soglia) continue;
    const { photos, plans } = galleryPicks(r, max);
    if (photos.length + plans.length < 2) continue;
    if (r.gallery?.sig === gallerySig(photos, plans)) continue;
    out.push(r);
  }
  return out.sort((a, b) => (b.ai?.score ?? 0) - (a.ai?.score ?? 0) || a.key.localeCompare(b.key));
}

/** La riga FOTO per l'AI: l'occhiata completa se c'è, altrimenti la descrizione della copertina. */
export function photoNote(r: Pick<StoredListing, 'gallery' | 'visionSummary'>): string | null {
  const g = r.gallery;
  if (!g?.summary) return r.visionSummary;
  const plans = g.plans ? ` + ${g.plans === 1 ? 'planimetria' : `${g.plans} planimetrie`}` : '';
  return `(${g.photos} foto${plans}) ${g.summary}`;
}
