import { useEffect, useRef, useState } from 'preact/hooks';
import type { WavFormat } from '../audio/wav';
import { parseRelays } from '../p2p/mqtt';
import { parseIceServers } from '../p2p/webrtc';
import type { Backup } from '../storage/backups';
import { formatBytes, studio } from '../state/studio';
import { useSelect } from '../state/store';
import { question } from './confirm';
import type { ProjectEntry } from '../storage/projects';
import { Dialog, useStudio } from './controls';

export function ExportDialog({ onClose }: { onClose: () => void }) {
  const loop = useStudio((s) => (s.preview?.workspace.project ?? s.ws.project).loop);
  const [format, setFormat] = useState<WavFormat | 'ogg'>('pcm24'), [normalize, setNormalize] = useState(true), [loopOnly, setLoopOnly] = useState(false), [stems, setStems] = useState(false);
  return (
    <Dialog title="Exporter" onClose={onClose}>
      <form class="stack" onSubmit={(e) => { e.preventDefault(); onClose(); void studio.exportMix({ format, normalizeDb: normalize ? -1 : null, loopOnly, stems }); }}>
        <label class="stack">Format<select value={format} onChange={(e) => setFormat(e.currentTarget.value as WavFormat | 'ogg')}>
          <option value="pcm24">WAV 24 bits</option><option value="pcm16">WAV 16 bits</option><option value="float32">WAV 32 bits flottants</option><option value="ogg">OGG Opus 192 kbit/s</option>
        </select></label>
        <label class="check"><input type="checkbox" checked={stems} onChange={(e) => setStems(e.currentTarget.checked)} />Une piste par fichier, sans traitement master</label>
        <label class="check"><input type="checkbox" checked={normalize} disabled={stems} onChange={(e) => setNormalize(e.currentTarget.checked)} />Normaliser la crête à -1 dBFS</label>
        <label class="check"><input type="checkbox" checked={loopOnly} disabled={loop.end <= loop.start} onChange={(e) => setLoopOnly(e.currentTarget.checked)} />Seulement la zone de boucle</label>
        <button type="submit" class="primary">Exporter l'audio</button>
      </form>
      <div class="stack">
        <h3>Archive du projet</h3>
        <p class="meta">Un fichier zip avec project.json, assets/ et annotations/, identique au dépôt Git.</p>
        <button type="button" onClick={() => { onClose(); void studio.exportArchive(); }}>Exporter l'archive</button>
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

export function ProjectsDialog({ onClose }: { onClose: () => void }) {
  const current = useStudio((s) => s.ws.project.id);
  const [list, setList] = useState<ProjectEntry[]>([]), [confirm, setConfirm] = useState<string | null>(null);
  const audio = useRef<HTMLInputElement>(null), zip = useRef<HTMLInputElement>(null);
  const [copies, setCopies] = useState<Backup[]>([]);
  const refresh = () => Promise.all([studio.listProjects().then(setList), studio.listBackups().then(setCopies)]).catch((e: Error) => studio.notify('error', e.message));
  useEffect(() => { void studio.save().then(refresh); }, []);
  return (
    <Dialog title="Projets sur cet appareil" onClose={onClose}>
      <div class="row">
        <button type="button" onClick={() => { onClose(); void studio.newProject(); }}>Nouveau projet</button>
        <button type="button" onClick={() => audio.current?.click()}>Importer de l'audio</button>
        <button type="button" onClick={() => zip.current?.click()}>Importer une archive</button>
        <input ref={audio} type="file" accept="audio/*" multiple hidden onChange={(e) => { onClose(); void studio.importFiles([...(e.currentTarget.files ?? [])], studio.state.track, studio.engine.position()); }} />
        <input ref={zip} type="file" accept=".zip" hidden onChange={(e) => { const f = e.currentTarget.files?.[0]; onClose(); if (f) void studio.importArchive(f); }} />
      </div>
      <ul class="list compact">{list.map((p) => (
        <li key={p.id}><div class="list-head">
          <span>{p.name}{p.id === current && <span class="meta"> (ouvert)</span>}</span>
          <span class="meta">{new Date(p.updatedAt).toLocaleDateString('fr-FR')}</span>
          {p.id !== current && (confirm === p.id
            ? <><button type="button" class="danger" onClick={() => void studio.removeProject(p.id).then(refresh)}>Effacer définitivement</button><button type="button" onClick={() => setConfirm(null)}>Annuler</button></>
            : <><button type="button" onClick={() => { onClose(); void studio.openLocal(p.id); }}>Ouvrir</button><button type="button" onClick={() => setConfirm(p.id)}>Effacer</button></>)}
        </div></li>
      ))}</ul>
      {copies.length > 0 && <div class="stack copies">
        <h3>Copies de sécurité des salons</h3>
        <p class="meta">Prises quand la connexion coupe et avant de réunir deux versions. Une copie s'ouvre comme un projet à part.</p>
        <ul class="list compact">{copies.map((c) => (
          <li key={c.key}><div class="list-head">
            <span>{c.name}<br /><span class="meta">{c.reason}, {new Date(c.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}, {formatBytes(c.bytes)}</span></span>
            {confirm === c.key
              ? <><button type="button" class="danger" onClick={() => void studio.removeBackup(c.key).then(refresh)}>Effacer définitivement</button><button type="button" onClick={() => setConfirm(null)}>Annuler</button></>
              : <><button type="button" onClick={() => { onClose(); void studio.openBackup(c.key); }}>Ouvrir</button><button type="button" onClick={() => setConfirm(c.key)}>Effacer</button></>}
          </div></li>
        ))}</ul>
      </div>}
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
