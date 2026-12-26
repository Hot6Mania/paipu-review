// Exercise the same exported functions as the two browser workers, offline.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.env.PAIPU_MODEL_DIR;
if (!dir) throw new Error('Set PAIPU_MODEL_DIR to the local model fixture directory.');
const readModel = (...file) => readFileSync(join(dir, ...file));
const smoke = async (name, count) => {
  const isPrism = name === 'prism';
  const bytes = readFileSync(new URL(`../public/${name}/${name}_wasm.wasm`, import.meta.url));
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const w = instance.exports;
  const alloc = w[`${name}_alloc`];
  const free = isPrism ? w.prism_dealloc : w.pxr_free;
  const copy = (buffer) => {
    const p = alloc(buffer.length);
    assert(p);
    new Uint8Array(w.memory.buffer).set(buffer, p);
    return p;
  };
  const text = (ptr) => {
    const mem = new Uint8Array(w.memory.buffer);
    const end = mem.indexOf(0, ptr);
    assert(ptr && end >= ptr);
    return new TextDecoder().decode(mem.subarray(ptr, end));
  };
  const error = () => text(w[`${name}_last_error`]());
  assert.equal(alloc(0), 0);
  assert.equal(alloc(256 * 1024 * 1024 + 1), 0);
  const args = [];
  if (isPrism) {
    const base = `prism${count}`;
    const json = readModel(base, 'model.json');
    const weights = readModel(base, 'weights.bin');
    const jp = copy(json);
    const wp = copy(weights);
    const handle = w.prism_load_model(jp, json.length, wp, weights.length);
    if (!handle) throw new Error(error());
    args.push(handle);
    free(jp, json.length);
    free(wp, weights.length);
  } else {
    const checkpoint = readModel('pxr_7M_v1.2.pt');
    const p = copy(checkpoint);
    if (w.pxr_init_pt(p, checkpoint.length) !== 0) throw new Error(error());
    free(p, checkpoint.length);
  }
  const hand = count === 4 ? '1m 2m 3m 4p 5p 6p 7s 8s 9s E E P C' : '1m 9m 1p 2p 3p 4p 5p 6p 7s 8s 9s E E';
  const events = [
    { type: 'start_kyoku', bakaze: 'E', kyoku: 1, honba: 0, kyotaku: 0, oya: 0,
      scores: Array(count).fill(count === 4 ? 25000 : 35000), dora_marker: '1p',
      tehais: [hand.split(' '), ...Array(count - 1).fill(Array(13).fill('?'))] },
    { type: 'tsumo', actor: 0, pai: '5s' },
    { type: 'dahai', actor: 0, pai: count === 4 ? 'P' : '9m', tsumogiri: false },
  ];
  const run = (method, request, valid = true) => {
    const buf = Buffer.from(JSON.stringify({ east_only: false, ...request }) + '\0');
    const p = copy(buf);
    try {
      const result = w[`${name}_eval_${method}`](...args, p);
      if (!valid) {
        assert.equal(result, 0);
        assert.match(error(), /seat/);
        return;
      }
      if (!result) throw new Error(error());
      return JSON.parse(text(result));
    } finally {
      free(p, buf.length);
    }
  };
  const prefix = events.slice(0, 2);
  run('whatif', { prefix, seat: count }, false);
  const round = run('round', { events, seats: [0], round_no: 0 });
  const whatif = run('whatif', { prefix, seat: 0 });
  assert.equal(round.length, 1);
  assert(whatif.candidates.length > 1);
  assert.equal(round[0].best, whatif.candidates[0].action);
  if (isPrism) w.prism_free_model(args[0]);
  console.log(`${name} ${count}P passed, round and what-if agree on ${round[0].best}`);
};
await smoke('prism', 4);
await smoke('prism', 3);
await smoke('pxr', 4);
