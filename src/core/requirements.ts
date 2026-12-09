import type { Requisiti } from '../config/profile.js';
import type { StoredListing } from './store.js';

/**
 * I requisiti della casa (`Profile.requisiti`), applicati in codice.
 *
 * Si scarta solo quando l'annuncio dice esplicitamente il contrario: «nel dubbio non si scarta».
 * Un dato mancante tiene la casa in lista con l'etichetta «da chiedere», così si sa cosa domandare
 * al telefono. Tutto il resto (piano terra, ascensore, balcone) lo giudica l'AI insieme alla casa:
 * Diego, 09/12, «al 5° piano senza ascensore ma bella e a poco prezzo, lo faccio lo sforzo».
 */

export interface RequirementCheck {
  /** Il requisito violato, con il motivo da mostrare. */
  violation: string | null;
  /** Cosa l'annuncio non dice e va chiesto. */
  daChiedere: string[];
}

/** Seminterrato, interrato, piano -1 / S1 (non «rialzato», non «terra»). */
const BASEMENT = /seminterrat|interrat|sotterran|(?:^|\s)-\s*[12]\b|\bS\s*-?\s*[12]\b|\bpiano\s+meno\s+(?:uno|1)\b/i;

export function isBasement(piano: string | null | undefined): boolean {
  return !!piano && BASEMENT.test(piano);
}

export function checkRequirements(rec: StoredListing, req: Requisiti | null | undefined): RequirementCheck {
  const out: RequirementCheck = { violation: null, daChiedere: [] };
  if (!req) return out;
  const f = rec.fields;
  if (req.arredato === 'obbligatorio') {
    if (f?.arredato === 'no') out.violation = 'non arredata: la vuoi arredata';
    else if (f && f.arredato == null) out.daChiedere.push('arredamento');
  }
  if (!out.violation && req.escludiSeminterrato && isBasement(f?.piano)) {
    out.violation = `piano ${f!.piano!.trim()}: niente seminterrati`;
  }
  return out;
}
