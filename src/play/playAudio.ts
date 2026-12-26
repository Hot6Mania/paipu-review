/**
 * Live AI Play audio engine:
 *  - Crisp Web Audio API synthesized Mahjong tile clack / riichi-stick / heavy meld slam SFX
 *  - Preloaded Japanese voice calls (`riichi`, `chi`, `pon`, `kan`, `ron`, `tsumo`, `kita`)
 *    with natural 260ms warm studio room ambience tail
 *  - Independent persistent volume & mute toggles for SFX (효과음) and Voice (음성)
 */

export type PlayVoiceKind = 'riichi' | 'chi' | 'pon' | 'kan' | 'ron' | 'tsumo' | 'kita';

const SFX_VOL_KEY = 'pr_play_sfx_vol_v1';
const SFX_MUTE_KEY = 'pr_play_sfx_muted_v1';
const VOICE_VOL_KEY = 'pr_play_voice_vol_v1';
const VOICE_MUTE_KEY = 'pr_play_voice_muted_v1';
const LEGACY_VOL_KEY = 'pr_play_volume_v1';
const LEGACY_MUTE_KEY = 'pr_play_muted_v1';

class LivePlayAudioEngine {
  private ctx: AudioContext | null = null;
  private sfxVolume = 0.85;
  private sfxMuted = false;
  private voiceVolume = 0.85;
  private voiceMuted = false;
  private voiceBuffers = new Map<PlayVoiceKind, AudioBuffer>();
  private loadingPromises = new Map<PlayVoiceKind, Promise<AudioBuffer | null>>();

  constructor() {
    try {
      const legacyVol = Number(localStorage.getItem(LEGACY_VOL_KEY));
      const fallbackVol = Number.isFinite(legacyVol) && legacyVol > 0 && legacyVol <= 1 ? legacyVol : 0.85;
      const legacyMuted = localStorage.getItem(LEGACY_MUTE_KEY) === '1';

      const sv = localStorage.getItem(SFX_VOL_KEY);
      if (sv !== null) {
        const n = Number(sv);
        if (Number.isFinite(n) && n >= 0 && n <= 1) this.sfxVolume = n;
      } else {
        this.sfxVolume = fallbackVol;
      }
      const sm = localStorage.getItem(SFX_MUTE_KEY);
      this.sfxMuted = sm !== null ? sm === '1' : legacyMuted;

      const vv = localStorage.getItem(VOICE_VOL_KEY);
      if (vv !== null) {
        const n = Number(vv);
        if (Number.isFinite(n) && n >= 0 && n <= 1) this.voiceVolume = n;
      } else {
        this.voiceVolume = fallbackVol;
      }
      const vm = localStorage.getItem(VOICE_MUTE_KEY);
      this.voiceMuted = vm !== null ? vm === '1' : legacyMuted;
    } catch {
      // ignore storage errors
    }
  }

  getSfxVolume(): number {
    return this.sfxVolume;
  }
  isSfxMuted(): boolean {
    return this.sfxMuted;
  }
  setSfxVolume(v: number): void {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0.85));
    this.sfxVolume = Math.round(clamped * 100) / 100;
    try {
      localStorage.setItem(SFX_VOL_KEY, String(this.sfxVolume));
    } catch {
      // ignore
    }
  }
  setSfxMuted(m: boolean): void {
    this.sfxMuted = Boolean(m);
    try {
      localStorage.setItem(SFX_MUTE_KEY, this.sfxMuted ? '1' : '0');
    } catch {
      // ignore
    }
  }
  toggleSfxMute(): boolean {
    this.setSfxMuted(!this.sfxMuted);
    return this.sfxMuted;
  }

  getVoiceVolume(): number {
    return this.voiceVolume;
  }
  isVoiceMuted(): boolean {
    return this.voiceMuted;
  }
  setVoiceVolume(v: number): void {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0.85));
    this.voiceVolume = Math.round(clamped * 100) / 100;
    try {
      localStorage.setItem(VOICE_VOL_KEY, String(this.voiceVolume));
    } catch {
      // ignore
    }
  }
  setVoiceMuted(m: boolean): void {
    this.voiceMuted = Boolean(m);
    try {
      localStorage.setItem(VOICE_MUTE_KEY, this.voiceMuted ? '1' : '0');
    } catch {
      // ignore
    }
  }
  toggleVoiceMute(): boolean {
    this.setVoiceMuted(!this.voiceMuted);
    return this.voiceMuted;
  }

  // Master helpers for single-icon corner toggle
  isAllMuted(): boolean {
    return this.sfxMuted && this.voiceMuted;
  }
  toggleAllMute(): boolean {
    const nextMuted = !(this.sfxMuted && this.voiceMuted);
    this.setSfxMuted(nextMuted);
    this.setVoiceMuted(nextMuted);
    return nextMuted;
  }

  private effectiveSfxVolume(): number {
    return this.sfxMuted ? 0 : this.sfxVolume;
  }
  private effectiveVoiceVolume(): number {
    return this.voiceMuted ? 0 : this.voiceVolume;
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      try {
        this.ctx = new AudioCtx();
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private playClackAt(ctx: AudioContext, master: GainNode, t: number, pitchMul: number, gainMul: number): void {
    // 1) Crisp tile surface click (short bandpass noise burst)
    const dur = 0.048;
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.008));
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 2750 * pitchMul;
    bp.Q.value = 2.4;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.85 * gainMul, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + dur);
    noise.connect(bp);
    bp.connect(ng);
    ng.connect(master);
    noise.start(t);

    // 2) Tile ivory/bamboo body knock
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1180 * pitchMul, t);
    osc.frequency.exponentialRampToValueAtTime(340 * pitchMul, t + 0.032);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.55 * gainMul, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.038);
    osc.connect(og);
    og.connect(master);
    osc.start(t);
    osc.stop(t + 0.042);

    // 3) Soft mat thud
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(195 * pitchMul, t);
    sub.frequency.exponentialRampToValueAtTime(85, t + 0.04);
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.4 * gainMul, t);
    sg.gain.exponentialRampToValueAtTime(0.001, t + 0.045);
    sub.connect(sg);
    sg.connect(master);
    sub.start(t);
    sub.stop(t + 0.05);
  }

  playTileDiscard(isRiichi = false): void {
    const vol = this.effectiveSfxVolume();
    if (vol <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = vol;
    master.connect(ctx.destination);

    const jitter = 0.96 + Math.random() * 0.08;
    if (isRiichi) {
      this.playClackAt(ctx, master, now, 1.06, 1.15);
      // Subtle 1000-point riichi stick clink
      const stick = ctx.createOscillator();
      stick.type = 'sine';
      stick.frequency.setValueAtTime(3400, now + 0.09);
      stick.frequency.exponentialRampToValueAtTime(2900, now + 0.16);
      const stg = ctx.createGain();
      stg.gain.setValueAtTime(0.18, now + 0.09);
      stg.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
      stick.connect(stg);
      stg.connect(master);
      stick.start(now + 0.09);
      stick.stop(now + 0.18);
    } else {
      this.playClackAt(ctx, master, now, jitter, 0.9);
    }
  }

  playCallSnap(): void {
    const vol = this.effectiveSfxVolume();
    if (vol <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = vol;
    master.connect(ctx.destination);

    // Single decisive heavy tile slam ("탁!") with crisp ceramic crack + deep table punch
    this.playClackAt(ctx, master, now, 0.92, 1.35);

    const crackDur = 0.032;
    const crackLen = Math.max(1, Math.floor(ctx.sampleRate * crackDur));
    const crackBuf = ctx.createBuffer(1, crackLen, ctx.sampleRate);
    const crackData = crackBuf.getChannelData(0);
    for (let i = 0; i < crackLen; i++) {
      crackData[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.0045));
    }
    const crack = ctx.createBufferSource();
    crack.buffer = crackBuf;
    const hp = ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.value = 3400;
    hp.Q.value = 1.6;
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(1.15, now);
    cg.gain.exponentialRampToValueAtTime(0.001, now + crackDur);
    crack.connect(hp);
    hp.connect(cg);
    cg.connect(master);
    crack.start(now);

    const punch = ctx.createOscillator();
    punch.type = 'sine';
    punch.frequency.setValueAtTime(165, now);
    punch.frequency.exponentialRampToValueAtTime(52, now + 0.075);
    const pg = ctx.createGain();
    pg.gain.setValueAtTime(0.95, now);
    pg.gain.exponentialRampToValueAtTime(0.001, now + 0.085);
    punch.connect(pg);
    pg.connect(master);
    punch.start(now);
    punch.stop(now + 0.09);
  }

  preloadVoices(): void {
    const kinds: PlayVoiceKind[] = ['riichi', 'chi', 'pon', 'kan', 'ron', 'tsumo', 'kita'];
    for (const k of kinds) {
      void this.loadVoiceBuffer(k);
    }
  }

  private loadVoiceBuffer(kind: PlayVoiceKind): Promise<AudioBuffer | null> {
    const cached = this.voiceBuffers.get(kind);
    if (cached) return Promise.resolve(cached);
    const inflight = this.loadingPromises.get(kind);
    if (inflight) return inflight;

    const ctx = this.ensureContext();
    if (!ctx) return Promise.resolve(null);

    const p = (async (): Promise<AudioBuffer | null> => {
      try {
        const resp = await fetch(`/audio/voices/${kind}.wav`);
        if (!resp.ok) return null;
        const ct = (resp.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('text/html')) return null;
        const arr = await resp.arrayBuffer();
        const decoded = await ctx.decodeAudioData(arr);
        this.voiceBuffers.set(kind, decoded);
        return decoded;
      } catch {
        return null;
      } finally {
        this.loadingPromises.delete(kind);
      }
    })();

    this.loadingPromises.set(kind, p);
    return p;
  }

  private playVoiceBuffer(ctx: AudioContext, buf: AudioBuffer, vol: number): void {
    const startNow = () => {
      const src = ctx.createBufferSource();
      src.buffer = buf;

      const dry = ctx.createGain();
      dry.gain.value = vol;
      src.connect(dry);
      dry.connect(ctx.destination);

      src.start();
    };
    if (ctx.state === 'suspended') {
      void ctx.resume().then(startNow).catch(() => {});
    } else {
      startNow();
    }
  }

  playVoice(kind: PlayVoiceKind): void {
    const vol = this.effectiveVoiceVolume();
    if (vol <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const cached = this.voiceBuffers.get(kind);
    if (cached) {
      this.playVoiceBuffer(ctx, cached, vol);
      return;
    }

    void this.loadVoiceBuffer(kind).then((buf) => {
      if (!buf) return;
      const curVol = this.effectiveVoiceVolume();
      if (curVol <= 0.001) return;
      const c = this.ensureContext();
      if (!c) return;
      this.playVoiceBuffer(c, buf, curVol);
    });
  }
}

export const playAudio = new LivePlayAudioEngine();
