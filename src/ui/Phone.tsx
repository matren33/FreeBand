import type { ComponentChildren } from 'preact';
import * as cmd from '../model/commands';
import { PAN_SPEC, VOLUME_SPEC } from '../model/params';
import type { Track } from '../model/schema';
import { SOUNDS } from '../model/sounds';
import { studio } from '../state/studio';
import { Store, useSelect } from '../state/store';
import { askRemoveTrack } from './confirm';
import { Dialog, formatPan, IconButton, Param, useStudio } from './controls';
import { Icon, TrackIcon, type IconName } from './icons';
import { pickSounds } from './menu';
import { Members } from './People';
import { MenuButton, ProjectName, TempoFields, type OpenDialog } from './TopBar';

type SheetName = 'add' | 'track' | 'share' | 'song';
const sheet = new Store<{ open: SheetName | null }>({ open: null });
export const openSheet = (open: SheetName | null): void => sheet.set({ open });

/** Barre du haut : projets à gauche, vues au centre, partage et menu à droite. */
export function PhoneTop({ openDialog }: { openDialog: OpenDialog }) {
  const s = useStudio((x) => x);
  const open = useSelect(sheet, (x) => x.open);
  const view = s.side === 'comments' || s.side === 'lyrics' ? 'notes' : s.bottom === 'mixer' ? 'mixer' : 'tracks';
  const tab = (icon: IconName, label: string, on: boolean, run: () => void) => <button type="button" class="view" aria-pressed={on} aria-label={label} title={label} onClick={run}><Icon name={icon} /></button>;
  return (
    <header class="topbar phone-top">
      <h1 class="sr">{s.ws.project.name}</h1>
      <IconButton icon="exit" label="Mes projets" onClick={() => void studio.goHome()} />
      <div class="views" role="group" aria-label="Vue">
        {tab('wave', 'Pistes', view === 'tracks' && open !== 'song', () => studio.patch({ side: null, bottom: null }))}
        {tab('sliders', 'Mixage', view === 'mixer', () => studio.patch({ side: null, bottom: 'mixer' }))}
        {tab('pen', 'Paroles et commentaires', view === 'notes', () => studio.patch({ side: 'lyrics' }))}
        {tab('gear', 'Réglages du morceau', open === 'song', () => openSheet('song'))}
      </div>
      <div class="group">
        <Members onClick={() => studio.patch({ side: 'p2p' })} />
        <button type="button" class={`icon${s.saved === 'error' ? ' alert' : ''}`} aria-label={s.saved === 'error' ? 'Non enregistré. Partager ou exporter' : 'Partager ou exporter'} onClick={() => openSheet('share')}><Icon name="cloud" /></button>
        <MenuButton openDialog={openDialog} />
      </div>
    </header>
  );
}

/** Barre du bas, sous le pouce : l'enregistrement au centre. */
export function PhoneTransport() {
  const s = useStudio((x) => x);
  const { loop } = s.preview?.workspace.project ?? s.ws.project;
  return (
    <footer class="phone-transport" aria-label="Transport">
      <IconButton icon="undo" label="Annuler" disabled={!s.canUndo} onClick={() => studio.undo()} />
      <IconButton icon="redo" label="Rétablir" disabled={!s.canRedo} onClick={() => studio.redo()} />
      <IconButton icon="start" label="Retour au début" disabled={s.recording} onClick={() => studio.seek(0)} />
      <button type="button" class="icon record" aria-pressed={s.recording} aria-label={s.recording ? 'Arrêter l\'enregistrement' : 'Enregistrer sur la piste choisie'} disabled={!!s.preview} onClick={() => void studio.toggleRecord()}><span /></button>
      <button type="button" class="icon play-button" aria-pressed={s.playing} aria-label={s.playing ? 'Arrêter' : 'Lire'} onClick={() => void studio.togglePlay()}><Icon name={s.playing ? 'stop' : 'play'} /></button>
      <IconButton icon="loop" label="Boucle" active={loop.enabled} onClick={() => studio.edit((p) => ({ ...p, loop: { ...p.loop, enabled: !p.loop.enabled } }))} />
      <IconButton icon="metronome" label="Métronome" active={s.metronome} onClick={() => studio.setMetronome(!s.metronome)} />
    </footer>
  );
}

/** Actions du clip choisi : au doigt, il n'y a ni clic droit ni raccourci. */
export function ClipBar() {
  const clips = useStudio((s) => s.clips), bottom = useStudio((s) => s.bottom), side = useStudio((s) => s.side), preview = useStudio((s) => s.preview);
  const project = useStudio((s) => s.ws.project);
  const found = [...clips].map((id) => cmd.findClip(project, id)?.clip).filter((c) => !!c);
  const first = found[0];
  if (!first || bottom || side || preview) return null;
  const ids = found.map((c) => c.id);
  const act = (icon: IconName, label: string, run: () => void, danger = false) => <button type="button" class={danger ? 'danger' : ''} onClick={run}><Icon name={icon} />{label}</button>;
  return (
    <div class="clip-bar" role="toolbar" aria-label={`Clip ${first.name}`}>
      {found.length === 1 && first.kind === 'midi' && act('pen', 'Notes', () => studio.openPiano(first.id))}
      {act('split', 'Couper', () => studio.splitSelection())}
      {act('double', 'Dupliquer', () => studio.duplicateSelection())}
      {act('copy', 'Copier', () => studio.copySelection())}
      {act('paste', 'Coller', () => studio.paste())}
      {act('mute', first.muted ? 'Rétablir' : 'Muet', () => studio.edit((p) => ids.reduce((q, id) => cmd.updateClip(q, id, (c) => ({ ...c, muted: !first.muted })), p)))}
      {act('gear', 'Réglages', () => studio.patch({ side: 'track' }))}
      {act('trash', 'Supprimer', () => studio.deleteSelection(), true)}
    </div>
  );
}

const Row = ({ icon, label, detail, onClick, danger }: { icon: ComponentChildren; label: string; detail?: string; onClick: () => void; danger?: boolean }) => (
  <button type="button" class={`sheet-row${danger ? ' danger' : ''}`} onClick={onClick}>{icon}<span>{label}{detail && <small>{detail}</small>}</span></button>
);

const ADD = ['Piano électrique', 'Guitare acoustique', 'Basse électrique', 'Batterie', 'Synthé scie', 'Ensemble à cordes'].flatMap((name) => SOUNDS.filter((s) => s.name === name));

function AddSheet() {
  const add = (kind: Track['kind'], sound?: (typeof SOUNDS)[number]) => { openSheet(null); studio.addTrack(kind, sound); studio.patch({ side: null }); };
  return <>
    <Row icon={<TrackIcon track={{ kind: 'audio' }} />} label="Voix ou micro" detail="Enregistrer avec le micro du téléphone" onClick={() => add('audio')} />
    {ADD.map((s) => <Row key={s.name} icon={<TrackIcon track={{ kind: 'instrument', instrument: s.instrument }} />} label={s.name} onClick={() => add('instrument', s)} />)}
    <Row icon={<Icon name="import" />} label="Importer un son" detail="Un fichier par piste" onClick={() => { openSheet(null); pickSounds(null, studio.engine.position()); }} />
    <Row icon={<TrackIcon track={{ kind: 'bus' }} />} label="Bus" detail="Regrouper des pistes et leurs effets" onClick={() => add('bus')} />
  </>;
}

function TrackSheet({ track: t }: { track: Track }) {
  const lane = useStudio((s) => s.lanes[t.id]);
  const set = (p: Partial<Track>, key = '') => studio.edit((q) => cmd.updateTrack(q, t.id, p), key);
  const go = (run: () => void) => () => { openSheet(null); run(); };
  const here = () => studio.engine.position();
  return <>
    <div class="sheet-sliders">
      <Param spec={VOLUME_SPEC} value={t.volumeDb} onChange={(v) => set({ volumeDb: Math.round(v * 10) / 10 }, `vol-${t.id}`)} />
      <Param spec={PAN_SPEC} value={t.pan} format={formatPan} onChange={(v) => set({ pan: Math.round(v * 100) / 100 }, `pan-${t.id}`)} />
    </div>
    <div class="sheet-toggles">
      <button type="button" aria-pressed={t.mute} onClick={() => set({ mute: !t.mute })}>Muet</button>
      <button type="button" aria-pressed={t.solo} onClick={() => set({ solo: !t.solo })}>Solo</button>
      <button type="button" aria-pressed={!!lane} onClick={() => studio.patch({ lanes: { ...studio.state.lanes, [t.id]: lane ? undefined : 'volume' } })}>Automation</button>
    </div>
    {t.kind === 'instrument' && <Row icon={<Icon name="piano" />} label="Jouer l'instrument" onClick={go(() => { if (studio.state.bottom !== 'play') studio.togglePlayPanel(); })} />}
    {t.kind === 'instrument' && <Row icon={<Icon name="plus" />} label="Nouveau motif" detail="À la tête de lecture" onClick={go(() => studio.addMidiClip(t.id, here()))} />}
    {t.kind === 'audio' && <Row icon={<Icon name="import" />} label="Importer un son ici" detail="À la tête de lecture" onClick={go(() => pickSounds(t.id, here()))} />}
    <Row icon={<Icon name="fx" />} label="Effets" detail={t.effects.length ? `${t.effects.length} effet${t.effects.length > 1 ? 's' : ''}` : 'Aucun effet'} onClick={go(() => studio.patch({ side: null, bottom: 'effects' }))} />
    <Row icon={<Icon name="sliders" />} label="Son, sortie et couleur" onClick={go(() => studio.patch({ side: 'track' }))} />
    <Row icon={<Icon name="up" />} label="Monter la piste" onClick={() => studio.edit((p) => cmd.moveTrack(p, t.id, -1))} />
    <Row icon={<Icon name="down" />} label="Descendre la piste" onClick={() => studio.edit((p) => cmd.moveTrack(p, t.id, 1))} />
    <Row icon={<Icon name="trash" />} label="Supprimer la piste" danger onClick={go(() => askRemoveTrack(t))} />
  </>;
}

/** Panneaux qui montent du bas. Un seul à la fois. */
export function Sheets({ openDialog }: { openDialog: OpenDialog }) {
  const open = useSelect(sheet, (s) => s.open);
  const project = useStudio((s) => s.preview?.workspace.project ?? s.ws.project);
  const id = useStudio((s) => s.track);
  const track = id ? cmd.findTrack(project, id) : undefined;
  if (!open || (open === 'track' && !track)) return null;
  const go = (run: () => void) => () => { openSheet(null); run(); };
  const title = { add: 'Ajouter une piste', track: track?.name ?? '', share: 'Partager', song: 'Réglages du morceau' }[open];
  return (
    <Dialog key={open} class="sheet" title={title} onClose={() => openSheet(null)}>
      {open === 'add' && <AddSheet />}
      {open === 'track' && track && <TrackSheet track={track} />}
      {open === 'share' && <>
        <Row icon={<Icon name="export" />} label="Exporter" detail="MP3, M4A, WAV, ou le projet entier" onClick={go(() => openDialog('export'))} />
        <Row icon={<Icon name="people" />} label="Salon en direct" detail="Composer à plusieurs avec un code" onClick={go(() => studio.patch({ side: 'p2p' }))} />
        <Row icon={<Icon name="cloud" />} label="Publier sur GitLab" detail="Versions, branches et propositions" onClick={go(() => studio.patch({ side: 'gitlab' }))} />
      </>}
      {open === 'song' && <div class="stack">
        <label class="stack">Nom<ProjectName /></label>
        <TempoFields />
        <button type="button" onClick={go(() => openDialog('settings'))}>Réglages de l'application</button>
      </div>}
    </Dialog>
  );
}
