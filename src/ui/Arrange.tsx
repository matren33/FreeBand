import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import * as cmd from '../model/commands';
import { newId } from '../model/ids';
import { EFFECT_LABELS, EFFECT_SPECS } from '../model/params';
import { PPQ, type AudioClip, type AutomationLane, type Clip, type Id, type Project, type Track } from '../model/schema';
import { clipEnd, clipTicks, formatPosition, projectEnd, secondsToTicks, snapTicks, ticksPerBar, ticksToSeconds } from '../model/time';
import type { Doing, Place } from '../p2p/live';
import { studio } from '../state/studio';
import { useSelect } from '../state/store';
import { drawArrange, laneY, LANE_H, LANE_PAD, layoutRows, LOOP_H, ROW_H, RULER_H, type Row } from './arrange-draw';
import { formatParam, fromUnit, IconButton, useFrame, useStudio } from './controls';
import { askRemoveTrack } from './confirm';
import { Icon, TrackIcon } from './icons';
import { newTrackItems, openMenu, pickSounds, trackMenu, type MenuContent } from './menu';
import { VolumeBar } from './Mixer';
import { Cursors, personColor } from './People';
import { openSheet } from './Phone';
import { tape } from './theme';
import { Position } from './TopBar';
import { usePhone, useTouch } from './touch';

/** Largeur saisissable autour d'un bord : 7 px à la souris, un bout de doigt au toucher. */
const reach = (touch: boolean): number => (touch ? 22 : 7);
const COARSE = matchMedia('(pointer: coarse)').matches;

type Drag =
  | { kind: 'move'; base: Project; ids: Id[]; grabbed: Clip; trackId: Id; tick: number; moved: boolean }
  | { kind: 'trim'; base: Project; id: Id; edge: 'start' | 'end'; /** Écart entre le doigt et le bord saisi : sans lui, le bord sauterait sous le doigt. */ offset: number }
  | { kind: 'fade'; base: Project; clip: AudioClip; side: 'in' | 'out' }
  | { kind: 'point'; base: Project; trackId: Id; lane: AutomationLane; pointId: Id; row: Row }
  | { kind: 'loop'; from: number }
  | { kind: 'seek' };

/** Endroit visé par un fichier qui survole l'arrangement. `track` est nul quand une piste sera créée. */
interface DropTarget { track: Id | null; tick: number; x: number; y: number; h: number; label: string }

const DOING: Partial<Record<Drag['kind'], Doing>> = { move: 'move', trim: 'trim', fade: 'trim', point: 'automation' };
let gesture = 0;

export function Arrange() {
  const project = useStudio((s) => s.preview?.workspace.project ?? s.ws.project);
  const annotations = useStudio((s) => s.preview?.workspace.annotations ?? s.ws.annotations);
  const lanes = useStudio((s) => s.lanes);
  const selected = useStudio((s) => s.clips);
  const track = useStudio((s) => s.track);
  const pxPerBeat = useStudio((s) => s.pxPerBeat);
  const assets = useStudio((s) => s.assets);
  const others = useSelect(studio.others, (s) => s.clips);
  const scroller = useRef<HTMLDivElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const drag = useRef<{ d: Drag; key: string; last?: PointerEvent; from: { x: number; y: number } } | null>(null);
  /** Lecture : la vue suit la tête, sauf si la personne vient de faire défiler ailleurs. */
  const follow = useRef(true);
  const pinched = useRef({ px: 1, tick: 0 });
  const phone = usePhone();
  const dirty = useRef(true);
  const probe = useRef<{ track: Id; x: number; y: number; value: number } | null>(null);
  const [size, setSize] = useState({ w: 800, h: 400 });
  const [target, setTarget] = useState<DropTarget | null>(null);

  const pxPerTick = pxPerBeat / PPQ;
  const tracks = useMemo(() => cmd.sortedTracks(project), [project]);
  const { rows, height } = useMemo(() => layoutRows(tracks, lanes), [tracks, lanes]);
  const contentW = Math.max(size.w, (projectEnd(project) + ticksPerBar(project.tempo) * 16) * pxPerTick);
  dirty.current = true;

  useLayoutEffect(() => {
    const el = scroller.current!;
    const measure = () => {
      const headers = el.querySelector<HTMLElement>('.headers')!.offsetWidth;
      setSize({ w: Math.max(50, el.clientWidth - headers), h: el.clientHeight });
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    void document.fonts?.ready.then(() => { dirty.current = true; });
    return () => ro.disconnect();
  }, []);

  useFrame(() => {
    const el = scroller.current!, cv = canvas.current!;
    const { playing } = studio.state;
    const x = studio.engine.position() * pxPerTick;
    if (!playing || (x >= el.scrollLeft && x <= el.scrollLeft + size.w * 0.92)) follow.current = true;
    edgeScroll();
    if (playing && follow.current && !drag.current && (x > el.scrollLeft + size.w * 0.92 || x < el.scrollLeft)) el.scrollLeft = Math.max(0, x - size.w * 0.08);
    const hx = x - el.scrollLeft;
    head.current!.style.transform = `translateX(${hx}px)`;
    head.current!.style.visibility = hx < -1 || hx > size.w ? 'hidden' : 'visible';
    if (!dirty.current) return;
    dirty.current = false;
    const dpr = devicePixelRatio || 1;
    const W = Math.round(size.w * dpr), H = Math.round(size.h * dpr);
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const g = cv.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawArrange({
      g, width: size.w, height: size.h, scrollX: el.scrollLeft, scrollY: el.scrollTop, pxPerTick, project, rows, selected, track, probe: probe.current, touch: phone || COARSE, others: new Map([...others].map(([id, color]) => [id, personColor({ color })])),
      annotations: Object.values(annotations), peaks: (sha) => studio.peaks.get(sha), asset: (sha) => assets[sha],
    });
  });

  const locate = (e: { clientX: number; clientY: number }) => {
    const r = canvas.current!.getBoundingClientRect(), el = scroller.current!;
    const px = e.clientX - r.left, py = e.clientY - r.top;
    const y = py - RULER_H + el.scrollTop;
    return { px, py, y, tick: Math.max(0, (px + el.scrollLeft) / pxPerTick), row: py > RULER_H ? rows.find((q) => y >= q.y && y < q.y + q.h) : undefined };
  };
  const snap = (tick: number, off: boolean) => snapTicks(tick, off ? 0 : studio.state.snap);

  /** Clip et zone visés : les bords servent à rogner, les petits carrés aux fondus. */
  const hit = (p: ReturnType<typeof locate>, touch = false): { clip: Clip; zone: 'body' | 'start' | 'end' | 'in' | 'out' } | null => {
    if (!p.row || p.y - p.row.y > ROW_H) return null;
    const { bpm } = project.tempo;
    const clip = [...p.row.track.clips].reverse().find((c) => p.tick >= c.start - 2 / pxPerTick && p.tick <= clipEnd(c, bpm) + 2 / pxPerTick);
    if (!clip) return null;
    const left = (p.tick - clip.start) * pxPerTick, right = (clipEnd(clip, bpm) - p.tick) * pxPerTick, top = p.y - p.row.y;
    // Au doigt, les bords ne se saisissent que sur un clip déjà choisi, assez large pour garder un milieu.
    if (touch && (!selected.has(clip.id) || left + right <= 60)) return { clip, zone: 'body' };
    const near = touch ? 14 : 7, edge = reach(touch);
    if (clip.kind === 'audio' && left + right > 40 && top > 14 && top < 28) {
      const px = (sec: number) => secondsToTicks(sec, bpm) * pxPerTick;
      if (Math.abs(left - Math.max(5, px(clip.fadeInSec))) < near) return { clip, zone: 'in' };
      if (Math.abs(right - Math.max(5, px(clip.fadeOutSec))) < near) return { clip, zone: 'out' };
    }
    if (left + right > 18) { if (left < edge) return { clip, zone: 'start' }; if (right < edge) return { clip, zone: 'end' }; }
    return { clip, zone: 'body' };
  };

  const begin = (e: PointerEvent, d: Drag) => {
    canvas.current!.setPointerCapture(e.pointerId);
    drag.current = { d, key: `drag-${++gesture}`, from: { x: e.clientX, y: e.clientY } };
    if (d.kind !== 'seek' && d.kind !== 'loop') studio.beginGesture(DOING[d.kind], cmd.findClip(project, 'id' in d ? d.id : 'clip' in d ? d.clip.id : '')?.track.id ?? ('trackId' in d ? d.trackId : null));
  };

  const down = (e: PointerEvent) => {
    if (e.button !== 0) return;
    scroller.current!.focus({ preventScroll: true });
    const p = locate(e), touch = e.pointerType === 'touch';
    if (p.py <= RULER_H) {
      const { loop } = project;
      if (touch) {
        // La bande de boucle est trop fine pour un doigt : ses deux bouts se saisissent sur toute la hauteur de la règle.
        const [a, b] = [loop.start, loop.end].map((t) => Math.abs(t - p.tick) * pxPerTick) as [number, number];
        if (loop.enabled && Math.min(a, b) < 16) { begin(e, { kind: 'loop', from: a < b ? loop.end : loop.start }); return; }
      } else if (p.py <= LOOP_H) { begin(e, { kind: 'loop', from: snap(p.tick, e.altKey) }); return; }
      const near = Object.values(annotations).find((a) => Math.abs((a.tick - p.tick) * pxPerTick) < 6 && p.py > RULER_H - 12);
      if (near) { studio.seek(near.tick); studio.patch({ side: 'comments' }); return; }
      studio.seek(snap(p.tick, e.altKey));
      begin(e, { kind: 'seek' });
      return;
    }
    if (!p.row) return;
    const { row } = p;
    const base = project;
    if (row.lane && p.y >= row.lane.y) {
      const { target, spec } = row.lane;
      const lane = row.track.automation.find((l) => l.id === target) ?? { id: target, enabled: true, points: [] };
      const near = lane.points.find((q) => Math.hypot((q.tick - p.tick) * pxPerTick, laneY(q.value, spec, row.lane!.y) - p.y) < (touch ? 22 : 9));
      studio.patch({ track: row.track.id });
      if (near && e.altKey) { studio.edit((q) => cmd.setAutomation(q, row.track.id, { ...lane, points: lane.points.filter((x) => x !== near) })); return; }
      if (near && e.shiftKey) { studio.edit((q) => cmd.setAutomation(q, row.track.id, { ...lane, points: lane.points.map((x) => (x === near ? { ...x, curve: x.curve === 'hold' ? 'linear' : 'hold' } : x)) })); return; }
      const point = near ?? { id: newId('pt'), tick: snap(p.tick, false), value: 0, curve: 'linear' as const };
      begin(e, { kind: 'point', base, trackId: row.track.id, lane: { ...lane, points: [...lane.points.filter((x) => x.id !== point.id), point] }, pointId: point.id, row });
      move(e);
      return;
    }
    const h = hit(p, touch);
    studio.patch({ track: row.track.id });
    if (!h) { studio.patch({ clips: new Set() }); studio.seek(snap(p.tick, e.altKey)); return; }
    const already = selected.has(h.clip.id);
    if (e.shiftKey) { const next = new Set(selected); if (already) next.delete(h.clip.id); else next.add(h.clip.id); studio.patch({ clips: next }); return; }
    if (!already) studio.patch({ clips: new Set([h.clip.id]) });
    if (studio.state.preview) return;
    if (h.zone === 'start' || h.zone === 'end') begin(e, { kind: 'trim', base, id: h.clip.id, edge: h.zone, offset: p.tick - (h.zone === 'start' ? h.clip.start : clipEnd(h.clip, project.tempo.bpm)) });
    else if ((h.zone === 'in' || h.zone === 'out') && h.clip.kind === 'audio') begin(e, { kind: 'fade', base, clip: h.clip, side: h.zone });
    else begin(e, { kind: 'move', base, ids: already ? [...selected] : [h.clip.id], grabbed: h.clip, trackId: row.track.id, tick: p.tick, moved: false });
  };

  const place = (p: ReturnType<typeof locate>): Place | null => {
    const tick = Math.round(p.tick);
    // Règle : pas de piste, une fraction de sa hauteur.
    if (p.py <= RULER_H) return { in: 'arrange', id: '', tick, y: Math.round((p.py / RULER_H) * 100) / 100 };
    return p.row ? { in: 'arrange', id: p.row.track.id, tick, y: Math.round(((p.y - p.row.y) / p.row.h) * 100) / 100 } : null;
  };
  const toXY = (at: Place) => {
    const el = scroller.current;
    const row = at.id ? rows.find((r) => r.track.id === at.id) : null;
    if (!el || (at.id && !row)) return null;
    const x = at.tick * pxPerTick - el.scrollLeft, y = row ? RULER_H + row.y + Math.min(1, at.y) * row.h - el.scrollTop : at.y * RULER_H;
    return x < 0 || x > size.w || y > size.h || (row && y < RULER_H) ? null : { x, y };
  };

  /** Valeur sous le pointeur : celle du point visé ou tenu, sinon celle qu'un clic poserait. */
  const sense = (p: ReturnType<typeof locate>) => {
    const d = drag.current?.d, held = d?.kind === 'point' ? d.row : undefined;
    const row = held ?? (d ? undefined : p.row);
    const old = probe.current;
    if (row?.lane && (held || p.y >= row.lane.y)) {
      const { spec, y } = row.lane;
      const near = held ? undefined : row.track.automation.find((l) => l.id === row.lane!.target)?.points.find((q) => Math.hypot((q.tick - p.tick) * pxPerTick, laneY(q.value, spec, y) - p.y) < 9);
      const value = near?.value ?? Math.round(fromUnit(1 - (p.y - y - LANE_PAD) / (LANE_H - 2 * LANE_PAD), spec) * 1000) / 1000;
      probe.current = { track: row.track.id, x: near ? near.tick * pxPerTick - scroller.current!.scrollLeft : p.px, y: p.y, value };
    } else probe.current = null;
    if (old || probe.current) dirty.current = true;
  };

  const move = (e: PointerEvent) => {
    const p = locate(e);
    studio.pointAt(place(p));
    sense(p);
    const current = drag.current;
    if (!current) {
      const h = p.py > RULER_H ? hit(p) : null;
      canvas.current!.style.cursor = !h ? (p.row?.lane && p.y >= p.row.lane.y ? 'crosshair' : 'default') : h.zone === 'body' ? 'grab' : h.zone === 'in' || h.zone === 'out' ? 'pointer' : 'ew-resize';
      return;
    }
    current.last = e;
    const { d, key } = current;
    const bpm = project.tempo.bpm;
    switch (d.kind) {
      case 'seek': studio.seek(snap(p.tick, e.altKey)); break;
      case 'loop': {
        const to = snap(p.tick, e.altKey);
        const [start, end] = [Math.min(d.from, to), Math.max(d.from, to)];
        if (end - start >= PPQ / 4) studio.edit((q) => ({ ...q, loop: { enabled: true, start, end } }), key);
        break;
      }
      case 'move': {
        if (!d.moved && Math.abs(p.tick - d.tick) * pxPerTick < 4 && p.row?.track.id === d.trackId) break;
        d.moved = true;
        const start = snap(d.grabbed.start + p.tick - d.tick, e.altKey);
        const delta = Math.max(start - d.grabbed.start, -Math.min(...d.ids.map((id) => cmd.findClip(d.base, id)?.clip.start ?? 0)));
        const over = d.ids.length === 1 && p.row ? p.row.track.id : null;
        studio.editFrom(d.base, (base) => d.ids.reduce((q, id) => {
          const f = cmd.findClip(d.base, id);
          return f ? cmd.moveClip(q, id, f.clip.start + delta, over ?? f.track.id) : q;
        }, base), key);
        break;
      }
      case 'trim': studio.editFrom(d.base, (base) => cmd.trimClip(base, d.id, d.edge, snap(p.tick - d.offset, e.altKey)), key); break;
      case 'fade': {
        const at = ticksToSeconds(p.tick - d.clip.start, bpm);
        const sec = Math.round(Math.min(d.clip.durationSec, Math.max(0, d.side === 'in' ? at : d.clip.durationSec - at)) * 1000) / 1000;
        studio.editFrom(d.base, (base) => cmd.updateClip<AudioClip>(base, d.clip.id, (c) => ({ ...c, [d.side === 'in' ? 'fadeInSec' : 'fadeOutSec']: sec < 0.01 ? 0 : sec })), key);
        break;
      }
      case 'point': {
        const { spec, y } = d.row.lane!;
        const value = Math.round(fromUnit(1 - (p.y - y - LANE_PAD) / (LANE_H - 2 * LANE_PAD), spec) * 1000) / 1000;
        const points = d.lane.points.map((q) => (q.id === d.pointId ? { ...q, tick: Math.round(snap(p.tick, e.altKey)), value } : q));
        studio.editFrom(d.base, (base) => cmd.setAutomation(base, d.trackId, { ...d.lane, points }), key);
        break;
      }
    }
  };
  /** Un clip tenu près d'un bord fait avancer la vue : l'écran d'un téléphone ne montre que quelques mesures. */
  function edgeScroll(): void {
    const e = drag.current?.last;
    if (!e || e.pointerType !== 'touch' || !['move', 'trim', 'loop', 'seek'].includes(drag.current!.d.kind)) return;
    const el = scroller.current!, r = canvas.current!.getBoundingClientRect(), zone = 34;
    // Seulement si le doigt va vers ce bord : saisir un clip déjà au bord ne fait rien bouger.
    const pull = (at: number, began: number, from: number, to: number) => (at < from + zone && at < began - 6 ? at - from - zone : at > to - zone && at > began + 6 ? at - to + zone : 0) / 4;
    const began = drag.current!.from;
    const dx = pull(e.clientX, began.x, r.left, r.right), dy = drag.current!.d.kind === 'move' ? pull(e.clientY, began.y, r.top + RULER_H, r.bottom) : 0;
    const before = [el.scrollLeft, el.scrollTop];
    el.scrollLeft += Math.max(-9, Math.min(9, dx)); el.scrollTop += Math.max(-7, Math.min(7, dy));
    if (el.scrollLeft !== before[0] || el.scrollTop !== before[1]) move(e);
  }
  const up = () => { if (drag.current) { drag.current = null; studio.endGesture(); } };

  const double = (e: MouseEvent) => {
    const p = locate(e);
    if (!p.row || p.y - p.row.y > ROW_H || studio.state.preview) return;
    const h = hit(p);
    if (h?.clip.kind === 'midi') studio.openPiano(h.clip.id);
    else if (!h && p.row.track.kind === 'instrument') studio.addMidiClip(p.row.track.id, p.tick);
  };

  const zoom = (factor: number, anchorPx: number) => zoomTo(pxPerBeat * factor, (scroller.current!.scrollLeft + anchorPx) / pxPerTick, anchorPx);
  const zoomTo = (wanted: number, tick: number, anchorPx: number) => {
    const el = scroller.current!;
    const next = Math.min(400, Math.max(3, wanted));
    studio.patch({ pxPerBeat: next });
    requestAnimationFrame(() => { el.scrollLeft = (tick * next) / PPQ - anchorPx; });
  };
  useEffect(() => {
    const el = scroller.current!;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoom(Math.exp(-e.deltaY * 0.0025), e.clientX - canvas.current!.getBoundingClientRect().left);
    };
    // `passive: false` : sinon Ctrl + molette zoome toute la page.
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  });

  const aim = (e: DragEvent): DropTarget => {
    const el = scroller.current!, p = locate(e);
    // Sur les en-têtes de piste, il n'y a pas de position : la tête de lecture en donne une.
    const tick = Math.round(snap(p.px < 0 ? studio.engine.position() : p.tick, e.altKey));
    const x = tick * pxPerTick - el.scrollLeft, at = `mesure ${formatPosition(tick, project.tempo)}`;
    if (p.row?.track.kind === 'audio') return { track: p.row.track.id, tick, x, y: RULER_H + p.row.y - el.scrollTop, h: ROW_H, label: `${p.row.track.name}, ${at}` };
    return { track: null, tick, x, y: Math.max(RULER_H, Math.min(RULER_H + height - el.scrollTop, size.h - ROW_H)), h: ROW_H, label: `Nouvelle piste, ${at}` };
  };
  const over = (e: DragEvent) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    const next = aim(e);
    if (!target || next.x !== target.x || next.y !== target.y || next.label !== target.label) setTarget(next);
  };
  const leave = (e: DragEvent) => { if (!(e.currentTarget as Element).contains(e.relatedTarget as Node | null)) setTarget(null); };
  const drop = (e: DragEvent) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    setTarget(null);
    const at = aim(e);
    studio.importDropped([...e.dataTransfer.files], at.track, at.tick);
  };

  const clipMenu = (clip: Clip, tick: number): MenuContent => {
    const many = studio.state.clips.size > 1;
    const seconds = ticksToSeconds(clipTicks(clip, project.tempo.bpm), project.tempo.bpm).toFixed(2).replace('.', ',');
    return {
      title: many ? `${studio.state.clips.size} clips` : clip.name || 'Clip',
      ...(many ? {} : { detail: `${clip.kind === 'audio' ? 'Son' : `Motif, ${clip.notes.length} notes`}, ${seconds} s, mesure ${formatPosition(clip.start, project.tempo)}` }),
      items: [
        clip.kind === 'midi' && !many && { label: 'Éditer les notes', hint: 'Double-clic', run: () => studio.openPiano(clip.id) },
        { label: 'Scinder ici', run: () => studio.splitSelection(tick) },
        { label: 'Dupliquer', hint: 'Ctrl+D', run: () => studio.duplicateSelection() },
        { label: 'Copier', hint: 'Ctrl+C', run: () => studio.copySelection() },
        null,
        { label: clip.muted ? 'Rétablir le son' : 'Rendre muet', run: () => { const ids = [...studio.state.clips]; studio.edit((p) => ids.reduce((q, id) => cmd.updateClip(q, id, (c) => ({ ...c, muted: !clip.muted })), p)); } },
        !many && { label: 'Lire ce clip en boucle', run: () => { studio.edit((p) => ({ ...p, loop: { enabled: true, start: clip.start, end: Math.round(clipEnd(clip, p.tempo.bpm)) } })); studio.seek(clip.start); if (!studio.state.playing) void studio.play(); } },
        null,
        { label: 'Supprimer', hint: 'Suppr', danger: true, run: () => studio.deleteSelection() },
      ],
    };
  };
  const playFrom = (tick: number) => ({ label: 'Lire à partir d\'ici', run: () => { studio.seek(tick); if (!studio.state.playing) void studio.play(); } });
  const paste = (tick: number, onto: Id | null) => ({ label: 'Coller ici', disabled: !studio.canPaste, run: () => studio.paste(tick, onto) });

  const context = (e: MouseEvent) => {
    // Un appui long au doigt commence un glisser avant d'ouvrir le menu.
    up();
    if (e.target !== canvas.current) {
      if (e.target !== scroller.current) return;
      const f = cmd.findClip(project, [...selected][0] ?? ''), t = cmd.findTrack(project, track ?? '');
      if (f) openMenu(e, clipMenu(f.clip, studio.engine.position())); else if (t) openMenu(e, trackMenu(t));
      return;
    }
    const p = locate(e), tick = Math.round(snap(p.tick, false)), where = `Mesure ${formatPosition(tick, project.tempo)}`;
    if (p.py <= RULER_H) {
      const { loop } = project;
      const setLoop = (start: number, end: number) => studio.edit((q) => ({ ...q, loop: { enabled: true, start, end } }));
      const bar = ticksPerBar(project.tempo);
      openMenu(e, { title: where, detail: 'Règle', items: [
        playFrom(tick),
        { label: 'Placer la tête de lecture ici', run: () => studio.seek(tick) },
        { label: 'Commenter ici', run: () => { studio.seek(tick); studio.patch({ side: 'comments' }); } },
        null,
        { label: 'Début de la boucle ici', run: () => setLoop(tick, loop.end > tick ? loop.end : tick + bar) },
        { label: 'Fin de la boucle ici', disabled: tick === 0, run: () => setLoop(loop.start < tick ? loop.start : Math.max(0, tick - bar), tick) },
        { label: loop.enabled ? 'Désactiver la boucle' : 'Activer la boucle', hint: 'L', run: () => studio.edit((q) => ({ ...q, loop: { ...q.loop, enabled: !q.loop.enabled } })) },
      ] });
      return;
    }
    if (!p.row) {
      openMenu(e, { title: 'Arrangement', detail: where, items: [
        { label: 'Importer un son ici…', run: () => pickSounds(null, tick) }, ...newTrackItems(), null, playFrom(tick), paste(tick, null),
      ] });
      return;
    }
    const { row } = p, t = row.track;
    studio.patch({ track: t.id });
    if (row.lane && p.y >= row.lane.y) {
      const { target: id, spec } = row.lane;
      const lane = t.automation.find((l) => l.id === id) ?? { id, enabled: true, points: [] };
      const near = lane.points.find((q) => Math.hypot((q.tick - p.tick) * pxPerTick, laneY(q.value, spec, row.lane!.y) - p.y) < 9);
      const points = (next: AutomationLane['points']) => studio.edit((q) => cmd.setAutomation(q, t.id, { ...lane, points: next }));
      openMenu(e, { title: `Automation : ${spec.label}`, detail: near ? `Point, ${formatParam(near.value, spec)}` : t.name, items: near ? [
        { label: near.curve === 'hold' ? 'Passer en rampe' : 'Passer en palier', hint: 'Maj + clic', run: () => points(lane.points.map((x) => (x === near ? { ...x, curve: x.curve === 'hold' ? 'linear' : 'hold' } : x))) },
        { label: 'Effacer le point', hint: 'Alt + clic', danger: true, run: () => points(lane.points.filter((x) => x !== near)) },
      ] : [
        { label: 'Poser un point ici', hint: 'Clic', run: () => points([...lane.points, { id: newId('pt'), tick, value: Math.round(fromUnit(1 - (p.y - row.lane!.y - LANE_PAD) / (LANE_H - 2 * LANE_PAD), spec) * 1000) / 1000, curve: 'linear' }]) },
        { label: 'Masquer l\'automation', run: () => studio.patch({ lanes: { ...studio.state.lanes, [t.id]: undefined } }) },
        { label: 'Effacer tous les points', danger: true, disabled: !lane.points.length, run: () => points([]) },
      ] });
      return;
    }
    const h = hit(p);
    if (h) {
      if (!selected.has(h.clip.id)) studio.patch({ clips: new Set([h.clip.id]) });
      openMenu(e, clipMenu(h.clip, p.tick));
      return;
    }
    openMenu(e, { title: t.name, detail: where, items: [
      t.kind === 'audio' && { label: 'Importer un son ici…', run: () => pickSounds(t.id, tick) },
      t.kind === 'instrument' && { label: 'Nouveau motif ici', hint: 'Double-clic', run: () => studio.addMidiClip(t.id, tick) },
      paste(tick, t.id),
      playFrom(tick),
      null,
      { label: 'Réglages et effets', run: () => studio.patch({ side: 'track' }) },
      { label: 'Supprimer la piste…', danger: true, run: () => askRemoveTrack(t) },
    ] });
  };

  const touch = useTouch(canvas, {
    grab: (e) => {
      const p = locate(e);
      const near = p.row?.lane && p.y >= p.row.lane.y && p.row.track.automation.find((l) => l.id === p.row!.lane!.target)?.points.some((q) => Math.hypot((q.tick - p.tick) * pxPerTick, laneY(q.value, p.row!.lane!.spec, p.row!.lane!.y) - p.y) < 22);
      const h = hit(p, true);
      if (p.py > RULER_H && !near && (!h || h.zone === 'body' || studio.state.preview)) return false;
      down(e);
      return !!drag.current;
    },
    tap: (e, twice) => { if (twice) double(e); else { down(e); up(); } },
    hold: (e) => {
      const p = locate(e);
      if (!hit(p, true) || studio.state.preview) { context(e); return false; }
      down(e);
      return !!drag.current;
    },
    drag: move,
    drop: up,
    pinch: (ratio, clientX) => {
      const anchor = clientX - canvas.current!.getBoundingClientRect().left;
      if (ratio === null) pinched.current = { px: pxPerBeat, tick: (scroller.current!.scrollLeft + anchor) / pxPerTick };
      else zoomTo(pinched.current.px * ratio, pinched.current.tick, anchor);
    },
  });
  const finger = useRef(false);

  return (
    <section class="arrange-wrap" aria-label="Arrangement">
      <div class="arrange" ref={scroller} tabIndex={0} onScroll={() => { dirty.current = true; }} onDragOver={over} onDragLeave={leave} onDrop={drop}
        onContextMenu={(e) => { if (finger.current && e.target === canvas.current) e.preventDefault(); else context(e); }}>
        <div class="arrange-grid" style={{ height: `${RULER_H + height + 120}px` }}>
          <div class="headers">
            <div class="corner" style={{ height: `${RULER_H}px` }}>
              {phone ? <Position /> : <>
                <span>{project.tracks.length} pistes</span>
                <IconButton icon="out" label="Dézoomer" onClick={() => zoom(1 / 1.4, size.w / 2)} />
                <IconButton icon="in" label="Zoomer" onClick={() => zoom(1.4, size.w / 2)} />
              </>}
            </div>
            {rows.map((r) => (phone ? <PhoneHeader key={r.track.id} row={r} active={r.track.id === track} /> : <Header key={r.track.id} row={r} active={r.track.id === track} />))}
            {phone ? <button type="button" class="phone-add" onClick={() => openSheet('add')}><Icon name="plus" />Piste</button> : <div class="add-track">
              <button type="button" onClick={() => studio.addTrack('audio')}><TrackIcon track={{ kind: 'audio' }} />Audio</button>
              <button type="button" onClick={() => studio.addTrack('instrument')}><TrackIcon track={{ kind: 'instrument' }} />Instrument</button>
              <button type="button" onClick={() => studio.addTrack('bus')}><TrackIcon track={{ kind: 'bus' }} />Bus</button>
              <button type="button" class="wide" title="Importer des fichiers audio sur de nouvelles pistes, à la tête de lecture" onClick={() => pickSounds(null, studio.engine.position())}>Importer un son</button>
            </div>}
          </div>
          <div style={{ width: `${contentW}px` }}>
            <div class="canvas-holder" ref={holder} style={{ width: `${size.w}px`, height: `${size.h}px` }}>
              <canvas ref={canvas} role="img" aria-label="Arrangement des clips. Les réglages du clip choisi sont dans le panneau Piste."
                onPointerDown={(e) => { finger.current = touch.down(e); if (!finger.current) down(e); }} onPointerMove={(e) => { if (!touch.move(e)) move(e); }}
                onPointerUp={(e) => { if (!touch.up(e)) up(); }} onPointerCancel={(e) => { if (e.pointerType === 'touch' && !drag.current) follow.current = false; if (!touch.cancel(e)) up(); }} onPointerLeave={() => { studio.pointAt(null); probe.current = null; dirty.current = true; }} onDblClick={(e) => { if (!finger.current) double(e); }} />
              <div class="playhead" ref={head} />
              <Cursors place="arrange" toXY={toXY} />
              {target && <>
                <div class="drop-row" style={{ top: `${target.y}px`, height: `${target.h}px` }} />
                <div class="drop-line" style={{ left: `${target.x}px`, top: `${target.y}px`, height: `${target.h}px` }} />
                <p class="drop-label" role="status" style={{ top: `${target.y + 8}px`, left: `${Math.max(8, Math.min(target.x + 8, size.w - 230))}px` }}>{target.label}</p>
              </>}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/** Téléphone : un appui choisit la piste, un second ouvre ses réglages. */
function PhoneHeader({ row, active }: { row: Row; active: boolean }) {
  const t = row.track, color = tape(t.color);
  const press = () => { if (active) openSheet('track'); else studio.patch({ track: t.id }); };
  return (
    <div class={`header${active ? ' active' : ''}`} style={{ height: `${row.h}px` }} onContextMenu={(e) => openMenu(e, trackMenu(t))}>
      <span class="tape" style={{ background: color }} />
      <div class="header-main" onClick={press}>
        <TrackIcon track={t} color={color} />
        <button type="button" class="name" style={{ color }} aria-label={`${t.name}. ${active ? 'Ouvrir les réglages' : 'Choisir la piste'}`} onClick={(e) => { e.stopPropagation(); press(); }}>{t.name}</button>
        <div class="header-buttons">
          <button type="button" class="fx" aria-label={`Effets de ${t.name}`} onClick={(e) => { e.stopPropagation(); studio.patch({ track: t.id, side: null, bottom: 'effects' }); }}>{t.effects.length ? `${t.effects.length} Fx` : '+ Fx'}</button>
          {t.mute && <button type="button" class="toggle" aria-pressed={true} aria-label={`Rétablir ${t.name}`} onClick={(e) => { e.stopPropagation(); studio.edit((p) => cmd.updateTrack(p, t.id, { mute: false })); }}>M</button>}
          {t.solo && <button type="button" class="toggle" aria-pressed={true} aria-label={`Ne plus isoler ${t.name}`} onClick={(e) => { e.stopPropagation(); studio.edit((p) => cmd.updateTrack(p, t.id, { solo: false })); }}>S</button>}
        </div>
        <VolumeBar track={t} />
      </div>
      {row.lane && <LaneSelect row={row} />}
    </div>
  );
}

function Header({ row, active }: { row: Row; active: boolean }) {
  const t = row.track;
  const recording = useStudio((s) => s.recording && s.track === t.id), rack = useStudio((s) => s.bottom === 'effects' && s.track === t.id);
  const set = (p: Partial<Track>, key = '') => studio.edit((q) => cmd.updateTrack(q, t.id, p), key);
  return (
    <div class={`header${active ? ' active' : ''}`} style={{ height: `${row.h}px` }} onPointerDown={() => studio.patch({ track: t.id })} onContextMenu={(e) => openMenu(e, trackMenu(t))}>
      <span class="tape" style={{ background: tape(t.color) }} />
      <div class="header-main">
        <TrackIcon track={t} color={tape(t.color)} />
        <button type="button" class="name" onClick={() => studio.patch({ track: t.id, side: 'track' })}>{t.name}</button>
        <div class="header-buttons">
          <button type="button" class="toggle" aria-pressed={t.mute} aria-label={`Couper ${t.name}`} title="Couper (mute)" onClick={() => set({ mute: !t.mute })}>M</button>
          <button type="button" class="toggle" aria-pressed={t.solo} aria-label={`Isoler ${t.name}`} title="Isoler (solo)" onClick={() => set({ solo: !t.solo })}>S</button>
          <button type="button" class="toggle" aria-pressed={rack} aria-label={`Effets de ${t.name}`} title="Effets (E)" onPointerDown={(e) => e.stopPropagation() /* Sinon la piste est choisie avant le clic, qui croit son rack déjà ouvert. */} onClick={() => studio.patch({ track: t.id, bottom: rack ? null : 'effects' })}>Fx</button>
          <IconButton icon="curve" label="Automation" active={!!row.lane} onClick={() => studio.patch({ lanes: { ...studio.state.lanes, [t.id]: row.lane ? undefined : 'volume' } })} />
        </div>
        <VolumeBar track={t} />
        {recording && <span class="rec-label">Enregistrement</span>}
      </div>
      {row.lane && <LaneSelect row={row} />}
    </div>
  );
}

function LaneSelect({ row }: { row: Row }) {
  const t = row.track;
  return (
        <div class="lane-head" style={{ height: `${LANE_H}px` }}>
          <select aria-label="Paramètre automatisé" value={row.lane!.target} onChange={(e) => studio.patch({ lanes: { ...studio.state.lanes, [t.id]: e.currentTarget.value } })}>
            <option value="volume">Volume</option>
            <option value="pan">Panoramique</option>
            {cmd.sortedEffects(t.effects).map((fx) => (
              <optgroup key={fx.id} label={EFFECT_LABELS[fx.type]}>
                {Object.entries(EFFECT_SPECS[fx.type]).filter(([, s]) => s.automatable).map(([k, s]) => <option key={k} value={`fx:${fx.id}:${k}`}>{s.label}</option>)}
              </optgroup>
            ))}
          </select>
        </div>
  );
}
