import { useRef, useState } from 'preact/hooks';
import { COMMENTS_KEY, type Choice } from '../model/compare';
import { tracksOf } from '../model/people';
import type { Project } from '../model/schema';
import { PEOPLE, type Doing, type Member, type Place, type Presence } from '../p2p/live';
import { studio } from '../state/studio';
import { useSelect } from '../state/store';
import { Dialog, useFrame, useStudio } from './controls';

export const personColor = (m: Pick<Member, 'color'>): string => PEOPLE[m.color % PEOPLE.length]!;

const DOING: Record<Doing, string> = {
  idle: '', listen: 'écoute', record: 'enregistre', move: 'déplace un clip', trim: 'retouche un clip', automation: 'dessine une automation', notes: 'écrit des notes',
  mix: 'règle le mixage', sound: 'choisit un son', import: 'importe un son', edit: 'modifie', compare: 'compare les versions', away: 'dans un autre onglet',
};
/** Activité en clair, avec la piste quand elle est connue. */
export function activity(p: Presence | undefined, project: Project): string {
  if (!p || !DOING[p.doing]) return '';
  const on = p.on && project.tracks.find((t) => t.id === p.on)?.name;
  return on ? `${DOING[p.doing]}, ${on}` : DOING[p.doing];
}

/** Curseurs des autres. `toXY` donne la position à l'écran, ou `null` si l'endroit n'est pas visible ici. */
export function Cursors({ place, toXY }: { place: Place['in']; toXY: (at: Place) => { x: number; y: number } | null }) {
  const { members, presence } = useSelect(studio.others, (s) => s);
  const project = useStudio((s) => s.ws.project);
  const nodes = useRef(new Map<string, HTMLElement>()), last = useRef(new Map<string, { x: number; y: number }>());
  useFrame(() => {
    for (const [id, el] of nodes.current) {
      const at = studio.others.get().presence.get(id)?.at, to = at?.in === place ? toXY(at) : null;
      el.style.visibility = to ? 'visible' : 'hidden';
      if (!to) { last.current.delete(id); continue; }
      // Les positions arrivent dix fois par seconde : le mouvement est lissé entre deux.
      const from = last.current.get(id) ?? to;
      const next = Math.hypot(to.x - from.x, to.y - from.y) < 0.5 ? to : { x: from.x + (to.x - from.x) * 0.3, y: from.y + (to.y - from.y) * 0.3 };
      last.current.set(id, next);
      el.style.transform = `translate(${next.x}px, ${next.y}px)`;
    }
  });
  return <>{members.map((m) => {
    const what = activity(presence.get(m.id), project);
    return (
      <div key={m.id} class="cursor" style={{ color: personColor(m), visibility: 'hidden' }} ref={(el) => { if (el) nodes.current.set(m.id, el); else nodes.current.delete(m.id); }}>
        <svg width="14" height="18" viewBox="0 0 14 18" aria-hidden="true"><path d="M1 1v14l3.8-3.4L7.4 17l2.4-1.1-2.5-5.2H13z" fill="currentColor" stroke="#121212" /></svg>
        <span style={{ background: personColor(m) }}><b>{m.name}</b>{what && ` ${what}`}</span>
      </div>
    );
  })}</>;
}

/** Tous ceux qui ont modifié la musique, connectés ou non, avec les pistes qu'ils ont touchées. */
export function Participants() {
  const project = useStudio((s) => s.ws.project), room = useStudio((s) => s.room), self = useStudio((s) => s.settings.person);
  const people = project.people ?? [];
  return (
    <section class="participants">
      <h3>Ont participé à cette musique</h3>
      {people.length ? <ul class="people">{people.map((p, i) => {
        const live = room?.members.find((m) => m.person === p.id), me = p.id === self;
        const tracks = tracksOf(p, project).map((t) => t.name);
        return (
          <li key={p.id}>
            <span class={`dot${room && !live ? ' away' : ''}`} style={{ background: personColor(live ?? { color: i }) }}>{[...p.name][0]?.toUpperCase()}</span>
            <span><b>{live?.name ?? p.name}</b>{me && ' (vous)'}{live && !me && <span class="online"> en ligne</span>}<br /><span class="meta">{tracks.length ? tracks.join(', ') : 'Aucune piste modifiée'}</span></span>
          </li>
        );
      })}</ul> : <p class="meta">Personne pour l'instant. Chaque personne qui modifie la musique s'ajoute ici, avec ses pistes.</p>}
    </section>
  );
}

/** Initiales des membres, dans la barre du haut. */
export function Members({ onClick }: { onClick: () => void }) {
  const room = useStudio((s) => s.room), project = useStudio((s) => s.ws.project);
  const { presence } = useSelect(studio.others, (s) => s);
  if (!room) return null;
  const waiting = room.phase === 'lost' || room.phase === 'seeking';
  return (
    <button type="button" class="members" onClick={onClick} aria-label={waiting ? 'Salon : connexion en cours' : `Salon : ${room.members.length} personnes`} title="Salon en direct">
      {waiting ? <span class="meta">{room.phase === 'lost' ? 'Hors connexion' : 'Connexion'}</span>
        : room.members.map((m) => <span key={m.id} class="dot" style={{ background: personColor(m) }} title={[m.id === room.me ? `${m.name} (vous)` : m.name, activity(presence.get(m.id), project)].filter(Boolean).join(', ')}>{[...m.name][0]?.toUpperCase()}</span>)}
    </button>
  );
}

export function RoomBanner() {
  const room = useStudio((s) => s.room), rejoin = useStudio((s) => s.rejoin);
  if (room?.phase === 'seeking') return <div class="banner" role="status"><p>Connexion au salon {room.code}.</p><button type="button" onClick={() => void studio.leaveRoom()}>Annuler</button></div>;
  if (room?.phase === 'lost') return (
    <div class="banner" role="status">
      <p>Connexion au salon perdue. Une copie est enregistrée sur cet appareil. Vous pouvez continuer : vos changements seront réunis avec ceux du salon au retour.</p>
      <button type="button" onClick={() => void studio.leaveRoom()}>Quitter le salon</button>
    </div>
  );
  if (room || !rejoin) return null;
  return (
    <div class="banner">
      <p>{rejoin.why === 'back' ? `Vous étiez dans le salon ${rejoin.code}.` : `Rejoindre le salon ${rejoin.code} ? Les autres membres verront votre adresse IP.`}</p>
      <button type="button" class="primary" onClick={() => void studio.acceptRejoin()}>Rejoindre</button>
      <button type="button" onClick={() => studio.dismissRejoin()}>{rejoin.why === 'back' ? 'Oublier' : 'Ignorer'}</button>
    </div>
  );
}

const CHOICES: [Choice, string][] = [['both', 'Réunir'], ['mine', 'La mienne'], ['room', 'Le salon']];

export function CompareDialog() {
  const compare = useStudio((s) => s.compare);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  if (!compare) return null;
  const { rows, hasBase, answer } = compare;
  const all = (c: Choice) => setChoices(Object.fromEntries(rows.map((r) => [r.key, c])));
  const side = (list: string[]) => (list.length ? <ul>{list.map((x) => <li key={x}>{x}</li>)}</ul> : <span class="meta">Sans changement</span>);
  return (
    <Dialog title="Deux versions à réunir" class="wide" onClose={() => { if (studio.state.compare === compare) answer(null); }}>
      <p>{hasBase ? 'Cette musique a changé des deux côtés pendant votre absence.' : 'Votre version et celle du salon sont différentes.'} « Réunir » garde le travail des deux. Une copie de votre version est déjà dans Projets.</p>
      <div class="row compare-all">
        <button type="button" onClick={() => all('both')}>Tout réunir</button>
        <button type="button" onClick={() => all('mine')}>Tout de la mienne</button>
        <button type="button" onClick={() => all('room')}>Tout du salon</button>
      </div>
      <div class="compare">
        <table>
          <thead><tr><th>Piste</th><th>Ma version</th><th>Celle du salon</th><th>Garder</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.key}>
              <th scope="row">{r.name}</th>
              <td data-label="Ma version">{side(r.mine)}</td>
              <td data-label="Celle du salon">{side(r.room)}</td>
              <td>{r.key === COMMENTS_KEY ? <span class="meta">Tous réunis</span> : <div class="segments" role="group" aria-label={`Garder pour ${r.name}`}>
                {CHOICES.map(([c, label]) => <button type="button" key={c} aria-pressed={(choices[r.key] ?? 'both') === c} onClick={() => setChoices({ ...choices, [r.key]: c })}>{label}</button>)}
              </div>}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <p class="meta">« Réunir » : si la même prise a changé des deux côtés, celle du salon va sur une piste parallèle, muette. Si le même réglage a changé, votre valeur est gardée.</p>
      <div class="row dialog-actions">
        <button type="button" onClick={() => answer(null)}>Rester hors du salon</button>
        <button type="button" class="primary" onClick={() => answer(choices)}>Valider et rejoindre</button>
      </div>
    </Dialog>
  );
}
