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

function mikiriCandToActionStr(c: ActionCandidate): string {
  const a = c.mjai;
  if (!a || !a.type) return c.label === 'none' || c.label === 'pass' ? 'skip' : c.label || 'skip';
  switch (a.type) {
    case 'none':
      return 'skip';
    case 'dahai':
      return normTile(a.pai);
    case 'reach':
      return a.pai ? `riichi:${normTile(a.pai)}` : 'riichi';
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

  constructor(url: URL) {
    this.worker = new Worker(url, { type: 'module' });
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

  call(payload: Record<string, unknown>, transfer?: Transferable[]): Promise<{ json?: string }> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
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

interface MiaiSeatRunner {
  kind: 'miai';
  client: MikiriClient;
  seat: number;
  players: 3 | 4;
  roundKey: string;
  fedCount: number;
  pendingRiichiDiscard: string | null;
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

export class LiveAiPool {
  private seatRunners = new Map<number, SeatRunner>();
  private sharedWorkers = new Map<string, WarmSimpleWorker>();
  private bytesCache = new Map<string, Uint8Array>();

  async initForMatch(opts: {
    mode: GameMode;
    eastOnly: boolean;
    seatOptions: Map<number, LiveAiOption>;
    onStatus?: (msg: string) => void;
  }): Promise<void> {
    this.close();
    const players: 3 | 4 = opts.mode === '3p' ? 3 : 4;
    const wasmMikiriUrl = new URL('/mikiri/mikiri.mjs', window.location.origin).href;
    const wgslMikiriUrl = new URL('/mikiri/wgsl/mikiri_v1.wgsl', window.location.origin).href;
    const wasmPrismUrl = new URL('/prism/prism_wasm.wasm', window.location.origin).href;
    const wasmPxrUrl = new URL('/pxr/pxr_wasm.wasm', window.location.origin).href;

    for (const [seat, opt] of opts.seatOptions.entries()) {
      opts.onStatus?.(`${opt.label} 초기화 중…`);
      let bytes = this.bytesCache.get(opt.model.id);
      if (!bytes) {
        bytes = await loadModelBytes(opt.model.id);
        this.bytesCache.set(opt.model.id, bytes);
      }

      if (opt.model.engine === 'miai') {
        const client = await MikiriClient.create({
          modelBytes: bytes,
          wasmUrl: wasmMikiriUrl,
          wgslUrl: wgslMikiriUrl,
          transport: createMikiriTransport(),
          seat,
          eastOnly: opts.eastOnly,
          bot: opt.bot || 'B',
          topK: 16,
          backend: 'auto',
        });
        await client.feed({ type: 'start_game' }, { withOutcome: false });
        this.seatRunners.set(seat, {
          kind: 'miai',
          client,
          seat,
          players,
          roundKey: '',
          fedCount: 0,
          pendingRiichiDiscard: null,
        });
      } else if (opt.model.engine === 'prism') {
        let worker = this.sharedWorkers.get(opt.model.id);
        if (!worker) {
          worker = new WarmSimpleWorker(new URL('../engines/prismWorker.ts', import.meta.url));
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
        this.seatRunners.set(seat, {
          kind: 'prism',
          worker,
          seat,
          eastOnly: opts.eastOnly,
        });
      } else if (opt.model.engine === 'pxr') {
        let worker = this.sharedWorkers.get(opt.model.id);
        if (!worker) {
          worker = new WarmSimpleWorker(new URL('../engines/pxrWorker.ts', import.meta.url));
          const copy = new Uint8Array(bytes);
          await worker.call({ kind: 'init', wasmUrl: wasmPxrUrl, ptBytes: copy }, [copy.buffer]);
          this.sharedWorkers.set(opt.model.id, worker);
        }
        this.seatRunners.set(seat, {
          kind: 'pxr',
          worker,
          seat,
          eastOnly: opts.eastOnly,
        });
      }
    }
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

    try {
      if (runner.kind === 'miai') {
        if (runner.roundKey !== roundKey) {
          runner.roundKey = roundKey;
          runner.fedCount = 0;
          runner.pendingRiichiDiscard = null;
        }
        let lastRes: StepAnalysisResult | null = null;
        for (let i = runner.fedCount; i < roundEvents.length; i++) {
          const ev = roundEvents[i];
          const priv = makePrivateMikiriEvent(ev, runner.seat, runner.players);
          lastRes = await runner.client.feed(priv, { withOutcome: false });
          runner.fedCount = i + 1;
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
      }

      // Prism or PxR warm worker via eval_whatif on current round prefix
      const resp = await runner.worker.call({
        kind: 'eval_whatif',
        reqJson: JSON.stringify({
          prefix: roundEvents,
          seat: runner.seat,
          east_only: runner.eastOnly,
        }),
      });
      const parsed = JSON.parse(resp.json || '{}') as { candidates?: ReviewCandidate[] };
      const top = (parsed.candidates || []).map((c) => ({
        action: c.action,
        prob: Number(c.prob || 0),
      }));
      return {
        chosen: matchCandidateToLegal(top, legal),
        topCandidates: top.slice(0, 5),
      };
    } catch {
      return { chosen: matchCandidateToLegal([], legal), topCandidates: [] };
    }
  }

  /**
   * Notify Miai clients of end_kyoku when a round finishes so their internal state resets cleanly.
   */
  async finishRound(roundKey: string, roundEvents: MjaiEvent[]): Promise<void> {
    for (const runner of this.seatRunners.values()) {
      if (runner.kind !== 'miai') continue;
      try {
        if (runner.roundKey !== roundKey) {
          runner.roundKey = roundKey;
          runner.fedCount = 0;
        }
        for (let i = runner.fedCount; i < roundEvents.length; i++) {
          const priv = makePrivateMikiriEvent(roundEvents[i], runner.seat, runner.players);
          await runner.client.feed(priv, { withOutcome: false });
          runner.fedCount = i + 1;
        }
      } catch {
        // ignore end-of-round sync hiccup
      }
    }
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
    for (const w of this.sharedWorkers.values()) {
      w.close();
    }
    this.sharedWorkers.clear();
  }
}
