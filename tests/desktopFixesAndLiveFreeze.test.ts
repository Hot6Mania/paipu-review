import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  getDesktopFullscreen,
  getDesktopPlatformLabel,
  resolveDesktopExternalUrl,
  setDesktopFullscreen,
  subscribeDesktopFullscreen,
  toggleDesktopFullscreen,
} from '../src/native/desktopBridge.ts';
import { MikiriClient, type WorkerTransport } from '../src/engines/mikiri/index.ts';
import type { WorkerRequest, WorkerResponse } from '../src/engines/mikiri/worker_protocol.ts';
import { RiichiLiveGame, tileKind } from '../src/play/riichiGame.ts';

describe('Windows desktop feedback, external links, toast layering, and live-play anti-freeze', () => {
  it('resolves only cross-origin http/https URLs for desktop external opening', () => {
    const base = 'http://tauri.localhost/';
    expect(resolveDesktopExternalUrl('https://github.com/Hot6Mania/paipu-review/issues/new', base)).toBe(
      'https://github.com/Hot6Mania/paipu-review/issues/new',
    );
    expect(resolveDesktopExternalUrl('https://github.com/Hot6Mania/paipu-review', 'tauri://localhost/')).toBe(
      'https://github.com/Hot6Mania/paipu-review',
    );
    expect(resolveDesktopExternalUrl('/privacy/', 'tauri://localhost/')).toBeNull();
    expect(resolveDesktopExternalUrl('http://example.org/docs', base)).toBe('http://example.org/docs');
    expect(resolveDesktopExternalUrl('/privacy/', base)).toBeNull();
    expect(resolveDesktopExternalUrl('/support/', base)).toBeNull();
    expect(resolveDesktopExternalUrl('#section', base)).toBeNull();
    expect(resolveDesktopExternalUrl('mailto:rnchemie@gmail.com', base)).toBeNull();
    expect(resolveDesktopExternalUrl('javascript:alert(1)', base)).toBeNull();
    expect(resolveDesktopExternalUrl('', base)).toBeNull();
    expect(getDesktopPlatformLabel('windows')).toBe('Windows App');
    expect(getDesktopPlatformLabel('macos')).toBe('macOS App');
    expect(getDesktopPlatformLabel('linux')).toBe('Linux App');
  });

  it('keeps #pr-toast z-index strictly above modal backdrops (9999)', () => {
    const css = fs.readFileSync(path.resolve('src/styles.css'), 'utf8');
    const match = css.match(/#pr-toast\.toast\s*\{[^}]*z-index:\s*(\d+)\s*;/);
    expect(match).not.toBeNull();
    expect(Number(match![1])).toBeGreaterThan(9999);
  });

  it('rejects stalled MikiriClient.feed requests on timeout instead of freezing forever', async () => {
    let messageHandler: ((msg: WorkerResponse) => void) | null = null;
    let terminated = false;
    const transport: WorkerTransport = {
      postMessage(msg: WorkerRequest) {
        if (msg.kind === 'init') {
          queueMicrotask(() => {
            messageHandler?.({
              id: msg.id,
              ok: true,
              kind: 'init',
              backend: 'wasm',
              manifest: {
                format: 'mikiri-v1',
                game: 'riichi_4p',
                encoding: 'riichi-4p-2612',
                matrix_dtype: 'bf16',
                riichi: { players: 4, physical_tiles: 37, red_tile_rows: [34, 35, 36] },
                actor: {
                  layers: 1,
                  width: 8,
                  ffn_width: 16,
                  keys: 38,
                  tile_keys: 37,
                  slots: 4,
                  cell_vocab: 16,
                  temporal_heads: 1,
                  temporal_kv_heads: 1,
                  temporal_head_dim: 8,
                  spatial_heads: 1,
                  spatial_head_dim: 8,
                  window: 8,
                  rope_base: 10000,
                  rms_eps: 1e-5,
                  tile_families: 2,
                  global_actions: 2,
                  actions: 76,
                },
              } as never,
            });
          });
        }
        // Intentionally ignore `feed` and `close` to simulate a hung WebGPU/WASM worker.
      },
      onMessage(handler) {
        messageHandler = handler;
      },
      terminate() {
        terminated = true;
      },
    };

    const client = await MikiriClient.create({
      transport,
      seat: 0,
      bot: 'B',
      backend: 'wasm',
      modelBytes: new Uint8Array([1, 2, 3]),
    });

    await expect(
      client.feed({ type: 'start_game' }, { withOutcome: false, timeoutMs: 40 }),
    ).rejects.toThrow(/timed out/i);

    await client.close();
    expect(terminated).toBe(true);
  });

  it('never returns an empty legal action list when all remaining tiles are kuikae-forbidden', () => {
    const game = new RiichiLiveGame({
      mode: '4p',
      matchLength: 'single',
      seatConfigs: [
        { seat: 0, name: 'Human', isHuman: true },
        { seat: 1, name: 'AI 1', isHuman: false },
        { seat: 2, name: 'AI 2', isHuman: false },
        { seat: 3, name: 'AI 3', isHuman: false },
      ],
    });
    const actor = game.currentActor;
    game.afterCall = true;
    game.hands[actor] = ['5m', '5m'];
    game.drawnTile[actor] = null;
    game.kuikaeForbidden[actor] = [tileKind('5m')];

    const legal = game.getLegalActions(actor);
    expect(legal.length).toBeGreaterThan(0);
    expect(legal[0].kind).toBe('discard');
    expect(legal[0].tile).toBe('5m');
  });

  it('tracks and notifies desktop borderless fullscreen toggles', async () => {
    const seen: boolean[] = [];
    const unsub = subscribeDesktopFullscreen((v) => seen.push(v));
    await setDesktopFullscreen(false);
    expect(getDesktopFullscreen()).toBe(false);
    await toggleDesktopFullscreen();
    expect(getDesktopFullscreen()).toBe(true);
    await toggleDesktopFullscreen();
    expect(getDesktopFullscreen()).toBe(false);
    unsub();
    expect(seen.slice(-2)).toEqual([true, false]);
  });

  it('pins live MiAI single-step play inference to WASM SIMD128 and exposes in-match feedback triggers', () => {
    const poolSrc = fs.readFileSync(path.resolve('src/play/liveAiPool.ts'), 'utf8');
    expect(poolSrc).toContain("backend: 'wasm'");
    expect(poolSrc).not.toContain("backend: preferWasmLive ? 'wasm' : 'auto'");
    const playSrc = fs.readFileSync(path.resolve('src/ui/playView.ts'), 'utf8');
    expect(playSrc).toContain('data-play-feedback-btn="1"');
    expect(playSrc).toContain('pr-play-immersive-corner');
  });
});
