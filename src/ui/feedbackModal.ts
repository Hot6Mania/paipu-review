/**
 * Lightweight, login-free in-app feedback & bug report modal.
 * - Primary channel: POST `${convertApiUrl}/api/feedback` (relayed to Discord webhook + saved on server).
 * - Fallback / external channels: GitHub Issues, optional Google Form (`VITE_FEEDBACK_FORM_URL`), and email.
 */

import { isAndroidNativeApp, isDesktopNativeApp } from '../native/androidBridge.ts';
import { getSavedLang, translateDomTree, translateText } from './i18n.ts';

export type FeedbackCategory = 'bug' | 'ui' | 'feature' | 'other';

export interface FeedbackModalOptions {
  convertApiUrl: string;
  currentView: string;
  onToast?: (msg: string) => void;
}

const GITHUB_ISSUES_URL = 'https://github.com/Hot6Mania/paipu-review/issues/new';
const SUPPORT_EMAIL = 'rnchemie@gmail.com';

const CATEGORIES: Array<{ id: FeedbackCategory; label: string }> = [
  { id: 'bug', label: '버그 제보' },
  { id: 'ui', label: 'UI 오류' },
  { id: 'feature', label: '기능 건의' },
  { id: 'other', label: '기타 의견' },
];

function getExternalFeedbackFormUrl(): string {
  const raw = String(import.meta.env.VITE_FEEDBACK_FORM_URL || '').trim();
  if (!raw) return '';
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' ? u.toString() : '';
  } catch {
    return '';
  }
}

function collectDeviceMeta(currentView: string): Record<string, string> {
  const platform = isAndroidNativeApp()
    ? 'Android App'
    : isDesktopNativeApp()
      ? 'Windows App'
      : 'Web';
  const viewport =
    typeof window !== 'undefined' ? `${window.innerWidth}x${window.innerHeight}` : 'unknown';
  return {
    platform,
    view: currentView || 'review',
    lang: getSavedLang(),
    viewport,
  };
}

export function openFeedbackModal(opts: FeedbackModalOptions): void {
  document.getElementById('pr-feedback-backdrop')?.remove();

  const backdrop = document.createElement('div');
  backdrop.id = 'pr-feedback-backdrop';
  backdrop.className = 'pr-modal-backdrop pr-guide-modal-backdrop is-fb-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', '피드백/건의');

  const hasApi = Boolean(opts.convertApiUrl);
  const externalFormUrl = getExternalFeedbackFormUrl();
  let selectedCat: FeedbackCategory = 'bug';
  let submitting = false;

  backdrop.innerHTML = `
    <div class="pr-modal pr-guide-modal pr-fb-modal">
      <div class="pr-guide-modal-head">
        <div>
          <h2>피드백/건의</h2>
        </div>
        <button type="button" class="pr-guide-close" id="pr-fb-close" aria-label="닫기">×</button>
      </div>
      <p class="pr-guide-lead">
        불편한 점이나 원하는 기능을 편하게 알려주세요. 보내주신 내용은 확인 후 바로 반영해 볼게요.
      </p>

      <div id="pr-fb-form-wrap">
        <div class="pr-fb-cats" role="radiogroup" aria-label="문의 유형">
          ${CATEGORIES.map(
            (c, idx) => `
              <button
                type="button"
                class="pr-btn pr-btn-sm pr-fb-cat${idx === 0 ? ' is-active' : ''}"
                data-fb-cat="${c.id}"
                aria-checked="${idx === 0 ? 'true' : 'false'}"
                role="radio"
              >${c.label}</button>
            `,
          ).join('')}
        </div>

        <label class="pr-fb-field">
          <div class="pr-fb-field-head">
            <span class="pr-fb-label"><span class="pr-fb-req" aria-hidden="true">*</span> 내용</span>
            <span class="pr-fb-count" id="pr-fb-count">0 / 1500</span>
          </div>
          <textarea
            id="pr-fb-msg"
            class="pr-textarea pr-fb-textarea"
            rows="4"
            maxlength="1500"
            placeholder="어떤 상황에서 문제가 생겼는지 또는 바라는 점을 자유롭게 적어주세요"
          ></textarea>
        </label>

        <label class="pr-fb-field">
          <div class="pr-fb-field-head">
            <span class="pr-fb-label">답변 받을 연락처</span>
            <span class="pr-fb-opt">선택 입력</span>
          </div>
          <input
            type="text"
            id="pr-fb-contact"
            class="pr-input"
            maxlength="120"
            autocomplete="off"
            placeholder="이메일 또는 디스코드 아이디"
          />
        </label>

        <input
          type="text"
          id="pr-fb-hp"
          name="website"
          class="pr-fb-hp"
          tabindex="-1"
          autocomplete="off"
          aria-hidden="true"
        />

        <label class="pr-fb-check">
          <input type="checkbox" id="pr-fb-include-meta" checked />
          <span>화면 크기와 사용 환경 정보 함께 보내기</span>
        </label>

        <div id="pr-fb-err" class="pr-error hidden" role="alert"></div>

        <div class="pr-guide-modal-actions" style="margin-top:14px">
          <button
            type="button"
            class="pr-btn pr-btn-primary pr-guide-cta"
            id="pr-fb-submit"
            ${hasApi ? '' : 'disabled'}
          >의견 보내기</button>
          <button type="button" class="pr-btn pr-guide-cta" id="pr-fb-cancel">닫기</button>
        </div>
        ${
          !hasApi
            ? `<p class="pr-muted" style="margin:8px 0 0;font-size:0.82rem">지금은 바로 전송 서버가 연결되어 있지 않아요. 아래 외부 채널로 편하게 보내 주세요.</p>`
            : ''
        }
      </div>

      <div id="pr-fb-done-wrap" class="pr-fb-done hidden">
        <div class="pr-fb-done-title">소중한 의견 고마워요</div>
        <p class="pr-muted" style="margin:6px 0 16px">보내주신 내용을 잘 받았어요. 확인 후 더 편하게 쓸 수 있도록 개선할게요.</p>
        <button type="button" class="pr-btn pr-btn-primary pr-guide-cta" id="pr-fb-done-close">확인</button>
      </div>

      <div class="pr-fb-alt">
        <div class="pr-fb-alt-title">다른 방법으로도 보낼 수 있어요</div>
        <div class="pr-fb-alt-links">
          <a class="pr-btn pr-btn-sm" href="${GITHUB_ISSUES_URL}" target="_blank" rel="noopener noreferrer">GitHub 이슈 등록</a>
          ${
            externalFormUrl
              ? `<a class="pr-btn pr-btn-sm" href="${externalFormUrl}" target="_blank" rel="noopener noreferrer">설문 폼으로 보내기</a>`
              : ''
          }
          <button type="button" class="pr-btn pr-btn-sm" id="pr-fb-copy-email">이메일 복사 · ${SUPPORT_EMAIL}</button>
        </div>
      </div>
    </div>
  `;

  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  const syncViewportBounds = () => {
    if (!vv) return;
    backdrop.style.top = `${Math.max(0, Math.round(vv.offsetTop))}px`;
    backdrop.style.height = `${Math.max(200, Math.round(vv.height))}px`;
    backdrop.style.bottom = 'auto';
  };
  if (vv) {
    syncViewportBounds();
    vv.addEventListener('resize', syncViewportBounds);
    vv.addEventListener('scroll', syncViewportBounds);
  }

  const close = () => {
    if (vv) {
      vv.removeEventListener('resize', syncViewportBounds);
      vv.removeEventListener('scroll', syncViewportBounds);
    }
    backdrop.remove();
  };
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  document.body.appendChild(backdrop);

  const curLang = getSavedLang();
  if (curLang !== 'ko') {
    translateDomTree(backdrop, curLang);
  }

  const msgEl = document.getElementById('pr-fb-msg') as HTMLTextAreaElement | null;
  const countEl = document.getElementById('pr-fb-count');
  const contactEl = document.getElementById('pr-fb-contact') as HTMLInputElement | null;
  const hpEl = document.getElementById('pr-fb-hp') as HTMLInputElement | null;
  const metaEl = document.getElementById('pr-fb-include-meta') as HTMLInputElement | null;
  const errEl = document.getElementById('pr-fb-err');
  const submitBtn = document.getElementById('pr-fb-submit') as HTMLButtonElement | null;
  const formWrap = document.getElementById('pr-fb-form-wrap');
  const doneWrap = document.getElementById('pr-fb-done-wrap');

  const showErr = (text: string) => {
    if (!errEl) return;
    if (!text) {
      errEl.textContent = '';
      errEl.classList.add('hidden');
      return;
    }
    errEl.textContent = translateText(text, curLang);
    errEl.classList.remove('hidden');
  };

  document.getElementById('pr-fb-close')?.addEventListener('click', close);
  document.getElementById('pr-fb-cancel')?.addEventListener('click', close);
  document.getElementById('pr-fb-done-close')?.addEventListener('click', close);
  document.getElementById('pr-fb-copy-email')?.addEventListener('click', () => {
    void navigator.clipboard?.writeText(SUPPORT_EMAIL).then(
      () => opts.onToast?.(`이메일 주소를 복사했어요 · ${SUPPORT_EMAIL}`),
      () => opts.onToast?.(SUPPORT_EMAIL),
    );
  });

  backdrop.querySelectorAll<HTMLButtonElement>('[data-fb-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.fbCat as FeedbackCategory | undefined;
      if (!next) return;
      selectedCat = next;
      backdrop.querySelectorAll<HTMLButtonElement>('[data-fb-cat]').forEach((b) => {
        const active = b.dataset.fbCat === selectedCat;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-checked', active ? 'true' : 'false');
      });
    });
  });

  msgEl?.addEventListener('input', () => {
    if (countEl) countEl.textContent = `${msgEl.value.length} / 1500`;
    showErr('');
  });

  submitBtn?.addEventListener('click', () => {
    if (submitting || !hasApi) return;
    const message = (msgEl?.value || '').trim();
    if (message.length < 5) {
      showErr('내용을 5자 이상 적어 주세요.');
      msgEl?.focus();
      return;
    }
    submitting = true;
    showErr('');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = translateText('보내는 중…', curLang);
    }
    const payload = {
      category: selectedCat,
      message,
      contact: (contactEl?.value || '').trim().slice(0, 120),
      website: (hpEl?.value || '').trim(),
      meta: metaEl?.checked ? collectDeviceMeta(opts.currentView) : undefined,
    };

    const endpoint = `${opts.convertApiUrl.replace(/\/+$/, '')}/api/feedback`;
    void fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        if (!res.ok || body.ok === false) {
          throw new Error(body.error || '지금은 전송하지 못했어요. 잠시 후 다시 시도해 주세요.');
        }
        formWrap?.classList.add('hidden');
        doneWrap?.classList.remove('hidden');
        if (curLang !== 'ko' && doneWrap) {
          translateDomTree(doneWrap, curLang);
        }
        opts.onToast?.('피드백을 잘 받았어요.');
      })
      .catch((e) => {
        showErr(e instanceof Error ? e.message : '전송하지 못했어요. 아래 이메일이나 GitHub를 이용해 주세요.');
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = translateText('의견 보내기', curLang);
        }
      })
      .finally(() => {
        submitting = false;
      });
  });

  const revealOnKeyboard = (el: HTMLElement) => {
    const scrollIt = () => {
      syncViewportBounds();
      try {
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      } catch {
        el.scrollIntoView();
      }
    };
    window.setTimeout(scrollIt, 120);
    window.setTimeout(scrollIt, 340);
  };
  msgEl?.addEventListener('focus', () => revealOnKeyboard(msgEl));
  contactEl?.addEventListener('focus', () => revealOnKeyboard(contactEl));

  // Avoid auto-popping the virtual keyboard over the modal on touch devices
  const isTouchDevice =
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(pointer: coarse)').matches || navigator.maxTouchPoints > 0);
  if (!isTouchDevice) {
    msgEl?.focus();
  }
}
