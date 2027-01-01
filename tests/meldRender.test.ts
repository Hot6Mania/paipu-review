import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { indicatorToDoraTile, type LiveMeld } from '../src/play/riichiGame.ts';
import {
  computeActionButtonProb,
  computeChipScrollLeft,
  computeHandTileWidths,
  renderActionVisualHtml,
  renderMeldBlockHtml,
  resolve3DSeatRevealState,
  resolveMeldSideIndex,
  resolveTenpaiWaitDockInfo,
} from '../src/ui/playView.ts';
import { computeAnchoredPopoverPos, computeHorizontalScrollTarget } from '../src/ui/uiUtils.ts';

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

    // Mobile landscape immersive & portrait flush-tile mode: larger tiles without horizontal clipping
    const landImmersive2d = computeHandTileWidths(844, 0, 14, [], 0, true, 56, true);
    expect(landImmersive2d.hdW).toBe(56);
    expect(landImmersive2d.compact).toBe(false);
    const portFlush2d = computeHandTileWidths(390, 0, 14, [], 0, true, 60, true);
    expect(portFlush2d.hdW).toBeGreaterThanOrEqual(27);
    expect(portFlush2d.hdW * 14).toBeLessThanOrEqual(390);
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

  it('resolves sideways meld index accurately for 4P and 3P pon, daiminkan, and kakan', () => {
    // 4P owner=0: shimocha=1 (right), toimen=2 (mid), kamicha=3 (left)
    expect(resolveMeldSideIndex('pon', 0, 3, 4, 2)).toBe(0);
    expect(resolveMeldSideIndex('pon', 0, 2, 4, 2)).toBe(1);
    expect(resolveMeldSideIndex('pon', 0, 1, 4, 2)).toBe(2);

    expect(resolveMeldSideIndex('daiminkan', 0, 3, 4, 3)).toBe(0);
    expect(resolveMeldSideIndex('daiminkan', 0, 2, 4, 3)).toBe(1);
    expect(resolveMeldSideIndex('daiminkan', 0, 1, 4, 3)).toBe(3);

    expect(resolveMeldSideIndex('kakan', 0, 2, 4, 2)).toBe(1);
    expect(resolveMeldSideIndex('chi', 0, 3, 4, 2)).toBe(0);

    // 3P owner=0: shimocha=1 (right), kamicha=2 (left, NOT mid!)
    expect(resolveMeldSideIndex('pon', 0, 1, 3, 2)).toBe(2);
    expect(resolveMeldSideIndex('pon', 0, 2, 3, 2)).toBe(0);
    expect(resolveMeldSideIndex('daiminkan', 0, 2, 3, 3)).toBe(0);
    expect(resolveMeldSideIndex('daiminkan', 0, 1, 3, 3)).toBe(3);

    // Kakan action visual preview uses existing Pon's `from` seat (toimen => mid!)
    const existingPonToimen: LiveMeld = {
      type: 'pon',
      tiles: ['5p', '5p', '5p'],
      called: '5p',
      consumed: ['5p', '5p'],
      from: 2,
      open: true,
    };
    const kakanActHtml = renderActionVisualHtml('kakan:0p', {
      ownerSeat: 0,
      players: 4,
      existingMelds: [existingPonToimen],
    });
    expect(kakanActHtml).toContain('data-meld-type="kakan"');
    expect(kakanActHtml).toContain('data-meld-dir="mid"');
    expect(kakanActHtml).toContain('data-kakan-dir="mid"');
  });

  it('keeps rightmost selected model chip (Epsilon Prism) scrolled into view on narrow strips', () => {
    // Strip width 280px, total scrollable width 640px, Epsilon Prism chip at x=545..635
    const nextScroll = computeChipScrollLeft(0, 280, 640, 545, 90);
    expect(nextScroll).toBe(360); // scrolled all the way to right edge (640 - 280)
    expect(545).toBeGreaterThanOrEqual(nextScroll);
    expect(545 + 90).toBeLessThanOrEqual(nextScroll + 280);

    // Already comfortably visible chip does not shift unnecessarily
    expect(computeChipScrollLeft(360, 280, 640, 545, 90)).toBe(360);

    // Selecting first chip at x=0..50 while scrolled right scrolls back to 0
    expect(computeChipScrollLeft(360, 280, 640, 0, 50)).toBe(0);

    // Analytics / Settings horizontal strip helper: centers middle pill & keeps rightmost pill in view
    expect(computeHorizontalScrollTarget(0, 320, 720, 610, 96)).toBe(400);
    expect(computeHorizontalScrollTarget(0, 320, 720, 340, 80)).toBe(220);
    expect(computeHorizontalScrollTarget(220, 320, 720, 340, 80)).toBe(220);
    // Non-overflowing strip always stays at 0
    expect(computeHorizontalScrollTarget(0, 400, 360, 200, 80)).toBe(0);
  });

  it('anchors bubble help popover right next to the ? button inside viewport bounds', () => {
    // Near top of mobile screen (390x844) -> opens directly below the ? button
    const topPos = computeAnchoredPopoverPos({ left: 260, top: 76, width: 21, height: 21 }, 340, 110, 390, 844);
    expect(topPos.placement).toBe('below');
    expect(topPos.top).toBe(76 + 21 + 10);
    expect(topPos.left).toBeGreaterThanOrEqual(12);
    expect(topPos.left + 340).toBeLessThanOrEqual(390 - 12);
    expect(topPos.arrowX).toBeGreaterThan(200); // points right toward the ? at x=270

    // Near bottom of screen -> flips directly above the ? button
    const botPos = computeAnchoredPopoverPos({ left: 180, top: 760, width: 21, height: 21 }, 340, 110, 390, 844);
    expect(botPos.placement).toBe('above');
    expect(botPos.top).toBe(760 - 110 - 10);
  });

  it('shows the ? wait-tiles dock only when player is in tenpai', () => {
    const sampleWait = { waits: [{ kind: 0, remaining: 3, noYaku: false, tsumoOnly: false }], furiten: false, allNoYaku: false };
    const emptyMap = new Map();
    const tenpaiMap = new Map([['9m', sampleWait]]);

    // Noten on opponent turn -> hidden (null)
    expect(
      resolveTenpaiWaitDockInfo({
        isHumanOwnTurn: false,
        activeTileHint: null,
        drawnTile: null,
        waitAnalysisMap: emptyMap,
        currentWaitAnalysis: null,
      }),
    ).toBeNull();

    // Tenpai on opponent turn -> shown
    expect(
      resolveTenpaiWaitDockInfo({
        isHumanOwnTurn: false,
        activeTileHint: null,
        drawnTile: null,
        waitAnalysisMap: emptyMap,
        currentWaitAnalysis: sampleWait,
      }),
    ).toBe(sampleWait);

    // Own turn, noten and not hovering tenpai discard -> hidden (null)
    expect(
      resolveTenpaiWaitDockInfo({
        isHumanOwnTurn: true,
        activeTileHint: '1p',
        drawnTile: '2p',
        waitAnalysisMap: tenpaiMap,
        currentWaitAnalysis: null,
      }),
    ).toBeNull();

    // Own turn, hovering tenpai discard -> shown
    expect(
      resolveTenpaiWaitDockInfo({
        isHumanOwnTurn: true,
        activeTileHint: '9m',
        drawnTile: '2p',
        waitAnalysisMap: tenpaiMap,
        currentWaitAnalysis: null,
      }),
    ).toBe(sampleWait);

    // Own turn, already tenpai before draw (discarding drawn tile keeps tenpai, e.g. Riichi) -> shown
    expect(
      resolveTenpaiWaitDockInfo({
        isHumanOwnTurn: true,
        activeTileHint: null,
        drawnTile: '9m',
        waitAnalysisMap: tenpaiMap,
        currentWaitAnalysis: null,
      }),
    ).toBe(sampleWait);
  });

  it('tips Noten hands face-down and Tenpai hands face-up on 3D exhaustive draw', () => {
    const settlement = {
      kind: 'ryukyoku' as const,
      reason: '황패유국',
      tenpaiSeats: [1],
      tenpaiReveals: [],
      deltas: [-1000, 3000, -1000, -1000],
      uraIndicators: [],
      oyaRenchan: false,
      gameOver: false,
    };
    const sampleHand = ['1m', '2m', '3m', '4p', '5p', '6p', '7s', '8s', '9s', 'E', 'E', 'P', 'P'];

    // Tenpai seat -> face-up open hand
    const tp = resolve3DSeatRevealState({
      isRoundEnd: true,
      revealStage: 'ryukyoku_reveal',
      settlement,
      seat: 1,
      hand: sampleHand,
    });
    expect(tp.shouldAnimate).toBe(true);
    expect(tp.revealFaceDown).toBe(false);
    expect(tp.revealHand).toEqual(sampleHand);

    // Noten seat -> face-down folded tiles ('back')
    const nt = resolve3DSeatRevealState({
      isRoundEnd: true,
      revealStage: 'ryukyoku_reveal',
      settlement,
      seat: 0,
      hand: sampleHand,
    });
    expect(nt.shouldAnimate).toBe(true);
    expect(nt.revealFaceDown).toBe(true);
    expect(nt.revealHand).toHaveLength(13);
    expect(nt.revealHand?.every((t) => t === 'back')).toBe(true);

    // Abortive draw (구종구패) -> does not tip hands face-down
    const abortive = resolve3DSeatRevealState({
      isRoundEnd: true,
      revealStage: 'ryukyoku_reveal',
      settlement: { ...settlement, reason: '구종구패', tenpaiSeats: [], tenpaiReveals: undefined },
      seat: 0,
      hand: sampleHand,
    });
    expect(abortive.shouldAnimate).toBe(false);
    expect(abortive.revealHand).toBeNull();
  });

  it('keeps all hand tiles contiguous after chi/pon in review viewer (no fake drawn-tile gap)', () => {
    const viewerSrc = fs.readFileSync(path.resolve('public/portal/viewer.js'), 'utf8');
    expect(viewerSrc).toContain('let drawnAuthoritative = false;');
    expect(viewerSrc).toContain('else if (!drawnAuthoritative && mainHand.length % 3 === 2)');
  });
});
