// Node 20+, Rust with target wasm32-unknown-unknown. No shell interpolation.
import { execFileSync } from 'node:child_process';
import { copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const outputs = [];
for (const engine of ['prism', 'pxr']) {
  const manifest = `crates/${engine}-wasm/Cargo.toml`;
  const log = execFileSync('cargo', [
    'build', '--locked', '--release', '--manifest-path', manifest,
    '--target', 'wasm32-unknown-unknown', '--message-format=json-render-diagnostics',
  ], {
    cwd: root, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, RUSTFLAGS: '-C target-feature=+simd128' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const name = `${engine}_wasm.wasm`;
  const built = log.trim().split('\n').map((line) => JSON.parse(line))
    .find((row) => row.reason === 'compiler-artifact' && row.target.name === `${engine}_wasm`);
  const file = built?.filenames.find((path) => path.endsWith(name));
  if (!file) throw new Error(`Missing ${name}`);
  outputs.push([file, new URL(`../public/${engine}/${name}`, import.meta.url)]);
}
for (const [source, target] of outputs) copyFileSync(source, target);
