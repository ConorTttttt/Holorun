/**
 * Drives the installed Android app on an emulator or a phone in USB debugging mode:
 *
 *   npx tsx tests/mobile/android-smoke.ts path/to/debug.apk
 *
 * It installs the APK, waits for the conductor inside the app, records a route with the screen
 * off for part of it, saves it, restarts the app, and checks that identity and activity survive.
 * GPS positions are sent with `adb emu geo fix`, so the recording steps need an emulator.
 * It talks to the page through the WebView's debugging port, which only debug builds open.
 *
 * WARNING: it uninstalls TrailMesh from the device first, with everything stored in it.
 *
 * Env: TM_E2E_OUT = directory for screenshots; TM_SLOW = multiplies every timeout.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const APP = 'io.github.conortttttt.trailmesh';
const PORT = 9333;
const SLOW = Number(process.env.TM_SLOW ?? 1);
const OUT = process.env.TM_E2E_OUT ?? fs.mkdtempSync(path.join(os.tmpdir(), 'tm-android-'));
fs.mkdirSync(OUT, { recursive: true });

const adb = (...args: string[]): string => execFileSync('adb', args, { encoding: 'utf8' }).trim();
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function until<T>(what: string, seconds: number, check: () => Promise<T | undefined | false>): Promise<T> {
  const deadline = Date.now() + seconds * 1000 * SLOW;
  for (;;) {
    const value = await check().catch(() => undefined);
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(500);
  }
}

/** Runs JavaScript in the app's page over the Chrome DevTools protocol. */
class Page {
  #socket: WebSocket;
  #id = 0;
  #waiting = new Map<number, (message: { result?: { result?: { value?: unknown }; exceptionDetails?: unknown } }) => void>();

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener('message', (ev) => {
      const message = JSON.parse(String(ev.data)) as { id?: number };
      if (message.id !== undefined) this.#waiting.get(message.id)?.(message as never);
    });
  }

  static async open(): Promise<Page> {
    const target = await until('the app page', 120, async () => {
      const pid = adb('shell', 'pidof', APP);
      adb('forward', `tcp:${PORT}`, `localabstract:webview_devtools_remote_${pid}`);
      const res = await fetch(`http://127.0.0.1:${PORT}/json`, { signal: AbortSignal.timeout(10_000 * SLOW) });
      const pages = (await res.json()) as Array<{ url: string; webSocketDebuggerUrl: string }>;
      return pages.find((p) => p.url.includes('tauri.localhost'));
    });
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve);
      socket.addEventListener('error', reject);
    });
    return new Page(socket);
  }

  close(): void {
    this.#socket.close();
  }

  async run<T>(expression: string): Promise<T> {
    const id = ++this.#id;
    const answer = await new Promise<{ result?: { result?: { value?: unknown }; exceptionDetails?: unknown } }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the page did not answer')), 30_000 * SLOW);
      this.#waiting.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      this.#socket.send(
        JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }),
      );
    });
    this.#waiting.delete(id);
    if (answer.result?.exceptionDetails) throw new Error(`page error in: ${expression.slice(0, 80)}`);
    return answer.result?.result?.value as T;
  }

  text(testId: string): Promise<string | null> {
    return this.run(`document.querySelector('[data-testid="${testId}"]')?.textContent?.trim() ?? null`);
  }

  has(text: string): Promise<boolean> {
    return this.run(`document.body.innerText.includes(${JSON.stringify(text)})`);
  }

  /** Clicks a test id, or a button by its accessible name. */
  async click(target: { testId: string } | { button: string }): Promise<void> {
    const find =
      'testId' in target
        ? `document.querySelector('[data-testid="${target.testId}"]')`
        : `[...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.innerText).trim() === ${JSON.stringify(target.button)} && b.offsetParent)`;
    await until(JSON.stringify(target), 30, () =>
      this.run<boolean>(`(() => { const el = ${find}; if (!el || el.disabled) return false; el.click(); return true; })()`),
    );
  }
}

async function step<T>(name: string, work: () => Promise<T>): Promise<T> {
  const started = Date.now();
  try {
    const value = await work();
    console.log(`TM_ANDROID PASS ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
    return value;
  } catch (err) {
    console.log(`TM_ANDROID FAIL ${name}: ${err instanceof Error ? err.message : String(err)}`);
    screenshot('failure');
    await diagnose();
    throw err;
  }
}

function screenshot(name: string): void {
  fs.writeFileSync(path.join(OUT, `${name}.png`), execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 1 << 26 }));
}

/** What the screen says, and crashes of the app. Error text of the conductor is never logged. */
async function diagnose(): Promise<void> {
  const page = await Page.open().catch(() => undefined);
  const text = await page?.run<string>('document.body.innerText').catch(() => undefined);
  page?.close();
  console.log(`--- screen\n${text?.slice(0, 3000) ?? '(the page does not answer)'}`);
  const print = (title: string, work: () => string) => {
    try {
      console.log(`--- ${title}\n${work().slice(-20_000)}`);
    } catch {
      console.log(`--- ${title}\n(not available)`);
    }
  };
  print('files of the app', () => adb('shell', 'run-as', APP, 'ls', '-laR', 'no_backup', 'files', 'holochain'));
  const tags = ['AndroidRuntime:E', 'libc:F', 'DEBUG:F', 'RustStdoutStderr:*', 'Tauri/Console:*', 'chromium:E', '*:S'];
  print('device log', () => adb('logcat', '-d', ...tags).replace(/^.*(s_glBind|simple_|dns_config).*\n/gm, ''));
}

const launch = () => adb('shell', 'am', 'start', '-W', '-n', `${APP}/.MainActivity`);

async function identity(page: Page): Promise<{ agent: string; dna: string }> {
  await page.click({ button: 'Profile' });
  await until('the conductor', 240, async () => (await page.text('network-connection-state')) === 'connected');
  const agent = await page.text('network-agent-pubkey');
  const dna = await page.text('network-dna-hash');
  if (!agent?.startsWith('uhCAk') || !dna?.startsWith('uhC0k')) throw new Error('no agent key or DNA hash shown');
  return { agent, dna };
}

/** Walks north at 5 m per fix; returns how far. */
async function walk(fixes: number, from: number): Promise<number> {
  for (let i = 1; i <= fixes; i += 1) {
    const lat = 51.5 + ((from + i) * 5) / 111_195;
    adb('emu', 'geo', 'fix', '-0.12', lat.toFixed(6), '30');
    await sleep(1_100);
  }
  return from + fixes;
}

async function main(): Promise<void> {
  const apk = process.argv[2];
  if (!apk) throw new Error('usage: npx tsx tests/mobile/android-smoke.ts path/to/debug.apk');
  adb('wait-for-device');
  try {
    adb('uninstall', APP);
  } catch {
    // not installed
  }
  adb('install', apk);
  for (const permission of ['ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION', 'POST_NOTIFICATIONS']) {
    try {
      adb('shell', 'pm', 'grant', APP, `android.permission.${permission}`);
    } catch {
      // POST_NOTIFICATIONS does not exist before Android 13.
    }
  }
  adb('logcat', '-c');
  launch();
  let page = await step('the app opens', () => Page.open());

  await step('first launch asks for the setup guide', async () => {
    await until('the setup guide', 240, async () => (await page.text('setup-guide')) !== null);
    screenshot('1-setup-guide');
    for (let i = 0; i < 10 && (await page.text('setup-guide')) !== null; i += 1) {
      await page.click({ testId: 'setup-guide-next' });
      await sleep(500 * SLOW);
    }
    if ((await page.text('setup-guide')) !== null) throw new Error('the setup guide did not finish');
  });

  const before = await step('the conductor inside the app is connected', () => identity(page));
  await step('it says that nobody else can be reached yet', async () => {
    if (!(await page.text('network-no-servers'))) throw new Error('notice missing');
  });

  await step('records with the screen on, then off', async () => {
    await page.click({ testId: 'record-open' });
    await page.click({ testId: 'record-start' });
    await until('recording to start', 30, async () => (await page.text('record-pause')) !== null);
    let at = await walk(15, 0);
    screenshot('2-recording');
    adb('shell', 'input', 'keyevent', 'KEYCODE_SLEEP');
    at = await walk(20, at);
    adb('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP');
    adb('shell', 'wm', 'dismiss-keyguard');
    await walk(5, at);
    await page.click({ testId: 'record-pause' });
  });

  await step('a recording survives the app being killed', async () => {
    adb('shell', 'am', 'force-stop', APP);
    page.close();
    launch();
    page = await Page.open();
    await until('the paused recording', 60, async () => (await page.text('record-open'))?.startsWith('Paused'));
  });

  await step('saves it as a private activity', async () => {
    await page.click({ testId: 'record-open' });
    await until('the conductor', 240, () =>
      page.run<boolean>(`document.querySelector('[data-testid="record-finish"]')?.disabled === false`),
    );
    await page.click({ testId: 'record-finish' });
    await until('the save dialog', 30, () => page.has('Save Recording'));
    screenshot('3-save');
    await page.run(`document.querySelector('[role="dialog"] form button[type="submit"]').click()`);
    await until('the recording to be cleared', 60, async () => (await page.text('record-open')) === 'Record');
    // 40 fixes 5 m apart, two thirds of them with the screen off.
    const distance = await page.run<string>(`document.querySelector('main').innerText.match(/0\\.\\d\\d km/)?.[0] ?? ''`);
    if (!/^0\.(1[6-9]|2[01]) km$/.test(distance)) throw new Error(`expected about 0.2 km, got "${distance}"`);
    screenshot('4-activity');
  });

  await step('identity and activity survive a restart', async () => {
    adb('shell', 'am', 'force-stop', APP);
    page.close();
    launch();
    page = await Page.open();
    const after = await identity(page);
    if (after.agent !== before.agent || after.dna !== before.dna) throw new Error('the identity changed');
    await page.click({ button: 'Activities' });
    await until('the saved activity', 30, () => page.has('0.'));
    if (await page.run<boolean>(`/No activities/i.test(document.querySelector('main').innerText)`)) throw new Error('the activity is gone');
  });

  page.close();
  console.log(`TM_ANDROID all steps passed; screenshots in ${OUT}`);
}

main().catch(() => process.exit(1));
