import * as cmd from '../model/commands';
import { EFFECT_LABELS, INSTRUMENT_LABELS, INSTRUMENT_SPECS, PAN_SPEC, VOLUME_SPEC } from '../model/params';
import type { AudioClip, Clip, Effect, Project, Track } from '../model/schema';
import { formatPosition } from '../model/time';
import { studio } from '../state/studio';
import { askRemoveTrack } from './confirm';
import { Field, formatPan, IconButton, Param, useStudio } from './controls';
import { EffectArt } from './EffectArt';
import { OutputSelect } from './Mixer';
import { SoundSelect } from './PlayPanel';
import { SWATCHES, TAPE, tape } from './theme';

export function TrackPanel() {
  const project = useStudio((s) => s.preview?.workspace.project ?? s.ws.project);
  const id = useStudio((s) => s.track);
  const clips = useStudio((s) => s.clips);
  const track = id ? cmd.findTrack(project, id) : undefined;
  const found = clips.size === 1 ? cmd.findClip(project, [...clips][0]!) : undefined;
  if (!track) return (
    <>
      <div class="panel-head"><h2>Master</h2></div>
      <EffectChain owner="master" effects={project.master.effects} />
    </>
  );
  const set = (p: Partial<Track>, key = '') => studio.edit((q) => cmd.updateTrack(q, track.id, p), key);
  const by = (project.people ?? []).filter((x) => x.tracks.includes(track.id)).map((x) => x.name);
  return (
    <>
      <div class="panel-head">
        <Field class="title" label="Nom de la piste" value={track.name} maxLength={80} onCommit={(name) => { if (name.trim()) set({ name: name.trim() }); }} />
        <IconButton icon="up" label="Monter la piste" onClick={() => studio.edit((p) => cmd.moveTrack(p, track.id, -1))} />
        <IconButton icon="down" label="Descendre la piste" onClick={() => studio.edit((p) => cmd.moveTrack(p, track.id, 1))} />
        <IconButton icon="trash" label="Supprimer la piste" danger onClick={() => askRemoveTrack(track)} />
      </div>
      {found && <ClipSection project={project} clip={found.clip} trackName={found.track.name} />}
      <section>
        <div class="swatches" role="group" aria-label="Couleur">
          {SWATCHES.map(([i, name]) => <button type="button" key={i} style={{ background: tape(i) }} title={name} aria-label={name} aria-pressed={track.color % TAPE.length === i} onClick={() => set({ color: i })} />)}
        </div>
        <Param spec={VOLUME_SPEC} value={track.volumeDb} onChange={(v) => set({ volumeDb: Math.round(v * 10) / 10 }, `vol-${track.id}`)} />
        <Param spec={PAN_SPEC} value={track.pan} format={formatPan} onChange={(v) => set({ pan: Math.round(v * 100) / 100 }, `pan-${track.id}`)} />
        {by.length > 0 && <div class="param"><span>Travail de</span><b>{by.join(', ')}</b></div>}
        <label class="param"><span>Sortie</span><OutputSelect project={project} track={track} /></label>
      </section>
      {track.instrument && <InstrumentSection track={track} />}
      <EffectChain owner={track.id} effects={track.effects} />
    </>
  );
}

function ClipSection({ project, clip, trackName }: { project: Project; clip: Clip; trackName: string }) {
  const update = (f: (c: Clip) => Clip) => studio.edit((p) => cmd.updateClip(p, clip.id, f), `clip-${clip.id}`);
  const seconds = (key: 'fadeInSec' | 'fadeOutSec', label: string, c: AudioClip) => (
    <label class="param"><span>{label}</span><Field type="number" label={label} min="0" step="0.01" value={String(c[key])} onCommit={(v) => { const n = Number(v); if (n >= 0) update((x) => ({ ...x, [key]: Math.min(n, c.durationSec) } as Clip)); }} /><output>s</output></label>
  );
  return (
    <section>
      <h3>Clip, piste {trackName}</h3>
      {clip.conflict && <div class="callout">
        <p>Deux versions de ce clip existent après une fusion. Écoutez-les, puis choisissez.</p>
        <div class="row">
          <button type="button" onClick={() => studio.edit((p) => cmd.resolveTake(p, clip.conflict!.group, clip.id))}>Garder celle-ci</button>
          <button type="button" onClick={() => studio.edit((p) => cmd.resolveTake(p, clip.conflict!.group, null))}>Garder les deux</button>
        </div>
      </div>}
      <label class="param"><span>Nom</span><Field label="Nom du clip" value={clip.name} maxLength={120} onCommit={(name) => update((c) => ({ ...c, name }))} /></label>
      <div class="param"><span>Début</span><b>{formatPosition(clip.start, project.tempo)}</b></div>
      {clip.kind === 'audio' && <>
        <Param spec={{ label: 'Gain', min: -24, max: 24, default: 0, unit: 'dB' }} value={clip.gainDb} onChange={(v) => update((c) => ({ ...c, gainDb: Math.round(v * 10) / 10 } as Clip))} />
        {seconds('fadeInSec', 'Fondu entrant', clip)}
        {seconds('fadeOutSec', 'Fondu sortant', clip)}
      </>}
      <label class="check"><input type="checkbox" checked={clip.muted} onChange={(e) => { const muted = e.currentTarget.checked; update((c) => ({ ...c, muted })); }} />Clip muet</label>
      <div class="row">
        {clip.kind === 'midi' && <button type="button" onClick={() => studio.openPiano(clip.id)}>Éditer les notes</button>}
        <button type="button" title="Couper à la tête de lecture (S)" onClick={() => studio.splitSelection()}>Couper</button>
        <button type="button" title="Dupliquer (Ctrl+D)" onClick={() => studio.duplicateSelection()}>Dupliquer</button>
        <button type="button" class="danger" onClick={() => studio.deleteSelection()}>Supprimer</button>
      </div>
    </section>
  );
}

function InstrumentSection({ track }: { track: Track }) {
  const instrument = track.instrument!;
  const midi = useStudio((s) => s.midi);
  return (
    <section>
      <h3>Instrument</h3>
      <label class="param"><span>Son</span><SoundSelect track={track} instrument={instrument} /></label>
      <div class="param"><span>Type</span><b>{INSTRUMENT_LABELS[instrument.type]}</b></div>
      {Object.entries(INSTRUMENT_SPECS[instrument.type]).map(([k, spec]) => (
        <Param key={k} spec={spec} value={instrument.params[k] ?? spec.default}
          onChange={(v) => studio.edit((p) => cmd.updateTrack(p, track.id, (t) => ({ ...t, instrument: { ...t.instrument!, params: { ...t.instrument!.params, [k]: Math.round(v * 1e4) / 1e4 } } })), `inst-${track.id}-${k}`)} />
      ))}
      <div class="row">
        <button type="button" onClick={() => { if (studio.state.bottom !== 'play') studio.togglePlayPanel(); }}>Jouer</button>
        {midi === null ? <button type="button" onClick={() => void studio.connectMidi()}>Brancher un clavier MIDI</button> : <span class="meta">{midi.length ? midi.join(', ') : 'Aucun appareil MIDI branché'}</span>}</div>
    </section>
  );
}

function EffectChain({ owner, effects }: { owner: string; effects: Effect[] }) {
  const toggle = (fx: Effect) => studio.edit((p) => cmd.setEffects(p, owner, effects.map((e) => (e.id === fx.id ? { ...e, enabled: !e.enabled } : e))));
  return (
    <section>
      <h3>Effets</h3>
      {cmd.sortedEffects(effects).map((fx) => (
        <div class="fx-line" key={fx.id}><button type="button" class="switch" role="switch" aria-checked={fx.enabled} aria-label={`${EFFECT_LABELS[fx.type]} actif`} onClick={() => toggle(fx)} /><EffectArt type={fx.type} />{EFFECT_LABELS[fx.type]}</div>
      ))}
      <button type="button" onClick={() => studio.patch({ bottom: 'effects', ...(matchMedia('(max-width: 900px)').matches ? { side: null } : {}) })}>{effects.length ? 'Régler les effets' : 'Ajouter des effets'}</button>
    </section>
  );
}
