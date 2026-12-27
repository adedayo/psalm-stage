#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const browserDistDir = path.join(repoRoot, 'dist', 'psalm-stage', 'browser');
const websiteOutDir = path.join(repoRoot, 'website', 'src', 'assets', 'screenshots');
const docsOutDir = path.join(repoRoot, 'docs', 'assets', 'screenshots');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

function ensureFrontendBuilt() {
  if (!fs.existsSync(path.join(browserDistDir, 'index.html'))) {
    console.log('==> Building Angular frontend (dist/psalm-stage/browser)...');
    execFileSync('npm', ['run', 'build'], { cwd: repoRoot, stdio: 'inherit' });
  }
}

function startStaticServer(rootDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const relPath = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
      let filePath = path.join(rootDir, relPath);
      if (!filePath.startsWith(rootDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(rootDir, 'index.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

async function loadPlaywright() {
  const pwEntry = path.join(repoRoot, 'website', 'node_modules', 'playwright', 'index.mjs');
  if (!fs.existsSync(pwEntry)) {
    throw new Error('Playwright is not installed in website/node_modules. Run `cd website && npm install` first.');
  }
  return import(pathToFileURL(pwEntry).href);
}

async function launchBrowser(chromium) {
  try {
    return await chromium.launch({ headless: true });
  } catch (err) {
    const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    if (fs.existsSync(macChrome)) {
      console.log('==> Using system Google Chrome for headless screenshot capture...');
      return chromium.launch({ executablePath: macChrome, headless: true });
    }
    throw err;
  }
}

async function saveShot(page, name) {
  const destWebsite = path.join(websiteOutDir, name);
  const destDocs = path.join(docsOutDir, name);
  await page.waitForTimeout(350);
  await page.screenshot({ path: destWebsite, fullPage: false });
  fs.copyFileSync(destWebsite, destDocs);
  console.log(`==> Captured ${name}`);
}

async function main() {
  ensureFrontendBuilt();
  fs.mkdirSync(websiteOutDir, { recursive: true });
  fs.mkdirSync(docsOutDir, { recursive: true });

  const { chromium } = await loadPlaywright();
  const { server, port } = await startStaticServer(browserDistDir);
  const browser = await launchBrowser(chromium);

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: 'dark',
    });
    const page = await context.newPage();

    // Suppress update check network call variance in screenshots
    await page.route('https://api.github.com/**', (route) => route.abort());

    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle' });
    await page.getByText('PSALM STAGE').first().waitFor({ state: 'visible', timeout: 15000 });

    // 1. Live Stage (Rotary Dials, Independent Mixer, New Setlist drawer button)
    await saveShot(page, 'live-stage.png');

    // 2. MIDI Assign Mode on Live Stage (learn badges + inline unassign)
    await page.getByRole('button', { name: 'MIDI Assign', exact: true }).click();
    await page.getByText('MIDI Assign Mode:').first().waitFor({ state: 'visible', timeout: 5000 });
    await saveShot(page, 'midi-assign-mode.png');
    await page.getByRole('button', { name: /MIDI Assign: ON/i }).click();

    // 2b. Drum Loop Session on Live Stage (Quiet / Groove / Build / Full pads)
    await page.getByTestId('live-toggle-standalone-slot-btn').click();
    const standaloneDrawer = page.getByTestId('live-standalone-slot-drawer');
    await standaloneDrawer.waitFor({ state: 'visible', timeout: 5000 });
    await page.getByTestId('live-standalone-kind-select').selectOption('PercussionGroove');
    await page.getByTestId('live-standalone-style-select').selectOption('Worship68');
    await page.getByTestId('live-confirm-standalone-slot-btn').click();
    await page.getByText('Worship Loop Session').first().click();
    await page.getByTestId('drum-loop-sections-heading').waitFor({ state: 'visible', timeout: 5000 });
    await page.getByRole('button', { name: /PLAY/i }).first().click();
    await page.getByTestId('loop-section-pad-build').click();
    await saveShot(page, 'drum-loop-session.png');

    // Reset preview storage to clean demo song for subsequent screenshots
    await page.evaluate(() => window.localStorage.clear());
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle' });
    await page.getByText('PSALM STAGE').first().waitFor({ state: 'visible', timeout: 15000 });

    // 3. Tonic Pad Studio modal
    const tonicBtn = page.getByTestId('open-tonic-studio-btn');
    await tonicBtn.click();
    const tonicModal = page.getByTestId('tonic-pad-studio-modal');
    await tonicModal.waitFor({ state: 'visible', timeout: 5000 });
    await saveShot(page, 'tonic-pad-studio.png');
    await tonicModal.getByRole('button', { name: 'Done', exact: true }).click();
    await tonicModal.waitFor({ state: 'hidden', timeout: 5000 });

    // 4. Loop Studio (showcase unified 2-pane Loop Studio with AlujoPraise multi-section tabs)
    await page.getByTestId('workspace-tab-loops').click();
    await page.getByTestId('loop-studio-sections-bar').waitFor({ state: 'visible', timeout: 5000 });
    await page.getByTestId('loop-lib-tab-starters').click();
    await page.getByTestId('loop-starter-AlujoPraise').click();
    await page.getByTestId('loop-studio-section-tab-full').click();
    await page.getByTestId('loop-studio-title-input').fill('Sunday Alujo Praise');
    await page.getByTestId('loop-studio-save-btn').click();
    await page.getByTestId('loop-lib-tab-my').click();
    await saveShot(page, 'loop-studio.png');

    // 4b. Power Sound Designer (Stereo Monitor L/R, Width slider, Layer Blender, Save to Kit)
    await page.getByTestId('loop-rack-more-Claps').click();
    await page.getByTestId('inst-sound-layers-panel-Claps').waitFor({ state: 'visible', timeout: 5000 });
    await page.getByTestId('inst-sound-add-layer-btn-Claps').click();
    await page.getByTestId('inst-sound-add-layer-btn-Claps').click();
    await page.getByTestId('inst-sound-layers-panel-Claps').scrollIntoViewIfNeeded();
    await saveShot(page, 'sound-designer.png');

    // 5. Setlist Studio (showcase adding a backing-track-free Loop Song + Loop Library tab)
    await page.getByRole('button', { name: 'Setlist Studio', exact: true }).click();
    await page.getByRole('button', { name: '+ Add to Set', exact: true }).first().click();
    await page.getByTestId('studio-add-loop-song-btn').click();
    await page.getByTestId('studio-standalone-title-input').fill('Way Maker (Loop Song)');
    await page.getByTestId('studio-standalone-key-select').selectOption('Eb');
    await page.getByTestId('studio-standalone-bpm-input').fill('72');
    await page.getByTestId('studio-standalone-loop-select').selectOption('session:sunday-alujo-praise');
    await page.getByTestId('studio-confirm-standalone-btn').click();
    await page.getByTestId('studio-tab-loops').click();
    await saveShot(page, 'setlist-studio.png');

    // 6. Import Workbench (open first library song via Edit if available so Waveform + IEM Section Cues bar are showcased)
    await page.getByTestId('studio-tab-songs').click();
    const editSongBtn = page.getByRole('button', { name: 'Edit', exact: true }).first();
    if (await editSongBtn.isVisible().catch(() => false)) {
      await editSongBtn.click();
      await page.getByTestId('workbench-iem-cues-bar').waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
    } else {
      await page.getByRole('button', { name: 'Import Workbench', exact: true }).click();
    }
    await saveShot(page, 'import-workbench.png');
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
