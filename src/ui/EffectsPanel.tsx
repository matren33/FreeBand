import { useMemo, useRef, useState } from 'preact/hooks';
import { responseOf } from '../audio/effects';
import { sameValue } from '../model/canonical';
import * as cmd from '../model/commands';
import { createEffect } from '../model/factory';
import { EFFECT_GROUPS, EFFECT_LABELS, EFFECT_SPECS, PAN_SPEC, VOLUME_SPEC, type ParamSpec } from '../model/params';
import { BUILTIN_PRESETS, presetOf, presetToChain, type Preset } from '../model/presets';
import type { Effect, EffectType, Track } from '../model/schema';
import { studio } from '../state/studio';
import { Dialog, formatPan, formatParam, fromUnit, IconButton, Meter, toUnit, useStudio } from './controls';
import { EffectArt } from './EffectArt';
import { Icon } from './icons';
import { openMenu, pickPresets, toggleMenu, type MenuList } from './menu';
import { Fader } from './Mixer';
import { tape } from './theme';

const snap = (v: number, s: ParamSpec): number => (s.step ? Math.round(v / s.step) * s.step : Math.round(v * 1e4) / 1e4);

/** Bouton rotatif : on glisse vers le haut ou le bas. L'arc part du zéro quand le réglage a deux sens. */
export function Knob({ spec, value, onChange, format, automate }: { spec: ParamSpec; value: number; onChange: (v: number) => void; format?: (v: number) => string; automate?: (() => void) | undefined }) {
  const drag = useRef<{ y: number; u: number } | null>(null);
  const u = Math.min(1, Math.max(0, toUnit(value, spec))), zero = spec.min < 0 && spec.max > 0 && spec.scale !== 'log' ? toUnit(0, spec) : 0;
  const text = format?.(value) ?? formatParam(value, spec);
  const put = (x: number) => { const v = Math.min(spec.max, Math.max(spec.min, snap(fromUnit(x, spec), spec))); if (v !== value) onChange(v); };
  const nudge = (by: number) => put(u + (spec.step ? Math.sign(by) * Math.max(Math.abs(by), spec.step / (spec.max - spec.min)) : by));
  const keys: Record<string, () => void> = { ArrowUp: () => nudge(0.02), ArrowRight: () => nudge(0.02), ArrowDown: () => nudge(-0.02), ArrowLeft: () => nudge(-0.02), PageUp: () => nudge(0.1), PageDown: () => nudge(-0.1), Home: () => put(0), End: () => put(1) };
  return (
    <div class="knob" onContextMenu={(e) => openMenu(e, { title: spec.label, detail: text, items: [{ label: 'Valeur par défaut', hint: 'Double-clic', disabled: value === spec.default, run: () => onChange(spec.default) }, !!automate && { label: 'Automatiser', run: automate! }] })}>
      <div class="dial" role="slider" tabIndex={0} aria-label={spec.label} aria-valuemin={spec.min} aria-valuemax={spec.max} aria-valuenow={value} aria-valuetext={text} title="Glissez vers le haut ou le bas. Maj : plus fin. Double-clic : valeur par défaut."
        onDblClick={() => onChange(spec.default)}
        onKeyDown={(e) => { const act = keys[e.key]; if (act && !e.ctrlKey && !e.altKey) { e.preventDefault(); e.stopPropagation(); act(); } }}
        onPointerDown={(e) => { if (e.button) return; e.currentTarget.setPointerCapture(e.pointerId); drag.current = { y: e.clientY, u }; }}
        onPointerMove={(e) => { const d = drag.current; if (!d) return; d.u = Math.min(1, Math.max(0, d.u + (d.y - e.clientY) / (e.shiftKey ? 900 : 170))); d.y = e.clientY; put(d.u); }}
        onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
        <svg viewBox="0 0 48 48" aria-hidden="true">
          <g transform="rotate(135 24 24)" fill="none" stroke-width="2.5" stroke-linecap="round">
            <circle class="ring" cx="24" cy="24" r="21" pathLength={100} stroke-dasharray="75 100" />
            {Math.abs(u - zero) > 0.004 && <circle class="arc" cx="24" cy="24" r="21" pathLength={100} stroke-dasharray={`${Math.abs(u - zero) * 75} 100`} stroke-dashoffset={-Math.min(u, zero) * 75} />}
          </g>
          <circle class="cap" cx="24" cy="24" r="14.5" />
          <line class="mark" x1="24" y1="11.5" x2="24" y2="19" transform={`rotate(${-135 + u * 270} 24 24)`} />
        </svg>
      </div>
      <span class="knob-label">{spec.label}</span>
      <output>{text}</output>
    </div>
  );
}

const CURVED: ReadonlySet<EffectType> = new Set(['eq', 'eq3', 'filter']);
/** Réponse du filtre, de 20 Hz à 20 kHz. */
function Curve({ fx }: { fx: Effect }) {
  const line = useMemo(() => responseOf(fx, 90).map((db, i) => `${i ? 'L' : 'M'}${((i / 89) * 200).toFixed(1)} ${(30 - (Math.max(-20, Math.min(20, db)) / 20) * 28).toFixed(1)}`).join(''), [fx.type, fx.params]);
  return <svg class="curve" viewBox="0 0 200 60" preserveAspectRatio="none" aria-hidden="true"><path class="grid" d="M0 30H200M50 0V60M100 0V60M150 0V60" /><path class="line" d={line} /></svg>;
}

function Card({ fx, first, last, patch, move, remove, automate }: { fx: Effect; first: boolean; last: boolean; patch: (p: Partial<Effect>, key?: string) => void; move: (by: number) => void; remove: () => void; automate: ((param: string) => void) | null }) {
  const specs = Object.entries(EFFECT_SPECS[fx.type]);
  const put = (k: string) => (v: number) => patch({ params: { ...fx.params, [k]: v } }, `fx-${fx.id}-${k}`);
  const value = (k: string, s: ParamSpec) => fx.params[k] ?? s.default;
  const bands = specs.filter(([k]) => k.startsWith('band')), choices = specs.filter(([, s]) => s.options), knobs = specs.filter(([k, s]) => !s.options && !k.startsWith('band'));
  const name = EFFECT_LABELS[fx.type];
  return (
    <article class={`fx-card fx-${fx.type}${fx.enabled ? '' : ' off'}`} aria-label={name} style={{ '--cols': String(Math.max(2, Math.ceil(knobs.length / 2))) }}>
      <EffectArt type={fx.type} />
      <div class="fx-main">
      <header>
        <button type="button" class="switch" role="switch" aria-checked={fx.enabled} aria-label={`${name} actif`} title={fx.enabled ? 'Contourner' : 'Activer'} onClick={() => patch({ enabled: !fx.enabled })} />
        <h3 title={name}>{name}</h3>
        <IconButton icon="left" label={`Avancer ${name}`} disabled={first} onClick={() => move(-1)} />
        <IconButton icon="right" label={`Reculer ${name}`} disabled={last} onClick={() => move(1)} />
        <IconButton icon="close" label={`Retirer ${name}`} onClick={remove} />
      </header>
      {CURVED.has(fx.type) && <Curve fx={fx} />}
      {bands.length > 0 && <div class="bands">{bands.map(([k, s]) => (
        <label key={k}><output>{Math.round(value(k, s))}</output>
          <input class="fader" type="range" min={s.min} max={s.max} step="0.1" aria-label={`${s.label} Hz`} aria-valuetext={formatParam(value(k, s), s)} value={value(k, s)} onInput={(e) => put(k)(Number(e.currentTarget.value))} onDblClick={() => put(k)(0)} /><span>{s.label}</span></label>
      ))}</div>}
      <div class="knobs">{knobs.map(([k, s]) => <Knob key={k} spec={s} value={value(k, s)} onChange={put(k)} automate={automate && s.automatable ? () => automate(k) : undefined} />)}</div>
      {choices.map(([k, s]) => (
        <label class="choice" key={k}><span>{s.label}</span><select value={String(value(k, s))} onChange={(e) => put(k)(Number(e.currentTarget.value))}>{s.options!.map((o, i) => <option key={o} value={String(i)}>{o}</option>)}</select></label>
      ))}
      </div>
    </article>
  );
}

function Catalogue({ onPick, onClose }: { onPick: (t: EffectType) => void; onClose: () => void }) {
  return (
    <Dialog title="Ajouter un effet" class="wide catalogue" onClose={onClose}>
      {EFFECT_GROUPS.map(([group, list]) => (
        <section key={group}><h3>{group}</h3>
          <div class="fx-grid">{list.map(([type, hint]) => <button type="button" key={type} onClick={() => { onPick(type); onClose(); }}><EffectArt type={type} /><b>{EFFECT_LABELS[type]}</b><span>{hint}</span></button>)}</div>
        </section>
      ))}
    </Dialog>
  );
}

function PresetsDialog({ effects, suggestion, apply, onClose }: { effects: Effect[]; suggestion: string; apply: (p: Preset) => void; onClose: () => void }) {
  const mine = useStudio((s) => s.presets);
  const [name, setName] = useState(suggestion), [confirm, setConfirm] = useState<string | null>(null);
  const exists = mine.some((p) => p.name === name.trim());
  return (
    <Dialog title="Mes presets" onClose={onClose}>
      <form class="row preset-save" onSubmit={(e) => { e.preventDefault(); if (name.trim() && effects.length) void studio.savePreset(presetOf(name, effects)); }}>
        <input type="text" aria-label="Nom du preset" placeholder="Nom du preset" maxLength={80} value={name} onInput={(e) => setName(e.currentTarget.value)} />
        <button type="submit" class="primary" disabled={!name.trim() || !effects.length}>{exists ? 'Remplacer' : 'Enregistrer'}</button>
      </form>
      <p class="meta">{effects.length ? 'Enregistre les effets de cette piste dans ce navigateur, pour tous vos projets.' : 'Ajoutez d\'abord un effet à la piste pour l\'enregistrer.'}</p>
      {mine.length > 0 && <ul class="list compact">{mine.map((p) => (
        <li key={p.name}><div class="list-head">
          <span>{p.name}<br /><span class="meta">{p.effects.map((e) => EFFECT_LABELS[e.type]).join(', ')}</span></span>
          {confirm === p.name
            ? <><button type="button" class="danger" onClick={() => { setConfirm(null); void studio.removePreset(p.name); }}>Effacer définitivement</button><button type="button" onClick={() => setConfirm(null)}>Annuler</button></>
            : <><button type="button" onClick={() => { apply(p); onClose(); }}>Utiliser</button><button type="button" onClick={() => studio.exportPresets([p])}>Exporter</button><button type="button" onClick={() => setConfirm(p.name)}>Effacer</button></>}
        </div></li>
      ))}</ul>}
      <div class="row dialog-actions">
        <button type="button" onClick={pickPresets}>Importer</button>
        <button type="button" disabled={!mine.length} onClick={() => studio.exportPresets(mine)}>Tout exporter</button>
      </div>
    </Dialog>
  );
}

const recipe = (effects: readonly Effect[]) => cmd.sortedEffects(effects).map(({ type, params, enabled }) => ({ type, params, enabled }));

/** Rack d'effets de la piste choisie, ou du master : une carte par effet, dans l'ordre du son. */
export function EffectsPanel() {
  const project = useStudio((s) => s.preview?.workspace.project ?? s.ws.project), id = useStudio((s) => s.track), mine = useStudio((s) => s.presets);
  const [dialog, setDialog] = useState<'add' | 'presets' | null>(null);
  const rack = useRef<HTMLDivElement>(null), muted = useRef(new Map<string, Set<string>>());
  const track = id ? cmd.findTrack(project, id) : undefined;
  const owner = track?.id ?? 'master', effects = track?.effects ?? project.master.effects, title = track?.name ?? 'Master';
  const sorted = cmd.sortedEffects(effects);
  const all = [...mine, ...BUILTIN_PRESETS];
  const chains = useMemo(() => all.map((p) => recipe(presetToChain(p))), [mine]);
  const now = recipe(effects), at = chains.findIndex((c) => sameValue(c, now));

  const set = (next: Effect[], key = '') => studio.edit((p) => cmd.setEffects(p, owner, next), key);
  const patch = (fx: Effect) => (p: Partial<Effect>, key = '') => studio.edit((q) => cmd.setEffects(q, owner, (cmd.findTrack(q, owner)?.effects ?? q.master.effects).map((e) => (e.id === fx.id ? { ...e, ...p } : e))), key);
  const move = (i: number) => (by: number) => { const a = sorted[i], b = sorted[i + by]; if (a && b) set(effects.map((e) => (e.id === a.id ? { ...e, order: b.order } : e.id === b.id ? { ...e, order: a.order } : e))); };
  const apply = (p: Preset) => { set(presetToChain(p)); rack.current?.scrollTo({ left: 0 }); };
  const step = (by: number) => apply(all[at < 0 ? (by > 0 ? 0 : all.length - 1) : (at + by + all.length) % all.length]!);
  const add = (type: EffectType) => {
    set([...effects, createEffect(type, cmd.nextOrder(effects))]);
    // La nouvelle carte est au bout de la chaîne : on y va.
    requestAnimationFrame(() => requestAnimationFrame(() => rack.current?.scrollTo({ left: rack.current.scrollWidth, top: rack.current.scrollHeight, behavior: 'smooth' })));
  };
  const on = effects.some((e) => e.enabled);
  const bypass = () => {
    // Au retour, un effet déjà éteint avant reste éteint.
    if (on) { muted.current.set(owner, new Set(effects.filter((e) => !e.enabled).map((e) => e.id))); set(effects.map((e) => ({ ...e, enabled: false }))); }
    else { const off = muted.current.get(owner); set(effects.map((e) => ({ ...e, enabled: !off?.has(e.id) }))); }
  };
  const groups = [...new Set(BUILTIN_PRESETS.map((p) => p.group ?? 'Autres'))];
  const items = (list: Preset[]): MenuList => list.map((p) => ({ label: p.name, checked: all[at] === p, run: () => apply(p) }));
  const menu = (): MenuList => [
    mine.length > 0 && { label: 'Mes presets', items: items(mine) },
    ...groups.map((g) => ({ label: g, items: items(BUILTIN_PRESETS.filter((p) => (p.group ?? 'Autres') === g)) })),
    null,
    { label: 'Gérer mes presets…', run: () => setDialog('presets') },
    { label: 'Importer des presets…', run: pickPresets },
    { label: 'Exporter ces effets…', disabled: !effects.length, run: () => studio.exportPresets([presetOf(at < 0 ? title : all[at]!.name, effects)]) },
    { label: 'Retirer tous les effets', danger: true, disabled: !effects.length, run: () => set([]) },
  ];
  const update = (p: Partial<Track>, key: string) => studio.edit((q) => cmd.updateTrack(q, owner, p), key);
  return (
    <section class="bottom effects" aria-label="Effets" style={{ '--accent': track ? tape(track.color) : '#fff' }}>
      <header class="bottom-head">
        <h2>Effets</h2>
        <select aria-label="Piste des effets" value={track?.id ?? ''} onChange={(e) => studio.patch({ track: e.currentTarget.value || null })}>
          {cmd.sortedTracks(project).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          <option value="">Master</option>
        </select>
        <span class="meta" />
        <IconButton icon="close" label="Fermer les effets" onClick={() => studio.patch({ bottom: null })} />
      </header>
      <div class="fx-body">
        <div class="fx-side">
          <div class="preset-picker">
            <IconButton icon="left" label="Preset précédent" onClick={() => step(-1)} />
            <button type="button" class="preset-name" aria-haspopup="menu" title="Choisir un preset" onClick={(e) => toggleMenu(e.currentTarget, 'Presets', menu())}>{at >= 0 ? all[at]!.name : effects.length ? 'Personnalisé' : 'Choisir un preset'}</button>
            <IconButton icon="right" label="Preset suivant" onClick={() => step(1)} />
          </div>
          <div class="fx-actions">
            <button type="button" onClick={() => setDialog('presets')}>Enregistrer</button>
            <button type="button" aria-pressed={on} disabled={!effects.length} title="Compare avec et sans effets" onClick={bypass}>{on ? 'Tout couper' : 'Tout activer'}</button>
          </div>
          <button type="button" class="primary fx-add" onClick={() => setDialog('add')}><Icon name="plus" />Ajouter un effet</button>
        </div>
        <div class="rack" ref={rack}>
          {!sorted.length && <p class="rack-empty">Aucun effet sur {track ? `« ${title} »` : 'le master'}. Ajoutez-en un, ou partez d'un preset.</p>}
          {sorted.map((fx, i) => <Card key={fx.id} fx={fx} first={i === 0} last={i === sorted.length - 1} patch={patch(fx)} move={move(i)} remove={() => set(effects.filter((e) => e.id !== fx.id))}
            automate={track ? (k) => studio.patch({ lanes: { ...studio.state.lanes, [track.id]: `fx:${fx.id}:${k}` } }) : null} />)}
        </div>
        <div class="fx-out">
          <div class="fader-row"><Meter id={owner} /><Fader label={title} value={track?.volumeDb ?? project.master.volumeDb} onChange={(v) => (track ? update({ volumeDb: v }, `vol-${owner}`) : studio.edit((p) => ({ ...p, master: { ...p.master, volumeDb: v } }), 'vol-master'))} /></div>
          <output class="db">{formatParam(track?.volumeDb ?? project.master.volumeDb, VOLUME_SPEC)}</output>
          {track && <Knob spec={{ ...PAN_SPEC, label: 'Pan' }} value={track.pan} format={formatPan} onChange={(v) => update({ pan: Math.round(v * 100) / 100 }, `pan-${owner}`)} />}
        </div>
      </div>
      {dialog === 'add' && <Catalogue onPick={add} onClose={() => setDialog(null)} />}
      {dialog === 'presets' && <PresetsDialog effects={effects} suggestion={at >= 0 && at < mine.length ? all[at]!.name : title} apply={apply} onClose={() => setDialog(null)} />}
    </section>
  );
}
