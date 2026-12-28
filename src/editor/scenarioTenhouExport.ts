/**
 * Export a synthesized ScenarioSnapshot to standard Tenhou JSON (`/6/#json=...`)
 * for both 4-player and 3-player mahjong, plus `tenhou.net/6/` viewer deep links.
 */

import type { MjaiEvent } from '../engines/types.ts';
import { pnumForMode, type ScenarioSnapshot, type ScenarioSynthesizeResult } from './scenarioTypes.ts';
import { baseTileCode } from './scenarioValidator.ts';

const HONOR_TO_NUM: Record<string, number> = {
  E: 41,
  S: 42,
  W: 43,
  N: 44,
  P: 45,
  F: 46,
  C: 47,
};

const WIND_TO_IDX: Record<string, number> = {
  E: 0,
  S: 1,
  W: 2,
  N: 3,
};

export interface TenhouScenarioJson {
  title: [string, string];
  name: string[];
  rule: {
    disp: string;
    aka: number;
    aka51: number;
    aka52: number;
    aka53: number;
  };
  log: unknown[][];
}

export function mjaiTileToTenhouNum(tc: string): number {
  if (tc === '5mr') return 51;
  if (tc === '5pr') return 52;
  if (tc === '5sr') return 53;
  if (tc in HONOR_TO_NUM) return HONOR_TO_NUM[tc];
  const m = /^([1-9])([mps])$/.exec(tc);
  if (m) {
    const suit = m[2] === 'm' ? 1 : m[2] === 'p' ? 2 : 3;
    return suit * 10 + Number(m[1]);
  }
  throw new Error(`천봉 코드로 변환할 수 없는 패입니다: ${tc}`);
}

function formatCallString(
  ch: 'c' | 'p' | 'm' | 'k',
  paiNum: number,
  consumedNums: number[],
  posIdx: number,
): string {
  const parts = consumedNums.map((n) => String(n));
  const clamped = Math.max(0, Math.min(parts.length, posIdx));
  parts.splice(clamped, 0, `${ch}${paiNum}`);
  return parts.join('');
}

function resolveTenhouCallPos(
  actor: number,
  target: number,
  pnum: 3 | 4,
  isDaiminkan: boolean,
): number {
  if (pnum === 3) {
    const rel = (target - actor + 3) % 3;
    // Kamicha (+2) -> pos 0, Shimocha (+1) -> pos 2 (pon) / 3 (daiminkan)
    return rel === 2 ? 0 : isDaiminkan ? 3 : 2;
  }
  const rel = (target - actor + 4) % 4;
  // Kamicha (+3) -> 0, Toimen (+2) -> 1, Shimocha (+1) -> 2 (pon) / 3 (daiminkan)
  if (rel === 3) return 0;
  if (rel === 2) return 1;
  return isDaiminkan ? 3 : 2;
}

export function exportScenarioToTenhouJson(
  snap: ScenarioSnapshot,
  synth: ScenarioSynthesizeResult,
): TenhouScenarioJson {
  const pnum = pnumForMode(snap.mode);
  const startKyoku = synth.events.find((e) => e.type === 'start_kyoku');
  if (!startKyoku) {
    throw new Error('start_kyoku 이벤트를 찾을 수 없습니다.');
  }

  const bakazeIdx = WIND_TO_IDX[String(startKyoku.bakaze || 'E')] ?? 0;
  const kyokuNum = Number(startKyoku.kyoku || 1);
  const roundNo = bakazeIdx * 4 + Math.max(0, kyokuNum - 1);
  const honba = Number(startKyoku.honba || 0);
  const kyotaku = Number(startKyoku.kyotaku || 0);

  const rawScores = Array.isArray(startKyoku.scores)
    ? (startKyoku.scores as number[]).slice(0, pnum).map((x) => Math.trunc(Number(x) || 0))
    : snap.seats.slice(0, pnum).map((st) => st.score);

  const doraMarkers: number[] = [mjaiTileToTenhouNum(String(startKyoku.dora_marker || '1m'))];
  const rawTehais = Array.isArray(startKyoku.tehais) ? (startKyoku.tehais as string[][]) : [];
  const haipais: number[][] = Array.from({ length: pnum }, (_, s) =>
    (rawTehais[s] || []).map((t) => mjaiTileToTenhouNum(String(t))),
  );
  const draws: (number | string)[][] = Array.from({ length: pnum }, () => []);
  const discards: (number | string)[][] = Array.from({ length: pnum }, () => []);

  const pendingReach = new Set<number>();
  const ponPosMap = new Map<string, number>();

  let started = false;
  for (const ev of synth.events as MjaiEvent[]) {
    if (ev.type === 'start_kyoku') {
      started = true;
      continue;
    }
    if (!started) continue;
    if (ev.type === 'ryukyoku' || ev.type === 'end_kyoku' || ev.type === 'end_game') break;

    if (ev.type === 'dora') {
      if (ev.dora_marker) doraMarkers.push(mjaiTileToTenhouNum(String(ev.dora_marker)));
      continue;
    }

    const actor = Number(ev.actor ?? -1);
    if (actor < 0 || actor >= pnum) continue;

    if (ev.type === 'tsumo') {
      draws[actor].push(mjaiTileToTenhouNum(String(ev.pai)));
    } else if (ev.type === 'reach') {
      pendingReach.add(actor);
    } else if (ev.type === 'dahai') {
      const code = ev.tsumogiri ? 60 : mjaiTileToTenhouNum(String(ev.pai));
      if (pendingReach.has(actor)) {
        discards[actor].push(`r${code}`);
        pendingReach.delete(actor);
      } else {
        discards[actor].push(code);
      }
    } else if (ev.type === 'kita') {
      discards[actor].push('f44');
    } else if (ev.type === 'chi') {
      const paiNum = mjaiTileToTenhouNum(String(ev.pai));
      const consNums = ((ev.consumed as string[]) || []).map(mjaiTileToTenhouNum);
      draws[actor].push(formatCallString('c', paiNum, consNums, 0));
    } else if (ev.type === 'pon') {
      const paiStr = String(ev.pai);
      const paiNum = mjaiTileToTenhouNum(paiStr);
      const consNums = ((ev.consumed as string[]) || []).map(mjaiTileToTenhouNum);
      const target = Number(ev.target ?? (actor + pnum - 1) % pnum);
      const posIdx = resolveTenhouCallPos(actor, target, pnum, false);
      ponPosMap.set(`${actor}:${baseTileCode(paiStr)}`, posIdx);
      draws[actor].push(formatCallString('p', paiNum, consNums, posIdx));
    } else if (ev.type === 'daiminkan') {
      const paiNum = mjaiTileToTenhouNum(String(ev.pai));
      const consNums = ((ev.consumed as string[]) || []).map(mjaiTileToTenhouNum);
      const target = Number(ev.target ?? (actor + pnum - 1) % pnum);
      const posIdx = resolveTenhouCallPos(actor, target, pnum, true);
      draws[actor].push(formatCallString('m', paiNum, consNums, posIdx));
      discards[actor].push(0);
    } else if (ev.type === 'ankan') {
      const consNums = ((ev.consumed as string[]) || []).map(mjaiTileToTenhouNum);
      if (consNums.length === 4) {
        discards[actor].push(`${consNums[0]}${consNums[1]}${consNums[2]}a${consNums[3]}`);
      }
    } else if (ev.type === 'kakan') {
      const paiStr = String(ev.pai);
      const paiNum = mjaiTileToTenhouNum(paiStr);
      const consNums = ((ev.consumed as string[]) || []).map(mjaiTileToTenhouNum);
      const posIdx = ponPosMap.get(`${actor}:${baseTileCode(paiStr)}`) ?? 0;
      discards[actor].push(formatCallString('k', paiNum, consNums, Math.min(posIdx, 2)));
    }
  }

  const names = [
    snap.seats[0]?.name.trim() || '',
    snap.seats[1]?.name.trim() || '',
    snap.seats[2]?.name.trim() || '',
    pnum === 4 ? snap.seats[3]?.name.trim() || '' : '',
  ];

  const dispPlayers = pnum === 3 ? '三' : '四';
  const dispLen = snap.roundType === 2 ? '東' : snap.roundType === 1 ? '一' : '南';
  const dispAka = snap.akaEnabled ? '赤' : '';

  const logEntry: unknown[] = [
    [roundNo, honba, kyotaku],
    rawScores,
    doraMarkers,
    [],
    haipais[0] || [],
    draws[0] || [],
    discards[0] || [],
    haipais[1] || [],
    draws[1] || [],
    discards[1] || [],
    haipais[2] || [],
    draws[2] || [],
    discards[2] || [],
    pnum === 4 ? haipais[3] || [] : [],
    pnum === 4 ? draws[3] || [] : [],
    pnum === 4 ? discards[3] || [] : [],
    ['流局', new Array(pnum).fill(0)],
  ];

  return {
    title: [snap.sourceLabel?.trim() || '', ''],
    name: names,
    rule: {
      disp: `${dispPlayers}${dispLen}喰${dispAka}`,
      aka: snap.akaEnabled ? 1 : 0,
      aka51: snap.akaEnabled && pnum === 4 ? 1 : 0,
      aka52: snap.akaEnabled ? 1 : 0,
      aka53: snap.akaEnabled ? 1 : 0,
    },
    log: [logEntry],
  };
}

export function buildTenhouViewerUrl(doc: TenhouScenarioJson, heroSeat = 0): string {
  const jsonParam = encodeURIComponent(JSON.stringify(doc));
  const twPart = heroSeat > 0 ? `&tw=${heroSeat}` : '';
  return `https://tenhou.net/6/#json=${jsonParam}${twPart}&ts=0`;
}

/**
 * Extracts raw Tenhou JSON text if the user pasted a `tenhou.net/6/#json=...` URL.
 */
export function unwrapTenhouUrlInput(raw: string): string {
  const trimmed = raw.trim();
  const m = /[#&?]json=([^&]+)/i.exec(trimmed);
  if (m && /^https?:\/\/(?:www\.)?tenhou\.net\/6\//i.test(trimmed)) {
    try {
      return decodeURIComponent(m[1]);
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}
