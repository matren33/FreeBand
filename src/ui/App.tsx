import { useEffect, useState } from 'preact/hooks';
import { studio } from '../state/studio';
import { Arrange } from './Arrange';
import { CommentsPanel } from './CommentsPanel';
import { IconButton, useStudio } from './controls';
import { ConfirmDialog, ExportDialog, ProjectsDialog, SettingsDialog } from './Dialogs';
import { GitLabPanel } from './GitLabPanel';
import { ContextMenu, fallbackMenu } from './menu';
import { Mixer } from './Mixer';
import { CompareDialog, RoomBanner } from './People';
import { PeerPanel } from './PeerPanel';
import { ClipBar, PhoneTop, PhoneTransport, Sheets } from './Phone';
import { PianoRoll } from './PianoRoll';
import { PlayPanel } from './PlayPanel';
import { TopBar } from './TopBar';
import { usePhone } from './touch';
import { TrackPanel } from './TrackPanel';
import { LoadingScreen, Welcome } from './Welcome';

type DialogName = 'export' | 'projects' | 'settings';

export function App() {
  const s = useStudio((x) => x);
  const phone = usePhone();
  const [dialog, setDialog] = useState<DialogName | null>(null);
  useEffect(() => { addEventListener('keydown', shortcuts); return () => removeEventListener('keydown', shortcuts); }, []);
  useEffect(() => {
    // Hors de l'arrangement, un fichier lâché ouvrirait sa page à la place du studio.
    const over = (e: DragEvent) => { if (!e.defaultPrevented && e.dataTransfer?.types.includes('Files')) e.preventDefault(); };
    const drop = (e: DragEvent) => {
      if (e.defaultPrevented || !e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      if (studio.state.ready) studio.importDropped([...e.dataTransfer.files], null, studio.engine.position());
    };
    addEventListener('contextmenu', fallbackMenu); addEventListener('dragover', over); addEventListener('drop', drop);
    return () => { removeEventListener('contextmenu', fallbackMenu); removeEventListener('dragover', over); removeEventListener('drop', drop); };
  }, []);
  const close = () => setDialog(null);
  if (!s.ready) return <LoadingScreen />;
  const covered = s.welcome || s.opening;
  const label = s.side && { track: 'Piste', comments: 'Commentaires', gitlab: 'GitLab', p2p: 'Salon en direct' }[s.side];
  return <>
    <div class={`app${s.side ? ' with-side' : ''}${phone ? ' phone' : ''}`} inert={covered}>
      {phone ? <PhoneTop openDialog={setDialog} /> : <TopBar openDialog={setDialog} />}
      <main>
        <RoomBanner />
        {s.shared && <div class="banner"><p>Ouvrir {s.shared.path} (branche {s.shared.branch}) depuis {s.shared.host} ?</p><button type="button" class="primary" onClick={() => void studio.openShared()}>Ouvrir</button><button type="button" onClick={() => studio.patch({ shared: null })}>Ignorer</button></div>}
        {s.drafts.map((d) => (
          <div class="banner" key={d.peer + d.hash}>
            <p>{d.from} propose {d.label ? `« ${d.label} »` : 'un brouillon'}{d.missing.length ? `, ${d.missing.length} média(s) manquant(s)` : ''}.</p>
            {s.preview === d
              ? <button type="button" onClick={() => studio.previewDraft(null)}>Revenir à mon projet</button>
              : <button type="button" onClick={() => studio.previewDraft(d)}>Pré-écouter</button>}
            <button type="button" class="primary" onClick={() => void studio.mergeDraft(d)}>{d.workspace.project.id === s.ws.project.id ? 'Fusionner' : 'Ouvrir comme projet'}</button>
            <button type="button" onClick={() => studio.discardDraft(d)}>Écarter</button>
          </div>
        ))}
        <Arrange />
        {s.bottom === 'mixer' && <Mixer />}
        {s.bottom === 'play' && <PlayPanel />}
        {s.bottom === 'piano' && s.openClip && <PianoRoll clipId={s.openClip} />}
        {phone && <ClipBar />}
      </main>
      {phone && <PhoneTransport />}
      {s.side && <aside aria-label={label ?? ''}>
        <div class="aside-close"><IconButton icon="close" label="Fermer le panneau" onClick={() => studio.patch({ side: null })} /></div>
        {s.side === 'track' && <TrackPanel />}
        {s.side === 'comments' && <CommentsPanel />}
        {s.side === 'gitlab' && <GitLabPanel />}
        {s.side === 'p2p' && <PeerPanel />}
      </aside>}
      {(s.busy || s.notice) && <div class={`toast${s.notice?.kind === 'error' ? ' error' : ''}`} role={s.notice?.kind === 'error' ? 'alert' : 'status'}>
        <p>{s.busy ?? s.notice!.text}</p>
        {s.busy && s.progress !== null && <><progress max={1} value={s.progress} aria-label={s.busy} /><span class="percent" aria-hidden="true">{Math.floor(s.progress * 100)} %</span></>}
        {!s.busy && <IconButton icon="close" label="Fermer le message" onClick={() => studio.dismiss()} />}
      </div>}
      <ContextMenu />
      {phone && <Sheets openDialog={setDialog} />}
      <ConfirmDialog />
      <CompareDialog />
      {dialog === 'export' && <ExportDialog onClose={close} />}
      {dialog === 'projects' && <ProjectsDialog onClose={close} />}
      {dialog === 'settings' && <SettingsDialog onClose={close} />}
    </div>
    {s.welcome ? <Welcome /> : <LoadingScreen />}
  </>;
}

function shortcuts(e: KeyboardEvent): void {
  const el = e.target as HTMLElement;
  if (studio.state.welcome || studio.state.opening || el.closest('dialog') || el.matches('textarea, select, input:not([type=range]):not([type=checkbox])')) return;
  const ctrl = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  const { loop } = studio.state.ws.project;
  const actions: Record<string, () => void> = ctrl
    ? { z: () => (e.shiftKey ? studio.redo() : studio.undo()), y: () => studio.redo(), d: () => studio.duplicateSelection(), c: () => studio.copySelection(), v: () => studio.paste(), s: () => void studio.save() }
    : {
      ' ': () => void studio.togglePlay(), r: () => void studio.toggleRecord(), s: () => studio.splitSelection(), l: () => studio.edit((p) => ({ ...p, loop: { ...loop, enabled: !loop.enabled } })),
      c: () => studio.setMetronome(!studio.state.metronome), i: () => studio.togglePlayPanel(), home: () => studio.seek(0), delete: () => studio.deleteSelection(), backspace: () => studio.deleteSelection(),
    };
  if (e.altKey || !Object.hasOwn(actions, key)) return;
  // Espace sur un bouton reste une activation du bouton.
  if (key === ' ' && el.matches('button, summary, a, input')) return;
  e.preventDefault();
  actions[key]!();
}
