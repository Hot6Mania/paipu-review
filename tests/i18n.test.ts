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
    ];
    for (const lang of ['ja', 'en', 'zh-tw'] as const) {
      for (const s of samples) {
        const out = translateText(s, lang);
        expect(out, `${lang}: ${s}`).not.toMatch(/[가-힣]/);
      }
    }
  });

  it('translates all static Korean HTML text and attributes in src/ui without Hangul leaks', () => {
    const uiDir = path.resolve(process.cwd(), 'src/ui');
    const files = fs.readdirSync(uiDir).filter((f) => f.endsWith('.ts') && f !== 'i18n.ts');
    const patterns = [
      />([^<>{}$`\n]*[가-힣][^<>{}$`\n]*)</g,
      /(?:title|placeholder|aria-label)="([^">${}`\n]*[가-힣][^">${}`\n]*)"/g,
    ];
    const leaks: string[] = [];
    for (const fn of files) {
      const src = fs.readFileSync(path.join(uiDir, fn), 'utf8');
      for (const re of patterns) {
        for (const m of src.matchAll(re)) {
          const raw = m[1].trim();
          if (!raw || raw.length > 140 || raw === '한국어') continue;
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
});
