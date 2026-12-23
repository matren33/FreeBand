import { useState } from 'preact/hooks';
import { findTrack } from '../model/commands';
import { formatPosition } from '../model/time';
import { studio } from '../state/studio';
import { useStudio } from './controls';
import { TextTabs } from './LyricsPanel';

const when = (t: number): string => (t ? new Date(t).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');

/** Le texte est toujours rendu comme nœud texte : une balise importée reste visible et inerte. */
export function CommentsPanel() {
  const ws = useStudio((s) => s.preview?.workspace ?? s.ws);
  const [text, setText] = useState('');
  const [reply, setReply] = useState<{ id: string; text: string } | null>(null);
  const list = Object.values(ws.annotations).sort((a, b) => a.tick - b.tick || a.createdAt - b.createdAt);
  return (
    <>
      <TextTabs />
      <form class="stack" onSubmit={(e) => { e.preventDefault(); studio.addAnnotation(text); setText(''); }}>
        <label class="stack">À la tête de lecture, sur la piste choisie
          <textarea rows={3} maxLength={4000} value={text} onInput={(e) => setText(e.currentTarget.value)} />
        </label>
        <button type="submit" disabled={!text.trim()}>Commenter</button>
      </form>
      {!list.length && <p class="meta">Aucun commentaire. Chacun devient un fichier dans annotations/, donc deux personnes peuvent commenter en même temps sans conflit.</p>}
      <ul class="list">
        {list.map((a) => (
          <li key={a.id} class={a.resolved ? 'done' : ''}>
            <div class="list-head">
              <button type="button" class="link" onClick={() => studio.seek(a.tick)}>{formatPosition(a.tick, ws.project.tempo)}</button>
              <span class="meta">{a.trackId ? findTrack(ws.project, a.trackId)?.name ?? 'Piste supprimée' : 'Projet'}</span>
            </div>
            <p class="text">{a.text}</p>
            <span class="meta">{a.author}, {when(a.createdAt)}</span>
            {a.replies.map((r) => <div class="reply" key={r.id}><p class="text">{r.text}</p><span class="meta">{r.author}, {when(r.createdAt)}</span></div>)}
            {reply?.id === a.id
              ? <form class="stack" onSubmit={(e) => { e.preventDefault(); studio.replyTo(a.id, reply.text); setReply(null); }}>
                  <textarea rows={2} aria-label="Réponse" value={reply.text} onInput={(e) => setReply({ id: a.id, text: e.currentTarget.value })} />
                  <div class="row"><button type="submit" disabled={!reply.text.trim()}>Répondre</button><button type="button" onClick={() => setReply(null)}>Annuler</button></div>
                </form>
              : <div class="row">
                  <button type="button" onClick={() => setReply({ id: a.id, text: '' })}>Répondre</button>
                  <button type="button" onClick={() => studio.updateAnnotation(a.id, (x) => ({ ...x, resolved: !x.resolved }))}>{a.resolved ? 'Rouvrir' : 'Marquer réglé'}</button>
                  <button type="button" class="danger" onClick={() => studio.removeAnnotation(a.id)}>Supprimer</button>
                </div>}
          </li>
        ))}
      </ul>
    </>
  );
}
