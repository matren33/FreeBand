import { automationSpec, EFFECT_SPECS, INSTRUMENT_SPECS, PAN_SPEC, VOLUME_SPEC, type ParamSpecs } from './params';
import { repairRouting } from './routing';
import {
  ANNOTATION_SCHEMA_ID, POINTER_SCHEMA_ID, PPQ, SCHEMA_ID, SCHEMA_VERSION,
  type Annotation, type AnnotationReply, type AssetMeta, type AssetPointer, type AutomationLane, type AutomationPoint,
  type Clip, type ConflictMarker, type Effect, type EffectType, type Instrument, type InstrumentType, type Note,
  type Person, type Project, type Track, type TrackKind,
} from './schema';
import { roundSec } from './time';

/**
 * Toute donnée externe (Git, P2P, zip, presets) passe ici avant d'atteindre l'application.
 * Principe : liste blanche. Les objets sont RECONSTRUITS champ par champ ; une clé inconnue
 * disparaît, un nombre est borné, un texte perd ses caractères de contrôle.
 * L'interface n'utilise jamais `innerHTML` : le texte reste du texte.
 */

export class ValidationError extends Error {
  constructor(readonly path: string, message: string) {
    super(`${path} : ${message}`);
    this.name = 'ValidationError';
  }
}

export const LIMITS = {
  jsonBytes: 32 * 1024 * 1024,
  assetBytes: 512 * 1024 * 1024,
  tracks: 256,
  clipsPerTrack: 5000,
  notesPerClip: 20000,
  pointsPerLane: 20000,
  effects: 32,
  annotations: 5000,
  replies: 500,
  ticks: PPQ * 4 * 20000,
  /** Longueur du texte `data:` : environ 110 Ko d'image. */
  cover: 150_000,
  lyrics: 20_000,
  people: 100,
} as const;

type Obj = Record<string, unknown>;

export const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
/** Images matricielles seulement : un SVG peut contenir autre chose que des pixels. */
const COVER_PATTERN = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
export const isCover = (v: unknown): v is string => typeof v === 'string' && v.length <= LIMITS.cover && COVER_PATTERN.test(v);

export const SHA_PATTERN = /^[0-9a-f]{64}$/;
const LANE_PATTERN = /^(volume|pan|fx:[A-Za-z0-9][A-Za-z0-9_-]{0,95}:[A-Za-z]{1,32})$/;

/** Extensions admises : ce sont des conteneurs audio, jamais du HTML ni du SVG. */
export const AUDIO_TYPES: Record<string, string> = {
  wav: 'audio/wav', mp3: 'audio/mpeg', ogg: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac',
  m4a: 'audio/mp4', aac: 'audio/aac', webm: 'audio/webm',
};

function obj(v: unknown, path: string): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new ValidationError(path, 'objet attendu');
  return v as Obj;
}
function list(v: unknown, path: string, max: number): unknown[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new ValidationError(path, 'liste attendue');
  if (v.length > max) throw new ValidationError(path, `trop d'éléments (${v.length}, maximum ${max})`);
  return v;
}
function num(v: unknown, path: string, min: number, max: number, fallback?: number): number {
  if (v === undefined && fallback !== undefined) return fallback;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new ValidationError(path, 'nombre attendu');
  return Math.min(max, Math.max(min, v));
}
const int = (v: unknown, path: string, min: number, max: number, fallback?: number): number =>
  Math.round(num(v, path, min, max, fallback));
const bool = (v: unknown): boolean => v === true;
function id(v: unknown, path: string): string {
  if (typeof v !== 'string' || !ID_PATTERN.test(v)) throw new ValidationError(path, 'identifiant invalide');
  return v;
}
function oneOf<T extends string>(v: unknown, path: string, allowed: readonly T[]): T {
  if (!allowed.includes(v as T)) throw new ValidationError(path, `valeur non admise : ${String(v).slice(0, 40)}`);
  return v as T;
}
function unique<T extends { id: string }>(items: T[], path: string): T[] {
  const seen = new Set<string>();
  for (const x of items) {
    if (seen.has(x.id)) throw new ValidationError(path, `identifiant en double : ${x.id}`);
    seen.add(x.id);
  }
  return items;
}

/**
 * Retire les caractères de contrôle et les caractères bidirectionnels invisibles
 * (qui permettent de déguiser un nom de fichier), puis borne la longueur.
 */
export function cleanText(v: unknown, max: number, multiline = false, trim = true): string {
  if (typeof v !== 'string') return '';
  let out = '';
  for (const ch of v.normalize('NFC')) {
    const c = ch.codePointAt(0)!;
    if (multiline && c === 10) { out += ch; continue; }
    if (c < 32 || (c >= 0x7f && c <= 0x9f)) continue;
    if ((c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069) || c === 0x200e || c === 0x200f) continue;
    if (c >= 0xd800 && c <= 0xdfff) continue;
    out += ch;
  }
  out = [...out].slice(0, max).join('');
  return trim ? out.trim() : out;
}

export function parseParams(v: unknown, specs: ParamSpecs, path: string): Record<string, number> {
  const src = v === undefined ? {} : obj(v, path);
  const out: Record<string, number> = {};
  for (const [k, s] of Object.entries(specs)) {
    out[k] = num(Object.hasOwn(src, k) ? src[k] : undefined, `${path}.${k}`, s.min, s.max, s.default);
    if (s.options) out[k] = Math.round(out[k]!);
  }
  return out;
}

export function parseEffect(v: unknown, path: string): Effect {
  const o = obj(v, path);
  const type = oneOf(o.type, `${path}.type`, Object.keys(EFFECT_SPECS) as EffectType[]);
  return {
    id: id(o.id, `${path}.id`), type,
    order: num(o.order, `${path}.order`, -1e6, 1e6, 0),
    enabled: o.enabled !== false,
    params: parseParams(o.params, EFFECT_SPECS[type], `${path}.params`),
  };
}

function parseInstrument(v: unknown, path: string): Instrument {
  const o = obj(v, path);
  const type = oneOf(o.type, `${path}.type`, Object.keys(INSTRUMENT_SPECS) as InstrumentType[]);
  return { type, params: parseParams(o.params, INSTRUMENT_SPECS[type], `${path}.params`) };
}

function parseLane(v: unknown, path: string, effects: Effect[]): AutomationLane | null {
  const o = obj(v, path);
  if (typeof o.id !== 'string' || !LANE_PATTERN.test(o.id)) throw new ValidationError(`${path}.id`, 'cible invalide');
  const spec = automationSpec(o.id, effects);
  // Courbe orpheline : l'effet visé a été supprimé, par exemple lors d'une fusion.
  if (!spec) return null;
  const points = list(o.points, `${path}.points`, LIMITS.pointsPerLane).map((pv, i): AutomationPoint => {
    const p = `${path}.points[${i}]`;
    const q = obj(pv, p);
    return {
      id: id(q.id, `${p}.id`),
      tick: int(q.tick, `${p}.tick`, 0, LIMITS.ticks),
      value: num(q.value, `${p}.value`, spec.min, spec.max),
      curve: q.curve === 'hold' ? 'hold' : 'linear',
    };
  });
  return { id: o.id, enabled: o.enabled !== false, points: unique(points, `${path}.points`) };
}

function parseConflict(v: unknown, path: string): { conflict?: ConflictMarker } {
  if (v === undefined) return {};
  const o = obj(v, path);
  return { conflict: { group: id(o.group, `${path}.group`), side: oneOf(o.side, `${path}.side`, ['ours', 'theirs']) } };
}

function parseClip(v: unknown, path: string): Clip {
  const o = obj(v, path);
  const base = {
    id: id(o.id, `${path}.id`),
    name: cleanText(o.name, 120),
    start: int(o.start, `${path}.start`, 0, LIMITS.ticks),
    muted: bool(o.muted),
    ...parseConflict(o.conflict, `${path}.conflict`),
  };
  if (oneOf(o.kind, `${path}.kind`, ['audio', 'midi']) === 'audio') {
    if (typeof o.asset !== 'string' || !SHA_PATTERN.test(o.asset)) throw new ValidationError(`${path}.asset`, 'empreinte SHA-256 attendue');
    const durationSec = roundSec(num(o.durationSec, `${path}.durationSec`, 0.001, 86400));
    return {
      ...base, kind: 'audio', asset: o.asset, durationSec,
      offsetSec: roundSec(num(o.offsetSec, `${path}.offsetSec`, 0, 86400, 0)),
      gainDb: num(o.gainDb, `${path}.gainDb`, -60, 24, 0),
      fadeInSec: roundSec(num(o.fadeInSec, `${path}.fadeInSec`, 0, durationSec, 0)),
      fadeOutSec: roundSec(num(o.fadeOutSec, `${path}.fadeOutSec`, 0, durationSec, 0)),
    };
  }
  const notes = list(o.notes, `${path}.notes`, LIMITS.notesPerClip).map((nv, i): Note => {
    const p = `${path}.notes[${i}]`;
    const n = obj(nv, p);
    return {
      id: id(n.id, `${p}.id`),
      tick: int(n.tick, `${p}.tick`, 0, LIMITS.ticks),
      duration: int(n.duration, `${p}.duration`, 1, LIMITS.ticks),
      pitch: int(n.pitch, `${p}.pitch`, 0, 127),
      velocity: int(n.velocity, `${p}.velocity`, 1, 127, 100),
    };
  });
  return { ...base, kind: 'midi', duration: int(o.duration, `${path}.duration`, 1, LIMITS.ticks), notes: unique(notes, `${path}.notes`) };
}

function parseTrack(v: unknown, path: string): Track {
  const o = obj(v, path);
  const kind = oneOf(o.kind, `${path}.kind`, ['audio', 'instrument', 'bus'] as const) as TrackKind;
  const effects = unique(list(o.effects, `${path}.effects`, LIMITS.effects).map((e, i) => parseEffect(e, `${path}.effects[${i}]`)), `${path}.effects`);
  const lanes = list(o.automation, `${path}.automation`, 200)
    .map((l, i) => parseLane(l, `${path}.automation[${i}]`, effects))
    .filter((l): l is AutomationLane => l !== null);
  const clips = kind === 'bus' ? [] : list(o.clips, `${path}.clips`, LIMITS.clipsPerTrack).map((c, i) => parseClip(c, `${path}.clips[${i}]`));
  const wanted = kind === 'instrument' ? 'midi' : 'audio';
  if (clips.some((c) => c.kind !== wanted)) throw new ValidationError(`${path}.clips`, `clip incompatible avec une piste ${kind}`);
  return {
    id: id(o.id, `${path}.id`),
    name: cleanText(o.name, 80) || 'Piste',
    kind,
    order: num(o.order, `${path}.order`, -1e6, 1e6, 0),
    color: int(o.color, `${path}.color`, 0, 63, 0),
    volumeDb: num(o.volumeDb, `${path}.volumeDb`, VOLUME_SPEC.min, VOLUME_SPEC.max, 0),
    pan: num(o.pan, `${path}.pan`, PAN_SPEC.min, PAN_SPEC.max, 0),
    mute: bool(o.mute),
    solo: bool(o.solo),
    output: o.output === undefined || o.output === 'master' ? 'master' : id(o.output, `${path}.output`),
    ...(kind === 'instrument' ? { instrument: parseInstrument(o.instrument, `${path}.instrument`) } : {}),
    effects,
    automation: unique(lanes, `${path}.automation`),
    clips: unique(clips, `${path}.clips`),
  };
}

function parseAsset(v: unknown, path: string): AssetMeta {
  const o = obj(v, path);
  const ext = typeof o.ext === 'string' ? o.ext.toLowerCase() : '';
  if (!Object.hasOwn(AUDIO_TYPES, ext)) throw new ValidationError(`${path}.ext`, 'format audio non admis');
  return {
    name: cleanText(o.name, 200) || 'média',
    ext,
    // Le type MIME se déduit de l'extension : la valeur reçue n'est pas crue.
    mime: AUDIO_TYPES[ext]!,
    size: int(o.size, `${path}.size`, 0, LIMITS.assetBytes),
    durationSec: roundSec(num(o.durationSec, `${path}.durationSec`, 0, 86400)),
    sampleRate: int(o.sampleRate, `${path}.sampleRate`, 3000, 768000),
    channels: int(o.channels, `${path}.channels`, 1, 32),
  };
}

/** Fiches abîmées ou en trop : écartées, elles n'empêchent pas d'ouvrir la musique. */
function parsePeople(v: unknown): Person[] {
  if (!Array.isArray(v)) return [];
  const isId = (x: unknown): x is string => typeof x === 'string' && ID_PATTERN.test(x);
  const out = new Map<string, Person>();
  for (const x of v.slice(0, LIMITS.people) as (Obj | null)[]) {
    if (!x || !isId(x.id)) continue;
    out.set(x.id, { id: x.id, name: cleanText(x.name, 40) || 'Anonyme', tracks: Array.isArray(x.tracks) ? [...new Set(x.tracks.filter(isId))].sort().slice(0, LIMITS.tracks) : [] });
  }
  return [...out.values()];
}

export function parseProject(v: unknown): Project {
  const o = obj(v, 'project');
  if (o.schema !== SCHEMA_ID) throw new ValidationError('project.schema', 'ce fichier n\'est pas un projet FreeBand');
  if (o.version !== SCHEMA_VERSION) throw new ValidationError('project.version', `version ${String(o.version)} non prise en charge`);
  const tempo = obj(o.tempo, 'project.tempo');
  const loop = obj(o.loop ?? {}, 'project.loop');
  const master = obj(o.master ?? {}, 'project.master');
  const limiter = obj(master.limiter ?? {}, 'project.master.limiter');
  const denominator = num(tempo.denominator, 'project.tempo.denominator', 1, 16, 4);
  if (![1, 2, 4, 8, 16].includes(denominator)) throw new ValidationError('project.tempo.denominator', 'valeur non admise');

  const assets: Project['assets'] = {};
  for (const [sha, meta] of Object.entries(obj(o.assets ?? {}, 'project.assets'))) {
    if (!SHA_PATTERN.test(sha)) throw new ValidationError('project.assets', 'empreinte SHA-256 attendue');
    assets[sha] = parseAsset(meta, `project.assets.${sha.slice(0, 8)}`);
  }
  // Sans rogner les bords : dans un salon, l'espace que l'on vient de taper disparaîtrait.
  const lyrics = cleanText(o.lyrics, LIMITS.lyrics, true, false);
  const people = parsePeople(o.people);
  const start = int(loop.start, 'project.loop.start', 0, LIMITS.ticks, 0);
  const end = int(loop.end, 'project.loop.end', 0, LIMITS.ticks, PPQ * 16);
  const project: Project = {
    schema: SCHEMA_ID,
    version: SCHEMA_VERSION,
    id: id(o.id, 'project.id'),
    name: cleanText(o.name, 120) || 'Sans titre',
    // Une image refusée disparaît : elle n'empêche pas d'ouvrir la musique.
    ...(isCover(o.cover) ? { cover: o.cover } : {}),
    ...(lyrics ? { lyrics } : {}),
    ...(people.length ? { people } : {}),
    tempo: {
      bpm: num(tempo.bpm, 'project.tempo.bpm', 20, 400),
      numerator: int(tempo.numerator, 'project.tempo.numerator', 1, 32, 4),
      denominator,
    },
    loop: { enabled: bool(loop.enabled) && end > start, start, end: Math.max(end, start + 1) },
    tracks: unique(list(o.tracks, 'project.tracks', LIMITS.tracks).map((t, i) => parseTrack(t, `project.tracks[${i}]`)), 'project.tracks'),
    master: {
      volumeDb: num(master.volumeDb, 'project.master.volumeDb', VOLUME_SPEC.min, VOLUME_SPEC.max, 0),
      effects: unique(list(master.effects, 'project.master.effects', LIMITS.effects).map((e, i) => parseEffect(e, `project.master.effects[${i}]`)), 'project.master.effects'),
      limiter: { enabled: limiter.enabled !== false, ceilingDb: num(limiter.ceilingDb, 'project.master.limiter.ceilingDb', -24, 0, -1) },
    },
    assets,
  };
  for (const t of project.tracks) {
    for (const c of t.clips) {
      if (c.kind === 'audio' && !assets[c.asset]) throw new ValidationError(`project.tracks.${t.id}`, `média absent de la table : ${c.asset.slice(0, 12)}`);
    }
  }
  return repairRouting(project).project;
}

export function parseAnnotation(v: unknown): Annotation {
  const o = obj(v, 'annotation');
  if (o.schema !== ANNOTATION_SCHEMA_ID || o.version !== 1) throw new ValidationError('annotation.schema', 'format non pris en charge');
  const date = (x: unknown, p: string) => int(x, p, 0, 8.64e15, 0);
  const text = cleanText(o.text, 4000, true);
  if (!text) throw new ValidationError('annotation.text', 'texte vide');
  return {
    schema: ANNOTATION_SCHEMA_ID, version: 1,
    id: id(o.id, 'annotation.id'),
    tick: int(o.tick, 'annotation.tick', 0, LIMITS.ticks),
    trackId: o.trackId == null ? null : id(o.trackId, 'annotation.trackId'),
    author: cleanText(o.author, 80) || 'Anonyme',
    text,
    resolved: bool(o.resolved),
    createdAt: date(o.createdAt, 'annotation.createdAt'),
    updatedAt: date(o.updatedAt, 'annotation.updatedAt'),
    replies: unique(list(o.replies, 'annotation.replies', LIMITS.replies).map((rv, i): AnnotationReply => {
      const r = obj(rv, `annotation.replies[${i}]`);
      return {
        id: id(r.id, `annotation.replies[${i}].id`),
        author: cleanText(r.author, 80) || 'Anonyme',
        text: cleanText(r.text, 4000, true),
        createdAt: date(r.createdAt, `annotation.replies[${i}].createdAt`),
      };
    }), 'annotation.replies'),
  };
}

export function parseAnnotations(v: unknown): Record<string, Annotation> {
  const entries = Object.values(obj(v, 'annotations'));
  if (entries.length > LIMITS.annotations) throw new ValidationError('annotations', 'trop de commentaires');
  const out: Record<string, Annotation> = {};
  for (const raw of entries) { const a = parseAnnotation(raw); out[a.id] = a; }
  return out;
}

export function parsePointer(v: unknown): AssetPointer {
  const o = obj(v, 'pointer');
  if (o.schema !== POINTER_SCHEMA_ID || o.version !== 1 || o.storage !== 'gitlab-package') throw new ValidationError('pointer.schema', 'format non pris en charge');
  if (typeof o.sha256 !== 'string' || !SHA_PATTERN.test(o.sha256)) throw new ValidationError('pointer.sha256', 'empreinte SHA-256 attendue');
  // Ces champs entrent dans une URL : jeu de caractères strict.
  const segment = (x: unknown, p: string): string => {
    if (typeof x !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(x) || x.includes('..')) throw new ValidationError(p, 'nom invalide');
    return x;
  };
  return {
    schema: POINTER_SCHEMA_ID, version: 1, storage: 'gitlab-package',
    sha256: o.sha256,
    size: int(o.size, 'pointer.size', 0, LIMITS.assetBytes),
    projectId: int(o.projectId, 'pointer.projectId', 1, Number.MAX_SAFE_INTEGER),
    packageName: segment(o.packageName, 'pointer.packageName'),
    packageVersion: segment(o.packageVersion, 'pointer.packageVersion'),
    fileName: segment(o.fileName, 'pointer.fileName'),
  };
}

export function parseJson(text: string): unknown {
  if (text.length > LIMITS.jsonBytes) throw new ValidationError('json', 'fichier trop volumineux');
  try {
    return JSON.parse(text);
  } catch {
    if (/^(<<<<<<<|=======|>>>>>>>)/m.test(text)) {
      throw new ValidationError('json', 'le fichier contient des marqueurs de conflit Git. Fusionnez depuis FreeBand, pas en texte.');
    }
    throw new ValidationError('json', 'JSON illisible');
  }
}
