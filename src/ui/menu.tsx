import { Fragment } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import * as cmd from '../model/commands';
import type { Id, Ticks, Track } from '../model/schema';
import { AUDIO_TYPES } from '../model/validate';
import { studio } from '../state/studio';
import { Store, useSelect } from '../state/store';
import { askRemoveTrack } from './confirm';
import { coverFromFile } from './cover';
import { Icon } from './icons';

export interface MenuItem {
  label: string; run?: () => void; hint?: string; danger?: boolean; disabled?: boolean;
  /** État d'une entrée à cocher. */
  checked?: boolean;
  /** Sous-menu. `run` est alors ignoré. */
  items?: MenuList;
}
/** `null` sépare deux groupes ; `false` permet d'écrire une entrée conditionnelle. */
export type MenuList = (MenuItem | null | false)[];
export interface MenuContent { title: string; detail?: string; items: MenuList }

/** `anchor` : bouton qui a ouvert le menu. Son titre n'est pas répété, et un second clic le referme. */
const store = new Store<{ open: (MenuContent & { x: number; y: number; anchor?: Element }) | null }>({ open: null });
const close = () => { if (store.get().open) store.set({ open: null }); };

/** Remplace le menu du navigateur. L'élément le plus précis répond en premier, les suivants s'abstiennent. */
export function openMenu(e: MouseEvent, content: MenuContent): void {
  if (e.defaultPrevented) return;
  e.preventDefault();
  let { clientX: x, clientY: y } = e;
  // Touche Menu du clavier : certains navigateurs ne donnent pas de position.
  if (!x && !y) { const r = (e.target as Element).getBoundingClientRect(); x = r.left + 16; y = r.top + 16; }
  store.set({ open: { ...content, x, y } });
}

/** Menu déroulant sous un bouton. */
export function toggleMenu(anchor: Element, title: string, items: MenuList): void {
  if (store.get().open?.anchor === anchor) { close(); return; }
  const r = anchor.getBoundingClientRect();
  store.set({ open: { title, items, anchor, x: r.right, y: r.bottom + 4 } });
}
export const useMenuOpen = (): boolean => useSelect(store, (s) => !!s.open?.anchor);

function pickFiles(accept: string, multiple: boolean, use: (files: File[]) => void): void {
  const input = document.createElement('input');
  Object.assign(input, { type: 'file', multiple, hidden: true, accept });
  input.addEventListener('change', () => { input.remove(); use([...(input.files ?? [])]); });
  input.addEventListener('cancel', () => input.remove());
  document.body.append(input);
  input.click();
}
/** Sans piste audio donnée, chaque son reçoit la sienne. */
export const pickSounds = (trackId: Id | null, at: Ticks): void =>
  pickFiles(SOUND_FILES, true, (files) => void studio.importFiles(files, trackId, at));
/** Une image choisie devient celle du projet. */
export const applyCover = (id: Id, file: File): Promise<void | undefined> => studio.run('Préparation de l\'image', async () => studio.setCover(id, await coverFromFile(file)));
export const pickCover = (id: Id, then: () => void = () => undefined): void => pickFiles('image/*', false, ([file]) => { if (file) void applyCover(id, file).then(then); });
const SOUND_FILES = ['audio/*', ...Object.keys(AUDIO_TYPES).map((x) => `.${x}`)].join(',');
export const pickArchive = (): void => pickFiles('.zip', false, ([file]) => { if (file) void studio.importArchive(file); });
export const pickProject = (): void => pickFiles(`.zip,${SOUND_FILES}`, true, (files) => void studio.importAsProject(files));
export const pickPresets = (): void => pickFiles('.json,application/json', true, (files) => void studio.importPresets(files));

export const newTrackItems = (): MenuItem[] => [
  { label: 'Nouvelle piste audio', run: () => studio.addTrack('audio') },
  { label: 'Nouvelle piste d\'instrument', run: () => studio.addTrack('instrument') },
  { label: 'Nouveau bus', run: () => studio.addTrack('bus') },
];

const KINDS = { audio: 'Piste audio', instrument: 'Piste d\'instrument', bus: 'Bus' } as const;

export function trackMenu(t: Track): MenuContent {
  const set = (p: Partial<Track>) => studio.edit((q) => cmd.updateTrack(q, t.id, p));
  const lane = studio.state.lanes[t.id];
  return {
    title: t.name,
    detail: t.kind === 'bus' ? KINDS.bus : `${KINDS[t.kind]}, ${t.clips.length} clip${t.clips.length > 1 ? 's' : ''}`,
    items: [
      t.kind === 'audio' && { label: 'Importer un son ici…', run: () => pickSounds(t.id, studio.engine.position()) },
      t.kind === 'instrument' && { label: 'Jouer cet instrument', hint: 'I', run: () => { studio.patch({ track: t.id }); if (studio.state.bottom !== 'play') studio.togglePlayPanel(); } },
      t.kind === 'instrument' && { label: 'Nouveau motif', run: () => studio.addMidiClip(t.id, studio.engine.position()) },
      { label: 'Effets', hint: 'E', run: () => studio.patch({ track: t.id, bottom: 'effects' }) },
      { label: 'Réglages de la piste', run: () => studio.patch({ track: t.id, side: 'track' }) },
      null,
      { label: t.mute ? 'Rétablir le son' : 'Rendre muette', run: () => set({ mute: !t.mute }) },
      { label: t.solo ? 'Ne plus isoler' : 'Isoler', run: () => set({ solo: !t.solo }) },
      { label: lane ? 'Masquer l\'automation' : 'Afficher l\'automation', run: () => studio.patch({ lanes: { ...studio.state.lanes, [t.id]: lane ? undefined : 'volume' } }) },
      { label: 'Volume à 0 dB', run: () => set({ volumeDb: 0 }), disabled: t.volumeDb === 0 },
      { label: 'Panoramique au centre', run: () => set({ pan: 0 }), disabled: t.pan === 0 },
      null,
      { label: 'Monter', run: () => studio.edit((p) => cmd.moveTrack(p, t.id, -1)) },
      { label: 'Descendre', run: () => studio.edit((p) => cmd.moveTrack(p, t.id, 1)) },
      { label: 'Supprimer la piste…', danger: true, run: () => askRemoveTrack(t) },
    ],
  };
}

/** Menu des zones sans menu propre : nomme l'élément visé, puis donne les actions générales. */
export function fallbackMenu(e: MouseEvent): void {
  const el = e.target as Element;
  // Hors du studio, ces actions viseraient un projet que l'on ne voit pas.
  if (studio.state.home) return;
  // Le menu du navigateur reste là où il sert : coller, corriger, copier un texte, ouvrir un lien.
  if (el.closest('dialog, a, textarea, select, .text, .code, input:not([type=range]):not([type=checkbox])')) return;
  if (!getSelection()?.isCollapsed) return;
  const named = el.closest<HTMLElement>('button, [title], [aria-label]');
  const { playing, canUndo, canRedo } = studio.state;
  openMenu(e, {
    title: named?.title || named?.getAttribute('aria-label') || named?.textContent || 'FreeBand',
    items: [
      { label: playing ? 'Arrêter' : 'Lire', hint: 'Espace', run: () => void studio.togglePlay() },
      { label: 'Annuler', hint: 'Ctrl+Z', disabled: !canUndo, run: () => studio.undo() },
      { label: 'Rétablir', hint: 'Ctrl+Maj+Z', disabled: !canRedo, run: () => studio.redo() },
      null,
      { label: 'Importer un son…', run: () => pickSounds(null, studio.engine.position()) },
      ...newTrackItems(),
    ],
  });
}

export function ContextMenu() {
  const open = useSelect(store, (s) => s.open);
  const root = useRef<HTMLDivElement>(null);
  const before = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const el = root.current;
    if (!open || !el) return;
    const { width, height } = el.getBoundingClientRect();
    // Un menu déroulant s'aligne sur le bord droit de son bouton.
    const x = open.anchor ? open.x - width : open.x;
    el.style.left = `${Math.max(8, Math.min(x, innerWidth - width - 8))}px`;
    el.style.top = `${Math.max(8, Math.min(open.y, innerHeight - height - 8))}px`;
    if (!el.contains(document.activeElement)) before.current = document.activeElement as HTMLElement | null;
    el.focus({ preventScroll: true });
  }, [open]);

  // Avant l'affichage : un clic qui suit aussitôt l'ouverture doit déjà fermer le menu.
  useLayoutEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (root.current?.contains(e.target as Node) || open.anchor?.contains(e.target as Node)) return;
      // Le clic qui ferme le menu ne doit pas aussi déplacer la tête de lecture.
      if (e instanceof PointerEvent && e.button === 0) { e.preventDefault(); e.stopPropagation(); }
      close();
    };
    addEventListener('pointerdown', outside, true);
    addEventListener('wheel', outside, true);
    addEventListener('resize', close);
    addEventListener('blur', close);
    return () => {
      removeEventListener('pointerdown', outside, true);
      removeEventListener('wheel', outside, true);
      removeEventListener('resize', close);
      removeEventListener('blur', close);
    };
  }, [open]);

  if (!open) return null;
  const leave = () => { before.current?.focus({ preventScroll: true }); close(); };
  return (
    <div class="menu" ref={root} role="menu" tabIndex={-1} aria-label={open.title} onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); leave(); } else if (e.key.startsWith('Arrow') && e.target === root.current) { e.preventDefault(); focusItem(e.currentTarget, e.key === 'ArrowUp' ? -1 : 0); } }}>
      {!open.anchor && <p class="menu-title">{open.title}</p>}
      {open.detail && <p class="menu-detail">{open.detail}</p>}
      <Items items={open.items} leave={leave} />
    </div>
  );
}

/** Entrées d'un même niveau : les sous-menus sont exclus. */
const siblings = (list: Element): HTMLButtonElement[] => [...list.querySelectorAll<HTMLButtonElement>(':scope > button:not(:disabled)')];
const focusItem = (list: Element, i: number): void => { const all = siblings(list); all.at(i % all.length)?.focus(); };

function Items({ items, leave }: { items: MenuList; leave: () => void }) {
  const [open, setOpen] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const later = (i: number | null) => { clearTimeout(timer.current); timer.current = setTimeout(() => setOpen(i), 140); };
  const show = (i: number) => { clearTimeout(timer.current); setOpen(i); };
  const keydown = (e: KeyboardEvent, i: number, sub: boolean) => {
    const button = e.currentTarget as HTMLElement, list = button.parentElement!, at = siblings(list).indexOf(button as HTMLButtonElement);
    if (sub && (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === ' ')) {
      show(i);
      requestAnimationFrame(() => { const child = button.nextElementSibling; if (child) focusItem(child, 0); });
    } else if (e.key === 'ArrowDown') focusItem(list, at + 1);
    else if (e.key === 'ArrowUp') focusItem(list, at - 1);
    else if (e.key === 'Home') focusItem(list, 0);
    else if (e.key === 'End') focusItem(list, -1);
    else return;
    e.preventDefault(); e.stopPropagation();
  };
  return (
    <>
      {items.filter((x) => x !== false).map((item, i) => (item === null ? <div key={i} class="menu-gap" role="separator" /> : item.items
        ? <Fragment key={i}>
          <button type="button" role="menuitem" aria-haspopup="menu" aria-expanded={open === i} disabled={item.disabled} onClick={() => show(i)}
            onPointerEnter={(e) => { if (e.pointerType === 'mouse') later(i); }} onKeyDown={(e) => keydown(e, i, true)}>
            <span>{item.label}</span><span class="menu-end">{item.hint && <span class="meta">{item.hint}</span>}<Icon name="right" /></span>
          </button>
          {open === i && <SubMenu label={item.label} items={item.items} leave={leave} back={() => setOpen(null)} stay={() => clearTimeout(timer.current)} />}
        </Fragment>
        : <button key={i} type="button" role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={item.checked} class={item.danger ? 'danger' : ''} disabled={item.disabled}
          onPointerEnter={(e) => { if (e.pointerType === 'mouse') later(null); }} onKeyDown={(e) => keydown(e, i, false)} onClick={() => { leave(); item.run?.(); }}>
          <span>{item.label}</span><span class="menu-end">{item.hint && <span class="meta">{item.hint}</span>}{item.checked && <Icon name="check" />}</span>
        </button>))}
    </>
  );
}

/** À côté de son entrée ; sur un écran étroit, le CSS le déplie dessous. */
function SubMenu({ label, items, leave, back, stay }: { label: string; items: MenuList; leave: () => void; back: () => void; stay: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = root.current!, from = el.previousElementSibling!.getBoundingClientRect(), { width, height } = el.getBoundingClientRect();
    const right = from.right + 4;
    el.style.left = `${right + width <= innerWidth - 8 ? right : Math.max(8, from.left - width - 4)}px`;
    el.style.top = `${Math.max(8, Math.min(from.top - 6, innerHeight - height - 8))}px`;
  }, []);
  return (
    <div class="menu sub" ref={root} role="menu" aria-label={label} onPointerEnter={stay}
      onKeyDown={(e) => { if (e.key !== 'ArrowLeft' && e.key !== 'Escape') return; e.preventDefault(); e.stopPropagation(); (root.current!.previousElementSibling as HTMLElement).focus(); back(); }}>
      <Items items={items} leave={leave} />
    </div>
  );
}
