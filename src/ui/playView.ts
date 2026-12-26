/**
 * Real-time Live AI Match (`AI 대국`) lobby + single-viewport tabletop UI.
 * Built cleanly on paipu-review's SVG tiles and multi-engine local worker pool
 * (Epsilon-Prism, Miai A/B/C/H, PxR 7M).
 */

import type { GameMode, StoredModelMeta } from '../engines/types.ts';
import type { ParsedPaipu } from '../parsers/mjai.ts';
import { LiveAiPool, type LiveAiOption } from '../play/liveAiPool.ts';
import {
  KIND_TO_STR,
  RiichiLiveGame,
  type LiveLegalAction,
  type LiveMeld,
  type LiveSeatConfig,
  type MatchLength,
} from '../play/riichiGame.ts';

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function tileImg(tile: string, cls = 'pr-play-tile-img'): string {
  const norm = tile === '5mr' ? '0m' : tile === '5pr' ? '0p' : tile === '5sr' ? '0s' : tile;
  return `<img class="${cls}" src="/portal/tiles/${encodeURIComponent(norm)}.svg" alt="${esc(tile)}" draggable="false" />`;
}

const WIND_KO = ['동', '남', '서', '북'];
const BAKAZE_KO: Record<string, string> = { E: '동', S: '남', W: '서', N: '북' };

const MIAI_BOT_NAMES: Record<string, string> = {
  B: 'Miai B',
  A: 'Miai A',
  C: 'Miai C',
  H: 'Miai H',
};

export function buildLiveAiOptions(models: StoredModelMeta[], mode: GameMode): LiveAiOption[] {
  const out: LiveAiOption[] = [];
  const seen = new Set<string>();
  for (const m of models) {
    if (m.mode !== mode) continue;
    if (m.engine === 'prism') {
      const key = `${m.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        key,
        model: m,
        label: mode === '3p' ? 'Prism 3P' : 'Prism v760',
        shortLabel: 'Prism',
        modelVersion: m.version,
      });
    } else if (m.engine === 'pxr') {
      const key = `${m.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        key,
        model: m,
        label: 'PxR 7M v1.2',
        shortLabel: 'PxR 7M',
        modelVersion: m.version,
      });
    } else if (m.engine === 'miai') {
      const bots = m.bots?.length ? m.bots : ['B', 'A', 'C'];
      for (const b of bots) {
        const key = `${m.id}:${b}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const mv = mode === '3p' ? `miai-3p-${b.toLowerCase()}` : `miai-${b.toLowerCase()}`;
        out.push({
          key,
          model: m,
          bot: b,
          label: mode === '3p' ? `Miai 3P ${b}` : MIAI_BOT_NAMES[b] || `Miai ${b}`,
          shortLabel: `Miai ${b}`,
          modelVersion: mv,
        });
      }
    }
  }
  return out;
}

export interface LivePlayControllerCallbacks {
  getModels: () => StoredModelMeta[];
  getPlayerName: () => string;
  onGoToModels: () => void;
  onOpenPaipuForReview: (paipu: ParsedPaipu, humanSeat: number) => void;
  showToast: (msg: string) => void;
}

export class LivePlayController {
  private readonly cb: LivePlayControllerCallbacks;
  private container: HTMLElement | null = null;

  // Lobby settings (Random assignment is default as requested!)
  private mode: GameMode = '4p';
  private matchLength: MatchLength = 'east';
  private assignMode: 'random' | 'custom' = 'random';
  private randomPoolKeys = new Set<string>();
  private customSeatKeys: Record<'shimocha' | 'toimen' | 'kamicha', string> = {
    shimocha: 'random',
    toimen: 'random',
    kamicha: 'random',
  };
  private humanSeatChoice: 'random' | 'east' = 'random';
  private aiPace: 'fast' | 'normal' = 'normal';
  private hideOpponentNames = false;

  // Active match state
  private game: RiichiLiveGame | null = null;
  private aiPool = new LiveAiPool();
  private humanSeat = 0;
  private loadingStatus = '';
  private thinkingSeat: number | null = null;
  private riichiSelectMode = false;
  private callPickerKind: 'chi' | 'pon' | 'ankan' | 'kakan' | null = null;
  private autoWin = false;
  private noCall = false;
  private hoveredTile: string | null = null;
  private matchToken = 0;
  private keyHandler: ((e: KeyboardEvent) => void) | null = null;

  constructor(cb: LivePlayControllerCallbacks) {
    this.cb = cb;
  }

  mount(el: HTMLElement): void {
    this.container = el;
    this.syncPoolDefaults();
    this.attachKeyHandler();
    this.render();
  }

  unmount(): void {
    this.detachKeyHandler();
    this.container = null;
  }

  destroyMatch(): void {
    this.matchToken++;
    this.aiPool.close();
    this.game = null;
    this.thinkingSeat = null;
    this.loadingStatus = '';
    this.riichiSelectMode = false;
    this.callPickerKind = null;
  }

  private attachKeyHandler(): void {
    this.detachKeyHandler();
    this.keyHandler = (e: KeyboardEvent) => {
      if (!this.game || !this.container) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const legal = this.game.getLegalActions(this.humanSeat);
      if (!legal.length) return;
      if (e.code === 'Space') {
        const pass = legal.find((a) => a.kind === 'pass');
        if (pass) {
          e.preventDefault();
          void this.handleHumanAction(pass);
        }
      } else if (e.key === 'Escape') {
        if (this.riichiSelectMode || this.callPickerKind) {
          this.riichiSelectMode = false;
          this.callPickerKind = null;
          this.render();
        }
      }
    };
    window.addEventListener('keydown', this.keyHandler);
  }

  private detachKeyHandler(): void {
    if (this.keyHandler) {
      window.removeEventListener('keydown', this.keyHandler);
      this.keyHandler = null;
    }
  }

  private syncPoolDefaults(): void {
    const opts = buildLiveAiOptions(this.cb.getModels(), this.mode);
    const valid = new Set(opts.map((o) => o.key));
    for (const k of Array.from(this.randomPoolKeys)) {
      if (!valid.has(k)) this.randomPoolKeys.delete(k);
    }
    if (this.randomPoolKeys.size === 0 && opts.length > 0) {
      for (const o of opts) this.randomPoolKeys.add(o.key);
    }
    // Auto-switch mode if current mode has 0 models but other mode has models
    if (opts.length === 0) {
      const other: GameMode = this.mode === '4p' ? '3p' : '4p';
      const otherOpts = buildLiveAiOptions(this.cb.getModels(), other);
      if (otherOpts.length > 0) {
        this.mode = other;
        for (const o of otherOpts) this.randomPoolKeys.add(o.key);
      }
    }
  }

  private pickFromPool(opts: LiveAiOption[], usedKeys: Set<string>): LiveAiOption {
    const pool = opts.filter((o) => this.randomPoolKeys.has(o.key));
    const eff = pool.length ? pool : opts;
    // Prefer distinct models when pool has enough models, otherwise allow repeats
    const unused = eff.filter((o) => !usedKeys.has(o.key));
    const src = unused.length > 0 ? unused : eff;
    const chosen = src[Math.floor(Math.random() * src.length)];
    usedKeys.add(chosen.key);
    return chosen;
  }

  private async startMatch(): Promise<void> {
    const opts = buildLiveAiOptions(this.cb.getModels(), this.mode);
    if (!opts.length) {
      this.cb.showToast(`${this.mode.toUpperCase()} 로컬 모델이 없습니다. 먼저 모델을 등록해 주세요.`);
      return;
    }

    const token = ++this.matchToken;
    this.aiPool.close();
    this.riichiSelectMode = false;
    this.callPickerKind = null;
    this.hoveredTile = null;

    const pnum = this.mode === '3p' ? 3 : 4;
    this.humanSeat =
      this.humanSeatChoice === 'east' ? 0 : Math.floor(Math.random() * pnum);

    const usedKeys = new Set<string>();
    const seatAiMap = new Map<number, LiveAiOption>();
    const relSlots: Array<{ rel: 'shimocha' | 'toimen' | 'kamicha'; offset: number }> =
      this.mode === '3p'
        ? [
            { rel: 'shimocha', offset: 1 },
            { rel: 'kamicha', offset: 2 },
          ]
        : [
            { rel: 'shimocha', offset: 1 },
            { rel: 'toimen', offset: 2 },
            { rel: 'kamicha', offset: 3 },
          ];

    for (const slot of relSlots) {
      const seat = (this.humanSeat + slot.offset) % pnum;
      let chosen: LiveAiOption | undefined;
      if (this.assignMode === 'custom') {
        const wantKey = this.customSeatKeys[slot.rel];
        if (wantKey && wantKey !== 'random') {
          chosen = opts.find((o) => o.key === wantKey);
        }
      }
      if (!chosen) {
        chosen = this.pickFromPool(opts, usedKeys);
      }
      seatAiMap.set(seat, chosen);
    }

    const playerName = this.cb.getPlayerName() || '나';
    const seatConfigs: LiveSeatConfig[] = Array.from({ length: pnum }, (_, s) => {
      if (s === this.humanSeat) {
        return { seat: s, name: playerName, isHuman: true };
      }
      const ai = seatAiMap.get(s)!;
      return {
        seat: s,
        name: ai.label,
        isHuman: false,
        modelLabel: ai.shortLabel,
        modelVersion: ai.modelVersion,
      };
    });

    this.loadingStatus = 'AI 모델 워커 준비 중…';
    this.render();

    try {
      await this.aiPool.initForMatch({
        mode: this.mode,
        eastOnly: this.matchLength === 'east',
        seatOptions: seatAiMap,
        onStatus: (msg) => {
          if (token !== this.matchToken) return;
          this.loadingStatus = msg;
          this.render();
        },
      });
      if (token !== this.matchToken) return;
      this.loadingStatus = '';
      this.game = new RiichiLiveGame({
        mode: this.mode,
        matchLength: this.matchLength,
        seatConfigs,
      });
      this.render();
      void this.driveGameLoop(token);
    } catch (err) {
      if (token !== this.matchToken) return;
      this.loadingStatus = '';
      this.game = null;
      this.cb.showToast(err instanceof Error ? err.message : String(err));
      this.render();
    }
  }

  private async sleep(ms: number): Promise<void> {
    if (ms <= 0) return;
    await new Promise((r) => window.setTimeout(r, ms));
  }

  private async driveGameLoop(token: number): Promise<void> {
    while (token === this.matchToken && this.game) {
      const g = this.game;

      if (g.phase === 'round_end' || g.phase === 'match_end') {
        this.thinkingSeat = null;
        await this.aiPool.finishRound(`${g.roundNo}:${g.honba}`, g.roundEvents);
        this.render();
        return;
      }

      if (g.phase === 'own_turn') {
        const actor = g.currentActor;
        const legal = g.getLegalActions(actor);
        if (!legal.length) return;

        if (actor === this.humanSeat) {
          this.thinkingSeat = null;
          // Auto-win if toggled
          if (this.autoWin) {
            const tsumo = legal.find((a) => a.kind === 'tsumo');
            if (tsumo) {
              g.applyOwnAction(actor, tsumo);
              this.render();
              continue;
            }
          }
          // Auto-tsumogiri if in riichi with only 1 legal action
          if (g.riichi[actor] && legal.length === 1) {
            this.render();
            await this.sleep(this.aiPace === 'fast' ? 140 : 320);
            if (token !== this.matchToken) return;
            g.applyOwnAction(actor, legal[0]);
            this.render();
            continue;
          }
          this.render();
          return; // wait for human input
        }

        // AI turn
        this.thinkingSeat = actor;
        this.render();
        const t0 = performance.now();
        const { chosen } = await this.aiPool.chooseAction(
          actor,
          `${g.roundNo}:${g.honba}`,
          g.roundEvents,
          legal,
        );
        if (token !== this.matchToken) return;
        const minWait = this.aiPace === 'fast' ? 60 : 320;
        const elapsed = performance.now() - t0;
        if (elapsed < minWait) await this.sleep(minWait - elapsed);
        if (token !== this.matchToken) return;
        g.applyOwnAction(actor, chosen);
        this.thinkingSeat = null;
        this.render();
        continue;
      }

      if (g.phase === 'reaction') {
        // Resolve AI reactions first
        const pendingAi = g.pendingReactionSeats.filter(
          (s) => s !== this.humanSeat && !g.reactionChoices.has(s),
        );
        for (const s of pendingAi) {
          const legal = g.getLegalActions(s);
          if (!legal.length) continue;
          this.thinkingSeat = s;
          this.render();
          const { chosen } = await this.aiPool.chooseAction(
            s,
            `${g.roundNo}:${g.honba}`,
            g.roundEvents,
            legal,
          );
          if (token !== this.matchToken) return;
          g.submitReaction(s, chosen);
        }
        this.thinkingSeat = null;

        if (g.phase !== 'reaction') {
          this.render();
          continue;
        }

        // Human reaction pending
        const hLegal = g.getLegalActions(this.humanSeat);
        if (hLegal.length > 0) {
          if (this.autoWin) {
            const ron = hLegal.find((a) => a.kind === 'ron');
            if (ron) {
              g.submitReaction(this.humanSeat, ron);
              this.render();
              continue;
            }
          }
          if (this.noCall && !hLegal.some((a) => a.kind === 'ron')) {
            const pass = hLegal.find((a) => a.kind === 'pass');
            if (pass) {
              g.submitReaction(this.humanSeat, pass);
              this.render();
              continue;
            }
          }
          this.render();
          return; // wait for human reaction
        }
      }
    }
  }

  private async handleHumanAction(action: LiveLegalAction): Promise<void> {
    if (!this.game) return;
    const token = this.matchToken;
    this.riichiSelectMode = false;
    this.callPickerKind = null;
    this.hoveredTile = null;

    if (this.game.phase === 'own_turn' && this.game.currentActor === this.humanSeat) {
      this.game.applyOwnAction(this.humanSeat, action);
    } else if (this.game.phase === 'reaction') {
      this.game.submitReaction(this.humanSeat, action);
    }
    this.render();
    await this.driveGameLoop(token);
  }

  private openCurrentMatchForReview(): void {
    if (!this.game) return;
    if (this.game.completedRoundsEvents.length === 0) {
      this.cb.showToast('완료된 국이 1국 이상 있어야 복기할 수 있습니다.');
      return;
    }
    const paipu = this.game.toParsedPaipu();
    const seat = this.humanSeat;
    this.destroyMatch();
    this.cb.onOpenPaipuForReview(paipu, seat);
  }

  private downloadCurrentMjai(): void {
    if (!this.game || this.game.completedRoundsEvents.length === 0) {
      this.cb.showToast('저장할 완료된 국 기록이 아직 없습니다.');
      return;
    }
    const jsonl = this.game.exportMjaiJsonl();
    const blob = new Blob([jsonl], { type: 'application/x-ndjson;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `paipu-live-${this.game.mode}-${Date.now()}.jsonl`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // =========================================================================
  // Rendering
  // =========================================================================

  render(): void {
    if (!this.container) return;
    if (this.loadingStatus) {
      this.container.innerHTML = `
        <section class="pr-card pr-play-loading">
          <div class="pr-spinner" aria-hidden="true"></div>
          <h3>AI 대국 테이블 준비 중</h3>
          <p class="pr-muted">${esc(this.loadingStatus)}</p>
        </section>
      `;
      return;
    }
    if (!this.game) {
      this.renderLobby();
    } else {
      this.renderTable();
    }
  }

  private renderLobby(): void {
    if (!this.container) return;
    this.syncPoolDefaults();
    const opts = buildLiveAiOptions(this.cb.getModels(), this.mode);
    const allModels = this.cb.getModels();
    const has4p = buildLiveAiOptions(allModels, '4p').length > 0;
    const has3p = buildLiveAiOptions(allModels, '3p').length > 0;

    const poolChipsHtml = opts.length
      ? opts
          .map((o) => {
            const on = this.randomPoolKeys.has(o.key);
            return `
              <button type="button" class="pr-play-pool-chip${on ? ' is-on' : ''}" data-play-pool="${esc(o.key)}">
                <span class="pr-pill is-${o.model.engine}">${o.model.engine === 'prism' ? 'Prism' : o.model.engine === 'pxr' ? 'PxR' : 'Miai'}</span>
                <span>${esc(o.label)}</span>
              </button>
            `;
          })
          .join('')
      : `<div class="pr-empty" style="padding:18px">
          ${this.mode.toUpperCase()} 로컬 모델이 아직 없습니다.<br/>
          <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-play-goto-models" style="margin-top:10px">로컬 모델 내려받기 →</button>
        </div>`;

    const seatSelectHtml = (rel: 'shimocha' | 'toimen' | 'kamicha', title: string) => {
      const cur = this.customSeatKeys[rel] || 'random';
      const optionsHtml = [
        `<option value="random"${cur === 'random' ? ' selected' : ''}>랜덤 (모델 풀에서 자동)</option>`,
        ...opts.map(
          (o) =>
            `<option value="${esc(o.key)}"${cur === o.key ? ' selected' : ''}>${esc(o.label)}</option>`,
        ),
      ].join('');
      return `
        <div class="pr-play-seat-pick">
          <label for="pr-play-seat-${rel}">${esc(title)}</label>
          <select id="pr-play-seat-${rel}" class="pr-select" data-play-seat="${rel}">
            ${optionsHtml}
          </select>
        </div>
      `;
    };

    this.container.innerHTML = `
      <section class="pr-card pr-play-lobby">
        <div class="pr-card-head">
          <h2>AI 실시간 대국</h2>
          <span class="pr-pill">로컬 모델 온디바이스</span>
        </div>

        <div class="pr-play-lobby-grid">
          <div class="pr-play-group">
            <span class="pr-play-lbl">인원</span>
            <div class="seg">
              <button type="button" class="seg-btn${this.mode === '4p' ? ' active' : ''}" data-play-mode="4p">4인 마작${has4p ? '' : ' (모델 없음)'}</button>
              <button type="button" class="seg-btn${this.mode === '3p' ? ' active' : ''}" data-play-mode="3p">3인 마작${has3p ? '' : ' (모델 없음)'}</button>
            </div>
          </div>

          <div class="pr-play-group">
            <span class="pr-play-lbl">대국 길이</span>
            <div class="seg">
              <button type="button" class="seg-btn${this.matchLength === 'single' ? ' active' : ''}" data-play-len="single">1국 연습</button>
              <button type="button" class="seg-btn${this.matchLength === 'east' ? ' active' : ''}" data-play-len="east">동풍전</button>
              <button type="button" class="seg-btn${this.matchLength === 'south' ? ' active' : ''}" data-play-len="south">반장전</button>
            </div>
          </div>

          <div class="pr-play-group">
            <span class="pr-play-lbl">내 시작 자리</span>
            <div class="seg">
              <button type="button" class="seg-btn${this.humanSeatChoice === 'random' ? ' active' : ''}" data-play-hseat="random">랜덤</button>
              <button type="button" class="seg-btn${this.humanSeatChoice === 'east' ? ' active' : ''}" data-play-hseat="east">동가 (오야)</button>
            </div>
          </div>

          <div class="pr-play-group">
            <span class="pr-play-lbl">AI 진행 속도</span>
            <div class="seg">
              <button type="button" class="seg-btn${this.aiPace === 'normal' ? ' active' : ''}" data-play-pace="normal">자연스럽게</button>
              <button type="button" class="seg-btn${this.aiPace === 'fast' ? ' active' : ''}" data-play-pace="fast">빠름</button>
            </div>
          </div>
        </div>

        <div class="pr-play-opp-box">
          <div class="pr-play-opp-head">
            <div class="seg">
              <button type="button" class="seg-btn${this.assignMode === 'random' ? ' active' : ''}" data-play-assign="random">랜덤 자리 배치</button>
              <button type="button" class="seg-btn${this.assignMode === 'custom' ? ' active' : ''}" data-play-assign="custom">상가 · 대면 · 하가 지정</button>
            </div>
            <label class="pr-check-inline">
              <input type="checkbox" id="pr-play-hide-opp"${this.hideOpponentNames ? ' checked' : ''} />
              <span>상대 AI 이름 숨기기</span>
            </label>
          </div>

          ${
            this.assignMode === 'random'
              ? `
                <p class="pr-muted" style="margin:8px 0 10px;font-size:0.84rem">
                  선택한 로컬 모델 풀에서 상가${this.mode === '4p' ? ' · 대면' : ''} · 하가 자리에 무작위로 배치합니다.
                </p>
                <div class="pr-play-pool-grid">${poolChipsHtml}</div>
              `
              : `
                <div class="pr-play-custom-grid">
                  ${seatSelectHtml('kamicha', '상가 (좌측)')}
                  ${this.mode === '4p' ? seatSelectHtml('toimen', '대면 (정면)') : ''}
                  ${seatSelectHtml('shimocha', '하가 (우측)')}
                </div>
              `
          }
        </div>

        <div class="pr-play-start-row">
          <button type="button" class="pr-btn pr-btn-primary pr-btn-lg" id="pr-play-start-btn" ${opts.length === 0 ? 'disabled' : ''}>
            대국 시작하기
          </button>
          <span class="pr-muted" style="font-size:0.84rem">대국 종료 후 패보를 바로 AI 복기 화면으로 넘길 수 있습니다.</span>
        </div>
      </section>
    `;

    this.container.querySelectorAll<HTMLButtonElement>('[data-play-mode]').forEach((b) =>
      b.addEventListener('click', () => {
        this.mode = b.dataset.playMode as GameMode;
        this.randomPoolKeys.clear();
        this.syncPoolDefaults();
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-len]').forEach((b) =>
      b.addEventListener('click', () => {
        this.matchLength = b.dataset.playLen as MatchLength;
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-hseat]').forEach((b) =>
      b.addEventListener('click', () => {
        this.humanSeatChoice = b.dataset.playHseat as 'random' | 'east';
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-pace]').forEach((b) =>
      b.addEventListener('click', () => {
        this.aiPace = b.dataset.playPace as 'fast' | 'normal';
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-assign]').forEach((b) =>
      b.addEventListener('click', () => {
        this.assignMode = b.dataset.playAssign as 'random' | 'custom';
        this.render();
      }),
    );
    document.getElementById('pr-play-hide-opp')?.addEventListener('change', (e) => {
      this.hideOpponentNames = (e.target as HTMLInputElement).checked;
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-pool]').forEach((b) =>
      b.addEventListener('click', () => {
        const k = b.dataset.playPool!;
        if (this.randomPoolKeys.has(k) && this.randomPoolKeys.size > 1) {
          this.randomPoolKeys.delete(k);
        } else {
          this.randomPoolKeys.add(k);
        }
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLSelectElement>('[data-play-seat]').forEach((sel) =>
      sel.addEventListener('change', () => {
        const rel = sel.dataset.playSeat as 'shimocha' | 'toimen' | 'kamicha';
        this.customSeatKeys[rel] = sel.value;
      }),
    );
    document.getElementById('pr-play-goto-models')?.addEventListener('click', () => {
      this.cb.onGoToModels();
    });
    document.getElementById('pr-play-start-btn')?.addEventListener('click', () => {
      void this.startMatch();
    });
  }

  private renderMeldsHtml(melds: LiveMeld[], kitaCount: number): string {
    const parts: string[] = [];
    for (const m of melds) {
      const tilesHtml = m.tiles
        .map((t, idx) =>
          m.type === 'ankan' && (idx === 0 || idx === 3)
            ? '<span class="pr-pt-back is-sm"></span>'
            : tileImg(t, 'pr-play-tile-img is-sm'),
        )
        .join('');
      parts.push(`<span class="pr-play-meld-grp">${tilesHtml}</span>`);
    }
    if (kitaCount > 0) {
      parts.push(
        `<span class="pr-play-meld-grp is-kita">${Array.from({ length: kitaCount }, () => tileImg('N', 'pr-play-tile-img is-sm')).join('')}</span>`,
      );
    }
    return parts.join('');
  }

  private renderRiverHtml(seat: number, isLatestActor: boolean): string {
    const g = this.game!;
    const river = g.rivers[seat];
    return river
      .map((r, idx) => {
        const isLast = isLatestActor && idx === river.length - 1;
        return `<span class="pr-play-rv-tile${r.riichi ? ' is-riichi' : ''}${r.tsumogiri ? ' is-tsumogiri' : ''}${r.called ? ' is-called' : ''}${isLast ? ' is-last' : ''}">${tileImg(r.tile, 'pr-play-tile-img is-rv')}</span>`;
      })
      .join('');
  }

  private renderTable(): void {
    if (!this.container || !this.game) return;
    const g = this.game;
    const h = this.humanSeat;
    const pnum = g.players;
    const shimo = (h + 1) % pnum;
    const toimen = pnum === 4 ? (h + 2) % 4 : -1;
    const kami = (h + pnum - 1) % pnum;

    const latestDiscardActor =
      g.reactionTrigger?.kind === 'dahai' ? g.reactionTrigger.actor : -1;

    const seatLabel = (s: number) => {
      const cfg = g.seatConfigs[s];
      if (cfg.isHuman) return cfg.name;
      return this.hideOpponentNames ? `AI ${s + 1}` : cfg.modelLabel || cfg.name;
    };

    const humanLegal = g.getLegalActions(h);
    const isHumanOwnTurn = g.phase === 'own_turn' && g.currentActor === h;
    const isHumanReact = g.phase === 'reaction' && humanLegal.length > 0;
    const waitMap = isHumanOwnTurn ? g.getDiscardWaitMap(h) : new Map<string, number[]>();

    // Determine valid tiles to click in hand
    const riichiTiles = new Set(humanLegal.filter((a) => a.kind === 'riichi').map((a) => a.tile!));
    const discardTiles = new Set(humanLegal.filter((a) => a.kind === 'discard').map((a) => a.tile!));

    const hand = g.hands[h];
    const drawn = g.afterCall ? null : g.drawnTile[h];
    let drawnIdx = -1;
    if (drawn !== null && isHumanOwnTurn) {
      drawnIdx = hand.lastIndexOf(drawn);
    }

    const handHtml = hand
      .map((t, idx) => {
        const isDrawn = idx === drawnIdx;
        const canClick = this.riichiSelectMode
          ? riichiTiles.has(t)
          : isHumanOwnTurn && discardTiles.has(t);
        const isTenpai = waitMap.has(t);
        return `
          <button
            type="button"
            class="pr-play-hand-btn${isDrawn ? ' is-drawn' : ''}${canClick ? ' is-clickable' : ' is-dim'}${this.riichiSelectMode && canClick ? ' is-riichi-cand' : ''}${isTenpai && isHumanOwnTurn ? ' is-tenpai-cand' : ''}"
            data-play-hand-idx="${idx}"
            data-play-hand-tile="${esc(t)}"
            ${canClick ? '' : 'disabled'}
          >
            ${tileImg(t, 'pr-play-tile-img is-hd')}
          </button>
        `;
      })
      .join('');

    // Action buttons above hand
    const actionBtns: string[] = [];
    if (this.riichiSelectMode) {
      actionBtns.push(
        `<span class="pr-play-prompt-txt">리치 선언할 타패를 선택하세요</span>`,
        `<button type="button" class="pr-play-act-btn is-pass" id="pr-play-cancel-sub">취소</button>`,
      );
    } else if (this.callPickerKind) {
      const variants = humanLegal.filter((a) => a.kind === this.callPickerKind);
      for (const v of variants) {
        const preview = (v.consumed || [v.tile || ''])
          .filter(Boolean)
          .map((t) => tileImg(t, 'pr-play-tile-img is-xs'))
          .join('');
        actionBtns.push(
          `<button type="button" class="pr-play-act-btn is-call" data-play-exact="${esc(v.actionStr)}">${preview}</button>`,
        );
      }
      actionBtns.push(
        `<button type="button" class="pr-play-act-btn is-pass" id="pr-play-cancel-sub">취소</button>`,
      );
    } else if (isHumanOwnTurn || isHumanReact) {
      const tsumo = humanLegal.find((a) => a.kind === 'tsumo');
      const ron = humanLegal.find((a) => a.kind === 'ron');
      const riichis = humanLegal.filter((a) => a.kind === 'riichi');
      const chis = humanLegal.filter((a) => a.kind === 'chi');
      const pons = humanLegal.filter((a) => a.kind === 'pon');
      const dkan = humanLegal.find((a) => a.kind === 'daiminkan');
      const ankans = humanLegal.filter((a) => a.kind === 'ankan');
      const kakans = humanLegal.filter((a) => a.kind === 'kakan');
      const kita = humanLegal.find((a) => a.kind === 'kita');
      const kyushu = humanLegal.find((a) => a.kind === 'kyushu');
      const pass = humanLegal.find((a) => a.kind === 'pass');

      if (tsumo) actionBtns.push(`<button type="button" class="pr-play-act-btn is-win" data-play-exact="tsumo">쯔모</button>`);
      if (ron) actionBtns.push(`<button type="button" class="pr-play-act-btn is-win" data-play-exact="ron">론</button>`);
      if (riichis.length) {
        actionBtns.push(`<button type="button" class="pr-play-act-btn is-riichi" id="pr-play-btn-riichi">리치</button>`);
      }
      if (chis.length === 1) {
        actionBtns.push(`<button type="button" class="pr-play-act-btn is-call" data-play-exact="${esc(chis[0].actionStr)}">치</button>`);
      } else if (chis.length > 1) {
        actionBtns.push(`<button type="button" class="pr-play-act-btn is-call" data-play-pick="chi">치 (${chis.length})</button>`);
      }
      if (pons.length === 1) {
        actionBtns.push(`<button type="button" class="pr-play-act-btn is-call" data-play-exact="${esc(pons[0].actionStr)}">폰</button>`);
      } else if (pons.length > 1) {
        actionBtns.push(`<button type="button" class="pr-play-act-btn is-call" data-play-pick="pon">폰 (${pons.length})</button>`);
      }
      if (dkan) {
        actionBtns.push(`<button type="button" class="pr-play-act-btn is-call" data-play-exact="${esc(dkan.actionStr)}">깡</button>`);
      }
      if (ankans.length === 1) {
        actionBtns.push(`<button type="button" class="pr-play-act-btn is-call" data-play-exact="${esc(ankans[0].actionStr)}">안깡</button>`);
      } else if (ankans.length > 1) {
        actionBtns.push(`<button type="button" class="pr-play-act-btn is-call" data-play-pick="ankan">안깡</button>`);
      }
      if (kakans.length === 1) {
        actionBtns.push(`<button type="button" class="pr-play-act-btn is-call" data-play-exact="${esc(kakans[0].actionStr)}">가깡</button>`);
      } else if (kakans.length > 1) {
        actionBtns.push(`<button type="button" class="pr-play-act-btn is-call" data-play-pick="kakan">가깡</button>`);
      }
      if (kita) actionBtns.push(`<button type="button" class="pr-play-act-btn is-call" data-play-exact="kita">북빼기</button>`);
      if (kyushu) actionBtns.push(`<button type="button" class="pr-play-act-btn is-pass" data-play-exact="kyushu">구종구패</button>`);
      if (pass) actionBtns.push(`<button type="button" class="pr-play-act-btn is-pass" data-play-exact="skip">패스</button>`);
    }

    // Hover tenpai wait preview
    const hoverWaits = this.hoveredTile ? waitMap.get(this.hoveredTile) || [] : [];
    const waitPreviewHtml = hoverWaits.length
      ? `<div class="pr-play-wait-pill"><span>대기패</span>${hoverWaits
          .map((k) => tileImg(KIND_TO_STR[k], 'pr-play-tile-img is-xs'))
          .join('')}</div>`
      : '';

    const oppTileBacks = (seat: number) => {
      const cnt = Math.min(14, g.hands[seat].length);
      return `<div class="pr-play-opp-backs">${Array.from({ length: cnt }, () => '<span class="pr-pt-back"></span>').join('')}</div>`;
    };

    const compassSeatHtml = (seat: number, posCls: string) => {
      if (seat < 0) return '';
      const active = g.currentActor === seat && g.phase === 'own_turn';
      const thinking = this.thinkingSeat === seat;
      const wind = WIND_KO[g.seatWind(seat)] ?? '';
      return `
        <div class="pr-play-cseat ${posCls}${active ? ' is-turn' : ''}${g.riichi[seat] ? ' is-riichi' : ''}">
          <span class="pr-play-cwind${seat === g.oya ? ' is-oya' : ''}">${wind}</span>
          <span class="pr-play-cname">${esc(seatLabel(seat))}${thinking ? '…' : ''}</span>
          <strong class="pr-play-cscore">${g.scores[seat].toLocaleString()}</strong>
        </div>
      `;
    };

    // Settlement / Match End overlay
    let overlayHtml = '';
    if ((g.phase === 'round_end' || g.phase === 'match_end') && g.lastSettlement) {
      const st = g.lastSettlement;
      const winBlocks =
        st.kind === 'hora' && st.winners?.length
          ? st.winners
              .map((w) => {
                const who = seatLabel(w.seat);
                const fromLbl = w.isTsumo ? '쯔모' : `론 (${seatLabel(w.target)} 방총)`;
                const handTiles = w.hand13.map((t) => tileImg(t, 'pr-play-tile-img is-sm')).join('');
                const winTileHtml = tileImg(w.winTile, 'pr-play-tile-img is-sm');
                const meldsHtml = this.renderMeldsHtml(w.melds, g.kitaCount[w.seat]);
                const yakuHtml = w.eval.yaku
                  .map((y) => `<span class="pr-play-yaku-chip">${esc(y.name)} <b>${y.han}</b></span>`)
                  .join('');
                return `
                  <div class="pr-play-win-card">
                    <div class="pr-play-win-head">
                      <strong>${esc(who)} · ${esc(fromLbl)}</strong>
                      <span class="pr-play-win-pts">${esc(w.eval.label)} · +${w.pointsWon.toLocaleString()}</span>
                    </div>
                    <div class="pr-play-win-hand">
                      ${handTiles}<span class="pr-play-win-sep">+</span>${winTileHtml}${meldsHtml}
                    </div>
                    <div class="pr-play-yaku-list">${yakuHtml}</div>
                  </div>
                `;
              })
              .join('')
          : `<div class="pr-play-draw-banner">${esc(st.reason || '유국')}</div>`;

      const uraHtml =
        st.kind === 'hora' && st.winners?.some((w) => g.riichi[w.seat]) && st.uraIndicators.length
          ? `<div class="pr-play-ura-row"><span>뒷도라</span>${st.uraIndicators.map((t) => tileImg(t, 'pr-play-tile-img is-xs')).join('')}</div>`
          : '';

      const standings = Array.from({ length: pnum }, (_, s) => ({
        seat: s,
        name: g.seatConfigs[s].isHuman ? g.seatConfigs[s].name : g.seatConfigs[s].name,
        score: g.scores[s],
        delta: st.deltas[s] || 0,
      })).sort((a, b) => b.score - a.score || a.seat - b.seat);

      const scoresHtml = standings
        .map((r, rankIdx) => {
          const dStr = r.delta > 0 ? `+${r.delta.toLocaleString()}` : r.delta < 0 ? r.delta.toLocaleString() : '±0';
          const dCls = r.delta > 0 ? 'is-pos' : r.delta < 0 ? 'is-neg' : '';
          return `
            <div class="pr-play-sc-row${r.seat === h ? ' is-me' : ''}">
              <span class="pr-play-sc-rank">${rankIdx + 1}위</span>
              <span class="pr-play-sc-name">${esc(r.name)}</span>
              <span class="pr-play-sc-delta ${dCls}">${dStr}</span>
              <strong>${r.score.toLocaleString()}</strong>
            </div>
          `;
        })
        .join('');

      overlayHtml = `
        <div class="pr-play-overlay">
          <div class="pr-play-dialog">
            <div class="pr-play-dialog-head">
              <h3>${g.phase === 'match_end' ? '대국 종료 · 최종 결과' : `${BAKAZE_KO[g.bakaze] || g.bakaze}${g.kyokuNum}국 결과`}</h3>
            </div>
            ${winBlocks}
            ${uraHtml}
            <div class="pr-play-sc-table">${scoresHtml}</div>
            <div class="pr-play-dialog-acts">
              ${
                g.phase === 'match_end'
                  ? `
                    <button type="button" class="pr-btn pr-btn-primary" id="pr-play-review-now">이 대국 바로 복기하기</button>
                    <button type="button" class="pr-btn" id="pr-play-save-jsonl">패보 저장</button>
                    <button type="button" class="pr-btn" id="pr-play-rematch">다시 대국</button>
                    <button type="button" class="pr-btn" id="pr-play-back-lobby">로비로</button>
                  `
                  : `<button type="button" class="pr-btn pr-btn-primary" id="pr-play-next-round">다음 국 →</button>`
              }
            </div>
          </div>
        </div>
      `;
    }

    const roundLabel = `${BAKAZE_KO[g.bakaze] || g.bakaze}${g.kyokuNum}국${g.honba > 0 ? ` ${g.honba}본장` : ''}`;

    this.container.innerHTML = `
      <div class="pr-play-shell">
        <div class="pr-play-hud">
          <div class="pr-play-hud-l">
            <strong class="pr-play-round-tag">${esc(roundLabel)}</strong>
            <span class="pr-play-hud-stat">남은 패 <b>${g.remainingWall}</b></span>
            <span class="pr-play-hud-stat">공탁 <b>${g.kyotaku}</b></span>
            <span class="pr-play-hud-dora"><span>도라</span>${g.doraIndicators.map((t) => tileImg(t, 'pr-play-tile-img is-xs')).join('')}</span>
          </div>
          <div class="pr-play-hud-r">
            <button type="button" class="pr-play-tog${this.autoWin ? ' is-on' : ''}" id="pr-play-tog-autowin">자동 화료</button>
            <button type="button" class="pr-play-tog${this.noCall ? ' is-on' : ''}" id="pr-play-tog-nocall">노나키</button>
            <button type="button" class="pr-play-tog${this.aiPace === 'fast' ? ' is-on' : ''}" id="pr-play-tog-fast">빠름</button>
            <button type="button" class="pr-btn pr-btn-sm" id="pr-play-end-review" ${g.completedRoundsEvents.length === 0 ? 'disabled' : ''}>복기</button>
            <button type="button" class="pr-btn pr-btn-sm pr-btn-danger" id="pr-play-quit">종료</button>
          </div>
        </div>

        <div class="pr-play-table is-${g.mode}">
          ${
            toimen >= 0
              ? `
                <div class="pr-play-seat-top">
                  <div class="pr-play-opp-row">${oppTileBacks(toimen)}${this.renderMeldsHtml(g.melds[toimen], g.kitaCount[toimen])}</div>
                  <div class="pr-play-river is-top">${this.renderRiverHtml(toimen, latestDiscardActor === toimen)}</div>
                </div>
              `
              : '<div class="pr-play-seat-top is-empty"></div>'
          }

          <div class="pr-play-seat-left">
            <div class="pr-play-opp-col">
              <div class="pr-play-opp-meta">${esc(seatLabel(kami))}</div>
              ${this.renderMeldsHtml(g.melds[kami], g.kitaCount[kami])}
            </div>
            <div class="pr-play-river is-side">${this.renderRiverHtml(kami, latestDiscardActor === kami)}</div>
          </div>

          <div class="pr-play-center">
            ${compassSeatHtml(toimen, 'is-top')}
            <div class="pr-play-center-mid">
              ${compassSeatHtml(kami, 'is-left')}
              <div class="pr-play-center-core">
                <strong>${esc(roundLabel)}</strong>
                <span>패산 ${g.remainingWall}</span>
              </div>
              ${compassSeatHtml(shimo, 'is-right')}
            </div>
            ${compassSeatHtml(h, 'is-bottom')}
          </div>

          <div class="pr-play-seat-right">
            <div class="pr-play-river is-side">${this.renderRiverHtml(shimo, latestDiscardActor === shimo)}</div>
            <div class="pr-play-opp-col">
              <div class="pr-play-opp-meta">${esc(seatLabel(shimo))}</div>
              ${this.renderMeldsHtml(g.melds[shimo], g.kitaCount[shimo])}
            </div>
          </div>

          <div class="pr-play-seat-bottom">
            <div class="pr-play-river is-bottom">${this.renderRiverHtml(h, latestDiscardActor === h)}</div>
            <div class="pr-play-action-tray">
              ${waitPreviewHtml}
              <div class="pr-play-action-bar">${actionBtns.join('')}</div>
            </div>
            <div class="pr-play-my-hand-row">
              <div class="pr-play-my-tiles">${handHtml}</div>
              <div class="pr-play-my-melds">${this.renderMeldsHtml(g.melds[h], g.kitaCount[h])}</div>
            </div>
          </div>

          ${overlayHtml}
        </div>
      </div>
    `;

    // Bind table interactions
    document.getElementById('pr-play-tog-autowin')?.addEventListener('click', () => {
      this.autoWin = !this.autoWin;
      this.render();
    });
    document.getElementById('pr-play-tog-nocall')?.addEventListener('click', () => {
      this.noCall = !this.noCall;
      this.render();
    });
    document.getElementById('pr-play-tog-fast')?.addEventListener('click', () => {
      this.aiPace = this.aiPace === 'fast' ? 'normal' : 'fast';
      this.render();
    });
    document.getElementById('pr-play-end-review')?.addEventListener('click', () => {
      this.openCurrentMatchForReview();
    });
    document.getElementById('pr-play-quit')?.addEventListener('click', () => {
      this.destroyMatch();
      this.render();
    });

    // Hand tile clicks & hover wait preview
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-hand-tile]').forEach((btn) => {
      const tile = btn.dataset.playHandTile!;
      btn.addEventListener('mouseenter', () => {
        if (this.hoveredTile !== tile && waitMap.has(tile)) {
          this.hoveredTile = tile;
          const tray = this.container?.querySelector('.pr-play-action-tray');
          if (tray) {
            tray.querySelector('.pr-play-wait-pill')?.remove();
            const ws = waitMap.get(tile) || [];
            if (ws.length) {
              const el = document.createElement('div');
              el.className = 'pr-play-wait-pill';
              el.innerHTML = `<span>대기패</span>${ws.map((k) => tileImg(KIND_TO_STR[k], 'pr-play-tile-img is-xs')).join('')}`;
              tray.prepend(el);
            }
          }
        }
      });
      btn.addEventListener('mouseleave', () => {
        if (this.hoveredTile === tile) {
          this.hoveredTile = null;
          this.container?.querySelector('.pr-play-wait-pill')?.remove();
        }
      });
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.playHandIdx);
        const isDrawnClick = idx === drawnIdx;
        if (this.riichiSelectMode) {
          const act = humanLegal.find((a) => a.kind === 'riichi' && a.tile === tile);
          if (act) void this.handleHumanAction({ ...act, tsumogiri: isDrawnClick });
        } else {
          const act = humanLegal.find((a) => a.kind === 'discard' && a.tile === tile);
          if (act) void this.handleHumanAction({ ...act, tsumogiri: isDrawnClick });
        }
      });
    });

    // Special action buttons
    document.getElementById('pr-play-btn-riichi')?.addEventListener('click', () => {
      this.riichiSelectMode = true;
      this.render();
    });
    document.getElementById('pr-play-cancel-sub')?.addEventListener('click', () => {
      this.riichiSelectMode = false;
      this.callPickerKind = null;
      this.render();
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-pick]').forEach((btn) =>
      btn.addEventListener('click', () => {
        this.callPickerKind = btn.dataset.playPick as 'chi' | 'pon' | 'ankan' | 'kakan';
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-exact]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const want = btn.dataset.playExact!;
        const act = humanLegal.find((a) => a.actionStr === want);
        if (act) void this.handleHumanAction(act);
      }),
    );

    // Settlement / Match-end buttons
    document.getElementById('pr-play-next-round')?.addEventListener('click', () => {
      if (!this.game) return;
      this.game.advanceToNextRound();
      this.render();
      void this.driveGameLoop(this.matchToken);
    });
    document.getElementById('pr-play-review-now')?.addEventListener('click', () => {
      this.openCurrentMatchForReview();
    });
    document.getElementById('pr-play-save-jsonl')?.addEventListener('click', () => {
      this.downloadCurrentMjai();
    });
    document.getElementById('pr-play-rematch')?.addEventListener('click', () => {
      void this.startMatch();
    });
    document.getElementById('pr-play-back-lobby')?.addEventListener('click', () => {
      this.destroyMatch();
      this.render();
    });
  }
}
