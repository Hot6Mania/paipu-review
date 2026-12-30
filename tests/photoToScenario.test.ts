import { describe, expect, it } from 'vitest';
import { validateScenario } from '../src/editor/scenarioValidator.ts';
import { synthesizeScenarioEvents } from '../src/editor/scenarioSynthesizer.ts';
import {
  computeLetterbox,
  decodeYolo26Output,
  nmsDetections,
  unrotateNormalizedBox,
} from '../src/vision/mahjongYoloPostprocess.ts';
import {
  MAHJONG_YOLO_CLASSES,
  yoloClassToMjai,
  type TileDetection,
} from '../src/vision/mahjongYoloTypes.ts';
import {
  buildFlatScenarioFromDetections,
  buildTableScenarioFromDetections,
  classifyMeldDetections,
  extractWallDoraCandidates,
  splitHandAndDrawn,
} from '../src/vision/photoToScenario.ts';

function makeDet(
  tile: string,
  cx: number,
  cy: number,
  score = 0.92,
  opts: Partial<TileDetection> = {},
): TileDetection {
  const w = opts.w ?? 0.055;
  const h = opts.h ?? 0.11;
  return {
    x: cx - w / 2,
    y: cy - h / 2,
    w,
    h,
    cx,
    cy,
    rawClass: tile,
    tile,
    score,
    source: opts.source ?? 'hand_crop',
    altTile: opts.altTile,
    altScore: opts.altScore,
  };
}

describe('Mahjong-YOLO 38-class schema & postprocess', () => {
  it('maps exact 38-class ONNX order including UNKNOWN and red fives', () => {
    expect(MAHJONG_YOLO_CLASSES).toHaveLength(38);
    expect(MAHJONG_YOLO_CLASSES[0]).toBe('1m');
    expect(MAHJONG_YOLO_CLASSES[34]).toBe('UNKNOWN');
    expect(MAHJONG_YOLO_CLASSES[35]).toBe('0m');
    expect(MAHJONG_YOLO_CLASSES[36]).toBe('0p');
    expect(MAHJONG_YOLO_CLASSES[37]).toBe('0s');

    expect(yoloClassToMjai('0m')).toBe('5mr');
    expect(yoloClassToMjai('0p')).toBe('5pr');
    expect(yoloClassToMjai('0s')).toBe('5sr');
    expect(yoloClassToMjai('0p', false)).toBe('5p');
    expect(yoloClassToMjai('1z')).toBe('E');
    expect(yoloClassToMjai('7z')).toBe('C');
    expect(yoloClassToMjai('UNKNOWN')).toBeNull();
  });

  it('decodes [1, 42, N] YOLO26 output and un-letterboxes accurately into full-image coords', () => {
    const N = 4;
    const data = new Float32Array(42 * N);
    // Anchor 0: 0p (class 36) at center (320, 320), box 64x96, score 0.91
    data[0] = 320;
    data[N + 0] = 320;
    data[2 * N + 0] = 64;
    data[3 * N + 0] = 96;
    data[(4 + 36) * N + 0] = 0.91;
    // Anchor 1: overlapping lower-confidence 5p (class 17)
    data[1] = 322;
    data[N + 1] = 319;
    data[2 * N + 1] = 62;
    data[3 * N + 1] = 94;
    data[(4 + 17) * N + 1] = 0.62;

    const lb = computeLetterbox(1280, 640, 640);
    const dets = decodeYolo26Output(
      data,
      N,
      lb,
      { x: 0, y: 0.5, w: 1, h: 0.5 },
      { source: 'hand_crop', confThreshold: 0.3 },
    );
    expect(dets).toHaveLength(2);
    const kept = nmsDetections(dets, 0.44);
    expect(kept).toHaveLength(1);
    expect(kept[0].tile).toBe('5pr');
    expect(kept[0].cx).toBeCloseTo(0.5, 2);
    expect(kept[0].cy).toBeCloseTo(0.75, 2);
  });
});

describe('photoToScenario builder', () => {
  it('separates rightmost drawnTile on 14-tile hands and on visible tsumo gap', () => {
    const handTiles = ['2m', '3m', '3m', '4m', '5m', '7m', '8m', '2p', '3p', '5pr', '7p', '5s', '6s', '7s'];
    const dets = handTiles.map((t, i) =>
      makeDet(t, 0.08 + i * 0.06 + (i === 13 ? 0.04 : 0), 0.78),
    );
    const split = splitHandAndDrawn(dets);
    expect(split.handDets).toHaveLength(13);
    expect(split.drawnDet?.tile).toBe('7s');
  });

  it('builds a 100% valid & synthesizable Flat Nanikiru scenario with neutral filler rivers', () => {
    const handTiles = ['2m', '3m', '3m', '4m', '5m', '7m', '8m', '2p', '3p', '5pr', '7p', '5s', '6s', '7s'];
    const handDets = handTiles.map((t, i) => makeDet(t, 0.06 + i * 0.065, 0.75, i === 9 ? 0.55 : 0.93));
    const doraDets = [makeDet('1p', 0.45, 0.32, 0.88, { source: 'dora_crop' })];

    const res = buildFlatScenarioFromDetections(handDets, doraDets, {
      mode: '4p',
      roundType: 3,
      bakaze: 'E',
      kyoku: 2,
      heroWindIdx: 1, // 남가
      turnCount: 6,
    });

    expect(res.handCount).toBe(13);
    expect(res.hasDrawn).toBe(true);
    expect(res.doraCount).toBe(1);
    expect(res.snapshot.doraIndicators).toEqual(['1p']);
    // One low-confidence tile (5pr at 0.55) flagged for user review
    expect(res.lowConfSlots.some((x) => x.tile === '5pr')).toBe(true);

    // Must pass full Mahjong legality validator & MJAI event synthesizer!
    const val = validateScenario(res.snapshot);
    expect(val.ok).toBe(true);
    expect(val.issues.filter((i) => i.severity === 'error')).toHaveLength(0);

    const synth = synthesizeScenarioEvents(res.snapshot, { seed: 42 });
    expect(synth.events.length).toBeGreaterThan(10);
    expect(synth.stepIdx).toBeGreaterThan(0);
  });

  it('enforces 4-copy and 1-red-5 physical limits via altTile/plain fallback', () => {
    const handDets = [
      makeDet('5pr', 0.08, 0.78, 0.95),
      makeDet('5pr', 0.14, 0.78, 0.90), // second red 5p must demote to plain 5p
      makeDet('1m', 0.20, 0.78, 0.95),
      makeDet('1m', 0.26, 0.78, 0.94),
      makeDet('1m', 0.32, 0.78, 0.93),
      makeDet('1m', 0.38, 0.78, 0.92),
      makeDet('1m', 0.44, 0.78, 0.88, { altTile: '9m', altScore: 0.42 }), // 5th 1m must demote to altTile 9m
    ];
    const res = buildFlatScenarioFromDetections(handDets, [makeDet('E', 0.4, 0.3, 0.9, { source: 'dora_crop' })], {
      mode: '4p',
      roundType: 3,
      bakaze: 'E',
      kyoku: 1,
      heroWindIdx: 0,
      turnCount: 1,
    });
    const tiles = [...res.snapshot.seats[0].hand, ...(res.snapshot.turn.drawnTile ? [res.snapshot.turn.drawnTile] : [])];
    expect(tiles.filter((t) => t === '5pr')).toHaveLength(1);
    expect(tiles.filter((t) => t === '5p')).toHaveLength(1);
    expect(tiles.filter((t) => t === '1m')).toHaveLength(4);
    expect(tiles.filter((t) => t === '9m')).toHaveLength(1);
  });

  it('clusters 3D offline table detections into foreground hand + 4-seat rivers', () => {
    const handTiles = ['3s', '3s', '6s', '8s', '1p', '2p', '4p', '5p', '6p', '6p', '8p', '4m', '5m', '3m'];
    const dets: TileDetection[] = [
      ...handTiles.map((t, i) => makeDet(t, 0.06 + i * 0.065, 0.82, 0.9, { h: 0.12, source: 'hand_crop' })),
      // Hero river (bottom center)
      makeDet('E', 0.44, 0.56, 0.8, { h: 0.05, source: 'center_crop' }),
      makeDet('N', 0.50, 0.56, 0.78, { h: 0.05, source: 'center_crop' }),
      // Shimo river (right)
      makeDet('9p', 0.72, 0.42, 0.82, { h: 0.05, source: 'center_crop' }),
      // Toimen river (top)
      makeDet('W', 0.48, 0.24, 0.81, { h: 0.05, source: 'center_crop' }),
      // Kami river (left)
      makeDet('1s', 0.24, 0.40, 0.83, { h: 0.05, source: 'center_crop' }),
    ];

    const res = buildTableScenarioFromDetections(dets, {
      mode: '4p',
      roundType: 3,
      bakaze: 'E',
      kyoku: 1,
      heroWindIdx: 0,
    });
    expect(res.handCount).toBe(13);
    expect(res.hasDrawn).toBe(true);
    expect(res.riverTileCount).toBe(5);
    expect(res.snapshot.seats[0].river.length).toBeGreaterThanOrEqual(2);
    // Preserves exact left-to-right unsorted photo order (3s first, 4m/5m at end)
    expect(res.snapshot.seats[0].hand).toEqual(handTiles.slice(0, 13));
  });

  it('filters low-confidence blank white dragon (5z) false positives and flags non-mahjong dummy photos', () => {
    const N = 2;
    const data = new Float32Array(42 * N);
    // Anchor 0: low-confidence 5z (class 19) at 0.42 -> should be filtered out
    data[0] = 200;
    data[N + 0] = 320;
    data[2 * N + 0] = 48;
    data[3 * N + 0] = 72;
    data[(4 + 19) * N + 0] = 0.42;
    // Anchor 1: high-confidence genuine 5z (class 19) at 0.78 -> should be kept
    data[1] = 400;
    data[N + 1] = 320;
    data[2 * N + 1] = 48;
    data[3 * N + 1] = 72;
    data[(4 + 19) * N + 1] = 0.78;

    const lb = computeLetterbox(640, 640, 640);
    const dets = decodeYolo26Output(data, N, lb, { x: 0, y: 0, w: 1, h: 1 }, { source: 'hand_crop', confThreshold: 0.28 });
    expect(dets).toHaveLength(1);
    expect(dets[0].tile).toBe('P');
    expect(dets[0].score).toBeCloseTo(0.78, 2);

    // Dummy / non-mahjong photo with only 1 weak detection -> flagged cleanly
    const dummyRes = buildTableScenarioFromDetections([makeDet('1p', 0.5, 0.5, 0.45)], {
      mode: '4p',
      roundType: 3,
      bakaze: 'E',
      kyoku: 1,
      heroWindIdx: 0,
    });
    expect(dummyRes.isLikelyNonMahjong).toBe(true);
    expect(dummyRes.handCount).toBe(0);
    expect(dummyRes.warnings[0]).toContain('마작 국면');
  });

  it('extracts hero pon/chi/kan melds with sideways fromSeat direction and syncs 13-3k hand count', () => {
    // 10 concealed tiles + 1 drawn tile + gap + 3-tile South Pon (middle tile sideways -> toimen seat 2)
    const handTiles = ['4p', '5p', '6p', '7p', '7p', 'P', 'P', 'P', '3p', '4p'];
    const dets: TileDetection[] = [
      ...handTiles.map((t, i) => makeDet(t, 0.14 + i * 0.04, 0.72, 0.9, { w: 0.036, h: 0.075, source: 'hand_crop' })),
      // Drawn tile separated by modest gap (1.8x)
      makeDet('2p', 0.57, 0.72, 0.88, { w: 0.036, h: 0.075, source: 'hand_crop' }),
      // Right-side Pon of S separated by wider gap; middle tile rotated sideways (w > h)
      makeDet('S', 0.72, 0.72, 0.91, { w: 0.036, h: 0.075, source: 'hand_crop' }),
      makeDet('S', 0.77, 0.73, 0.89, { w: 0.072, h: 0.042, source: 'hand_crop' }),
      makeDet('S', 0.82, 0.72, 0.90, { w: 0.036, h: 0.075, source: 'hand_crop' }),
    ];

    const res = buildTableScenarioFromDetections(dets, {
      mode: '4p',
      roundType: 3,
      bakaze: 'E',
      kyoku: 1,
      heroWindIdx: 0,
    });
    expect(res.meldCount).toBe(1);
    expect(res.snapshot.seats[0].melds).toHaveLength(1);
    expect(res.snapshot.seats[0].melds[0].type).toBe('pon');
    expect(res.snapshot.seats[0].melds[0].tiles).toEqual(['S', 'S', 'S']);
    expect(res.snapshot.seats[0].melds[0].fromSeat).toBe(2); // sideways middle tile -> toimen
    expect(res.handCount).toBe(10); // 13 - 3*1
    expect(res.hasDrawn).toBe(true);
    expect(res.snapshot.turn.drawnTile).toBe('2p');

    // Chi classification: valid in 4P (from kami seat 3), forbidden in 3P
    const chiDets = [
      makeDet('4m', 0.72, 0.72, 0.9, { w: 0.072, h: 0.042 }),
      makeDet('5mr', 0.77, 0.72, 0.9, { w: 0.036, h: 0.075 }),
      makeDet('6m', 0.82, 0.72, 0.9, { w: 0.036, h: 0.075 }),
    ];
    const chi4p = classifyMeldDetections(chiDets, { callerSeat: 0, mode: '4p', orientation: 'horizontal', refAspect: 0.5 });
    expect(chi4p?.type).toBe('chi');
    expect(chi4p?.fromSeat).toBe(3);
    const chi3p = classifyMeldDetections(chiDets, { callerSeat: 0, mode: '3p', orientation: 'horizontal', refAspect: 0.5 });
    expect(chi3p).toBeNull();

    // Daiminkan (sideways tile) vs Ankan (all upright)
    const kanSide = [
      makeDet('9p', 0.70, 0.72, 0.9, { w: 0.036, h: 0.075 }),
      makeDet('9p', 0.74, 0.72, 0.9, { w: 0.036, h: 0.075 }),
      makeDet('9p', 0.78, 0.72, 0.9, { w: 0.036, h: 0.075 }),
      makeDet('9p', 0.83, 0.73, 0.9, { w: 0.072, h: 0.042 }),
    ];
    const dmk = classifyMeldDetections(kanSide, { callerSeat: 0, mode: '4p', orientation: 'horizontal', refAspect: 0.5 });
    expect(dmk?.type).toBe('daiminkan');
    expect(dmk?.fromSeat).toBe(1); // rightmost sideways -> shimo

    const kanUpright = [0, 1, 2, 3].map((i) => makeDet('9p', 0.70 + i * 0.04, 0.72, 0.9, { w: 0.036, h: 0.075 }));
    const ank = classifyMeldDetections(kanUpright, { callerSeat: 0, mode: '4p', orientation: 'horizontal', refAspect: 0.5 });
    expect(ank?.type).toBe('ankan');
  });

  it('extracts opponent left-edge perimeter melds without leaking into hero hand', () => {
    const heroTiles = ['1m', '1m', '4m', '4m', '6p', '6p', '2s', '2s', '2s', '7s', '7s', '7s', '1m', '4m'];
    const dets: TileDetection[] = [
      ...heroTiles.map((t, i) => makeDet(t, 0.28 + i * 0.034, 0.75, 0.9, { w: 0.03, h: 0.06, source: 'hand_crop' })),
      // Kami (left edge, x=0.02) two open Pons (C C C and F F F) overlapping hero's y=0.75!
      makeDet('C', 0.02, 0.69, 0.85, { w: 0.045, h: 0.03, source: 'full' }),
      makeDet('C', 0.02, 0.72, 0.86, { w: 0.045, h: 0.03, source: 'full' }),
      makeDet('C', 0.02, 0.75, 0.84, { w: 0.045, h: 0.03, source: 'full' }),
      makeDet('F', 0.02, 0.79, 0.87, { w: 0.045, h: 0.03, source: 'full' }),
      makeDet('F', 0.02, 0.82, 0.85, { w: 0.045, h: 0.03, source: 'full' }),
      makeDet('F', 0.02, 0.85, 0.86, { w: 0.045, h: 0.03, source: 'full' }),
    ];

    const res = buildTableScenarioFromDetections(dets, {
      mode: '4p',
      roundType: 3,
      bakaze: 'E',
      kyoku: 1,
      heroWindIdx: 0,
    });
    expect(res.handCount).toBe(13);
    expect(res.hasDrawn).toBe(true);
    // Kami is seat 3 in 4P when heroSeat === 0
    expect(res.snapshot.seats[3].melds).toHaveLength(2);
    expect(res.snapshot.seats[3].melds.map((m) => m.tiles[0]).sort()).toEqual(['C', 'F']);
  });

  it('unrotates 0/90/180/270 crop bounding boxes back to original normalized coordinates', () => {
    // Point (ox=0.2, oy=0.3), size (ow=0.06, oh=0.10)
    // rot=90 CW: u = 1 - oy = 0.7, v = ox = 0.2, uw = oh = 0.10, vh = ow = 0.06
    const r90 = unrotateNormalizedBox(0.7, 0.2, 0.10, 0.06, 90);
    expect(r90.cx).toBeCloseTo(0.2, 6);
    expect(r90.cy).toBeCloseTo(0.3, 6);
    expect(r90.w).toBeCloseTo(0.06, 6);
    expect(r90.h).toBeCloseTo(0.10, 6);

    // rot=180: u = 1 - ox = 0.8, v = 1 - oy = 0.7
    const r180 = unrotateNormalizedBox(0.8, 0.7, 0.06, 0.10, 180);
    expect(r180.cx).toBeCloseTo(0.2, 6);
    expect(r180.cy).toBeCloseTo(0.3, 6);

    // rot=270 CW: u = oy = 0.3, v = 1 - ox = 0.8, uw = oh = 0.10, vh = ow = 0.06
    const r270 = unrotateNormalizedBox(0.3, 0.8, 0.10, 0.06, 270);
    expect(r270.cx).toBeCloseTo(0.2, 6);
    expect(r270.cy).toBeCloseTo(0.3, 6);
    expect(r270.w).toBeCloseTo(0.06, 6);
    expect(r270.h).toBeCloseTo(0.10, 6);
  });

  it('extracts isolated dead-wall dora indicator even when 4-seat rivers are populated', () => {
    const riverTiles: TileDetection[] = [
      // Hero bottom river
      makeDet('9m', 0.38, 0.38, 0.85, { w: 0.03, h: 0.04 }),
      makeDet('N', 0.41, 0.38, 0.85, { w: 0.03, h: 0.04 }),
      makeDet('1s', 0.44, 0.38, 0.85, { w: 0.03, h: 0.04 }),
      makeDet('6p', 0.47, 0.38, 0.85, { w: 0.03, h: 0.04 }),
      // Shimo right river
      makeDet('E', 0.60, 0.33, 0.82, { w: 0.04, h: 0.03 }),
      makeDet('1m', 0.60, 0.30, 0.82, { w: 0.04, h: 0.03 }),
      makeDet('8s', 0.60, 0.27, 0.82, { w: 0.04, h: 0.03 }),
      // Toimen top river
      makeDet('W', 0.56, 0.19, 0.82, { w: 0.03, h: 0.04 }),
      makeDet('S', 0.50, 0.19, 0.82, { w: 0.03, h: 0.04 }),
      makeDet('9s', 0.47, 0.19, 0.82, { w: 0.03, h: 0.04 }),
      // Kami left river
      makeDet('6m', 0.36, 0.26, 0.80, { w: 0.04, h: 0.03 }),
      makeDet('9m', 0.36, 0.29, 0.80, { w: 0.04, h: 0.03 }),
      makeDet('N', 0.36, 0.32, 0.80, { w: 0.04, h: 0.03 }),
    ];
    // Isolated dora indicator sitting out on the left dead wall
    const wallDora = makeDet('8p', 0.17, 0.45, 0.87, { w: 0.055, h: 0.035, detectedRotDeg: 270 });

    const { doraDets, riverDets } = extractWallDoraCandidates([...riverTiles, wallDora]);
    expect(doraDets.map((d) => d.tile)).toEqual(['8p']);
    expect(riverDets).toHaveLength(riverTiles.length);
  });

  it('validates and synthesizes legal MJAI when opponent rivers contain unknown (?) tiles', () => {
    const heroHand = ['2m', '3m', '4m', '6s', '7s', 'C', 'C', '3p', '4p', '4p', '5pr', '6p', '6p', '5sr'];
    const dets: TileDetection[] = [
      ...heroHand.map((t, i) => makeDet(t, 0.15 + i * 0.045, 0.83, 0.90, { w: 0.04, h: 0.09 })),
      // Left dead wall dora
      makeDet('8p', 0.17, 0.45, 0.87, { w: 0.055, h: 0.035, detectedRotDeg: 270 }),
      // 4 rivers (1 each so timeline is valid for hero's turn, with an uncertain '?' on kami!)
      makeDet('9m', 0.44, 0.39, 0.85, { w: 0.03, h: 0.04, detectedRotDeg: 0 }),
      makeDet('E', 0.60, 0.30, 0.82, { w: 0.04, h: 0.03, detectedRotDeg: 90 }),
      makeDet('S', 0.50, 0.19, 0.82, { w: 0.03, h: 0.04, detectedRotDeg: 180 }),
      makeDet('6m', 0.36, 0.28, 0.42, { w: 0.04, h: 0.03, detectedRotDeg: 270, isUnknown: true }),
    ];

    const built = buildTableScenarioFromDetections(dets, {
      mode: '4p',
      roundType: 3,
      bakaze: 'E',
      kyoku: 1,
      heroWindIdx: 0,
    });
    expect(built.snapshot.doraIndicators).toEqual(['8p']);
    // Kami (seat 3) has '?' river tile preserved in snapshot
    expect(built.snapshot.seats[3].river[0].tile).toBe('?');
    expect(built.snapshot.seats[3].river[0].unknown).toBe(true);

    // Must validate cleanly without errors and synthesize legal MJAI without mutating '?' in UI snapshot
    const val = validateScenario(built.snapshot);
    expect(val.ok).toBe(true);
    const synth = synthesizeScenarioEvents(built.snapshot, { seed: 42 });
    expect(synth.events.length).toBeGreaterThan(5);
    expect(built.snapshot.seats[3].river[0].tile).toBe('?');
  });
});
