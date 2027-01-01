/**
 * Local multi-model AI evaluation runner & ReviewResultV1 packager
 * for Scenario Studio ('국면 제작기').
 */

import { runMiaiWhatIf } from '../engines/miaiRunner.ts';
import { runPrismWhatIf } from '../engines/prismRunner.ts';
import { formatPrismLabel, prismVersionSortRank } from '../ui/uiUtils.ts';
import { runPxrWhatIf } from '../engines/pxrRunner.ts';
import { runCustomOnnxWhatIf } from '../engines/customOnnxRunner.ts';
import { summarizeReviewSeats } from '../engines/summary.ts';
import type {
  EngineKind,
  GameMode,
  MjaiEvent,
  ReviewCandidate,
  ReviewDecision,
  ReviewResultV1,
  ReviewSeatMeta,
  StoredModelMeta,
  WhatIfRequest,
  WhatIfResponse,
} from '../engines/types.ts';
import { loadModelBytes } from '../storage/modelVault.ts';
import {
  pnumForMode,
  seatWindChar,
  type ScenarioSnapshot,
  type ScenarioSynthesizeResult,
} from './scenarioTypes.ts';

export interface ScenarioAiTarget {
  key: string;
  model: StoredModelMeta;
  bot?: string;
  modelVersion: string;
  label: string;
  shortLabel: string;
  engine: EngineKind;
}

export interface ScenarioAiEvalItem {
  target: ScenarioAiTarget;
  response: WhatIfResponse | null;
  error?: string;
}

export function buildScenarioAiTargets(models: StoredModelMeta[], mode: GameMode): ScenarioAiTarget[] {
  const out: ScenarioAiTarget[] = [];
  const seen = new Set<string>();

  for (const m of models) {
    if (m.mode !== mode) continue;
    if (m.engine === 'miai') {
      const bots = m.bots?.length ? m.bots : ['B', 'A', 'C'];
      for (const bot of bots) {
        const mv = mode === '3p' ? `miai-3p-${bot.toLowerCase()}` : `miai-${bot.toLowerCase()}`;
        const key = `${m.id}:${bot}`;
        if (seen.has(mv)) continue;
        seen.add(mv);
        out.push({
          key,
          model: m,
          bot,
          modelVersion: mv,
          label: mode === '3p' ? `Miai 3P ${bot}` : `Miai ${bot}`,
          shortLabel: `Miai ${bot}`,
          engine: 'miai',
        });
      }
    } else if (m.engine === 'pxr') {
      if (mode !== '4p') continue;
      if (seen.has(m.version.toLowerCase())) continue;
      seen.add(m.version.toLowerCase());
      out.push({
        key: m.id,
        model: m,
        modelVersion: m.version,
        label: 'PxR 7M',
        shortLabel: 'PxR',
        engine: 'pxr',
      });
    } else if (m.engine === 'custom') {
      if (seen.has(m.version.toLowerCase())) continue;
      seen.add(m.version.toLowerCase());
      out.push({
        key: m.id,
        model: m,
        modelVersion: m.version,
        label: m.label,
        shortLabel: m.label.slice(0, 10),
        engine: 'custom',
      });
    } else if (m.engine === 'prism') {
      if (seen.has(m.version.toLowerCase())) continue;
      seen.add(m.version.toLowerCase());
      out.push({
        key: m.id,
        model: m,
        modelVersion: m.version,
        label: formatPrismLabel(m.version, 'short', mode),
        shortLabel: formatPrismLabel(m.version, 'compact', mode),
        engine: 'prism',
      });
    }
  }
  out.sort((a, b) =>
    a.engine === 'prism' && b.engine === 'prism'
      ? prismVersionSortRank(a.modelVersion, mode) - prismVersionSortRank(b.modelVersion, mode)
      : 0,
  );
  return out;
}

/**
 * Run selected local AI models sequentially (safe for WebGPU/WASM memory)
 * against a synthesized scenario prefix.
 */
export async function evaluateScenarioWithModels(opts: {
  snapshot: ScenarioSnapshot;
  synth: ScenarioSynthesizeResult;
  targets: ScenarioAiTarget[];
  onModelDone?: (item: ScenarioAiEvalItem, doneCount: number, total: number) => void;
}): Promise<ScenarioAiEvalItem[]> {
  const { snapshot, synth, targets, onModelDone } = opts;
  const results: ScenarioAiEvalItem[] = [];

  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    try {
      const bytes = await loadModelBytes(target.model.id);
      const req: WhatIfRequest = {
        events: synth.events,
        seat: snapshot.heroSeat,
        step_idx: synth.stepIdx,
        model_version: target.modelVersion,
        mode: snapshot.mode,
        round_type: snapshot.roundType,
        edits: {},
      };
      const response =
        target.engine === 'miai'
          ? await runMiaiWhatIf(req, bytes, target.bot ?? 'B', target.model.id)
          : target.engine === 'pxr'
            ? await runPxrWhatIf(req, bytes)
            : target.engine === 'custom'
              ? await runCustomOnnxWhatIf(req, bytes, target.model.id, target.model.temperature)
              : await runPrismWhatIf(req, target.model.modelJson ?? {}, bytes);
      const item: ScenarioAiEvalItem = { target, response };
      results.push(item);
      onModelDone?.(item, i + 1, targets.length);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const item: ScenarioAiEvalItem = {
        target,
        response: null,
        error: msg,
      };
      results.push(item);
      onModelDone?.(item, i + 1, targets.length);
    }
  }

  return results;
}

/**
 * Package a single synthesized scenario + AI evaluation into a full `ReviewResultV1`
 * so users can inspect it in the full Review Viewer, compare models, save to Library,
 * or export a Nanikiru PNG.
 */
export function buildSnapshotReviewResult(opts: {
  snapshot: ScenarioSnapshot;
  synth: ScenarioSynthesizeResult;
  evalItem: ScenarioAiEvalItem;
  paipuId?: string;
}): ReviewResultV1 {
  const { snapshot, synth, evalItem } = opts;
  const pnum = pnumForMode(snapshot.mode);
  const resp = evalItem.response;
  if (!resp) {
    throw new Error(evalItem.error || 'AI 분석 결과가 없습니다.');
  }
  const cands: ReviewCandidate[] = (resp.candidates || []).map((c) => ({ ...c }));
  const bestAction = cands[0]?.action || resp.best || '';
  const bestProb = cands[0]?.prob ?? 1;
  const windIdxMap: Record<string, number> = { E: 0, S: 1, W: 2, N: 3 };
  const roundNo = (windIdxMap[snapshot.bakaze] ?? 0) * pnum + Math.max(0, snapshot.kyoku - 1);

  const heroSt = snapshot.seats[snapshot.heroSeat];
  const triggerEvIdx = Math.max(0, synth.stepIdx - 1);
  const lastEv = synth.events[triggerEvIdx];
  const isOppDiscard = snapshot.turn.kind === 'opp_discard';
  const isRiichiPrefixed = (a: string) => {
    const low = a.toLowerCase();
    return low === 'riichi' || low === 'reach' || low.startsWith('riichi:') || low.startsWith('reach:');
  };
  const extractRiichiDiscard = (a: string) => {
    const low = a.toLowerCase();
    if (low.startsWith('riichi:')) return a.slice(7).trim();
    if (low.startsWith('reach:')) return a.slice(6).trim();
    return '';
  };
  const category = isOppDiscard
    ? 'call'
    : cands.some((c) => isRiichiPrefixed(String(c.action || '')))
      ? 'riichi'
      : 'discard';

  // Append a benign synthetic follow-up action + ryukyoku so viewer has a valid post-decision step
  const events: MjaiEvent[] = synth.events.map((e) => structuredClone(e));
  const decisionStepIdx = events.length;
  if (bestAction) {
    const cleanAct = String(bestAction).trim();
    const rTile = extractRiichiDiscard(cleanAct);
    if (rTile) {
      events.push({ type: 'reach', actor: snapshot.heroSeat });
      events.push({ type: 'dahai', actor: snapshot.heroSeat, pai: rTile, tsumogiri: rTile === snapshot.turn.drawnTile });
      events.push({ type: 'reach_accepted', actor: snapshot.heroSeat });
    } else if (!isOppDiscard && !/^(skip|pass|none|tsumo|ron|hora|agari|chi|pon|daiminkan|ankan|kakan|kan|kita|nukidora|kyushu|ryukyoku|riichi|reach)(?:$|:|_)/i.test(cleanAct)) {
      events.push({
        type: 'dahai',
        actor: snapshot.heroSeat,
        pai: cleanAct,
        tsumogiri: cleanAct === snapshot.turn.drawnTile,
      });
    }
  }
  events.push({ type: 'ryukyoku', deltas: new Array(pnum).fill(0) });
  events.push({ type: 'end_kyoku' });

  const dec: ReviewDecision = {
    step_idx: decisionStepIdx,
    turn: Math.max(1, heroSt.river.length + 1),
    seat: snapshot.heroSeat,
    category,
    actual: bestAction,
    best: bestAction,
    best_ev: cands[0]?.ev ?? 0,
    actual_ev: cands[0]?.ev ?? 0,
    ev_loss: 0,
    prob: bestProb,
    best_prob: bestProb,
    actual_rank: 1,
    severity: 'match',
    facing_riichi: snapshot.seats.some((s) => s.seat !== snapshot.heroSeat && s.riichi),
    is_oya: snapshot.heroSeat === snapshot.oya,
    is_all_last:
      (snapshot.roundType === 2 && snapshot.bakaze === 'E' && snapshot.kyoku === pnum) ||
      (snapshot.roundType === 3 && snapshot.bakaze === 'S' && snapshot.kyoku === pnum),
    led_to_deal_in: false,
    trigger_event_idx: triggerEvIdx,
    trigger_pai: isOppDiscard ? String(lastEv?.pai ?? '') : undefined,
    trigger_actor: isOppDiscard ? Number(lastEv?.actor ?? -1) : undefined,
    tenpai: resp.tenpai,
    hand_deal_in: resp.hand_deal_in,
    hand_danger_points: resp.hand_danger_points,
    miai_defense: resp.miai_defense,
    value_pt: resp.value_pt,
    temperature: resp.temperature,
    candidates: cands,
    context: {
      hand: [...heroSt.hand],
      drawn: snapshot.turn.drawnTile,
      melds: heroSt.melds,
      dora: [...snapshot.doraIndicators],
      scores: snapshot.seats.map((s) => s.score),
      riichi_seats: snapshot.seats.filter((s) => s.riichi).map((s) => s.seat),
      remaining: synth.remainingWall,
    },
  };

  const seats: ReviewSeatMeta[] = snapshot.seats.map((s, idx) => ({
    seat_id: idx,
    tenhou_seat: idx,
    orig_seat: idx,
    nickname: s.name.trim() || `${seatWindChar(idx, snapshot.oya, pnum)}가`,
  }));

  const bakazeKo = { E: '동', S: '남', W: '서', N: '북' }[snapshot.bakaze];
  const roundDisp = `${bakazeKo}${snapshot.kyoku}국${snapshot.honba > 0 ? ` ${snapshot.honba}본장` : ''}`;
  const paipuId = opts.paipuId || `custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

  const rev: ReviewResultV1 = {
    schema_version: 1,
    metric_type: evalItem.target.engine === 'prism' ? 'ev' : 'prob',
    paipu_id: paipuId,
    source_name: snapshot.sourceLabel || `커스텀 국면 · ${roundDisp}`,
    rule_disp: `${snapshot.mode === '3p' ? '3인' : '4인'} · ${snapshot.roundType === 2 ? '동풍' : snapshot.roundType === 1 ? '단국' : '반장'}`,
    title_disp: snapshot.sourceLabel || `국면 제작 · ${roundDisp}`,
    mode: snapshot.mode,
    room_code: 0,
    round_type: snapshot.roundType,
    start_at: Math.floor(Date.now() / 1000),
    created_at: Date.now(),
    model_version: evalItem.target.modelVersion,
    engine: evalItem.target.engine,
    seats,
    rounds: [
      {
        round_idx: 0,
        round_no: roundNo,
        honba: snapshot.honba,
        kyotaku: snapshot.kyotaku,
        oya: snapshot.oya,
        scores: snapshot.seats.map((s) => s.score),
        dora_markers: [...snapshot.doraIndicators],
        outcome: ['ryukyoku'],
        events,
        decisions: [dec],
      },
    ],
  };
  rev.seat_summaries = summarizeReviewSeats(rev);
  return rev;
}
