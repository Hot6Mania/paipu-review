/**
 * High-legibility First-Visit Onboarding Guide Modal, Built-in 10-second Sample Review Demo,
 * and iOS Safari PWA ("Add to Home Screen") installation guide.
 */

import { summarizeReviewSeats } from '../engines/summary.ts';
import type { ReviewResultV1 } from '../engines/types.ts';
import { isNativeApp } from '../native/androidBridge.ts';
import { getSavedLang, translateDomTree } from './i18n.ts';

const ONBOARDING_SEEN_KEY = 'pr_onboarding_seen_v1';
const IOS_PWA_DISMISSED_KEY = 'pr_ios_pwa_tip_dismissed_v1';

export function hasSeenOnboardingGuide(): boolean {
  try {
    return localStorage.getItem(ONBOARDING_SEEN_KEY) === '1';
  } catch {
    return true;
  }
}

export function markOnboardingGuideSeen(): void {
  try {
    localStorage.setItem(ONBOARDING_SEEN_KEY, '1');
  } catch {
    // ignore
  }
}

export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const iOS = /iPad|iPhone|iPod/i.test(ua);
  const iPadOs = navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1;
  return iOS || iPadOs;
}

export function isRunningStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return (
    Boolean(nav.standalone) ||
    Boolean(window.matchMedia?.('(display-mode: standalone)').matches)
  );
}

export function shouldShowIosPwaInlineBanner(): boolean {
  if (isNativeApp() || !isIosDevice() || isRunningStandalonePwa()) return false;
  try {
    return localStorage.getItem(IOS_PWA_DISMISSED_KEY) !== '1';
  } catch {
    return false;
  }
}

export function dismissIosPwaInlineBanner(): void {
  try {
    localStorage.setItem(IOS_PWA_DISMISSED_KEY, '1');
  } catch {
    // ignore
  }
}

export interface LoadedDemoSample {
  primary: ReviewResultV1;
  companions: ReviewResultV1[];
  focusSeat: number;
  initialRoundIdx: number;
  initialStepIdx: number;
}

let cachedRawDemoBundle: LoadedDemoSample | null = null;

function localizeSampleReview(rev: ReviewResultV1, focusSeat = 0): ReviewResultV1 {
  const lang = getSavedLang();
  const pick = <T,>(ko: T, ja: T, en: T, zhTw: T): T =>
    lang === 'ja' ? ja : lang === 'en' ? en : lang === 'zh-tw' ? zhTw : ko;
  const relNames = [
    pick('나', '自分', 'Me', '我'),
    pick('하가', '下家', 'Right', '下家'),
    pick('대면', '対面', 'Across', '對家'),
    pick('상가', '上家', 'Left', '上家'),
  ];
  const baseSeat = ((Math.trunc(focusSeat) % 4) + 4) % 4;
  const seatNames = Array.from({ length: 4 }, (_, s) => relNames[(s - baseSeat + 4) % 4]);
  const out = structuredClone(rev);
  out.source_name = pick('샘플 체험 패보 · 4인 반장전', 'サンプル牌譜・四麻半荘', 'Sample Log · 4P Hanchan', '範例牌譜・四麻半莊');
  out.rule_disp = pick('4인 반장전 · 샘플 체험', '四麻半荘・サンプル体験', '4P Hanchan · Sample Demo', '四麻半莊・範例體驗');
  out.title_disp = pick('샘플 체험 · 4인 반장전', 'サンプル体験・四麻半荘', 'Sample Review · 4P Hanchan', '範例體驗・四麻半莊');
  out.seats = seatNames.map((nickname, seat_id) => ({ seat_id, nickname }));
  if (out.seat_summaries && typeof out.seat_summaries === 'object') {
    for (const [k, s] of Object.entries(out.seat_summaries)) {
      const idx = Number(k);
      if (s && typeof s === 'object' && idx >= 0 && idx < seatNames.length) {
        (s as { nickname?: string }).nickname = seatNames[idx];
      }
    }
  }
  return out;
}

/**
 * Loads the anonymized real full 4P Hanchan game (Miai B + Epsilon Prism + PxR multi-AI)
 * from `/demo-sample.json` so first-time visitors experience authentic real-match
 * decisions, blunders, and consensus comparison with zero personal data.
 */
export async function loadDemoSampleReview(): Promise<LoadedDemoSample> {
  try {
    if (!cachedRawDemoBundle) {
      const base = (import.meta.env?.BASE_URL || '/').replace(/\/?$/, '/');
      const res = await fetch(`${base}demo-sample.json`, { cache: 'force-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as LoadedDemoSample;
      if (!json?.primary?.rounds?.length) throw new Error('Invalid sample payload');
      cachedRawDemoBundle = json;
    }
    const focusSeat = cachedRawDemoBundle.focusSeat ?? 0;
    const primary = localizeSampleReview(cachedRawDemoBundle.primary, focusSeat);
    const companions = (cachedRawDemoBundle.companions || []).map((c) => {
      const loc = localizeSampleReview(c, focusSeat);
      // Re-attach deduplicated round events from primary
      if (Array.isArray(loc.rounds) && Array.isArray(primary.rounds)) {
        loc.rounds.forEach((rd, idx) => {
          if ((!rd.events || !rd.events.length) && primary.rounds[idx]?.events?.length) {
            rd.events = primary.rounds[idx].events;
          }
        });
      }
      return loc;
    });
    return {
      primary,
      companions,
      focusSeat,
      initialRoundIdx: cachedRawDemoBundle.initialRoundIdx ?? 0,
      initialStepIdx: cachedRawDemoBundle.initialStepIdx ?? 0,
    };
  } catch {
    return {
      primary: buildDemoSampleReview(),
      companions: [],
      focusSeat: 0,
      initialRoundIdx: 0,
      initialStepIdx: 10,
    };
  }
}

/**
 * Synchronous lightweight fallback sample review (also used in unit tests).
 */
export function buildDemoSampleReview(): ReviewResultV1 {
  const lang = getSavedLang();
  const pick = <T,>(ko: T, ja: T, en: T, zhTw: T): T =>
    lang === 'ja' ? ja : lang === 'en' ? en : lang === 'zh-tw' ? zhTw : ko;
  const events = [
    {
      type: 'start_kyoku',
      bakaze: 'E',
      kyoku: 1,
      honba: 0,
      kyotaku: 0,
      oya: 0,
      dora_marker: '4p',
      scores: [25000, 25000, 25000, 25000],
      tehais: [
        ['2m', '3m', '4m', '5pr', '6p', '7p', '3s', '4s', '7s', '8s', 'E', 'E', 'N'],
        ['1m', '1m', '5m', '6m', '2p', '3p', '8p', '9p', '1s', '2s', '6s', 'P', 'F'],
        ['1p', '2p', '3p', '4m', '5m', '6m', '2s', '3s', '4s', '8s', '9s', 'S', 'C'],
        ['1m', '9m', '1p', '9p', '1s', '9s', '5m', '5s', '6s', '7p', 'W', 'W', 'C'],
      ],
    },
    { type: 'tsumo', actor: 0, pai: '5s' },
    { type: 'dahai', actor: 0, pai: 'N', tsumogiri: false },
    { type: 'tsumo', actor: 1, pai: '9m' },
    { type: 'dahai', actor: 1, pai: '9m', tsumogiri: true },
    { type: 'tsumo', actor: 2, pai: '7m' },
    { type: 'dahai', actor: 2, pai: 'S', tsumogiri: false },
    { type: 'tsumo', actor: 3, pai: '4p' },
    { type: 'dahai', actor: 3, pai: '1m', tsumogiri: false },
    { type: 'tsumo', actor: 0, pai: '6s' },
    { type: 'dahai', actor: 0, pai: 'E', tsumogiri: false },
    { type: 'tsumo', actor: 1, pai: '4m' },
    { type: 'dahai', actor: 1, pai: 'F', tsumogiri: false },
    { type: 'tsumo', actor: 2, pai: '7s' },
    { type: 'dahai', actor: 2, pai: 'C', tsumogiri: false },
    { type: 'tsumo', actor: 3, pai: '8p' },
    { type: 'dahai', actor: 3, pai: '9m', tsumogiri: false },
    { type: 'tsumo', actor: 0, pai: '9s' },
    { type: 'dahai', actor: 0, pai: 'E', tsumogiri: false },
    { type: 'end_kyoku' },
  ];

  const rev: ReviewResultV1 = {
    schema_version: 1,
    metric_type: 'prob',
    paipu_id: 'demo-sample-4p-east1',
    source_name: pick('샘플 체험 패보 · 동1국', 'サンプル牌譜・東1局', 'Sample Log · East 1', '範例牌譜・東1局'),
    rule_disp: pick('4인 반장전 · 샘플 체험', '四麻半荘・サンプル体験', '4P Hanchan · Sample Demo', '四麻半莊・範例體驗'),
    title_disp: pick('샘플 패보 10초 체험', 'サンプル牌譜 10秒体験', '10-Sec Sample Review', '10 秒範例復盤體驗'),
    mode: '4p',
    room_code: 0,
    round_type: 3,
    start_at: Math.floor(Date.now() / 1000),
    created_at: Date.now(),
    model_version: 'miai-b',
    engine: 'miai',
    backend_used: 'sample-demo',
    seats: [
      { seat_id: 0, nickname: pick('나', '自分', 'Me', '我') },
      { seat_id: 1, nickname: pick('하가', '下家', 'Right', '下家') },
      { seat_id: 2, nickname: pick('대면', '対面', 'Across', '對家') },
      { seat_id: 3, nickname: pick('상가', '上家', 'Left', '上家') },
    ],
    rounds: [
      {
        round_idx: 0,
        round_no: 0,
        honba: 0,
        kyotaku: 0,
        oya: 0,
        scores: [25000, 25000, 25000, 25000],
        dora_markers: ['4p'],
        outcome: [pick('샘플 체험 종료', 'サンプル体験終了', 'Sample Demo End', '範例體驗結束')],
        events,
        decisions: [
          {
            step_idx: 2,
            turn: 1,
            seat: 0,
            category: 'discard',
            actual: 'N',
            best: 'N',
            best_ev: 0,
            actual_ev: 0,
            ev_loss: 0,
            norm_loss: 0,
            prob: 0.94,
            best_prob: 0.94,
            actual_rank: 1,
            severity: 'match',
            facing_riichi: false,
            is_oya: true,
            is_all_last: false,
            led_to_deal_in: false,
            tenpai: [0.01, 0.01, 0.01],
            candidates: [
              { action: 'N', ev: 0, loss: 0, prob: 0.94, deal_in: 0.002 },
              { action: 'E', ev: -0.004, loss: 0.004, prob: 0.04, deal_in: 0.003 },
              { action: '7s', ev: -0.008, loss: 0.008, prob: 0.02, deal_in: 0.004 },
            ],
            context: {
              hand: ['2m', '3m', '4m', '5pr', '6p', '7p', '3s', '4s', '5s', '7s', '8s', 'E', 'E', 'N'],
              drawn: '5s',
              melds: [[], [], [], []],
              dora: ['4p'],
              scores: [25000, 25000, 25000, 25000],
              riichi_seats: [],
              remaining: 69,
            },
          },
          {
            step_idx: 10,
            turn: 2,
            seat: 0,
            category: 'discard',
            actual: 'E',
            best: '6s',
            best_ev: 0,
            actual_ev: -0.0052,
            ev_loss: 0.0052,
            norm_loss: 0.0052,
            pt_loss: 1.35,
            prob: 0.018,
            best_prob: 0.78,
            actual_rank: 3,
            severity: 'major',
            facing_riichi: false,
            is_oya: true,
            is_all_last: false,
            led_to_deal_in: false,
            tenpai: [0.04, 0.06, 0.03],
            candidates: [
              { action: '6s', ev: 0, loss: 0, prob: 0.78, deal_in: 0.008 },
              { action: '3s', ev: -0.0012, loss: 0.0012, prob: 0.19, deal_in: 0.007 },
              { action: 'E', ev: -0.0052, loss: 0.0052, prob: 0.018, deal_in: 0.004 },
            ],
            context: {
              hand: ['2m', '3m', '4m', '5pr', '6p', '7p', '3s', '4s', '5s', '6s', '7s', '8s', 'E', 'E'],
              drawn: '6s',
              melds: [[], [], [], []],
              dora: ['4p'],
              scores: [25000, 25000, 25000, 25000],
              riichi_seats: [],
              remaining: 65,
            },
          },
          {
            step_idx: 18,
            turn: 3,
            seat: 0,
            category: 'discard',
            actual: 'E',
            best: 'E',
            best_ev: 0,
            actual_ev: 0,
            ev_loss: 0,
            norm_loss: 0,
            prob: 0.96,
            best_prob: 0.96,
            actual_rank: 1,
            severity: 'match',
            facing_riichi: false,
            is_oya: true,
            is_all_last: false,
            led_to_deal_in: false,
            tenpai: [0.08, 0.11, 0.05],
            candidates: [
              { action: 'E', ev: 0, loss: 0, prob: 0.96, deal_in: 0.006 },
              { action: '9s', ev: -0.006, loss: 0.006, prob: 0.04, deal_in: 0.011 },
            ],
            context: {
              hand: ['2m', '3m', '4m', '5pr', '6p', '7p', '3s', '4s', '5s', '6s', '7s', '8s', '9s', 'E'],
              drawn: '9s',
              melds: [[], [], [], []],
              dora: ['4p'],
              scores: [25000, 25000, 25000, 25000],
              riichi_seats: [],
              remaining: 61,
            },
          },
        ],
      },
    ],
  };
  rev.seat_summaries = summarizeReviewSeats(rev);
  return rev;
}

export interface OnboardingModalOptions {
  hasModels: boolean;
  onTrySample: () => void;
  onGotoModels: () => void;
  onOpenIosPwa?: () => void;
}

export function openOnboardingGuideModal(opts: OnboardingModalOptions): void {
  document.getElementById('pr-onboarding-backdrop')?.remove();
  const backdrop = document.createElement('div');
  backdrop.id = 'pr-onboarding-backdrop';
  backdrop.className = 'pr-modal-backdrop pr-guide-modal-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', 'paipu-review 처음 사용 가이드');

  const showIosHint = !isNativeApp() && isIosDevice() && !isRunningStandalonePwa();

  backdrop.innerHTML = `
    <div class="pr-modal pr-guide-modal">
      <div class="pr-guide-modal-head">
        <div>
          <span class="pr-pill is-miai">무료 · 기기 내 바로 분석</span>
          <h2>처음이신가요? 3단계로 바로 복기해요</h2>
        </div>
        <button type="button" class="pr-guide-close" id="pr-ob-close" aria-label="닫기">×</button>
      </div>
      <p class="pr-guide-lead">
        로그인이나 서버 대기 없이, 지금 쓰는 기기에서 <strong>4인·3인 마작 패보</strong>를 바로 분석할 수 있어요.
      </p>
      <div class="pr-guide-steps">
        <div class="pr-guide-step">
          <span class="pr-guide-num">1</span>
          <div>
            <strong>AI 모델 한 번만 받기</strong>
            <p>로컬 모델에서 Prism 4.0이나 Miai를 한 번 받아두면, 다음부터는 인터넷 없이도 바로 복기할 수 있어요.</p>
          </div>
        </div>
        <div class="pr-guide-step">
          <span class="pr-guide-num">2</span>
          <div>
            <strong>패보 링크 붙여넣기 또는 파일 올리기</strong>
            <p>작혼 · 천봉 · 마작일번가 · 홀로라이브 마작 패보 주소를 붙여넣거나 패보 파일을 올려 바로 분석을 시작해요.</p>
          </div>
        </div>
        <div class="pr-guide-step">
          <span class="pr-guide-num">3</span>
          <div>
            <strong>복기 · 악수 퀴즈 · AI 대국까지 한 번에</strong>
            <p>국면별 추천율과 방총 위험을 확인하고, 자주 틀린 악수만 모아 퀴즈로 복습하거나 이미지로 공유해 보세요.</p>
          </div>
        </div>
      </div>
      ${
        showIosHint
          ? `<div class="pr-guide-ios-callout">
              <strong>아이폰·아이패드에서 앱처럼 쓰는 법</strong>
              <span>Safari에서 공유 버튼을 누르고 <strong>홈 화면에 추가</strong>를 선택하면 전체화면 앱처럼 바로 열 수 있어요.</span>
            </div>`
          : ''
      }
      <div class="pr-guide-modal-actions">
        <button type="button" class="pr-btn pr-btn-primary pr-guide-cta" id="pr-ob-try-sample">
          샘플 패보로 10초 체험하기
        </button>
        ${
          !opts.hasModels
            ? `<button type="button" class="pr-btn pr-guide-cta" id="pr-ob-goto-models">AI 모델 받으러 가기</button>`
            : ''
        }
        <button type="button" class="pr-btn pr-guide-cta" id="pr-ob-start">바로 시작하기</button>
      </div>
    </div>
  `;

  const close = () => {
    markOnboardingGuideSeen();
    backdrop.remove();
  };

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  document.body.appendChild(backdrop);
  translateDomTree(backdrop, getSavedLang());

  document.getElementById('pr-ob-close')?.addEventListener('click', close);
  document.getElementById('pr-ob-start')?.addEventListener('click', close);
  document.getElementById('pr-ob-try-sample')?.addEventListener('click', () => {
    close();
    opts.onTrySample();
  });
  document.getElementById('pr-ob-goto-models')?.addEventListener('click', () => {
    close();
    opts.onGotoModels();
  });
}

export function openIosPwaGuideModal(): void {
  document.getElementById('pr-ios-pwa-backdrop')?.remove();
  const backdrop = document.createElement('div');
  backdrop.id = 'pr-ios-pwa-backdrop';
  backdrop.className = 'pr-modal-backdrop pr-guide-modal-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', '아이폰·아이패드 홈 화면 추가 안내');

  backdrop.innerHTML = `
    <div class="pr-modal pr-guide-modal">
      <div class="pr-guide-modal-head">
        <div>
          <span class="pr-pill is-prism">아이폰 · 아이패드</span>
          <h2>홈 화면에 추가해 앱처럼 쓰기</h2>
        </div>
        <button type="button" class="pr-guide-close" id="pr-ios-close" aria-label="닫기">×</button>
      </div>
      <p class="pr-guide-lead">
        앱스토어 설치 없이도 Safari에서 홈 화면에 추가해 두면, 주소창 없는 전체화면 앱처럼 바로 열 수 있어요.
      </p>
      <div class="pr-guide-steps">
        <div class="pr-guide-step">
          <span class="pr-guide-num">1</span>
          <div>
            <strong>Safari로 이 페이지 열기</strong>
            <p>카카오톡이나 디스코드 안에서 열렸다면, 아래 메뉴에서 <strong>Safari로 열기</strong>를 먼저 눌러 주세요.</p>
          </div>
        </div>
        <div class="pr-guide-step">
          <span class="pr-guide-num">2</span>
          <div>
            <strong>공유 버튼 누르기</strong>
            <p>아이폰은 화면 맨 아래 가운데, 아이패드는 주소창 오른쪽에 있는 <strong>공유 아이콘</strong>을 눌러 주세요.</p>
          </div>
        </div>
        <div class="pr-guide-step">
          <span class="pr-guide-num">3</span>
          <div>
            <strong>홈 화면에 추가 선택하기</strong>
            <p>메뉴에서 <strong>홈 화면에 추가</strong>를 누르고 오른쪽 위 추가를 선택하면 끝나요.</p>
          </div>
        </div>
      </div>
      <div class="pr-guide-modal-actions">
        <button type="button" class="pr-btn pr-btn-primary pr-guide-cta" id="pr-ios-ok">알겠어요</button>
      </div>
    </div>
  `;

  const close = () => backdrop.remove();
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  document.body.appendChild(backdrop);
  translateDomTree(backdrop, getSavedLang());
  document.getElementById('pr-ios-close')?.addEventListener('click', close);
  document.getElementById('pr-ios-ok')?.addEventListener('click', close);
}
