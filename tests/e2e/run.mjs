/**
 * Essais de bout en bout dans un vrai navigateur (Edge ou Chrome installé).
 *   npm run test:e2e            FREEBAND_BROWSER=chrome pour changer de navigateur
 *   npm run test:e2e -- salon   un seul groupe
 * Les groupes ne partagent rien (un contexte de navigateur chacun) et s'exécutent en parallèle.
 * La version testée est la version de production (CSP comprise), avec `window.studio` exposé.
 */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { build } from 'vite';
import { startBroker } from './broker.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const out = join(root, 'tests/e2e/out');
mkdirSync(out, { recursive: true });
const site = join(out, 'site');
await build({ root, mode: 'e2e', logLevel: 'error', build: { outDir: site, emptyOutDir: true } });

// Fichiers statiques servis dans un sous-dossier, sans en-tête particulier : les conditions de GitHub Pages.
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.startsWith('/freeband/') ? normalize(join(site, path.slice(10) || 'index.html')) : '';
  try {
    if (!file.startsWith(site)) throw new Error('hors du site');
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(4179, r));
const broker = await startBroker(4180);
const URL_ = 'http://localhost:4179/freeband/';

const browser = await chromium.launch({
  channel: process.env.FREEBAND_BROWSER ?? 'msedge',
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
});
const person = async (problems, size = { width: 1440, height: 900 }, name = 'Essai') => {
  const { touch = false, ...viewport } = size;
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, ...(touch ? { deviceScaleFactor: 2 } : {}), permissions: ['microphone', 'clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`exception : ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console : ${m.text()}`); });
  await page.goto(URL_);
  await page.fill('.welcome input', name);
  await page.keyboard.press('Enter');
  await page.waitForSelector('.app:not([inert])');
  // Les essais du studio partent du morceau d'exemple.
  await page.click('.card-cover');
  await page.waitForSelector('.app:not(.at-home):not([inert])');
  return page;
};

/** Sinusoïde WAV 16 bits mono. */
function tone(seconds, hz = 440, rate = 48000) {
  const n = Math.round(seconds * rate), b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 16000), 44 + i * 2);
  return b;
}
const importTone = async (page, seconds, name) => {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), viaMenu(page, 'Projet', 'Importer un son…')]);
  await chooser.setFiles({ name, mimeType: 'audio/wav', buffer: tone(seconds) });
  await page.waitForFunction((n) => Object.values(studio.project.assets).some((a) => a.name === n) && !studio.state.busy, name);
};

/** Parcourt le menu principal, sous-menu par sous-menu. */
const viaMenu = async (page, ...path) => {
  await page.click('.menu-button');
  for (const label of path) await page.locator(`.menu button:has-text("${label}")`).last().click();
};

/** Groupe d'étapes successives sur une même page. */
const groups = [];
const group = (name, define) => groups.push({ name, define });

group('audio', (step, open) => {
let a;

step('démarre avec un projet jouable, sans erreur ni violation de CSP', async () => {
  a = await open();
  await a.waitForTimeout(400);
  await a.screenshot({ path: join(out, '1-studio.png') });
  assert.equal(await a.evaluate(() => studio.project.tracks.length), 5);
});

step('joue, mesure un niveau et boucle sans saut', async () => {
  await a.evaluate(() => studio.edit((p) => ({ ...p, loop: { enabled: true, start: 0, end: 960 * 4 } })));
  await a.click('[aria-label^="Lire"]');
  const seen = await a.evaluate(async () => {
    const r = { peak: 0, wraps: 0, max: 0 };
    let last = 0;
    for (const t0 = performance.now(); performance.now() - t0 < 6000;) {
      await new Promise((f) => setTimeout(f, 15));
      const p = studio.engine.position();
      if (p < last - 100) r.wraps++;
      last = p; r.max = Math.max(r.max, p); r.peak = Math.max(r.peak, studio.engine.level('master'));
    }
    return r;
  });
  assert.ok(seen.peak > 0.05 && seen.peak <= 1, `niveau ${seen.peak}`);
  assert.ok(seen.wraps >= 1, `tours ${seen.wraps}`);
  assert.ok(seen.max <= 3840, `position ${seen.max}`);
  await a.click('[aria-label^="Arrêter"]');
});

step('importe, coupe, annule, rétablit', async () => {
  await importTone(a, 3, 'la440.wav');
  const count = () => a.evaluate(() => studio.project.tracks.flatMap((t) => t.clips).filter((c) => c.kind === 'audio').length);
  assert.equal(await count(), 1);
  await a.evaluate(() => studio.seek(studio.project.tracks.flatMap((t) => t.clips).find((c) => c.kind === 'audio').start + 960));
  await a.evaluate(() => studio.splitSelection());
  assert.equal(await count(), 2);
  await a.keyboard.press('Control+z'); assert.equal(await count(), 1);
  await a.keyboard.press('Control+Shift+Z'); assert.equal(await count(), 2);
});

step('déplace un clip à la souris, en une seule étape d\'annulation', async () => {
  const box = await a.locator('.arrange canvas').boundingBox();
  const start = () => a.evaluate(() => [...studio.project.tracks].sort((x, y) => x.order - y.order)[0].clips.map((c) => c.start).sort((x, y) => x - y)[0]);
  await a.evaluate(() => { document.querySelector('.arrange').scrollLeft = 0; });
  await a.mouse.move(box.x + 60, box.y + 44 + 40);
  await a.mouse.down();
  await a.mouse.move(box.x + 60 + 28, box.y + 44 + 40, { steps: 6 });
  await a.mouse.up();
  assert.equal(await start(), 960);
  await a.keyboard.press('Control+z');
  assert.equal(await start(), 0);
});

step('exporte un WAV juste : durée, plafond, reproductible', async () => {
  const save = async () => {
    await viaMenu(a, 'Exporter…');
    await a.selectOption('dialog select', 'pcm24');
    await a.locator('dialog .check input').nth(1).uncheck();
    const [d] = await Promise.all([a.waitForEvent('download'), a.click('dialog button.primary')]);
    const chunks = [];
    for await (const c of await d.createReadStream()) chunks.push(c);
    await a.waitForFunction(() => !studio.state.busy);
    return Buffer.concat(chunks);
  };
  const one = await save(), two = await save();
  assert.equal(one.toString('latin1', 0, 4), 'RIFF');
  assert.equal(one.length, two.length);
  let peak = 0, gap = 0;
  for (let i = 44; i + 2 < one.length; i += 3) { const x = one.readIntLE(i, 3); peak = Math.max(peak, Math.abs(x)); gap = Math.max(gap, Math.abs(x - two.readIntLE(i, 3))); }
  // Chromium additionne les voix dans un ordre variable : seul le dernier bit du flottant peut bouger (moins de -120 dBFS).
  assert.ok(gap <= 8, `écart entre deux rendus : ${gap} pas de 24 bits`);
  assert.ok(peak / 8388607 <= 0.8913 && peak > 1e6, `crête ${peak / 8388607}`);
  const expected = await a.evaluate(() => { const p = studio.project; const end = Math.max(...p.tracks.flatMap((t) => t.clips.map((c) => c.start + (c.kind === 'midi' ? c.duration : c.durationSec * p.tempo.bpm * 16)))); return (end / 960) * (60 / p.tempo.bpm) + 3; });
  assert.ok(Math.abs((one.length - 44) / 6 / 48000 - expected) < 0.01);
});

step('montre l\'avancée du rendu, piste par piste, jusqu\'au bout', async () => {
  const r = await a.evaluate(async () => {
    const seen = [], bars = new Set();
    const watch = new MutationObserver(() => { const b = document.querySelector('.toast progress'); if (b) bars.add(b.value); });
    watch.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    const off = studio.store.subscribe(() => { if (studio.state.progress !== null) seen.push(studio.state.progress); });
    await studio.exportMix({ format: 'pcm16', normalizeDb: null, loopOnly: true, stems: true });
    off(); watch.disconnect();
    return { seen, bars: bars.size, after: studio.state.progress };
  });
  assert.ok(r.seen.length > 10 && r.bars > 3, `${r.seen.length} étapes, ${r.bars} affichées`);
  assert.ok(r.seen.every((x, i) => !i || x >= r.seen[i - 1]), 'la barre recule');
  assert.equal(r.seen.at(-1), 1);
  assert.equal(r.after, null);
});

step('exporte un Ogg Opus relisible, à la bonne longueur', async () => {
  await viaMenu(a, 'Exporter…');
  await a.selectOption('dialog select', 'ogg');
  await a.locator('dialog .check input').nth(2).check();
  const [d] = await Promise.all([a.waitForEvent('download'), a.click('dialog button.primary')]);
  const chunks = [];
  for await (const c of await d.createReadStream()) chunks.push(c);
  const info = await a.evaluate(async (b64) => {
    const b = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer);
    return { d: b.duration, peak: b.getChannelData(0).reduce((m, x) => Math.max(m, Math.abs(x)), 0), loop: (studio.project.loop.end - studio.project.loop.start) / 960 * 60 / studio.project.tempo.bpm };
  }, Buffer.concat(chunks).toString('base64'));
  assert.ok(Math.abs(info.d - info.loop) < 0.02, JSON.stringify(info));
  assert.ok(info.peak > 0.1);
});

step('exporte en MP3 et en M4A relisibles, au bon moment et légers', async () => {
  const b = await open();
  await b.evaluate(() => studio.newProject());
  await importTone(b, 4, 'note.wav');
  // Une seconde de silence, puis la note : le début mesure le décalage ajouté par l'encodeur.
  await b.evaluate(() => studio.edit((p) => ({ ...p, tracks: p.tracks.map((t) => ({ ...t, clips: t.clips.map((c) => ({ ...c, start: 1920 })) })) })));
  for (const [format, ext, late] of [['mp3', 'mp3', 0.035], ['m4a', 'm4a', 0.004]]) {
    await viaMenu(b, 'Exporter…');
    await b.selectOption('dialog select', format);
    assert.match(await b.locator('dialog form .meta').textContent(), /plus léger/);
    if (format === 'mp3') await b.screenshot({ path: join(out, '32-export.png') });
    const [d] = await Promise.all([b.waitForEvent('download'), b.click('dialog button.primary')]);
    assert.ok(d.suggestedFilename().endsWith(`.${ext}`));
    const chunks = [];
    for await (const c of await d.createReadStream()) chunks.push(c);
    const file = Buffer.concat(chunks);
    const r = await b.evaluate(async (b64) => {
      const x = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer);
      const y = x.getChannelData(0);
      return { d: x.duration, start: y.findIndex((v) => Math.abs(v) > 0.2) / 48000, peak: y.reduce((m, v) => Math.max(m, Math.abs(v)), 0) };
    }, file.toString('base64'));
    assert.ok(Math.abs(r.start - 1) < late, `${format} ${JSON.stringify(r)}`);
    assert.ok(Math.abs(r.d - 8) < 0.1 && r.peak > 0.7 && r.peak < 1.05, `${format} ${JSON.stringify(r)}`);
    assert.ok(file.length < 300_000, `${format} ${file.length}`);
    await b.waitForFunction(() => !studio.state.busy);
  }
  await b.context().close();
});

step('applique l\'automation de volume et les fondus au rendu', async () => {
  const b = await open();
  await b.evaluate(() => studio.newProject());
  await importTone(b, 4, 'fixe.wav');
  const [d] = await (async () => {
    await b.evaluate(() => studio.edit((p) => {
      const t = p.tracks.find((x) => x.clips.length);
      return { ...p, master: { ...p.master, limiter: { ...p.master.limiter, enabled: false } }, tracks: p.tracks.map((x) => (x !== t ? x : { ...x, clips: x.clips.map((c) => ({ ...c, fadeInSec: 1 })), automation: [{ id: 'volume', enabled: true, points: [{ id: 'p1', tick: 3840, value: 0, curve: 'linear' }, { id: 'p2', tick: 7680, value: -40, curve: 'linear' }] }] })) };
    }));
    await viaMenu(b, 'Exporter…');
    await b.selectOption('dialog select', 'float32');
    await b.locator('dialog .check input').nth(1).uncheck();
    return Promise.all([b.waitForEvent('download'), b.click('dialog button.primary')]);
  })();
  const chunks = [];
  for await (const c of await d.createReadStream()) chunks.push(c);
  const wav = Buffer.concat(chunks);
  const peakAt = (sec) => { let m = 0; for (let i = 0; i < 960; i++) m = Math.max(m, Math.abs(wav.readFloatLE(44 + (Math.round(sec * 48000) + i) * 8))); return m; };
  const full = 16000 / 32768;
  assert.ok(Math.abs(peakAt(0.49) - full / 2) < 0.02, `fondu ${peakAt(0.49)}`);
  assert.ok(Math.abs(peakAt(1.5) - full) < 0.01, `plein ${peakAt(1.5)}`);
  assert.ok(Math.abs(20 * Math.log10(peakAt(2.99) / full) + 20) < 0.6, `automation ${20 * Math.log10(peakAt(2.99) / full)} dB`);
  await b.context().close();
});

step('enregistre une prise au micro et la place sur la piste', async () => {
  const b = await open();
  await b.evaluate(() => { studio.setSettings({ countIn: 0 }); return studio.newProject(); });
  await b.click('[aria-label="Enregistrer (R)"]');
  await b.waitForFunction(() => studio.state.recording);
  await b.waitForTimeout(1500);
  await b.click('[aria-label="Enregistrer (R)"]');
  await b.waitForFunction(() => studio.project.tracks.some((t) => t.clips.length));
  const clip = await b.evaluate(() => { const c = studio.project.tracks.flatMap((t) => t.clips)[0]; return { ...c, asset: studio.project.assets[c.asset], notice: studio.state.notice }; });
  assert.equal(clip.notice, null);
  assert.equal(clip.start, 0);
  assert.ok(clip.durationSec > 1 && clip.durationSec < 2.6, `durée ${clip.durationSec}`);
  assert.ok(clip.offsetSec > 0 && clip.offsetSec < 0.5, `latence ${clip.offsetSec}`);
  await b.context().close();
});

step('retrouve le projet et les médias après rechargement', async () => {
  await a.waitForFunction(() => studio.state.saved === 'saved');
  const before = await a.evaluate(() => JSON.stringify(studio.state.ws));
  await a.reload();
  await a.waitForSelector('.app');
  assert.equal(await a.evaluate(() => studio.state.ws.project.id), JSON.parse(before).project.id);
  await a.waitForFunction(() => Object.values(studio.state.assets).every((s) => s === 'ready') && studio.peaks.size === 1);
  assert.equal(await a.locator('.home h1').textContent(), 'Mes projets');
  await a.click('.card-cover');
  await a.waitForSelector('.app:not(.at-home):not([inert])');
});

step('demande le nom une seule fois, à la première visite', async () => {
  const p = await (await a.context().browser().newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await p.goto(URL_);
  await p.waitForSelector('.welcome');
  assert.equal(await p.evaluate(() => document.activeElement === document.querySelector('.welcome input')), true);
  assert.equal(await p.locator('.welcome button').isDisabled(), true);
  // Les raccourcis du studio restent inactifs derrière cet écran.
  await p.keyboard.type('Rosa Lune');
  assert.equal(await p.evaluate(() => studio.state.recording || studio.state.playing), false);
  await p.screenshot({ path: join(out, '10-nom.png') });
  await p.keyboard.press('Enter');
  await p.waitForSelector('.welcome', { state: 'detached' });
  assert.equal(await p.evaluate(() => studio.state.settings.author), 'Rosa Lune');
  await p.click('.card-cover');
  await p.evaluate(() => studio.patch({ side: 'p2p' }));
  assert.equal(await p.locator('aside [aria-label="Votre nom"]').inputValue(), 'Rosa Lune');
  await p.reload(); await p.waitForSelector('.app');
  assert.equal(await p.locator('.welcome').count(), 0);
  await p.context().close();
});

step('montre le chargement des sons à l\'ouverture d\'une musique', async () => {
  await importTone(a, 0.5, 'court.wav'); await importTone(a, 1, 'moyen.wav'); await importTone(a, 1.5, 'long.wav');
  const id = await a.evaluate(() => studio.project.id);
  await a.evaluate(() => studio.newProject());
  await a.waitForSelector('.loading', { state: 'detached' });
  await a.evaluate((x) => {
    const get = studio.assetStore.get.bind(studio.assetStore);
    let n = 0;
    studio.assetStore.get = async (sha) => { await new Promise((r) => setTimeout(r, 600 + 700 * n++)); return get(sha); };
    window.rendre = () => { studio.assetStore.get = get; };
    return studio.openLocal(x);
  }, id);
  await a.waitForSelector('.loading');
  await a.waitForFunction(() => /^1 sur [2-9]/.test(document.querySelector('.loading p')?.textContent ?? ''), null, { timeout: 5000 });
  await a.screenshot({ path: join(out, '11-chargement.png') });
  await a.waitForSelector('.loading', { state: 'detached', timeout: 10000 });
  assert.equal(await a.evaluate(() => Object.values(studio.state.assets).includes('loading')), false);
  await a.evaluate(() => window.rendre());
});

step('annonce le site aux réseaux sociaux', async () => {
  const html = await readFile(join(site, 'index.html'), 'utf8');
  assert.ok(!html.includes('%SITE_URL%'));
  const image = /property="og:image" content="(https:[^"]+)"/.exec(html)?.[1];
  assert.match(image ?? '', /^https:\/\/.+\/og\.png$/);
  const png = await readFile(join(site, 'og.png'));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
});

step('affiche un commentaire hostile comme du texte', async () => {
  await viaMenu(a, 'Collaboration', 'Commentaires');
  await a.fill('aside textarea', '<img src=x onerror="window.pirate=1"><b>gras</b>');
  await a.click('aside form button');
  await a.waitForSelector('aside .text');
  assert.equal(await a.locator('aside .text img, aside .text b').count(), 0);
  assert.equal(await a.evaluate(() => window.pirate), undefined);
});

});

group('projets', (step, open) => {
let a;
const cards = () => a.locator('.card h2').allTextContents();
/** Image de couleur unie, plus large que haute, avec deux bords d'une autre couleur : le recadrage doit les couper. */
const picture = async () => Buffer.from(await a.evaluate(() => {
  const c = document.createElement('canvas'); c.width = 1600; c.height = 800;
  const g = c.getContext('2d'); g.fillStyle = '#0000ff'; g.fillRect(0, 0, 1600, 800); g.fillStyle = '#ff0000'; g.fillRect(400, 0, 800, 800);
  return c.toDataURL('image/png').split(',')[1];
}), 'base64');
const pixel = (at) => a.evaluate(async (x) => {
  const i = document.querySelector('.card-cover img'); await i.decode();
  const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight;
  const g = c.getContext('2d'); g.drawImage(i, 0, 0);
  return [i.naturalWidth, i.naturalHeight, ...g.getImageData(Math.floor(x * (i.naturalWidth - 1)), 10, 1, 1).data.slice(0, 3)];
}, at);

step('arrive sur Mes projets, puis crée et retrouve un projet', async () => {
  a = await open();
  await a.reload(); await a.waitForSelector('.card');
  assert.deepEqual(await cards(), ['Quai numéro trois']);
  assert.ok(await a.locator('.card-cover rect').count() > 4);
  assert.equal(await a.locator('.arrange').count(), 0);
  // Les raccourcis du studio dorment ici.
  await a.keyboard.press('r'); await a.keyboard.press('l');
  assert.equal(await a.evaluate(() => studio.state.recording || !studio.project.loop.enabled), false);
  await a.click('button:has-text("Nouveau projet")');
  await a.waitForSelector('.arrange');
  await a.evaluate(() => studio.edit((p) => ({ ...p, name: 'Second' })));
  await a.click('.brand');
  await a.waitForFunction(() => document.querySelectorAll('.card').length === 2);
  assert.deepEqual(await cards(), ['Second', 'Quai numéro trois']);
});

step('ouvrir un projet ne change pas sa date', async () => {
  const dates = () => a.evaluate(async () => Object.fromEntries((await studio.listProjects()).map((p) => [p.name, p.updatedAt])));
  const before = await dates();
  await a.click('[aria-label="Ouvrir Quai numéro trois"]');
  await a.waitForSelector('.arrange');
  await a.waitForFunction(() => studio.state.saved === 'saved');
  await a.click('.brand'); await a.waitForSelector('.card');
  assert.deepEqual(await dates(), before);
});

step('met une image : carrée, légère, gardée après rechargement et dans l\'archive', async () => {
  const image = { name: 'pochette.png', mimeType: 'image/png', buffer: await picture() };
  // « Second » n'est pas le projet ouvert, « Quai » l'est : les deux chemins sont essayés.
  for (const name of ['Second', 'Quai numéro trois']) {
    const [chooser] = await Promise.all([a.waitForEvent('filechooser'), a.click(`[aria-label="Ajouter l'image de ${name}"]`)]);
    await chooser.setFiles(image);
    await a.waitForSelector(`[aria-label="Ouvrir ${name}"] img`);
  }
  await a.reload(); await a.waitForSelector('.card-cover img');
  assert.equal(await a.locator('.card-cover img').count(), 2);
  for (const x of [0, 1]) { const [w, h, r, , b] = await pixel(x); assert.deepEqual([w, h], [640, 640]); assert.ok(r > 240 && b < 20, `${r} ${b}`); }
  assert.ok(await a.evaluate(() => studio.state.ws.project.cover.length < 150000));
  const [d] = await Promise.all([a.waitForEvent('download'), a.evaluate(() => studio.exportArchive())]);
  const chunks = [];
  for await (const c of await d.createReadStream()) chunks.push(c);
  assert.ok(await a.evaluate(async (b64) => {
    const { cover, id } = studio.state.ws.project;
    await studio.setCover(id, null);
    await studio.importArchive(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'x.zip'));
    const back = studio.state.ws.project.id === id && studio.state.ws.project.cover === cover;
    await studio.goHome();
    return back;
  }, Buffer.concat(chunks).toString('base64')));
  await a.waitForFunction(() => document.querySelectorAll('.card-cover img').length === 2);
  await a.mouse.move(5, 5); await a.screenshot({ path: join(out, '24-projets.png') });
});

step('exporte un projet depuis sa carte, sans quitter la liste, et le réimporte', async () => {
  await a.click('[aria-label="Autres actions pour Second"]');
  await a.click('.menu button:has-text("Exporter…")');
  await a.waitForSelector('dialog h2:has-text("Second")');
  const [d] = await Promise.all([a.waitForEvent('download'), a.click('dialog button:has-text("Exporter le projet")')]);
  assert.equal(await a.locator('.home').count(), 1);
  const path = join(out, 'second.zip');
  await d.saveAs(path);
  await a.waitForFunction(() => !studio.state.busy);
  const [chooser] = await Promise.all([a.waitForEvent('filechooser'), a.click('button:text-is("Importer")')]);
  await chooser.setFiles(path);
  await a.waitForSelector('.arrange');
  assert.equal(await a.evaluate(() => studio.project.name), 'Second');
  await a.click('.brand'); await a.waitForSelector('.card');
});

step('refuse un fichier qui n\'est pas une image, sans perdre l\'ancienne', async () => {
  const [chooser] = await Promise.all([a.waitForEvent('filechooser'), a.click('[aria-label="Changer l\'image de Second"]')]);
  await chooser.setFiles({ name: 'faux.png', mimeType: 'image/png', buffer: Buffer.from('<svg onload=alert(1)>') });
  await a.waitForSelector('.toast.error');
  assert.equal(await a.locator('.card-cover img').count(), 2);
  await a.click('.toast button');
});

step('retire une image, efface les projets, même celui qui est ouvert', async () => {
  await a.click('[aria-label="Autres actions pour Second"]');
  await a.click('.menu button:has-text("Retirer l\'image")');
  await a.waitForFunction(() => document.querySelectorAll('.card-cover img').length === 1);
  for (const [name, left] of [['Quai numéro trois', 1], ['Second', 0]]) {
    await a.click(`[aria-label="Autres actions pour ${name}"]`);
    await a.click('.menu button:has-text("Effacer")');
    await a.click('dialog .destroy');
    await a.waitForFunction((n) => document.querySelectorAll('.card').length === n, left);
  }
  await a.waitForSelector('.home-empty');
  // Ni le projet effacé ni l'exemple ne reviennent.
  await a.waitForTimeout(1000);
  await a.reload(); await a.waitForSelector('.home-empty');
  await a.click('button:has-text("Nouveau projet")'); await a.waitForSelector('.arrange');
});

step('tient sur un téléphone', async () => {
  const b = await open({ width: 390, height: 844, touch: true });
  await b.tap('[aria-label="Mes projets"]'); await b.waitForSelector('.card');
  await b.waitForTimeout(200);
  await b.screenshot({ path: join(out, '25-telephone-projets.png') });
  assert.ok(await b.evaluate(() => document.querySelector('.home').scrollWidth <= innerWidth));
  await b.context().close();
});

});

group('interface', (step, open) => {
let a;
/** Lâche des fichiers à un point de la page, comme depuis l'explorateur. */
const dragFiles = (files, x, y, types = ['dragover', 'drop']) => a.evaluate(({ files, x, y, types }) => {
  const data = new DataTransfer();
  for (const f of files) data.items.add(new File([Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))], f.name));
  const results = types.map((type) => document.elementFromPoint(x, y).dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: data })));
  return results.every((r) => r === false);
}, { files, x, y, types });
const wav = (name, seconds, hz) => ({ name, data: tone(seconds, hz).toString('base64') });
const idle = () => a.waitForFunction(() => !studio.state.busy);
const audio = () => a.evaluate(() => studio.project.tracks.filter((t) => t.kind === 'audio').sort((x, y) => x.order - y.order).map((t) => ({ id: t.id, name: t.name, clips: t.clips.map((c) => ({ name: c.name, start: c.start, sec: c.durationSec })).sort((x, y) => x.start - y.start) })));
let box;

step('dépose des sons : pistes neuves, puis piste existante, en une étape d\'annulation', async () => {
  a = await open();
  box = await a.locator('.arrange canvas').boundingBox();
  const beat = 28, below = box.y + 44 + 78 * 5 + 30;
  assert.ok(await dragFiles([wav('un.wav', 1, 300)], box.x + beat * 4 + 3, below, ['dragover']));
  await a.waitForSelector('.drop-label:has-text("Nouvelle piste, mesure 2.1")');
  await a.screenshot({ path: join(out, '4-depot.png') });
  await dragFiles([wav('un.wav', 1, 300), wav('deux.wav', 2, 500)], box.x + beat * 4 + 3, below);
  await a.waitForFunction(() => studio.project.tracks.filter((t) => t.kind === 'audio').length === 2); await idle();
  assert.equal(await a.locator('.drop-label').count(), 0);
  let t = await audio();
  assert.deepEqual(t.map((x) => [x.name, x.clips.length, x.clips[0].start]), [['un', 1, 3840], ['deux', 1, 3840]]);
  await a.keyboard.press('Control+z'); assert.equal((await audio()).length, 0);
  await a.keyboard.press('Control+Shift+Z'); assert.equal((await audio()).length, 2);
  // Sur la première piste audio (sixième rang) : les fichiers se suivent, un refus n'arrête pas les autres.
  await a.evaluate(() => { document.querySelector('.arrange').scrollTop = 0; });
  await dragFiles([wav('trois.wav', 1, 700), { name: 'notes.txt', data: btoa('x') }, wav('quatre.wav', 1, 900)], box.x + beat * 12, box.y + 44 + 78 * 5 + 30);
  await a.waitForFunction(() => studio.state.notice?.text.includes('notes.txt')); await idle();
  t = await audio();
  assert.equal(t.length, 2);
  const bpm = await a.evaluate(() => studio.project.tempo.bpm);
  assert.deepEqual(t[0].clips.map((c) => [c.name, c.start]), [['un', 3840], ['trois', 11520], ['quatre', 11520 + bpm * 16]]);
  // Sur une piste d'instrument : une nouvelle piste.
  await dragFiles([wav('cinq.wav', 1, 200)], box.x + 60, box.y + 44 + 30);
  await a.waitForFunction(() => studio.project.tracks.filter((x) => x.kind === 'audio').length === 3); await idle();
  // Hors de l'arrangement, la page n'est pas remplacée par le fichier.
  assert.ok(await dragFiles([wav('six.wav', 1, 250)], 700, 30));
  await a.waitForFunction(() => studio.project.tracks.filter((x) => x.kind === 'audio').length === 4); await idle();
});

step('importe par le bouton', async () => {
  const [chooser] = await Promise.all([a.waitForEvent('filechooser'), a.click('text=Importer un son')]);
  await chooser.setFiles({ name: 'sept.wav', mimeType: 'audio/wav', buffer: tone(1, 330) });
  await a.waitForFunction(() => studio.project.tracks.some((t) => t.name === 'sept')); await idle();
  assert.equal(await a.locator('body > input').count(), 0);
});

step('ouvre un menu propre à l\'élément au clic droit', async () => {
  await a.evaluate(() => { document.querySelector('.arrange').scrollTop = 0; studio.dismiss(); studio.seek(0); });
  const menu = a.locator('.menu'), right = (x, y) => a.mouse.click(x, y, { button: 'right' });
  const clips = () => a.evaluate(() => studio.project.tracks.find((t) => t.name === 'Batterie').clips.length);
  const n = await clips();
  await right(box.x + 28 * 4 + 1, box.y + 44 + 40);
  await menu.waitFor();
  assert.match(await menu.innerText(), /Rythme A[\s\S]*notes[\s\S]*Scinder ici/);
  await a.screenshot({ path: join(out, '5-menu.png') });
  await menu.locator('text=Scinder ici').click();
  await menu.waitFor({ state: 'detached' }); assert.equal(await clips(), n + 1);
  await a.keyboard.press('Control+z'); assert.equal(await clips(), n);

  // Le clic qui ferme ne déplace pas la tête de lecture ; Échap ferme aussi.
  await right(box.x + 200, box.y + 30);
  assert.match(await menu.innerText(), /Règle/);
  await a.mouse.click(box.x + 400, box.y + 44 + 78 * 3 + 30);
  await menu.waitFor({ state: 'detached' }); assert.equal(await a.evaluate(() => studio.engine.position()), 0);
  await a.click('.header .name >> nth=1', { button: 'right' });
  assert.match(await menu.innerText(), /Basse[\s\S]*Rendre muette/);
  await a.keyboard.press('End'); await a.keyboard.press('ArrowUp'); await a.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });

  await a.click('.param:has-text("Volume")', { button: 'right' });
  assert.match(await menu.innerText(), /Volume[\s\S]*Valeur par défaut : 0,0 dB/);
  await a.keyboard.press('Escape');
  await a.click('.topbar [aria-label^="Métronome"]', { button: 'right' });
  assert.match(await menu.innerText(), /Métronome \(C\)[\s\S]*Importer un son/);
  await a.keyboard.press('Escape');

  // Près d'un bord, le menu reste dans la fenêtre.
  await right(box.x + box.width - 3, box.y + box.height - 3);
  const m = await menu.boundingBox();
  assert.ok(m.x >= 0 && m.y >= 0 && m.x + m.width <= 1440 && m.y + m.height <= 900, JSON.stringify(m));
  await a.keyboard.press('Escape');

  // Un champ de texte garde le menu du navigateur.
  const native = await a.evaluate(() => document.querySelector('.project-name').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 200, clientY: 20 })));
  assert.equal(native, true); await menu.waitFor({ state: 'detached' });
});

step('ouvre le menu des notes dans le piano roll', async () => {
  await a.evaluate(() => { const t = studio.project.tracks.find((x) => x.name === 'Basse'); studio.openPiano(t.clips[0].id); });
  const canvas = a.locator('.piano canvas'); await canvas.waitFor(); await a.waitForTimeout(150);
  const count = () => a.evaluate(() => studio.project.tracks.flatMap((t) => t.clips).find((c) => c.id === studio.state.openClip).notes.length);
  const n = await count(), b = await canvas.boundingBox();
  await a.mouse.click(b.x + 300, b.y + 40, { button: 'right' });
  await a.click('.menu >> text=Ajouter une note ici');
  assert.equal(await count(), n + 1);
  await a.mouse.click(b.x + 300, b.y + 40, { button: 'right' });
  await a.click('.menu >> text=Effacer la note');
  assert.equal(await count(), n);
});

});

group('instruments', (step, open) => {
let a;
step('écrit des paroles, gardées après rechargement, et centre les boutons d\'ajout', async () => {
  const p = await open();
  const gaps = await p.evaluate(() => {
    const box = document.querySelector('.headers').getBoundingClientRect(), b = [...document.querySelectorAll('.add-track button')].map((x) => x.getBoundingClientRect());
    return [Math.min(...b.map((r) => r.left)) - box.left, box.right - Math.max(...b.map((r) => r.right)), b[3].left - box.left, box.right - b[3].right];
  });
  assert.ok(Math.abs(gaps[0] - gaps[1]) <= 1.5 && Math.abs(gaps[2] - gaps[3]) <= 1.5, gaps.join());
  await p.click('.topbar [aria-label="Paroles et notes"]');
  await p.click('.lyrics');
  await p.keyboard.type('Sur le quai, \nr s l');
  assert.deepEqual(await p.evaluate(() => [studio.project.lyrics, studio.state.recording, studio.state.playing]), ['Sur le quai, \nr s l', false, false]);
  // Un texte venu d'ailleurs, ajouté au début, ne déplace pas le curseur.
  await p.evaluate(() => studio.edit((q) => ({ ...q, lyrics: `Titre\n${q.lyrics}` })));
  await p.waitForFunction(() => document.querySelector('.lyrics').value.startsWith('Titre'));
  await p.keyboard.type('!');
  assert.equal(await p.locator('.lyrics').inputValue(), 'Titre\nSur le quai, \nr s l!');
  await p.screenshot({ path: join(out, '26-paroles.png') });
  await p.waitForFunction(() => studio.state.saved === 'saved');
  await p.reload(); await p.click('.card-cover');
  await p.click('.topbar [aria-label="Paroles et notes"]');
  assert.equal(await p.locator('.lyrics').inputValue(), 'Titre\nSur le quai, \nr s l!');
  await p.context().close();
});
const track = (name) => a.evaluate((n) => studio.project.tracks.find((t) => t.name === n), name);
const level = async (ms = 250) => a.evaluate(async (ms) => { let m = 0; const end = performance.now() + ms; while (performance.now() < end) { m = Math.max(m, studio.engine.level('master')); await new Promise((r) => setTimeout(r, 15)); } return m; }, ms);
/** À lancer avant le geste : une corde s'éteint en un tiers de seconde, et une mesure lancée après pourrait la manquer. */
const heard = (min) => a.evaluate(async (min) => { const t0 = performance.now(); while (performance.now() - t0 < 8000) { if (studio.engine.level('master') > min) return Math.round(performance.now() - t0); await new Promise((r) => setTimeout(r, 10)); } return null; }, min);

step('range les panneaux dans un seul menu, à la souris et au clavier', async () => {
  a = await open();
  assert.equal(await a.locator('.topbar nav, .topbar .tab').count(), 0);
  await a.click('.menu-button');
  await a.hover('.menu button:has-text("Collaboration")');
  await a.waitForSelector('.menu.sub button:has-text("GitLab")');
  await a.screenshot({ path: join(out, '6-menu-principal.png') });
  await a.click('.menu.sub button:has-text("GitLab")');
  assert.equal(await a.evaluate(() => studio.state.side), 'gitlab');
  assert.equal(await a.locator('.menu').count(), 0);
  await a.click('.menu-button'); await a.click('.menu-button');
  assert.equal(await a.locator('.menu').count(), 0);
  await a.click('.menu-button');
  for (const k of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowRight']) { await a.keyboard.press(k); await a.waitForTimeout(40); }
  assert.match(await a.evaluate(() => document.activeElement.textContent), /Réglages de la piste/);
  await a.keyboard.press('ArrowLeft');
  assert.match(await a.evaluate(() => document.activeElement.textContent), /Affichage/);
  await a.keyboard.press('Escape');
  await viaMenu(a, 'Réglages');
  await a.waitForSelector('dialog'); await a.keyboard.press('Escape');
});

step('joue du clavier à l\'écran et avec l\'ordinateur', async () => {
  await a.click('.header .name:has-text("Clavier")');
  await a.keyboard.press('i');
  const key = a.locator('.white[data-pitch="60"]'); await key.waitFor();
  await a.waitForFunction(() => studio.engine.ctx?.state === 'running');
  assert.ok(await level(100) < 0.001);
  const b = await key.boundingBox();
  const piano = heard(0.02);
  await a.mouse.move(b.x + b.width / 2, b.y + b.height - 12); await a.mouse.down();
  assert.notEqual(await piano, null, 'le clavier ne sonne pas');
  assert.deepEqual(await a.evaluate(() => [...studio.keysDown.get().pitches]), [60]);
  // Glisser vers la touche voisine change de note.
  await a.mouse.move(b.x + b.width * 1.5, b.y + b.height - 12, { steps: 3 });
  assert.deepEqual(await a.evaluate(() => [...studio.keysDown.get().pitches]), [62]);
  await a.screenshot({ path: join(out, '7-clavier.png') });
  await a.mouse.up();
  await a.keyboard.down('a'); await a.keyboard.down('d'); await a.keyboard.down('g');
  assert.deepEqual(await a.evaluate(() => [...studio.keysDown.get().pitches].sort()), [60, 64, 67]);
  for (const k of ['a', 'd', 'g']) await a.keyboard.up(k);
  assert.equal(await a.evaluate(() => studio.keysDown.get().pitches.size), 0);
  // S joue une note au lieu de couper le clip.
  const clips = (await track('Clavier')).clips.length;
  await a.keyboard.press('s');
  assert.equal((await track('Clavier')).clips.length, clips);
});

step('gratte la guitare et frappe la batterie', async () => {
  await a.selectOption('.play select', 'Guitare acoustique');
  assert.equal((await track('Clavier')).instrument.type, 'pluck');
  const s = await a.locator('.surface').boundingBox();
  assert.equal(await a.locator('.string').count(), 6);
  await a.waitForTimeout(600);
  const guitar = heard(0.05);
  await a.mouse.move(s.x + 90, s.y + s.height - 6); await a.mouse.down();
  await a.mouse.move(s.x + 90, s.y + 6, { steps: 24 });
  assert.equal(await a.evaluate(() => studio.keysDown.get().pitches.size), 6);
  assert.equal(await a.locator('.fret[style*="background"]').count(), 6);
  assert.notEqual(await guitar, null, 'la guitare ne sonne pas');
  await a.screenshot({ path: join(out, '8-guitare.png') });
  await a.mouse.up();
  await a.selectOption('.play select', 'Basse électrique');
  assert.equal(await a.locator('.string').count(), 4);
  await a.click('.header .name:has-text("Batterie")');
  assert.equal(await a.locator('.pad').count(), 12);
  await a.waitForTimeout(700);
  const drum = heard(0.05);
  await a.locator('.pad').first().click();
  assert.notEqual(await drum, null, 'la batterie ne sonne pas');
  await a.screenshot({ path: join(out, '9-batterie.png') });
});

step('enregistre le jeu sans clavier MIDI', async () => {
  await a.evaluate(() => { studio.setSettings({ countIn: 1 }); studio.edit((p) => ({ ...p, tempo: { ...p.tempo, bpm: 240 } })); });
  await a.click('.header .name:has-text("Mélodie")');
  const before = (await track('Mélodie')).clips.map((c) => c.id);
  await a.click('text=Enregistrer mon jeu');
  await a.waitForFunction(() => studio.state.recording);
  // Pendant le décompte : ne compte pas.
  await a.keyboard.press('a');
  await a.waitForFunction(() => studio.engine.position() > 400);
  await a.keyboard.down('d'); await a.waitForTimeout(200); await a.keyboard.up('d');
  await a.waitForTimeout(100);
  await a.keyboard.press('g');
  await a.click('text=Arrêter la prise');
  const take = (await track('Mélodie')).clips.find((c) => !before.includes(c.id));
  const base = await a.evaluate(() => Number(document.querySelector('.octave').textContent.slice(7)) * 12 + 12);
  assert.deepEqual(take.notes.sort((x, y) => x.tick - y.tick).map((n) => n.pitch), [base + 4, base + 7]);
  assert.ok(take.notes.some((n) => n.duration > 300), JSON.stringify(take.notes));
  assert.equal(await a.evaluate(() => studio.state.bottom), 'play');
});

step('demande avant de supprimer une piste', async () => {
  const count = () => a.evaluate(() => studio.project.tracks.length);
  await a.evaluate(() => studio.patch({ side: 'track' }));
  const n = await count();
  await a.click('aside [aria-label="Supprimer la piste"]');
  await a.waitForSelector('dialog:has-text("Voulez-vous vraiment supprimer la piste « Mélodie »")');
  await a.screenshot({ path: join(out, '10-supprimer.png') });
  await a.click('dialog >> text=Garder');
  assert.equal(await count(), n);
  await a.click('.header .name:has-text("Mélodie")', { button: 'right' });
  await a.click('.menu >> text=Supprimer la piste');
  assert.equal(await count(), n);
  await a.click('dialog .destroy');
  assert.equal(await count(), n - 1);
  await a.keyboard.press('Control+z');
  assert.equal(await count(), n);
});

step('garde le menu et le clavier utilisables à 390 px', async () => {
  const b = await open({ width: 390, height: 844 });
  await b.evaluate(() => studio.patch({ side: null }));
  await b.click('.menu-button'); await b.click('.menu button:has-text("Affichage")');
  await b.screenshot({ path: join(out, '11-menu-mobile.png') });
  await b.click('.menu.sub button:has-text("Instrument à jouer")');
  await b.waitForTimeout(200);
  await b.evaluate(() => studio.patch({ track: studio.project.tracks.find((t) => t.name === 'Clavier').id }));
  await b.waitForTimeout(150);
  await b.screenshot({ path: join(out, '12-pads-mobile.png') });
  assert.ok(await b.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await b.context().close();
});

});

group('téléphone', (step, open) => {
let a, cdp, area;
const at = (x, y) => ({ x: Math.round(x), y: Math.round(y) });
const send = (type, ...points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, id) => ({ ...p, id })) });
const wait = (ms) => a.waitForTimeout(ms);
const tap = async (p) => { await send('touchStart', p); await wait(30); await send('touchEnd'); };
const slide = async (from, to, { hold = 0, steps = 8 } = {}) => {
  await send('touchStart', from); await wait(hold || 16);
  for (let i = 1; i <= steps; i++) { await send('touchMove', at(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps)); await wait(16); }
  await wait(60); await send('touchEnd');
};
const scroll = () => a.evaluate(() => { const e = document.querySelector('.arrange'); return [e.scrollLeft, e.scrollTop]; });
const clips = (name) => a.evaluate((n) => studio.project.tracks.find((t) => t.name === n).clips.map((c) => [c.start, c.duration]).sort((x, y) => x[0] - y[0]), name);
const row = (i) => area.y + 44 + 78 * i + 34;

step('place les vues en haut, les pistes au milieu et le transport en bas', async () => {
  a = await open({ width: 390, height: 844, touch: true });
  cdp = await a.context().newCDPSession(a);
  await wait(300);
  area = await a.locator('.arrange canvas').boundingBox();
  await a.screenshot({ path: join(out, '13-telephone.png') });
  const [top, bar, rec] = await Promise.all(['.phone-top', '.phone-transport', '.phone-transport .record'].map((q) => a.locator(q).boundingBox()));
  assert.equal(top.y, 0);
  assert.ok(Math.abs(bar.y + bar.height - 844) < 1 && Math.abs(rec.x + rec.width / 2 - 195) < 4, JSON.stringify([bar, rec]));
  assert.ok(await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const small = await a.evaluate(() => [...document.querySelectorAll('.phone-top button, .phone-transport button')].map((b) => [b.ariaLabel, b.offsetWidth, b.offsetHeight]).filter(([, w, h]) => w < 40 || h < 34));
  assert.deepEqual(small, []);
});

step('défile à un doigt sans rien déplacer, et zoome à deux doigts', async () => {
  const before = await a.evaluate(() => JSON.stringify(studio.project.tracks));
  await slide(at(area.x + 220, row(1)), at(area.x + 40, row(1)));
  await wait(400);
  assert.ok((await scroll())[0] > 100, String(await scroll()));
  await slide(at(area.x + 40, row(1)), at(area.x + 250, row(1))); await wait(500);
  const px = await a.evaluate(() => studio.state.pxPerBeat);
  await send('touchStart', at(area.x + 90, row(2)), at(area.x + 150, row(2)));
  for (let i = 1; i <= 6; i++) { await send('touchMove', at(area.x + 90 - i * 8, row(2)), at(area.x + 150 + i * 8, row(2))); await wait(20); }
  await send('touchEnd'); await wait(100);
  const after = await a.evaluate(() => studio.state.pxPerBeat);
  assert.ok(after > px * 2 && after < px * 3.2, `${px} puis ${after}`);
  assert.equal(await a.evaluate(() => JSON.stringify(studio.project.tracks)), before);
  await a.evaluate((v) => { studio.patch({ pxPerBeat: v }); document.querySelector('.arrange').scrollLeft = 0; }, px); await wait(80);
});

step('déplace un clip après un appui long, le rogne par sa poignée', async () => {
  await a.evaluate(() => { studio.patch({ pxPerBeat: 14 }); document.querySelector('.arrange').scrollLeft = 0; }); await wait(80);
  const [start, length] = (await clips('Mélodie'))[0];
  const x = (tick) => area.x + (tick / 960) * 14;
  assert.equal(start, 960 * 16);
  await a.evaluate(() => { document.querySelector('.arrange').scrollLeft = 150; }); await wait(80);
  await slide(at(x(start) - 150 + 60, row(3)), at(x(start) - 150 + 60 - 56, row(3)), { hold: 480 });
  assert.equal((await clips('Mélodie'))[0][0], start - 960 * 4);
  await a.waitForSelector('.clip-bar');
  await a.screenshot({ path: join(out, '14-telephone-clip.png') });
  // Le début du clip, choisi, se rogne sans attendre.
  const edge = x(start - 960 * 4) - 150 + 8;
  await slide(at(edge, row(3)), at(edge + 28, row(3)));
  const [s2, l2] = (await clips('Mélodie'))[0];
  assert.equal(s2, start - 960 * 2); assert.equal(l2, length - 960 * 2);
  await a.click('.phone-transport [aria-label="Annuler"]'); await a.click('.phone-transport [aria-label="Annuler"]');
  assert.deepEqual((await clips('Mélodie'))[0], [start, length]);
});

step('choisit un clip d\'un appui, l\'ouvre de deux, et règle une piste depuis son en-tête', async () => {
  await a.evaluate(() => { document.querySelector('.arrange').scrollLeft = 0; studio.patch({ clips: new Set() }); }); await wait(80);
  await tap(at(area.x + 80, row(0))); await wait(400);
  assert.equal(await a.evaluate(() => studio.state.clips.size), 1);
  const n = (await clips('Batterie')).length;
  await a.click('.clip-bar button:has-text("Dupliquer")');
  assert.equal((await clips('Batterie')).length, n + 1);
  await a.click('.phone-transport [aria-label="Annuler"]');
  await tap(at(area.x + 80, row(1))); await wait(90); await tap(at(area.x + 80, row(1)));
  await a.waitForSelector('.piano canvas'); await wait(250);
  await a.screenshot({ path: join(out, '15-telephone-notes.png') });
  const notes = () => a.evaluate(() => studio.project.tracks.flatMap((t) => t.clips).find((c) => c.id === studio.state.openClip).notes.length);
  const k = await notes(), roll = await a.locator('.piano canvas').boundingBox();
  await slide(at(roll.x + 200, roll.y + 200), at(roll.x + 200, roll.y + 120)); await wait(300);
  assert.equal(await notes(), k);
  await tap(at(roll.x + 75, roll.y + 60)); await wait(100);
  assert.equal(await notes(), k + 1);
  await a.click('.piano [aria-label="Effacer les notes choisies"]');
  assert.equal(await notes(), k);
  await a.click('.views [aria-label="Pistes"]');
  await a.evaluate(() => studio.patch({ clips: new Set() }));
  await a.tap('.header .name >> nth=2');
  assert.equal(await a.locator('dialog.sheet').count(), 0);
  await a.tap('.header .name >> nth=2');
  await a.waitForSelector('dialog.sheet:has-text("Clavier")'); await wait(300);
  await a.screenshot({ path: join(out, '16-telephone-piste.png') });
  await a.tap('.sheet-toggles button:has-text("Muet")');
  assert.equal(await a.evaluate(() => studio.project.tracks.find((t) => t.name === 'Clavier').mute), true);
  await a.tap('dialog.sheet [aria-label="Fermer"]');
  await a.tap('.header [aria-label="Rétablir Clavier"]');
  assert.equal(await a.evaluate(() => studio.project.tracks.find((t) => t.name === 'Clavier').mute), false);
});

step('ajoute une piste, joue l\'instrument, et tient debout comme couché', async () => {
  await a.locator('.phone-add').scrollIntoViewIfNeeded(); await a.tap('.phone-add');
  await a.waitForSelector('dialog.sheet'); await wait(300);
  await a.screenshot({ path: join(out, '17-telephone-ajout.png') });
  await a.tap('dialog.sheet button:has-text("Guitare acoustique")');
  assert.deepEqual(await a.evaluate(() => { const t = studio.project.tracks.find((x) => x.id === studio.state.track); return [t.name, t.instrument.type, studio.state.side]; }), ['Guitare acoustique', 'pluck', null]);
  await a.evaluate(() => studio.togglePlayPanel()); await wait(250);
  await a.screenshot({ path: join(out, '18-telephone-guitare.png') });
  await a.tap('.views [aria-label="Paroles et commentaires"]'); await wait(200);
  await a.screenshot({ path: join(out, '27-telephone-paroles.png') });
  await a.tap('.views [aria-label="Mixage"]'); await wait(200);
  await a.screenshot({ path: join(out, '19-telephone-mixage.png') });
  await a.tap('.views [aria-label="Réglages du morceau"]'); await wait(300);
  await a.screenshot({ path: join(out, '20-telephone-morceau.png') });
  await a.keyboard.press('Escape');
  await a.tap('.views [aria-label="Pistes"]');
  await a.tap('.header .fx >> nth=1'); await wait(200);
  await a.screenshot({ path: join(out, '23-telephone-effets.png') });
  await a.tap('.views [aria-label="Pistes"]');
  assert.equal(await a.locator('aside').count(), 0);
  await a.setViewportSize({ width: 844, height: 390 }); await wait(300);
  await a.screenshot({ path: join(out, '21-telephone-couche.png') });
  await a.evaluate(() => studio.togglePlayPanel()); await wait(250);
  await a.screenshot({ path: join(out, '22-telephone-couche-guitare.png') });
  assert.ok(await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth && !!document.querySelector('.phone')));
});

});

group('effets', (step, open) => {
let a;
const chain = () => a.evaluate(() => [...studio.project.tracks.find((t) => t.id === studio.state.track).effects].sort((x, y) => x.order - y.order).map((e) => e.type));

step('calcule chacun des effets : un son fini, audible et différent', async () => {
  a = await open();
  const bad = await a.evaluate(async () => {
    const t = studio.project.tracks.find((x) => x.name === 'Clavier'), bad = [];
    const render = async (effects) => {
      const p = { ...studio.project, tracks: [{ ...t, output: 'master', volumeDb: 0, automation: [], effects }], master: { ...studio.project.master, effects: [], limiter: { enabled: false, ceilingDb: 0 } } };
      return (await renderMix(p, () => undefined, { toTick: 960 * 4, tailSec: 0.2 })).channels;
    };
    const rms = (x) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
    const dry = await render([]);
    // Neutres au départ, ou sans effet sur ce son : un réglage qui s'entend.
    const set = { eq: { highGain: 9 }, eq3: { low: 9 }, graphicEq: { bandC: 9 }, utility: { gain: -6 }, exciter: { freq: 1500, drive: 30, amount: 1 }, gate: { threshold: -12 }, deesser: { frequency: 2000, threshold: -60, range: 24 } };
    for (const type of Object.keys(EFFECT_SPECS)) {
      const wet = await render([createEffect(type, 1, set[type])]);
      const level = rms(wet[0]) / rms(dry[0]), gap = rms(wet[0].map((v, i) => v - dry[0][i])) / rms(dry[0]);
      if (!wet.every((c) => c.every(Number.isFinite)) || !(level > 0.1 && level < 8) || !(gap > 0.01)) bad.push(`${type} niveau ${level.toFixed(3)} écart ${gap.toFixed(3)}`);
    }
    // Au repos, les trois bandes du multibande se recollent.
    const flat = await render([createEffect('multiband', 1, { low: 0, mid: 0, high: 0 })]);
    const r = rms(flat[0]) / rms(dry[0]);
    if (Math.abs(20 * Math.log10(r)) > 1) bad.push(`multibande au repos ${r}`);
    return [Object.keys(EFFECT_SPECS).length, bad];
  });
  assert.equal(bad.flat().join(' | '), '37');
});

step('ajoute, règle, déplace, coupe et retire un effet dans le rack', async () => {
  await a.click('.header:has-text("Mélodie") [aria-label="Effets de Mélodie"]');
  await a.waitForSelector('.effects');
  assert.deepEqual(await chain(), ['delay']);
  for (const [name, type] of [['EQ graphique', 'graphicEq'], ['Ampli guitare', 'amp']]) {
    await a.click('.fx-add'); await a.click(`.fx-grid button:has(b:text-is("${name}"))`);
    await a.waitForSelector(`.fx-${type}`);
  }
  const dial = a.locator('.fx-amp [aria-label="Gain"]'), gain = () => a.evaluate(() => studio.project.tracks.find((t) => t.name === 'Mélodie').effects.find((e) => e.type === 'amp').params.drive);
  await dial.scrollIntoViewIfNeeded(); await a.waitForTimeout(400);
  const box = await dial.boundingBox();
  await a.mouse.move(box.x + 25, box.y + 25); await a.mouse.down(); await a.mouse.move(box.x + 25, box.y - 9, { steps: 5 }); await a.mouse.up();
  assert.ok(Math.abs(await gain() - 29.6) < 0.2, String(await gain()));
  await dial.press('ArrowDown'); assert.ok(await gain() < 29);
  await dial.dblclick(); assert.equal(await gain(), 20);
  await a.locator('.bands input').nth(5).fill('8');
  await a.click('[aria-label="Avancer Ampli guitare"]');
  assert.deepEqual(await chain(), ['delay', 'amp', 'graphicEq']);
  await a.click('.fx-actions button:has-text("Tout couper")');
  assert.equal(await a.locator('.fx-card.off').count(), 3);
  await a.click('.fx-actions button:has-text("Tout activer")');
  assert.equal(await a.locator('.fx-card.off').count(), 0);
  await a.click('[aria-label="Retirer Délai"]');
  assert.deepEqual(await chain(), ['amp', 'graphicEq']);
  await a.mouse.move(700, 300); await a.screenshot({ path: join(out, '28-effets.png') });
});

step('passe d\'une piste à l\'autre par leurs boutons Fx, et ferme par le même bouton', async () => {
  const shown = () => a.evaluate(() => [studio.state.bottom, studio.project.tracks.find((t) => t.id === studio.state.track).name]);
  await a.click('[aria-label="Effets de Basse"]'); assert.deepEqual(await shown(), ['effects', 'Basse']);
  await a.click('[aria-label="Effets de Mélodie"]'); assert.deepEqual(await shown(), ['effects', 'Mélodie']);
  await a.click('[aria-label="Effets de Mélodie"]'); assert.deepEqual(await shown(), [null, 'Mélodie']);
  await a.click('[aria-label="Effets de Mélodie"]'); assert.deepEqual(await shown(), ['effects', 'Mélodie']);
});

step('règle le volume depuis l\'en-tête d\'une piste, et illustre chaque effet', async () => {
  const bar = a.locator('[aria-label="Volume de Basse"]'), db = () => a.evaluate(() => studio.project.tracks.find((t) => t.name === 'Basse').volumeDb);
  const box = await bar.boundingBox(), before = await db();
  await a.mouse.click(box.x + box.width * 0.3, box.y + box.height / 2);
  const low = await db();
  assert.ok(low < before && low > -60, String(low));
  assert.equal(await a.locator('.header:has-text("Basse") .volume output').textContent(), `${low.toFixed(1).replace('.', ',')} dB`);
  await a.keyboard.press('Control+z'); assert.equal(await db(), before);
  await bar.dblclick(); assert.equal(await db(), 0);
  await a.keyboard.press('Control+z');
  await a.click('.fx-add');
  assert.equal(await a.locator('.fx-grid button > svg.art').count(), 37);
  await a.keyboard.press('Escape');
  await a.click('.header:has-text("Mélodie") .name');
});

step('enregistre, exporte, efface et réimporte un preset, gardé après rechargement', async () => {
  await a.click('.fx-actions button:has-text("Enregistrer")');
  await a.fill('.preset-save input', 'Mon ampli'); await a.click('.preset-save button');
  await a.waitForSelector('dialog li:has-text("Mon ampli")');
  const [d] = await Promise.all([a.waitForEvent('download'), a.click('dialog li button:has-text("Exporter")')]);
  const path = join(out, 'mon-ampli.json');
  await d.saveAs(path);
  await a.click('dialog li button:has-text("Effacer")'); await a.click('dialog li button:has-text("Effacer définitivement")');
  await a.waitForSelector('dialog li', { state: 'detached' });
  const [chooser] = await Promise.all([a.waitForEvent('filechooser'), a.click('dialog button:text-is("Importer")')]);
  await chooser.setFiles(path);
  await a.waitForSelector('dialog li:has-text("Mon ampli")');
  await a.keyboard.press('Escape');
  await a.waitForFunction(() => studio.state.saved === 'saved' && !studio.state.busy);
  await a.reload(); await a.click('.card-cover');
  await a.click('.header:has-text("Basse") [aria-label="Effets de Basse"]');
  await a.click('.preset-name'); await a.click('.menu button:has-text("Mes presets")'); await a.click('.menu.sub button:has-text("Mon ampli")');
  assert.deepEqual(await chain(), ['amp', 'graphicEq']);
  assert.equal(await a.locator('.preset-name').textContent(), 'Mon ampli');
  await a.click('[aria-label="Preset suivant"]');
  assert.notEqual(await a.locator('.preset-name').textContent(), 'Mon ampli');
  await a.click('.fx-add'); await a.waitForTimeout(150); await a.screenshot({ path: join(out, '29-catalogue.png') });
  await a.keyboard.press('Escape');
});

step('joue pendant qu\'on ajoute tous les effets, sans erreur', async () => {
  await a.evaluate(() => studio.play());
  await a.evaluate(async () => {
    const types = Object.keys(EFFECT_SPECS), id = studio.state.track;
    for (let i = 0; i < types.length; i += 8) {
      studio.edit((p) => ({ ...p, tracks: p.tracks.map((t) => (t.id !== id ? t : { ...t, automation: [], effects: types.slice(i, i + 8).map((type, n) => createEffect(type, n + 1)) })) }));
      await new Promise((r) => setTimeout(r, 250));
    }
  });
  const level = await a.evaluate(() => studio.engine.level('master'));
  assert.ok(Number.isFinite(level) && level <= 1);
  await a.evaluate(() => studio.stopAll());
});

step('ouvre le rack sur un téléphone', async () => {
  const b = await open({ width: 390, height: 844, touch: true });
  await b.tap('.header .fx >> nth=1'); await b.waitForSelector('.fx-card'); await b.waitForTimeout(200);
  await b.screenshot({ path: join(out, '30-telephone-effets.png') });
  assert.ok(await b.evaluate(() => { const r = document.querySelector('.rack'); return r.scrollWidth <= r.clientWidth && document.documentElement.scrollWidth <= innerWidth; }));
  await b.context().close();
});

});

group('collaboration', (step, open) => {
let a;

step('relie deux navigateurs en WebRTC, transfère les médias, puis un delta', async () => {
  a = await open();
  await importTone(a, 3, 'la440.wav');
  const b = await open();
  for (const p of [a, b]) await viaMenu(p, 'Collaboration', 'Salon en direct');
  for (const [p, name] of [[a, 'Alix'], [b, 'Bo']]) { await p.fill('aside [aria-label="Votre nom"]', name); await p.keyboard.press('Enter'); await p.click('text=Autres façons de se connecter'); }
  await a.click('text=Créer une invitation');
  const offer = await a.locator('aside textarea[readonly]').inputValue({ timeout: 15000 });
  await b.locator('aside textarea').last().fill(offer);
  await b.click('text=Répondre à l\'invitation');
  const answer = await b.locator('aside textarea[readonly]').inputValue({ timeout: 15000 });
  await a.locator('aside textarea').last().fill(answer);
  await a.click('text=Valider la réponse');
  await a.waitForFunction(() => studio.state.peers[0]?.ready); await b.waitForFunction(() => studio.state.peers[0]?.ready);
  const codes = await Promise.all([a, b].map((p) => p.evaluate(() => studio.state.peers[0].safety)));
  assert.equal(codes[0], codes[1]);

  await a.click('text=Envoyer le brouillon');
  await b.waitForSelector('.banner');
  await b.screenshot({ path: join(out, '2-brouillon.png') });
  await b.click('.banner .primary');
  await b.waitForFunction((id) => studio.state.ws.project.id === id && studio.peaks.size === 1, await a.evaluate(() => studio.state.ws.project.id));

  // Éditions concurrentes sur deux réglages différents.
  await b.waitForFunction(() => !studio.state.busy); await a.waitForFunction(() => !studio.state.busy);
  await b.evaluate(() => studio.edit((p) => ({ ...p, tracks: p.tracks.map((t) => (t.name === 'Basse' ? { ...t, pan: -0.5 } : t)) })));
  await a.evaluate(() => studio.edit((p) => ({ ...p, tracks: p.tracks.map((t) => (t.name === 'Basse' ? { ...t, volumeDb: -5 } : t)) })));
  await a.click('text=Envoyer le brouillon');
  await a.waitForFunction(() => studio.state.notice?.text.includes('delta'));
  await b.waitForSelector('.banner:has-text("Fusionner")');
  await b.click('.banner .primary');
  await b.waitForFunction(() => { const t = studio.state.ws.project.tracks.find((x) => x.name === 'Basse'); return t.pan === -0.5 && t.volumeDb === -5; });
  assert.equal(await b.evaluate(() => studio.state.conflicts.length), 0);
  await b.context().close();
});

step('garde une mise en page utilisable à 390 px', async () => {
  const b = await open({ width: 390, height: 844 });
  await b.evaluate(() => studio.patch({ side: null }));
  await b.waitForTimeout(200);
  await b.screenshot({ path: join(out, '3-mobile.png') });
  assert.ok(await b.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await b.context().close();
});

});

group('salon', (step, open) => {
let a, b, c, code;
const settle = (page) => page.waitForFunction(() => studio.state.room?.phase === 'host' || studio.state.room?.phase === 'guest', null, { timeout: 20000 });
const members = (page, n) => page.waitForFunction((k) => studio.state.room?.members.length === k, n, { timeout: 20000 });
const volume = (page, i) => page.evaluate((k) => studio.project.tracks.find((t) => t.name === k)?.volumeDb, i);
const setVolume = (page, name, v) => page.evaluate(([n, x]) => studio.edit((p) => ({ ...p, tracks: p.tracks.map((t) => (t.name === n ? { ...t, volumeDb: x } : t)) })), [name, v]);
const sees = (page, name, v) => page.waitForFunction(([n, x]) => studio.project.tracks.find((t) => t.name === n)?.volumeDb === x, [name, v], { timeout: 8000 });
const entrer = async (name, size) => {
  const page = await open(size);
  await page.evaluate((n) => studio.setSettings({ author: n, relays: 'ws://localhost:4180/mqtt', iceJson: '[]' }), name);
  return page;
};
let names;

step('crée un salon, puis deux personnes le rejoignent avec le code', async () => {
  a = await entrer('Alix'); b = await entrer('Bo'); c = await entrer('Cam');
  await a.evaluate(() => studio.edit((p) => ({ ...p, name: 'Morceau commun' })));
  await viaMenu(a, 'Collaboration', 'Salon en direct');
  await a.click('button:has-text("Créer un salon")');
  await settle(a);
  code = await a.locator('aside .code').textContent();
  assert.match(code, /^\w{4}-\w{4}-\w{4}$/);
  assert.equal(code.length, 14);
  for (const p of [b, c]) {
    await viaMenu(p, 'Collaboration', 'Salon en direct');
    await p.fill('aside form input', code);
    await p.click('button:has-text("Rejoindre le salon")');
  }
  await Promise.all([a, b, c].map((p) => members(p, 3)));
  await Promise.all([a, b, c].map(settle));
  for (const p of [b, c]) assert.equal(await p.evaluate(() => studio.project.name), 'Morceau commun');
  names = await a.evaluate(() => studio.project.tracks.map((t) => t.name));
});

step('synchronise les modifications dans tous les sens, curseurs et noms compris', async () => {
  await setVolume(a, names[0], -11); await setVolume(b, names[1], -12); await setVolume(c, names[2], -13);
  for (const p of [a, b, c]) for (const [i, v] of [[0, -11], [1, -12], [2, -13]]) await sees(p, names[i], v);
  // Annuler ne touche que son propre changement.
  await b.keyboard.press('Control+z');
  await a.waitForFunction((n) => studio.project.tracks.find((t) => t.name === n).volumeDb !== -12, names[1]);
  assert.equal(await volume(a, names[0]), -11); assert.equal(await volume(b, names[2]), -13);

  const box = await b.locator('.arrange canvas').boundingBox();
  await b.mouse.move(box.x + 70, box.y + 44 + 34);
  await b.mouse.down();
  await b.mouse.move(box.x + 70 + 28 * 4, box.y + 44 + 34, { steps: 8 });
  await a.waitForFunction(() => [...document.querySelectorAll('.cursor')].some((x) => x.style.visibility === 'visible' && /^Bo déplace un clip/.test(x.textContent)), null, { timeout: 5000 });
  // Pendant le geste de Bo, Alix change la même piste : les deux changements restent.
  await setVolume(a, names[0], -17); await sees(b, names[0], -17);
  await b.mouse.move(box.x + 70 + 28 * 8, box.y + 44 + 34, { steps: 8 });
  await a.waitForTimeout(500);
  await a.screenshot({ path: join(out, '6-salon.png') });
  await b.mouse.up();
  assert.equal(await volume(b, names[0]), -17);
  const first = (p) => p.evaluate((n) => studio.project.tracks.find((t) => t.name === n).clips.map((x) => x.start).join(), names[0]);
  await a.waitForTimeout(400);
  assert.equal(await first(a), await first(b));
  assert.equal(await volume(c, names[0]), -17);
  const gap = await a.evaluate(() => { const m = document.querySelector('.members'); return m.querySelectorAll('.dot').length; });
  assert.equal(gap, 3);
});

step('montre qui a participé, avec ses pistes', async () => {
  for (const p of [a, b, c]) await p.waitForFunction(() => studio.project.people?.length === 3, null, { timeout: 8000 });
  const lines = await a.locator('.participants li').allTextContents();
  assert.equal(lines.length, 3);
  assert.ok(lines.some((l) => l.includes('Bo') && l.includes(names[1])), lines.join(' | '));
  assert.ok(lines.some((l) => l.includes('Cam') && l.includes(names[2])), lines.join(' | '));
  assert.ok(lines.some((l) => l.includes('Alix (vous)')), lines.join(' | '));
  await a.screenshot({ path: join(out, '33-participants.png') });
});

step('partage l\'image et les paroles dans le salon', async () => {
  await a.evaluate(() => studio.edit((p) => ({ ...p, lyrics: 'Refrain ', cover: 'data:image/jpeg;base64,/9j/AAAA' })));
  for (const p of [b, c]) await p.waitForFunction(() => studio.project.lyrics === 'Refrain ' && studio.project.cover, null, { timeout: 8000 });
});

step('fait suivre un son importé à tous les membres', async () => {
  await importTone(b, 2, 'partage.wav');
  for (const p of [a, c]) await p.waitForFunction(() => Object.entries(studio.project.assets).some(([sha, m]) => m.name === 'partage.wav' && studio.state.assets[sha] === 'ready'), null, { timeout: 15000 });
});

step('coupe la connexion : copie locale, puis comparaison et réunion au retour', async () => {
  await b.waitForTimeout(6500);
  // Coupure nette de Bo : plus rien ne passe, ni direct ni rendez-vous.
  await b.evaluate(() => {
    const { room } = studio, box = room.mailbox, post = box.post;
    window.reconnecter = () => { box.post = post; delete box.connected; };
    box.post = async () => undefined;
    Object.defineProperty(box, 'connected', { value: false, configurable: true });
    for (const p of room.peers.values()) { p.wire.send = () => undefined; p.wire.onmessage = null; }
  });
  await b.waitForSelector('.banner:has-text("Connexion au salon perdue")', { timeout: 25000 });
  await members(a, 2);
  await setVolume(b, names[0], -21); await setVolume(b, names[3], -22);
  await setVolume(a, names[0], -31); await setVolume(c, names[2], -32);
  await sees(a, names[2], -32);
  const copies = await b.evaluate(() => studio.listBackups());
  assert.ok(copies.some((x) => x.reason === 'Connexion perdue' && x.bytes > 100000), JSON.stringify(copies));
  await b.evaluate(() => { studio.lostAt = 0; window.reconnecter(); });
  await b.waitForSelector('dialog:has-text("Deux versions à réunir")', { timeout: 20000 });
  await b.waitForTimeout(200);
  await b.screenshot({ path: join(out, '7-comparaison.png') });
  await b.setViewportSize({ width: 390, height: 844 });
  await b.screenshot({ path: join(out, '7-comparaison-390.png') });
  assert.ok(await b.evaluate(() => document.querySelector('dialog').scrollWidth <= document.querySelector('dialog').clientWidth));
  await b.setViewportSize({ width: 1440, height: 900 });
  await b.locator('.compare tr', { hasText: names[0] }).locator('button:has-text("La mienne")').click();
  await b.click('button:has-text("Valider et rejoindre")');
  await members(b, 3);
  for (const p of [a, b, c]) for (const [i, v] of [[0, -21], [2, -32], [3, -22]]) await sees(p, names[i], v);
});

step('garde le salon ouvert quand l\'hôte part, et rouvre une copie', async () => {
  await a.click('aside button:has-text("Quitter")');
  await Promise.all([b, c].map((p) => members(p, 2)));
  await Promise.all([settle(b), settle(c)]);
  await setVolume(c, names[1], -9); await sees(b, names[1], -9);
  await a.click('.brand');
  await a.waitForSelector('.copies li');
  await a.screenshot({ path: join(out, '8-copies.png') });
  await a.locator('.copies li button:has-text("Ouvrir")').first().click();
  await a.waitForFunction(() => studio.project.name === 'Morceau commun (copie)');
});

step('propose de revenir après un rechargement, et accepte un lien', async () => {
  const before = await c.evaluate(() => JSON.stringify(studio.project.tracks.map((t) => [t.id, t.volumeDb, t.clips.length])));
  await b.reload(); await b.waitForSelector('.app');
  await b.click('.banner button:has-text("Rejoindre")');
  await members(b, 2); await settle(b);
  await c.waitForFunction(() => [...studio.others.get().presence.values()].every((p) => p.doing !== 'compare'), null, { timeout: 5000 });
  // Personne n'a rien changé entre-temps : le retour ne modifie rien.
  assert.equal(await c.evaluate(() => JSON.stringify(studio.project.tracks.map((t) => [t.id, t.volumeDb, t.clips.length]))), before);
  assert.equal(await b.evaluate(() => /hors connexion/.test(studio.state.notice?.text ?? '')), false);
  const d = await entrer('Dana', { width: 390, height: 844 });
  await d.goto(`${URL_}#salon=${code}`); await d.waitForSelector('.app');
  await d.click('.banner button:has-text("Rejoindre")');
  await members(d, 3); await settle(d);
  await d.waitForFunction(() => studio.others.get().members.length === 2 && [...studio.others.get().presence.values()].every((p) => p.doing !== 'compare'), null, { timeout: 5000 });
  await d.evaluate(() => studio.patch({ side: 'p2p' }));
  await d.waitForTimeout(200);
  await d.screenshot({ path: join(out, '9-salon-390.png') });
  assert.ok(await d.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});

});

const only = process.argv.slice(2);
const lines = await Promise.all(groups.filter((g) => !only.length || only.includes(g.name)).map(async ({ name, define }) => {
  const problems = [], steps = [], log = [];
  define((title, run) => steps.push([title, run]), (size) => person(problems, size));
  for (const [title, run] of steps) {
    problems.length = 0;
    try {
      await run();
      assert.deepEqual(problems, []);
      log.push(`ok      ${name} : ${title}`);
    } catch (e) {
      log.push(`ÉCHEC   ${name} : ${title}\n        ${String(e.message).split('\n').slice(0, 6).join('\n        ')}${problems.length ? `\n        ${problems.slice(0, 4).join('\n        ')}` : ''}`);
    }
  }
  return log;
}));
console.log(lines.flat().join('\n'));
await browser.close();
server.close(); broker.close();
process.exit(lines.flat().some((l) => l.startsWith('ÉCHEC')) ? 1 : 0);
