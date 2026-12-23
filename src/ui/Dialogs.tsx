import { useState } from 'preact/hooks';
import { EXPORT_FORMATS, type ExportFormat } from '../audio/formats';
import { parseRelays } from '../p2p/mqtt';
import { parseIceServers } from '../p2p/webrtc';
import { studio } from '../state/studio';
import { useSelect } from '../state/store';
import { question } from './confirm';
import { Dialog, useStudio } from './controls';

export function ExportDialog({ onClose }: { onClose: () => void }) {
  const loop = useStudio((s) => (s.preview?.workspace.project ?? s.ws.project).loop);
  const name = useStudio((s) => (s.preview?.workspace.project ?? s.ws.project).name);
  const [format, setFormat] = useState<ExportFormat>('mp3'), [normalize, setNormalize] = useState(true), [loopOnly, setLoopOnly] = useState(false), [stems, setStems] = useState(false);
  return (
    <Dialog title={`Exporter « ${name} »`} onClose={onClose}>
      <form class="stack" onSubmit={(e) => { e.preventDefault(); onClose(); void studio.exportMix({ format, normalizeDb: normalize ? -1 : null, loopOnly, stems }); }}>
        <label class="stack">Format<select value={format} onChange={(e) => setFormat(e.currentTarget.value as ExportFormat)}>
          {EXPORT_FORMATS.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select></label>
        <p class="meta">{EXPORT_FORMATS.find((f) => f.id === format)!.hint}</p>
        <label class="check"><input type="checkbox" checked={stems} onChange={(e) => setStems(e.currentTarget.checked)} />Une piste par fichier, sans traitement master</label>
        <label class="check"><input type="checkbox" checked={normalize} disabled={stems} onChange={(e) => setNormalize(e.currentTarget.checked)} />Normaliser la crête à -1 dBFS</label>
        <label class="check"><input type="checkbox" checked={loopOnly} disabled={loop.end <= loop.start} onChange={(e) => setLoopOnly(e.currentTarget.checked)} />Seulement la zone de boucle</label>
        <button type="submit" class="primary">Exporter l'audio</button>
      </form>
      <div class="stack">
        <h3>Projet FreeBand</h3>
        <p class="meta">Toutes les pistes et tous les réglages en un fichier, à rouvrir avec « Importer ».</p>
        <button type="button" onClick={() => { onClose(); void studio.exportArchive(); }}>Exporter le projet</button>
      </div>
    </Dialog>
  );
}

export function ConfirmDialog() {
  const open = useSelect(question, (s) => s.open);
  if (!open) return null;
  const close = () => question.set({ open: null });
  return (
    <Dialog title={open.title} onClose={close}>
      <p>{open.text}</p>
      <div class="row dialog-actions">
        <button type="button" autofocus onClick={close}>Garder</button>
        <button type="button" class="destroy" onClick={() => { close(); open.run(); }}>{open.action}</button>
      </div>
    </Dialog>
  );
}

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const settings = useStudio((s) => s.settings);
  const [ice, setIce] = useState(settings.iceJson), [error, setError] = useState('');
  const [relays, setRelays] = useState(settings.relays), [relayError, setRelayError] = useState('');
  const latency = Math.round(studio.engine.monitoringLatency() * 1000);
  return (
    <Dialog title="Réglages" onClose={onClose}>
      <div class="stack">
        <h3>Enregistrement</h3>
        <label class="stack">Décompte<select value={String(settings.countIn)} onChange={(e) => studio.setSettings({ countIn: Number(e.currentTarget.value) })}><option value="0">Aucun</option><option value="1">1 mesure</option><option value="2">2 mesures</option></select></label>
        <label class="stack">Correction de latence, en millisecondes<input type="number" step="1" min="-500" max="500" value={settings.latencyMs} onChange={(e) => studio.setSettings({ latencyMs: Math.max(-500, Math.min(500, Number(e.currentTarget.value) || 0)) })} /></label>
        <p class="meta">{latency ? `Le navigateur annonce ${latency} ms en sortie. ` : ''}Si vos prises tombent en retard, augmentez cette valeur ; en avance, diminuez-la.</p>
        <h3>GitLab</h3>
        <label class="stack">Taille maximale d'un média dans l'historique Git, en Mo<input type="number" min="0" max="50" step="1" value={settings.inlineLimitMb} onChange={(e) => studio.setSettings({ inlineLimitMb: Math.max(0, Math.min(50, Number(e.currentTarget.value) || 0)) })} /></label>
        <p class="meta">Au-delà, le média part dans le registre de paquets du dépôt et Git ne garde qu'un pointeur.</p>
        <h3>Salon en direct</h3>
        <label class="stack">Relais de rendez-vous (MQTT sur WebSocket), un par ligne<textarea rows={3} spellcheck={false} value={relays} onInput={(e) => {
          const v = e.currentTarget.value;
          setRelays(v);
          try { parseRelays(v); setRelayError(''); studio.setSettings({ relays: v }); } catch (x) { setRelayError(x instanceof Error ? x.message : String(x)); }
        }} /></label>
        {relayError && <p class="error">{relayError}</p>}
        <p class="meta">Ils servent seulement à se trouver. Leurs messages sont chiffrés avec le code du salon ; la musique passe directement entre les navigateurs. Tous les membres doivent partager au moins un relais.</p>
        <label class="stack">Serveurs ICE (STUN et TURN), en JSON<textarea rows={7} spellcheck={false} value={ice} onInput={(e) => {
          const v = e.currentTarget.value;
          setIce(v);
          try { parseIceServers(v); setError(''); studio.setSettings({ iceJson: v }); } catch (x) { setError(x instanceof Error ? x.message : String(x)); }
        }} /></label>
        {error && <p class="error">{error}</p>}
      </div>
    </Dialog>
  );
}
