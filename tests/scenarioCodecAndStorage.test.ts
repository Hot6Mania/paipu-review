import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { synthesizeScenarioEvents } from '../src/editor/scenarioSynthesizer.ts';
import { createDefaultScenario, createSampleScenario, type ScenarioSnapshot } from '../src/editor/scenarioTypes.ts';
import {
  decodeScenarioBinary,
  decodeScenarioPsc1String,
  encodeScenarioBinary,
  encodeScenarioPsc1String,
  isPsc1String,
  measureScenarioCompression,
  scenarioContentHash,
  type ScenarioSavedAiState,
} from '../src/storage/scenarioCodec.ts';
import {
  clearScenarioDraft,
  clearScenarioHistory,
  exportCompactScenarios,
  listSavedScenarios,
  listScenarioHistory,
  loadScenarioDraft,
  mergeExternalScenarios,
  recordScenarioHistory,
  saveScenarioDraft,
  saveScenarioPreset,
} from '../src/storage/savedScenarios.ts';
import { parseSyncManifest } from '../src/storage/syncValidation.ts';
import { BACKUP_SCHEMA, importLocalBackupText } from '../src/storage/localBackup.ts';

vi.mock('../src/storage/reviewLibrary.ts', () => ({
  loadAllLibraryRecords: vi.fn(async () => []),
  putRawLibraryRecord: vi.fn(),
  deleteRawLibraryRecord: vi.fn(),
}));

const makeMemoryStorage = () => {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
    _map: map,
  };
};

function makeRichAiState(snap: ScenarioSnapshot): ScenarioSavedAiState {
  const synth = synthesizeScenarioEvents(snap, { seed: 42 });
  return {
    evaluatedAt: 1_767_140_000_000,
    focusModelIdx: 0,
    synth,
    evals: [
      {
        modelKey: 'miai-4p-v1:B',
        modelId: 'miai-4p-v1',
        modelVersion: 'miai-b',
        engine: 'miai',
        label: 'Miai B',
        shortLabel: 'Miai B',
        bot: 'B',
        ok: true,
        elapsed_ms: 84,
        best: '5mr',
        candidates: [
          {
            action: '5mr',
            ev: 0,
            prob: 0.7241,
            loss: 0,
            pt_loss: 0,
            deal_in: 0.0312,
            danger_points: 4200,
            outcome18: [0.12, 0.05, 0, 0, 0.03, 0, 0, 0, 0, 0.45, 0.2, 0, 0, 0, 0, 0.15, 0, 0],
          },
          {
            action: 'riichi:6s',
            ev: 0,
            prob: 0.2159,
            loss: 0.04123,
            pt_loss: 1.85,
            deal_in: 0.1145,
            danger_points: 7800,
            outcome18: [0.08, 0.04, 0, 0.01, 0, 0, 0, 0, 0, 0.5, 0.17, 0, 0, 0, 0, 0.2, 0, 0],
          },
          {
            action: 'chi:4p5pr',
            ev: 0,
            prob: 0.06,
            loss: 0.125,
            pt_loss: 5.4,
          },
        ],
        tenpai: [0.8512, 0.1204, 0.0311],
        hand_deal_in: { '5mr': 0.0312, '6s': 0.1145, P: 0.005 },
        hand_danger_points: { '5mr': 4200, '6s': 7800 },
        miai_defense: {
          '5mr': [
            [100, 200, 300, 400, 100, 0],
            [0, 50, 120, 0, 0, 0],
            [20, 0, 0, 0, 0, 0],
          ],
          '6s': [
            [200, 500, 1100, 1800, 700, 200],
            [10, 20, 30, 40, 0, 0],
            [0, 0, 0, 0, 0, 0],
          ],
        },
        value_pt: 12.3456,
        temperature: 1.25,
      },
      {
        modelKey: 'prism-v760',
        modelId: 'prism-v760',
        modelVersion: 'epsilon-prism-v760',
        engine: 'prism',
        label: 'Epsilon Prism',
        shortLabel: 'Prism',
        ok: true,
        elapsed_ms: 41,
        best: '5mr',
        candidates: [
          { action: '5mr', prob: 0.61, ev: 0.14521, loss: 0 },
          { action: '6s', prob: 0.39, ev: 0.11204, loss: 0.03317 },
        ],
      },
      {
        modelKey: 'pxr-7m-v1.2',
        modelId: 'pxr-7m-v1.2',
        modelVersion: 'pxr-7m-v1.2',
        engine: 'pxr',
        label: 'PxR 7M',
        shortLabel: 'PxR',
        ok: true,
        elapsed_ms: 29,
        best: '5mr',
        candidates: [
          { action: '5mr', ev: 0, prob: 0.68, loss: 0, logit_gap: 0 },
          { action: '6s', ev: 0, prob: 0.32, loss: 0.7531, logit_gap: 0.7531 },
        ],
      },
    ],
  };
}

describe('PSC1 extreme binary scenario codec', () => {
  it('losslessly round-trips 4P/3P scenarios with melds, river links, unknown tiles, and rich multi-model AI + PME4 synth', () => {
    for (const kind of ['riichi_push', 'meld_defend', 'sanma_kita'] as const) {
      const snap = createSampleScenario(kind);
      snap.sourceLabel = `테스트 국면 ${kind}`;
      snap.seats[0].name = '테스터';
      if (snap.seats[1].river.length > 0) {
        snap.seats[1].river[0].unknown = true;
      }

      const aiState = makeRichAiState(snap);
      const bin = encodeScenarioBinary({ snapshot: snap, aiState });
      const decoded = decodeScenarioBinary(bin);

      // Board fields match exactly
      expect(decoded.snapshot.mode).toBe(snap.mode);
      expect(decoded.snapshot.roundType).toBe(snap.roundType);
      expect(decoded.snapshot.bakaze).toBe(snap.bakaze);
      expect(decoded.snapshot.kyoku).toBe(snap.kyoku);
      expect(decoded.snapshot.honba).toBe(snap.honba);
      expect(decoded.snapshot.kyotaku).toBe(snap.kyotaku);
      expect(decoded.snapshot.oya).toBe(snap.oya);
      expect(decoded.snapshot.heroSeat).toBe(snap.heroSeat);
      expect(decoded.snapshot.doraIndicators).toEqual(snap.doraIndicators);
      expect(decoded.snapshot.turn).toEqual(snap.turn);
      expect(decoded.snapshot.sourceLabel).toBe(snap.sourceLabel);

      for (let s = 0; s < snap.seats.length; s++) {
        const orig = snap.seats[s];
        const got = decoded.snapshot.seats[s];
        expect(got.name).toBe(orig.name);
        expect(got.score).toBe(orig.score);
        expect(got.hand).toEqual(orig.hand);
        expect(got.riichi).toBe(orig.riichi);
        expect(got.kitaCount).toBe(orig.kitaCount);
        expect(got.river.map((r) => [r.tile, r.tsumogiri, r.riichi, Boolean(r.unknown)])).toEqual(
          orig.river.map((r) => [r.tile, r.tsumogiri, r.riichi, Boolean(r.unknown)]),
        );
        expect(got.melds.map((m) => [m.type, m.tiles, m.called, m.consumed, m.fromSeat])).toEqual(
          orig.melds.map((m) => [m.type, m.tiles, m.called, m.consumed, m.fromSeat]),
        );
        // Verify river <-> meld link integrity after ID re-indexing
        for (const ml of got.melds) {
          if (ml.riverTileId && ml.fromSeat != null) {
            const linkedRv = decoded.snapshot.seats[ml.fromSeat].river.find((r) => r.id === ml.riverTileId);
            expect(linkedRv).toBeTruthy();
            expect(linkedRv?.calledByMeldId).toBe(ml.id);
            expect(linkedRv?.calledBySeat).toBe(s);
          }
        }
      }

      // AI evaluation fields match within quantization precision
      expect(decoded.aiState).toBeTruthy();
      expect(decoded.aiState!.evals).toHaveLength(3);
      const miai = decoded.aiState!.evals[0];
      expect(miai.modelVersion).toBe('miai-b');
      expect(miai.engine).toBe('miai');
      expect(miai.bot).toBe('B');
      expect(miai.best).toBe('5mr');
      expect(miai.candidates[0].action).toBe('5mr');
      expect(miai.candidates[0].prob).toBeCloseTo(0.7241, 4);
      expect(miai.candidates[1].action).toBe('riichi:6s');
      expect(miai.candidates[1].pt_loss).toBeCloseTo(1.85, 3);
      expect(miai.candidates[2].action).toBe('chi:4p5pr');
      expect(miai.candidates[0].outcome18?.[9]).toBeCloseTo(0.45, 4);
      expect(miai.tenpai?.[0]).toBeCloseTo(0.8512, 4);
      expect(miai.hand_deal_in?.['6s']).toBeCloseTo(0.1145, 4);
      expect(miai.hand_danger_points?.['6s']).toBe(7800);
      expect(miai.miai_defense?.['6s']?.[0]?.[3]).toBe(1800);
      expect(miai.miai_defense?.['5mr']?.[1]?.[2]).toBe(120);
      expect(miai.value_pt).toBeCloseTo(12.3456, 4);
      expect(miai.temperature).toBeCloseTo(1.25, 4);

      const prism = decoded.aiState!.evals[1];
      expect(prism.candidates[0].ev).toBeCloseTo(0.14521, 5);
      const pxr = decoded.aiState!.evals[2];
      expect(pxr.candidates[1].logit_gap).toBeCloseTo(0.7531, 5);

      // Synthesized MJAI events round-trip losslessly via PME4!
      expect(decoded.aiState!.synth?.stepIdx).toBe(aiState.synth!.stepIdx);
      expect(decoded.aiState!.synth?.remainingWall).toBe(aiState.synth!.remainingWall);
      expect(decoded.aiState!.synth?.events.length).toBe(aiState.synth!.events.length);
      expect(decoded.aiState!.synth?.events[0].type).toBe('start_kyoku');

      // Compression ratio check (> 88% reduction!)
      const stats = measureScenarioCompression({ snapshot: snap, aiState });
      expect(stats.ratioPct).toBeGreaterThanOrEqual(88);

      // String round-trip check
      const { encoded } = encodeScenarioPsc1String({ snapshot: snap, aiState });
      expect(isPsc1String(encoded)).toBe(true);
      expect(decodeScenarioPsc1String(encoded).snapshot.doraIndicators).toEqual(snap.doraIndicators);
    }
  });
});

describe('Scenario storage: auto-recording, AI merge, legacy v1/v2 migration & backup/sync', () => {
  let mem: ReturnType<typeof makeMemoryStorage>;

  beforeEach(() => {
    mem = makeMemoryStorage();
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('localStorage', mem);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('transparently migrates legacy v1 history, v1 presets, and v2 draft into compressed PSC1 storage', () => {
    const snap1 = createSampleScenario('riichi_push');
    const snap2 = createSampleScenario('meld_defend');

    // Seed legacy plain-JSON keys
    localStorage.setItem(
      'paipu_scenario_history_v1',
      JSON.stringify([
        {
          id: 'hist_legacy_1',
          title: '레거시 기록 1',
          summary: '123m',
          savedAt: 1_700_000_000_000,
          mode: '4p',
          reason: 'ai',
          signature: '{"legacy":"long-json-sig"}',
          snapshot: snap1,
        },
      ]),
    );
    localStorage.setItem(
      'paipu_saved_scenarios_v1',
      JSON.stringify([
        {
          id: 'preset_legacy_1',
          title: '레거시 저장 국면',
          savedAt: 1_700_000_001_000,
          mode: '4p',
          snapshot: snap2,
        },
      ]),
    );
    localStorage.setItem(
      'paipu_scenario_draft_v2',
      JSON.stringify({
        snapshot: snap1,
        editMode: 'playthrough',
        revealOppHands: true,
        savedAt: 1_700_000_002_000,
      }),
    );

    const hist = listScenarioHistory();
    expect(hist).toHaveLength(1);
    expect(hist[0].id).toBe('hist_legacy_1');
    expect(hist[0].title).toBe('레거시 기록 1');
    expect(hist[0].snapshot.doraIndicators).toEqual(snap1.doraIndicators);
    expect(hist[0].signature).toBe(scenarioContentHash(snap1));
    // Legacy key cleaned up & new key uses PSC1
    expect(localStorage.getItem('paipu_scenario_history_v1')).toBeNull();
    const rawV2Hist = JSON.parse(localStorage.getItem('paipu_scenario_history_v2') || '[]');
    expect(isPsc1String(rawV2Hist[0]?.psc1)).toBe(true);

    const presets = listSavedScenarios();
    expect(presets).toHaveLength(1);
    expect(presets[0].id).toBe('preset_legacy_1');
    expect(presets[0].snapshot.seats[0].hand).toEqual(snap2.seats[0].hand);
    expect(localStorage.getItem('paipu_saved_scenarios_v1')).toBeNull();

    const draft = loadScenarioDraft();
    expect(draft).toBeTruthy();
    expect(draft!.editMode).toBe('playthrough');
    expect(draft!.revealOppHands).toBe(true);
    expect(draft!.snapshot.doraIndicators).toEqual(snap1.doraIndicators);
    expect(localStorage.getItem('paipu_scenario_draft_v2')).toBeNull();
  });

  it('auto-records AI evaluations, merges multi-model runs, never wipes AI on auto-save, and isolates edits after AI analysis', () => {
    const snap = createSampleScenario('riichi_push');
    const fullAi = makeRichAiState(snap);

    // 1. User builds board (auto-recorded as 'auto' without AI)
    const r1 = recordScenarioHistory(snap, 'auto');
    expect(r1).toBeTruthy();
    expect(r1!.reason).toBe('auto');

    // 2. User runs Miai B -> updates same record with AI result
    const aiMiaiOnly: ScenarioSavedAiState = {
      evaluatedAt: 1000,
      focusModelIdx: 0,
      evals: [fullAi.evals[0]],
      synth: fullAi.synth,
    };
    const r2 = recordScenarioHistory(snap, 'ai', undefined, { aiState: aiMiaiOnly, sessionHistoryId: r1!.id });
    expect(r2!.id).toBe(r1!.id);
    expect(r2!.reason).toBe('ai');
    expect(r2!.aiState?.evals).toHaveLength(1);

    // 3. User later runs Prism on the exact same board -> merges BOTH Miai B + Prism!
    const aiPrismOnly: ScenarioSavedAiState = {
      evaluatedAt: 2000,
      focusModelIdx: 0,
      evals: [fullAi.evals[1]],
      synth: fullAi.synth,
    };
    const r3 = recordScenarioHistory(snap, 'ai', undefined, { aiState: aiPrismOnly, sessionHistoryId: r2!.id });
    expect(r3!.id).toBe(r1!.id);
    expect(r3!.aiState?.evals.map((e) => e.modelVersion).sort()).toEqual(['epsilon-prism-v760', 'miai-b']);

    // 4. Page unmount / beforeunload triggers auto-save WITHOUT aiState -> MUST preserve existing AI results & 'ai' reason!
    const r4 = recordScenarioHistory(snap, 'auto', undefined, { sessionHistoryId: r3!.id });
    expect(r4!.id).toBe(r1!.id);
    expect(r4!.reason).toBe('ai');
    expect(r4!.aiState?.evals).toHaveLength(2);

    // 5. User modifies the board into a different scenario -> does NOT overwrite the analyzed record!
    const edited = structuredClone(snap);
    edited.honba += 1;
    const r5 = recordScenarioHistory(edited, 'auto', undefined, { sessionHistoryId: r4!.id });
    expect(r5!.id).not.toBe(r4!.id);
    const all = listScenarioHistory();
    expect(all).toHaveLength(2);
    const origSaved = all.find((x) => x.id === r1!.id)!;
    expect(origSaved.aiState?.evals).toHaveLength(2);

    // 6. Draft & Preset also preserve full AI state
    saveScenarioDraft({
      snapshot: snap,
      editMode: 'free',
      revealOppHands: false,
      savedAt: Date.now(),
      aiState: r4!.aiState,
      activeHistoryId: r4!.id,
    });
    const loadedDraft = loadScenarioDraft();
    expect(loadedDraft?.aiState?.evals).toHaveLength(2);
    expect(loadedDraft?.activeHistoryId).toBe(r4!.id);
    clearScenarioDraft();

    const preset = saveScenarioPreset('중요 국면', snap, undefined, r4!.aiState);
    expect(preset.aiSummary?.modelCount).toBe(2);
    expect(listSavedScenarios()[0].aiState?.evals).toHaveLength(2);
  });

  it('validates compressed scenarioData in cloud sync manifest and restores both PSC1 and legacy local backups', async () => {
    const snap = createDefaultScenario('4p');
    const ai = makeRichAiState(snap);
    recordScenarioHistory(snap, 'ai', '동기화 국면', { aiState: ai });
    saveScenarioPreset('고정 국면', snap, undefined, ai);

    const exported = exportCompactScenarios();
    expect(exported.history).toHaveLength(1);
    expect(exported.saved).toHaveLength(1);

    // Cloud manifest validation accepts valid PSC1 scenarioData
    const parsed = parseSyncManifest({
      ok: true,
      reviews: [],
      state: { updatedAt: 100, settings: { scenarioData: exported } },
    });
    expect(parsed.state.settings.scenarioData).toBeTruthy();

    // Rejects tampered non-PSC1 string in scenarioData
    expect(() =>
      parseSyncManifest({
        ok: true,
        reviews: [],
        state: {
          updatedAt: 100,
          settings: {
            scenarioData: {
              history: [{ id: 'bad', title: 'x', savedAt: 1, mode: '4p', psc1: 'NOT_PSC1' }],
            },
          },
        },
      }),
    ).toThrow();

    // Merge into a clean device restores both history & preset with AI results
    clearScenarioHistory();
    localStorage.removeItem('paipu_saved_scenarios_v2');
    const merged = mergeExternalScenarios(exported, true);
    expect(merged.historyMerged).toBe(1);
    expect(merged.savedMerged).toBe(1);
    expect(listScenarioHistory()[0].aiState?.evals).toHaveLength(3);
    expect(listSavedScenarios()[0].aiState?.evals).toHaveLength(3);

    // Legacy local backup WITHOUT scenarioHistory still restores cleanly
    const legacyRep = await importLocalBackupText(
      JSON.stringify({
        schema: BACKUP_SCHEMA,
        exportedAt: Date.now(),
        reviews: [],
        bookmarks: [],
        displayName: '',
        nicknameEntries: [],
        aiColors: {},
        roomReviewPrefs: {},
      }),
    );
    expect(legacyRep.scenariosMerged).toBe(0);

    // Backup WITH legacy plain-JSON scenarioHistory also imports & compresses cleanly!
    clearScenarioHistory();
    const mixedRep = await importLocalBackupText(
      JSON.stringify({
        schema: BACKUP_SCHEMA,
        exportedAt: Date.now(),
        reviews: [],
        bookmarks: [],
        displayName: '',
        nicknameEntries: [],
        aiColors: {},
        roomReviewPrefs: {},
        scenarioHistory: [
          {
            id: 'hist_bak_legacy',
            title: '백업 레거시',
            savedAt: 1_700_000_000_000,
            mode: '4p',
            reason: 'auto',
            snapshot: createSampleScenario('riichi_push'),
          },
        ],
      }),
    );
    expect(mixedRep.scenariosMerged).toBe(1);
    expect(listScenarioHistory()[0].id).toBe('hist_bak_legacy');
  });
});
