import { describe, it, expect, beforeEach } from 'vitest';
import {
  getLangLocked,
  getSavedLang,
  normalizeLang,
  setLangLocked,
  setSavedLang,
  translateText,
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
});
