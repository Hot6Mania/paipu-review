/**
 * In-app reader modal for Privacy Policy, Terms of Service, and Support pages.
 * Used in native Android / Windows app shells (where internal AssetLoader routes
 * do not expose standalone /privacy/, /terms/, /support/ pages) and works 100% offline.
 */

import privacyHtml from '../../public/privacy/index.html?raw';
import termsHtml from '../../public/terms/index.html?raw';
import supportHtml from '../../public/support/index.html?raw';
import { getSavedLang, translateDomTree, type AppLang } from './i18n.ts';

export type LegalDocKind = 'privacy' | 'terms' | 'support';

const DOC_RAW: Record<LegalDocKind, string> = {
  privacy: privacyHtml,
  terms: termsHtml,
  support: supportHtml,
};

const DOC_TITLES: Record<LegalDocKind, Record<AppLang, string>> = {
  privacy: {
    ko: '개인정보처리방침',
    ja: 'プライバシーポリシー',
    en: 'Privacy Policy',
    'zh-tw': '隱私權政策',
  },
  terms: {
    ko: '이용약관',
    ja: '利用規約',
    en: 'Terms of Service',
    'zh-tw': '服務條款',
  },
  support: {
    ko: '지원',
    ja: 'サポート',
    en: 'Support',
    'zh-tw': '支援',
  },
};

function extractLegalSectionHtml(kind: LegalDocKind, lang: AppLang): string {
  const raw = DOC_RAW[kind] || '';
  if (typeof DOMParser === 'undefined') return '';
  const doc = new DOMParser().parseFromString(raw, 'text/html');
  const sec =
    doc.getElementById(lang) ||
    doc.getElementById('ko') ||
    doc.getElementById('en') ||
    doc.querySelector('section.card');
  if (!sec) return '';
  // Strip any script tags defensively (bundled HTML is static, extra belt-and-suspenders)
  sec.querySelectorAll('script').forEach((s) => s.remove());
  // Ensure external links open cleanly without trapping inside the modal
  sec.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((a) => {
    const href = a.getAttribute('href') || '';
    if (href.startsWith('http://') || href.startsWith('https://')) {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    }
  });
  return sec.innerHTML;
}

export function openLegalModal(initialKind: LegalDocKind): void {
  document.getElementById('pr-legal-backdrop')?.remove();

  let curKind: LegalDocKind = initialKind;
  const curLang = getSavedLang();

  const backdrop = document.createElement('div');
  backdrop.id = 'pr-legal-backdrop';
  backdrop.className = 'pr-modal-backdrop pr-guide-modal-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');

  const renderInner = () => {
    const title = DOC_TITLES[curKind][curLang] || DOC_TITLES[curKind].ko;
    backdrop.setAttribute('aria-label', title);
    const bodyHtml = extractLegalSectionHtml(curKind, curLang);
    backdrop.innerHTML = `
      <div class="pr-modal pr-guide-modal pr-legal-modal">
        <div class="pr-guide-modal-head">
          <div class="pr-legal-tabs" role="tablist">
            ${(['privacy', 'terms', 'support'] as const)
              .map(
                (k) => `
              <button
                type="button"
                class="pr-btn pr-btn-sm pr-legal-tab${k === curKind ? ' is-active' : ''}"
                data-legal-tab="${k}"
                role="tab"
                aria-selected="${k === curKind ? 'true' : 'false'}"
              >${DOC_TITLES[k][curLang] || DOC_TITLES[k].ko}</button>
            `,
              )
              .join('')}
          </div>
          <button type="button" class="pr-guide-close" id="pr-legal-close" aria-label="닫기">×</button>
        </div>
        <div class="pr-legal-body">${bodyHtml}</div>
        <div class="pr-guide-modal-actions" style="margin-top:12px">
          <button type="button" class="pr-btn pr-btn-primary pr-guide-cta" id="pr-legal-ok">확인</button>
        </div>
      </div>
    `;
    if (curLang !== 'ko') {
      const okBtn = backdrop.querySelector<HTMLElement>('#pr-legal-ok');
      if (okBtn) translateDomTree(okBtn, curLang);
      const closeBtn = backdrop.querySelector<HTMLElement>('#pr-legal-close');
      if (closeBtn) translateDomTree(closeBtn, curLang);
    }

    const close = () => backdrop.remove();
    backdrop.querySelector('#pr-legal-close')?.addEventListener('click', close);
    backdrop.querySelector('#pr-legal-ok')?.addEventListener('click', close);
    backdrop.querySelectorAll<HTMLButtonElement>('[data-legal-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.legalTab as LegalDocKind | undefined;
        if (next && next !== curKind) {
          curKind = next;
          renderInner();
        }
      });
    });
    // Intercept relative legal doc links inside the body (e.g. /privacy/, /terms/, /support/)
    backdrop.querySelectorAll<HTMLAnchorElement>('.pr-legal-body a[href]').forEach((a) => {
      const href = a.getAttribute('href') || '';
      const norm = href.replace(/\/+$/, '');
      if (norm === '/privacy' || norm === '/terms' || norm === '/support') {
        a.addEventListener('click', (ev) => {
          ev.preventDefault();
          curKind = norm.slice(1) as LegalDocKind;
          renderInner();
        });
      }
    });
  };

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) backdrop.remove();
  });

  renderInner();
  document.body.appendChild(backdrop);
}
