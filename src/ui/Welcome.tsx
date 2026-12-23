import { useEffect, useRef, useState } from 'preact/hooks';
import { cleanText } from '../model/validate';
import { formatBytes, studio } from '../state/studio';
import { useStudio } from './controls';
import { tape } from './theme';

/** Première visite : le nom, une seule fois. Il sert ensuite partout, dans les salons comme dans les commentaires. */
export function Welcome() {
  const open = useStudio((s) => s.welcome);
  const [name, setName] = useState('');
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) field.current?.focus(); }, [open]);
  if (!open) return null;
  const clean = cleanText(name, 40);
  return (
    <form class="cover welcome" aria-labelledby="welcome-title" onSubmit={(e) => { e.preventDefault(); if (clean) studio.introduce(clean); }}>
      <h2 id="welcome-title">Qui êtes-vous ?</h2>
      <input ref={field} type="text" name="nickname" autocomplete="nickname" aria-label="Nom d'utilisateur" placeholder="Nom d'utilisateur" maxLength={40} value={name} onInput={(e) => setName(e.currentTarget.value)} />
      <button type="submit" class="primary" disabled={!clean}>Entrer</button>
    </form>
  );
}

/** Ouverture d'une musique : une bande par son, à la couleur de sa piste, allumée quand le son est prêt. */
export function LoadingScreen() {
  const s = useStudio((x) => x);
  if (!s.ready) return <div class="cover" role="status"><h2>FreeBand</h2><p>{s.notice?.text ?? 'Ouverture du studio'}</p></div>;
  if (!s.opening) return null;
  const sounds = new Map(s.ws.project.tracks.flatMap((t) => t.clips.flatMap((c) => (c.kind === 'audio' ? [[c.asset, t.color] as const] : []))));
  const done = [...sounds.keys()].filter((sha) => s.assets[sha] === 'ready').length;
  return (
    <div class="cover loading" role="status">
      <h2>{s.ws.project.name}</h2>
      <div class="reel" aria-hidden="true">{[...sounds].map(([sha, color]) => <span key={sha} style={s.assets[sha] === 'ready' ? { background: tape(color) } : {}} />)}</div>
      <p>{s.transfer ? `Réception de ${s.transfer.label}, ${formatBytes(s.transfer.received)} sur ${formatBytes(s.transfer.total)}` : `${done} sur ${sounds.size} ${sounds.size > 1 ? 'sons prêts' : 'son prêt'}`}</p>
      <button type="button" onClick={() => studio.skipLoading()}>Continuer sans attendre</button>
    </div>
  );
}
