/**
 * Live AI Play audio engine:
 *  - Crisp Web Audio API synthesized Mahjong tile clack / riichi-stick / heavy meld slam SFX
 *  - Preloaded Japanese voice calls (`riichi`, `chi`, `pon`, `kan`, `ron`, `tsumo`, `kita`)
 *    with natural 260ms warm studio room ambience tail
 *  - Independent persistent Master, SFX (효과음), and Voice (음성) volumes & mute toggles
 */

export type PlayVoiceKind = 'riichi' | 'chi' | 'pon' | 'kan' | 'ron' | 'tsumo' | 'kita';

const MASTER_VOL_KEY = 'pr_play_master_vol_v1';
const MASTER_MUTE_KEY = 'pr_play_master_muted_v1';
const SFX_VOL_KEY = 'pr_play_sfx_vol_v1';
const SFX_MUTE_KEY = 'pr_play_sfx_muted_v1';
const VOICE_VOL_KEY = 'pr_play_voice_vol_v1';
const VOICE_MUTE_KEY = 'pr_play_voice_muted_v1';
const LEGACY_VOL_KEY = 'pr_play_volume_v1';
const LEGACY_MUTE_KEY = 'pr_play_muted_v1';
const AUDIO_CHANNELS_KEY = 'pr_play_audio_channels_v1';

export interface PlayAudioChannelPrefs {
  tileEnabled: boolean;
  tileVolume: number;
  callPromptEnabled: boolean;
  callPromptVolume: number;
  coachMatchEnabled: boolean;
  coachMatchVolume: number;
  coachBlunderEnabled: boolean;
  coachBlunderVolume: number;
}

const DEFAULT_AUDIO_CHANNELS: PlayAudioChannelPrefs = {
  tileEnabled: true,
  tileVolume: 1.0,
  callPromptEnabled: true,
  callPromptVolume: 0.9,
  coachMatchEnabled: false, // Off by default; turns on ascending quiz-style combo chime when enabled
  coachMatchVolume: 0.75,
  coachBlunderEnabled: true,
  coachBlunderVolume: 0.85,
};

export class LivePlayAudioEngine {
  private ctx: AudioContext | null = null;
  private masterVolume = 1.0;
  private masterMuted = false;
  private sfxVolume = 0.85;
  private sfxMuted = false;
  private voiceVolume = 0.85;
  private voiceMuted = false;
  private channels: PlayAudioChannelPrefs = { ...DEFAULT_AUDIO_CHANNELS };
  private voiceBuffers = new Map<PlayVoiceKind, AudioBuffer>();
  private loadingPromises = new Map<PlayVoiceKind, Promise<AudioBuffer | null>>();

  constructor() {
    try {
      const legacyVol = Number(localStorage.getItem(LEGACY_VOL_KEY));
      const fallbackVol = Number.isFinite(legacyVol) && legacyVol > 0 && legacyVol <= 1 ? legacyVol : 0.85;
      const legacyMuted = localStorage.getItem(LEGACY_MUTE_KEY) === '1';

      const mv = localStorage.getItem(MASTER_VOL_KEY);
      if (mv !== null) {
        const n = Number(mv);
        if (Number.isFinite(n) && n >= 0 && n <= 1) this.masterVolume = Math.round(n * 100) / 100;
      }
      const mm = localStorage.getItem(MASTER_MUTE_KEY);
      this.masterMuted = mm === '1';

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

      const rawCh = localStorage.getItem(AUDIO_CHANNELS_KEY);
      if (rawCh) {
        const parsed = JSON.parse(rawCh) as Partial<PlayAudioChannelPrefs>;
        if (parsed && typeof parsed === 'object') {
          const clamp = (v: unknown, fb: number) => {
            const n = Number(v);
            return Number.isFinite(n) && n >= 0 && n <= 1 ? Math.round(n * 100) / 100 : fb;
          };
          this.channels = {
            tileEnabled: typeof parsed.tileEnabled === 'boolean' ? parsed.tileEnabled : DEFAULT_AUDIO_CHANNELS.tileEnabled,
            tileVolume: clamp(parsed.tileVolume, DEFAULT_AUDIO_CHANNELS.tileVolume),
            callPromptEnabled: typeof parsed.callPromptEnabled === 'boolean' ? parsed.callPromptEnabled : DEFAULT_AUDIO_CHANNELS.callPromptEnabled,
            callPromptVolume: clamp(parsed.callPromptVolume, DEFAULT_AUDIO_CHANNELS.callPromptVolume),
            coachMatchEnabled: typeof parsed.coachMatchEnabled === 'boolean' ? parsed.coachMatchEnabled : DEFAULT_AUDIO_CHANNELS.coachMatchEnabled,
            coachMatchVolume: clamp(parsed.coachMatchVolume, DEFAULT_AUDIO_CHANNELS.coachMatchVolume),
            coachBlunderEnabled: typeof parsed.coachBlunderEnabled === 'boolean' ? parsed.coachBlunderEnabled : DEFAULT_AUDIO_CHANNELS.coachBlunderEnabled,
            coachBlunderVolume: clamp(parsed.coachBlunderVolume, DEFAULT_AUDIO_CHANNELS.coachBlunderVolume),
          };
        }
      }
    } catch {
      // ignore storage errors
    }
  }

  getChannelPrefs(): PlayAudioChannelPrefs {
    return { ...this.channels };
  }

  setChannelPrefs(patch: Partial<PlayAudioChannelPrefs>): PlayAudioChannelPrefs {
    const clamp = (v: number) => Math.round(Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0.85)) * 100) / 100;
    if (typeof patch.tileEnabled === 'boolean') this.channels.tileEnabled = patch.tileEnabled;
    if (typeof patch.tileVolume === 'number') this.channels.tileVolume = clamp(patch.tileVolume);
    if (typeof patch.callPromptEnabled === 'boolean') this.channels.callPromptEnabled = patch.callPromptEnabled;
    if (typeof patch.callPromptVolume === 'number') this.channels.callPromptVolume = clamp(patch.callPromptVolume);
    if (typeof patch.coachMatchEnabled === 'boolean') this.channels.coachMatchEnabled = patch.coachMatchEnabled;
    if (typeof patch.coachMatchVolume === 'number') this.channels.coachMatchVolume = clamp(patch.coachMatchVolume);
    if (typeof patch.coachBlunderEnabled === 'boolean') this.channels.coachBlunderEnabled = patch.coachBlunderEnabled;
    if (typeof patch.coachBlunderVolume === 'number') this.channels.coachBlunderVolume = clamp(patch.coachBlunderVolume);
    try {
      localStorage.setItem(AUDIO_CHANNELS_KEY, JSON.stringify(this.channels));
    } catch {
      // ignore
    }
    return this.getChannelPrefs();
  }

  resetChannelPrefs(): PlayAudioChannelPrefs {
    this.channels = { ...DEFAULT_AUDIO_CHANNELS };
    try {
      localStorage.removeItem(AUDIO_CHANNELS_KEY);
    } catch {
      // ignore
    }
    return this.getChannelPrefs();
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

  getMasterVolume(): number {
    return this.masterVolume;
  }
  isMasterMuted(): boolean {
    return this.masterMuted;
  }
  setMasterVolume(v: number): void {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(v) ? v : 1.0));
    this.masterVolume = Math.round(clamped * 100) / 100;
    try {
      localStorage.setItem(MASTER_VOL_KEY, String(this.masterVolume));
    } catch {
      // ignore
    }
  }
  setMasterMuted(m: boolean): void {
    this.masterMuted = Boolean(m);
    try {
      localStorage.setItem(MASTER_MUTE_KEY, this.masterMuted ? '1' : '0');
    } catch {
      // ignore
    }
  }
  toggleMasterMute(): boolean {
    if (this.isAllMuted() || Math.round(this.masterVolume * 100) === 0) {
      this.setMasterMuted(false);
      if (Math.round(this.masterVolume * 100) === 0) {
        this.setMasterVolume(0.85);
      }
      if (this.sfxMuted && this.voiceMuted) {
        this.setSfxMuted(false);
        this.setVoiceMuted(false);
      }
      return false;
    }
    this.setMasterMuted(true);
    return true;
  }

  // Master helpers for single-icon corner toggle
  isAllMuted(): boolean {
    return this.masterMuted || (this.sfxMuted && this.voiceMuted);
  }
  toggleAllMute(): boolean {
    return this.toggleMasterMute();
  }

  private effectiveMasterVolume(): number {
    return this.masterMuted ? 0 : this.masterVolume;
  }
  private effectiveSfxVolume(): number {
    return this.effectiveMasterVolume() * (this.sfxMuted ? 0 : this.sfxVolume);
  }
  private effectiveVoiceVolume(): number {
    return this.effectiveMasterVolume() * (this.voiceMuted ? 0 : this.voiceVolume);
  }
  private previewSfxBase(): number {
    const m = this.masterMuted || this.masterVolume <= 0.001 ? 0.5 : this.masterVolume;
    const s = this.sfxMuted || this.sfxVolume <= 0.001 ? 0.5 : this.sfxVolume;
    return m * s;
  }
  private previewVoiceBase(): number {
    const m = this.masterMuted || this.masterVolume <= 0.001 ? 0.5 : this.masterVolume;
    const v = this.voiceMuted || this.voiceVolume <= 0.001 ? 0.5 : this.voiceVolume;
    return m * v;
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

  private lastDiscardVariant = -1;

  private playClackAt(
    ctx: AudioContext,
    master: GainNode,
    t: number,
    pitchMul: number,
    gainMul: number,
    opts?: { bpFreq?: number; bodyFreq?: number; subFreq?: number; noiseDecay?: number },
  ): void {
    // 1) Crisp tile surface click (short bandpass noise burst)
    const dur = 0.05;
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    const decay = opts?.noiseDecay ?? 0.008;
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * decay));
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = (opts?.bpFreq ?? 2750) * pitchMul;
    bp.Q.value = 2.3;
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
    const bodyStart = (opts?.bodyFreq ?? 1180) * pitchMul;
    osc.frequency.setValueAtTime(bodyStart, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(180, bodyStart * 0.29), t + 0.032);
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
    sub.frequency.setValueAtTime((opts?.subFreq ?? 195) * pitchMul, t);
    sub.frequency.exponentialRampToValueAtTime(82, t + 0.042);
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.4 * gainMul, t);
    sg.gain.exponentialRampToValueAtTime(0.001, t + 0.048);
    sub.connect(sg);
    sg.connect(master);
    sub.start(t);
    sub.stop(t + 0.052);
  }

  playTileDiscard(isRiichi = false, forcePreview = false): void {
    if (!forcePreview && !this.channels.tileEnabled) return;
    const base = forcePreview ? this.previewSfxBase() : this.effectiveSfxVolume();
    const vol = base * this.channels.tileVolume;
    if (vol <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = vol;
    master.connect(ctx.destination);

    if (isRiichi) {
      // Decisive heavy riichi tile slam ("탁!!") with hard tabletop impact + riichi tenbo clink
      this.playClackAt(ctx, master, now, 0.94, 1.48, {
        bpFreq: 3150,
        bodyFreq: 1320,
        subFreq: 210,
        noiseDecay: 0.0065,
      });

      // Sharp ceramic snap transient
      const snapDur = 0.038;
      const snapLen = Math.max(1, Math.floor(ctx.sampleRate * snapDur));
      const snapBuf = ctx.createBuffer(1, snapLen, ctx.sampleRate);
      const snapData = snapBuf.getChannelData(0);
      for (let i = 0; i < snapLen; i++) {
        snapData[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.0042));
      }
      const snap = ctx.createBufferSource();
      snap.buffer = snapBuf;
      const snapBp = ctx.createBiquadFilter();
      snapBp.type = 'bandpass';
      snapBp.frequency.value = 3850;
      snapBp.Q.value = 1.4;
      const snapGain = ctx.createGain();
      snapGain.gain.setValueAtTime(1.3, now);
      snapGain.gain.exponentialRampToValueAtTime(0.001, now + snapDur);
      snap.connect(snapBp);
      snapBp.connect(snapGain);
      snapGain.connect(master);
      snap.start(now);

      // Heavy low-end table slam punch
      const slam = ctx.createOscillator();
      slam.type = 'sine';
      slam.frequency.setValueAtTime(188, now);
      slam.frequency.exponentialRampToValueAtTime(42, now + 0.095);
      const slamGain = ctx.createGain();
      slamGain.gain.setValueAtTime(1.25, now);
      slamGain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
      slam.connect(slamGain);
      slamGain.connect(master);
      slam.start(now);
      slam.stop(now + 0.115);

      // Short wooden table resonance body
      const woodDur = 0.085;
      const woodLen = Math.max(1, Math.floor(ctx.sampleRate * woodDur));
      const woodBuf = ctx.createBuffer(1, woodLen, ctx.sampleRate);
      const woodData = woodBuf.getChannelData(0);
      for (let i = 0; i < woodLen; i++) {
        woodData[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.022));
      }
      const wood = ctx.createBufferSource();
      wood.buffer = woodBuf;
      const woodLp = ctx.createBiquadFilter();
      woodLp.type = 'bandpass';
      woodLp.frequency.value = 580;
      woodLp.Q.value = 1.8;
      const woodGain = ctx.createGain();
      woodGain.gain.setValueAtTime(0.55, now + 0.004);
      woodGain.gain.exponentialRampToValueAtTime(0.001, now + woodDur);
      wood.connect(woodLp);
      woodLp.connect(woodGain);
      woodGain.connect(master);
      wood.start(now + 0.004);

      // Crisp 1000-point riichi tenbo stick clink right after the slam
      const stick = ctx.createOscillator();
      stick.type = 'sine';
      stick.frequency.setValueAtTime(3550, now + 0.105);
      stick.frequency.exponentialRampToValueAtTime(2880, now + 0.185);
      const stg = ctx.createGain();
      stg.gain.setValueAtTime(0.2, now + 0.105);
      stg.gain.exponentialRampToValueAtTime(0.001, now + 0.195);
      stick.connect(stg);
      stg.connect(master);
      stick.start(now + 0.105);
      stick.stop(now + 0.2);
      return;
    }

    // 6 subtle natural tile-clack variations so consecutive discards never sound mechanical
    const variants: Array<{ pitch: number; bp: number; body: number; sub: number; decay: number }> = [
      { pitch: 0.95, bp: 2620, body: 1120, sub: 185, decay: 0.0082 },
      { pitch: 1.0, bp: 2780, body: 1190, sub: 196, decay: 0.0076 },
      { pitch: 1.04, bp: 2910, body: 1245, sub: 204, decay: 0.0072 },
      { pitch: 0.97, bp: 2700, body: 1150, sub: 190, decay: 0.0085 },
      { pitch: 1.02, bp: 2840, body: 1215, sub: 200, decay: 0.0078 },
      { pitch: 0.93, bp: 2560, body: 1095, sub: 182, decay: 0.0088 },
    ];
    let idx = Math.floor(Math.random() * variants.length);
    if (idx === this.lastDiscardVariant) idx = (idx + 1) % variants.length;
    this.lastDiscardVariant = idx;
    const v = variants[idx];
    const fineJitter = 0.985 + Math.random() * 0.03;
    this.playClackAt(ctx, master, now, v.pitch * fineJitter, 0.9, {
      bpFreq: v.bp,
      bodyFreq: v.body,
      subFreq: v.sub,
      noiseDecay: v.decay,
    });
  }

  playCallSnap(): void {
    if (!this.channels.tileEnabled) return;
    const vol = this.effectiveSfxVolume() * this.channels.tileVolume;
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

  /**
   * Visceral Hora (Ron / Tsumo) impact sound:
   *  - Heavy winning tile slam ("탁!!") + deep taiko sub-bass punch
   *  - Rapid hand-open cascade ("촤르르")
   *  - Dramatic Ron tension sting / Tsumo chime (richer harmonics on Mangan+)
   */
  playHoraImpact(kind: 'tsumo' | 'ron', isBigHand = false): void {
    const vol = this.effectiveSfxVolume();
    if (vol <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = vol;
    master.connect(ctx.destination);

    // 1) Heavy decisive tile slam synced with tile drop
    const slamAt = now + 0.04;
    this.playClackAt(ctx, master, slamAt, kind === 'ron' ? 0.88 : 0.96, isBigHand ? 1.65 : 1.45, {
      bpFreq: 3350,
      bodyFreq: 1380,
      subFreq: 215,
      noiseDecay: 0.007,
    });

    // 2) Deep taiko / bass impact punch
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(kind === 'ron' ? 195 : 175, slamAt);
    sub.frequency.exponentialRampToValueAtTime(36, slamAt + (isBigHand ? 0.28 : 0.19));
    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(isBigHand ? 1.45 : 1.15, slamAt);
    subGain.gain.exponentialRampToValueAtTime(0.001, slamAt + (isBigHand ? 0.3 : 0.21));
    sub.connect(subGain);
    subGain.connect(master);
    sub.start(slamAt);
    sub.stop(slamAt + 0.32);

    // 3) Burst noise crack for tactile punch
    const crackDur = 0.065;
    const crackLen = Math.max(1, Math.floor(ctx.sampleRate * crackDur));
    const crackBuf = ctx.createBuffer(1, crackLen, ctx.sampleRate);
    const crackData = crackBuf.getChannelData(0);
    for (let i = 0; i < crackLen; i++) {
      crackData[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.011));
    }
    const crack = ctx.createBufferSource();
    crack.buffer = crackBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = kind === 'ron' ? 2400 : 3100;
    bp.Q.value = 1.2;
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(isBigHand ? 1.25 : 0.95, slamAt);
    cg.gain.exponentialRampToValueAtTime(0.001, slamAt + crackDur);
    crack.connect(bp);
    bp.connect(cg);
    cg.connect(master);
    crack.start(slamAt);

    // 4) Hand-open tile cascade ("촤르르")
    [0.14, 0.185, 0.23].forEach((offset, idx) => {
      this.playClackAt(ctx, master, now + offset, 1.02 + idx * 0.04, 0.45, {
        bpFreq: 2500,
        bodyFreq: 1050,
        subFreq: 160,
        noiseDecay: 0.006,
      });
    });

    // 5) Dramatic tonal sting / metallic resonance
    const notes =
      kind === 'ron'
        ? isBigHand
          ? [293.66, 440, 587.33, 880] // D4, A4, D5, A5 (dramatic power fifth)
          : [440, 587.33]
        : isBigHand
          ? [440, 554.37, 659.25, 880] // A4, C#5, E5, A5 (bright triumphant chord)
          : [440, 659.25, 880];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      osc.type = idx === 0 ? 'triangle' : 'sine';
      const t0 = slamAt + (kind === 'tsumo' ? idx * 0.032 : idx * 0.012);
      const decay = isBigHand ? 0.65 : 0.42;
      osc.frequency.setValueAtTime(freq, t0);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime((isBigHand ? 0.22 : 0.16) / Math.sqrt(notes.length), t0 + 0.014);
      g.gain.exponentialRampToValueAtTime(0.0008, t0 + decay);
      osc.connect(g);
      g.connect(master);
      osc.start(t0);
      osc.stop(t0 + decay + 0.03);
    });
  }

  /**
   * Soft "스윽" air/mat sweep sound for Ryukyoku (exhaustive draw) — no chime/bell.
   */
  playRyukyokuWhoosh(): void {
    const vol = this.effectiveSfxVolume();
    if (vol <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = vol;
    master.connect(ctx.destination);

    // Filtered pink-ish noise sweep ("스윽")
    const dur = 0.42;
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.95 * b2 + white * 0.048;
      const t = i / len;
      const env = Math.sin(Math.PI * Math.min(1, t * 1.15)) * Math.pow(1 - t, 0.7);
      data[i] = (b0 + b1 + b2 + white * 0.14) * env;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buf;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1650, now);
    bp.frequency.exponentialRampToValueAtTime(340, now + dur);
    bp.Q.value = 1.35;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.85, now + 0.055);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);

    noise.connect(bp);
    bp.connect(g);
    g.connect(master);
    noise.start(now);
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

  /**
   * Crisp alert chime when the player has a legal reaction (Chi/Pon/Kan or Ron).
   * Uses a bright two-note chime for calls and a more urgent shimmering chord for Ron.
   */
  playCallPrompt(isRon = false, forcePreview = false): void {
    if (!forcePreview && !this.channels.callPromptEnabled) return;
    const base = forcePreview ? this.previewSfxBase() : this.effectiveSfxVolume();
    const vol = base * this.channels.callPromptVolume;
    if (vol <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = vol;
    master.connect(ctx.destination);

    const playBell = (freq: number, startOffset: number, dur: number, peakGain: number, type: OscillatorType = 'sine') => {
      const t = now + startOffset;
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(peakGain, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0008, t + dur);

      osc.connect(g);
      g.connect(master);
      osc.start(t);
      osc.stop(t + dur + 0.01);
    };

    if (isRon) {
      // Shimmering urgent chime for Ron opportunity
      playBell(1567.98, 0.0, 0.22, 0.24, 'triangle'); // G6
      playBell(1975.53, 0.045, 0.24, 0.22, 'sine');   // B6
      playBell(2349.32, 0.09, 0.3, 0.26, 'sine');     // D7
    } else {
      // Clean two-note chime ("띠링") for Chi / Pon / Kan opportunity
      playBell(1318.51, 0.0, 0.14, 0.2, 'sine');      // E6
      playBell(1760.0, 0.055, 0.2, 0.22, 'sine');     // A6
      playBell(2637.02, 0.055, 0.12, 0.07, 'triangle'); // soft harmonic sparkle
    }
  }

  /**
   * Subtle tactile UI click ("톡") when the player skips/passes a Call or Ron prompt.
   * Follows the callPrompt mute & volume channel so it stays muted if call alerts are muted.
   */
  playCallSkip(forcePreview = false): void {
    if (!forcePreview && !this.channels.callPromptEnabled) return;
    const base = forcePreview ? this.previewSfxBase() : this.effectiveSfxVolume();
    const vol = base * this.channels.callPromptVolume;
    if (vol <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = vol;
    master.connect(ctx.destination);

    // 1) Soft rounded wood/UI tap ("톡")
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(740, now);
    osc.frequency.exponentialRampToValueAtTime(360, now + 0.048);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.0001, now);
    og.gain.linearRampToValueAtTime(0.18, now + 0.004);
    og.gain.exponentialRampToValueAtTime(0.0008, now + 0.058);
    osc.connect(og);
    og.connect(master);
    osc.start(now);
    osc.stop(now + 0.064);

    // 2) Tiny crisp click transient for tactile responsiveness
    const dur = 0.018;
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.0032));
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 2100;
    bp.Q.value = 1.6;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.16, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + dur);
    noise.connect(bp);
    bp.connect(ng);
    ng.connect(master);
    noise.start(now);
  }

  /**
   * Optional rhythm-game style ascending crystal chime on AI match (off by default).
   * Pitch climbs smoothly with consecutive combo streak, matching the Quiz combo feel.
   */
  playCoachMatch(combo = 1, forcePreview = false): void {
    if (!forcePreview && !this.channels.coachMatchEnabled) return;
    const base = forcePreview ? this.previewSfxBase() : this.effectiveSfxVolume();
    const vol = base * this.channels.coachMatchVolume;
    if (vol <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = vol;
    master.connect(ctx.destination);

    const streak = Math.max(0, Math.floor(Number(combo) || 1) - 1);
    const pitchLift = Math.pow(2, Math.min(streak, 10) / 24);

    const playCrystal = (freq: number, startOffset: number, dur: number, peak: number, type: OscillatorType = 'sine') => {
      const t = now + startOffset;
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(freq * pitchLift, t);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(peak, t + 0.007);
      g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
      osc.connect(g);
      g.connect(master);
      osc.start(t);
      osc.stop(t + dur + 0.01);
    };

    playCrystal(1046.5, 0.0, 0.16, 0.17, 'triangle'); // C6
    playCrystal(1318.51, 0.035, 0.19, 0.16, 'sine');  // E6
    playCrystal(1567.98, 0.07, 0.24, 0.16, 'sine');   // G6
    if (combo >= 3) {
      playCrystal(2093.0, 0.105, 0.28, 0.14, 'sine'); // C7 shimmer on 3+ combo
    }
  }

  /**
   * Subtle descending "슈욱~" deflate SFX played ONLY on a coach blunder (never on match/inacc).
   * Kept quiet & soft so it never overwhelms tile clacks or voice calls.
   */
  playCoachBlunder(forcePreview = false): void {
    if (!forcePreview && !this.channels.coachBlunderEnabled) return;
    const base = forcePreview ? this.previewSfxBase() : this.effectiveSfxVolume();
    const vol = base * this.channels.coachBlunderVolume;
    if (vol <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = vol;
    master.connect(ctx.destination);

    // 1) Soft descending tone ("힘 빠지는" pitch glide)
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(410, now);
    osc.frequency.exponentialRampToValueAtTime(165, now + 0.19);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.0001, now);
    og.gain.linearRampToValueAtTime(0.14, now + 0.02);
    og.gain.exponentialRampToValueAtTime(0.0008, now + 0.21);
    osc.connect(og);
    og.connect(master);
    osc.start(now);
    osc.stop(now + 0.22);

    // 2) Whisper-soft filtered air whoosh ("슈욱")
    const dur = 0.2;
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const p = i / len;
      const env = Math.sin(Math.PI * Math.min(1, p / 0.22)) * Math.exp(-p * 2.6);
      data[i] = (Math.random() * 2 - 1) * env;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buf;
    const lp = ctx.createBiquadFilter();
    lp.type = 'bandpass';
    lp.frequency.setValueAtTime(1450, now);
    lp.frequency.exponentialRampToValueAtTime(420, now + dur);
    lp.Q.value = 1.6;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.15, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + dur);
    noise.connect(lp);
    lp.connect(ng);
    ng.connect(master);
    noise.start(now);
  }

  playVoice(kind: PlayVoiceKind, forcePreview = false): void {
    const vol = forcePreview ? this.previewVoiceBase() : this.effectiveVoiceVolume();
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
      const curVol = forcePreview ? this.previewVoiceBase() : this.effectiveVoiceVolume();
      if (curVol <= 0.001) return;
      const c = this.ensureContext();
      if (!c) return;
      this.playVoiceBuffer(c, buf, curVol);
    });
  }
}

export const playAudio = new LivePlayAudioEngine();
