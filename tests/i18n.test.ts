import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach } from 'vitest';
import {
  getLangLocked,
  getSavedLang,
  normalizeLang,
  setLangLocked,
  setSavedLang,
  translateText,
  type AppLang,
} from '../src/ui/i18n.ts';

function makeMockStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  };
}

describe('site-wide i18n', () => {
  beforeEach(() => {
    (globalThis as unknown as { localStorage: ReturnType<typeof makeMockStorage> }).localStorage =
      makeMockStorage();
  });

  it('normalizes and persists language and lock flag', () => {
    expect(getSavedLang()).toBe('ko');
    expect(getLangLocked()).toBe(false);

    expect(normalizeLang('JA')).toBe('ja');
    expect(normalizeLang('zh-Hant')).toBe('zh-tw');
    expect(normalizeLang('unknown')).toBe('ko');

    setSavedLang('ja');
    setLangLocked(true);
    expect(getSavedLang()).toBe('ja');
    expect(getLangLocked()).toBe(true);

    setLangLocked(false);
    expect(getLangLocked()).toBe(false);
  });

  it('passes Korean through untouched', () => {
    expect(translateText('로컬 AI 패보 복기', 'ko')).toBe('로컬 AI 패보 복기');
    expect(translateText('총 8국', 'ko')).toBe('총 8국');
  });

  it('translates core UI strings across ja, en, zh-tw', () => {
    expect(translateText('로컬 AI 패보 복기', 'ja')).toBe('ローカルAI牌譜解析');
    expect(translateText('로컬 AI 패보 복기', 'en')).toBe('Local AI Paipu Review');
    expect(translateText('로컬 AI 패보 복기', 'zh-tw')).toBe('本地 AI 牌譜復盤');

    expect(translateText('언어 고정 (상단바 언어 선택 숨기기)', 'ja')).toContain('上部バー');
    expect(translateText('언어 고정 (상단바 언어 선택 숨기기)', 'en')).toContain('hide topbar');
    expect(translateText('언어 고정 (상단바 언어 선택 숨기기)', 'zh-tw')).toContain('隱藏頂部');
  });

  it('translates parameterized counters, rounds, progress, and compound dot strings', () => {
    expect(translateText('총 8국', 'en')).toBe('8 rounds');
    expect(translateText('총 8국', 'ja')).toBe('全8局');
    expect(translateText('총 8국', 'zh-tw')).toBe('共 8 局');

    expect(translateText('동2국 1본장 5순', 'en')).toBe('E2-1 T5');
    expect(translateText('동2국 1본장 5순', 'ja')).toBe('東2局 1本場 5巡');

    expect(translateText('복기 실행 중… 42%', 'en')).toBe('Reviewing… 42%');
    expect(translateText('3개 모델 동시 비교 복기 시작', 'en')).toBe(
      'Start 3-Model Comparison Review',
    );
    expect(translateText('복기 완료 · 1.8초', 'en')).toBe('Review complete · 1.8s');
    expect(translateText('대국 2026.04.12 · 복기 04.12 15:30 · 동가', 'en')).toBe(
      'Played 2026.04.12 · Reviewed 04.12 15:30 · East',
    );
    expect(translateText('일치 82.1% · 대악수 1.2% · 손실 -0.45', 'en')).toBe(
      'Match 82.1% · Major 1.2% · Loss -0.45',
    );
    expect(translateText('새 버전(v1.10.2)이 있습니다.', 'ja')).toBe(
      '新しいバージョン（v1.10.2）があります。',
    );
    expect(
      translateText('Windows 네이티브(AVX2 멀티스레드) 자동 가속 적용', 'en'),
    ).toBe('Windows native (AVX2 multi-threaded) acceleration active');
    expect(translateText('본장 (연장봉) 2개', 'en')).toBe('2 Honba sticks');
    expect(translateText('조건 일치 25문제', 'ja')).toBe('条件一致 25問');
  });

  it('leaves arbitrary user nicknames untouched', () => {
    expect(translateText('치즈나베', 'en')).toBe('치즈나베');
    expect(translateText('치즈나베', 'ja')).toBe('치즈나베');
    expect(translateText('Miai-B', 'en')).toBe('Miai-B');
  });

  it('translates photo import, account backup, and modal dynamic patterns cleanly across ja/en/zh-tw', () => {
    const samples = [
      '확인 필요한 패가 2장 있어요. 확대 사진과 AI 후보를 보며 1탭으로 고쳐 보세요.',
      '타가 버림패에 ?가 3장 있어요. 그대로 두고 AI 복기를 돌려도 남은 패에서 자동으로 보완해요.',
      '내 손패 4번째',
      '도라표시패 1번째',
      '복기 기록 12건을 백업 파일로 저장했어요.',
      '복기 5건 · 북마크 2건 · 닉네임 3개를 불러왔어요.',
      '복기 색상 #2563eb',
      '평면 나니키루 (6순)',
      '진행 중인 대국 · 동1국 3본장',
      '12/28 14:30 저장 · 남은 패 15매 · vs Miai H · Miai B · Miai C',
      '서입 허용 (3만점 미만)',
      '관리 (1)',
      '8건 · 비트 압축 자동 저장',
      '4P · 반장',
      '4위 (13,500)',
      '1국 (중단)',
      'Miai C · 라스 회피 초기화 중…',
      '+3본장 (900)',
      '+공탁 1,000',
      '남은 패 15장',
      '4인 복기 기록 모델 우선순위',
      '오프라인 실물 마작 사진에서 손패·도라·버림패를 기기 내 ONNX로 자동 인식 (mAP50 91%)',
      '임시저장된 국면을 불러와 이어서 편집합니다.',
      '큰 손실 (12)',
      '위험했던 타패 (12)',
      '순위 2.00',
      '국당 9.07회',
      '치명 1.9%',
      '15대국 평균',
      '최대 -0.342',
      '경향 · 같은 국면에서 Epsilon Prism 비교',
      '(68회)',
      '과잉 리치 악수 2 · 다마 악수 10',
      '과잉 후로 악수 5 · 스킵 악수 4',
      '4회 (2.9%)',
      '복기 15건',
      '복기 2건',
      '업데이트 실패: 네트워크 오류',
      '이미지 생성 실패: 권한이 없습니다',
      '동가 · 순위 2.00 · 15대국 평균',
      'Chi · 퐁 · Kan',
      '내 손패 입력 (1/10)',
      '4마 동1국 · 1본장 · 5순',
      '합계 -12,500 자동 보정',
      '국면 제작기 준비 중',
      '어떤 상황에서 문제가 생겼는지 또는 바라는 점을 자유롭게 적어주세요',
      '최근 제작 기록 (1)',
      '내 저장 국면 (0)',
      '자동 기록',
      '4마 동1국',
      '0m · 타패 1 · 후로 1 · 2026. 12. 30. 오전 10:51:11',
      '내 손패 입력 (1/10)',
      '분석·공유',
      '손패 비공개',
      '기록·저장(1)',
      '탕야오',
      '30부',
      'Windows 앱 받기',
      'Android 앱 받기',
      '내 기기에 저장된',
      '모델로 서버 대기 없이 패보를 복기해요.',
      'Windows 다운로드 경고가 뜰 때',
      '새 버전 설치 파일이 올라온 직후에는 Edge나 Windows에서 확인되지 않은 프로그램 경고가 뜰 수 있어요.\n\n1. Edge에서 다운로드가 막히면 다운로드 항목의 점 세 개 버튼을 누르고 유지 → 자세히 표시 → 그래도 계속을 선택해 주세요.\n2. Windows의 PC 보호 창이 뜨면 추가 정보 → 실행을 눌러 설치를 이어갈 수 있어요.\n\n모든 소스코드와 빌드 과정은 GitHub에 투명하게 공개되어 있어요.',
      '클라우드 계정 영구 삭제',
      '클라우드 계정과 서버에 저장된 복기 기록, 북마크, 설정이 모두 즉시 삭제되고 되돌릴 수 없어요.\n이 기기에 저장된 기록과 모델은 그대로 남아요.\n정말 계정을 영구 삭제할까요?',
      'paipu-review 처음 사용 가이드',
      '로컬 모델 관리',
      '기기 시스템 설정에 따라 자동으로 전환됩니다 (현재 라이트 모드).',
      '기기 시스템 설정에 따라 자동으로 전환됩니다 (현재 다크 모드).',
      'Miai 공통 핑크 색상',
      'Miai B · 균형 색상',
      '작혼 4인 Miai 기본값',
      '선택한 조건(3인 마작)의 복기 기록이 없습니다.',
      '4P 로컬 모델이 아직 없습니다.',
      '모델 파일이나 ZIP, 폴더를 여기에 끌어다 놓아 주세요',
      '모델 찾기',
      '버림패 추가',
      '손패 0/13+0',
      '1m (남은 4장)',
      '베이지',
      '슬레이트',
    ];
    for (const lang of ['ja', 'en', 'zh-tw'] as const) {
      for (const s of samples) {
        const out = translateText(s, lang);
        expect(out, `${lang}: ${s}`).not.toMatch(/[가-힣]/);
      }
    }
  });

  it('serves all 4 legal/support pages with English first, 4 language anchors, and auto-language script', () => {
    for (const doc of ['privacy', 'terms', 'support', 'delete-account']) {
      const html = fs.readFileSync(path.resolve(process.cwd(), `public/${doc}/index.html`), 'utf8');
      const enIdx = html.indexOf('id="en"');
      const jaIdx = html.indexOf('id="ja"');
      const twIdx = html.indexOf('id="zh-tw"');
      const koIdx = html.indexOf('id="ko"');
      expect(enIdx, `${doc} missing #en`).toBeGreaterThan(-1);
      expect(jaIdx, `${doc} missing #ja`).toBeGreaterThan(enIdx);
      expect(twIdx, `${doc} missing #zh-tw`).toBeGreaterThan(jaIdx);
      expect(koIdx, `${doc} missing #ko`).toBeGreaterThan(twIdx);
      expect(html, `${doc} missing legal-lang.js`).toContain('/legal-lang.js');
    }
  });

  it('translates all static Korean HTML text (including multi-line paragraphs) and attributes in src/ui without Hangul leaks', () => {
    const uiDir = path.resolve(process.cwd(), 'src/ui');
    const files = fs.readdirSync(uiDir).filter((f) => f.endsWith('.ts') && f !== 'i18n.ts');
    const patterns = [
      />([^<>{}$`]*[가-힣][^<>{}$`]*)</g,
      /(?:title|placeholder|aria-label|alt)="([^">${}`\n]*[가-힣][^">${}`\n]*)"/g,
    ];
    const leaks: string[] = [];
    for (const fn of files) {
      const src = fs.readFileSync(path.join(uiDir, fn), 'utf8');
      for (const re of patterns) {
        for (const m of src.matchAll(re)) {
          const raw = m[1].replace(/\s+/g, ' ').trim();
          if (!raw || raw.length > 260 || raw === '한국어') continue;
          if (raw.includes('=>') || raw.includes(';') || raw.includes('//')) continue;
          for (const lang of ['en', 'ja', 'zh-tw'] as Exclude<AppLang, 'ko'>[]) {
            const out = translateText(raw, lang);
            if (/[가-힣]/.test(out)) {
              leaks.push(`[${fn}][${lang}] ${raw} -> ${out}`);
            }
          }
        }
      }
    }
    expect(leaks).toEqual([]);
  });

  it('keeps portal viewer.js Review Summary, Display Settings, and Minimal UI free of hardcoded Korean leaks', () => {
    const viewerSrc = fs.readFileSync(path.resolve(process.cwd(), 'public/portal/viewer.js'), 'utf8');
    const forbiddenLiterals = [
      '<strong>주요 악수 장면</strong>',
      '<span class="muted">클릭 시 이동</span>',
      '>추정 평균 손실<',
      '>악수 누적 손실<',
      '>울기 국 수<',
      '>첫 악수부터 보기<',
      '>처음부터 보기<',
      '>화면 · 표시 지표 설정<',
      '>싹 다 켜기<',
      '>싹 다 끄기 (추천율만)<',
      '>‹ 이전 국<',
      '>다음 국 ›<',
      '>퀴즈 끄기<',
      '「단순 UI」ボタン',
      '「단순 UI」按鈕',
    ];
    for (const lit of forbiddenLiterals) {
      expect(viewerSrc, `Found hardcoded Korean leak in viewer.js: ${lit}`).not.toContain(lit);
    }
  });

  it('keeps Korean API errors out of non-Korean portal UI and formats saved dates by app language', () => {
    const portalAi = fs.readFileSync(path.resolve(process.cwd(), 'public/portal/ai.js'), 'utf8');
    expect(portalAi).toContain("lang !== 'ko' && /[가-힣]/.test(rawMsg)");

    const scenarioEditor = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/scenarioEditorView.ts'), 'utf8');
    expect(scenarioEditor).toContain('function formatScenarioDateTime');
    expect(scenarioEditor).not.toMatch(/new Date\([^)]*\)\.toLocaleString\(\)/);

    const viewerBridge = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/viewerBridge.ts'), 'utf8');
    expect(viewerBridge).toContain('new Intl.DateTimeFormat(locale');
    expect(viewerBridge).not.toContain('return d.toLocaleString();');
  });
});
