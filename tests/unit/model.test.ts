import { describe, expect, it } from 'vitest';
import { canonicalStringify } from '../../src/model/canonical';
import { addClip, moveClip, resolveTake, setLyrics, splitClip, trimClip, updateClip, updateTrack, valueAt } from '../../src/model/commands';
import { applyDelta, diffWorkspace } from '../../src/model/delta';
import { createDemoProject } from '../../src/model/factory';
import { workspaceHash } from '../../src/model/hash';
import { mergeProjects, mergeWorkspaces } from '../../src/model/merge';
import { EFFECT_GROUPS, EFFECT_SPECS } from '../../src/model/params';
import { addPresets, BUILTIN_PRESETS, chainToPresetJson, parsePreset, parsePresets, presetOf, presetsToJson, presetToChain } from '../../src/model/presets';
import { credit } from '../../src/model/people';
import { audibleTracks, wouldCycle } from '../../src/model/routing';
import type { Annotation, AudioClip, MidiClip, Project, Workspace } from '../../src/model/schema';
import { cleanText, parseAnnotation, parseJson, parsePointer, parseProject } from '../../src/model/validate';
import { asset, audioClip, clone, midiClip, sample, SHA_A, SHA_B, track, workspace } from './helpers';

const clipOf = <T = AudioClip>(p: Project, id: string): T => p.tracks.flatMap((t) => t.clips).find((c) => c.id === id) as T;

describe('sérialisation canonique', () => {
  it('ne dépend ni de l\'ordre des clés ni de celui des entités', () => {
    const a = createDemoProject();
    const b = Object.fromEntries(Object.entries(clone(a)).reverse()) as unknown as Project;
    b.tracks.reverse();
    b.tracks.forEach((t) => { t.clips.reverse(); t.clips.forEach((c) => { if (c.kind === 'midi') c.notes.reverse(); }); });
    expect(canonicalStringify(b)).toBe(canonicalStringify(a));
  });
  it('est stable après un aller-retour complet', () => {
    const text = canonicalStringify(createDemoProject());
    expect(canonicalStringify(parseProject(parseJson(text)))).toBe(text);
    expect(text.endsWith('}\n')).toBe(true);
  });
  it('écrit une note par ligne : une note changée donne une ligne de diff', () => {
    const p = sample(), q = clone(p);
    clipOf<MidiClip>(q, 'm1').notes[1]!.pitch = 65;
    const a = canonicalStringify(p).split('\n'), b = canonicalStringify(q).split('\n');
    expect(b.filter((l, i) => l !== a[i])).toHaveLength(1);
  });
  it('arrondit les flottants et normalise -0', () => {
    const p = sample();
    p.tracks[0]!.volumeDb = 0.1 + 0.2; p.tracks[0]!.pan = -0;
    const text = canonicalStringify(p);
    expect(text).toMatch(/"volumeDb": 0\.3$/m);
    expect(text).not.toMatch(/: -0\b(?!\.)/);
  });
});

describe('image du projet', () => {
  const A = 'data:image/jpeg;base64,/9j/AAAA', B = 'data:image/png;base64,iVBORw0KGgo=';
  it('garde une image matricielle et écarte le reste sans bloquer le projet', () => {
    expect(parseProject({ ...sample(), cover: A }).cover).toBe(A);
    for (const cover of ['https://pisteur.example/x.png', 'data:image/svg+xml;base64,PHN2Zz4=', `${A}" onerror="x`, `data:image/jpeg;base64,${'A'.repeat(200_000)}`, 3])
      expect('cover' in parseProject({ ...sample(), cover })).toBe(false);
  });
  it('passe par un delta, retrait compris', () => {
    const base = workspace(), next = workspace({ ...base.project, cover: A });
    expect(applyDelta(base, diffWorkspace(base, next)).project.cover).toBe(A);
    expect('cover' in applyDelta(next, diffWorkspace(next, base)).project).toBe(false);
  });
  it('fusionne : ajout, retrait, conflit', () => {
    const base = sample(), a = { ...base, cover: A }, b = { ...base, cover: B };
    expect(mergeProjects(base, base, a).project.cover).toBe(A);
    expect('cover' in mergeProjects(a, a, base).project).toBe(false);
    const both = mergeProjects(base, a, b);
    expect(both.project.cover).toBe(A);
    expect(both.conflicts.map((c) => c.path)).toEqual(['project.cover']);
  });
});

describe('participants', () => {
  const lea = { id: 'per_lea', name: 'Léa' }, sam = { id: 'per_sam', name: 'Sam' };
  const edit = (ws: Workspace, f: (p: Project) => Project): Workspace => ({ ...ws, project: f(ws.project) });
  it('inscrit qui modifie, avec ses pistes, et ignore l\'écoute', () => {
    const ws = workspace();
    const [one, two] = ws.project.tracks.map((t) => t.id) as [string, string];
    const listen = edit(ws, (p) => ({ ...updateTrack(p, one, { solo: true }), loop: { ...p.loop, enabled: true } }));
    expect(credit(ws, listen, lea)).toBe(listen);
    const a = credit(ws, edit(ws, (p) => updateTrack(p, one, { volumeDb: -3 })), lea);
    expect(a.project.people).toEqual([{ ...lea, tracks: [one] }]);
    const b = credit(a, edit(a, (p) => updateTrack(p, two, { pan: 0.5 })), lea);
    expect(b.project.people).toEqual([{ ...lea, tracks: [one, two].sort() }]);
    const c = credit(b, edit(b, (p) => setLyrics(p, 'Refrain')), sam);
    expect(c.project.people).toEqual([...b.project.people!, { ...sam, tracks: [] }]);
    // Déjà inscrite : la musique ne change pas une seconde fois.
    const again = edit(c, (p) => updateTrack(p, one, { volumeDb: -4 }));
    expect(credit(c, again, lea)).toBe(again);
  });
  it('additionne les fiches à la fusion et écarte les fiches abîmées', () => {
    const ws = workspace(), of = (people: unknown) => parseProject({ ...ws.project, people });
    const a = of([{ ...lea, tracks: ['t2'] }]), b = of([{ ...lea, tracks: ['t1'] }, { ...sam, tracks: [] }]);
    const people = (p: Project) => [...p.people!].sort((x, y) => (x.id < y.id ? -1 : 1));
    expect(people(mergeProjects(ws.project, a, b).project)).toEqual([{ ...lea, tracks: ['t1', 't2'] }, { ...sam, tracks: [] }]);
    expect(people(mergeProjects(ws.project, b, a).project)).toEqual(people(mergeProjects(ws.project, a, b).project));
    expect(of([null, 3, { id: '__proto__' }, { id: 'per_x', name: 'A\u202eB', tracks: 'non' }]).people).toEqual([{ id: 'per_x', name: 'AB', tracks: [] }]);
    expect(of('non').people).toBeUndefined();
  });
});

describe('paroles', () => {
  it('garde les retours et les espaces de fin, borne la longueur', () => {
    expect(parseProject({ ...sample(), lyrics: 'Un \nDeux\u0007 ' }).lyrics).toBe('Un \nDeux ');
    expect(parseProject({ ...sample(), lyrics: 'x'.repeat(30_000) }).lyrics).toHaveLength(20_000);
    expect('lyrics' in parseProject({ ...sample(), lyrics: '' })).toBe(false);
  });
  it('ne perd aucun texte à la fusion, et les deux pairs arrivent au même', () => {
    const base = { ...sample(), lyrics: 'A' }, x = { ...base, lyrics: 'Couplet' }, y = { ...base, lyrics: 'Refrain' };
    expect(mergeProjects(base, base, x).project.lyrics).toBe('Couplet');
    const one = mergeProjects(base, x, y), two = mergeProjects(base, y, x);
    expect(one.project.lyrics).toBe('Couplet\n\nRefrain');
    expect(two.project.lyrics).toBe(one.project.lyrics);
    expect(one.conflicts.map((c) => c.path)).toEqual(['project.lyrics']);
  });
});

describe('validation des données importées', () => {
  it('retire les clés inconnues et borne les nombres', () => {
    const raw = JSON.parse(canonicalStringify(sample()));
    raw.evil = '<script>'; raw.tracks[0].volumeDb = 999; raw.tracks[0].onclick = 'x';
    const p = parseProject(raw);
    expect('evil' in p).toBe(false);
    expect(p.tracks.every((t) => !('onclick' in t) && t.volumeDb <= 6)).toBe(true);
  });
  it('refuse __proto__ comme identifiant et ne pollue pas le prototype', () => {
    const text = canonicalStringify(sample()).replaceAll('"voix"', '"__proto__"');
    expect(() => parseProject(parseJson(text))).toThrow(/identifiant invalide/);
    parseProject(JSON.parse(canonicalStringify(sample()).replace('{', '{"__proto__": {"pollue": true},')));
    expect(({} as Record<string, unknown>).pollue).toBeUndefined();
  });
  it('refuse les empreintes et extensions hors liste', () => {
    const bad = JSON.parse(canonicalStringify(sample()));
    bad.assets[SHA_A].ext = 'html';
    expect(() => parseProject(bad)).toThrow(/format audio/);
    const missing = JSON.parse(canonicalStringify(sample()));
    missing.assets = {};
    expect(() => parseProject(missing)).toThrow(/média absent/);
  });
  it('nettoie les caractères de contrôle et bidirectionnels, garde le texte tel quel', () => {
    expect(cleanText('a\u0000b\u202Ec\u0007', 10)).toBe('abc');
    expect(cleanText('<img src=x onerror=alert(1)>', 100)).toBe('<img src=x onerror=alert(1)>');
    expect(cleanText('l1\nl2', 10, true)).toBe('l1\nl2');
  });
  it('explique les marqueurs de conflit Git', () => {
    expect(() => parseJson('{\n<<<<<<< HEAD\n')).toThrow(/marqueurs de conflit/);
  });
  it('refuse un pointeur qui sort de son chemin', () => {
    const base = { schema: 'freeband/asset-pointer', version: 1, sha256: SHA_A, size: 1, storage: 'gitlab-package', projectId: 1, packageName: 'a', packageVersion: '1', fileName: 'x.wav' };
    expect(parsePointer(base).fileName).toBe('x.wav');
    for (const fileName of ['../../user', 'a/b', '..', 'a..b']) expect(() => parsePointer({ ...base, fileName })).toThrow();
  });
});

describe('fusion à trois voies', () => {
  it('réunit des changements indépendants sans conflit', () => {
    const base = sample();
    const ours = updateTrack(base, 'voix', { volumeDb: -3 });
    const theirs = addClip({ ...base, tempo: { ...base.tempo, bpm: 90 } }, 'piano', midiClip('m2', { start: 7680 }));
    const { project, conflicts } = mergeProjects(base, ours, theirs);
    expect(conflicts).toEqual([]);
    expect(project.tempo.bpm).toBe(90);
    expect(project.tracks.find((t) => t.id === 'voix')!.volumeDb).toBe(-3);
    expect(clipOf(project, 'm2')).toBeDefined();
  });
  it('fusionne les champs différents d\'un même clip', () => {
    const base = sample();
    const { project, conflicts } = mergeProjects(base, moveClip(base, 'c1', 960, 'voix'), updateClip<AudioClip>(base, 'c1', (c) => ({ ...c, gainDb: -4 })));
    expect(conflicts).toEqual([]);
    expect(clipOf(project, 'c1')).toMatchObject({ start: 960, gainDb: -4 });
  });
  it('garde les deux prises quand l\'audio diverge', () => {
    const base = sample();
    const ours = updateClip<AudioClip>(base, 'c1', (c) => ({ ...c, start: 960 }));
    const theirs = updateClip<AudioClip>({ ...base, assets: { ...base.assets, [SHA_B]: asset('b.wav') } }, 'c1', (c) => ({ ...c, asset: SHA_B, start: 1920 }));
    const { project, conflicts } = mergeProjects(base, ours, theirs);
    expect(conflicts.map((c) => c.kind)).toEqual(['take']);
    const alt = project.tracks.find((t) => t.id === 'voix_alt')!;
    expect(alt.mute).toBe(true);
    expect(alt.clips[0]).toMatchObject({ asset: SHA_B, start: 1920, conflict: { group: 'c1', side: 'theirs' } });
    expect(clipOf(project, 'c1')).toMatchObject({ asset: SHA_A, start: 960, conflict: { side: 'ours' } });
    expect(Object.keys(project.assets).sort()).toEqual([SHA_A, SHA_B]);
    // Le résultat reste un projet valide, et le choix d'une prise le nettoie.
    parseProject(JSON.parse(canonicalStringify(project)));
    const resolved = resolveTake(project, 'c1', alt.clips[0]!.id);
    expect(resolved.tracks.some((t) => t.id === 'voix_alt')).toBe(false);
    expect(clipOf(resolved, 'c1')).toMatchObject({ asset: SHA_B, start: 1920 });
    expect(clipOf(resolved, 'c1').conflict).toBeUndefined();
  });
  it('fusionne le MIDI note par note', () => {
    const base = sample();
    const ours = updateClip<MidiClip>(base, 'm1', (c) => ({ ...c, notes: [...c.notes, { id: 'n3', tick: 1920, duration: 480, pitch: 67, velocity: 90 }] }));
    const theirs = updateClip<MidiClip>(base, 'm1', (c) => ({ ...c, notes: c.notes.filter((n) => n.id !== 'n1').map((n) => ({ ...n, velocity: 50 })) }));
    const { project, conflicts } = mergeProjects(base, ours, theirs);
    expect(conflicts).toEqual([]);
    expect(clipOf<MidiClip>(project, 'm1').notes.map((n) => [n.id, n.velocity])).toEqual([['n2', 50], ['n3', 90]]);
  });
  it('garde deux clips si la même note diverge', () => {
    const base = sample();
    const pitch = (v: number) => updateClip<MidiClip>(base, 'm1', (c) => ({ ...c, notes: c.notes.map((n) => (n.id === 'n1' ? { ...n, pitch: v } : n)) }));
    const { project, conflicts } = mergeProjects(base, pitch(61), pitch(62));
    expect(conflicts[0]!.kind).toBe('take');
    expect(project.tracks.find((t) => t.id === 'piano_alt')!.instrument).toBeDefined();
  });
  it('propage une suppression simple, garde la version modifiée sinon', () => {
    const base = sample();
    const without = { ...base, tracks: base.tracks.filter((t) => t.id !== 'voix') };
    expect(mergeProjects(base, base, without).project.tracks.map((t) => t.id)).toEqual(['piano']);
    const r = mergeProjects(base, updateTrack(base, 'voix', { pan: 0.5 }), without);
    expect(r.project.tracks.map((t) => t.id).sort()).toEqual(['piano', 'voix']);
    expect(r.conflicts[0]!.kind).toBe('deleted');
  });
  it('casse une boucle de bus née de la fusion', () => {
    const base = sample();
    base.tracks = [track('b1', 'bus'), track('b2', 'bus')];
    const r = mergeProjects(base, updateTrack(base, 'b1', { output: 'b2' }), updateTrack(base, 'b2', { output: 'b1' }));
    expect(r.conflicts.map((c) => c.kind)).toEqual(['routing']);
    expect(wouldCycle(r.project.tracks, 'b2', r.project.tracks.find((t) => t.id === 'b2')!.output)).toBe(false);
  });
  it('converge : après l\'échange des deux fusions, les pairs ont le même état', async () => {
    const base = workspace();
    const a = workspace(updateTrack(base.project, 'voix', { volumeDb: -3 }));
    const b = workspace(updateTrack(base.project, 'voix', { volumeDb: -9 }));
    const onA = mergeWorkspaces(base, a, b).workspace;
    // A renvoie son résultat ; la base commune est alors l'état de B.
    const onB = mergeWorkspaces(b, b, onA).workspace;
    expect(await workspaceHash(onB)).toBe(await workspaceHash(onA));
  });
  it('réunit les réponses d\'un même commentaire', () => {
    const note = (patch: Partial<Annotation>): Annotation => ({ schema: 'freeband/annotation', version: 1, id: 'x1', tick: 0, trackId: null, author: 'A', text: 'Refrain trop fort', resolved: false, createdAt: 1, updatedAt: 1, replies: [], ...patch });
    const w = (a: Annotation) => ({ ...workspace(), annotations: { x1: a } });
    const reply = (id: string) => ({ id, author: id, text: id, createdAt: 2 });
    const m = mergeWorkspaces(w(note({})), w(note({ replies: [reply('r1')] })), w(note({ resolved: true, updatedAt: 5, replies: [reply('r2')] })));
    expect(m.workspace.annotations.x1).toMatchObject({ resolved: true, replies: [{ id: 'r1' }, { id: 'r2' }] });
    expect(() => parseAnnotation({ ...note({}), text: '' })).toThrow();
  });
});

describe('delta', () => {
  it('reproduit exactement l\'état suivant', async () => {
    const base = workspace(createDemoProject());
    const first = base.project.tracks[0]!;
    const next = workspace(addClip(updateTrack(base.project, first.id, { volumeDb: -2 }), first.id, midiClip('neuf')));
    next.project = { ...next.project, tracks: next.project.tracks.slice(0, 4) };
    const ops = JSON.parse(JSON.stringify(diffWorkspace(base, next)));
    expect(ops).toHaveLength(3);
    // La piste supprimée était un bus : le routage réparé doit être comparé après validation.
    const expected = { ...next, project: parseProject(next.project) };
    expect(await workspaceHash(applyDelta(base, ops))).toBe(await workspaceHash(expected));
  });
  it('refuse un chemin dangereux', () => {
    expect(() => applyDelta(workspace(), [['set', ['project', '__proto__', 'x'], 1]])).toThrow(/interdit/);
    expect(() => applyDelta(workspace(), [['set', ['project', 'tracks', '#absent', 'pan'], 1]])).toThrow(/introuvable/);
  });
});

describe('édition', () => {
  it('coupe un clip audio sans trou ni recouvrement', () => {
    const p = splitClip(sample(), 'c1', 1920);
    const [l, r] = p.tracks[0]!.clips as AudioClip[];
    expect(l!.durationSec + r!.durationSec).toBeCloseTo(4, 6);
    expect(r).toMatchObject({ start: 1920, offsetSec: 1 });
  });
  it('ne rogne jamais au-delà du média', () => {
    const p = trimClip(sample(), 'c1', 'end', 1e6);
    expect(clipOf(p, 'c1').durationSec).toBe(10);
    const q = trimClip(moveClip(sample(), 'c1', 960, 'voix'), 'c1', 'start', 0);
    expect(clipOf(q, 'c1')).toMatchObject({ start: 960, offsetSec: 0 });
  });
  it('interpole l\'automation', () => {
    const pts = [{ id: 'a', tick: 0, value: 0, curve: 'linear' as const }, { id: 'b', tick: 100, value: 10, curve: 'hold' as const }, { id: 'c', tick: 200, value: 0, curve: 'linear' as const }];
    expect([valueAt(pts, 50), valueAt(pts, 150), valueAt(pts, 300)]).toEqual([5, 10, 0]);
  });
  it('un solo garde le bus de destination audible', () => {
    const p = sample();
    p.tracks = [track('a', 'audio', { output: 'bus', solo: true }), track('b', 'audio'), track('bus', 'bus')];
    expect([...audibleTracks(p)].sort()).toEqual(['a', 'bus']);
  });
  it('range chaque effet une seule fois dans le catalogue', () => {
    const listed = EFFECT_GROUPS.flatMap(([, list]) => list.map(([type]) => type));
    expect([...listed].sort()).toEqual(Object.keys(EFFECT_SPECS).sort());
  });
  it('les presets fournis ne citent que des réglages existants, dans leurs bornes', () => {
    for (const p of BUILTIN_PRESETS) for (const e of p.effects) for (const [k, v] of Object.entries(e.params)) {
      const s = EFFECT_SPECS[e.type]?.[k];
      expect(s && v >= s.min && v <= s.max, `${p.name} ${e.type}.${k}`).toBe(true);
    }
  });
  it('relit une liste de presets, remplace par nom et refuse le reste', () => {
    const [a, b] = BUILTIN_PRESETS, mine = presetOf('Moi', presetToChain(a!).map((e, i) => ({ ...e, enabled: i > 0 })));
    const back = parsePresets(JSON.parse(presetsToJson([mine, b!])));
    expect(back.map((p) => p.name)).toEqual(['Moi', b!.name]);
    expect(presetToChain(back[0]!).map((e) => e.enabled)).toEqual([false, true, true]);
    expect(addPresets(back, [{ ...mine, effects: [] }]).find((p) => p.name === 'Moi')!.effects).toEqual([]);
    expect(() => parsePresets({ schema: 'autre' })).toThrow();
  });
  it('relit un preset exporté', () => {
    const chain = presetToChain(BUILTIN_PRESETS[0]!);
    const back = parsePreset(JSON.parse(chainToPresetJson('X', chain)));
    expect(back.effects.map((e) => e.params)).toEqual(chain.map((e) => e.params));
    expect(audioClip('z').kind).toBe('audio');
  });
});
