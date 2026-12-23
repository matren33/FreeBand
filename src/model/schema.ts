/**
 * Format de projet FreeBand, version 1.
 *
 * Règles qui rendent le format compatible avec Git :
 * - Toute entité porte un `id` stable. Les tableaux sont des ENSEMBLES d'entités :
 *   l'ordre du fichier vient de la sérialisation canonique, jamais de l'interface.
 * - Le temps musical est un entier de ticks (PPQ = 960). Le temps audio est en secondes,
 *   arrondi à la microseconde. Aucun flottant instable n'entre dans le fichier.
 * - Aucun octet audio n'est dans `project.json` : seulement l'empreinte SHA-256.
 * - Aucune date, aucun nom de machine, aucun état d'interface : deux projets égaux
 *   donnent deux fichiers identiques à l'octet près.
 */

export const SCHEMA_ID = 'freeband/project';
export const SCHEMA_VERSION = 1;
/** Ticks par noire. */
export const PPQ = 960;

export type Id = string;
export type Sha256 = string;
export type Ticks = number;

export interface Project {
  schema: typeof SCHEMA_ID;
  version: typeof SCHEMA_VERSION;
  id: Id;
  name: string;
  /** Image du projet : une petite image carrée en `data:`. Elle suit le projet partout (dépôt, archive, salon). */
  cover?: string;
  /** Paroles et notes libres, en texte simple. */
  lyrics?: string;
  /** Personnes qui ont modifié la musique. Chacun n'écrit que sa propre fiche : pas de conflit entre membres. */
  people?: Person[];
  tempo: Tempo;
  loop: LoopRegion;
  tracks: Track[];
  master: Master;
  /** Table des médias référencés, indexée par empreinte SHA-256 du fichier. */
  assets: Record<Sha256, AssetMeta>;
}

export interface Person {
  /** Propre à un navigateur, tiré au hasard : ce n'est pas un compte. */
  id: Id;
  name: string;
  /** Pistes modifiées par cette personne, triées. */
  tracks: Id[];
}

export interface Tempo {
  bpm: number;
  numerator: number;
  /** 1, 2, 4, 8 ou 16. */
  denominator: number;
}

export interface LoopRegion {
  enabled: boolean;
  start: Ticks;
  end: Ticks;
}

export type TrackKind = 'audio' | 'instrument' | 'bus';

export interface Track {
  id: Id;
  name: string;
  kind: TrackKind;
  /** Position verticale. Une valeur fractionnaire permet d'insérer sans renuméroter. */
  order: number;
  /** Indice dans la palette de l'interface. */
  color: number;
  volumeDb: number;
  /** -1 (gauche) à 1 (droite). */
  pan: number;
  mute: boolean;
  solo: boolean;
  /** Routage : `master` ou l'id d'une piste `bus`. */
  output: Id | 'master';
  instrument?: Instrument;
  effects: Effect[];
  automation: AutomationLane[];
  clips: Clip[];
}

export type InstrumentType = 'synth' | 'keys' | 'pluck' | 'drums';

export interface Instrument {
  type: InstrumentType;
  params: Record<string, number>;
}

export type EffectType =
  | 'eq' | 'eq3' | 'graphicEq' | 'filter' | 'autoFilter' | 'exciter'
  | 'compressor' | 'opto' | 'multiband' | 'maximizer' | 'gate' | 'deesser' | 'transient'
  | 'autoTune' | 'pitch' | 'octaver' | 'doubler'
  | 'saturation' | 'distortion' | 'amp' | 'bitcrusher' | 'ringMod'
  | 'chorus' | 'flanger' | 'phaser' | 'tremolo' | 'vibrato' | 'rotary'
  | 'delay' | 'pingPong' | 'tapeEcho' | 'reverb' | 'space' | 'shimmer'
  | 'stereo' | 'autoPan' | 'utility';

export interface Effect {
  id: Id;
  type: EffectType;
  order: number;
  enabled: boolean;
  params: Record<string, number>;
}

export interface Master {
  volumeDb: number;
  effects: Effect[];
  limiter: { enabled: boolean; ceilingDb: number };
}

export type Clip = AudioClip | MidiClip;

interface ClipBase {
  id: Id;
  name: string;
  start: Ticks;
  muted: boolean;
  /** Présent quand une fusion a gardé deux prises concurrentes. */
  conflict?: ConflictMarker;
}

export interface ConflictMarker {
  /** Commun aux deux prises d'un même conflit. */
  group: Id;
  side: 'ours' | 'theirs';
}

export interface AudioClip extends ClipBase {
  kind: 'audio';
  asset: Sha256;
  /** Début de lecture dans le média. */
  offsetSec: number;
  /** En secondes et non en ticks : un changement de tempo ne coupe pas la prise. */
  durationSec: number;
  gainDb: number;
  fadeInSec: number;
  fadeOutSec: number;
}

export interface MidiClip extends ClipBase {
  kind: 'midi';
  duration: Ticks;
  notes: Note[];
}

export interface Note {
  id: Id;
  /** Relatif au début du clip. */
  tick: Ticks;
  duration: Ticks;
  /** 0 à 127. */
  pitch: number;
  /** 1 à 127. */
  velocity: number;
}

/** `volume`, `pan` ou `fx:<id de l'effet>:<paramètre>`. */
export type AutomationTarget = string;

export interface AutomationLane {
  /** L'id d'une courbe EST sa cible : au plus une courbe par paramètre. */
  id: AutomationTarget;
  enabled: boolean;
  points: AutomationPoint[];
}

export interface AutomationPoint {
  id: Id;
  tick: Ticks;
  /** Dans l'unité du paramètre (dB, Hz, ratio…). */
  value: number;
  curve: 'linear' | 'hold';
}

export interface AssetMeta {
  name: string;
  mime: string;
  /** Extension du fichier dans `assets/`, sans point. */
  ext: string;
  size: number;
  durationSec: number;
  sampleRate: number;
  channels: number;
}

/* ------------------------------------------------------------------ */
/* annotations/<id>.json : un fichier par commentaire                  */
/* ------------------------------------------------------------------ */

export const ANNOTATION_SCHEMA_ID = 'freeband/annotation';

export interface Annotation {
  schema: typeof ANNOTATION_SCHEMA_ID;
  version: 1;
  id: Id;
  tick: Ticks;
  /** `null` : le commentaire vise tout le projet. */
  trackId: Id | null;
  author: string;
  text: string;
  resolved: boolean;
  /** Horloge en millisecondes, utile à la fusion : la plus récente gagne. */
  createdAt: number;
  updatedAt: number;
  replies: AnnotationReply[];
}

export interface AnnotationReply {
  id: Id;
  author: string;
  text: string;
  createdAt: number;
}

/* ------------------------------------------------------------------ */
/* assets/<sha256>.<ext>.ptr.json : média lourd stocké hors de Git     */
/* ------------------------------------------------------------------ */

export const POINTER_SCHEMA_ID = 'freeband/asset-pointer';

export interface AssetPointer {
  schema: typeof POINTER_SCHEMA_ID;
  version: 1;
  sha256: Sha256;
  size: number;
  storage: 'gitlab-package';
  /** Projet qui héberge le paquet : reste valable après un fork. */
  projectId: number;
  packageName: string;
  packageVersion: string;
  fileName: string;
}

/** Instantané complet de ce qui est versionné, hors octets des médias. */
export interface Workspace {
  project: Project;
  annotations: Record<Id, Annotation>;
}
