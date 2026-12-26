import { describe, expect, it } from 'vitest';
import type { LiveMeld } from '../src/play/riichiGame.ts';
import { renderMeldBlockHtml } from '../src/ui/playView.ts';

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
