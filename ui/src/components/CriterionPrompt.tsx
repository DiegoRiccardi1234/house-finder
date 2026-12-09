import { useState } from 'react';
import { api } from '../api';
import type { CriterionSuggestion } from '../types';
import { Alert } from '../ui/Alert';
import { Button } from '../ui/Button';

/**
 * Dopo uno scarto col motivo: «lo aggiungo ai tuoi criteri?». Si salva solo se confermi (Diego, 09/12).
 * Il profilo si rilegge e si risalva com'è adesso: niente da perdere se l'hai cambiato altrove.
 */
export function CriterionPrompt({ suggestion, onDone }: { suggestion: CriterionSuggestion; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function aggiungi(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const { profile } = await api.getProfile();
      if (suggestion.kind === 'requisito') profile.requisiti = { ...profile.requisiti, ...suggestion.patch };
      else if (!profile.musts.includes(suggestion.text)) profile.musts = [...profile.musts, suggestion.text];
      await api.putProfile(profile);
      setSaved(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (saved) {
    return (
      <Alert tone="ok" title="Aggiunto ai tuoi criteri" action={<Button size="sm" variant="ghost" onClick={onDone}>Chiudi</Button>}>
        «{suggestion.label}». Le case in lista si rivotano alla prossima scansione.
      </Alert>
    );
  }
  return (
    <Alert
      tone="info"
      title="Lo aggiungo ai tuoi criteri?"
      action={
        <div className="flex gap-2">
          <Button size="sm" variant="primary" loading={busy} onClick={() => void aggiungi()}>Aggiungi</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={onDone}>No, solo questa</Button>
        </div>
      }
    >
      «{suggestion.label}»: {suggestion.kind === 'requisito'
        ? 'l\'app scarterà da sola le case che lo dichiarano.'
        : 'l\'AI ne terrà conto nel voto di tutte le case.'}
      {error && <span className="block text-danger">{error}</span>}
    </Alert>
  );
}
