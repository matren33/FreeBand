import { useEffect, useState } from 'preact/hooks';
import { redirectUri } from '../gitlab/auth';
import type { MergeRequest, RemoteProject } from '../gitlab/provider';
import { studio } from '../state/studio';
import { useStudio } from './controls';

type Plan = NonNullable<Awaited<ReturnType<typeof studio.prepareMergeRequest>>>;

/** N'accepte qu'une adresse https : une valeur reçue du réseau ne devient jamais un lien `javascript:`. */
const Safe = ({ href, children }: { href: string; children: string }) =>
  (/^https:\/\//.test(href) ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>);

export function GitLabPanel() {
  const user = useStudio((s) => s.user), link = useStudio((s) => s.link), conflicts = useStudio((s) => s.conflicts);
  return (
    <>
      <div class="panel-head"><h2>GitLab</h2>{user && <button type="button" onClick={() => void studio.logout()}>Déconnecter {user.username}</button>}</div>
      {conflicts.length > 0 && (
        <section>
          <h3>{conflicts.length} point(s) à relire</h3>
          <ul class="list compact">{conflicts.map((c, i) => <li key={i}><p class="text">{c.message}</p></li>)}</ul>
          <button type="button" onClick={() => studio.patch({ conflicts: [] })}>J'ai relu</button>
        </section>
      )}
      {!user && <Connect />}
      {link ? <Linked /> : user && <Repositories />}
      {user && <Remember />}
    </>
  );
}

function Connect() {
  const settings = useStudio((s) => s.settings), vault = useStudio((s) => s.vault);
  const [host, setHost] = useState(settings.gitlabHost), [token, setToken] = useState(''), [client, setClient] = useState(settings.clientId), [phrase, setPhrase] = useState('');
  return (
    <>
      {vault && <form class="stack" onSubmit={(e) => { e.preventDefault(); void studio.unlock(phrase); setPhrase(''); }}>
        <label class="stack">Phrase secrète de cet appareil<input type="password" autocomplete="off" value={phrase} onInput={(e) => setPhrase(e.currentTarget.value)} /></label>
        <button type="submit" disabled={!phrase}>Déverrouiller</button>
      </form>}
      <form class="stack" onSubmit={(e) => { e.preventDefault(); void studio.connectPat(host, token); setToken(''); }}>
        <label class="stack">Instance<input type="text" value={host} onInput={(e) => setHost(e.currentTarget.value)} /></label>
        <label class="stack">Jeton d'accès personnel, portée api<input type="password" autocomplete="off" value={token} onInput={(e) => setToken(e.currentTarget.value)} /></label>
        <p class="meta">Le jeton reste dans cet onglet et n'est envoyé qu'à cette instance. Il n'est jamais écrit dans le projet.</p>
        <button type="submit" disabled={!token}>Se connecter</button>
      </form>
      <details>
        <summary>Connexion OAuth</summary>
        <form class="stack" onSubmit={(e) => { e.preventDefault(); void studio.connectOAuth(host, client.trim()); }}>
          <p class="meta">Créez une application GitLab non confidentielle, portée api, avec cette adresse de redirection : {redirectUri()}</p>
          <label class="stack">Identifiant de l'application<input type="text" value={client} onInput={(e) => setClient(e.currentTarget.value)} /></label>
          <button type="submit" disabled={!client.trim()}>Continuer sur GitLab</button>
        </form>
      </details>
    </>
  );
}

function Remember() {
  const [phrase, setPhrase] = useState('');
  if (studio.auth.credentials?.kind !== 'pat') return null;
  return (
    <details>
      <summary>Garder le jeton sur cet appareil</summary>
      <form class="stack" onSubmit={(e) => { e.preventDefault(); void studio.remember(phrase); setPhrase(''); }}>
        <label class="stack">Phrase secrète, 10 caractères ou plus<input type="password" autocomplete="new-password" value={phrase} onInput={(e) => setPhrase(e.currentTarget.value)} /></label>
        <p class="meta">Le jeton est chiffré avec cette phrase, que FreeBand ne garde pas.</p>
        <button type="submit" disabled={phrase.length < 10}>Chiffrer et garder</button>
      </form>
    </details>
  );
}

function Repositories() {
  const name = useStudio((s) => s.ws.project.name);
  const [title, setTitle] = useState(name), [visibility, setVisibility] = useState<'private' | 'public'>('private');
  const [search, setSearch] = useState(''), [list, setList] = useState<RemoteProject[] | null>(null);
  const find = async () => { try { setList(await studio.searchRemote(search)); } catch (e) { studio.notify('error', e instanceof Error ? e.message : String(e)); } };
  return (
    <>
      <form class="stack" onSubmit={(e) => { e.preventDefault(); void studio.createRepository(title, visibility); }}>
        <h3>Envoyer ce projet</h3>
        <label class="stack">Nom du nouveau dépôt<input type="text" value={title} onInput={(e) => setTitle(e.currentTarget.value)} /></label>
        <label class="stack">Visibilité<select value={visibility} onChange={(e) => setVisibility(e.currentTarget.value as 'private' | 'public')}><option value="private">Privé</option><option value="public">Public</option></select></label>
        <button type="submit" disabled={!title.trim()}>Créer le dépôt</button>
      </form>
      <form class="stack" onSubmit={(e) => { e.preventDefault(); void find(); }}>
        <h3>Ouvrir un dépôt</h3>
        <div class="row"><input type="search" aria-label="Chercher un dépôt" value={search} onInput={(e) => setSearch(e.currentTarget.value)} /><button type="submit">Chercher</button></div>
        {list && !list.length && <p class="meta">Aucun dépôt trouvé parmi les vôtres.</p>}
        <ul class="list compact">{list?.map((p) => <li key={p.id}><div class="list-head"><span>{p.path}</span><button type="button" onClick={() => void studio.openRemote(p)}>Ouvrir</button></div></li>)}</ul>
      </form>
    </>
  );
}

function Linked() {
  const link = useStudio((s) => s.link)!, user = useStudio((s) => s.user);
  const [message, setMessage] = useState('');
  const [branches, setBranches] = useState<string[]>([]);
  const [branch, setBranch] = useState(''), [title, setTitle] = useState(''), [description, setDescription] = useState('');
  const [mrs, setMrs] = useState<MergeRequest[] | null>(null), [plan, setPlan] = useState<Plan | null>(null);
  const [tag, setTag] = useState(''), [notes, setNotes] = useState(''), [stems, setStems] = useState(false);
  useEffect(() => { studio.branches().then(setBranches, () => setBranches([])); }, [link.projectId, link.branch, link.baseCommit]);
  const refresh = async () => { try { setMrs(await studio.mergeRequests()); } catch (e) { studio.notify('error', e instanceof Error ? e.message : String(e)); } };
  const share = async () => { try { await navigator.clipboard.writeText(studio.shareUrl()!); studio.notify('info', 'Lien copié. Il ouvre un dépôt public sans compte.'); } catch { studio.notify('info', studio.shareUrl()!); } };
  return (
    <>
      <section>
        <div class="list-head"><Safe href={link.webUrl}>{link.path}</Safe><button type="button" onClick={() => void share()}>Copier le lien</button></div>
        {link.upstream && <p class="meta">Fork de {link.upstream.path}</p>}
        <label class="param"><span>Branche</span><select value={link.branch} onChange={(e) => void studio.switchBranch(e.currentTarget.value)}>{[...new Set([link.branch, ...branches])].map((b) => <option key={b}>{b}</option>)}</select></label>
        <form class="stack" onSubmit={(e) => { e.preventDefault(); void studio.synchronize(message); setMessage(''); }}>
          {user && <label class="stack">Ce qui a changé<input type="text" value={message} placeholder="Refrain plus court" onInput={(e) => setMessage(e.currentTarget.value)} /></label>}
          <button type="submit" class="primary">{user ? 'Synchroniser' : 'Récupérer les changements'}</button>
        </form>
        <div class="row">
          {user && !link.upstream && <button type="button" onClick={() => void studio.forkRemote()}>Créer mon fork</button>}
          <button type="button" onClick={() => void studio.unlink()}>Délier</button>
        </div>
      </section>
      {user && <details>
        <summary>Proposer un arrangement</summary>
        <form class="stack" onSubmit={(e) => { e.preventDefault(); void studio.propose({ branch: branch.trim(), title: title.trim(), description }).then((mr) => { if (mr) { studio.notify('info', `Merge Request !${mr.iid} ouverte.`); void refresh(); } }); }}>
          <label class="stack">Branche<input type="text" value={branch} placeholder="couplet-2" pattern="[A-Za-z0-9][A-Za-z0-9._\/\-]*" onInput={(e) => setBranch(e.currentTarget.value)} /></label>
          <label class="stack">Titre<input type="text" value={title} placeholder="Deuxième couplet" onInput={(e) => setTitle(e.currentTarget.value)} /></label>
          <label class="stack">Description<textarea rows={3} value={description} onInput={(e) => setDescription(e.currentTarget.value)} /></label>
          <button type="submit" disabled={!branch.trim() || !title.trim()}>Ouvrir la Merge Request</button>
        </form>
      </details>}
      {user && <details onToggle={(e) => { if (e.currentTarget.open && !mrs) void refresh(); }}>
        <summary>Merge Requests</summary>
        {mrs && !mrs.length && <p class="meta">Aucune Merge Request ouverte.</p>}
        <ul class="list compact">{mrs?.map((m) => (
          <li key={m.iid}>
            <Safe href={m.webUrl}>{`!${m.iid} ${m.title}`}</Safe>
            <span class="meta">{m.author}, {m.sourceBranch} vers {m.targetBranch}{m.hasConflicts ? ', en conflit' : ''}</span>
            <button type="button" onClick={() => void studio.prepareMergeRequest(m.iid).then((p) => setPlan(p ?? null))}>Fusionner la musique</button>
          </li>
        ))}</ul>
        {plan && <div class="callout">
          <p>{plan.conflicts.length ? `${plan.conflicts.length} point(s) à relire :` : 'Aucun conflit musical.'}</p>
          <ul class="list compact">{plan.conflicts.map((c, i) => <li key={i}><p class="text">{c.message}</p></li>)}</ul>
          <p>Continuer réécrit la branche {plan.mr.sourceBranch} au-dessus de {plan.mr.targetBranch}. Ses anciens commits quittent cette branche et restent dans {plan.backupBranch}.</p>
          <div class="row">
            <button type="button" onClick={() => void studio.run('Fusion de la Merge Request', plan.apply).then(() => { if (studio.state.notice?.kind !== 'error') { setPlan(null); studio.notify('info', 'La Merge Request est prête à être acceptée sur GitLab.'); void refresh(); } })}>Réécrire la branche</button>
            <button type="button" onClick={() => setPlan(null)}>Annuler</button>
          </div>
        </div>}
      </details>}
      {user && <details>
        <summary>Créer une version</summary>
        <form class="stack" onSubmit={(e) => { e.preventDefault(); void studio.release(tag.trim(), notes, stems); }}>
          <label class="stack">Nom<input type="text" value={tag} placeholder="v1.0-demo" onInput={(e) => setTag(e.currentTarget.value)} /></label>
          <label class="stack">Notes<textarea rows={2} value={notes} onInput={(e) => setNotes(e.currentTarget.value)} /></label>
          <label class="check"><input type="checkbox" checked={stems} onChange={(e) => setStems(e.currentTarget.checked)} />Joindre les pistes séparées en WAV</label>
          <button type="submit" disabled={!tag.trim()}>Créer la version</button>
        </form>
      </details>}
    </>
  );
}
