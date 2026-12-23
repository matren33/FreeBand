import { useLayoutEffect, useRef } from 'preact/hooks';
import { setLyrics } from '../model/commands';
import { LIMITS } from '../model/validate';
import { studio } from '../state/studio';
import { useStudio } from './controls';

/** Bascule entre les deux panneaux de texte. */
export function TextTabs() {
  const side = useStudio((s) => s.side);
  const open = useStudio((s) => Object.values(s.ws.annotations).filter((a) => !a.resolved).length);
  const tab = (id: 'lyrics' | 'comments', label: string) => <button type="button" aria-pressed={side === id} onClick={() => studio.patch({ side: id })}>{label}</button>;
  return <div class="segments text-tabs" role="group" aria-label="Textes">{tab('lyrics', 'Paroles et notes')}{tab('comments', `Commentaires${open ? ` (${open})` : ''}`)}</div>;
}

export function LyricsPanel() {
  const lyrics = useStudio((s) => (s.preview?.workspace.project ?? s.ws.project).lyrics ?? ''), locked = useStudio((s) => !!s.preview);
  const field = useRef<HTMLTextAreaElement>(null);
  // Le texte d'une autre personne, ou une annulation, ne doit pas envoyer le curseur à la fin.
  useLayoutEffect(() => {
    const el = field.current!;
    const old = el.value;
    if (old === lyrics) return;
    const { selectionStart, selectionEnd } = el;
    let same = 0;
    while (same < old.length && old[same] === lyrics[same]) same++;
    const shift = (at: number) => (at <= same ? at : Math.max(same, at + lyrics.length - old.length));
    el.value = lyrics;
    if (document.activeElement === el) el.setSelectionRange(shift(selectionStart), shift(selectionEnd));
  }, [lyrics]);
  return (
    <>
      <TextTabs />
      <textarea ref={field} class="lyrics" aria-label="Paroles et notes" placeholder="Couplet, refrain, accords, idées…" maxLength={LIMITS.lyrics} readOnly={locked} spellcheck
        onInput={(e) => { const text = e.currentTarget.value; studio.edit((p) => setLyrics(p, text), 'lyrics'); }} />
    </>
  );
}
