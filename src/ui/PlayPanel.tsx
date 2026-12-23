import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import * as cmd from '../model/commands';
import { soundOf, SOUNDS } from '../model/sounds';
import type { Instrument, Track } from '../model/schema';
import { useSelect } from '../state/store';
import { studio } from '../state/studio';
import { IconButton, useStudio } from './controls';
import { DRUMS } from './PianoRoll';
import { tape } from './theme';

/** Positions physiques des touches : le jeu est le même en AZERTY et en QWERTY. L'indice est le demi-ton. */
const NOTE_CODES = ['KeyA', 'KeyW', 'KeyS', 'KeyE', 'KeyD', 'KeyF', 'KeyT', 'KeyG', 'KeyY', 'KeyH', 'KeyU', 'KeyJ', 'KeyK', 'KeyO', 'KeyL', 'KeyP', 'Semicolon'];
const PADS = [36, 38, 42, 46, 39, 37, 41, 43, 45, 47, 49, 51];
const PAD_CODES = ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'KeyT', 'KeyY'];
const AZERTY: Record<string, string> = { KeyA: 'Q', KeyQ: 'A', KeyW: 'Z', KeyZ: 'W', Semicolon: 'M' };
const NAMES = ['Do', 'Do♯', 'Ré', 'Ré♯', 'Mi', 'Fa', 'Fa♯', 'Sol', 'Sol♯', 'La', 'La♯', 'Si'];
const noteName = (pitch: number): string => `${NAMES[pitch % 12]}${Math.floor(pitch / 12) - 1}`;
const isBlack = (pitch: number): boolean => [1, 3, 6, 8, 10].includes(pitch % 12);
/** Cordes à vide, de la plus aiguë à la plus grave. */
const TUNINGS = [[64, 59, 55, 50, 45, 40], [43, 38, 33, 28]];
const MARKS = new Set([3, 5, 7, 9, 12]);

type Labels = Record<string, string>;
const guess = (code: string): string => (navigator.language.startsWith('fr') && AZERTY[code]) || (code === 'Semicolon' ? ';' : code.replace('Key', ''));

export function PlayPanel() {
  const project = useStudio((s) => s.preview?.workspace.project ?? s.ws.project);
  const selected = useStudio((s) => s.track);
  const track = cmd.findTrack(project, selected ?? '');
  const others = cmd.sortedTracks(project).filter((t) => t.kind === 'instrument');
  if (track?.instrument) return <Player key={track.id} track={track} instrument={track.instrument} />;
  return (
    <section class="bottom play" aria-label="Instrument">
      <header class="bottom-head"><h2>Instrument</h2><span class="meta" /><IconButton icon="close" label="Fermer l'instrument" onClick={() => studio.patch({ bottom: null })} /></header>
      <div class="play-empty">
        <p>{track ? `« ${track.name} » n'est pas une piste d'instrument.` : 'Aucune piste choisie.'} Choisissez l'instrument à jouer.</p>
        <div class="row">
          {others.map((t) => <button type="button" key={t.id} onClick={() => studio.patch({ track: t.id })}>{t.name}</button>)}
          <button type="button" onClick={() => studio.addTrack('instrument')}>+ Instrument</button>
        </div>
      </div>
    </section>
  );
}

export function SoundSelect({ track, instrument }: { track: Track; instrument: Instrument }) {
  const current = soundOf(instrument);
  return (
    <select aria-label={`Son de ${track.name}`} value={current?.name ?? ''} onChange={(e) => { const s = SOUNDS.find((x) => x.name === e.currentTarget.value); if (s) studio.setInstrument(track.id, s.instrument); e.currentTarget.blur(); }}>
      {!current && <option value="">Réglages modifiés</option>}
      {[...new Set(SOUNDS.map((s) => s.group))].map((g) => (
        <optgroup key={g} label={g}>{SOUNDS.filter((s) => s.group === g).map((s) => <option key={s.name}>{s.name}</option>)}</optgroup>
      ))}
    </select>
  );
}

function Player({ track, instrument }: { track: Track; instrument: Instrument }) {
  const down = useSelect(studio.keysDown, (s) => s.pitches);
  const midi = useStudio((s) => s.midi);
  const recording = useStudio((s) => s.recording);
  const surface = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  const [labels, setLabels] = useState<Labels>({});
  const sound = soundOf(instrument);
  const [octave, setOctave] = useState(sound?.octave ?? 4);
  useEffect(() => { if (sound) setOctave(sound.octave); }, [sound]);

  const { type } = instrument;
  const letter = (code: string) => labels[code] ?? guess(code);
  const base = 12 * (octave + 1);

  useLayoutEffect(() => {
    const el = surface.current!;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    // Seul Chromium donne la disposition. Ailleurs, chaque touche pressée corrige son étiquette.
    const api = (navigator as { keyboard?: { getLayoutMap(): Promise<Map<string, string>> } }).keyboard;
    api?.getLayoutMap().then((m) => setLabels(Object.fromEntries([...m].map(([k, v]) => [k, v.toUpperCase()]))), () => undefined);
  }, []);

  /* Clavier de l'ordinateur. En capture : les notes passent avant les raccourcis S, L et C. */
  const latest = useRef({ base, type, labels });
  latest.current = { base, type, labels };
  useEffect(() => {
    const held = new Map<string, number>();
    const press = (e: KeyboardEvent) => {
      const el = e.target as Partial<HTMLElement>;
      if (e.ctrlKey || e.metaKey || e.altKey || el.closest?.('dialog, .menu') || el.matches?.('textarea, select, input:not([type=range]):not([type=checkbox])')) return;
      const now = latest.current;
      const drums = now.type === 'drums';
      const i = (drums ? PAD_CODES : NOTE_CODES).indexOf(e.code);
      const step = drums ? 0 : e.code === 'KeyZ' ? -1 : e.code === 'KeyX' ? 1 : 0;
      if (i < 0 && !step) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.repeat || held.has(e.code)) return;
      if (step) { setOctave((o) => Math.min(8, Math.max(0, o + step))); return; }
      const key = e.key.toUpperCase();
      if (e.key.length === 1 && !e.shiftKey && (now.labels[e.code] ?? guess(e.code)) !== key) setLabels((l) => ({ ...l, [e.code]: key }));
      const pitch = drums ? PADS[i]! : now.base + i;
      if (pitch > 127) return;
      held.set(e.code, pitch);
      studio.playNote(pitch, e.shiftKey ? 120 : 92);
    };
    const lift = (e: KeyboardEvent) => { const p = held.get(e.code); if (p !== undefined) { held.delete(e.code); studio.stopNote(p); } };
    const all = () => { held.clear(); studio.stopNotes(); };
    addEventListener('keydown', press, true); addEventListener('keyup', lift, true); addEventListener('blur', all);
    return () => { removeEventListener('keydown', press, true); removeEventListener('keyup', lift, true); removeEventListener('blur', all); all(); };
  }, []);

  /* Souris et doigts. Chaque pointeur garde ses notes : plusieurs doigts font un accord. */
  const fingers = useRef(new Map<number, { cell: Element; string?: string; pitches: Map<number, string | undefined> }>());
  const touch = (e: PointerEvent) => {
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-pitch]');
    const cell = el && surface.current!.contains(el) ? el : null;
    const finger = fingers.current.get(e.pointerId);
    if (!cell || cell === finger?.cell) return;
    const pitch = Number(cell.dataset.pitch), string = cell.dataset.string, r = cell.getBoundingClientRect();
    // Sur les touches, plus on joue près du bord avant, plus la note est forte.
    const velocity = type === 'pluck' ? 96 : Math.round(62 + 60 * Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)));
    // Passer sur une autre corde laisse sonner la précédente : c'est un accord gratté.
    const ringing = finger && string !== undefined && finger.string !== string;
    if (finger && !ringing) for (const p of finger.pitches.keys()) studio.stopNote(p);
    fingers.current.set(e.pointerId, { cell, ...(string !== undefined ? { string } : {}), pitches: new Map([...(ringing ? finger.pitches : []), [pitch, string]]) });
    studio.playNote(pitch, velocity);
  };
  const lift = (e: PointerEvent) => {
    for (const p of fingers.current.get(e.pointerId)?.pitches.keys() ?? []) studio.stopNote(p);
    fingers.current.delete(e.pointerId);
  };

  const color = tape(track.color);
  const lit = (pitch: number) => (down.has(pitch) ? { background: color } : {});
  /** Une même note existe sur plusieurs cordes : on allume celle qui est touchée, sinon la case la plus proche du sillet. */
  const litFret = (pitch: number, string: number, tuning: readonly number[]) => {
    if (!down.has(pitch)) return {};
    const touched = [...fingers.current.values()].flatMap((f) => (f.pitches.has(pitch) ? [Number(f.pitches.get(pitch))] : []));
    const strings = touched.length ? touched : [tuning.findIndex((open) => open <= pitch)];
    return strings.includes(string) ? { background: color } : {};
  };
  const hint = type === 'drums'
    ? 'Touchez les pads, ou jouez avec le clavier de l\'ordinateur.'
    : `${type === 'pluck' ? 'Glissez d\'une corde à l\'autre pour gratter.' : 'Jouez à la souris, au doigt ou au clavier de l\'ordinateur.'} ${letter('KeyZ')} et ${letter('KeyX')} changent d'octave.`;

  return (
    <section class="bottom play" aria-label="Instrument">
      <header class="bottom-head">
        <h2>{track.name}</h2>
        <SoundSelect track={track} instrument={instrument} />
        <span class="meta">{hint}</span>
        {type !== 'drums' && <div class="group">
          <IconButton icon="minus" label="Une octave plus bas" disabled={octave <= 0} onClick={() => setOctave(octave - 1)} />
          <span class="octave">Octave {octave}</span>
          <IconButton icon="plus" label="Une octave plus haut" disabled={octave >= 8} onClick={() => setOctave(octave + 1)} />
        </div>}
        <button type="button" class="take" onClick={() => void studio.toggleRecord()}>{recording ? 'Arrêter la prise' : 'Enregistrer mon jeu'}</button>
        {midi === null && <button type="button" class="optional" onClick={() => void studio.connectMidi()}>Clavier MIDI</button>}
        <IconButton icon="close" label="Fermer l'instrument" onClick={() => studio.patch({ bottom: null })} />
      </header>
      <div class={`surface ${type === 'drums' ? 'pads' : type === 'pluck' ? 'frets' : 'keys'}`} ref={surface} role="group"
        aria-label={`${sound?.name ?? 'Instrument'} à jouer. ${hint}`}
        onPointerDown={(e) => { if (e.button !== 0) return; e.preventDefault(); surface.current!.setPointerCapture(e.pointerId); touch(e); }}
        onPointerMove={(e) => { if (fingers.current.has(e.pointerId)) touch(e); }} onPointerUp={lift} onPointerCancel={lift}>
        {type === 'drums' ? <Pads letter={letter} lit={lit} /> : type === 'pluck'
          ? <Frets tuning={TUNINGS[instrument.params.strings ?? 0] ?? TUNINGS[0]!} width={width} lit={litFret} />
          : <Keys base={base} width={width} letter={letter} lit={lit} />}
      </div>
    </section>
  );
}

type Lit = (pitch: number) => { background?: string };

function Keys({ base, width, letter, lit }: { base: number; width: number; letter: (code: string) => string; lit: Lit }) {
  const octaves = Math.min(5, Math.max(1, Math.floor(width / (7 * 36))));
  // Le clavier de l'ordinateur couvre une octave et demie : on montre aussi une octave au-dessous si la place le permet.
  const first = Math.max(0, octaves >= 3 ? base - 12 : base);
  const pitches = Array.from({ length: octaves * 12 + 1 }, (_, i) => first + i).filter((p) => p <= 127);
  const whites = pitches.filter((p) => !isBlack(p));
  const w = 100 / whites.length;
  const text = (p: number) => { const code = NOTE_CODES[p - base]; return code && <b>{letter(code)}</b>; };
  return (
    <>
      {whites.map((p) => <div key={p} class="white" data-pitch={p} style={lit(p)}>{text(p)}{p % 12 === 0 && <span>{noteName(p)}</span>}</div>)}
      {pitches.filter(isBlack).map((p) => (
        <div key={p} class="black" data-pitch={p} style={{ left: `${(whites.indexOf(p - 1) + 1) * w - w * 0.3}%`, width: `${w * 0.6}%`, ...lit(p) }}>{text(p)}</div>
      ))}
    </>
  );
}

function Pads({ letter, lit }: { letter: (code: string) => string; lit: Lit }) {
  return <>{PADS.map((p, i) => <div key={p} class="pad" data-pitch={p} style={lit(p)}><span>{DRUMS[p]}</span><b>{letter(PAD_CODES[i]!)}</b></div>)}</>;
}

function Frets({ tuning, width, lit }: { tuning: readonly number[]; width: number; lit: (pitch: number, string: number, tuning: readonly number[]) => { background?: string } }) {
  const frets = Math.min(12, Math.max(4, Math.floor(width / 48) - 1));
  return (
    <>{tuning.map((open, s) => (
      <div class="string" key={open} style={{ '--gauge': `${1 + (s * 2) / tuning.length}px` }}>
        {Array.from({ length: frets + 1 }, (_, f) => (
          <div key={f} class={`fret${f === 0 ? ' open' : ''}`} data-pitch={open + f} data-string={s} style={lit(open + f, s, tuning)}>
            {f === 0 ? <span>{noteName(open)}</span> : s === tuning.length - 1 && MARKS.has(f) && <span class="mark">{f}</span>}
          </div>
        ))}
      </div>
    ))}</>
  );
}
