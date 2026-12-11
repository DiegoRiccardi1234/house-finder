/**
 * I conti di chi compra (modalità «vendita», 1.13.0): rata del mutuo, imposte e costi d'acquisto,
 * prezzo al m² rispetto alla zona, costo al mese. Solo stime, mostrate come tali e modificabili.
 *
 * Aliquote verificate il 09/12/2026 (Agenzia delle Entrate, guida «L'acquisto della casa»):
 * - da privato: registro 2% prima casa / 9% altre sul valore catastale, minimo 1.000 €; ipotecaria
 *   e catastale 50 € l'una. Valore catastale = rendita × 1,05 × 110 (prima casa) o × 120.
 * - da impresa con IVA: IVA 4% prima casa / 10% altre; registro, ipotecaria e catastale 200 € l'una.
 * - mutuo: imposta sostitutiva 0,25% prima casa, 2% altre, sulla somma prestata.
 * - le esenzioni «under 36» valevano fino al 31/12/2024: non si applicano più.
 * Notaio e agenzia non hanno tariffe fisse: stime tipiche, dette come stime.
 */

export interface PurchaseInput {
  prezzo: number;
  /** Rendita catastale (€), se l'annuncio la dice: serve al registro da privato. */
  rendita?: number | null;
  /** Chi vende: un'impresa (costruttore, IVA) o un privato. `null` = non si sa → come privato. */
  venditore?: 'privato' | 'impresa' | null;
  primaCasa: boolean;
  /** Quanto si chiede in prestito (0 = niente mutuo). */
  mutuo: number;
  /** Si paga un'agenzia (annuncio di un'agenzia). */
  agenzia: boolean;
}

export interface PurchaseCosts {
  /** Imposte sull'atto; `null` se mancano i dati per calcolarle (rendita da privato). */
  imposte: number | null;
  impostaMutuo: number;
  notaio: number;
  agenzia: number;
  /** Somma di quello che si sa; con `imposte` ignote resta senza. */
  totale: number;
  /** Cosa manca o va chiesto per un conto esatto. */
  note: string[];
}

export const NOTAIO_ATTO = 2000;
export const NOTAIO_MUTUO = 1200;
export const AGENZIA_PCT = 3;
export const IVA_ORDINARIA = 22;

export function valoreCatastale(rendita: number, primaCasa: boolean): number {
  return rendita * 1.05 * (primaCasa ? 110 : 120);
}

export function purchaseCosts(i: PurchaseInput): PurchaseCosts {
  const note: string[] = [];
  let imposte: number | null;
  if (i.venditore === 'impresa') {
    imposte = i.prezzo * (i.primaCasa ? 0.04 : 0.1) + 600;
  } else if (i.rendita && i.rendita > 0) {
    imposte = Math.max(1000, valoreCatastale(i.rendita, i.primaCasa) * (i.primaCasa ? 0.02 : 0.09)) + 100;
  } else {
    imposte = null;
    note.push('rendita catastale da chiedere: senza, le imposte non si calcolano');
  }
  if (i.venditore == null) note.push('venditore privato o impresa: cambia le imposte');
  const impostaMutuo = i.mutuo > 0 ? i.mutuo * (i.primaCasa ? 0.0025 : 0.02) : 0;
  const notaio = NOTAIO_ATTO + (i.mutuo > 0 ? NOTAIO_MUTUO : 0);
  const agenzia = i.agenzia ? i.prezzo * (AGENZIA_PCT / 100) * (1 + IVA_ORDINARIA / 100) : 0;
  const totale = Math.round((imposte ?? 0) + impostaMutuo + notaio + agenzia);
  return { imposte: imposte == null ? null : Math.round(imposte), impostaMutuo: Math.round(impostaMutuo), notaio, agenzia: Math.round(agenzia), totale, note };
}

/** Rata mensile a rate costanti (ammortamento alla francese). */
export function mortgagePayment(prestito: number, tassoAnnuoPct: number, anni: number): number {
  if (prestito <= 0 || anni <= 0) return 0;
  const n = anni * 12;
  const r = tassoAnnuoPct / 100 / 12;
  if (r === 0) return Math.round(prestito / n);
  return Math.round((prestito * r) / (1 - (1 + r) ** -n));
}

/** Mediana; `null` se vuoto. */
export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
}

export const ZONE_RADIUS_KM = 0.6;
export const ZONE_MIN_COMPARABLES = 8;

/**
 * €/m² della casa rispetto alle case vicine dell'archivio (prezzi chiesti, non di vendita).
 * `null` con meno di `ZONE_MIN_COMPARABLES` confronti: una mediana su tre case dice poco.
 * `decimals`: gli affitti stanno fra 8 e 20 €/m², e 12 contro 13 è già l'8%: lì un decimale (1.16.0).
 */
export function pricePerSqmVsZone(
  own: { prezzo: number; m2: number },
  nearby: Array<{ prezzo: number; m2: number }>,
  decimals = 0,
): { own: number; zona: number; confronti: number; diffPct: number } | null {
  if (!(own.m2 > 0) || !(own.prezzo > 0)) return null;
  const per = nearby.filter((c) => c.m2 > 0 && c.prezzo > 0).map((c) => c.prezzo / c.m2);
  if (per.length < ZONE_MIN_COMPARABLES) return null;
  // Senza arrotondare: `median` dà euro interi, e sugli affitti (10-20 €/m²) l'arrotondamento pesa.
  const sorted = [...per].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const zona = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  const mine = own.prezzo / own.m2;
  const round = (x: number) => Math.round(x * 10 ** decimals) / 10 ** decimals;
  return { own: round(mine), zona: round(zona), confronti: per.length, diffPct: Math.round(((mine - zona) / zona) * 100) };
}

/** I conti di una casa in vendita, sulla scheda. Rifatti da `applyRules` a ogni giro. */
export interface PurchaseInfo {
  prestito: number;
  rata: number;
  costi: PurchaseCosts;
  /** Contanti da avere: anticipo + costi d'acquisto. */
  contanti: number;
  /** Rata + condominio, se l'annuncio lo dice. */
  alMese: number;
  condominio: number | null;
  perM2?: { own: number; zona: number; confronti: number; diffPct: number } | null;
  /** L'affitto di una casa così nella stessa zona (mediana €/m² degli affitti in archivio × m²). */
  affittoZona?: { mensile: number; confronti: number } | null;
}

export interface PurchaseMortgage {
  anticipoPct: number;
  tasso: number;
  anni: number;
  primaCasa: boolean;
}

export interface Comparable {
  prezzo: number;
  m2: number;
  lat: number;
  lng: number;
  vendita: boolean;
}

/** I confronti entro `ZONE_RADIUS_KM`, dello stesso contratto. */
export function nearbyOf(at: { lat: number; lng: number }, all: Comparable[], vendita: boolean, km: (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => number): Comparable[] {
  return all.filter((c) => c.vendita === vendita && km(at, c) <= ZONE_RADIUS_KM);
}

export function purchaseInfo(
  h: { prezzo: number; m2: number | null; rendita?: number | null; venditore: 'privato' | 'impresa' | null; agenzia: boolean; condominio: number | null },
  m: PurchaseMortgage,
  near: { vendite: Comparable[]; affitti: Comparable[] } | null,
): PurchaseInfo {
  const anticipo = Math.round((h.prezzo * m.anticipoPct) / 100);
  const prestito = Math.max(0, h.prezzo - anticipo);
  const rata = mortgagePayment(prestito, m.tasso, m.anni);
  const costi = purchaseCosts({ prezzo: h.prezzo, rendita: h.rendita, venditore: h.venditore, primaCasa: m.primaCasa, mutuo: prestito, agenzia: h.agenzia });
  const out: PurchaseInfo = { prestito, rata, costi, contanti: anticipo + costi.totale, alMese: rata + (h.condominio ?? 0), condominio: h.condominio };
  if (near && h.m2) {
    out.perM2 = pricePerSqmVsZone({ prezzo: h.prezzo, m2: h.m2 }, near.vendite);
    const rents = near.affitti.filter((c) => c.m2 > 0 && c.prezzo > 0).map((c) => c.prezzo / c.m2);
    out.affittoZona = rents.length >= ZONE_MIN_COMPARABLES ? { mensile: Math.round(median(rents)! * h.m2), confronti: rents.length } : null;
  }
  return out;
}
