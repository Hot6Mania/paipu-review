/**
 * Clean one-click App Settings Reset (`설정 초기화`).
 *
 * Resets UI, theme, display scale, viewer layout/indicators, AI colors,
 * room Miai defaults, primary model selection, and AI Play / audio preferences
 * back to factory defaults while strictly preserving user data (saved reviews,
 * downloaded models, bookmarks, nicknames, cloud login, saved scenarios, and
 * custom mat image library).
 */

import { resetAiColorPrefs } from './aiColors.ts';
import { resetRoomReviewPrefs } from './roomReviewPrefs.ts';
import { applyThemePref } from './theme.ts';

export const RESETTABLE_SETTINGS_KEYS: readonly string[] = [
  // Language lock (keeps current UI language so non-Korean users aren't abruptly switched)
  'pr_lang_locked',
  // Desktop display scale & window aspect ratio lock
  'pr_desktop_zoom_v1',
  'pr_zoom_locked',
  'pr_desktop_res_v1',
  'pr_desktop_aspect_lock_v1',
  'pr_desktop_aspect_ratio_v1',
  // Review viewer UI mode, indicators, splitters, FAB & quiz feedback
  'pr_rv_ui_mode',
  'pr_rv_dealin',
  'pr_rv_danger_pts',
  'pr_rv_tenpai',
  'pr_rv_ev',
  'pr_rv_verdict',
  'pr_miai_def',
  'pr_miai_atk',
  'pr_miai_pop_mode',
  'pr_miai_def_w',
  'pr_miai_atk_w',
  'pr_rv_tilt3d_v1',
  'holo_rv_compare',
  'holo_rv_hidden_models',
  'holo_rv_blunder_sort',
  'holo_rv_self_bar_h_v1',
  'holo_rv_side_col_w_v1',
  'holo_rv_mob_fab_v1',
  'pr_quiz_sfx_v1',
  'pr_quiz_haptic_v1',
  // Primary model & library model ordering & default review targets
  'pr_primary_model_4p',
  'pr_primary_model_3p',
  'pr_lib_model_order_4p',
  'pr_lib_model_order_3p',
  'pr_saved_targets_4p',
  'pr_saved_targets_3p',
  'pr_playon_engine_v1',
  // Stats filter
  'pr_stats_only_mine',
  'pr_default_stats_mode',
  // AI Play lobby, mat selection & audio preferences
  'pr_play_lobby_prefs_v1',
  'pr_play_autosort_v1',
  'pr_play_use_custom_mat_img_v1',
  'pr_custom_mat_active_id_v1',
  'pr_play_master_vol_v1',
  'pr_play_master_muted_v1',
  'pr_play_sfx_vol_v1',
  'pr_play_sfx_muted_v1',
  'pr_play_voice_vol_v1',
  'pr_play_voice_muted_v1',
  'pr_play_volume_v1',
  'pr_play_muted_v1',
  'pr_play_audio_channels_v1',
] as const;

export function resetAllAppSettings(): void {
  try {
    for (const key of RESETTABLE_SETTINGS_KEYS) {
      localStorage.removeItem(key);
    }
    localStorage.setItem('pr_rv_prefs_updated_at', String(Date.now()));
  } catch {
    // ignore storage errors
  }

  applyThemePref('system', true);
  resetAiColorPrefs();
  resetRoomReviewPrefs();

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('pr-state-changed'));
  }
}
