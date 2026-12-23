import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import * as cmd from '../model/commands';
import { newId } from '../model/ids';
import { EFFECT_LABELS, EFFECT_SPECS } from '../model/params';
import { PPQ, type AudioClip, type AutomationLane, type Clip, type Id, type Project, type Track } from '../model/schema';
import { clipEnd, projectEnd, secondsToTicks, snapTicks, ticksPerBar, ticksToSeconds } from '../model/time';
import { studio } from '../state/studio';
import { drawArrange, laneY, LANE_H, LANE_PAD, layoutRows, LOOP_H, ROW_H, RULER_H, type Row } from './arrange-draw';
import { fromUnit, IconButton, Meter, useFrame, useStudio } from './controls';
import { tape } from './theme';

type Drag =
  | { kind: 'move'; base: Project; ids: Id[]; grabbed: Clip; trackId: Id; tick: number; moved: boolean }
  | { kind: 'trim'; base: Project; id: Id; edge: 'start' | 'end' }
  | { kind: 'fade'; base: Project; clip: AudioClip; side: 'in' | 'out' }
  | { kind: 'point'; base: Project; trackId: Id; lane: AutomationLane; pointId: Id; row: Row }
  | { kind: 'loop'; from: number }
  | { kind: 'seek' };

let gesture = 0;

export function Arrange() {
  const project = useStudio((s) => s.preview?.workspace.project ?? s.ws.project);
  const annotations = useStudio((s) => s.preview?.workspace.annotations ?? s.ws.annotations);
  const lanes = useStudio((s) => s.lanes);
  const selected = useStudio((s) => s.clips);
  const track = useStudio((s) => s.track);
  const pxPerBeat = useStudio((s) => s.pxPerBeat);
  const assets = useStudio((s) => s.assets);
  const scroller = useRef<HTMLDivElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const drag = useRef<{ d: Drag; key: string } | null>(null);
  const dirty = useRef(true);
  const [size, setSize] = useState({ w: 800, h: 400 });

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
    if (playing && !drag.current && (x > el.scrollLeft + size.w * 0.92 || x < el.scrollLeft)) el.scrollLeft = Math.max(0, x - size.w * 0.08);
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
      g, width: size.w, height: size.h, scrollX: el.scrollLeft, scrollY: el.scrollTop, pxPerTick, project, rows, selected, track,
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
  const hit = (p: ReturnType<typeof locate>): { clip: Clip; zone: 'body' | 'start' | 'end' | 'in' | 'out' } | null => {
    if (!p.row || p.y - p.row.y > ROW_H) return null;
    const { bpm } = project.tempo;
    const clip = [...p.row.track.clips].reverse().find((c) => p.tick >= c.start - 2 / pxPerTick && p.tick <= clipEnd(c, bpm) + 2 / pxPerTick);
    if (!clip) return null;
    const left = (p.tick - clip.start) * pxPerTick, right = (clipEnd(clip, bpm) - p.tick) * pxPerTick, top = p.y - p.row.y;
    if (clip.kind === 'audio' && left + right > 40 && top > 14 && top < 28) {
      const px = (sec: number) => secondsToTicks(sec, bpm) * pxPerTick;
      if (Math.abs(left - Math.max(5, px(clip.fadeInSec))) < 7) return { clip, zone: 'in' };
      if (Math.abs(right - Math.max(5, px(clip.fadeOutSec))) < 7) return { clip, zone: 'out' };
    }
    if (left + right > 18) { if (left < 7) return { clip, zone: 'start' }; if (right < 7) return { clip, zone: 'end' }; }
    return { clip, zone: 'body' };
  };

  const begin = (e: PointerEvent, d: Drag) => {
    canvas.current!.setPointerCapture(e.pointerId);
    drag.current = { d, key: `drag-${++gesture}` };
    if (d.kind !== 'seek' && d.kind !== 'loop') studio.beginGesture();
  };

  const down = (e: PointerEvent) => {
    if (e.button !== 0) return;
    scroller.current!.focus({ preventScroll: true });
    const p = locate(e);
    if (p.py <= RULER_H) {
      if (p.py <= LOOP_H) { begin(e, { kind: 'loop', from: snap(p.tick, e.altKey) }); return; }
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
      const near = lane.points.find((q) => Math.hypot((q.tick - p.tick) * pxPerTick, laneY(q.value, spec, row.lane!.y) - p.y) < 9);
      studio.patch({ track: row.track.id });
      if (near && e.altKey) { studio.edit((q) => cmd.setAutomation(q, row.track.id, { ...lane, points: lane.points.filter((x) => x !== near) })); return; }
      if (near && e.shiftKey) { studio.edit((q) => cmd.setAutomation(q, row.track.id, { ...lane, points: lane.points.map((x) => (x === near ? { ...x, curve: x.curve === 'hold' ? 'linear' : 'hold' } : x)) })); return; }
      const point = near ?? { id: newId('pt'), tick: snap(p.tick, false), value: 0, curve: 'linear' as const };
      begin(e, { kind: 'point', base, trackId: row.track.id, lane: { ...lane, points: [...lane.points.filter((x) => x.id !== point.id), point] }, pointId: point.id, row });
      move(e);
      return;
    }
    const h = hit(p);
    studio.patch({ track: row.track.id });
    if (!h) { studio.patch({ clips: new Set() }); studio.seek(snap(p.tick, e.altKey)); return; }
    const already = selected.has(h.clip.id);
    if (e.shiftKey) { const next = new Set(selected); if (already) next.delete(h.clip.id); else next.add(h.clip.id); studio.patch({ clips: next }); return; }
    if (!already) studio.patch({ clips: new Set([h.clip.id]) });
    if (studio.state.preview) return;
    if (h.zone === 'start' || h.zone === 'end') begin(e, { kind: 'trim', base, id: h.clip.id, edge: h.zone });
    else if ((h.zone === 'in' || h.zone === 'out') && h.clip.kind === 'audio') begin(e, { kind: 'fade', base, clip: h.clip, side: h.zone });
    else begin(e, { kind: 'move', base, ids: already ? [...selected] : [h.clip.id], grabbed: h.clip, trackId: row.track.id, tick: p.tick, moved: false });
  };

  const move = (e: PointerEvent) => {
    const p = locate(e);
    const current = drag.current;
    if (!current) {
      const h = p.py > RULER_H ? hit(p) : null;
      canvas.current!.style.cursor = !h ? (p.row?.lane && p.y >= p.row.lane.y ? 'crosshair' : 'default') : h.zone === 'body' ? 'grab' : h.zone === 'in' || h.zone === 'out' ? 'pointer' : 'ew-resize';
      return;
    }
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
        studio.edit(() => d.ids.reduce((q, id) => {
          const f = cmd.findClip(d.base, id);
          return f ? cmd.moveClip(q, id, f.clip.start + delta, over ?? f.track.id) : q;
        }, d.base), key);
        break;
      }
      case 'trim': studio.edit(() => cmd.trimClip(d.base, d.id, d.edge, snap(p.tick, e.altKey)), key); break;
      case 'fade': {
        const at = ticksToSeconds(p.tick - d.clip.start, bpm);
        const sec = Math.round(Math.min(d.clip.durationSec, Math.max(0, d.side === 'in' ? at : d.clip.durationSec - at)) * 1000) / 1000;
        studio.edit(() => cmd.updateClip<AudioClip>(d.base, d.clip.id, (c) => ({ ...c, [d.side === 'in' ? 'fadeInSec' : 'fadeOutSec']: sec < 0.01 ? 0 : sec })), key);
        break;
      }
      case 'point': {
        const { spec, y } = d.row.lane!;
        const value = Math.round(fromUnit(1 - (p.y - y - LANE_PAD) / (LANE_H - 2 * LANE_PAD), spec) * 1000) / 1000;
        const points = d.lane.points.map((q) => (q.id === d.pointId ? { ...q, tick: Math.round(snap(p.tick, e.altKey)), value } : q));
        studio.edit(() => cmd.setAutomation(d.base, d.trackId, { ...d.lane, points }), key);
        break;
      }
    }
  };
  const up = () => { if (drag.current) { drag.current = null; studio.endGesture(); } };

  const double = (e: MouseEvent) => {
    const p = locate(e);
    if (!p.row || p.y - p.row.y > ROW_H || studio.state.preview) return;
    const h = hit(p);
    if (h?.clip.kind === 'midi') studio.openPiano(h.clip.id);
    else if (!h && p.row.track.kind === 'instrument') studio.addMidiClip(p.row.track.id, p.tick);
  };

  const zoom = (factor: number, anchorPx: number) => {
    const el = scroller.current!;
    const next = Math.min(400, Math.max(3, pxPerBeat * factor));
    const tick = (el.scrollLeft + anchorPx) / pxPerTick;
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

  const drop = (e: DragEvent) => {
    e.preventDefault();
    const files = [...(e.dataTransfer?.files ?? [])];
    if (!files.length) return;
    const p = locate(e);
    const zip = files.find((f) => f.name.endsWith('.zip'));
    if (zip) void studio.importArchive(zip);
    else void studio.importFiles(files, p.row?.track.id ?? null, snap(p.tick, false));
  };

  return (
    <section class="arrange-wrap" aria-label="Arrangement">
      <div class="arrange" ref={scroller} tabIndex={0} onScroll={() => { dirty.current = true; }} onDragOver={(e) => e.preventDefault()} onDrop={drop}>
        <div class="arrange-grid" style={{ height: `${RULER_H + height + 64}px` }}>
          <div class="headers">
            <div class="corner" style={{ height: `${RULER_H}px` }}>
              <span>{project.tracks.length} pistes</span>
              <IconButton icon="out" label="Dézoomer" onClick={() => zoom(1 / 1.4, size.w / 2)} />
              <IconButton icon="in" label="Zoomer" onClick={() => zoom(1.4, size.w / 2)} />
            </div>
            {rows.map((r) => <Header key={r.track.id} row={r} active={r.track.id === track} />)}
            <div class="add-track">
              <button type="button" onClick={() => studio.addTrack('audio')}>+ Audio</button>
              <button type="button" onClick={() => studio.addTrack('instrument')}>+ Instrument</button>
              <button type="button" onClick={() => studio.addTrack('bus')}>+ Bus</button>
            </div>
          </div>
          <div style={{ width: `${contentW}px` }}>
            <div class="canvas-holder" ref={holder} style={{ width: `${size.w}px`, height: `${size.h}px` }}>
              <canvas ref={canvas} role="img" aria-label="Arrangement des clips. Les réglages du clip choisi sont dans le panneau Piste."
                onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onDblClick={double} />
              <div class="playhead" ref={head} />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function Header({ row, active }: { row: Row; active: boolean }) {
  const t = row.track;
  const recording = useStudio((s) => s.recording && s.track === t.id);
  const set = (p: Partial<Track>, key = '') => studio.edit((q) => cmd.updateTrack(q, t.id, p), key);
  return (
    <div class={`header${active ? ' active' : ''}`} style={{ height: `${row.h}px` }} onPointerDown={() => studio.patch({ track: t.id })}>
      <span class="tape" style={{ background: tape(t.color) }} />
      <div class="header-main">
        <button type="button" class="name" onClick={() => studio.patch({ track: t.id, side: 'track' })}>{t.name}</button>
        <div class="header-buttons">
          <button type="button" class="toggle" aria-pressed={t.mute} aria-label={`Couper ${t.name}`} title="Couper (mute)" onClick={() => set({ mute: !t.mute })}>M</button>
          <button type="button" class="toggle" aria-pressed={t.solo} aria-label={`Isoler ${t.name}`} title="Isoler (solo)" onClick={() => set({ solo: !t.solo })}>S</button>
          <IconButton icon="curve" label="Automation" active={!!row.lane} onClick={() => studio.patch({ lanes: { ...studio.state.lanes, [t.id]: row.lane ? undefined : 'volume' } })} />
        </div>
        <Meter id={t.id} />
        {recording && <span class="rec-label">Enregistrement</span>}
      </div>
      {row.lane && (
        <div class="lane-head" style={{ height: `${LANE_H}px` }}>
          <select aria-label="Paramètre automatisé" value={row.lane.target} onChange={(e) => studio.patch({ lanes: { ...studio.state.lanes, [t.id]: e.currentTarget.value } })}>
            <option value="volume">Volume</option>
            <option value="pan">Panoramique</option>
            {cmd.sortedEffects(t.effects).map((fx) => (
              <optgroup key={fx.id} label={EFFECT_LABELS[fx.type]}>
                {Object.entries(EFFECT_SPECS[fx.type]).filter(([, s]) => s.automatable).map(([k, s]) => <option key={k} value={`fx:${fx.id}:${k}`}>{s.label}</option>)}
              </optgroup>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}
