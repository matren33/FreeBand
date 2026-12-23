import type { WavFormat } from './wav';

export type ExportFormat = WavFormat | 'mp3' | 'm4a' | 'ogg';

/** Formats proposés, du plus courant au plus technique. `hint` : une phrase, pour choisir sans être technicien. */
export const EXPORT_FORMATS: readonly { id: ExportFormat; name: string; ext: string; mime: string; hint: string }[] = [
  { id: 'mp3', name: 'MP3', ext: 'mp3', mime: 'audio/mpeg', hint: 'Lu partout et 6 fois plus léger qu\'un WAV, avec une perte à peine audible.' },
  { id: 'm4a', name: 'M4A (AAC)', ext: 'm4a', mime: 'audio/mp4', hint: '8 fois plus léger qu\'un WAV et plus fidèle que le MP3 à poids égal.' },
  { id: 'ogg', name: 'OGG (Opus)', ext: 'ogg', mime: 'audio/ogg', hint: 'Le meilleur son pour son poids, mais certains lecteurs ne l\'ouvrent pas.' },
  { id: 'pcm16', name: 'WAV 16 bits', ext: 'wav', mime: 'audio/wav', hint: 'Qualité CD sans perte et lu partout, mais lourd : 11 Mo par minute.' },
  { id: 'pcm24', name: 'WAV 24 bits', ext: 'wav', mime: 'audio/wav', hint: 'Qualité studio sans perte, à choisir pour un mixage ou un mastering.' },
  { id: 'float32', name: 'WAV 32 bits flottants', ext: 'wav', mime: 'audio/wav', hint: 'Le plus lourd, pour continuer le travail dans un autre logiciel.' },
];
