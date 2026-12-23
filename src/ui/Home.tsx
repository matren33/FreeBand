import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { Backup } from '../storage/backups';
import type { ProjectEntry } from '../storage/projects';
import { formatBytes, studio } from '../state/studio';
import { askRemoveProject } from './confirm';
import { IconButton, useStudio } from './controls';
import { Icon } from './icons';
import { applyCover, openMenu, pickCover, pickProject, toggleMenu, type MenuList } from './menu';
import { tape } from './theme';
import type { OpenDialog } from './TopBar';

function when(at: number): string {
  const day = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((day(Date.now()) - day(at)) / 86_400_000);
  if (days <= 0) return `Aujourd'hui, ${new Date(at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
  if (days === 1) return 'Hier';
  return new Date(at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** L'image choisie, ou l'arrangement du morceau en miniature. */
function Cover({ project: p }: { project: ProjectEntry }) {
  if (p.cover) return <img src={p.cover} alt="" draggable={false} />;
  if (!p.strips.length) return <Icon name="wave" />;
  const row = 76 / Math.max(4, p.strips.length), top = (100 - row * p.strips.length) / 2;
  return (
    <svg viewBox="0 0 100 100" aria-hidden="true">
      {p.strips.map((s, i) => s.clips.map(([start, length], j) => (
        <rect key={`${i}-${j}`} x={12 + start * 76} y={top + i * row} width={Math.max(0.6, length * 76 - 0.6)} height={row - 1.6} fill={tape(s.color)} />
      )))}
    </svg>
  );
}

function Card({ project: p, open, refresh, openDialog }: { project: ProjectEntry; open: boolean; refresh: () => void; openDialog: OpenDialog }) {
  const inRoom = useStudio((s) => !!s.room) && open;
  const self = useStudio((s) => s.settings.person), others = p.people.filter((x) => x.id !== self).map((x) => x.name);
  const [over, setOver] = useState(false);
  const enter = () => void studio.enter(p.id);
  const choose = () => pickCover(p.id, refresh);
  const items = (): MenuList => [
    { label: 'Ouvrir', run: enter },
    { label: 'Exporter…', run: () => void studio.select(p.id).then((ok) => { if (ok) openDialog('export'); }) },
    { label: p.cover ? 'Changer l\'image…' : 'Ajouter une image…', run: choose },
    !!p.cover && { label: 'Retirer l\'image', run: () => void studio.run('Retrait de l\'image', () => studio.setCover(p.id, null)).then(refresh) },
    null,
    { label: 'Effacer…', danger: true, run: () => askRemoveProject(p, refresh) },
  ];
  // Une image lâchée sur la carte devient celle du projet.
  const files = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
  return (
    <li class={`card${over ? ' over' : ''}`} onContextMenu={(e) => openMenu(e, { title: p.name, items: items() })}
      onDragOver={(e) => { if (files(e)) { e.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const file = [...(e.dataTransfer?.files ?? [])].find((f) => f.type.startsWith('image/'));
        if (file) { e.preventDefault(); void applyCover(p.id, file).then(refresh); }
      }}>
      <div class="card-top">
        <button type="button" class="card-cover" aria-label={`Ouvrir ${p.name}`} onClick={enter}><Cover project={p} /></button>
        <IconButton icon="image" label={`${p.cover ? 'Changer' : 'Ajouter'} l'image de ${p.name}`} onClick={choose} />
      </div>
      <div class="card-foot">
        <div class="card-text">
          <h2 title={p.name}>{p.name}</h2>
          {others.length > 0 && <p class="with" title={others.join(', ')}>Avec {others.join(', ')}</p>}
          <p class="meta">{inRoom ? 'Salon en cours' : when(p.updatedAt)}</p>
        </div>
        <button type="button" class="icon" title="Autres actions" aria-label={`Autres actions pour ${p.name}`} aria-haspopup="menu" onClick={(e) => toggleMenu(e.currentTarget, p.name, items())}><Icon name="more" /></button>
      </div>
    </li>
  );
}

/** Écran d'arrivée : les projets de cet appareil, puis les copies de sécurité des salons. */
export function Home({ openDialog, children }: { openDialog: OpenDialog; children: ComponentChildren }) {
  const saved = useStudio((s) => s.saved), current = useStudio((s) => s.ws.project.id);
  const [list, setList] = useState<ProjectEntry[] | null>(null), [copies, setCopies] = useState<Backup[]>([]), [confirm, setConfirm] = useState<string | null>(null);
  const refresh = () => void Promise.all([studio.listProjects().then(setList), studio.listBackups().then(setCopies)]).catch((e: Error) => studio.notify('error', e.message));
  // Au premier affichage, le projet d'exemple peut ne pas être encore écrit.
  useEffect(() => { if (saved === 'saving') void studio.save(); else refresh(); }, [saved, current]);
  return (
    <div class="home">
      <header class="topbar">
        <span class="brand">FreeBand</span>
        <IconButton icon="gear" label="Réglages" onClick={() => openDialog('settings')} />
      </header>
      {children}
      <div class="home-body">
        <div class="home-head">
          <h1>Mes projets</h1>
          <button type="button" title="Un projet FreeBand, ou des sons pour en créer un" onClick={pickProject}>Importer</button>
          <button type="button" class="primary" onClick={() => void studio.newProject()}>Nouveau projet</button>
        </div>
        {list && (list.length
          ? <ul class="cards">{list.map((p) => <Card key={p.id} project={p} open={p.id === current} refresh={refresh} openDialog={openDialog} />)}</ul>
          : <p class="home-empty">Aucun projet sur cet appareil. Créez-en un, ou importez-en un.</p>)}
        {copies.length > 0 && <section class="copies">
          <h2>Copies de sécurité des salons</h2>
          <p class="meta">Prises quand la connexion coupe et avant de réunir deux versions. Une copie s'ouvre comme un projet à part.</p>
          <ul class="list compact">{copies.map((c) => (
            <li key={c.key}><div class="list-head">
              <span>{c.name}<br /><span class="meta">{c.reason}, {new Date(c.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}, {formatBytes(c.bytes)}</span></span>
              {confirm === c.key
                ? <><button type="button" class="danger" onClick={() => void studio.removeBackup(c.key).then(refresh)}>Effacer définitivement</button><button type="button" onClick={() => setConfirm(null)}>Annuler</button></>
                : <><button type="button" onClick={() => void studio.openBackup(c.key)}>Ouvrir</button><button type="button" onClick={() => setConfirm(c.key)}>Effacer</button></>}
            </div></li>
          ))}</ul>
        </section>}
      </div>
    </div>
  );
}
