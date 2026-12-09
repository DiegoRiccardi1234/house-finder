import type { Profile, Requisiti } from '../config/profile.js';

/**
 * Dal motivo di uno scarto a mano a un criterio da aggiungere al profilo. Senza AI: parole chiave.
 * Lo propone la scheda dopo «Scarta», e si salva solo se l'utente conferma (deciso da Diego il 09/12).
 * L'AI di voto non legge mai il motivo: legge il criterio, se l'utente lo aggiunge.
 *
 * `null` = niente da proporre: il motivo è già nei criteri, o riguarda cose che hanno il loro posto
 * (zona sulla mappa, prezzo nel budget) o un giudizio sulla singola casa («foto brutte»).
 */
export type CriterionSuggestion =
  | { kind: 'requisito'; patch: Requisiti; label: string }
  | { kind: 'must'; text: string; label: string };

const norm = (s: string): string => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();

/** Motivi rapidi della scheda → criterio. Le chiavi sono le parole che li riconoscono anche scritti a mano. */
const MUSTS: Array<{ re: RegExp; text: string }> = [
  { re: /doccia.*cucina|cucina.*doccia|bagno.*cucina/, text: 'Niente doccia o bagno in cucina' },
  { re: /open ?space|monolocale aperto|tutto in una stanza/, text: 'Niente open space: camera separata dal soggiorno' },
  { re: /senza finestr|bagno cieco/, text: 'Bagno con finestra' },
  { re: /muffa|umid/, text: 'Niente muffa o umidità' },
  { re: /da ristruttur|vecchi[ao]|fatiscent/, text: 'Casa in buono stato, non da ristrutturare' },
];

/** Cose che il profilo tiene altrove: niente criterio, l'utente le cambia lì. */
const ELSEWHERE = /\bzona\b|lontan|quartiere|prezzo|cost|car[oa]\b|budget|foto|brutt/;

export function suggestCriterion(reason: string | null | undefined, profile: Pick<Profile, 'musts' | 'requisiti'>): CriterionSuggestion | null {
  const r = norm(reason ?? '');
  if (r.length < 3) return null;
  if (/non arredat|senza mobili|vuot[ao]\b/.test(r)) {
    return profile.requisiti?.arredato === 'obbligatorio' ? null : { kind: 'requisito', patch: { arredato: 'obbligatorio' }, label: 'Solo case arredate' };
  }
  if (/seminterrat|interrat/.test(r)) {
    return profile.requisiti?.escludiSeminterrato ? null : { kind: 'requisito', patch: { escludiSeminterrato: true }, label: 'Niente seminterrati' };
  }
  const known = MUSTS.find((m) => m.re.test(r));
  if (!known && ELSEWHERE.test(r)) return null;
  const text = known?.text ?? capitalize((reason ?? '').trim().replace(/\s+/g, ' ').slice(0, 200));
  const have = profile.musts.map(norm);
  // Già fra i criteri, con le stesse parole o con quelle del motivo rapido.
  if (have.some((m) => m.includes(norm(text)) || (known && known.re.test(m)))) return null;
  return { kind: 'must', text, label: text };
}

const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
