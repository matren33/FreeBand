import { createProject, createTrack } from '../../src/model/factory';
import type { AudioClip, MidiClip, Project, Track, Workspace } from '../../src/model/schema';

export const SHA_A = 'a'.repeat(64);
export const SHA_B = 'b'.repeat(64);

export const asset = (name = 'prise.wav') => ({ name, mime: 'audio/wav', ext: 'wav', size: 1000, durationSec: 10, sampleRate: 48000, channels: 1 });

export const audioClip = (id: string, patch: Partial<AudioClip> = {}): AudioClip => ({
  id, kind: 'audio', name: id, asset: SHA_A, start: 0, offsetSec: 0, durationSec: 4, gainDb: 0, fadeInSec: 0, fadeOutSec: 0, muted: false, ...patch,
});
export const midiClip = (id: string, patch: Partial<MidiClip> = {}): MidiClip => ({
  id, kind: 'midi', name: id, start: 0, duration: 3840, muted: false,
  notes: [{ id: 'n1', tick: 0, duration: 480, pitch: 60, velocity: 100 }, { id: 'n2', tick: 960, duration: 480, pitch: 64, velocity: 100 }], ...patch,
});

export function track(id: string, kind: Track['kind'], patch: Partial<Track> = {}): Track {
  return { ...createTrack(kind, id, 1, 0), id, ...patch };
}

export function sample(): Project {
  const p = createProject('Test');
  p.id = 'prj_test';
  p.assets = { [SHA_A]: asset() };
  p.tracks = [
    track('voix', 'audio', { clips: [audioClip('c1')] }),
    track('piano', 'instrument', { order: 2, clips: [midiClip('m1')] }),
  ];
  return p;
}
export const workspace = (project: Project = sample()): Workspace => ({ project, annotations: {} });
export const clone = <T>(v: T): T => structuredClone(v);
