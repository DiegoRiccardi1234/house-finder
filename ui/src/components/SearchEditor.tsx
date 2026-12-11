import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import type { Budget, CityZones, Commute, Landmark, LatLng, Mutuo, Profile, Requisiti, SearchKind, SearchRow, Tenant } from '../types';
import { Alert } from '../ui/Alert';
import { Button } from '../ui/Button';
import { Card, CardHeader } from '../ui/Card';
import { Field, Input, Select } from '../ui/Field';
import { ChipList } from './ChipList';
import { CityPicker, useCities } from './CityPicker';
import { SearchAssist } from './SearchAssist';
import { ZoneSuggest } from './ZoneSuggest';

/**
 * «La tua ricerca», in blocchi nell'ordine in cui la racconteresti a voce: chi sei, cosa cerchi,
 * dove, cosa è irrinunciabile, e le sfumature per l'AI.
 *
 * Prima lavoro e distanza vivevano in una casella di testo libero, e la zona era solo un elenco di
 * nomi che l'AI pesava: una casa a 4 km restava in lista con un voto basso. Ora l'area si disegna
 * sulla mappa e scarta davvero; il punto di riferimento mette la distanza su ogni annuncio.
 */

// La mappa porta con sé Leaflet: si scarica solo quando si apre la sezione «Dove».
const AreaEditor = lazy(() => import('./map/AreaEditor'));

const MUST_NOTI = ['Arredato', 'Prezzo entro il tetto', 'Ascensore', 'Balcone', 'Animali ammessi'];

/** I tagli di casa, e cosa vogliono dire in numero di locali. */
const TIPI: { id: SearchKind; label: string; minRooms?: number; maxRooms?: number }[] = [
  { id: 'monolocale', label: 'Monolocale', minRooms: 1, maxRooms: 1 },
  { id: 'bilocale', label: 'Bilocale', minRooms: 2, maxRooms: 2 },
  { id: 'trilocale', label: 'Trilocale', minRooms: 3, maxRooms: 3 },
  { id: 'quattro', label: 'Quattro locali o più', minRooms: 4 },
  { id: 'stanza', label: 'Stanza in casa condivisa', minRooms: 1, maxRooms: 1 },
  { id: 'condivisa', label: 'Casa da condividere', minRooms: 3 },
  { id: 'qualsiasi', label: 'Qualsiasi' },
];

/** Il taglio salvato, o ricavato dai locali per i profili salvati prima che esistesse `tipo`. */
function tipoDi(r: SearchRow): SearchKind {
  if (r.tipo) return r.tipo;
  if (r.minRooms === 1 && r.maxRooms === 1 && /stanza|camera singola/i.test(r.label)) return 'stanza';
  return TIPI.find((x) => x.minRooms === r.minRooms && x.maxRooms === r.maxRooms)?.id ?? 'qualsiasi';
}

/**
 * Un suggerimento è già coperto se un irrinunciabile salvato comincia con le stesse parole:
 * «Arredato (scarta le case non arredate)» copre «Arredato». Prima comparivano tutti e due,
 * uno acceso e uno spento, e non si capiva quale contasse.
 */
const copre = (salvato: string, base: string): boolean => salvato.toLowerCase().startsWith(base.toLowerCase());

function Section({ title, intro, children, action }: { title: string; intro?: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <Card>
      <CardHeader title={title} action={action} />
      <div className="flex flex-col gap-4 p-4">
        {intro && <p className="max-w-[72ch] text-sm text-muted">{intro}</p>}
        {children}
      </div>
    </Card>
  );
}

function TriState({ label, value, onChange, yes, no, disabled }: { label: string; value: boolean | null | undefined; onChange: (v: boolean | null) => void; yes: string; no: string; disabled?: boolean }) {
  return (
    <Field label={label}>
      {(a) => (
        <Select {...a} disabled={disabled} value={value == null ? '' : value ? 'si' : 'no'} onChange={(e) => onChange(e.target.value === '' ? null : e.target.value === 'si')}>
          <option value="">Preferisco non dirlo</option>
          <option value="si">{yes}</option>
          <option value="no">{no}</option>
        </Select>
      )}
    </Field>
  );
}

const DEFAULT_BUDGET: Budget = { totale: 750, utenze: 70, tolleranza: 10 };
const DEFAULT_COMMUTE: Commute = { aPiediMax: 30, mezziMax: 25, cambiMax: 1, arrivo: '09:00' };

/** Linee scritte a mano, separate da virgole: «tram 10, 4N». */
const linee = (s: string): string[] => s.split(',').map((x) => x.trim().replace(/\s+/g, ' ')).filter(Boolean).slice(0, 10);

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="flex items-center gap-2 text-sm font-medium text-ink">
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} className="accent-[var(--accent)]" />
      {label}
    </label>
  );
}

const intero = (v: string, fallback: number): number => (Number.isFinite(Number(v)) && v.trim() !== '' ? Math.round(Number(v)) : fallback);

function BudgetFields({ value, onChange }: { value: Budget | null; onChange: (b: Budget | null) => void }) {
  const b = value;
  const soft = b ? b.totale - b.utenze : 0;
  const hard = b ? Math.round(soft * (1 + b.tolleranza / 100)) : 0;
  return (
    <div className="flex flex-col gap-3 border-b border-hair pb-3">
      <Toggle on={!!b} onChange={(on) => onChange(on ? DEFAULT_BUDGET : null)} label="Budget al mese tutto compreso" />
      {b && (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="Totale al mese (€)">
              {(a) => <Input {...a} type="number" min={50} step={10} value={b.totale} onChange={(e) => onChange({ ...b, totale: intero(e.target.value, b.totale) })} />}
            </Field>
            <Field label="Utenze stimate (€)" hint="Luce, gas, internet, rifiuti: l'annuncio non le dice.">
              {(a) => <Input {...a} type="number" min={0} step={5} value={b.utenze} onChange={(e) => onChange({ ...b, utenze: intero(e.target.value, b.utenze) })} />}
            </Field>
            <Field label="Si può sforare di (%)" hint="Entro questa soglia la casa resta, con l'avviso «sopra budget».">
              {(a) => <Input {...a} type="number" min={0} max={50} step={1} value={b.tolleranza} onChange={(e) => onChange({ ...b, tolleranza: intero(e.target.value, b.tolleranza) })} />}
            </Field>
          </div>
          <p className="text-xs text-muted">
            Affitto + spese fino a {soft} €: nel budget. Fino a {hard} €: visibile con l'avviso. Oltre: scartata.
            Col budget acceso i tetti delle ricerche qui sopra non contano più, e i portali si leggono fino a {hard} €.
          </p>
        </>
      )}
    </div>
  );
}

function CommuteFields({ value, onChange, hasReference }: { value: Commute | null; onChange: (c: Commute | null) => void; hasReference: boolean }) {
  const c = value;
  return (
    <div className="flex flex-col gap-3 border-b border-hair pb-3">
      <Toggle on={!!c} onChange={(on) => onChange(on ? DEFAULT_COMMUTE : null)} label="Fin dove ti sposti per arrivare al riferimento" />
      {c && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Field label="A piedi, al massimo (min)">
              {(a) => <Input {...a} type="number" min={0} max={120} value={c.aPiediMax} onChange={(e) => onChange({ ...c, aPiediMax: intero(e.target.value, c.aPiediMax) })} />}
            </Field>
            <Field label="Coi mezzi, al massimo (min)">
              {(a) => <Input {...a} type="number" min={0} max={120} value={c.mezziMax} onChange={(e) => onChange({ ...c, mezziMax: intero(e.target.value, c.mezziMax) })} />}
            </Field>
            <Field label="Cambi, al massimo">
              {(a) => (
                <Select {...a} value={c.cambiMax} onChange={(e) => onChange({ ...c, cambiMax: Number(e.target.value) })}>
                  <option value={0}>Nessuno</option>
                  <option value={1}>1</option>
                  <option value={2}>2</option>
                </Select>
              )}
            </Field>
            <Field label="Arrivo alle">
              {(a) => <Input {...a} type="time" value={c.arrivo} onChange={(e) => onChange({ ...c, arrivo: e.target.value || c.arrivo })} />}
            </Field>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Linee preferite" hint="Separate da virgole: «tram 10», o solo «10». Un viaggio diretto su queste vale di più.">
              {(a) => <LineeInput {...a} value={c.lineePreferite ?? []} onChange={(l) => onChange({ ...c, lineePreferite: l.length ? l : undefined })} />}
            </Field>
            <div className="flex flex-col justify-end gap-2">
              <Toggle on={!!c.escludiExtraurbani} onChange={(on) => onChange({ ...c, escludiExtraurbani: on || undefined })} label="Ignora le linee extraurbane (passano di rado)" />
              <Toggle
                on={c.fuoriArea === 'piedi-o-preferite'}
                onChange={(on) => onChange({ ...c, fuoriArea: on ? 'piedi-o-preferite' : undefined })}
                label="Fuori dall'area: solo a piedi o con una linea preferita diretta"
              />
            </div>
          </div>
          <p className="text-xs text-muted">
            I mezzi li calcola Transitous con gli orari del trasporto pubblico di un mercoledì qualunque. Si mandano solo le due posizioni.
            {!hasReference && ' Serve un punto di riferimento nella sezione «Dove».'}
          </p>
        </>
      )}
    </div>
  );
}

/** Il campo delle linee: si scrive libero, si pulisce quando lo lasci (le virgole a metà non si perdono). */
function LineeInput({ value, onChange, ...a }: { value: string[]; onChange: (l: string[]) => void; id?: string; 'aria-describedby'?: string }) {
  const [testo, setTesto] = useState(value.join(', '));
  return <Input {...a} value={testo} placeholder="tram 10" onChange={(e) => setTesto(e.target.value)} onBlur={() => { const l = linee(testo); setTesto(l.join(', ')); onChange(l); }} />;
}

function RequisitiFields({ value, onChange, affitto, acquisto }: { value: Requisiti | null; onChange: (r: Requisiti | null) => void; affitto: boolean; acquisto: boolean }) {
  const r = value ?? {};
  const set = (patch: Requisiti) => {
    const next = { ...r, ...patch };
    onChange(Object.values(next).some(Boolean) ? next : null);
  };
  return (
    <div className="flex flex-col gap-2 border-b border-hair pb-3">
      {affitto && <Toggle on={r.arredato === 'obbligatorio'} onChange={(on) => set({ arredato: on ? 'obbligatorio' : null })} label={acquisto ? 'Solo case arredate (affitto)' : 'Solo case arredate'} />}
      <Toggle on={!!r.escludiSeminterrato} onChange={(on) => set({ escludiSeminterrato: on || null })} label="Niente seminterrati" />
      {acquisto && (
        <>
          <Toggle on={!!r.escludiAste} onChange={(on) => set({ escludiAste: on || null })} label="Niente aste" />
          <Toggle on={!!r.escludiNudaProprieta} onChange={(on) => set({ escludiNudaProprieta: on || null })} label="Niente nuda proprietà" />
          <Toggle on={!!r.escludiOccupato} onChange={(on) => set({ escludiOccupato: on || null })} label="Niente case vendute occupate o affittate" />
        </>
      )}
      <p className="text-xs text-muted">
        Si scartano solo le case che scrivono il contrario. Se l'annuncio non lo dice, la casa resta con l'etichetta «da chiedere».
      </p>
    </div>
  );
}

const MUTUO_DEFAULT: Mutuo = { anticipoPct: 20, tasso: 3, anni: 25, primaCasa: true };

/** Il mutuo dei conti sulle schede di chi compra: rata, costi, contanti da avere. Solo stime. */
function MutuoFields({ value, onChange }: { value: Mutuo | null; onChange: (m: Mutuo | null) => void }) {
  const m = value ?? MUTUO_DEFAULT;
  const set = (patch: Partial<Mutuo>) => {
    const next = { ...m, ...patch };
    const same = (Object.keys(MUTUO_DEFAULT) as (keyof Mutuo)[]).every((k) => next[k] === MUTUO_DEFAULT[k]);
    onChange(same ? null : next);
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-3">
        <Field label="Anticipo (%)">
          {(a) => <Input {...a} type="number" min={0} max={100} step={5} value={m.anticipoPct} onChange={(e) => set({ anticipoPct: Number(e.target.value) })} className="w-24" />}
        </Field>
        <Field label="Tasso annuo (%)">
          {(a) => <Input {...a} type="number" min={0} max={20} step={0.1} value={m.tasso} onChange={(e) => set({ tasso: Number(e.target.value) })} className="w-24" />}
        </Field>
        <Field label="Anni">
          {(a) => <Input {...a} type="number" min={1} max={40} step={1} value={m.anni} onChange={(e) => set({ anni: Number(e.target.value) })} className="w-24" />}
        </Field>
      </div>
      <Toggle on={m.primaCasa} onChange={(primaCasa) => set({ primaCasa })} label="Prima casa (imposte ridotte)" />
      <p className="text-xs text-faint">
        Servono ai conti sulla scheda: rata, imposte, notaio, agenzia, contanti da avere. Sono stime: il notaio e la banca ti diranno le cifre vere.
      </p>
    </div>
  );
}

function VotoMinimoField({ value, onChange }: { value: number | null; onChange: (v: number | null) => void }) {
  const v = value ?? 10;
  return (
    <Field label={`Voto minimo per restare in lista: ${v}`} hint="Sotto questo voto la casa va fra gli scartati, con il motivo. Le ritrovi sempre lì.">
      {(a) => <input {...a} type="range" min={10} max={70} step={5} value={v} onChange={(e) => onChange(Number(e.target.value) === 10 ? null : Number(e.target.value))} className="w-full max-w-md accent-[var(--accent)]" />}
    </Field>
  );
}

/** La seconda occhiata alle foto: da che voto, quante foto. 0 foto = spenta. */
function FotoExtraField({ value, onChange }: { value: { soglia: number; max: number } | null; onChange: (v: { soglia: number; max: number } | null) => void }) {
  const v = value ?? { soglia: 60, max: 5 };
  const set = (patch: Partial<typeof v>) => {
    const next = { ...v, ...patch };
    onChange(next.soglia === 60 && next.max === 5 ? null : next);
  };
  return (
    <div className="flex flex-col gap-3">
      <Field label={v.max ? `Più foto e la planimetria dalle case con voto da ${v.soglia} in su` : 'Più foto: spento'} hint="L'AI guarda le altre foto e la planimetria (bagno, cucina, open space) e rifà il voto. Le altre case restano con la sola copertina.">
        {(a) => <input {...a} type="range" min={40} max={90} step={5} value={v.soglia} disabled={!v.max} onChange={(e) => set({ soglia: Number(e.target.value) })} className="w-full max-w-md accent-[var(--accent)]" />}
      </Field>
      <Field label="Quante foto al massimo per casa">
        {(a) => (
          <div className="max-w-xs"><Select {...a} value={v.max} onChange={(e) => set({ max: Number(e.target.value) })}>
            <option value={0}>nessuna (spento)</option>
            <option value={3}>3</option>
            <option value={5}>5</option>
            <option value={8}>8</option>
          </Select></div>
        )}
      </Field>
    </div>
  );
}

function IngressoField({ value, onChange }: { value: string | null; onChange: (d: string | null) => void }) {
  return (
    <div className="flex flex-col gap-3">
      <Toggle on={!!value} onChange={(on) => onChange(on ? `${new Date().getFullYear() + 1}-01-01` : null)} label="Da quando ti serve la casa" />
      {value && (
        <Field label="Data d'ingresso" hint="L'AI premia chi si libera da un mese prima a un mese dopo; «libero subito» diventa un contro. Non scarta niente.">
          {(a) => <Input {...a} type="date" value={value} onChange={(e) => onChange(e.target.value || value)} className="w-48" />}
        </Field>
      )}
    </div>
  );
}

/** Il punto di riferimento: si cerca l'indirizzo, si sceglie fra i risultati. */
function LandmarkPicker({ value, onChange, cityLabel }: { value?: Landmark | null; onChange: (l: Landmark | null) => void; cityLabel: string }) {
  const [label, setLabel] = useState(value?.label ?? 'Lavoro');
  const [q, setQ] = useState(value?.address ?? '');
  const [hits, setHits] = useState<Array<{ lat: number; lng: number; label: string }> | null>(null);
  const [busy, setBusy] = useState(false);

  async function cerca(): Promise<void> {
    if (q.trim().length < 3) return;
    setBusy(true);
    try {
      const testo = q.toLowerCase().includes(cityLabel.toLowerCase()) ? q : `${q}, ${cityLabel}`;
      setHits(await api.geoSearch(testo));
    } catch {
      setHits([]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[10rem_1fr_auto]">
        <Field label="Cos'è">
          {(a) => <Input {...a} value={label} maxLength={40} placeholder="Lavoro" onChange={(e) => { setLabel(e.target.value); if (value) onChange({ ...value, label: e.target.value || 'Riferimento' }); }} />}
        </Field>
        <Field label="Indirizzo">
          {(a) => (
            <Input
              {...a}
              value={q}
              placeholder="Corso Unione Sovietica 216"
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void cerca(); } }}
            />
          )}
        </Field>
        <Button size="sm" loading={busy} onClick={() => void cerca()}>Cerca l'indirizzo</Button>
      </div>
      {hits && hits.length === 0 && <p className="text-xs text-danger">Nessun indirizzo trovato: prova a scriverlo per intero, con il civico.</p>}
      {hits && hits.length > 0 && (
        <ul className="flex flex-col gap-1">
          {hits.map((h) => (
            <li key={`${h.lat},${h.lng}`}>
              <button
                type="button"
                className="text-left text-sm text-ink-soft underline-offset-2 hover:text-accent hover:underline"
                onClick={() => { onChange({ label: label || 'Riferimento', address: q, lat: h.lat, lng: h.lng }); setHits(null); }}
              >
                {h.label}
              </button>
            </li>
          ))}
        </ul>
      )}
      {value && (
        <p className="text-xs text-muted">
          Riferimento: <b className="font-medium text-ink-soft">{value.label}</b>, {value.address}.{' '}
          <button type="button" className="underline hover:text-danger" onClick={() => onChange(null)}>Togli</button>
        </p>
      )}
    </div>
  );
}

/** Il centro della città, per aprire la mappa nel posto giusto prima di aver disegnato. */
function useCityCenter(label: string, enabled: boolean): LatLng | null {
  const [c, setC] = useState<LatLng | null>(null);
  useEffect(() => {
    if (!enabled || !label) return;
    let vivo = true;
    api.geoSearch(`${label}, Italia`).then((h) => { if (vivo && h[0]) setC([h[0].lat, h[0].lng]); }).catch(() => {});
    return () => { vivo = false; };
  }, [label, enabled]);
  return c;
}

function WhereCity({ zona, cityLabel, onZona }: { zona: CityZones; cityLabel: string; onZona: (patch: Partial<CityZones>) => void }) {
  const polygon = zona.area?.polygon ?? [];
  const center = useCityCenter(cityLabel, !zona.riferimento && polygon.length === 0);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h4 className="text-base text-ink">Punto di riferimento</h4>
        <p className="max-w-[72ch] text-sm text-muted">Il posto da cui misurare la distanza: il lavoro, l'università. Compare su ogni annuncio.</p>
        <LandmarkPicker value={zona.riferimento} cityLabel={cityLabel} onChange={(riferimento) => onZona({ riferimento })} />
      </div>
      <div className="flex flex-col gap-1">
        <h4 className="text-base text-ink">Area in cui cercare</h4>
        <p className="max-w-[72ch] text-sm text-muted">
          Clicca sulla mappa per disegnarla, come su Immobiliare. Un annuncio con la via fuori dall'area va fra gli
          scartati (lo ritrovi lì); fuori di poco (entro 500 m) resta, col voto più basso di 10; uno che non dice
          la via resta, con «posizione da verificare». Cambiata l'area, le case già trovate si rimettono in lista o
          si scartano subito, senza rifare la scansione.
        </p>
        <p className="max-w-[72ch] text-sm text-muted">
          Immobiliare, Idealista, Wikicasa e Casa.it cercano solo qui, fino a 1 km fuori: leggono meno pagine. Subito,
          Bakeca e Facebook cercano in tutta la città, perché molti loro annunci non dicono dove sono. Se allarghi
          l'area, le case delle parti nuove arrivano con la scansione dopo.
        </p>
        <Suspense fallback={<p className="text-sm text-muted">Carico la mappa…</p>}>
          <AreaEditor polygon={polygon} riferimento={zona.riferimento} center={center} onChange={(p) => onZona({ area: p.length ? { polygon: p } : null })} />
        </Suspense>
      </div>
      <details className="text-sm">
        <summary className="cursor-pointer text-ink-soft">Quartieri preferiti e da evitare (li pesa l'AI)</summary>
        <div className="mt-3 flex flex-col gap-3">
          <ZoneSuggest city={zona.city} keep={zona.keep} avoid={zona.avoid} onChange={(patch) => onZona(patch)} />
          <div className="grid gap-4 md:grid-cols-2">
            <ChipList label="Preferiti, a mano" tone="ok" values={zona.keep} onChange={(keep) => onZona({ keep })} />
            <ChipList label="Da evitare, a mano" tone="danger" values={zona.avoid} onChange={(avoid) => onZona({ avoid })} />
          </div>
        </div>
      </details>
    </div>
  );
}

export function SearchEditor({ onSaved }: { onSaved?: () => void }) {
  const [p, setP] = useState<Profile | null>(null);
  const [salvato, setSalvato] = useState('');
  const [generato, setGenerato] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tono: 'ok' | 'danger'; testo: string } | null>(null);
  const [caricamento, setCaricamento] = useState('');
  const [aParole, setAParole] = useState(false);
  const cities = useCities();

  const etichettaCitta = useCallback((slug: string) => cities.find((c) => c.slug === slug)?.label ?? slug, [cities]);

  useEffect(() => {
    api
      .getProfile()
      .then((s) => {
        setP(s.profile);
        setSalvato(JSON.stringify(s.profile));
        setGenerato(s.generated);
        if (s.profile.searches.length === 0) setAParole(true);
      })
      .catch((e: Error) => setCaricamento(e.message));
  }, []);

  const sporco = p != null && JSON.stringify(p) !== salvato;

  // Chiudere la finestra con modifiche non salvate le perderebbe senza dire niente.
  useEffect(() => {
    if (!sporco) return;
    const avvisa = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', avvisa);
    return () => window.removeEventListener('beforeunload', avvisa);
  }, [sporco]);

  const citta = useMemo(() => Array.from(new Set((p?.searches ?? []).map((s) => s.city))).filter(Boolean), [p?.searches]);

  if (caricamento) {
    return (
      <Alert tone="danger" title="Non riesco a leggere la tua ricerca">
        {caricamento}. Controlla che il server sia acceso, poi ricarica la pagina.
      </Alert>
    );
  }
  if (!p) return <p className="text-sm text-muted">Carico…</p>;

  const set = (patch: Partial<Profile>): void => setP({ ...p, ...patch });
  // Nessuna occupazione presunta: «lavoratore» di default scartava i «solo studenti» a uno studente
  // che salvava senza guardare. Finché non si sceglie, il vincolo inquilino resta spento.
  const tenant = p.tenant ?? null;
  const setTenant = (patch: Partial<Tenant>): void => {
    if (tenant) set({ tenant: { ...tenant, ...patch } });
    else if (patch.occupazione) set({ tenant: { occupazione: patch.occupazione, ...patch } });
  };

  /** L'etichetta si ricalcola da città e taglio: era un campo da inventare, non è più chiesta. */
  const etichetta = (city: string, tipo: SearchKind, contratto?: SearchRow['contratto']): string =>
    `${etichettaCitta(city)} · ${TIPI.find((t) => t.id === tipo)?.label.toLowerCase() ?? 'casa'}${contratto === 'vendita' ? ' da comprare' : ''}`;
  const affitto = p.searches.some((r) => r.contratto !== 'vendita');
  const acquisto = p.searches.some((r) => r.contratto === 'vendita');

  const setRiga = (i: number, patch: Partial<SearchRow>): void =>
    set({
      searches: p.searches.map((r, j) => {
        if (j !== i) return r;
        const next = { ...r, ...patch };
        return { ...next, label: etichetta(next.city, tipoDi(next), next.contratto) };
      }),
    });

  const setTipo = (i: number, tipo: SearchKind): void => {
    const t = TIPI.find((x) => x.id === tipo);
    if (!t) return;
    set({
      searches: p.searches.map((row, index) => {
        if (index !== i) return row;
        const { minRooms: _a, maxRooms: _b, ...rest } = row;
        return {
          ...rest,
          tipo,
          label: etichetta(row.city, tipo, row.contratto),
          ...(t.minRooms != null ? { minRooms: t.minRooms } : {}),
          ...(t.maxRooms != null ? { maxRooms: t.maxRooms } : {}),
        };
      }),
    });
  };

  const zonaDi = (city: string): CityZones => p.zones.find((z) => z.city === city) ?? { city, keep: [], avoid: [] };
  const setZona = (city: string, patch: Partial<CityZones>): void => {
    const altre = p.zones.filter((z) => z.city !== city);
    set({ zones: [...altre, { ...zonaDi(city), ...patch }] });
  };

  /** Quello che l'AI ha capito riempie i campi; il resto di ciò che c'era non si butta via. */
  // La risposta dell'AI arriva dopo secondi o minuti: si fonde con il profilo di QUEL momento,
  // non con quello del clic, altrimenti si perde quanto modificato nel frattempo (area, soglia…).
  const daAssistente = (parziale: Partial<Profile>): void => {
    const searches = (parziale.searches ?? []).map((r) => ({ ...r, label: r.label || etichetta(r.city, tipoDi(r)) }));
    setP((prev) => {
      if (!prev) return prev;
      const zonaPrev = (city: string): CityZones => prev.zones.find((z) => z.city === city) ?? { city, keep: [], avoid: [] };
      return {
        ...prev,
        searches: searches.length ? searches : prev.searches,
        zones: parziale.zones?.length ? parziale.zones.map((z) => ({ ...zonaPrev(z.city), ...z })) : prev.zones,
        musts: parziale.musts?.length ? parziale.musts : prev.musts,
        notes: parziale.notes?.trim() ? parziale.notes : prev.notes,
      };
    });
  };

  async function salva(): Promise<void> {
    if (!p) return;
    setBusy(true);
    setMsg(null);
    try {
      const s = await api.putProfile({ ...p, tenant });
      setP(s.profile);
      setSalvato(JSON.stringify(s.profile));
      setGenerato(s.generated);
      setMsg({
        tono: 'ok',
        testo: s.tooLong?.length
          ? `Salvato, ma ${s.tooLong.length} voce/i troppo lunga/e non è/sono stata/e tenuta/e: «${s.tooLong[0]!.slice(0, 60)}…». Accorciala o mettila nelle istruzioni per l'AI.`
          : s.skipped?.length
          ? `Salvato. Non ho tenuto ${s.skipped.length} riga/e incompleta/e.`
          : s.rulesApplied === false
            ? 'Salvato. C\'è una scansione in corso: gli annunci verranno ricontrollati con le regole nuove quando finisce.'
            : 'Salvato. Gli annunci già trovati sono stati ricontrollati con le regole nuove.',
      });
      onSaved?.();
    } catch (e) {
      // L'errore di scrittura NON sostituisce la schermata: le modifiche in corso restano dove sono.
      setMsg({ tono: 'danger', testo: `Non sono riuscito a salvare: ${(e as Error).message}` });
    } finally {
      setBusy(false);
    }
  }

  const nessunaRicerca = p.searches.length === 0;
  const suggerimenti = MUST_NOTI.filter((m) => !p.musts.some((x) => copre(x, m)));

  return (
    <div className="flex flex-col gap-4 pb-20">
      {aParole ? (
        <SearchAssist onFilled={(x) => { daAssistente(x); }} />
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" variant="secondary" onClick={() => setAParole(true)}>Descrivi la ricerca a parole</Button>
          <span className="text-xs text-muted">L'AI compila i campi qui sotto; niente si salva finché non premi Salva.</span>
        </div>
      )}

      {nessunaRicerca && (
        <Alert tone="info" title="Non hai ancora detto cosa cerchi">
          Descrivi la tua ricerca qui sopra, oppure aggiungila a mano qui sotto: città, che tipo di casa e quanto vuoi spendere al massimo.
        </Alert>
      )}

      <Section
        title="Chi cerca casa"
        intro="Serve a riconoscere gli annunci che ti escludono («solo studenti», «solo ragazze», «no animali»). Non esce da questo computer."
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Occupazione" hint={tenant ? undefined : 'Finché non la scegli, i vincoli sull\'inquilino non vengono controllati.'}>
            {(a) => (
              <Select
                {...a}
                value={tenant?.occupazione ?? ''}
                onChange={(e) => (e.target.value ? setTenant({ occupazione: e.target.value as Tenant['occupazione'] }) : set({ tenant: null }))}
              >
                <option value="">Scegli…</option>
                <option value="lavoratore">Lavoro</option>
                <option value="studente">Studio</option>
                <option value="altro">Altro</option>
              </Select>
            )}
          </Field>
          <Field label="Genere">
            {(a) => (
              <Select {...a} disabled={!tenant} value={tenant?.genere ?? ''} onChange={(e) => setTenant({ genere: (e.target.value || null) as Tenant['genere'] })}>
                <option value="">Preferisco non dirlo</option>
                <option value="donna">Donna</option>
                <option value="uomo">Uomo</option>
              </Select>
            )}
          </Field>
          <TriState label="Animali" disabled={!tenant} value={tenant?.animali} yes="Ho animali" no="Niente animali" onChange={(v) => setTenant({ animali: v })} />
          <TriState label="Fumo" disabled={!tenant} value={tenant?.fumatore} yes="Fumo" no="Non fumo" onChange={(v) => setTenant({ fumatore: v })} />
        </div>
        <Field label={`Annunci che ti escludono: tienili come «Da chiedere» se il voto è almeno ${p.askThreshold ?? 70}`} hint="Sotto questo voto vanno fra gli scartati. Sopra, restano con un messaggio pronto per chiedere se affittano anche a te.">
          {(a) => (
            <input {...a} type="range" min={40} max={95} step={5} value={p.askThreshold ?? 70} onChange={(e) => set({ askThreshold: Number(e.target.value) })} className="w-full max-w-md accent-[var(--accent)]" />
          )}
        </Field>
      </Section>

      <Section
        title="Cosa cerchi"
        intro="Città, tipo di casa e tetto di prezzo. I tipi che non scegli vengono scartati in automatico: se cerchi mono e bilocali, i trilocali non li vedi."
        action={
          <Button
            size="sm"
            onClick={() => {
              const city = citta[0] ?? '';
              set({ searches: [...p.searches, { id: '', city, label: city ? etichetta(city, 'bilocale') : '', maxPrice: 700, minRooms: 2, maxRooms: 2, tipo: 'bilocale' }] });
            }}
          >
            Aggiungi un tipo di casa
          </Button>
        }
      >
        {p.searches.map((r, i) => (
          <div key={i} className="grid grid-cols-1 items-end gap-3 border-b border-hair pb-3 last:border-0 last:pb-0 md:grid-cols-[auto_1.2fr_1.2fr_auto_auto]">
            <Field label="Per">
              {(a) => (
                <Select
                  {...a}
                  value={r.contratto ?? 'affitto'}
                  onChange={(e) => {
                    const vendita = e.target.value === 'vendita';
                    // Il tetto cambia unità: €/mese ↔ prezzo della casa. Un numero dell'altra unità non ha senso.
                    const { contratto: _c, ...rest } = r;
                    const next: SearchRow = vendita ? { ...rest, contratto: 'vendita', maxPrice: r.contratto === 'vendita' ? r.maxPrice : 200000 } : { ...rest, maxPrice: r.contratto === 'vendita' ? 700 : r.maxPrice };
                    set({ searches: p.searches.map((x, j) => (j === i ? { ...next, label: etichetta(next.city, tipoDi(next), next.contratto) } : x)) });
                  }}
                >
                  <option value="affitto">Affitto</option>
                  <option value="vendita">Comprare</option>
                </Select>
              )}
            </Field>
            <Field label="Città">
              {(a) => <CityPicker {...a} value={r.city} onChange={(city) => setRiga(i, { city })} />}
            </Field>
            <Field label="Tipo di casa">
              {(a) => (
                <Select {...a} value={tipoDi(r)} onChange={(e) => setTipo(i, e.target.value as SearchKind)}>
                  {TIPI.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                </Select>
              )}
            </Field>
            <Field label={r.contratto === 'vendita' ? 'Prezzo massimo (€)' : 'Al massimo (€/mese)'}>
              {(a) => <Input {...a} type="number" min={1} step={r.contratto === 'vendita' ? 5000 : 10} value={r.maxPrice} onChange={(e) => setRiga(i, { maxPrice: Number(e.target.value) })} className="w-32" />}
            </Field>
            <Button size="sm" variant="ghost" onClick={() => set({ searches: p.searches.filter((_, j) => j !== i) })}>Togli</Button>
          </div>
        ))}
        {nessunaRicerca && <p className="text-sm text-muted">Nessun tipo di casa. Premi «Aggiungi un tipo di casa».</p>}
      </Section>

      {citta.map((c) => (
        <Section key={c} title={citta.length > 1 ? `Dove, a ${etichettaCitta(c)}` : 'Dove'}>
          <WhereCity zona={zonaDi(c)} cityLabel={etichettaCitta(c)} onZona={(patch) => setZona(c, patch)} />
        </Section>
      ))}

      <Section
        title="Budget, spostamenti e ingresso"
        intro="Tutto facoltativo. Il budget conta affitto, spese condominiali e utenze; gli spostamenti tengono anche le case fuori dall'area disegnata se ci arrivi presto a piedi o coi mezzi; la data d'ingresso la usa l'AI per premiare chi si libera al momento giusto (non scarta niente)."
      >
        <BudgetFields value={p.budget ?? null} onChange={(budget) => set({ budget })} />
        <CommuteFields value={p.commute ?? null} onChange={(commute) => set({ commute })} hasReference={p.zones.some((z) => z.riferimento)} />
        <IngressoField value={p.ingresso ?? null} onChange={(ingresso) => set({ ingresso })} />
      </Section>

      <Section title="Requisiti, voto minimo e foto" intro="Regole che l'app applica da sola, senza aspettare l'AI. Tutto il resto (piano, ascensore, balcone) lo giudica l'AI insieme alla casa.">
        <RequisitiFields value={p.requisiti ?? null} onChange={(requisiti) => set({ requisiti })} affitto={affitto || !acquisto} acquisto={acquisto} />
        <VotoMinimoField value={p.votoMinimo ?? null} onChange={(votoMinimo) => set({ votoMinimo })} />
        <FotoExtraField value={p.fotoExtra ?? null} onChange={(fotoExtra) => set({ fotoExtra: fotoExtra ?? undefined })} />
        <div className="flex flex-col gap-1">
          <Toggle on={!!p.cercaPrivati} onChange={(on) => set({ cercaPrivati: on ? true : undefined })} label="Cerca anche fra i soli privati" />
          <p className="text-xs text-faint">Una ricerca in più su Subito, Immobiliare, Idealista, Bakeca e Casa.it con i soli annunci dei privati: trova quelli che fra le agenzie finiscono in fondo. La scansione dura un po' di più.</p>
        </div>
      </Section>

      {acquisto && (
        <Section title="Mutuo" intro="Per i conti sulle case da comprare. Facoltativo: senza, l'app usa 20% di anticipo, 3% di tasso, 25 anni, prima casa.">
          <MutuoFields value={p.mutuo ?? null} onChange={(mutuo) => set({ mutuo: mutuo ?? undefined })} />
        </Section>
      )}

      <Section title="Irrinunciabili" intro="Quello su cui non transigi: l'AI penalizza forte chi non li rispetta.">
        <ul className="flex flex-col gap-2">
          {p.musts.map((m) => (
            <li key={m}>
              <label className="flex items-start gap-2 text-sm text-ink">
                <input type="checkbox" checked onChange={() => set({ musts: p.musts.filter((x) => x !== m) })} className="mt-0.5 accent-[var(--accent)]" />
                {m}
              </label>
            </li>
          ))}
          {suggerimenti.map((m) => (
            <li key={m}>
              <label className="flex items-start gap-2 text-sm text-muted">
                <input type="checkbox" checked={false} onChange={() => set({ musts: [...p.musts, m] })} className="mt-0.5 accent-[var(--accent)]" />
                {m}
              </label>
            </li>
          ))}
        </ul>
        <ChipList label="Aggiungine uno tuo" tone="ok" frasi placeholder="Una frase, poi Invio" values={[]} onChange={(v) => { const nuovi = v.filter((x) => !p.musts.includes(x)); if (nuovi.length) set({ musts: [...p.musts, ...nuovi] }); }} />
      </Section>

      <Card>
        <details className="group">
          <summary className="cursor-pointer px-4 py-3 text-lg text-ink" style={{ fontFamily: 'var(--font-display)' }}>
            Istruzioni per l'AI, in parole tue
          </summary>
          <div className="flex flex-col gap-2 border-t border-hair p-4">
            <p className="max-w-[72ch] text-sm text-muted">
              Le sfumature che nessun campo prevede: «il centro solo se è sotto la metà del budget», «vicino alla metro conta
              parecchio». Scrivilo come lo diresti a una persona.
            </p>
            <textarea
              value={p.notes}
              onChange={(e) => set({ notes: e.target.value })}
              spellCheck={false}
              aria-label="Istruzioni per l'AI"
              className="h-44 w-full rounded-[var(--radius-card)] border border-line bg-surface-hi p-3 text-sm text-ink"
            />
            <details className="text-sm text-muted">
              <summary className="cursor-pointer">Cosa legge davvero l'AI</summary>
              <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-[var(--radius-card)] border border-hair bg-surface-hi p-3 text-xs">{generato}</pre>
            </details>
          </div>
        </details>
      </Card>

      <div className="sticky bottom-2 z-[1100] flex flex-wrap items-center gap-3 rounded-[var(--radius-card)] border border-line bg-surface px-4 py-3 shadow-[0_6px_18px_rgba(20,24,26,0.08)]">
        <Button variant="primary" loading={busy} disabled={!sporco && !nessunaRicerca} onClick={() => void salva()}>
          Salva la ricerca
        </Button>
        {msg ? (
          <span role="status" className={msg.tono === 'ok' ? 'text-sm text-ok' : 'text-sm text-danger'}>{msg.testo}</span>
        ) : (
          <span className="text-sm text-muted">{sporco ? 'Modifiche non salvate.' : 'Tutto salvato. Resta su questo computer.'}</span>
        )}
      </div>
    </div>
  );
}
