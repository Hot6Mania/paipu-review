#!/usr/bin/env node
/**
 * 1:1 Numerical & Behavioral Parity Verification:
 *   Baseline: Existing `public/mikiri/mikiri.wasm` (1-event-at-a-time `feed_json`)
 *   Candidate: Native C++ `mikiri_batch.cpp` (`eval_round_batch_json` + `eval_whatif_json`)
 *
 * Tests 4P (riichi, pon, chi, dora, red-5, all 4 seats, bots A/B/C/H),
 * 3P (nukidora->kita, pon, riichi, all 3 seats, bots A/B/C), and What-If prefixes.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Shim `fetch` for `file://` URLs so Emscripten's `preRun` can load `public/mikiri/mikiri.json` in Node.
const origFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.href : String(input?.url || '');
  if (urlStr.startsWith('file://')) {
    const buf = fs.readFileSync(fileURLToPath(urlStr));
    return new Response(buf, { status: 200 });
  }
  return origFetch(input, init);
};

const ROOT = path.resolve(import.meta.dirname, '..');
const CLI_BIN = process.env.MIKIRI_PARITY_CLI || path.join(ROOT, '.build-cache/mikiri-host-build/mikiri_parity_cli');
const WASM_MJS = path.join(ROOT, 'public/mikiri/mikiri.mjs');
const PACKAGES_PY_DIR = path.join(ROOT, '.build-cache/mikiri/tests');

const MAX_ABS_TOL = 2e-5; // Accounts for x86/ARM FMA vs WASM non-FMA mul+add rounding
const MAX_LOGIT_TOL = 2e-4;

function normTile(t) {
  const s = String(t ?? '').trim();
  if (s === '0m') return '5mr';
  if (s === '0p') return '5pr';
  if (s === '0s') return '5sr';
  return s;
}

function makePrivateEvent(ev, seat, players) {
  const et = ev.type;
  if (et === 'start_kyoku') {
    const rawTehais = ev.tehais || [];
    const tehais = Array.from({ length: players }, (_, s) =>
      s === seat ? [...(rawTehais[s] || [])] : new Array(13).fill('?'),
    );
    return {
      type: 'start_kyoku',
      bakaze: ev.bakaze ?? 'E',
      dora_marker: normTile(ev.dora_marker ?? '1m'),
      kyoku: Number(ev.kyoku ?? 1),
      honba: Number(ev.honba ?? 0),
      kyotaku: Number(ev.kyotaku ?? 0),
      oya: Number(ev.oya ?? 0),
      scores: (ev.scores || []).slice(0, players).map((x) => Number(x || 0)),
      tehais,
    };
  }
  if (et === 'tsumo') {
    const actor = Number(ev.actor ?? 0);
    return { type: 'tsumo', actor, pai: actor === seat ? normTile(ev.pai) : '?' };
  }
  if (et === 'nukidora' || et === 'kita') {
    return { type: 'kita', actor: Number(ev.actor ?? 0), pai: 'N' };
  }
  return { ...ev };
}

// Rich 4P round exercising draws, red-5s, chi, pon, riichi+echo+dahai, dora, and ron/ryukyoku.
const ROUND_4P = [
  {
    type: 'start_kyoku',
    bakaze: 'E',
    dora_marker: '3p',
    kyoku: 1,
    honba: 0,
    kyotaku: 0,
    oya: 0,
    scores: [25000, 25000, 25000, 25000],
    tehais: [
      ['1m', '2m', '3m', '4p', '5p', '6p', '1s', '2s', '3s', '5pr', '5s', '5s', '9m'],
      ['2m', '3m', '4m', '6p', '7p', '8p', '2s', '3s', '4s', 'E', 'E', 'S', 'W'],
      ['1p', '2p', '3p', '7m', '8m', '9m', '6s', '7s', '8s', 'P', 'P', 'F', 'C'],
      ['4m', '5mr', '6m', '7p', '8p', '9p', '3s', '4s', '5sr', 'N', 'N', 'C', '9p'],
    ],
  },
  { type: 'tsumo', actor: 0, pai: '5p' },
  { type: 'reach', actor: 0 },
  { type: 'dahai', actor: 0, pai: '9m', tsumogiri: false },
  { type: 'reach_accepted', actor: 0 },
  { type: 'tsumo', actor: 1, pai: '1m' },
  { type: 'dahai', actor: 1, pai: '1m', tsumogiri: true },
  { type: 'tsumo', actor: 2, pai: '5m' },
  { type: 'dahai', actor: 2, pai: 'C', tsumogiri: false },
  { type: 'tsumo', actor: 3, pai: '2p' },
  { type: 'dahai', actor: 3, pai: '9p', tsumogiri: false },
  { type: 'tsumo', actor: 0, pai: '8s' },
  { type: 'dahai', actor: 0, pai: '8s', tsumogiri: true },
  { type: 'tsumo', actor: 1, pai: '7m' },
  { type: 'dahai', actor: 1, pai: 'S', tsumogiri: false },
  { type: 'tsumo', actor: 2, pai: '6m' },
  { type: 'dahai', actor: 2, pai: 'F', tsumogiri: false },
  { type: 'tsumo', actor: 3, pai: '7s' },
  { type: 'dahai', actor: 3, pai: 'N', tsumogiri: false },
  { type: 'tsumo', actor: 0, pai: '3m' },
  { type: 'dahai', actor: 0, pai: '3m', tsumogiri: true },
  { type: 'chi', actor: 1, target: 0, pai: '3m', consumed: ['2m', '4m'] },
  { type: 'dahai', actor: 1, pai: 'W', tsumogiri: false },
  { type: 'tsumo', actor: 2, pai: '9s' },
  { type: 'dahai', actor: 2, pai: '9s', tsumogiri: true },
  { type: 'tsumo', actor: 3, pai: 'P' },
  { type: 'dahai', actor: 3, pai: 'P', tsumogiri: true },
  { type: 'pon', actor: 2, target: 3, pai: 'P', consumed: ['P', 'P'] },
  { type: 'dahai', actor: 2, pai: '5m', tsumogiri: false },
  { type: 'tsumo', actor: 3, pai: '1p' },
  { type: 'dahai', actor: 3, pai: '1p', tsumogiri: true },
  { type: 'end_kyoku' },
];

// Rich 3P round exercising nukidora -> kita, red-5p/5s, pon, riichi+dahai.
const ROUND_3P = [
  {
    type: 'start_kyoku',
    bakaze: 'E',
    dora_marker: '1p',
    kyoku: 1,
    honba: 0,
    kyotaku: 0,
    oya: 0,
    scores: [35000, 35000, 35000],
    tehais: [
      ['1m', '9m', '2p', '3p', '4p', '5p', '5pr', '6p', '2s', '3s', '4s', 'N', 'E'],
      ['1p', '2p', '3p', '6p', '7p', '8p', '5s', '5sr', '6s', '7s', 'P', 'P', 'S'],
      ['9m', '9m', '4p', '5p', '6p', '7p', '8p', '9p', '1s', '2s', '3s', 'F', 'C'],
    ],
  },
  { type: 'tsumo', actor: 0, pai: '4p' },
  { type: 'nukidora', actor: 0, pai: 'N' },
  { type: 'tsumo', actor: 0, pai: '7p' },
  { type: 'dahai', actor: 0, pai: '1m', tsumogiri: false },
  { type: 'tsumo', actor: 1, pai: '8s' },
  { type: 'dahai', actor: 1, pai: 'S', tsumogiri: false },
  { type: 'tsumo', actor: 2, pai: '9s' },
  { type: 'dahai', actor: 2, pai: 'C', tsumogiri: false },
  { type: 'tsumo', actor: 0, pai: '9m' },
  { type: 'dahai', actor: 0, pai: '9m', tsumogiri: true },
  { type: 'pon', actor: 2, target: 0, pai: '9m', consumed: ['9m', '9m'] },
  { type: 'dahai', actor: 2, pai: 'F', tsumogiri: false },
  { type: 'tsumo', actor: 0, pai: 'E' },
  { type: 'reach', actor: 0 },
  { type: 'dahai', actor: 0, pai: '4p', tsumogiri: false },
  { type: 'reach_accepted', actor: 0 },
  { type: 'tsumo', actor: 1, pai: '1s' },
  { type: 'dahai', actor: 1, pai: '1s', tsumogiri: true },
  { type: 'end_kyoku' },
];

function generateSyntheticModels(tmpDir) {
  const pyCode = `
import sys, pathlib
sys.path.insert(0, ${JSON.stringify(PACKAGES_PY_DIR)})
import packages
for p in (4, 3):
    prof = packages.manifest(p, matrix_dtype="bf16", outcome=True)
    raw = packages.package(prof)
    pathlib.Path(${JSON.stringify(tmpDir)}).joinpath(f"test_{p}p_bf16.safetensors").write_bytes(raw)
print("ok")
`;
  execFileSync('python3', ['-c', pyCode], { stdio: 'inherit' });
  return {
    4: path.join(tmpDir, 'test_4p_bf16.safetensors'),
    3: path.join(tmpDir, 'test_3p_bf16.safetensors'),
  };
}

function withCString(wasm, str, fn) {
  const len = wasm.lengthBytesUTF8(str) + 1;
  const ptr = wasm._malloc(len);
  if (!ptr) throw new Error('WASM malloc failed');
  try {
    wasm.stringToUTF8(str, ptr, len);
    return fn(ptr);
  } finally {
    wasm._free(ptr);
  }
}

async function runWasmBaselineRound(wasm, modelBytes, { players, seat, eastOnly, bot, topK, events }) {
  const bufPtr = wasm._malloc(modelBytes.byteLength);
  wasm.HEAPU8.set(modelBytes, bufPtr);
  const modelPtr = wasm._mikiri_model_load_bytes(bufPtr, modelBytes.byteLength);
  wasm._free(bufPtr);
  if (!modelPtr) throw new Error('WASM model load failed');

  const sessPtr = withCString(wasm, bot, (bPtr) =>
    wasm._mikiri_session_create_v2(modelPtr, seat, eastOnly ? 1 : 0, bPtr, topK),
  );
  if (!sessPtr) throw new Error('WASM session create failed');

  const actedSteps = [];
  try {
    withCString(wasm, JSON.stringify({ type: 'start_game' }), (p) =>
      wasm._mikiri_session_feed_json(sessPtr, p, 0),
    );
    wasm._mikiri_session_reset_hand(sessPtr);

    for (let evIdx = 0; evIdx < events.length; evIdx++) {
      const priv = makePrivateEvent(events[evIdx], seat, players);
      const resPtr = withCString(wasm, JSON.stringify(priv), (p) =>
        wasm._mikiri_session_feed_json(sessPtr, p, 1),
      );
      if (!resPtr) continue;
      const step = JSON.parse(wasm.UTF8ToString(resPtr));
      if (step.acted && Array.isArray(step.top_k) && step.top_k.length > 0) {
        actedSteps.push({ ev_idx: evIdx, step });
      }
    }
  } finally {
    wasm._mikiri_session_destroy(sessPtr);
    wasm._mikiri_model_destroy(modelPtr);
  }
  return actedSteps;
}

async function runWasmBaselineWhatIf(wasm, modelBytes, { players, seat, eastOnly, bot, topK, events }) {
  const bufPtr = wasm._malloc(modelBytes.byteLength);
  wasm.HEAPU8.set(modelBytes, bufPtr);
  const modelPtr = wasm._mikiri_model_load_bytes(bufPtr, modelBytes.byteLength);
  wasm._free(bufPtr);
  const sessPtr = withCString(wasm, bot, (bPtr) =>
    wasm._mikiri_session_create_v2(modelPtr, seat, eastOnly ? 1 : 0, bPtr, topK),
  );
  try {
    withCString(wasm, JSON.stringify({ type: 'start_game' }), (p) =>
      wasm._mikiri_session_feed_json(sessPtr, p, 0),
    );
    let last = null;
    for (let i = 0; i < events.length; i++) {
      const priv = makePrivateEvent(events[i], seat, players);
      const withOut = i === events.length - 1 ? 1 : 0;
      const resPtr = withCString(wasm, JSON.stringify(priv), (p) =>
        wasm._mikiri_session_feed_json(sessPtr, p, withOut),
      );
      if (resPtr) last = JSON.parse(wasm.UTF8ToString(resPtr));
    }
    return last;
  } finally {
    wasm._mikiri_session_destroy(sessPtr);
    wasm._mikiri_model_destroy(modelPtr);
  }
}

function compareFloatArrays(a, b, tol, label, stats) {
  if ((a?.length ?? 0) !== (b?.length ?? 0)) {
    throw new Error(`${label}: length mismatch (wasm=${a?.length}, native=${b?.length})`);
  }
  for (let i = 0; i < (a?.length ?? 0); i++) {
    const diff = Math.abs(a[i] - b[i]);
    if (diff > stats.maxDiff) stats.maxDiff = diff;
    if (diff > tol) {
      throw new Error(`${label}[${i}]: diff ${diff} > tol ${tol} (wasm=${a[i]}, native=${b[i]})`);
    }
  }
}

function compareStep(wasmStep, nativeStep, ctxLabel, stats) {
  if (wasmStep.acted !== nativeStep.acted) {
    throw new Error(`${ctxLabel}: acted mismatch (wasm=${wasmStep.acted}, native=${nativeStep.acted})`);
  }
  if (wasmStep.chosen_action !== nativeStep.chosen_action) {
    throw new Error(`${ctxLabel}: chosen_action mismatch (wasm=${wasmStep.chosen_action}, native=${nativeStep.chosen_action})`);
  }
  if (JSON.stringify(wasmStep.reply) !== JSON.stringify(nativeStep.reply)) {
    throw new Error(`${ctxLabel}: reply mismatch (wasm=${JSON.stringify(wasmStep.reply)}, native=${JSON.stringify(nativeStep.reply)})`);
  }
  if (wasmStep.top_k.length !== nativeStep.top_k.length) {
    throw new Error(`${ctxLabel}: top_k len mismatch (${wasmStep.top_k.length} vs ${nativeStep.top_k.length})`);
  }
  for (let i = 0; i < wasmStep.top_k.length; i++) {
    const wc = wasmStep.top_k[i];
    const nc = nativeStep.top_k[i];
    if (wc.action_id !== nc.action_id || wc.label !== nc.label || JSON.stringify(wc.mjai) !== JSON.stringify(nc.mjai)) {
      throw new Error(`${ctxLabel}.top_k[${i}]: action mismatch (wasm=${wc.action_id}/${wc.label}, native=${nc.action_id}/${nc.label})`);
    }
    const pdiff = Math.abs(wc.prob - nc.prob);
    const ldiff = Math.abs(wc.logit - nc.logit);
    if (pdiff > stats.maxProbDiff) stats.maxProbDiff = pdiff;
    if (ldiff > stats.maxLogitDiff) stats.maxLogitDiff = ldiff;
    if (pdiff > MAX_ABS_TOL) {
      throw new Error(`${ctxLabel}.top_k[${i}].prob diff ${pdiff} > ${MAX_ABS_TOL} (${wc.prob} vs ${nc.prob})`);
    }
    if (ldiff > MAX_LOGIT_TOL) {
      throw new Error(`${ctxLabel}.top_k[${i}].logit diff ${ldiff} > ${MAX_LOGIT_TOL} (${wc.logit} vs ${nc.logit})`);
    }
    compareFloatArrays(wc.outcome, nc.outcome, MAX_ABS_TOL, `${ctxLabel}.top_k[${i}].outcome`, stats);
  }
  if (typeof wasmStep.temperature === 'number' || typeof nativeStep.temperature === 'number') {
    const tdiff = Math.abs((wasmStep.temperature ?? 0) - (nativeStep.temperature ?? 0));
    if (tdiff > stats.maxDiff) stats.maxDiff = tdiff;
    if (tdiff > MAX_ABS_TOL) {
      throw new Error(`${ctxLabel}.temperature diff ${tdiff} > ${MAX_ABS_TOL}`);
    }
  }
  compareFloatArrays(wasmStep.value_probs, nativeStep.value_probs, MAX_ABS_TOL, `${ctxLabel}.value_probs`, stats);
  compareFloatArrays(
    wasmStep.tile_danger?.probs,
    nativeStep.tile_danger?.probs,
    MAX_ABS_TOL,
    `${ctxLabel}.tile_danger.probs`,
    stats,
  );
}

async function main() {
  if (!fs.existsSync(CLI_BIN)) {
    throw new Error(`mikiri_parity_cli not found at ${CLI_BIN}. Build android/native-mikiri first.`);
  }
  const modFactory = (await import(pathToFileURL(WASM_MJS).href)).default;
  const wasm = await modFactory();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mikiri-parity-'));
  try {
    const models = generateSyntheticModels(tmpDir);
    const stats = {
      casesChecked: 0,
      stepsChecked: 0,
      maxProbDiff: 0,
      maxLogitDiff: 0,
      maxDiff: 0,
    };

    const cases = [
      { players: 4, bots: ['A', 'B', 'C', 'H'], events: ROUND_4P, eastOnly: false },
      { players: 3, bots: ['A', 'B', 'C'], events: ROUND_3P, eastOnly: true },
    ];

    for (const c of cases) {
      const modelPath = models[c.players];
      const modelBytes = new Uint8Array(fs.readFileSync(modelPath));
      const evPath = path.join(tmpDir, `round_${c.players}p.json`);
      fs.writeFileSync(evPath, JSON.stringify(c.events));

      for (const bot of c.bots) {
        for (let seat = 0; seat < c.players; seat++) {
          const wasmSteps = await runWasmBaselineRound(wasm, modelBytes, {
            players: c.players,
            seat,
            eastOnly: c.eastOnly,
            bot,
            topK: 64,
            events: c.events,
          });
          const nativeRaw = execFileSync(
            CLI_BIN,
            ['round', modelPath, String(seat), c.eastOnly ? '1' : '0', bot, '64', '1', '1', evPath],
            { encoding: 'utf8' },
          );
          const nativeSteps = JSON.parse(nativeRaw);

          if (wasmSteps.length !== nativeSteps.length) {
            throw new Error(
              `${c.players}P bot=${bot} seat=${seat}: acted step count mismatch (wasm=${wasmSteps.length}, native=${nativeSteps.length})`,
            );
          }
          for (let i = 0; i < wasmSteps.length; i++) {
            if (wasmSteps[i].ev_idx !== nativeSteps[i].ev_idx) {
              throw new Error(
                `${c.players}P bot=${bot} seat=${seat} step[${i}]: ev_idx mismatch (wasm=${wasmSteps[i].ev_idx}, native=${nativeSteps[i].ev_idx})`,
              );
            }
            compareStep(
              wasmSteps[i].step,
              nativeSteps[i].step,
              `${c.players}P/${bot}/seat${seat}/ev${wasmSteps[i].ev_idx}`,
              stats,
            );
            stats.stepsChecked++;
          }
          stats.casesChecked++;
        }
      }

      // What-If parity check (prefix ending on seat 0 decision frame)
      const wiPrefix = c.events.slice(0, c.players === 4 ? 12 : 4);
      const wiPath = path.join(tmpDir, `whatif_${c.players}p.json`);
      fs.writeFileSync(wiPath, JSON.stringify(wiPrefix));
      const wasmWi = await runWasmBaselineWhatIf(wasm, modelBytes, {
        players: c.players,
        seat: 0,
        eastOnly: c.eastOnly,
        bot: 'B',
        topK: 64,
        events: wiPrefix,
      });
      const nativeWi = JSON.parse(
        execFileSync(
          CLI_BIN,
          ['whatif', modelPath, '0', c.eastOnly ? '1' : '0', 'B', '64', '1', wiPath],
          { encoding: 'utf8' },
        ),
      );
      compareStep(wasmWi, nativeWi, `${c.players}P/whatif/seat0`, stats);
      stats.stepsChecked++;
      stats.casesChecked++;
    }

    console.log(
      `PASS: Verified ${stats.casesChecked} (round/whatif × bot × seat) cases, ${stats.stepsChecked} acted frames.\n` +
      `      max |Δprob|=${stats.maxProbDiff.toExponential(3)}, max |Δlogit|=${stats.maxLogitDiff.toExponential(3)}, max |Δoutcome/danger/val|=${stats.maxDiff.toExponential(3)}`,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('PARITY FAIL:', err);
  process.exit(1);
});
