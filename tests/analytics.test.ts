import { describe, expect, it } from 'vitest';
import {
  buildEnrichedReviewRows,
  computeAiAnalytics,
  computeLibraryDashboard,
  detectPlatform,
} from '../src/engines/analytics.ts';
import {
  extractBlundersFromRecords,
  extractQuizMomentsFromRecords,
  filterQuizMoments,
} from '../src/engines/blunders.ts';
import { recommendedMiaiBotForPaipu, type ParsedPaipu } from '../src/parsers/mjai.ts';
import type { StoredReviewRecord } from '../src/storage/reviewLibrary.ts';

function makeRecord(opts: {
  id: string;
  paipuId: string;
  mode: '4p' | '3p';
  modelVersion: string;
  engine: 'prism' | 'miai';
  paipuUrl?: string;
  createdAt: number;
  seat?: number;
  scores?: number[];
}): StoredReviewRecord {
  const pnum = opts.mode === '3p' ? 3 : 4;
  const seat = opts.seat ?? 0;
  const startScores = opts.scores ?? (pnum === 3 ? [42000, 35000, 28000] : [36000, 27000, 22000, 15000]);
  return {
    id: opts.id,
    paipu_id: opts.paipuId,
    source_name: `${opts.paipuId}.json`,
    paipu_url: opts.paipuUrl,
    mode: opts.mode,
    round_type: 3,
    model_version: opts.modelVersion,
    engine: opts.engine,
    created_at: opts.createdAt,
    seat_names: Array.from({ length: pnum }, (_, i) => (i === seat ? 'Cheese' : `Opp${i}`)),
    round_count: 1,
    focus_seat: seat,
    payload: {
      schema_version: 1,
      metric_type: opts.engine === 'miai' ? 'prob' : 'ev',
      paipu_id: opts.paipuId,
      source_name: `${opts.paipuId}.json`,
      paipu_url: opts.paipuUrl,
      mode: opts.mode,
      room_code: 0,
      round_type: 3,
      start_at: Math.floor(opts.createdAt / 1000),
      model_version: opts.modelVersion,
      engine: opts.engine,
      seats: Array.from({ length: pnum }, (_, i) => ({
        seat_id: i,
        nickname: i === seat ? 'Cheese' : `Opp${i}`,
        dan: i === seat ? '雀聖★2' : '雀豪★3',
      })),
      rounds: [
        {
          round_idx: 0,
          round_no: pnum === 3 ? 6 : 7, // All-last
          honba: 0,
          kyotaku: 0,
          oya: 0,
          scores: startScores,
          dora_markers: ['1p'],
          outcome: [],
          events: [
            { type: 'tsumo', actor: seat, pai: '5p' },
            { type: 'reach', actor: seat },
            { type: 'reach_accepted', actor: seat },
            { type: 'hora', actor: seat, target: seat, deltas: pnum === 3 ? [6000, -3000, -3000] : [6000, -2000, -2000, -2000] },
          ],
          decisions: [
            {
              step_idx: 2,
              turn: 4,
              seat,
              category: 'riichi',
              actual: '5p',
              best: 'riichi:5p',
              best_ev: 0,
              actual_ev: -0.005,
              ev_loss: 0.005,
              norm_loss: 0.003,
              prob: 0.005,
              best_prob: 0.85,
              actual_rank: 2,
              severity: 'bad',
              candidates: [
                { action: 'riichi:5p', ev: 0, loss: 0, prob: 0.85 },
                { action: '5p', ev: -0.005, loss: 0.005, prob: 0.005 },
              ],
              context: { hand: ['1p', '2p', '3p', '5p'], drawn: '5p', melds: [], dora: ['1p'], scores: startScores, riichi_seats: [], remaining: 40 },
            },
            {
              step_idx: 5,
              turn: 9,
              seat,
              category: 'call',
              trigger_pai: '6p',
              actual: 'skip',
              best: 'pon:6p',
              best_ev: 0,
              actual_ev: 0,
              ev_loss: 0,
              norm_loss: 0,
              prob: 0.6,
              best_prob: 0.6,
              actual_rank: 1,
              severity: 'match',
              candidates: [
                { action: 'pon:6p', ev: 0, loss: 0, prob: 0.6 },
                { action: 'skip', ev: -0.001, loss: 0.001, prob: 0.4 },
              ],
            },
          ],
        },
      ],
    },
  };
}

describe('analytics, platform detection, 4P/3P separation, quiz scenes & 4P rank Miai defaults', () => {
  it('detects Majsoul, Tenhou, Riichi City, Holo, and Local platforms accurately', () => {
    expect(detectPlatform({ paipu_url: 'https://mahjongsoul.game.yo-star.com/?paipu=261223-dcec585b-6945-484d-8f85-140dfa3a19ed_a917188120' })).toBe('majsoul');
    expect(detectPlatform({ paipu_url: 'https://tenhou.net/0/?log=2026122514gm-00a9-0000-12345678' })).toBe('tenhou');
    expect(detectPlatform({ source_name: 'dbuach902h9dub5gkd6g.json' })).toBe('riichicity');
    expect(detectPlatform({ source_name: 'ec557233-0562-404b-bd7e-8df91c1aa5e2.json' })).toBe('holojong');
    expect(detectPlatform({ source_name: 'my_game.jsonl' })).toBe('local');
  });

  it('separates 4P and 3P stats, filters by model/month/platform, and computes holo-tracker AI analytics', () => {
    const r4a = makeRecord({
      id: 'r4a',
      paipuId: '261223-dcec585b-6945-484d-8f85-140dfa3a19ed',
      mode: '4p',
      modelVersion: 'miai-c',
      engine: 'miai',
      paipuUrl: 'https://mahjongsoul.game.yo-star.com/?paipu=261223-dcec585b-6945-484d-8f85-140dfa3a19ed_a917',
      createdAt: new Date(2026, 11, 23, 12, 0).getTime(),
    });
    const r4b = makeRecord({
      id: 'r4b',
      paipuId: '261223-dcec585b-6945-484d-8f85-140dfa3a19ed',
      mode: '4p',
      modelVersion: 'epsilon-prism-v760',
      engine: 'prism',
      paipuUrl: 'https://mahjongsoul.game.yo-star.com/?paipu=261223-dcec585b-6945-484d-8f85-140dfa3a19ed_a917',
      createdAt: new Date(2026, 11, 23, 12, 5).getTime(),
    });
    const r3 = makeRecord({
      id: 'r3',
      paipuId: '261110-11111111-2222-3333-4444-555555555555',
      mode: '3p',
      modelVersion: 'epsilon-prism-3p-u3-v413',
      engine: 'prism',
      createdAt: new Date(2026, 10, 10, 12, 0).getTime(),
    });

    const rows = buildEnrichedReviewRows([r4a, r4b, r3], ['Cheese'], new Set());
    const dashAll = computeLibraryDashboard(
      rows,
      { mode: 'all', modelVersion: 'all', platform: 'all', month: '', dateFrom: '', dateTo: '', roundLength: 'all', onlyMine: true, query: '', sort: 'recent' },
      ['Cheese'],
    );
    expect(dashAll.byMode['4p'].games).toBe(2);
    expect(dashAll.byMode['3p'].games).toBe(1);
    expect(dashAll.byModel).toHaveLength(3);
    // Multi-model reviews of the same paipu deduplicate play style rounds
    expect(dashAll.playStyleByMode['4p'].games).toBe(1);
    expect(dashAll.playStyleByMode['4p'].agariCount).toBe(1);

    // Specific month filter
    const dashNov = computeLibraryDashboard(
      rows,
      { mode: 'all', modelVersion: 'all', platform: 'all', month: '2026-11', dateFrom: '', dateTo: '', roundLength: 'all', onlyMine: false, query: '', sort: 'recent' },
      ['Cheese'],
    );
    expect(dashNov.filteredRows).toHaveLength(1);
    expect(dashNov.filteredRows[0].mode).toBe('3p');

    // AI Analytics (4P with 2-model comparison)
    const an = computeAiAnalytics(rows, {
      mode: '4p',
      modelVersion: 'miai-c',
      platform: 'majsoul',
      month: '',
      dateFrom: '',
      dateTo: '',
      roundLength: 'all',
      onlyMine: true,
      userNicknames: ['Cheese'],
    });
    expect(an.kpi.games).toBe(1);
    expect(an.comparison?.sharedCount).toBe(1);
    expect(an.style.riichiOpps).toBe(1);
    expect(an.style.callOpps).toBe(1);
    expect(an.breakdown.bySituation.all_last.decisions).toBe(2);

    // Quiz scene filters: call scenes & riichi_keep & all_last
    const moments = extractQuizMomentsFromRecords([r4a]);
    expect(extractBlundersFromRecords([r4a])).toHaveLength(1);
    expect(moments).toHaveLength(2);
    const callScenes = filterQuizMoments(moments, {
      source: 'all',
      nicknames: [],
      mode: '4p',
      severity: 'any',
      category: 'call',
      situation: 'all',
      turnStage: 'all',
      modelVersion: 'all',
      paipuId: 'all',
      sort: 'recent',
    });
    expect(callScenes).toHaveLength(1);
    // Pure tenpai-locked Riichi vs Dama belongs to 'riichi' (리치 판단), NOT overlapping 'riichi_keep' (텐파이 판단 - 멘젠)
    const pureRiichi = filterQuizMoments(moments, {
      source: 'all',
      nicknames: [],
      mode: '4p',
      severity: 'bad',
      category: 'riichi',
      situation: 'all_last',
      turnStage: 'early',
      modelVersion: 'all',
      paipuId: 'all',
      sort: 'recent',
    });
    expect(pureRiichi).toHaveLength(1);
    const closedKeepOverlap = filterQuizMoments(moments, {
      source: 'all',
      nicknames: [],
      mode: '4p',
      severity: 'bad',
      category: 'riichi_keep',
      situation: 'all_last',
      turnStage: 'early',
      modelVersion: 'all',
      paipuId: 'all',
      sort: 'recent',
    });
    expect(closedKeepOverlap).toHaveLength(0);

    // Multi-model closed hand where AI recommends breaking tenpai (1m) vs actual bare 'riichi' (8s):
    // Must classify strictly as 'riichi_keep' (텐파이 판단 - 멘젠) and NEVER leak into 'riichi' (리치 판단)!
    const tenpaiBreakHand = ['1m', '3m', '2p', '2p', '4p', '4p', '8p', '2s', '2s', '6s', '6s', '6s', '8s'];
    const rBreakMiai = makeRecord({
      id: 'rb-miai',
      paipuId: 'p-break-1',
      mode: '4p',
      modelVersion: 'miai-c',
      engine: 'miai',
      createdAt: Date.now(),
    });
    rBreakMiai.payload.rounds[0].events = [];
    rBreakMiai.payload.rounds[0].decisions = [
      {
        step_idx: 30,
        turn: 13,
        seat: 0,
        category: 'riichi',
        actual: 'riichi',
        best: '1m',
        best_ev: 0.68,
        actual_ev: 0.004,
        ev_loss: 0.676,
        prob: 0.004,
        best_prob: 0.68,
        actual_rank: 4,
        severity: 'major',
        candidates: [
          { action: '1m', prob: 0.68, ev: 0.68 },
          { action: '8s', prob: 0.31, ev: 0.31 },
          { action: 'riichi', prob: 0.004, ev: 0.004 },
        ],
        context: {
          hand: tenpaiBreakHand,
          drawn: '8p',
          melds: [],
          dora: ['C'],
          scores: [24000, 24000, 28000, 24000],
          riichi_seats: [],
          remaining: 19,
        },
      },
    ];
    const rBreakPrism = makeRecord({
      id: 'rb-prism',
      paipuId: 'p-break-1',
      mode: '4p',
      modelVersion: 'epsilon-prism-v760',
      engine: 'prism',
      createdAt: Date.now(),
    });
    rBreakPrism.payload.rounds[0].events = [];
    rBreakPrism.payload.rounds[0].decisions = [
      {
        step_idx: 30,
        turn: 13,
        seat: 0,
        category: 'riichi',
        actual: 'riichi:8s',
        best: '8s',
        best_ev: 0.54,
        actual_ev: 0.05,
        ev_loss: 0.49,
        prob: 0.05,
        best_prob: 0.54,
        actual_rank: 4,
        severity: 'bad',
        candidates: [
          { action: '8s', prob: 0.54, ev: 0.54 },
          { action: '1m', prob: 0.31, ev: 0.31 },
          { action: '3m', prob: 0.10, ev: 0.10 },
          { action: 'riichi:8s', prob: 0.05, ev: 0.05 },
        ],
        context: {
          hand: tenpaiBreakHand,
          drawn: '8p',
          melds: [],
          dora: ['C'],
          scores: [24000, 24000, 28000, 24000],
          riichi_seats: [],
          remaining: 19,
        },
      },
    ];
    const breakMoments = extractQuizMomentsFromRecords([rBreakMiai, rBreakPrism]);
    expect(breakMoments).toHaveLength(1);
    // Prism split Riichi vs Dama (hasRiichiOption=true), while Miai wanted to break tenpai (hasTenpaiBreakOption=true):
    expect(breakMoments[0].hasRiichiOption).toBe(true);
    expect(breakMoments[0].hasTenpaiBreakOption).toBe(true);
    expect(breakMoments[0].isRiichiKeep).toBe(true);
    // Default pure Riichi/Dama excludes tenpai-breaking spots:
    expect(
      filterQuizMoments(breakMoments, {
        source: 'all',
        nicknames: [],
        mode: '4p',
        severity: 'any',
        category: 'riichi',
        situation: 'all',
        turnStage: 'all',
        modelVersion: 'all',
        paipuId: 'all',
        includeTenpaiBreak: false,
        sort: 'recent',
      }),
    ).toHaveLength(0);
    // With includeTenpaiBreak=true, single-model Riichi/Dama divergence is included:
    expect(
      filterQuizMoments(breakMoments, {
        source: 'all',
        nicknames: [],
        mode: '4p',
        severity: 'any',
        category: 'riichi',
        situation: 'all',
        turnStage: 'all',
        modelVersion: 'all',
        paipuId: 'all',
        includeTenpaiBreak: true,
        sort: 'recent',
      }),
    ).toHaveLength(1);

    // Open-hand tenpai (텐파이 판단 - 후로): both already-open tenpai discard and call-to-tenpai
    const rFuroTenpai = makeRecord({
      id: 'rf1',
      paipuId: 'p-furo-1',
      mode: '4p',
      modelVersion: 'miai-c',
      engine: 'miai',
      createdAt: Date.now(),
    });
    rFuroTenpai.payload.rounds[0].decisions = [
        {
          step_idx: 12,
          turn: 7,
          seat: 0,
          category: 'discard',
          actual: '9p',
          best: '1m',
          best_ev: 0.5,
          actual_ev: 0.1,
          ev_loss: 0.4,
          prob: 0.02,
          best_prob: 0.8,
          actual_rank: 2,
          severity: 'bad',
          facing_riichi: false,
          is_oya: true,
          is_all_last: false,
          led_to_deal_in: false,
          candidates: [
            { action: '1m', prob: 0.8, ev: 0.5 },
            { action: '9p', prob: 0.02, ev: 0.1 },
          ],
          context: {
            hand: ['1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m', '9p'],
            drawn: '1m',
            melds: [{ type: 'pon', tiles: ['P', 'P', 'P'] }],
            dora: ['1s'],
            scores: [25000, 25000, 25000, 25000],
            riichi_seats: [],
            remaining: 40,
          },
        },
        {
          step_idx: 18,
          turn: 8,
          seat: 0,
          category: 'call',
          actual: 'skip',
          best: 'pon:5p,5p',
          best_ev: 0.4,
          actual_ev: 0.05,
          ev_loss: 0.35,
          prob: 0.03,
          best_prob: 0.78,
          actual_rank: 2,
          severity: 'bad',
          facing_riichi: false,
          is_oya: true,
          is_all_last: false,
          led_to_deal_in: false,
          trigger_pai: '5p',
          candidates: [
            { action: 'pon:5p,5p', prob: 0.78, ev: 0.4 },
            { action: 'skip', prob: 0.03, ev: 0.05 },
          ],
          context: {
            hand: ['2m', '3m', '4m', '6m', '7m', '8m', '2p', '3p', '5p', '5p', '7s', '7s', '9s'],
            drawn: null,
            melds: [],
            dora: ['1s'],
            scores: [25000, 25000, 25000, 25000],
            riichi_seats: [],
            remaining: 36,
          },
        },
    ];
    const furoMoments = extractQuizMomentsFromRecords([rFuroTenpai]);
    const furoTenpai = filterQuizMoments(furoMoments, {
      source: 'all',
      nicknames: [],
      mode: '4p',
      severity: 'bad',
      category: 'tenpai_furo',
      situation: 'all',
      turnStage: 'all',
      modelVersion: 'all',
      paipuId: 'all',
      sort: 'recent',
    });
    expect(furoTenpai).toHaveLength(2);
    const closedFromFuro = filterQuizMoments(furoMoments, {
      source: 'all',
      nicknames: [],
      mode: '4p',
      severity: 'bad',
      category: 'riichi_keep',
      situation: 'all',
      turnStage: 'all',
      modelVersion: 'all',
      paipuId: 'all',
      sort: 'recent',
    });
    expect(closedFromFuro).toHaveLength(0);
  });

  it('recommends Miai C for 4P Saint and below, and Miai B for 4P Celestial or 3P', () => {
    const mk = (mode: '4p' | '3p', dans: string[], disp = ''): ParsedPaipu => ({
      paipu_id: 'p1',
      source_name: 'p1.json',
      rule_disp: disp,
      mode,
      round_type: 3,
      seats: dans.map((d, i) => ({ seat_id: i, nickname: `P${i}`, dan: d })),
      events: [],
      rounds: [],
    });
    expect(recommendedMiaiBotForPaipu(mk('4p', ['雀傑★3', '雀豪★1', '雀聖★2', '魂天Lv1']), 0)).toBe('C');
    expect(recommendedMiaiBotForPaipu(mk('4p', ['雀傑★3', '雀豪★1', '雀聖★2', '魂天Lv1']), 2)).toBe('C');
    expect(recommendedMiaiBotForPaipu(mk('4p', ['雀傑★3', '雀豪★1', '雀聖★2', '魂天Lv1']), 3)).toBe('B');
    expect(recommendedMiaiBotForPaipu(mk('4p', ['', '', '', ''], '玉の間南喰赤'), 0)).toBe('C');
    expect(recommendedMiaiBotForPaipu(mk('4p', ['', '', '', ''], '王座の間南喰赤'), 0)).toBe('B');
    expect(recommendedMiaiBotForPaipu(mk('3p', ['雀聖★2', '雀聖★1', '魂天Lv1']), 0)).toBe('B');
  });

  it('computes native per-model loss metrics (Miai EV pt, Prism EV, PxR Logit)', () => {
    const rMiai = makeRecord({
      id: 'rm1',
      paipuId: 'p-native-1',
      mode: '4p',
      modelVersion: 'miai-c',
      engine: 'miai',
      createdAt: new Date(2026, 11, 25, 12, 0).getTime(),
    });
    rMiai.payload.rounds[0].decisions[0].pt_loss = 1.6;
    rMiai.payload.rounds[0].decisions[1].pt_loss = 0;

    const rPrism = makeRecord({
      id: 'rp1',
      paipuId: 'p-native-1',
      mode: '4p',
      modelVersion: 'epsilon-prism-v760',
      engine: 'prism',
      createdAt: new Date(2026, 11, 25, 12, 5).getTime(),
    });
    rPrism.payload.rounds[0].decisions[0].ev_loss = 0.04;
    rPrism.payload.rounds[0].decisions[1].ev_loss = 0;

    const rows = buildEnrichedReviewRows([rMiai, rPrism], ['Cheese'], new Set());

    const anMiai = computeAiAnalytics(rows, {
      mode: '4p',
      modelVersion: 'miai-c',
      platform: 'all',
      month: '',
      dateFrom: '',
      dateTo: '',
      roundLength: 'all',
      onlyMine: false,
      userNicknames: [],
    });
    expect(anMiai.nativeLossKind).toBe('miai_pt');
    expect(anMiai.kpi.avgNativeLoss).toBeCloseTo(0.8, 4);
    expect(anMiai.kpi.nativeLossPerGame).toBeCloseTo(1.6, 4);
    expect(anMiai.kpi.worstNativeLoss).toBeCloseTo(1.6, 4);
    expect(anMiai.breakdown.byCategory.riichi.avgNativeLoss).toBeCloseTo(1.6, 4);
    expect(anMiai.topBlunders[0].nativeLoss).toBeCloseTo(1.6, 4);

    const anPrism = computeAiAnalytics(rows, {
      mode: '4p',
      modelVersion: 'epsilon-prism-v760',
      platform: 'all',
      month: '',
      dateFrom: '',
      dateTo: '',
      roundLength: 'all',
      onlyMine: false,
      userNicknames: [],
    });
    expect(anPrism.nativeLossKind).toBe('prism_ev');
    expect(anPrism.kpi.avgNativeLoss).toBeCloseTo(0.02, 5);
    expect(anPrism.kpi.nativeLossPerGame).toBeCloseTo(0.04, 5);
    expect(anPrism.kpi.worstNativeLoss).toBeCloseTo(0.04, 5);
  });

  it('sorts library by review completion time (created_at) by default while preserving both timestamps', () => {
    // Older game played in October, reviewed AFTER a December game
    const oldGameNewReview = makeRecord({
      id: 'rev-new',
      paipuId: '2026102720gm-0009-15003-6b0c0ca2',
      mode: '4p',
      modelVersion: 'miai-c',
      engine: 'miai',
      paipuUrl: 'https://tenhou.net/0/?log=2026102720gm-0009-15003-6b0c0ca2',
      createdAt: new Date(2026, 11, 26, 15, 0).getTime(),
    });
    const newGameOldReview = makeRecord({
      id: 'rev-old',
      paipuId: '261225-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      mode: '4p',
      modelVersion: 'miai-c',
      engine: 'miai',
      createdAt: new Date(2026, 11, 25, 10, 0).getTime(),
    });
    const rows = buildEnrichedReviewRows([newGameOldReview, oldGameNewReview], [], new Set());
    const dashByReview = computeLibraryDashboard(
      rows,
      { mode: 'all', modelVersion: 'all', platform: 'all', month: '', dateFrom: '', dateTo: '', roundLength: 'all', onlyMine: false, query: '', sort: 'recent' },
      [],
    );
    expect(dashByReview.filteredRows.map((r) => r.id)).toEqual(['rev-new', 'rev-old']);
    expect(dashByReview.filteredRows[0].gameDateLabel).toBe('2026.10.27 20:00');
    expect(dashByReview.filteredRows[1].gameDateLabel).toBe('2026.12.25');

    const dashByGame = computeLibraryDashboard(
      rows,
      { mode: 'all', modelVersion: 'all', platform: 'all', month: '', dateFrom: '', dateTo: '', roundLength: 'all', onlyMine: false, query: '', sort: 'game_recent' },
      [],
    );
    expect(dashByGame.filteredRows.map((r) => r.id)).toEqual(['rev-old', 'rev-new']);
  });
});
