import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import * as cmd from '../model/commands';
import { newId } from '../model/ids';
import { PPQ, type MidiClip, type Note } from '../model/schema';
import { snapTicks, ticksPerBar, ticksPerBeat } from '../model/time';
import { studio } from '../state/studio';
import { IconButton, useFrame, useStudio } from './controls';
import { openMenu } from './menu';
import { Cursors } from './People';
import { C, FONT, INK, tape } from './theme';
import { usePhone, useTouch } from './touch';

const KEYS_W = 64, VELOCITY_H = 54, TOP = 20;
const BLACK = new Set([1, 3, 6, 8, 10]);
export const DRUMS: Record<number, string> = { 36: 'Grosse c.', 37: 'Rim', 38: 'Caisse cl.', 39: 'Clap', 42: 'Charley f.', 46: 'Charley o.', 41: 'Tom 1', 43: 'Tom 2', 45: 'Tom 3', 47: 'Tom 4', 49: 'Crash', 51: 'Ride' };

type Drag =
  | { kind: 'move' | 'resize'; origin: Note[]; tick: number; pitch: number; key: string }
  | { kind: 'velocity'; key: string }
  | { kind: 'select'; x: number; y: number; toX: number; toY: number };
let gesture = 0;

export function PianoRoll({ clipId }: { clipId: string }) {
  const project = useStudio((s) => s.preview?.workspace.project ?? s.ws.project);
  const found = cmd.findClip(project, clipId);
  const scroller = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), head = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const dirty = useRef(true);
  const lastLength = useRef(PPQ / 2);
  const phone = usePhone();
  /** Hauteur d'une note : un doigt a besoin de plus de place que la souris. */
  const ROW = phone ? 24 : 14;
  const pinched = useRef({ px: 1, tick: 0 });
  const [px, setPx] = useState(52);
  const [size, setSize] = useState({ w: 600, h: 240 });
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  dirty.current = true;

  const clip = found?.clip.kind === 'midi' ? found.clip : null;
  const track = found?.track;
  const pxPerTick = px / PPQ;
  const width = Math.max(size.w, (clip?.duration ?? 0) * pxPerTick + 80);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth - KEYS_W, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    setPicked(new Set());
    const el = scroller.current;
    if (!el || !clip) return;
    const pitches = clip.notes.map((n) => n.pitch);
    const mid = pitches.length ? (Math.min(...pitches) + Math.max(...pitches)) / 2 : track?.instrument?.type === 'drums' ? 42 : 62;
    el.scrollTop = (127 - mid) * ROW - (el.clientHeight - VELOCITY_H - TOP) / 2;
  }, [clipId]);

  useFrame(() => {
    const el = scroller.current, cv = canvas.current;
    if (!el || !cv || !clip || !track) return;
    const local = studio.engine.position() - clip.start;
    const hx = local * pxPerTick - el.scrollLeft;
    head.current!.style.transform = `translateX(${KEYS_W + hx}px)`;
    head.current!.style.visibility = local < 0 || local > clip.duration || hx < 0 ? 'hidden' : 'visible';
    if (!dirty.current) return;
    dirty.current = false;
    const dpr = devicePixelRatio || 1;
    const W = Math.round((size.w + KEYS_W) * dpr), H = Math.round(size.h * dpr);
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const g = cv.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw(g, clip, el.scrollLeft, el.scrollTop);
  });

  const finger = useRef(false);
  const touch = useTouch(canvas, {
    grab: (e) => {
      const p = locate(e), note = noteAt(p);
      // La vélocité et les notes déjà choisies se saisissent tout de suite ; le reste laisse défiler.
      if (p.x < KEYS_W || studio.state.preview || !(p.y > noteAreaH || (p.y > TOP && note && picked.has(note.id)))) return false;
      down(e);
      return !!drag.current;
    },
    tap: (e) => { const p = locate(e); if (p.y > TOP || p.x < KEYS_W) { down(e); up(); } },
    hold: (e) => {
      const p = locate(e);
      if (p.x < KEYS_W || !noteAt(p) || studio.state.preview) { context(e); return false; }
      down(e);
      return !!drag.current;
    },
    drag: (e) => move(e),
    drop: () => up(),
    pinch: (ratio, clientX) => {
      const el = scroller.current!, anchor = clientX - canvas.current!.getBoundingClientRect().left - KEYS_W;
      if (ratio === null) { pinched.current = { px, tick: (el.scrollLeft + anchor) / pxPerTick }; return; }
      const next = Math.min(400, Math.max(12, pinched.current.px * ratio));
      setPx(next);
      requestAnimationFrame(() => { el.scrollLeft = (pinched.current.tick * next) / PPQ - anchor; });
    },
  });

  if (!clip || !track) return null;
  const drums = track.instrument?.type === 'drums';
  const noteAreaH = size.h - VELOCITY_H;

  function draw(g: CanvasRenderingContext2D, c: MidiClip, sx: number, sy: number): void {
    const { tempo } = project;
    const X = (t: number) => KEYS_W + t * pxPerTick - sx, Y = (p: number) => TOP + (127 - p) * ROW - sy;
    const full = size.w + KEYS_W;
    g.fillStyle = C.ground; g.fillRect(0, 0, full, size.h);
    g.textBaseline = 'middle';
    for (let p = 127; p >= 0; p--) {
      const y = Y(p);
      if (y < TOP - ROW || y > noteAreaH) continue;
      if (BLACK.has(p % 12)) { g.fillStyle = '#0c0c0c'; g.fillRect(KEYS_W, y, size.w, ROW); }
      if (p % 12 === 0) { g.fillStyle = C.line; g.fillRect(KEYS_W, y + ROW - 1, size.w, 1); }
    }
    const beat = ticksPerBeat(tempo), bar = ticksPerBar(tempo);
    const step = studio.state.snap ? (PPQ * 4) / studio.state.snap : beat;
    const start = Math.floor(sx / pxPerTick / step) * step;
    // La grille suit les mesures du projet, pas le début du clip.
    const phase = c.start % step;
    for (let t = start - phase; X(t) < full; t += step) {
      const abs = Math.round(c.start + t);
      if (step * pxPerTick < 6 && abs % beat) continue;
      g.fillStyle = abs % bar === 0 ? '#4a4a4a' : abs % beat === 0 ? C.bar : C.beat;
      g.fillRect(Math.round(X(t)), TOP, 1, size.h - TOP);
      if (abs % bar === 0 && t >= 0) { g.fillStyle = C.soft; g.font = `500 11px ${FONT}`; g.fillText(String(abs / bar + 1), X(t) + 4, TOP / 2); }
    }
    g.fillStyle = 'rgba(0,0,0,.45)';
    g.fillRect(X(c.duration), TOP, full, size.h);

    const color = tape(track!.color);
    g.save();
    g.beginPath(); g.rect(KEYS_W, TOP, size.w, noteAreaH - TOP); g.clip();
    for (const n of c.notes) {
      const x = X(n.tick), y = Y(n.pitch), w = Math.max(3, n.duration * pxPerTick - 1);
      g.globalAlpha = n.tick >= c.duration ? 0.3 : 0.45 + 0.55 * (n.velocity / 127);
      g.fillStyle = color; g.fillRect(x, y + 1, w, ROW - 2);
      g.globalAlpha = 1;
      if (picked.has(n.id)) { g.strokeStyle = C.text; g.lineWidth = 2; g.strokeRect(x + 1, y + 2, w - 2, ROW - 4); }
    }
    g.restore();

    g.fillStyle = C.panel; g.fillRect(KEYS_W, noteAreaH, size.w, VELOCITY_H);
    g.save();
    g.beginPath(); g.rect(KEYS_W, noteAreaH, size.w, VELOCITY_H); g.clip();
    for (const n of c.notes) {
      const h = (n.velocity / 127) * (VELOCITY_H - 8);
      g.fillStyle = picked.has(n.id) ? C.text : color;
      g.fillRect(X(n.tick), size.h - h, 4, h);
    }
    g.restore();

    g.fillStyle = C.panel; g.fillRect(0, 0, KEYS_W, size.h); g.fillRect(0, 0, full, 0);
    for (let p = 127; p >= 0; p--) {
      const y = Y(p);
      if (y < TOP - ROW || y > noteAreaH) continue;
      const black = BLACK.has(p % 12);
      if (!drums) { g.fillStyle = black ? INK : '#d9d6cf'; g.fillRect(black ? 24 : 24, y + (black ? 1 : 0.5), black ? KEYS_W - 38 : KEYS_W - 25, ROW - (black ? 2 : 1)); }
      const text = drums ? DRUMS[p] : p % 12 === 0 ? `Do${p / 12 - 1}` : '';
      if (text) { g.fillStyle = C.soft; g.font = `500 ${drums ? 10.5 : 11}px ${FONT}`; g.fillText(text, drums ? 4 : 1, y + ROW / 2); }
    }
    g.fillStyle = C.panel; g.fillRect(0, noteAreaH, KEYS_W, VELOCITY_H); g.fillRect(0, 0, KEYS_W, TOP);
    g.fillStyle = C.meta; g.font = `400 11px ${FONT}`; g.fillText('Vélocité', 6, noteAreaH + VELOCITY_H / 2);

    const d = drag.current;
    if (d?.kind === 'select') { g.strokeStyle = C.soft; g.lineWidth = 1; g.strokeRect(Math.min(d.x, d.toX), Math.min(d.y, d.toY), Math.abs(d.toX - d.x), Math.abs(d.toY - d.y)); }
  }

  const locate = (e: MouseEvent) => {
    const r = canvas.current!.getBoundingClientRect(), el = scroller.current!;
    const x = e.clientX - r.left, y = e.clientY - r.top;
    return { x, y, tick: (x - KEYS_W + el.scrollLeft) / pxPerTick, pitch: Math.min(127, Math.max(0, 127 - Math.floor((y - TOP + el.scrollTop) / ROW))) };
  };
  const snap = (local: number, off: boolean) => snapTicks(clip.start + local, off ? 0 : studio.state.snap) - clip.start;
  const commit = (notes: Note[], key = '') => studio.edit((p) => cmd.setNotes(p, clipId, notes), key);
  const noteAt = (p: { tick: number; pitch: number }) => [...clip.notes].reverse().find((n) => n.pitch === p.pitch && p.tick >= n.tick && p.tick <= n.tick + Math.max(n.duration, 5 / pxPerTick));

  const down = (e: PointerEvent) => {
    if (e.button === 2) return;
    const p = locate(e);
    scroller.current!.focus({ preventScroll: true });
    if (p.x < KEYS_W) { if (p.y < noteAreaH) void studio.audition(track.id, p.pitch); return; }
    if (studio.state.preview) return;
    canvas.current!.setPointerCapture(e.pointerId);
    const key = `drag-note-${++gesture}`;
    if (p.y > noteAreaH) { drag.current = { kind: 'velocity', key }; studio.beginGesture('notes', track.id); move(e); return; }
    const note = noteAt(p);
    if (e.altKey) { if (note) commit(clip.notes.filter((n) => n !== note)); return; }
    if (e.ctrlKey || e.metaKey) { drag.current = { kind: 'select', x: p.x, y: p.y, toX: p.x, toY: p.y }; return; }
    studio.beginGesture('notes', track.id);
    if (note) {
      const ids = picked.has(note.id) ? picked : new Set(e.shiftKey ? [...picked, note.id] : [note.id]);
      setPicked(ids);
      const right = (note.tick + note.duration - p.tick) * pxPerTick;
      const edge = e.pointerType === 'touch' ? right < Math.min(18, (note.duration * pxPerTick) / 3) : right < 7;
      drag.current = { kind: edge ? 'resize' : 'move', origin: clip.notes.filter((n) => ids.has(n.id)), tick: p.tick, pitch: p.pitch, key };
      void studio.audition(track.id, note.pitch);
      return;
    }
    const step = studio.state.snap;
    const tick = Math.max(0, snapTicks(clip.start + p.tick, step, 'floor') - clip.start);
    if (tick >= clip.duration) return;
    const added: Note = { id: newId('n'), tick: Math.round(tick), duration: Math.round(lastLength.current), pitch: p.pitch, velocity: 100 };
    commit([...clip.notes, added], key);
    setPicked(new Set([added.id]));
    drag.current = { kind: 'resize', origin: [added], tick: tick + added.duration, pitch: p.pitch, key };
    void studio.audition(track.id, p.pitch);
  };
  const move = (e: PointerEvent) => {
    const d = drag.current, p = locate(e);
    studio.pointAt(p.x < KEYS_W ? null : { in: 'piano', id: clipId, tick: Math.round(p.tick), y: Math.round((127 - (p.y - TOP + scroller.current!.scrollTop) / ROW) * 100) / 100 });
    if (!d) { const n = p.x > KEYS_W && p.y < noteAreaH ? noteAt(p) : null; canvas.current!.style.cursor = !n ? 'crosshair' : (n.tick + n.duration - p.tick) * pxPerTick < 7 ? 'ew-resize' : 'grab'; return; }
    if (d.kind === 'select') { d.toX = p.x; d.toY = p.y; dirty.current = true; return; }
    const current = cmd.findClip(studio.project, clipId)?.clip as MidiClip;
    if (d.kind === 'velocity') {
      const velocity = Math.min(127, Math.max(1, Math.round(((size.h - p.y) / (VELOCITY_H - 8)) * 127)));
      const near = current.notes.filter((n) => Math.abs((n.tick - p.tick) * pxPerTick) < 7);
      const ids = new Set((near.some((n) => picked.has(n.id)) ? near.filter((n) => picked.has(n.id)) : near).map((n) => n.id));
      if (ids.size) commit(current.notes.map((n) => (ids.has(n.id) ? { ...n, velocity } : n)), d.key);
      return;
    }
    const lead = d.origin[0]!;
    const byId = new Map(d.origin.map((n) => [n.id, n]));
    const apply = (f: (n: Note) => Note) => commit(current.notes.map((n) => (byId.has(n.id) ? f(byId.get(n.id)!) : n)), d.key);
    if (d.kind === 'resize') {
      const end = snap(p.tick, e.shiftKey);
      const grid = studio.state.snap ? (PPQ * 4) / studio.state.snap : 30;
      const delta = Math.max(end, lead.tick + grid) - (lead.tick + lead.duration);
      lastLength.current = Math.max(30, lead.duration + delta);
      apply((n) => ({ ...n, duration: Math.max(30, Math.round(n.duration + delta)) }));
    } else {
      const dt = Math.max(snap(lead.tick + p.tick - d.tick, e.shiftKey) - lead.tick, -Math.min(...d.origin.map((n) => n.tick)));
      const dp = p.pitch - d.pitch;
      apply((n) => ({ ...n, tick: Math.round(n.tick + dt), pitch: Math.min(127, Math.max(0, n.pitch + dp)) }));
    }
  };
  const up = () => {
    const d = drag.current;
    drag.current = null;
    studio.endGesture();
    if (d?.kind !== 'select') return;
    const el = scroller.current!;
    const [x0, x1] = [Math.min(d.x, d.toX), Math.max(d.x, d.toX)].map((x) => (x - KEYS_W + el.scrollLeft) / pxPerTick) as [number, number];
    const [p1, p0] = [Math.min(d.y, d.toY), Math.max(d.y, d.toY)].map((y) => 127 - Math.floor((y - TOP + el.scrollTop) / ROW)) as [number, number];
    setPicked(new Set(clip.notes.filter((n) => n.tick < x1 && n.tick + n.duration > x0 && n.pitch >= p0 && n.pitch <= p1).map((n) => n.id)));
  };
  const keydown = (e: KeyboardEvent) => {
    const shift = (dt: number, dp: number) => commit(clip.notes.map((n) => (picked.has(n.id) ? { ...n, tick: Math.max(0, n.tick + dt), pitch: Math.min(127, Math.max(0, n.pitch + dp)) } : n)), 'arrow-note');
    const grid = studio.state.snap ? (PPQ * 4) / studio.state.snap : 30;
    if (e.key === 'Delete' || e.key === 'Backspace') { commit(clip.notes.filter((n) => !picked.has(n.id))); setPicked(new Set()); }
    else if (e.key === 'a' && (e.ctrlKey || e.metaKey)) setPicked(new Set(clip.notes.map((n) => n.id)));
    else if (picked.size && e.key === 'ArrowUp') shift(0, e.shiftKey ? 12 : 1);
    else if (picked.size && e.key === 'ArrowDown') shift(0, e.shiftKey ? -12 : -1);
    else if (picked.size && e.key === 'ArrowLeft') shift(-grid, 0);
    else if (picked.size && e.key === 'ArrowRight') shift(grid, 0);
    else return;
    e.preventDefault(); e.stopPropagation();
  };
  const quantize = (chosen = picked) => {
    const ids = chosen.size ? chosen : new Set(clip.notes.map((n) => n.id));
    commit(clip.notes.map((n) => (ids.has(n.id) ? { ...n, tick: Math.max(0, Math.round(snapTicks(clip.start + n.tick, studio.state.snap || 16) - clip.start)) } : n)));
  };

  const context = (e: MouseEvent) => {
    up();
    const p = locate(e), note = p.x >= KEYS_W && p.y < noteAreaH ? noteAt(p) : undefined;
    const all = new Set(clip.notes.map((n) => n.id));
    if (!note) {
      const step = studio.state.snap, tick = Math.max(0, snapTicks(clip.start + p.tick, step, 'floor') - clip.start);
      openMenu(e, { title: clip.name || 'Motif', detail: `${clip.notes.length} notes`, items: [
        { label: 'Ajouter une note ici', hint: 'Clic', disabled: p.x < KEYS_W || p.y >= noteAreaH || tick >= clip.duration, run: () => { const added: Note = { id: newId('n'), tick: Math.round(tick), duration: Math.round(lastLength.current), pitch: p.pitch, velocity: 100 }; commit([...clip.notes, added]); setPicked(new Set([added.id])); } },
        { label: 'Tout sélectionner', hint: 'Ctrl+A', disabled: !all.size, run: () => setPicked(all) },
        { label: 'Quantifier tout', disabled: !all.size, run: () => quantize(all) },
        null,
        { label: 'Fermer le piano roll', run: () => studio.patch({ bottom: null, openClip: null }) },
      ] });
      return;
    }
    const ids = picked.has(note.id) ? picked : new Set([note.id]);
    setPicked(ids);
    const count = clip.notes.filter((n) => ids.has(n.id)).length;
    const change = (f: (n: Note) => Note) => commit(clip.notes.map((n) => (ids.has(n.id) ? f(n) : n)));
    openMenu(e, { title: count > 1 ? `${count} notes` : 'Note', detail: `Vélocité ${note.velocity}`, items: [
      { label: 'Quantifier', run: () => quantize(ids) },
      { label: 'Monter d\'une octave', hint: 'Maj+Haut', run: () => change((n) => ({ ...n, pitch: Math.min(127, n.pitch + 12) })) },
      { label: 'Descendre d\'une octave', hint: 'Maj+Bas', run: () => change((n) => ({ ...n, pitch: Math.max(0, n.pitch - 12) })) },
      null,
      { label: count > 1 ? 'Effacer les notes' : 'Effacer la note', hint: 'Suppr', danger: true, run: () => { commit(clip.notes.filter((n) => !ids.has(n.id))); setPicked(new Set()); } },
    ] });
  };

  return (
    <section class="bottom piano" aria-label="Piano roll">
      <header class="bottom-head">
        <h2>{clip.name}</h2>
        <span class="meta">{track.name}, {clip.notes.length} notes. Alt + clic efface, Ctrl + glisser sélectionne.</span>
        {phone && picked.size > 0 && <IconButton icon="trash" label="Effacer les notes choisies" danger onClick={() => { commit(clip.notes.filter((n) => !picked.has(n.id))); setPicked(new Set()); }} />}
        <button type="button" onClick={() => quantize()}>Quantifier</button>
        <IconButton icon="out" label="Dézoomer" onClick={() => setPx(Math.max(12, px / 1.4))} />
        <IconButton icon="in" label="Zoomer" onClick={() => setPx(Math.min(400, px * 1.4))} />
        <IconButton icon="close" label="Fermer le piano roll" onClick={() => studio.patch({ bottom: null, openClip: null })} />
      </header>
      <div class="piano-scroll" ref={scroller} tabIndex={0} onKeyDown={keydown} onScroll={() => { dirty.current = true; }}>
        <div style={{ width: `${width + KEYS_W}px`, height: `${128 * ROW + VELOCITY_H + TOP}px` }}>
          <div class="canvas-holder" style={{ width: `${size.w + KEYS_W}px`, height: `${size.h}px`, left: 0 }}>
            <canvas ref={canvas} role="img" aria-label="Notes du clip. Flèches : déplacer les notes choisies. Suppr : effacer."
              onPointerDown={(e) => { finger.current = touch.down(e); if (!finger.current) down(e); }} onPointerMove={(e) => { if (!touch.move(e)) move(e); }}
              onPointerUp={(e) => { if (!touch.up(e)) up(); }} onPointerCancel={(e) => { if (!touch.cancel(e)) up(); }}
              onPointerLeave={() => studio.pointAt(null)} onContextMenu={(e) => { if (finger.current) e.preventDefault(); else context(e); }} />
            <div class="playhead" ref={head} />
            <Cursors place="piano" toXY={(at) => {
              const el = scroller.current;
              if (!el || at.id !== clipId) return null;
              const x = KEYS_W + at.tick * pxPerTick - el.scrollLeft, y = TOP + (127 - at.y) * ROW - el.scrollTop;
              return x < KEYS_W || x > size.w + KEYS_W || y < TOP || y > size.h ? null : { x, y };
            }} />
          </div>
        </div>
      </div>
    </section>
  );
}
