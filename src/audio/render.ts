import type { Id, Project, Sha256 } from '../model/schema';
import { projectEnd, ticksToSeconds } from '../model/time';
import { limiterLatencyFrames, loadGraphWorklets, MixGraph } from './graph';
import { Scheduler } from './scheduler';
import { dbToGain } from './util';

export interface RenderOptions {
  sampleRate?: number;
  /** Durée ajoutée après le dernier clip pour les queues de réverbération. */
  tailSec?: number;
  fromTick?: number;
  toTick?: number;
  /** Crête visée en dBFS. `null` : pas de normalisation. */
  normalizeDb?: number | null;
}

export interface RenderResult { channels: Float32Array[]; sampleRate: number; peak: number }

/** Rendu hors ligne : même graphe et même planificateur que la lecture en direct. */
export async function renderMix(project: Project, buffer: (sha: Sha256) => AudioBuffer | undefined, options: RenderOptions = {}): Promise<RenderResult> {
  const { sampleRate = 48000, tailSec = 3, fromTick = 0, normalizeDb = null } = options;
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
  graph.sync(project);
  const scheduler = new Scheduler(ctx, graph, buffer);
  scheduler.schedule(project, { time: 0, tick: fromTick, endTick: Infinity, bpm: project.tempo.bpm, scheduledTo: fromTick }, fromTick, toTick, true);
  const rendered = await ctx.startRendering();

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
