import { beforeEach, describe, expect, it } from 'vitest';
import { LivePlayAudioEngine } from '../src/play/playAudio.ts';

function makeMockStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  };
}

describe('LivePlayAudioEngine master volume', () => {
  beforeEach(() => {
    (globalThis as unknown as { localStorage: ReturnType<typeof makeMockStorage> }).localStorage =
      makeMockStorage();
  });

  it('defaults to 100% unmuted master volume and persists changes', () => {
    const engine = new LivePlayAudioEngine();
    expect(engine.getMasterVolume()).toBe(1);
    expect(engine.isMasterMuted()).toBe(false);
    expect(engine.isAllMuted()).toBe(false);

    engine.setMasterVolume(0.45);
    engine.setMasterMuted(true);

    const reloaded = new LivePlayAudioEngine();
    expect(reloaded.getMasterVolume()).toBe(0.45);
    expect(reloaded.isMasterMuted()).toBe(true);
    expect(reloaded.isAllMuted()).toBe(true);
  });

  it('clamps master volume to [0, 1]', () => {
    const engine = new LivePlayAudioEngine();
    engine.setMasterVolume(1.8);
    expect(engine.getMasterVolume()).toBe(1);
    engine.setMasterVolume(-0.3);
    expect(engine.getMasterVolume()).toBe(0);
    engine.setMasterVolume(Number.NaN);
    expect(engine.getMasterVolume()).toBe(1);
  });

  it('preserves individual sfx/voice mute states when toggling master mute', () => {
    const engine = new LivePlayAudioEngine();
    engine.setVoiceMuted(true);
    engine.setSfxMuted(false);

    expect(engine.toggleMasterMute()).toBe(true);
    expect(engine.isMasterMuted()).toBe(true);
    expect(engine.isSfxMuted()).toBe(false);
    expect(engine.isVoiceMuted()).toBe(true);

    expect(engine.toggleMasterMute()).toBe(false);
    expect(engine.isMasterMuted()).toBe(false);
    expect(engine.isSfxMuted()).toBe(false);
    expect(engine.isVoiceMuted()).toBe(true);
  });

  it('restores sound when unmuting from 0% master volume or when both sub-channels were muted', () => {
    const engine = new LivePlayAudioEngine();
    engine.setMasterVolume(0);
    expect(engine.toggleMasterMute()).toBe(false);
    expect(engine.isMasterMuted()).toBe(false);
    expect(engine.getMasterVolume()).toBe(0.85);

    engine.setSfxMuted(true);
    engine.setVoiceMuted(true);
    expect(engine.isAllMuted()).toBe(true);
    expect(engine.toggleMasterMute()).toBe(false);
    expect(engine.isMasterMuted()).toBe(false);
    expect(engine.isSfxMuted()).toBe(false);
    expect(engine.isVoiceMuted()).toBe(false);
  });

  it('scales effective SFX gain by master volume', () => {
    const createdGains: Array<{ gain: { value: number } }> = [];
    class FakeAudioContext {
      sampleRate = 44100;
      currentTime = 0;
      state = 'running';
      destination = {};
      createGain() {
        const g = {
          gain: {
            value: 1,
            setValueAtTime() {},
            linearRampToValueAtTime() {},
            exponentialRampToValueAtTime() {},
          },
          connect() {},
        };
        createdGains.push(g);
        return g;
      }
      createBuffer(_ch: number, len: number) {
        const arr = new Float32Array(len);
        return { getChannelData: () => arr };
      }
      createBufferSource() {
        return { buffer: null, connect() {}, start() {} };
      }
      createBiquadFilter() {
        return { type: '', frequency: { value: 0 }, Q: { value: 0 }, connect() {} };
      }
      createOscillator() {
        return {
          type: '',
          frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
          connect() {},
          start() {},
          stop() {},
        };
      }
      resume() {
        return Promise.resolve();
      }
    }

    const prevWindow = (globalThis as unknown as { window?: unknown }).window;
    (globalThis as unknown as { window: { AudioContext: typeof FakeAudioContext } }).window = {
      AudioContext: FakeAudioContext,
    };
    try {
      const engine = new LivePlayAudioEngine();
      engine.setMasterVolume(0.5);
      engine.setSfxVolume(0.8);
      engine.setChannelPrefs({ tileEnabled: true, tileVolume: 1 });
      engine.playTileDiscard(false);

      expect(createdGains.length).toBeGreaterThan(0);
      expect(createdGains[0].gain.value).toBeCloseTo(0.4, 5);

      createdGains.length = 0;
      engine.setMasterMuted(true);
      engine.playTileDiscard(false);
      expect(createdGains.length).toBe(0);
    } finally {
      (globalThis as unknown as { window?: unknown }).window = prevWindow;
    }
  });
});
