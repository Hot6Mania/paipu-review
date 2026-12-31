/**
 * Reusable modal dialogs and floating status banners:
 *  - Confirm Delete dialog (`#pr-confirm-modal`)
 *  - Native App Update dialog (`#pr-upd-modal`) + live progress sync
 *  - Background Review floating pill (`#pr-bg-review-pill`)
 */

import type { ReviewResultV1 } from '../engines/types.ts';
import {
  applyNativeOtaUpdate,
  getDesktopPlatform,
  getNativeUpdateDownloadState,
  installNativeAndroidUpdate,
  isAndroidNativeApp,
  isDesktopNativeApp,
  launchPendingNativeUpdateInstall,
  type NativeUpdateDownloadState,
  type NativeUpdateInfo,
} from '../native/androidBridge.ts';
import { buildPrioritizedUpdateNotes } from '../native/updateNotes.ts';
import { translateDomTree, translateText, type AppLang } from './i18n.ts';
import { esc } from './uiUtils.ts';

export function showConfirmModal(
  lang: AppLang,
  title: string,
  message: string,
  confirmLabel = '삭제',
): Promise<boolean> {
  return new Promise((resolve) => {
    document.getElementById('pr-confirm-modal')?.remove();
    const wrap = document.createElement('div');
    wrap.id = 'pr-confirm-modal';
    wrap.className = 'pr-confirm-backdrop';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    const trTitle = translateText(title, lang);
    const trMsg = translateText(message, lang);
    const trConfirm = translateText(confirmLabel, lang);
    const trCancel = translateText('취소', lang);
    wrap.innerHTML = `
      <div class="pr-confirm-dialog">
        <div class="pr-confirm-head">
          <span class="pr-confirm-ico" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
          </span>
          <h3>${esc(trTitle)}</h3>
        </div>
        <p class="pr-confirm-msg">${esc(trMsg).replace(/\n/g, '<br/>')}</p>
        <div class="pr-confirm-acts">
          <button type="button" class="pr-btn pr-btn-sm" id="pr-confirm-cancel">${esc(trCancel)}</button>
          <button type="button" class="pr-btn pr-btn-sm pr-btn-danger" id="pr-confirm-ok">${esc(trConfirm)}</button>
        </div>
      </div>
    `;
    let settled = false;
    const done = (val: boolean) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('keydown', onKey);
      wrap.remove();
      resolve(val);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        done(false);
      }
    };
    window.addEventListener('keydown', onKey);
    wrap.addEventListener('click', (ev) => {
      if (ev.target === wrap) done(false);
    });
    wrap.querySelector('#pr-confirm-cancel')?.addEventListener('click', () => done(false));
    wrap.querySelector('#pr-confirm-ok')?.addEventListener('click', () => done(true));
    document.body.appendChild(wrap);
    translateDomTree(wrap, lang);
    (wrap.querySelector('#pr-confirm-cancel') as HTMLButtonElement | null)?.focus();
  });
}

export function syncOpenUpdateModalState(st: NativeUpdateDownloadState, lang: AppLang): void {
  const modal = document.getElementById('pr-upd-modal');
  if (!modal) return;
  const targetVer = modal.getAttribute('data-upd-ver') || '';
  if (targetVer && st.version && targetVer !== st.version) return;

  const progBox = modal.querySelector('#pr-upd-prog') as HTMLElement | null;
  const fillEl = modal.querySelector('#pr-upd-fill') as HTMLElement | null;
  const statusEl = modal.querySelector('#pr-upd-status') as HTMLElement | null;
  const nowBtn = modal.querySelector('#pr-upd-now') as HTMLButtonElement | null;
  const laterBtn = modal.querySelector('#pr-upd-later') as HTMLButtonElement | null;

  if (st.state === 'downloading' || st.state === 'applying') {
    progBox?.classList.remove('hidden');
    if (fillEl) fillEl.style.width = `${st.state === 'applying' ? 100 : st.progress}%`;
    if (statusEl) {
      statusEl.textContent = translateText(
        st.state === 'applying'
          ? '업데이트가 완료되면 다시 켜집니다'
          : st.kind === 'ota'
            ? `업데이트 적용 중… ${st.progress}% · 완료되면 다시 켜집니다`
            : `업데이트 다운로드 중… ${st.progress}% · 완료되면 다시 켜집니다`,
        lang,
      );
    }
    if (nowBtn) {
      nowBtn.disabled = true;
      nowBtn.textContent = translateText(st.state === 'applying' ? '적용 중…' : '다운로드 중…', lang);
    }
    if (laterBtn) {
      laterBtn.disabled = false;
      laterBtn.textContent = translateText('백그라운드로', lang);
    }
  } else if (st.state === 'ready' && st.ready) {
    progBox?.classList.remove('hidden');
    if (fillEl) fillEl.style.width = '100%';
    if (statusEl) statusEl.textContent = translateText('다운로드 완료 · 바로 설치할 수 있습니다.', lang);
    if (nowBtn) {
      nowBtn.disabled = false;
      nowBtn.textContent = translateText('지금 설치', lang);
    }
    if (laterBtn) {
      laterBtn.disabled = false;
      laterBtn.textContent = translateText('나중에', lang);
    }
  } else if (st.state === 'error') {
    progBox?.classList.remove('hidden');
    if (statusEl) statusEl.textContent = translateText(`업데이트 실패: ${st.error || '다운로드 오류'}`, lang);
    if (nowBtn) {
      nowBtn.disabled = false;
      nowBtn.textContent = translateText('다시 시도', lang);
    }
    if (laterBtn) {
      laterBtn.disabled = false;
      laterBtn.textContent = translateText('나중에', lang);
    }
  }
}

export function showNativeUpdateModal(opts: {
  info: NativeUpdateInfo;
  lang: AppLang;
  cachedBgState: NativeUpdateDownloadState | null;
  showToast: (msg: string) => void;
}): void {
  const { info, lang, cachedBgState, showToast } = opts;
  document.getElementById('pr-upd-modal')?.remove();
  const prioritized = buildPrioritizedUpdateNotes(info);
  const hasMulti = prioritized.length > 1;
  const hasMajorOrMinorBoost =
    hasMulti && prioritized.some((item) => item.tier === 'major' || item.tier === 'minor');

  const isOtaUpdate =
    isAndroidNativeApp() &&
    info.updateKind === 'ota' &&
    Boolean(info.otaUrl) &&
    typeof window.PaipuAndroid?.downloadAndApplyOtaUpdate === 'function';

  const subtitleText = hasMulti
    ? `새 버전(v${info.latestVersion})까지 총 ${prioritized.length}개 버전의 변경사항이 있습니다.`
    : `새 버전(v${info.latestVersion})으로 업데이트 하시겠습니까?`;

  const changelogHtml = prioritized.length
    ? `
      <div class="pr-upd-changelog" aria-label="버전별 변경사항">
        ${prioritized
          .map((item) => {
            const badges: string[] = [];
            if (item.tier === 'major') {
              badges.push('<span class="pr-upd-badge is-major">대규모 업데이트</span>');
            } else if (item.tier === 'minor') {
              badges.push('<span class="pr-upd-badge is-minor">주요 업데이트</span>');
            }
            if (item.isLatest) {
              badges.push('<span class="pr-upd-badge is-latest">최신</span>');
            }
            const cardCls =
              item.tier === 'major'
                ? 'pr-upd-ver-card is-major'
                : item.tier === 'minor'
                  ? 'pr-upd-ver-card is-minor'
                  : 'pr-upd-ver-card';
            const itemsHtml = item.lines.length
              ? `<ul class="pr-upd-ver-list">${item.lines.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>`
              : `<p class="pr-upd-ver-empty">세부 변경사항 없음</p>`;
            return `
              <div class="${cardCls}">
                <div class="pr-upd-ver-head">
                  <strong>v${esc(item.version)}</strong>
                  <div class="pr-upd-ver-badges">${badges.join('')}</div>
                </div>
                ${itemsHtml}
              </div>
            `;
          })
          .join('')}
      </div>
    `
    : '';

  const curBgState = getNativeUpdateDownloadState() || cachedBgState;
  const isAlreadyDownloading =
    isAndroidNativeApp() &&
    (curBgState?.state === 'downloading' || curBgState?.state === 'applying') &&
    curBgState.version === info.latestVersion;
  const isAlreadyReady =
    isAndroidNativeApp() &&
    !isOtaUpdate &&
    curBgState?.state === 'ready' &&
    curBgState.ready &&
    curBgState.version === info.latestVersion;

  const backdrop = document.createElement('div');
  backdrop.id = 'pr-upd-modal';
  backdrop.className = 'pr-upd-backdrop';
  backdrop.setAttribute('data-upd-ver', info.latestVersion);
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', '앱 업데이트 안내');
  backdrop.innerHTML = `
    <div class="pr-upd-dialog">
      <div class="pr-upd-head">
        <strong>업데이트 버전이 있습니다</strong>
        <span class="pr-pill">v${esc(info.currentVersion)} → v${esc(info.latestVersion)}</span>
      </div>
      <div class="pr-upd-subrow">
        <p class="pr-upd-msg">${esc(subtitleText)}</p>
        ${hasMajorOrMinorBoost ? '<span class="pr-upd-priority-hint">주요 업데이트 우선 표시</span>' : ''}
      </div>
      ${changelogHtml}
      <div class="pr-upd-prog ${isAlreadyDownloading || isAlreadyReady ? '' : 'hidden'}" id="pr-upd-prog">
        <div class="pr-progress-track"><div class="pr-progress-fill" id="pr-upd-fill" style="width:${isAlreadyReady ? 100 : isAlreadyDownloading ? curBgState!.progress : 0}%"></div></div>
        <span class="pr-muted" id="pr-upd-status" style="font-size:0.82rem">${
          isAlreadyReady
            ? '다운로드 완료 · 바로 설치할 수 있습니다.'
            : isAlreadyDownloading
              ? `업데이트 다운로드 중… ${curBgState!.progress}% · 완료되면 다시 켜집니다`
              : '다운로드 준비 중…'
        }</span>
      </div>
      <div class="pr-upd-actions" id="pr-upd-actions">
        <button type="button" class="pr-btn" id="pr-upd-later">${isAlreadyDownloading ? '백그라운드로' : '나중에'}</button>
        <button type="button" class="pr-btn pr-btn-primary" id="pr-upd-now" ${isAlreadyDownloading ? 'disabled' : ''}>${
          isAlreadyReady ? '지금 설치' : isAlreadyDownloading ? '다운로드 중…' : '지금 업데이트'
        }</button>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);
  translateDomTree(backdrop, lang);

  let downloadingNow = isAlreadyDownloading;
  const close = () => backdrop.remove();
  const laterBtn = backdrop.querySelector('#pr-upd-later') as HTMLButtonElement | null;
  const nowBtn = backdrop.querySelector('#pr-upd-now') as HTMLButtonElement | null;
  const progBox = backdrop.querySelector('#pr-upd-prog') as HTMLElement | null;
  const fillEl = backdrop.querySelector('#pr-upd-fill') as HTMLElement | null;
  const statusEl = backdrop.querySelector('#pr-upd-status') as HTMLElement | null;

  const isCurrentlyDownloading = () => {
    if (isAndroidNativeApp()) {
      const live = getNativeUpdateDownloadState() || cachedBgState;
      if (live && live.version === info.latestVersion) {
        return live.state === 'downloading';
      }
    }
    return downloadingNow;
  };

  laterBtn?.addEventListener('click', () => {
    if (isCurrentlyDownloading() && isAndroidNativeApp()) {
      close();
      showToast('백그라운드에서 업데이트를 계속 다운로드합니다.');
      return;
    }
    close();
  });
  backdrop.addEventListener('click', (ev) => {
    if (ev.target !== backdrop) return;
    if (isCurrentlyDownloading() && isAndroidNativeApp()) {
      close();
      showToast('백그라운드에서 업데이트를 계속 다운로드합니다.');
    } else if (!isCurrentlyDownloading()) {
      close();
    }
  });

  nowBtn?.addEventListener('click', async () => {
    // Android seamless background flow: close modal immediately and show prominent top progress pill!
    if (isAndroidNativeApp()) {
      close();
      if (isOtaUpdate && info.otaUrl) {
        renderBackgroundUpdateBanner(
          { state: 'downloading', version: info.latestVersion, progress: 0, error: '', ready: false, kind: 'ota' },
          lang,
          showToast,
        );
        try {
          await applyNativeOtaUpdate(info.otaUrl, info.latestVersion);
          return;
        } catch (err) {
          // Automatic fallback to full APK background update if OTA bundle fails and APK URL exists
          if (info.apkUrl) {
            renderBackgroundUpdateBanner(
              { state: 'downloading', version: info.latestVersion, progress: 0, error: '', ready: false, kind: 'apk' },
              lang,
              showToast,
            );
            void installNativeAndroidUpdate(info.apkUrl, info.latestVersion).catch((e) => {
              renderBackgroundUpdateBanner(null, lang, showToast);
              showToast(`업데이트 실패: ${e instanceof Error ? e.message : String(e)}`);
            });
            return;
          }
          renderBackgroundUpdateBanner(null, lang, showToast);
          showToast(`업데이트 실패: ${err instanceof Error ? err.message : String(err)}`);
          return;
        }
      }

      if (!info.apkUrl) {
        showToast('업데이트 설치 파일을 찾지 못했습니다.');
        return;
      }
      if (!isAlreadyReady) {
        renderBackgroundUpdateBanner(
          { state: 'downloading', version: info.latestVersion, progress: 0, error: '', ready: false, kind: 'apk' },
          lang,
          showToast,
        );
      }
      try {
        await installNativeAndroidUpdate(info.apkUrl, info.latestVersion);
      } catch (err) {
        renderBackgroundUpdateBanner(null, lang, showToast);
        showToast(`업데이트 실패: ${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }

    // Desktop (Windows Tauri) updater flow
    downloadingNow = true;
    if (nowBtn) {
      nowBtn.disabled = true;
      nowBtn.textContent = translateText('다운로드 중…', lang);
    }
    if (laterBtn) {
      laterBtn.disabled = true;
    }
    progBox?.classList.remove('hidden');
    const dlLabel = isDesktopNativeApp() ? '설치 파일 다운로드 중…' : 'APK 다운로드 중…';
    if (statusEl) statusEl.textContent = translateText(`${dlLabel} 0%`, lang);
    try {
      const res = await installNativeAndroidUpdate(info.apkUrl, info.latestVersion, (pct) => {
        const clamped = Math.max(0, Math.min(100, Math.round(pct)));
        if (fillEl) fillEl.style.width = `${clamped}%`;
        if (statusEl) statusEl.textContent = translateText(`${dlLabel} ${clamped}%`, lang);
      });
      downloadingNow = false;
      if (fillEl) fillEl.style.width = '100%';
      if (isDesktopNativeApp()) {
        const plat = getDesktopPlatform();
        if (plat === 'macos') {
          if (statusEl) {
            statusEl.textContent = translateText(
              '설치 파일을 열었어요. 앱을 응용 프로그램 폴더로 옮겨 주세요.',
              lang,
            );
          }
          if (laterBtn) {
            laterBtn.disabled = false;
            laterBtn.textContent = translateText('닫기', lang);
          }
        } else if (plat === 'linux') {
          if (statusEl) {
            statusEl.textContent = translateText(
              '새 버전 파일을 다운로드 폴더에 저장했어요. 폴더에서 바로 실행할 수 있어요.',
              lang,
            );
          }
          if (laterBtn) {
            laterBtn.disabled = false;
            laterBtn.textContent = translateText('닫기', lang);
          }
        } else {
          if (statusEl) statusEl.textContent = translateText('업데이트 설치 후 앱이 자동으로 다시 시작됩니다…', lang);
          window.setTimeout(close, 800);
        }
      } else if (res.launched) {
        if (statusEl) statusEl.textContent = translateText('설치 화면을 여는 중…', lang);
        close();
      } else {
        if (statusEl) statusEl.textContent = translateText('다운로드 완료 · 바로 설치할 수 있습니다.', lang);
        if (nowBtn) {
          nowBtn.disabled = false;
          nowBtn.textContent = translateText('지금 설치', lang);
        }
        if (laterBtn) {
          laterBtn.disabled = false;
          laterBtn.textContent = translateText('나중에', lang);
        }
      }
    } catch (err) {
      downloadingNow = false;
      if (nowBtn) {
        nowBtn.disabled = false;
        nowBtn.textContent = translateText('다시 시도', lang);
      }
      if (laterBtn) {
        laterBtn.disabled = false;
        laterBtn.textContent = translateText('나중에', lang);
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (statusEl) statusEl.textContent = translateText(`업데이트 실패: ${msg}`, lang);
      showToast(`업데이트 실패: ${msg}`);
    }
  });
}

export function renderBackgroundUpdateBanner(
  st: NativeUpdateDownloadState | null,
  lang: AppLang,
  showToast: (msg: string) => void,
): void {
  const id = 'pr-bg-update-pill';
  let el = document.getElementById(id);

  const visible =
    st != null &&
    (st.state === 'downloading' || st.state === 'applying' || (st.state === 'ready' && st.ready));
  if (!visible || !st) {
    el?.remove();
    return;
  }

  if (!el) {
    el = document.createElement('div');
    el.id = id;
    el.className = 'pr-bg-upd-pill';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }

  const verTxt = st.version ? `v${st.version}` : '새 버전';
  if (st.state === 'ready' && st.ready) {
    if (el.dataset.mode !== 'ready' || el.dataset.ver !== st.version || el.dataset.lang !== lang) {
      el.dataset.mode = 'ready';
      el.dataset.ver = st.version;
      el.dataset.lang = lang;
      el.classList.remove('is-minimized');
      el.classList.add('is-ready');
      el.innerHTML = `
        <div class="pr-bg-upd-row">
          <span class="pr-bg-upd-ico is-done" aria-hidden="true">✓</span>
          <div class="pr-bg-upd-copy">
            <strong>${esc(translateText(`${verTxt} 업데이트 준비 완료`, lang))}</strong>
            <span>${esc(translateText('눌러서 바로 설치를 진행하세요', lang))}</span>
          </div>
          <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-bg-upd-install">${esc(translateText('지금 설치', lang))}</button>
        </div>
      `;
      el.querySelector('#pr-bg-upd-install')?.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        try {
          if (!(await launchPendingNativeUpdateInstall())) {
            showToast('설치 화면을 열지 못했습니다. 다시 시도해 주세요.');
          }
        } catch {
          showToast('설치 화면을 열지 못했습니다. 다시 시도해 주세요.');
        }
      });
    }
    return;
  }

  if (el.dataset.mode !== 'active' || el.dataset.lang !== lang) {
    el.dataset.mode = 'active';
    el.dataset.lang = lang;
    el.classList.remove('is-ready');
    el.innerHTML = `
      <div class="pr-bg-upd-row">
        <span class="pr-bg-upd-dot" aria-hidden="true"></span>
        <div class="pr-bg-upd-copy">
          <strong id="pr-bg-upd-title"></strong>
          <span id="pr-bg-upd-sub"></span>
        </div>
        <strong class="pr-bg-upd-pct" id="pr-bg-upd-pct"></strong>
      </div>
      <div class="pr-bg-upd-track"><div class="pr-bg-upd-fill" id="pr-bg-upd-fill"></div></div>
    `;
    el.onclick = () => el?.classList.toggle('is-minimized');
  }

  const pct = st.state === 'applying' ? 100 : Math.max(0, Math.min(100, Math.round(st.progress)));
  const tEl = el.querySelector('#pr-bg-upd-title');
  const sEl = el.querySelector('#pr-bg-upd-sub');
  const pEl = el.querySelector('#pr-bg-upd-pct');
  const fEl = el.querySelector('#pr-bg-upd-fill') as HTMLElement | null;
  if (tEl) {
    tEl.textContent = translateText(
      st.state === 'applying' ? `${verTxt} 업데이트 적용 중…` : `${verTxt} 업데이트 중…`,
      lang,
    );
  }
  if (sEl) {
    sEl.textContent = translateText(
      st.state === 'applying'
        ? '업데이트가 완료되면 다시 켜집니다'
        : st.kind === 'ota'
          ? '업데이트가 완료되면 다시 켜집니다'
          : '업데이트가 완료되면 다시 켜집니다',
      lang,
    );
  }
  if (pEl) pEl.textContent = `${pct}%`;
  if (fEl) fEl.style.width = `${pct}%`;
}

export interface BgReviewBannerState {
  lang: AppLang;
  showRunning: boolean;
  pct: number;
  title: string;
  batchTxt: string;
  detail: string;
  done: {
    result: ReviewResultV1;
    focusSeat: number;
    elapsed: string;
    count: number;
  } | null;
  onViewProgress: () => void;
  onOpenDone: () => void;
  onDismissDone: () => void;
}

export function renderBackgroundReviewBanner(state: BgReviewBannerState): void {
  const id = 'pr-bg-review-pill';
  let el = document.getElementById(id);

  if (!state.showRunning && !state.done) {
    el?.remove();
    return;
  }

  if (!el) {
    el = document.createElement('div');
    el.id = id;
    el.className = 'pr-bg-pill';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }

  if (state.showRunning) {
    if (el.dataset.mode !== 'running' || el.dataset.lang !== state.lang) {
      el.dataset.mode = 'running';
      el.dataset.lang = state.lang;
      el.classList.remove('is-done');
      el.innerHTML = `
        <div class="pr-bg-pill-top" title="누르면 작게 접기 / 펼치기">
          <span class="pr-bg-dot" aria-hidden="true"></span>
          <div class="pr-bg-pill-txt">
            <strong id="pr-bg-title"></strong>
            <span id="pr-bg-detail"></span>
          </div>
          <strong class="pr-bg-pct" id="pr-bg-pct"></strong>
          <button type="button" class="pr-btn pr-btn-sm pr-bg-view-btn" id="pr-bg-view-btn">진행 보기</button>
        </div>
        <div class="pr-bg-track"><div class="pr-bg-fill" id="pr-bg-fill"></div></div>
      `;
      translateDomTree(el, state.lang);
      el.querySelector('#pr-bg-view-btn')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        state.onViewProgress();
      });
      el.onclick = (ev) => {
        if ((ev.target as HTMLElement | null)?.closest('button')) return;
        el?.classList.toggle('is-minimized');
      };
    }
    const tEl = el.querySelector('#pr-bg-title');
    const dEl = el.querySelector('#pr-bg-detail');
    const pEl = el.querySelector('#pr-bg-pct');
    const fEl = el.querySelector('#pr-bg-fill') as HTMLElement | null;
    if (tEl) tEl.textContent = translateText(`백그라운드 복기 중 · ${state.title}${state.batchTxt}`, state.lang);
    if (dEl) dEl.textContent = translateText(state.detail, state.lang);
    if (pEl) pEl.textContent = `${state.pct}%`;
    if (fEl) fEl.style.width = `${state.pct}%`;
    return;
  }

  if (state.done) {
    if (el.dataset.mode !== 'done' || el.dataset.doneId !== state.done.result.paipu_id || el.dataset.lang !== state.lang) {
      el.dataset.mode = 'done';
      el.dataset.doneId = state.done.result.paipu_id;
      el.dataset.lang = state.lang;
      el.classList.remove('is-minimized');
      el.classList.add('is-done');
      el.onclick = null;
      const label =
        state.done.count > 1
          ? `${state.done.count}개 모델 비교 복기 완료 · ${state.done.elapsed}초`
          : `복기 완료 · ${state.done.elapsed}초`;
      el.innerHTML = `
        <div class="pr-bg-pill-top">
          <span class="pr-bg-done-ico" aria-hidden="true">✓</span>
          <div class="pr-bg-pill-txt">
            <strong>${esc(label)}</strong>
            <span>저장 완료 · 지금 바로 결과를 확인할 수 있습니다</span>
          </div>
          <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-bg-open-btn">복기 열기</button>
          <button type="button" class="pr-btn pr-btn-sm" id="pr-bg-dismiss-btn" aria-label="닫기">×</button>
        </div>
      `;
      translateDomTree(el, state.lang);
      el.querySelector('#pr-bg-open-btn')?.addEventListener('click', () => state.onOpenDone());
      el.querySelector('#pr-bg-dismiss-btn')?.addEventListener('click', () => state.onDismissDone());
    }
  }
}
