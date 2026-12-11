import { useState } from 'react';
import { Button } from '../ui/Button';
import { Field, Input } from '../ui/Field';

/**
 * Un annuncio trovato da te: incolli il link e l'app lo legge come quelli delle scansioni (foto,
 * voto, posizione, minuti). Chiesto da Diego il 06/12. Parte come una scansione: una alla volta,
 * e l'avanzamento si vede in «Cerca».
 */
export function AddListing({
  onAdd,
  busy,
  onGoToRun,
}: {
  onAdd: (url: string) => Promise<string | null>;
  /** Scansione (o aggiunta) in corso: si aspetta la fine. */
  busy: boolean;
  onGoToRun: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState(false);

  if (!open) {
    return (
      <div>
        <Button size="sm" onClick={() => { setOpen(true); setStarted(false); }}>
          + Aggiungi un annuncio
        </Button>
      </div>
    );
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const why = await onAdd(url.trim());
    if (why) setError(why);
    else {
      setStarted(true);
      setUrl('');
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-hair bg-surface-2 p-3">
      <Field
        label="Link dell'annuncio"
        hint="Subito, Immobiliare, Idealista, Bakeca, Wikicasa o Casa.it. Lo leggo come quelli trovati dalle scansioni: foto, voto, posizione e minuti."
        error={error ?? undefined}
      >
        {(a) => (
          <Input
            {...a}
            type="url"
            inputMode="url"
            placeholder="https://www.idealista.it/immobile/…"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            autoFocus
          />
        )}
      </Field>
      {started && (
        <p role="status" className="text-xs text-ink-soft">
          Sto leggendo l'annuncio: compare in lista quando ha il voto (circa un minuto).{' '}
          <button type="button" className="underline" onClick={onGoToRun}>Vedi l'avanzamento</button>
        </p>
      )}
      {busy && !started && <p className="text-xs text-muted">C'è una scansione in corso: aggiungi l'annuncio quando finisce.</p>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" size="sm" disabled={!url.trim() || busy}>
          Aggiungi
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => { setOpen(false); setError(null); }}>
          Chiudi
        </Button>
      </div>
    </form>
  );
}
