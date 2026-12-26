import { describe, expect, it } from 'vitest';
import { indicatorToDoraTile, type LiveMeld } from '../src/play/riichiGame.ts';
import { computeActionButtonProb, computeHandTileWidths, renderActionVisualHtml, renderMeldBlockHtml } from '../src/ui/playView.ts';

describe('renderMeldBlockHtml directional sideways & kakan stacking', () => {
  it('places chi called tile sideways on the left (상가)', () => {
    const meld: LiveMeld = {
      type: 'chi',
      tiles: ['4p', '5p', '6p'],
      called: '5p',
      consumed: ['4p', '6p'],
      from: 3,
      open: true,
    };
    const html = renderMeldBlockHtml(meld, 0, 4, 'ml');
    expect(html).toContain('data-meld-type="chi"');
    expect(html).toContain('data-meld-dir="left"');
    // First tile inside group must be 5p with is-side
    const matches = [...html.matchAll(/class="mj-tile-svg ml ([^"]*)"[^>]*title="([^"]+)"/g)];
    expect(matches).toHaveLength(3);
    expect(matches[0][2]).toBe('5p');
    expect(matches[0][1]).toContain('is-side');
    expect(matches[1][1]).not.toContain('is-side');
    expect(matches[2][1]).not.toContain('is-side');
  });

  it('rotates pon tile according to source direction (상가=left, 대면=mid, 하가=right)', () => {
    const base: Omit<LiveMeld, 'from'> = {
      type: 'pon',
      tiles: ['5mr', '5m', '5m'],
      called: '5mr',
      consumed: ['5m', '5m'],
      open: true,
    };

    const kami = renderMeldBlockHtml({ ...base, from: 3 }, 0, 4, 'ml');
    const kamiMatches = [...kami.matchAll(/class="mj-tile-svg ml ([^"]*)"[^>]*title="([^"]+)"/g)];
    expect(kami).toContain('data-meld-dir="left"');
    expect(kamiMatches[0][1]).toContain('is-side');
    expect(kamiMatches[0][2]).toBe('5mr');

    const toimen = renderMeldBlockHtml({ ...base, from: 2 }, 0, 4, 'ml');
    const toiMatches = [...toimen.matchAll(/class="mj-tile-svg ml ([^"]*)"[^>]*title="([^"]+)"/g)];
    expect(toimen).toContain('data-meld-dir="mid"');
    expect(toiMatches[1][1]).toContain('is-side');
    expect(toiMatches[1][2]).toBe('5mr');

    const shimo = renderMeldBlockHtml({ ...base, from: 1 }, 0, 4, 'ml');
    const shiMatches = [...shimo.matchAll(/class="mj-tile-svg ml ([^"]*)"[^>]*title="([^"]+)"/g)];
    expect(shimo).toContain('data-meld-dir="right"');
    expect(shiMatches[2][1]).toContain('is-side');
    expect(shiMatches[2][2]).toBe('5mr');
  });

  it('stacks kakan (소명깡) added tile horizontally above the original sideways pon tile', () => {
    // Pon from 대면 (seat 2 relative to owner 0), then kakan with red 5p
    const kakanMid: LiveMeld = {
      type: 'kakan',
      tiles: ['5pr', '5p', '5p', '5p'],
      called: '5p',
      addedTile: '5pr',
      from: 2,
      open: true,
    };
    const html = renderMeldBlockHtml(kakanMid, 0, 4, 'ml');
    expect(html).toContain('data-meld-type="kakan"');
    expect(html).toContain('data-meld-dir="mid"');
    expect(html).toContain('class="rv-kakan-stack" data-kakan-dir="mid"');

    // Inside rv-kakan-stack: added tile (5pr) on top, original called tile (5p) on bottom, both is-side
    const stackInner = html.match(/<span class="rv-kakan-stack"[^>]*>(.*?)<\/span><\/span><span class="mj-tile-svg/)?.[1] || '';
    const stackTiles = [...(stackInner + '</span>').matchAll(/class="mj-tile-svg ml ([^"]*)"[^>]*title="([^"]+)"/g)];
    expect(stackTiles).toHaveLength(2);
    expect(stackTiles[0][2]).toBe('5pr');
    expect(stackTiles[0][1]).toContain('is-side');
    expect(stackTiles[1][2]).toBe('5p');
    expect(stackTiles[1][1]).toContain('is-side');

    // Also verify 상가(left) & 하가(right) kakan positions
    const kakanLeft = renderMeldBlockHtml({ ...kakanMid, from: 3 }, 0, 4, 'sm');
    expect(kakanLeft).toContain('data-meld-dir="left"');
    expect(kakanLeft.indexOf('rv-kakan-stack')).toBeLessThan(kakanLeft.indexOf('title="5p"'));

    const kakanRight = renderMeldBlockHtml({ ...kakanMid, from: 1 }, 0, 4, 'sm');
    expect(kakanRight).toContain('data-meld-dir="right"');
    expect(kakanRight.endsWith('</span></span>')).toBe(true);
  });

  it('renders daiminkan sideways in source direction and ankan with face-down ends', () => {
    const dkan: LiveMeld = {
      type: 'daiminkan',
      tiles: ['E', 'E', 'E', 'E'],
      called: 'E',
      from: 1,
      open: true,
    };
    const dHtml = renderMeldBlockHtml(dkan, 0, 4, 'opp');
    const dTiles = [...dHtml.matchAll(/class="mj-tile-svg opp ([^"]*)"[^>]*title="([^"]+)"/g)];
    expect(dHtml).toContain('data-meld-dir="right"');
    expect(dTiles).toHaveLength(4);
    expect(dTiles[3][1]).toContain('is-side');

    const ankan: LiveMeld = {
      type: 'ankan',
      tiles: ['9m', '9m', '9m', '9m'],
      open: false,
    };
    const aHtml = renderMeldBlockHtml(ankan, 0, 4, 'ml');
    expect(aHtml).toContain('data-meld-type="ankan"');
    const backCount = (aHtml.match(/is-back/g) || []).length;
    expect(backCount).toBe(2);
  });
});

describe('live play helpers: dora indicator, responsive hand sizing, and call button AI probabilities', () => {
  it('maps dora indicators to actual dora tiles accurately for 4P and 3P', () => {
    expect(indicatorToDoraTile('P', '4p')).toBe('F'); // 백 -> 발
    expect(indicatorToDoraTile('F', '4p')).toBe('C'); // 발 -> 중
    expect(indicatorToDoraTile('C', '4p')).toBe('P'); // 중 -> 백
    expect(indicatorToDoraTile('E', '4p')).toBe('S');
    expect(indicatorToDoraTile('N', '4p')).toBe('E');
    expect(indicatorToDoraTile('9p', '4p')).toBe('1p');
    expect(indicatorToDoraTile('5pr', '4p')).toBe('6p');
    expect(indicatorToDoraTile('1m', '4p')).toBe('2m');
    expect(indicatorToDoraTile('1m', '3p')).toBe('9m'); // 3P skips 2m..8m
    expect(indicatorToDoraTile('9m', '3p')).toBe('1m');
  });

  it('shrinks hand tile width cleanly on narrow widths so 14 tiles + melds never clip', () => {
    const phone14 = computeHandTileWidths(360, 56, 14, [], 0, true);
    expect(phone14.compact).toBe(true);
    expect(phone14.hdW).toBeGreaterThanOrEqual(15);
    expect(phone14.hdW * 14 + 56).toBeLessThanOrEqual(360);

    const phoneWithMelds = computeHandTileWidths(360, 56, 8, [{ type: 'pon' }, { type: 'chi' }], 0, true);
    expect(phoneWithMelds.compact).toBe(true);
    expect(phoneWithMelds.hdW).toBeGreaterThanOrEqual(15);

    const desktop = computeHandTileWidths(920, 78, 14, [], 0, true);
    expect(desktop.compact).toBe(false);
    expect(desktop.hdW).toBe(46);
  });

  it('matches chi / pon / pass AI candidate probabilities for top horizontal bars', () => {
    const cands = [
      { action: 'pass', prob: 0.72 },
      { action: 'chi:4p,6p', prob: 0.19 },
      { action: 'chi:6p,7p', prob: 0.09 },
    ];
    const passInfo = computeActionButtonProb(cands, { exact: 'skip', group: 'pass' });
    expect(passInfo?.isBest).toBe(true);
    expect(passInfo?.prob).toBeCloseTo(0.72, 4);

    const chiGroup = computeActionButtonProb(cands, { group: 'chi' });
    expect(chiGroup?.isBest).toBe(false);
    expect(chiGroup?.prob).toBeCloseTo(0.28, 4);

    const chiExact = computeActionButtonProb(cands, { exact: 'chi:4p,6p' });
    expect(chiExact?.prob).toBeCloseTo(0.19, 4);
  });

  it('renders chi candidate in side panel as a complete 3-tile meld block graphic with sideways called tile', () => {
    const html = renderActionVisualHtml('chi:4p,6p', { calledTile: '5p', calledFrom: 3, ownerSeat: 0, players: 4 });
    expect(html).toContain('data-meld-type="chi"');
    const tiles = [...html.matchAll(/class="mj-tile-svg sm ([^"]*)"[^>]*title="([^"]+)"/g)];
    expect(tiles).toHaveLength(3);
    expect(tiles[0][2]).toBe('5p');
    expect(tiles[0][1]).toContain('is-side');
    expect(tiles[1][2]).toBe('4p');
    expect(tiles[2][2]).toBe('6p');

    const discardHtml = renderActionVisualHtml('F');
    expect(discardHtml).not.toContain('타패');
    expect(discardHtml).toContain('/portal/tiles/F.svg');
  });
});
