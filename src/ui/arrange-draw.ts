import type { Peaks } from '../audio/peaks';
import { sortedPoints } from '../model/commands';
import { automationSpec, type ParamSpec } from '../model/params';
import type { Annotation, AudioClip, AutomationLane, Clip, Id, MidiClip, Project, Track } from '../model/schema';
import { clipTicks, ticksPerBar, ticksPerBeat, ticksToSeconds } from '../model/time';
import type { AssetState } from '../state/studio';
import { formatPan, formatParam, toUnit } from './controls';
import { C, FONT, INK, tape } from './theme';

export const RULER_H = 44;
/** Bande supérieure de la règle : la boucle. */
export const LOOP_H = 14;
export const ROW_H = 78;
export const LANE_H = 76;
const NAME_H = 15;

export interface Row { track: Track; y: number; h: number; lane?: { target: string; spec: ParamSpec; y: number } }

export function layoutRows(tracks: readonly Track[], lanes: Record<Id, string | undefined>): { rows: Row[]; height: number } {
  let y = 0;
  const rows = tracks.map((track): Row => {
    const target = lanes[track.id];
    const spec = target ? automationSpec(target, track.effects) : undefined;
    const row: Row = { track, y, h: ROW_H + (spec ? LANE_H : 0), ...(target && spec ? { lane: { target, spec, y: y + ROW_H } } : {}) };
    y += row.h;
    return row;
  });
  return { rows, height: y };
}

export const LANE_PAD = 12;
export const laneY = (v: number, spec: ParamSpec, top: number): number => top + LANE_PAD + (1 - toUnit(v, spec)) * (LANE_H - 2 * LANE_PAD);

export interface View {
  g: CanvasRenderingContext2D; width: number; height: number; scrollX: number; scrollY: number; pxPerTick: number;
  project: Project; rows: Row[]; selected: ReadonlySet<Id>; /** Clips choisis par les autres membres du salon, avec leur couleur. */ others: ReadonlyMap<Id, string>; track: Id | null; annotations: Annotation[];
  /** Pointeur au-dessus d'une courbe : la valeur qu'un clic y poserait. */
  /** Écran tactile : poignées plus grandes, et une autre aide. */
  touch: boolean;
  probe: { track: Id; x: number; y: number; value: number } | null;
  peaks: (sha: string) => Peaks | undefined; asset: (sha: string) => AssetState | undefined;
}

export function drawArrange(v: View): void {
  const { g, width, height, project, pxPerTick, scrollX, scrollY } = v;
  const { tempo, loop } = project;
  const x = (tick: number) => tick * pxPerTick - scrollX;
  g.fillStyle = C.ground;
  g.fillRect(0, 0, width, height);
  g.font = `500 11px ${FONT}`;
  g.textBaseline = 'middle';

  const bottom = Math.min(height, RULER_H + Math.max(0, ...v.rows.map((r) => r.y + r.h)) - scrollY);
  for (const r of v.rows) if (r.track.id === v.track) { g.fillStyle = '#191919'; g.fillRect(0, RULER_H + r.y - scrollY, width, r.h); }

  if (height - bottom > 56) {
    g.fillStyle = C.meta;
    g.fillText(v.touch ? 'Un doigt : défiler. Deux doigts : zoomer.' : 'Déposez un son ici pour créer une piste', 16, bottom + 24);
    g.fillText(v.touch ? 'Appui long sur un clip : le déplacer.' : 'Clic droit : menu', 16, bottom + 42);
  }

  const bar = ticksPerBar(tempo), beat = ticksPerBeat(tempo);
  const barStep = [1, 2, 4, 8, 16, 32, 64].find((n) => n * bar * pxPerTick >= 46) ?? 128;
  const showBeats = beat * pxPerTick >= 14;
  const first = Math.floor(scrollX / pxPerTick / bar);
  for (let b = first; x(b * bar) < width; b++) {
    if (showBeats) for (let i = 1; i < tempo.numerator; i++) { g.fillStyle = C.beat; g.fillRect(Math.round(x(b * bar + i * beat)), RULER_H, 1, bottom - RULER_H); }
    if (b % barStep === 0) { g.fillStyle = C.bar; g.fillRect(Math.round(x(b * bar)), RULER_H, 1, bottom - RULER_H); }
  }

  g.save();
  g.beginPath(); g.rect(0, RULER_H, width, height - RULER_H); g.clip();
  for (const r of v.rows) {
    const y = RULER_H + r.y - scrollY;
    if (y > height || y + r.h < RULER_H) continue;
    for (const c of r.track.clips) {
      const cx = x(c.start), cw = Math.max(3, clipTicks(c, tempo.bpm) * pxPerTick);
      if (cx <= width && cx + cw >= 0) drawClip(v, c, r.track, cx, y + 3, cw, ROW_H - 6);
    }
    if (r.lane) drawLane(v, r.track.automation.find((l) => l.id === r.lane!.target), r, y + ROW_H, x);
    g.fillStyle = C.line;
    g.fillRect(0, y + r.h - 1, width, 1);
  }
  g.restore();

  // Règle
  g.fillStyle = C.panel;
  g.fillRect(0, 0, width, RULER_H);
  const lx = x(loop.start), lw = (loop.end - loop.start) * pxPerTick;
  g.fillStyle = loop.enabled ? C.soft : '#3c3c3c';
  g.fillRect(lx, 3, lw, LOOP_H - 5);
  g.fillStyle = C.soft;
  for (let b = Math.floor(first / barStep) * barStep; x(b * bar) < width; b += barStep) {
    g.fillText(String(b + 1), x(b * bar) + 5, LOOP_H + 15);
    g.fillRect(Math.round(x(b * bar)), LOOP_H + 8, 1, RULER_H - LOOP_H - 8);
  }
  for (const a of v.annotations) {
    const ax = x(a.tick);
    if (ax < -10 || ax > width + 10) continue;
    g.fillStyle = a.resolved ? '#5a5a5a' : C.text;
    g.beginPath(); g.moveTo(ax - 4, RULER_H - 9); g.lineTo(ax + 4, RULER_H - 9); g.lineTo(ax, RULER_H - 1); g.fill();
  }
  if (loop.enabled) { g.fillStyle = 'rgba(255,255,255,.035)'; g.fillRect(lx, RULER_H, lw, bottom - RULER_H); }
}

function drawClip(v: View, c: Clip, track: Track, x: number, y: number, w: number, h: number): void {
  const { g } = v;
  g.save();
  g.beginPath(); g.rect(x, y, w, h); g.clip();
  g.globalAlpha = c.muted || track.mute ? 0.38 : 1;
  g.fillStyle = tape(track.color);
  g.fillRect(x, y, w, h);
  const state = c.kind === 'audio' ? v.asset(c.asset) : undefined;
  if (c.kind === 'audio') drawWave(v, c, x, y + NAME_H, w, h - NAME_H - 2);
  else drawNotes(v, c, x, y + NAME_H, w, h - NAME_H - 3);

  if (c.conflict) {
    g.strokeStyle = 'rgba(21,21,21,.35)'; g.lineWidth = 3;
    const from = Math.max(x, 0) - h, to = Math.min(x + w, v.width);
    g.beginPath();
    for (let i = Math.floor(from / 12) * 12; i < to; i += 12) { g.moveTo(i, y + h); g.lineTo(i + h, y); }
    g.stroke();
  }
  g.fillStyle = INK;
  g.font = `600 11px ${FONT}`;
  const note = c.conflict ? (c.conflict.side === 'ours' ? ' (votre prise)' : ' (leur prise)') : state === 'missing' ? ' (média absent)' : state === 'loading' ? ' (chargement)' : state === 'error' ? ' (illisible)' : '';
  if (w > 24) g.fillText(c.name + note, Math.max(x, 0) + (v.touch && w > 60 && v.selected.has(c.id) ? 18 : 6), y + 8.5);
  g.restore();
  const other = v.others.get(c.id);
  if (other) { g.strokeStyle = INK; g.lineWidth = 6; g.strokeRect(x + 1, y + 1, w - 2, h - 2); g.strokeStyle = other; g.lineWidth = 3; g.strokeRect(x + 1.5, y + 1.5, w - 3, h - 3); }
  if (v.selected.has(c.id)) { g.strokeStyle = C.text; g.lineWidth = 2; g.strokeRect(x + 1, y + 1, w - 2, h - 2);
    // Poignées de rognage : visibles, donc saisissables au doigt.
    if (v.touch && w > 60) for (const left of [x + 1, x + w - 13]) { g.fillStyle = C.text; g.fillRect(left, y + 1, 12, h - 2); g.fillStyle = INK; g.fillRect(left + 4, y + h / 2 - 9, 1.5, 18); g.fillRect(left + 7, y + h / 2 - 9, 1.5, 18); }
  }
}

function drawWave(v: View, c: AudioClip, x: number, y: number, w: number, h: number): void {
  const { g } = v;
  const peaks = v.peaks(c.asset);
  const bpm = v.project.tempo.bpm;
  const secPerPx = ticksToSeconds(1 / v.pxPerTick, bpm);
  const from = Math.max(0, Math.floor(-x)), to = Math.min(w, v.width - x);
  if (peaks) {
    const mid = y + h / 2, gain = (h / 2 / 127) * 10 ** (c.gainDb / 20);
    g.fillStyle = INK;
    g.beginPath();
    for (let px = from; px < to; px++) {
      const a = Math.floor((c.offsetSec + px * secPerPx) * peaks.perSecond), b = Math.max(a + 1, Math.floor((c.offsetSec + (px + 1) * secPerPx) * peaks.perSecond));
      let lo = 0, hi = 0;
      for (let i = a; i < b && i < peaks.max.length; i++) { lo = Math.min(lo, peaks.min[i]!); hi = Math.max(hi, peaks.max[i]!); }
      const top = Math.max(y, mid - hi * gain), end = Math.min(y + h, mid - lo * gain);
      g.rect(x + px, top, 1, Math.max(1, end - top));
    }
    g.fill();
  }
  // Fondus : la bande est « coupée » en biais, et une poignée reste visible sur l'arête.
  g.fillStyle = C.ground;
  const fi = c.fadeInSec / secPerPx, fo = c.fadeOutSec / secPerPx;
  if (fi > 0) { g.beginPath(); g.moveTo(x, y); g.lineTo(x + fi, y); g.lineTo(x, y + h + 2); g.fill(); }
  if (fo > 0) { g.beginPath(); g.moveTo(x + w, y); g.lineTo(x + w - fo, y); g.lineTo(x + w, y + h + 2); g.fill(); }
  if (w > 40) { g.fillStyle = INK; g.fillRect(x + Math.max(2, fi - 3), y - 1, 6, 6); g.fillRect(x + Math.min(w - 8, w - fo - 3), y - 1, 6, 6); }
}

function drawNotes(v: View, c: MidiClip, x: number, y: number, w: number, h: number): void {
  if (!c.notes.length) return;
  const { g, pxPerTick } = v;
  let lo = 127, hi = 0;
  for (const n of c.notes) { lo = Math.min(lo, n.pitch); hi = Math.max(hi, n.pitch); }
  const span = Math.max(11, hi - lo), row = Math.max(2, Math.min(5, h / (span + 1)));
  g.fillStyle = INK;
  for (const n of c.notes) {
    if (n.tick >= c.duration) continue;
    const nx = x + n.tick * pxPerTick;
    if (nx > v.width) continue;
    g.fillRect(nx, y + ((hi - n.pitch + (span - (hi - lo)) / 2) / (span + 1)) * h, Math.max(1.5, Math.min(n.duration * pxPerTick - 1, x + w - nx)), row);
  }
}

const laneText = (v: number, target: string, spec: ParamSpec): string => (target === 'pan' ? formatPan(v) : formatParam(v, spec));

function drawLane(v: View, lane: AutomationLane | undefined, r: Row, top: number, x: (t: number) => number): void {
  const { g, width } = v;
  const { spec, target } = r.lane!;
  g.fillStyle = C.lane;
  g.fillRect(0, top, width, LANE_H);
  const color = tape(r.track.color);
  const points = lane ? sortedPoints(lane) : [];
  const Y = (value: number) => laneY(value, spec, top);
  const bottom = top + LANE_H - 3;

  // Étiquette pleine, texte sombre sur clair ou l'inverse : lisible sur la grille comme sur la courbe.
  const tag = (value: number, px: number, py: number, strong: boolean) => {
    g.font = `600 12px ${FONT}`;
    const text = laneText(value, target, spec), w = g.measureText(text).width + 10;
    const left = Math.max(2, Math.min(width - w - 2, px - w / 2));
    const y = py - 25 >= top + 1 ? py - 25 : Math.min(bottom - 17, py + 8);
    g.fillStyle = strong ? C.text : C.raised; g.fillRect(left, y, w, 17);
    g.fillStyle = strong ? INK : C.text; g.fillText(text, left + 5, y + 9);
    return left + w;
  };

  // Repère : la valeur neutre, 0 dB ou le centre.
  const zero = spec.min <= 0 && spec.max >= 0 && spec.scale !== 'log' ? 0 : spec.default;
  g.fillStyle = C.bar; g.fillRect(0, Math.round(Y(zero)), width, 1);

  if (!points.length) {
    const flat = target === 'volume' ? r.track.volumeDb : target === 'pan' ? r.track.pan : null;
    if (flat !== null) {
      g.strokeStyle = color; g.lineWidth = 2; g.setLineDash([6, 5]);
      g.beginPath(); g.moveTo(0, Y(flat)); g.lineTo(width, Y(flat)); g.stroke();
      g.setLineDash([]);
      tag(flat, 40, Y(flat), false);
    }
    g.fillStyle = C.soft; g.font = `400 12px ${FONT}`;
    g.fillText('Cliquez pour poser un point', 10, bottom - 9);
  } else {
    const on = lane!.enabled;
    g.globalAlpha = on ? 1 : 0.45;
    g.strokeStyle = color; g.lineWidth = 2;
    g.beginPath();
    g.moveTo(0, Y(points[0]!.value));
    points.forEach((p, i) => {
      const prev = points[i - 1];
      if (prev?.curve === 'hold') g.lineTo(x(p.tick), Y(prev.value));
      g.lineTo(x(p.tick), Y(p.value));
    });
    g.lineTo(width, Y(points.at(-1)!.value));
    g.stroke();
    g.fillStyle = color;
    for (const p of points) {
      const px = x(p.tick), py = Y(p.value);
      if (p.curve === 'hold') g.fillRect(px - 5, py - 5, 10, 10);
      else { g.beginPath(); g.arc(px, py, 5, 0, Math.PI * 2); g.fill(); }
    }
    g.globalAlpha = 1;
    // Des points serrés gardent une étiquette sur deux ou trois ; le survol donne les autres.
    let free = -Infinity;
    for (const p of points) {
      const px = x(p.tick);
      if (px < -20 || px > width + 20 || px - 34 < free) continue;
      free = tag(p.value, px, Y(p.value), false);
    }
  }
  if (v.probe?.track === r.track.id) tag(v.probe.value, v.probe.x, Y(v.probe.value), true);
}
