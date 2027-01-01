/**
 * Client-side Tenhou JSON (4P & 3P from paipu-select, Majsoul, Tenhou, Riichi City, Hololive Mahjong)
 * to MJAI event stream converter.
 *
 * Mirrors `holo-tracker/holo_tracker/rec_to_tenhou.py` (`_reconstruct_tenhou_round_events` &
 * `convert_tenhou_to_mjai`) so Hololive Mahjong edge cases work reliably:
 *  - Hand-legality memoized backtracking to disambiguate interleaved pon/chi calls on repeat discards
 *  - Accurate 3P & 4P pon/daiminkan target seat decoding (both Tenhou & HoloJong direction markers)
 *  - Integer `pendingDora` kan-dora counter with MJAI-standard deferred open-kan reveal after `dahai`/`kita`/next kan
 *  - Immediate 4-Kan abort (`四槓散了` / `四開槓`) ending directly after `ankan`/`kakan`/`daiminkan`
 *  - Nagashi Mangan (`流し満貫`) whether encoded as ryukyoku or as `和了` with `流し満貫` yaku
 *  - Riichi stick (`kyotaku`) conservation and `aka_flag` extraction
 */

import type { MjaiEvent } from '../engines/types.ts';

const HONORS = ['E', 'S', 'W', 'N', 'P', 'F', 'C'] as const;

function tenhouTileToMjai(n: number): string {
  if (n === 51) return '5mr';
  if (n === 52) return '5pr';
  if (n === 53) return '5sr';
  if (n >= 41 && n <= 47) return HONORS[n - 41];
  const suit = Math.floor(n / 10);
  const num = n % 10;
  if (suit >= 1 && suit <= 3 && num >= 1 && num <= 9) {
    return `${num}${'mps'[suit - 1]}`;
  }
  throw new Error(`알 수 없는 천봉 패 코드입니다: ${n}`);
}

function parseDrawCall(raw: string, actor: number, pnum: 3 | 4): MjaiEvent | null {
  const s = String(raw);
  const mark = s.search(/[cpm]/);
  if (mark < 0) return null;
  const ch = s[mark];
  const nums = s.match(/\d\d/g);
  if (!nums || nums.length < 3) return null;
  const tiles = nums.map((x) => tenhouTileToMjai(Number(x)));

  if (ch === 'c') {
    const [pai] = tiles.splice(0, 1);
    const target = (actor + pnum - 1) % pnum;
    return { type: 'chi', actor, target, pai, consumed: tiles };
  }

  const posIdx = Math.floor(mark / 2);
  if (posIdx < 0 || posIdx >= tiles.length) return null;
  const [pai] = tiles.splice(posIdx, 1);

  let target: number;
  if (pnum === 3) {
    // Support both standard Tenhou 3P (`-` kamicha=pos0, `+` shimocha=pos2/3)
    // and HoloJong 4-seat-diff notation (`=` pos1 for 0<->2).
    if (posIdx === 0) {
      target = (actor + 2) % 3;
    } else if (posIdx === 1) {
      const candidate = (actor + 2) % 4;
      target = candidate < 3 && candidate !== actor ? candidate : (actor + 2) % 3;
    } else {
      target = (actor + 1) % 3;
    }
  } else {
    // 4P: pos 0 -> kamicha (+3), pos 1 -> toimen (+2), pos 2/3 -> shimocha (+1)
    const rel = posIdx === 0 ? 3 : posIdx === 1 ? 2 : 1;
    target = (actor + rel) % 4;
  }

  return {
    type: ch === 'p' ? 'pon' : 'daiminkan',
    actor,
    target,
    pai,
    consumed: tiles,
  };
}

function parseSelfKan(raw: string, actor: number): MjaiEvent | null {
  const s = String(raw);
  if (!/^(?:\d\d)*[ak](?:\d\d)+$/.test(s)) return null;
  const nums = s.match(/\d\d/g);
  if (!nums || nums.length < 4) return null;
  const consumed = nums.map((x) => tenhouTileToMjai(Number(x)));
  if (s.includes('a')) {
    return { type: 'ankan', actor, consumed };
  }
  const kIdx = Math.floor(s.indexOf('k') / 2);
  const [pai] = consumed.splice(Math.min(kIdx, consumed.length - 1), 1);
  return { type: 'kakan', actor, pai, consumed };
}

function detectTenhouPlayerCount(doc: Record<string, unknown>): 3 | 4 {
  if (String(doc.ratingc || '').toUpperCase() === 'PF3') return 3;
  if (Array.isArray(doc.name) && doc.name.length === 3) return 3;
  const logs = doc.log as unknown[][];
  if (!Array.isArray(logs) || logs.length === 0) return 4;
  const first = logs[0];
  const scores = first[1];
  if (Array.isArray(scores) && scores.length === 3) return 3;
  if (first.length === 14) return 3;
  const seat3Hand = first[13];
  if (first.length >= 17 && Array.isArray(seat3Hand) && seat3Hand.length === 0) return 3;
  return 4;
}

function isNagashiManganHoraResult(result: unknown[]): boolean {
  if (result[0] !== '和了' || result.length < 3) return false;
  let foundEntry = false;
  for (let i = 1; i + 1 < result.length; i += 2) {
    const detail = result[i + 1];
    if (!Array.isArray(detail)) return false;
    foundEntry = true;
    const hasNagashi = detail.some(
      (item) => typeof item === 'string' && /流し満貫|nagashi/i.test(item),
    );
    if (!hasNagashi) return false;
  }
  return foundEntry;
}

function isRonnedOnSeat(result: unknown[], seat: number): boolean {
  const head = String(result[0] || '');
  if (head === '三家和了' || head === '三家和') return true;
  if (head !== '和了' || isNagashiManganHoraResult(result)) return false;
  for (let i = 1; i + 1 < result.length; i += 2) {
    const detail = result[i + 1];
    if (
      Array.isArray(detail) &&
      detail.length >= 2 &&
      Number(detail[1]) === seat &&
      Number(detail[0]) !== seat
    ) {
      return true;
    }
  }
  return false;
}

function reconstructRoundEvents(params: {
  pnum: 3 | 4;
  oya: number;
  tehais: string[][];
  draws: (number | string)[][];
  discards: (number | string)[][];
  doraMarkers: string[];
  result: unknown[];
}): MjaiEvent[] {
  const { pnum, oya, tehais, draws, discards, doraMarkers, result } = params;
  const drawLens = Array.from({ length: pnum }, (_, p) => draws[p]?.length ?? 0);
  const discLens = Array.from({ length: pnum }, (_, p) => discards[p]?.length ?? 0);

  const solve = (checkHands: boolean): MjaiEvent[] | null => {
    const failed = new Set<string>();
    let visits = 0;
    const MAX_VISITS = 8192;

    const initCounts: Map<string, number>[] = Array.from({ length: pnum }, (_, p) => {
      const m = new Map<string, number>();
      for (const t of tehais[p] || []) {
        m.set(t, (m.get(t) ?? 0) + 1);
      }
      return m;
    });

    const takeTile = (cnt: Map<string, number>, tile: string): boolean => {
      if (!checkHands) return true;
      const cur = cnt.get(tile) ?? 0;
      if (cur <= 0) return false;
      if (cur === 1) cnt.delete(tile);
      else cnt.set(tile, cur - 1);
      return true;
    };

    const dfs = (
      actor: number,
      expectCall: boolean,
      expTarget: number,
      expPai: string,
      dIdx: number[],
      cIdx: number[],
      doraIdx: number,
      pendingDora: number,
      pendingReach: number | null,
      handCounts: Map<string, number>[],
    ): MjaiEvent[] | null => {
      const key = `${actor}|${expectCall ? 1 : 0}|${expTarget}|${expPai}|${dIdx.join(',')}|${cIdx.join(',')}`;
      if (failed.has(key)) return null;
      visits++;
      if (visits > MAX_VISITS) return null;

      const di = [...dIdx];
      const ci = [...cIdx];
      const hc = checkHands ? new Map(handCounts[actor]) : new Map<string, number>();
      const turnEvts: MjaiEvent[] = [];
      let curExpectCall = expectCall;
      let lastDraw: string | null = null;
      let curDoraIdx = doraIdx;
      let curPendingDora = pendingDora;
      let curPendingReach = pendingReach;

      const flushPendingDora = () => {
        while (curPendingDora > 0 && curDoraIdx < doraMarkers.length) {
          turnEvts.push({ type: 'dora', dora_marker: doraMarkers[curDoraIdx++] });
          curPendingDora--;
        }
      };

      if (di[actor] >= drawLens[actor]) {
        failed.add(key);
        return null;
      }

      let discardedPai: string | null = null;
      let endedMidTurn = false;
      let completedLoop = false;

      for (let inner = 0; inner < 32; inner++) {
        if (di[actor] >= drawLens[actor]) {
          endedMidTurn = true;
          completedLoop = true;
          break;
        }

        const drawItem = draws[actor][di[actor]++];
        if (curExpectCall) {
          if (typeof drawItem === 'number') {
            failed.add(key);
            return null;
          }
          const callEvt = parseDrawCall(String(drawItem), actor, pnum);
          if (!callEvt || callEvt.target !== expTarget || callEvt.pai !== expPai) {
            failed.add(key);
            return null;
          }
          for (const ct of callEvt.consumed || []) {
            if (!takeTile(hc, String(ct))) {
              failed.add(key);
              return null;
            }
          }
          turnEvts.push(callEvt);
          curExpectCall = false;
          if (callEvt.type === 'daiminkan') {
            if (ci[actor] < discLens[actor] && discards[actor][ci[actor]] === 0) {
              ci[actor]++;
            }
            curPendingDora++;
            continue;
          }
        } else {
          if (typeof drawItem !== 'number') {
            failed.add(key);
            return null;
          }
          lastDraw = tenhouTileToMjai(drawItem);
          if (checkHands) {
            hc.set(lastDraw, (hc.get(lastDraw) ?? 0) + 1);
          }
          turnEvts.push({ type: 'tsumo', actor, pai: lastDraw });
        }

        if (ci[actor] >= discLens[actor]) {
          endedMidTurn = true;
          completedLoop = true;
          break;
        }

        const discItem = discards[actor][ci[actor]++];

        // 3P Kita / Nukidora (e.g. 'f44')
        if (typeof discItem === 'string' && discItem.startsWith('f')) {
          const kitaNum = Number(discItem.slice(1));
          const kitaPai = Number.isFinite(kitaNum) && kitaNum > 0 ? tenhouTileToMjai(kitaNum) : 'N';
          if (!takeTile(hc, kitaPai)) {
            failed.add(key);
            return null;
          }
          turnEvts.push({ type: 'kita', actor, pai: kitaPai });
          flushPendingDora();
          continue;
        }

        // Ankan or Kakan
        if (typeof discItem === 'string' && (discItem.includes('a') || discItem.includes('k'))) {
          const kanEvt = parseSelfKan(discItem, actor);
          if (!kanEvt) {
            failed.add(key);
            return null;
          }
          if (kanEvt.type === 'ankan') {
            for (const ct of kanEvt.consumed || []) {
              if (!takeTile(hc, String(ct))) {
                failed.add(key);
                return null;
              }
            }
            turnEvts.push(kanEvt);
            flushPendingDora();
            if (curDoraIdx < doraMarkers.length) {
              turnEvts.push({ type: 'dora', dora_marker: doraMarkers[curDoraIdx++] });
            }
          } else {
            if (!takeTile(hc, String(kanEvt.pai || ''))) {
              failed.add(key);
              return null;
            }
            turnEvts.push(kanEvt);
            flushPendingDora();
            curPendingDora++;
          }
          continue;
        }

        // Regular discard (with optional riichi declaration)
        const isRiichi = typeof discItem === 'string' && discItem.startsWith('r');
        const rawNum = isRiichi ? Number(discItem.slice(1)) : Number(discItem);
        const tsumogiri = rawNum === 60;
        const pai = tsumogiri && lastDraw !== null ? lastDraw : tenhouTileToMjai(rawNum);
        if (!takeTile(hc, pai)) {
          failed.add(key);
          return null;
        }

        if (isRiichi) {
          turnEvts.push({ type: 'reach', actor });
          curPendingReach = actor;
        }

        turnEvts.push({
          type: 'dahai',
          actor,
          pai,
          tsumogiri,
        });

        // Open-kan dora flips AFTER dahai in MJAI / Tenhou / Miai / Prism / PxR
        flushPendingDora();

        discardedPai = pai;
        completedLoop = true;
        break;
      }

      if (!completedLoop) {
        failed.add(key);
        return null;
      }

      const allConsumed =
        di.every((v, p) => v === drawLens[p]) && ci.every((v, p) => v === discLens[p]);

      // Mid-turn termination: Tsumo agari, Kyushu kyuhai, Chankan ron on kakan/ankan/kita,
      // or Hololive immediate 4-kan abort (`四槓散了`) right after ankan/kakan/daiminkan.
      if (endedMidTurn) {
        if (allConsumed) return turnEvts;
        failed.add(key);
        return null;
      }

      const nextHands = checkHands
        ? handCounts.map((m, idx) => (idx === actor ? hc : m))
        : handCounts;

      // 1) Candidate callers (pon / daiminkan priority before chi)
      const ponKanCallers: number[] = [];
      const chiCallers: number[] = [];
      for (let offset = 1; offset < pnum; offset++) {
        const other = (actor + offset) % pnum;
        if (di[other] >= drawLens[other]) continue;
        const nxt = draws[other][di[other]];
        if (typeof nxt !== 'string') continue;
        const parsedCall = parseDrawCall(nxt, other, pnum);
        if (parsedCall && parsedCall.target === actor && parsedCall.pai === discardedPai) {
          if (parsedCall.type === 'pon' || parsedCall.type === 'daiminkan') {
            ponKanCallers.push(other);
          } else if (parsedCall.type === 'chi') {
            chiCallers.push(other);
          }
        }
      }

      for (const caller of [...ponKanCallers, ...chiCallers]) {
        const prefix = [...turnEvts];
        if (curPendingReach !== null) {
          prefix.push({ type: 'reach_accepted', actor: curPendingReach });
        }
        const rest = dfs(
          caller,
          true,
          actor,
          discardedPai!,
          di,
          ci,
          curDoraIdx,
          curPendingDora,
          null,
          nextHands,
        );
        if (rest !== null) return prefix.concat(rest);
      }

      // 2) No call -> normal turn advance to next seat
      const nextActor = (actor + 1) % pnum;
      if (di[nextActor] < drawLens[nextActor] && typeof draws[nextActor][di[nextActor]] === 'number') {
        const prefix = [...turnEvts];
        if (curPendingReach !== null) {
          prefix.push({ type: 'reach_accepted', actor: curPendingReach });
        }
        const rest = dfs(
          nextActor,
          false,
          -1,
          '',
          di,
          ci,
          curDoraIdx,
          curPendingDora,
          null,
          nextHands,
        );
        if (rest !== null) return prefix.concat(rest);
      }

      // 3) No call -> round terminates (Ron, exhaustive draw, Nagashi Mangan, Suufonrenda, Suucha riichi, etc.)
      if (allConsumed) {
        if (curPendingReach !== null && !isRonnedOnSeat(result, curPendingReach)) {
          turnEvts.push({ type: 'reach_accepted', actor: curPendingReach });
        }
        return turnEvts;
      }

      failed.add(key);
      return null;
    };

    if (drawLens[oya] === 0) {
      return drawLens.every((x) => x === 0) && discLens.every((x) => x === 0) ? [] : null;
    }

    return dfs(
      oya,
      false,
      -1,
      '',
      new Array<number>(pnum).fill(0),
      new Array<number>(pnum).fill(0),
      1,
      0,
      null,
      initCounts,
    );
  };

  const strictSolved = solve(true);
  if (strictSolved !== null) return strictSolved;

  const structuralSolved = solve(false);
  if (structuralSolved !== null) return structuralSolved;

  throw new Error('천봉 JSON의 국 진행 순서를 복원할 수 없습니다.');
}

export function convertTenhouJsonToMjai(doc: Record<string, unknown>): {
  events: MjaiEvent[];
  pnum: 3 | 4;
  roundType: number;
  names: string[];
  akaFlag?: boolean;
} {
  const rawLogs = doc.log as unknown[][];
  if (!Array.isArray(rawLogs) || rawLogs.length === 0) {
    throw new Error('천봉 JSON에 대국 기록(log)이 없습니다.');
  }
  const logs: unknown[][] =
    Array.isArray(rawLogs[0]) && typeof rawLogs[0][0] === 'number'
      ? [rawLogs as unknown[]]
      : rawLogs;

  if (logs.length > 64 || logs.some((hand) => !Array.isArray(hand))) {
    throw new Error('천봉 국 데이터 형식 또는 개수 오류');
  }
  const pnum = detectTenhouPlayerCount(doc);
  const rawNames = Array.isArray(doc.name) ? doc.name : [];
  const names = Array.from({ length: pnum }, (_, i) => String(rawNames[i] || `Player ${i + 1}`));
  const ruleObj = (doc.rule && typeof doc.rule === 'object' ? doc.rule : {}) as Record<string, unknown>;
  const disp = String(ruleObj.disp || '');
  const isEastOnly = /東|동풍|east/i.test(disp) && !/南|半|반장|south/i.test(disp);
  const roundType = isEastOnly ? 2 : 3;

  let akaFlag: boolean | undefined;
  const hasAkaKey = ['aka', 'aka51', 'aka52', 'aka53'].some((k) => k in ruleObj);
  if (hasAkaKey) {
    const akaSum =
      Number(ruleObj.aka51 || 0) +
      Number(ruleObj.aka52 || 0) +
      Number(ruleObj.aka53 || 0) +
      (ruleObj.aka51 === undefined && ruleObj.aka52 === undefined && ruleObj.aka53 === undefined
        ? Number(ruleObj.aka || 0)
        : 0);
    akaFlag = akaSum > 0;
  } else if (disp) {
    akaFlag = /赤/.test(disp);
  }

  let gameTimeMs: number | undefined;
  const numStart = Number(doc.start_time ?? doc.end_time ?? 0);
  if (Number.isFinite(numStart) && numStart > 1e9) {
    gameTimeMs = numStart > 1e12 ? numStart : numStart * 1000;
  } else if (Array.isArray(doc.title)) {
    for (const part of doc.title) {
      if (typeof part !== 'string') continue;
      const t = Date.parse(part.trim());
      if (Number.isFinite(t) && t > 946684800000) {
        gameTimeMs = t;
        break;
      }
    }
  }

  const startEv: MjaiEvent = { type: 'start_game', names };
  if (gameTimeMs) startEv.game_time_ms = gameTimeMs;
  if (akaFlag !== undefined) startEv.aka_flag = akaFlag;
  startEv.kyoku_first = isEastOnly ? 4 : 0;

  const events: MjaiEvent[] = [startEv];
  let startingTotal: number | null = null;

  for (const hand of logs) {
    // Bound the depth of reconstruction before DFS or allocating per-tile state.
    if ((hand.length !== 17 && !(pnum === 3 && hand.length === 14)) ||
        !Array.isArray(hand[0]) || !Array.isArray(hand[1]) ||
        hand[0].length > 4 || hand[1].length > 4 ||
        [hand[2], hand[3], hand[hand.length - 1]].some(
          (v) => v != null && (!Array.isArray(v) || v.length > 1200))) {
      throw new Error('천봉 국 데이터 형식 오류');
    }
    let actions = 0;
    for (let seat = 0; seat < pnum; seat++) {
      const [initial, incoming, outgoing] = hand.slice(4 + 3 * seat, 7 + 3 * seat);
      if (!Array.isArray(initial) || initial.length > 14 ||
          !Array.isArray(incoming) || !Array.isArray(outgoing) ||
          (actions += incoming.length + outgoing.length) > 512 ||
          [incoming, outgoing].some((row) => !row.every((v) =>
            Number.isSafeInteger(v) || (typeof v === 'string' && v.length <= 32)))) {
        throw new Error('천봉 좌석별 패 데이터 형식 또는 개수 오류');
      }
    }
    const header = hand[0] as number[];
    const roundNo = Number(header[0] ?? 0);
    const honba = Number(header[1] ?? 0);
    let kyotaku = Number(header[2] ?? 0);
    const dealer = (roundNo % 4) % pnum;
    const scores = ((hand[1] as number[]) || []).slice(0, pnum).map((x) => Number(x || 0));

    // Preserve riichi stick (kyotaku) conservation across rounds (fixes HoloJong nagashi drift)
    const scoreSum = scores.reduce((a, b) => a + b, 0);
    if (startingTotal === null) {
      startingTotal = scoreSum + kyotaku * 1000;
    } else if (scoreSum + kyotaku * 1000 !== startingTotal) {
      const rem = startingTotal - scoreSum;
      if (rem >= 0 && rem % 1000 === 0) {
        kyotaku = rem / 1000;
      }
    }

    const doraMarkers = ((hand[2] as number[]) || []).map(tenhouTileToMjai);
    const uraMarkers = ((hand[3] as number[]) || []).map(tenhouTileToMjai);
    const tehais = Array.from({ length: pnum }, (_, s) =>
      ((hand[4 + 3 * s] as number[]) || []).map(tenhouTileToMjai),
    );
    const draws = Array.from({ length: pnum }, (_, s) =>
      ((hand[5 + 3 * s] as (number | string)[]) || []),
    );
    const discards = Array.from({ length: pnum }, (_, s) =>
      ((hand[6 + 3 * s] as (number | string)[]) || []),
    );
    const resultIdx = hand.length === 14 ? 13 : 16;
    const result = (hand[resultIdx] as unknown[]) || ['流局', new Array(pnum).fill(0)];

    events.push({
      type: 'start_kyoku',
      bakaze: HONORS[Math.floor(roundNo / 4) % 4],
      kyoku: (roundNo % 4) + 1,
      honba,
      kyotaku,
      oya: dealer,
      scores,
      tehais,
      dora_marker: doraMarkers[0] || '1m',
    });

    const roundEvents = reconstructRoundEvents({
      pnum,
      oya: dealer,
      tehais,
      draws,
      discards,
      doraMarkers,
      result,
    });
    events.push(...roundEvents);

    if (result[0] === '和了' && isNagashiManganHoraResult(result)) {
      // Hololive/custom converter encoded Nagashi Mangan as 和了; emit standard nagashimangan ryukyoku
      // so AI engines never confuse it with a ron/tsumo win.
      const totalDeltas = new Array<number>(pnum).fill(0);
      for (let i = 1; i + 1 < result.length; i += 2) {
        const ds = ((result[i] as number[]) || []).slice(0, pnum);
        for (let s = 0; s < pnum; s++) totalDeltas[s] += Number(ds[s] || 0);
      }
      events.push({ type: 'ryukyoku', reason: 'nagashimangan', deltas: totalDeltas });
    } else if (result[0] === '和了') {
      for (let i = 1; i + 1 < result.length; i += 2) {
        const deltas = ((result[i] as number[]) || new Array(pnum).fill(0)).slice(0, pnum);
        const detail = (result[i + 1] as unknown[]) || [0, 0, 0];
        const actor = Number(detail[0] ?? 0);
        const target = Number(detail[1] ?? actor);
        const liable = Number(detail[2] ?? actor);
        const winEv: MjaiEvent = {
          type: 'hora',
          actor,
          target,
          deltas,
          ura_markers: uraMarkers,
        };
        if (typeof detail[3] === 'string' && detail[3].trim()) {
          winEv.score_text = detail[3].trim();
        }
        if (liable >= 0 && liable < pnum && liable !== actor) {
          winEv.pao = liable;
        }
        events.push(winEv);
      }
    } else {
      const reasonMap: Record<string, string> = {
        流局: 'fanpai',
        全員聴牌: 'fanpai',
        全員不聴: 'fanpai',
        流し満貫: 'nagashimangan',
        九種九牌: 'kyushukyuhai',
        四槓散了: 'sukaikan',
        四開槓: 'sukaikan',
        四風連打: 'suufon_renda',
        四家立直: 'suucha_riichi',
        三家和了: 'sanchahou',
        三家和: 'sanchahou',
      };
      const reason = reasonMap[String(result[0] || '')] || 'fanpai';
      const deltas = Array.isArray(result[1])
        ? (result[1] as number[]).slice(0, pnum)
        : new Array(pnum).fill(0);
      events.push({ type: 'ryukyoku', reason, deltas });
    }
    events.push({ type: 'end_kyoku' });
  }

  events.push({ type: 'end_game' });
  return { events, pnum, roundType, names, akaFlag };
}
