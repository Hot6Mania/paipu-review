#!/usr/bin/env node
/**
 * Generates `public/portal/tiles/bundle.json` from all 37 SVG tile assets in
 * `public/portal/tiles/*.svg` so `tiles.js` and `nanikiruShare.ts` can preload
 * every tile in a single HTTP request with zero 404 console errors.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const tilesDir = path.resolve(__dirname, '../public/portal/tiles');
const outPath = path.join(tilesDir, 'bundle.json');

const files = fs
  .readdirSync(tilesDir)
  .filter((f) => f.endsWith('.svg'))
  .sort();

const bundle = {};
for (const file of files) {
  const code = file.slice(0, -4);
  bundle[code] = fs.readFileSync(path.join(tilesDir, file), 'utf8');
}

fs.writeFileSync(outPath, JSON.stringify(bundle));
console.log(`Wrote ${files.length} tiles to ${outPath} (${fs.statSync(outPath).size} bytes)`);
