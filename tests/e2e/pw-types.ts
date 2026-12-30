/**
 * Minimal structural types for the subset of the Playwright library used by the e2e script.
 * Playwright is not a project dependency (it is loaded at runtime from a global install, see
 * network-ui.e2e.ts), so its own type declarations are not available to `tsc`.
 */
export interface Locator {
  click(opts?: { timeout?: number }): Promise<void>;
  fill(value: string, opts?: { timeout?: number }): Promise<void>;
  waitFor(opts?: { timeout?: number; state?: 'attached' | 'detached' | 'visible' | 'hidden' }): Promise<void>;
  first(): Locator;
  filter(opts: { hasText: string | RegExp }): Locator;
  getByTestId(id: string): Locator;
  getByRole(role: string, opts?: { name?: string | RegExp }): Locator;
  locator(selector: string): Locator;
  count(): Promise<number>;
  textContent(): Promise<string | null>;
  getAttribute(name: string): Promise<string | null>;
  isDisabled(): Promise<boolean>;
  isEnabled(): Promise<boolean>;
  inputValue(): Promise<string>;
  getByText(text: string | RegExp): Locator;
  setInputFiles(path: string): Promise<void>;
}

export interface ConsoleMessage {
  type(): string;
  text(): string;
}

export interface Download {
  saveAs(path: string): Promise<void>;
}

export interface Page {
  waitForEvent(event: 'download', opts?: { timeout?: number }): Promise<Download>;
  goto(url: string): Promise<unknown>;
  reload(): Promise<unknown>;
  getByTestId(id: string): Locator;
  getByRole(role: string, opts?: { name?: string | RegExp }): Locator;
  getByText(text: string | RegExp): Locator;
  locator(selector: string): Locator;
  waitForFunction<A>(fn: (arg: A) => unknown, arg: A, opts?: { timeout?: number }): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  screenshot(opts: { path: string; fullPage?: boolean }): Promise<unknown>;
  evaluate<R>(fn: () => R): Promise<R>;
  on(event: 'console', cb: (m: ConsoleMessage) => void): void;
  on(event: 'pageerror', cb: (e: Error) => void): void;
  on(event: 'request', cb: (r: { url(): string }) => void): void;
}

export interface BrowserContext {
  addInitScript<A>(fn: (arg: A) => void, arg: A): Promise<void>;
  newPage(): Promise<Page>;
  close(): Promise<void>;
}

export interface Browser {
  newContext(opts: { viewport: { width: number; height: number }; deviceScaleFactor: number }): Promise<BrowserContext>;
  close(): Promise<void>;
}

export interface PlaywrightModule {
  chromium: { launch(opts: { executablePath: string; headless: boolean; args: string[] }): Promise<Browser> };
}
