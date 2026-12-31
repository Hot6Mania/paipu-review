import { describe, expect, it } from 'vitest';
import {
  buildHandTileProbMap,
  computeCurvedFlightKeyframes,
  formatWinScoreDisplay,
  pickRandomTedashiGapIndex,
  renderCallActionBarHtml,
} from '../src/ui/playView.ts';

describe('AI Play score formatting (limit tier priority & honba separation)', () => {
  it('shows 만관 first and pure 8,000 score separately from +1본장 (300) — never 8,300', () => {
    const disp = formatWinScoreDisplay({
      isTsumo: false,
      eval: { han: 4, fu: 40, yakuman: 0, label: '만관' },
      baseHandPoints: 8000,
      honbaCount: 1,
      honbaPoints: 300,
      kyotakuCount: 0,
      kyotakuPoints: 0,
      pointsWon: 8300,
    });
    expect(disp.isLimitHand).toBe(true);
    expect(disp.tierLabel).toBe('만관');
    expect(disp.pureScoreText).toBe('8,000');
    expect(disp.pureScoreText).not.toContain('8,300');
    expect(disp.bonuses).toEqual([{ kind: 'honba', text: '+1본장 (300)' }]);
  });

  it('shows 만관 tsumo split (2,000 / 4,000) with separate honba and kyotaku bonuses', () => {
    const disp = formatWinScoreDisplay({
      isTsumo: true,
      eval: { han: 5, fu: 30, yakuman: 0, label: '만관' },
      baseHandPoints: 8000,
      tsumoSplit: { oyaPay: 4000, koPay: 2000 },
      honbaCount: 1,
      honbaPoints: 300,
      kyotakuCount: 1,
      kyotakuPoints: 1000,
      pointsWon: 9300,
    });
    expect(disp.isLimitHand).toBe(true);
    expect(disp.tierLabel).toBe('만관');
    expect(disp.hanFuLabel).toBe('5판 30부');
    expect(disp.totalBasePointsText).toBe('8,000점');
    expect(disp.pureScoreText).toBe('2,000 / 4,000');
    expect(disp.bonuses).toEqual([
      { kind: 'honba', text: '+1본장 (300)' },
      { kind: 'kyotaku', text: '+공탁 1,000' },
    ]);
  });

  it('shows 오야 하네만 올 (6,000 올) without mixing honba', () => {
    const disp = formatWinScoreDisplay({
      isTsumo: true,
      eval: { han: 6, fu: 30, yakuman: 0, label: '하네만' },
      baseHandPoints: 18000,
      tsumoSplit: { koPay: 6000, isOyaAll: true },
      honbaCount: 2,
      honbaPoints: 600,
      kyotakuCount: 0,
      kyotakuPoints: 0,
      pointsWon: 18600,
    });
    expect(disp.isLimitHand).toBe(true);
    expect(disp.tierLabel).toBe('하네만');
    expect(disp.pureScoreText).toBe('6,000 올');
    expect(disp.bonuses).toEqual([{ kind: 'honba', text: '+2본장 (600)' }]);
  });

  it('shows non-mangan hand as pure 3,900 with separate honba bonus — never 4,500', () => {
    const disp = formatWinScoreDisplay({
      isTsumo: false,
      eval: { han: 3, fu: 30, yakuman: 0, label: '3판 30부' },
      baseHandPoints: 3900,
      honbaCount: 2,
      honbaPoints: 600,
      kyotakuCount: 0,
      kyotakuPoints: 0,
      pointsWon: 4500,
    });
    expect(disp.isLimitHand).toBe(false);
    expect(disp.tierLabel).toBe('');
    expect(disp.hanFuLabel).toBe('3판 30부');
    expect(disp.pureScoreText).toBe('3,900');
    expect(disp.bonuses).toEqual([{ kind: 'honba', text: '+2본장 (600)' }]);
  });
});

describe('AI Play motion helpers (random tedashi gap & 3D curved flight keyframes)', () => {
  it('picks random tedashi gap strictly within concealed slots (excluding rightmost drawn slot)', () => {
    expect(pickRandomTedashiGapIndex(1, () => 0.9)).toBe(0);
    expect(pickRandomTedashiGapIndex(14, () => 0)).toBe(0);
    expect(pickRandomTedashiGapIndex(14, () => 0.9999)).toBe(12);
    for (let i = 0; i < 40; i++) {
      const idx = pickRandomTedashiGapIndex(14, () => i / 40);
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(idx).toBeLessThanOrEqual(12);
    }
  });

  it('builds a curved 3D Bezier trajectory with mid-air scale lift and riichi rotation', () => {
    const frames = computeCurvedFlightKeyframes(
      { left: 200, top: 600, width: 44, height: 59 },
      { left: 420, top: 340, width: 35, height: 46 },
      { seatDeg: 0, isRiichi: true, steps: 10 },
    );
    expect(frames).toHaveLength(11);
    const mid = String(frames[5].transform);
    const end = String(frames[10].transform);
    // Mid-air frame must lift in scale (> 1.15) and rotate partway toward -90deg
    const midScale = Number(mid.match(/scale\(([\d.]+)\)/)?.[1] ?? 0);
    expect(midScale).toBeGreaterThan(1.15);
    expect(end).toContain('rotate(-90.0deg)');
    expect(end).toContain('scale(1.000)');
  });
});

describe('AI Play mobile Riichi & Tsumo in-place coach patching helpers', () => {
  it('emits data-play-prob-group on Riichi and Tsumo action buttons for zero-teardown in-place AI bar updates', () => {
    const html = renderCallActionBarHtml({
      humanLegal: [
        { kind: 'tsumo', actionStr: 'tsumo', tile: '5mr' },
        { kind: 'riichi', actionStr: 'riichi:3p', tile: '3p', tsumogiri: false },
        { kind: 'discard', actionStr: '3p', tile: '3p', tsumogiri: false },
      ],
      isActive: true,
      riichiSelectMode: false,
      callPickerKind: null,
      ctx: { ownerSeat: 0, players: 4 },
    });
    expect(html).toContain('data-play-exact="tsumo"');
    expect(html).toContain('data-play-prob-group="tsumo"');
    expect(html).toContain('id="pr-play-btn-riichi"');
    expect(html).toContain('data-play-prob-group="riichi"');
  });

  it('extracts unconditional riichi:tile probabilities cleanly during riichiSelectMode', () => {
    const { probByTile, bestTile } = buildHandTileProbMap(
      [
        { action: 'riichi:3p', prob: 0.72 },
        { action: 'riichi:7s', prob: 0.18 },
        { action: '3p', prob: 0.10 },
      ],
      true,
    );
    expect(bestTile).toBe('3p');
    expect(probByTile.get('3p')).toBeCloseTo(0.72, 5);
    expect(probByTile.get('7s')).toBeCloseTo(0.18, 5);
  });
});
