import { describe, expect, it, afterEach } from 'vitest';
import { ensureNativeModelFile } from '../src/native/androidBridge.ts';
import { runMiaiReview, runMiaiWhatIf } from '../src/engines/miaiRunner.ts';
import type { ParsedPaipu } from '../src/parsers/mjai.ts';
import type { StepAnalysisResult } from '../src/engines/mikiri/worker_protocol.ts';

function makeSampleStep(pai: string): StepAnalysisResult {
  return {
    acted: true,
    frames_consumed: 1,
    chosen_action: 0,
    reply: { type: 'dahai', actor: 0, pai, tsumogiri: false },
    top_k: [
      {
        action_id: 0,
        prob: 0.75,
        logit: 2.0,
        label: `dahai ${pai} (tedashi)`,
        mjai: { type: 'dahai', actor: 0, pai, tsumogiri: false },
        outcome: new Array(18).fill(0.05),
      },
      {
        action_id: 20,
        prob: 0.25,
        logit: 0.9014,
        label: 'dahai 9m (tedashi)',
        mjai: { type: 'dahai', actor: 0, pai: '9m', tsumogiri: false },
        outcome: new Array(18).fill(0.04),
      },
    ],
    temperature: 0.05,
    value_probs: [0.5, 0.5],
    tile_danger: {
      physical_tiles: 37,
      opponents: 3,
      classes: 7,
      probs: new Array(37 * 3 * 7).fill(0).map((_, idx) => (idx % 7 === 0 ? 0.95 : 0.008)),
    },
  };
}

const SAMPLE_PAIPU: ParsedPaipu = {
  paipu_id: 'test-native-miai',
  source_name: 'test.jsonl',
  mode: '4p',
  round_type: 1,
  seats: ['P0', 'P1', 'P2', 'P3'],
  rounds: [
    {
      round_no: 0,
      bakaze: 'E',
      kyoku: 1,
      honba: 0,
      kyotaku: 0,
      oya: 0,
      scores: [25000, 25000, 25000, 25000],
      events: [
        {
          type: 'start_kyoku',
          bakaze: 'E',
          dora_marker: '1m',
          kyoku: 1,
          honba: 0,
          kyotaku: 0,
          oya: 0,
          scores: [25000, 25000, 25000, 25000],
          tehais: [
            ['1m', '2m', '3m', '4p', '5p', '6p', '1s', '2s', '3s', '5pr', '5s', '5s', '9m'],
            ['?','?','?','?','?','?','?','?','?','?','?','?','?'],
            ['?','?','?','?','?','?','?','?','?','?','?','?','?'],
            ['?','?','?','?','?','?','?','?','?','?','?','?','?'],
          ],
        },
        { type: 'tsumo', actor: 0, pai: '7m' },
        { type: 'dahai', actor: 0, pai: '9m', tsumogiri: false },
        { type: 'end_kyoku' },
      ],
    },
  ],
};

describe('Android native Mikiri JNI bridge integration', () => {
  const origWindow = (globalThis as Record<string, unknown>).window;

  afterEach(() => {
    if (origWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = origWindow;
    }
  });

  it('verifies a native mirror after copying and refuses a persistent mismatch', async () => {
    const data = new Uint8Array(128).fill(17);
    let stored = '';
    let writes = 0;
    let keepBytes = true;
    const bridge = {
      verifyNativeModel: (_id: string, size: number, hash: string) =>
        size === data.length && hash === stored,
      writeModelChunk: (_id: string, input: string) => {
        writes++;
        expect(atob(input)).toBe(String.fromCharCode(...data));
        if (keepBytes) stored = expected;
        return true;
      },
    };
    const expected = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)))
      .map((n) => n.toString(16).padStart(2, '0')).join('');
    (globalThis as Record<string, unknown>).window = { PaipuAndroid: bridge };
    expect(await ensureNativeModelFile('fixture', data)).toBe(true);
    expect(await ensureNativeModelFile('fixture', data)).toBe(true);
    expect(writes).toBe(1);
    stored = '';
    keepBytes = false;
    expect(await ensureNativeModelFile('fixture', data)).toBe(false);
    expect(writes).toBe(2);
  });

  it('routes runMiaiReview and runMiaiWhatIf through Android native Mikiri when available', async () => {
    const win: Record<string, unknown> = {
      location: { origin: 'https://appassets.androidplatform.net' },
    };
    const calls: string[] = [];

    win.PaipuAndroid = {
      getAppInfo: () => JSON.stringify({ versionName: '1.0.0', versionCode: 1, nativeEngine: true, mikiriNativeEngine: true }),
      openOAuth: () => {},
      startBackgroundService: () => {},
      updateBackgroundService: () => {},
      stopBackgroundService: () => {},
      verifyNativeModel: (_id: string, _size: number, sha: string) => /^[a-f0-9]{64}$/.test(sha),
      writeModelChunk: () => true,
      deleteNativeModel: () => {},
      runNativeReview: () => {},
      checkForUpdate: () => {},
      downloadAndInstallUpdate: () => {},
      runNativeMiaiReview: (cbId: string, modelId: string, bot: string) => {
        calls.push(`review:${modelId}:${bot}`);
        queueMicrotask(() => {
          (win.__paipuNativeChunk as (id: string, s: string) => void)(
            cbId,
            JSON.stringify({
              roundIdx: 0,
              seat: 0,
              steps: [{ ev_idx: 1, step: makeSampleStep('7m') }],
            }),
          );
          (win.__paipuNativeProgress as (id: string, s: string) => void)(
            cbId,
            JSON.stringify({ completed: 1, total: 1, detail: 'Miai B · NEON 4T · 1/1 완료' }),
          );
          (win.__paipuNativeResolve as (id: string, s: string) => void)(
            cbId,
            JSON.stringify({ ok: true, threads: 4 }),
          );
        });
      },
      runNativeMiaiWhatIf: (cbId: string, modelId: string, seat: number, _east: boolean, bot: string) => {
        calls.push(`whatif:${modelId}:${seat}:${bot}`);
        queueMicrotask(() => {
          (win.__paipuNativeResolve as (id: string, s: string) => void)(
            cbId,
            JSON.stringify({ ok: true, step: makeSampleStep('7m') }),
          );
        });
      },
    };
    (globalThis as Record<string, unknown>).window = win;

    const rev = await runMiaiReview({
      paipu: SAMPLE_PAIPU,
      modelId: 'miai-4p-2613',
      modelBytes: new Uint8Array([1, 2, 3, 4]),
      bot: 'B',
      modelVersion: 'miai-b',
      seatsToAnalyze: [0],
      backend: 'auto',
    });

    expect(calls).toContain('review:miai-4p-2613:B');
    expect(rev.backend_used).toBe('android-native-neon');
    expect(rev.rounds[0].decisions).toHaveLength(1);
    expect(rev.rounds[0].decisions[0].best).toBe('7m');
    expect(rev.rounds[0].decisions[0].actual).toBe('9m');
    expect(rev.rounds[0].decisions[0].actual_rank).toBe(2);
    expect(rev.rounds[0].decisions[0].miai_defense).toBeDefined();

    const wi = await runMiaiWhatIf(
      {
        events: SAMPLE_PAIPU.rounds[0].events,
        seat: 0,
        step_idx: 2,
        model_version: 'miai-b',
        mode: '4p',
        round_type: 1,
      },
      new Uint8Array([1, 2, 3, 4]),
      'B',
      'miai-4p-2613',
    );
    expect(calls).toContain('whatif:miai-4p-2613:0:B');
    expect(wi.ok).toBe(true);
    expect(wi.best).toBe('7m');
    expect(wi.candidates.length).toBeGreaterThan(0);
  });

  it('routes runMiaiReview through Windows Desktop Tauri native engine when __TAURI_INTERNALS__ is present', async () => {
    const listeners = new Map<string, (ev: { payload: unknown }) => void>();
    let nextCb = 1;
    const cbRegistry = new Map<number, (ev: { payload: unknown }) => void>();
    const invoked: string[] = [];

    const win: Record<string, unknown> = {
      location: { origin: 'http://tauri.localhost' },
      fetch: async () => new Response('ok'),
      __TAURI_INTERNALS__: {
        transformCallback: (fn: (ev: { payload: unknown }) => void) => {
          const id = nextCb++;
          cbRegistry.set(id, fn);
          return id;
        },
        invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
          invoked.push(cmd);
          if (cmd === 'plugin:event|listen') {
            const cb = cbRegistry.get(Number(args.handler));
            if (cb) listeners.set(String(args.event), cb);
            return 0;
          }
          if (cmd === 'desktop_get_app_info') {
            return {
              versionName: '1.0.0',
              versionCode: 0,
              platform: 'windows',
              nativeEngine: true,
              mikiriNativeEngine: true,
              cpuIsa: 'AVX2',
              logicalCores: 16,
            };
          }
          if (cmd === 'desktop_consume_pending_auth') return '';
          if (cmd === 'desktop_read_clipboard_text') {
            return args.maxChars === 2048
              ? 'https://mahjongsoul.game.yo-star.com/?paipu=260101-12345678-1234-1234-1234-1234567890ab'
              : 'full-clipboard-text';
          }
          if (cmd === 'desktop_has_native_model') return true;
          if (cmd === 'desktop_run_native_miai_review') {
            const cbId = String(args.cbId || '');
            listeners.get('paipu-native-chunk')?.({
              payload: { cbId, roundIdx: 0, seat: 0, steps: [{ ev_idx: 1, step: makeSampleStep('7m') }] },
            });
            listeners.get('paipu-native-progress')?.({
              payload: { cbId, completed: 1, total: 1, detail: 'Miai B · AVX2 8T · 1/1 완료' },
            });
            return { ok: true, threads: 8, isa: 'AVX2' };
          }
          return null;
        },
      },
    };
    (globalThis as Record<string, unknown>).window = win;

    const { initDesktopBridge, readDesktopClipboardText } = await import('../src/native/desktopBridge.ts');
    const { registerNativeFocusHandler } = await import('../src/native/androidBridge.ts');
    await initDesktopBridge();

    let focusEvents = 0;
    const unsubFocus = registerNativeFocusHandler(() => {
      focusEvents++;
    });
    listeners.get('paipu-native-focus')?.({ payload: null });
    unsubFocus();
    expect(focusEvents).toBe(1);

    expect(await readDesktopClipboardText(2048)).toBe(
      'https://mahjongsoul.game.yo-star.com/?paipu=260101-12345678-1234-1234-1234-1234567890ab',
    );
    expect(await readDesktopClipboardText()).toBe('full-clipboard-text');

    const rev = await runMiaiReview({
      paipu: SAMPLE_PAIPU,
      modelId: 'miai-4p-2613',
      modelBytes: new Uint8Array([1, 2, 3, 4]),
      bot: 'B',
      modelVersion: 'miai-b',
      seatsToAnalyze: [0],
      backend: 'auto',
    });

    expect(invoked).toContain('desktop_run_native_miai_review');
    expect(rev.backend_used).toBe('windows-native-avx2');
    expect(rev.rounds[0].decisions).toHaveLength(1);
    expect(rev.rounds[0].decisions[0].best).toBe('7m');
  });
});
