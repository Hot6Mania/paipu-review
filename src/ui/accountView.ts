/**
 * Account, Cloud Sync, Language Lock, Primary Models, Viewer HUD Preferences,
 * Platform Nicknames, and Native App Update view (`/account`), lazy-loaded on demand.
 */

import type { GameMode } from '../engines/types.ts';
import {
  DESKTOP_ASPECT_RATIOS,
  DESKTOP_RESOLUTION_PRESETS,
  getDesktopAspectLocked,
  getDesktopAspectRatioKey,
  getDesktopFullscreen,
  getDesktopResolutionId,
  setDesktopAspectLock,
  setDesktopFullscreen,
  setDesktopWindowResolution,
  type DesktopAspectRatioKey,
} from '../native/desktopBridge.ts';
import {
  checkNativeAndroidUpdate,
  getAndroidAppInfo,
  getFloatingBubblePref,
  getNativeUpdateDownloadState,
  hasNativeOverlayPermission,
  isAndroidNativeApp,
  isDesktopNativeApp,
  isFloatingBubbleSupported,
  isNativeApp,
  isSelfUpdateEnabled,
  launchPendingNativeUpdateInstall,
  openNativeOAuthUrl,
  type NativeUpdateDownloadState,
  type NativeUpdateInfo,
} from '../native/androidBridge.ts';
import {
  buildSocialLoginUrl,
  deleteCloudAccount,
  getSyncApiBase,
  logoutAllCloudDevices,
  logoutCloudAccount,
  requestLinkProviderUrl,
  unlinkProvider,
  type AuthProviders,
  type CloudUser,
} from '../storage/cloudSync.ts';
import type { StoredReviewRecord } from '../storage/reviewLibrary.ts';
import {
  addUserNicknameEntries,
  getDefaultStatsModePref,
  getUserDisplayName,
  NICKNAME_PLATFORMS,
  NICKNAME_PLATFORM_LABELS,
  normalizeNicknamePlatform,
  removeUserNicknameEntry,
  resolveEffectivePlayerName,
  setDefaultStatsModePref,
  setLibraryModelOrder,
  setPrimaryReviewModel,
  setUserDisplayName,
  type DefaultStatsModePref,
  type NicknameEntry,
  type NicknamePlatform,
} from '../storage/userProfile.ts';
import {
  countCustomRoomReviewPrefs,
  getBuiltinBotForPlatform,
  getBuiltinPrismStyleForPlatform,
  getInheritedBotLabelForRoom,
  getInheritedPrismStyleLabelForRoom,
  getRoomReviewPrefs,
  resetRoomReviewPrefs,
  REVIEW_PLATFORM_GROUPS,
  ROOM_MIAI_BOTS,
  ROOM_MIAI_BOTS_3P,
  ROOM_PRISM_STYLES,
  ROOM_PRISM_STYLE_SHORT,
  setPlatformMiaiDefault,
  setPlatformPrismDefault,
  getPlayOnEnginePref,
  setPlayOnEnginePref,
  setRoomMiaiDefault,
  setRoomPrismDefault,
  type PlayOnEnginePref,
  type ReviewPlatformKey,
  type ReviewRoomKey,
  type RoomMiaiBotChoice,
  type RoomPrefScope,
  type RoomPrismStyleChoice,
} from '../storage/roomReviewPrefs.ts';
import { LANG_NATIVE_LABELS, normalizeLang, SUPPORTED_LANGS, translateText, type AppLang } from './i18n.ts';
import {
  applyAiColorPrefs,
  getAiColorPrefs,
  getCustomModelColorHex,
  getCustomModelColorSlot,
  isCustomAiColors,
  recommendCustomModelColor,
  resetAiColorPrefs,
  setCustomModelColor,
  type AiColorPrefs,
} from '../storage/aiColors.ts';
import {
  downloadLocalBackupFile,
  importLocalBackupText,
} from '../storage/localBackup.ts';
import {
  applyThemePref,
  getThemePref,
  resolveEffectiveTheme,
  type ThemePref,
} from '../storage/theme.ts';
import { resetAllAppSettings } from '../storage/settingsReset.ts';
import { esc, fmtDate } from './uiUtils.ts';

export type SettingsTabKey = 'general' | 'viewer' | 'models' | 'local_models' | 'account';

const expandedRoomPlatforms = new Set<ReviewPlatformKey>();
let activeRoomPrefScope: RoomPrefScope = '4p';
let activeSettingsTab: SettingsTabKey = 'general';

export function getActiveSettingsTab(): SettingsTabKey {
  return activeSettingsTab;
}

export function setActiveSettingsTab(tab: SettingsTabKey): void {
  activeSettingsTab = tab;
}

export interface AccountViewProps {
  root: HTMLElement;
  lang: AppLang;
  langLocked: boolean;
  desktopZoom: number;
  zoomLocked: boolean;
  cloudUser: CloudUser | null;
  authProviders: AuthProviders;
  cloudSyncing: boolean;
  cloudLastSyncAt: number;
  editingAccountName: boolean;
  libraryCount: number;
  allRecords: StoredReviewRecord[];
  userNicknames: string[];
  userNicknameEntries: NicknameEntry[];
  accountNickPlatform: NicknamePlatform;
  primaryModel4p: string;
  primaryModel3p: string;
  libModelOrder4p: string[];
  libModelOrder3p: string[];
  statsOnlyMine: boolean;
  availableAndroidUpdate: NativeUpdateInfo | null;
  nativeUpdateDownloadState: NativeUpdateDownloadState | null;
  modelOptions4p: Array<{ version: string; label: string; engine: string }>;
  modelOptions3p: Array<{ version: string; label: string; engine: string }>;
  seatSuggestions: Array<{ name: string; platform: NicknamePlatform; count: number }>;
  setCloudUser: (u: CloudUser | null) => void;
  setEditingAccountName: (v: boolean) => void;
  setPrimaryModels: (mode: GameMode, v: string) => void;
  setLibModelOrder: (mode: GameMode, v: string[]) => void;
  setAccountNickPlatform: (p: NicknamePlatform) => void;
  setAvailableAndroidUpdate: (info: NativeUpdateInfo | null) => void;
  onSyncNow: () => void;
  onGotoModels: () => void;
  onSettingsTabChange?: (next: SettingsTabKey) => void;
  mountLocalModels?: (container: HTMLElement) => void;
  onRoomReviewPrefsChanged?: () => void;
  onLanguageChange: (lang: AppLang) => void;
  onLanguageLockChange: (locked: boolean) => void;
  onDesktopZoomChange: (scale: number) => void;
  onZoomLockChange: (locked: boolean) => void;
  onStatsOnlyMineChange: (onlyMine: boolean) => void;
  onDefaultStatsModeChange?: (pref: DefaultStatsModePref) => void;
  onNicknamesChanged: (entries: NicknameEntry[], autoEnableOnlyMine: boolean) => void;
  onAccountButtonRefresh: () => void;
  onShowUpdatePrompt: (info: NativeUpdateInfo) => void;
  onConfirmAction?: (title: string, message: string, confirmLabel: string) => Promise<boolean>;
  onLocalBackupRestored?: () => void;
  onFloatingBubbleToggle?: (enabled: boolean) => void;
  onBindBubbleHelp?: (btn: HTMLElement) => void;
  canReturnToViewer?: boolean;
  onReturnToViewer?: () => void;
  showToast: (msg: string) => void;
  render: () => void;
}

export function renderAccountView(props: AccountViewProps): void {
  const apiBase = getSyncApiBase();
  const discordSvg = `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg>`;
  const githubSvg = `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.18 1.76 1.18 1.02 1.76 2.69 1.25 3.35.95.1-.74.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.18-3.09-.12-.29-.51-1.46.11-3.04 0 0 .97-.31 3.16 1.18a10.96 10.96 0 0 1 5.76 0c2.19-1.49 3.16-1.18 3.16-1.18.62 1.58.23 2.75.11 3.04.74.81 1.18 1.83 1.18 3.09 0 4.41-2.69 5.39-5.26 5.67.41.36.78 1.06.78 2.14 0 1.54-.01 2.79-.01 3.17 0 .31.21.67.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5z"/></svg>`;

  const syncCardHtml = props.cloudUser
    ? (() => {
        const u = props.cloudUser!;
        const lastSyncStr = props.cloudLastSyncAt ? fmtDate(props.cloudLastSyncAt) : '동기화 기록 없음';
        const identities = u.identities?.length
          ? u.identities
          : [
              {
                provider: u.provider,
                providerUid: '',
                username: u.username,
                displayName: u.displayName,
                avatarUrl: u.avatarUrl,
                linkedAt: u.createdAt,
              },
            ];
        const discordId = identities.find((x) => x.provider === 'discord');
        const githubId = identities.find((x) => x.provider === 'github');
        const canUnlink = identities.length >= 2;
        const linkedRow = (
          prov: 'discord' | 'github',
          label: string,
          ico: string,
          entry: (typeof identities)[number] | undefined,
          enabled: boolean,
        ) => `
          <div class="pr-linked-row">
            <div class="pr-linked-left">
              <span class="pr-linked-ico is-${prov}">${ico}</span>
              <div>
                <strong>${label}</strong>
                <div class="pr-acct-sub">${entry ? `@${esc(entry.username)}` : '미연결'}</div>
              </div>
            </div>
            <div class="pr-linked-right">
              ${
                entry
                  ? `<span class="pr-pill is-linked">연결됨</span>${
                      canUnlink
                        ? `<button type="button" class="pr-btn pr-btn-sm" data-unlink-provider="${prov}">해제</button>`
                        : ''
                    }`
                  : `<button type="button" class="pr-btn pr-btn-sm pr-btn-primary" data-link-provider="${prov}" ${!enabled ? 'disabled' : ''}>연결하기</button>`
              }
            </div>
          </div>
        `;
        const shownAcctName = getUserDisplayName() || u.displayName;
        return `
          <section class="pr-card">
            <div class="pr-card-head">
              <h2>계정 · 클라우드 동기화</h2>
              <span class="pr-pill">${identities.length >= 2 ? 'Discord + GitHub' : esc(u.provider === 'discord' ? 'Discord' : 'GitHub')}</span>
            </div>
            <div class="pr-acct-profile">
              ${
                u.avatarUrl
                  ? `<img class="pr-acct-avatar-lg" src="${esc(u.avatarUrl)}" alt="" width="48" height="48" referrerpolicy="no-referrer" />`
                  : `<span class="pr-acct-avatar-lg is-fallback">${esc((shownAcctName || u.username || '?').slice(0, 1).toUpperCase())}</span>`
              }
              <div class="pr-acct-profile-body">
                ${
                  props.editingAccountName
                    ? `
                      <div class="pr-acct-inline-edit">
                        <input
                          type="text"
                          id="pr-acct-inline-name-input"
                          class="pr-input pr-input-xs"
                          maxlength="32"
                          value="${esc(getUserDisplayName() || u.displayName)}"
                          placeholder="표시할 닉네임 입력"
                        />
                        <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-acct-inline-name-save">저장</button>
                        <button type="button" class="pr-btn pr-btn-sm" id="pr-acct-inline-name-cancel">취소</button>
                      </div>
                    `
                    : `
                      <div class="pr-acct-name-row">
                        <div class="pr-acct-name">${esc(shownAcctName)}</div>
                        <button type="button" class="pr-btn pr-btn-sm" id="pr-acct-inline-name-edit">닉네임 변경</button>
                      </div>
                    `
                }
                <div class="pr-acct-sub">@${esc(u.username)}</div>
              </div>
            </div>
            <div class="pr-acct-meta">
              <div><span>복기 기록</span><strong>${props.libraryCount}건</strong></div>
              <div><span>등록 닉네임</span><strong>${props.userNicknameEntries.length}개</strong></div>
              <div><span>최근 동기화</span><strong>${esc(lastSyncStr)}</strong></div>
            </div>
            <div class="pr-linked-box">
              <div class="pr-linked-title">연결된 로그인 방식</div>
              ${linkedRow('discord', 'Discord', discordSvg, discordId, props.authProviders.discord)}
              ${linkedRow('github', 'GitHub', githubSvg, githubId, props.authProviders.github)}
            </div>
            <div class="pr-acct-actions">
              <button type="button" class="pr-btn pr-btn-primary" id="pr-acct-sync-now" ${props.cloudSyncing ? 'disabled' : ''}>
                ${props.cloudSyncing ? '동기화 중…' : '지금 동기화'}
              </button>
              <button type="button" class="pr-btn pr-btn-danger" id="pr-acct-logout">로그아웃</button>
              <button type="button" class="pr-btn" id="pr-acct-logout-all" title="이 계정에 로그인된 모든 PC·모바일·앱 세션을 즉시 종료합니다">모든 기기 로그아웃</button>
              <button type="button" class="pr-btn pr-btn-danger" id="pr-acct-delete" title="서버의 클라우드 계정 및 동기화 데이터를 즉시 영구 삭제합니다">계정 영구 삭제</button>
            </div>
          </section>
        `;
      })()
    : (() => {
        const anyEnabled = props.authProviders.discord || props.authProviders.github;
        const noApiMsg = !apiBase
          ? '<div class="pr-error" style="margin-top:0">동기화 서버 주소가 설정되지 않아 로컬 모드로만 동작 중입니다.</div>'
          : !anyEnabled
            ? '<div class="pr-guide-box" style="margin-top:0">서버에 Discord / GitHub OAuth 키를 등록하면 즉시 로그인할 수 있습니다.</div>'
            : '';
        return `
          <section class="pr-card">
            <div class="pr-card-head">
              <h2>계정 · 클라우드 동기화</h2>
              <span class="pr-pill">로컬 모드</span>
            </div>
            <p class="pr-acct-note" style="margin-top:0">
              로그인하면 <strong>복기 기록 · 북마크 · 플랫폼별 닉네임 · 메인 모델 설정</strong>이 PC 웹 · 모바일 웹 · 앱 간 자동으로 동기화됩니다.
            </p>
            ${noApiMsg}
            <div class="pr-oauth-stack">
              <button type="button" class="pr-oauth-btn is-discord" id="pr-login-discord" ${!apiBase || !props.authProviders.discord ? 'disabled' : ''}>
                ${discordSvg}
                <span>Discord로 계속하기</span>
              </button>
              <button type="button" class="pr-oauth-btn is-github" id="pr-login-github" ${!apiBase || !props.authProviders.github ? 'disabled' : ''}>
                ${githubSvg}
                <span>GitHub로 계속하기</span>
              </button>
            </div>
            <p class="pr-acct-sub" style="margin-top:10px">
              로그인하지 않아도 아래 닉네임과 메인 모델 설정은 브라우저 로컬에 저장되어 바로 적용됩니다.
            </p>
          </section>
        `;
      })();

  const opts4p = props.modelOptions4p;
  const opts3p = props.modelOptions3p;
  const buildOrderedPriorityModels = (mode: GameMode, opts: Array<{ version: string; label: string }>) => {
    const byLow = new Map<string, { version: string; label: string }>();
    for (const o of opts) {
      const low = o.version.toLowerCase();
      if (!byLow.has(low)) byLow.set(low, o);
    }
    for (const r of props.allRecords) {
      if (r.mode !== mode) continue;
      const low = r.model_version.toLowerCase();
      if (!byLow.has(low)) byLow.set(low, { version: r.model_version, label: r.model_version });
    }
    const saved = mode === '3p' ? props.libModelOrder3p : props.libModelOrder4p;
    const ordered: Array<{ version: string; label: string }> = [];
    const seen = new Set<string>();
    for (const mv of saved) {
      const low = mv.toLowerCase();
      const found = byLow.get(low);
      if (found && !seen.has(low)) {
        ordered.push(found);
        seen.add(low);
      }
    }
    for (const [low, o] of byLow) {
      if (!seen.has(low)) {
        ordered.push(o);
        seen.add(low);
      }
    }
    return ordered;
  };
  const prio4p = buildOrderedPriorityModels('4p', opts4p);
  const prio3p = buildOrderedPriorityModels('3p', opts3p);
  const renderPriorityList = (mode: GameMode, list: Array<{ version: string; label: string }>) => {
    if (list.length < 2) return '';
    const hasCustom = (mode === '3p' ? props.libModelOrder3p : props.libModelOrder4p).length > 0;
    return `
      <div class="pr-order-block">
        <div class="pr-order-head">
          <span class="pr-pill is-${mode}">${mode.toUpperCase()}</span>
          <strong>${mode === '3p' ? '3인' : '4인'} 복기 기록 모델 우선순위</strong>
          ${hasCustom ? `<button type="button" class="pr-btn pr-btn-xs" data-order-reset="${mode}">초기화</button>` : ''}
        </div>
        <div class="pr-order-list">
          ${list
            .map(
              (item, idx) => `
            <div class="pr-order-row">
              <span class="pr-order-rank">${idx + 1}</span>
              <span class="pr-order-name">${esc(item.label)}</span>
              <div class="pr-order-acts">
                <button type="button" class="pr-btn pr-btn-xs" data-order-move="${mode}:${idx}:-1" ${idx === 0 ? 'disabled' : ''} aria-label="위로">↑</button>
                <button type="button" class="pr-btn pr-btn-xs" data-order-move="${mode}:${idx}:1" ${idx === list.length - 1 ? 'disabled' : ''} aria-label="아래로">↓</button>
              </div>
            </div>
          `,
            )
            .join('')}
        </div>
      </div>
    `;
  };
  const primaryModelsCardHtml = `
    <section class="pr-card">
      <div class="pr-card-head">
        <h2>메인 복기 모델 · 표시 우선순위</h2>
        <span class="pr-muted" style="font-size:0.82rem">4인 · 3인 기본 모델 및 복기 기록 정렬 순서</span>
      </div>
      <p class="pr-acct-note" style="margin-top:0">
        여러 모델을 함께 복기한 경우 여기서 정한 우선순위대로 복기 기록 왼쪽부터 표시되며 1순위 모델이 기본으로 열립니다.
      </p>
      <div class="pr-primary-model-grid">
        <div class="pr-primary-model-box">
          <label for="pr-primary-model-4p">
            <span class="pr-pill is-4p">4P</span>
            <strong>4인마작 메인 모델</strong>
          </label>
          <select id="pr-primary-model-4p" class="pr-select">
            <option value="" ${!props.primaryModel4p ? 'selected' : ''}>자동 (플랫폼·티어 기반 기본값)</option>
            ${opts4p
              .map(
                (o) =>
                  `<option value="${esc(o.version)}" ${props.primaryModel4p.toLowerCase() === o.version.toLowerCase() ? 'selected' : ''}>${esc(o.label)}</option>`,
              )
              .join('')}
          </select>
        </div>
        <div class="pr-primary-model-box">
          <label for="pr-primary-model-3p">
            <span class="pr-pill is-3p">3P</span>
            <strong>3인마작 메인 모델</strong>
          </label>
          <select id="pr-primary-model-3p" class="pr-select">
            <option value="" ${!props.primaryModel3p ? 'selected' : ''}>자동 (기본값)</option>
            ${opts3p
              .map(
                (o) =>
                  `<option value="${esc(o.version)}" ${props.primaryModel3p.toLowerCase() === o.version.toLowerCase() ? 'selected' : ''}>${esc(o.label)}</option>`,
              )
              .join('')}
          </select>
        </div>
      </div>
      ${prio4p.length >= 2 || prio3p.length >= 2 ? `<div class="pr-order-grid">${renderPriorityList('4p', prio4p)}${renderPriorityList('3p', prio3p)}</div>` : ''}
      ${
        opts4p.length === 0 || opts3p.length === 0
          ? `<div style="margin-top:10px"><button type="button" class="pr-btn pr-btn-sm" id="pr-acct-goto-models">로컬 모델 추가 다운로드</button></div>`
          : ''
      }
    </section>
  `;

  const suggestions = props.seatSuggestions;
  const platCardsHtml = NICKNAME_PLATFORMS.map((plat) => {
    const list = props.userNicknameEntries.filter((e) => e.platform === plat);
    const isSelected = props.accountNickPlatform === plat;
    return `
      <div class="pr-plat-nick-card ${isSelected ? 'is-selected' : ''}" data-select-nick-plat="${plat}">
        <div class="pr-plat-nick-head">
          <div style="display:flex;align-items:center;gap:6px">
            <strong>${esc(NICKNAME_PLATFORM_LABELS[plat])}</strong>
            <span class="pr-nav-pill">${list.length}</span>
          </div>
          <button type="button" class="pr-btn pr-btn-sm" data-pick-nick-plat="${plat}">${isSelected ? '선택됨' : '여기에 추가'}</button>
        </div>
        <div class="pr-plat-nick-chips">
          ${
            list.length > 0
              ? list
                  .map(
                    (e) => `
                <span class="pr-nick-chip">
                  <span>${esc(e.name)}</span>
                  <button type="button" data-acct-del-nick="${esc(e.name)}" data-acct-del-plat="${plat}" aria-label="${esc(e.name)} 삭제">×</button>
                </span>
              `,
                  )
                  .join('')
              : `<span class="pr-muted" style="font-size:0.82rem">등록된 닉네임 없음</span>`
          }
        </div>
      </div>
    `;
  }).join('');

  const suggestHtml = suggestions.length
    ? `
      <div class="pr-acct-suggest">
        <span class="pr-muted" style="font-size:0.82rem;font-weight:600">복기 기록에서 감지된 닉네임 (클릭하여 해당 플랫폼에 바로 등록)</span>
        <div class="pr-nick-chips" style="margin-top:6px">
          ${suggestions
            .map(
              (s) => `
            <button type="button" class="pr-nick-suggest-btn" data-acct-quick-nick="${esc(s.name)}" data-acct-quick-plat="${s.platform}">
              <span class="pr-nick-plat-tag">${esc(NICKNAME_PLATFORM_LABELS[s.platform])}</span>
              <span>+ ${esc(s.name)}</span>
            </button>
          `,
            )
            .join('')}
        </div>
      </div>
    `
    : '';

  const customDisplayName = getUserDisplayName();
  const effectiveDisplayName = resolveEffectivePlayerName(props.cloudUser?.displayName);
  const defaultMiaiPanelOn = !isAndroidNativeApp();
  const readBoolPref = (key: string, fallback: boolean): boolean => {
    try {
      const v = localStorage.getItem(key);
      if (v === '1') return true;
      if (v === '0') return false;
    } catch {
      // ignore
    }
    return fallback;
  };
  const miaiDefPref = readBoolPref('pr_miai_def', defaultMiaiPanelOn);
  const miaiAtkPref = readBoolPref('pr_miai_atk', defaultMiaiPanelOn);
  const miaiPopModePref = readBoolPref('pr_miai_pop_mode', true);
  const rvDealInPref = readBoolPref('pr_rv_dealin', true);
  const rvDangerPtsPref = readBoolPref('pr_rv_danger_pts', true);
  const rvTenpaiPref = readBoolPref('pr_rv_tenpai', true);
  const rvEvPref = readBoolPref('pr_rv_ev', true);
  const rvVerdictPref = readBoolPref('pr_rv_verdict', true);
  const rvUiModePref = (() => {
    try {
      const v = localStorage.getItem('pr_rv_ui_mode');
      if (v === 'minimal' || v === 'compact' || v === 'detail') return v;
    } catch {
      // ignore
    }
    const isMobDef =
      isAndroidNativeApp() ||
      (typeof window !== 'undefined' &&
        (window.innerWidth <= 760 || Boolean(window.matchMedia?.('(pointer: coarse)').matches)));
    return isMobDef ? 'minimal' : 'detail';
  })();

  const viewerUiCardHtml = `
    <section class="pr-card">
      <div class="pr-card-head">
        <h2>패보 복기 화면 · 지표 표시 설정</h2>
        <div style="display:inline-flex;gap:6px;flex-shrink:0">
          <button type="button" class="pr-btn pr-btn-sm" id="pr-acct-rv-all-on">싹 다 켜기</button>
          <button type="button" class="pr-btn pr-btn-sm" id="pr-acct-rv-all-off">싹 다 끄기 (추천율만)</button>
        </div>
      </div>
      <p class="pr-acct-note" style="margin-top:0">
        복기 화면의 기본 레이아웃과 보조 지표를 개별적으로 켜거나 끌 수 있습니다. (복기 화면 우측 상단 「표시」 버튼에서도 즉시 전환 가능)
      </p>
      <div style="display:flex;flex-direction:column;gap:6px">
        <div class="pr-play-assist-row" style="cursor:default">
          <div>
            <strong>복기 화면 기본 UI</strong>
            <span class="pr-muted">모바일 기본은 단순 UI, PC 기본은 상세 UI입니다. 복기 중 전환 버튼은 현재 복기에만 적용되며 기본값은 여기서 바꿀 수 있습니다.</span>
          </div>
          <div class="seg" role="group" aria-label="복기 화면 기본 UI">
            <button type="button" class="seg-btn${rvUiModePref === 'minimal' ? ' active' : ''}" data-acct-rv-uimode="minimal">단순 UI</button>
            <button type="button" class="seg-btn${rvUiModePref === 'compact' ? ' active' : ''}" data-acct-rv-uimode="compact">컴팩트</button>
            <button type="button" class="seg-btn${rvUiModePref === 'detail' ? ' active' : ''}" data-acct-rv-uimode="detail">상세 UI</button>
          </div>
        </div>
        <label class="pr-play-assist-row">
          <div>
            <strong>판정 · 악수 배지 · 추천율 차 표시</strong>
            <span class="pr-muted">AI와 불일치, ?악수, 2/4 악수, 추천율 차·순위 배지를 표시합니다.</span>
          </div>
          <input type="checkbox" id="pr-acct-rv-verdict" ${rvVerdictPref ? 'checked' : ''} />
        </label>
        <label class="pr-play-assist-row">
          <div>
            <strong>방총률 표시</strong>
            <span class="pr-muted">손패 하단 방총률 게이지 및 후보표 방총률 수치를 표시합니다.</span>
          </div>
          <input type="checkbox" id="pr-acct-rv-dealin" ${rvDealInPref ? 'checked' : ''} />
        </label>
        <label class="pr-play-assist-row">
          <div>
            <strong>기대타점 (방총 시 예상 실점) 표시</strong>
            <span class="pr-muted">손패 호버 예상 실점 툴팁 및 후보표 예상 타점을 표시합니다.</span>
          </div>
          <input type="checkbox" id="pr-acct-rv-danger-pts" ${rvDangerPtsPref ? 'checked' : ''} />
        </label>
        <label class="pr-play-assist-row">
          <div>
            <strong>텐파이율 표시</strong>
            <span class="pr-muted">보드 타가 이름표 옆 텐파이 확률 배지와 사이드바 텐파이 확률 줄을 표시합니다.</span>
          </div>
          <input type="checkbox" id="pr-acct-rv-tenpai" ${rvTenpaiPref ? 'checked' : ''} />
        </label>
        <label class="pr-play-assist-row">
          <div>
            <strong>기댓값 (E[V] · 손실) 표시</strong>
            <span class="pr-muted">국면 기댓값(E[V])과 후보별 EV·pt 손실 수치를 표시합니다.</span>
          </div>
          <input type="checkbox" id="pr-acct-rv-ev" ${rvEvPref ? 'checked' : ''} />
        </label>
        <label class="pr-play-assist-row">
          <div>
            <strong>Miai 수비 패널 기본 표시</strong>
            <span class="pr-muted">복기 화면 좌측에 방총 타점 분포 패널을 상시 표시합니다. (앱 기본 OFF)</span>
          </div>
          <input type="checkbox" id="pr-acct-miai-def" ${miaiDefPref ? 'checked' : ''} />
        </label>
        <label class="pr-play-assist-row">
          <div>
            <strong>Miai 공격 패널 기본 표시</strong>
            <span class="pr-muted">복기 화면 우측에 화료 타점 분포 패널을 상시 표시합니다. (앱 기본 OFF)</span>
          </div>
          <input type="checkbox" id="pr-acct-miai-atk" ${miaiAtkPref ? 'checked' : ''} />
        </label>
        <label class="pr-play-assist-row">
          <div>
            <strong>수비·공격 버튼 클릭 시 반투명 팝업으로 열기</strong>
            <span class="pr-muted">켜면 보드 위 반투명 팝업으로 띄우고, 끄면 좌우 고정 패널을 바로 켜고 끕니다.</span>
          </div>
          <input type="checkbox" id="pr-acct-miai-pop-mode" ${miaiPopModePref ? 'checked' : ''} />
        </label>
      </div>
    </section>
  `;

  const nicknamesCardHtml = `
    <section class="pr-card">
      <div class="pr-card-head">
        <h2>프로필 · 플랫폼별 내 닉네임 설정</h2>
        <span class="pr-pill">${props.userNicknameEntries.length}개 등록</span>
      </div>
      <div class="pr-display-name-box">
        <div class="pr-display-name-head">
          <strong>표시 계정명</strong>
          <span class="pr-muted">AI 대국 자리명 및 상단 프로필에 표시됩니다. 비워두면 등록된 첫 번째 닉네임(현재: <b>${esc(effectiveDisplayName)}</b>)이 사용됩니다.</span>
        </div>
        <div class="pr-acct-nick-form" style="margin-top:6px">
          <input
            type="text"
            id="pr-acct-display-name"
            class="pr-input"
            maxlength="32"
            value="${esc(customDisplayName)}"
            placeholder="표시할 계정명 입력 (예: ${esc(props.userNicknames[0] || props.cloudUser?.displayName || (props.lang === 'ko' ? '치즈나베' : props.lang === 'ja' ? 'ちぃず鍋' : 'CheeseNabe'))})"
          />
          <button type="button" class="pr-btn pr-btn-primary" id="pr-acct-display-save">저장</button>
          ${customDisplayName ? '<button type="button" class="pr-btn" id="pr-acct-display-reset">자동 사용</button>' : ''}
        </div>
      </div>
      <label class="pr-play-assist-row" style="margin-bottom:10px">
        <div>
          <strong>내 닉네임 대국만 통계에 포함</strong>
          <span class="pr-muted">기본 활성화 · 내 데이터 · 악수 모음 통계에 내 닉네임 좌석만 집계하며, 복기 기록 목록에는 전체 대국이 표시됩니다.</span>
        </div>
        <input type="checkbox" id="pr-acct-only-mine" ${props.statsOnlyMine ? 'checked' : ''} />
      </label>
      <p class="pr-acct-note" style="margin-top:0">
        플랫폼마다 본계정·부계정을 여러 개 등록해 두면 패보를 불러올 때 내 시점이 자동 선택되고, 통계·악수 모음·퀴즈에서 내 대국만 정확히 집계됩니다.
      </p>
      <div class="pr-plat-picker-row" role="group" aria-label="닉네임 플랫폼 선택">
        ${NICKNAME_PLATFORMS.map(
          (plat) => `
          <button type="button" class="pr-chip-btn ${props.accountNickPlatform === plat ? 'is-active' : ''}" data-pick-nick-plat="${plat}">
            ${esc(NICKNAME_PLATFORM_LABELS[plat])}
            <span>${props.userNicknameEntries.filter((e) => e.platform === plat).length}</span>
          </button>
        `,
        ).join('')}
      </div>
      <div class="pr-acct-nick-form">
        <input
          type="text"
          id="pr-acct-nick-input"
          class="pr-input"
          placeholder="${esc(NICKNAME_PLATFORM_LABELS[props.accountNickPlatform])} 닉네임 입력 (쉼표로 여러 부계 동시 등록 가능)"
        />
        <button type="button" class="pr-btn pr-btn-primary" id="pr-acct-nick-add">추가</button>
      </div>
      ${suggestHtml}
      <div class="pr-plat-nick-grid">
        ${platCardsHtml}
      </div>
    </section>
  `;

  const bgUpdState = isAndroidNativeApp()
    ? getNativeUpdateDownloadState() || props.nativeUpdateDownloadState
    : null;
  const androidUpdStatus =
    bgUpdState?.state === 'applying'
      ? `v${esc(bgUpdState.version)} 업데이트 적용 중… 잠시 후 자동 재시작됩니다`
      : bgUpdState?.state === 'downloading'
        ? bgUpdState.kind === 'ota'
          ? `v${esc(bgUpdState.version)} 업데이트 준비 중… ${bgUpdState.progress}%`
          : `v${esc(bgUpdState.version)} 다운로드 중… ${bgUpdState.progress}% (백그라운드 진행 중)`
        : bgUpdState?.state === 'ready' && bgUpdState.ready
          ? `v${esc(bgUpdState.version)} 다운로드 완료 · 설치 준비됨`
          : props.availableAndroidUpdate?.hasUpdate
            ? `새 버전(v${esc(props.availableAndroidUpdate.latestVersion)})이 있습니다.`
            : '최신 버전입니다.';
  const androidUpdBtnLabel =
    bgUpdState?.state === 'downloading' || bgUpdState?.state === 'applying'
      ? '진행 보기'
      : bgUpdState?.state === 'ready' && bgUpdState.ready
        ? '지금 설치'
        : '업데이트 확인';
  const floatingBubbleSupported = isFloatingBubbleSupported();
  const floatingBubbleOn = floatingBubbleSupported && getFloatingBubblePref();
  const floatingBubbleHasPerm = floatingBubbleSupported && hasNativeOverlayPermission();
  const floatingBubbleCardHtml = floatingBubbleSupported
    ? `
      <section class="pr-card">
        <div class="pr-card-head">
          <div class="pr-card-head-title-wrap">
            <h2>플로팅 빠른 복기 버블</h2>
            <button
              type="button"
              class="pr-help-q-btn"
              id="pr-acct-bubble-help"
              aria-label="빠른 복기 버블 설명"
            >?</button>
          </div>
          <span class="pr-pill${floatingBubbleOn ? ' is-installed' : ''}">${floatingBubbleOn ? '켜짐' : floatingBubbleHasPerm ? '꺼짐' : '꺼짐 · 권한 필요'}</span>
        </div>
        <button
          type="button"
          class="pr-bubble-setting-row${floatingBubbleOn ? ' is-on' : ''}"
          id="pr-acct-floating-bubble"
          role="switch"
          aria-checked="${floatingBubbleOn ? 'true' : 'false'}"
        >
          <div class="pr-bubble-setting-copy">
            <strong>버블 띄우기</strong>
            <span class="pr-muted">
              ${
                floatingBubbleHasPerm
                  ? '패보 링크를 복사해 바로 복기할 수 있는 작은 버블을 화면에 띄워요.'
                  : '패보 링크를 복사해 바로 복기할 수 있는 작은 버블을 화면에 띄워요. 켜려면 다른 앱 위에 표시 권한이 필요해요.'
              }
            </span>
          </div>
          <span class="pr-bubble-quick-dot pr-bubble-setting-switch" aria-hidden="true"></span>
        </button>
      </section>
    `
    : '';
  const selfUpdateOn = isSelfUpdateEnabled();
  const androidCardHtml = isNativeApp()
    ? `
      <section class="pr-card">
        <div class="pr-card-head">
          <h2>앱 업데이트</h2>
          <span class="pr-pill">v${esc(getAndroidAppInfo()?.versionName || '1.0.0')}</span>
        </div>
        <div class="pr-native-upd-box" style="margin-top:0">
          ${
            selfUpdateOn
              ? `<span class="pr-muted" id="pr-native-upd-status">${androidUpdStatus}</span>
                 <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-native-check-upd">${androidUpdBtnLabel}</button>`
              : `<span class="pr-muted">스토어에서 최신 버전으로 자동 업데이트돼요.</span>`
          }
        </div>
      </section>
    `
    : '';

  const desktopZoomPct = Math.round((props.desktopZoom || 1) * 100);
  const desktopZoomPresets = [75, 80, 85, 90, 95, 100, 110, 125, 150];
  const curResId = getDesktopResolutionId();
  const curAspectKey = getDesktopAspectRatioKey();
  const aspectLocked = getDesktopAspectLocked();
  const aspectGroups: Array<{ ratio: DesktopAspectRatioKey; title: string }> = [
    { ratio: '16:9', title: '16:9 (와이드 · FHD/QHD/4K)' },
    { ratio: '16:10', title: '16:10' },
    { ratio: '4:3', title: '4:3' },
    { ratio: '21:9', title: '21:9 (울트라와이드)' },
    { ratio: '1:1', title: '1:1' },
  ];
  const desktopZoomRowsHtml = isDesktopNativeApp()
    ? `
        <div class="pr-play-assist-row" style="cursor:default">
          <div>
            <strong>화면 표시 모드</strong>
            <span class="pr-muted">타이틀바와 창 테두리 없이 화면 전체를 가득 채워 보여줘요. F11이나 Alt+Enter로도 바로 전환할 수 있어요.</span>
          </div>
          <div class="seg" role="group" aria-label="화면 표시 모드">
            <button type="button" class="seg-btn${!getDesktopFullscreen() ? ' active' : ''}" data-acct-display-mode="windowed">창 모드</button>
            <button type="button" class="seg-btn${getDesktopFullscreen() ? ' active' : ''}" data-acct-display-mode="fullscreen">전체 창모드</button>
          </div>
        </div>
        <div class="pr-play-assist-row pr-acct-res-row" style="cursor:default">
          <div>
            <strong>해상도 · 화면 비율</strong>
            <span class="pr-muted">FHD(1920×1080), QHD(2560×1440), 4K, 16:10, 4:3, 21:9 등 원하는 창 크기를 선택합니다.</span>
          </div>
          <div class="pr-acct-res-groups" data-no-i18n="1">
            ${aspectGroups
              .map((grp) => {
                const items = DESKTOP_RESOLUTION_PRESETS.filter((p) => p.ratio === grp.ratio);
                return `
                  <div class="pr-acct-res-group">
                    <span class="pr-acct-res-lbl">${grp.ratio}</span>
                    <div class="seg pr-acct-zoom-presets" role="group" aria-label="${grp.title}">
                      ${items
                        .map(
                          (p) =>
                            `<button type="button" class="seg-btn${curResId === p.id ? ' active' : ''}" data-acct-res="${p.id}">${p.label}</button>`,
                        )
                        .join('')}
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>
        <div class="pr-play-assist-row" style="cursor:default">
          <div>
            <strong>화면 비율 고정</strong>
            <span class="pr-muted">체크하면 창 크기를 드래그해 조절할 때 선택한 화면 비율(16:9 · 16:10 · 4:3 · 21:9 · 1:1)이 유지됩니다.</span>
          </div>
          <div class="pr-acct-aspect-lock-ctrl">
            <div class="seg" role="group" aria-label="고정할 화면 비율" data-no-i18n="1">
              ${(Object.keys(DESKTOP_ASPECT_RATIOS) as DesktopAspectRatioKey[])
                .map(
                  (rk) =>
                    `<button type="button" class="seg-btn${curAspectKey === rk ? ' active' : ''}" data-acct-aspect="${rk}">${rk}</button>`,
                )
                .join('')}
            </div>
            <label class="pr-check-inline">
              <input type="checkbox" id="pr-acct-aspect-lock" ${aspectLocked ? 'checked' : ''} />
              <span>비율 고정</span>
            </label>
          </div>
        </div>
        <div class="pr-play-assist-row" style="cursor:default">
          <div>
            <strong>UI 배율</strong>
            <span class="pr-muted">앱 내부 글자·화면 확대 배율을 조절합니다. (60%~160%)</span>
          </div>
          <div class="pr-acct-zoom-controls">
            <div class="seg pr-acct-zoom-presets" role="group" aria-label="UI 배율" data-no-i18n="1">
              ${desktopZoomPresets
                .map(
                  (p) =>
                    `<button type="button" class="seg-btn${desktopZoomPct === p ? ' active' : ''}" data-acct-zoom="${p}">${p}%</button>`,
                )
                .join('')}
            </div>
            <div class="seg pr-zoom-seg" role="group" aria-label="UI 배율 미세 조절" data-no-i18n="1">
              <button type="button" class="seg-btn pr-zoom-btn" id="pr-acct-zoom-out" aria-label="화면 축소">−</button>
              <button type="button" class="seg-btn pr-zoom-val" id="pr-acct-zoom-val">${desktopZoomPct}%</button>
              <button type="button" class="seg-btn pr-zoom-btn" id="pr-acct-zoom-in" aria-label="화면 확대">+</button>
            </div>
          </div>
        </div>
        <label class="pr-play-assist-row">
          <div>
            <strong>UI 배율 고정 (상단바 배율 숨기기 · Ctrl+휠 잠금)</strong>
            <span class="pr-muted">켜면 상단바의 배율 버튼을 숨기고 Ctrl+휠·단축키 확대를 잠급니다.</span>
          </div>
          <input type="checkbox" id="pr-acct-zoom-lock" ${props.zoomLocked ? 'checked' : ''} />
        </label>
      `
    : '';

  const languageCardHtml = `
    <section class="pr-card">
      <div class="pr-card-head">
        <h2>${isDesktopNativeApp() ? '언어 · 화면 설정' : '언어 설정'}</h2>
        <span class="pr-pill" data-no-i18n="1">${esc(LANG_NATIVE_LABELS[props.lang])}${isDesktopNativeApp() ? ` · ${desktopZoomPct}%` : ''}</span>
      </div>
      <div style="display:flex;flex-direction:column;gap:8px">
        <div class="pr-play-assist-row" style="cursor:default">
          <div>
            <strong>표시 언어</strong>
            <span class="pr-muted">사이트와 복기 화면의 표시 언어를 선택합니다.</span>
          </div>
          <div class="seg" role="group" aria-label="Language" data-no-i18n="1">
            ${SUPPORTED_LANGS.map(
              (code) =>
                `<button type="button" class="seg-btn${props.lang === code ? ' active' : ''}" data-acct-lang="${code}">${esc(LANG_NATIVE_LABELS[code])}</button>`,
            ).join('')}
          </div>
        </div>
        <label class="pr-play-assist-row">
          <div>
            <strong>언어 고정 (상단바 언어 선택 숨기기)</strong>
            <span class="pr-muted">켜면 상단바의 언어 선택 버튼을 숨겨 화면을 더 깔끔하게 표시합니다. 언어는 언제든 이 설정에서 변경할 수 있습니다.</span>
          </div>
          <input type="checkbox" id="pr-acct-lang-lock" ${props.langLocked ? 'checked' : ''} />
        </label>
        ${desktopZoomRowsHtml}
      </div>
    </section>
  `;

  const roomPrefs = getRoomReviewPrefs();
  const roomScope = activeRoomPrefScope;
  const isPrismRoomScope = roomScope === 'prism4p';
  const customCount4p = countCustomRoomReviewPrefs(roomPrefs, '4p');
  const customCount3p = countCustomRoomReviewPrefs(roomPrefs, '3p');
  const customCountPrism4p = countCustomRoomReviewPrefs(roomPrefs, 'prism4p');
  const activeModeCustomCount =
    roomScope === '3p'
      ? customCount3p
      : roomScope === 'prism4p'
        ? customCountPrism4p
        : customCount4p;
  const totalCustomRoomPrefCount = customCount4p + customCount3p + customCountPrism4p;
  const roomModeBots = roomScope === '3p' ? ROOM_MIAI_BOTS_3P : ROOM_MIAI_BOTS;
  const activePlatMap =
    roomScope === '3p'
      ? roomPrefs.platforms3p
      : roomScope === 'prism4p'
        ? roomPrefs.prismPlatforms4p
        : roomPrefs.platforms;
  const activeRoomMap =
    roomScope === '3p'
      ? roomPrefs.rooms3p
      : roomScope === 'prism4p'
        ? roomPrefs.prismRooms4p
        : roomPrefs.rooms;
  const roomScopeResetLabel =
    activeModeCustomCount > 0
      ? roomScope === '3p'
        ? 'Miai 3인 초기화'
        : roomScope === 'prism4p'
          ? 'Prism v4 초기화'
          : 'Miai 4인 초기화'
      : '전체 초기화';
  const roomReviewCardHtml = `
    <section class="pr-card">
      <div class="pr-card-head">
        <h2>게임 · 탁별 기본 AI 설정</h2>
        <div style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap">
          <div class="seg" role="tablist" aria-label="종목별 기본 AI 설정">
            <button type="button" class="seg-btn${roomScope === '4p' ? ' active' : ''}" data-room-mode="4p">Miai 4인${customCount4p > 0 ? ` · ${customCount4p}` : ''}</button>
            <button type="button" class="seg-btn${roomScope === '3p' ? ' active' : ''}" data-room-mode="3p">Miai 3인${customCount3p > 0 ? ` · ${customCount3p}` : ''}</button>
            <button type="button" class="seg-btn${roomScope === 'prism4p' ? ' active' : ''}" data-room-mode="prism4p">Prism v4 4인${customCountPrism4p > 0 ? ` · ${customCountPrism4p}` : ''}</button>
          </div>
          <span class="pr-pill">${activeModeCustomCount > 0 ? `${activeModeCustomCount}개 맞춤` : '기본값'}</span>
          ${totalCustomRoomPrefCount > 0 ? `<button type="button" class="pr-btn pr-btn-sm" id="pr-room-prefs-reset">${roomScopeResetLabel}</button>` : ''}
        </div>
      </div>
      <p class="pr-acct-note" style="margin-top:0">
        ${
          roomScope === '3p'
            ? '3인마작 패보를 불러올 때 게임과 탁을 자동 인식해 기본 Miai 스타일을 맞춰줘요. 기본값은 홀로라이브 마작 플래티넘·래디언스 A, 그 외는 B예요.'
            : roomScope === 'prism4p'
              ? '4인마작 패보를 불러올 때 게임과 탁을 자동 인식해 기본 Prism 4.0 스타일을 맞춰줘요. 기본값은 Miai 4인마작과 동일하게 Miai B는 Balance, Miai C는 Defense로 연결돼요.'
              : '4인마작 패보를 불러올 때 게임과 탁을 자동 인식해 기본 Miai 스타일을 맞춰줘요. 게임 기본값을 정한 뒤 탁별로 따로 덮어쓸 수 있어요.'
        }
      </p>
      <div class="pr-room-prefs-grid">
        ${REVIEW_PLATFORM_GROUPS.map((g) => {
          const platChoice = activePlatMap[g.platform] ?? '';
          const platDefaultDisp = isPrismRoomScope
            ? ROOM_PRISM_STYLE_SHORT[getBuiltinPrismStyleForPlatform(g.platform)]
            : getBuiltinBotForPlatform(g.platform, roomScope === '3p' ? '3p' : '4p');
          const platChoiceDisp = platChoice
            ? isPrismRoomScope
              ? ROOM_PRISM_STYLE_SHORT[platChoice as 'A' | 'B' | 'D']
              : platChoice
            : `자동 · ${platDefaultDisp}`;
          const isOpen = expandedRoomPlatforms.has(g.platform);
          const customRoomTags = g.rooms
            .filter((r) => Boolean(activeRoomMap[r.key]))
            .map((r) => {
              const rawVal = activeRoomMap[r.key]!;
              const dispVal = isPrismRoomScope
                ? ROOM_PRISM_STYLE_SHORT[rawVal as 'A' | 'B' | 'D']
                : rawVal;
              return `${r.label}: ${dispVal}`;
            });
          return `
            <div class="pr-room-plat-card">
              <div class="pr-room-plat-head">
                <div class="pr-room-plat-title">
                  <strong>${esc(g.label)}</strong>
                  <span class="pr-muted">기본 ${esc(platChoiceDisp)}</span>
                </div>
                <div class="seg pr-room-seg" role="group" aria-label="${esc(g.label)} ${isPrismRoomScope ? 'Prism v4 4인' : roomScope === '3p' ? 'Miai 3인' : 'Miai 4인'} 기본값">
                  <button type="button" class="seg-btn${platChoice === '' ? ' active' : ''}" data-room-plat="${g.platform}" data-room-bot="">자동</button>
                  ${
                    isPrismRoomScope
                      ? ROOM_PRISM_STYLES.map(
                          (st) =>
                            `<button type="button" class="seg-btn${platChoice === st ? ' active' : ''}" data-room-plat="${g.platform}" data-room-bot="${st}" title="${st === 'A' ? 'Attack' : st === 'D' ? 'Defense' : 'Balance'}">${ROOM_PRISM_STYLE_SHORT[st]}</button>`,
                        ).join('')
                      : roomModeBots
                          .map(
                            (b) =>
                              `<button type="button" class="seg-btn${platChoice === b ? ' active' : ''}" data-room-plat="${g.platform}" data-room-bot="${b}">${b}</button>`,
                          )
                          .join('')
                  }
                </div>
              </div>
              <div class="pr-room-details" data-room-details="${g.platform}">
                <button type="button" class="pr-room-toggle" data-room-toggle="${g.platform}" aria-expanded="${isOpen ? 'true' : 'false'}">
                  <span class="pr-room-toggle-l">
                    <span class="pr-room-toggle-caret" aria-hidden="true">▸</span>
                    <span>탁별 세부 설정 · ${g.rooms.length}</span>
                  </span>
                  ${
                    customRoomTags.length > 0
                      ? `<span class="pr-room-custom-tags">${esc(customRoomTags.join(' · '))}</span>`
                      : ''
                  }
                </button>
                <div class="pr-room-list"${isOpen ? '' : ' hidden'}>
                  ${g.rooms
                    .map((r) => {
                      const choice = activeRoomMap[r.key] ?? '';
                      const inheritedLbl = isPrismRoomScope
                        ? getInheritedPrismStyleLabelForRoom(r.key, roomPrefs)
                        : getInheritedBotLabelForRoom(r.key, roomPrefs, roomScope === '3p' ? '3p' : '4p');
                      return `
                        <div class="pr-room-row">
                          <span class="pr-room-name">${esc(r.label)}</span>
                          <div class="seg pr-room-seg is-compact" role="group" aria-label="${esc(g.label)} ${esc(r.label)} ${isPrismRoomScope ? 'Prism v4' : roomScope === '3p' ? 'Miai 3인' : 'Miai 4인'}">
                            <button type="button" class="seg-btn${choice === '' ? ' active' : ''}" data-room-key="${r.key}" data-room-bot="">기본 · ${esc(inheritedLbl)}</button>
                            ${
                              isPrismRoomScope
                                ? ROOM_PRISM_STYLES.map(
                                    (st) =>
                                      `<button type="button" class="seg-btn${choice === st ? ' active' : ''}" data-room-key="${r.key}" data-room-bot="${st}" title="${st === 'A' ? 'Attack' : st === 'D' ? 'Defense' : 'Balance'}">${ROOM_PRISM_STYLE_SHORT[st]}</button>`,
                                  ).join('')
                                : roomModeBots
                                    .map(
                                      (b) =>
                                        `<button type="button" class="seg-btn${choice === b ? ' active' : ''}" data-room-key="${r.key}" data-room-bot="${b}">${b}</button>`,
                                    )
                                    .join('')
                            }
                          </div>
                        </div>
                      `;
                    })
                    .join('')}
                </div>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    </section>
  `;

  const hasPendingUpdate = Boolean(
    props.availableAndroidUpdate?.hasUpdate ||
      (bgUpdState && (bgUpdState.state === 'downloading' || bgUpdState.state === 'ready')),
  );
  const settingsTabs: Array<{ id: SettingsTabKey; label: string; dot?: boolean }> = [
    { id: 'general', label: '일반 · 화면', dot: hasPendingUpdate },
    { id: 'viewer', label: '복기 화면' },
    { id: 'models', label: 'AI · 모델' },
    { id: 'local_models', label: '로컬 모델 관리' },
    { id: 'account', label: '계정 · 닉네임' },
  ];

  const themePref = getThemePref();
  const effTheme = resolveEffectiveTheme(themePref);
  const themeCardHtml = `
    <section class="pr-card">
      <div class="pr-card-head">
        <h2>화면 테마</h2>
      </div>
      <div class="pr-play-assist-row" style="margin-top:0;cursor:default">
        <div>
          <strong>테마 모드</strong>
          <span class="pr-muted" id="pr-acct-theme-desc">
            ${
              themePref === 'system'
                ? `기기 시스템 설정에 따라 자동으로 전환됩니다 (현재 ${effTheme === 'dark' ? '다크' : '라이트'} 모드).`
                : themePref === 'dark'
                  ? '항상 어두운 다크 테마로 표시합니다.'
                  : '항상 밝은 라이트 테마로 표시합니다.'
            }
          </span>
        </div>
        <div class="seg" role="group" aria-label="화면 테마 선택">
          <button type="button" class="seg-btn${themePref === 'light' ? ' active' : ''}" data-theme-pref="light">라이트</button>
          <button type="button" class="seg-btn${themePref === 'dark' ? ' active' : ''}" data-theme-pref="dark">다크</button>
          <button type="button" class="seg-btn${themePref === 'system' ? ' active' : ''}" data-theme-pref="system">시스템 설정</button>
        </div>
      </div>
    </section>
  `;

  const playOnEnginePref = getPlayOnEnginePref();
  const playOnEngineCardHtml = `
    <section class="pr-card">
      <div class="pr-card-head">
        <h2>복기 이어치기 AI 모델</h2>
      </div>
      <div class="pr-play-assist-row is-stacked" style="margin-top:0;cursor:default">
        <div>
          <strong>이어치기 기본 AI</strong>
          <span class="pr-muted">
            복기·국면 편집에서 이어치기를 누를 때 사용할 AI를 고를 수 있어요. Prism은 가볍고 빠르게 시작되며, Miai를 고르면 아래 게임·탁별 Miai 설정을 그대로 적용합니다.
          </span>
        </div>
        <div class="seg pr-seg-wrap" role="group" aria-label="복기 이어치기 AI 모델">
          <button type="button" class="seg-btn${playOnEnginePref === 'prism' ? ' active' : ''}" data-playon-engine="prism">Prism · 경량</button>
          <button type="button" class="seg-btn${playOnEnginePref === 'review' ? ' active' : ''}" data-playon-engine="review">복기 중인 모델</button>
          <button type="button" class="seg-btn${playOnEnginePref === 'miai' ? ' active' : ''}" data-playon-engine="miai">Miai · 탁 설정</button>
          <button type="button" class="seg-btn${playOnEnginePref === 'pxr' ? ' active' : ''}" data-playon-engine="pxr">PxR</button>
          <button type="button" class="seg-btn${playOnEnginePref === 'lobby' ? ' active' : ''}" data-playon-engine="lobby">로비 조합</button>
        </div>
      </div>
    </section>
  `;

  const aiColors = getAiColorPrefs();
  const aiColorsCustomized = isCustomAiColors(aiColors);
  const customColorEntries = Object.entries(aiColors.customColors || {});
  const aiColorCardHtml = `
    <section class="pr-card">
      <div class="pr-card-head">
        <h2>AI 모델 색상</h2>
        <button type="button" class="pr-btn pr-btn-sm" id="pr-ai-colors-reset" ${aiColorsCustomized ? '' : 'disabled'}>기본값으로 되돌리기</button>
      </div>
      <div class="pr-ai-color-preview" aria-label="AI 색상 미리보기 (높은 바 / 낮은 바)">
        ${[
          { key: 'prism', lbl: 'Pr', cls: 'is-p', txt: aiColors.prism },
          { key: 'pxr', lbl: 'PxR', cls: 'is-pxr', txt: aiColors.pxr },
          { key: 'miaiB', lbl: 'MB', cls: 'is-miai-b', txt: aiColors.miaiB },
          { key: 'miaiA', lbl: 'MA', cls: 'is-miai-a', txt: aiColors.miaiA },
          { key: 'miaiC', lbl: 'MC', cls: 'is-miai-c', txt: aiColors.miaiC },
          { key: 'miaiH', lbl: 'MH', cls: 'is-miai-h', txt: aiColors.miaiH },
          ...customColorEntries.map(([mv, hex]) => {
            const slot = getCustomModelColorSlot(mv, aiColors);
            const clean = mv.replace(/^custom-/i, '').slice(0, 4) || 'Cu';
            return { key: `custom:${mv}`, lbl: clean, cls: `is-custom is-custom-${slot}`, txt: hex };
          }),
        ]
          .map(
            (x) => `
              <div class="pr-ai-cp-col">
                <span class="pr-ai-cp-pct" data-ai-prev-txt="${x.key}" style="color:${esc(x.txt)}">82%</span>
                <div class="pr-ai-cp-bars">
                  <span class="pr-ai-cp-bar is-tall rv-rec-bar ${x.cls}"></span>
                  <span class="pr-ai-cp-bar is-low rv-rec-bar ${x.cls}"></span>
                </div>
                <span class="pr-ai-cp-lbl" data-ai-prev-txt="${x.key}" style="color:${esc(x.txt)}">${x.lbl}</span>
              </div>
            `,
          )
          .join('')}
      </div>
      <div class="pr-play-assist-row" style="margin-top:0;cursor:default">
        <div>
          <strong>Miai 바 스타일</strong>
          <span class="pr-muted">바가 낮을 때도 잘 보이도록 고유색 비중을 높였으며, 그라데이션 비율이나 단색 여부를 직접 조절할 수 있어요.</span>
        </div>
        <div class="seg" role="group" aria-label="Miai 바 스타일">
          <button type="button" class="seg-btn${aiColors.miaiGradient ? ' active' : ''}" data-ai-miai-grad="1">핑크 그라데이션</button>
          <button type="button" class="seg-btn${!aiColors.miaiGradient ? ' active' : ''}" data-ai-miai-grad="0">고유색 단색</button>
        </div>
      </div>
      ${
        aiColors.miaiGradient
          ? `
            <div class="pr-ai-grad-ctrls">
              <label class="pr-ai-grad-row">
                <span class="pr-ai-grad-lbl">핑크 비율</span>
                <input type="range" id="pr-ai-pink-pct" min="5" max="50" step="1" value="${aiColors.miaiPinkPct}" />
                <strong class="pr-ai-grad-val" id="pr-ai-pink-pct-val">${aiColors.miaiPinkPct}%</strong>
              </label>
              <label class="pr-ai-grad-row">
                <span class="pr-ai-grad-lbl">전환 부드러움</span>
                <input type="range" id="pr-ai-blend-pct" min="0" max="40" step="1" value="${aiColors.miaiBlendPct}" />
                <strong class="pr-ai-grad-val" id="pr-ai-blend-pct-val">${aiColors.miaiBlendPct}%</strong>
              </label>
            </div>
          `
          : ''
      }
      <div class="pr-ai-color-grid">
        ${(
          [
            ['prism', 'Epsilon Prism'],
            ['pxr', 'PxR'],
            ['miaiPink', 'Miai 공통 핑크'],
            ['miaiB', 'Miai B · 균형'],
            ['miaiA', 'Miai A · 1위'],
            ['miaiC', 'Miai C · 라스회피'],
            ['miaiH', 'Miai H · 인간'],
          ] as Array<[keyof Omit<AiColorPrefs, 'miaiGradient' | 'miaiPinkPct' | 'miaiBlendPct' | 'customColors'>, string]>
        )
          .map(
            ([key, label]) => `
              <label class="pr-ai-color-item">
                <span>${label}</span>
                <input type="color" value="${esc(aiColors[key])}" data-ai-color-key="${key}" aria-label="${label} 색상" />
              </label>
            `,
          )
          .join('')}
        ${customColorEntries
          .map(([mv, hex]) => {
            const clean = mv.replace(/^custom-/i, '') || mv;
            return `
              <div class="pr-ai-color-item is-custom-row">
                <span title="${esc(mv)}">${esc(clean)}</span>
                <div style="display:inline-flex;align-items:center;gap:6px">
                  <button type="button" class="pr-btn pr-btn-xs" data-ai-custom-recommend="${esc(mv)}" title="겹치지 않는 색상 자동 추천">추천</button>
                  <input type="color" value="${esc(hex)}" data-ai-custom-color="${esc(mv)}" aria-label="${esc(clean)} 색상" />
                </div>
              </div>
            `;
          })
          .join('')}
      </div>
    </section>
  `;

  const localBackupCardHtml = `
    <section class="pr-card">
      <div class="pr-card-head">
        <h2>내 기기 데이터 백업 · 복원</h2>
        <span class="pr-pill">복기 ${props.libraryCount}건</span>
      </div>
      <p class="pr-acct-note" style="margin-top:0">
        로그인 없이 사용 중이라면 복기 기록, 북마크, 닉네임과 설정을 파일로 안전하게 보관해 두세요. 기기를 바꾸거나 브라우저 기록을 정리할 때 바로 불러올 수 있어요.
      </p>
      <div class="pr-acct-actions">
        <button type="button" class="pr-btn pr-btn-primary" id="pr-local-backup-export">백업 파일 저장</button>
        <button type="button" class="pr-btn" id="pr-local-backup-import">백업 파일 불러오기</button>
        <input type="file" id="pr-local-backup-input" accept=".json,application/json" hidden />
      </div>
    </section>
  `;

  const resetSettingsCardHtml = `
    <section class="pr-card">
      <div class="pr-card-head">
        <h2>설정 초기화</h2>
      </div>
      <p class="pr-acct-note" style="margin-top:0">
        테마, 화면 배율, 복기 화면 표시, 모델 색상, 탁별 Miai 설정, AI 대국 옵션을 모두 처음 상태로 되돌려요. 복기 기록, 다운로드한 모델, 북마크, 닉네임, 로그인 정보는 그대로 유지돼요.
      </p>
      <div class="pr-acct-actions">
        <button type="button" class="pr-btn pr-btn-danger" id="pr-acct-reset-all-settings">설정 초기화</button>
      </div>
    </section>
  `;

  const defaultStatsMode = getDefaultStatsModePref();
  const defaultStatsModeCardHtml = `
    <section class="pr-card">
      <div class="pr-card-head">
        <h2>내 데이터 기본 종목</h2>
      </div>
      <div class="pr-play-assist-row" style="margin-top:0;cursor:default">
        <div>
          <strong>열 때 기본 표시 종목</strong>
          <span class="pr-muted">
            내 데이터와 플레이 스타일을 열 때 기본으로 보여줄 마작 종목을 고를 수 있어요.
          </span>
        </div>
        <div class="seg" role="group" aria-label="내 데이터 기본 종목">
          <button type="button" class="seg-btn${defaultStatsMode === 'recent' ? ' active' : ''}" data-default-stats-mode="recent">최근 복기</button>
          <button type="button" class="seg-btn${defaultStatsMode === 'most' ? ' active' : ''}" data-default-stats-mode="most">기록 많은 종목</button>
          <button type="button" class="seg-btn${defaultStatsMode === '4p' ? ' active' : ''}" data-default-stats-mode="4p">4인 마작</button>
          <button type="button" class="seg-btn${defaultStatsMode === '3p' ? ' active' : ''}" data-default-stats-mode="3p">3인 마작</button>
        </div>
      </div>
    </section>
  `;

  const activeTabBodyHtml =
    activeSettingsTab === 'general'
      ? `
        ${floatingBubbleCardHtml}
        ${themeCardHtml}
        ${defaultStatsModeCardHtml}
        ${languageCardHtml}
        ${androidCardHtml}
        ${resetSettingsCardHtml}
      `
      : activeSettingsTab === 'viewer'
        ? `
          ${viewerUiCardHtml}
          ${aiColorCardHtml}
        `
        : activeSettingsTab === 'models'
          ? `
            ${primaryModelsCardHtml}
            ${playOnEngineCardHtml}
            ${roomReviewCardHtml}
          `
          : activeSettingsTab === 'local_models'
            ? `<div id="pr-settings-local-models-slot"></div>`
            : `
              ${syncCardHtml}
              ${localBackupCardHtml}
              ${nicknamesCardHtml}
            `;

  const returnToViewerHtml = props.canReturnToViewer
    ? `<button type="button" class="pr-btn pr-btn-sm" id="pr-acct-return-viewer">← 복기 화면으로 돌아가기</button>`
    : '';

  props.root.innerHTML = `
    <div class="pr-acct-page">
      <div class="pr-settings-bar">
        ${returnToViewerHtml}
        <div class="pr-settings-tabs" data-hscroll-key="settings-tabs" role="tablist" aria-label="설정 분류">
          ${settingsTabs
            .map(
              (t) => `
              <button
                type="button"
                role="tab"
                aria-selected="${activeSettingsTab === t.id ? 'true' : 'false'}"
                class="pr-settings-tab${activeSettingsTab === t.id ? ' is-active' : ''}"
                data-settings-tab="${t.id}"
              >
                <span>${t.label}</span>
                ${t.dot ? '<span class="pr-settings-tab-dot" aria-hidden="true"></span>' : ''}
              </button>
            `,
            )
            .join('')}
        </div>
      </div>
      ${activeTabBodyHtml}
    </div>
  `;

  document.querySelectorAll<HTMLButtonElement>('[data-settings-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.settingsTab as SettingsTabKey | undefined;
      if (!next || next === activeSettingsTab) return;
      activeSettingsTab = next;
      props.onSettingsTabChange?.(next);
      props.render();
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-theme-pref]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pref = btn.dataset.themePref as ThemePref | undefined;
      if (pref !== 'light' && pref !== 'dark' && pref !== 'system') return;
      applyThemePref(pref, true);
      // Update active button state & pill in-place without tearing down the Settings DOM
      document.querySelectorAll<HTMLButtonElement>('[data-theme-pref]').forEach((b) => {
        const active = b.dataset.themePref === pref;
        b.classList.toggle('active', active);
        b.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      const desc = document.getElementById('pr-acct-theme-desc');
      if (desc) {
        const eff = resolveEffectiveTheme(pref);
        const koDesc =
          pref === 'system'
            ? `기기 시스템 설정에 따라 자동으로 전환됩니다 (현재 ${eff === 'dark' ? '다크' : '라이트'} 모드).`
            : pref === 'dark'
              ? '항상 어두운 다크 테마로 표시합니다.'
              : '항상 밝은 라이트 테마로 표시합니다.';
        desc.textContent = translateText(koDesc, props.lang);
      }
    });
  });

  const syncResetColorBtn = () => {
    const rb = document.getElementById('pr-ai-colors-reset') as HTMLButtonElement | null;
    if (rb) rb.disabled = !isCustomAiColors(getAiColorPrefs());
  };

  document.querySelectorAll<HTMLButtonElement>('[data-ai-miai-grad]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const useGrad = btn.dataset.aiMiaiGrad === '1';
      const cur = getAiColorPrefs();
      applyAiColorPrefs({ ...cur, miaiGradient: useGrad }, true);
      props.render();
    });
  });

  document.getElementById('pr-ai-pink-pct')?.addEventListener('input', (ev) => {
    const val = Number((ev.target as HTMLInputElement).value);
    const cur = getAiColorPrefs();
    applyAiColorPrefs({ ...cur, miaiPinkPct: val }, true);
    const lbl = document.getElementById('pr-ai-pink-pct-val');
    if (lbl) lbl.textContent = `${val}%`;
    syncResetColorBtn();
  });

  document.getElementById('pr-ai-blend-pct')?.addEventListener('input', (ev) => {
    const val = Number((ev.target as HTMLInputElement).value);
    const cur = getAiColorPrefs();
    applyAiColorPrefs({ ...cur, miaiBlendPct: val }, true);
    const lbl = document.getElementById('pr-ai-blend-pct-val');
    if (lbl) lbl.textContent = `${val}%`;
    syncResetColorBtn();
  });

  document.querySelectorAll<HTMLInputElement>('[data-ai-color-key]').forEach((inp) => {
    inp.addEventListener('input', () => {
      const key = inp.dataset.aiColorKey as
        | keyof Omit<AiColorPrefs, 'miaiGradient' | 'miaiPinkPct' | 'miaiBlendPct' | 'customColors'>
        | undefined;
      if (!key) return;
      const cur = getAiColorPrefs();
      applyAiColorPrefs({ ...cur, [key]: inp.value }, true);
      document.querySelectorAll<HTMLElement>(`[data-ai-prev-txt="${key}"]`).forEach((el) => {
        el.style.color = inp.value;
      });
      syncResetColorBtn();
    });
    inp.addEventListener('change', () => {
      props.render();
    });
  });

  document.querySelectorAll<HTMLInputElement>('[data-ai-custom-color]').forEach((inp) => {
    inp.addEventListener('input', () => {
      const mv = inp.dataset.aiCustomColor || '';
      if (!mv) return;
      setCustomModelColor(mv, inp.value);
      document.querySelectorAll<HTMLElement>(`[data-ai-prev-txt="custom:${CSS.escape(mv)}"]`).forEach((el) => {
        el.style.color = inp.value;
      });
      syncResetColorBtn();
    });
    inp.addEventListener('change', () => {
      props.render();
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-ai-custom-recommend]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mv = btn.dataset.aiCustomRecommend || '';
      if (!mv) return;
      const curHex = getCustomModelColorHex(mv);
      const nextHex = recommendCustomModelColor([], curHex);
      setCustomModelColor(mv, nextHex);
      props.showToast(`추천 색상(${nextHex})을 적용했습니다.`);
      props.render();
    });
  });

  document.getElementById('pr-ai-colors-reset')?.addEventListener('click', () => {
    resetAiColorPrefs();
    props.showToast('AI 모델 색상과 그라데이션을 기본값으로 되돌렸습니다.');
    props.render();
  });

  if (activeSettingsTab === 'local_models') {
    const slot = document.getElementById('pr-settings-local-models-slot');
    if (slot && props.mountLocalModels) {
      props.mountLocalModels(slot);
    }
  }

  document.querySelectorAll<HTMLButtonElement>('[data-room-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = btn.dataset.roomMode;
      if (m !== '4p' && m !== '3p' && m !== 'prism4p') return;
      if (activeRoomPrefScope === m) return;
      activeRoomPrefScope = m;
      props.render();
    });
  });
  document.querySelectorAll<HTMLButtonElement>('[data-room-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = btn.dataset.roomToggle as ReviewPlatformKey | undefined;
      if (!p) return;
      const box = btn.closest('.pr-room-details');
      const list = box?.querySelector<HTMLElement>('.pr-room-list');
      const nextOpen = !expandedRoomPlatforms.has(p);
      if (nextOpen) expandedRoomPlatforms.add(p);
      else expandedRoomPlatforms.delete(p);
      btn.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
      if (list) list.hidden = !nextOpen;
    });
  });
  document.querySelectorAll<HTMLButtonElement>('[data-room-plat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const plat = btn.dataset.roomPlat as ReviewPlatformKey | undefined;
      const val = btn.dataset.roomBot ?? '';
      if (!plat) return;
      if (activeRoomPrefScope === 'prism4p') {
        setPlatformPrismDefault(plat, val as RoomPrismStyleChoice);
      } else {
        setPlatformMiaiDefault(plat, val as RoomMiaiBotChoice, activeRoomPrefScope);
      }
      props.onRoomReviewPrefsChanged?.();
      props.render();
    });
  });
  document.querySelectorAll<HTMLButtonElement>('[data-room-key]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const roomKey = btn.dataset.roomKey as ReviewRoomKey | undefined;
      const val = btn.dataset.roomBot ?? '';
      if (!roomKey) return;
      if (activeRoomPrefScope === 'prism4p') {
        setRoomPrismDefault(roomKey, val as RoomPrismStyleChoice);
      } else {
        setRoomMiaiDefault(roomKey, val as RoomMiaiBotChoice, activeRoomPrefScope);
      }
      props.onRoomReviewPrefsChanged?.();
      props.render();
    });
  });
  document.getElementById('pr-room-prefs-reset')?.addEventListener('click', () => {
    const scopeToReset = activeModeCustomCount > 0 ? activeRoomPrefScope : undefined;
    resetRoomReviewPrefs(scopeToReset);
    props.onRoomReviewPrefsChanged?.();
    props.showToast(
      scopeToReset === '3p'
        ? 'Miai 3인마작 게임·탁별 기본 설정을 초기화했어요.'
        : scopeToReset === 'prism4p'
          ? 'Prism v4 4인마작 게임·탁별 기본 설정을 초기화했어요.'
          : scopeToReset === '4p'
            ? 'Miai 4인마작 게임·탁별 기본 설정을 초기화했어요.'
            : '게임·탁별 기본 AI 설정을 전체 초기화했어요.',
    );
    props.render();
  });

  document.querySelectorAll<HTMLButtonElement>('[data-acct-lang]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = normalizeLang(btn.dataset.acctLang);
      if (next === props.lang) return;
      props.onLanguageChange(next);
    });
  });
  const langLockEl = document.getElementById('pr-acct-lang-lock') as HTMLInputElement | null;
  langLockEl?.addEventListener('change', () => {
    props.onLanguageLockChange(Boolean(langLockEl.checked));
  });

  document.querySelectorAll<HTMLButtonElement>('[data-acct-display-mode]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const wantFs = btn.dataset.acctDisplayMode === 'fullscreen';
      const applied = await setDesktopFullscreen(wantFs);
      props.showToast(
        applied ? '전체 창모드로 전환했어요.' : '창 모드로 전환했어요.',
      );
      props.render();
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-acct-res]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.acctRes || '';
      const preset = DESKTOP_RESOLUTION_PRESETS.find((p) => p.id === id);
      if (!preset) return;
      const applied = await setDesktopWindowResolution(preset);
      if (applied) {
        props.showToast(`창 크기를 ${applied[0]}×${applied[1]} (${preset.ratio})(으)로 변경했습니다.`);
      }
      props.render();
    });
  });
  document.querySelectorAll<HTMLButtonElement>('[data-acct-aspect]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const rk = btn.dataset.acctAspect as DesktopAspectRatioKey;
      if (!rk || !(rk in DESKTOP_ASPECT_RATIOS)) return;
      await setDesktopAspectLock(getDesktopAspectLocked(), rk);
      props.render();
    });
  });
  const aspectLockEl = document.getElementById('pr-acct-aspect-lock') as HTMLInputElement | null;
  aspectLockEl?.addEventListener('change', async () => {
    const locked = Boolean(aspectLockEl.checked);
    await setDesktopAspectLock(locked, getDesktopAspectRatioKey());
    props.showToast(
      locked
        ? `화면 비율이 ${getDesktopAspectRatioKey()}로 고정되었습니다.`
        : '화면 비율 고정을 해제했습니다.',
    );
    props.render();
  });

  document.querySelectorAll<HTMLButtonElement>('[data-acct-zoom]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pct = Number(btn.dataset.acctZoom || '100');
      if (!Number.isFinite(pct) || pct <= 0) return;
      props.onDesktopZoomChange(pct / 100);
    });
  });
  document.getElementById('pr-acct-zoom-out')?.addEventListener('click', () => {
    props.onDesktopZoomChange(Math.round((props.desktopZoom - 0.05) * 100) / 100);
  });
  document.getElementById('pr-acct-zoom-val')?.addEventListener('click', () => {
    props.onDesktopZoomChange(1.0);
  });
  document.getElementById('pr-acct-zoom-in')?.addEventListener('click', () => {
    props.onDesktopZoomChange(Math.round((props.desktopZoom + 0.05) * 100) / 100);
  });
  const zoomLockEl = document.getElementById('pr-acct-zoom-lock') as HTMLInputElement | null;
  zoomLockEl?.addEventListener('change', () => {
    props.onZoomLockChange(Boolean(zoomLockEl.checked));
  });

  document.getElementById('pr-login-discord')?.addEventListener('click', () => {
    try {
      if (isNativeApp()) openNativeOAuthUrl(buildSocialLoginUrl('discord', 'paipureview://auth'));
      else window.location.href = buildSocialLoginUrl('discord');
    } catch (err) {
      props.showToast(err instanceof Error ? err.message : String(err));
    }
  });
  document.getElementById('pr-login-github')?.addEventListener('click', () => {
    try {
      if (isNativeApp()) openNativeOAuthUrl(buildSocialLoginUrl('github', 'paipureview://auth'));
      else window.location.href = buildSocialLoginUrl('github');
    } catch (err) {
      props.showToast(err instanceof Error ? err.message : String(err));
    }
  });
  document.getElementById('pr-acct-inline-name-edit')?.addEventListener('click', () => {
    props.setEditingAccountName(true);
    props.render();
    const inp = document.getElementById('pr-acct-inline-name-input') as HTMLInputElement | null;
    inp?.focus();
    inp?.select();
  });
  const saveInlineAccountName = () => {
    const inp = document.getElementById('pr-acct-inline-name-input') as HTMLInputElement | null;
    const saved = setUserDisplayName(inp?.value || '');
    props.setEditingAccountName(false);
    props.onAccountButtonRefresh();
    props.showToast(saved ? `닉네임이 "${saved}"(으)로 변경되었습니다.` : '닉네임을 기본값으로 되돌렸습니다.');
    props.render();
  };
  document.getElementById('pr-acct-inline-name-save')?.addEventListener('click', saveInlineAccountName);
  document.getElementById('pr-acct-inline-name-cancel')?.addEventListener('click', () => {
    props.setEditingAccountName(false);
    props.render();
  });
  document.getElementById('pr-acct-inline-name-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      saveInlineAccountName();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      props.setEditingAccountName(false);
      props.render();
    }
  });

  document.getElementById('pr-acct-sync-now')?.addEventListener('click', props.onSyncNow);
  document.querySelectorAll<HTMLButtonElement>('[data-link-provider]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const prov = btn.dataset.linkProvider as 'discord' | 'github';
      if (!prov) return;
      try {
        btn.disabled = true;
        const url = await requestLinkProviderUrl(prov, isNativeApp() ? 'paipureview://auth' : undefined);
        if (isNativeApp()) openNativeOAuthUrl(url);
        else window.location.href = url;
      } catch (err) {
        btn.disabled = false;
        props.showToast(err instanceof Error ? err.message : String(err));
      }
    });
  });
  document.querySelectorAll<HTMLButtonElement>('[data-unlink-provider]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const prov = btn.dataset.unlinkProvider as 'discord' | 'github';
      if (!prov) return;
      try {
        btn.disabled = true;
        const updated = await unlinkProvider(prov);
        props.setCloudUser(updated);
        props.onAccountButtonRefresh();
        props.showToast(`${prov === 'discord' ? 'Discord' : 'GitHub'} 연결이 해제되었습니다.`);
        props.render();
      } catch (err) {
        btn.disabled = false;
        props.showToast(err instanceof Error ? err.message : String(err));
      }
    });
  });
  document.getElementById('pr-acct-logout')?.addEventListener('click', async () => {
    await logoutCloudAccount();
    props.setCloudUser(null);
    props.onAccountButtonRefresh();
    props.showToast('로그아웃되었습니다. 로컬 데이터는 그대로 유지됩니다.');
    props.render();
  });
  document.getElementById('pr-acct-logout-all')?.addEventListener('click', async () => {
    const complete = await logoutAllCloudDevices().then(() => true, () => false);
    props.setCloudUser(null);
    props.onAccountButtonRefresh();
    props.showToast(complete
      ? '모든 기기에서 로그아웃되었습니다. 로컬 데이터는 그대로 유지됩니다.'
      : '이 기기에서 로그아웃했습니다. 다른 기기의 로그아웃은 확인하지 못했습니다.');
    props.render();
  });
  document.getElementById('pr-acct-delete')?.addEventListener('click', async () => {
    const msg =
      '클라우드 계정과 서버에 저장된 복기 기록, 북마크, 설정이 모두 즉시 삭제되고 되돌릴 수 없어요.\n이 기기에 저장된 기록과 모델은 그대로 남아요.\n정말 계정을 영구 삭제할까요?';
    const ok = props.onConfirmAction
      ? await props.onConfirmAction('클라우드 계정 영구 삭제', msg, '영구 삭제')
      : window.confirm(msg);
    if (!ok) return;
    try {
      await deleteCloudAccount();
      props.setCloudUser(null);
      props.onAccountButtonRefresh();
      props.showToast('클라우드 계정과 서버 데이터를 모두 삭제했어요.');
      props.render();
    } catch (err) {
      props.showToast(err instanceof Error ? err.message : '계정을 삭제하지 못했어요. 잠시 후 다시 시도해 주세요.');
    }
  });

  document.getElementById('pr-local-backup-export')?.addEventListener('click', async () => {
    try {
      const res = await downloadLocalBackupFile();
      props.showToast(`복기 기록 ${res.reviewCount}건을 백업 파일로 저장했어요.`);
    } catch (err) {
      props.showToast(err instanceof Error ? err.message : '백업 파일을 만들지 못했어요.');
    }
  });

  const backupIn = document.getElementById('pr-local-backup-input') as HTMLInputElement | null;
  document.getElementById('pr-local-backup-import')?.addEventListener('click', () => backupIn?.click());
  backupIn?.addEventListener('change', async () => {
    const f = backupIn.files?.[0];
    backupIn.value = '';
    if (!f) return;
    try {
      const rep = await importLocalBackupText(await f.text());
      const scPart = rep.scenariosMerged > 0 ? ` · 국면 ${rep.scenariosMerged}건` : '';
      props.showToast(
        `복기 ${rep.reviewsRestored}건 · 북마크 ${rep.bookmarksMerged}건 · 닉네임 ${rep.nicknamesMerged}개${scPart}을 불러왔어요.`,
      );
      props.onLocalBackupRestored?.();
    } catch (err) {
      props.showToast(err instanceof Error ? err.message : '백업 파일을 불러오지 못했어요.');
    }
  });
  document.getElementById('pr-acct-goto-models')?.addEventListener('click', props.onGotoModels);

  const sel4p = document.getElementById('pr-primary-model-4p') as HTMLSelectElement | null;
  sel4p?.addEventListener('change', () => {
    const val = setPrimaryReviewModel('4p', sel4p.value);
    props.setPrimaryModels('4p', val);
    props.showToast(val ? `4인마작 메인 모델: ${val}` : '4인마작 메인 모델: 자동');
    props.render();
  });
  const sel3p = document.getElementById('pr-primary-model-3p') as HTMLSelectElement | null;
  sel3p?.addEventListener('change', () => {
    const val = setPrimaryReviewModel('3p', sel3p.value);
    props.setPrimaryModels('3p', val);
    props.showToast(val ? `3인마작 메인 모델: ${val}` : '3인마작 메인 모델: 자동');
    props.render();
  });

  document.querySelectorAll<HTMLButtonElement>('[data-order-move]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const raw = btn.dataset.orderMove || '';
      const [modeRaw, idxStr, dirStr] = raw.split(':');
      const mode: GameMode = modeRaw === '3p' ? '3p' : '4p';
      const idx = Number(idxStr);
      const dir = Number(dirStr);
      const curList = (mode === '3p' ? prio3p : prio4p).map((x) => x.version);
      const target = idx + dir;
      if (idx < 0 || target < 0 || idx >= curList.length || target >= curList.length) return;
      const next = [...curList];
      const [moved] = next.splice(idx, 1);
      next.splice(target, 0, moved);
      const saved = setLibraryModelOrder(mode, next);
      props.setLibModelOrder(mode, saved);
      props.render();
    });
  });
  document.querySelectorAll<HTMLButtonElement>('[data-order-reset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode: GameMode = btn.dataset.orderReset === '3p' ? '3p' : '4p';
      setLibraryModelOrder(mode, []);
      props.setLibModelOrder(mode, []);
      props.showToast(`${mode === '3p' ? '3인' : '4인'} 모델 표시 우선순위를 초기화했습니다.`);
      props.render();
    });
  });

  const saveDisplayName = () => {
    const inp = document.getElementById('pr-acct-display-name') as HTMLInputElement | null;
    const saved = setUserDisplayName(inp?.value || '');
    props.onAccountButtonRefresh();
    props.showToast(
      saved ? `표시 계정명이 "${saved}"(으)로 저장되었습니다.` : '표시 계정명을 자동(등록 닉네임 우선)으로 설정했습니다.',
    );
    props.render();
  };
  document.getElementById('pr-acct-display-save')?.addEventListener('click', saveDisplayName);
  document.getElementById('pr-acct-display-name')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      saveDisplayName();
    }
  });
  document.getElementById('pr-acct-display-reset')?.addEventListener('click', () => {
    setUserDisplayName('');
    props.onAccountButtonRefresh();
    props.showToast('표시 계정명을 자동(등록 닉네임 우선)으로 되돌렸습니다.');
    props.render();
  });

  document.getElementById('pr-acct-only-mine')?.addEventListener('change', (ev) => {
    const checked = (ev.currentTarget as HTMLInputElement).checked;
    props.onStatsOnlyMineChange(checked);
    props.showToast(checked ? '내 닉네임 대국만 통계에 포함합니다.' : '모든 좌석 대국을 통계에 포함합니다.');
    props.render();
  });

  const touchRvPrefsSync = () => {
    try {
      localStorage.setItem('pr_rv_prefs_updated_at', String(Date.now()));
    } catch {
      // ignore
    }
    window.dispatchEvent(new CustomEvent('pr-state-changed'));
  };

  const setAllRvDisplayPrefs = (on: boolean) => {
    const v = on ? '1' : '0';
    try {
      localStorage.setItem('pr_rv_dealin', v);
      localStorage.setItem('pr_rv_danger_pts', v);
      localStorage.setItem('pr_rv_tenpai', v);
      localStorage.setItem('pr_rv_ev', v);
      localStorage.setItem('pr_rv_verdict', v);
      localStorage.setItem('pr_miai_def', v);
      localStorage.setItem('pr_miai_atk', v);
    } catch {
      // ignore
    }
    touchRvPrefsSync();
    props.showToast(on ? '복기 보조 지표를 모두 켰습니다.' : '복기 보조 지표를 모두 껐습니다. (추천율만 표시)');
    props.render();
  };
  document.getElementById('pr-acct-rv-all-on')?.addEventListener('click', () => setAllRvDisplayPrefs(true));
  document.getElementById('pr-acct-rv-all-off')?.addEventListener('click', () => setAllRvDisplayPrefs(false));

  document.querySelectorAll<HTMLButtonElement>('[data-acct-rv-uimode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.acctRvUimode;
      if (mode !== 'detail' && mode !== 'compact' && mode !== 'minimal') return;
      try { localStorage.setItem('pr_rv_ui_mode', mode); } catch { /* ignore */ }
      touchRvPrefsSync();
      const lbl = mode === 'minimal' ? '단순 UI' : mode === 'compact' ? '컴팩트' : '상세 UI';
      props.showToast(`복기 화면 기본 레이아웃을 ${lbl}로 설정했습니다.`);
      props.render();
    });
  });

  const bindPrefToggle = (id: string, key: string, onMsg: string, offMsg: string) => {
    document.getElementById(id)?.addEventListener('change', (ev) => {
      const checked = (ev.currentTarget as HTMLInputElement).checked;
      try { localStorage.setItem(key, checked ? '1' : '0'); } catch { /* ignore */ }
      touchRvPrefsSync();
      props.showToast(checked ? onMsg : offMsg);
    });
  };
  bindPrefToggle('pr-acct-rv-verdict', 'pr_rv_verdict', '판정·악수 배지·추천율 차 표시를 켰습니다.', '판정·악수 배지·추천율 차 표시를 껐습니다.');
  bindPrefToggle('pr-acct-rv-dealin', 'pr_rv_dealin', '방총률 표시를 켰습니다.', '방총률 표시를 껐습니다.');
  bindPrefToggle('pr-acct-rv-danger-pts', 'pr_rv_danger_pts', '기대타점(예상 실점) 표시를 켰습니다.', '기대타점(예상 실점) 표시를 껐습니다.');
  bindPrefToggle('pr-acct-rv-tenpai', 'pr_rv_tenpai', '텐파이율 표시를 켰습니다.', '텐파이율 표시를 껐습니다.');
  bindPrefToggle('pr-acct-rv-ev', 'pr_rv_ev', '기댓값(E[V]·손실) 표시를 켰습니다.', '기댓값(E[V]·손실) 표시를 껐습니다.');
  bindPrefToggle('pr-acct-miai-def', 'pr_miai_def', 'Miai 수비 패널을 기본 표시합니다.', 'Miai 수비 패널을 기본 숨김으로 설정했습니다.');
  bindPrefToggle('pr-acct-miai-atk', 'pr_miai_atk', 'Miai 공격 패널을 기본 표시합니다.', 'Miai 공격 패널을 기본 숨김으로 설정했습니다.');
  bindPrefToggle('pr-acct-miai-pop-mode', 'pr_miai_pop_mode', '수비·공격 버튼을 반투명 팝업 모드로 설정했습니다.', '수비·공격 버튼을 고정 패널 전환 모드로 설정했습니다.');

  document.querySelectorAll<HTMLButtonElement>('[data-pick-nick-plat]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const plat = btn.dataset.pickNickPlat as NicknamePlatform;
      if (!plat) return;
      props.setAccountNickPlatform(plat);
      props.render();
      const inp = document.getElementById('pr-acct-nick-input') as HTMLInputElement | null;
      inp?.focus();
    });
  });

  const addAcctNick = () => {
    const inp = document.getElementById('pr-acct-nick-input') as HTMLInputElement | null;
    const raw = (inp?.value || '').trim();
    if (!raw) return;
    const parts = raw
      .split(/[,，\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!parts.length) return;
    const hadNone = props.userNicknameEntries.length === 0;
    let updated: ReturnType<typeof addUserNicknameEntries>;
    try {
      updated = addUserNicknameEntries(parts, props.accountNickPlatform);
    } catch (err) {
      props.showToast(err instanceof Error ? err.message : '닉네임을 저장하지 못했습니다.');
      return;
    }
    props.onNicknamesChanged(updated, hadNone);
    props.showToast(`${NICKNAME_PLATFORM_LABELS[props.accountNickPlatform]}에 ${parts.join(', ')} 등록됨`);
    props.render();
  };
  document.getElementById('pr-acct-nick-add')?.addEventListener('click', addAcctNick);
  document.getElementById('pr-acct-nick-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addAcctNick();
    }
  });

  document.querySelectorAll<HTMLButtonElement>('[data-acct-quick-nick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const name = btn.dataset.acctQuickNick || '';
      const plat = normalizeNicknamePlatform(btn.dataset.acctQuickPlat);
      if (!name) return;
      const hadNone = props.userNicknameEntries.length === 0;
      let updated: ReturnType<typeof addUserNicknameEntries>;
      try {
        updated = addUserNicknameEntries([name], plat);
      } catch (err) {
        props.showToast(err instanceof Error ? err.message : '닉네임을 저장하지 못했습니다.');
        return;
      }
      props.onNicknamesChanged(updated, hadNone);
      props.showToast(`${NICKNAME_PLATFORM_LABELS[plat]}에 "${name}" 등록됨`);
      props.render();
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-acct-del-nick]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const name = btn.dataset.acctDelNick || '';
      const plat = normalizeNicknamePlatform(btn.dataset.acctDelPlat);
      if (!name) return;
      const updated = removeUserNicknameEntry(name, plat);
      props.onNicknamesChanged(updated, false);
      props.render();
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-default-stats-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.defaultStatsMode as DefaultStatsModePref | undefined;
      if (!next) return;
      setDefaultStatsModePref(next);
      props.onDefaultStatsModeChange?.(next);
      props.showToast('내 데이터 기본 종목 설정을 저장했어요.');
      props.render();
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-playon-engine]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.playonEngine as PlayOnEnginePref | undefined;
      if (!next) return;
      setPlayOnEnginePref(next);
      props.showToast('복기 이어치기 AI 설정을 저장했습니다.');
      props.render();
    });
  });

  document.getElementById('pr-acct-reset-all-settings')?.addEventListener('click', async () => {
    const title = '설정을 초기화할까요?';
    const message =
      '테마, 화면 배율, 복기 화면 표시, 모델 색상, 탁별 Miai 설정, AI 대국 옵션을 처음 상태로 되돌려요. 복기 기록, 다운로드한 모델, 북마크, 닉네임, 로그인 정보는 그대로 유지돼요.';
    const ok = props.onConfirmAction
      ? await props.onConfirmAction(title, message, '초기화')
      : true;
    if (!ok) return;
    resetAllAppSettings();
    if (isDesktopNativeApp()) {
      void setDesktopFullscreen(false);
      setDesktopAspectLock(false, '16:9');
    }
    props.onLanguageLockChange(false);
    props.onZoomLockChange(false);
    props.onDesktopZoomChange(1);
    props.onStatsOnlyMineChange(false);
    props.setPrimaryModels('4p', '');
    props.setPrimaryModels('3p', '');
    props.setLibModelOrder('4p', []);
    props.setLibModelOrder('3p', []);
    props.onRoomReviewPrefsChanged?.();
    props.showToast('모든 설정을 기본값으로 되돌렸어요.');
    props.render();
  });

  document.getElementById('pr-acct-return-viewer')?.addEventListener('click', () => {
    props.onReturnToViewer?.();
  });

  document.getElementById('pr-acct-floating-bubble')?.addEventListener('click', (ev) => {
    ev.preventDefault();
    props.onFloatingBubbleToggle?.(!getFloatingBubblePref());
  });

  const acctBubbleHelpBtn = document.getElementById('pr-acct-bubble-help');
  if (acctBubbleHelpBtn) props.onBindBubbleHelp?.(acctBubbleHelpBtn);

  document.getElementById('pr-native-check-upd')?.addEventListener('click', async () => {
    const liveState = isAndroidNativeApp() ? getNativeUpdateDownloadState() : null;
    if (liveState?.state === 'ready' && liveState.ready) {
      try {
        if (!await launchPendingNativeUpdateInstall()) props.showToast('설치 화면을 열지 못했습니다. 다시 시도해 주세요.');
      } catch {
        props.showToast('설치 화면을 열지 못했습니다. 다시 시도해 주세요.');
      }
      return;
    }
    if ((liveState?.state === 'downloading' || liveState?.state === 'applying') && props.availableAndroidUpdate?.hasUpdate) {
      props.onShowUpdatePrompt(props.availableAndroidUpdate);
      return;
    }
    try {
      props.showToast('최신 버전 확인 중…');
      const info = await checkNativeAndroidUpdate();
      props.setAvailableAndroidUpdate(info);
      props.render();
      if (!info.hasUpdate || (!info.apkUrl && !info.otaUrl)) {
        props.showToast(`최신 버전(v${info.currentVersion})을 사용 중입니다.`);
        return;
      }
      props.onShowUpdatePrompt(info);
    } catch (err) {
      props.showToast(err instanceof Error ? err.message : String(err));
    }
  });
}
