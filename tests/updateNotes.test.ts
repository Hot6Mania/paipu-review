import { describe, expect, it } from 'vitest';
import {
  buildPrioritizedUpdateNotes,
  cleanReleaseNoteLines,
  compareSemver,
} from '../src/native/updateNotes.ts';

describe('updateNotes prioritization', () => {
  it('prioritizes minor update (1.1.0) ahead of patches (1.0.4, 1.0.5, 1.1.1) on 1.0.3 -> 1.1.1', () => {
    const items = buildPrioritizedUpdateNotes({
      currentVersion: '1.0.3',
      latestVersion: '1.1.1',
      releaseNotes: '- 핫픽스 1.1.1',
      releases: [
        { version: '1.1.1', notes: '- 핫픽스 1.1.1' },
        { version: '1.1.0', notes: '- 대형 기능 A 추가\n- UI 전면 개편' },
        { version: '1.0.5', notes: '- 자잘한 버그 수정 5' },
        { version: '1.0.4', notes: '- 자잘한 버그 수정 4' },
        { version: '1.0.3', notes: '- 현재 버전 (제외되어야 함)' },
      ],
    });

    expect(items.map((x) => x.version)).toEqual(['1.1.0', '1.1.1', '1.0.5', '1.0.4']);
    expect(items[0].tier).toBe('minor');
    expect(items[0].isLatest).toBe(false);
    expect(items[0].lines).toEqual(['대형 기능 A 추가', 'UI 전면 개편']);
    expect(items[1].tier).toBe('patch');
    expect(items[1].isLatest).toBe(true);
  });

  it('orders major > minor (newest first) > patch (newest first) across multi-major jumps', () => {
    const items = buildPrioritizedUpdateNotes({
      currentVersion: '1.0.3',
      latestVersion: '2.1.1',
      releases: [
        { version: '1.0.4', notes: '- 패치 1.0.4' },
        { version: '1.1.0', notes: '- 마이너 1.1.0' },
        { version: '1.1.1', notes: '- 패치 1.1.1' },
        { version: '2.0.0', notes: '- 메이저 2.0.0' },
        { version: '2.0.1', notes: '- 패치 2.0.1' },
        { version: '2.1.0', notes: '- 마이너 2.1.0' },
        { version: '2.1.1', notes: '- 패치 2.1.1' },
      ],
    });

    expect(items.map((x) => [x.version, x.tier])).toEqual([
      ['2.0.0', 'major'],
      ['2.1.0', 'minor'],
      ['1.1.0', 'minor'],
      ['2.1.1', 'patch'],
      ['2.0.1', 'patch'],
      ['1.1.1', 'patch'],
      ['1.0.4', 'patch'],
    ]);
  });

  it('detects minor jump even when .0 release tag was skipped (1.0.5 -> 1.1.1)', () => {
    const items = buildPrioritizedUpdateNotes({
      currentVersion: '1.0.3',
      latestVersion: '1.1.1',
      releases: [
        { version: '1.0.4', notes: '- 패치 4' },
        { version: '1.0.5', notes: '- 패치 5' },
        { version: '1.1.1', notes: '- 마이너 점프 1.1.1' },
      ],
    });

    expect(items.map((x) => [x.version, x.tier])).toEqual([
      ['1.1.1', 'minor'],
      ['1.0.5', 'patch'],
      ['1.0.4', 'patch'],
    ]);
  });

  it('compares multi-digit semver numbers numerically (1.10.0 > 1.9.9)', () => {
    expect(compareSemver('1.10.0', '1.9.9')).toBeGreaterThan(0);
    expect(compareSemver('win-v1.11.0', 'v1.10.9')).toBeGreaterThan(0);
    expect(compareSemver('mac-v1.12.0', 'win-v1.11.9')).toBeGreaterThan(0);
    expect(compareSemver('linux-v1.12.1', 'mac-v1.12.0')).toBeGreaterThan(0);
  });

  it('falls back cleanly to single releaseNotes when releases array is absent', () => {
    const items = buildPrioritizedUpdateNotes({
      currentVersion: '1.10.0',
      latestVersion: '1.10.1',
      releaseNotes: '## What\'s Changed\n- 항목 1\n- 항목 2\n**Full Changelog**: https://example.com',
    });

    expect(items).toHaveLength(1);
    expect(items[0].version).toBe('1.10.1');
    expect(items[0].isLatest).toBe(true);
    expect(items[0].lines).toEqual(['항목 1', '항목 2']);
  });

  it('cleans Full Changelog and What\'s Changed lines without truncating entries', () => {
    const raw = Array.from({ length: 12 }, (_, i) => `- 변경사항 ${i + 1}`).join('\n');
    const lines = cleanReleaseNoteLines(`## What's Changed\n${raw}\n**Full Changelog**: foo`);
    expect(lines).toHaveLength(12);
    expect(lines[0]).toBe('변경사항 1');
    expect(lines[11]).toBe('변경사항 12');
  });
});
