import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  basemapStyle,
  buildOfflineStyle,
  ONLINE_MAPS_STORAGE_KEY,
  readOnlineMapsConsent,
} from '../../../src/components/basemap';

const storage = (value: string | null) => ({
  getItem: (key: string) => (key === ONLINE_MAPS_STORAGE_KEY ? value : null),
});

describe('online maps opt-in (security finding M1)', () => {
  it('is off unless an explicit opt-in is stored', () => {
    for (const value of [null, '', 'false', '1', 'TRUE']) {
      expect(readOnlineMapsConsent(storage(value))).toBe(false);
    }
    expect(readOnlineMapsConsent(storage('true'))).toBe(true);
  });

  it('is off when storage cannot be read', () => {
    const blocked = {
      getItem: (): string | null => {
        throw new Error('blocked');
      },
    };
    expect(readOnlineMapsConsent(blocked)).toBe(false);
  });

  it('uses a style without any URL until the user opts in', () => {
    for (const theme of ['dark', 'light'] as const) {
      expect(basemapStyle(theme, false)).toEqual(buildOfflineStyle(theme));
      expect(JSON.stringify(basemapStyle(theme, false))).not.toMatch(/https?:/);
      expect(basemapStyle(theme, true)).toMatch(/^https:\/\/tiles\.openfreemap\.org\//);
    }
  });

  it('keeps the tile server address in basemap.ts only', () => {
    const src = path.resolve(import.meta.dirname, '../../../src');
    const users = fs
      .readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.(tsx?|css)$/.test(file))
      .filter((file) => fs.readFileSync(path.join(src, file), 'utf8').includes('openfreemap.org'));
    expect(users).toEqual([path.join('components', 'basemap.ts')]);
  });
});
