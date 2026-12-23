/**
 * Essais de bout en bout dans un vrai navigateur (Edge ou Chrome installé).
 *   npm run test:e2e            FREEBAND_BROWSER=chrome pour changer de navigateur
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
const URL_ = 'http://localhost:4179/freeband/';

const browser = await chromium.launch({
  channel: process.env.FREEBAND_BROWSER ?? 'msedge',
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
});
const person = async (problems, size = { width: 1440, height: 900 }) => {
  const context = await browser.newContext({ viewport: size, permissions: ['microphone', 'clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`exception : ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console : ${m.text()}`); });
  await page.goto(URL_);
  await page.waitForSelector('.app');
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
  await page.click('.brand');
  await page.setInputFiles('dialog input[accept="audio/*"]', { name, mimeType: 'audio/wav', buffer: tone(seconds) });
  await page.waitForFunction((n) => Object.values(studio.project.assets).some((a) => a.name === n) && !studio.state.busy, name);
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
    await a.click('.topbar .primary');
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

step('exporte un Ogg Opus relisible, à la bonne longueur', async () => {
  await a.click('.topbar .primary');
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

step('applique l\'automation de volume et les fondus au rendu', async () => {
  const b = await open();
  await b.evaluate(() => studio.newProject());
  await importTone(b, 4, 'fixe.wav');
  const [d] = await (async () => {
    await b.evaluate(() => studio.edit((p) => {
      const t = p.tracks.find((x) => x.clips.length);
      return { ...p, master: { ...p.master, limiter: { ...p.master.limiter, enabled: false } }, tracks: p.tracks.map((x) => (x !== t ? x : { ...x, clips: x.clips.map((c) => ({ ...c, fadeInSec: 1 })), automation: [{ id: 'volume', enabled: true, points: [{ id: 'p1', tick: 3840, value: 0, curve: 'linear' }, { id: 'p2', tick: 7680, value: -40, curve: 'linear' }] }] })) };
    }));
    await b.click('.topbar .primary');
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
});

step('affiche un commentaire hostile comme du texte', async () => {
  await a.click('text=Commentaires');
  await a.fill('aside textarea', '<img src=x onerror="window.pirate=1"><b>gras</b>');
  await a.click('aside form button');
  await a.waitForSelector('aside .text');
  assert.equal(await a.locator('aside .text img, aside .text b').count(), 0);
  assert.equal(await a.evaluate(() => window.pirate), undefined);
});

});

group('collaboration', (step, open) => {
let a;

step('relie deux navigateurs en WebRTC, transfère les médias, puis un delta', async () => {
  a = await open();
  await importTone(a, 3, 'la440.wav');
  const b = await open();
  await a.click('.tab:has-text("Direct")'); await b.click('.tab:has-text("Direct")');
  for (const [p, name] of [[a, 'Alix'], [b, 'Bo']]) { await p.fill('aside [aria-label="Votre nom"]', name); await p.keyboard.press('Enter'); await p.click('text=Connexion par copier-coller'); }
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

step('connecte deux onglets par un salon chiffré', async () => {
  const b = await a.context().newPage();
  await b.goto(URL_); await b.waitForSelector('.app');
  await a.evaluate(() => studio.openRoom('tab'));
  const code = await a.evaluate(() => studio.state.room.code);
  await b.evaluate((c) => studio.openRoom('tab', c), code);
  await a.waitForFunction(() => studio.state.peers.some((p) => p.ready), null, { timeout: 20000 });
  await b.close();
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

const lines = await Promise.all(groups.map(async ({ name, define }) => {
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
server.close();
process.exit(lines.flat().some((l) => l.startsWith('ÉCHEC')) ? 1 : 0);
