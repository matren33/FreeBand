import { useRef } from 'preact/hooks';
import * as cmd from '../model/commands';
import { createEffect } from '../model/factory';
import { EFFECT_LABELS, EFFECT_SPECS, INSTRUMENT_LABELS, INSTRUMENT_SPECS, PAN_SPEC, VOLUME_SPEC } from '../model/params';
import { BUILTIN_PRESETS, chainToPresetJson, parsePreset, presetToChain } from '../model/presets';
import type { AudioClip, Clip, Effect, EffectType, Project, Track } from '../model/schema';
import { formatPosition } from '../model/time';
import { parseJson } from '../model/validate';
import { studio } from '../state/studio';
import { askRemoveTrack } from './confirm';
import { Field, formatPan, IconButton, Param, useStudio } from './controls';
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
      <EffectChain owner="master" name="Master" effects={project.master.effects} />
    </>
  );
  const set = (p: Partial<Track>, key = '') => studio.edit((q) => cmd.updateTrack(q, track.id, p), key);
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
        <label class="param"><span>Sortie</span><OutputSelect project={project} track={track} /></label>
      </section>
      {track.instrument && <InstrumentSection track={track} />}
      <EffectChain owner={track.id} name={track.name} effects={track.effects} />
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

function EffectChain({ owner, name, effects }: { owner: string; name: string; effects: Effect[] }) {
  const file = useRef<HTMLInputElement>(null);
  const sorted = cmd.sortedEffects(effects);
  const set = (next: Effect[], key = '') => studio.edit((p) => cmd.setEffects(p, owner, next), key);
  const patch = (fx: Effect, p: Partial<Effect>, key = '') => set(effects.map((e) => (e.id === fx.id ? { ...e, ...p } : e)), key);
  const swap = (i: number, j: number) => {
    const a = sorted[i], b = sorted[j];
    if (a && b) set(effects.map((e) => (e.id === a.id ? { ...e, order: b.order } : e.id === b.id ? { ...e, order: a.order } : e)));
  };
  const load = async (f: File | undefined) => {
    if (!f) return;
    try { set(presetToChain(parsePreset(parseJson(await f.text())))); } catch (e) { studio.notify('error', e instanceof Error ? e.message : String(e)); }
  };
  const save = () => {
    const url = URL.createObjectURL(new Blob([chainToPresetJson(name, effects)], { type: 'application/json' }));
    Object.assign(document.createElement('a'), { href: url, download: `${name}.preset.json` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  return (
    <section>
      <h3>Effets</h3>
      {!sorted.length && <p class="meta">Aucun effet. Ajoutez-en un, ou chargez un preset.</p>}
      {sorted.map((fx, i) => (
        <div class={`effect${fx.enabled ? '' : ' off'}`} key={fx.id}>
          <div class="effect-head">
            <IconButton icon="power" label={fx.enabled ? 'Contourner' : 'Activer'} active={fx.enabled} onClick={() => patch(fx, { enabled: !fx.enabled })} />
            <h4>{EFFECT_LABELS[fx.type]}</h4>
            <IconButton icon="up" label="Avancer dans la chaîne" disabled={i === 0} onClick={() => swap(i, i - 1)} />
            <IconButton icon="down" label="Reculer dans la chaîne" disabled={i === sorted.length - 1} onClick={() => swap(i, i + 1)} />
            <IconButton icon="close" label="Retirer l'effet" onClick={() => set(effects.filter((e) => e.id !== fx.id))} />
          </div>
          {fx.enabled && Object.entries(EFFECT_SPECS[fx.type]).map(([k, spec]) => (
            <Param key={k} spec={spec} value={fx.params[k] ?? spec.default} onChange={(v) => patch(fx, { params: { ...fx.params, [k]: Math.round(v * 1e4) / 1e4 } }, `fx-${fx.id}-${k}`)} />
          ))}
        </div>
      ))}
      <div class="row">
        <select aria-label="Ajouter un effet" value="" onChange={(e) => { const type = e.currentTarget.value as EffectType; e.currentTarget.value = ''; if (type) set([...effects, createEffect(type, cmd.nextOrder(effects))]); }}>
          <option value="">Ajouter un effet</option>
          {Object.entries(EFFECT_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <select aria-label="Charger un preset" value="" onChange={(e) => { const i = e.currentTarget.value; e.currentTarget.value = ''; if (i === 'file') file.current?.click(); else if (i) set(presetToChain(BUILTIN_PRESETS[Number(i)]!)); }}>
          <option value="">Preset</option>
          {BUILTIN_PRESETS.map((p, i) => <option key={p.name} value={String(i)}>{p.name}</option>)}
          <option value="file">Fichier JSON</option>
        </select>
        <button type="button" disabled={!effects.length} onClick={save}>Garder</button>
        <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => { void load(e.currentTarget.files?.[0]); e.currentTarget.value = ''; }} />
      </div>
    </section>
  );
}
