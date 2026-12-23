import * as cmd from '../model/commands';
import type { Track } from '../model/schema';
import { Store } from '../state/store';
import { studio } from '../state/studio';

export interface Question { title: string; text: string; action: string; run: () => void }

/** Question en attente, affichée par `ConfirmDialog`. */
export const question = new Store<{ open: Question | null }>({ open: null });

export function askRemoveProject(p: { id: string; name: string }, then: () => void): void {
  question.set({ open: {
    title: 'Effacer le projet',
    text: `Voulez-vous vraiment effacer « ${p.name} » de cet appareil ? Cette action est définitive.`,
    action: 'Effacer',
    run: () => void studio.run('Effacement', () => studio.removeProject(p.id)).then(then),
  } });
}

export function askRemoveTrack(t: Track): void {
  const n = t.clips.length;
  question.set({ open: {
    title: 'Supprimer la piste',
    text: `Voulez-vous vraiment supprimer la piste « ${t.name} »${n ? ` et ${n > 1 ? `ses ${n} clips` : 'son clip'}` : ''} ? Vous pourrez encore annuler avec Ctrl+Z.`,
    action: 'Supprimer',
    run: () => studio.edit((p) => cmd.removeTrack(p, t.id)),
  } });
}
