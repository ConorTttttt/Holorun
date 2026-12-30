import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../../..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

/** Security finding M2: opening the app must not contact a font provider. */
describe('bundled fonts', () => {
  it.each(['index.html', 'src/index.css', 'vite.config.ts'])('%s has no Google Fonts origin', (file) => {
    expect(read(file)).not.toMatch(/fonts\.(googleapis|gstatic)\.com/);
  });

  it('only allows fonts served by the app itself', () => {
    expect(read('vite.config.ts')).toContain(`"font-src 'self'",`);
  });
});
