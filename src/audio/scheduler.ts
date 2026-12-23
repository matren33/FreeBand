import { sortedPoints, valueAt } from '../model/commands';
import { PPQ, type AudioClip, type AutomationLane, type AutomationPoint, type Id, type MidiClip, type Project, type Sha256, type Track } from '../model/schema';
import { clipEnd, ticksToSeconds } from '../model/time';
import type { ParamTarget } from './effects';
import type { MixGraph } from './graph';
import { startVoice, type Voice } from './instruments';
import { dbToGain, onVoiceEnd, retireVoice } from './util';

/** Portion continue de lecture. Une boucle crée un nouveau segment à chaque tour. */
export interface Segment {
  /** Instant (horloge audio) où `tick` est joué. */
  time: number;
  tick: number;
  /** Fin exclusive : fin de boucle, ou Infinity. */
  endTick: number;
  bpm: number;
  /** Tout ce qui précède ce tick est déjà programmé. */
  scheduledTo: number;
}

export const timeAt = (s: Segment, tick: number): number => s.time + ticksToSeconds(tick - s.tick, s.bpm);
export const tickAt = (s: Segment, time: number): number => s.tick + ((time - s.time) * s.bpm * PPQ) / 60;

export interface ScheduledNote { pitch: number; velocity: number; start: number; end: number }

/** Notes dont l'attaque est dans [from, to), coupées à la fin de leur clip. Ticks absolus. */
export function notesInRange(clip: MidiClip, from: number, to: number): ScheduledNote[] {
  if (clip.muted || clip.start >= to || clip.start + clip.duration <= from) return [];
  const out: ScheduledNote[] = [];
  for (const n of clip.notes) {
    const start = clip.start + n.tick;
    if (n.tick >= clip.duration || start < from || start >= to) continue;
    out.push({ pitch: n.pitch, velocity: n.velocity, start, end: Math.min(start + n.duration, clip.start + clip.duration) });
  }
  return out;
}

/** Gain des fondus à la position `x` (secondes depuis le début du clip). */
export function fadeGain(clip: Pick<AudioClip, 'durationSec' | 'fadeInSec' | 'fadeOutSec'>, x: number): number {
  const up = clip.fadeInSec > 0 ? Math.min(1, Math.max(0, x / clip.fadeInSec)) : 1;
  const down = clip.fadeOutSec > 0 ? Math.min(1, Math.max(0, (clip.durationSec - x) / clip.fadeOutSec)) : 1;
  return Math.min(up, down);
}

/** Pas de subdivision des rampes non affines (dB), en secondes. */
const RAMP_STEP = 0.02;

export class Scheduler {
  private readonly voices = new Map<Id, Set<{ voice: Voice; end: number }>>();
  private readonly points = new WeakMap<AutomationLane, AutomationPoint[]>();

  constructor(
    private readonly ctx: BaseAudioContext,
    private readonly graph: MixGraph,
    private readonly buffer: (sha: Sha256) => AudioBuffer | undefined,
  ) {}

  /** Programme [from, to) d'un segment. `entering` : la lecture entre dans le segment à `from`. */
  schedule(project: Project, seg: Segment, from: number, to: number, entering: boolean): void {
    for (const t of project.tracks) this.scheduleTrack(t, seg, from, to, entering);
  }

  scheduleTrack(track: Track, seg: Segment, from: number, to: number, entering: boolean): void {
    if (to <= from) return;
    const out = this.graph.input(track.id);
    if (!out) return;
    const limit = seg.endTick === Infinity ? Infinity : timeAt(seg, seg.endTick);
    for (const clip of track.clips) {
      if (clip.kind === 'midi') {
        if (!track.instrument) continue;
        for (const n of notesInRange(clip, from, to)) {
          const voice = startVoice(this.ctx, out, track.instrument, n.pitch, n.velocity, timeAt(seg, n.start));
          const end = Math.min(timeAt(seg, n.end), limit);
          voice.release(end);
          this.keep(track.id, voice, end + 6);
        }
      } else if (!clip.muted && clip.start < to && clip.start >= from) {
        this.playAudio(track.id, clip, out, timeAt(seg, clip.start), 0, limit);
      } else if (entering && !clip.muted && clip.start < from && clipEnd(clip, seg.bpm) > from) {
        this.playAudio(track.id, clip, out, timeAt(seg, from), ticksToSeconds(from - clip.start, seg.bpm), limit);
      }
    }
    for (const lane of track.automation) if (lane.enabled) this.scheduleLane(lane, this.graph.targets(track, lane.id), seg, from, to, entering);
  }

  /** Coupe les voix d'une piste, ou de toutes. */
  kill(at: number, trackId?: Id): void {
    for (const [id, set] of this.voices) {
      if (trackId !== undefined && id !== trackId) continue;
      for (const v of set) v.voice.kill(at);
      set.clear();
    }
  }

  /** À appeler avant un déplacement du transport. Une boucle n'en a pas besoin : ses rampes sont valides. */
  cancelAutomation(tracks: readonly Track[], at: number): void {
    for (const t of tracks) for (const lane of t.automation) for (const target of this.graph.targets(t, lane.id)) target.param.cancelScheduledValues(at);
  }

  prune(now: number): void {
    for (const set of this.voices.values()) for (const v of set) if (v.end < now) set.delete(v);
  }

  private keep(trackId: Id, voice: Voice, end: number): void {
    let set = this.voices.get(trackId);
    if (!set) this.voices.set(trackId, (set = new Set()));
    set.add({ voice, end });
  }

  private playAudio(trackId: Id, clip: AudioClip, out: AudioNode, when: number, position: number, limit: number): void {
    const buffer = this.buffer(clip.asset);
    if (!buffer) return;
    const length = Math.min(clip.durationSec, buffer.duration - clip.offsetSec);
    const remaining = Math.min(length - position, limit - when);
    if (remaining <= 0) return;
    const source = this.ctx.createBufferSource(), env = this.ctx.createGain();
    source.buffer = buffer;
    source.connect(env).connect(out);

    const g = env.gain, level = dbToGain(clip.gainDb);
    const at = (x: number) => level * fadeGain(clip, x);
    // Entrée au milieu d'un clip : 3 ms de montée pour éviter un clic.
    const ramp = position > 0 ? Math.min(0.003, remaining / 2) : 0;
    g.setValueAtTime(ramp ? 0 : at(position), when);
    if (ramp) g.linearRampToValueAtTime(at(position + ramp), when + ramp);
    const corners = [clip.fadeInSec, clip.durationSec - clip.fadeOutSec, clip.durationSec];
    const cross = crossing(clip);
    if (cross !== null) corners.push(cross);
    for (const x of corners.sort((a, b) => a - b)) if (x > position + ramp) g.linearRampToValueAtTime(at(x), when + x - position);

    source.start(when, clip.offsetSec + position, remaining);
    const cleanup = () => { source.disconnect(); env.disconnect(); };
    onVoiceEnd(this.ctx, source, cleanup);
    retireVoice(this.ctx, when + remaining, cleanup);
    this.keep(trackId, {
      release: () => undefined,
      kill: (t) => {
        const cut = Math.max(t, when);
        g.cancelScheduledValues(cut);
        g.setTargetAtTime(0, cut, 0.0015);
        source.stop(cut + 0.012);
      },
    }, when + remaining);
  }

  private scheduleLane(lane: AutomationLane, targets: ParamTarget[], seg: Segment, from: number, to: number, entering: boolean): void {
    if (!targets.length || !lane.points.length) return;
    let points = this.points.get(lane);
    if (!points) this.points.set(lane, (points = sortedPoints(lane)));
    for (const t of targets) {
      const set = (v: number, tick: number) => t.param.setValueAtTime(t.map(v), Math.max(0, timeAt(seg, tick)));
      const rampTo = (v0: number, tick0: number, v1: number, tick1: number) => {
        const seconds = ticksToSeconds(tick1 - tick0, seg.bpm);
        const steps = t.curved && v0 !== v1 ? Math.max(1, Math.ceil(seconds / RAMP_STEP)) : 1;
        for (let i = 1; i <= steps; i++) {
          t.param.linearRampToValueAtTime(t.map(v0 + ((v1 - v0) * i) / steps), timeAt(seg, tick0 + ((tick1 - tick0) * i) / steps));
        }
      };
      let tick = from, value = valueAt(points, from)!;
      if (entering) set(value, from);
      let hold = holdAt(points, from);
      for (const p of points) {
        if (p.tick <= from) continue;
        if (p.tick > to) break;
        if (hold) set(p.value, p.tick);
        else rampTo(value, tick, p.value, p.tick);
        tick = p.tick; value = p.value; hold = p.curve === 'hold';
      }
      if (tick < to) {
        const v = valueAt(points, to)!;
        if (hold) set(value, to);
        else rampTo(value, tick, v, to);
      }
    }
  }
}

function holdAt(points: readonly AutomationPoint[], tick: number): boolean {
  let hold = false;
  for (const p of points) { if (p.tick > tick) break; hold = p.curve === 'hold'; }
  return hold;
}

/** Point où les deux fondus se croisent, s'ils se chevauchent. */
function crossing(c: AudioClip): number | null {
  if (c.fadeInSec + c.fadeOutSec <= c.durationSec || !c.fadeInSec || !c.fadeOutSec) return null;
  return (c.durationSec * c.fadeInSec) / (c.fadeInSec + c.fadeOutSec);
}

