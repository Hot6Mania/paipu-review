import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearLiveDiagLog,
  formatLiveDiagLogCompact,
  formatLiveDiagLogFull,
  getLiveDiagSummary,
  logLiveDiag,
  startLiveDiagSession,
} from '../src/play/liveDiagLog.ts';
import {
  buildFeedbackMessageWithAiLog,
  FEEDBACK_MAX_MESSAGE_CHARS,
} from '../src/ui/feedbackModal.ts';

describe('AI match client diagnostic logger and feedback attachment', () => {
  beforeEach(() => {
    clearLiveDiagLog();
  });

  it('records session metadata, counts warnings/errors, and bounds compact output strictly', () => {
    startLiveDiagSession({
      mode: '4p',
      matchLength: 'south',
      humanSeat: 0,
      tilt3d: true,
      aiPace: 'natural',
      liveCoachMode: 'after',
      seats: ['s0:human', 's1:miai-4p-2613:B', 's2:prism-4p-v760', 's3:pxr-4p-7m-v1.2'],
      coach: 'miai-4p-2613:B',
      platform: 'Windows App',
      appVersion: '1.3.44',
    });

    for (let i = 0; i < 40; i++) {
      logLiveDiag('info', 'turn', 'ai_act', `s=1 discard:5m step=${i}`, {
        r: 'E1.0',
        p: 'own_turn',
        a: 1,
        h: 0,
        evN: i + 2,
        w: 60 - i,
        t: 1,
      });
    }
    logLiveDiag('warn', 'human', 'human_blocked', 'humanActionBusy act=3p', {
      r: 'E1.0',
      p: 'own_turn',
      a: 0,
      evN: 42,
      t: 1,
    });
    logLiveDiag('error', 'ai', 'ai_choose_err', 's=1 kind=miai 8001ms timed out', {
      r: 'E1.0',
      p: 'own_turn',
      a: 1,
      evN: 43,
      t: 1,
    });

    const sum = getLiveDiagSummary();
    expect(sum.hasLogs).toBe(true);
    expect(sum.total).toBe(43); // session_start + 40 info + 1 warn + 1 error
    expect(sum.warnings).toBe(1);
    expect(sum.errors).toBe(1);

    const compact = formatLiveDiagLogCompact(420);
    expect(compact.length).toBeLessThanOrEqual(420);
    expect(compact).toContain('4p south');
    expect(compact).toContain('ai_choose_err');
    expect(compact).toContain('human_blocked');

    const full = formatLiveDiagLogFull();
    expect(full).toContain('paipu-review AI 대국 진단 로그');
    expect(full).toContain('env=Windows App 1.3.44');
    expect(full).toContain('ai_choose_err');
  });

  it('appends compact AI match log inside the 1500-char feedback message limit without truncating user text', () => {
    startLiveDiagSession({
      mode: '4p',
      matchLength: 'east',
      humanSeat: 0,
      seats: ['s0:human', 's1:miai-4p-2613:B', 's2:miai-4p-2613:A', 's3:miai-4p-2613:C'],
    });
    logLiveDiag('error', 'loop', 'loop_err', 'simulated freeze error');

    const userText = 'AI 대국에서 5통 타패 후 진행이 멈췄어요.';
    const attached = buildFeedbackMessageWithAiLog(userText, true);
    expect(attached.logAttachedToMessage).toBe(true);
    expect(attached.message.startsWith(userText)).toBe(true);
    expect(attached.message).toContain('[AI 대국 로그]');
    expect(attached.message).toContain('simulated freeze error');
    expect(attached.message.length).toBeLessThanOrEqual(FEEDBACK_MAX_MESSAGE_CHARS);

    const disabled = buildFeedbackMessageWithAiLog(userText, false);
    expect(disabled.logAttachedToMessage).toBe(false);
    expect(disabled.message).toBe(userText);

    const longText = '가'.repeat(1480);
    const noRoom = buildFeedbackMessageWithAiLog(longText, true);
    expect(noRoom.logAttachedToMessage).toBe(false);
    expect(noRoom.message).toBe(longText);
    expect(noRoom.message.length).toBe(1480);
  });

  it('never returns inside try after setting shouldDriveAfter=true in handleHumanAction', () => {
    const src = fs.readFileSync(path.resolve('src/ui/playView.ts'), 'utf8');
    // Regression guard: an early `return;` immediately after `shouldDriveAfter = true;`
    // skips the post-finally `await this.driveGameLoop(token)` call and freezes the match after tedashi.
    expect(src).not.toMatch(/shouldDriveAfter\s*=\s*true;\s*return;/);
    // Regression guard: 2D self-bar stays above board/docks, riichi prompt never intercepts tile taps,
    // and mid-game resume resets stale input/riichi state.
    expect(src).toContain('this.humanActionBusy = false;\n    this.autoActingHuman = false;');
    expect(src).toContain('const endedOnSameBtn =');
    const css = fs.readFileSync(path.resolve('src/styles.css'), 'utf8');
    expect(css).toMatch(/\.pr-play-self-bar\s*\{[^}]*z-index:\s*45;/);
    expect(css).toMatch(/\.pr-play-prompt-txt\s*\{[^}]*pointer-events:\s*none;/);
  });
});
