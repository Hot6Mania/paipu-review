import { describe, expect, it } from 'vitest';
import type { ActionCandidate } from '../src/engines/mikiri/types.ts';
import { groupMikiriCandidates, mikiriCandToActionStr } from '../src/play/liveAiPool.ts';
import { RiichiLiveGame, type LiveSeatConfig } from '../src/play/riichiGame.ts';
import {
  decodeLiveReplayBitPacked,
  encodeLiveReplayBitPacked,
} from '../src/storage/liveReplayCodec.ts';
import {
  buildHandTileProbMap,
  computeActionButtonProb,
  reconcileManualHandOrder,
  renderActionVisualHtml,
  renderCallActionBarHtml,
  renderExhaustiveDrawSettlementHtml,
} from '../src/ui/playView.ts';

describe('Miai reach_dahai / multi-riichi candidate normalization', () => {
  it('converts Mikiri reach+dahai / reach_dahai candidates to riichi:<tile> and sums multi-riichi button prob to 100%', () => {
    const topK: ActionCandidate[] = [
      {
        action_id: 104,
        label: 'reach+dahai 3p (tedashi)',
        prob: 0.62,
        logit: 4.1,
        mjai: { type: 'reach_dahai', actor: 0 },
      },
      {
        action_id: 106,
        label: 'reach+dahai 3p (tsumogiri)',
        prob: 0.08,
        logit: 2.0,
        mjai: { type: 'reach_dahai', actor: 0 },
      },
      {
        action_id: 144,
        label: 'reach+dahai 6p (tedashi)',
        prob: 0.296,
        logit: 3.3,
        mjai: { type: 'reach_dahai', actor: 0 },
      },
      {
        action_id: 40,
        label: 'dahai 3p (tedashi)',
        prob: 0.004,
        logit: -1.0,
        mjai: { type: 'dahai', actor: 0, pai: '3p', tsumogiri: false },
      },
      {
        action_id: 60,
        label: 'dahai 6p (tedashi)',
        prob: 0.001,
        logit: -2.0,
        mjai: { type: 'dahai', actor: 0, pai: '6p', tsumogiri: false },
      },
    ];

    expect(mikiriCandToActionStr(topK[0])).toBe('riichi:3p');
    expect(mikiriCandToActionStr(topK[1])).toBe('riichi:3p');
    expect(mikiriCandToActionStr(topK[2])).toBe('riichi:6p');

    const dealIn = { '3p': 0.004, '6p': 0.006 };
    const dangerPts = { '3p': 4000, '6p': 4600 };
    const grouped = groupMikiriCandidates(topK, dealIn, dangerPts);

    // Tedashi + tsumogiri on riichi:3p are merged cleanly (0.62 + 0.08 = 0.70)
    expect(grouped[0].action).toBe('riichi:3p');
    expect(grouped[0].prob).toBeCloseTo(0.7, 5);
    expect(grouped[0].dealIn).toBe(0.004);
    expect(grouped[0].dangerPoints).toBe(4000);

    expect(grouped[1].action).toBe('riichi:6p');
    expect(grouped[1].prob).toBeCloseTo(0.296, 5);
    expect(grouped[1].dealIn).toBe(0.006);

    // Riichi action button sums ALL riichi:<tile> options -> 99.5% -> rounds to 100%, isBest = true
    const btnProb = computeActionButtonProb(grouped, { group: 'riichi' });
    expect(btnProb).not.toBeNull();
    expect(btnProb!.isBest).toBe(true);
    expect(Math.round(btnProb!.prob * 100)).toBe(100);

    // Visual action renders tile SVG + 리치 tag instead of raw "reach_dahai"
    const html = renderActionVisualHtml(grouped[0].action);
    expect(html).not.toContain('reach_dahai');
    expect(html).toContain('리치');

    // Hand tile probability bars:
    // - Normal mode shows plain discard probs only (no double counting with 리치 button)
    // - Riichi select mode shows exact raw (unconditional) riichi tile probs (70% on 3p, 29.6% on 6p)
    const normalMap = buildHandTileProbMap(grouped, false);
    expect(normalMap.probByTile.get('3p')).toBeCloseTo(0.004, 5);
    expect(normalMap.probByTile.get('6p')).toBeCloseTo(0.001, 5);

    const riichiMap = buildHandTileProbMap(grouped, true);
    expect(riichiMap.probByTile.get('3p')).toBeCloseTo(0.7, 5);
    expect(riichiMap.probByTile.get('6p')).toBeCloseTo(0.296, 5);
    expect(riichiMap.bestTile).toBe('3p');
  });

  it('handles bare reach_dahai without tile in label gracefully', () => {
    const c: ActionCandidate = {
      action_id: 99,
      label: '',
      prob: 1.0,
      logit: 5.0,
      mjai: { type: 'reach_dahai', actor: 0 },
    };
    expect(mikiriCandToActionStr(c)).toBe('riichi');
    const grouped = groupMikiriCandidates([c]);
    const btn = computeActionButtonProb(grouped, { group: 'riichi' });
    expect(btn?.prob).toBe(1);
    expect(btn?.isBest).toBe(true);
  });
});

describe('Manual hand reorder (수동 리패) reconciliation', () => {
  it('preserves user custom hand order across draws and discards while keeping drawn tile at right', () => {
    const initialSorted = ['1m', '2m', '3m', '5p', '6p', '7p', '9s', 'E', 'E'];
    const customOrder = ['E', 'E', '9s', '5p', '6p', '7p', '1m', '2m', '3m'];

    // Draw 4s: 4s sits at rightmost drawn slot, concealed order preserved
    const afterDraw = reconcileManualHandOrder(customOrder, [...initialSorted, '4s'], '4s');
    expect(afterDraw.concealedOrder).toEqual(customOrder);
    expect(afterDraw.displayHand).toEqual([...customOrder, '4s']);
    expect(afterDraw.drawnIdx).toBe(9);

    // Discard 9s, keep 4s: 9s removed, 4s appended at right of concealed hand without re-sorting
    const handAfterDiscard = ['1m', '2m', '3m', '5p', '6p', '7p', '4s', 'E', 'E'];
    const afterDiscard = reconcileManualHandOrder(afterDraw.concealedOrder, handAfterDiscard, null);
    expect(afterDiscard.concealedOrder).toEqual(['E', 'E', '5p', '6p', '7p', '1m', '2m', '3m', '4s']);
    expect(afterDiscard.drawnIdx).toBe(-1);
  });
});

describe('Strict riichi discard lock', () => {
  it('blocks discarding a non-drawn tile after riichi even if forced via applyOwnAction', () => {
    const seats: LiveSeatConfig[] = [
      { seat: 0, name: 'Me', isHuman: true },
      { seat: 1, name: 'AI 1', isHuman: false },
      { seat: 2, name: 'AI 2', isHuman: false },
      { seat: 3, name: 'AI 3', isHuman: false },
    ];
    const g = new RiichiLiveGame({ mode: '4p', matchLength: 'single', seatConfigs: seats });
    g.riichi[0] = true;
    const drawn = g.drawnTile[0]!;
    const otherTile = g.hands[0].find((t) => t !== drawn)!;
    const eventsBefore = g.roundEvents.length;

    // Attempting to discard a non-drawn tile while in riichi must be rejected
    g.applyOwnAction(0, { kind: 'discard', actionStr: otherTile, tile: otherTile, tsumogiri: false });
    expect(g.roundEvents.length).toBe(eventsBefore);

    // Discarding the drawn tile succeeds and is forced tsumogiri=true
    g.applyOwnAction(0, { kind: 'discard', actionStr: drawn, tile: drawn, tsumogiri: false });
    const discEv = g.roundEvents[eventsBefore];
    expect(discEv.type).toBe('dahai');
    expect(discEv.pai).toBe(drawn);
    expect(discEv.tsumogiri).toBe(true);
  });
});

describe('Extreme bit-level PME3 live replay codec', () => {
  it('round-trips full simulated 4P and 3P games losslessly with extreme compression', () => {
    for (const mode of ['4p', '3p'] as const) {
      const pnum = mode === '3p' ? 3 : 4;
      const seats: LiveSeatConfig[] = Array.from({ length: pnum }, (_, i) => ({
        seat: i,
        name: i === 0 ? 'Me' : `AI ${i}`,
        isHuman: i === 0,
      }));
      const g = new RiichiLiveGame({ mode, matchLength: 'east', seatConfigs: seats });

      let steps = 0;
      while (g.phase !== 'match_end' && steps < 4000) {
        steps++;
        if (g.phase === 'round_end') {
          g.advanceToNextRound();
          continue;
        }
        if (g.phase === 'own_turn') {
          const legal = g.getLegalActions(g.currentActor);
          const pick =
            legal.find((a) => a.kind === 'tsumo') ??
            legal.find((a) => a.kind === 'riichi') ??
            legal.find((a) => a.kind === 'kita') ??
            legal.find((a) => a.kind === 'discard') ??
            legal[0];
          g.applyOwnAction(g.currentActor, pick);
        } else if (g.phase === 'reaction') {
          for (const s of [...g.pendingReactionSeats]) {
            const legal = g.getLegalActions(s);
            if (!legal.length) continue;
            const pick =
              legal.find((a) => a.kind === 'ron') ??
              legal.find((a) => a.kind === 'pass') ??
              legal[0];
            g.submitReaction(s, pick);
          }
        }
      }

      expect(g.completedRoundsEvents.length).toBeGreaterThan(0);
      const rawJson = JSON.stringify(g.completedRoundsEvents);
      const packed = encodeLiveReplayBitPacked(g.completedRoundsEvents, mode);
      const decoded = decodeLiveReplayBitPacked(packed);

      expect(decoded.mode).toBe(mode);
      expect(decoded.rounds).toEqual(g.completedRoundsEvents);
      // Extreme bit-level compression: >80% reduction vs raw JSON
      expect(packed.byteLength).toBeLessThan(rawJson.length * 0.25);
    }
  });
});

describe('Chi / Pon / unified Kan block picker expansion & cancel', () => {
  it('renders exact tile blocks for concatenated chi:3m5m vs chi:5m6m vs chi:5mr6m', () => {
    const html35 = renderActionVisualHtml('chi:3m5m', { calledTile: '4m', ownerSeat: 0, players: 4 });
    const html56 = renderActionVisualHtml('chi:5m6m', { calledTile: '4m', ownerSeat: 0, players: 4 });
    const html5r6 = renderActionVisualHtml('chi:5mr6m', { calledTile: '4m', ownerSeat: 0, players: 4 });
    expect(html35).toContain('3m.svg');
    expect(html35).toContain('5m.svg');
    expect(html35).toContain('4m.svg');
    expect(html56).toContain('5m.svg');
    expect(html56).toContain('6m.svg');
    expect(html5r6).toContain('0m.svg');
    expect(html5r6).toContain('6m.svg');
  });

  it('expands multi-chi hiding pon/kan/pass and restores top-level buttons on cancel', () => {
    const legal = [
      { kind: 'chi' as const, actionStr: 'chi:3m5m', tile: '4m', consumed: ['3m', '5m'] },
      { kind: 'chi' as const, actionStr: 'chi:5m6m', tile: '4m', consumed: ['5m', '6m'] },
      { kind: 'pon' as const, actionStr: 'pon:4m4m', tile: '4m', consumed: ['4m', '4m'] },
      { kind: 'daiminkan' as const, actionStr: 'kan:4m', tile: '4m', consumed: ['4m', '4m', '4m'] },
      { kind: 'pass' as const, actionStr: 'skip' },
    ];
    const cands = [
      { action: 'chi:3m5m', prob: 0.55 },
      { action: 'chi:5m6m', prob: 0.25 },
      { action: 'pon:4m4m', prob: 0.1 },
      { action: 'skip', prob: 0.1 },
    ];
    const ctx = { calledTile: '4m', calledFrom: 3, ownerSeat: 0, players: 4 as const };

    // Top-level: 치 (2), 퐁, 깡, 패스
    const topHtml = renderCallActionBarHtml({
      humanLegal: legal,
      isActive: true,
      riichiSelectMode: false,
      callPickerKind: null,
      ctx,
      actCands: cands,
    });
    expect(topHtml).toContain('data-play-pick="chi"');
    expect(topHtml).toContain('치 (2)');
    expect(topHtml).toContain('80%');
    expect(topHtml).toContain('퐁');
    expect(topHtml).toContain('깡');
    expect(topHtml).toContain('패스');

    // Expanded chi picker: hides 퐁/깡/패스, shows exact 3m5m & 5m6m blocks + 취소
    const chiHtml = renderCallActionBarHtml({
      humanLegal: legal,
      isActive: true,
      riichiSelectMode: false,
      callPickerKind: 'chi',
      ctx,
      actCands: cands,
    });
    expect(chiHtml).toContain('data-play-exact="chi:3m5m"');
    expect(chiHtml).toContain('data-play-exact="chi:5m6m"');
    expect(chiHtml).toContain('3m.svg');
    expect(chiHtml).toContain('6m.svg');
    expect(chiHtml).toContain('55%');
    expect(chiHtml).toContain('25%');
    expect(chiHtml).toContain('pr-play-cancel-sub');
    expect(chiHtml).not.toContain('>퐁<');
    expect(chiHtml).not.toContain('>깡<');
    expect(chiHtml).not.toContain('>패스<');
  });

  it('unifies multiple ankan + kakan into a single 깡 picker with type badges and cancel', () => {
    const legal = [
      { kind: 'ankan' as const, actionStr: 'ankan:1m', tile: '1m', consumed: ['1m', '1m', '1m', '1m'] },
      { kind: 'kakan' as const, actionStr: 'kakan:5p', tile: '5p', consumed: ['5p'] },
      { kind: 'riichi' as const, actionStr: 'riichi:9s', tile: '9s' },
    ];
    const cands = [
      { action: 'ankan:1m', prob: 0.45 },
      { action: 'kakan:5p', prob: 0.35 },
      { action: 'riichi:9s', prob: 0.2 },
    ];
    const ctx = { ownerSeat: 0, players: 4 as const };

    const topHtml = renderCallActionBarHtml({
      humanLegal: legal,
      isActive: true,
      riichiSelectMode: false,
      callPickerKind: null,
      ctx,
      actCands: cands,
    });
    expect(topHtml).toContain('data-play-pick="kan"');
    expect(topHtml).toContain('깡 (2)');
    expect(topHtml).toContain('80%');
    expect(topHtml).toContain('리치');

    const kanHtml = renderCallActionBarHtml({
      humanLegal: legal,
      isActive: true,
      riichiSelectMode: false,
      callPickerKind: 'kan',
      ctx,
      actCands: cands,
    });
    expect(kanHtml).toContain('data-play-exact="ankan:1m"');
    expect(kanHtml).toContain('data-play-exact="kakan:5p"');
    expect(kanHtml).toContain('안깡');
    expect(kanHtml).toContain('가깡');
    expect(kanHtml).toContain('1m.svg');
    expect(kanHtml).toContain('5p.svg');
    expect(kanHtml).toContain('pr-play-cancel-sub');
    expect(kanHtml).not.toContain('pr-play-btn-riichi');
  });
});

describe('Live match snapshot & mid-round resume (이어하기)', () => {
  it('round-trips mid-round RiichiLiveGame state losslessly and resumes play to completion', () => {
    const seats: LiveSeatConfig[] = [
      { seat: 0, name: 'Me', isHuman: true },
      { seat: 1, name: 'AI 1', isHuman: false },
      { seat: 2, name: 'AI 2', isHuman: false },
      { seat: 3, name: 'AI 3', isHuman: false },
    ];
    const g = new RiichiLiveGame({ mode: '4p', matchLength: 'east', seatConfigs: seats });
    // Advance 25 actions mid-round
    for (let step = 0; step < 25 && g.phase !== 'round_end' && g.phase !== 'match_end'; step++) {
      if (g.phase === 'own_turn') {
        const legal = g.getLegalActions(g.currentActor);
        g.applyOwnAction(g.currentActor, legal.find((a) => a.kind === 'discard') ?? legal[0]);
      } else if (g.phase === 'reaction') {
        for (const s of [...g.pendingReactionSeats]) {
          const legal = g.getLegalActions(s);
          if (legal.length) g.submitReaction(s, legal.find((a) => a.kind === 'pass') ?? legal[0]);
        }
      }
    }

    const snap = g.toSnapshot();
    const restored = RiichiLiveGame.fromSnapshot(snap, g.completedRoundsEvents);

    expect(restored.roundNo).toBe(g.roundNo);
    expect(restored.scores).toEqual(g.scores);
    expect(restored.hands).toEqual(g.hands);
    expect(restored.wall).toEqual(g.wall);
    expect(restored.rivers).toEqual(g.rivers);
    expect(restored.roundEvents).toEqual(g.roundEvents);
    expect(restored.phase).toBe(g.phase);
    expect(restored.currentActor).toBe(g.currentActor);

    // Continue playing restored game until round ends
    let safety = 0;
    while (restored.phase !== 'round_end' && restored.phase !== 'match_end' && safety < 500) {
      safety++;
      if (restored.phase === 'own_turn') {
        const legal = restored.getLegalActions(restored.currentActor);
        restored.applyOwnAction(
          restored.currentActor,
          legal.find((a) => a.kind === 'tsumo') ?? legal.find((a) => a.kind === 'discard') ?? legal[0],
        );
      } else if (restored.phase === 'reaction') {
        for (const s of [...restored.pendingReactionSeats]) {
          const legal = restored.getLegalActions(s);
          if (legal.length) {
            restored.submitReaction(s, legal.find((a) => a.kind === 'ron') ?? legal.find((a) => a.kind === 'pass') ?? legal[0]);
          }
        }
      }
    }
    expect(restored.phase === 'round_end' || restored.phase === 'match_end').toBe(true);
    expect(restored.completedRoundsEvents.length).toBeGreaterThanOrEqual(1);
  });
});

describe('Exhaustive draw (황패유국) tenpai hand reveal', () => {
  it('reveals concealed hand, open melds, and wait tiles ONLY for tenpai players', () => {
    const html = renderExhaustiveDrawSettlementHtml(
      {
        reason: '유국 (황패)',
        tenpaiSeats: [0, 2],
        tenpaiReveals: [
          {
            seat: 0,
            hand: ['1m', '2m', '3m', '4p', '5p', '6p', '7s', '8s', '9s', '2s', '3s', 'E', 'E'],
            melds: [],
            waits: [18, 21], // 1s, 4s
            delta: 1500,
          },
          {
            seat: 2,
            hand: ['5mr', '6m', '7m', '2p', '3p', '4p', '6s', '7s', '8s', '9p'],
            melds: [{ type: 'pon', tiles: ['C', 'C', 'C'], called: 'C', consumed: ['C', 'C'], from: 1, open: true }],
            waits: [17], // 9p tanki
            delta: 1500,
          },
        ],
      },
      (s) => ['나', 'Miai C', 'Miai A', 'Prism'][s],
      4,
    );
    expect(html).toContain('유국 (황패)');
    expect(html).toContain('2명 텐파이');
    expect(html).toContain('자신');
    expect(html).toContain('대면');
    expect(html).toContain('data-tenpai-seat="0"');
    expect(html).toContain('data-tenpai-seat="2"');
    expect(html).not.toContain('data-tenpai-seat="1"');
    expect(html).not.toContain('data-tenpai-seat="3"');
    expect(html).toContain('0m.svg');
    expect(html).toContain('대기패');
    expect(html).toContain('+1,500');
  });
});
