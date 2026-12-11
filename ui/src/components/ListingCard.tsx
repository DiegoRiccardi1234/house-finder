import { useState } from 'react';
import type { StoredListing, ListingStatus, ListingFields, MonthlyCost, Tenant } from '../types';
import { ScoreBadge } from './ScoreBadge';
import { Badge } from '../ui/Badge';
import { Card } from '../ui/Card';
import { Kicker } from '../ui/Kicker';
import { cx } from '../ui/cx';
import { safeHref } from '../api';

/**
 * `confirmed`: chi pubblica lo dice il portale (Subito, Immobiliare). Senza, «privato» è solo il
 * parere dell'AI, e il 02/12 un annuncio di Torino Locazioni salvato prima della 1.9.7 risultava
 * «Privato»: lo si mostra col punto di domanda.
 */
function FieldChips({ f, by, confirmed }: { f: ListingFields; by?: string | null; confirmed: boolean }) {
  return (
    <div className="flex flex-wrap gap-1">
      {f.arredato && (
        <Badge tone={f.arredato === 'no' ? 'danger' : 'ok'}>
          {f.arredato === 'no' ? 'Non arredato' : f.arredato === 'parziale' ? 'Parz. arredato' : 'Arredato'}
        </Badge>
      )}
      {f.classe_energetica && <Badge>Classe {f.classe_energetica}</Badge>}
      {f.piano && <Badge>Piano {f.piano}</Badge>}
      {f.ascensore != null && <Badge>{f.ascensore ? 'Ascensore' : 'No ascensore'}</Badge>}
      {f.tipo_contratto && <Badge>{f.tipo_contratto}</Badge>}
      {f.disponibile_da && <Badge>Libero: {f.disponibile_da}</Badge>}
      {f.contatto && (
        <span title={f.contatto === 'privato' && !confirmed ? "Lo dice l'AI dal testo, il portale non lo conferma: chiedi se ci sono costi d'agenzia" : undefined}>
          <Badge tone={f.contatto === 'privato' ? (confirmed ? 'ok' : 'neutral') : f.contatto === 'servizio' ? 'danger' : 'neutral'}>
            {f.contatto === 'privato' ? (confirmed ? 'Privato' : 'Privato?') : f.contatto === 'servizio' ? 'Servizio a pagamento' : 'Agenzia'}
            {f.contatto !== 'privato' && by ? ` · ${by}` : ''}
          </Badge>
        </span>
      )}
      {f.vincoli_inquilino.slice(0, 3).map((v, i) => (
        <Badge key={i} tone="danger">
          {v}
        </Badge>
      ))}
    </div>
  );
}

/** Miniature Subito/FB sono hotlink-bloccate: passano dal proxy server (/api/img). Il resto diretto. */
function imgSrc(url: string): string {
  if (url.startsWith('/')) return url; // copia locale servita da noi (/thumbs/…)
  try {
    const h = new URL(url).hostname;
    const needsProxy = h.includes('sbito') || h.endsWith('.subito.it') || h.endsWith('.fbcdn.net');
    return needsProxy ? `/api/img?src=${encodeURIComponent(url)}` : url;
  } catch {
    return url;
  }
}

/**
 * Sorgenti da provare in ordine: prima la copia locale, poi l'URL remoto dell'annuncio.
 * Gli URL Facebook scadono in pochi giorni e quelli Subito salvati prima del fix danno 400:
 * senza fallback esplicito il browser mostrerebbe un riquadro rotto invece del placeholder.
 */
function photoSources(rec: StoredListing): string[] {
  const raw = [rec.photos[0], rec.listing.thumb].filter((v): v is string => !!v);
  return [...new Set(raw)].map(imgSrc);
}

/**
 * La copertina, e le foto in più quando l'AI le ha guardate (`gallery`): si sfogliano con le frecce.
 * La copertina tiene i suoi ripieghi (`photoSources`); le altre sono sempre copie locali.
 */
function Thumb({ rec }: { rec: StoredListing }) {
  const extra = rec.photos.slice(1);
  const [idx, setIdx] = useState(0);
  const total = 1 + extra.length;
  if (idx > 0 && extra[idx - 1]) {
    const path = extra[idx - 1]!;
    const plan = rec.planimetrie?.includes(path) || rec.gallery?.planimetrie?.includes(path);
    return (
      <>
        <img key={path} src={imgSrc(path)} alt={plan ? 'Planimetria' : ''} className={cx('h-full w-full', plan ? 'bg-white object-contain' : 'object-cover')} loading="lazy" referrerPolicy="no-referrer" />
        <GalleryNav idx={idx} total={total} plan={!!plan} onMove={setIdx} />
      </>
    );
  }
  return (
    <>
      <Cover rec={rec} />
      {total > 1 && <GalleryNav idx={0} total={total} plan={false} onMove={setIdx} />}
    </>
  );
}

function GalleryNav({ idx, total, plan, onMove }: { idx: number; total: number; plan: boolean; onMove: (i: number) => void }) {
  const move = (d: number) => (e: React.MouseEvent) => {
    e.stopPropagation();
    onMove((idx + d + total) % total);
  };
  const arrow = 'absolute top-1/2 -translate-y-1/2 rounded-full bg-surface-hi/85 px-2 py-0.5 text-sm text-ink shadow backdrop-blur hover:bg-surface-hi';
  return (
    <>
      <button type="button" aria-label="Foto precedente" className={cx(arrow, 'left-2')} onClick={move(-1)}>‹</button>
      <button type="button" aria-label="Foto successiva" className={cx(arrow, 'right-2')} onClick={move(1)}>›</button>
      <span className="absolute bottom-2 right-2">
        <Badge mono tone="neutral" className="bg-surface-hi/90 backdrop-blur">{plan ? 'planimetria · ' : ''}{idx + 1}/{total}</Badge>
      </span>
    </>
  );
}

function Cover({ rec }: { rec: StoredListing }) {
  const sources = photoSources(rec);
  const [attempt, setAttempt] = useState(0);
  const src = sources[attempt];

  if (!src) {
    return (
      <div className="flex h-full items-center justify-center">
        <Kicker tone="muted">senza foto</Kicker>
      </div>
    );
  }
  return (
    <img
      key={src}
      src={src}
      alt=""
      className="h-full w-full object-cover"
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setAttempt((n) => n + 1)}
    />
  );
}

/** «5 foto + planimetria viste»: dice che il voto le ha guardate, non solo la copertina. */
function galleryLabel(g: { photos: number; plans: number }): string {
  const plans = g.plans ? ` + ${g.plans === 1 ? 'planimetria' : `${g.plans} planimetrie`}` : '';
  return `${g.photos} foto${plans} viste`;
}

/** Motivi rapidi: i difetti che l'app sa trasformare in un criterio (`core/suggest.ts`). */
const QUICK_REASONS = ['Doccia in cucina', 'Open space', 'Non arredata', 'Da ristrutturare', 'Zona', 'Prezzo'];

/** «Perché la scarti?»: facoltativo. Col motivo l'app può proporre di aggiungerlo ai tuoi criteri. */
function DismissReason({ onDismiss, onCancel }: { onDismiss: (reason?: string) => void; onCancel: () => void }) {
  const [text, setText] = useState('');
  return (
    <div className="flex flex-col gap-2 rounded-[var(--radius-btn)] border border-line bg-surface-2 p-3">
      <p className="text-sm text-ink-soft">Perché la scarti? <span className="text-faint">(facoltativo)</span></p>
      <div className="flex flex-wrap gap-1.5">
        {QUICK_REASONS.map((q) => (
          <button key={q} type="button" onClick={() => onDismiss(q)} className="rounded-full border border-line bg-surface-hi px-2.5 py-0.5 text-xs text-ink-soft hover:border-accent hover:text-accent">
            {q}
          </button>
        ))}
      </div>
      <form
        className="flex gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          onDismiss(text.trim() || undefined);
        }}
      >
        <input
          value={text}
          maxLength={300}
          onChange={(e) => setText(e.target.value)}
          placeholder="Oppure scrivilo"
          aria-label="Motivo dello scarto"
          className="min-w-0 flex-1 rounded-[var(--radius-btn)] border border-line bg-surface-hi px-2 py-1 text-sm"
        />
        <button type="submit" className="rounded-[var(--radius-btn)] bg-surface-3 px-2.5 py-1 text-xs text-ink hover:bg-surface-hi">Scarta</button>
      </form>
      <div className="flex gap-3 text-xs">
        <button type="button" className="text-muted underline-offset-2 hover:underline" onClick={() => onDismiss()}>Scarta senza motivo</button>
        <button type="button" className="text-muted underline-offset-2 hover:underline" onClick={onCancel}>Annulla</button>
      </div>
    </div>
  );
}

const CHANNEL_LABEL: Record<string, string> = {
  email: 'Email',
  immobiliare: 'Immobiliare',
  subito: 'Subito',
  idealista: 'Idealista',
  bakeca: 'Bakeca',
  wikicasa: 'Wikicasa',
  casa: 'Casa.it',
  facebook: 'Facebook',
  'fb-group': 'FB gruppo',
  'fb-marketplace': 'FB market',
};

/**
 * Un colore per fonte, per riconoscerla a colpo d'occhio sulla foto (Diego, 10/12): Facebook blu,
 * Subito arancio, Idealista giallo, Immobiliare magenta (il blu è già di Facebook); dalla 1.16.0
 * Bakeca verde, Wikicasa viola, Casa.it rosso scuro. Pieni e fissi,
 * non del tema: stanno sopra una foto, chiara o scura. Testo ≥ 5:1 su ognuno.
 */
const FB_COLOR = { bg: '#1565d8', fg: '#ffffff' };
const CHANNEL_COLOR: Record<string, { bg: string; fg: string }> = {
  facebook: FB_COLOR,
  'fb-group': FB_COLOR,
  'fb-marketplace': FB_COLOR,
  subito: { bg: '#f08a24', fg: '#2a1400' },
  idealista: { bg: '#f2e66b', fg: '#383000' },
  immobiliare: { bg: '#c2185b', fg: '#ffffff' },
  bakeca: { bg: '#2e7d32', fg: '#ffffff' },
  wikicasa: { bg: '#6a1b9a', fg: '#ffffff' },
  casa: { bg: '#b71c1c', fg: '#ffffff' },
};

/** Un doppione su un portale si chiama col portale («Idealista»); un ripost FB resta «post 2, 3…». */
function portalOf(url: string): string | undefined {
  const host = (() => { try { return new URL(url).hostname; } catch { return ''; } })();
  // Host esatto: «wikicasa.it» contiene «casa.it».
  return ['immobiliare', 'subito', 'idealista', 'bakeca', 'wikicasa', 'casa'].find((p) => new RegExp(`(^|\\.)${p}\\.it$`).test(host));
}

/** «Immobiliare», o «Immobiliare 2» se lo stesso portale ha più copie (prima: «Immobiliare, Immobiliare»). */
function alsoInLabel(url: string, i: number, all: string[]): string {
  const portal = portalOf(url);
  if (!portal) return `post ${i + 2}`;
  const same = all.filter((u) => portalOf(u) === portal);
  return same.length > 1 ? `${CHANNEL_LABEL[portal]!} ${same.indexOf(url) + 1}` : CHANNEL_LABEL[portal]!;
}

const STATUS_ACTIONS:{ status: ListingStatus; label: string; on: string }[] = [
  { status: 'favorite', label: 'Preferito', on: 'bg-warn text-white' },
  { status: 'contacted', label: 'Contattato', on: 'bg-accent text-on-accent' },
  { status: 'dismissed', label: 'Scarta', on: 'bg-surface-hi text-muted border border-line' },
];

const eur = (n: number): string => n.toLocaleString('it-IT');

/** «3408547008» → «340 854 7008»; i fissi restano come sono. */
const phoneLabel = (p: string): string => {
  const d = p.replace(/\D/g, '');
  return /^3\d{9}$/.test(d) ? `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}` : p;
};

/** Il telefono scritto dal portale (1.16.0), da copiare. L'AI non lo vede. */
function PhoneLine({ phone }: { phone: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(phone.replace(/\s+/g, '')).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }).catch(() => {});
  };
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm tabular-nums text-ink-soft">
      <a href={`tel:${phone.replace(/\s+/g, '')}`} className="underline-offset-2 hover:underline">Tel. {phoneLabel(phone)}</a>
      <button type="button" onClick={copy} className="text-xs text-accent underline-offset-2 hover:underline" aria-live="polite">
        {copied ? 'Copiato' : 'Copia'}
      </button>
    </p>
  );
}

/** Affitti (1.16.0): €/m² contro la zona e prezzo ribassato, come già per la vendita. */
function RentBadges({ rec }: { rec: StoredListing }) {
  const price = rec.listing.price;
  const drop = rec.firstPrice != null && price != null && price < rec.firstPrice ? rec.firstPrice - price : 0;
  const p = rec.perM2;
  if (!p && !drop) return null;
  const num = (n: number) => n.toLocaleString('it-IT', { maximumFractionDigits: 1 });
  return (
    <div className="flex flex-wrap gap-1.5 text-sm tabular-nums">
      {p && (
        <span title={`Mediana di ${p.confronti} affitti vicini nell'archivio: ${num(p.zona)} €/m² (prezzi chiesti)`}>
          <Badge tone={p.diffPct <= -5 ? 'ok' : p.diffPct >= 10 ? 'warn' : 'neutral'}>
            {num(p.own)} €/m² · {p.diffPct > 0 ? '+' : ''}{p.diffPct}% sulla zona
          </Badge>
        </span>
      )}
      {drop > 0 && <Badge tone="ok">ribassata di {eur(drop)} € (era {eur(rec.firstPrice!)} €)</Badge>}
    </div>
  );
}

/** I conti di chi compra: rata e contanti in vista, il dettaglio a richiesta. Tutto stimato. */
function PurchaseBox({ rec }: { rec: StoredListing }) {
  const p = rec.purchase!;
  const c = p.costi;
  const price = rec.listing.price;
  const drop = rec.firstPrice != null && price != null && price < rec.firstPrice ? rec.firstPrice - price : 0;
  const flags = rec.fields?.vendita_flags ?? [];
  return (
    <div className="flex flex-col gap-1 text-sm tabular-nums text-ink-soft">
      <p>
        Rata ≈ {eur(p.rata)} €/mese{p.condominio != null ? ` + ${p.condominio} € condominio` : ''} · contanti ≈ {eur(p.contanti)} €
      </p>
      <div className="flex flex-wrap gap-1.5">
        {p.perM2 && (
          <Badge tone={p.perM2.diffPct <= -5 ? 'ok' : p.perM2.diffPct >= 10 ? 'warn' : 'neutral'}>
            {eur(p.perM2.own)} €/m² · {p.perM2.diffPct > 0 ? '+' : ''}{p.perM2.diffPct}% sulla zona
          </Badge>
        )}
        {drop > 0 && <Badge tone="ok">ribassata di {eur(drop)} €</Badge>}
        {flags.map((f) => <Badge key={f} tone="warn">{f}</Badge>)}
      </div>
      <details className="text-xs text-muted">
        <summary className="cursor-pointer">Costi d'acquisto stimati ≈ {eur(c.totale)} €</summary>
        <ul className="mt-1 flex flex-col gap-0.5">
          <li>Imposte: {c.imposte != null ? `${eur(c.imposte)} €` : 'da calcolare'}</li>
          {c.impostaMutuo > 0 && <li>Imposta sul mutuo: {eur(c.impostaMutuo)} €</li>}
          <li>Notaio (stima): {eur(c.notaio)} €</li>
          {c.agenzia > 0 && <li>Agenzia (3% + IVA, trattabile): {eur(c.agenzia)} €</li>}
          <li>Mutuo: {eur(p.prestito)} €</li>
          {p.perM2 && <li>Zona: mediana {eur(p.perM2.zona)} €/m² su {p.perM2.confronti} case in vendita vicine (prezzi chiesti, non di vendita)</li>}
          {p.affittoZona && <li>Una casa così in affitto qui: ≈ {eur(p.affittoZona.mensile)} €/mese ({p.affittoZona.confronti} affitti vicini)</li>}
          {c.note.map((n) => <li key={n}>⚠ {n}</li>)}
          <li>Da chiedere sempre: spese straordinarie già deliberate, conformità urbanistica e catastale, APE.</li>
        </ul>
      </details>
    </div>
  );
}

function meta(rec: StoredListing): string {
  const l = rec.listing;
  const f = rec.fields;
  const price = l.price ?? f?.prezzo ?? null;
  const sqm = l.sizeSqm ?? f?.m2 ?? null;
  const rooms = f?.locali ?? l.rooms ?? null;
  const parts: string[] = [];
  if (price != null) parts.push(l.contratto === 'vendita' ? `€${eur(price)}` : `€${price}/mese`);
  if (sqm != null) parts.push(`${sqm} m²`);
  if (rooms != null) parts.push(rooms === 1 ? 'monolocale' : rooms === 2 ? 'bilocale' : `${rooms} locali`);
  const zone = l.zone ?? f?.zona;
  if (zone) parts.push(zone);
  if (l.postedAt) {
    const d = new Date(l.postedAt);
    if (!Number.isNaN(d.getTime())) parts.push(`pubblicato il ${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  return parts.join(' · ');
}

const km = (n: number): string => `${n.toLocaleString('it-IT', { maximumFractionDigits: 1 })} km`;

/** Il messaggio da mandare a chi affitta, scritto dal profilo e senza AI: lo copi e lo mandi tu. */
export function askMessage(rec: StoredListing, tenant?: Tenant | null): string {
  const chi = tenant?.occupazione === 'lavoratore'
    ? 'Lavoro a tempo pieno (non sono uno studente)'
    : tenant?.occupazione === 'studente'
      ? 'Sono uno studente'
      : 'Cerco casa per me';
  const motivo = rec.askOwner?.reason ? ` Ho letto «${rec.askOwner.reason}»:` : '';
  return [
    `Buongiorno, le scrivo per l'annuncio «${rec.listing.title.slice(0, 90)}».`,
    `${chi} e la casa fa al caso mio.${motivo ? `${motivo} sarebbe` : ' Sarebbe'} disponibile ad affittarla anche a me?`,
    'Posso mandarle referenze e documenti. Grazie!',
    rec.listing.url,
  ].join('\n');
}

function AskOwner({ rec, tenant }: { rec: StoredListing; tenant?: Tenant | null }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="rounded-[var(--radius-btn)] border border-warn/40 bg-warn/10 px-3 py-2 text-sm">
      <p className="text-ink">
        <b>Da chiedere:</b> {rec.askOwner?.reason}. La casa merita: chiedi se affittano anche a te.
      </p>
      <button
        type="button"
        className="mt-1 text-xs font-medium text-accent underline-offset-2 hover:underline"
        onClick={() => {
          void navigator.clipboard.writeText(askMessage(rec, tenant)).then(() => setCopied(true)).catch(() => setCopied(false));
        }}
      >
        {copied ? 'Messaggio copiato' : 'Copia il messaggio'}
      </button>
    </div>
  );
}

/**
 * La ricerca da aprire per trovare la stessa casa pubblicata dal proprietario: via, tipo, prezzo.
 * È un link: la apre l'utente dal suo browser, l'app non manda niente a nessuno.
 */
export function searchElsewhereUrl(rec: StoredListing): string {
  const f = rec.fields;
  const via = f?.indirizzo?.trim() || rec.listing.title;
  const parts = [via, f?.tipologia, 'affitto', f?.citta ?? rec.city ?? '', rec.listing.price ?? f?.prezzo ? `${rec.listing.price ?? f?.prezzo} euro` : '']
    .filter(Boolean)
    .join(' ');
  return `https://www.google.com/search?q=${encodeURIComponent(parts)}`;
}

/** Servizio a pagamento: l'avviso, le copie della stessa casa trovate in archivio e la ricerca altrove. */
function PaidService({ rec }: { rec: StoredListing }) {
  const name = rec.listing.advertiser?.name;
  return (
    <div className="rounded-[var(--radius-btn)] border border-danger/40 bg-danger/10 px-3 py-2 text-sm">
      <p className="text-ink">
        <b>Servizio a pagamento{name ? ` (${name})` : ''}:</b> chiede una quota per darti i contatti. Non pagare
        niente prima di aver visto la casa.
      </p>
      {rec.sameHouse && rec.sameHouse.length > 0 && (
        <p className="mt-1 text-ink-soft">
          Forse la stessa casa:{' '}
          {rec.sameHouse.map((u, i) => (
            <a key={u} href={safeHref(u)} target="_blank" rel="noreferrer" className="font-medium text-accent underline">
              {i === 0 ? '' : ', '}annuncio {i + 1}
            </a>
          ))}
        </p>
      )}
      <a
        href={searchElsewhereUrl(rec)}
        target="_blank"
        rel="noreferrer"
        className="mt-1 inline-block text-xs font-medium text-accent underline-offset-2 hover:underline"
      >
        Cerca questa casa altrove
      </a>
    </div>
  );
}

/** «≈ 670 € al mese tutto compreso (530 + 70 spese + ~70 utenze)». */
export function costLine(c: MonthlyCost): string {
  const spese = c.spese == null ? 'spese da chiedere' : c.spese === 0 ? 'spese incluse' : `${c.spese} spese`;
  const utenze = c.utenze === 0 ? 'utenze comprese' : `~${c.utenze} utenze`;
  return `≈ ${c.totale} € al mese tutto compreso (${c.affitto} + ${spese} + ${utenze})`;
}

/**
 * Il tragitto coi mezzi su Google Maps, dalla casa al riferimento: un link che apri tu, gratis e
 * senza chiave (chiesto da Diego il 06/12 per controllare i minuti di Transitous). Solo con
 * posizione precisa: da una posizione di zona il tragitto sarebbe inventato.
 */
export function mapsTransitUrl(from: { lat: number; lng: number }, to: { lat: number; lng: number }): string {
  return `https://www.google.com/maps/dir/?api=1&origin=${from.lat},${from.lng}&destination=${to.lat},${to.lng}&travelmode=transit`;
}

/** I tuoi appunti: solo per te, l'AI non li legge. Si salvano col pulsante, non a ogni lettera. */
function NoteBox({ rec, onNote, disabled }: { rec: StoredListing; onNote: (key: string, text: string) => Promise<string | null>; disabled: boolean }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(rec.note?.text ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setSaving(true);
    setError(null);
    const why = await onNote(rec.key, text);
    setSaving(false);
    if (why) setError(why);
    else setEditing(false);
  };
  if (!editing) {
    return rec.note ? (
      <div className="rounded-[var(--radius-btn)] border border-accent/30 bg-accent/5 px-3 py-2 text-sm">
        <div className="flex items-baseline justify-between gap-2">
          <Kicker tone="accent">i tuoi appunti</Kicker>
          <button type="button" disabled={disabled} title={disabled ? 'Attendi la fine della scansione.' : undefined}
            onClick={() => { setText(rec.note?.text ?? ''); setEditing(true); }}
            className="text-xs text-accent underline-offset-2 hover:underline disabled:opacity-50">Modifica</button>
        </div>
        <p className="mt-1 whitespace-pre-wrap text-ink">{rec.note.text}</p>
      </div>
    ) : (
      <button type="button" disabled={disabled} title={disabled ? 'Attendi la fine della scansione.' : undefined}
        onClick={() => { setText(''); setEditing(true); }}
        className="self-start text-xs text-muted underline-offset-2 hover:text-accent hover:underline disabled:opacity-50">
        + Aggiungi appunti
      </button>
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      <label className="text-xs font-medium text-ink-soft" htmlFor={`note-${rec.key}`}>I tuoi appunti (solo per te)</label>
      <textarea id={`note-${rec.key}`} value={text} maxLength={2000} rows={4} autoFocus
        onChange={(e) => setText(e.target.value)}
        placeholder="Com'è la casa, cosa ti ha detto il proprietario, quando la vedi…"
        className="w-full rounded-[var(--radius-btn)] border border-line bg-surface-hi px-2.5 py-1.5 text-sm text-ink placeholder:text-faint" />
      {error && <p className="text-xs text-danger">{error}</p>}
      <div className="flex gap-2">
        <button type="button" onClick={save} disabled={saving || disabled}
          className="rounded-[var(--radius-btn)] bg-accent px-2.5 py-1 text-xs text-on-accent disabled:opacity-50">{saving ? 'Salvo…' : 'Salva'}</button>
        <button type="button" onClick={() => { setEditing(false); setError(null); }}
          className="rounded-[var(--radius-btn)] px-2.5 py-1 text-xs text-muted hover:text-ink">Annulla</button>
      </div>
    </div>
  );
}

export function ListingCard({
  rec,
  onStatus,
  onNote,
  statusDisabled = false,
  refLabel,
  refPoint,
  tenant,
  onOpened,
}: {
  rec: StoredListing;
  onStatus: (key: string, status: ListingStatus, reason?: string) => void;
  /** Il riferimento della città, per aprire il tragitto coi mezzi su Google Maps. */
  refPoint?: { lat: number; lng: number };
  /** Senza: niente appunti (schede in sola lettura). */
  onNote?: (key: string, text: string) => Promise<string | null>;
  statusDisabled?: boolean;
  /** Nome del punto di riferimento della città ("lavoro"), per dire da dove si misura. */
  refLabel?: string;
  tenant?: Tenant | null;
  /** Hai aperto l'annuncio sul portale (`true`), o lo rimetti fra le nuove (`false`). */
  onOpened?: (key: string, opened: boolean) => void;
}) {
  const l = rec.listing;
  const dimmed = rec.status === 'dismissed';
  // Clic, clic centrale o «apri in nuova scheda»: tutti contano come aperta.
  const opened = onOpened ? { onClick: () => onOpened(rec.key, true), onAuxClick: () => onOpened(rec.key, true) } : {};
  const [asking, setAsking] = useState(false);

  return (
    <Card
      interactive={!dimmed}
      className={cx('flex flex-col overflow-hidden', dimmed && 'opacity-55')}
    >
      <div className="relative h-40 bg-surface-3">
        <Thumb rec={rec} />
        <span className="absolute left-2 top-2 flex gap-1.5">
          {CHANNEL_COLOR[rec.channel] ? (
            <span
              className="rounded-full px-2 py-0.5 text-[0.6rem] font-semibold uppercase leading-tight tracking-[0.08em] shadow"
              style={{ fontFamily: 'var(--font-mono)', background: CHANNEL_COLOR[rec.channel]!.bg, color: CHANNEL_COLOR[rec.channel]!.fg }}
            >
              {CHANNEL_LABEL[rec.channel] ?? rec.channel}
            </span>
          ) : (
            <Badge mono tone="neutral" className="bg-surface-hi/90 backdrop-blur">
              {CHANNEL_LABEL[rec.channel] ?? rec.channel}
            </Badge>
          )}
          {rec.fresh && (
            <span
              title="Non l'hai ancora aperta sul portale"
              className="rounded-full bg-accent px-2 py-0.5 text-[0.62rem] font-semibold uppercase tracking-[0.08em] text-on-accent shadow"
              style={{ fontFamily: 'var(--font-mono)' }}
            >
              nuova
            </span>
          )}
        </span>
        {rec.addedByUser && (
          <span className="absolute bottom-2 left-2">
            <Badge mono tone="accent" className="bg-surface-hi/90 backdrop-blur">aggiunto da te</Badge>
          </span>
        )}
        {rec.status !== 'new' && rec.status !== 'dismissed' && (
          <span className="absolute right-2 top-2">
            <Badge mono tone={rec.status === 'favorite' ? 'warn' : 'accent'} className="bg-surface-hi/90 backdrop-blur">
              {rec.status === 'favorite' ? 'preferito' : 'contattato'}
            </Badge>
          </span>
        )}
      </div>

      <div className="flex flex-1 flex-col gap-2 p-4">
        <div className="flex items-start gap-2">
          <a
            href={safeHref(l.url)}
            target="_blank"
            rel="noreferrer"
            {...opened}
            className="line-clamp-2 flex-1 text-base leading-snug text-ink hover:text-accent hover:underline"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            {l.title}
          </a>
          <ScoreBadge ai={rec.ai} />
        </div>

        <p className="text-sm tabular-nums text-muted">{meta(rec)}</p>
        {rec.purchase && <PurchaseBox rec={rec} />}
        {!rec.purchase && <RentBadges rec={rec} />}
        {rec.listing.phone && <PhoneLine phone={rec.listing.phone} />}
        {rec.cost && (
          <p className="text-sm tabular-nums text-ink-soft">
            {costLine(rec.cost)}
            {rec.cost.sopra > 0 && (
              <Badge tone="warn" className="ml-1.5">+{rec.cost.sopra} € sopra budget</Badge>
            )}
          </p>
        )}
        {rec.walkMin != null && !rec.walkEstimated ? (
          <p className="text-sm text-ink-soft">
            {rec.walkMin} min a piedi {refLabel ? `da ${refLabel.toLowerCase()}` : 'dal riferimento'}
            {rec.distanceKm != null && <span className="text-faint"> · {km(rec.distanceKm)} in linea d'aria</span>}
          </p>
        ) : rec.distanceKm != null ? (
          <p className="text-sm text-ink-soft">
            {rec.walkMin != null ? `~${rec.walkMin} min a piedi` : km(rec.distanceKm)} {refLabel ? `da ${refLabel.toLowerCase()}` : 'dal riferimento'}
            <span className="text-faint">
              {' '}· stima da {km(rec.distanceKm)} in linea d'aria{rec.geo?.precision === 'zone' ? ', posizione approssimata' : ''}
            </span>
          </p>
        ) : refLabel ? (
          <p className="text-xs text-faint">
            {rec.fields?.indirizzo
              ? `Posizione da verificare: «${rec.fields.indirizzo}» non si trova sulla mappa.`
              : "Posizione da verificare: l'annuncio non dice la via."}
          </p>
        ) : null}

        {rec.transit && (
          <p className="text-sm text-ink-soft">
            {rec.transit.min} min coi mezzi: {rec.transit.lines.join(' + ')}
            {rec.transit.preferita && <> <Badge tone="ok">linea preferita</Badge></>}
            <span className="text-faint">
              {' '}· {rec.transit.transfers === 0 ? 'nessun cambio' : rec.transit.transfers === 1 ? '1 cambio' : `${rec.transit.transfers} cambi`}
            </span>
          </p>
        )}
        {refPoint && rec.geo && rec.geo.precision !== 'zone' && (
          <a
            href={mapsTransitUrl(rec.geo, refPoint)}
            target="_blank"
            rel="noreferrer"
            className="self-start text-xs text-accent underline-offset-2 hover:underline"
          >
            Apri il tragitto in Google Maps
          </a>
        )}
        {rec.outsideKm != null && rec.status !== 'dismissed' && (
          <p className="text-xs text-ink-soft">
            <Badge tone="warn">fuori area</Badge> a {km(rec.outsideKm)} dal disegno,{' '}
            {rec.ai?.penalty
              ? <>di poco: voto {rec.ai.rawScore} −{rec.ai.penalty.points} = {rec.ai.score}. Decidi tu se scartarla.</>
              : <>ma vicina {rec.transit?.preferita ? 'con una linea preferita' : 'a piedi o coi mezzi'}.</>}
          </p>
        )}
        {rec.daChiedere?.length ? (
          <p className="text-xs text-ink-soft">
            <Badge tone="warn">da chiedere</Badge> {rec.daChiedere.join(', ')}: l'annuncio non lo dice.
          </p>
        ) : null}
        {rec.warning && (
          <p className="text-sm text-muted">
            <b className="font-medium text-ink-soft">Attenzione:</b> {rec.warning}.
          </p>
        )}
        {rec.auto && (
          <p className="text-sm text-muted">
            <b className="font-medium text-ink-soft">Scartato in automatico:</b> {rec.auto.reason}.
          </p>
        )}
        {rec.status === 'dismissed' && rec.manualReason && (
          <p className="text-sm text-muted">
            <b className="font-medium text-ink-soft">Scartata da te:</b> {rec.manualReason}
          </p>
        )}
        {rec.askOwner && rec.status !== 'dismissed' && <AskOwner rec={rec} tenant={tenant} />}
        {rec.fields?.contatto === 'servizio' && <PaidService rec={rec} />}

        {rec.goneAt && (
          <p className="rounded-[var(--radius-btn)] border border-danger/40 bg-danger/10 px-3 py-1.5 text-sm text-ink">
            <b>Non più online:</b> il portale dice che l'annuncio è stato tolto.
          </p>
        )}
        {rec.fields && <FieldChips f={rec.fields} by={l.advertiser?.name} confirmed={l.advertiser != null} />}

        {rec.ai && (
          <>
            <p className="text-sm italic text-ink-soft">“{rec.ai.verdict}”</p>
            {(rec.ai.pros.length > 0 || rec.ai.cons.length > 0) && (
              <div className="flex flex-wrap gap-1">
                {rec.ai.pros.slice(0, 3).map((p, i) => (
                  <Badge key={`p${i}`} tone="ok">
                    + {p}
                  </Badge>
                ))}
                {rec.ai.cons.slice(0, 3).map((c, i) => (
                  <Badge key={`c${i}`} tone="danger">
                    − {c}
                  </Badge>
                ))}
              </div>
            )}
          </>
        )}

        {rec.alsoIn && rec.alsoIn.length > 0 && (
          <p className="text-xs text-faint">
            Pubblicato anche:{' '}
            {rec.alsoIn.map((u, i) => (
              <a key={u} href={safeHref(u)} target="_blank" rel="noreferrer" {...opened} className="underline hover:text-accent">
                {i === 0 ? '' : ', '}{alsoInLabel(u, i, rec.alsoIn!)}
              </a>
            ))}
          </p>
        )}

        {rec.gallery?.summary ? (
          <p className="text-xs text-faint">
            <Kicker>{galleryLabel(rec.gallery)}</Kicker> {rec.gallery.summary}
            {rec.gallery.scoreBefore != null && rec.ai && rec.gallery.scoreBefore !== rec.ai.score && (
              <span className="text-muted"> · voto {rec.gallery.scoreBefore} → {rec.ai.score} dopo queste foto</span>
            )}
          </p>
        ) : rec.visionSummary && (
          <p className="text-xs text-faint">
            <Kicker>foto</Kicker> {rec.visionSummary}
          </p>
        )}

        {onNote && <NoteBox rec={rec} onNote={onNote} disabled={statusDisabled} />}

        {asking && (
          <DismissReason
            onCancel={() => setAsking(false)}
            onDismiss={(reason) => {
              setAsking(false);
              onStatus(rec.key, 'dismissed', reason);
            }}
          />
        )}

        <div className="mt-auto flex flex-wrap gap-1.5 pt-2">
          {STATUS_ACTIONS.map((a) => {
            const active = rec.status === a.status;
            return (
              <button
                key={a.status}
                aria-pressed={active}
                disabled={statusDisabled}
                title={statusDisabled ? 'Attendi la fine della scansione per cambiare lo stato.' : undefined}
                onClick={() => (a.status === 'dismissed' && !active ? setAsking((v) => !v) : onStatus(rec.key, active ? 'new' : a.status))}
                className={cx(
                  'rounded-[var(--radius-btn)] px-2.5 py-1 font-mono text-[0.62rem] uppercase tracking-[0.08em] transition-colors duration-150 disabled:cursor-wait disabled:opacity-50',
                  active ? a.on : 'bg-surface-3 text-muted hover:bg-surface-hi hover:text-ink',
                )}
                style={{ fontFamily: 'var(--font-mono)' }}
              >
                {a.label}
              </button>
            );
          })}
          {onOpened && !rec.fresh && rec.status !== 'dismissed' && (
            <button type="button" onClick={() => onOpened(rec.key, false)} className="ml-auto self-center text-xs text-faint underline-offset-2 hover:text-accent hover:underline">
              rimetti come nuova
            </button>
          )}
        </div>
      </div>
    </Card>
  );
}
