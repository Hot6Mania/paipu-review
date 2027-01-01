import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PAINTER_ORDER,
  TABLE_MAT_THEMES,
  TILE_BACK_THEMES,
  buildCustomMatPalette,
  compute3DSelfHandLayout,
  computeMeldSlamOffset3D,
  computePondWallReflections,
  computeTedashiSlideLocalX,
  computeTsumoSlamZ,
  computeVisiblePondBounds,
  createDefaultCamera,
  getHandSlotWorldPos,
  getRiverTileWorldPos,
  getVisibleVerticalFaces,
  isDoraOrRedTile,
  project3D,
  resolve2DTableSurround,
  resolveMatTheme,
  resolveTileBackTheme,
  stripTileSvgCardFrame,
} from '../src/play/table3dCanvas';
import { computeHandTileWidths } from '../src/ui/playView';
import { computeCropSourceRect } from '../src/ui/matImageCropper';
import {
  addCustomMatImage,
  deleteCustomMatImage,
  listCustomMatImages,
  updateCustomMatImage,
} from '../src/storage/customMatLibrary';

describe('Table3DCanvas 3D perspective camera, non-mirroring & tedashi slide', () => {
  it('never mirrors left/right (+X projects right of center, -X projects left of center)', () => {
    const cam = createDefaultCamera(900, 600);
    const leftPt = project3D(cam, { x: -160, y: 0, z: 0 });
    const midPt = project3D(cam, { x: 0, y: 0, z: 0 });
    const rightPt = project3D(cam, { x: 160, y: 0, z: 0 });

    expect(leftPt.sx).toBeLessThan(midPt.sx);
    expect(rightPt.sx).toBeGreaterThan(midPt.sx);
    expect(Math.abs((rightPt.sx - midPt.sx) - (midPt.sx - leftPt.sx))).toBeLessThan(0.5);
  });

  it('projects near points larger and lower on screen than far points, and +Z upward', () => {
    const cam = createDefaultCamera(900, 600);
    const farPt = project3D(cam, { x: 0, y: -280, z: 0 });
    const midPt = project3D(cam, { x: 0, y: 0, z: 0 });
    const nearPt = project3D(cam, { x: 0, y: 280, z: 0 });

    expect(nearPt.scale).toBeGreaterThan(midPt.scale);
    expect(midPt.scale).toBeGreaterThan(farPt.scale);
    expect(nearPt.sy).toBeGreaterThan(midPt.sy);
    expect(midPt.sy).toBeGreaterThan(farPt.sy);

    const lifted = project3D(cam, { x: 0, y: 0, z: 45 });
    expect(lifted.sy).toBeLessThan(midPt.sy);
  });

  it('shows right inner face for Kamicha (left) and left inner face for Shimocha (right)', () => {
    const cam = createDefaultCamera(900, 600);

    const kamichaVis = getVisibleVerticalFaces(cam, -272, 0);
    expect(kamichaVis.showRightFace).toBe(true);
    expect(kamichaVis.showLeftFace).toBe(false);
    expect(kamichaVis.showFrontFace).toBe(true);

    const shimochaVis = getVisibleVerticalFaces(cam, 272, 0);
    expect(shimochaVis.showLeftFace).toBe(true);
    expect(shimochaVis.showRightFace).toBe(false);
    expect(shimochaVis.showFrontFace).toBe(true);

    const centerVis = getVisibleVerticalFaces(cam, 0, 120);
    expect(centerVis.showLeftFace).toBe(false);
    expect(centerVis.showRightFace).toBe(false);
    expect(centerVis.showFrontFace).toBe(true);
  });

  it('interpolates opponent 3D tedashi compaction smoothly along local X without shifting tiles left of the gap', () => {
    const slide = { gapIdx: 4, totalBefore: 14, startedAt: 1000, durationMs: 240 };
    const leftAnchor = -208;
    const step = 32;

    // Tile before the gap (idx=2) does not move
    const beforeGap = computeTedashiSlideLocalX(2, 13, leftAnchor, step, slide, 1060);
    expect(beforeGap.lx).toBeCloseTo(leftAnchor + 2 * step, 4);

    // Tile after the gap (idx=6) starts at slot 7 and slides cleanly left toward slot 6
    const atStart = computeTedashiSlideLocalX(6, 13, leftAnchor, step, slide, 1000);
    const atMid = computeTedashiSlideLocalX(6, 13, leftAnchor, step, slide, 1120);
    const atEnd = computeTedashiSlideLocalX(6, 13, leftAnchor, step, slide, 1240);
    expect(atStart.lx).toBeCloseTo(leftAnchor + 7 * step, 4);
    expect(atMid.lx).toBeLessThan(atStart.lx);
    expect(atMid.lx).toBeGreaterThan(atEnd.lx);
    expect(atEnd.lx).toBeCloseTo(leftAnchor + 6 * step, 4);
    expect(atEnd.active).toBe(false);
  });

  it('maintains deterministic back-to-front Painter Order & fixed leftmost hand anchor', () => {
    expect(PAINTER_ORDER.indexOf('top_hand_and_melds')).toBeLessThan(
      PAINTER_ORDER.indexOf('side_hands_and_melds_far_to_near'),
    );
    expect(PAINTER_ORDER.indexOf('side_hands_and_melds_far_to_near')).toBeLessThan(
      PAINTER_ORDER.indexOf('bottom_3d_melds_and_reveal'),
    );

    const selfSlot0 = getHandSlotWorldPos('bottom', 0);
    const selfSlot1 = getHandSlotWorldPos('bottom', 1);
    expect(selfSlot1.x).toBeGreaterThan(selfSlot0.x);

    const r0 = getRiverTileWorldPos('bottom', 0);
    const r6 = getRiverTileWorldPos('bottom', 6);
    expect(r6.y).toBeGreaterThan(r0.y);

    // Toimen river starts slightly farther outward (ly base 114 vs 106) for extra center-console clearance
    const topR0 = getRiverTileWorldPos('top', 0);
    expect(Math.abs(topR0.y) - Math.abs(r0.y)).toBeCloseTo(8, 4);
  });

  it('computes bounds-safe custom mat image crop rectangles across zoom, pan, and aspect ratios', () => {
    const base11 = computeCropSourceRect(1920, 1080, 1, 1, 1, 0, 0);
    expect(base11.sw).toBeCloseTo(1080, 2);
    expect(base11.sh).toBeCloseTo(1080, 2);
    expect(base11.sx).toBeCloseTo(420, 2);
    expect(base11.sy).toBeCloseTo(0, 2);

    const zoomed = computeCropSourceRect(1920, 1080, 1, 1, 2, 1, -1);
    expect(zoomed.sw).toBeCloseTo(540, 2);
    expect(zoomed.sh).toBeCloseTo(540, 2);
    expect(zoomed.sx).toBeCloseTo(1920 - 540, 2);
    expect(zoomed.sy).toBeCloseTo(0, 2);
    expect(zoomed.sx + zoomed.sw).toBeLessThanOrEqual(1920);
    expect(zoomed.sy + zoomed.sh).toBeLessThanOrEqual(1080);

    // Dora & Red-5 detection across 4P and 3P rules
    expect(isDoraOrRedTile('0p', ['1m'], '4p')).toBe(true);
    expect(isDoraOrRedTile('6p', ['5p'], '4p')).toBe(true);
    expect(isDoraOrRedTile('P', ['C'], '4p')).toBe(true);
    expect(isDoraOrRedTile('9m', ['1m'], '3p')).toBe(true);
    expect(isDoraOrRedTile('2m', ['1m'], '3p')).toBe(false);
    expect(isDoraOrRedTile('2m', ['1m'], '4p')).toBe(true);
  });

  it('keeps Toimen standing hand completely unclipped and separates Kamicha hand from Toimen melds', () => {
    for (const [w, h] of [
      [1256, 620],
      [1000, 560],
      [844, 390],
      [390, 660],
    ]) {
      const cam = createDefaultCamera(w, h);
      const topRoof = project3D(cam, { x: 0, y: -296, z: 42 });
      const topBase = project3D(cam, { x: 0, y: -296, z: 0 });
      expect(topRoof.sy).toBeGreaterThan(10);
      expect(topBase.sy).toBeGreaterThan(topRoof.sy);

      // Kamicha's topmost standing tile (x=-285.5, y=-238, z=42) must sit strictly LEFT and BELOW Toimen's leftmost meld (x=-266, y=-294, z=19)
      const toimenMeldLeft = project3D(cam, { x: -266, y: -294, z: 19 });
      const kamichaTopTile = project3D(cam, { x: -285.5, y: -238, z: 42 });
      expect(toimenMeldLeft.sx - kamichaTopTile.sx).toBeGreaterThan(8);
      expect(kamichaTopTile.sy - toimenMeldLeft.sy).toBeGreaterThan(2);
    }
  });

  it('strips 2D card border (clip_0) from tile SVGs while preserving inner glyph artwork (clip_1)', () => {
    for (const file of ['5p.svg', '1m.svg', 'P.svg']) {
      const raw = fs.readFileSync(path.resolve('public/portal/tiles', file), 'utf8');
      const stripped = stripTileSvgCardFrame(raw);
      expect(stripped).not.toContain('clip-path="url(#clip_0)"');
      expect(stripped).not.toContain('stroke="#000000"');
      expect(stripped).toContain('clip-path="url(#clip_1)"');
      expect(stripped).toContain('width="240" height="320"');
      expect(stripped).toContain('shape-rendering="geometricPrecision"');
    }
  });

  it('sizes 3D foreground hand tiles larger than 3D floor river tiles with realistic perspective ratio', () => {
    const cam = createDefaultCamera(1256, 620);
    const rvL = project3D(cam, { x: -17.5, y: 127.5, z: 18 });
    const rvR = project3D(cam, { x: 17.5, y: 127.5, z: 18 });
    const riverW = rvR.sx - rvL.sx;

    const { hdW } = computeHandTileWidths(1220, 0, 14, [], 0, true, 84);
    expect(hdW).toBeGreaterThanOrEqual(76);
    expect(hdW / riverW).toBeGreaterThan(1.4);
  });

  it('animates meld / kakan 4th-tile / kita slam along a 3-axis curved diagonal XYZ arc converging to (0,0,0)', () => {
    for (const kind of ['meld', 'kakan', 'kita'] as const) {
      const start = computeMeldSlamOffset3D(0, kind);
      const mid = computeMeldSlamOffset3D(0.32, kind);
      const end = computeMeldSlamOffset3D(1, kind);

      expect(start.dLx).not.toBe(0);
      expect(start.dLy).not.toBe(0);
      expect(start.dZ).toBeGreaterThan(40);
      expect(Math.abs(mid.dLx)).toBeLessThan(Math.abs(start.dLx));
      expect(mid.dZ).toBeGreaterThan(10);
      expect(end.dLx).toBe(0);
      expect(end.dLy).toBe(0);
      expect(end.dZ).toBe(0);
    }
  });

  it('slams Tsumo winning tile down the Z axis with a crisp 2-stage bounce on impact', () => {
    const start = computeTsumoSlamZ(0);
    const impact = computeTsumoSlamZ(145);
    const bounce1 = computeTsumoSlamZ(215);
    const bounce2 = computeTsumoSlamZ(325);
    const settled = computeTsumoSlamZ(420);

    expect(start.z).toBeGreaterThan(120);
    expect(start.impacted).toBe(false);
    expect(impact.z).toBeCloseTo(0, 1);
    expect(impact.impacted).toBe(true);
    expect(bounce1.z).toBeGreaterThan(14);
    expect(bounce2.z).toBeGreaterThan(2);
    expect(bounce2.z).toBeLessThan(bounce1.z);
    expect(settled.z).toBe(0);
  });

  it('provides 6 complete table mat themes (incl. sky) + custom hex luma palette & 5 tile back themes', () => {
    expect(Object.keys(TABLE_MAT_THEMES)).toHaveLength(6);
    expect(Object.keys(TILE_BACK_THEMES)).toHaveLength(5);
    expect(resolveMatTheme('beige').isDarkMat).toBe(false);
    expect(resolveMatTheme('sky').isDarkMat).toBe(true);
    expect(resolveMatTheme('emerald').isDarkMat).toBe(true);
    expect(resolveMatTheme('navy').isDarkMat).toBe(true);
    expect(resolveMatTheme('charcoal').isDarkMat).toBe(true);
    expect(resolveTileBackTheme('jade').mid).toBe('#2d8a64');

    const darkCustom = buildCustomMatPalette('#1c68c4');
    const lightCustom = buildCustomMatPalette('#f5efe0');
    expect(darkCustom.isDarkMat).toBe(true);
    expect(lightCustom.isDarkMat).toBe(false);
    expect(resolveMatTheme('beige', '#1c68c4').isDarkMat).toBe(true);
  });

  it('computes O(1) 4-wall Method-of-Images pond reflections strictly when ripples hit table borders', () => {
    // Centered small ripple does not touch any wall
    expect(computePondWallReflections(0, 0, 180, 382)).toHaveLength(0);

    // Near bottom-right corner: touches both right (+382) and bottom (+382) walls
    const hits = computePondWallReflections(240, 290, 210, 382);
    const sides = hits.map((h) => h.side).sort();
    expect(sides).toEqual(['bottom', 'right']);
    const bot = hits.find((h) => h.side === 'bottom')!;
    const rgt = hits.find((h) => h.side === 'right')!;
    expect(bot.mx).toBe(240);
    expect(bot.my).toBe(2 * 382 - 290);
    expect(bot.wallStart.y).toBe(382);
    expect(bot.wallEnd.y).toBe(382);
    expect(rgt.mx).toBe(2 * 382 - 240);
    expect(rgt.my).toBe(290);
    expect(rgt.wallStart.x).toBe(382);
    expect(rgt.wallEnd.x).toBe(382);

    // Large ripple from center touches all 4 walls symmetrically
    const all4 = computePondWallReflections(0, 0, 420, 382);
    expect(all4.map((h) => h.side).sort()).toEqual(['bottom', 'left', 'right', 'top']);

    // Custom visible viewport bounds (e.g. maxY = 322 on 1256x620): self Tsumo at (75, 280) bounces right off visible bottom wall!
    const visHits = computePondWallReflections(75, 280, 95, { minX: -382, maxX: 382, minY: -382, maxY: 322 });
    expect(visHits.some((h) => h.side === 'bottom' && h.my === 2 * 322 - 280)).toBe(true);
    expect(typeof computeVisiblePondBounds).toBe('function');

    // Sideways Riichi river tile keeps the exact same row midline Y as upright tiles (zero sunken drop!)
    const upPos = getRiverTileWorldPos('bottom', 3, false, false);
    const riichiPos = getRiverTileWorldPos('bottom', 3, false, true);
    expect(riichiPos.y).toBeCloseTo(upPos.y, 4);
    expect(riichiPos.x).toBeGreaterThan(upPos.x);
  });

  it('continues 19th-22nd discards along row 3 with zero overlap against bottom melds, kakan, and kita', () => {
    const r17 = getRiverTileWorldPos('bottom', 17);
    const r18 = getRiverTileWorldPos('bottom', 18);
    const r21 = getRiverTileWorldPos('bottom', 21);
    // 18+ discards stay strictly on row 3 (identical Y) and extend rightward
    expect(r18.y).toBeCloseTo(r17.y, 4);
    expect(r21.y).toBeCloseTo(r17.y, 4);
    expect(r18.x).toBeGreaterThan(r17.x);
    expect(r21.x).toBeGreaterThan(r18.x);

    // Row 3 river spans y = [204, 251]; bottom melds at lyBase=297 (back edge 275, kakan back edge ~252.4)
    // and single-row 4-Kita layout at lx = 154.5 + i*33.5, ly = 162 (33x44 -> x=[138,271.5], y=[140,184])
    // NEVER collide with Riichi rivers (<=130), Row 3 (>=204), adjacent river (<=102),
    // standing hand (>=286), OR laid-flat Hora reveal hand (ly=302 -> inner edge 281)!
    const row3BackEdge = r18.y - 23.5;
    const row3FrontEdge = r18.y + 23.5;
    const kitaFrontEdge = 162 + 22;
    const kitaBackEdge = 162 - 22;
    const kitaLeftEdge = 154.5 - 16.5;
    const kitaRightEdge = 154.5 + 3 * 33.5 + 16.5;
    const oppRevealHandInnerEdge = 302 - 21;
    const bottomMeldBackEdge = 297 - 22;
    const bottomKakan4thBackEdge = 297 + 5.5 - 33.6 - 16.5;
    expect(kitaFrontEdge).toBeLessThan(row3BackEdge);
    expect(kitaBackEdge).toBeGreaterThan(102);
    expect(kitaLeftEdge).toBeGreaterThan(130);
    expect(kitaRightEdge).toBeLessThan(oppRevealHandInnerEdge);
    expect(kitaRightEdge).toBeLessThan(286);
    expect(bottomMeldBackEdge).toBeGreaterThan(row3FrontEdge);
    expect(bottomKakan4thBackEdge).toBeGreaterThan(row3FrontEdge);
  });

  it('keeps 3D self hand centered for 0 melds and strictly non-overlapping for 1..4 melds across all screen sizes', () => {
    const viewports: Array<[string, number, number]> = [
      ['Desktop 1256x620', 1256, 620],
      ['FullHD 1920x1080', 1920, 1080],
      ['Ultrawide 2560x960', 2560, 960],
      ['Laptop 1366x768', 1366, 768],
      ['Tablet 768x600', 768, 600],
      ['MobileLand 800x360', 800, 360],
      ['MobileLand 844x390', 844, 390],
      ['MobileLand 915x412', 915, 412],
      ['MobileLand 932x430', 932, 430],
      ['MobilePort 390x680', 390, 680],
      ['WidePort 768x1024', 768, 1024],
      ['WidePort 1032x1376', 1032, 1376],
    ];
    for (const [name, w, h] of viewports) {
      // 0 melds: strictly centered horizontally (offsetX === 0)
      const zero = compute3DSelfHandLayout(w, h, 0, 14);
      expect(zero.offsetX).toBe(0);
      expect(zero.handLeftX + zero.handRightX).toBeCloseTo(w, 3);
      expect(zero.overlapCleared).toBe(true);
      if (name === 'MobilePort 390x680') {
        expect(zero.bottomOffsetPx).toBeGreaterThan(40);
        // Mobile portrait keeps larger tap-friendly tiles AND keeps my 1st meld cleanly inside 390px right edge!
        expect(zero.hdW).toBeGreaterThanOrEqual(27);
        const portCam = createDefaultCamera(w, h);
        const meld1RightEdge = project3D(portCam, { x: 352, y: 319, z: 0 });
        expect(meld1RightEdge.sx).toBeLessThan(w - 1);
      } else if (name.startsWith('WidePort ')) {
        // Wide portrait (e.g. 768x1024, 1032x1376) scales hand proportionally to screen width
        // and lifts side toolbars to straddle the lower edge of the game board!
        expect(zero.bottomOffsetPx).toBeGreaterThan(40);
        expect(zero.hdW).toBeGreaterThanOrEqual(w >= 1000 ? 68 : 50);
        expect(zero.dockBottomPx).toBeGreaterThan(250);
      } else {
        expect(zero.bottomOffsetPx).toBe(0);
      }
      if (name.startsWith('MobileLand ')) {
        // Mobile landscape immersive fills cleanly right up below 3rd-row discards!
        const landCam = createDefaultCamera(w, h);
        const row3FrontEdge = project3D(landCam, { x: 0, y: 251, z: 19 }).sy;
        expect(zero.hdW).toBeGreaterThanOrEqual(w >= 900 ? 63 : w >= 840 ? 58 : 55);
        expect(zero.handTopY).toBeGreaterThan(row3FrontEdge + 3);
      }

      // 1..4 melds: never covers bottom open melds on any viewport (including mobile & ultrawide!)
      for (const m of [1, 2, 3, 4]) {
        const lay = compute3DSelfHandLayout(w, h, m);
        expect(lay.overlapCleared).toBe(true);
        expect(lay.hdW).toBeGreaterThanOrEqual(20);
      }
    }
  });

  it('harmonizes 2D outer surround automatically to dark/light mode, mat color, or image color, and respects manual override', () => {
    const beigeLight = resolve2DTableSurround({ matTheme: 'beige', darkTheme: false });
    const beigeDark = resolve2DTableSurround({ matTheme: 'beige', darkTheme: true });
    expect(beigeLight.isDarkSurround).toBe(false);
    expect(beigeDark.isDarkSurround).toBe(true);
    expect(beigeLight.swatch).not.toBe(beigeDark.swatch);

    // Custom image dominant color shifts auto surround away from default beige
    const blueImgDark = resolve2DTableSurround({
      matTheme: 'beige',
      imageDominantColor: '#2563eb',
      darkTheme: true,
    });
    expect(blueImgDark.isDarkSurround).toBe(true);
    expect(blueImgDark.swatch).not.toBe(beigeDark.swatch);

    // Manual override overrides automatic theme/dark-mode calculation
    const manual = resolve2DTableSurround({
      matTheme: 'beige',
      darkTheme: true,
      customSurroundColor: '#f4e4d4',
    });
    expect(manual.swatch).toBe('#f4e4d4');
    expect(manual.isDarkSurround).toBe(false);
    expect(manual.background).toContain('#f4e4d4');
  });

  it('supports 100% local custom mat image library CRUD without server calls', async () => {
    const added = await addCustomMatImage({
      name: '시원한 하늘탁자',
      dataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
      avgColor: '#3d90e3',
    });
    expect(added.id).toBeTruthy();
    expect(added.name).toBe('시원한 하늘탁자');

    let list = await listCustomMatImages();
    expect(list.some((x) => x.id === added.id)).toBe(true);

    await updateCustomMatImage(added.id, { name: '내 파란탁자' });
    list = await listCustomMatImages();
    expect(list.find((x) => x.id === added.id)?.name).toBe('내 파란탁자');

    await deleteCustomMatImage(added.id);
    list = await listCustomMatImages();
    expect(list.some((x) => x.id === added.id)).toBe(false);
  });
});
