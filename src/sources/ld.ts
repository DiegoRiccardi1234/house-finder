/**
 * Dati strutturati delle pagine (`<script type="application/ld+json">`), comuni a Bakeca e Wikicasa.
 * Tutto puro: la pagina dà i testi degli script, qui si leggono. Testato sui dati veri (11/12).
 */

export type LdNode = Record<string, unknown>;

/** I nodi di tutti gli script ld+json, con i `@graph` aperti. Uno script rotto si salta. */
export function ldNodes(texts: string[]): LdNode[] {
  const out: LdNode[] = [];
  const push = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(push);
    else if (v && typeof v === 'object') {
      const n = v as LdNode;
      if (Array.isArray(n['@graph'])) push(n['@graph']);
      else out.push(n);
    }
  };
  for (const t of texts) {
    try {
      push(JSON.parse(t));
    } catch {
      /* script non JSON: non è un dato */
    }
  }
  return out;
}

/** Il nodo ha questo `@type` (stringa o lista). */
export const ldIs = (n: unknown, type: string): boolean => {
  const t = (n as LdNode | null)?.['@type'];
  return Array.isArray(t) ? t.includes(type) : t === type;
};

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', euro: '€', deg: '°',
  agrave: 'à', egrave: 'è', eacute: 'é', igrave: 'ì', ograve: 'ò', ugrave: 'ù',
  Agrave: 'À', Egrave: 'È', Eacute: 'É', Igrave: 'Ì', Ograve: 'Ò', Ugrave: 'Ù',
  laquo: '«', raquo: '»', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', sup2: '²',
};

/** Bakeca scrive il testo con le entità HTML (`&hellip;`, `&egrave;`): l'AI le deve leggere come lettere. */
export function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&([a-z0-9]+);/gi, (m, name: string) => NAMED[name] ?? m);
}

/** Testo pulito o null: entità decodificate, spazi in fondo tolti. */
export const ldText = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? decodeEntities(v).trim() : null);

/** Numero da `450`, `"450"`, `"1.200"`; null se non è un numero positivo. */
export function ldNum(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(/\./g, '').replace(',', '.')) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** «10/12/2026» → ISO a mezzogiorno (il portale non dice l'ora: così il giorno non cambia col fuso). */
export function itDateIso(s: string | null | undefined): string | null {
  const m = s?.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]), 12));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** «Monolocale» → 1 … «Quadrilocale» → 4: come lo scrivono i portali. */
export function roomsFromWord(s: string | null | undefined): number | null {
  const m = s?.match(/\b(mono|bi|tri|quadri)locale\b/i);
  if (!m) return null;
  return { mono: 1, bi: 2, tri: 3, quadri: 4 }[m[1]!.toLowerCase() as 'mono'] ?? null;
}

/** «Completamente arredato», «Parzialmente arredato», «Non arredato»: solo una risposta chiara è un dato. */
export function furnishedWord(v: string | null | undefined): 'sì' | 'parziale' | 'no' | undefined {
  const s = v?.trim().toLowerCase() ?? '';
  if (!s) return undefined;
  if (/parzial|in parte/.test(s)) return 'parziale';
  if (/^non\b|^no\b|non arredat/.test(s)) return 'no';
  if (/^s[iì]\b|complet|^arredat/.test(s)) return 'sì';
  return undefined;
}
