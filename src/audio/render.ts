import type { Id, Project, Sha256 } from '../model/schema';
import { audibleTracks } from '../model/routing';
import { projectEnd, secondsToTicks, ticksToSeconds } from '../model/time';
import { limiterLatencyFrames, loadGraphWorklets, MixGraph } from './graph';
import { Scheduler } from './scheduler';
import { dbToGain, sweepVoices } from './util';

export interface RenderOptions {
  sampleRate?: number;
  /** Durée ajoutée après le dernier clip pour les queues de réverbération. */
  tailSec?: number;
  fromTick?: number;
  toTick?: number;
  /** Crête visée en dBFS. `null` : pas de normalisation. */
  normalizeDb?: number | null;
  /** Part déjà calculée, de 0 à 1. */
  onProgress?: (done: number) => void;
}

/** Pas du rendu, et avance de la programmation sur le son, en secondes. */
const STEP = 0.5, AHEAD = 0.25;

export interface RenderResult { channels: Float32Array[]; sampleRate: number; peak: number }

/** Rendu hors ligne : même graphe et même planificateur que la lecture en direct. */
export async function renderMix(project: Project, buffer: (sha: Sha256) => AudioBuffer | undefined, options: RenderOptions = {}): Promise<RenderResult> {
  const { sampleRate = 48000, tailSec = 3, fromTick = 0, normalizeDb = null, onProgress } = options;
  const toTick = options.toTick ?? projectEnd(project);
  const seconds = ticksToSeconds(toTick - fromTick, project.tempo.bpm) + tailSec;
  if (toTick <= fromTick) throw new Error('Rien à exporter : le projet est vide.');
  const missing = new Set(project.tracks.flatMap((t) => t.clips.flatMap((c) => (c.kind === 'audio' && !c.muted && !buffer(c.asset) ? [c.asset] : []))));
  if (missing.size) throw new Error(`${missing.size} média(s) absent(s) de cet appareil : récupérez-les avant d'exporter.`);

  const latency = limiterLatencyFrames(sampleRate);
  const frames = Math.ceil(seconds * sampleRate);
  const ctx = new OfflineAudioContext(2, frames + latency, sampleRate);
  await loadGraphWorklets(ctx);
  const graph = new MixGraph(ctx, ctx.destination, false);
  // Une piste muette garde sa place dans le routage, mais ses notes et ses effets ne sont pas calculés.
  const audible = audibleTracks(project);
  const played: Project = { ...project, tracks: project.tracks.map((t) => (audible.has(t.id) ? t : { ...t, clips: [], effects: [], automation: [] })) };
  graph.sync(played);
  const scheduler = new Scheduler(ctx, graph, buffer);
  const segment = { time: 0, tick: fromTick, endTick: Infinity, bpm: project.tempo.bpm, scheduledTo: fromTick };
  const next = (to: number) => {
    const end = Math.min(toTick, to);
    scheduler.schedule(played, segment, segment.scheduledTo, end, segment.scheduledTo === fromTick);
    segment.scheduledTo = Math.max(segment.scheduledTo, end);
  };
  if (typeof ctx.suspend === 'function') {
    // Par fenêtres, comme en direct : mille notes créées d'avance seraient toutes calculées du début à la fin du morceau.
    const tickAfter = (seconds: number) => fromTick + Math.round(secondsToTicks(seconds, project.tempo.bpm));
    next(tickAfter(STEP + AHEAD));
    for (let t = STEP; t < seconds; t += STEP) {
      void ctx.suspend(t).then(() => { onProgress?.(t / seconds); sweepVoices(ctx, t); next(tickAfter(t + STEP + AHEAD)); return ctx.resume(); });
    }
  } else next(toTick);
  // Firefox ne sait pas suspendre un rendu : son avancée se lit sur l'horloge.
  const poll = onProgress && typeof ctx.suspend !== 'function' ? setInterval(() => onProgress(Math.min(1, ctx.currentTime / seconds)), 200) : undefined;
  const rendered = await ctx.startRendering().finally(() => clearInterval(poll));
  onProgress?.(1);

  // Le retard du limiteur est retiré : le premier temps tombe sur l'échantillon 0.
  const channels = [0, 1].map((c) => rendered.getChannelData(c).slice(latency));
  let peak = 0;
  for (const ch of channels) for (const x of ch) { const a = Math.abs(x); if (a > peak) peak = a; }
  if (normalizeDb !== null && peak > 0) {
    const g = dbToGain(normalizeDb) / peak;
    for (const ch of channels) for (let i = 0; i < ch.length; i++) ch[i]! *= g;
    peak *= g;
  }
  return { channels, sampleRate, peak };
}

/** Projet réduit à une piste, sans traitement master : sert à exporter une piste isolée (stem). */
export function stemProject(project: Project, trackId: Id): Project {
  return {
    ...project,
    tracks: project.tracks.map((t) => ({ ...t, solo: t.id === trackId, mute: t.id === trackId ? false : t.mute })),
    master: { volumeDb: 0, effects: [], limiter: { ...project.master.limiter, enabled: false } },
  };
}
