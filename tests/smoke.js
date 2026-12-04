/* ═══ smoke.js — headless browser integration test ═══
   Runs against the built docs/index.html via Playwright.
   Usage: node tests/smoke.js (requires: npx playwright install chromium) */

import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const ROOT = join(__dirname, '..');
const DOCS = join(ROOT, 'docs');

/* Serve docs/ on a free port and wait until it actually answers.
   python3 -m http.server logs to stderr, so readiness is polled over HTTP
   instead of parsed from the process output. */
let server;
let baseURL;

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function startServer() {
  const port = await freePort();
  baseURL = `http://127.0.0.1:${port}`;

  server = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], {
    cwd: DOCS,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.on('error', (err) => {
    throw err;
  });
  server.stderr.on('data', (d) => {
    if (process.env.SMOKE_DEBUG) process.stderr.write(d);
  });

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseURL}/index.html`);
      if (res.ok) return baseURL;
    } catch {
      /* not listening yet */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`static server did not answer on ${baseURL}`);
}

function stopServer() {
  return new Promise(resolve => {
    if (server) server.kill();
    resolve();
  });
}

test.describe('The Playground — Smoke Test', () => {
  test.beforeAll(async () => {
    await startServer();
    console.log(`🌐 Serving at ${baseURL}`);
  });

  test.afterAll(async () => {
    await stopServer();
  });

  test('loads without console errors', async ({ page }) => {
    const errors = [];
    page.on('console', msg => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    page.on('pageerror', err => errors.push(err.message));

    await page.goto(baseURL, { waitUntil: 'networkidle' });

    // Landing screen should appear
    await expect(page.locator('#landing')).toBeVisible({ timeout: 5000 });
    await expect(page.locator('.landing-title')).toContainText('playground');

    if (errors.length) {
      // Optional local relays (Ollama/LM Studio/NIM relay) refuse connections by
      // design, and the favicon probe is browser noise, not an app error.
      const ignorable = [
        'Content Security Policy',
        'ERR_CONNECTION_REFUSED',
        'Failed to load resource: the server responded with a status of 404',
        'manifest.webmanifest',
      ];
      const realErrors = errors.filter(e => !ignorable.some(i => e.includes(i)));
      expect(realErrors, `unexpected console errors: ${JSON.stringify(realErrors)}`).toHaveLength(0);
    }
  });

  test('enters app on click', async ({ page }) => {
    await page.goto(baseURL, { waitUntil: 'networkidle' });
    await page.click('#landing');

    // App UI should appear
    await expect(page.locator('.app')).toBeVisible({ timeout: 3000 });
    await expect(page.locator('#welcome')).toBeVisible();
    await expect(page.locator('#userInput')).toBeVisible();
    await expect(page.locator('#sendBtn')).toBeVisible();
  });

  test('opens model picker', async ({ page }) => {
    await page.goto(baseURL, { waitUntil: 'networkidle' });
    await page.click('#landing');
    await page.click('.app [data-act="open-model-picker"]');

    await expect(page.locator('#mpOverlay')).toHaveClass(/open/);
    await expect(page.locator('#mpOverlay .mp-modal')).toBeVisible();
    await expect(page.locator('#mpBody')).toContainText('Nemotron');

    // Close picker with the dialog's own button
    await page.click('#mpOverlay .mp-close');
    await expect(page.locator('#mpOverlay')).not.toHaveClass(/open/);
  });

  test('opens settings', async ({ page }) => {
    await page.goto(baseURL, { waitUntil: 'networkidle' });
    await page.click('#landing');
    await page.click('.app [data-act="open-settings"]');

    await expect(page.locator('#stOverlay')).toHaveClass(/open/);
    await expect(page.locator('#stOverlay .st-modal')).toBeVisible();
    await expect(page.locator('#freeKeys')).toBeVisible();
    await expect(page.locator('#paidKeys')).toBeVisible();

    // Close settings with the dialog's own button
    await page.click('#stOverlay .st-close');
    await expect(page.locator('#stOverlay')).not.toHaveClass(/open/);
  });

  test('sidebar toggle works', async ({ page }) => {
    await page.goto(baseURL, { waitUntil: 'networkidle' });
    await page.click('#landing');

    // Expanded by default on desktop
    await expect(page.locator('#sidebar')).toBeVisible();
    await expect(page.locator('#sidebar')).not.toHaveClass(/collapsed/);

    // Collapse
    await page.click('.app [data-act="toggle-sidebar-desktop"]');
    await expect(page.locator('#sidebar')).toHaveClass(/collapsed/);

    // Expand again
    await page.click('.app [data-act="toggle-sidebar-desktop"]');
    await expect(page.locator('#sidebar')).not.toHaveClass(/collapsed/);
  });

  test('typing in input works', async ({ page }) => {
    await page.goto(baseURL, { waitUntil: 'networkidle' });
    await page.click('#landing');

    await page.fill('#userInput', 'hello world');
    await expect(page.locator('#userInput')).toHaveValue('hello world');
  });

  test('PWA manifest loads', async ({ page }) => {
    await page.goto(baseURL, { waitUntil: 'networkidle' });

    const manifestLink = page.locator('link[rel="manifest"]');
    await expect(manifestLink).toHaveAttribute('href', 'manifest.webmanifest');

    const response = await page.request.get(`${baseURL}/manifest.webmanifest`);
    expect(response.ok()).toBeTruthy();
    const manifest = await response.json();
    expect(manifest.name).toBeTruthy();
    expect(manifest.icons).toBeTruthy();
  });

  test('service worker registers', async ({ page }) => {
    await page.goto(baseURL, { waitUntil: 'networkidle' });

    // Wait for SW registration
    await page.waitForFunction(() => navigator.serviceWorker.ready, { timeout: 5000 });
    const reg = await page.evaluate(() => navigator.serviceWorker.ready);
    expect(reg).toBeTruthy();
  });

  test('no CSP violations on load', async ({ page }) => {
    const cspViolations = [];
    page.on('console', msg => {
      if (msg.type() === 'error' && msg.text().includes('Content Security Policy')) {
        cspViolations.push(msg.text());
      }
    });

    await page.goto(baseURL, { waitUntil: 'networkidle' });
    await page.click('#landing');
    await page.waitForTimeout(1000);

    expect(cspViolations).toHaveLength(0);
  });
});
