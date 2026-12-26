/**
 * Client-side Tenhou JSON (4P `PAIPU_yonma.json` & 3P `PAIPU_sanma.json` from paipu-select.onrender.com)
 * to MJAI event stream converter.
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

interface ParsedTurn {
  take: MjaiEvent;
  drop: MjaiEvent | null;
  reach: boolean;
}

function parseIncoming(token: number | string, actor: number, pnum: 3 | 4): MjaiEvent {
  if (typeof token === 'number') {
    return { type: 'tsumo', actor, pai: tenhouTileToMjai(token) };
  }
  const s = String(token);
  const mark = s.search(/[cpm]/);
  if (mark < 0) throw new Error(`잘못된 부로 토큰입니다: ${s}`);
  const ch = s[mark];
  const nums = s.match(/\d\d/g);
  if (!nums) throw new Error(`부로 패를 파싱할 수 없습니다: ${s}`);
  const tiles = nums.map((x) => tenhouTileToMjai(Number(x)));

  if (ch === 'c') {
    const [pai] = tiles.splice(0, 1);
    const target = (actor + pnum - 1) % pnum;
    return { type: 'chi', actor, target, pai, consumed: tiles };
  }

  const posIdx = mark / 2;
  const [pai] = tiles.splice(posIdx, 1);
  // In Tenhou/tensoul notation, relative offset depends on marker position
  let rel: number;
  if (ch === 'p') {
    // mark 0 -> kamicha (3), mark 2 -> toimen (2), mark 4 -> shimocha (1)
    rel = posIdx === 0 ? 3 : posIdx === 1 ? 2 : 1;
  } else {
    // daiminkan 'm': mark 0 -> kamicha(3), mark 2 -> toimen(2), mark 6 -> shimocha(1)
    rel = posIdx === 0 ? 3 : posIdx === 1 ? 2 : 1;
  }
  const target = pnum === 3 ? (actor + 3 - (mark === 6 ? 2 : mark / 2)) % 4 : (actor + rel) % 4;
  return {
    type: ch === 'p' ? 'pon' : 'daiminkan',
    actor,
    target: target % pnum,
    pai,
    consumed: tiles,
  };
}

function parseOutgoing(
  token: number | string | undefined,
  take: MjaiEvent,
): MjaiEvent | null {
  const actor = Number(take.actor ?? 0);
  if (take.type === 'daiminkan') {
    return null;
  }
  if (token === undefined || token === null) {
    return null;
  }
  if (token === 'f44') {
    return { type: 'kita', actor, pai: 'N' };
  }
  if (typeof token === 'string' && /^(?:\d\d)*[ak](?:\d\d)+$/.test(token)) {
    const nums = token.match(/\d\d/g)!;
    const consumed = nums.map((x) => tenhouTileToMjai(Number(x)));
    if (token.includes('a')) {
      return { type: 'ankan', actor, consumed };
    }
    const [pai] = consumed.splice(token.indexOf('k') / 2, 1);
    return { type: 'kakan', actor, pai, consumed };
  }
  const isReach = typeof token === 'string' && /^r\d\d$/.test(token);
  const num = isReach ? Number(token.slice(1)) : Number(token);
  const isTsumogiri = num === 60;
  return {
    type: 'dahai',
    actor,
    pai: isTsumogiri ? String(take.pai) : tenhouTileToMjai(num),
    tsumogiri: isTsumogiri,
  };
}

function detectTenhouPlayerCount(doc: Record<string, unknown>): 3 | 4 {
  if (String(doc.ratingc || '').toUpperCase() === 'PF3') return 3;
  if (Array.isArray(doc.name) && doc.name.length === 3) return 3;
  const logs = doc.log as unknown[][];
  if (!Array.isArray(logs) || logs.length === 0) return 4;
  const first = logs[0];
  const scores = first[1];
  if (Array.isArray(scores) && scores.length === 3) return 3;
  // Standard 17-element Tenhou log vs 14-element 3P log (paipu-select sanma)
  if (first.length === 14) return 3;
  const seat3Hand = first[13];
  if (first.length >= 17 && Array.isArray(seat3Hand) && seat3Hand.length === 0) return 3;
  return 4;
}

function reconstructTurns(hand: unknown[], dealer: number, pnum: 3 | 4, result: unknown[]): ParsedTurn[] {
  const seats = Array.from({ length: pnum }, (_, i) => i);
  const streams: ParsedTurn[][] = seats.map((actor) => {
    const draws = (hand[5 + 3 * actor] as (number | string)[]) || [];
    const discards = (hand[6 + 3 * actor] as (number | string)[]) || [];
    return draws.map((tok, i) => {
      const take = parseIncoming(tok, actor, pnum);
      const rawDrop = discards[i];
      const drop = parseOutgoing(rawDrop, take);
      return { take, drop, reach: typeof rawDrop === 'string' && rawDrop.startsWith('r') };
    });
  });

  const total = streams.reduce((acc, s) => acc + s.length, 0);
  const idx = new Array<number>(pnum).fill(0);
  const path: ParsedTurn[] = [];
  const failed = new Set<string>();
  const peek = (seat: number) => streams[seat][idx[seat]];

  function walk(actor: number): boolean {
    const move = peek(actor);
    if (!move) return false;
    const key = `${actor}:${idx.join(',')}`;
    if (failed.has(key)) return false;
    if (failed.size > 16384) return false;

    idx[actor]++;
    path.push(move);
    const { take, drop } = move;

    if (path.length === total) {
      if (result[0] !== '和了') return true;
      const detail = result[2] as number[] | undefined;
      const winner = detail?.[0];
      const target = detail?.[1];
      if (winner === target) {
        if (actor === winner && !drop && take.type === 'tsumo') return true;
      } else {
        if (actor === target && drop) return true;
      }
      // Fallback accept if last stream exhausted
      return true;
    } else if (drop?.type === 'dahai') {
      // Check pon/daiminkan first (any seat), then chi (next seat), then normal next draw
      for (const s of seats) {
        if (s === actor) continue;
        const call = peek(s)?.take;
        if (
          call &&
          (call.type === 'pon' || call.type === 'daiminkan') &&
          call.target === actor &&
          call.pai === drop.pai &&
          walk(s)
        ) {
          return true;
        }
      }
      const next = (actor + 1) % pnum;
      const nextTake = peek(next)?.take;
      if (nextTake?.type === 'chi' && nextTake.pai === drop.pai && walk(next)) {
        return true;
      }
      if (nextTake?.type === 'tsumo' && walk(next)) {
        return true;
      }
    } else if (drop || take.type === 'daiminkan') {
      if (peek(actor)?.take.type === 'tsumo' && walk(actor)) {
        return true;
      }
    }

    idx[actor]--;
    path.pop();
    failed.add(key);
    return false;
  }

  if (!peek(dealer) || !walk(dealer)) {
    throw new Error('천봉 JSON의 국 진행 순서를 복원할 수 없습니다.');
  }
  return path;
}

export function convertTenhouJsonToMjai(doc: Record<string, unknown>): {
  events: MjaiEvent[];
  pnum: 3 | 4;
  roundType: number;
  names: string[];
} {
  const pnum = detectTenhouPlayerCount(doc);
  const logs = doc.log as unknown[][];
  if (!Array.isArray(logs) || logs.length === 0) {
    throw new Error('천봉 JSON에 대국 기록(log)이 없습니다.');
  }

  const rawNames = Array.isArray(doc.name) ? doc.name : [];
  const names = Array.from({ length: pnum }, (_, i) => String(rawNames[i] || `Player ${i + 1}`));
  const ruleObj = (doc.rule && typeof doc.rule === 'object' ? doc.rule : {}) as Record<string, unknown>;
  const disp = String(ruleObj.disp || '');
  const isEastOnly = /東喰|東風|동풍|east/i.test(disp) && !/南|半|반장|south/i.test(disp);
  const roundType = isEastOnly ? 2 : 3;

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

  const startEv: MjaiEvent = gameTimeMs ? { type: 'start_game', names, game_time_ms: gameTimeMs } : { type: 'start_game', names };
  const events: MjaiEvent[] = [startEv];

  for (const hand of logs) {
    const header = hand[0] as number[];
    const [roundNo, honba, kyotaku] = header;
    const dealer = roundNo % 4;
    const scores = (hand[1] as number[]).slice(0, pnum);
    const doraMarkers = ((hand[2] as number[]) || []).map(tenhouTileToMjai);
    const uraMarkers = ((hand[3] as number[]) || []).map(tenhouTileToMjai);
    const tehais = Array.from({ length: pnum }, (_, s) =>
      ((hand[4 + 3 * s] as number[]) || []).map(tenhouTileToMjai),
    );
    const resultIdx = hand.length === 14 ? 13 : 16;
    const result = (hand[resultIdx] as unknown[]) || ['流局', new Array(pnum).fill(0)];

    events.push({
      type: 'start_kyoku',
      bakaze: HONORS[Math.floor(roundNo / 4) % 4],
      kyoku: dealer + 1,
      honba,
      kyotaku,
      oya: dealer,
      scores,
      tehais,
      dora_marker: doraMarkers[0] || '1m',
    });

    let marker = 1;
    let delayed = false;
    const flip = () => {
      if (marker < doraMarkers.length) {
        events.push({ type: 'dora', dora_marker: doraMarkers[marker++] });
      }
    };

    const order = reconstructTurns(hand, dealer, pnum, result);
    for (let i = 0; i < order.length; i++) {
      const { take, drop, reach } = order[i];
      events.push(take);
      if (take.type === 'daiminkan') {
        delayed = true;
        continue;
      }
      if (!drop) continue;
      if (delayed && drop.type !== 'kita') {
        flip();
        delayed = false;
      }
      if (reach) {
        events.push({ type: 'reach', actor: take.actor });
      }
      events.push(drop);
      if (delayed && drop.type === 'kita') {
        flip();
        delayed = false;
      }
      if (drop.type === 'kakan') {
        delayed = true;
      }
      if (drop.type === 'ankan' && marker < doraMarkers.length) {
        flip();
      }
      if (reach && (i + 1 < order.length || result[0] !== '和了')) {
        events.push({ type: 'reach_accepted', actor: take.actor });
      }
    }
    while (marker < doraMarkers.length) {
      flip();
    }

    if (result[0] === '和了') {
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
  return { events, pnum, roundType, names };
}
