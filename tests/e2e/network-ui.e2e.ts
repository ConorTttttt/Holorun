/**
 * Browser e2e (Agent 6 / QA): drives the real UI served by `npm run holochain:dev` against real
 * holochain conductors (alice + bob) and then checks Local Demo Mode (S14/S15).
 *
 *   HOLOCHAIN_BIN_DIR=/home/user/.hc-tools/bin npx tsx tests/e2e/network-ui.e2e.ts
 *
 * Env:
 *   TM_PLAYWRIGHT_MODULE  path of the Playwright library (default: global install
 *                         /opt/node-tools/node_modules/playwright; it is NOT a project dependency)
 *   TM_CHROME             browser executable (default /usr/bin/google-chrome; no `playwright install`)
 *   TM_E2E_OUT            directory for the mobile screenshot + dev log (default: OS tmp dir)
 *
 * The script starts `scripts/dev.ts` in its own process group and stops it (SIGINT, then SIGTERM
 * to the group) on exit. It never prints session tokens or raw conductor errors.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Browser, BrowserContext, Page, PlaywrightModule } from './pw-types.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = process.env.TM_E2E_OUT ?? fs.mkdtempSync(path.join(os.tmpdir(), 'tm-e2e-'));
fs.mkdirSync(OUT, { recursive: true });
const PW_MODULE = process.env.TM_PLAYWRIGHT_MODULE ?? '/opt/node-tools/node_modules/playwright';
const CHROME = process.env.TM_CHROME ?? '/usr/bin/google-chrome';

const BACKUP_PASSWORD = 'e2e backup password';
const MODE_KEY = 'trailmesh_backend_mode';
const AGENT_KEY = 'trailmesh_runtime_agent';
const TILE_HOST = 'tiles.openfreemap.org';

const results: Array<{ name: string; ok: boolean; detail: string }> = [];
function record(name: string, ok: boolean, detail = ''): void {
  results.push({ name, ok, detail });
  console.log(`TM_E2E ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}
let failShots = 0;
let currentPage: Page | undefined;
async function step(name: string, fn: () => Promise<string | void>, page?: Page): Promise<boolean> {
  try {
    const detail = await fn();
    record(name, true, detail ?? '');
    return true;
  } catch (e) {
    const msg = e instanceof Error ? e.message.split('\n')[0] : String(e);
    let shot = '';
    const pg = page ?? currentPage;
    if (pg) {
      shot = path.join(OUT, `fail-${++failShots}.png`);
      await pg.screenshot({ path: shot }).catch(() => { shot = ''; });
    }
    record(name, false, `${msg.slice(0, 300)}${shot ? ` (screenshot ${shot})` : ''}`);
    return false;
  }
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      s.close(() => resolve(port));
    });
  });
}

function startDev(port: number): Promise<{ child: ChildProcess; url: string }> {
  const logPath = path.join(OUT, 'dev.log');
  const log = fs.createWriteStream(logPath);
  const child = spawn('npx', ['tsx', 'scripts/dev.ts', '--agents', 'alice,bob', '--port', String(port)], {
    cwd: ROOT,
    env: { ...process.env },
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error(`dev.ts not ready in 300 s (log ${logPath})`)), 300_000);
    const onData = (d: Buffer): void => {
      log.write(d);
      buf += d.toString();
      const m = /dev: UI (http:\/\/127\.0\.0\.1:\d+)\//.exec(buf);
      if (m) {
        clearTimeout(timer);
        resolve({ child, url: m[1] });
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', (d: Buffer) => log.write(d));
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`dev.ts exited early (code ${code}); log ${logPath}`));
    });
  });
}

async function stopDev(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.pid === undefined) return;
  const exited = new Promise<void>((r) => child.once('exit', () => r()));
  try { process.kill(-child.pid, 'SIGINT'); } catch { /* gone */ }
  const t = setTimeout(() => { try { process.kill(-child.pid!, 'SIGTERM'); } catch { /* gone */ } }, 30_000);
  await exited;
  clearTimeout(t);
}

async function newCtx(browser: Browser, mode: 'holochain_network' | 'local_demo', agent: string,
  viewport = { width: 1366, height: 900 }): Promise<BrowserContext> {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await ctx.addInitScript(([mk, mv, ak, av]: string[]) => {
    if (!window.sessionStorage.getItem('__tm_e2e_init')) {
      window.localStorage.setItem(mk, mv);
      window.localStorage.setItem(ak, av);
      window.sessionStorage.setItem('__tm_e2e_init', '1');
    }
  }, [MODE_KEY, mode, AGENT_KEY, agent]);
  return ctx;
}

async function openSettings(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Open Profile and Settings' }).click();
}
async function gotoNav(page: Page, label: string): Promise<void> {
  await page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: label }).click();
}

async function waitConnected(page: Page): Promise<{ agent: string; dna: string }> {
  await openSettings(page);
  const state = page.getByTestId('network-connection-state');
  await state.waitFor({ timeout: 60_000 });
  await page.waitForFunction(
    () => document.querySelector('[data-testid="network-connection-state"]')?.textContent?.trim() === 'connected',
    undefined, { timeout: 90_000 });
  const agent = (await page.getByTestId('network-agent-pubkey').textContent())?.trim() ?? '';
  const dna = (await page.getByTestId('network-dna-hash').textContent())?.trim() ?? '';
  return { agent, dna };
}

/** First connection of an identity: the setup guide covers the app until it is finished. */
async function finishSetupGuide(page: Page, zone?: { lat: string; lng: string }): Promise<void> {
  const guide = page.getByTestId('setup-guide');
  await guide.waitFor({ timeout: 90_000 });
  const next = page.getByTestId('setup-guide-next');
  await next.click();
  if (zone) {
    await guide.getByRole('button', { name: 'Add Privacy Zone' }).click();
    const save = guide.getByRole('button', { name: 'Save Privacy Zone' });
    await save.click();
    await page.getByRole('status').filter({ hasText: 'Set the zone to your own location first' }).waitFor({ timeout: 5_000 });
    await guide.locator('#pz-lat').fill(zone.lat);
    await guide.locator('#pz-lng').fill(zone.lng);
    await save.click();
    await guide.getByRole('button', { name: 'Next' }).waitFor({ timeout: 15_000 });
  }
  await next.click();
  const warned = await page.getByTestId('setup-guide-no-zone-warning').count();
  if (warned !== (zone ? 0 : 1)) throw new Error(`no-zone warning count ${warned} with zone=${Boolean(zone)}`);
  await next.click();
  await guide.waitFor({ state: 'detached', timeout: 5_000 });
}

async function cardFor(page: Page, title: string, scope: 'community' | 'mine' | 'following', secs: number) {
  const deadline = Date.now() + secs * 1000;
  for (;;) {
    await gotoNav(page, 'Home');
    await page.getByTestId(`feed-scope-${scope}`).click();
    const card = page.getByTestId('feed-card').filter({ hasText: title });
    try {
      await card.first().waitFor({ timeout: 5_000 });
      return card.first();
    } catch {
      if (Date.now() > deadline) throw new Error(`feed card "${title}" not visible in ${scope} feed after ${secs} s`);
      await page.reload();
    }
  }
}

/** A ten-minute run earlier today at a steady heart rate, as a watch would export it. */
function heartRateRunTcx(bpm: number): string {
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  // Clamped to today, because the training calendar opens on today.
  const start = Math.max(midnight.getTime(), Date.now() - 15 * 60_000);
  const iso = (sec: number): string => new Date(start + sec * 1000).toISOString();
  const points = Array.from({ length: 121 }, (_, i) =>
    `<Trackpoint><Time>${iso(i * 5)}</Time><Position><LatitudeDegrees>${(-30.5 + i * 0.000135).toFixed(6)}</LatitudeDegrees>` +
    `<LongitudeDegrees>-15.25</LongitudeDegrees></Position><DistanceMeters>${i * 15}</DistanceMeters>` +
    `<HeartRateBpm><Value>${bpm}</Value></HeartRateBpm></Trackpoint>`).join('');
  return '<?xml version="1.0" encoding="UTF-8"?>' +
    '<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities>' +
    `<Activity Sport="Running"><Id>${iso(0)}</Id><Lap StartTime="${iso(0)}"><TotalTimeSeconds>600</TotalTimeSeconds>` +
    `<DistanceMeters>1800</DistanceMeters><Track>${points}</Track></Lap></Activity></Activities></TrainingCenterDatabase>`;
}

/** Row of another athlete on the Explore page, reloading until their profile has arrived. */
async function athleteRow(page: Page, name: string, secs = 120) {
  const deadline = Date.now() + secs * 1000;
  for (;;) {
    await gotoNav(page, 'Explore');
    const row = page.getByTestId('explore-profile').filter({ hasText: name });
    try {
      await row.first().waitFor({ timeout: 5_000 });
      return row.first();
    } catch {
      if (Date.now() > deadline) throw new Error(`athlete "${name}" not listed in Explore after ${secs} s`);
      await page.reload();
    }
  }
}

/** The community feed has loaded and holds no activity at all (not merely "not loaded yet"). */
async function expectEmptyCommunityFeed(page: Page): Promise<void> {
  await gotoNav(page, 'Home');
  await page.getByTestId('feed-scope-community').click();
  await page.getByRole('heading', { name: 'No matching activities found' }).waitFor({ timeout: 30_000 });
  const cards = await page.getByTestId('feed-card').count();
  if (cards !== 0) throw new Error(`${cards} cards still in the community feed`);
}

async function undoHidden(page: Page, name: string, action: 'Unmute' | 'Unblock'): Promise<void> {
  await openSettings(page);
  const row = page.getByTestId('hidden-athlete').filter({ hasText: name });
  await row.getByRole('button', { name: `${action} ${name}` }).click({ timeout: 30_000 });
  await row.waitFor({ state: 'detached', timeout: 15_000 });
}

async function main(): Promise<number> {
  const require = createRequire(import.meta.url);
  const { chromium } = require(PW_MODULE) as PlaywrightModule;
  const external = process.env.TM_E2E_UI_URL;
  let child: ChildProcess | null = null;
  let url: string;
  if (external) {
    url = external.replace(/\/$/, '');
    console.log(`TM_E2E using external UI ${url} (Network Mode part skipped); artefacts in ${OUT}`);
  } else {
    const port = await freePort();
    console.log(`TM_E2E starting dev network (alice,bob) UI port ${port}; artefacts in ${OUT}`);
    const t0 = Date.now();
    const started = await startDev(port);
    child = started.child; url = started.url;
    console.log(`TM_E2E dev ready in ${((Date.now() - t0) / 1000).toFixed(1)} s at ${url}`);
  }
  let browser: Browser | null = null;
  const consoleErrors: string[] = [];
  try {
    browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
    const marker = `E2E public ${Date.now().toString(36)}`;
    const comment = `e2e comment ${Date.now().toString(36)}`;

    if (child) { // ---- Network Mode: alice (skipped with TM_E2E_UI_URL) ----
    const aliceCtx = await newCtx(browser, 'holochain_network', 'alice');
    const alice = await aliceCtx.newPage();
    alice.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`alice: ${m.text().slice(0, 160)}`); });
    await alice.goto(url);
    currentPage = alice;
    await step('alice cannot reach the app before the setup guide; finishes it with a privacy zone', async () => {
      await alice.getByTestId('setup-guide').waitFor({ timeout: 90_000 });
      // Playwright still matches inert elements by role, so check that a real click cannot land.
      const reached = await alice.getByRole('button', { name: /Log Activity/ }).first().click({ timeout: 2_000 })
        .then(() => true, () => false);
      if (reached) throw new Error('Log Activity is reachable while the setup guide is required');
      await finishSetupGuide(alice, { lat: '51.5007', lng: '-0.1246' });
      await alice.getByTestId('profile-form').waitFor({ timeout: 15_000 });
      await alice.reload();
      await alice.getByTestId('network-profile-missing').waitFor({ timeout: 90_000 });
      if ((await alice.getByTestId('setup-guide').count()) !== 0) throw new Error('setup guide shown again after reload');
    });
    let aliceKey = '';
    let dna = '';
    const connected = await step('alice connects in Network Mode; status panel shows real agent key + DNA hash', async () => {
      const r = await waitConnected(alice);
      aliceKey = r.agent; dna = r.dna;
      if (!/^uhCAk[A-Za-z0-9_-]{48}$/.test(aliceKey)) throw new Error(`agent key not a real AgentPubKey: ${aliceKey}`);
      if (!/^uhC0k[A-Za-z0-9_-]{48}$/.test(dna)) throw new Error(`dna hash not a DnaHash: ${dna}`);
      return `agent ${aliceKey.slice(0, 12)}… dna ${dna.slice(0, 12)}…`;
    });
    if (!connected) throw new Error('alice could not connect; aborting network part');

    await step('alice creates profile', async () => {
      await alice.getByTestId('profile-form').locator('#profile-name').fill('Alice E2E');
      await alice.getByTestId('profile-form').locator('button[type="submit"]').click();
      await alice.waitForFunction(() => !document.querySelector('[data-testid="profile-form"] [role="alert"]'), undefined, { timeout: 30_000 });
      await alice.waitForTimeout(1_000);
      const err = await alice.getByTestId('profile-form').getByRole('alert').count();
      if (err > 0) throw new Error('profile form shows an error');
    });

    await step('alice creates PUBLIC activity via publish-confirmation dialog', async () => {
      await alice.getByRole('button', { name: /Log Activity/ }).first().click();
      await alice.locator('#activity-title').fill(marker);
      await alice.locator('#activity-distance').fill('7.5');
      await alice.locator('#duration-minutes').fill('41');
      await alice.getByTestId('visibility-option-public').click();
      await alice.getByRole('button', { name: 'Save Activity' }).click();
      const dialog = alice.getByTestId('publish-confirm-dialog');
      await dialog.waitFor({ timeout: 30_000 });
      const confirm = alice.getByTestId('publish-confirm-button');
      await alice.waitForFunction(
        () => !(document.querySelector('[data-testid="publish-confirm-button"]') as HTMLButtonElement | null)?.disabled,
        undefined, { timeout: 30_000 });
      await confirm.click();
      await dialog.waitFor({ state: 'detached', timeout: 60_000 });
    });

    await step('alice sees own activity in feed', async () => {
      await cardFor(alice, marker, 'mine', 60);
    });

    // ---- Network Mode: bob (second browser context) ----
    const bobCtx = await newCtx(browser, 'holochain_network', 'bob');
    const bob = await bobCtx.newPage();
    bob.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`bob: ${m.text().slice(0, 160)}`); });
    await bob.goto(url);
    currentPage = bob;
    await step('bob finishes the setup guide without a zone and is warned', async () => {
      await finishSetupGuide(bob);
    });
    await step('bob connects with a different real agent key, same DNA', async () => {
      const r = await waitConnected(bob);
      if (!/^uhCAk/.test(r.agent) || r.agent === aliceKey) throw new Error('bob agent key missing or equal to alice');
      if (r.dna !== dna) throw new Error('bob DNA hash differs');
      return `bob ${r.agent.slice(0, 12)}…`;
    });
    await step('bob creates profile', async () => {
      await bob.getByTestId('profile-form').locator('#profile-name').fill('Bob E2E');
      await bob.getByTestId('profile-form').locator('button[type="submit"]').click();
      await bob.waitForTimeout(1_500);
      if ((await bob.getByTestId('profile-form').getByRole('alert').count()) > 0) throw new Error('profile form error');
    });

    let bobCardOk = false;
    bobCardOk = await step('bob sees alice\'s public activity in community feed (via bob\'s conductor)', async () => {
      await cardFor(bob, marker, 'community', 120);
    });
    if (bobCardOk) {
      await step('bob gives kudos', async () => {
        const card = await cardFor(bob, marker, 'community', 10);
        const k = card.getByTestId('kudos-button');
        await k.click();
        await bob.waitForFunction((t) => {
          const cards = [...document.querySelectorAll('[data-testid="feed-card"]')].filter((c) => c.textContent?.includes(t));
          return cards.some((c) => c.querySelector('[data-testid="kudos-button"]')?.getAttribute('aria-pressed') === 'true');
        }, marker, { timeout: 60_000 });
      });
      await step('bob comments', async () => {
        const card = await cardFor(bob, marker, 'community', 10);
        const toggle = card.getByTestId('comments-toggle');
        const state = `toggle disabled=${await toggle.isDisabled()} expanded=${await toggle.getAttribute('aria-expanded')}`;
        const sub = async (what: string, p: Promise<unknown>): Promise<void> => {
          try { await p; } catch (e) { throw new Error(`${what} failed (${state}): ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`); }
        };
        // The feed reloads after a scope switch/kudos and remounts cards (collapsing comments),
        // so open + fill + post is retried a bounded number of times.
        let posted = false;
        for (let attempt = 1; attempt <= 5 && !posted; attempt++) {
          await bob.waitForTimeout(2_000);
          if ((await toggle.getAttribute('aria-expanded')) !== 'true') await sub('open comments', toggle.click({ timeout: 15_000 }));
          try {
            const form = card.getByTestId('comment-form');
            await form.waitFor({ timeout: 5_000 });
            await form.locator('input').fill(comment, { timeout: 5_000 });
            await form.getByRole('button', { name: 'Post comment' }).click({ timeout: 5_000 });
            posted = true;
          } catch {
            /* card remounted; retry */
          }
        }
        if (!posted) throw new Error(`could not post comment after 5 attempts (${state})`);
        // Feed-card comments carry no testid (only the detail page has `comment-item`): assert the
        // toggle's count label, which survives the card remount.
        await sub('comment count (1) on bob', bob.waitForFunction((t) => [...document.querySelectorAll('[data-testid="feed-card"]')]
          .filter((c) => c.textContent?.includes(t))
          .some((c) => /\(1\)$/.test(c.querySelector('[data-testid="comments-toggle"]')?.getAttribute('aria-label') ?? '')),
        marker, { timeout: 60_000 }));
      });
      currentPage = alice;
      await step('alice eventually sees bob\'s kudos (1) and comment', async () => {
        const deadline = Date.now() + 120_000;
        for (;;) {
          const card = await cardFor(alice, marker, 'mine', 10);
          const label = (await card.getByTestId('kudos-button').getAttribute('aria-label')) ?? '';
          await alice.waitForTimeout(2_000);
          const tg = card.getByTestId('comments-toggle');
          if ((await tg.getAttribute('aria-expanded')) !== 'true') await tg.click({ timeout: 5_000 }).catch(() => undefined);
          await card.locator('li').filter({ hasText: comment }).first().waitFor({ timeout: 8_000 }).catch(() => undefined);
          const c = await card.locator('li').filter({ hasText: comment }).count();
          if (/\(1\)/.test(label) && c === 1) return `kudos label "${label}", comment visible`;
          if (Date.now() > deadline) throw new Error(`kudos label "${label}", comments matching=${c}`);
          await alice.waitForTimeout(3_000);
          await alice.reload();
        }
      });
    }
    // ---- Training, mute and block with real conductors ----
    const trainingTitle = `E2E training ${Date.now().toString(36)}`;
    currentPage = alice;
    await step('alice imports a heart-rate run; training shows its calendar day, load and zones after a reload', async () => {
      const file = path.join(OUT, 'heart-rate-run.tcx');
      fs.writeFileSync(file, heartRateRunTcx(170));
      await alice.getByRole('button', { name: /Import Activity/ }).first().click();
      await alice.getByTestId('import-file-input').setInputFiles(file);
      await alice.locator('#import-title').fill(trainingTitle, { timeout: 30_000 });
      await alice.getByRole('button', { name: 'Save Imported Activity' }).click();
      await alice.locator('#import-title').waitFor({ state: 'detached', timeout: 60_000 });

      await gotoNav(alice, 'Training');
      await alice.locator('#training-maxHeartRateBpm').fill('200', { timeout: 60_000 });
      await alice.locator('form').filter({ hasText: 'Maximum heart rate' }).getByRole('button', { name: 'Save' }).click();
      const calendarRow = alice.locator('[aria-labelledby="training-calendar-heading"] li').filter({ hasText: trainingTitle });
      const loadPoints = async (): Promise<number> => {
        await calendarRow.filter({ hasText: /Load\s*\d+/ }).waitFor({ timeout: 60_000 });
        return Number(/Load\s*(\d+)/.exec((await calendarRow.textContent()) ?? '')?.[1]);
      };
      const before = await loadPoints();
      // Ten minutes at about threshold: 100 points is an hour at threshold, so roughly 17.
      if (before < 10 || before > 25) throw new Error(`implausible training load ${before}`);

      // A reload reads the activity from the conductor and the track and settings from the vault.
      await alice.reload();
      await waitConnected(alice);
      await gotoNav(alice, 'Training');
      const after = await loadPoints();
      if (after !== before) throw new Error(`load changed from ${before} to ${after} after a reload`);
      // 170 of 200 bpm is 85%, which is the threshold zone (80-90%).
      const zone = (await alice.locator('tr').filter({ hasText: 'Z4 Threshold' }).first().textContent()) ?? '';
      if (!zone.includes('100%')) throw new Error(`threshold zone row is "${zone}"`);
      return `load ${after}, all time in Z4`;
    });

    currentPage = bob;
    await step('bob does not see alice\'s private training run', async () => {
      await bob.reload();
      await cardFor(bob, marker, 'community', 60); // The feed has loaded once her public activity shows.
      if ((await bob.getByTestId('feed-card').filter({ hasText: trainingTitle }).count()) !== 0) {
        throw new Error('private training run is in bob\'s feed');
      }
    });

    await step('bob mutes alice: her activity leaves his feed, also after a reload, and returns when unmuted', async () => {
      const card = await cardFor(bob, marker, 'community', 60);
      await card.getByTestId('athlete-actions').first().click();
      await card.getByTestId('athlete-mute').click();
      await expectEmptyCommunityFeed(bob);
      await bob.reload();
      await waitConnected(bob);
      await expectEmptyCommunityFeed(bob);
      const row = await athleteRow(bob, 'Alice E2E', 30);
      await row.filter({ hasText: 'Muted' }).waitFor({ timeout: 15_000 });
      await undoHidden(bob, 'Alice E2E', 'Unmute');
      await cardFor(bob, marker, 'community', 60);
    });

    currentPage = alice;
    const followsBob = async (): Promise<string | null> => {
      const button = (await athleteRow(alice, 'Bob E2E')).getByTestId('follow-button');
      await alice.waitForTimeout(2_000); // The follow state arrives after the row.
      return button.getAttribute('aria-pressed');
    };
    await step('alice follows bob, then blocks him: his comment, kudos and profile disappear for her', async () => {
      await (await athleteRow(alice, 'Bob E2E')).getByTestId('follow-button').click();
      await alice.locator('[data-testid="follow-button"][aria-pressed="true"]').waitFor({ timeout: 60_000 });
      await alice.reload();
      await waitConnected(alice);
      if ((await followsBob()) !== 'true') throw new Error('follow was not saved');

      const row = await athleteRow(alice, 'Bob E2E');
      await row.getByTestId('athlete-actions').click();
      await row.getByTestId('athlete-block').click();
      await alice.getByTestId('block-limits').waitFor({ timeout: 5_000 });
      await alice.getByTestId('block-athlete-confirm').click();
      await alice.getByTestId('block-athlete-dialog').waitFor({ state: 'detached', timeout: 60_000 });
      // The dialog closes before the unfollow is written; this message follows it.
      await alice.locator('text=/^Blocked Bob E2E\\. You can undo/').waitFor({ timeout: 30_000 });

      await alice.reload();
      await waitConnected(alice);
      const card = await cardFor(alice, marker, 'mine', 60);
      const kudos = (await card.getByTestId('kudos-button').getAttribute('aria-label')) ?? '';
      if (!kudos.endsWith('(0)')) throw new Error(`blocked kudos still counted: "${kudos}"`);
      await card.getByTestId('comments-toggle').click();
      await card.locator('p').filter({ hasText: 'Comments from athletes you blocked are hidden.' }).waitFor({ timeout: 30_000 });
      if ((await card.locator('li').filter({ hasText: comment }).count()) !== 0) throw new Error('blocked comment still shown');
      await gotoNav(alice, 'Explore');
      await alice.getByTestId('explore-athletes').filter({ hasText: 'No other athlete profiles' }).waitFor({ timeout: 30_000 });
    });

    currentPage = bob;
    await step('the block stays on alice\'s device: bob still sees her activity, his kudos and his comment', async () => {
      await bob.reload();
      const card = await cardFor(bob, marker, 'community', 60);
      const kudos = (await card.getByTestId('kudos-button').getAttribute('aria-label')) ?? '';
      if (!kudos.endsWith('(1)')) throw new Error(`bob sees "${kudos}"`);
      await card.getByTestId('comments-toggle').click();
      await card.locator('li').filter({ hasText: comment }).waitFor({ timeout: 30_000 });
    });

    currentPage = alice;
    await step('alice unblocks bob: his kudos and profile return, and the block had ended her follow', async () => {
      await undoHidden(alice, 'Bob E2E', 'Unblock');
      await alice.reload();
      await waitConnected(alice);
      const card = await cardFor(alice, marker, 'mine', 60);
      const kudos = (await card.getByTestId('kudos-button').getAttribute('aria-label')) ?? '';
      if (!kudos.endsWith('(1)')) throw new Error(`kudos did not return: "${kudos}"`);
      if ((await followsBob()) !== 'false') throw new Error('alice still follows bob after blocking him');
    });

    const backupFile = path.join(OUT, 'alice-backup.json');
    await step('alice exports a backup; bob (a different identity) restores it as private', async () => {
      await gotoNav(alice, 'Data Vault');
      const save = async (button: string, file: string): Promise<void> => {
        await alice.getByRole('button', { name: 'Save Backup' }).first().click();
        await alice.locator('#backup-password').fill(BACKUP_PASSWORD);
        await alice.locator('#backup-password-confirm').fill(BACKUP_PASSWORD);
        const [download] = await Promise.all([
          alice.waitForEvent('download', { timeout: 30_000 }),
          alice.getByRole('button', { name: button }).click(),
        ]);
        await download.saveAs(file);
      };
      const protectedFile = path.join(OUT, 'alice-backup.tmbackup');
      await save('Save with password', protectedFile);
      if (fs.readFileSync(protectedFile, 'latin1').includes('Alice E2E')) throw new Error('protected backup is readable');
      await save('Save without password', backupFile);
      const backup = JSON.parse(fs.readFileSync(backupFile, 'utf8'));
      if (backup.profile?.entry?.displayName !== 'Alice E2E') throw new Error('profile missing from the export');
      // Only the public activity: the vault counts checked below are for one restored activity.
      backup.activities = backup.activities.filter((a: { record: { entry: { title: string } } }) => a.record.entry.title === marker);
      // The activity was logged by hand, so give the backup a raw track and a zone to restore.
      const t0 = Date.now();
      backup.activities[0].telemetry = {
        status: 'included',
        data: {
          rawGpsTrack: Array.from({ length: 200 }, (_, i) => ({ lat: 47.3 + i * 1e-4, lng: 8.5, time: t0 + i * 1000, hr: 140 })),
          privacyZoneApplied: false,
        },
      };
      backup.privacyZones = [{
        id: 'pz_e2e', label: 'Home', trueLat: 47.3, trueLng: 8.5, maskedCenterLat: 47.301, maskedCenterLng: 8.5,
        radiusMetres: 300, enabled: true, createdAt: t0,
      }];
      fs.writeFileSync(backupFile, JSON.stringify(backup));

      currentPage = bob;
      // The protected file opens in another browser, with the right password only.
      await gotoNav(bob, 'Data Vault');
      await bob.getByRole('button', { name: 'Restore from Backup' }).click();
      await bob.getByTestId('restore-file-input').setInputFiles(protectedFile);
      await bob.locator('#restore-password').fill('not the password');
      await bob.getByRole('button', { name: 'Open backup' }).click();
      await bob.getByTestId('restore-error').waitFor({ timeout: 30_000 });
      await bob.locator('#restore-password').fill(BACKUP_PASSWORD);
      await bob.getByRole('button', { name: 'Open backup' }).click();
      await bob.getByTestId('restore-preview').waitFor({ timeout: 30_000 });
      await bob.getByTestId('restore-dialog').getByRole('button', { name: 'Cancel' }).click();

      const added = async (): Promise<string> => {
        await gotoNav(bob, 'Data Vault');
        await bob.getByRole('button', { name: 'Restore from Backup' }).click();
        await bob.getByTestId('restore-file-input').setInputFiles(backupFile);
        await bob.getByTestId('restore-preview').waitFor({ timeout: 30_000 });
        return (await bob.getByTestId('restore-new-activities').textContent())?.trim() ?? '';
      };
      if ((await added()) !== '1') throw new Error('preview should offer 1 activity');
      await bob.screenshot({ path: path.join(OUT, 'restore-preview.png') });
      await bob.getByTestId('restore-confirm-button').click();
      await bob.getByTestId('restore-finished').waitFor({ timeout: 60_000 });
      await bob.getByRole('button', { name: 'Done' }).click();
      // A reload reads everything back from the real conductor and the on-disk vault.
      await bob.reload();
      await waitConnected(bob);
      await gotoNav(bob, 'Data Vault');
      await bob.waitForFunction(
        () => document.querySelector('[data-testid="vault-private-only"]')?.textContent?.trim() === '1' &&
          document.querySelector('[data-testid="vault-raw-tracks"]')?.textContent?.trim() === '1' &&
          document.querySelector('[data-testid="vault-public-activities"]')?.textContent?.trim() === '0',
        undefined, { timeout: 60_000 });
      if ((await added()) !== '0') throw new Error('a second restore should add nothing');
      await bob.getByRole('button', { name: 'Cancel' }).click(); // Later steps use this page.
    });
    const sealedTitle = `E2E followers ${Date.now().toString(36)}`;
    const waitFor = async (page: Page, what: string, check: () => Promise<boolean>, secs = 120): Promise<void> => {
      const deadline = Date.now() + secs * 1000;
      while (!(await check())) {
        if (Date.now() > deadline) throw new Error(`${what}: not seen after ${secs} s`);
        await page.waitForTimeout(3_000);
        await page.reload();
        await page.waitForTimeout(2_000);
      }
    };
    const shot = (page: Page, name: string) => page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
    await step('alice makes her profile private', async () => {
      await openSettings(alice);
      const bio = alice.getByTestId('profile-form').locator('#profile-bio');
      await bio.fill('E2E secret bio');
      await alice.getByTestId('profile-form').locator('button[type="submit"]').click();
      await alice.waitForTimeout(1_500);
      const sw = alice.getByTestId('private-profile-switch');
      await sw.click();
      await shot(alice, 'private-confirm');
      await alice.getByTestId('private-profile-confirm-button').click();
      await alice.waitForFunction(
        () => document.querySelector('[data-testid="private-profile-switch"]')?.getAttribute('aria-checked') === 'true',
        undefined, { timeout: 60_000 });
      await alice.waitForTimeout(1_000);
      if ((await bio.inputValue()) !== 'E2E secret bio') throw new Error('alice lost her own full profile');
    }, alice);
    await step('alice shares an activity with followers after seeing what is sent', async () => {
      await alice.getByRole('button', { name: /Log Activity/ }).first().click();
      await alice.locator('#activity-title').fill(sealedTitle);
      await alice.locator('#activity-distance').fill('5');
      await alice.locator('#duration-minutes').fill('30');
      await alice.getByTestId('visibility-option-followers').click();
      await alice.getByRole('button', { name: 'Save Activity' }).click();
      const dialog = alice.getByTestId('share-confirm-dialog');
      await dialog.waitFor({ timeout: 30_000 });
      await alice.getByTestId('publish-preview').waitFor({ timeout: 30_000 });
      await shot(alice, 'share-confirm');
      await alice.getByTestId('share-confirm-button').click();
      await dialog.waitFor({ state: 'detached', timeout: 60_000 });
      const text = await (await cardFor(alice, sealedTitle, 'mine', 60)).textContent();
      if (!text?.includes('Followers')) throw new Error('not labelled as shared with followers');
    }, alice);
    const aliceRow = () => bob.getByTestId('explore-profile').filter({ hasText: 'Alice E2E' });
    await step('bob sees only alice\'s name and sends a request', async () => {
      await waitFor(bob, 'name-only profile', async () => {
        await gotoNav(bob, 'Explore');
        await bob.waitForTimeout(2_000);
        if ((await aliceRow().count()) !== 1) return false;
        return !(await aliceRow().textContent())?.includes('E2E secret bio');
      });
      const button = aliceRow().getByTestId('follow-button');
      await button.click();
      // "Following" here would mean that a public follow was sent to a private athlete.
      await aliceRow().getByText('Requested').waitFor({ timeout: 60_000 }).catch(async () => {
        throw new Error(`the button shows "${await button.textContent()}" instead of "Requested"`);
      });
      await shot(bob, 'requested');
    }, bob);
    await step('alice approves bob', async () => {
      await waitFor(alice, 'bob\'s request', async () => {
        await openSettings(alice);
        await alice.waitForTimeout(2_000);
        return (await alice.getByTestId('follow-request').filter({ hasText: 'Bob E2E' }).count()) === 1;
      });
      await shot(alice, 'follow-request');
      await alice.getByTestId('follow-request').getByRole('button', { name: 'Approve' }).click();
      await alice.getByTestId('approved-follower').filter({ hasText: 'Bob E2E' }).waitFor({ timeout: 60_000 });
    }, alice);
    await step('bob reads the followers-only activity and alice\'s full profile', async () => {
      const card = await cardFor(bob, sealedTitle, 'following', 150);
      if (await card.getByTestId('kudos-button').isEnabled()) throw new Error('kudos offered on a private activity');
      await waitFor(bob, 'full profile', async () => {
        await gotoNav(bob, 'Explore');
        await bob.waitForTimeout(2_000);
        return (await aliceRow().textContent())?.includes('E2E secret bio') ?? false;
      });
      await shot(bob, 'following');
    }, bob);
    await step('alice removes bob from her followers', async () => {
      await openSettings(alice);
      await alice.getByTestId('approved-follower').getByRole('button', { name: 'Remove' }).click();
      await shot(alice, 'remove-follower');
      await alice.getByTestId('remove-follower-confirm').click();
      await alice.getByText('Approved followers (0)').waitFor({ timeout: 60_000 });
    }, alice);
    await step('bob asks again, alice approves him and then blocks him: he is no longer a follower', async () => {
      await gotoNav(bob, 'Explore');
      const button = aliceRow().getByTestId('follow-button');
      await button.click();
      await bob.waitForFunction(
        () => ![...document.querySelectorAll('[data-testid="explore-profile"]')].some((row) =>
          row.textContent?.includes('Alice E2E') && /Requested|Following/.test(row.textContent)),
        undefined, { timeout: 60_000 });
      await button.click();
      // Bob still holds the older key, so his own app shows "Following" and not "Requested".
      await aliceRow().getByText('Following').waitFor({ timeout: 60_000 });
      currentPage = alice;
      await waitFor(alice, 'bob\'s second request', async () => {
        await openSettings(alice);
        await alice.waitForTimeout(2_000);
        return (await alice.getByTestId('follow-request').filter({ hasText: 'Bob E2E' }).count()) === 1;
      });
      await alice.getByTestId('follow-request').getByRole('button', { name: 'Approve' }).click();
      await alice.getByTestId('approved-follower').filter({ hasText: 'Bob E2E' }).waitFor({ timeout: 60_000 });
      await gotoNav(alice, 'Explore');
      const row = alice.getByTestId('explore-profile').filter({ hasText: 'Bob E2E' });
      await row.getByTestId('athlete-actions').click();
      await alice.getByTestId('athlete-block').click();
      await shot(alice, 'block-dialog');
      await alice.getByTestId('block-athlete-confirm').click();
      await alice.getByTestId('block-athlete-dialog').waitFor({ state: 'detached', timeout: 60_000 });
      await openSettings(alice);
      await alice.getByText('Approved followers (0)').waitFor({ timeout: 60_000 });
      await alice.getByTestId('hidden-athlete').filter({ hasText: 'Bob E2E' }).waitFor({ timeout: 30_000 });
    }, bob);
    await aliceCtx.close();
    await bobCtx.close();

    } // end network part
    // ---- Local Demo Mode (S14/S15) ----
    const demoCtx = await newCtx(browser, 'local_demo', 'alice');
    const demo = await demoCtx.newPage();
    demo.on('pageerror', (e) => consoleErrors.push(`demo pageerror: ${e.message.slice(0, 160)}`));
    const tileRequests: string[] = [];
    let mapWorkerFailed = false;
    demo.on('console', (m) => { if (m.text().includes('Worker failed to load')) mapWorkerFailed = true; });
    demo.on('request', (r) => { if (new URL(r.url()).hostname === TILE_HOST) tileRequests.push(r.url()); });
    await demo.goto(url);
    currentPage = demo;
    await step('S14 Local Demo: demo feed renders seeded cards', async () => {
      await gotoNav(demo, 'Home');
      await demo.getByTestId('feed-scope-community').click().catch(() => undefined);
      await demo.getByTestId('feed-card').first().waitFor({ timeout: 30_000 });
      return `${await demo.getByTestId('feed-card').count()} cards`;
    });
    await step('S14 Local Demo: no network-mode status (local backend)', async () => {
      await openSettings(demo);
      const n = await demo.getByTestId('network-connection-state').count();
      if (n !== 0) throw new Error('network status panel rendered in Local Demo Mode');
    });
    await step('M1 online maps: map server contacted only after opt-in, and not after opt-out', async () => {
      const openZonePicker = async (): Promise<void> => {
        await openSettings(demo);
        await demo.getByRole('button', { name: 'Add Privacy Zone' }).click();
        await demo.locator('[aria-label="Interactive Privacy Zone centre picker map"] canvas').waitFor({ timeout: 15_000 });
        await demo.waitForTimeout(3_000);
      };
      const openRoute = async (): Promise<void> => {
        await gotoNav(demo, 'Home');
        await demo.getByTestId('feed-card').first().getByRole('heading').first().click();
        await demo.getByTestId('activity-maplibre-map').first().locator('canvas').waitFor({ timeout: 15_000 });
        await demo.waitForTimeout(3_000);
      };
      await openZonePicker();
      await openRoute();
      await demo.getByRole('button', { name: 'Show online map' }).click();
      if (tileRequests.length) throw new Error(`${tileRequests.length} map requests before opt-in`);
      if (mapWorkerFailed) throw new Error('MapLibre worker did not load, so routes are not drawn');
      await demo.getByRole('button', { name: 'Turn on online maps' }).click();
      await demo.waitForTimeout(3_000);
      const afterOptIn = tileRequests.length;
      if (afterOptIn === 0) throw new Error('no map requests after opt-in');
      await openSettings(demo);
      await demo.getByTestId('settings-online-maps-toggle').click();
      tileRequests.length = 0;
      await demo.reload();
      await openZonePicker();
      await openRoute();
      if (tileRequests.length) throw new Error(`${tileRequests.length} map requests after opt-out`);
      return `0 before, ${afterOptIn} after opt-in, 0 after opt-out`;
    });
    await step('S15 Local Demo: training page renders', async () => {
      await gotoNav(demo, 'Training');
      await demo.getByRole('heading').first().waitFor({ timeout: 15_000 });
      return (await demo.getByRole('heading').first().textContent())?.trim() ?? '';
    });
    await step('S15 Local Demo: vault page renders', async () => {
      await gotoNav(demo, 'Data Vault');
      await demo.getByTestId('vault-total-activities').waitFor({ timeout: 15_000 });
      return `total activities: ${(await demo.getByTestId('vault-total-activities').textContent())?.trim()}`;
    });
    await step('Local Demo: no setup guide', async () => {
      if ((await demo.getByTestId('setup-guide').count()) !== 0) throw new Error('setup guide shown in Local Demo Mode');
    });
    await step('S15 Local Demo: import modal opens', async () => {
      await demo.getByRole('button', { name: /Import Activity/ }).first().click();
      await demo.locator('[aria-labelledby="import-modal-title"]').waitFor({ timeout: 15_000 });
      await demo.getByTestId('import-file-input').waitFor({ state: 'attached', timeout: 5_000 });
    });
    await demoCtx.close();
    currentPage = undefined;

    await step('responsive: mobile viewport screenshot (Local Demo home)', async () => {
      const m = await newCtx(browser!, 'local_demo', 'alice', { width: 390, height: 844 });
      const p = await m.newPage();
      await p.goto(url);
      await p.getByRole('navigation', { name: 'Mobile navigation' }).waitFor({ timeout: 15_000 });
      await p.getByTestId('feed-card').first().waitFor({ timeout: 30_000 });
      const shot = path.join(OUT, 'mobile-home.png');
      await p.screenshot({ path: shot });
      const overflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      await m.close();
      if (overflow > 1) throw new Error(`horizontal overflow ${overflow}px`);
      return shot;
    });
  } catch (e) {
    record('e2e harness', false, e instanceof Error ? e.message.split('\n')[0] : String(e));
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    if (child) await stopDev(child);
    console.log('TM_E2E dev network stopped');
  }
  if (consoleErrors.length) {
    console.log(`TM_E2E browser console errors (${consoleErrors.length}, first 8):`);
    for (const c of consoleErrors.slice(0, 8)) console.log(`  ${c}`);
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`TM_E2E SUMMARY ${results.length - failed} passed, ${failed} failed`);
  return failed === 0 ? 0 : 1;
}

main().then((code) => process.exit(code), (e: unknown) => {
  console.error('TM_E2E fatal', e instanceof Error ? e.message : String(e));
  process.exit(1);
});
