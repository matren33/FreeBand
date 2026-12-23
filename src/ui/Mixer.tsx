import { sortedTracks, updateTrack } from '../model/commands';
import { VOLUME_SPEC, PAN_SPEC } from '../model/params';
import { wouldCycle } from '../model/routing';
import type { Project, Track } from '../model/schema';
import { setOutput } from '../model/commands';
import { studio } from '../state/studio';
import { formatPan, formatParam, fromUnit, IconButton, Meter, toUnit, useStudio } from './controls';
import { TrackIcon } from './icons';
import { openMenu, trackMenu } from './menu';
import { tape } from './theme';

/** Course du fader : 0 dB aux trois quarts, plus fine en haut. */
const toFader = (db: number): number => toUnit(db, VOLUME_SPEC) ** 1.8;
const fromFader = (u: number): number => Math.round(fromUnit(u ** (1 / 1.8), VOLUME_SPEC) * 10) / 10;

export function Fader({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return <input class="fader" type="range" min="0" max="1" step="0.001" aria-label={`Volume ${label}`} aria-valuetext={formatParam(value, VOLUME_SPEC)} value={toFader(value)}
    onInput={(e) => onChange(fromFader(Number(e.currentTarget.value)))} onDblClick={() => onChange(0)} />;
}

/** Volume dans l'en-tête d'une piste : le niveau du son s'allume dans la barre elle-même. */
export function VolumeBar({ track: t }: { track: Track }) {
  const text = formatParam(t.volumeDb, VOLUME_SPEC);
  const set = (volumeDb: number) => studio.edit((p) => updateTrack(p, t.id, { volumeDb }), `vol-${t.id}`);
  return (
    <div class="volume" title={`Volume : ${text}. Double-clic : 0 dB`} style={{ '--at': String(toFader(t.volumeDb)) }} onClick={(e) => e.stopPropagation()}>
      <div class="volume-bar"><Meter id={t.id} />
        <input type="range" min="0" max="1" step="0.001" aria-label={`Volume de ${t.name}`} aria-valuetext={text} value={toFader(t.volumeDb)}
          onInput={(e) => set(fromFader(Number(e.currentTarget.value)))} onDblClick={() => set(0)} /></div>
      <output>{text}</output>
    </div>
  );
}

export function OutputSelect({ project, track }: { project: Project; track: Track }) {
  const buses = sortedTracks(project).filter((t) => t.kind === 'bus' && !wouldCycle(project.tracks, track.id, t.id));
  return (
    <select aria-label={`Sortie de ${track.name}`} value={track.output} onChange={(e) => studio.edit((p) => setOutput(p, track.id, e.currentTarget.value))}>
      <option value="master">Master</option>
      {buses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
    </select>
  );
}

export function Mixer() {
  const project = useStudio((s) => s.preview?.workspace.project ?? s.ws.project);
  const selected = useStudio((s) => s.track);
  const { master } = project;
  return (
    <section class="bottom mixer" aria-label="Mixage">
      <header class="bottom-head"><h2>Mixage</h2><IconButton icon="close" label="Fermer le mixage" onClick={() => studio.patch({ bottom: null })} /></header>
      <div class="strips">
        {sortedTracks(project).map((t) => {
          const set = (p: Partial<Track>, key = '') => studio.edit((q) => updateTrack(q, t.id, p), key);
          const automated = t.automation.some((l) => l.id === 'volume' && l.enabled);
          return (
            <div class={`strip${t.id === selected ? ' active' : ''}`} key={t.id} onPointerDown={() => studio.patch({ track: t.id })} onContextMenu={(e) => openMenu(e, trackMenu(t))}>
              <div class="strip-name"><span class="tape" style={{ background: tape(t.color) }} /><TrackIcon track={t} color={tape(t.color)} />{t.name}</div>
              <OutputSelect project={project} track={t} />
              <label class="pan"><input type="range" min="-1" max="1" step="0.01" value={t.pan} aria-label={`Panoramique ${t.name}`} aria-valuetext={formatPan(t.pan)}
                onInput={(e) => set({ pan: Number(e.currentTarget.value) }, `pan-${t.id}`)} onDblClick={() => set({ pan: PAN_SPEC.default })} /><output>{formatPan(t.pan)}</output></label>
              <div class="fader-row"><Meter id={t.id} /><Fader label={t.name} value={t.volumeDb} onChange={(v) => set({ volumeDb: v }, `vol-${t.id}`)} /></div>
              <output class="db">{automated ? 'automation' : formatParam(t.volumeDb, VOLUME_SPEC)}</output>
              <div class="header-buttons">
                <button type="button" class="toggle" aria-pressed={t.mute} aria-label={`Couper ${t.name}`} onClick={() => set({ mute: !t.mute })}>M</button>
                <button type="button" class="toggle" aria-pressed={t.solo} aria-label={`Isoler ${t.name}`} onClick={() => set({ solo: !t.solo })}>S</button>
              </div>
            </div>
          );
        })}
        <div class="strip master">
          <div class="strip-name">Master</div>
          <label class="check"><input type="checkbox" checked={master.limiter.enabled} onChange={(e) => studio.edit((p) => ({ ...p, master: { ...p.master, limiter: { ...p.master.limiter, enabled: e.currentTarget.checked } } }))} />Limiteur</label>
          <label class="pan"><input type="range" min="-12" max="0" step="0.1" value={master.limiter.ceilingDb} aria-label="Plafond du limiteur"
            onInput={(e) => studio.edit((p) => ({ ...p, master: { ...p.master, limiter: { ...p.master.limiter, ceilingDb: Number(e.currentTarget.value) } } }), 'ceiling')} /><output>{formatParam(master.limiter.ceilingDb, VOLUME_SPEC)}</output></label>
          <div class="fader-row"><Meter id="master" /><Fader label="master" value={master.volumeDb} onChange={(v) => studio.edit((p) => ({ ...p, master: { ...p.master, volumeDb: v } }), 'vol-master')} /></div>
          <output class="db">{formatParam(master.volumeDb, VOLUME_SPEC)}</output>
          <button type="button" onClick={() => studio.patch({ track: null, bottom: 'effects' })}>Effets</button>
        </div>
      </div>
    </section>
  );
}
