import { useState } from 'preact/hooks';
import { formatBytes, studio } from '../state/studio';
import { Field, useStudio } from './controls';

export function PeerPanel() {
  const s = useStudio((x) => x);
  const [code, setCode] = useState(''), [label, setLabel] = useState('');
  const [out, setOut] = useState<{ kind: 'offer' | 'answer'; code: string } | null>(null), [pasted, setPasted] = useState('');
  const copy = async (text: string) => { try { await navigator.clipboard.writeText(text); studio.notify('info', 'Code copié.'); } catch { studio.notify('info', 'Copiez le code à la main.'); } };
  return (
    <>
      <div class="panel-head"><h2>Échange direct</h2></div>
      <p class="meta">Les brouillons et les pistes passent d'un navigateur à l'autre, sans serveur de stockage. Votre adresse IP est visible par la personne connectée.</p>
      <label class="param"><span>Votre nom</span><Field label="Votre nom" value={s.settings.author} maxLength={60} onCommit={(author) => studio.setSettings({ author })} /></label>

      {s.peers.length > 0 && <section>
        <h3>Connectés</h3>
        <label class="stack">Titre du brouillon<input type="text" value={label} placeholder="Pont, deuxième essai" maxLength={120} onInput={(e) => setLabel(e.currentTarget.value)} /></label>
        <ul class="list compact">{s.peers.map((p) => (
          <li key={p.id}>
            <div class="list-head"><b>{p.name}</b><span class="meta">code de sûreté {p.safety}</span></div>
            {p.ready && !p.sameProject && <span class="meta">Travaille sur un autre projet : votre brouillon s'ouvrira chez cette personne comme un nouveau projet.</span>}
            <div class="row"><button type="button" class="primary" disabled={!p.ready} onClick={() => void studio.sendDraft(p.id, label)}>Envoyer le brouillon</button><button type="button" onClick={() => studio.disconnect(p.id)}>Couper</button></div>
          </li>
        ))}</ul>
        <p class="meta">Comparez le code de sûreté de vive voix : il est identique des deux côtés si personne n'intercepte.</p>
      </section>}
      {s.transfer && <div class="stack" role="status"><span>{s.transfer.label} : {formatBytes(s.transfer.received)} sur {formatBytes(s.transfer.total)}</span><progress max={s.transfer.total} value={s.transfer.received} /></div>}

      <section>
        <h3>Salon</h3>
        {s.room ? <>
          <p class="code">{s.room.code}</p>
          <p class="meta">{s.room.via === 'tab' ? 'Ouvrez FreeBand dans un autre onglet et saisissez ce code.' : 'Les membres du dépôt GitLab saisissent ce code pour vous rejoindre.'}</p>
          <div class="row"><button type="button" onClick={() => void copy(s.room!.code)}>Copier</button><button type="button" onClick={() => void studio.leaveRoom()}>Fermer le salon</button></div>
        </> : <>
          <label class="stack">Code reçu, ou vide pour créer un salon<input type="text" value={code} placeholder="abcd-efgh-jkmn" onInput={(e) => setCode(e.currentTarget.value)} /></label>
          <div class="row">
            <button type="button" disabled={!s.link || !s.user} title={s.link && s.user ? '' : 'Exige un dépôt GitLab lié et une connexion'} onClick={() => void studio.openRoom('gitlab', code.trim() || undefined)}>Par le dépôt GitLab</button>
            <button type="button" onClick={() => void studio.openRoom('tab', code.trim() || undefined)}>Entre deux onglets</button>
          </div>
        </>}
      </section>

      <details>
        <summary>Connexion par copier-coller</summary>
        <div class="stack">
          <p class="meta">1. Une personne crée une invitation et l'envoie. 2. L'autre la colle ici et renvoie la réponse. 3. La première colle la réponse.</p>
          <div class="row"><button type="button" onClick={() => void studio.invite().then((c) => { if (c) setOut({ kind: 'offer', code: c }); })}>Créer une invitation</button></div>
          {out && <><label class="stack">{out.kind === 'offer' ? 'Invitation à envoyer' : 'Réponse à renvoyer'}<textarea rows={4} readOnly value={out.code} onFocus={(e) => e.currentTarget.select()} /></label><button type="button" onClick={() => void copy(out.code)}>Copier</button></>}
          <label class="stack">Code reçu<textarea rows={4} value={pasted} onInput={(e) => setPasted(e.currentTarget.value)} /></label>
          <button type="button" disabled={!pasted.trim()} onClick={() => {
            if (out?.kind === 'offer') void studio.acceptAnswer(pasted).then(() => { setPasted(''); setOut(null); });
            else void studio.answerInvite(pasted).then((c) => { if (c) { setOut({ kind: 'answer', code: c }); setPasted(''); } });
          }}>{out?.kind === 'offer' ? 'Valider la réponse' : 'Répondre à l\'invitation'}</button>
        </div>
      </details>
    </>
  );
}
