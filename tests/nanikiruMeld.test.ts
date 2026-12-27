import { describe, expect, it } from 'vitest';
import {
  buildActionMeldPieces,
  buildMeldVisualPieces,
  measureMeldPiecesWidth,
} from '../src/ui/nanikiruShare.ts';

describe('nanikiruShare meld & Shouminkan (소명깡) visual layout', () => {
  it('renders Chi 546 with called 5 sideways on the left', () => {
    const pieces = buildActionMeldPieces('chi:4p6p', '5p');
    expect(pieces).toEqual([
      { kind: 'side', tile: '5p' },
      { kind: 'upright', tile: '4p' },
      { kind: 'upright', tile: '6p' },
    ]);
    // Width = 1 sideways (th) + 2 upright (tw) + 2 gaps
    expect(measureMeldPiecesWidth(pieces!, 20, 28, 2)).toBe(28 + 20 + 20 + 4);
  });

  it('renders Pon with aka-5 preserving sideways called tile and upright consumed tiles', () => {
    const pieces = buildActionMeldPieces('pon:5pr5p', '5p');
    expect(pieces).toEqual([
      { kind: 'side', tile: '5p' },
      { kind: 'upright', tile: '0p' },
      { kind: 'upright', tile: '5p' },
    ]);
  });

  it('renders Shouminkan / Kakan (소명깡) action as stacked double-sideways + 2 upright tiles', () => {
    const pieces = buildActionMeldPieces('kakan:8m');
    expect(pieces).toEqual([
      { kind: 'kakan-stack', tile: '8m', addedTile: '8m' },
      { kind: 'upright', tile: '8m' },
      { kind: 'upright', tile: '8m' },
    ]);
    // Stacked kakan takes width=th (same horizontal slot as single sideways tile)
    expect(measureMeldPiecesWidth(pieces!, 20, 28, 2)).toBe(28 + 20 + 20 + 4);
  });

  it('renders tabletop Shouminkan (소명깡) meld honoring sidePos (left / mid / right) and aka added tile', () => {
    const midKakan = buildMeldVisualPieces({
      type: 'kakan',
      consumed: ['5p', '5p'],
      called: '5p',
      added: '5pr',
      sidePos: 'mid',
    });
    expect(midKakan).toEqual([
      { kind: 'upright', tile: '5p' },
      { kind: 'kakan-stack', tile: '5p', addedTile: '0p' },
      { kind: 'upright', tile: '5p' },
    ]);

    const rightKakan = buildMeldVisualPieces({
      type: 'kakan',
      consumed: ['8m', '8m'],
      called: '8m',
      added: '8m',
      sidePos: 'right',
    });
    expect(rightKakan).toEqual([
      { kind: 'upright', tile: '8m' },
      { kind: 'upright', tile: '8m' },
      { kind: 'kakan-stack', tile: '8m', addedTile: '8m' },
    ]);
  });

  it('renders Ankan (안깡) as [back, tile, tile, back] in both action and tabletop meld', () => {
    expect(buildActionMeldPieces('ankan:7s')).toEqual([
      { kind: 'back' },
      { kind: 'upright', tile: '7s' },
      { kind: 'upright', tile: '7s' },
      { kind: 'back' },
    ]);
    expect(
      buildMeldVisualPieces({
        type: 'ankan',
        consumed: ['7s', '7s', '7s', '7s'],
      }),
    ).toEqual([
      { kind: 'back' },
      { kind: 'upright', tile: '7s' },
      { kind: 'upright', tile: '7s' },
      { kind: 'back' },
    ]);
  });

  it('renders tabletop Chi 546 meld with called 5 sideways on left', () => {
    const chiMeld = buildMeldVisualPieces({
      type: 'chi',
      consumed: ['4p', '6p'],
      called: '5p',
      sidePos: 'left',
    });
    expect(chiMeld).toEqual([
      { kind: 'side', tile: '5p' },
      { kind: 'upright', tile: '4p' },
      { kind: 'upright', tile: '6p' },
    ]);
  });
});
