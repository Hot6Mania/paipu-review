/**
 * Persistent multi-engine local AI worker pool for real-time Riichi Mahjong play.
 * Keeps Miai (MikiriClient), Epsilon-Prism (prismWorker), and PxR (pxrWorker) warm
 * across the entire match so heterogeneous AI opponents can play at the same table.
 */

import { MikiriClient, type WorkerTransport } from '../engines/mikiri/index.ts';
import type {
  ActionCandidate,
  MjaiEvent as MikiriEvent,
  StepAnalysisResult,
  WorkerRequest,
  WorkerResponse,
} from '../engines/mikiri/worker_protocol.ts';
import type { GameMode, MjaiEvent, ReviewCandidate, StoredModelMeta } from '../engines/types.ts';
import { loadModelBytes } from '../storage/modelVault.ts';
import { logLiveDiag } from './liveDiagLog.ts';
import { isRedTile, sortHandTiles, tileKind, type LiveLegalAction } from './riichiGame.ts';

export interface LiveAiOption {
  key: string; // e.g. `${model.id}` or `${model.id}:B`
  model: StoredModelMeta;
  bot?: string; // for Miai
  label: string;
  shortLabel: string;
  modelVersion: string;
}

function normTile(t: unknown): string {
  const s = String(t ?? '').trim();
  if (s === '0m') return '5mr';
  if (s === '0p') return '5pr';
  if (s === '0s') return '5sr';
  return s;
}

function makePrivateMikiriEvent(ev: MjaiEvent, seat: number, players: 3 | 4): MikiriEvent {
  if (ev.type === 'start_kyoku') {
    const rawTehais = (ev.tehais || []) as string[][];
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
      scores: (ev.scores || []).slice(0, players).map((x) => Math.max(0, Number(x || 0))),
      tehais,
    };
  }
  if (ev.type === 'tsumo') {
    const actor = Number(ev.actor ?? 0);
    return { type: 'tsumo', actor, pai: actor === seat ? normTile(ev.pai) : '?' };
  }
  if (ev.type === 'nukidora' || ev.type === 'kita') {
    return { type: 'kita', actor: Number(ev.actor ?? 0), pai: 'N' };
  }
  return { ...ev };
}

export function mikiriCandToActionStr(c: ActionCandidate): string {
  const label = String(c.label || '').trim();
  const reachDahaiLabel = /^reach(?:\+|_)dahai\s+(\S+)/i.exec(label);
  if (reachDahaiLabel) {
    return `riichi:${normTile(reachDahaiLabel[1])}`;
  }
  const a = c.mjai;
  if (!a || !a.type) return label === 'none' || label === 'pass' ? 'skip' : label || 'skip';
  switch (a.type) {
    case 'none':
      return 'skip';
    case 'dahai':
      return normTile(a.pai);
    case 'reach':
    case 'reach_dahai': {
      const p =
        a.pai ??
        (a as Record<string, unknown>).discard ??
        (a as Record<string, unknown>).dahai;
      if (p) return `riichi:${normTile(p)}`;
      const tailTile = /\b(5[mps]r|0[mps]|[1-9][mps]|[ESWNPFC])\b/.exec(label);
      return tailTile ? `riichi:${normTile(tailTile[1])}` : 'riichi';
    }
    case 'hora':
      return a.target !== undefined && a.actor !== undefined && a.target !== a.actor ? 'ron' : 'tsumo';
    case 'chi': {
      const rawCons = Array.isArray(a.consumed) ? a.consumed : [];
      const cons = sortHandTiles(rawCons.map(normTile));
      return `chi:${cons.join('')}`;
    }
    case 'pon': {
      const rawCons = Array.isArray(a.consumed) ? a.consumed : [];
      const cons = sortHandTiles(rawCons.map(normTile));
      return `pon:${cons.join('')}`;
    }
    case 'daiminkan':
      return `kan:${normTile(a.pai).replace('r', '')}`;
    case 'ankan': {
      const rawCons = Array.isArray(a.consumed) ? a.consumed : [];
      const first = rawCons[0] || a.pai || '1m';
      return `ankan:${normTile(first).replace('r', '')}`;
    }
    case 'kakan':
      return `kakan:${normTile(a.pai)}`;
    case 'kita':
      return 'kita';
    case 'ryukyoku':
      return 'kyushu';
    default:
      return a.type;
  }
}

export function groupMikiriCandidates(
  topK: ReadonlyArray<ActionCandidate> | undefined,
  handDealIn?: Record<string, number>,
  handDangerPoints?: Record<string, number>,
): Array<{ action: string; prob: number; dealIn?: number; dangerPoints?: number }> {
  const grouped = new Map<
    string,
    { action: string; prob: number; dealIn?: number; dangerPoints?: number }
  >();
  for (const c of topK || []) {
    const action = mikiriCandToActionStr(c);
    const tile = action.startsWith('riichi:') ? action.slice(7) : action;
    const prev = grouped.get(action);
    const p = Number(c.prob || 0);
    if (prev) {
      prev.prob += p;
    } else {
      grouped.set(action, {
        action,
        prob: p,
        dealIn: handDealIn?.[tile],
        dangerPoints: handDangerPoints?.[tile],
      });
    }
  }
  return Array.from(grouped.values()).sort((a, b) => b.prob - a.prob);
}

function createMikiriTransport(): WorkerTransport {
  const worker = new Worker(new URL('../engines/mikiri/worker.ts', import.meta.url), {
    type: 'module',
  });
  return {
    postMessage(msg: WorkerRequest) {
      worker.postMessage(msg);
    },
    onMessage(handler: (msg: WorkerResponse) => void) {
      worker.addEventListener('message', (ev: MessageEvent<WorkerResponse>) => handler(ev.data));
    },
    onError(handler: (err: Error) => void) {
      worker.addEventListener('error', (ev: ErrorEvent) =>
        handler(new Error(`mikiri worker error: ${ev.message || 'unknown'}`)),
      );
    },
    terminate() {
      worker.terminate();
    },
  };
}

class WarmSimpleWorker {
  private worker: Worker;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: { json?: string }) => void; reject: (e: Error) => void }>();

  constructor(worker: Worker) {
    this.worker = worker;
    this.worker.onmessage = (
      ev: MessageEvent<{ id: number; ok: boolean; json?: string; error?: string }>,
    ) => {
      const msg = ev.data;
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.ok) p.resolve({ json: msg.json });
      else p.reject(new Error(msg.error || 'Worker error'));
    };
    this.worker.onerror = (ev) => {
      const err = new Error(ev.message || 'Worker crashed');
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    };
  }

  call(payload: Record<string, unknown>, transfer?: Transferable[], timeoutMs = 15000): Promise<{ json?: string }> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? window.setTimeout(() => {
              if (this.pending.delete(id)) {
                reject(new Error('Worker timeout'));
              }
            }, timeoutMs)
          : null;
      this.pending.set(id, {
        resolve: (v) => {
          if (timer !== null) window.clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          if (timer !== null) window.clearTimeout(timer);
          reject(e);
        },
      });
      if (transfer?.length) this.worker.postMessage({ ...payload, id }, transfer);
      else this.worker.postMessage({ ...payload, id });
    });
  }

  close(): void {
    try {
      this.worker.terminate();
    } catch {
      // ignore
    }
  }
}

function createPrismWorker(): WarmSimpleWorker {
  return new WarmSimpleWorker(
    new Worker(new URL('../engines/prismWorker.ts', import.meta.url), { type: 'module' }),
  );
}

function createPxrWorker(): WarmSimpleWorker {
  return new WarmSimpleWorker(
    new Worker(new URL('../engines/pxrWorker.ts', import.meta.url), { type: 'module' }),
  );
}

interface MiaiSeatRunner {
  kind: 'miai';
  client: MikiriClient;
  seat: number;
  players: 3 | 4;
  eastOnly: boolean;
  opt: LiveAiOption;
  roundKey: string;
  fedCount: number;
  pendingRiichiDiscard: string | null;
  queue: Promise<unknown>;
  recovering: boolean;
}

interface SharedWorkerSeatRunner {
  kind: 'prism' | 'pxr';
  worker: WarmSimpleWorker;
  seat: number;
  eastOnly: boolean;
}

type SeatRunner = MiaiSeatRunner | SharedWorkerSeatRunner;

export function matchCandidateToLegal(
  candidates: Array<{ action: string; prob: number }>,
  legal: LiveLegalAction[],
): LiveLegalAction {
  if (legal.length === 1) return legal[0];
  for (const c of candidates) {
    const raw = (c.action || '').trim();
    if (!raw) continue;
    // 1. Exact canonical match
    const exact = legal.find((l) => l.actionStr === raw);
    if (exact) return exact;

    // 2. Normalized tile match (e.g. red/black five mismatch or riichi:5m vs riichi:5mr)
    if (raw.startsWith('riichi:')) {
      const t = raw.slice(7);
      const byKind = legal.find((l) => l.kind === 'riichi' && l.tile && tileKind(l.tile) === tileKind(t));
      if (byKind) return byKind;
    } else if (raw === 'riichi') {
      const anyR = legal.find((l) => l.kind === 'riichi');
      if (anyR) return anyR;
    } else if (raw === 'ron' || raw === 'tsumo') {
      const win = legal.find((l) => l.kind === 'ron' || l.kind === 'tsumo');
      if (win) return win;
    } else if (raw === 'pass' || raw === 'skip' || raw === 'none') {
      const pass = legal.find((l) => l.kind === 'pass');
      if (pass) return pass;
    } else if (raw.startsWith('pon:')) {
      const wantRed = raw.includes('r');
      const pon =
        legal.find((l) => l.kind === 'pon' && Boolean(l.consumed?.some(isRedTile)) === wantRed) ??
        legal.find((l) => l.kind === 'pon');
      if (pon) return pon;
    } else if (raw.startsWith('chi:')) {
      const body = raw.slice(4);
      const chi =
        legal.find((l) => l.kind === 'chi' && l.actionStr.replace(/r/g, '') === `chi:${body.replace(/r/g, '')}`) ??
        legal.find((l) => l.kind === 'chi');
      if (chi) return chi;
    } else if (raw.startsWith('kan:') || raw.startsWith('daiminkan')) {
      const dk = legal.find((l) => l.kind === 'daiminkan');
      if (dk) return dk;
    } else if (raw.startsWith('ankan:')) {
      const k = tileKind(raw.slice(6));
      const ak = legal.find((l) => l.kind === 'ankan' && l.tile && tileKind(l.tile) === k);
      if (ak) return ak;
    } else if (raw.startsWith('kakan:')) {
      const k = tileKind(raw.slice(6));
      const kk = legal.find((l) => l.kind === 'kakan' && l.tile && tileKind(l.tile) === k);
      if (kk) return kk;
    } else if (raw === 'kita' || raw === 'nukidora') {
      const kt = legal.find((l) => l.kind === 'kita');
      if (kt) return kt;
    } else if (raw === 'kyushu' || raw === 'kyushukyuhai') {
      const ky = legal.find((l) => l.kind === 'kyushu');
      if (ky) return ky;
    } else {
      // Plain discard by kind
      const k = tileKind(raw);
      if (k >= 0) {
        const d = legal.find((l) => l.kind === 'discard' && l.tile && tileKind(l.tile) === k);
        if (d) return d;
      }
    }
  }

  // Safe deterministic fallback: win > pass > last discard
  return (
    legal.find((l) => l.kind === 'tsumo' || l.kind === 'ron') ??
    legal.find((l) => l.kind === 'pass') ??
    legal.find((l) => l.kind === 'discard') ??
    legal[0]
  );
}

const PHYS_TILES_4P: string[] = [
  '1m','2m','3m','4m','5m','6m','7m','8m','9m',
  '1p','2p','3p','4p','5p','6p','7p','8p','9p',
  '1s','2s','3s','4s','5s','6s','7s','8s','9s',
  'E','S','W','N','P','F','C',
];
const PHYS_TILES_3P: string[] = [
  '1m','9m',
  '1p','2p','3p','4p','5p','6p','7p','8p','9p',
  '1s','2s','3s','4s','5s','6s','7s','8s','9s',
  'E','S','W','N','P','F','C',
];

const MIAI_POINT_TIERS = [1500, 3000, 5200, 8000, 12000, 18000];

function extractDangerMetricsFromTileDanger(
  res: StepAnalysisResult | null,
  players: 3 | 4,
): {
  oppDanger?: Record<string, number[]>;
  handDealIn?: Record<string, number>;
  handDangerPoints?: Record<string, number>;
  oppTenpai?: number[];
} {
  const td = res?.tile_danger;
  if (!td || !td.probs?.length) return {};
  const tiles = players === 3 ? PHYS_TILES_3P : PHYS_TILES_4P;
  const nOpp = td.opponents;
  const nCls = td.classes;
  const tiers = MIAI_POINT_TIERS.slice(0, Math.max(0, nCls - 1));
  const oppDanger: Record<string, number[]> = {};
  const handDealIn: Record<string, number> = {};
  const handDangerPoints: Record<string, number> = {};
  const sumOppRisk = new Array<number>(nOpp).fill(0);
  const maxOppRisk = new Array<number>(nOpp).fill(0);

  for (let row = 0; row < tiles.length && row < td.physical_tiles; row++) {
    const arr: number[] = [];
    let safeProd = 1;
    let pSum = 0;
    let ptsWeighted = 0;
    for (let o = 0; o < nOpp; o++) {
      const base = (row * nOpp + o) * nCls;
      const pSafe = Math.max(0, Math.min(1, td.probs[base] ?? 1));
      const pHit = Math.max(0, Math.min(1, 1 - pSafe));
      arr.push(pHit);
      safeProd *= 1 - pHit;
      pSum += pHit;
      sumOppRisk[o] += pHit;
      if (pHit > maxOppRisk[o]) maxOppRisk[o] = pHit;
      for (let c = 1; c < nCls; c++) {
        ptsWeighted += Math.max(0, td.probs[base + c] ?? 0) * (tiers[c - 1] ?? 8000);
      }
    }
    const combined = Math.max(0, Math.min(1, 1 - safeProd));
    const expPts = pSum > 1e-6 ? Math.round(ptsWeighted / pSum / 100) * 100 : 0;
    const baseTile = tiles[row];
    const setTile = (t: string) => {
      oppDanger[t] = arr;
      handDealIn[t] = combined;
      if (expPts > 0) handDangerPoints[t] = expPts;
    };
    setTile(baseTile);
    if (baseTile === '5m') setTile('5mr');
    else if (baseTile === '5p') setTile('5pr');
    else if (baseTile === '5s') setTile('5sr');
  }
  const expectedWaits = players === 3 ? 1.9 : 1.8;
  const oppTenpai = maxOppRisk.map((mx, o) =>
    Math.max(0, Math.min(0.99, Math.max(mx, sumOppRisk[o] / expectedWaits))),
  );
  return { oppDanger, handDealIn, handDangerPoints, oppTenpai };
}

export interface HumanCoachEval {
  candidates: Array<{ action: string; prob: number; dealIn?: number; dangerPoints?: number }>;
  /** Per-tile per-opponent deal-in risk: [shimo, toimen, kami] (4P) or [shimo, kami] (3P), or [overall] for Prism */
  oppDanger?: Record<string, number[]>;
  handDealIn?: Record<string, number>;
  handDangerPoints?: Record<string, number>;
  /** Per-seat tenpai probabilities (absolute seat 0..players-1) */
  tenpai?: number[];
  /** Miai expected placement distribution [1st, 2nd, 3rd, (4th)] */
  valueProbs?: number[];
}

export class LiveAiPool {
  private seatRunners = new Map<number, SeatRunner>();
  private coachRunner: SeatRunner | null = null;
  private sharedWorkers = new Map<string, WarmSimpleWorker>();
  private bytesCache = new Map<string, Uint8Array>();
  private coachQueue: Promise<unknown> = Promise.resolve();
  private lastCoachEvalKey = '';
  private lastCoachEvalRes: HumanCoachEval | null = null;

  private async initRunner(
    seat: number,
    opt: LiveAiOption,
    players: 3 | 4,
    eastOnly: boolean,
    onStatus?: (msg: string, pct?: number) => void,
    roleLabel?: string,
    stepRange?: { startPct: number; midPct: number; endPct: number },
    forceWasm = false,
  ): Promise<SeatRunner> {
    const wasmMikiriUrl = new URL('/mikiri/mikiri.mjs', window.location.origin).href;
    const wgslMikiriUrl = new URL('/mikiri/wgsl/mikiri_v1.wgsl', window.location.origin).href;
    const wasmPrismUrl = new URL(`/prism/prism_wasm.wasm?v=${import.meta.env.PAIPU_BUILD_ID}`, window.location.origin).href;
    const wasmPxrUrl = new URL(`/pxr/pxr_wasm.wasm?v=${import.meta.env.PAIPU_BUILD_ID}`, window.location.origin).href;

    const prefix = roleLabel ? `${roleLabel}: ` : '';
    onStatus?.(`${prefix}${opt.label} 모델 읽는 중…`, stepRange?.startPct);
    let bytes = this.bytesCache.get(opt.model.id);
    if (!bytes) {
      bytes = await loadModelBytes(opt.model.id);
      this.bytesCache.set(opt.model.id, bytes);
    }
    onStatus?.(`${prefix}${opt.label} 초기화 중…`, stepRange?.midPct);

    if (opt.model.engine === 'miai') {
      // Pin live single-step AI play inference to background-thread CPU WASM SIMD128 on ALL platforms
      // (Web, Desktop WebView2, Mobile). Running live WebGPU GPUDevices alongside a live 3D canvas
      // contends with the browser GPU queue and triggers D3D12/Dawn mapAsync 8s+ stalls on Windows
      // Chrome/Edge as well as desktop apps; WASM SIMD128 runs single-step inference in ~15-40ms
      // with zero GPU contention and zero freezes. (Full-game batch review still uses WebGPU.)
      const client = await MikiriClient.create({
        modelBytes: bytes,
        wasmUrl: wasmMikiriUrl,
        wgslUrl: wgslMikiriUrl,
        transport: createMikiriTransport(),
        seat,
        eastOnly,
        bot: opt.bot || 'B',
        topK: 16,
        backend: 'wasm',
      });
      await client.feed({ type: 'start_game' }, { withOutcome: false, timeoutMs: 5000 });
      logLiveDiag(
        'info',
        'worker',
        'miai_init',
        `s=${seat} key=${opt.key} backend=${client.backend}${forceWasm ? ' recovered' : ''}`,
      );
      onStatus?.(`${prefix}${opt.label} 준비 완료`, stepRange?.endPct);
      return {
        kind: 'miai',
        client,
        seat,
        players,
        eastOnly,
        opt,
        roundKey: '',
        fedCount: 0,
        pendingRiichiDiscard: null,
        queue: Promise.resolve(),
        recovering: false,
      };
    }
    if (opt.model.engine === 'prism') {
      let worker = this.sharedWorkers.get(opt.model.id);
      if (!worker) {
        worker = createPrismWorker();
        const copy = new Uint8Array(bytes);
        await worker.call(
          {
            kind: 'init',
            wasmUrl: wasmPrismUrl,
            modelJson: JSON.stringify(opt.model.modelJson ?? {}),
            weightsBytes: copy,
          },
          [copy.buffer],
        );
        this.sharedWorkers.set(opt.model.id, worker);
      }
      onStatus?.(`${prefix}${opt.label} 준비 완료`, stepRange?.endPct);
      return { kind: 'prism', worker, seat, eastOnly };
    }
    let worker = this.sharedWorkers.get(opt.model.id);
    if (!worker) {
      worker = createPxrWorker();
      const copy = new Uint8Array(bytes);
      await worker.call({ kind: 'init', wasmUrl: wasmPxrUrl, ptBytes: copy }, [copy.buffer]);
      this.sharedWorkers.set(opt.model.id, worker);
    }
    onStatus?.(`${prefix}${opt.label} 준비 완료`, stepRange?.endPct);
    return { kind: 'pxr', worker, seat, eastOnly };
  }

  async initForMatch(opts: {
    mode: GameMode;
    eastOnly: boolean;
    seatOptions: Map<number, LiveAiOption>;
    coachSeat?: number;
    coachOption?: LiveAiOption | null;
    onStatus?: (msg: string, pct?: number) => void;
  }): Promise<void> {
    this.close();
    const players: 3 | 4 = opts.mode === '3p' ? 3 : 4;
    const hasCoach = typeof opts.coachSeat === 'number' && Boolean(opts.coachOption);
    const totalSteps = Math.max(1, opts.seatOptions.size + (hasCoach ? 1 : 0));
    let stepIdx = 0;
    const rangeFor = (idx: number) => ({
      startPct: Math.round((idx / totalSteps) * 100),
      midPct: Math.round(((idx + 0.35) / totalSteps) * 100),
      endPct: Math.round(((idx + 1) / totalSteps) * 100),
    });

    for (const [seat, opt] of opts.seatOptions.entries()) {
      const range = rangeFor(stepIdx++);
      this.seatRunners.set(
        seat,
        await this.initRunner(seat, opt, players, opts.eastOnly, opts.onStatus, undefined, range),
      );
    }

    if (hasCoach && opts.coachOption && typeof opts.coachSeat === 'number') {
      const range = rangeFor(stepIdx++);
      this.coachRunner = await this.initRunner(
        opts.coachSeat,
        opts.coachOption,
        players,
        opts.eastOnly,
        opts.onStatus,
        '실시간 평가 AI',
        range,
      );
    }
  }

  async ensureCoachRunner(opts: {
    seat: number;
    option: LiveAiOption;
    mode: GameMode;
    eastOnly: boolean;
  }): Promise<void> {
    if (this.coachRunner) return;
    const players: 3 | 4 = opts.mode === '3p' ? 3 : 4;
    this.coachRunner = await this.initRunner(opts.seat, opts.option, players, opts.eastOnly);
  }

  private serializeMiai<T>(runner: MiaiSeatRunner, task: () => Promise<T>): Promise<T> {
    const next = runner.queue.then(task, task);
    runner.queue = next.catch(() => null);
    return next;
  }

  private scheduleMiaiRecovery(
    slot: { kind: 'seat'; seat: number } | { kind: 'coach' },
    stale: MiaiSeatRunner,
  ): void {
    if (stale.recovering) return;
    stale.recovering = true;
    const slotLabel = slot.kind === 'seat' ? `seat=${slot.seat}` : 'coach';
    logLiveDiag('warn', 'worker', 'miai_recover_start', `${slotLabel} key=${stale.opt.key}`);
    try {
      void stale.client.close();
    } catch {
      // ignore
    }
    void this.initRunner(
      stale.seat,
      stale.opt,
      stale.players,
      stale.eastOnly,
      undefined,
      undefined,
      undefined,
      true,
    )
      .then((fresh) => {
        if (slot.kind === 'seat') {
          if (this.seatRunners.get(slot.seat) === stale) {
            this.seatRunners.set(slot.seat, fresh);
            logLiveDiag('info', 'worker', 'miai_recover_ok', `${slotLabel} key=${stale.opt.key}`);
          } else if (fresh.kind === 'miai') {
            void fresh.client.close();
          }
        } else {
          if (this.coachRunner === stale) {
            this.coachRunner = fresh;
            logLiveDiag('info', 'worker', 'miai_recover_ok', `${slotLabel} key=${stale.opt.key}`);
          } else if (fresh.kind === 'miai') {
            void fresh.client.close();
          }
        }
      })
      .catch((err) => {
        logLiveDiag(
          'error',
          'worker',
          'miai_recover_fail',
          `${slotLabel} ${err instanceof Error ? err.message : String(err)}`,
        );
      });
  }

  /**
   * Evaluate the human player's current decision using the configured Coach AI.
   * Serialized via `coachQueue` with per-step caching so rapid mode toggles,
   * concurrent triggers, or Undo never corrupt the stateful Miai runner.
   */
  async evaluateHumanTurn(
    roundKey: string,
    roundEvents: MjaiEvent[],
    wantDanger: boolean,
  ): Promise<HumanCoachEval | null> {
    const evSnapshot = roundEvents.slice();
    const runTask = async (): Promise<HumanCoachEval | null> => {
      const runner = this.coachRunner;
      if (!runner) return null;
      const cacheKey = `${roundKey}:${evSnapshot.length}`;
      if (this.lastCoachEvalKey === cacheKey && this.lastCoachEvalRes) {
        return this.lastCoachEvalRes;
      }
      try {
        if (runner.kind === 'miai') {
          if (runner.recovering) return null;
          if (runner.roundKey !== roundKey || evSnapshot.length < runner.fedCount) {
            if (evSnapshot.length < runner.fedCount) {
              await runner.client.resetHand({ timeoutMs: 3000 });
            }
            runner.roundKey = roundKey;
            runner.fedCount = 0;
            runner.pendingRiichiDiscard = null;
          }
          let lastRes: StepAnalysisResult | null = null;
          if (runner.fedCount < evSnapshot.length) {
            const batch = evSnapshot
              .slice(runner.fedCount)
              .map((ev) => makePrivateMikiriEvent(ev, runner.seat, runner.players));
            const feedTimeout = batch.length > 20 ? 7500 : 4500;
            lastRes = await runner.client.feed(batch, { withOutcome: true, timeoutMs: feedTimeout });
            runner.fedCount = evSnapshot.length;
          }
          const dm = extractDangerMetricsFromTileDanger(lastRes, runner.players);
          const candidates = groupMikiriCandidates(lastRes?.top_k, dm.handDealIn, dm.handDangerPoints);
          // Convert relative oppTenpai -> absolute seat array
          let tenpai: number[] | undefined;
          if (dm.oppTenpai?.length) {
            tenpai = new Array<number>(runner.players).fill(0);
            for (let o = 0; o < dm.oppTenpai.length; o++) {
              tenpai[(runner.seat + 1 + o) % runner.players] = dm.oppTenpai[o];
            }
          }
          const res: HumanCoachEval = {
            candidates,
            oppDanger: wantDanger ? dm.oppDanger : dm.oppDanger,
            handDealIn: dm.handDealIn,
            handDangerPoints: dm.handDangerPoints,
            tenpai,
            valueProbs: Array.isArray(lastRes?.value_probs) ? lastRes!.value_probs : undefined,
          };
          if (candidates.length > 0) {
            this.lastCoachEvalKey = cacheKey;
            this.lastCoachEvalRes = res;
          }
          return res;
        }

        const resp = await runner.worker.call(
          {
            kind: 'eval_whatif',
            reqJson: JSON.stringify({
              prefix: evSnapshot,
              seat: runner.seat,
              east_only: runner.eastOnly,
            }),
          },
          undefined,
          6000,
        );
        const parsed = JSON.parse(resp.json || '{}') as {
          candidates?: ReviewCandidate[];
          tenpai?: number[];
          hand_deal_in?: Record<string, number>;
          hand_danger_points?: Record<string, number>;
        };
        const handDealIn: Record<string, number> = {};
        const oppDanger: Record<string, number[]> = {};
        if (parsed.hand_deal_in) {
          for (const [tile, val] of Object.entries(parsed.hand_deal_in)) {
            const p = Math.max(0, Math.min(1, Number(val || 0)));
            handDealIn[tile] = p;
            oppDanger[tile] = [p];
          }
        }
        const handDangerPoints = parsed.hand_danger_points || {};
        const candidates = (parsed.candidates || []).map((c) => {
          const tile = c.action.startsWith('riichi:') ? c.action.slice(7) : c.action;
          return {
            action: c.action,
            prob: Number(c.prob || 0),
            dealIn: handDealIn[tile],
            dangerPoints: handDangerPoints[tile],
          };
        });
        const res: HumanCoachEval = {
          candidates,
          oppDanger: Object.keys(oppDanger).length ? oppDanger : undefined,
          handDealIn: Object.keys(handDealIn).length ? handDealIn : undefined,
          handDangerPoints: Object.keys(handDangerPoints).length ? handDangerPoints : undefined,
          tenpai: Array.isArray(parsed.tenpai) ? parsed.tenpai : undefined,
        };
        if (candidates.length > 0) {
          this.lastCoachEvalKey = cacheKey;
          this.lastCoachEvalRes = res;
        }
        return res;
      } catch (err) {
        logLiveDiag(
          'warn',
          'ai',
          'coach_err',
          `kind=${runner.kind} ${err instanceof Error ? err.message : String(err)}`,
        );
        if (runner.kind === 'miai') {
          runner.roundKey = '';
          runner.fedCount = 0;
          this.scheduleMiaiRecovery({ kind: 'coach' }, runner);
        }
        return null;
      }
    };
    const next = this.coachQueue.then(runTask, runTask);
    this.coachQueue = next.catch(() => null);
    return next;
  }

  /**
   * Evaluate one decision for an AI seat and return the chosen `LiveLegalAction` + top candidates.
   */
  async chooseAction(
    seat: number,
    roundKey: string,
    roundEvents: MjaiEvent[],
    legal: LiveLegalAction[],
  ): Promise<{ chosen: LiveLegalAction; topCandidates: Array<{ action: string; prob: number }> }> {
    if (legal.length === 1) {
      return { chosen: legal[0], topCandidates: [{ action: legal[0].actionStr, prob: 1 }] };
    }
    const runner = this.seatRunners.get(seat);
    if (!runner) {
      return { chosen: matchCandidateToLegal([], legal), topCandidates: [] };
    }
    const evSnapshot = roundEvents.slice();
    const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();

    try {
      if (runner.kind === 'miai') {
        if (runner.recovering) {
          logLiveDiag('warn', 'ai', 'ai_recovering_fallback', `s=${seat} rk=${roundKey}`);
          return { chosen: matchCandidateToLegal([], legal), topCandidates: [] };
        }
        return await this.serializeMiai(runner, async () => {
          if (runner.recovering) {
            logLiveDiag('warn', 'ai', 'ai_recovering_fallback', `s=${seat} rk=${roundKey}`);
            return { chosen: matchCandidateToLegal([], legal), topCandidates: [] };
          }
          if (runner.roundKey !== roundKey || evSnapshot.length < runner.fedCount) {
            if (evSnapshot.length < runner.fedCount) {
              await runner.client.resetHand({ timeoutMs: 3000 });
            }
            runner.roundKey = roundKey;
            runner.fedCount = 0;
            runner.pendingRiichiDiscard = null;
          }
          let lastRes: StepAnalysisResult | null = null;
          if (runner.fedCount < evSnapshot.length) {
            const batch = evSnapshot
              .slice(runner.fedCount)
              .map((ev) => makePrivateMikiriEvent(ev, runner.seat, runner.players));
            const feedTimeout = batch.length > 20 ? 7000 : 3500;
            lastRes = await runner.client.feed(batch, { withOutcome: false, timeoutMs: feedTimeout });
            runner.fedCount = evSnapshot.length;
          }
          const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt;
          if (elapsed > 2000) {
            logLiveDiag('warn', 'ai', 'ai_slow', `s=${seat} miai ${Math.round(elapsed)}ms evN=${evSnapshot.length}`);
          }
          const top = (lastRes?.top_k || []).map((c) => ({
            action: mikiriCandToActionStr(c),
            prob: Number(c.prob || 0),
          }));

          // Handle Mikiri's 2-step riichi declaration (reach -> dahai) cleanly:
          // If Miai's top choice is bare `riichi`, ask Mikiri what discard follows `reach`!
          if (top.length > 0 && top[0].action === 'riichi') {
            const riichiLegals = legal.filter((l) => l.kind === 'riichi');
            if (riichiLegals.length === 1) {
              return { chosen: riichiLegals[0], topCandidates: top.slice(0, 5) };
            }
            // Prefer highest-prob discard candidate among tenpai-preserving riichi discards
            const bestRiichi =
              riichiLegals.find((r) => top.some((t) => t.action === r.tile)) ?? riichiLegals[0];
            if (bestRiichi) {
              return { chosen: bestRiichi, topCandidates: top.slice(0, 5) };
            }
          }
          return {
            chosen: matchCandidateToLegal(top, legal),
            topCandidates: top.slice(0, 5),
          };
        });
      }

      // Prism or PxR warm worker via eval_whatif on current round prefix
      const resp = await runner.worker.call(
        {
          kind: 'eval_whatif',
          reqJson: JSON.stringify({
            prefix: evSnapshot,
            seat: runner.seat,
            east_only: runner.eastOnly,
          }),
        },
        undefined,
        5000,
      );
      const parsed = JSON.parse(resp.json || '{}') as { candidates?: ReviewCandidate[] };
      const top = (parsed.candidates || []).map((c) => ({
        action: c.action,
        prob: Number(c.prob || 0),
      }));
      return {
        chosen: matchCandidateToLegal(top, legal),
        topCandidates: top.slice(0, 5),
      };
    } catch (err) {
      const elapsed = Math.round(
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt,
      );
      logLiveDiag(
        'error',
        'ai',
        'ai_choose_err',
        `s=${seat} kind=${runner.kind} ${elapsed}ms ${err instanceof Error ? err.message : String(err)}`,
      );
      if (runner.kind === 'miai') {
        runner.roundKey = '';
        runner.fedCount = 0;
        this.scheduleMiaiRecovery({ kind: 'seat', seat }, runner);
      }
      return { chosen: matchCandidateToLegal([], legal), topCandidates: [] };
    }
  }

  /**
   * Notify Miai clients of end_kyoku when a round finishes so their internal state resets cleanly.
   */
  async finishRound(roundKey: string, roundEvents: MjaiEvent[]): Promise<void> {
    const evSnapshot = roundEvents.slice();
    const tasks: Array<Promise<void>> = [];
    for (const [seat, runner] of this.seatRunners.entries()) {
      if (runner.kind !== 'miai' || runner.recovering) continue;
      tasks.push(
        this.serializeMiai(runner, async () => {
          if (runner.recovering) return;
          if (runner.roundKey !== roundKey || evSnapshot.length < runner.fedCount) {
            runner.roundKey = roundKey;
            runner.fedCount = 0;
          }
          if (runner.fedCount < evSnapshot.length) {
            const batch = evSnapshot
              .slice(runner.fedCount)
              .map((ev) => makePrivateMikiriEvent(ev, runner.seat, runner.players));
            await runner.client.feed(batch, { withOutcome: false, timeoutMs: 3500 });
            runner.fedCount = evSnapshot.length;
          }
        }).catch((err) => {
          logLiveDiag(
            'warn',
            'ai',
            'finish_round_err',
            `s=${seat} ${err instanceof Error ? err.message : String(err)}`,
          );
          runner.roundKey = '';
          runner.fedCount = 0;
          this.scheduleMiaiRecovery({ kind: 'seat', seat }, runner);
        }),
      );
    }
    const coach = this.coachRunner;
    if (coach?.kind === 'miai' && !coach.recovering) {
      const p = this.coachQueue
        .then(async () => {
          if (this.coachRunner !== coach || coach.recovering) return;
          if (coach.roundKey !== roundKey || evSnapshot.length < coach.fedCount) {
            coach.roundKey = roundKey;
            coach.fedCount = 0;
          }
          if (coach.fedCount < evSnapshot.length) {
            const batch = evSnapshot
              .slice(coach.fedCount)
              .map((ev) => makePrivateMikiriEvent(ev, coach.seat, coach.players));
            await coach.client.feed(batch, { withOutcome: false, timeoutMs: 3500 });
            coach.fedCount = evSnapshot.length;
          }
        })
        .catch(() => {
          coach.roundKey = '';
          coach.fedCount = 0;
          this.scheduleMiaiRecovery({ kind: 'coach' }, coach);
        });
      this.coachQueue = p;
      tasks.push(p);
    }
    await Promise.all(tasks);
  }

  isActive(): boolean {
    return this.seatRunners.size > 0 || this.coachRunner !== null || this.sharedWorkers.size > 0;
  }

  close(): void {
    for (const r of this.seatRunners.values()) {
      if (r.kind === 'miai') {
        try {
          r.client.close();
        } catch {
          // ignore
        }
      }
    }
    this.seatRunners.clear();
    if (this.coachRunner?.kind === 'miai') {
      try {
        this.coachRunner.client.close();
      } catch {
        // ignore
      }
    }
    this.coachRunner = null;
    this.lastCoachEvalKey = '';
    this.lastCoachEvalRes = null;
    this.coachQueue = Promise.resolve();
    for (const w of this.sharedWorkers.values()) {
      w.close();
    }
    this.sharedWorkers.clear();
    this.bytesCache.clear();
  }
}
