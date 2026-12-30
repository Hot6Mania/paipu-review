import { describe, expect, it } from 'vitest';
import { replayBoardSummary } from '../src/engines/boardEdit.ts';
import { adaptWhatIfPrefix } from '../src/engines/holoRules.ts';
import { convertTenhouJsonToMjai } from '../src/parsers/tenhouToMjai.ts';
import { calcShanten, getTenpaiWaits, RiichiLiveGame, tileKind } from '../src/play/riichiGame.ts';
import { formatShorthandTiles, formatTileCodeZ, parseShorthandTiles } from '../src/editor/scenarioShorthand.ts';
import {
  derivePlaythroughState,
  getAvailablePlaythroughActions,
  resolveHeroDiscardFromHand,
  rewindPlaythroughToDiscard,
  stepPlaythroughDiscard,
} from '../src/editor/scenarioPlaythrough.ts';
import { importScenarioFromEvents, synthesizeScenarioEvents } from '../src/editor/scenarioSynthesizer.ts';
import {
  buildTenhouViewerUrl,
  exportScenarioToTenhouJson,
  unwrapTenhouUrlInput,
} from '../src/editor/scenarioTenhouExport.ts';
import {
  createBlankScenario,
  createDefaultScenario,
  createSampleScenario,
  nextScenarioId,
  type ScenarioSnapshot,
} from '../src/editor/scenarioTypes.ts';
import {
  advanceOneRoundTurn,
  autoFixScenario,
  autoSyncHeroTurnKind,
  computeFuroAvailablePool,
  convertScenarioMode,
  evictUnpinnedOpponentTile,
  rewindOneRoundTurn,
  setSeatRiichiWithStick,
  validateScenario,
} from '../src/editor/scenarioValidator.ts';
import { buildFuroDirectionOptions } from '../src/ui/furoRadialLever.ts';

describe('Scenario Studio — shorthand, validator, synthesizer & Play-On round-trip', () => {
  it('parses and formats 4P & 3P shorthand tiles accurately', () => {
    const p4 = parseShorthandTiles('123m0p45s17z 5sr', '4p');
    expect(p4.invalidTokens).toEqual([]);
    expect(p4.tiles).toEqual(['1m', '2m', '3m', '5pr', '4s', '5s', 'E', 'C', '5sr']);
    expect(formatShorthandTiles(p4.tiles, true)).toBe('123m0p405s17z');

    const p3 = parseShorthandTiles('19m0p3m1z', '3p');
    expect(p3.tiles).toEqual(['1m', '9m', '5pr', 'E']);
    expect(p3.invalidTokens).toContain('3m');
  });

  it('validates all built-in sample scenarios and synthesizes legal MJAI streams matching replayBoardSummary', () => {
    for (const kind of ['riichi_push', 'meld_defend', 'sanma_kita'] as const) {
      const snap = createSampleScenario(kind);
      const val = validateScenario(snap);
      expect(val.ok, `sample ${kind} issues: ${val.issues.map((i) => i.message).join('; ')}`).toBe(true);

      const synth = synthesizeScenarioEvents(snap, { seed: 42 });
      expect(synth.events[0].type).toBe('start_kyoku');
      const pnum = snap.mode === '3p' ? 3 : 4;

      // Every seat starts with exact 13 tiles
      const tehais = synth.events[0].tehais as string[][];
      expect(tehais).toHaveLength(pnum);
      for (let s = 0; s < pnum; s++) {
        expect(tehais[s]).toHaveLength(13);
      }

      // Replay summary matches original snapshot's hero hand, drawn tile, dora, rivers, melds, kita, scores!
      const summary = replayBoardSummary(synth.events, pnum);
      expect(summary.dora).toEqual(snap.doraIndicators);
      expect(summary.scores).toEqual(snap.seats.map((s) => s.score));
      expect(summary.honba).toBe(snap.honba);
      expect(summary.kyotaku).toBe(snap.kyotaku);
      expect(summary.drawn[snap.heroSeat]).toBe(snap.turn.drawnTile);
      for (let s = 0; s < pnum; s++) {
        expect(summary.rivers[s].map((r) => r.tile)).toEqual(snap.seats[s].river.map((r) => r.tile));
        expect(summary.rivers[s].map((r) => r.tsumogiri)).toEqual(snap.seats[s].river.map((r) => r.tsumogiri));
        expect(summary.melds[s].length).toBe(snap.seats[s].melds.length);
        expect(summary.kita[s]).toBe(snap.seats[s].kitaCount);
      }

      // Compatible with engine What-If adapter
      const adapted = adaptWhatIfPrefix(synth.events, pnum, synth.stepIdx);
      expect(adapted.stepIdx).toBeGreaterThan(0);

      // Compatible with RiichiLiveGame.fromReplayPrefix with exact wall count
      const live = RiichiLiveGame.fromReplayPrefix({
        mode: snap.mode,
        matchLength: 'single',
        seatConfigs: snap.seats.map((st, idx) => ({
          seat: idx,
          name: st.name || `P${idx}`,
          isHuman: idx === snap.heroSeat,
        })),
        events: synth.events,
        humanSeat: snap.heroSeat,
      });
      expect(live.phase).toBe('own_turn');
      expect(live.currentActor).toBe(snap.heroSeat);
      expect(live.remainingWall).toBe(val.remainingWall);
    }
  });

  it('constructs non-furiten legal tenpai hands for Riichi opponents across 30 randomized runs', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const snap = createSampleScenario('riichi_push');
      const synth = synthesizeScenarioEvents(snap, { seed, opponentHandMode: 'smart' });
      const riichiSeat = 3; // seat 3 is in riichi in riichi_push
      const oppHand = synth.synthesizedHands[riichiSeat];
      expect(oppHand).toHaveLength(13);

      const counts = new Uint8Array(34);
      for (const t of oppHand) counts[tileKind(t)]++;
      const shanten = calcShanten(counts, 0);
      expect(shanten).toBe(0);

      const waits = getTenpaiWaits(counts, 0, '4p');
      expect(waits.length).toBeGreaterThan(0);
      const ownRiverKinds = new Set(snap.seats[riichiSeat].river.map((r) => tileKind(r.tile)));
      for (const w of waits) {
        expect(ownRiverKinds.has(w)).toBe(false);
      }
    }
  });

  it('detects river imbalance, auto-fixes it cleanly, and supports +1/-1 round turn stepping', () => {
    const snap = createDefaultScenario('4p');
    // Set hero to South (seat 1) while oya is East (seat 0) with 0 discards -> East needs 1 discard!
    snap.heroSeat = 1;
    snap.seats[1].hand = [...snap.seats[0].hand];
    snap.seats[0].hand = [];
    const v1 = validateScenario(snap);
    expect(v1.ok).toBe(false);
    expect(v1.issues.some((i) => i.code === 'river_turn_mismatch')).toBe(true);

    const fixed = autoFixScenario(snap);
    expect(fixed.changed).toBe(true);
    expect(validateScenario(snap).ok).toBe(true);

    const wallBefore = validateScenario(snap).remainingWall;
    expect(advanceOneRoundTurn(snap)).toBe(true);
    expect(validateScenario(snap).ok).toBe(true);
    expect(validateScenario(snap).remainingWall).toBe(wallBefore - 4);

    expect(rewindOneRoundTurn(snap)).toBe(true);
    expect(validateScenario(snap).ok).toBe(true);
    expect(validateScenario(snap).remainingWall).toBe(wallBefore);
  });

  it('supports opp_discard call/ron decision snapshots cleanly', () => {
    const snap = createSampleScenario('riichi_push');
    // Switch to opp_discard on seat 3's last discard
    snap.turn = { kind: 'opp_discard', drawnTile: null, triggerSeat: 3 };
    const val = validateScenario(snap);
    expect(val.ok).toBe(true);
    const synth = synthesizeScenarioEvents(snap, { seed: 7 });
    const lastEv = synth.events[synth.events.length - 1];
    expect(lastEv.type).toBe('dahai');
    expect(lastEv.actor).toBe(3);
  });

  it('auto-evicts conflicting tiles from unpinned imported opponent hands on free edit', () => {
    const snap = createSampleScenario('riichi_push');
    const synth = synthesizeScenarioEvents(snap, { seed: 11 });
    const imported = importScenarioFromEvents(synth.events, {
      mode: '4p',
      stepIdx: synth.stepIdx,
      heroSeat: snap.heroSeat,
      seatNames: ['나', '하가', '대면', '상가'],
    });
    expect(validateScenario(imported).ok).toBe(true);

    // Grab a tile currently inside unpinned seat 1's imported hand and add 4 copies into public rivers if needed
    const oppTile = imported.seats[1].hand[0];
    expect(oppTile).toBeTruthy();
    expect(imported.seats[1].handPinned).toBe(false);

    // Count existing copies across whole board
    imported.seats[2].river.push(
      { id: nextScenarioId('rv'), tile: oppTile, tsumogiri: false, riichi: false },
      { id: nextScenarioId('rv'), tile: oppTile, tsumogiri: false, riichi: false },
      { id: nextScenarioId('rv'), tile: oppTile, tsumogiri: false, riichi: false },
      { id: nextScenarioId('rv'), tile: oppTile, tsumogiri: false, riichi: false },
    );
    const evicted = evictUnpinnedOpponentTile(imported, oppTile);
    expect(evicted).toBe(true);
  });

  it('round-trips importScenarioFromEvents -> free edit -> synthesizeScenarioEvents accurately', () => {
    const base: ScenarioSnapshot = createSampleScenario('meld_defend');
    const synth1 = synthesizeScenarioEvents(base, { seed: 99 });
    const imported = importScenarioFromEvents(synth1.events, {
      mode: '4p',
      roundType: 3,
      stepIdx: synth1.stepIdx,
      heroSeat: base.heroSeat,
      seatNames: ['나', '하가', '대면', '상가'],
    });

    expect(imported.bakaze).toBe(base.bakaze);
    expect(imported.kyoku).toBe(base.kyoku);
    expect(imported.honba).toBe(base.honba);
    expect(imported.kyotaku).toBe(base.kyotaku);
    expect(imported.seats[1].melds.length).toBe(1);
    expect(imported.seats[2].riichi).toBe(true);
    expect(validateScenario(imported).ok).toBe(true);

    // Now advance +1 full turn freely and re-synthesize!
    expect(advanceOneRoundTurn(imported)).toBe(true);
    expect(validateScenario(imported).ok).toBe(true);
    const synth2 = synthesizeScenarioEvents(imported, { seed: 100 });
    expect(synth2.events[0].type).toBe('start_kyoku');
    expect(synth2.remainingWall).toBe(synth1.remainingWall - 4);
  });

  it('builds 4-direction radial furo lever options accurately for chi, pon, daiminkan, ankan, and kakan', () => {
    const snap = createDefaultScenario('4p');
    const val = validateScenario(snap);

    // Pon: 3 directions (left=kamicha, up=toimen, right=shimocha)
    const ponOpts = buildFuroDirectionOptions({
      action: 'pon',
      baseTile: 'P',
      mode: '4p',
      akaEnabled: true,
      useRed: false,
      ownerSeat: 0,
      existingMelds: [],
      remainingByTile: val.remainingByTile,
    });
    expect(ponOpts.left?.fromSeat).toBe(3);
    expect(ponOpts.left?.sidePos).toBe('left');
    expect(ponOpts.up?.fromSeat).toBe(2);
    expect(ponOpts.up?.sidePos).toBe('mid');
    expect(ponOpts.right?.fromSeat).toBe(1);
    expect(ponOpts.right?.sidePos).toBe('right');
    expect(ponOpts.down).toBeNull();

    // Chi on 5p: left=34[5], up=4[5]6, right=[5]67, all from kamicha (seat 3) with sidePos='left'
    const chiOpts = buildFuroDirectionOptions({
      action: 'chi',
      baseTile: '5p',
      mode: '4p',
      akaEnabled: true,
      useRed: true,
      ownerSeat: 0,
      existingMelds: [],
      remainingByTile: val.remainingByTile,
    });
    expect(chiOpts.left?.fromSeat).toBe(3);
    expect(chiOpts.left?.sidePos).toBe('left');
    expect(chiOpts.left?.tiles).toContain('5pr');
    expect(chiOpts.up?.fromSeat).toBe(3);
    expect(chiOpts.right?.fromSeat).toBe(3);

    // Kan when an existing Pon of P exists -> upgrades via Kakan on 'up'
    const kakanOpts = buildFuroDirectionOptions({
      action: 'kan',
      baseTile: 'P',
      mode: '4p',
      akaEnabled: true,
      useRed: false,
      ownerSeat: 0,
      existingMelds: [
        { id: 'm1', type: 'pon', tiles: ['P', 'P', 'P'], called: 'P', consumed: ['P', 'P'], fromSeat: 2 },
      ],
      remainingByTile: { ...val.remainingByTile, P: 1 },
    });
    expect(kakanOpts.up?.meldType).toBe('kakan');
    expect(kakanOpts.up?.upgradePonId).toBe('m1');
    expect(kakanOpts.up?.disabled).toBe(false);
    expect(kakanOpts.down?.disabled).toBe(true);
  });

  it('exports 4P & 3P scenarios to standard Tenhou JSON that round-trips cleanly through convertTenhouJsonToMjai and tenhou.net/6/ URLs', () => {
    for (const kind of ['riichi_push', 'meld_defend', 'sanma_kita'] as const) {
      const snap = createSampleScenario(kind);
      const synth = synthesizeScenarioEvents(snap, { seed: 77 });
      const doc = exportScenarioToTenhouJson(snap, synth);
      const pnum = snap.mode === '3p' ? 3 : 4;

      expect(doc.log).toHaveLength(1);
      expect(doc.log[0]).toHaveLength(17);
      expect(doc.rule.disp.startsWith(pnum === 3 ? '三' : '四')).toBe(true);

      const url = buildTenhouViewerUrl(doc, snap.heroSeat);
      expect(url.startsWith('https://tenhou.net/6/#json=')).toBe(true);
      expect(url.endsWith('&ts=0')).toBe(true);
      const unwrapped = unwrapTenhouUrlInput(url);
      expect(JSON.parse(unwrapped)).toEqual(doc);

      const converted = convertTenhouJsonToMjai(doc as unknown as Record<string, unknown>);
      expect(converted.pnum).toBe(pnum);
      const skIdx = converted.events.findIndex((e) => e.type === 'start_kyoku');
      expect(skIdx).toBeGreaterThanOrEqual(0);
      const startKyoku = converted.events[skIdx];
      expect(startKyoku?.bakaze).toBe(snap.bakaze);
      expect(startKyoku?.kyoku).toBe(snap.kyoku);
      expect(startKyoku?.honba).toBe(snap.honba);

      const roundEvents = converted.events.slice(skIdx);
      const summary = replayBoardSummary(roundEvents, pnum);
      expect(summary.kyotaku).toBe(snap.kyotaku);
      expect(summary.dora).toEqual(snap.doraIndicators);
      expect(summary.scores).toEqual(snap.seats.map((st) => st.score));
      for (let s = 0; s < pnum; s++) {
        expect(summary.rivers[s].map((r) => r.tile)).toEqual(snap.seats[s].river.map((r) => r.tile));
        expect(summary.melds[s].length).toBe(snap.seats[s].melds.length);
        expect(summary.kita[s]).toBe(snap.seats[s].kitaCount);
      }
    }
  });

  it('randomly shuffles all non-public tiles (unpinned opponent hands + wall) across runs while preserving public info', () => {
    const snap = createSampleScenario('riichi_push');
    expect(snap.opponentHandMode).toBe('random');
    const synA = synthesizeScenarioEvents(snap, { seed: 101 });
    const synB = synthesizeScenarioEvents(snap, { seed: 202 });
    // Hero hand & public state identical, hidden opponent hands differ across random shuffles
    expect(synA.synthesizedHands[snap.heroSeat]).toEqual(synB.synthesizedHands[snap.heroSeat]);
    const oppSigA = [1, 2, 3].map((s) => synA.synthesizedHands[s].join(',')).join('|');
    const oppSigB = [1, 2, 3].map((s) => synB.synthesizedHands[s].join(',')).join('|');
    expect(oppSigA).not.toBe(oppSigB);

    // RiichiLiveGame.fromReplayPrefix with shuffleHiddenOpponents also re-shuffles all hidden tiles cleanly
    const g1 = RiichiLiveGame.fromReplayPrefix({
      mode: '4p',
      matchLength: 'single',
      seatConfigs: snap.seats.map((_, idx) => ({ seat: idx, name: `P${idx}`, isHuman: idx === snap.heroSeat })),
      events: synA.events,
      humanSeat: snap.heroSeat,
      shuffleHiddenOpponents: true,
    });
    expect(g1.hands[snap.heroSeat]).toHaveLength(14);
    expect(g1.hands[1]).toHaveLength(13);
    expect(g1.hands[2]).toHaveLength(13);
    expect(g1.hands[3]).toHaveLength(13);
    expect(g1.remainingWall).toBe(synA.remainingWall);
  });

  it('steps through Miai-style Playthrough mode from Oya, detects legal calls, and rewinds to any discard cleanly', () => {
    const snap = createDefaultScenario('4p');
    let pt = derivePlaythroughState(snap);
    expect(pt.activeSeat).toBe(0); // Oya East first

    // Seat 0 discards 1m -> active seat advances to 1, seat 1 can chi/pon/kan
    pt = stepPlaythroughDiscard(snap, pt, '1m');
    expect(pt.activeSeat).toBe(1);
    expect(pt.lastDiscard?.tile).toBe('1m');
    const acts1 = getAvailablePlaythroughActions(snap, pt, validateScenario(snap));
    expect(acts1.chiSeat?.seat).toBe(1);
    expect(acts1.chiSeat?.enabled).toBe(true);
    expect(acts1.ponSeats.find((p) => p.seat === 2)?.enabled).toBe(true);

    // Seat 1 discards 9p, Seat 2 discards E -> activeSeat = 3
    pt = stepPlaythroughDiscard(snap, pt, '9p');
    const secondDiscardId = pt.lastDiscard!.tileId;
    pt = stepPlaythroughDiscard(snap, pt, 'E');
    expect(pt.activeSeat).toBe(3);
    expect(pt.discardOrder).toHaveLength(3);

    // Double-click rewind to Seat 1's 9p removes 9p and E, returning activeSeat to 1!
    expect(rewindPlaythroughToDiscard(snap, pt, 1, secondDiscardId)).toBe(true);
    const rewound = derivePlaythroughState(snap);
    expect(rewound.activeSeat).toBe(1);
    expect(rewound.discardOrder).toHaveLength(1);
    expect(snap.seats[0].river).toHaveLength(1);
    expect(snap.seats[1].river).toHaveLength(0);
    expect(snap.seats[2].river).toHaveLength(0);
  });

  it('non-destructively converts 4P <-> 3P snapshots with automatic tile, score, and turn parity adjustment', () => {
    const src4p = createSampleScenario('riichi_push');
    const conv3p = convertScenarioMode(src4p, '3p');
    expect(conv3p.mode).toBe('3p');
    expect(conv3p.seats).toHaveLength(3);
    expect(validateScenario(conv3p).ok).toBe(true);
    // Score total matches 3P 105,000 including kyotaku
    const sum3p = conv3p.seats.reduce((a, b) => a + b.score, 0) + conv3p.kyotaku * 1000;
    expect(sum3p).toBe(105000);
    // No 2m-8m tiles left anywhere in 3P
    const hero3p = conv3p.seats[conv3p.heroSeat];
    expect(hero3p.hand.some((t) => /^[2-8]m$|^5mr$/.test(t))).toBe(false);

    // Converting back 3P -> 4P yields a valid 4P snapshot with 100,000 total
    const conv4p = convertScenarioMode(conv3p, '4p', src4p);
    expect(conv4p.mode).toBe('4p');
    expect(conv4p.seats).toHaveLength(4);
    expect(validateScenario(conv4p).ok).toBe(true);
    const sum4p = conv4p.seats.reduce((a, b) => a + b.score, 0) + conv4p.kyotaku * 1000;
    expect(sum4p).toBe(100000);
  });

  it('supports North Turn-1 Pon on East discard (auto-syncs to self_after_call) and 1z..7z honor notation', () => {
    // 1z..7z formatting & parsing (1234567z + ESWNPFC + 동남서북백발중)
    expect(formatTileCodeZ('F')).toBe('6z');
    expect(formatTileCodeZ('E')).toBe('1z');
    expect(formatTileCodeZ('C')).toBe('7z');
    expect(formatTileCodeZ('5pr')).toBe('0p');
    expect(parseShorthandTiles('1234567z', '4p').tiles).toEqual(['E', 'S', 'W', 'N', 'P', 'F', 'C']);
    expect(parseShorthandTiles('동남서북백발중', '4p').tiles).toEqual(['E', 'S', 'W', 'N', 'P', 'F', 'C']);

    // North (seat 3) holds two 6z (F) in 13-tile hand; East (seat 0) discards 6z on Turn 1!
    const snap = createDefaultScenario('4p');
    snap.oya = 0;
    snap.heroSeat = 3;
    snap.seats[0].hand = [];
    snap.seats[3].hand = ['1m', '2m', '3m', '4p', '5p', '6p', '7s', '8s', '9s', '2p', '3p', 'F', 'F'];
    snap.turn = { kind: 'self_tsumo', drawnTile: null };

    const rvId = nextScenarioId('rv');
    snap.seats[0].river.push({ id: rvId, tile: 'F', tsumogiri: false, riichi: false });

    // Even when 3 of 4 F tiles are already on board (2 in North hand + 1 in East river),
    // computeFuroAvailablePool recognizes North's hand + East's river so Pon is ENABLED!
    const vPre = validateScenario(snap);
    const pool = computeFuroAvailablePool(snap, 3, vPre.remainingByTile, { fromSeat: 0, calledTile: 'F' });
    expect(pool['F']).toBe(4);
    const ponOpts = buildFuroDirectionOptions({
      action: 'pon',
      baseTile: 'F',
      mode: '4p',
      akaEnabled: true,
      useRed: false,
      ownerSeat: 3,
      existingMelds: [],
      remainingByTile: computeFuroAvailablePool(snap, 3, vPre.remainingByTile),
      remainingByFromSeat: { 0: pool },
    });
    expect(ponOpts.right?.disabled).toBe(false); // East (0) is Shimocha of North (3)

    // Apply Pon: remove 2 F from North's hand -> 11 tiles, link East's discard, auto-sync turn kind!
    snap.seats[3].hand = snap.seats[3].hand.filter((t) => t !== 'F');
    const mlId = nextScenarioId('ml');
    snap.seats[0].river[0].calledByMeldId = mlId;
    snap.seats[0].river[0].calledBySeat = 3;
    snap.seats[3].melds.push({
      id: mlId,
      type: 'pon',
      tiles: ['F', 'F', 'F'],
      called: 'F',
      consumed: ['F', 'F'],
      fromSeat: 0,
      riverTileId: rvId,
    });

    expect(autoSyncHeroTurnKind(snap)).toBe(true);
    expect(snap.turn.kind).toBe('self_after_call');
    const vPost = validateScenario(snap);
    expect(vPost.ok).toBe(true);

    // Synthesize legal MJAI events and verify North's post-Pon discard turn!
    const synth = synthesizeScenarioEvents(snap, { seed: 42 });
    const lastEv = synth.events[synth.events.length - 1];
    expect(lastEv.type).toBe('pon');
    expect(lastEv.actor).toBe(3);
  });

  it('auto-deposits/refunds 1,000-pt Riichi stick and enables immediate opp_discard AI analysis on opponent turns', () => {
    const snap = createDefaultScenario('4p');
    // Hero is East (0) with 13 tiles + drawn 1m
    snap.seats[0].hand = ['2m', '3m', '4m', '4p', '5p', '6p', '7s', '8s', '9s', '2p', '3p', '5s', '5s'];
    snap.turn = { kind: 'self_tsumo', drawnTile: '1m' };

    // Hero declares Riichi discarding 1m -> -1,000 score, +1 kyotaku, hand stays 13 tiles (drawnTile consumed)!
    let pt = derivePlaythroughState(snap);
    pt = stepPlaythroughDiscard(snap, pt, '1m', { tsumogiri: true, riichi: true, fromHeroHandIdx: -1 });
    expect(snap.seats[0].riichi).toBe(true);
    expect(snap.seats[0].score).toBe(24000);
    expect(snap.kyotaku).toBe(1);
    expect(snap.turn.drawnTile).toBeNull();
    expect(snap.seats[0].hand).toHaveLength(13);

    // Opponent (South = seat 1) declares Riichi discarding 4p -> -1,000 score, +1 kyotaku (=2),
    // AND turn automatically becomes opp_discard(triggerSeat=1) so AI can analyze call/ron/minogashi immediately!
    pt = stepPlaythroughDiscard(snap, pt, '4p', { riichi: true });
    expect(snap.seats[1].riichi).toBe(true);
    expect(snap.seats[1].score).toBe(24000);
    expect(snap.kyotaku).toBe(2);
    expect(snap.turn.kind).toBe('opp_discard');
    expect(snap.turn.triggerSeat).toBe(1);
    expect(validateScenario(snap).ok).toBe(true);

    // Canceling seat 1's Riichi refunds +1,000 and decrements kyotaku cleanly!
    expect(setSeatRiichiWithStick(snap, 1, false)).toBe(true);
    expect(snap.seats[1].score).toBe(25000);
    expect(snap.kyotaku).toBe(1);
  });

  it('allows discarding a tile held in hero hand even when all 4 copies are visible on screen (wall rem === 0)', () => {
    const snap = createDefaultScenario('4p');
    snap.heroSeat = 3;
    snap.oya = 0;
    snap.doraIndicators = ['P']; // 1st P (5z)
    snap.seats[1].river = [{ id: 'r1', tile: 'P', tsumogiri: false, riichi: false }]; // 2nd P
    snap.seats[2].river = [{ id: 'r2', tile: 'P', tsumogiri: false, riichi: false }]; // 3rd P
    snap.seats[3].melds = [
      { id: 'm1', type: 'pon', tiles: ['E', 'E', 'E'], called: 'E', consumed: ['E', 'E'], fromSeat: 0 },
      { id: 'm2', type: 'pon', tiles: ['S', 'S', 'S'], called: 'S', consumed: ['S', 'S'], fromSeat: 0 },
      { id: 'm3', type: 'pon', tiles: ['W', 'W', 'W'], called: 'W', consumed: ['W', 'W'], fromSeat: 0 },
      { id: 'm4', type: 'pon', tiles: ['N', 'N', 'N'], called: 'N', consumed: ['N', 'N'], fromSeat: 0 },
    ];
    snap.seats[3].hand = ['P']; // 4th P in hero hand!
    snap.turn = { kind: 'self_tsumo', drawnTile: 'F' };

    const v = validateScenario(snap);
    expect(v.remainingByTile['P']).toBe(0);
    // Effective discard pool includes hero's hand, so P (5z) is enabled (1) and discardable!
    const eff = computeFuroAvailablePool(snap, snap.heroSeat, v.remainingByTile);
    expect(eff['P']).toBe(1);

    // Kakan case: hero has Pon of 5z (3 copies) + draws 4th 5z (wall rem === 0) -> Kakan MUST be enabled!
    const kSnap = createDefaultScenario('4p');
    kSnap.seats[0].melds = [
      { id: 'm1', type: 'pon', tiles: ['P', 'P', 'P'], called: 'P', consumed: ['P', 'P'], fromSeat: 1 },
    ];
    kSnap.seats[0].hand = ['1m', '2m', '3m', '4p', '5p', '6p', '7s', '8s', '9s', '2p'];
    kSnap.turn = { kind: 'self_tsumo', drawnTile: 'P' };
    const kv = validateScenario(kSnap);
    expect(kv.remainingByTile['P']).toBe(0);
    const kPool = computeFuroAvailablePool(kSnap, 0, kv.remainingByTile);
    expect(kPool['P']).toBe(1);
    const kOpts = buildFuroDirectionOptions({
      action: 'kan',
      baseTile: 'P',
      mode: '4p',
      akaEnabled: true,
      useRed: false,
      ownerSeat: 0,
      existingMelds: kSnap.seats[0].melds,
      remainingByTile: kPool,
    });
    expect(kOpts.up?.meldType).toBe('kakan');
    expect(kOpts.up?.disabled).toBe(false);
  });

  it('starts blank with createBlankScenario and accurately distinguishes tsumogiri vs tedashi on duplicate hand+drawnTile', () => {
    const blank4 = createBlankScenario('4p');
    expect(blank4.seats.every((st) => st.hand.length === 0 && st.river.length === 0 && st.melds.length === 0)).toBe(true);
    expect(blank4.turn.drawnTile).toBeNull();
    expect(blank4.doraIndicators).toEqual([]);

    const blank3 = createBlankScenario('3p');
    expect(blank3.seats).toHaveLength(3);
    expect(blank3.seats.every((st) => st.hand.length === 0 && st.river.length === 0)).toBe(true);
    expect(blank3.doraIndicators).toEqual([]);

    // Same tile '5p' in BOTH inner hand (idx 0) AND drawnTile (-1)
    const s1 = createDefaultScenario('4p');
    s1.seats[0].hand = ['5p', '1m', '2m', '3m', '4m', '5m', '6m', '7s', '8s', '9s', '2p', '3p', '4p'];
    s1.turn = { kind: 'self_tsumo', drawnTile: '5p' };
    // Drawn slot -> tsumogiri = true
    expect(resolveHeroDiscardFromHand(s1, '5p', { fromHeroHandIdx: -1 })).toBe(true);
    expect(s1.turn.drawnTile).toBeNull();
    expect(s1.seats[0].hand.filter((t) => t === '5p')).toHaveLength(1);

    // Inner hand slot -> tsumogiri = false (tedashi!), even though drawnTile is ALSO '5p'
    const s2 = createDefaultScenario('4p');
    s2.seats[0].hand = ['5p', '1m', '2m', '3m', '4m', '5m', '6m', '7s', '8s', '9s', '2p', '3p', '4p'];
    s2.turn = { kind: 'self_tsumo', drawnTile: '5p' };
    expect(resolveHeroDiscardFromHand(s2, '5p', { fromHeroHandIdx: 0 })).toBe(false);
    expect(s2.turn.drawnTile).toBeNull();
    expect(s2.seats[0].hand.filter((t) => t === '5p')).toHaveLength(1);

    // Keypad discard of tile ONLY in drawnTile -> auto tsumogiri = true even when toggle is tedashi
    const s3 = createDefaultScenario('4p');
    s3.seats[0].hand = ['1m', '2m', '3m', '4m', '5m', '6m', '7s', '8s', '9s', '2p', '3p', '4p', '5p'];
    s3.turn = { kind: 'self_tsumo', drawnTile: '9p' };
    expect(resolveHeroDiscardFromHand(s3, '9p', { wantTsumogiri: false })).toBe(true);
    expect(s3.turn.drawnTile).toBeNull();

    // Keypad discard of tile ONLY in inner hand -> auto tsumogiri = false even when toggle is tsumogiri
    const s4 = createDefaultScenario('4p');
    s4.seats[0].hand = ['1m', '2m', '3m', '4m', '5m', '6m', '7s', '8s', '9s', '2p', '3p', '4p', '5p'];
    s4.turn = { kind: 'self_tsumo', drawnTile: '9p' };
    expect(resolveHeroDiscardFromHand(s4, '1m', { wantTsumogiri: true })).toBe(false);
    expect(s4.seats[0].hand).toContain('9p');
    expect(s4.seats[0].hand).not.toContain('1m');
  });

  it('preserves exact real haipai & per-turn tsumo progression (手順) when sourceEvents is provided and hand/dora is edited', () => {
    const realEvents = [
      {
        type: 'start_kyoku',
        bakaze: 'E',
        dora_marker: '1p',
        kyoku: 1,
        honba: 0,
        kyotaku: 0,
        oya: 0,
        scores: [25000, 25000, 25000, 25000],
        tehais: [
          ['2m', '3m', '4m', '5m', '6m', '7m', '3p', '4p', '5p', '6s', '7s', 'E', 'S'],
          ['1m', '1m', '9m', '9m', '1p', '2p', '8p', '9p', '1s', '2s', '8s', '9s', 'W'],
          ['1m', '2m', '8m', '9m', '2p', '3p', '7p', '8p', '2s', '3s', '7s', '8s', 'N'],
          ['3m', '4m', '6m', '7m', '4p', '6p', '7p', '8p', '3s', '4s', '5s', '9s', 'P'],
        ],
      },
      { type: 'tsumo', actor: 0, pai: '8s' },
      { type: 'dahai', actor: 0, pai: 'E', tsumogiri: false },
      { type: 'tsumo', actor: 1, pai: 'F' },
      { type: 'dahai', actor: 1, pai: 'W', tsumogiri: false },
      { type: 'tsumo', actor: 2, pai: 'C' },
      { type: 'dahai', actor: 2, pai: 'N', tsumogiri: false },
      { type: 'tsumo', actor: 3, pai: '1s' },
      { type: 'dahai', actor: 3, pai: 'P', tsumogiri: false },
      { type: 'tsumo', actor: 0, pai: '9s' },
      { type: 'dahai', actor: 0, pai: 'S', tsumogiri: false },
      { type: 'tsumo', actor: 1, pai: '2m' },
      { type: 'dahai', actor: 1, pai: 'F', tsumogiri: false },
      { type: 'tsumo', actor: 2, pai: '6p' },
      { type: 'dahai', actor: 2, pai: 'C', tsumogiri: false },
      { type: 'tsumo', actor: 3, pai: '5pr' },
      { type: 'dahai', actor: 3, pai: '1s', tsumogiri: false },
      { type: 'tsumo', actor: 0, pai: '5mr' },
    ];

    const imported = importScenarioFromEvents(realEvents, {
      mode: '4p',
      roundType: 3,
      heroSeat: 0,
    });
    // User edits hero's drawn tile from 5mr -> 5sr and dora from 1p -> 2p
    imported.turn.drawnTile = '5sr';
    imported.doraIndicators = ['2p'];

    const synth = synthesizeScenarioEvents(imported, {
      seed: 42,
      sourceEvents: realEvents,
    });

    // Real haipai & real earlier hero tsumos (8s on turn 1, 9s on turn 2) MUST be preserved intact!
    const startEv = synth.events[0];
    expect(startEv.dora_marker).toBe('2p');
    expect(startEv.tehais?.[0]).toEqual(
      ['2m', '3m', '4m', '5m', '6m', '7m', '3p', '4p', '5p', '6s', '7s', 'E', 'S'],
    );
    const heroTsumos = synth.events.filter((e) => e.type === 'tsumo' && e.actor === 0).map((e) => e.pai);
    expect(heroTsumos).toEqual(['8s', '9s', '5sr']);
  });
});
