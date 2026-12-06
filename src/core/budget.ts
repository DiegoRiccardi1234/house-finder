import type { Budget } from '../config/profile.js';

/**
 * Il budget «tutto compreso»: affitto + spese condominiali + utenze (luce, gas, internet, rifiuti),
 * che l'annuncio non dice e si stimano con una cifra fissa.
 *
 * Chiesto da Diego il 06/12: 700-750 € al mese tutto compreso con 1.600 € netti; una casa molto
 * buona che costa un po' di più deve restare visibile, con un voto più basso o un avviso. Quindi:
 * - fino al budget: niente da dire;
 * - sopra, entro la tolleranza (default 10% sull'affitto + spese): visibile con «+N € sopra budget»;
 * - oltre la tolleranza: scartata col conto scritto.
 * Spese non scritte = non si sanno: conta il solo affitto, e la scheda lo dice.
 */

export interface BudgetLimits {
  /** Affitto + spese fino a qui: dentro il budget. */
  soft: number;
  /** Affitto + spese oltre questa cifra: scartato. Fra `soft` e `hard`: visibile con l'avviso. */
  hard: number;
}

export function budgetLimits(b: Budget): BudgetLimits {
  const soft = Math.max(0, b.totale - b.utenze);
  return { soft, hard: Math.round(soft * (1 + b.tolleranza / 100)) };
}

/** Il conto mensile di un annuncio, salvato sul record per la scheda. */
export interface MonthlyCost {
  affitto: number;
  /** Spese condominiali al mese; `null` = l'annuncio non le dice. */
  spese: number | null;
  utenze: number;
  /** Affitto + spese (se note) + utenze. */
  totale: number;
  /** Euro sopra il budget (0 = dentro). */
  sopra: number;
}

export function monthlyCost(affitto: number, speseText: string | null | undefined, b: Budget): MonthlyCost {
  const spese = speseMensili(speseText);
  // «200 €/mese (riscaldamento, luce, gas, condominio)»: le utenze sono già dentro, non si contano due volte.
  const utenze = spese != null && speseCoprenoUtenze(speseText) ? 0 : b.utenze;
  const totale = affitto + (spese ?? 0) + utenze;
  return { affitto, spese, utenze, totale, sopra: Math.max(0, totale - b.totale) };
}

/** Le spese scritte comprendono già luce e gas (o «utenze», «bollette»), senza dire che sono a parte. */
export function speseCoprenoUtenze(text: string | null | undefined): boolean {
  const t = (text ?? '').toLowerCase();
  if (!/\bluce\b|\bgas\b|utenze|bollett/.test(t)) return false;
  return !/(?:luce|gas|utenze|bollett\w*)[^;]{0,25}(?:esclus|a parte|non inclus)|(?:esclus\w*|a parte)[^;]{0,10}(?:luce|gas|utenze)/.test(t);
}

/**
 * Le spese al mese, da quello che l'AI ha letto nell'annuncio («70 €/mese», «circa 70», «incluse»,
 * «600 annue», «250 inverno / 150 estate»). `null` = non scritte o non leggibili: non si inventano.
 */
export function speseMensili(text: string | null | undefined): number | null {
  const t = (text ?? '').toLowerCase().trim();
  if (!t) return null;
  // «non incluse», «escluse»: ci sono ma non si sa quanto.
  if (/^(?:non\s+inclus\w*|esclus\w*|a parte)\b/.test(t)) return null;
  // Numeri all'italiana: «1.200», «70,50». Si tolgono date e durate («12 mesi», «2 mensilità»).
  const clean = t.replace(/\d+\s*(?:mes[ei]|mensilit\w*|anni|giorni)\b/g, ' ');
  const nums = [...clean.matchAll(/\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:,\d+)?/g)]
    .map((m) => Number(m[0].replace(/\./g, '').replace(',', '.')))
    .filter((n) => Number.isFinite(n) && n >= 5);
  if (!nums.length) {
    if (/inclus|compres|nessun|zero|assent/.test(t)) return 0;
    return null;
  }
  // «con tutte le spese incluse 900 €»: è il totale con l'affitto, non le spese.
  if (/(?:tutto|tutte le spese)\s+inclus\w*/.test(t) && !/\+/.test(t)) return null;
  const annual = /\bann[uoi]|all'anno|l'anno|annual/.test(t);
  // Voci da sommare, ognuna con la sua unità: «50 + riscaldamento 40», e le righe di Immobiliare
  // «Spese condominiali: € 70/mese · Spese riscaldamento: € 720/anno» (06/12) = 70 + 60.
  const perMonth = /\/\s*mese|al mese|mensil/.test(t);
  const sep = perMonth && annual ? /\+|\bpiù\b|·|;/ : /\+|\bpiù\b|·/;
  if (sep.test(clean)) {
    const parts = clean.split(sep).map((part) => {
      const m = part.match(/\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:,\d+)?/);
      const v = m ? Number(m[0].replace(/\./g, '').replace(',', '.')) : 0;
      if (v < 5) return 0;
      return /\bann[uoi]|all'anno|l'anno|annual|\/\s*anno/.test(part) ? v / 12 : v;
    });
    const sum = parts.reduce((a, b) => a + b, 0);
    return sum > 400 ? null : Math.round(sum);
  }
  let n: number;
  if (nums.length >= 2 && /\d\s*[-–]\s*\d/.test(clean)) n = (nums[0]! + nums[1]!) / 2; // «40-45»
  else if (nums.length >= 2 && /\/|inverno|estate|ott|apr|risc/.test(t)) n = (nums[0]! + nums[1]!) / 2;
  else n = nums[0]!;
  if (annual) n /= 12;
  // Oltre 400 al mese non sono spese di un mono o bilocale: un totale o un numero letto male.
  return n > 400 ? null : Math.round(n);
}

/**
 * Le spese scritte dal portale nella riga «COSTI:» della descrizione (dettaglio Immobiliare e
 * Idealista): «Spese condominiali: € 70/mese · Spese riscaldamento: € 720/anno», «Spese
 * condominiali: 60 €/mese». È un dato del portale: vale più di quello che l'AI ha riassunto.
 */
export function speseFromDesc(desc: string | null | undefined): string | null {
  const line = (desc ?? '').split('\n').find((l) => l.startsWith('COSTI:'));
  if (!line) return null;
  const voci = line.match(/Spese (?:condominiali|riscaldamento):\s*€?\s*[\d.,]+\s*€?\s*\/\s*(?:mese|anno)/gi);
  return voci?.length ? voci.join(' · ') : null;
}
