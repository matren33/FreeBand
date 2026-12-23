import { useState } from 'preact/hooks';
import { songBytes } from '../p2p/live';
import { formatBytes, studio } from '../state/studio';
import { useSelect } from '../state/store';
import { Field, useStudio } from './controls';
import { activity, Participants, personColor } from './People';

const copy = async (text: string, done = 'Code copié.') => { try { await navigator.clipboard.writeText(text); studio.notify('info', done); } catch { studio.notify('info', 'Copiez le code à la main.'); } };

function LiveRoomSection() {
  const s = useStudio((x) => x), { presence } = useSelect(studio.others, (x) => x);
  const [code, setCode] = useState('');
  const { room, settings } = s;
  const limit = (key: 'roomPeople' | 'roomMb', label: string, min: number, max: number) => (
    <label class="param"><span>{label}</span><Field type="number" label={label} min={String(min)} max={String(max)} step="1" value={String(settings[key])}
      onCommit={(v) => { const n = Math.round(Number(v)); if (n) studio.setSettings({ [key]: Math.min(max, Math.max(min, n)) }); }} /></label>
  );
  const name = <label class="param"><span>Votre nom</span><Field label="Votre nom" value={settings.author} maxLength={40} placeholder="Anonyme" onCommit={(author) => studio.renameSelf(author)} /></label>;
  if (!room) return (
    <section>
      <p>Jouez et modifiez la même musique en même temps. Chaque changement et chaque son arrive chez tous.</p>
      {name}
      <button type="button" class="primary" onClick={() => void studio.createRoom()}>Créer un salon</button>
      <form class="stack" onSubmit={(e) => { e.preventDefault(); if (code.trim()) void studio.joinRoom(code); }}>
        <label class="stack">Code reçu<input type="text" value={code} placeholder="abcd-efgh-jkmn" maxLength={24} autocomplete="off" spellcheck={false} onInput={(e) => setCode(e.currentTarget.value)} /></label>
        <button type="submit" disabled={code.replace(/[^a-z0-9]/gi, '').length !== 12}>Rejoindre le salon</button>
      </form>
      <details>
        <summary>Limites des salons que vous créez</summary>
        <div class="stack">{limit('roomPeople', 'Personnes', 2, 8)}{limit('roomMb', 'Sons, en Mo', 10, 1000)}
          <p class="meta">L'hôte envoie chaque son à tous : une limite basse soulage sa connexion. La taille borne aussi les copies gardées sur cet appareil, par musique.</p></div>
      </details>
      <p class="meta">Le code donne accès à la musique : ne l'envoyez qu'aux personnes voulues. Les membres voient votre adresse IP.</p>
    </section>
  );
  const url = studio.roomUrl();
  return (
    <section>
      <p class="code">{room.code}</p>
      <div class="row">
        <button type="button" class="primary" onClick={() => void copy(room.code)}>Copier le code</button>
        {url && <button type="button" onClick={() => void copy(url, 'Lien copié.')}>Copier le lien</button>}
        <button type="button" onClick={() => void studio.leaveRoom()}>Quitter</button>
      </div>
      {room.members.length > 0 && <>
        <h3>{room.members.length} sur {room.max} personnes</h3>
        <ul class="people">{room.members.map((m) => (
          <li key={m.id}>
            <span class="dot" style={{ background: personColor(m) }}>{[...m.name][0]?.toUpperCase()}</span>
            <span><b>{m.name}</b>{m.id === room.me && ' (vous)'}{m.host && <span class="meta"> hôte</span>}<br /><span class="meta">{m.id === room.me ? 'connecté à ce salon' : activity(presence.get(m.id), s.ws.project) || 'présent'}</span></span>
          </li>
        ))}</ul>
        <p class="meta">Sons : {formatBytes(songBytes(s.ws))} sur {room.maxMb} Mo.</p>
      </>}
      {room.phase === 'seeking' && <p class="meta">Recherche du salon.</p>}
      {room.phase === 'lost' && <p class="meta">Connexion perdue. Nouvelle tentative en cours.</p>}
      {name}
      <p class="meta">Si l'hôte part, une autre personne prend sa place et le code reste le même.</p>
    </section>
  );
}

export function PeerPanel() {
  const s = useStudio((x) => x);
  const [code, setCode] = useState(''), [label, setLabel] = useState('');
  const [out, setOut] = useState<{ kind: 'offer' | 'answer'; code: string } | null>(null), [pasted, setPasted] = useState('');
  return (
    <>
      <div class="panel-head"><h2>Salon en direct</h2></div>
      <LiveRoomSection />
      <Participants />
      {s.transfer && <div class="stack" role="status"><span>{s.transfer.label} : {formatBytes(s.transfer.received)} sur {formatBytes(s.transfer.total)}</span><progress max={s.transfer.total} value={s.transfer.received} /></div>}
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
      <details>
        <summary>Autres façons de se connecter</summary>
        <div class="stack">
          {!s.room && <>
            <h3>Salon par le dépôt GitLab</h3>
            <p class="meta">Pour se trouver sans relais public. Réservé aux membres du dépôt lié.</p>
            <label class="stack">Code reçu, ou vide pour créer un salon<input type="text" value={code} placeholder="abcd-efgh-jkmn" onInput={(e) => setCode(e.currentTarget.value)} /></label>
            <button type="button" disabled={!s.link || !s.user} title={s.link && s.user ? '' : 'Exige un dépôt GitLab lié et une connexion'} onClick={() => void (code.trim() ? studio.joinRoom(code, 'gitlab') : studio.createRoom('gitlab'))}>Ouvrir par GitLab</button>
          </>}
          <h3>Brouillon par copier-coller</h3>
          <p class="meta">Sans aucun service : vous échangez deux codes, puis envoyez un brouillon que l'autre écoute avant de fusionner.</p>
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
