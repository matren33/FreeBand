import { useRef } from 'preact/hooks';
import { formatPosition, formatSeconds, SNAP_VALUES, ticksToSeconds } from '../model/time';
import { studio, type SidePanel } from '../state/studio';
import { Icon } from './icons';
import { newTrackItems, pickArchive, pickCover, pickSounds, toggleMenu, useMenuOpen, type MenuList } from './menu';
import { Field, IconButton, useFrame, useStudio } from './controls';
import { Members } from './People';

export function Position() {
  const bars = useRef<HTMLSpanElement>(null), time = useRef<HTMLSpanElement>(null);
  useFrame(() => {
    if (!bars.current || !time.current) return;
    const tick = studio.engine.position(), { tempo } = studio.project;
    const a = formatPosition(tick, tempo), b = formatSeconds(ticksToSeconds(tick, tempo.bpm));
    if (bars.current.textContent !== a) { bars.current.textContent = a; time.current.textContent = b; }
  });
  return <div class="position" aria-label="Position"><span ref={bars}>1.1.00</span><span ref={time} class="meta">0:00.00</span></div>;
}

export type OpenDialog = (d: 'export' | 'settings') => void;

export function ProjectName() {
  const name = useStudio((s) => (s.preview?.workspace.project ?? s.ws.project).name);
  return <Field class="project-name" label="Nom du projet" value={name} maxLength={120} onCommit={(v) => { if (v.trim()) studio.edit((p) => ({ ...p, name: v.trim() })); }} />;
}

export function TempoFields() {
  const { tempo: t } = useStudio((s) => s.preview?.workspace.project ?? s.ws.project), grid = useStudio((s) => s.snap);
  const tempo = (p: Partial<typeof t>) => studio.edit((q) => ({ ...q, tempo: { ...q.tempo, ...p } }));
  const number = (v: string, min: number, max: number, apply: (n: number) => void) => { const n = Number(v.replace(',', '.')); if (Number.isFinite(n)) apply(Math.min(max, Math.max(min, n))); };
  return <>
    <label class="mini"><Field type="number" class="num" label="Tempo en battements par minute" min="20" max="400" step="0.1" value={String(t.bpm)} onCommit={(v) => number(v, 20, 400, (bpm) => tempo({ bpm }))} /> bpm</label>
    <label class="mini">
      <select aria-label="Signature" value={`${t.numerator}/${t.denominator}`} onChange={(e) => { const [numerator, denominator] = e.currentTarget.value.split('/').map(Number); tempo({ numerator: numerator!, denominator: denominator! }); }}>
        {[...new Set([`${t.numerator}/${t.denominator}`, '4/4', '3/4', '2/4', '5/4', '6/8', '7/8', '12/8'])].map((x) => <option key={x}>{x}</option>)}
      </select>
    </label>
    <label class="mini">Grille
      <select aria-label="Grille magnétique" value={String(grid)} onChange={(e) => studio.patch({ snap: Number(e.currentTarget.value) })}>
        {SNAP_VALUES.map((v) => <option key={v} value={String(v)}>{v === 0 ? 'libre' : v === 1 ? 'mesure 4/4' : `1/${v}`}</option>)}
      </select>
    </label>
  </>;
}

export function MenuButton({ openDialog }: { openDialog: OpenDialog }) {
  const s = useStudio((x) => x);
  const expanded = useMenuOpen();
  const panel = (id: Exclude<SidePanel, null>, label: string, count = 0) => ({ label, checked: s.side === id, ...(count ? { hint: String(count) } : {}), run: () => studio.patch({ side: s.side === id ? null : id }) });
  const bottom = (id: 'mixer' | 'effects', label: string, hint = '') => ({ label, ...(hint ? { hint } : {}), checked: s.bottom === id, run: () => studio.patch({ bottom: s.bottom === id ? null : id }) });
  const open = Object.values(s.ws.annotations).filter((a) => !a.resolved).length;

  const waiting = s.conflicts.length + s.drafts.length;
  const none = !s.clips.size;
  const menu = (): MenuList => [
    { label: 'Projet', items: [
      { label: 'Mes projets', run: () => void studio.goHome() },
      { label: 'Nouveau projet', run: () => void studio.newProject() },
      null,
      { label: s.ws.project.cover ? 'Changer l\'image du projet…' : 'Ajouter une image au projet…', run: () => pickCover(s.ws.project.id) },
      { label: 'Importer un son…', run: () => pickSounds(null, studio.engine.position()) },
      { label: 'Importer un projet…', run: pickArchive },
    ] },
    { label: 'Édition', items: [
      { label: 'Annuler', hint: 'Ctrl+Z', disabled: !s.canUndo, run: () => studio.undo() },
      { label: 'Rétablir', hint: 'Ctrl+Maj+Z', disabled: !s.canRedo, run: () => studio.redo() },
      null,
      { label: 'Copier', hint: 'Ctrl+C', disabled: none, run: () => studio.copySelection() },
      { label: 'Coller', hint: 'Ctrl+V', disabled: !studio.canPaste, run: () => studio.paste() },
      { label: 'Dupliquer', hint: 'Ctrl+D', disabled: none, run: () => studio.duplicateSelection() },
      { label: 'Scinder à la tête de lecture', hint: 'S', run: () => studio.splitSelection() },
      { label: 'Supprimer', hint: 'Suppr', danger: true, disabled: none, run: () => studio.deleteSelection() },
    ] },
    { label: 'Pistes', items: newTrackItems() },
    { label: 'Affichage', items: [
      panel('track', 'Réglages de la piste'),
      bottom('effects', 'Effets', 'E'),
      panel('lyrics', 'Paroles et notes'),
      bottom('mixer', 'Mixage'),
      { label: 'Instrument à jouer', hint: 'I', checked: s.bottom === 'play', run: () => studio.togglePlayPanel() },
    ] },
    { label: 'Collaboration', ...(waiting ? { hint: String(waiting) } : {}), items: [
      panel('comments', 'Commentaires', open),
      panel('gitlab', 'GitLab', s.conflicts.length),
      panel('p2p', 'Salon en direct', s.drafts.length),
    ] },
    null,
    { label: 'Exporter…', run: () => openDialog('export') },
    { label: 'Réglages…', run: () => openDialog('settings') },
  ];

  return (
    <button type="button" class="menu-button" aria-label="Menu" aria-haspopup="menu" aria-expanded={expanded} onClick={(e) => toggleMenu(e.currentTarget, 'Menu', menu())}>
      <Icon name="menu" /><span>Menu</span>{waiting > 0 && <span class="count">{waiting}</span>}
    </button>
  );
}

export function TopBar({ openDialog }: { openDialog: OpenDialog }) {
  const project = useStudio((s) => s.preview?.workspace.project ?? s.ws.project);
  const s = useStudio((x) => x);
  return (
    <header class="topbar">
      <div class="group">
        <button type="button" class="brand" onClick={() => void studio.goHome()} title="Mes projets">FreeBand</button>
        <h1 class="sr">{project.name}</h1>
        <ProjectName />
        <span class={`saved ${s.saved}`} role="status">{{ saved: 'Enregistré', saving: 'Enregistrement', error: 'Non enregistré' }[s.saved]}</span>
      </div>
      <div class="group transport">
        <IconButton icon="start" label="Retour au début" onClick={() => studio.seek(0)} disabled={s.recording} />
        <IconButton icon={s.playing ? 'stop' : 'play'} label={s.playing ? 'Arrêter (Espace)' : 'Lire (Espace)'} active={s.playing} onClick={() => void studio.togglePlay()} />
        <button type="button" class="icon record" aria-pressed={s.recording} aria-label="Enregistrer (R)" title="Enregistrer sur la piste choisie (R)" disabled={!!s.preview} onClick={() => void studio.toggleRecord()}><span /></button>
        <IconButton icon="piano" label="Jouer un instrument (I)" active={s.bottom === 'play'} onClick={() => studio.togglePlayPanel()} />
        <IconButton icon="fx" label="Effets (E)" active={s.bottom === 'effects'} onClick={() => studio.patch({ bottom: s.bottom === 'effects' ? null : 'effects' })} />
        <IconButton icon="loop" label="Boucle (L)" active={project.loop.enabled} onClick={() => studio.edit((p) => ({ ...p, loop: { ...p.loop, enabled: !p.loop.enabled } }))} />
        <IconButton icon="metronome" label="Métronome (C)" active={s.metronome} onClick={() => studio.setMetronome(!s.metronome)} />
        <Position />
        <TempoFields />
        <IconButton icon="undo" label="Annuler (Ctrl+Z)" disabled={!s.canUndo} onClick={() => studio.undo()} />
        <IconButton icon="redo" label="Rétablir (Ctrl+Maj+Z)" disabled={!s.canRedo} onClick={() => studio.redo()} />
      </div>
      <div class="group end">
      {s.room ? <Members onClick={() => studio.patch({ side: s.side === 'p2p' ? null : 'p2p' })} />
        : <IconButton icon="people" label="Participants et salon en direct" active={s.side === 'p2p'} onClick={() => studio.patch({ side: s.side === 'p2p' ? null : 'p2p' })} />}
      <IconButton icon="page" label="Paroles et notes" active={s.side === 'lyrics'} onClick={() => studio.patch({ side: s.side === 'lyrics' ? null : 'lyrics' })} />
      <MenuButton openDialog={openDialog} />
      </div>
    </header>
  );
}
