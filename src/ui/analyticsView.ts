/**
 * Rendering helpers for:
 *  - Gokujan-inspired Review Library dashboard & cards
 *  - holo-tracker-inspired AI Analytics page (KPIs, SVG trend, rank comparison,
 *    riichi/call tendencies, histogram, sortable breakdown, divergences, model compare)
 */

import {
  PLATFORM_LABELS,
  PLATFORM_ORDER,
  type AggregateMetrics,
  type AiAnalyticsResult,
  type BreakdownBucketStats,
  type EnrichedReviewRow,
  type LibraryDashboard,
  type LibraryFilterState,
  type ModelComparisonResult,
  type NativeLossKind,
  type PlatformId,
  type PlayStyleSummary,
  type RoundLengthFilter,
} from '../engines/analytics.ts';
import { formatRoundLabel } from '../engines/blunders.ts';
import type { GameMode } from '../engines/types.ts';

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtPct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '-';
  return `${v.toFixed(digits)}%`;
}

function fmtNum(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '-';
  return v.toFixed(digits);
}

function nativeLossMeta(kind: NativeLossKind): {
  kpiLabel: string;
  perGameLabel: string;
  colLabel: string;
  divColLabel: string;
  unitHint: string;
} {
  if (kind === 'miai_pt') {
    return {
      kpiLabel: '1타 평균 EV 손실',
      perGameLabel: '1판 평균 EV 손실',
      colLabel: '평균 EV 손실',
      divColLabel: 'EV 손실',
      unitHint: 'Miai 고유 EV 손실 (pt)',
    };
  }
  if (kind === 'prism_ev') {
    return {
      kpiLabel: '1타 평균 EV 손실',
      perGameLabel: '1판 평균 EV 손실',
      colLabel: '평균 EV 손실',
      divColLabel: 'EV 손실',
      unitHint: 'Prism 고유 EV 손실',
    };
  }
  return {
    kpiLabel: '1타 평균 손실 (Logit)',
    perGameLabel: '1판 평균 손실 (Logit)',
    colLabel: '평균 손실',
    divColLabel: '손실 (Logit)',
    unitHint: 'PxR 고유 Logit(NLL) 손실',
  };
}

function fmtNativeAvgLoss(v: number | null | undefined, kind: NativeLossKind): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '-';
  if (kind === 'miai_pt') return `${v.toFixed(3)}pt`;
  if (kind === 'prism_ev') return v.toFixed(4);
  return v.toFixed(3);
}

function fmtNativePerGameLoss(v: number | null | undefined, kind: NativeLossKind): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '-';
  if (kind === 'miai_pt') return `${v.toFixed(2)}pt`;
  if (kind === 'prism_ev') return v.toFixed(3);
  return v.toFixed(1);
}

function renderEvUnitGuideHtml(
  mode: GameMode,
  activeKind?: NativeLossKind,
  defaultOpen = false,
): string {
  const approxRatio = mode === '3p' ? '0.4pt' : '0.5pt';
  const summaryText =
    activeKind === 'miai_pt'
      ? 'Miai EV(pt) 단위 안내'
      : activeKind === 'prism_ev'
        ? 'Prism EV 단위 안내'
        : activeKind === 'pxr_nll'
          ? 'PxR 손실 단위 안내'
          : 'EV 손실 단위 안내';

  return `
    <details class="pr-an-metric-guide" ${defaultOpen ? 'open' : ''}>
      <summary>${esc(summaryText)}</summary>
      <div class="pr-an-metric-guide-body">
        <div class="pr-an-mg-item ${activeKind === 'miai_pt' ? 'is-cur' : ''}">
          <strong>Miai EV (pt)</strong>
          <span>기대 순위점수 단위입니다. 4인은 1~4위 폭 <b>90pt</b>(10,000점=1pt), 3인은 1~3위 폭 <b>80pt</b>(10,500점=1pt)이며 A·B·C별 순위 가중치가 반영됩니다.</span>
        </div>
        <div class="pr-an-mg-item ${activeKind === 'prism_ev' ? 'is-cur' : ''}">
          <strong>Prism EV (기대효용)</strong>
          <span>정규화된 순위 기대효용 단위입니다. 1위~꼴찌 전체 폭이 4인 <b>1.67</b>, 3인 <b>2.0</b>이라 수치가 작게 표기되며, 대략 <b>Prism 0.01 ≈ Miai ${approxRatio}</b> 감각으로 비교할 수 있습니다.</span>
        </div>
        <div class="pr-an-mg-item ${activeKind === 'pxr_nll' ? 'is-cur' : ''}">
          <strong>PxR (Logit / NLL)</strong>
          <span>기대점수(EV)가 아닌 최선 수와의 정책 로짓 격차(확률비 로그)입니다. 다른 모델과 손실 수치 직접 비교 대신 레이팅·일치율·악수율로 비교합니다.</span>
        </div>
      </div>
    </details>
  `;
}

function fmtNativeMoveLoss(v: number | null | undefined, kind: NativeLossKind): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '-';
  const n = Math.max(0, v);
  if (kind === 'miai_pt') return n < 0.0005 ? '0.00pt' : `-${n.toFixed(2)}pt`;
  if (kind === 'prism_ev') return n < 0.00005 ? '0.000' : `-${n.toFixed(3)}`;
  return n < 0.0005 ? '0.00' : `-${n.toFixed(2)}`;
}

function fmtDateShort(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fmtDateDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}

export function gradeBadgeHtml(grade: string | null | undefined, size: 'xs' | 'sm' | 'md' = 'sm'): string {
  const g = String(grade || '').trim();
  const clsMap: Record<string, string> = {
    'S+': 'grade-sp',
    S: 'grade-s',
    'S-': 'grade-sm',
    A: 'grade-a',
    B: 'grade-b',
    C: 'grade-c',
    D: 'grade-d',
  };
  const cls = clsMap[g];
  if (!cls) return '';
  return `<span class="ai-grade-badge ${cls} is-${size}" data-grade="${esc(g)}">${esc(g)}</span>`;
}

function shortModelLabel(mv: string): string {
  const low = mv.toLowerCase();
  if (low === 'epsilon-prism-v4-balance' || low === 'epsilon-prism-v4.0-balance') return 'Prism v4 B';
  if (low === 'epsilon-prism-v4-attack' || low === 'epsilon-prism-v4.0-attack') return 'Prism v4 A';
  if (low === 'epsilon-prism-v4-defence' || low === 'epsilon-prism-v4.0-defence') return 'Prism v4 D';
  if (low.startsWith('epsilon-prism-3p')) return 'Prism 3P';
  if (low.startsWith('epsilon-prism') || low === 'prism') return 'Prism v760';
  if (low === 'miai-b' || low === 'miai-3p-b') return 'Miai B';
  if (low === 'miai-a' || low === 'miai-3p-a') return 'Miai A';
  if (low === 'miai-c' || low === 'miai-3p-c') return 'Miai C';
  if (low === 'miai-h') return 'Miai H';
  if (low.startsWith('pxr')) return 'PxR';
  return mv;
}

function compactModelLabel(mv: string): string {
  const low = mv.toLowerCase();
  if (low === 'epsilon-prism-v4-balance' || low === 'epsilon-prism-v4.0-balance') return 'P4B';
  if (low === 'epsilon-prism-v4-attack' || low === 'epsilon-prism-v4.0-attack') return 'P4A';
  if (low === 'epsilon-prism-v4-defence' || low === 'epsilon-prism-v4.0-defence') return 'P4D';
  if (low.startsWith('epsilon-prism')) return 'Pr';
  if (low === 'miai-b' || low === 'miai-3p-b') return 'MB';
  if (low === 'miai-a' || low === 'miai-3p-a') return 'MA';
  if (low === 'miai-c' || low === 'miai-3p-c') return 'MC';
  if (low === 'miai-h') return 'MH';
  if (low.startsWith('pxr')) return 'Px';
  return mv.slice(0, 4);
}

function fmtDateCompact(ms: number): string {
  const d = new Date(ms);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}/${dd} ${hh}:${mi}`;
}

function placementColor(rank: number, mode: GameMode): string {
  if (rank === 1) return '#22c55e';
  if (mode === '3p') {
    if (rank === 2) return '#71717a';
    return '#ef4444';
  }
  if (rank === 2) return '#3b82f6';
  if (rank === 3) return '#71717a';
  return '#ef4444';
}

function rankBadgeToneClass(rank: number, mode: GameMode): string {
  if (rank === 1) return 'is-rank-1';
  if (mode === '3p') {
    return rank === 2 ? 'is-rank-3' : 'is-rank-4';
  }
  if (rank === 2) return 'is-rank-2';
  if (rank === 3) return 'is-rank-3';
  return 'is-rank-4';
}

function tileSvgPath(tc: string): string {
  const norm = tc === '5mr' ? '0m' : tc === '5pr' ? '0p' : tc === '5sr' ? '0s' : tc;
  return `/portal/tiles/${encodeURIComponent(norm)}.svg`;
}

function renderActionChipInline(action: string): string {
  const raw = String(action || '').trim();
  if (!raw) return '<span>-</span>';
  const low = raw.toLowerCase();
  const simpleMap: Record<string, string> = {
    skip: '스킵',
    pass: '스킵',
    none: '스킵',
    riichi: '리치',
    reach: '리치',
    tsumo: '쯔모',
    ron: '론',
    kita: '북빼기',
    nukidora: '북빼기',
    kyushu: '구종구패',
  };
  if (simpleMap[low]) return `<strong>${simpleMap[low]}</strong>`;
  if (raw.includes(':')) {
    const [prefix, rest] = raw.split(':', 2);
    const pl = prefix.toLowerCase();
    const labelMap: Record<string, string> = {
      riichi: '리치',
      reach: '리치',
      chi: '치',
      pon: '퐁',
      kan: '깡',
      ankan: '안깡',
      kakan: '가깡',
      daiminkan: '대명깡',
    };
    const tiles = rest.match(/5[mps]r|[1-9][mps]|[ESWNPFC]/g) || [];
    const imgs = tiles
      .map((t) => `<img class="pr-mini-tile" src="${tileSvgPath(t)}" alt="${esc(t)}" />`)
      .join('');
    return `<strong>${labelMap[pl] || esc(prefix)}</strong>${imgs}`;
  }
  if (/^(5[mps]r|[1-9][mps]|[ESWNPFC])$/.test(raw)) {
    return `<img class="pr-mini-tile" src="${tileSvgPath(raw)}" alt="${esc(raw)}" />`;
  }
  return `<strong>${esc(raw)}</strong>`;
}

// ---------------------------------------------------------------------------
// Play Style Section (4P / 3P separated)
// ---------------------------------------------------------------------------

function renderPlayStyleBody(ps: PlayStyleSummary): string {
  if (ps.games === 0 || ps.rounds === 0) {
    return `<div class="pr-muted" style="padding:10px 0;font-size:0.86rem">해당 모드의 대국 기록이 없습니다.</div>`;
  }
  const row = (label: string, val: string, sub: string) => `
    <div class="pr-ps-row">
      <dt>${esc(label)}</dt>
      <dd class="pr-ps-val">${esc(val)}</dd>
      <dd class="pr-ps-sub">${esc(sub)}</dd>
    </div>
  `;
  return `
    <p class="pr-muted" style="font-size:0.82rem;margin:6px 0 10px">복기한 ${ps.games}대국 (${ps.rounds.toLocaleString()}국) 기준</p>
    <div class="pr-ps-groups">
      <section class="pr-ps-group">
        <h4>개요</h4>
        <dl>
          ${row('화료율', fmtPct(ps.agariRate), `${ps.agariCount}/${ps.rounds}`)}
          ${row('방총률', fmtPct(ps.dealInRate), `${ps.dealInCount}/${ps.rounds}`)}
          ${row('리치율', fmtPct(ps.riichiRate), `${ps.riichiCount}/${ps.rounds}`)}
          ${row('후로율', fmtPct(ps.callRate), `${ps.callCount}/${ps.rounds}`)}
          ${row('평균 타점', ps.avgAgariPoints != null ? ps.avgAgariPoints.toLocaleString() : '-', `화료 ${ps.agariCount}회`)}
          ${row('평균 화료 순목', ps.avgAgariTurn != null ? ps.avgAgariTurn.toFixed(2) : '-', `화료 ${ps.agariCount}회`)}
          ${row('유국 텐파이율', fmtPct(ps.ryukyokuTenpaiRate), `${ps.ryukyokuTenpaiCount}/${ps.ryukyokuCount}`)}
        </dl>
      </section>
      <section class="pr-ps-group">
        <h4>리치</h4>
        <dl>
          ${row('선제율', fmtPct(ps.riichiFirstRate), `${ps.riichiFirstCount}/${ps.riichiCount}`)}
          ${row('추격 리치율', fmtPct(ps.riichiChaseRate), `${ps.riichiChaseCount}/${ps.riichiCount}`)}
          ${row('추격당한 비율', fmtPct(ps.riichiChasedRate), `${ps.riichiChasedCount}/${ps.riichiCount}`)}
          ${row('리치 후 화료율', fmtPct(ps.riichiAgariRate), `${ps.riichiAgariCount}/${ps.riichiCount}`)}
          ${row('리치 후 방총률', fmtPct(ps.riichiDealInRate), `${ps.riichiDealInCount}/${ps.riichiCount}`)}
        </dl>
      </section>
      <section class="pr-ps-group">
        <h4>방총 시</h4>
        <dl>
          ${row('리치 중', fmtPct(ps.dealInRiichiRate), `${ps.dealInWhileRiichi}/${ps.dealInCount}`)}
          ${row('후로 중', fmtPct(ps.dealInCallRate), `${ps.dealInWhileCall}/${ps.dealInCount}`)}
        </dl>
      </section>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Gokujan-style Review Library View HTML
// ---------------------------------------------------------------------------

function renderModeStatStrip(label: string, mode: GameMode, agg: AggregateMetrics): string {
  return `
    <div class="pr-stat-band">
      <div class="pr-stat-band-head">
        <span class="pr-pill is-${mode}">${esc(label)}</span>
        <span class="pr-muted" style="font-size:0.82rem">${agg.games}대국 · ${agg.decisions.toLocaleString()}판단</span>
      </div>
      <div class="pr-stat-grid">
        <div class="pr-stat-cell"><span>대국 수</span><strong>${agg.games}</strong></div>
        <div class="pr-stat-cell"><span>평균 평가</span><strong>${fmtNum(agg.avgRating)}</strong></div>
        <div class="pr-stat-cell"><span>종합 등급</span><strong>${agg.overallGrade ? gradeBadgeHtml(agg.overallGrade, 'sm') : '-'}</strong></div>
        <div class="pr-stat-cell"><span>일치율</span><strong>${fmtPct(agg.matchRate)}</strong></div>
        <div class="pr-stat-cell"><span>악수율</span><strong class="${(agg.badRate ?? 0) >= 12 ? 'pr-neg' : ''}">${fmtPct(agg.badRate)}</strong></div>
        <div class="pr-stat-cell"><span>대악수율</span><strong class="${(agg.majorRate ?? 0) >= 4 ? 'pr-neg' : ''}">${fmtPct(agg.majorRate)}</strong></div>
      </div>
    </div>
  `;
}

export function groupHistoryRows(
  rows: EnrichedReviewRow[],
  primaryModels?: Partial<Record<GameMode, string>>,
  modelOrderByMode?: Partial<Record<GameMode, string[]>>,
): EnrichedReviewRow[][] {
  const map = new Map<string, EnrichedReviewRow[]>();
  const order: string[] = [];
  for (const r of rows) {
    const k = `${r.paipuId}::${r.seat}`;
    let arr = map.get(k);
    if (!arr) {
      arr = [];
      map.set(k, arr);
      order.push(k);
    }
    arr.push(r);
  }
  return order.map((k) => {
    const grp = map.get(k)!;
    if (grp.length <= 1) return grp;
    const mode = grp[0].mode;
    const prioList = (modelOrderByMode?.[mode] || []).map((s) => s.toLowerCase());
    const prioMap = new Map<string, number>();
    prioList.forEach((mv, idx) => prioMap.set(mv, idx));
    const pref = String(primaryModels?.[mode] || '').toLowerCase();
    const stockRank = (mv: string) => {
      if (mv.startsWith('miai')) return 0;
      if (mv.startsWith('pxr')) return 1;
      if (mv.includes('prism')) return 2;
      return 3;
    };
    return [...grp].sort((a, b) => {
      const aLow = a.modelVersion.toLowerCase();
      const bLow = b.modelVersion.toLowerCase();
      const aPrio = prioMap.has(aLow) ? prioMap.get(aLow)! : 9999;
      const bPrio = prioMap.has(bLow) ? prioMap.get(bLow)! : 9999;
      if (aPrio !== bPrio) return aPrio - bPrio;
      const aPref = pref && aLow === pref ? 1 : 0;
      const bPref = pref && bLow === pref ? 1 : 0;
      if (aPref !== bPref) return bPref - aPref;
      const sr = stockRank(aLow) - stockRank(bLow);
      if (sr !== 0) return sr;
      return b.reviewedAtMs - a.reviewedAtMs;
    });
  });
}

export interface LibraryBatchOption {
  key: string;
  label: string;
  mode: GameMode;
  missingCount: number;
}

export interface LibraryBatchState {
  open: boolean;
  running: boolean;
  options: LibraryBatchOption[];
  selectedKey: string;
  scope: 'filtered' | 'all';
  filteredMissingCount: number;
  done: number;
  total: number;
  detail: string;
}

export function renderLibraryViewHtml(args: {
  dashboard: LibraryDashboard;
  filter: LibraryFilterState;
  playStyleMode: GameMode;
  hasNicknames: boolean;
  modelsPerPaipu: Map<string, number>;
  primaryModels?: Partial<Record<GameMode, string>>;
  modelOrderByMode?: Partial<Record<GameMode, string[]>>;
  cloudLoggedIn?: boolean;
  cloudSyncing?: boolean;
  filtersOpen?: boolean;
  batchState?: LibraryBatchState;
}): string {
  const {
    dashboard: dash,
    filter,
    hasNicknames,
    modelsPerPaipu,
    primaryModels,
    modelOrderByMode,
    cloudLoggedIn = false,
    cloudSyncing = false,
    filtersOpen = false,
    batchState,
  } = args;

  const platformChips = PLATFORM_ORDER.filter((p) => dash.platformCounts[p] > 0)
    .map(
      (p) => `
      <button type="button" class="pr-chip-btn ${filter.platform === p ? 'is-active' : ''}" data-lib-platform="${p}">
        ${esc(PLATFORM_LABELS[p])} <span>${dash.platformCounts[p]}</span>
      </button>
    `,
    )
    .join('');

  const modelOptions = dash.availableModels
    .filter((m) => filter.mode === 'all' || m.mode === filter.mode)
    .map(
      (m) =>
        `<option value="${esc(m.modelVersion)}" ${filter.modelVersion === m.modelVersion ? 'selected' : ''}>${esc(shortModelLabel(m.modelVersion))} (${m.count})</option>`,
    )
    .join('');

  const activeFilterCnt =
    (filter.month ? 1 : 0) +
    (filter.dateFrom || filter.dateTo ? 1 : 0) +
    (filter.modelVersion !== 'all' ? 1 : 0) +
    (filter.platform !== 'all' ? 1 : 0) +
    (filter.roundLength !== 'all' ? 1 : 0) +
    (filter.onlyMine ? 1 : 0) +
    (filter.query.trim() ? 1 : 0);

  const groupedRows = groupHistoryRows(dash.filteredRows, primaryModels, modelOrderByMode);
  const countHeading = `${groupedRows.length}게임`;

  const listHtml = groupedRows.length
    ? `
      <div class="pr-history-list">
        ${groupedRows
          .map((grp) => renderHistoryCardGroup(grp, modelsPerPaipu.get(grp[0].paipuId) ?? grp.length))
          .join('')}
      </div>
    `
    : `<div class="pr-empty">조건에 맞는 복기 기록이 없습니다.<br/>필터를 초기화하거나 [새 복기] 탭에서 패보를 분석해 보세요.</div>`;

  const syncBtnHtml = cloudLoggedIn
    ? `<button type="button" class="pr-btn pr-btn-sm pr-lib-sync-btn${cloudSyncing ? ' is-syncing' : ''}" id="pr-lib-sync-now" ${cloudSyncing ? 'disabled' : ''} title="웹·다른 기기에서 복기한 기록을 즉시 동기화">
        <svg class="pr-sync-ico${cloudSyncing ? ' is-spin' : ''}" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>
        <span>${cloudSyncing ? '동기화 중…' : '동기화'}</span>
      </button>`
    : '';

  const batchToggleBtnHtml =
    batchState && (batchState.options.length > 0 || batchState.running)
      ? `<button type="button" class="pr-btn pr-btn-sm${batchState.open || batchState.running ? ' pr-btn-primary' : ''}" id="pr-lib-toggle-batch" title="기존 패보에 새 모델을 한 번에 추가 복기">
          ${batchState.running ? `일괄 복기 중 (${batchState.done}/${batchState.total})` : '+ 모델 일괄 복기'}
        </button>`
      : '';

  const batchPanelHtml = (() => {
    if (!batchState || (!batchState.open && !batchState.running)) return '';
    const selOpt =
      batchState.options.find((o) => o.key === batchState.selectedKey) || batchState.options[0];
    const targetCount =
      batchState.scope === 'filtered'
        ? batchState.filteredMissingCount
        : selOpt?.missingCount ?? 0;
    const pct =
      batchState.running && batchState.total > 0
        ? Math.min(100, Math.round((batchState.done / batchState.total) * 100))
        : 0;
    return `
      <div class="pr-lib-batch-box">
        <div class="pr-lib-batch-head">
          <strong>기존 패보 새 모델 일괄 추가 복기</strong>
          <span class="pr-muted">아직 해당 모델로 복기되지 않은 기존 패보만 골라 한 번에 추가 복기합니다.</span>
        </div>
        ${
          batchState.options.length === 0 && !batchState.running
            ? '<div class="pr-muted" style="font-size:0.84rem">모든 기존 패보가 현재 설치된 모델로 이미 복기되어 있습니다.</div>'
            : `
          <div class="pr-lib-batch-controls">
            <select id="pr-lib-batch-model" class="pr-select pr-select-sm" ${batchState.running ? 'disabled' : ''} aria-label="추가 복기 모델 선택">
              ${batchState.options
                .map(
                  (o) =>
                    `<option value="${esc(o.key)}" ${o.key === selOpt?.key ? 'selected' : ''}>${esc(o.label)} · ${o.mode.toUpperCase()} (미복기 ${o.missingCount}대국)</option>`,
                )
                .join('')}
            </select>
            <div class="seg" role="group" aria-label="복기 대상 범위">
              <button type="button" class="seg-btn${batchState.scope === 'filtered' ? ' active' : ''}" data-lib-batch-scope="filtered" ${batchState.running ? 'disabled' : ''}>현재 목록 (${batchState.filteredMissingCount})</button>
              <button type="button" class="seg-btn${batchState.scope === 'all' ? ' active' : ''}" data-lib-batch-scope="all" ${batchState.running ? 'disabled' : ''}>전체 미복기 (${selOpt?.missingCount ?? 0})</button>
            </div>
            ${
              batchState.running
                ? `<button type="button" class="pr-btn pr-btn-sm pr-btn-danger" id="pr-lib-batch-stop">중단</button>`
                : `<button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-lib-batch-start" ${targetCount <= 0 ? 'disabled' : ''}>${targetCount}대국 일괄 복기 시작</button>`
            }
          </div>
          ${
            batchState.running
              ? `
            <div class="pr-lib-batch-prog">
              <div class="pr-progress-track"><div class="pr-progress-fill" id="pr-lib-batch-fill" style="width:${pct}%"></div></div>
              <div class="pr-progress-detail">
                <span id="pr-lib-batch-detail">${esc(batchState.detail || '준비 중…')}</span>
                <span id="pr-lib-batch-meta">${batchState.done}/${batchState.total} (${pct}%)</span>
              </div>
            </div>
          `
              : ''
          }
        `
        }
      </div>
    `;
  })();

  return `
    <section class="pr-card pr-lib-card" style="margin-bottom:16px">
      <div class="pr-card-head pr-lib-head-slim">
        <h2>복기 기록 · ${countHeading}</h2>
        <div class="pr-row-actions">
          ${batchToggleBtnHtml}
          ${syncBtnHtml}
        </div>
      </div>
      ${batchPanelHtml}

      <div class="pr-lib-slim-bar">
        <div class="seg" role="tablist" aria-label="인원 모드">
          <button type="button" class="seg-btn ${filter.mode === 'all' ? 'active' : ''}" data-lib-mode="all">전체 <span>${dash.modeCounts['4p'] + dash.modeCounts['3p']}</span></button>
          <button type="button" class="seg-btn ${filter.mode === '4p' ? 'active' : ''}" data-lib-mode="4p">4인 <span>${dash.modeCounts['4p']}</span></button>
          <button type="button" class="seg-btn ${filter.mode === '3p' ? 'active' : ''}" data-lib-mode="3p">3인 <span>${dash.modeCounts['3p']}</span></button>
        </div>
        <div class="pr-lib-slim-right">
          <select id="pr-lib-sort" class="pr-select pr-select-sm" aria-label="정렬">
            <option value="recent" ${filter.sort === 'recent' ? 'selected' : ''}>복기 최신순</option>
            <option value="game_recent" ${filter.sort === 'game_recent' ? 'selected' : ''}>대국 최신순</option>
            <option value="rating_desc" ${filter.sort === 'rating_desc' ? 'selected' : ''}>AI 평가 높은 순</option>
            <option value="rating_asc" ${filter.sort === 'rating_asc' ? 'selected' : ''}>AI 평가 낮은 순</option>
            <option value="match_desc" ${filter.sort === 'match_desc' ? 'selected' : ''}>일치율 높은 순</option>
            <option value="match_asc" ${filter.sort === 'match_asc' ? 'selected' : ''}>일치율 낮은 순</option>
            <option value="rank_asc" ${filter.sort === 'rank_asc' ? 'selected' : ''}>순위 높은 순</option>
            <option value="rank_desc" ${filter.sort === 'rank_desc' ? 'selected' : ''}>순위 낮은 순</option>
          </select>
          <button type="button" class="pr-btn pr-btn-sm pr-lib-filter-tog${activeFilterCnt > 0 ? ' is-active' : ''}" id="pr-lib-toggle-filters" aria-expanded="${filtersOpen ? 'true' : 'false'}">
            필터${activeFilterCnt > 0 ? ` (${activeFilterCnt})` : ''} ${filtersOpen ? '▴' : '▾'}
          </button>
        </div>
      </div>

      ${
        filtersOpen
          ? `
        <div class="pr-lib-toolbar pr-lib-filter-drawer">
          <div class="pr-lib-toolbar-row">
            <select id="pr-lib-month" class="pr-select pr-select-sm" aria-label="월별 필터">
              <option value="">전체 기간</option>
              ${dash.availableMonths
                .map(
                  (m) =>
                    `<option value="${esc(m.month)}" ${filter.month === m.month ? 'selected' : ''}>${esc(m.month)} (${m.count})</option>`,
                )
                .join('')}
            </select>
            <div class="pr-date-range">
              <input type="date" id="pr-lib-from" class="pr-input pr-input-xs" aria-label="시작일" value="${esc(filter.dateFrom)}" />
              <span class="pr-muted">–</span>
              <input type="date" id="pr-lib-to" class="pr-input pr-input-xs" aria-label="종료일" value="${esc(filter.dateTo)}" />
            </div>
            <select id="pr-lib-model" class="pr-select pr-select-sm" aria-label="모델 필터">
              <option value="all" ${filter.modelVersion === 'all' ? 'selected' : ''}>전체 모델</option>
              ${modelOptions}
            </select>
          </div>
          <div class="pr-lib-toolbar-row">
            ${platformChips ? `<div class="pr-chip-row">${platformChips}</div>` : ''}
            <div class="pr-chip-row">
              ${
                dash.lengthCounts.east > 0
                  ? `<button type="button" class="pr-chip-btn ${filter.roundLength === 'east' ? 'is-active' : ''}" data-lib-len="east">동풍전 <span>${dash.lengthCounts.east}</span></button>`
                  : ''
              }
              ${
                dash.lengthCounts.hanchan > 0
                  ? `<button type="button" class="pr-chip-btn ${filter.roundLength === 'hanchan' ? 'is-active' : ''}" data-lib-len="hanchan">반장전 <span>${dash.lengthCounts.hanchan}</span></button>`
                  : ''
              }
              ${
                hasNicknames
                  ? `<button type="button" class="pr-chip-btn ${filter.onlyMine ? 'is-active' : ''}" id="pr-lib-only-mine">내 닉네임만</button>`
                  : ''
              }
            </div>
          </div>
          <div class="pr-lib-search-row">
            <input type="search" id="pr-lib-search" class="pr-input pr-input-sm" value="${esc(filter.query)}" placeholder="플레이어, 상대, 플랫폼, 모델, 점수 검색" />
            <button type="button" class="pr-btn pr-btn-sm" id="pr-lib-reset-filters">필터 초기화</button>
          </div>
        </div>
      `
          : ''
      }

      ${listHtml}
    </section>
  `;
}

function miaiVariantKey(mv: string): 'a' | 'b' | 'c' | 'h' | null {
  const low = mv.toLowerCase();
  if (!low.startsWith('miai')) return null;
  if (low === 'miai-a' || low === 'miai-3p-a') return 'a';
  if (low === 'miai-b' || low === 'miai-3p-b') return 'b';
  if (low === 'miai-c' || low === 'miai-3p-c') return 'c';
  if (low === 'miai-h') return 'h';
  return 'b';
}

function renderHistoryModelLabelHtml(mv: string, compact: boolean): string {
  const variant = miaiVariantKey(mv);
  if (variant) {
    const prefix = compact ? 'M' : 'Miai ';
    return `<span class="pr-hmc-m">${prefix}</span><span class="pr-hmc-v is-miai-${variant}">${variant.toUpperCase()}</span>`;
  }
  return esc(compact ? compactModelLabel(mv) : historyBadgeModelLabel(mv));
}

function historyBadgeModelLabel(mv: string): string {
  const low = mv.toLowerCase();
  if (low === 'epsilon-prism-v4-balance' || low === 'epsilon-prism-v4.0-balance') return 'Prism v4 B';
  if (low === 'epsilon-prism-v4-attack' || low === 'epsilon-prism-v4.0-attack') return 'Prism v4 A';
  if (low === 'epsilon-prism-v4-defence' || low === 'epsilon-prism-v4.0-defence') return 'Prism v4 D';
  if (low.startsWith('epsilon-prism') || low === 'prism') return 'Prism';
  return shortModelLabel(mv);
}

function renderOpponentsStripHtml(opps: EnrichedReviewRow['opponents']): string {
  if (!opps.length) return '';
  return `<span class="pr-hist-opps-strip">${opps
    .map(
      (o) =>
        `<span class="pr-hist-opp-item" title="${esc(`${o.name}${o.dan ? ` (${o.dan})` : ''} · ${o.score.toLocaleString()}`)}"><span class="pr-hist-opp-name">${esc(o.name)}</span><span class="pr-hist-opp-sc">${o.score.toLocaleString()}</span></span>`,
    )
    .join('')}</span>`;
}

function renderHistoryRoundPillHtml(row: EnrichedReviewRow): string {
  if (row.roundLength === 'single') {
    return '<span class="pr-pill is-rt-single">일국전</span>';
  }
  if (row.roundLength === 'east') {
    return '<span class="pr-pill is-rt-east">동풍전</span>';
  }
  if (row.roundLength === 'hanchan') {
    return '<span class="pr-pill is-rt-south">반장전</span>';
  }
  return '';
}

function formatHistoryPlatRoom(row: EnrichedReviewRow): string {
  const plat = row.isAiPlay ? 'AI 대국' : PLATFORM_LABELS[row.platform];
  return [plat, row.roomLabel].filter(Boolean).join(' ');
}

function renderHistoryCardGroup(rows: EnrichedReviewRow[], totalModelsForPaipu: number): string {
  if (rows.length <= 1) {
    return renderHistoryCard(rows[0], totalModelsForPaipu);
  }
  const lead = rows[0];
  const rankCls = rankBadgeToneClass(lead.placement, lead.mode);
  const oppStr = lead.opponents
    .map((o) => `${o.name}${o.dan ? ` (${o.dan})` : ''} ${o.score.toLocaleString()}`)
    .join(' / ');
  const scoresStr = lead.finalScores.map((s) => s.toLocaleString()).join(' · ');
  const latestReviewedAt = Math.max(...rows.map((r) => r.reviewedAtMs));
  const allIds = JSON.stringify(rows.map((r) => r.id));
  const allExcluded = rows.every((r) => r.excluded);
  const paipuUrl = rows.find((r) => r.paipuUrl)?.paipuUrl;

  const modelChipsHtml = rows
    .map((r) => {
      const mvKey = miaiVariantKey(r.modelVersion);
      const variantCls = mvKey ? ` is-miai-${mvKey}` : '';
      return `
      <button type="button" class="pr-hist-mchip is-${esc(r.engine)}${variantCls}${r.excluded ? ' is-excluded' : ''}" data-open-rev="${esc(r.id)}" data-open-seat="${esc(r.seat)}" title="${esc(shortModelLabel(r.modelVersion))} · 평가 ${fmtNum(r.rating)} · 일치 ${fmtPct(r.matchRate)} · 악수 ${fmtPct(r.badRate)}">
        <span class="pr-hmc-lbl">${renderHistoryModelLabelHtml(r.modelVersion, true)}</span>
        ${r.grade ? gradeBadgeHtml(r.grade, 'xs') : ''}
        <span class="pr-hmc-nums">
          <strong>${fmtNum(r.rating)}</strong>
          ${r.badRate != null ? `<span class="pr-hmc-bad${r.badRate >= 12 ? ' is-high' : ''}">${r.badRate.toFixed(1)}%</span>` : ''}
        </span>
      </button>
    `;
    })
    .join('');

  const modelRowsHtml = rows
    .map((r) => {
      const mvKey = miaiVariantKey(r.modelVersion);
      const variantCls = mvKey ? ` is-miai-${mvKey}` : '';
      return `
      <div class="pr-hist-mrow ${r.excluded ? 'is-excluded' : ''}">
        <span class="pr-pill is-${esc(r.engine)}${variantCls}">${renderHistoryModelLabelHtml(r.modelVersion, false)}</span>
        <div class="pr-hist-mrow-score">
          ${r.grade ? gradeBadgeHtml(r.grade, 'xs') : ''}
          <strong>${fmtNum(r.rating)}</strong>
          <span class="pr-hist-mrow-bad${(r.badRate ?? 0) >= 12 ? ' is-high' : ''}">악수 <b>${fmtPct(r.badRate)}</b></span>
        </div>
        <span class="pr-muted pr-hist-mrow-meta">일치 ${fmtPct(r.matchRate)} · 대악수 ${fmtPct(r.majorRate)} · 손실 ${fmtNativePerGameLoss(r.nativeLossSum, r.nativeLossKind)}</span>
        <div class="pr-hist-mrow-acts">
          <button type="button" class="pr-btn pr-btn-xs" data-open-rev="${esc(r.id)}" data-open-seat="${esc(r.seat)}">열기</button>
          <button type="button" class="pr-btn pr-btn-xs pr-btn-danger-ghost" data-del-rev="${esc(r.id)}" title="이 모델 복기만 삭제" aria-label="이 모델 복기만 삭제">×</button>
        </div>
      </div>
    `;
    })
    .join('');

  return `
    <article class="pr-hist-card is-slim ${allExcluded ? 'is-excluded' : ''}">
      <div class="pr-hist-slim-top">
        <span class="pr-rank-badge ${rankCls}">#${lead.placement}</span>
        <span class="pr-pill is-${lead.mode}">${lead.mode.toUpperCase()}</span>
        ${renderHistoryRoundPillHtml(lead)}
        <span class="pr-hist-plat">${esc(formatHistoryPlatRoom(lead))}</span>
        <span class="pr-hist-me-pair">
          <strong class="pr-hist-slim-me" title="${esc(lead.seatName)}">${esc(lead.seatName)}</strong>
          <span class="pr-hist-slim-score">${lead.seatScore.toLocaleString()}</span>
        </span>
        ${renderOpponentsStripHtml(lead.opponents)}
        <span class="pr-hist-slim-time" title="${esc(`대국 ${lead.gameDateLabel} · 복기 ${fmtDateShort(latestReviewedAt)}`)}">${esc(lead.gameTimeCompact)}</span>
      </div>
      <div class="pr-hist-slim-bot">
        <div class="pr-hist-chips-wrap">
          <div class="pr-hist-slim-chips" data-hist-chips-scroll="1" data-hscroll-key="hist-chips-${esc(lead.paipuId)}">${modelChipsHtml}</div>
          <span class="pr-hist-chips-fade" aria-hidden="true"></span>
        </div>
        <div class="pr-hist-slim-acts">
          <button type="button" class="pr-btn pr-btn-xs pr-btn-primary" data-open-rev="${esc(lead.id)}" data-open-seat="${esc(lead.seat)}">열기</button>
          <button type="button" class="pr-btn pr-btn-xs pr-hist-exp-btn" data-toggle-hist-detail="1" aria-expanded="false" title="상세 정보 · 삭제">▾</button>
        </div>
      </div>
      <div class="pr-hist-detail">
        <div class="pr-hist-detail-meta">
          <span class="pr-muted">대국 ${esc(lead.gameDateLabel)} · 복기 ${esc(fmtDateShort(latestReviewedAt))} · ${esc(lead.seatWindLabel)} (${esc(scoresStr)})</span>
          <label class="pr-stat-toggle" title="이 대국의 모든 모델 기록 통계 포함 여부 전환">
            <input type="checkbox" data-lib-toggle-stat="${esc(allIds)}" ${allExcluded ? '' : 'checked'} />
            <span>통계 포함</span>
          </label>
        </div>
        <div class="pr-hist-detail-opps pr-muted">상대: ${esc(oppStr)}</div>
        <div class="pr-hist-mlist">${modelRowsHtml}</div>
        <div class="pr-hist-actions">
          ${paipuUrl ? `<button type="button" class="pr-btn pr-btn-xs" data-copy-link="${esc(paipuUrl)}">패보 링크</button>` : ''}
          <button type="button" class="pr-btn pr-btn-xs" data-export-rev="${esc(lead.id)}">JSON</button>
          <button type="button" class="pr-btn pr-btn-xs pr-btn-danger" data-del-rev-group="${esc(allIds)}">전체 삭제</button>
        </div>
      </div>
    </article>
  `;
}

function renderHistoryCard(row: EnrichedReviewRow, _multiCnt: number): string {
  const rankCls = rankBadgeToneClass(row.placement, row.mode);
  const oppStr = row.opponents
    .map((o) => `${o.name}${o.dan ? ` (${o.dan})` : ''} ${o.score.toLocaleString()}`)
    .join(' / ');
  const scoresStr = row.finalScores.map((s) => s.toLocaleString()).join(' · ');

  return `
    <article class="pr-hist-card is-slim ${row.excluded ? 'is-excluded' : ''}">
      <div class="pr-hist-slim-top">
        <span class="pr-rank-badge ${rankCls}">#${row.placement}</span>
        <span class="pr-pill is-${row.mode}">${row.mode.toUpperCase()}</span>
        ${renderHistoryRoundPillHtml(row)}
        <span class="pr-hist-plat">${esc(formatHistoryPlatRoom(row))}</span>
        <span class="pr-hist-me-pair">
          <strong class="pr-hist-slim-me" title="${esc(row.seatName)}">${esc(row.seatName)}</strong>
          <span class="pr-hist-slim-score">${row.seatScore.toLocaleString()}</span>
        </span>
        ${renderOpponentsStripHtml(row.opponents)}
        <span class="pr-hist-slim-time" title="${esc(`대국 ${row.gameDateLabel} · 복기 ${fmtDateShort(row.reviewedAtMs)}`)}">${esc(row.gameTimeCompact)}</span>
      </div>
      <div class="pr-hist-slim-bot">
        <div class="pr-hist-chips-wrap">
          <div class="pr-hist-slim-chips" data-hist-chips-scroll="1" data-hscroll-key="hist-chips-${esc(row.paipuId)}">
            <button type="button" class="pr-hist-mchip is-${esc(row.engine)}${miaiVariantKey(row.modelVersion) ? ` is-miai-${miaiVariantKey(row.modelVersion)}` : ''}" data-open-rev="${esc(row.id)}" data-open-seat="${esc(row.seat)}" title="${esc(shortModelLabel(row.modelVersion))} · 평가 ${fmtNum(row.rating)} · 일치 ${fmtPct(row.matchRate)} · 악수 ${fmtPct(row.badRate)}">
              <span class="pr-hmc-lbl">${renderHistoryModelLabelHtml(row.modelVersion, false)}</span>
              ${row.grade ? gradeBadgeHtml(row.grade, 'xs') : ''}
              <span class="pr-hmc-nums">
                <strong>${fmtNum(row.rating)}</strong>
                ${row.badRate != null ? `<span class="pr-hmc-bad${row.badRate >= 12 ? ' is-high' : ''}">${row.badRate.toFixed(1)}%</span>` : ''}
              </span>
            </button>
            <span class="pr-hist-slim-stat pr-muted">일치 ${fmtPct(row.matchRate)}</span>
          </div>
          <span class="pr-hist-chips-fade" aria-hidden="true"></span>
        </div>
        <div class="pr-hist-slim-acts">
          <button type="button" class="pr-btn pr-btn-xs pr-btn-primary" data-open-rev="${esc(row.id)}" data-open-seat="${esc(row.seat)}">열기</button>
          <button type="button" class="pr-btn pr-btn-xs pr-hist-exp-btn" data-toggle-hist-detail="1" aria-expanded="false" title="상세 정보 · 삭제">▾</button>
        </div>
      </div>
      <div class="pr-hist-detail">
        <div class="pr-hist-detail-meta">
          <span class="pr-muted">대국 ${esc(row.gameDateLabel)} · 복기 ${esc(fmtDateShort(row.reviewedAtMs))} · ${esc(row.seatWindLabel)} (${esc(scoresStr)})</span>
          <label class="pr-stat-toggle" title="기록은 유지하고 통계 포함 여부만 전환">
            <input type="checkbox" data-lib-toggle-stat="${esc(JSON.stringify([row.id]))}" ${row.excluded ? '' : 'checked'} />
            <span>통계 포함</span>
          </label>
        </div>
        <div class="pr-hist-detail-opps pr-muted">상대: ${esc(oppStr)}</div>
        <div class="pr-hist-mrow">
          <span class="pr-pill is-${esc(row.engine)}">${esc(historyBadgeModelLabel(row.modelVersion))}</span>
          <div class="pr-hist-mrow-score">
            ${row.grade ? gradeBadgeHtml(row.grade, 'xs') : ''}
            <strong>${fmtNum(row.rating)}</strong>
            <span class="pr-hist-mrow-bad${(row.badRate ?? 0) >= 12 ? ' is-high' : ''}">악수 <b>${fmtPct(row.badRate)}</b></span>
          </div>
          <span class="pr-muted pr-hist-mrow-meta">일치 ${fmtPct(row.matchRate)} · 대악수 ${fmtPct(row.majorRate)} · 손실 ${fmtNativePerGameLoss(row.nativeLossSum, row.nativeLossKind)}</span>
        </div>
        <div class="pr-hist-actions">
          ${row.paipuUrl ? `<button type="button" class="pr-btn pr-btn-xs" data-copy-link="${esc(row.paipuUrl)}">패보 링크</button>` : ''}
          <button type="button" class="pr-btn pr-btn-xs" data-export-rev="${esc(row.id)}">JSON</button>
          <button type="button" class="pr-btn pr-btn-xs pr-btn-danger" data-del-rev="${esc(row.id)}">삭제</button>
        </div>
      </div>
    </article>
  `;
}

// ---------------------------------------------------------------------------
// holo-tracker-style AI Analytics Page HTML
// ---------------------------------------------------------------------------

function renderTrendSvg(
  points: AiAnalyticsResult['trend'],
  mode: GameMode,
  windowN: number,
): string {
  const shown = windowN > 0 && points.length > windowN ? points.slice(-windowN) : points;
  if (!shown.length) return '';

  const W = 760;
  const H = 180;
  const padX = 36;
  const padTop = 20;
  const padBot = 24;
  const uw = W - padX * 2;
  const uh = H - padTop - padBot;

  const vals = shown.map((p) => p.rating);
  const minV = Math.max(30, Math.floor((Math.min(...vals, 68) - 4) / 5) * 5);
  const maxV = Math.min(100, Math.ceil((Math.max(...vals, 90) + 2) / 5) * 5);
  const span = Math.max(10, maxV - minV);

  const mapX = (i: number) => (shown.length === 1 ? W / 2 : padX + (i / (shown.length - 1)) * uw);
  const mapY = (v: number) => padTop + ((maxV - v) / span) * uh;

  const guides = [maxV, Math.round((maxV + minV) / 2), minV]
    .map((gv) => {
      const y = mapY(gv).toFixed(1);
      return `
        <line x1="${padX}" y1="${y}" x2="${W - padX}" y2="${y}" stroke="var(--border)" stroke-width="1" stroke-dasharray="3 3" />
        <text x="${padX - 6}" y="${y}" text-anchor="end" dominant-baseline="central" fill="var(--text-sub)" font-size="11">${gv}</text>
      `;
    })
    .join('');

  const path = shown
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${mapX(i).toFixed(1)},${mapY(p.rating).toFixed(1)}`)
    .join('');

  const dots = shown
    .map((p, i) => {
      const cx = mapX(i).toFixed(1);
      const cy = mapY(p.rating).toFixed(1);
      const col = placementColor(p.rank, mode);
      return `
        <g class="pr-trend-pt" data-an-open-rev="${esc(p.reviewId)}" data-an-open-seat="${p.seat}" style="cursor:pointer">
          <circle cx="${cx}" cy="${cy}" r="${shown.length > 40 ? 3.5 : 4.8}" fill="${col}" stroke="var(--surface)" stroke-width="1.6">
            <title>${esc(fmtDateDay(p.dateMs))} · #${esc(p.rank)} · AI ${p.rating.toFixed(1)}${p.grade ? ` (${esc(p.grade)})` : ''} · 일치 ${fmtPct(p.matchRate)} · 악수 ${fmtPct(p.badRate)}</title>
          </circle>
        </g>
      `;
    })
    .join('');

  const presets = [10, 30, 50, 0]
    .map((n) => {
      const lbl = n === 0 ? '전체' : `${n}게임`;
      return `<button type="button" class="pr-chip-btn ${windowN === n ? 'is-active' : ''}" data-an-trend-win="${n}">${lbl}</button>`;
    })
    .join('');

  const ranksLegend = (mode === '3p' ? [1, 2, 3] : [1, 2, 3, 4])
    .map(
      (rk) =>
        `<span class="pr-legend-item"><i style="background:${placementColor(rk, mode)}"></i>${rk}위</span>`,
    )
    .join('');

  return `
    <div class="pr-an-box is-trend-box">
      <div class="pr-an-box-head">
        <strong>AI 레이팅 추이 <span class="pr-an-trend-sub">(${shown.length}대국<span class="pr-an-trend-hint"> · 점 클릭 시 복기 열기</span>)</span></strong>
        <div class="pr-chip-row">${presets}</div>
      </div>
      <div class="pr-legend-row">${ranksLegend}</div>
      <svg class="pr-an-trend-svg" viewBox="0 0 ${W} ${H}" width="100%" preserveAspectRatio="xMidYMid meet" style="display:block;overflow:visible">
        ${guides}
        <path d="${path}" fill="none" stroke="var(--pr-primary)" stroke-width="2.2" stroke-linejoin="round" opacity="0.88" />
        ${dots}
      </svg>
    </div>
  `;
}

function renderDualCompareSection(
  comp: ModelComparisonResult,
  availModels: string[],
  mode: GameMode,
): string {
  const optA = availModels
    .map((m) => `<option value="${esc(m)}" ${m === comp.modelA ? 'selected' : ''}>${esc(shortModelLabel(m))}</option>`)
    .join('');
  const optB = availModels
    .map((m) => `<option value="${esc(m)}" ${m === comp.modelB ? 'selected' : ''}>${esc(shortModelLabel(m))}</option>`)
    .join('');

  const fmtDelta = (v: number | null, suffix = '') => {
    if (v === null) return '-';
    const sign = v > 0 ? '+' : '';
    return `${sign}${v.toFixed(1)}${suffix}`;
  };

  let dualSvg = '';
  if (comp.sharedGames.length > 0) {
    const games = comp.sharedGames.slice(-30);
    const W = 740;
    const H = 170;
    const padX = 36;
    const padTop = 20;
    const padBot = 20;
    const uw = W - padX * 2;
    const uh = H - padTop - padBot;
    const vals = games.flatMap((g) => [g.ratingA, g.ratingB]);
    const minV = Math.max(30, Math.floor((Math.min(...vals, 65) - 4) / 5) * 5);
    const maxV = Math.min(100, Math.ceil((Math.max(...vals, 92) + 2) / 5) * 5);
    const span = Math.max(10, maxV - minV);
    const mapX = (i: number) => (games.length === 1 ? W / 2 : padX + (i / (games.length - 1)) * uw);
    const mapY = (v: number) => padTop + ((maxV - v) / span) * uh;
    const pathA = games.map((g, i) => `${i === 0 ? 'M' : 'L'}${mapX(i).toFixed(1)},${mapY(g.ratingA).toFixed(1)}`).join('');
    const pathB = games.map((g, i) => `${i === 0 ? 'M' : 'L'}${mapX(i).toFixed(1)},${mapY(g.ratingB).toFixed(1)}`).join('');
    const dots = games
      .map((g, i) => {
        const cx = mapX(i).toFixed(1);
        const ya = mapY(g.ratingA).toFixed(1);
        const yb = mapY(g.ratingB).toFixed(1);
        return `
          <line x1="${cx}" y1="${ya}" x2="${cx}" y2="${yb}" stroke="var(--border)" stroke-width="1.2" />
          <circle cx="${cx}" cy="${ya}" r="4.2" fill="#3b82f6" stroke="var(--surface)" stroke-width="1.5" data-an-open-rev="${esc(g.reviewIdA)}" data-an-open-seat="${g.seat}" style="cursor:pointer"><title>${esc(shortModelLabel(comp.modelA))}: ${g.ratingA.toFixed(1)}</title></circle>
          <circle cx="${cx}" cy="${yb}" r="4.2" fill="#ec4899" stroke="var(--surface)" stroke-width="1.5" data-an-open-rev="${esc(g.reviewIdB)}" data-an-open-seat="${g.seat}" style="cursor:pointer"><title>${esc(shortModelLabel(comp.modelB))}: ${g.ratingB.toFixed(1)}</title></circle>
        `;
      })
      .join('');
    dualSvg = `
      <div class="pr-an-box" style="margin-top:12px">
        <div class="pr-an-box-head">
          <strong>공통 대국 추이 (${comp.sharedCount}대국)</strong>
          <div class="pr-legend-row" style="margin:0">
            <span class="pr-legend-item"><i style="background:#3b82f6"></i>${esc(shortModelLabel(comp.modelA))}</span>
            <span class="pr-legend-item"><i style="background:#ec4899"></i>${esc(shortModelLabel(comp.modelB))}</span>
          </div>
        </div>
        <svg viewBox="0 0 ${W} ${H}" width="100%" height="170" style="display:block">
          <path d="${pathA}" fill="none" stroke="#3b82f6" stroke-width="2.2" />
          <path d="${pathB}" fill="none" stroke="#ec4899" stroke-width="2.2" />
          ${dots}
        </svg>
      </div>
    `;
  }

  return `
    <div class="pr-an-box">
      <div class="pr-an-box-head">
        <strong>${esc(shortModelLabel(comp.modelA))} × ${esc(shortModelLabel(comp.modelB))} 비교</strong>
        <div class="pr-chip-row">
          <select id="pr-an-cmp-a" class="pr-select pr-select-sm" aria-label="기준 모델 A">${optA}</select>
          <span class="pr-muted">vs</span>
          <select id="pr-an-cmp-b" class="pr-select pr-select-sm" aria-label="비교 모델 B">${optB}</select>
        </div>
      </div>
      <p class="pr-muted" style="font-size:0.82rem;margin:4px 0 12px">
        ${
          comp.sharedCount > 0
            ? `공통 분석 ${comp.sharedCount}대국 직접 비교 (${esc(shortModelLabel(comp.modelA))} 전체 ${comp.countA} / ${esc(shortModelLabel(comp.modelB))} 전체 ${comp.countB})`
            : `공통 대국이 없어 각 모델 전체 통계로 비교 중 (${esc(shortModelLabel(comp.modelA))} ${comp.countA} / ${esc(shortModelLabel(comp.modelB))} ${comp.countB})`
        }
      </p>

      <div class="pr-stat-grid">
        <div class="pr-stat-cell"><span>평균 레이팅 차</span><strong>${fmtDelta(comp.ratingDiff)}</strong></div>
        <div class="pr-stat-cell"><span>일치율 차</span><strong>${fmtDelta(comp.matchDiff, '%')}</strong></div>
        <div class="pr-stat-cell"><span>악수율 차</span><strong>${fmtDelta(comp.badDiff, '%')}</strong></div>
        <div class="pr-stat-cell"><span>평점 상관계수</span><strong>${comp.correlation != null ? comp.correlation.toFixed(3) : '-'}</strong></div>
      </div>

      <div class="pr-lib-table-wrap" style="margin-top:12px">
        <table class="pr-lib-table pr-compact-table">
          <thead>
            <tr>
              <th>지표</th>
              <th>${esc(shortModelLabel(comp.modelA))}</th>
              <th>${esc(shortModelLabel(comp.modelB))}</th>
            </tr>
          </thead>
          <tbody>
            <tr><td>종합 등급</td><td>${gradeBadgeHtml(comp.statsA.overallGrade, 'xs') || '-'}</td><td>${gradeBadgeHtml(comp.statsB.overallGrade, 'xs') || '-'}</td></tr>
            <tr><td>평균 레이팅</td><td><strong>${fmtNum(comp.statsA.avgRating)}</strong></td><td><strong>${fmtNum(comp.statsB.avgRating)}</strong></td></tr>
            <tr><td>일치율</td><td>${fmtPct(comp.statsA.matchRate)}</td><td>${fmtPct(comp.statsB.matchRate)}</td></tr>
            <tr><td>악수율</td><td>${fmtPct(comp.statsA.badRate)}</td><td>${fmtPct(comp.statsB.badRate)}</td></tr>
            <tr><td>대악수율</td><td>${fmtPct(comp.statsA.majorRate)}</td><td>${fmtPct(comp.statsB.majorRate)}</td></tr>
            <tr><td>1판 평균 고유 손실</td><td>${fmtNativePerGameLoss(comp.statsA.nativeLossPerGame, comp.nativeLossKindA)}</td><td>${fmtNativePerGameLoss(comp.statsB.nativeLossPerGame, comp.nativeLossKindB)}</td></tr>
            <tr><td>1타 평균 고유 손실</td><td>${fmtNativeAvgLoss(comp.statsA.avgNativeLoss, comp.nativeLossKindA)}</td><td>${fmtNativeAvgLoss(comp.statsB.avgNativeLoss, comp.nativeLossKindB)}</td></tr>
          </tbody>
        </table>
      </div>
      ${renderEvUnitGuideHtml(mode, undefined, comp.nativeLossKindA !== comp.nativeLossKindB)}
    </div>
    ${dualSvg}
  `;
}

export function renderAnalyticsViewHtml(args: {
  data: AiAnalyticsResult;
  mode: GameMode;
  compareActive: boolean;
  platform: 'all' | PlatformId;
  month: string;
  dateFrom: string;
  dateTo: string;
  roundLength: RoundLengthFilter;
  onlyMine: boolean;
  hasNicknames: boolean;
  availableMonths: { month: string; count: number }[];
  platformCounts: Record<PlatformId, number>;
  trendWindow: number;
  bdSortKey: string;
  bdSortDir: 'asc' | 'desc';
  divTab: 'confident' | 'risky';
  paipuModelCounts?: Map<string, number>;
  overviewDash?: LibraryDashboard;
  filtersOpen?: boolean;
  defaultStatsMode?: 'recent' | 'most' | '4p' | '3p';
}): string {
  const {
    data,
    mode,
    compareActive,
    platform,
    month,
    dateFrom,
    dateTo,
    roundLength,
    onlyMine,
    hasNicknames,
    availableMonths,
    platformCounts,
    trendWindow,
    bdSortKey,
    bdSortDir,
    divTab,
    filtersOpen = false,
    defaultStatsMode = 'recent',
  } = args;

  const modelPills = data.availableModels
    .map(
      (m) => `
      <button type="button" class="pr-chip-btn ${!compareActive && data.modelVersion === m.modelVersion ? 'is-active' : ''}" data-an-model="${esc(m.modelVersion)}">
        ${esc(shortModelLabel(m.modelVersion))}
        ${m.avgRating != null ? `<strong>${m.avgRating.toFixed(1)}</strong>` : ''}
        <span>${m.count}</span>
      </button>
    `,
    )
    .join('');

  const comparePill =
    data.availableModels.length >= 2
      ? `<button type="button" class="pr-chip-btn ${compareActive ? 'is-active' : ''}" data-an-model="__compare__">비교 ⇄</button>`
      : '';

  const platformChips = PLATFORM_ORDER.filter((p) => platformCounts[p] > 0)
    .map(
      (p) => `
      <button type="button" class="pr-chip-btn ${platform === p ? 'is-active' : ''}" data-an-platform="${p}">
        ${esc(PLATFORM_LABELS[p])} <span>${platformCounts[p]}</span>
      </button>
    `,
    )
    .join('');

  const activeAnFilterCnt =
    (month ? 1 : 0) +
    (dateFrom || dateTo ? 1 : 0) +
    (roundLength !== 'all' ? 1 : 0) +
    (onlyMine ? 1 : 0) +
    (platform !== 'all' ? 1 : 0);

  const filterBar = `
    <div class="pr-an-top-ctrl">
      <div class="pr-an-slim-bar">
        <div class="seg" role="tablist" aria-label="분석 모드">
          <button type="button" class="seg-btn ${mode === '4p' ? 'active' : ''}" data-an-mode="4p">4인</button>
          <button type="button" class="seg-btn ${mode === '3p' ? 'active' : ''}" data-an-mode="3p">3인</button>
        </div>
        ${data.kpi.games > 0 ? `<span class="pr-an-meta-pill">${data.kpi.games}대국 · ${data.kpi.decisions.toLocaleString()}판단</span>` : ''}
        <button type="button" class="pr-btn pr-btn-sm pr-lib-filter-tog${activeAnFilterCnt > 0 ? ' is-active' : ''}" id="pr-an-toggle-filters" aria-expanded="${filtersOpen ? 'true' : 'false'}">
          필터${activeAnFilterCnt > 0 ? ` (${activeAnFilterCnt})` : ''} ${filtersOpen ? '▴' : '▾'}
        </button>
      </div>
      ${
        modelPills || comparePill
          ? `<div class="pr-an-model-strip" data-hscroll-key="an-model-strip-${mode}"><div class="pr-chip-row is-nowrap">${modelPills}${comparePill}</div></div>`
          : ''
      }
      ${
        filtersOpen
          ? `
        <div class="pr-lib-toolbar pr-an-filter-drawer">
          <div class="pr-lib-toolbar-row">
            <select id="pr-an-month" class="pr-select pr-select-sm" aria-label="월별 필터">
              <option value="">전체 기간</option>
              ${availableMonths
                .map(
                  (m) =>
                    `<option value="${esc(m.month)}" ${month === m.month ? 'selected' : ''}>${esc(m.month)} (${m.count})</option>`,
                )
                .join('')}
            </select>
            <div class="pr-date-range">
              <input type="date" id="pr-an-from" class="pr-input pr-input-xs" aria-label="시작일" value="${esc(dateFrom)}" />
              <span class="pr-muted">–</span>
              <input type="date" id="pr-an-to" class="pr-input pr-input-xs" aria-label="종료일" value="${esc(dateTo)}" />
            </div>
          </div>
          <div class="pr-lib-toolbar-row">
            <div class="pr-chip-row">
              <button type="button" class="pr-chip-btn ${roundLength === 'east' ? 'is-active' : ''}" data-an-len="east">동풍전</button>
              <button type="button" class="pr-chip-btn ${roundLength === 'hanchan' ? 'is-active' : ''}" data-an-len="hanchan">반장전</button>
              ${
                hasNicknames
                  ? `<button type="button" class="pr-chip-btn ${onlyMine ? 'is-active' : ''}" id="pr-an-only-mine">내 닉네임만</button>`
                  : ''
              }
            </div>
            ${platformChips ? `<div class="pr-chip-row">${platformChips}</div>` : ''}
          </div>
          <div class="pr-lib-toolbar-row">
            <span class="pr-muted" style="font-size:0.78rem;white-space:nowrap">기본 종목</span>
            <div class="pr-chip-row">
              <button type="button" class="pr-chip-btn ${defaultStatsMode === 'recent' ? 'is-active' : ''}" data-an-default-mode="recent">최근 복기</button>
              <button type="button" class="pr-chip-btn ${defaultStatsMode === 'most' ? 'is-active' : ''}" data-an-default-mode="most">기록 많은 종목</button>
              <button type="button" class="pr-chip-btn ${defaultStatsMode === '4p' ? 'is-active' : ''}" data-an-default-mode="4p">4인 고정</button>
              <button type="button" class="pr-chip-btn ${defaultStatsMode === '3p' ? 'is-active' : ''}" data-an-default-mode="3p">3인 고정</button>
            </div>
          </div>
        </div>
      `
          : ''
      }
    </div>
  `;

  if (compareActive && data.comparison) {
    return `
      <section class="pr-card pr-an-card">
        ${filterBar}
        ${renderDualCompareSection(
          data.comparison,
          data.availableModels.map((m) => m.modelVersion),
          mode,
        )}
      </section>
    `;
  }

  if (data.kpi.games === 0) {
    return `
      <section class="pr-card pr-an-card">
        ${filterBar}
        <div class="pr-empty">
          선택한 조건(${mode === '3p' ? '3인 마작' : '4인 마작'})의 복기 기록이 없습니다.<br/>
          필터를 완화하거나 [새 복기] 탭에서 패보를 분석해 보세요.
        </div>
      </section>
    `;
  }

  const k = data.kpi;
  const st = data.style;
  const lossMeta = nativeLossMeta(data.nativeLossKind);
  const ranks = mode === '3p' ? [1, 2, 3] : [1, 2, 3, 4];

  const byRankCards = ranks
    .map((rk) => {
      const d = data.byRank[rk];
      const diff =
        d.avgRating != null && k.avgRating != null ? d.avgRating - k.avgRating : null;
      const diffStr =
        diff != null
          ? `<span class="${diff >= 0 ? 'pr-pos' : 'pr-neg'}" style="font-size:0.78rem">${diff >= 0 ? '+' : ''}${diff.toFixed(1)}</span>`
          : '';
      return `
        <div class="pr-an-rank-card">
          <div class="pr-an-rank-top">
            <span class="pr-rank-badge ${rankBadgeToneClass(rk, mode)}">${rk}위</span>
            <span class="pr-muted">${d.games}대국</span>
            <strong style="margin-left:auto">${fmtNum(d.avgRating)} ${diffStr}</strong>
          </div>
          ${
            d.games > 0
              ? `
            <div class="pr-an-rank-kv">
              <span>일치 <b>${fmtPct(d.matchRate)}</b></span>
              <span>악수 <b class="${(d.badRate ?? 0) >= 12 ? 'pr-neg' : ''}">${fmtPct(d.badRate)}</b></span>
              <span>대악수 <b class="${(d.majorRate ?? 0) >= 4 ? 'pr-neg' : ''}">${fmtPct(d.majorRate)}</b></span>
              <span>1판 손실 <b>${fmtNativePerGameLoss(d.nativeLossPerGame, data.nativeLossKind)}</b></span>
            </div>
          `
              : `<div class="pr-muted" style="font-size:0.8rem">기록 없음</div>`
          }
        </div>
      `;
    })
    .join('');

  const tendLabel = (t: 'aggressive' | 'passive' | 'balanced', kind: 'riichi' | 'call') => {
    if (t === 'aggressive') return kind === 'riichi' ? '리치 적극적' : '후로 적극적';
    if (t === 'passive') return kind === 'riichi' ? '리치 신중' : '멘젠 지향';
    return 'AI와 균형';
  };

  const histKeys = ['<70', '70-75', '75-80', '80-85', '85-90', '90-95', '95+'];
  const maxHist = Math.max(1, ...histKeys.map((hk) => data.histogram[hk] || 0));

  const bdRows: { label: string; d: BreakdownBucketStats }[] = [
    { label: '타패', d: data.breakdown.byCategory.discard },
    { label: '울기 · 후로', d: data.breakdown.byCategory.call },
    { label: '리치 판단', d: data.breakdown.byCategory.riichi },
    ...(mode === '3p' ? [{ label: '북빼기', d: data.breakdown.byCategory.kita }] : []),
    { label: '피리치시 (리치 대응)', d: data.breakdown.bySituation.facing_riichi },
    { label: '초반 (~6순)', d: data.breakdown.byStage.early },
    { label: '중반 (7~12순)', d: data.breakdown.byStage.mid },
    { label: '종반 (13순+)', d: data.breakdown.byStage.late },
    { label: '오야 (친)', d: data.breakdown.bySituation.oya },
    { label: '자 (자)', d: data.breakdown.bySituation.ko },
    { label: '오라스', d: data.breakdown.bySituation.all_last },
  ].filter((r) => r.d && r.d.decisions > 0);

  const sortedBd =
    bdSortKey === 'default'
      ? bdRows
      : [...bdRows].sort((a, b) => {
          const getVal = (row: BreakdownBucketStats) => {
            const v = (row as unknown as Record<string, number | null>)[bdSortKey];
            return v == null ? -Infinity : Number(v);
          };
          return (getVal(a.d) - getVal(b.d)) * (bdSortDir === 'asc' ? 1 : -1);
        });

  const bdCols = [
    { key: 'default', label: '구분' },
    { key: 'decisions', label: '판단' },
    { key: 'rating', label: '레이팅' },
    { key: 'matchRate', label: '일치율' },
    { key: 'badRate', label: '악수율' },
    { key: 'majorRate', label: '대악수율' },
    { key: 'avgNativeLoss', label: lossMeta.colLabel },
  ];

  const divList = divTab === 'risky' ? data.riskyDiscards : data.topBlunders;
  const divRowsHtml = divList.length
    ? `
      <div class="pr-lib-table-wrap">
        <table class="pr-lib-table pr-compact-table pr-div-table">
          <thead>
            <tr>
              <th class="pr-div-col-date">날짜 · 플랫폼</th>
              <th class="pr-div-col-round">국 · 순</th>
              <th class="pr-div-col-moves">실제 → AI</th>
              <th class="pr-div-col-sev">등급</th>
              <th class="pr-div-col-loss">${esc(lossMeta.divColLabel)}</th>
              ${divTab === 'risky' ? '<th class="pr-div-col-risk">방총 확률</th>' : ''}
              <th class="pr-div-col-act"></th>
            </tr>
          </thead>
          <tbody>
            ${divList
              .map((b) => {
                const sevLbl =
                  b.severity === 'critical'
                    ? b.ledToDealIn
                      ? '치명 · 방총'
                      : '치명적'
                    : b.severity === 'major'
                      ? '대악수'
                      : '악수';
                const riskCell =
                  divTab === 'risky'
                    ? `<td class="pr-div-col-risk">${
                        b.actualDealIn != null
                          ? `<strong class="${b.actualDealIn >= 0.15 ? 'pr-neg' : ''}">${Math.round(b.actualDealIn * 100)}%</strong> → ${b.bestDealIn != null ? `${Math.round(b.bestDealIn * 100)}%` : '-'}`
                          : b.ledToDealIn
                            ? '<span class="pr-sev-pill is-critical">방총</span>'
                            : '-'
                      }</td>`
                    : '';
                return `
                  <tr>
                    <td class="pr-muted pr-div-col-date">${esc(fmtDateDay(b.dateMs))} · ${esc(PLATFORM_LABELS[b.platform])}</td>
                    <td class="pr-div-col-round"><strong>${esc(formatRoundLabel(b.roundNo, b.honba))}</strong> ${esc(b.turn)}순</td>
                    <td class="pr-div-col-moves"><div class="pr-div-moves">${renderActionChipInline(b.actual)} <span class="pr-muted">→</span> ${renderActionChipInline(b.best)}</div></td>
                    <td class="pr-div-col-sev"><span class="pr-sev-pill is-${b.severity}">${sevLbl}</span></td>
                    <td class="pr-neg pr-div-col-loss" title="${esc(lossMeta.unitHint)}"><strong>${fmtNativeMoveLoss(b.nativeLoss, b.nativeLossKind)}</strong></td>
                    ${riskCell}
                    <td class="pr-div-col-act">
                      <button type="button" class="pr-btn pr-btn-sm" data-an-jump-rev="${esc(b.reviewId)}" data-an-jump-seat="${esc(b.seat)}" data-an-jump-r="${esc(b.roundIdx)}" data-an-jump-s="${esc(b.stepIdx)}">열기</button>
                    </td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    `
    : `<div class="pr-muted" style="padding:12px 0;font-size:0.86rem">해당하는 장면이 없습니다.</div>`;

  const isMiaiView = data.nativeLossKind === 'miai_pt';
  return `
    <section class="pr-card pr-an-card">
      ${filterBar}

      <div class="pr-an-kpi-grid">
        <div class="pr-an-kpi">
          <span>종합 등급</span>
          <div class="pr-an-kpi-grade">${k.overallGrade ? gradeBadgeHtml(k.overallGrade, 'sm') : '<strong>-</strong>'}</div>
          <small>${k.games}게임 · ${k.decisions.toLocaleString()}</small>
        </div>
        <div class="pr-an-kpi">
          <span class="pr-an-kpi-lbl">${isMiaiView ? '어그리먼트' : '평균 레이팅'}${isMiaiView ? `<button type="button" class="pr-help-q-btn is-xs" data-miai-metric-help="agreement" aria-label="어그리먼트 설명">?</button>` : ''}</span>
          <strong class="${(k.avgRating ?? 0) >= 85 ? 'pr-pos' : (k.avgRating ?? 100) < 75 ? 'pr-neg' : ''}">${isMiaiView ? fmtPct(k.avgRating, 1) : fmtNum(k.avgRating, 1)}</strong>
        </div>
        <div class="pr-an-kpi">
          <span>일치율</span>
          <strong>${fmtPct(k.matchRate)}</strong>
        </div>
        <div class="pr-an-kpi">
          <span class="pr-an-kpi-lbl">악수율${isMiaiView ? `<button type="button" class="pr-help-q-btn is-xs" data-miai-metric-help="blunder" aria-label="악수율 설명">?</button>` : ''}</span>
          <strong class="pr-neg">${fmtPct(k.badRate)}</strong>
          <small>게임당 ${fmtNum(k.blundersPerGame, 2)}회</small>
        </div>
        <div class="pr-an-kpi">
          <span>대악수율</span>
          <strong class="pr-neg">${fmtPct(k.majorRate)}</strong>
          <small>치명 ${fmtPct(k.criticalRate)}</small>
        </div>
        <div class="pr-an-kpi" title="${esc(lossMeta.unitHint)}">
          <span>${esc(lossMeta.perGameLabel)}</span>
          <strong class="pr-neg">${fmtNativePerGameLoss(k.nativeLossPerGame, data.nativeLossKind)}</strong>
          <small>${k.games}대국 평균</small>
        </div>
        <div class="pr-an-kpi" title="${esc(lossMeta.unitHint)}">
          <span>${esc(lossMeta.kpiLabel)}</span>
          <strong>${fmtNativeAvgLoss(k.avgNativeLoss, data.nativeLossKind)}</strong>
          <small>최대 ${fmtNativeMoveLoss(k.worstNativeLoss, data.nativeLossKind)}</small>
        </div>
      </div>

      ${renderEvUnitGuideHtml(mode, data.nativeLossKind, false)}

      ${renderTrendSvg(data.trend, mode, trendWindow)}

      <div class="pr-an-box">
        <div class="pr-an-box-head"><strong>착순별 AI 정확도</strong></div>
        <div class="pr-an-rank-grid cols-${ranks.length}">${byRankCards}</div>
      </div>

      <div class="pr-an-box">
        <div class="pr-an-box-head"><strong>경향 · 같은 국면에서 ${esc(shortModelLabel(data.modelVersion))} 비교</strong></div>
        <div class="pr-an-style-grid">
          <div class="pr-an-style-card">
            <div class="pr-an-style-top">
              <strong>리치할 수 있을 때 <small class="pr-muted">(${st.riichiOpps}회)</small></strong>
              <span class="pr-pill">${tendLabel(st.riichiTendency, 'riichi')}</span>
            </div>
            <div class="pr-lean-bars">
              <div class="pr-lean-row"><span>플레이어</span><div class="pr-lean-track"><i class="is-me" style="width:${st.riichiActualRate ?? 0}%"></i></div><b>${fmtPct(st.riichiActualRate)}</b></div>
              <div class="pr-lean-row"><span>AI</span><div class="pr-lean-track"><i class="is-ai" style="width:${st.riichiAiRate ?? 0}%"></i></div><b>${fmtPct(st.riichiAiRate)}</b></div>
            </div>
            <div class="pr-muted" style="font-size:0.78rem">과잉 리치 악수 ${st.overRiichis} · 다마 악수 ${st.underRiichis}</div>
          </div>

          <div class="pr-an-style-card">
            <div class="pr-an-style-top">
              <strong>울 수 있을 때 <small class="pr-muted">(${st.callOpps}회)</small></strong>
              <span class="pr-pill">${tendLabel(st.callTendency, 'call')}</span>
            </div>
            <div class="pr-lean-bars">
              <div class="pr-lean-row"><span>플레이어</span><div class="pr-lean-track"><i class="is-me" style="width:${st.callActualRate ?? 0}%"></i></div><b>${fmtPct(st.callActualRate)}</b></div>
              <div class="pr-lean-row"><span>AI</span><div class="pr-lean-track"><i class="is-ai" style="width:${st.callAiRate ?? 0}%"></i></div><b>${fmtPct(st.callAiRate)}</b></div>
            </div>
            <div class="pr-muted" style="font-size:0.78rem">과잉 후로 악수 ${st.overCalls} · 스킵 악수 ${st.underCalls}</div>
          </div>

          <div class="pr-an-style-card">
            <div class="pr-an-style-top">
              <strong>방총으로 이어진 악수</strong>
              <strong class="${st.dealInBlunders > 0 ? 'pr-neg' : ''}">${st.dealInBlunders}회${st.dealInBlunderRate != null ? ` · ${fmtPct(st.dealInBlunderRate)}` : ''}</strong>
            </div>
            ${
              st.dealInBlunderItems.length > 0
                ? `<div class="pr-an-bestworst">
                    ${st.dealInBlunderItems
                      .slice(0, 2)
                      .map(
                        (di) =>
                          `<button type="button" class="pr-link-row" data-an-jump-rev="${esc(di.reviewId)}" data-an-jump-seat="${di.seat}" data-an-jump-r="${di.roundIdx}" data-an-jump-s="${di.stepIdx}"><span>${esc(formatRoundLabel(di.roundNo, di.honba))} ${di.turn}순</span><strong class="pr-neg">${esc(fmtDateDay(di.dateMs))} →</strong></button>`,
                      )
                      .join('')}
                  </div>`
                : `<div class="pr-muted" style="font-size:0.78rem">방총으로 이어진 악수가 없어요.</div>`
            }
            <div class="pr-muted" style="font-size:0.76rem">악수 직후 바로 방총된 장면 · 누르면 해당 순으로 이동</div>
          </div>

          <div class="pr-an-style-card">
            <div class="pr-an-style-top">
              <strong>최고 · 최저 AI 레이팅</strong>
            </div>
            <div class="pr-an-bestworst">
              ${
                st.bestGame
                  ? `<button type="button" class="pr-link-row" data-an-open-rev="${esc(st.bestGame.reviewId)}" data-an-open-seat="${st.bestGame.seat}"><span>최고 대국</span><strong class="pr-pos">#${st.bestGame.rank} · ${st.bestGame.rating.toFixed(1)} · ${esc(fmtDateDay(st.bestGame.dateMs))}</strong></button>`
                  : ''
              }
              ${
                st.worstGame
                  ? `<button type="button" class="pr-link-row" data-an-open-rev="${esc(st.worstGame.reviewId)}" data-an-open-seat="${st.worstGame.seat}"><span>최저 대국</span><strong class="pr-neg">#${st.worstGame.rank} · ${st.worstGame.rating.toFixed(1)} · ${esc(fmtDateDay(st.worstGame.dateMs))}</strong></button>`
                  : ''
              }
            </div>
          </div>
        </div>
      </div>

      <div class="pr-an-box">
        <div class="pr-an-box-head"><strong>레이팅 분포</strong></div>
        <div class="pr-hist-bars">
          ${histKeys
            .map((hk) => {
              const cnt = data.histogram[hk] || 0;
              const h = Math.round((cnt / maxHist) * 68);
              return `
                <div class="pr-hist-col">
                  <span class="pr-hist-cnt">${cnt || ''}</span>
                  <div class="pr-hist-bar" style="height:${Math.max(cnt > 0 ? 4 : 0, h)}px"></div>
                  <span class="pr-hist-lbl">${hk}</span>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>

      <div class="pr-an-box">
        <div class="pr-an-box-head">
          <strong>상황별 · 행동별 AI 정확도 분해</strong>
          <span class="pr-muted" style="font-size:0.78rem">열 클릭으로 정렬</span>
        </div>
        <div class="pr-lib-table-wrap">
          <table class="pr-lib-table pr-compact-table">
            <thead>
              <tr>
                ${bdCols
                  .map((c) => {
                    const isAct = bdSortKey === c.key && c.key !== 'default';
                    const arrow = isAct ? (bdSortDir === 'asc' ? ' ▲' : ' ▼') : '';
                    return `<th class="pr-th-sort ${isAct ? 'is-sorted' : ''}" data-an-bd-sort="${c.key}">${c.label}${arrow}</th>`;
                  })
                  .join('')}
              </tr>
            </thead>
            <tbody>
              ${sortedBd
                .map(
                  (r) => `
                <tr>
                  <td><strong>${esc(r.label)}</strong></td>
                  <td>${r.d.decisions.toLocaleString()}</td>
                  <td><strong>${fmtNum(r.d.rating)}</strong></td>
                  <td>${fmtPct(r.d.matchRate)}</td>
                  <td class="${(r.d.badRate ?? 0) >= 12 ? 'pr-neg' : ''}">${fmtPct(r.d.badRate)}</td>
                  <td class="${(r.d.majorRate ?? 0) >= 4 ? 'pr-neg' : ''}">${fmtPct(r.d.majorRate)}</td>
                  <td title="${esc(lossMeta.unitHint)}">${fmtNativeAvgLoss(r.d.avgNativeLoss, data.nativeLossKind)}</td>
                </tr>
              `,
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>

      <div class="pr-an-box">
        <div class="pr-an-box-head">
          <strong>AI와 갈린 수</strong>
          <div class="seg" role="tablist">
            <button type="button" class="seg-btn ${divTab === 'confident' ? 'active' : ''}" data-an-div-tab="confident">큰 손실 (${data.topBlunders.length})</button>
            <button type="button" class="seg-btn ${divTab === 'risky' ? 'active' : ''}" data-an-div-tab="risky">위험했던 타패 (${data.riskyDiscards.length})</button>
          </div>
        </div>
        ${divRowsHtml}
      </div>

      <details class="pr-fold" style="margin-top:12px">
        <summary>플레이 스타일 (${mode === '3p' ? '3인 마작' : '4인 마작'})</summary>
        ${renderPlayStyleBody(data.playStyle)}
      </details>

      ${
        args.overviewDash
          ? (() => {
              const od = args.overviewDash;
              const modeStripsHtml =
                (od.byMode['4p'].games > 0 ? renderModeStatStrip('4인 마작', '4p', od.byMode['4p']) : '') +
                (od.byMode['3p'].games > 0 ? renderModeStatStrip('3인 마작', '3p', od.byMode['3p']) : '');
              const byModelTblHtml = od.byModel.length
                ? `
                  <div class="pr-lib-table-wrap" style="margin-top:10px">
                    <table class="pr-lib-table pr-compact-table">
                      <thead>
                        <tr>
                          <th>모델</th>
                          <th>모드</th>
                          <th>대국 수</th>
                          <th>등급</th>
                          <th>평균 평가</th>
                          <th>일치율</th>
                          <th>악수율</th>
                          <th>대악수율</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${od.byModel
                          .map(
                            (m) => `
                          <tr>
                            <td><strong>${esc(shortModelLabel(m.modelVersion))}</strong></td>
                            <td><span class="pr-pill is-${m.mode}">${m.mode.toUpperCase()}</span></td>
                            <td>${m.games}</td>
                            <td>${m.overallGrade ? gradeBadgeHtml(m.overallGrade, 'xs') : '-'}</td>
                            <td><strong>${fmtNum(m.avgRating)}</strong></td>
                            <td>${fmtPct(m.matchRate)}</td>
                            <td class="${(m.badRate ?? 0) >= 12 ? 'pr-neg' : ''}">${fmtPct(m.badRate)}</td>
                            <td class="${(m.majorRate ?? 0) >= 4 ? 'pr-neg' : ''}">${fmtPct(m.majorRate)}</td>
                          </tr>
                        `,
                          )
                          .join('')}
                      </tbody>
                    </table>
                  </div>
                `
                : '';
              const weaknessFoldHtml = od.weaknessByModel.length
                ? `
                  <details class="pr-fold" style="margin-top:10px">
                    <summary>자주 틀리는 부분 · 클릭 시 해당 유형 퀴즈 (${od.weaknessByModel.length}모델)</summary>
                    <div class="pr-weakness-rows" style="margin-top:8px">
                      ${od.weaknessByModel
                        .map(
                          (w) => `
                        <div class="pr-weakness-row">
                          <span class="pr-weakness-lbl">${esc(shortModelLabel(w.modelVersion))} · ${w.mode === '3p' ? '3인' : '4인'} · ${w.games}대국</span>
                          <div class="pr-weakness-btns">
                            <button type="button" class="pr-chip-btn" data-drill-model="${esc(w.modelVersion)}" data-drill-mode="${w.mode}" data-drill-cat="discard" ${w.discard === 0 ? 'disabled' : ''}>타패 <span>${w.discard}</span></button>
                            <button type="button" class="pr-chip-btn" data-drill-model="${esc(w.modelVersion)}" data-drill-mode="${w.mode}" data-drill-cat="riichi" ${w.riichi === 0 ? 'disabled' : ''}>리치 <span>${w.riichi}</span></button>
                            <button type="button" class="pr-chip-btn" data-drill-model="${esc(w.modelVersion)}" data-drill-mode="${w.mode}" data-drill-cat="call" ${w.call === 0 ? 'disabled' : ''}>울기 <span>${w.call}</span></button>
                          </div>
                        </div>
                      `,
                        )
                        .join('')}
                    </div>
                  </details>
                `
                : '';
              return `
                ${
                  modeStripsHtml || byModelTblHtml
                    ? `
                  <details class="pr-fold" style="margin-top:10px">
                    <summary>4인 · 3인 전체 요약 & 모델별 통계</summary>
                    <div style="margin-top:8px">
                      ${modeStripsHtml}
                      ${od.excludedCount > 0 ? `<p class="pr-muted" style="font-size:0.78rem;margin:6px 0 0">통계 제외 토글된 ${od.excludedCount}건은 집계에서 빠집니다.</p>` : ''}
                      ${byModelTblHtml}
                    </div>
                  </details>
                `
                    : ''
                }
                ${weaknessFoldHtml}
              `;
            })()
          : ''
      }

      <div class="pr-an-box" style="margin-top:16px">
        <div class="pr-an-box-head">
          <strong>자세한 기록 요약 (${data.rows.length}대국)</strong>
          <div style="display:inline-flex;align-items:center;gap:8px">
            <span class="pr-muted" style="font-size:0.8rem">현재 분석 조건에 포함된 대국 목록</span>
            <button type="button" class="pr-btn pr-btn-sm" id="pr-an-export-csv" ${data.rows.length === 0 ? 'disabled' : ''}>CSV</button>
          </div>
        </div>
        <div class="pr-lib-list" style="margin-top:10px">
          ${data.rows
            .map((r) => renderHistoryCard(r, args.paipuModelCounts?.get(r.paipuId) || 1))
            .join('')}
        </div>
      </div>
    </section>
  `;
}
