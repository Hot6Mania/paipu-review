/**
 * Site-wide internationalization (i18n) for paipu-review SPA (`ko`, `ja`, `en`, `zh-tw`).
 *
 * Design:
 *  - Korean (`ko`) is the canonical source language and passes through with zero overhead.
 *  - Viewer & embedded quiz canvas (`#rv-mount`, `#pr-viewer-mount`, `#pr-quiz-mount`) are
 *    already localized by `public/portal/i18n.js` and are intentionally skipped here.
 *  - Covers static dictionary strings, dynamic parameterized templates (counters, rounds,
 *    progress labels, dates, toasts, update dialogs, Live AI Play, Analytics), and shell chrome.
 *  - Persists `pr_lang` and `pr_lang_locked` (hides topbar language switcher when locked).
 */

export type AppLang = 'ko' | 'ja' | 'en' | 'zh-tw';

export const SUPPORTED_LANGS: readonly AppLang[] = ['ko', 'ja', 'en', 'zh-tw'] as const;

export const LANG_NATIVE_LABELS: Record<AppLang, string> = {
  ko: '한국어',
  ja: '日本語',
  en: 'EN',
  'zh-tw': '繁中',
};

const LANG_STORAGE_KEY = 'pr_lang';
const LANG_LOCKED_STORAGE_KEY = 'pr_lang_locked';

const HANGUL_RE = /[가-힣]/;

export function normalizeLang(v?: string | null): AppLang {
  const s = String(v || '').trim().toLowerCase();
  if (s === 'ja' || s === 'en' || s === 'zh-tw' || s === 'ko') return s;
  if (s === 'zh' || s === 'zh-hant' || s === 'zh_tw') return 'zh-tw';
  return 'ko';
}

export function getSavedLang(): AppLang {
  try {
    return normalizeLang(localStorage.getItem(LANG_STORAGE_KEY));
  } catch {
    return 'ko';
  }
}

export function setSavedLang(lang: AppLang): void {
  try {
    localStorage.setItem(LANG_STORAGE_KEY, normalizeLang(lang));
  } catch {
    // ignore
  }
}

export function getLangLocked(): boolean {
  try {
    return localStorage.getItem(LANG_LOCKED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setLangLocked(locked: boolean): void {
  try {
    if (locked) localStorage.setItem(LANG_LOCKED_STORAGE_KEY, '1');
    else localStorage.removeItem(LANG_LOCKED_STORAGE_KEY);
  } catch {
    // ignore
  }
}

type LangPack = { ja: string; en: string; 'zh-tw': string };

const DICT: Record<string, LangPack> = {
  // ---- Topbar & routes ----
  'paipu-review · 마작 패보 복기': {
    ja: 'paipu-review · 麻雀牌譜解析',
    en: 'paipu-review · Mahjong AI Review',
    'zh-tw': 'paipu-review · 麻將牌譜復盤',
  },
  '새 복기': { ja: '新規解析', en: 'Review', 'zh-tw': '新復盤' },
  '복기 기록': { ja: '解析履歴', en: 'History', 'zh-tw': '復盤紀錄' },
  '내 데이터': { ja: 'AI分析', en: 'AI Stats', 'zh-tw': 'AI 分析' },
  '악수 모음': { ja: '悪手集', en: 'Blunders', 'zh-tw': '惡手集' },
  '퀴즈': { ja: 'クイズ', en: 'Quiz', 'zh-tw': '測驗' },
  'AI 대국': { ja: 'AI対局', en: 'AI Play', 'zh-tw': 'AI 對局' },
  '로컬 모델': { ja: 'ローカルモデル', en: 'Models', 'zh-tw': '本地模型' },
  '계정': { ja: '設定', en: 'Settings', 'zh-tw': '設定' },
  '복기': { ja: '解析', en: 'Review', 'zh-tw': '復盤' },
  '설정': { ja: '設定', en: 'Settings', 'zh-tw': '設定' },
  '프로필 · 닉네임 · 통계 · 동기화 설정': {
    ja: 'プロフィール・ニックネーム・統計・同期設定',
    en: 'Profile · Nicknames · Stats · Sync settings',
    'zh-tw': '個人檔案・暱稱・統計・同步設定',
  },
  '프로필 및 설정': { ja: 'プロフィールと設定', en: 'Profile & Settings', 'zh-tw': '個人檔案與設定' },
  '테마 전환': { ja: 'テーマ切替', en: 'Toggle theme', 'zh-tw': '切換主題' },
  '화면 크기': { ja: '画面倍率', en: 'Zoom', 'zh-tw': '畫面縮放' },
  '화면 축소 (Ctrl - / Ctrl+휠)': {
    ja: '縮小 (Ctrl - / Ctrl+ホイール)',
    en: 'Zoom out (Ctrl - / Ctrl+Wheel)',
    'zh-tw': '縮小 (Ctrl - / Ctrl+滾輪)',
  },
  '화면 축소': { ja: '画面縮小', en: 'Zoom out', 'zh-tw': '畫面縮小' },
  '기본 크기 100% (Ctrl 0)': {
    ja: '標準サイズ 100% (Ctrl 0)',
    en: 'Reset zoom 100% (Ctrl 0)',
    'zh-tw': '重設縮放 100% (Ctrl 0)',
  },
  '화면 확대 (Ctrl + / Ctrl+휠)': {
    ja: '拡大 (Ctrl + / Ctrl+ホイール)',
    en: 'Zoom in (Ctrl + / Ctrl+Wheel)',
    'zh-tw': '放大 (Ctrl + / Ctrl+滾輪)',
  },
  '화면 확대': { ja: '画面拡大', en: 'Zoom in', 'zh-tw': '畫面放大' },

  // ---- Library batch review, clipboard banner, live play audio ----
  '+ 모델 일괄 복기': { ja: '+ モデル一括解析', en: '+ Batch Review Model', 'zh-tw': '+ 批次追加復盤' },
  '기존 패보 새 모델 일괄 추가 복기': {
    ja: '既存牌譜への新モデル一括追加解析',
    en: 'Batch review existing logs with a new model',
    'zh-tw': '以新模型批次追加復盤現有牌譜',
  },
  '아직 해당 모델로 복기되지 않은 기존 패보만 골라 한 번에 추가 복기합니다.': {
    ja: 'まだそのモデルで解析されていない既存牌譜だけを選んで一括追加解析します。',
    en: 'Automatically runs this model only on existing library logs not yet reviewed with it.',
    'zh-tw': '僅針對尚未以該模型復盤過的現有牌譜進行批次追加分析。',
  },
  '모든 기존 패보가 현재 설치된 모델로 이미 복기되어 있습니다.': {
    ja: '既存の全牌譜がインストール済みモデルで解析済みです。',
    en: 'All existing logs are already reviewed with your installed models.',
    'zh-tw': '所有現有牌譜皆已完成目前安裝模型的復盤。',
  },
  '중단': { ja: '停止', en: 'Stop', 'zh-tw': '停止' },
  '현재 대국 완료 후 일괄 복기를 중단합니다.': {
    ja: '現在の対局が完了した後に一括解析を停止します。',
    en: 'Stopping batch review after the current game finishes.',
    'zh-tw': '將於目前這場對局完成後停止批次復盤。',
  },
  '복사된 패보 링크가 감지되었습니다': {
    ja: 'コピーされた牌譜リンクを検出しました',
    en: 'Copied paipu link detected',
    'zh-tw': '偵測到剪貼簿中的牌譜連結',
  },
  '바로 불러오기': { ja: 'すぐ読み込む', en: 'Load Now', 'zh-tw': '立即載入' },
  '효과음 · 음성': { ja: '効果音・ボイス', en: 'SFX & Voice', 'zh-tw': '音效與語音' },
  '당겨서 새로고침': { ja: '下に引いて更新', en: 'Pull to refresh', 'zh-tw': '下拉重新整理' },
  '놓으면 새로고침해요': { ja: '離すと更新します', en: 'Release to refresh', 'zh-tw': '放開即可重新整理' },
  '새로고침하고 있어요': { ja: '更新しています', en: 'Refreshing...', 'zh-tw': '正在重新整理' },
  '작업이 끝난 뒤 새로고침해 주세요': {
    ja: '処理が終わってから更新してください',
    en: 'Wait until the current task finishes',
    'zh-tw': '請等目前作業完成後再重新整理',
  },
  '음소거': { ja: 'ミュート', en: 'Mute', 'zh-tw': '靜音' },
  '음소거 해제': { ja: 'ミュート解除', en: 'Unmute', 'zh-tw': '取消靜音' },
  '형세': { ja: '形勢', en: 'Eval', 'zh-tw': '局勢' },
  '기대값': { ja: '期待値', en: 'Value', 'zh-tw': '期望值' },

  // ---- Language settings (in Account / Settings) ----
  '언어 설정': { ja: '言語設定', en: 'Language', 'zh-tw': '語言設定' },
  '언어 · 화면 설정': { ja: '言語・画面設定', en: 'Language & Display', 'zh-tw': '語言與畫面設定' },
  '화면 비율': { ja: '画面倍率', en: 'Display scale', 'zh-tw': '畫面縮放比例' },
  '모니터 해상도와 화면 크기에 맞게 앱 배율을 선택하거나 미세 조절할 수 있습니다. (60%~160%)': {
    ja: 'モニター解像度や画面サイズに合わせてアプリ倍率を選択・微調整できます（60%〜160%）。',
    en: 'Choose or fine-tune the app scale for your display resolution (60%–160%).',
    'zh-tw': '依螢幕解析度與大小選擇或微調應用程式縮放比例（60%–160%）。',
  },
  '비율 고정 (상단바 화면 크기 숨기기 · 단축키 잠금)': {
    ja: '倍率を固定（上部バーの倍率切替を隠す・ショートカットロック）',
    en: 'Lock scale (hide topbar zoom & lock shortcuts)',
    'zh-tw': '鎖定比例（隱藏頂部縮放列並鎖定快捷鍵）',
  },
  '켜면 상단바의 화면 크기 버튼을 숨기고 Ctrl+휠·단축키 확대를 잠급니다. 비율은 언제든 이 설정에서 변경할 수 있습니다.': {
    ja: 'オンにすると上部バーの倍率ボタンを非表示にし、Ctrl+ホイールやショートカットによる拡縮をロックします。倍率はいつでもこの設定から変更できます。',
    en: 'Hides topbar zoom controls and blocks Ctrl+Wheel / shortcut zooming. You can still change scale here anytime.',
    'zh-tw': '開啟後會隱藏頂部縮放按鈕並鎖定 Ctrl+滾輪與快捷鍵縮放，隨時可在此設定變更比例。',
  },
  '화면 비율을 고정하고 상단바 크기 조절을 숨겼습니다.': {
    ja: '画面倍率を固定し、上部バーの倍率切替を非表示にしました。',
    en: 'Display scale locked and topbar zoom controls hidden.',
    'zh-tw': '已鎖定畫面比例並隱藏頂部縮放控制。',
  },
  '상단바 화면 크기 조절을 다시 표시합니다.': {
    ja: '上部バーの倍率切替を再表示しました。',
    en: 'Topbar zoom controls restored.',
    'zh-tw': '已重新顯示頂部縮放控制。',
  },
  '표시 언어': { ja: '表示言語', en: 'Display language', 'zh-tw': '顯示語言' },
  '사이트와 복기 화면의 표시 언어를 선택합니다.': {
    ja: 'サイト全体と解析ビューアの表示言語を選択します。',
    en: 'Choose the display language for the site and review viewer.',
    'zh-tw': '選擇網站與復盤檢視器的顯示語言。',
  },
  '언어 고정 (상단바 언어 선택 숨기기)': {
    ja: '言語を固定（上部バーの言語切替を隠す）',
    en: 'Lock language (hide topbar switcher)',
    'zh-tw': '鎖定語言（隱藏頂部語言切換）',
  },
  '켜면 상단바의 언어 선택 버튼을 숨겨 화면을 더 깔끔하게 표시합니다. 언어는 언제든 이 설정에서 변경할 수 있습니다.': {
    ja: 'オンにすると上部バーの言語切替を非表示にしてすっきり表示します。言語はいつでもこの設定から変更できます。',
    en: 'Hides the language buttons in the top bar for a cleaner UI. You can change languages here anytime.',
    'zh-tw': '開啟後將隱藏頂部列的語言切換按鈕讓介面更簡潔，隨時可在此處更改語言。',
  },
  '언어를 고정하고 상단바 언어 선택을 숨겼습니다.': {
    ja: '言語を固定し、上部バーの言語切替を非表示にしました。',
    en: 'Language locked — topbar switcher hidden.',
    'zh-tw': '已鎖定語言並隱藏頂部語言切換。',
  },
  '상단바 언어 선택을 다시 표시합니다.': {
    ja: '上部バーの言語切替を再表示します。',
    en: 'Topbar language switcher restored.',
    'zh-tw': '已重新顯示頂部語言切換。',
  },

  // ---- Platforms ----
  '작혼': { ja: '雀魂', en: 'Mahjong Soul', 'zh-tw': '雀魂' },
  '천봉': { ja: '天鳳', en: 'Tenhou', 'zh-tw': '天鳳' },
  '마작일번가': { ja: '麻雀一番街', en: 'Riichi City', 'zh-tw': '麻雀一番街' },
  '홀로라이브 마작': {
    ja: 'ホロライブ麻雀 -ホロじゃん-',
    en: 'hololive Mahjong -HOLOJONG-',
    'zh-tw': 'hololive 麻將 -HOLOJONG-',
  },
  '홀로마작': {
    ja: 'ホロライブ麻雀 -ホロじゃん-',
    en: 'hololive Mahjong -HOLOJONG-',
    'zh-tw': 'hololive 麻將 -HOLOJONG-',
  },
  '로컬 파일': { ja: 'ローカルファイル', en: 'Local File', 'zh-tw': '本地檔案' },
  '개인정보처리방침': { ja: 'プライバシーポリシー', en: 'Privacy Policy', 'zh-tw': '隱私權政策' },
  '이용약관': { ja: '利用規約', en: 'Terms', 'zh-tw': '使用條款' },
  '지원': { ja: 'サポート', en: 'Support', 'zh-tw': '支援' },
  '피드백': { ja: 'フィードバック', en: 'Feedback', 'zh-tw': '意見回饋' },
  '피드백/건의': { ja: 'フィードバック', en: 'Feedback', 'zh-tw': '意見回饋' },
  '피드백 · 건의': { ja: 'フィードバック', en: 'Feedback', 'zh-tw': '意見回饋' },
  '답변 받을 연락처': { ja: '返信先連絡先', en: 'Contact for reply', 'zh-tw': '回覆聯絡方式' },
  '선택 입력': { ja: '任意', en: 'Optional', 'zh-tw': '選填' },
  '이메일 또는 디스코드 아이디': { ja: 'メールまたはDiscord ID', en: 'Email or Discord ID', 'zh-tw': '電子郵件或 Discord ID' },
  '파일명 복사': { ja: 'ファイル名をコピー', en: 'Copy filename', 'zh-tw': '複製檔名' },
  '파일명을 복사했어요.': { ja: 'ファイル名をコピーしました。', en: 'Filename copied.', 'zh-tw': '已複製檔名。' },
  '피드백 · 제보': { ja: 'フィードバック', en: 'Feedback', 'zh-tw': '意見回饋' },
  '피드백 · 버그 제보': { ja: 'フィードバック・不具合報告', en: 'Feedback & Bug Report', 'zh-tw': '意見回饋・問題回報' },
  '로그인 없이 바로 전송': { ja: 'ログイン不要で送信', en: 'No login required', 'zh-tw': '免登入直接送出' },
  '불편한 점이나 원하는 기능을 편하게 알려주세요. 보내주신 내용은 확인 후 바로 반영해 볼게요.': {
    ja: '不具合やご要望があれば気軽にお知らせください。確認のうえ改善に役立てます。',
    en: 'Let us know about any bugs or feature ideas. We read every submission and improve quickly.',
    'zh-tw': '歡迎隨時回報問題或建議新功能，我們會盡快確認並持續改進。',
  },
  '버그 제보': { ja: '不具合報告', en: 'Bug report', 'zh-tw': '問題回報' },
  'UI 오류': { ja: 'UI・表示の不具合', en: 'UI issue', 'zh-tw': '介面顯示問題' },
  '패보 오류': { ja: '牌譜エラー', en: 'Replay error', 'zh-tw': '牌譜錯誤' },
  '기능 건의': { ja: '機能要望', en: 'Feature idea', 'zh-tw': '功能建議' },
  '기타 의견': { ja: 'その他', en: 'Other', 'zh-tw': '其他意見' },
  '내용': { ja: '内容', en: 'Message', 'zh-tw': '內容' },
  '어떤 상황에서 문제가 생겼는지 또는 바라는 점을 자유롭게 적어주세요': {
    ja: '発生した状況やご要望を自由にご記入ください',
    en: 'Describe what happened or share your suggestion',
    'zh-tw': '請自由描述遇到的問題或希望新增的功能',
  },
  '답변 받을 연락처 (선택)': { ja: '返信先（任意）', en: 'Contact for reply (optional)', 'zh-tw': '回覆聯絡方式（選填）' },
  '답변 받을 연락처 · 선택': { ja: '返信先（任意）', en: 'Contact for reply (optional)', 'zh-tw': '回覆聯絡方式（選填）' },
  '이메일 또는 디스코드 아이디를 적으면 답변드려요': {
    ja: 'メールまたはDiscord IDをご記入いただくと返信できます',
    en: 'Email or Discord ID if you would like a reply',
    'zh-tw': '填寫 Email 或 Discord ID 以便我們回覆您',
  },
  '화면 크기와 사용 환경 정보 함께 보내기': {
    ja: '画面サイズと利用環境を一緒に送信する',
    en: 'Include screen size and app environment',
    'zh-tw': '一併傳送畫面尺寸與使用環境資訊',
  },
  'AI 대국 진단 로그': {
    ja: 'AI対局の診断ログ',
    en: 'AI Match Diagnostic Log',
    'zh-tw': 'AI 對局診斷紀錄',
  },
  'AI 대국에서 문제가 생겼다면 대국 진단 로그를 함께 보낼 수 있어요.': {
    ja: 'AI対局で問題が起きた場合は、対局の診断ログを一緒に送信できます。',
    en: 'If you ran into an issue during an AI match, you can attach the match diagnostic log.',
    'zh-tw': '若在 AI 對局中遇到問題，可以一併傳送對局診斷紀錄。',
  },
  'AI 대국에서 문제가 생기면 대국 진단 로그가 자동으로 기록돼요. 문제 직후 이 창을 열면 로그를 함께 보낼 수 있어요.': {
    ja: 'AI対局中の動作ログは自動で記録されます。問題が起きた直後にこの画面を開くと、診断ログを一緒に送信できます。',
    en: 'AI match diagnostic logs are recorded automatically. Open this window right after an issue to attach the log.',
    'zh-tw': 'AI 對局的診斷紀錄會自動保存。遇到問題後打開此視窗，即可一併附上紀錄。',
  },
  'AI 대국 진단 로그 함께 보내기': {
    ja: 'AI対局の診断ログを一緒に送信する',
    en: 'Include AI match diagnostic log',
    'zh-tw': '一併傳送 AI 對局診斷紀錄',
  },
  '로그 미리보기': { ja: 'ログを見る', en: 'Preview log', 'zh-tw': '預覽紀錄' },
  '로그 접기': { ja: 'ログを閉じる', en: 'Hide log', 'zh-tw': '收合紀錄' },
  '로그 복사': { ja: 'ログをコピー', en: 'Copy log', 'zh-tw': '複製紀錄' },
  '로그 파일 저장': { ja: 'ログを保存', en: 'Save log file', 'zh-tw': '儲存紀錄檔' },
  'AI 대국 진단 로그를 복사했어요.': {
    ja: 'AI対局の診断ログをコピーしました。',
    en: 'Copied the AI match diagnostic log.',
    'zh-tw': '已複製 AI 對局診斷紀錄。',
  },
  '로그를 복사하지 못했어요. 미리보기에서 직접 복사해 주세요.': {
    ja: 'ログをコピーできませんでした。プレビューから直接コピーしてください。',
    en: 'Could not copy automatically. Please copy from the log preview.',
    'zh-tw': '無法自動複製，請從預覽視窗手動複製。',
  },
  'AI 대국 진단 로그 파일을 저장했어요.': {
    ja: 'AI対局の診断ログファイルを保存しました。',
    en: 'Saved the AI match diagnostic log file.',
    'zh-tw': '已儲存 AI 對局診斷紀錄檔。',
  },
  '로그 파일을 저장하지 못했어요.': {
    ja: 'ログファイルを保存できませんでした。',
    en: 'Could not save the log file.',
    'zh-tw': '無法儲存紀錄檔。',
  },
  '의견 보내기': { ja: '送信する', en: 'Send feedback', 'zh-tw': '送出意見' },
  '소중한 의견 고마워요': { ja: 'ご意見ありがとうございます', en: 'Thanks for your feedback', 'zh-tw': '感謝您的寶貴意見' },
  '보내주신 내용을 잘 받았어요. 확인 후 더 편하게 쓸 수 있도록 개선할게요.': {
    ja: '内容を受け付けました。確認のうえ改善を進めてまいります。',
    en: 'We received your message and will review it soon.',
    'zh-tw': '已收到您的回饋，我們會盡快檢視並持續優化。',
  },
  '다른 방법으로도 보낼 수 있어요': { ja: '他の方法でも送信できます', en: 'Other ways to reach us', 'zh-tw': '也可以透過其他方式聯絡' },
  'GitHub 이슈 등록': { ja: 'GitHub Issue を作成', en: 'Open GitHub Issue', 'zh-tw': '建立 GitHub Issue' },
  '설문 폼으로 보내기': { ja: 'フォームから送信', en: 'Open Feedback Form', 'zh-tw': '填寫意見表單' },
  '이메일 복사 · rnchemie@gmail.com': {
    ja: 'メールをコピー · rnchemie@gmail.com',
    en: 'Copy email · rnchemie@gmail.com',
    'zh-tw': '複製 Email · rnchemie@gmail.com',
  },
  '이메일 보내기': { ja: 'メールを送る', en: 'Send Email', 'zh-tw': '寄送 Email' },
  '전체 공통': { ja: '全プラットフォーム共通', en: 'All Platforms', 'zh-tw': '全平台通用' },
  '전체 플랫폼': { ja: '全プラットフォーム', en: 'All Platforms', 'zh-tw': '全平台' },

  // ---- Review launcher ----
  '로컬 AI 패보 복기': { ja: 'ローカルAI牌譜解析', en: 'Local AI Paipu Review', 'zh-tw': '本地 AI 牌譜復盤' },
  '네이티브 앱 다운로드': { ja: 'ネイティブアプリ入手', en: 'Native app downloads', 'zh-tw': '下載原生應用程式' },
  'Windows 앱 다운로드': { ja: 'Windowsアプリ入手', en: 'Download Windows App', 'zh-tw': '下載 Windows 版' },
  'Android APK 다운로드': { ja: 'Android APK入手', en: 'Download Android APK', 'zh-tw': '下載 Android APK' },
  'Windows 네이티브 설치파일 다운로드 (AVX2/AVX-512 고속 복기 · 자동 업데이트)': {
    ja: 'Windowsネイティブ版インストーラー（AVX2/AVX-512高速解析・自動更新）',
    en: 'Download Windows native installer (AVX2/AVX-512 fast review · auto-update)',
    'zh-tw': '下載 Windows 原生安裝檔（AVX2/AVX-512 高速復盤・自動更新）',
  },
  'Android APK 다운로드 (ARM64 NEON 고속 복기 · 자동 업데이트)': {
    ja: 'Android APKダウンロード（ARM64 NEON高速解析・自動更新）',
    en: 'Download Android APK (ARM64 NEON fast review · auto-update)',
    'zh-tw': '下載 Android APK（ARM64 NEON 高速復盤・自動更新）',
  },
  '패보 불러오기': { ja: '牌譜を読み込む', en: 'Load Paipu', 'zh-tw': '載入牌譜' },
  '패보 URL · ID 변환': { ja: '牌譜URL・ID変換', en: 'Paipu URL / ID', 'zh-tw': '牌譜網址・ID 轉換' },
  '변환 API 설정': { ja: '変換API設定', en: 'Converter API', 'zh-tw': '轉換 API 設定' },
  '작혼·천봉·마작일번가·홀로라이브 마작 패보 URL/ID': {
    ja: '雀魂・天鳳・麻雀一番街・ホロじゃん 牌譜URL/ID',
    en: 'Majsoul/Tenhou/Riichi City/Holo-jong Log URL/ID',
    'zh-tw': '雀魂・天鳳・麻雀一番街・Holo-jong 牌譜網址/ID',
  },
  '작혼·천봉·마작일번가·홀로라이브 마작 URL/ID': {
    ja: '雀魂・天鳳・麻雀一番街・ホロじゃん 牌譜URL/ID',
    en: 'Majsoul/Tenhou/Riichi City/Holo-jong Log URL/ID',
    'zh-tw': '雀魂・天鳳・麻雀一番街・Holo-jong 牌譜網址/ID',
  },
  '작혼 · 천봉 · 마작일번가 · 홀로라이브 마작 URL / ID': {
    ja: '雀魂・天鳳・麻雀一番街・ホロじゃん 牌譜URL/ID',
    en: 'Majsoul/Tenhou/Riichi City/Holo-jong Log URL/ID',
    'zh-tw': '雀魂・天鳳・麻雀一番街・Holo-jong 牌譜網址/ID',
  },
  '작혼·천봉·일번가·홀로마작 URL / ID': {
    ja: '雀魂・天鳳・麻雀一番街・ホロじゃん 牌譜URL/ID',
    en: 'Majsoul/Tenhou/Riichi City/Holo-jong Log URL/ID',
    'zh-tw': '雀魂・天鳳・麻雀一番街・Holo-jong 牌譜網址/ID',
  },
  '작혼 · 천봉 · 마작일번가 · 홀로라이브 마작 패보 주소를 붙여넣거나 패보 파일을 올려 바로 분석을 시작해요.': {
    ja: '雀魂・天鳳・麻雀一番街・ホロライブ麻雀 -ホロじゃん- の牌譜URLを貼り付けるか、牌譜ファイルを読み込んで解析を始められます。',
    en: 'Paste a Mahjong Soul, Tenhou, Riichi City, or hololive Mahjong -HOLOJONG- replay URL, or upload a replay file to start.',
    'zh-tw': '貼上雀魂、天鳳、麻雀一番街或 hololive 麻將 -HOLOJONG- 牌譜網址，或直接上傳牌譜檔案即可開始分析。',
  },
  '불러오기': { ja: '読み込む', en: 'Load', 'zh-tw': '載入' },
  '붙여넣기': { ja: '貼り付け', en: 'Paste', 'zh-tw': '貼上' },
  '입력 지우기': { ja: '入力をクリア', en: 'Clear input', 'zh-tw': '清除輸入' },
  '클립보드에서 붙여넣어 바로 불러오기': {
    ja: 'クリップボードから貼り付けてすぐ読み込む',
    en: 'Paste from clipboard and load immediately',
    'zh-tw': '從剪貼簿貼上並立即載入',
  },
  '클립보드가 비어 있거나 접근 권한이 없습니다. 입력란을 길게 눌러 붙여넣어 주세요.': {
    ja: 'クリップボードが空かアクセス権限がありません。入力欄を長押しして貼り付けてください。',
    en: 'Clipboard is empty or permission was denied. Long-press the input box to paste.',
    'zh-tw': '剪貼簿為空或沒有存取權限。請長按輸入框手動貼上。',
  },
  '연결 확인': { ja: '接続確認', en: 'Test', 'zh-tw': '測試連線' },
  '파일 · JSONL 텍스트로 불러오기': {
    ja: 'ファイル・JSONLテキストから読み込む',
    en: 'Load from File or JSONL Text',
    'zh-tw': '從檔案或 JSONL 文字載入',
  },
  'JSONL 또는 JSON 패보 파일을 끌어다 놓거나 클릭하세요': {
    ja: 'JSONLまたはJSON牌譜ファイルをドロップ、またはクリック',
    en: 'Drop a JSONL or JSON paipu file here, or click to browse',
    'zh-tw': '拖放 JSONL 或 JSON 牌譜檔案至此，或點擊選擇',
  },
  'MJAI JSONL, 천봉 JSON 또는 tenhou.net/6/#json=... 붙여넣기': {
    ja: 'MJAI JSONL、天鳳 JSON または tenhou.net/6/#json=... を貼り付け',
    en: 'Paste MJAI JSONL, Tenhou JSON, or tenhou.net/6/#json=... URL',
    'zh-tw': '貼上 MJAI JSONL、天鳳 JSON 或 tenhou.net/6/#json=... 網址',
  },
  '텍스트 불러오기': { ja: 'テキスト読込', en: 'Load Text', 'zh-tw': '載入文字' },
  '모델 선택 및 복기': { ja: 'モデル選択と解析', en: 'Select Models & Review', 'zh-tw': '選擇模型與復盤' },
  '모델 관리 →': { ja: 'モデル管理 →', en: 'Manage Models →', 'zh-tw': '管理模型 →' },
  '공식 모델 바로 받기': { ja: '公式モデルをすぐ入手', en: 'Download Official Models', 'zh-tw': '直接下載官方模型' },
  '모델 바로 받기': { ja: 'モデルをすぐ入手', en: 'Download Model', 'zh-tw': '立即下載模型' },
  '오프라인 사진으로 국면 인식': {
    ja: 'オフライン写真から局面認識',
    en: 'Offline Photo Board Recognition',
    'zh-tw': '離線照片局面辨識',
  },
  '▴ 패널': { ja: '▴ パネル', en: '▴ Panel', 'zh-tw': '▴ 面板' },
  '편집 중 국면이 실시간 자동 저장됩니다.': {
    ja: '編集中の局面はリアルタイムで自動保存されます。',
    en: 'The board you are editing is auto-saved in real time.',
    'zh-tw': '編輯中的局面會即時自動儲存。',
  },
  '상가(좌)': { ja: '上家(左)', en: 'Kamicha (Left)', 'zh-tw': '上家(左)' },
  '대면(중)': { ja: '対面(中)', en: 'Toimen (Across)', 'zh-tw': '對家(中)' },
  '하가(우)': { ja: '下家(右)', en: 'Shimocha (Right)', 'zh-tw': '下家(右)' },
  '키보드 1~9 · 0 · m · s · p · z 순환 선택 · Space/Enter 입력': {
    ja: 'キーボード 1~9・0・m・s・p・z 循環選択 · Space/Enter 入力',
    en: 'Keys 1-9 · 0 · m · s · p · z cycle · Space/Enter input',
    'zh-tw': '鍵盤 1~9・0・m・s・p・z 循環選擇 · Space/Enter 輸入',
  },
  '레버를 꾹 눌러 드래그하거나 짧게 클릭해서 방향 선택': {
    ja: 'レバーを長押しドラッグ、またはクリックして方向を選択',
    en: 'Hold & drag the lever, or click to choose a direction',
    'zh-tw': '長按拖曳拉桿，或點擊選擇方向',
  },
  '레버를 꾹 눌러 드래그하거나 짧게 탭해서 방향 선택': {
    ja: 'レバーを長押しドラッグ、またはタップして方向を選択',
    en: 'Hold & drag the lever, or tap to choose a direction',
    'zh-tw': '長按拖曳拉桿，或輕點選擇方向',
  },
  '키패드에서 새 패를 고른 뒤 치 · 퐁 · 깡을 클릭해 교체': {
    ja: 'キーパッドで新しい牌を選び、チー・ポン・カンをクリックして入替',
    en: 'Pick a new tile on the keypad, then click Chi · Pon · Kan to replace',
    'zh-tw': '先在鍵盤選擇新牌，再點擊吃・碰・槓替換',
  },
  '키패드에서 새 패를 고른 뒤 치 · 퐁 · 깡을 탭해 교체': {
    ja: 'キーパッドで新しい牌を選び、チー・ポン・カンをタップして入替',
    en: 'Pick a new tile on the keypad, then tap Chi · Pon · Kan to replace',
    'zh-tw': '先在鍵盤選擇新牌，再輕點吃・碰・槓替換',
  },
  '사용 방법': { ja: '使い方', en: 'How to Use', 'zh-tw': '使用說明' },
  '1. 작혼·천봉 패보 URL을 입력하거나 MJAI JSONL, 천봉 JSON 파일을 불러옵니다.': {
    ja: '1. 雀魂・天鳳の牌譜URLを入力するか、MJAI JSONL / 天鳳JSONファイルを読み込みます。',
    en: '1. Paste a Mahjong Soul / Tenhou URL or load an MJAI JSONL / Tenhou JSON file.',
    'zh-tw': '1. 輸入雀魂・天鳳牌譜網址，或載入 MJAI JSONL、天鳳 JSON 檔案。',
  },
  '탭에서 Epsilon-Prism, Miai 또는 PxR 모델을 내려받거나 직접 등록합니다.': {
    ja: 'タブから Epsilon-Prism、Miai、または PxR モデルをダウンロードまたは登録します。',
    en: 'tab to download or import Epsilon-Prism, Miai, or PxR models.',
    'zh-tw': '分頁下載或手動匯入 Epsilon-Prism、Miai 或 PxR 模型。',
  },
  '3. 복기를 시작하면 퀴즈 모드와 국면 편집까지 브라우저 안에서 바로 동작합니다.': {
    ja: '3. 解析を開始すると、クイズモードや局面編集までブラウザ内で完結します。',
    en: '3. Start the review — Quiz mode and What-If board editing work right inside your browser.',
    'zh-tw': '3. 開始復盤後，測驗模式與局面編輯皆可直接在瀏覽器內使用。',
  },
  '호환 변환 서버 주소를 입력하면': {
    ja: '互換変換サーバーURLを入力すると',
    en: 'Enter a compatible converter server URL to use',
    'zh-tw': '輸入相容的轉換伺服器網址即可使用',
  },
  '· 천봉 JSON ·': { ja: '・天鳳JSON・', en: ' · Tenhou JSON · ', 'zh-tw': '・天鳳 JSON・' },
  'AI 대국 자리명 및 상단 프로필에 표시됩니다. 비워두면 등록된 첫 번째 닉네임(현재:': {
    ja: 'AI対局の席名や上部プロフィールに表示されます。空欄の場合は最初の登録ニックネーム（現在:',
    en: 'Shown as your seat name in AI Play and top profile. Leave blank to use your first registered nickname (current:',
    'zh-tw': '顯示於 AI 對局座位名與頂部檔案。留空將使用第一個已登錄暱稱（目前：',
  },
  ')이 사용됩니다.': { ja: '）が使用されます。', en: ').', 'zh-tw': '）。' },
  '또는': { ja: 'または', en: 'or', 'zh-tw': '或' },
  '폴더': { ja: 'フォルダ', en: 'folder', 'zh-tw': '資料夾' },
  '파일 ·': { ja: 'ファイル ·', en: 'file ·', 'zh-tw': '檔案 ·' },
  '파일': { ja: 'ファイル', en: 'file', 'zh-tw': '檔案' },
  '아래': { ja: '下の', en: 'Enable', 'zh-tw': '開啟下方' },
  '에서': { ja: 'で', en: '→', 'zh-tw': '中的' },
  '를 켜면 타가 텐파이 확률·방총률·추천 후보가 실시간으로 표시됩니다.': {
    ja: 'をオンにすると、他家聴牌確率・放銃率・推奨候補がリアルタイム表示されます。',
    en: 'to display live opponent tenpai prob, deal-in risk, and AI recommendations.',
    'zh-tw': '即可即時顯示他家聽牌機率、放銃率與推薦候選。',
  },
  'Prism EV (기대효용)': { ja: 'Prism EV（期待効用）', en: 'Prism EV (Expected Utility)', 'zh-tw': 'Prism EV（期望效用）' },
  '기대 순위점수 단위입니다. 4인은 1~4위 폭': {
    ja: '期待順位点の単位です。四麻は1〜4位幅',
    en: 'Expected rank-point unit. 4P spans 1st–4th by',
    'zh-tw': '期望順位點單位。四人麻將 1～4 位區間為',
  },
  '(10,000점=1pt), 3인은 1~3위 폭': {
    ja: '（10,000点=1pt）、三麻は1〜3位幅',
    en: '(10,000 pts = 1pt), 3P spans 1st–3rd by',
    'zh-tw': '（10,000點=1pt），三人麻將 1～3 位區間為',
  },
  '(10,500점=1pt)이며 A·B·C별 순위 가중치가 반영됩니다.': {
    ja: '（10,500点=1pt）で、A・B・C別の順位配分が反映されます。',
    en: '(10,500 pts = 1pt) with A/B/C rank weights.',
    'zh-tw': '（10,500點=1pt），並反映 A・B・C 各自的順位權重。',
  },
  '정규화된 순위 기대효용 단위입니다. 1위~꼴찌 전체 폭이 4인': {
    ja: '正規化された順位期待効用の単位です。1位〜ラス全幅は四麻',
    en: 'Normalized rank expected utility. Total 1st–last span is 4P',
    'zh-tw': '正規化順位期望效用單位。1位至末位總區間為四人',
  },
  ', 3인': { ja: '、三麻', en: ', 3P', 'zh-tw': '、三人' },
  '이라 수치가 작게 표기되며, 대략': {
    ja: 'のため数値が小さく表示され、おおよそ',
    en: ', so values look smaller — roughly',
    'zh-tw': '，因此數值較小，大致可依',
  },
  '감각으로 비교할 수 있습니다.': { ja: 'の感覚で比較できます。', en: 'for comparison.', 'zh-tw': '的比例進行比較。' },
  '기대점수(EV)가 아닌 최선 수와의 정책 로짓 격차(확률비 로그)입니다. 다른 모델과 손실 수치 직접 비교 대신 레이팅·일치율·악수율로 비교합니다.': {
    ja: '期待点(EV)ではなく最善手との方策ロジット差（確率比ログ）です。他モデルとの損失数値の直接比較はせず、レート・一致率・悪手率で比較します。',
    en: 'Policy logit gap (log probability ratio) vs. best move rather than EV. Compare with other models via Rating, Match Rate, and Blunder Rate.',
    'zh-tw': '非期望分數（EV），而是與最佳解的策略對數差距。與其他模型比較時請參考評分、一致率與惡手率。',
  },
  '퀴즈 ': { ja: 'クイズ', en: 'Quiz ', 'zh-tw': '測驗' },
  '정답 ': { ja: '正答 ', en: 'Acc ', 'zh-tw': '正確 ' },
  '연속 ': { ja: '連続 ', en: 'Streak ', 'zh-tw': '連勝 ' },
  ' · 최고 ': { ja: ' · 最高 ', en: ' · Best ', 'zh-tw': ' · 最高 ' },
  '등록된 로컬 모델이 없습니다': { ja: '登録済みローカルモデルがありません', en: 'No local models installed', 'zh-tw': '尚未安裝本地模型' },
  '등록된 로컬 모델이 없습니다.': { ja: '登録済みローカルモデルがありません。', en: 'No local models installed.', 'zh-tw': '尚未安裝本地模型。' },
  '위 영역에서 공식 모델을 내려받거나 직접 올려주세요.': {
    ja: '上から公式モデルをダウンロードするか、手動で追加してください。',
    en: 'Download an official model above or upload model files manually.',
    'zh-tw': '請從上方下載官方模型或手動上傳檔案。',
  },
  '이미 복기됨': { ja: '解析済み', en: 'Already Reviewed', 'zh-tw': '已復盤' },
  '기존 복기 바로 열기': { ja: '既存の解析を開く', en: 'Open Existing Review', 'zh-tw': '開啟既有復盤' },
  '패보 링크 복사': { ja: '牌譜リンクをコピー', en: 'Copy Paipu Link', 'zh-tw': '複製牌譜連結' },
  '패보 JSON 다운': { ja: '牌譜JSON保存', en: 'Download JSON', 'zh-tw': '下載牌譜 JSON' },
  '현재 패보를 JSON 파일로 저장': {
    ja: '現在の牌譜をJSONファイルとして保存',
    en: 'Save current paipu as a JSON file',
    'zh-tw': '將目前牌譜儲存為 JSON 檔',
  },
  '복기할 시점': { ja: '解析する視点', en: 'Perspective Seat', 'zh-tw': '復盤視角' },
  '기본 표시 시점': { ja: '初期表示視点', en: 'Default Focus Seat', 'zh-tw': '預設顯示視角' },
  '내 계정': { ja: '自分', en: 'Me', 'zh-tw': '自己' },
  '패보 시점': { ja: '牌譜視点', en: 'Log Seat', 'zh-tw': '牌譜視角' },
  '전체 좌석 복기': { ja: '全座席を解析', en: 'Review All Seats', 'zh-tw': '復盤全部座位' },
  '닉네임을 등록하면 자동 선택됩니다': {
    ja: 'ニックネームを登録すると自動選択されます',
    en: 'Register your nickname for automatic seat selection',
    'zh-tw': '登錄暱稱後將自動選取座位',
  },
  '계정 설정': { ja: 'アカウント設定', en: 'Account Settings', 'zh-tw': '帳號設定' },
  '부계·타 플랫폼 닉네임 추가': {
    ja: 'サブ垢・他プラットフォームのニックネームを追加',
    en: 'Add alt / other platform nickname',
    'zh-tw': '新增分身・其他平台暱稱',
  },
  'Miai 실행 백엔드': { ja: 'Miai 実行バックエンド', en: 'Miai Compute Backend', 'zh-tw': 'Miai 運算後端' },
  'WebGPU 우선': { ja: 'WebGPU 優先', en: 'WebGPU First', 'zh-tw': '優先 WebGPU' },
  '네이티브 우선': { ja: 'ネイティブ優先', en: 'Native First', 'zh-tw': '優先原生引擎' },
  '· 미지원': { ja: '・非対応', en: ' · Unsupported', 'zh-tw': '・不支援' },
  '로컬 AI 복기 진행 중…': { ja: 'ローカルAI解析中…', en: 'Running local AI review…', 'zh-tw': '本地 AI 復盤進行中…' },
  '초기화 중…': { ja: '初期化中…', en: 'Initializing…', 'zh-tw': '初始化中…' },
  '다른 탭(복기 기록 · 퀴즈 · AI 대국 등)을 이용하거나 앱을 잠시 내려두셔도 복기가 멈추지 않습니다.': {
    ja: '他のタブ（履歴・クイズ・AI対局など）を開いたり、アプリをバックグラウンドにしても解析は継続します。',
    en: 'You can browse other tabs or minimize the app — the review keeps running in the background.',
    'zh-tw': '切換至其他分頁或將應用程式縮至背景，復盤仍會持續進行。',
  },
  '다른 탭(복기 기록 · 퀴즈 · AI 대국 등)을 이용하셔도 복기가 멈추지 않습니다.': {
    ja: '他のタブ（履歴・クイズ・AI対局など）を利用していても解析は止まりません。',
    en: 'You can freely browse other tabs while the review runs in the background.',
    'zh-tw': '瀏覽其他分頁（紀錄・測驗・AI 對局等）時復盤仍會持續進行。',
  },
  '백그라운드에서도 복기가 계속 진행됩니다.': {
    ja: 'バックグラウンドでも解析は継続されます。',
    en: 'Review continues running in the background.',
    'zh-tw': '復盤會在背景持續執行。',
  },
  '웹은 앱에 비해 느립니다. 상단에서 앱을 다운로드하시면 더 빠르게 복기 가능합니다.': {
    ja: 'Web版はアプリに比べて低速です。上部からアプリをダウンロードすると、より高速に解析できます。',
    en: 'Web review is slower than the app. Download the app from the top for faster reviews.',
    'zh-tw': '網頁版復盤速度較應用程式慢，從上方下載應用程式即可更快完成復盤。',
  },
  '✓ 완료 시 기기 알림으로 알려드립니다 (알림 권한 허용 시)': {
    ja: '✓ 完了時に端末通知でお知らせします（通知許可時）',
    en: '✓ Device notification will alert you on completion (when permitted)',
    'zh-tw': '✓ 完成時將以裝置通知提醒您（需允許通知權限）',
  },
  '✓ 완료 알림 활성 · 복기가 끝나면 알림으로 알려드립니다.': {
    ja: '✓ 完了通知オン・解析が終わると通知でお知らせします。',
    en: '✓ Completion alerts enabled — you will be notified when done.',
    'zh-tw': '✓ 已啟用完成通知・復盤結束後將提醒您。',
  },
  '브라우저 알림이 차단되어 있습니다 · 사이트 설정에서 알림을 허용하면 완료 시 알려드립니다.': {
    ja: 'ブラウザ通知がブロックされています・サイト設定で許可すると完了時に通知します。',
    en: 'Browser notifications are blocked — allow notifications in site settings to get completion alerts.',
    'zh-tw': '瀏覽器通知已封鎖・請於網站設定中允許通知以接收完成提醒。',
  },
  '알림을 허용하면 다른 작업을 하다가도 복기 완료 알림을 받을 수 있습니다.': {
    ja: '通知を許可すると、別作業中でも解析完了のお知らせを受け取れます。',
    en: 'Enable notifications to be alerted when review finishes while working elsewhere.',
    'zh-tw': '允許通知後，進行其他工作時也能收到復盤完成提醒。',
  },
  '완료 알림 켜기': { ja: '完了通知をオン', en: 'Enable Alerts', 'zh-tw': '開啟完成通知' },
  '설명 접기': { ja: '説明を隠す', en: 'Hide Info', 'zh-tw': '收合說明' },
  '설명 보기': { ja: '説明を見る', en: 'Show Info', 'zh-tw': '顯示說明' },
  '복기 시작': { ja: '解析開始', en: 'Start Review', 'zh-tw': '開始復盤' },
  '완료': { ja: '完了', en: 'Done', 'zh-tw': '完成' },
  '전체': { ja: 'すべて', en: 'All', 'zh-tw': '全部' },
  '해제': { ja: '解除', en: 'Clear', 'zh-tw': '取消' },
  '선택됨': { ja: '選択中', en: 'Selected', 'zh-tw': '已選取' },
  '선택된 모델': { ja: '選択されたモデル', en: 'Selected models', 'zh-tw': '已選取的模型' },
  '진행 보기': { ja: '進行を見る', en: 'View Progress', 'zh-tw': '查看進度' },
  '저장 완료 · 지금 바로 결과를 확인할 수 있습니다': {
    ja: '保存完了・すぐに結果を確認できます',
    en: 'Saved · Ready to view results',
    'zh-tw': '已儲存・立即查看結果',
  },
  '복기 열기': { ja: '解析を開く', en: 'Open Review', 'zh-tw': '開啟復盤' },
  '누르면 작게 접기 / 펼치기': {
    ja: 'クリックで折りたたみ / 展開',
    en: 'Click to minimize / expand',
    'zh-tw': '點擊收合 / 展開',
  },
  'AI 복기': { ja: 'AI解析', en: 'AI Review', 'zh-tw': 'AI 復盤' },
  '백그라운드 분석 중…': { ja: 'バックグラウンド解析中…', en: 'Analyzing in background…', 'zh-tw': '背景分析中…' },
  'AI 복기 진행 중': { ja: 'AI解析中', en: 'AI Review Running', 'zh-tw': 'AI 復盤進行中' },
  'AI 복기 완료': { ja: 'AI解析完了', en: 'AI Review Complete', 'zh-tw': 'AI 復盤完成' },
  'paipu-review · AI 복기 완료': {
    ja: 'paipu-review · AI解析完了',
    en: 'paipu-review · AI Review Complete',
    'zh-tw': 'paipu-review · AI 復盤完成',
  },
  '4인 마작 · 4P': { ja: '四人麻雀 · 4P', en: '4-Player · 4P', 'zh-tw': '四人麻將 · 4P' },
  '3인 마작 · 3P': { ja: '三人麻雀 · 3P', en: '3-Player · 3P', 'zh-tw': '三人麻將 · 3P' },
  '4인마작': { ja: '四人麻雀', en: '4-Player', 'zh-tw': '四人麻將' },
  '3인마작': { ja: '三人麻雀', en: '3-Player', 'zh-tw': '三人麻將' },
  '4인 마작': { ja: '四人麻雀', en: '4-Player', 'zh-tw': '四人麻將' },
  '3인 마작': { ja: '三人麻雀', en: '3-Player', 'zh-tw': '三人麻將' },
  '4인': { ja: '4人', en: '4P', 'zh-tw': '4人' },
  '3인': { ja: '3人', en: '3P', 'zh-tw': '3人' },
  '동풍전': { ja: '東風戦', en: 'East', 'zh-tw': '東風戰' },
  '반장전': { ja: '半荘戦', en: 'Hanchan', 'zh-tw': '半莊戰' },
  '순수 자가학습': { ja: '純粋自己対戦', en: 'Pure Self-Play', 'zh-tw': '純自我對弈' },
  'RiichiLab + 자가학습': { ja: 'RiichiLab + 自己対戦', en: 'RiichiLab + Self-Play', 'zh-tw': 'RiichiLab + 自我對弈' },
  'RiichiLab 기보 + 자가학습': { ja: 'RiichiLab 棋譜 + 自己対戦', en: 'RiichiLab Logs + Self-Play', 'zh-tw': 'RiichiLab 牌譜 + 自我對弈' },
  'Miai B · 균형': { ja: 'Miai B · バランス', en: 'Miai B · Balanced', 'zh-tw': 'Miai B · 平衡' },
  'Miai A · 1등 지향': { ja: 'Miai A · トップ志向', en: 'Miai A · 1st-Place', 'zh-tw': 'Miai A · 一位志向' },
  'Miai A · 1위 지향': { ja: 'Miai A · トップ志向', en: 'Miai A · 1st-Place', 'zh-tw': 'Miai A · 一位志向' },
  'Miai C · 라스 회피': { ja: 'Miai C · ラス回避', en: 'Miai C · Avoid 4th', 'zh-tw': 'Miai C · 避四' },
  'Miai H · 대인': { ja: 'Miai H · 対人', en: 'Miai H · Human-Adapted', 'zh-tw': 'Miai H · 對人' },
  '순수 자가학습 · 밸런스 (작혼 왕좌탁 유사 배분)': {
    ja: '純粋自己対戦・バランス（雀魂王座の間相当の順位点）',
    en: 'Pure self-play · Balanced (Mahjong Soul Throne-like Uma)',
    'zh-tw': '純自我對弈・平衡（近似雀魂王座之間順位點）',
  },
  '순수 자가학습 · 1위 지향 (높은 1위 보상 배분)': {
    ja: '純粋自己対戦・トップ志向（高い1位報酬配分）',
    en: 'Pure self-play · 1st-place focused (top-heavy Uma)',
    'zh-tw': '純自我對弈・一位志向（高一位配分）',
  },
  '순수 자가학습 · 라스 회피 (천봉 봉황탁 7단 배분)': {
    ja: '純粋自己対戦・ラス回避（天鳳鳳凰卓七段配分）',
    en: 'Pure self-play · Avoid 4th (Tenhou Houou 7-dan Uma)',
    'zh-tw': '純自我對弈・避四（天鳳鳳凰桌七段配分）',
  },
  '자가학습 + 인간 기보 추가 학습 · 대인전 특화 (실험)': {
    ja: '自己対戦＋人間棋譜の追加学習・対人戦特化（実験版）',
    en: 'Self-play + human logs fine-tuned · anti-human play (experimental)',
    'zh-tw': '自我對弈＋人類牌譜微調・對人戰特化（實驗版）',
  },
  '순수 자가학습 · 3마 밸런스': {
    ja: '純粋自己対戦・三麻バランス',
    en: 'Pure self-play · 3P Balanced',
    'zh-tw': '純自我對弈・三麻平衡',
  },
  '순수 자가학습 · 3마 1위 지향': {
    ja: '純粋自己対戦・三麻トップ志向',
    en: 'Pure self-play · 3P 1st-Place',
    'zh-tw': '純自我對弈・三麻一位志向',
  },
  '순수 자가학습 · 3마 라스 회피': {
    ja: '純粋自己対戦・三麻ラス回避',
    en: 'Pure self-play · 3P Avoid 3rd',
    'zh-tw': '純自我對弈・三麻避三',
  },
  '순수 자가학습 · 3마 경량 고성능 AI': {
    ja: '純粋自己対戦・三麻軽量高性能AI',
    en: 'Pure self-play · Lightweight high-performance 3P AI',
    'zh-tw': '純自我對弈・三麻輕量高性能 AI',
  },
  '순수 자가학습 · 가볍고 빠른 AI': {
    ja: '純粋自己対戦・軽量高速AI',
    en: 'Pure self-play · Fast lightweight AI',
    'zh-tw': '純自我對弈・輕量高速 AI',
  },
  '순수 자가학습 · 가볍고 빠른 4인마작 기대점수(EV) 복기 AI': {
    ja: '純粋自己対戦・軽量高速な四麻EV解析AI',
    en: 'Pure self-play · Fast lightweight 4P expected-value (EV) AI',
    'zh-tw': '純自我對弈・輕量高速四人麻將 EV 復盤 AI',
  },
  '순수 자가학습 · 3인마작 경량 고성능 기대점수(EV) 복기 AI': {
    ja: '純粋自己対戦・三麻軽量高性能EV解析AI',
    en: 'Pure self-play · Lightweight high-performance 3P expected-value (EV) AI',
    'zh-tw': '純自我對弈・三人麻將輕量高性能 EV 復盤 AI',
  },
  '순수 자가학습 최상위 AI(천봉 10단급) · A(1위 지향) · B(밸런스·왕좌탁) · C(라스 회피·봉황탁)': {
    ja: '純粋自己対戦の最上位AI（天鳳十段級）・A(トップ志向)・B(バランス/王座)・C(ラス回避/鳳凰)',
    en: 'Top-tier pure self-play AI (Tenhou 10-dan level) · A (1st) · B (Balanced/Throne) · C (Avoid 4th/Houou)',
    'zh-tw': '純自我對弈頂級 AI（天鳳十段級）・A(一位志向)・B(平衡/王座)・C(避四/鳳凰)',
  },
  '자가학습 + 인간 기보 추가 학습 · 대인전 최적 대응 실험 모델': {
    ja: '自己対戦＋人間棋譜追加学習・対人戦向けの実験モデル',
    en: 'Self-play + human log fine-tuning · Experimental human-adapted model',
    'zh-tw': '自我對弈＋人類牌譜追加訓練・對人戰特化實驗模型',
  },
  '순수 자가학습 3인마작 스타일별 AI · A(1위 지향) · B(밸런스) · C(라스 회피)': {
    ja: '純粋自己対戦の三麻スタイル別AI・A(トップ志向)・B(バランス)・C(ラス回避)',
    en: 'Pure self-play 3P style AI · A (1st-place) · B (Balanced) · C (Avoid 3rd)',
    'zh-tw': '純自我對弈三人麻將風格 AI・A(一位志向)・B(平衡)・C(避三)',
  },
  'RiichiLab 기보 기반 학습 + 자가학습 4마 AI': {
    ja: 'RiichiLab棋譜学習＋自己対戦の四麻AI',
    en: 'RiichiLab human-log + self-play 4P AI',
    'zh-tw': 'RiichiLab 牌譜訓練＋自我對弈四人麻將 AI',
  },

  // ---- Model Manager ----
  '설치됨': { ja: '導入済み', en: 'Installed', 'zh-tw': '已安裝' },
  '받는 중…': { ja: '取得中…', en: 'Downloading…', 'zh-tw': '下載中…' },
  '재설치': { ja: '再導入', en: 'Reinstall', 'zh-tw': '重新安裝' },
  '받기': { ja: '入手', en: 'Download', 'zh-tw': '下載' },
  '삭제': { ja: '削除', en: 'Delete', 'zh-tw': '刪除' },
  'GitHub에서 직접 받기': { ja: 'GitHubから直接ダウンロード', en: 'Download directly from GitHub', 'zh-tw': '從 GitHub 直接下載' },
  'Android 앱 네이티브(ARM64 NEON) 자동 가속 적용': {
    ja: 'Androidアプリ ネイティブ（ARM64 NEON）自動高速化が有効',
    en: 'Android native (ARM64 NEON) acceleration active',
    'zh-tw': '已啟用 Android 原生（ARM64 NEON）自動加速',
  },
  '기존 공식 Miai 모델을 그대로 사용하며 별도 재설치 없이 빠르게 복기합니다. 결과 수치는 기존 모델과 완전히 동일합니다.': {
    ja: '既存の公式Miaiモデルをそのまま使い、再インストール不要で高速解析します。計算結果は従来モデルと完全に同一です。',
    en: 'Uses the official Miai model directly with no reinstall needed. Numerical outputs are identical.',
    'zh-tw': '直接使用現有官方 Miai 模型無須重裝即可高速復盤，計算數值與原模型完全一致。',
  },
  'Miai · Epsilon-Prism · PxR 공식 모델을 그대로 사용하며 멀티코어 네이티브 엔진으로 초고속 복기합니다. 결과 수치는 기존 모델과 완전히 동일합니다.': {
    ja: 'Miai・Epsilon-Prism・PxR公式モデルをそのままマルチコアネイティブエンジンで超高速解析します。数値は従来と完全に同一です。',
    en: 'Runs official Miai, Epsilon-Prism, and PxR models natively across CPU cores. Outputs are identical.',
    'zh-tw': '直接使用官方 Miai・Epsilon-Prism・PxR 模型並以多核原生引擎超高速復盤，數值結果完全一致。',
  },
  '직접 파일 올리기 (ZIP · safetensors · pt)': {
    ja: '手動でファイルをアップロード (ZIP · safetensors · pt)',
    en: 'Upload Model Files Manually (ZIP · safetensors · pt)',
    'zh-tw': '手動上傳模型檔案 (ZIP · safetensors · pt)',
  },
  '모델 저장 중…': { ja: 'モデル保存中…', en: 'Saving model…', 'zh-tw': '儲存模型中…' },
  '모델 파일을 끌어다 놓거나 아래 버튼으로 선택하세요': {
    ja: 'モデルファイルをドロップするか下のボタンから選択してください',
    en: 'Drop model files here or choose using the buttons below',
    'zh-tw': '拖放模型檔案至此或點擊下方按鈕選擇',
  },
  'Prism ZIP 등록': { ja: 'Prism ZIP登録', en: 'Add Prism ZIP', 'zh-tw': '匯入 Prism ZIP' },
  'Prism 폴더 등록': { ja: 'Prismフォルダ登録', en: 'Add Prism Folder', 'zh-tw': '匯入 Prism 資料夾' },
  'Miai 등록': { ja: 'Miai 登録', en: 'Add Miai', 'zh-tw': '匯入 Miai' },
  'PxR (.pt) 등록': { ja: 'PxR (.pt) 登録', en: 'Add PxR (.pt)', 'zh-tw': '匯入 PxR (.pt)' },
  '올린 모델과 내려받은 모델은 기기 내 브라우저 저장소에만 보관되며 외부 서버로 전송되지 않습니다.': {
    ja: 'アップロード・ダウンロードしたモデルは端末内のブラウザ領域にのみ保存され、外部サーバーには送信されません。',
    en: 'Uploaded and downloaded models are stored locally on your device only and are never uploaded.',
    'zh-tw': '上傳與下載的模型僅儲存在本機瀏覽器空間中，絕不會傳送至外部伺服器。',
  },
  '복기 화면으로 →': { ja: '解析画面へ →', en: 'Go to Review →', 'zh-tw': '前往復盤 →' },
  '로컬 모델 삭제': { ja: 'ローカルモデル削除', en: 'Delete Local Model', 'zh-tw': '刪除本地模型' },
  '로컬 모델을 저장소에서 삭제했습니다.': {
    ja: 'ローカルモデルをストレージから削除しました。',
    en: 'Local model removed from storage.',
    'zh-tw': '已從儲存空間移除本地模型。',
  },
  '서버 연결 중…': { ja: 'サーバー接続中…', en: 'Connecting…', 'zh-tw': '連線伺服器中…' },
  '로컬 저장소에 설치 중…': { ja: 'ローカルストレージに導入中…', en: 'Installing to local storage…', 'zh-tw': '安裝至本地儲存空間中…' },
  '다운로드 중': { ja: 'ダウンロード中', en: 'Downloading', 'zh-tw': '下載中' },
  '설치 중…': { ja: '導入中…', en: 'Installing…', 'zh-tw': '安裝中…' },
  '모든 공식 모델이 이미 설치되어 있습니다.': {
    ja: 'すべての公式モデルがすでに導入済みです。',
    en: 'All official models are already installed.',
    'zh-tw': '所有官方模型皆已安裝完成。',
  },
  '모델 다운로드에 실패했습니다.': {
    ja: 'モデルのダウンロードに失敗しました。',
    en: 'Failed to download models.',
    'zh-tw': '模型下載失敗。',
  },

  // ---- Account & Settings ----
  '계정 · 클라우드 동기화': { ja: 'アカウント・クラウド同期', en: 'Account & Cloud Sync', 'zh-tw': '帳號・雲端同步' },
  '로컬 모드': { ja: 'ローカルモード', en: 'Local Mode', 'zh-tw': '本地模式' },
  '복기 기록 · 북마크 · 플랫폼별 닉네임 · 메인 모델 설정': {
    ja: '解析履歴・ブックマーク・プラットフォーム別ニックネーム・メインモデル設定',
    en: 'Reviews · Bookmarks · Platform nicknames · Primary model settings',
    'zh-tw': '復盤紀錄・書籤・各平台暱稱・主模型設定',
  },
  'Discord로 계속하기': { ja: 'Discordで続ける', en: 'Continue with Discord', 'zh-tw': '使用 Discord 繼續' },
  'GitHub로 계속하기': { ja: 'GitHubで続ける', en: 'Continue with GitHub', 'zh-tw': '使用 GitHub 繼續' },
  '저장': { ja: '保存', en: 'Save', 'zh-tw': '儲存' },
  '취소': { ja: 'キャンセル', en: 'Cancel', 'zh-tw': '取消' },
  '닫기': { ja: '閉じる', en: 'Close', 'zh-tw': '關閉' },
  '추가': { ja: '追加', en: 'Add', 'zh-tw': '新增' },
  '초기화': { ja: 'リセット', en: 'Reset', 'zh-tw': '重設' },
  '닉네임 변경': { ja: 'ニックネーム変更', en: 'Edit Name', 'zh-tw': '修改暱稱' },
  '표시할 닉네임 입력': { ja: '表示するニックネームを入力', en: 'Enter display name', 'zh-tw': '輸入顯示暱稱' },
  '등록 닉네임': { ja: '登録ニックネーム', en: 'Nicknames', 'zh-tw': '已登錄暱稱' },
  '최근 동기화': { ja: '最終同期', en: 'Last Sync', 'zh-tw': '上次同步' },
  '동기화 기록 없음': { ja: '同期履歴なし', en: 'Never synced', 'zh-tw': '尚無同步紀錄' },
  '동기화 중…': { ja: '同期中…', en: 'Syncing…', 'zh-tw': '同步中…' },
  '지금 동기화': { ja: '今すぐ同期', en: 'Sync Now', 'zh-tw': '立即同步' },
  '동기화': { ja: '同期', en: 'Sync', 'zh-tw': '同步' },
  '연결된 로그인 방식': {
    ja: '連携済みログイン方法',
    en: 'Linked sign-in methods',
    'zh-tw': '已連結登入方式',
  },
  '연결됨': { ja: '連携済み', en: 'Linked', 'zh-tw': '已連結' },
  '미연결': { ja: '未連携', en: 'Not linked', 'zh-tw': '未連結' },
  '연결하기': { ja: '連携する', en: 'Link', 'zh-tw': '連結' },
  '로그아웃': { ja: 'ログアウト', en: 'Sign Out', 'zh-tw': '登出' },
  '모든 기기 로그아웃': { ja: '全端末からログアウト', en: 'Sign Out All Devices', 'zh-tw': '登出所有裝置' },
  '이 계정에 로그인된 모든 PC·모바일·앱 세션을 즉시 종료합니다': {
    ja: 'このアカウントでログイン中の全PC・モバイル・アプリセッションを即時終了します',
    en: 'Immediately signs out all PC, mobile, and app sessions for this account',
    'zh-tw': '立即登出此帳號在所有電腦・手機・應用程式上的連線',
  },
  '동기화 서버 주소가 설정되지 않아 로컬 모드로만 동작 중입니다.': {
    ja: '同期サーバーURLが未設定のためローカルモードで動作しています。',
    en: 'Sync server URL is not configured — running in local-only mode.',
    'zh-tw': '尚未設定同步伺服器網址，目前僅以本地模式運作。',
  },
  '서버에 Discord / GitHub OAuth 키를 등록하면 즉시 로그인할 수 있습니다.': {
    ja: 'サーバーにDiscord / GitHub OAuthキーを登録するとすぐログインできます。',
    en: 'Configure Discord / GitHub OAuth keys on the server to enable sign-in.',
    'zh-tw': '於伺服器設定 Discord / GitHub OAuth 金鑰即可登入。',
  },
  '메인 복기 모델 · 표시 우선순위': {
    ja: 'メイン解析モデル・表示優先順位',
    en: 'Primary Review Models & Order',
    'zh-tw': '主復盤模型・顯示優先順序',
  },
  '4인 · 3인 기본 모델 및 복기 기록 정렬 순서': {
    ja: '四麻・三麻のデフォルトモデルと解析履歴の表示順',
    en: 'Default 4P / 3P models and history display order',
    'zh-tw': '四人・三人預設模型與復盤紀錄排序',
  },
  '4인마작 메인 모델': { ja: '四麻メインモデル', en: '4P Primary Model', 'zh-tw': '四人麻將主模型' },
  '3인마작 메인 모델': { ja: '三麻メインモデル', en: '3P Primary Model', 'zh-tw': '三人麻將主模型' },
  '자동 (플랫폼·티어 기반 기본값)': {
    ja: '自動（プラットフォーム・段位基準）',
    en: 'Auto (platform & tier default)',
    'zh-tw': '自動（依平台・段位預設）',
  },
  '자동 (기본값)': { ja: '自動（デフォルト）', en: 'Auto (default)', 'zh-tw': '自動（預設）' },
  '로컬 모델 추가 다운로드': { ja: 'ローカルモデルを追加取得', en: 'Download More Models', 'zh-tw': '下載更多本地模型' },
  '위로': { ja: '上へ', en: 'Move up', 'zh-tw': '上移' },
  '아래로': { ja: '下へ', en: 'Move down', 'zh-tw': '下移' },
  '프로필 · 플랫폼별 내 닉네임 설정': {
    ja: 'プロフィール・プラットフォーム別ニックネーム設定',
    en: 'Profile & Platform Nicknames',
    'zh-tw': '個人檔案・各平台暱稱設定',
  },
  '표시 계정명': { ja: '表示アカウント名', en: 'Display Name', 'zh-tw': '顯示名稱' },
  '자동 사용': { ja: '自動使用', en: 'Use Auto', 'zh-tw': '使用自動' },
  '내 닉네임 대국만 통계에 포함': {
    ja: '自分のニックネームの対局のみ統計に含める',
    en: 'Include only my nickname seats in stats',
    'zh-tw': '僅統計自己暱稱的對局',
  },
  '기본 활성화 · 내 데이터 · 악수 모음 통계에 내 닉네임 좌석만 집계하며, 복기 기록 목록에는 전체 대국이 표시됩니다.': {
    ja: 'デフォルト有効・AI分析と悪手集で自分のニックネーム席のみ集計し、履歴一覧には全対局を表示します。',
    en: 'Enabled by default · Aggregates only your nickname seats in AI Stats and Blunders while keeping all games visible in History.',
    'zh-tw': '預設啟用・於 AI 分析與惡手集中僅統計您的暱稱座位，復盤紀錄列表仍顯示全部對局。',
  },
  '패보 복기 화면 · 지표 표시 설정': {
    ja: '牌譜解析ビューア・指標表示設定',
    en: 'Review Viewer · Indicator Settings',
    'zh-tw': '復盤檢視器・指標顯示設定',
  },
  '복기 화면에서 보일 보조 지표를 개별적으로 켜거나 끌 수 있습니다. (복기 화면 우측 상단 「표시」 버튼에서도 즉시 전환 가능)': {
    ja: '解析画面に表示する補助指標を個別にオン/オフできます（解析画面右上の「表示」ボタンからも即座に切替可能）。',
    en: 'Toggle individual HUD indicators in the review viewer (also accessible from the top-right Display button).',
    'zh-tw': '可個別開關復盤畫面中的輔助指標（亦可於復盤畫面右上角「顯示」按鈕即時切換）。',
  },
  '싹 다 켜기': { ja: 'すべてオン', en: 'Enable All', 'zh-tw': '全部開啟' },
  '싹 다 끄기 (추천율만)': { ja: 'すべてオフ（推奨率のみ）', en: 'Disable All (Policy Only)', 'zh-tw': '全部關閉（僅推薦率）' },
  '복기 화면 기본 UI': { ja: '解析画面の基本UI', en: 'Default Viewer Layout', 'zh-tw': '復盤畫面預設介面' },
  '모바일 기본은 단순 UI, PC 기본은 상세 UI입니다. 복기 중 전환 버튼은 현재 복기에만 적용되며 기본값은 여기서 바꿀 수 있습니다.': {
    ja: 'モバイル既定はシンプルUI、PC既定は詳細UIです。解析中の切替はその回のみ有効で、基本設定はここで変更できます。',
    en: 'Defaults to Simple on mobile and Detailed on PC. In-viewer toggle is temporary; change the default here.',
    'zh-tw': '手機預設為簡潔介面，電腦預設為詳細介面。復盤中切換僅套用當次，預設值可於此修改。',
  },
  '단순 UI': { ja: 'シンプルUI', en: 'Simple', 'zh-tw': '簡潔介面' },
  '컴팩트': { ja: 'コンパクト', en: 'Compact', 'zh-tw': '精簡' },
  '상세 UI': { ja: '詳細UI', en: 'Detailed', 'zh-tw': '詳細介面' },
  '판정 · 악수 배지 · 추천율 차 표시': {
    ja: '判定・悪手バッジ・推奨率差を表示',
    en: 'Show verdict, blunder badges & policy diff',
    'zh-tw': '顯示判定・惡手徽章・推薦率差',
  },
  'AI와 불일치, ?악수, 2/4 악수, 추천율 차·순위 배지를 표시합니다.': {
    ja: 'AIとの不一致、?悪手、順位バッジ、推奨率差を表示します。',
    en: 'Displays AI mismatch, blunder badges, rank badges, and policy differences.',
    'zh-tw': '顯示與 AI 不一致、?惡手、順位徽章與推薦率差。',
  },
  '방총률 표시': { ja: '放銃率を表示', en: 'Show deal-in rate', 'zh-tw': '顯示放銃率' },
  '손패 하단 방총률 게이지 및 후보표 방총률 수치를 표시합니다.': {
    ja: '手牌下の放銃率ゲージと候補表の放銃率を表示します。',
    en: 'Displays deal-in risk gauges under hand tiles and in the candidate table.',
    'zh-tw': '顯示手牌下方的放銃率條與候選表放銃率數值。',
  },
  '기대타점 (방총 시 예상 실점) 표시': {
    ja: '期待打点（放銃時予想失点）を表示',
    en: 'Show expected deal-in loss points',
    'zh-tw': '顯示預期失點（放銃時預期打點）',
  },
  '손패 호버 예상 실점 툴팁 및 후보표 예상 타점을 표시합니다.': {
    ja: '手牌ホバー時の予想失点ツールチップと候補表の予想打点を表示します。',
    en: 'Shows expected point loss on tile hover and in the candidate table.',
    'zh-tw': '顯示手牌懸停預期失點提示與候選表預期打點。',
  },
  '텐파이율 표시': { ja: '聴牌率を表示', en: 'Show tenpai probability', 'zh-tw': '顯示聽牌率' },
  '보드 타가 이름표 옆 텐파이 확률 배지와 사이드바 텐파이 확률 줄을 표시합니다.': {
    ja: '盤面の他家名横の聴牌確率バッジとサイドバーの聴牌率行を表示します。',
    en: 'Displays opponent tenpai badges on the table and tenpai rows in the sidebar.',
    'zh-tw': '顯示牌桌他家名稱旁的聽牌機率徽章與側欄聽牌率列。',
  },
  '기댓값 (E[V] · 손실) 표시': { ja: '期待値 (E[V]・損失) を表示', en: 'Show expected value (E[V] & loss)', 'zh-tw': '顯示期望值 (E[V]・損失)' },
  '국면 기댓값(E[V])과 후보별 EV·pt 손실 수치를 표시합니다.': {
    ja: '局面期待値(E[V])と候補別のEV・pt損失を表示します。',
    en: 'Displays position expected value (E[V]) and per-candidate EV / pt loss.',
    'zh-tw': '顯示局面期望值 (E[V]) 與各候選 EV・pt 損失數值。',
  },
  'Miai 수비 패널 기본 표시': { ja: 'Miai 守備パネルを常時表示', en: 'Show Miai defense panel by default', 'zh-tw': '預設顯示 Miai 防守面板' },
  '복기 화면 좌측에 방총 타점 분포 패널을 상시 표시합니다. (앱 기본 OFF)': {
    ja: '解析画面左側に放銃打点分布パネルを常時表示します（既定OFF）。',
    en: 'Keeps the deal-in point distribution panel open on the left (default OFF).',
    'zh-tw': '於復盤畫面左側常駐顯示放銃打點分布面板（預設關閉）。',
  },
  'Miai 공격 패널 기본 표시': { ja: 'Miai 攻撃パネルを常時表示', en: 'Show Miai offense panel by default', 'zh-tw': '預設顯示 Miai 進攻面板' },
  '복기 화면 우측에 화료 타점 분포 패널을 상시 표시합니다. (앱 기본 OFF)': {
    ja: '解析画面右側に和了打点分布パネルを常時表示します（既定OFF）。',
    en: 'Keeps the win point distribution panel open on the right (default OFF).',
    'zh-tw': '於復盤畫面右側常駐顯示和牌打點分布面板（預設關閉）。',
  },
  '수비·공격 버튼 클릭 시 반투명 팝업으로 열기': {
    ja: '守備・攻撃ボタンを半透明ポップアップで開く',
    en: 'Open defense/offense panels as translucent overlay',
    'zh-tw': '點擊防守・進攻按鈕時以半透明彈窗開啟',
  },
  '켜면 보드 위 반투명 팝업으로 띄우고, 끄면 좌우 고정 패널을 바로 켜고 끕니다.': {
    ja: 'オンで盤面上に半透明ポップアップ表示、オフで左右の固定パネルを切り替えます。',
    en: 'When ON, opens as an overlay over the board; when OFF, toggles fixed side panels.',
    'zh-tw': '開啟時於牌桌上方以半透明彈窗顯示，關閉時直接切換左右固定面板。',
  },
  '플랫폼마다 본계정·부계정을 여러 개 등록해 두면 패보를 불러올 때 내 시점이 자동 선택되고, 통계·악수 모음·퀴즈에서 내 대국만 정확히 집계됩니다.': {
    ja: 'プラットフォームごとにメイン・サブ垢を登録しておくと、牌譜読込時に自分の視点が自動選択され、統計・悪手集・クイズで自分の対局のみ正確に集計されます。',
    en: 'Register main and alt accounts per platform to auto-select your seat when loading logs and accurately filter Stats, Blunders, and Quiz.',
    'zh-tw': '為各平台登錄主帳號與分身後，載入牌譜時將自動選擇您的視角，並在統計、惡手集與測驗中精準彙整您的對局。',
  },
  '닉네임 플랫폼 선택': { ja: 'プラットフォーム選択', en: 'Select platform', 'zh-tw': '選擇暱稱平台' },
  '등록된 닉네임 없음': { ja: '登録済みニックネームなし', en: 'No nicknames registered', 'zh-tw': '尚未登錄暱稱' },
  '복기 기록에서 감지된 닉네임 (클릭하여 해당 플랫폼에 바로 등록)': {
    ja: '解析履歴から検出されたニックネーム（クリックでそのプラットフォームに登録）',
    en: 'Nicknames detected in your reviews (click to register for that platform)',
    'zh-tw': '從復盤紀錄偵測到的暱稱（點擊即可登錄至對應平台）',
  },
  '여기에 추가': { ja: 'ここに追加', en: 'Add here', 'zh-tw': '新增至此' },
  '앱 업데이트': { ja: 'アプリ更新', en: 'App Updates', 'zh-tw': '應用程式更新' },
  '앱 설정 · 업데이트': { ja: 'アプリ設定・更新', en: 'App Settings & Updates', 'zh-tw': '應用程式設定・更新' },
  '플로팅 빠른 복기 버블': {
    ja: 'フローティング高速検討バブル',
    en: 'Floating Quick-Review Bubble',
    'zh-tw': '懸浮快速復盤氣泡',
  },
  '빠른 복기 버블': {
    ja: '高速検討バブル',
    en: 'Quick Bubble',
    'zh-tw': '快速復盤氣泡',
  },
  '빠른 복기 버블 설명': {
    ja: '高速検討バブルの説明',
    en: 'About Quick-Review Bubble',
    'zh-tw': '快速復盤氣泡說明',
  },
  '다른 앱 위에 버블 띄우기': {
    ja: '他のアプリの上にバブルを表示',
    en: 'Show bubble over other apps',
    'zh-tw': '在其他應用程式上層顯示氣泡',
  },
  '패보 링크를 복사해 바로 복기할 수 있는 작은 버블을 화면에 띄워요.': {
    ja: '牌譜リンクをコピーしてすぐ検討できる小さなバブルを画面に表示します。',
    en: 'Shows a small bubble on screen so you can copy a paipu link and review right away.',
    'zh-tw': '在畫面上顯示小氣泡，複製牌譜連結後即可立即復盤。',
  },
  '패보 링크를 복사해 바로 복기할 수 있는 작은 버블을 화면에 띄워요. 켜려면 다른 앱 위에 표시 권한이 필요해요.': {
    ja: '牌譜リンクをコピーしてすぐ検討できる小さなバブルを画面に表示します。オンにするには他のアプリの上に重ねて表示する権限が必要です。',
    en: 'Shows a small bubble on screen so you can copy a paipu link and review right away. Display over other apps permission is needed to turn it on.',
    'zh-tw': '在畫面上顯示小氣泡，複製牌譜連結後即可立即復盤。開啟時需要顯示在其他應用程式上層的權限。',
  },
  '다른 앱을 쓰다가 패보 링크를 복사한 뒤 화면에 떠 있는 버블을 누르면 바로 복기가 시작돼요. 여러 판을 이어서 보고 싶을 때도 링크를 복사할 때마다 눌러두면 차례대로 알아서 복기해 줍니다.': {
    ja: '他のアプリを使いながら牌譜リンクをコピーして画面のバブルをタップすると、すぐ検討が始まります。何局か続けて見たいときもリンクをコピーするたびに押しておけば、順番に自動で検討してくれます。',
    en: 'Copy a paipu link in another app and tap the floating bubble to start reviewing right away. If you have several games to check, just copy each link and tap the bubble to review them one after another automatically.',
    'zh-tw': '在其他應用程式複製牌譜連結後，輕點畫面上的氣泡就會立刻開始復盤。想連看多場牌譜時，只要每複製一個連結就點一下，系統就會依序自動幫你復盤。',
  },
  '켜짐': { ja: 'オン', en: 'ON', 'zh-tw': '開啟' },
  '꺼짐': { ja: 'オフ', en: 'OFF', 'zh-tw': '關閉' },
  '꺼짐 · 권한 필요': { ja: 'オフ・権限が必要', en: 'OFF · Permission needed', 'zh-tw': '關閉・需要權限' },
  '빠른 복기 버블도 사용할 수 있어요': {
    ja: '高速検討バブルも使えます',
    en: 'Quick-Review Bubble is also available',
    'zh-tw': '也可以使用快速復盤氣泡',
  },
  '다른 앱 위에 작은 버블을 띄워두고 패보 링크를 복사해 누르면 바로 복기할 수 있어요. 여러 판을 연달아 복기할 때 특히 편하고, 새 복기 화면이나 설정에서 언제든지 켜고 끌 수 있어요.': {
    ja: '他のアプリの上に小さなバブルを表示しておき、牌譜リンクをコピーしてタップするだけですぐ検討できます。何局も続けて検討するときに特に便利で、新規検討画面や設定からいつでもオン・オフできます。',
    en: 'Keep a small bubble over other apps, copy a paipu link, and tap it to review right away. It is especially handy when reviewing several games in a row, and you can toggle it anytime from the New Review screen or Settings.',
    'zh-tw': '在其他應用程式上層顯示小氣泡，複製牌譜連結後輕點即可立即復盤。連看多場牌譜時特別方便，隨時都能在「新復盤」畫面或設定中開啟或關閉。',
  },
  '버블을 시작하지 못했습니다. 잠시 후 다시 시도해 주세요.': {
    ja: 'バブルを開始できませんでした。少ししてからもう一度お試しください。',
    en: 'Could not start the bubble. Please try again shortly.',
    'zh-tw': '無法啟動氣泡，請稍後再試。',
  },
  '↶ 무르기': { ja: '↶ 一手戻す', en: '↶ Undo', 'zh-tw': '↶ 悔棋' },
  '★ 저장': { ja: '★ 保存', en: '★ Save', 'zh-tw': '★ 儲存' },
  '위험도': { ja: '危険度', en: 'Danger', 'zh-tw': '危險度' },
  '후리텐': { ja: 'フリテン', en: 'Furiten', 'zh-tw': '振聽' },
  '역없음': { ja: '役なし', en: 'No Yaku', 'zh-tw': '無役' },
  '역×': { ja: '役×', en: 'No Yaku', 'zh-tw': '無役' },
  '빠른 프리셋': { ja: 'プリセット', en: 'Presets', 'zh-tw': '快速預設' },
  'A·B·C 혼합': { ja: 'A・B・C 混成', en: 'A·B·C Mix', 'zh-tw': 'A·B·C 混成' },
  '전원 Miai C': { ja: '全員 Miai C', en: 'All Miai C', 'zh-tw': '全員 Miai C' },
  '전원 Miai H': { ja: '全員 Miai H', en: 'All Miai H', 'zh-tw': '全員 Miai H' },
  '다중 AI 혼합': { ja: '多エンジン混成', en: 'Multi-AI Mix', 'zh-tw': '多引擎混成' },
  '복기할 모델 선택': { ja: '検討するモデルを選択', en: 'Select models to review', 'zh-tw': '選擇要復盤的模型' },
  '주요 3종': { ja: '主要3種', en: 'Core 3', 'zh-tw': '主要3種' },
  '★ 현재 국면을 저장했습니다': { ja: '★ 現在の局面を保存しました', en: '★ Position bookmarked', 'zh-tw': '★ 已儲存目前局面' },
  '메모 적기': { ja: 'メモを書く', en: 'Write Memo', 'zh-tw': '寫備忘錄' },
  '★ 국면 메모 · AI 일시정지됨': { ja: '★ 局面メモ・AI一時停止中', en: '★ Position Memo · AI Paused', 'zh-tw': '★ 局面備忘錄・AI已暫停' },
  '닫고 재개': { ja: '閉じて再開', en: 'Close & Resume', 'zh-tw': '關閉並繼續' },
  '저장 후 대국 재개': { ja: '保存して再開', en: 'Save & Resume', 'zh-tw': '儲存並繼續' },
  '직전 판단 시점으로 되돌렸습니다.': { ja: '直前の判断時点へ戻しました。', en: 'Reverted to your previous decision.', 'zh-tw': '已回到上一個決策時點。' },
  '되돌릴 직전 수순이 없습니다.': { ja: '戻せる直前の手順がありません。', en: 'No previous turn to undo.', 'zh-tw': '沒有可悔棋的上一步。' },
  '국면 메모를 저장하고 대국을 재개합니다.': { ja: '局面メモを保存して対局を再開します。', en: 'Memo saved — resuming match.', 'zh-tw': '已儲存局面備忘錄並繼續對局。' },
  '선택한 국면부터 AI 대국을 이어서 시작합니다.': { ja: '選択した局面からAI対局を再開します。', en: 'Starting live AI match from this position.', 'zh-tw': '從所選局面繼續進行 AI 對局。' },
  '← 아까 패보로 돌아가기': { ja: '← 元の牌譜に戻る', en: '← Back to Original Review', 'zh-tw': '← 返回原本牌譜' },
  '← 패보로': { ja: '← 牌譜へ', en: '← Review', 'zh-tw': '← 回牌譜' },
  '다시 이어치기': { ja: 'もう一度続きから', en: 'Replay Position', 'zh-tw': '再次接續對局' },
  '텐파이 대기패 보기': { ja: '聴牌の待ちを見る', en: 'Show Tenpai Waits', 'zh-tw': '查看聽牌待牌' },
  '복기 이어치기 AI 모델': { ja: '検討からの続き対局AIモデル', en: 'Play-On AI Model', 'zh-tw': '復盤接續對局 AI 模型' },
  '이어치기 기본 AI': { ja: '続きから対局の既定AI', en: 'Default Play-On AI', 'zh-tw': '接續對局預設 AI' },
  'Prism · 경량': { ja: 'Prism・軽量', en: 'Prism · Light', 'zh-tw': 'Prism・輕量' },
  '복기 중인 모델': { ja: '検討中のモデル', en: 'Active Review Model', 'zh-tw': '復盤中的模型' },
  'Miai · 탁 설정': { ja: 'Miai・卓設定', en: 'Miai · Room Pref', 'zh-tw': 'Miai・卓設定' },
  '로비 조합': { ja: 'ロビー設定', en: 'Lobby Setup', 'zh-tw': '大廳組合' },
  '복기·국면 편집에서 이어치기를 누를 때 사용할 AI를 고를 수 있어요. Prism은 가볍고 빠르게 시작되며, Miai를 고르면 아래 게임·탁별 Miai 설정을 그대로 적용합니다.': {
    ja: '検討や局面編集から「続きから」を押したときに使うAIを選べます。Prismは軽量で素早く起動し、Miaiを選ぶと下のゲーム・卓別Miai設定がそのまま適用されます。',
    en: 'Choose which AI runs when clicking Play On from Review or Board Edit. Prism starts fastest with low memory, while Miai automatically uses your per-room table preference below.',
    'zh-tw': '可選擇從復盤或局面編輯點擊接續對局時使用的 AI。Prism 輕量且啟動迅速，選擇 Miai 則會套用下方各平台與桌別設定。',
  },
  '복기 이어치기 AI 설정을 저장했습니다.': {
    ja: '続きから対局のAI設定を保存しました。',
    en: 'Saved Play-On AI setting.',
    'zh-tw': '已儲存復盤接續對局 AI 設定。',
  },
  '최고 · 최저 AI 레이팅': { ja: '最高・最低 AI レーティング', en: 'Best & Worst AI Rating', 'zh-tw': '最高與最低 AI 評分' },
  '방총으로 이어진 악수': { ja: '放銃に直結した悪手', en: 'Blunders Leading to Deal-In', 'zh-tw': '直接放銃的惡手' },
  '방총으로 이어진 악수가 없어요.': { ja: '放銃に直結した悪手はありません。', en: 'No blunders directly led to a deal-in.', 'zh-tw': '沒有直接導致放銃的惡手。' },
  '악수 직후 바로 방총된 장면 · 누르면 해당 순으로 이동': {
    ja: '悪手の直後に放銃した場面 · クリックで該当巡へ移動',
    en: 'Blunders that immediately dealt in · Click to jump to turn',
    'zh-tw': '惡手後直接放銃的場面 · 點擊跳至該巡',
  },
  '내 데이터 기본 종목': {
    ja: 'マイデータの既定ルール',
    en: 'Default Analytics Mode',
    'zh-tw': '我的數據預設模式',
  },
  '열 때 기본 표시 종목': {
    ja: '開いた時の既定表示',
    en: 'Default Mode on Open',
    'zh-tw': '開啟時預設顯示',
  },
  '내 데이터와 플레이 스타일을 열 때 기본으로 보여줄 마작 종목을 고를 수 있어요.': {
    ja: 'マイデータやプレイスタイルを開いた時に最初に表示する麻雀種目を選べます。',
    en: 'Choose which mahjong mode opens first in Analytics and Play Style.',
    'zh-tw': '選擇開啟「我的數據」與打法風格時預設顯示的麻將模式。',
  },
  '기본 종목': { ja: '既定種目', en: 'Default', 'zh-tw': '預設模式' },
  '최근 복기': { ja: '最新の検討', en: 'Latest review', 'zh-tw': '最近復盤' },
  '기록 많은 종목': { ja: '記録が多い種目', en: 'Most reviewed', 'zh-tw': '記錄較多' },
  '4인 고정': { ja: '四麻固定', en: 'Always 4P', 'zh-tw': '固定四麻' },
  '3인 고정': { ja: '三麻固定', en: 'Always 3P', 'zh-tw': '固定三麻' },
  '내 데이터 기본 종목 설정을 저장했어요.': {
    ja: 'マイデータの既定ルール設定を保存しました。',
    en: 'Saved default analytics mode.',
    'zh-tw': '已儲存我的數據預設模式。',
  },
  '지금 켜보기': { ja: '今すぐオンにする', en: 'Turn On Now', 'zh-tw': '立即開啟' },
  '설정 열기': { ja: '設定を開く', en: 'Open Settings', 'zh-tw': '開啟設定' },
  '← 복기 화면으로 돌아가기': {
    ja: '← 検討画面に戻る',
    en: '← Back to Review',
    'zh-tw': '← 返回復盤畫面',
  },
  '일반 · 화면': { ja: '一般・画面', en: 'General & Display', 'zh-tw': '一般・畫面' },
  '복기 화면': { ja: '検討画面', en: 'Review UI', 'zh-tw': '復盤畫面' },
  'AI · 모델': { ja: 'AI・モデル', en: 'AI & Models', 'zh-tw': 'AI・模型' },
  '계정 · 닉네임': { ja: 'アカウント・ニックネーム', en: 'Account & Nicknames', 'zh-tw': '帳號・暱稱' },
  '플로팅 빠른 복기 버블을 켰습니다.': {
    ja: 'フローティング高速検討バブルをオンにしました。',
    en: 'Floating quick-review bubble enabled.',
    'zh-tw': '已開啟懸浮快速復盤氣泡。',
  },
  '플로팅 빠른 복기 버블을 껐습니다.': {
    ja: 'フローティング高速検討バブルをオフにしました。',
    en: 'Floating quick-review bubble disabled.',
    'zh-tw': '已關閉懸浮快速復盤氣泡。',
  },
  '「다른 앱 위에 표시」 권한을 허용한 뒤 돌아오면 버블이 켜집니다.': {
    ja: '「他のアプリの上に重ねて表示」権限を許可して戻るとバブルが有効になります。',
    en: 'Allow "Display over other apps" permission and return to enable the bubble.',
    'zh-tw': '允許「顯示在其他應用程式上層」權限後返回即可啟用氣泡。',
  },
  '최신 버전입니다.': { ja: '最新バージョンです。', en: 'You are up to date.', 'zh-tw': '已是最新版本。' },
  '업데이트 확인': { ja: '更新を確認', en: 'Check for Updates', 'zh-tw': '檢查更新' },
  '업데이트 버전이 있습니다': { ja: '新しいバージョンがあります', en: 'Update Available', 'zh-tw': '有新版本可更新' },
  '앱 업데이트 안내': { ja: 'アプリ更新のお知らせ', en: 'App Update Notice', 'zh-tw': '應用程式更新通知' },
  '버전별 변경사항': { ja: 'バージョン別の変更点', en: 'Changelog by version', 'zh-tw': '各版本變更內容' },
  '주요 업데이트 우선 표시': { ja: '主要アップデートを優先表示', en: 'Major updates shown first', 'zh-tw': '優先顯示主要更新' },
  '대규모 업데이트': { ja: '大型アップデート', en: 'Major Update', 'zh-tw': '大型更新' },
  '주요 업데이트': { ja: '主要アップデート', en: 'Feature Update', 'zh-tw': '主要更新' },
  '최신': { ja: '最新', en: 'Latest', 'zh-tw': '最新' },
  '세부 변경사항 없음': { ja: '詳細な変更点はありません', en: 'No detailed notes', 'zh-tw': '無詳細變更說明' },
  '다운로드 준비 중…': { ja: 'ダウンロード準備中…', en: 'Preparing download…', 'zh-tw': '準備下載中…' },
  '다운로드 중…': { ja: 'ダウンロード中…', en: 'Downloading…', 'zh-tw': '下載中…' },
  '다운로드 완료 · 바로 설치할 수 있습니다.': {
    ja: 'ダウンロード完了・すぐにインストールできます。',
    en: 'Download complete · Ready to install.',
    'zh-tw': '下載完成・可立即安裝。',
  },
  '지금 설치': { ja: '今すぐインストール', en: 'Install Now', 'zh-tw': '立即安裝' },
  '지금 업데이트': { ja: '今すぐ更新', en: 'Update Now', 'zh-tw': '立即更新' },
  '나중에': { ja: 'あとで', en: 'Later', 'zh-tw': '稍後' },
  '백그라운드로': { ja: 'バックグラウンドへ', en: 'Background', 'zh-tw': '移至背景' },
  '다운로드 오류': { ja: 'ダウンロードエラー', en: 'Download error', 'zh-tw': '下載錯誤' },
  '다시 시도': { ja: '再試行', en: 'Retry', 'zh-tw': '重試' },
  '설치 화면을 여는 중…': { ja: 'インストール画面を開いています…', en: 'Opening installer…', 'zh-tw': '正在開啟安裝畫面…' },
  '업데이트 설치 후 앱이 자동으로 다시 시작됩니다…': {
    ja: '更新のインストール後、アプリが自動的に再起動します…',
    en: 'The app will restart automatically after installing the update…',
    'zh-tw': '安裝更新後應用程式將自動重新啟動…',
  },

  // ---- Library & Analytics ----
  '개요': { ja: '概要', en: 'Overview', 'zh-tw': '總覽' },
  '대국 수': { ja: '対局数', en: 'Games', 'zh-tw': '對局數' },
  '평균 평가': { ja: '平均レート', en: 'Avg Rating', 'zh-tw': '平均評分' },
  '종합 등급': { ja: '総合ランク', en: 'Overall Grade', 'zh-tw': '綜合評級' },
  '평균 순위': { ja: '平均順位', en: 'Avg Rank', 'zh-tw': '平均順位' },
  '일치율': { ja: '一致率', en: 'Match Rate', 'zh-tw': '一致率' },
  '어그리먼트': { ja: 'アグリーメント', en: 'Agreement', 'zh-tw': '契合度' },
  '각 장면에서 내가 둔 수를 Miai가 자신의 최선 수와 비교해 얼마나 선택할 만하다고 보는지 평균낸 지표입니다. Miai의 1순위 추천과 완전히 똑같이 둔 비율인 일치율과는 다르며, 최선 수에 가까운 차선책을 골랐을 때도 그만큼 점수가 반영됩니다. Miai 분석에 따르면 어그리먼트는 플레이어의 실력과 일정한 상관관계를 보입니다.': {
    ja: '各局面で自分の打牌をMiaiが最善手と比べてどれほど選びやすいと見ているかを平均した指標です。最善手と完全に一致した割合である一致率とは異なり、最善手に近い次善手を選んだ場合もその分だけ反映されます。Miaiの分析によると、アグリーメントは打ち手の実力と一定の相関を示します。',
    en: "Measures how likely Miai is to take the action you played in each decision, relative to its own first choice. Unlike exact match rate, which only counts picking Miai's #1 choice, close alternatives still receive partial credit. According to Miai's analysis, agreement correlates with player strength.",
    'zh-tw': '衡量在每個決策中，Miai 相對於自身首選有多大傾向採取你實際打出的選擇。這與只計算完全命中首選的一致率不同，接近首選的次佳打法也會獲得相應分數。根據 Miai 的分析，契合度與雀士的實力具有一定的相關性。',
  },
  'Miai가 내가 둔 수를 1% 미만의 확률로만 선택할 장면의 비율입니다.': {
    ja: '自分が選んだ手をMiaiが1%未満の確率でしか選ばない局面の割合です。',
    en: 'The share of decisions where Miai would choose the action you played with less than 1% probability.',
    'zh-tw': 'Miai 選擇你實際打出的那一手之機率低於 1% 的決策比例。',
  },
  '악수율': { ja: '悪手率', en: 'Blunder Rate', 'zh-tw': '惡手率' },
  '대악수율': { ja: '大悪手率', en: 'Major Blunder', 'zh-tw': '大惡手率' },
  '조건에 맞는 복기 기록이 없습니다.': {
    ja: '条件に一致する解析履歴がありません。',
    en: 'No review records match the current filters.',
    'zh-tw': '沒有符合條件的復盤紀錄。',
  },
  '필터를 초기화하거나 [새 복기] 탭에서 패보를 분석해 보세요.': {
    ja: 'フィルターをリセットするか、「新規解析」タブから牌譜を解析してください。',
    en: 'Reset filters or analyze a paipu in the [Review] tab.',
    'zh-tw': '請重設篩選條件或在「新復盤」分頁分析牌譜。',
  },
  '내 데이터 →': { ja: 'AI分析 →', en: 'AI Stats →', 'zh-tw': 'AI 分析 →' },
  '복기 최신순': { ja: '解析が新しい順', en: 'Recently Reviewed', 'zh-tw': '復盤最新' },
  '대국 최신순': { ja: '対局が新しい順', en: 'Newest Games', 'zh-tw': '對局最新' },
  'AI 평가 높은 순': { ja: 'AI評価 高い順', en: 'Highest AI Rating', 'zh-tw': 'AI 評分高至低' },
  'AI 평가 낮은 순': { ja: 'AI評価 低い順', en: 'Lowest AI Rating', 'zh-tw': 'AI 評分低至高' },
  '일치율 높은 순': { ja: '一致率 高い順', en: 'Highest Match Rate', 'zh-tw': '一致率高至低' },
  '일치율 낮은 순': { ja: '一致率 低い順', en: 'Lowest Match Rate', 'zh-tw': '一致率低至高' },
  '순위 높은 순': { ja: '順位 高い順', en: 'Best Placement', 'zh-tw': '順位高至低' },
  '순위 낮은 순': { ja: '順位 低い順', en: 'Worst Placement', 'zh-tw': '順位低至高' },
  '전체 기간': { ja: '全期間', en: 'All Time', 'zh-tw': '全部期間' },
  '내 닉네임만': { ja: '自分の対局のみ', en: 'My Games Only', 'zh-tw': '僅限自己暱稱' },
  '필터 초기화': { ja: 'フィルター解除', en: 'Reset Filters', 'zh-tw': '重設篩選' },
  '열기': { ja: '開く', en: 'Open', 'zh-tw': '開啟' },
  '통계 포함': { ja: '統計に含む', en: 'In Stats', 'zh-tw': '計入統計' },
  '패보 링크': { ja: '牌譜リンク', en: 'Paipu Link', 'zh-tw': '牌譜連結' },
  '전체 삭제': { ja: 'すべて削除', en: 'Delete All', 'zh-tw': '全部刪除' },
  'AI 레이팅 추이': { ja: 'AIレート推移', en: 'AI Rating Trend', 'zh-tw': 'AI 評分趨勢' },
  '· 점 클릭 시 복기 열기': { ja: '・点クリックで解析を開く', en: ' · Click dot to open review', 'zh-tw': '・點擊圓點開啟復盤' },
  '평균 레이팅 차': { ja: '平均レート差', en: 'Avg Rating Diff', 'zh-tw': '平均評分差' },
  '일치율 차': { ja: '一致率差', en: 'Match Rate Diff', 'zh-tw': '一致率差' },
  '악수율 차': { ja: '悪手率差', en: 'Blunder Rate Diff', 'zh-tw': '惡手率差' },
  '평점 상관계수': { ja: '評価相関係数', en: 'Rating Correlation', 'zh-tw': '評分相關係數' },
  '지표': { ja: '指標', en: 'Metric', 'zh-tw': '指標' },
  '평균 레이팅': { ja: '平均レート', en: 'Avg Rating', 'zh-tw': '平均評分' },
  '1판 평균 고유 손실': { ja: '1半荘平均固有損失', en: 'Avg Native Loss / Game', 'zh-tw': '單場平均固有損失' },
  '1타 평균 고유 손실': { ja: '1打平均固有損失', en: 'Avg Native Loss / Move', 'zh-tw': '單打平均固有損失' },
  '비교 ⇄': { ja: '比較 ⇄', en: 'Compare ⇄', 'zh-tw': '比較 ⇄' },
  '1판 손실': { ja: '1戦損失', en: 'Loss / Game', 'zh-tw': '單場損失' },
  '기록 없음': { ja: '記録なし', en: 'No Records', 'zh-tw': '無紀錄' },
  '날짜 · 플랫폼': { ja: '日付・プラットフォーム', en: 'Date · Platform', 'zh-tw': '日期・平台' },
  '국 · 순': { ja: '局・巡', en: 'Round · Turn', 'zh-tw': '局・巡' },
  '실제 → AI': { ja: '実戦 → AI', en: 'Actual → AI', 'zh-tw': '實際 → AI' },
  '실제 → AI 최선': { ja: '実戦 → AI最善', en: 'Actual → AI Best', 'zh-tw': '實際 → AI 最佳' },
  '등급': { ja: 'ランク', en: 'Grade', 'zh-tw': '評級' },
  '방총 확률': { ja: '放銃確率', en: 'Deal-in Prob', 'zh-tw': '放銃機率' },
  '해당하는 장면이 없습니다.': { ja: '該当する局面がありません。', en: 'No matching moments.', 'zh-tw': '沒有符合的局面。' },
  '착순별 AI 정확도': { ja: '着順別AI精度', en: 'AI Accuracy by Placement', 'zh-tw': '各順位 AI 準確度' },
  '리치할 수 있을 때': { ja: '立直できるとき', en: 'When Riichi Available', 'zh-tw': '可立直時' },
  '플레이어': { ja: 'プレイヤー', en: 'Player', 'zh-tw': '玩家' },
  '울 수 있을 때': { ja: '鳴けるとき', en: 'When Call Available', 'zh-tw': '可副露時' },
  '방총 직결 악수': { ja: '放銃直結の悪手', en: 'Deal-in Blunders', 'zh-tw': '直接放銃惡手' },
  '최고 대국': { ja: 'ベスト対局', en: 'Best Game', 'zh-tw': '最佳對局' },
  '최저 대국': { ja: 'ワースト対局', en: 'Worst Game', 'zh-tw': '最差對局' },
  '레이팅 분포': { ja: 'レート分布', en: 'Rating Distribution', 'zh-tw': '評分分布' },
  '상황별 · 행동별 AI 정확도 분해': {
    ja: '状況別・行動別のAI精度内訳',
    en: 'AI Accuracy Breakdown by Situation & Action',
    'zh-tw': '依情境與行動分類的 AI 準確度',
  },
  '열 클릭으로 정렬': { ja: '列クリックで並び替え', en: 'Click column to sort', 'zh-tw': '點擊欄位排序' },
  'AI와 갈린 수': { ja: 'AIと分かれた打牌', en: 'Divergent Moves', 'zh-tw': '與 AI 分歧的選擇' },
  '모델': { ja: 'モデル', en: 'Model', 'zh-tw': '模型' },
  '모드': { ja: 'モード', en: 'Mode', 'zh-tw': '模式' },
  '4인 · 3인 전체 요약 & 모델별 통계': {
    ja: '四麻・三麻の総合サマリー＆モデル別統計',
    en: '4P & 3P Overview & Per-Model Stats',
    'zh-tw': '四人・三人總覽與各模型統計',
  },
  '현재 분석 조건에 포함된 대국 목록': {
    ja: '現在の分析条件に含まれる対局一覧',
    en: 'Games included in the current analysis filter',
    'zh-tw': '目前分析條件包含的對局列表',
  },
  '웹·다른 기기에서 복기한 기록을 즉시 동기화': {
    ja: 'Webや他端末で解析した履歴を今すぐ同期',
    en: 'Sync reviews from web and other devices now',
    'zh-tw': '立即同步網頁與其他裝置的復盤紀錄',
  },
  '인원 모드': { ja: '人数モード', en: 'Player mode', 'zh-tw': '人數模式' },
  '월별 필터': { ja: '月別フィルター', en: 'Month filter', 'zh-tw': '月份篩選' },
  '시작일': { ja: '開始日', en: 'Start date', 'zh-tw': '開始日期' },
  '종료일': { ja: '終了日', en: 'End date', 'zh-tw': '結束日期' },
  '플레이어, 상대, 플랫폼, 모델, 점수 검색': {
    ja: 'プレイヤー・相手・プラットフォーム・モデル・点数を検索',
    en: 'Search player, opponent, platform, model, score',
    'zh-tw': '搜尋玩家、對手、平台、模型、分數',
  },
  '이 모델 복기만 삭제': { ja: 'このモデルの解析のみ削除', en: 'Delete this model review only', 'zh-tw': '僅刪除此模型復盤' },
  '상세 정보 · 삭제': { ja: '詳細・削除', en: 'Details · Delete', 'zh-tw': '詳細・刪除' },
  '이 대국의 모든 모델 기록 통계 포함 여부 전환': {
    ja: 'この対局の全モデル記録の統計含有を切替',
    en: 'Toggle stats inclusion for all models in this game',
    'zh-tw': '切換此對局所有模型紀錄是否計入統計',
  },
  '기록은 유지하고 통계 포함 여부만 전환': {
    ja: '記録は残したまま統計への含有のみ切替',
    en: 'Keep record, toggle stats inclusion only',
    'zh-tw': '保留紀錄，僅切換是否計入統計',
  },
  '기준 모델 A': { ja: '基準モデル A', en: 'Base Model A', 'zh-tw': '基準模型 A' },
  '비교 모델 B': { ja: '比較モデル B', en: 'Compare Model B', 'zh-tw': '比較模型 B' },
  '분석 모드': { ja: '分析モード', en: 'Analysis mode', 'zh-tw': '分析模式' },
  '1타 평균 EV 손실': { ja: '1打平均EV損失', en: 'Avg EV Loss / Move', 'zh-tw': '單打平均 EV 損失' },
  '1판 평균 EV 손실': { ja: '1戦平均EV損失', en: 'Avg EV Loss / Game', 'zh-tw': '單場平均 EV 損失' },
  '평균 EV 손실': { ja: '平均EV損失', en: 'Avg EV Loss', 'zh-tw': '平均 EV 損失' },
  'EV 손실': { ja: 'EV損失', en: 'EV Loss', 'zh-tw': 'EV 損失' },
  'Miai 고유 EV 손실 (pt)': { ja: 'Miai 固有EV損失 (pt)', en: 'Miai Native EV Loss (pt)', 'zh-tw': 'Miai 固有 EV 損失 (pt)' },
  'Prism 고유 EV 손실': { ja: 'Prism 固有EV損失', en: 'Prism Native EV Loss', 'zh-tw': 'Prism 固有 EV 損失' },
  '1타 평균 손실 (Logit)': { ja: '1打平均損失 (Logit)', en: 'Avg Loss / Move (Logit)', 'zh-tw': '單打平均損失 (Logit)' },
  '1판 평균 손실 (Logit)': { ja: '1戦平均損失 (Logit)', en: 'Avg Loss / Game (Logit)', 'zh-tw': '單場平均損失 (Logit)' },
  '평균 손실': { ja: '平均損失', en: 'Avg Loss', 'zh-tw': '平均損失' },
  '손실 (Logit)': { ja: '損失 (Logit)', en: 'Loss (Logit)', 'zh-tw': '損失 (Logit)' },
  'PxR 고유 Logit(NLL) 손실': { ja: 'PxR 固有Logit(NLL)損失', en: 'PxR Native Logit (NLL) Loss', 'zh-tw': 'PxR 固有 Logit(NLL) 損失' },
  'Miai EV(pt) 단위 안내': { ja: 'Miai EV(pt) 単位ガイド', en: 'About Miai EV (pt)', 'zh-tw': 'Miai EV(pt) 單位說明' },
  'Prism EV 단위 안내': { ja: 'Prism EV 単位ガイド', en: 'About Prism EV', 'zh-tw': 'Prism EV 單位說明' },
  'PxR 손실 단위 안내': { ja: 'PxR 損失単位ガイド', en: 'About PxR Loss', 'zh-tw': 'PxR 損失單位說明' },
  'EV 손실 단위 안내': { ja: 'EV損失単位ガイド', en: 'About EV Loss Units', 'zh-tw': 'EV 損失單位說明' },
  '해당 모드의 대국 기록이 없습니다.': { ja: 'このモードの対局記録がありません。', en: 'No game records for this mode.', 'zh-tw': '此模式尚無對局紀錄。' },
  '방총 시': { ja: '放銃時', en: 'On Deal-in', 'zh-tw': '放銃時' },
  '화료율': { ja: '和了率', en: 'Win Rate', 'zh-tw': '和牌率' },
  '방총률': { ja: '放銃率', en: 'Deal-in Rate', 'zh-tw': '放銃率' },
  '리치율': { ja: '立直率', en: 'Riichi Rate', 'zh-tw': '立直率' },
  '후로율': { ja: '副露率', en: 'Call Rate', 'zh-tw': '副露率' },
  '평균 타점': { ja: '平均打点', en: 'Avg Win Score', 'zh-tw': '平均打點' },
  '평균 화료 순목': { ja: '平均和了巡目', en: 'Avg Win Turn', 'zh-tw': '平均和牌巡目' },
  '유국 텐파이율': { ja: '流局聴牌率', en: 'Draw Tenpai Rate', 'zh-tw': '流局聽牌率' },
  '선제율': { ja: '先制率', en: 'First Riichi Rate', 'zh-tw': '先制率' },
  '추격 리치율': { ja: '追っかけ立直率', en: 'Chase Riichi Rate', 'zh-tw': '追立率' },
  '추격당한 비율': { ja: '追っかけられ率', en: 'Chased Rate', 'zh-tw': '被追立率' },
  '리치 후 화료율': { ja: '立直後和了率', en: 'Post-Riichi Win', 'zh-tw': '立直後和牌率' },
  '리치 후 방총률': { ja: '立直後放銃率', en: 'Post-Riichi Deal-in', 'zh-tw': '立直後放銃率' },
  '리치 중': { ja: '立直中', en: 'While Riichi', 'zh-tw': '立直中' },
  '후로 중': { ja: '副露中', en: 'While Open', 'zh-tw': '副露中' },
  '리치 적극적': { ja: '立直積極的', en: 'Aggressive Riichi', 'zh-tw': '立直積極' },
  '후로 적극적': { ja: '副露積極的', en: 'Aggressive Calling', 'zh-tw': '副露積極' },
  '리치 신중': { ja: '立直慎重', en: 'Cautious Riichi', 'zh-tw': '立直謹慎' },
  '멘젠 지향': { ja: '門前志向', en: 'Closed-Hand Style', 'zh-tw': '門清志向' },
  'AI와 균형': { ja: 'AIと均衡', en: 'Balanced with AI', 'zh-tw': '與 AI 均衡' },
  '피리치시 (리치 대응)': { ja: '被立直時（立直対応）', en: 'Facing Riichi', 'zh-tw': '面對立直時' },
  '초반 (~6순)': { ja: '序盤 (~6巡)', en: 'Early (~T6)', 'zh-tw': '前期 (~6巡)' },
  '중반 (7~12순)': { ja: '中盤 (7~12巡)', en: 'Mid (T7–12)', 'zh-tw': '中期 (7~12巡)' },
  '종반 (13순+)': { ja: '終盤 (13巡+)', en: 'Late (T13+)', 'zh-tw': '後期 (13巡+)' },
  '오야 (친)': { ja: '親', en: 'Dealer', 'zh-tw': '莊家' },
  '자 (자)': { ja: '子', en: 'Non-dealer', 'zh-tw': '閒家' },
  '구분': { ja: '区分', en: 'Category', 'zh-tw': '類別' },
  '판단': { ja: '判断', en: 'Moves', 'zh-tw': '判斷數' },
  '레이팅': { ja: 'レート', en: 'Rating', 'zh-tw': '評分' },
  '치명 · 방총': { ja: '致命・放銃', en: 'Critical · Deal-in', 'zh-tw': '致命・放銃' },
  '치명적 · 방총': { ja: '致命的・放銃', en: 'Critical · Deal-in', 'zh-tw': '致命・放銃' },
  '치명적': { ja: '致命的', en: 'Critical', 'zh-tw': '致命' },
  '대악수': { ja: '大悪手', en: 'Major Blunder', 'zh-tw': '大惡手' },
  '악수': { ja: '悪手', en: 'Blunder', 'zh-tw': '惡手' },
  '부정확': { ja: '不正確', en: 'Inaccuracy', 'zh-tw': '不精確' },
  '일치': { ja: '一致', en: 'Match', 'zh-tw': '一致' },

  // ---- Blunders & Quiz ----
  '실제': { ja: '実戦', en: 'Actual', 'zh-tw': '實際' },
  'AI 최선': { ja: 'AI最善', en: 'AI Best', 'zh-tw': 'AI 最佳' },
  '해당 국면 열기': { ja: 'この局面を開く', en: 'Open Moment', 'zh-tw': '開啟此局面' },
  '퀴즈로 풀기': { ja: 'クイズで解く', en: 'Solve as Quiz', 'zh-tw': '以測驗練習' },
  '★ 북마크': { ja: '★ ブックマーク', en: '★ Bookmarks', 'zh-tw': '★ 書籤' },
  '북마크': { ja: 'ブックマーク', en: 'Bookmarks', 'zh-tw': '書籤' },
  '저장된 북마크가 없습니다.': { ja: '保存されたブックマークがありません。', en: 'No saved bookmarks.', 'zh-tw': '尚未儲存書籤。' },
  '복기 화면에서': { ja: '解析画面で', en: 'In the review viewer, press', 'zh-tw': '在復盤畫面中按下' },
  '(단축키 M)를 눌러 중요한 국면을 저장해 보세요.': {
    ja: '（ショートカット M）を押して重要な局面を保存しましょう。',
    en: '(shortcut M) to save key moments.',
    'zh-tw': '（快速鍵 M）來儲存重要局面。',
  },
  '북마크 퀴즈 풀기 →': { ja: 'ブックマーククイズ →', en: 'Bookmark Quiz →', 'zh-tw': '練習書籤測驗 →' },
  '이 조건으로 퀴즈 풀기 →': { ja: 'この条件でクイズを解く →', en: 'Start Quiz with Filter →', 'zh-tw': '以此條件開始測驗 →' },
  '내 패보만': { ja: '自分の牌譜のみ', en: 'My Logs Only', 'zh-tw': '僅自己牌譜' },
  '전체 패보': { ja: '全牌譜', en: 'All Logs', 'zh-tw': '全部牌譜' },
  '전체 악수': { ja: '全悪手', en: 'All Blunders', 'zh-tw': '全部惡手' },
  '대악수 · 치명적': { ja: '大悪手・致命的', en: 'Major / Critical', 'zh-tw': '大惡手・致命' },
  '공통 악수': { ja: '共通悪手', en: 'Consensus Blunders', 'zh-tw': '多模型共通惡手' },
  '최신순': { ja: '新着順', en: 'Newest', 'zh-tw': '最新優先' },
  '손실 큰 순': { ja: '損失が大きい順', en: 'Largest Loss', 'zh-tw': '損失最大優先' },
  '악수 / 북마크 전환': { ja: '悪手 / ブックマーク切替', en: 'Switch Blunders / Bookmarks', 'zh-tw': '切換惡手 / 書籤' },
  '저장된 복기 기록에 악수가 없습니다. 새 복기에서 패보를 분석해 보세요.': {
    ja: '保存済みの解析履歴に悪手がありません。新規解析から牌譜を解析してください。',
    en: 'No blunders in saved reviews yet. Analyze a paipu in Review.',
    'zh-tw': '復盤紀錄中尚無惡手，請至新復盤分析牌譜。',
  },
  '현재 필터 조건에 해당하는 악수가 없습니다.': {
    ja: '現在のフィルター条件に一致する悪手がありません。',
    en: 'No blunders match the current filters.',
    'zh-tw': '沒有符合目前篩選條件的惡手。',
  },
  '북마크 해제': { ja: 'ブックマーク解除', en: 'Remove Bookmark', 'zh-tw': '移除書籤' },
  '이 북마크와 메모를 삭제하시겠습니까?': {
    ja: 'このブックマークとメモを削除しますか？',
    en: 'Delete this bookmark and its note?',
    'zh-tw': '確定要刪除此書籤與筆記嗎？',
  },
  '북마크가 해제되었습니다.': { ja: 'ブックマークを解除しました。', en: 'Bookmark removed.', 'zh-tw': '已移除書籤。' },
  '이어하기': { ja: '続きから', en: 'Resume', 'zh-tw': '繼續' },
  '이어하기 ▶': { ja: '続きから ▶', en: 'Resume ▶', 'zh-tw': '繼續 ▶' },
  '저장된 진행 기록 삭제': { ja: '保存された進行記録を削除', en: 'Clear saved progress', 'zh-tw': '清除已儲存進度' },
  '실전 AI 퀴즈': { ja: '実戦AIクイズ', en: 'Live AI Quiz', 'zh-tw': '實戰 AI 測驗' },
  '내 복기 기록의 악수·울기·리치·수비·북마크 국면을 골라 한 화면에서 바로 훈련합니다.': {
    ja: '解析履歴から悪手・鳴き・立直・守備・ブックマーク局面を選んで1画面で集中トレーニングします。',
    en: 'Train on blunders, calls, riichi, defense, and bookmarked spots from your reviews on one screen.',
    'zh-tw': '從復盤紀錄中挑選惡手、副露、立直、防守與書籤局面，在單一畫面中集中訓練。',
  },
  '정답률': { ja: '正答率', en: 'Accuracy', 'zh-tw': '正確率' },
  '연속': { ja: '連続', en: 'Streak', 'zh-tw': '連勝' },
  '최고': { ja: '最高', en: 'Best', 'zh-tw': '最高' },
  '빠른 시작': { ja: 'クイックスタート', en: 'Quick Start', 'zh-tw': '快速開始' },
  '프리셋 모드': { ja: 'プリセットモード', en: 'Preset mode', 'zh-tw': '預設模式' },
  '빠른 시작 프리셋': { ja: 'クイックスタートプリセット', en: 'Quick start presets', 'zh-tw': '快速開始預設集' },
  '커스텀 출제': { ja: 'カスタム出題', en: 'Custom Quiz Builder', 'zh-tw': '自訂題庫' },
  '퀴즈 시작 ▶': { ja: 'クイズ開始 ▶', en: 'Start Quiz ▶', 'zh-tw': '開始測驗 ▶' },
  '퀴즈 시작': { ja: 'クイズ開始', en: 'Start Quiz', 'zh-tw': '開始測驗' },
  '출처': { ja: '出題元', en: 'Source', 'zh-tw': '來源' },
  '난이도': { ja: '難易度', en: 'Difficulty', 'zh-tw': '難度' },
  '장면 유형': { ja: '局面タイプ', en: 'Action Type', 'zh-tw': '局面類型' },
  '국면 상황': { ja: '局面状況', en: 'Situation', 'zh-tw': '局面情境' },
  '순목': { ja: '巡目', en: 'Turn Stage', 'zh-tw': '巡目' },
  '정렬 · 모델 · 대국': { ja: '並び順・モデル・対局', en: 'Sort · Model · Game', 'zh-tw': '排序・模型・對局' },
  '정렬': { ja: '並び順', en: 'Sort', 'zh-tw': '排序' },
  '모델 필터': { ja: 'モデルフィルター', en: 'Model filter', 'zh-tw': '模型篩選' },
  '대국 필터': { ja: '対局フィルター', en: 'Game filter', 'zh-tw': '對局篩選' },
  '랜덤': { ja: 'ランダム', en: 'Random', 'zh-tw': '隨機' },
  '전체 모델': { ja: '全モデル', en: 'All Models', 'zh-tw': '全部模型' },
  '정답': { ja: '正答', en: 'Acc', 'zh-tw': '正確' },
  '· 최고': { ja: '・最高', en: ' · Best', 'zh-tw': '・最高' },
  '목록': { ja: '一覧', en: 'List', 'zh-tw': '列表' },
  '섞기': { ja: 'シャッフル', en: 'Shuffle', 'zh-tw': '洗牌' },
  '전체 복기': { ja: '全体解析', en: 'Full Review', 'zh-tw': '完整復盤' },
  '랜덤 악수': { ja: 'ランダム悪手', en: 'Random Blunders', 'zh-tw': '隨機惡手' },
  '모든 악수 무작위': { ja: '全悪手をランダム出題', en: 'All blunders shuffled', 'zh-tw': '隨機練習所有惡手' },
  '대악수 챌린지': { ja: '大悪手チャレンジ', en: 'Major Blunders', 'zh-tw': '大惡手挑戰' },
  '큰 손실 집중': { ja: '大きな損失を集中復習', en: 'Focus on biggest losses', 'zh-tw': '集中複習大損失' },
  '울기 · 후로': { ja: '鳴き・副露', en: 'Calling Decisions', 'zh-tw': '副露判斷' },
  '치 · 퐁 · 깡 판단': { ja: 'チー・ポン・カン判断', en: 'Chi / Pon / Kan spots', 'zh-tw': '吃・碰・槓判斷' },
  '리치 판단': { ja: '立直判断', en: 'Riichi Decisions', 'zh-tw': '立直判斷' },
  '모바일에서는 가볍고 빠른 Epsilon Prism이나 PxR을 추천해요. Miai는 모델이 무거워 버벅일 수 있어요.': {
    ja: 'モバイルでは軽くて速い Epsilon Prism や PxR がおすすめです。Miai はモデルが重く動作が重くなることがあります。',
    en: 'On mobile, lightweight Epsilon Prism or PxR is recommended. Miai is heavier and may feel sluggish.',
    'zh-tw': '行動裝置建議使用輕量快速的 Epsilon Prism 或 PxR。Miai 模型較重，可能會出現卡頓。',
  },
  '권장': { ja: '推奨', en: 'Best', 'zh-tw': '推薦' },
  '리치다마 판단': { ja: '立直ダマ判断', en: 'Riichi / Dama', 'zh-tw': '立直默聽判斷' },
  '리치다마': { ja: '立直ダマ', en: 'Riichi/Dama', 'zh-tw': '立直默聽' },
  '텐파이 깨기': { ja: '聴牌崩し', en: 'Break Tenpai', 'zh-tw': '拆聽' },
  '리치와 다마 선택이 갈린 국면': { ja: '立直とダマの選択が分かれた局面', en: 'Spots where Riichi vs Dama diverged', 'zh-tw': '立直與默聽選擇分歧的局面' },
  '리치다마 판단은 기본으로 순수 리치·다마 국면만 모아요. 텐파이 판단은 텐파이를 유지할지 부술지까지 포함해요.': { ja: '立直ダマ判断は初期状態で純粋な立直・ダマ局面のみを集めます。聴牌判断は聴牌維持か崩しかまで含みます。', en: 'Riichi / Dama defaults to pure keep-tenpai spots; Tenpai includes whether to keep or break tenpai.', 'zh-tw': '立直默聽判斷預設僅收錄純立直默聽局面；聽牌判斷包含維持或拆聽等選擇。' },
  '리치다마 판단에 텐파이 깨기 포함': { ja: '立直ダマ判断に聴牌崩しを含める', en: 'Include tenpai-break in Riichi / Dama', 'zh-tw': '立直默聽判斷包含拆聽局面' },
  '끄면 순수 리치·다마 판단만, 켜면 텐파이 깨는 선택지가 함께 있는 국면도 포함해요': { ja: 'オフで純粋な立直・ダマ判断のみ、オンで聴牌崩しの選択肢がある局面も含めます', en: 'Off: pure Riichi vs Dama only. On: also include spots with tenpai-break options', 'zh-tw': '關閉時僅收錄純立直默聽判斷，開啟時也包含可拆聽的局面' },
  '켜면 텐파이 깨는 선택지가 있는 리치다마 국면도 포함해요': { ja: 'オンにすると聴牌崩しの選択肢がある立直ダマ局面も含めます', en: 'When enabled, includes Riichi / Dama spots that also have tenpai-break options', 'zh-tw': '開啟後也包含具有拆聽選項的立直默聽局面' },
  '텐파이 깨는 판단도 포함': { ja: '聴牌を崩す判断も含める', en: 'Include tenpai-break choices', 'zh-tw': '包含拆聽判斷' },
  '텐파이 깨기 포함': { ja: '聴牌崩し含む', en: 'Incl. Break', 'zh-tw': '含拆聽' },
  '텐파이 깨기 제외': { ja: '聴牌崩し除外', en: 'Pure Only', 'zh-tw': '排除拆聽' },
  '순수 리치다마 문제가 없어 텐파이 깨기 포함을 유지해요.': { ja: '純粋な立直ダマ問題がないため聴牌崩し込みを維持します。', en: 'No pure Riichi/Dama spots found; keeping tenpai-break included.', 'zh-tw': '沒有純立直默聽題目，將維持包含拆聽局面。' },
  '텐파이 유지 확정 시 리치·다마 판단': { ja: '聴牌維持確定時の立直・ダマ判断', en: 'Riichi vs Dama when keeping tenpai', 'zh-tw': '確定維持聽牌時的立直與默聽判斷' },
  '멘젠 텐파이 유지 · 부수기 · 대기 판단': { ja: '門前聴牌の維持・聴牌崩し・待ち判断', en: 'Closed tenpai keep, break, or wait', 'zh-tw': '門清聽牌維持、拆聽與待牌判斷' },
  '후로 텐파이 유지 · 부수기 · 대기 판단': { ja: '副露聴牌の維持・聴牌崩し・待ち判断', en: 'Open tenpai keep, break, or wait', 'zh-tw': '副露聽牌維持、拆聽與待牌判斷' },
  '리치 판단은 텐파이 유지가 확정된 리치·다마 선택, 텐파이 판단은 텐파이를 유지할지 부술지까지 포함해요.': { ja: '立直判断は聴牌維持が確定した立直・ダマ選択、聴牌判断は聴牌を維持するか崩すかまで含みます。', en: 'Riichi covers locked-tenpai Riichi vs Dama; Tenpai includes whether to keep or break tenpai.', 'zh-tw': '立直判斷為確定維持聽牌時的立直與默聽選擇；聽牌判斷包含維持或拆聽等選擇。' },
  '리치 선언 여부': { ja: '立直するかどうかの選択', en: 'Declare Riichi or not', 'zh-tw': '是否宣告立直' },
  '텐파이 판단(멘젠)': { ja: '聴牌判断(門前)', en: 'Tenpai (Closed)', 'zh-tw': '聽牌判斷(門清)' },
  '텐파이 판단(후로)': { ja: '聴牌判断(副露)', en: 'Tenpai (Open)', 'zh-tw': '聽牌判斷(副露)' },
  '멘젠 텐파이 · 대기': { ja: '門前聴牌・待ち選択', en: 'Closed tenpai & wait choice', 'zh-tw': '門清聽牌與聽張選擇' },
  '후로 텐파이 · 대기': { ja: '副露聴牌・待ち選択', en: 'Open tenpai & wait choice', 'zh-tw': '副露聽牌與聽張選擇' },
  '멘젠 텐파이': { ja: '門前聴牌', en: 'Closed Tenpai', 'zh-tw': '門清聽牌' },
  '후로 텐파이': { ja: '副露聴牌', en: 'Open Tenpai', 'zh-tw': '副露聽牌' },
  '리치 가능 국면': { ja: '立直可能な局面', en: 'Riichi-eligible hands', 'zh-tw': '可立直局面' },
  '리치 · 다마 · 대기': { ja: '立直・ダマ・待ち', en: 'Riichi / Dama / Wait', 'zh-tw': '立直・默聽・聽牌' },
  '멘젠 텐파이 선택': { ja: '門前聴牌の選択', en: 'Closed tenpai choices', 'zh-tw': '門清聽牌選擇' },
  '리치 대응 · 수비': { ja: '立直対応・守備', en: 'Defense vs Riichi', 'zh-tw': '立直對應・防守' },
  '리치 대응 · 방총': { ja: '立直対応・放銃', en: 'Facing Riichi & Defense', 'zh-tw': '對應立直・放銃' },
  '피리치시 수비': { ja: '被立直時の守備', en: 'Defense against riichi', 'zh-tw': '面對立直防守' },
  '오라스 승부처': { ja: 'オーラス勝負所', en: 'All-Last Crucial Spots', 'zh-tw': '尾局勝負點' },
  '최종국 조건 판단': { ja: '最終局の条件判断', en: 'Final round conditions', 'zh-tw': '最終局條件判斷' },
  '북마크 문제': { ja: 'ブックマーク問題', en: 'Bookmarked Spots', 'zh-tw': '書籤題目' },
  '저장한 국면 복습': { ja: '保存した局面を復習', en: 'Review saved positions', 'zh-tw': '複習已儲存局面' },
  '전체 장면': { ja: '全局面', en: 'All Spots', 'zh-tw': '全部局面' },
  '부정확+': { ja: '不正確+', en: 'Inacc+', 'zh-tw': '不精確+' },
  '악수+': { ja: '悪手+', en: 'Blunder+', 'zh-tw': '惡手+' },
  '대악수+': { ja: '大悪手+', en: 'Major+', 'zh-tw': '大惡手+' },
  '전체 유형': { ja: '全タイプ', en: 'All Types', 'zh-tw': '全部類型' },
  '타패': { ja: '打牌', en: 'Discard', 'zh-tw': '捨牌' },
  '울기': { ja: '鳴き', en: 'Call', 'zh-tw': '副露' },
  '리치·다마': { ja: '立直・ダマ', en: 'Riichi/Dama', 'zh-tw': '立直・默聽' },
  '화료': { ja: '和了', en: 'Win', 'zh-tw': '和牌' },
  '북빼기': { ja: '北抜き', en: 'Kita', 'zh-tw': '拔北' },
  '전체 상황': { ja: '全状況', en: 'All Situations', 'zh-tw': '全部情境' },
  '리치 대응': { ja: '立直対応', en: 'Vs Riichi', 'zh-tw': '對應立直' },
  '피리치시': { ja: '被立直', en: 'Vs Riichi', 'zh-tw': '被立直' },
  '방총': { ja: '放銃', en: 'Deal-in', 'zh-tw': '放銃' },
  '수비 · 방총': { ja: '守備・放銃', en: 'Defense / Deal-in', 'zh-tw': '防守・放銃' },
  '오라스': { ja: 'オーラス', en: 'All-Last', 'zh-tw': '尾局' },
  '전체 순': { ja: '全巡目', en: 'All Turns', 'zh-tw': '全巡目' },
  '초반 ~6순': { ja: '序盤 ~6巡', en: 'Early ~T6', 'zh-tw': '前期 ~6巡' },
  '중반 7~11순': { ja: '中盤 7~11巡', en: 'Mid T7–11', 'zh-tw': '中期 7~11巡' },
  '종반 12순+': { ja: '終盤 12巡+', en: 'Late T12+', 'zh-tw': '後期 12巡+' },
  '커스텀 퀴즈': { ja: 'カスタムクイズ', en: 'Custom Quiz', 'zh-tw': '自訂測驗' },
  '진행 중이던 퀴즈': { ja: '進行中のクイズ', en: 'In-Progress Quiz', 'zh-tw': '進行中的測驗' },

  // ---- Actions & Tiles ----
  '스킵': { ja: 'スキップ', en: 'Skip', 'zh-tw': '跳過' },
  '패스': { ja: 'パス', en: 'Pass', 'zh-tw': '跳過' },
  '리치': { ja: '立直', en: 'Riichi', 'zh-tw': '立直' },
  '쯔모': { ja: 'ツモ', en: 'Tsumo', 'zh-tw': '自摸' },
  '론': { ja: 'ロン', en: 'Ron', 'zh-tw': '榮和' },
  '빼기북': { ja: '北抜き', en: 'Kita', 'zh-tw': '拔北' },
  '구종구패': { ja: '九種九牌', en: '9 Terminals', 'zh-tw': '九種九牌' },
  '치': { ja: 'チー', en: 'Chi', 'zh-tw': '吃' },
  '퐁': { ja: 'ポン', en: 'Pon', 'zh-tw': '碰' },
  '깡': { ja: 'カン', en: 'Kan', 'zh-tw': '槓' },
  '안깡': { ja: '暗槓', en: 'Ankan', 'zh-tw': '暗槓' },
  '가깡': { ja: '加槓', en: 'Kakan', 'zh-tw': '加槓' },
  '대명깡': { ja: '大明槓', en: 'Daiminkan', 'zh-tw': '大明槓' },

  // ---- Live AI Play ----
  'AI 대국 테이블 준비 중': { ja: 'AI対局テーブル準備中', en: 'Preparing AI Table', 'zh-tw': '正在準備 AI 對局牌桌' },
  'AI 모델 워커 준비 중…': { ja: 'AIモデルワーカー準備中…', en: 'Initializing AI workers…', 'zh-tw': '正在初始化 AI 模型執行緒…' },
  '전원 채우기': { ja: '全員統一', en: 'Fill All Seats', 'zh-tw': '全部填入' },
  '전부 랜덤': { ja: 'すべてランダム', en: 'All Random', 'zh-tw': '全部隨機' },
  'Miai 제외 랜덤': { ja: 'Miai 除外ランダム', en: 'Random No Miai', 'zh-tw': '排除 Miai 隨機' },
  '랜덤에서 Miai 제외': { ja: 'ランダムから Miai を除外', en: 'Exclude Miai from Random', 'zh-tw': '隨機時排除 Miai' },
  'Miai를 제외하고 Prism·PxR 중에서 랜덤 배치해요': {
    ja: 'Miai を除外し、Prism・PxR の中からランダムに配置します',
    en: 'Randomly picks opponents from lightweight Prism and PxR models without Miai',
    'zh-tw': '排除 Miai，從輕量的 Prism 與 PxR 模型中隨機配置對手',
  },
  '랜덤과 랜덤 조합에서 Miai를 제외하고 가벼운 모델만 뽑아요': {
    ja: 'ランダム・ランダム構成から Miai を除外し、軽量モデルのみを選びます',
    en: 'Excludes heavy Miai models from Random and Random Mix presets',
    'zh-tw': '在隨機與隨機組合中排除 Miai，只挑選輕量模型',
  },
  '랜덤 조합': { ja: 'ランダム構成', en: 'Random Mix', 'zh-tw': '隨機組合' },
  'Miai 혼합': { ja: 'Miai ミックス', en: 'Miai Mix', 'zh-tw': 'Miai 混合' },
  '설치된 모델 없음': { ja: '導入済みモデルなし', en: 'No models installed', 'zh-tw': '尚未安裝模型' },
  '자동': { ja: '自動', en: 'Auto', 'zh-tw': '自動' },
  '로컬 모델 내려받기 →': { ja: 'ローカルモデルを入手 →', en: 'Download Local Models →', 'zh-tw': '下載本地模型 →' },
  'AI 실시간 대국': { ja: 'AIリアルタイム対局', en: 'Live AI Match', 'zh-tw': 'AI 即時對局' },
  '내 기기에 저장된 AI로 서버 연결 없이 바로 대국할 수 있어요.': {
    ja: '端末に保存されたAIとサーバー接続なしですぐに対局できます。',
    en: 'Play live offline against local AI models stored on your device.',
    'zh-tw': '無需連線伺服器，即可直接與儲存在本機的 AI 進行即時對局。',
  },
  '인원': { ja: '人数', en: 'Players', 'zh-tw': '人數' },
  '대국 형식': { ja: '対局形式', en: 'Match Format', 'zh-tw': '對局形式' },
  '일국전': { ja: '一局戦', en: '1-Round', 'zh-tw': '一局戰' },
  '1국': { ja: '1局', en: '1 Round', 'zh-tw': '1局' },
  '내 시작 자리': { ja: '自分の開始席', en: 'Starting Seat', 'zh-tw': '起始座位' },
  '동가 (오야)': { ja: '東家（親）', en: 'East (Dealer)', 'zh-tw': '東家（莊）' },
  '동가': { ja: '東家', en: 'East', 'zh-tw': '東家' },
  '남가': { ja: '南家', en: 'South', 'zh-tw': '南家' },
  '서가': { ja: '西家', en: 'West', 'zh-tw': '西家' },
  '북가': { ja: '北家', en: 'North', 'zh-tw': '北家' },
  'AI 속도': { ja: 'AI速度', en: 'AI Speed', 'zh-tw': 'AI 速度' },
  '즉시': { ja: '即時', en: 'Instant', 'zh-tw': '即時' },
  '빠름': { ja: '高速', en: 'Fast', 'zh-tw': '快速' },
  '보통': { ja: '標準', en: 'Normal', 'zh-tw': '標準' },
  '랜덤 자리 배치': { ja: 'ランダム席配置', en: 'Random Seats', 'zh-tw': '隨機分配座位' },
  '상가 · 대면 · 하가 지정': { ja: '上家・対面・下家を指定', en: 'Assign Each Seat', 'zh-tw': '指定上家・對家・下家' },
  '상대 AI 이름 숨기기': { ja: '相手AI名を隠す', en: 'Hide AI Names', 'zh-tw': '隱藏對手 AI 名稱' },
  '실시간 평가 AI (내 평가)': { ja: 'リアルタイム評価AI（自分評価）', en: 'Live Coach AI', 'zh-tw': '即時評分 AI（自我評估）' },
  '실시간 평가 AI': { ja: 'リアルタイム評価AI', en: 'Live Coach AI', 'zh-tw': '即時評分 AI' },
  '실시간 AI 표시': { ja: 'リアルタイムAI表示', en: 'Live AI Display', 'zh-tw': '即時 AI 顯示' },
  '버린 직후': { ja: '打牌直後', en: 'After Discard', 'zh-tw': '捨牌後' },
  '항상 표시': { ja: '常時表示', en: 'Always On', 'zh-tw': '常時顯示' },
  '악수(Blunder) 기준': { ja: '悪手(Blunder)基準', en: 'Blunder Threshold', 'zh-tw': '惡手 (Blunder) 標準' },
  '버리기 조작': { ja: '打牌操作', en: 'Discard Input', 'zh-tw': '捨牌操作' },
  '기기 맞춤 · 1탭': { ja: '端末に合わせる · 1タップ', en: 'Auto · 1-Tap', 'zh-tw': '依裝置自動 · 單擊' },
  '기기 맞춤 · 2탭': { ja: '端末に合わせる · 2タップ', en: 'Auto · 2-Tap', 'zh-tw': '依裝置自動 · 雙擊' },
  '자동(1탭)': { ja: '自動(1タップ)', en: 'Auto (1-Tap)', 'zh-tw': '自動(單擊)' },
  '자동(2탭)': { ja: '自動(2タップ)', en: 'Auto (2-Tap)', 'zh-tw': '自動(雙擊)' },
  '2탭': { ja: '2タップ', en: '2-Tap', 'zh-tw': '雙擊' },
  '1탭': { ja: '1タップ', en: '1-Tap', 'zh-tw': '單擊' },
  '간소화': { ja: '簡易', en: 'Simple', 'zh-tw': '簡化' },
  '타패 이동과 손패 정렬 모션을 함께 보여줘요.': {
    ja: '打牌移動と手牌整列のモーションを表示します。',
    en: 'Shows full tile discard flight and hand sorting animations.',
    'zh-tw': '顯示完整的捨牌飛行動畫與理牌動態。',
  },
  '이동 모션 없이 가볍고 깔끔하게 표시해요.': {
    ja: '移動モーションなしで軽快に表示します。',
    en: 'Displays cleanly without tile movement animations.',
    'zh-tw': '不使用移動動畫，畫面更輕巧俐落。',
  },
  'PC는 1탭, 모바일은 2탭으로 기기에 맞춰 자동 적용해요.': {
    ja: 'PCでは1タップ、モバイルでは2タップに自動で合わせます。',
    en: 'Automatically uses 1-tap on desktop and 2-tap on mobile.',
    'zh-tw': '電腦會自動使用單擊，手機則使用點擊兩次。',
  },
  '항상 2탭': { ja: '常に2タップ', en: 'Always 2-Tap', 'zh-tw': '一律點擊兩次' },
  '항상 1탭': { ja: '常に1タップ', en: 'Always 1-Tap', 'zh-tw': '一律單擊' },
  '어시스트': { ja: 'アシスト', en: 'Table Assist', 'zh-tw': '牌桌輔助' },
  '도라 강조 · 바닥 동일패 · 대기패 남은 매수 · 작혼에서 제공하는 어시스트 기능과 동일합니다': {
    ja: 'ドラ強調・河の同一牌・待ち牌の残り枚数・雀魂のアシスト機能と同じです',
    en: 'Dora glow · Matching river tiles · Remaining wait counts · Same as Mahjong Soul assist',
    'zh-tw': '寶牌高亮・牌河同牌・聽牌剩餘張數・與雀魂提供的輔助功能相同',
  },
  '작혼 어시스트': { ja: '雀魂アシスト', en: 'Table Assist', 'zh-tw': '牌桌輔助' },
  '도라 강조 · 바닥 동일패 표시 · 대기패 남은 매수': {
    ja: 'ドラ強調・河の同一牌ハイライト・待ち牌の残り枚数',
    en: 'Dora glow · Matching tile highlight · Remaining wait counts',
    'zh-tw': '寶牌高亮・牌河同牌標示・聽牌剩餘張數',
  },
  '리치 현물 표시': { ja: '立直現物表示', en: 'Riichi Genbutsu', 'zh-tw': '立直現物標示' },
  '리치한 상대 전원에게 안전한 현물 패에 초록색 밑줄 표시': {
    ja: '立直者全員に対する安全牌（現物）に緑の下線を表示',
    en: 'Green underline on tiles safe (genbutsu) against all riichi players',
    'zh-tw': '對所有立直玩家安全的現物牌以綠底線標示',
  },
  '상대 방총 위험도 바': { ja: '相手別放銃危険度バー', en: 'Deal-in Danger Bars', 'zh-tw': '對手放銃風險條' },
  '손패 하단 하가(청) · 대면(황) · 상가(적) 위험도 표시': {
    ja: '手牌下に下家(青)・対面(黄)・上家(赤)の危険度を表示',
    en: 'Color-coded risk bars under tiles: Shimocha (blue) · Toimen (yellow) · Kamicha (red)',
    'zh-tw': '於手牌下方標示下家(藍)・對家(黃)・上家(紅)風險條',
  },
  '대국 종료 후 패보를 바로 AI 복기 화면으로 넘길 수 있습니다.': {
    ja: '対局終了後、牌譜をそのままAI解析画面に送れます。',
    en: 'Send the finished match log straight into AI Review after the game.',
    'zh-tw': '對局結束後可直接將牌譜送往 AI 復盤畫面。',
  },
  '대국 시작': { ja: '対局開始', en: 'Start Match', 'zh-tw': '開始對局' },
  '리치 선언할 타패를 선택하세요': {
    ja: '立直宣言する打牌を選択してください',
    en: 'Select a tile to discard for Riichi',
    'zh-tw': '請選擇宣告立直要捨出的牌',
  },
  '대기패': { ja: '待ち牌', en: 'Waits', 'zh-tw': '聽牌' },
  '텐파이': { ja: '聴牌', en: 'Tenpai', 'zh-tw': '聽牌' },
  '순위': { ja: '順位', en: 'Rank', 'zh-tw': '順位' },
  '액션': { ja: '選択', en: 'Action', 'zh-tw': '行動' },
  '타점': { ja: '打点', en: 'Pts', 'zh-tw': '打點' },
  '추천': { ja: '推奨', en: 'Prob', 'zh-tw': '推薦' },
  '실시간 평가 AI 준비 중…': { ja: 'リアルタイム評価AI準備中…', en: 'Loading live coach AI…', 'zh-tw': '即時評分 AI 準備中…' },
  'AI 모델을 불러오고 있습니다.': { ja: 'AIモデルを読み込んでいます。', en: 'Loading AI model.', 'zh-tw': '正在載入 AI 模型。' },
  '대국 현황': { ja: '対局状況', en: 'Match Status', 'zh-tw': '對局現況' },
  '실시간 AI': { ja: 'リアルタイムAI', en: 'Live AI', 'zh-tw': '即時 AI' },
  '직후 / 상시': { ja: '直後 / 常時', en: 'After / Always', 'zh-tw': '捨後 / 常時' },
  '실시간 AI 분석': { ja: 'リアルタイムAI分析', en: 'Live AI Analysis', 'zh-tw': '即時 AI 分析' },
  '실시간 AI 평가': { ja: 'リアルタイムAI評価', en: 'Live AI Coach', 'zh-tw': '即時 AI 評分' },
  '첫 타패 후 AI 추천·방총률·타가 텐파이 확률이 여기에 표시됩니다.': {
    ja: '最初の打牌後、AI推奨・放銃率・他家聴牌確率がここに表示されます。',
    en: 'AI recommendations, deal-in risk, and opponent tenpai probabilities appear here after your first discard.',
    'zh-tw': '首次捨牌後，AI 推薦、放銃率與他家聽牌機率將顯示於此。',
  },
  '✓ AI 일치': { ja: '✓ AI一致', en: '✓ AI Match', 'zh-tw': '✓ AI 一致' },
  '?! 불일치': { ja: '?! 不一致', en: '?! Mismatch', 'zh-tw': '?! 不一致' },
  'AI 추천': { ja: 'AI推奨', en: 'AI Best', 'zh-tw': 'AI 推薦' },
  '내 선택': { ja: '自分の選択', en: 'Your Move', 'zh-tw': '我的選擇' },
  '도라표시패': { ja: 'ドラ表示牌', en: 'Dora Indicator', 'zh-tw': '寶牌指示牌' },
  '뒷도라표시패': { ja: '裏ドラ表示牌', en: 'Ura Indicator', 'zh-tw': '裏寶牌指示牌' },
  '이 대국 바로 복기하기': { ja: 'この対局を今すぐ解析', en: 'Review This Match', 'zh-tw': '立即復盤此對局' },
  '패보 저장': { ja: '牌譜を保存', en: 'Save Paipu', 'zh-tw': '儲存牌譜' },
  '다시 대국': { ja: 'もう一度対局', en: 'Play Again', 'zh-tw': '再來一局' },
  '로비로': { ja: 'ロビーへ', en: 'Lobby', 'zh-tw': '返回大廳' },
  '다음 국 →': { ja: '次の局 →', en: 'Next Round →', 'zh-tw': '下一局 →' },
  '종료': { ja: '終了', en: 'Quit', 'zh-tw': '結束' },
  '남음': { ja: '残り', en: 'Left', 'zh-tw': '剩餘' },
  '자동 화료': { ja: '自動和了', en: 'Auto Win', 'zh-tw': '自動和牌' },
  '후로 없음': { ja: '鳴き無し', en: 'No Call', 'zh-tw': '不鳴牌' },
  '자동 버림': { ja: 'ツモ切り', en: 'Auto Cut', 'zh-tw': '自動摸切' },
  '리치 현물': { ja: '立直現物', en: 'Genbutsu', 'zh-tw': '立直現物' },
  '방총률 · 위험도': { ja: '放銃率・危険度', en: 'Deal-in Risk', 'zh-tw': '放銃率・風險' },
  '방총 위험도': { ja: '放銃危険度', en: 'Danger', 'zh-tw': '放銃風險' },
  '직후': { ja: '直後', en: 'After', 'zh-tw': '捨後' },
  '상시': { ja: '常時', en: 'Always', 'zh-tw': '常時' },
  '상대 텐파이 확률': { ja: '他家聴牌確率', en: 'Opponent Tenpai Prob', 'zh-tw': '對手聽牌機率' },
  '예상 순위 분포': { ja: '予想順位分布', en: 'Expected Placement', 'zh-tw': '預期順位分布' },
  '대국 종료': { ja: '対局終了', en: 'Match Complete', 'zh-tw': '對局結束' },
  '대국 종료 · 최종 결과': { ja: '対局終了・最終結果', en: 'Match Complete · Final Results', 'zh-tw': '對局結束・最終結果' },
  '완료된 국 복기': { ja: '完了局を解析', en: 'Review Completed', 'zh-tw': '復盤已完成局' },
  '상세 UI로 전환': { ja: '詳細UIに切替', en: 'Switch to Detailed UI', 'zh-tw': '切換詳細介面' },
  '단순 UI로 전환': { ja: 'シンプルUIに切替', en: 'Switch to Simple UI', 'zh-tw': '切換簡潔介面' },
  '몰입': { ja: '没入', en: 'Focus', 'zh-tw': '沉浸' },
  '몰입 모드': { ja: '没入モード', en: 'Immersive', 'zh-tw': '沉浸模式' },
  '몰입 해제': { ja: '没入解除', en: 'Exit Focus', 'zh-tw': '退出沉浸' },
  '게임판만 보이는 몰입 모드 (I)': {
    ja: '盤面だけ表示する没入モード (I)',
    en: 'Board-only immersive mode (I)',
    'zh-tw': '只顯示牌桌的沉浸模式 (I)',
  },
  '몰입 모드 해제 (I / ESC)': {
    ja: '没入モードを解除 (I / ESC)',
    en: 'Exit immersive mode (I / ESC)',
    'zh-tw': '退出沉浸模式 (I / ESC)',
  },
  '클릭: 점수 차이 표시 전환': { ja: 'クリック：点差表示切替', en: 'Click: toggle score diff', 'zh-tw': '點擊：切換分差顯示' },
  '상가 (왼쪽)': { ja: '上家（左）', en: 'Kamicha (Left)', 'zh-tw': '上家（左）' },
  '대면 (맞은편)': { ja: '対面（正面）', en: 'Toimen (Across)', 'zh-tw': '對家（對面）' },
  '하가 (오른쪽)': { ja: '下家（右）', en: 'Shimocha (Right)', 'zh-tw': '下家（右）' },
  '상가': { ja: '上家', en: 'Kamicha', 'zh-tw': '上家' },
  '대면': { ja: '対面', en: 'Toimen', 'zh-tw': '對家' },
  '하가': { ja: '下家', en: 'Shimocha', 'zh-tw': '下家' },
  '오야': { ja: '親', en: 'Dealer', 'zh-tw': '莊' },
  '1위': { ja: '1位', en: '1st', 'zh-tw': '1位' },
  '2위': { ja: '2位', en: '2nd', 'zh-tw': '2位' },
  '3위': { ja: '3位', en: '3rd', 'zh-tw': '3位' },
  '4위': { ja: '4位', en: '4th', 'zh-tw': '4位' },
  '균형': { ja: 'バランス', en: 'Balanced', 'zh-tw': '平衡' },
  '라스': { ja: 'ラス回避', en: 'Avoid Last', 'zh-tw': '避四' },
  '인간': { ja: '対人', en: 'Human', 'zh-tw': '對人' },
  '유국': { ja: '流局', en: 'Draw', 'zh-tw': '流局' },
  'AI: 상시': { ja: 'AI: 常時', en: 'AI: Always', 'zh-tw': 'AI: 常時' },
  'AI: 직후': { ja: 'AI: 直後', en: 'AI: After', 'zh-tw': 'AI: 捨後' },
  '내 차례': { ja: '自分の手番', en: 'Your Turn', 'zh-tw': '輪到您' },
  '울기 · 론': { ja: '鳴き・ロン', en: 'Call / Ron', 'zh-tw': '副露・榮和' },
  'AI 생각 중': { ja: 'AI思考中', en: 'AI Thinking', 'zh-tw': 'AI 思考中' },
  '진행 중': { ja: '進行中', en: 'In Progress', 'zh-tw': '進行中' },
  '울기 / 론 선택': { ja: '鳴き / ロン選択', en: 'Call / Ron', 'zh-tw': '選擇副露 / 榮和' },
  '전체화면 해제': { ja: '全画面解除', en: 'Exit Fullscreen', 'zh-tw': '退出全螢幕' },
  '가로 전체화면': { ja: '横向き全画面', en: 'Landscape Fullscreen', 'zh-tw': '橫向全螢幕' },
  '전체화면': { ja: '全画面', en: 'Fullscreen', 'zh-tw': '全螢幕' },
  '4만점': { ja: '4万点', en: '40k pts', 'zh-tw': '4萬點' },
  '3만점': { ja: '3万点', en: '30k pts', 'zh-tw': '3萬點' },
  '(없음)': { ja: '(なし)', en: '(None)', 'zh-tw': '(無)' },
  '나': { ja: '自分', en: 'Me', 'zh-tw': '我' },
  '역만': { ja: '役満', en: 'Yakuman', 'zh-tw': '役滿' },
  '헤아림 역만': { ja: '数え役満', en: 'Kazoe Yakuman', 'zh-tw': '累計役滿' },
  '삼배만': { ja: '三倍満', en: 'Sanbaiman', 'zh-tw': '三倍滿' },
  '배만': { ja: '倍満', en: 'Baiman', 'zh-tw': '倍滿' },
  '하네만': { ja: '跳満', en: 'Haneman', 'zh-tw': '跳滿' },
  '만관': { ja: '満貫', en: 'Mangan', 'zh-tw': '滿貫' },

  // ---- Toasts & Confirms ----
  '복기 기록 삭제': { ja: '解析履歴の削除', en: 'Delete Review', 'zh-tw': '刪除復盤紀錄' },
  '복기 기록 전체 삭제': { ja: '解析履歴をすべて削除', en: 'Delete All Reviews', 'zh-tw': '刪除全部復盤紀錄' },
  '이 복기 기록을 삭제하시겠습니까?\n삭제 후에는 되돌릴 수 없으며 동기화된 기기에서도 함께 제거됩니다.': {
    ja: 'この解析履歴を削除しますか？\n削除後は元に戻せず、同期された端末からも削除されます。',
    en: 'Delete this review record?\nThis cannot be undone and also removes it from synced devices.',
    'zh-tw': '確定要刪除此復盤紀錄嗎？\n刪除後無法復原，並將同步從所有裝置移除。',
  },
  '이 복기 기록을 삭제하시겠습니까?': {
    ja: 'この解析履歴を削除しますか？',
    en: 'Delete this review record?',
    'zh-tw': '確定要刪除此復盤紀錄嗎？',
  },
  '삭제 후에는 되돌릴 수 없으며 동기화된 기기에서도 함께 제거됩니다.': {
    ja: '削除後は元に戻せず、同期された端末からも削除されます。',
    en: 'This cannot be undone and also removes it from synced devices.',
    'zh-tw': '刪除後無法復原，並將同步從所有裝置移除。',
  },
  '필요할 때 다시 내려받을 수 있습니다.': {
    ja: '必要になればいつでも再ダウンロードできます。',
    en: 'You can download it again anytime.',
    'zh-tw': '有需要時隨時可以重新下載。',
  },
  '복기 기록을 삭제했습니다.': { ja: '解析履歴を削除しました。', en: 'Review deleted.', 'zh-tw': '已刪除復盤紀錄。' },
  '복기 기록을 찾을 수 없습니다.': { ja: '解析履歴が見つかりません。', en: 'Review record not found.', 'zh-tw': '找不到復盤紀錄。' },
  '해당 복기 기록을 찾을 수 없습니다.': { ja: '該当する解析履歴が見つかりません。', en: 'Review record not found.', 'zh-tw': '找不到該復盤紀錄。' },
  '해당 복기 기록이 삭제되었거나 찾을 수 없습니다.': {
    ja: '該当する解析履歴は削除されたか見つかりません。',
    en: 'That review record was deleted or could not be found.',
    'zh-tw': '該復盤紀錄已刪除或無法找到。',
  },
  '이 브라우저 로컬 저장소에 해당 복기 기록이 없습니다.': {
    ja: 'このブラウザのローカル領域に該当する解析履歴がありません。',
    en: 'That review is not present in this browser’s local storage.',
    'zh-tw': '此瀏覽器的本地儲存空間中找不到該復盤紀錄。',
  },
  '클라우드와 최신 상태입니다.': { ja: 'クラウドと最新状態です。', en: 'Already up to date with cloud.', 'zh-tw': '已與雲端保持最新狀態。' },
  '로그아웃되었습니다. 로컬 데이터는 그대로 유지됩니다.': {
    ja: 'ログアウトしました。ローカルデータはそのまま保持されます。',
    en: 'Signed out. Your local data remains intact.',
    'zh-tw': '已登出。本地資料將完整保留。',
  },
  '모든 기기에서 로그아웃되었습니다. 로컬 데이터는 그대로 유지됩니다.': {
    ja: '全端末からログアウトしました。ローカルデータはそのまま保持されます。',
    en: 'Signed out from all devices. Your local data remains intact.',
    'zh-tw': '已從所有裝置登出。本地資料將完整保留。',
  },
  '닉네임을 기본값으로 되돌렸습니다.': { ja: 'ニックネームを既定に戻しました。', en: 'Display name reset to default.', 'zh-tw': '已將暱稱重設為預設值。' },
  '4인마작 메인 모델: 자동': { ja: '四麻メインモデル: 自動', en: '4P Primary Model: Auto', 'zh-tw': '四人麻將主模型：自動' },
  '3인마작 메인 모델: 자동': { ja: '三麻メインモデル: 自動', en: '3P Primary Model: Auto', 'zh-tw': '三人麻將主模型：自動' },
  '표시 계정명을 자동(등록 닉네임 우선)으로 설정했습니다.': {
    ja: '表示アカウント名を自動（登録ニックネーム優先）に設定しました。',
    en: 'Display name set to Auto (registered nickname first).',
    'zh-tw': '顯示名稱已設為自動（優先使用已登錄暱稱）。',
  },
  '표시 계정명을 자동(등록 닉네임 우선)으로 되돌렸습니다.': {
    ja: '表示アカウント名を自動（登録ニックネーム優先）に戻しました。',
    en: 'Display name reset to Auto (registered nickname first).',
    'zh-tw': '顯示名稱已重設為自動（優先使用已登錄暱稱）。',
  },
  '내 닉네임 대국만 통계에 포함합니다.': { ja: '自分のニックネーム対局のみ統計に含めます。', en: 'Stats now include only your nickname games.', 'zh-tw': '統計已設為僅包含自己暱稱的對局。' },
  '모든 좌석 대국을 통계에 포함합니다.': { ja: '全座席の対局を統計に含めます。', en: 'Stats now include all seats.', 'zh-tw': '統計已設為包含所有座位對局。' },
  '복기 보조 지표를 모두 켰습니다.': { ja: '解析の補助指標をすべてオンにしました。', en: 'All review HUD indicators enabled.', 'zh-tw': '已開啟所有復盤輔助指標。' },
  '복기 보조 지표를 모두 껐습니다. (추천율만 표시)': {
    ja: '解析の補助指標をすべてオフにしました（推奨率のみ表示）。',
    en: 'All review HUD indicators disabled (policy only).',
    'zh-tw': '已關閉所有復盤輔助指標（僅顯示推薦率）。',
  },
  '판정·악수 배지·추천율 차 표시를 켰습니다.': { ja: '判定・悪手バッジ・推奨率差表示をオンにしました。', en: 'Verdict & blunder badges enabled.', 'zh-tw': '已開啟判定・惡手徽章・推薦率差顯示。' },
  '판정·악수 배지·추천율 차 표시를 껐습니다.': { ja: '判定・悪手バッジ・推奨率差表示をオフにしました。', en: 'Verdict & blunder badges disabled.', 'zh-tw': '已關閉判定・惡手徽章・推薦率差顯示。' },
  '방총률 표시를 켰습니다.': { ja: '放銃率表示をオンにしました。', en: 'Deal-in rate display enabled.', 'zh-tw': '已開啟放銃率顯示。' },
  '방총률 표시를 껐습니다.': { ja: '放銃率表示をオフにしました。', en: 'Deal-in rate display disabled.', 'zh-tw': '已關閉放銃率顯示。' },
  '기대타점(예상 실점) 표시를 켰습니다.': { ja: '期待打点（予想失点）表示をオンにしました。', en: 'Expected deal-in points enabled.', 'zh-tw': '已開啟預期失點顯示。' },
  '기대타점(예상 실점) 표시를 껐습니다.': { ja: '期待打点（予想失点）表示をオフにしました。', en: 'Expected deal-in points disabled.', 'zh-tw': '已關閉預期失點顯示。' },
  '텐파이율 표시를 켰습니다.': { ja: '聴牌率表示をオンにしました。', en: 'Tenpai probability display enabled.', 'zh-tw': '已開啟聽牌率顯示。' },
  '텐파이율 표시를 껐습니다.': { ja: '聴牌率表示をオフにしました。', en: 'Tenpai probability display disabled.', 'zh-tw': '已關閉聽牌率顯示。' },
  '기댓값(E[V]·손실) 표시를 켰습니다.': { ja: '期待値(E[V]・損失)表示をオンにしました。', en: 'E[V] & loss display enabled.', 'zh-tw': '已開啟期望值與損失顯示。' },
  '기댓값(E[V]·손실) 표시를 껐습니다.': { ja: '期待値(E[V]・損失)表示をオフにしました。', en: 'E[V] & loss display disabled.', 'zh-tw': '已關閉期望值與損失顯示。' },
  'Miai 수비 패널을 기본 표시합니다.': { ja: 'Miai 守備パネルを既定表示にしました。', en: 'Miai defense panel enabled by default.', 'zh-tw': '已將 Miai 防守面板設為預設顯示。' },
  'Miai 수비 패널을 기본 숨김으로 설정했습니다.': { ja: 'Miai 守備パネルを既定非表示にしました。', en: 'Miai defense panel hidden by default.', 'zh-tw': '已將 Miai 防守面板設為預設隱藏。' },
  'Miai 공격 패널을 기본 표시합니다.': { ja: 'Miai 攻撃パネルを既定表示にしました。', en: 'Miai offense panel enabled by default.', 'zh-tw': '已將 Miai 進攻面板設為預設顯示。' },
  'Miai 공격 패널을 기본 숨김으로 설정했습니다.': { ja: 'Miai 攻撃パネルを既定非表示にしました。', en: 'Miai offense panel hidden by default.', 'zh-tw': '已將 Miai 進攻面板設為預設隱藏。' },
  '수비·공격 버튼을 반투명 팝업 모드로 설정했습니다.': { ja: '守備・攻撃ボタンを半透明ポップアップモードに設定しました。', en: 'Defense/offense buttons set to overlay mode.', 'zh-tw': '防守・進攻按鈕已設為半透明彈窗模式。' },
  '수비·공격 버튼을 고정 패널 전환 모드로 설정했습니다.': { ja: '守備・攻撃ボタンを固定パネル切替モードに設定しました。', en: 'Defense/offense buttons set to side-panel toggle mode.', 'zh-tw': '防守・進攻按鈕已設為固定面板切換模式。' },
  '최신 버전 확인 중…': { ja: '最新バージョンを確認中…', en: 'Checking for updates…', 'zh-tw': '正在檢查最新版本…' },
  '백그라운드에서 업데이트를 계속 다운로드합니다.': {
    ja: 'バックグラウンドで更新のダウンロードを継続します。',
    en: 'Update download will continue in the background.',
    'zh-tw': '將在背景繼續下載更新。',
  },
  '대국 패보를 불러왔습니다. 복기할 모델을 선택해 시작하세요.': {
    ja: '対局牌譜を読み込みました。解析するモデルを選んで開始してください。',
    en: 'Match paipu loaded. Select models to start review.',
    'zh-tw': '已載入對局牌譜，請選擇模型開始復盤。',
  },
  '클립보드 복사에 실패했습니다.': { ja: 'クリップボードへのコピーに失敗しました。', en: 'Failed to copy to clipboard.', 'zh-tw': '複製到剪貼簿失敗。' },
  '변환 API 주소를 저장했습니다.': { ja: '変換API URLを保存しました。', en: 'Converter API URL saved.', 'zh-tw': '已儲存轉換 API 網址。' },
  '변환 API 주소를 초기화했습니다.': { ja: '変換API URLをリセットしました。', en: 'Converter API URL reset.', 'zh-tw': '已重設轉換 API 網址。' },
  '먼저 변환 API 주소를 입력해 주세요.': { ja: '先に変換API URLを入力してください。', en: 'Please enter a converter API URL first.', 'zh-tw': '請先輸入轉換 API 網址。' },
  '연결 확인 중…': { ja: '接続確認中…', en: 'Checking connection…', 'zh-tw': '檢查連線中…' },
  '연결 실패': { ja: '接続失敗', en: 'Connection failed', 'zh-tw': '連線失敗' },
  '완료 알림이 활성화되었습니다. 복기가 끝나면 알려드립니다.': {
    ja: '完了通知が有効になりました。解析が終わるとお知らせします。',
    en: 'Completion alerts enabled. You will be notified when done.',
    'zh-tw': '已完成開啟通知，復盤結束時將提醒您。',
  },
  '브라우저 알림 권한이 거부되었습니다. 브라우저 설정에서 변경할 수 있습니다.': {
    ja: 'ブラウザの通知権限が拒否されました。ブラウザ設定から変更できます。',
    en: 'Notification permission denied. You can change this in browser settings.',
    'zh-tw': '瀏覽器通知權限已遭拒絕，可於瀏覽器設定中更改。',
  },
  '먼저 변환 API 주소를 입력해 저장해 주세요.': {
    ja: '先に変換API URLを入力して保存してください。',
    en: 'Enter and save a converter API URL first.',
    'zh-tw': '請先輸入並儲存轉換 API 網址。',
  },
  '변환 서버에 요청 중…': { ja: '変換サーバーへリクエスト中…', en: 'Requesting converter server…', 'zh-tw': '正在向轉換伺服器請求…' },
  '패보 변환을 취소했습니다.': { ja: '牌譜変換をキャンセルしました。', en: 'Paipu conversion canceled.', 'zh-tw': '已取消牌譜轉換。' },
  '패보 내용이 비어 있습니다.': { ja: '牌譜データが空です。', en: 'Paipu content is empty.', 'zh-tw': '牌譜內容為空。' },
  '저장된 복기 결과를 불러왔습니다.': { ja: '保存済みの解析結果を読み込みました。', en: 'Loaded saved review result.', 'zh-tw': '已載入儲存的復盤結果。' },
  '복기할 로컬 모델을 1개 이상 선택해 주세요.': {
    ja: '解析するローカルモデルを1つ以上選択してください。',
    en: 'Please select at least one local model to run.',
    'zh-tw': '請至少選擇 1 個本地模型進行復盤。',
  },
  '브라우저 저장소에서 모델 읽는 중…': {
    ja: 'ブラウザ領域からモデルを読み込み中…',
    en: 'Loading model from browser storage…',
    'zh-tw': '正從瀏覽器儲存空間讀取模型…',
  },
  '복기 시작 · 다른 탭이나 백그라운드에서도 계속 진행됩니다.': {
    ja: '解析開始・別タブやバックグラウンドでも継続されます。',
    en: 'Review started · Continues running in other tabs or background.',
    'zh-tw': '復盤開始・切換分頁或於背景仍會持續執行。',
  },
  '복기 통계 집계 중…': { ja: '解析統計を集計中…', en: 'Aggregating review statistics…', 'zh-tw': '彙整復盤統計中…' },
  '저장된 퀴즈 진행 기록을 삭제했습니다.': { ja: '保存されたクイズ進行記録を削除しました。', en: 'Saved quiz progress cleared.', 'zh-tw': '已刪除儲存的測驗進度。' },
  '퀴즈 점수를 초기화했습니다.': { ja: 'クイズスコアをリセットしました。', en: 'Quiz stats reset.', 'zh-tw': '已重設測驗分數。' },
  '조건에 맞는 문제가 없습니다.': { ja: '条件に一致する問題がありません。', en: 'No questions match these filters.', 'zh-tw': '沒有符合條件的題目。' },
  '실시간 평가에 사용할 로컬 모델이 없습니다.': {
    ja: 'リアルタイム評価に使用できるローカルモデルがありません。',
    en: 'No local model available for live coach.',
    'zh-tw': '沒有可用於即時評分的本地模型。',
  },
  '완료된 국이 1국 이상 있어야 복기할 수 있습니다.': {
    ja: '完了した局が1局以上ないと解析できません。',
    en: 'Complete at least 1 round before reviewing.',
    'zh-tw': '至少需要完成 1 局才能進行復盤。',
  },
  '저장할 완료된 국 기록이 아직 없습니다.': {
    ja: '保存できる完了局の記録がまだありません。',
    en: 'No completed rounds to save yet.',
    'zh-tw': '尚無可儲存的已完成局紀錄。',
  },
  '로그인 세션이 만료되었습니다. 다시 로그인해 주세요.': {
    ja: 'ログインセッションの有効期限が切れました。再度ログインしてください。',
    en: 'Sign-in session expired. Please sign in again.',
    'zh-tw': '登入工作階段已過期，請重新登入。',
  },

  // ---- App / Home / Onboarding / iOS PWA / Feedback ----
  '확인': { ja: '確認', en: 'OK', 'zh-tw': '確認' },
  'iOS 홈 화면 앱': { ja: 'iOS ホーム画面アプリ', en: 'iOS Home Screen App', 'zh-tw': 'iOS 主畫面應用程式' },
  '아이폰에서도 앱처럼 바로 열 수 있어요': {
    ja: 'iPhone でもアプリのようにすぐ開けます',
    en: 'Open like a native app on iPhone & iPad',
    'zh-tw': '在 iPhone 上也能像 App 一樣快速開啟',
  },
  'Safari 공유 메뉴에서 홈 화면에 추가해 보세요.': {
    ja: 'Safari の共有メニューからホーム画面に追加してみてください。',
    en: 'Add to your Home Screen from Safari’s Share menu.',
    'zh-tw': '從 Safari 分享選單加入主畫面即可使用。',
  },
  '방법 보기': { ja: '手順を見る', en: 'How to Add', 'zh-tw': '查看教學' },
  '사용 가이드': { ja: '使い方ガイド', en: 'Guide', 'zh-tw': '使用指南' },
  '샘플 체험': { ja: 'サンプル体験', en: 'Try Sample', 'zh-tw': '體驗範例' },
  '대국 선택': { ja: '対局を選択', en: 'Select Games', 'zh-tw': '選擇對局' },
  '선택 해제': { ja: '選択解除', en: 'Clear Selection', 'zh-tw': '取消選取' },
  '앱 다운로드 및 설치': { ja: 'アプリのダウンロードとインストール', en: 'Download & Install App', 'zh-tw': '下載與安裝應用程式' },
  '다운로드 경고가 뜰 때 해결 방법': {
    ja: 'ダウンロード警告が出たときの対処法',
    en: 'How to bypass browser download warnings',
    'zh-tw': '出現下載警告時的解決方法',
  },
  'Windows 다운로드 경고 안내': {
    ja: 'Windows ダウンロード警告のご案内',
    en: 'Windows Download Warning Guide',
    'zh-tw': 'Windows 下載警告說明',
  },
  '아이폰·아이패드에서 홈 화면 앱으로 설치하는 방법을 안내해요': {
    ja: 'iPhone・iPad のホーム画面にアプリとして追加する手順を案内します',
    en: 'Shows how to add paipu-review to your iPhone or iPad Home Screen',
    'zh-tw': '說明如何在 iPhone／iPad 將本站加入主畫面作為 App 使用',
  },
  '안내 닫기': { ja: '案内を閉じる', en: 'Dismiss', 'zh-tw': '關閉提示' },
  '출제할 대국 선택': { ja: '出題する対局を選択', en: 'Choose games for quiz', 'zh-tw': '選擇要出題的對局' },
  '무료 · 기기 내 바로 분석': { ja: '無料・端末内で即座に解析', en: 'Free · Instant On-Device Analysis', 'zh-tw': '免費・裝置端即時分析' },
  '처음이신가요? 3단계로 바로 복기해요': {
    ja: '初めてですか？ 3ステップですぐ検討できます',
    en: 'New here? Start reviewing in 3 steps',
    'zh-tw': '初次使用嗎？只要 3 步驟立即開始復盤',
  },
  '4인·3인 마작 패보': { ja: '四麻・三麻の牌譜', en: '4P & 3P Mahjong logs', 'zh-tw': '四人與三人麻將牌譜' },
  'AI 모델 한 번만 받기': { ja: 'AIモデルを一度だけダウンロード', en: 'Download an AI model once', 'zh-tw': '僅需下載一次 AI 模型' },
  '로컬 모델 관리에서 원하는 AI를 한 번 받아두면, 다음부터는 인터넷이 없어도 바로 복기할 수 있어요.': {
    ja: 'ローカルモデル管理で好きなAIを一度入れておけば、次からはオフラインでもすぐ検討できます。',
    en: 'Download your preferred AI once in Models, then review games anytime—even offline.',
    'zh-tw': '在本地模型中下載一次想要的 AI 後，之後就算沒有網路也能直接復盤。',
  },
  '패보 링크 붙여넣기 또는 파일 올리기': {
    ja: '牌譜リンクを貼り付け、またはファイルを選択',
    en: 'Paste a log URL or drop a file',
    'zh-tw': '貼上牌譜連結或匯入檔案',
  },
  '복기 · 악수 퀴즈 · AI 대국까지 한 번에': {
    ja: '検討・悪手クイズ・AI対局までこれ一つで',
    en: 'Review, Blunder Quiz & AI Play all in one',
    'zh-tw': '復盤、惡手測驗、AI 對局一次完成',
  },
  '국면별 추천율과 방총 위험을 확인하고, 자주 틀린 악수만 모아 퀴즈로 복습하거나 이미지로 공유해 보세요.': {
    ja: '局面ごとの推奨率や放銃リスクを確認し、よく間違える悪手だけを集めてクイズで復習したり画像で共有できます。',
    en: 'Inspect move probabilities and deal-in risk, practice your mistakes in Quiz mode, or export What-to-Discard images.',
    'zh-tw': '檢視各局面推薦機率與放銃風險，將常犯惡手整理成測驗複習，或匯出何切圖片分享。',
  },
  '아이폰·아이패드에서 앱처럼 쓰는 법': {
    ja: 'iPhone・iPad でアプリのように使う方法',
    en: 'Use like an app on iPhone & iPad',
    'zh-tw': '在 iPhone／iPad 上像 App 一樣使用',
  },
  'Safari에서 공유 버튼을 누르고': {
    ja: 'Safari の共有ボタンをタップし、',
    en: 'Tap the Share button in Safari and choose ',
    'zh-tw': '在 Safari 點擊分享按鈕並選擇',
  },
  '홈 화면에 추가': { ja: 'ホーム画面に追加', en: 'Add to Home Screen', 'zh-tw': '加入主畫面' },
  '를 선택하면 전체화면 앱처럼 바로 열 수 있어요.': {
    ja: 'を選ぶと全画面アプリのようにすぐ開けます。',
    en: ' to launch it full-screen like an app.',
    'zh-tw': '即可像全螢幕 App 一樣開啟。',
  },
  'AI 모델 받으러 가기': { ja: 'AIモデルを入手する', en: 'Get AI Models', 'zh-tw': '前往下載 AI 模型' },
  '바로 시작하기': { ja: 'すぐ始める', en: 'Get Started', 'zh-tw': '立即開始' },
  '아이폰 · 아이패드': { ja: 'iPhone · iPad', en: 'iPhone · iPad', 'zh-tw': 'iPhone · iPad' },
  '홈 화면에 추가해 앱처럼 쓰기': {
    ja: 'ホーム画面に追加してアプリのように使う',
    en: 'Add to Home Screen',
    'zh-tw': '加入主畫面當作 App 使用',
  },
  '앱스토어 설치 없이도 Safari에서 홈 화면에 추가해 두면, 주소창 없는 전체화면 앱처럼 바로 열 수 있어요.': {
    ja: 'App Store から入れなくても、Safari でホーム画面に追加しておけばアドレスバーなしの全画面アプリとして開けます。',
    en: 'No App Store needed—add this site from Safari to open it full-screen without an address bar.',
    'zh-tw': '無須透過 App Store 安裝，只要從 Safari 加入主畫面就能以無網址列的全螢幕 App 開啟。',
  },
  'Safari로 이 페이지 열기': { ja: 'Safari でこのページを開く', en: 'Open this page in Safari', 'zh-tw': '使用 Safari 開啟此頁面' },
  '카카오톡이나 디스코드 안에서 열렸다면, 아래 메뉴에서': {
    ja: 'LINE や Discord などのアプリ内ブラウザで開いた場合は、メニューから',
    en: 'If opened inside another app, tap ',
    'zh-tw': '若是在其他 App 內建瀏覽器開啟，請先點選下方選單的',
  },
  'Safari로 열기': { ja: 'Safari で開く', en: 'Open in Safari', 'zh-tw': '在 Safari 中開啟' },
  '를 먼저 눌러 주세요.': { ja: 'を先に選んでください。', en: ' first.', 'zh-tw': '。' },
  '공유 버튼 누르기': { ja: '共有ボタンをタップ', en: 'Tap the Share button', 'zh-tw': '點擊分享按鈕' },
  '아이폰은 화면 맨 아래 가운데, 아이패드는 주소창 오른쪽에 있는': {
    ja: 'iPhone は画面下の中央、iPad はアドレスバー右側の',
    en: 'Tap the ',
    'zh-tw': '點擊 iPhone 畫面正下方或 iPad 網址列右側的',
  },
  '공유 아이콘': { ja: '共有アイコン', en: 'Share icon', 'zh-tw': '分享圖示' },
  '을 눌러 주세요.': { ja: 'をタップしてください。', en: ' (bottom center on iPhone, top-right on iPad).', 'zh-tw': '。' },
  '홈 화면에 추가 선택하기': { ja: '「ホーム画面に追加」を選ぶ', en: 'Select Add to Home Screen', 'zh-tw': '選擇加入主畫面' },
  '메뉴에서': { ja: 'メニューから', en: 'Choose ', 'zh-tw': '在選單中點選' },
  '를 누르고 오른쪽 위 추가를 선택하면 끝나요.': {
    ja: 'をタップし、右上の「追加」を押せば完了です。',
    en: ', then tap Add in the top-right corner.',
    'zh-tw': '並點擊右上角「加入」即完成。',
  },
  '알겠어요': { ja: 'わかりました', en: 'Got it', 'zh-tw': '知道了' },
  '아이폰·아이패드 홈 화면 추가 안내': {
    ja: 'iPhone・iPad ホーム画面追加ガイド',
    en: 'iPhone & iPad Home Screen Guide',
    'zh-tw': 'iPhone／iPad 加入主畫面教學',
  },
  '지금은 바로 전송 서버가 연결되어 있지 않아요. 아래 외부 채널로 편하게 보내 주세요.': {
    ja: '現在直接送信サーバーに接続できません。下の外部窓口からお気軽にご連絡ください。',
    en: 'Direct submission is currently offline. Please reach out via the channels below.',
    'zh-tw': '目前尚未連線至直接傳送伺服器，請透過下方外部管道與我們聯繫。',
  },
  '문의 유형': { ja: 'お問い合わせ種別', en: 'Category', 'zh-tw': '回報類型' },
  '샘플 패보 체험 화면을 열었어요.': {
    ja: 'サンプル牌譜の体験画面を開きました。',
    en: 'Opened the interactive sample review.',
    'zh-tw': '已開啟範例牌譜體驗畫面。',
  },

  // ---- Account / Settings / Display / Colors / Backup ----
  '계정 영구 삭제': { ja: 'アカウントを完全削除', en: 'Delete Account Permanently', 'zh-tw': '永久刪除帳號' },
  '버블 띄우기': { ja: 'バブルを表示', en: 'Show Bubble', 'zh-tw': '顯示懸浮球' },
  '스토어에서 최신 버전으로 자동 업데이트돼요.': {
    ja: 'ストアから最新バージョンへ自動更新されます。',
    en: 'Updates automatically via the store.',
    'zh-tw': '將透過商店自動更新至最新版本。',
  },
  '해상도 · 화면 비율': { ja: '解像度・アスペクト比', en: 'Resolution & Aspect Ratio', 'zh-tw': '解析度與畫面比例' },
  '화면 비율 고정': { ja: 'アスペクト比を固定', en: 'Lock Aspect Ratio', 'zh-tw': '鎖定畫面比例' },
  '체크하면 창 크기를 드래그해 조절할 때 선택한 화면 비율(16:9 · 16:10 · 4:3 · 21:9 · 1:1)이 유지됩니다.': {
    ja: 'オンにすると、ウィンドウ枠をドラッグしてサイズ変更するときも選択した比率（16:9・16:10・4:3・21:9・1:1）を維持します。',
    en: 'Keeps the selected aspect ratio (16:9, 16:10, 4:3, 21:9, 1:1) while resizing the window.',
    'zh-tw': '勾選後，拖曳調整視窗大小時將維持所選比例（16:9・16:10・4:3・21:9・1:1）。',
  },
  '비율 고정': { ja: '比率固定', en: 'Lock Ratio', 'zh-tw': '鎖定比例' },
  'UI 배율': { ja: 'UI倍率', en: 'UI Scale', 'zh-tw': '介面縮放' },
  'UI 배율 고정 (상단바 배율 숨기기 · Ctrl+휠 잠금)': {
    ja: 'UI倍率を固定（上部バーの倍率を隠す・Ctrl+ホイール無効）',
    en: 'Lock UI scale (hide topbar zoom & disable Ctrl+Wheel)',
    'zh-tw': '鎖定介面縮放（隱藏頂部倍率並鎖定 Ctrl+滾輪）',
  },
  '켜면 상단바의 배율 버튼을 숨기고 Ctrl+휠·단축키 확대를 잠급니다.': {
    ja: 'オンにすると上部バーの倍率ボタンを隠し、Ctrl+ホイールやショートカットによる拡縮をロックします。',
    en: 'Hides topbar zoom controls and locks Ctrl+Wheel / keyboard zoom shortcuts.',
    'zh-tw': '開啟後隱藏頂部倍率按鈕，並鎖定 Ctrl+滾輪與快捷鍵縮放。',
  },
  '게임 · 탁(Room)별 Miai 기본 설정': {
    ja: '対局・卓ごとの Miai 既定設定',
    en: 'Default Miai Settings by Room',
    'zh-tw': '依對局與場別的 Miai 預設設定',
  },
  '화면 테마': { ja: '画面テーマ', en: 'Theme', 'zh-tw': '畫面主題' },
  '테마 모드': { ja: 'テーマモード', en: 'Theme Mode', 'zh-tw': '主題模式' },
  '라이트': { ja: 'ライト', en: 'Light', 'zh-tw': '淺色' },
  '다크': { ja: 'ダーク', en: 'Dark', 'zh-tw': '深色' },
  '시스템 설정': { ja: 'システム設定', en: 'System', 'zh-tw': '跟隨系統' },
  'AI 모델 색상': { ja: 'AIモデル配色', en: 'AI Model Colors', 'zh-tw': 'AI 模型配色' },
  '기본값으로 되돌리기': { ja: 'デフォルトに戻す', en: 'Reset to Defaults', 'zh-tw': '重設為預設值' },
  'Miai 바 스타일': { ja: 'Miai バー表示スタイル', en: 'Miai Bar Style', 'zh-tw': 'Miai 機率條樣式' },
  '바가 낮을 때도 잘 보이도록 고유색 비중을 높였으며, 그라데이션 비율이나 단색 여부를 직접 조절할 수 있어요.': {
    ja: '低いバーでも見分けやすいよう固有色の比率を高めており、グラデーション比率や単色表示を自由に調整できます。',
    en: 'Boosts each model’s accent color for short bars; adjust gradient blend or switch to solid colors below.',
    'zh-tw': '提高各模型專屬色的比例讓短條也清晰易辨，並可自由微調漸層比例或改為純色顯示。',
  },
  '핑크 그라데이션': { ja: 'ピンクグラデーション', en: 'Pink Gradient', 'zh-tw': '粉色漸層' },
  '고유색 단색': { ja: '固有色（単色）', en: 'Solid Accent', 'zh-tw': '專屬純色' },
  '핑크 비율': { ja: 'ピンク比率', en: 'Pink Ratio', 'zh-tw': '粉色比例' },
  '전환 부드러움': { ja: 'グラデーションの滑らかさ', en: 'Blend Smoothness', 'zh-tw': '漸層柔和度' },
  '내 기기 데이터 백업 · 복원': {
    ja: 'ローカルデータのバックアップ・復元',
    en: 'Local Data Backup & Restore',
    'zh-tw': '本機資料備份與還原',
  },
  '백업 파일 저장': { ja: 'バックアップを保存', en: 'Export Backup', 'zh-tw': '匯出備份檔' },
  '백업 파일 불러오기': { ja: 'バックアップを読み込む', en: 'Import Backup', 'zh-tw': '匯入備份檔' },
  '서버의 클라우드 계정 및 동기화 데이터를 즉시 영구 삭제합니다': {
    ja: 'サーバー上のクラウドアカウントおよび同期データを即座に完全削除します',
    en: 'Permanently deletes your cloud account and synced data from the server immediately',
    'zh-tw': '立即永久刪除伺服器上的雲端帳號與所有同步資料',
  },
  '고정할 화면 비율': { ja: '固定するアスペクト比', en: 'Aspect ratio to lock', 'zh-tw': '要鎖定的畫面比例' },
  'UI 배율 미세 조절': { ja: 'UI倍率の微調整', en: 'Fine-tune UI scale', 'zh-tw': '微調介面縮放倍率' },
  '인원별 Miai 설정': { ja: '人数別の Miai 設定', en: 'Miai settings by player count', 'zh-tw': '依人數設定 Miai' },
  '화면 테마 선택': { ja: '画面テーマを選択', en: 'Select display theme', 'zh-tw': '選擇畫面主題' },
  'AI 색상 미리보기 (높은 바 / 낮은 바)': {
    ja: 'AI配色プレビュー（高いバー / 低いバー）',
    en: 'AI color preview (tall bar / short bar)',
    'zh-tw': 'AI 配色預覽（長條 / 短條）',
  },
  '겹치지 않는 색상 자동 추천': {
    ja: '被らない色を自動おすすめ',
    en: 'Auto-pick distinct color',
    'zh-tw': '自動推薦不重複顏色',
  },
  '설정 분류': { ja: '設定カテゴリ', en: 'Settings Sections', 'zh-tw': '設定分類' },

  // ---- Models / Custom ONNX / GitHub ----
  '커스텀 ONNX': { ja: 'カスタム ONNX', en: 'Custom ONNX', 'zh-tw': '自訂 ONNX' },
  '직접 모델 올리기 · GitHub 주소로 찾기 · 자작 AI 등록': {
    ja: 'モデル手動登録・GitHub URL検索・自作AI追加',
    en: 'Upload Models · Import from GitHub · Register Custom AI',
    'zh-tw': '手動匯入模型・GitHub 搜尋・登錄自製 AI',
  },
  '직접 만든 ONNX AI': { ja: '自作 ONNX AI', en: 'Custom ONNX AI', 'zh-tw': '自製 ONNX AI' },
  '파일 · ZIP 선택': { ja: 'ファイル・ZIP を選択', en: 'Choose Files / ZIP', 'zh-tw': '選擇檔案或 ZIP' },
  'paipu-review 처음 사용 가이드': {
    ja: 'paipu-review はじめてガイド',
    en: 'paipu-review Quick Start Guide',
    'zh-tw': 'paipu-review 新手入門指南',
  },
  '라이트 모드': { ja: 'ライトモード', en: 'Light mode', 'zh-tw': '淺色模式' },
  '다크 모드': { ja: 'ダークモード', en: 'Dark mode', 'zh-tw': '深色模式' },
  '로컬 모델 관리': { ja: 'ローカルモデル管理', en: 'Local Models', 'zh-tw': '本地模型管理' },
  '모델 파일이나 ZIP, 폴더를 여기에 끌어다 놓아 주세요': {
    ja: 'モデルファイル・ZIP・フォルダをここにドロップ',
    en: 'Drop model files, a ZIP archive, or a folder here',
    'zh-tw': '將模型檔案、ZIP 或資料夾拖曳至此',
  },
  '모델 찾기': { ja: 'モデルを探す', en: 'Find Models', 'zh-tw': '搜尋模型' },
  '버림패 추가': { ja: '捨て牌を追加', en: 'Add Discard', 'zh-tw': '新增捨牌' },
  '빈 국면': { ja: '空の局面', en: 'Blank Board', 'zh-tw': '空白局面' },
  '자동 복원된 국면': { ja: '自動復元された局面', en: 'Auto-restored Board', 'zh-tw': '自動還原的局面' },
  '클릭: 선택/교체': { ja: 'クリック: 選択/置換', en: 'Click: Select/Replace', 'zh-tw': '點擊：選取/替換' },
  '우클릭: 삭제': { ja: '右クリック: 削除', en: 'Right-click: Delete', 'zh-tw': '右鍵：刪除' },
  '더블클릭: 버리기': { ja: 'ダブルクリック: 打牌', en: 'Double-click: Discard', 'zh-tw': '雙擊：打出' },
  '우클릭: 전환': { ja: '右クリック: 切替', en: 'Right-click: Toggle', 'zh-tw': '右鍵：切換' },
  '더블클릭: 되감기': { ja: 'ダブルクリック: 巻き戻し', en: 'Double-click: Rewind', 'zh-tw': '雙擊：倒回' },
  쯔모패: { ja: 'ツモ牌', en: 'Drawn', 'zh-tw': '摸牌' },
  베이지: { ja: 'ベージュ', en: 'Beige', 'zh-tw': '米白' },
  스카이: { ja: 'スカイ', en: 'Sky', 'zh-tw': '天藍' },
  그린: { ja: 'グリーン', en: 'Green', 'zh-tw': '綠毯' },
  네이비: { ja: 'ネイビー', en: 'Navy', 'zh-tw': '深藍' },
  차콜: { ja: 'チャコール', en: 'Charcoal', 'zh-tw': '炭灰' },
  로즈: { ja: 'ローズ', en: 'Rose', 'zh-tw': '玫瑰' },
  황금: { ja: 'ゴールド', en: 'Gold', 'zh-tw': '金黃' },
  비취: { ja: 'ヒスイ', en: 'Jade', 'zh-tw': '翡翠' },
  코발트: { ja: 'コバルト', en: 'Cobalt', 'zh-tw': '鈷藍' },
  진홍: { ja: 'クリムゾン', en: 'Crimson', 'zh-tw': '深紅' },
  슬레이트: { ja: 'スレート', en: 'Slate', 'zh-tw': '石板灰' },
  'GitHub 주소로 모델 찾기': { ja: 'GitHub URL からモデルを探す', en: 'Find Models from GitHub URL', 'zh-tw': '從 GitHub 網址搜尋模型' },
  '저장소나 릴리스 주소를 넣으면 받을 수 있는 모델을 찾아줘요': {
    ja: 'リポジトリやリリースのURLを入れると対応モデルを探します',
    en: 'Paste a repository or release URL to discover compatible model files',
    'zh-tw': '輸入儲存庫或 Release 網址即可自動搜尋可下載的模型檔案',
  },
  '올릴 수 있는 모델 안내': { ja: '対応モデル形式の案内', en: 'Supported Model Formats', 'zh-tw': '支援的模型格式說明' },
  '파일. 구버전과 새 버전 모두 바로 쓸 수 있어요.': {
    ja: 'ファイル。旧版・新版どちらもそのまま使えます。',
    en: ' files (both legacy and newer versions work right away).',
    'zh-tw': '檔案，舊版與新版皆可直接匯入使用。',
  },
  '과': { ja: 'と', en: ' and ', 'zh-tw': '與' },
  '이 들어있는 ZIP이나 폴더를 그대로 올려 주세요.': {
    ja: 'が入った ZIP またはフォルダをそのまま選択してください。',
    en: ' inside a ZIP archive or folder.',
    'zh-tw': '的 ZIP 壓縮檔或資料夾直接匯入。',
  },
  '파일이나 그 파일이 들어있는 ZIP을 올려 주세요.': {
    ja: 'ファイル、またはそれを含む ZIP を選択してください。',
    en: ' file or a ZIP archive containing it.',
    'zh-tw': '檔案或包含該檔案的 ZIP 壓縮檔。',
  },
  '직접 만든 AI': { ja: '自作 AI', en: 'Custom AI', 'zh-tw': '自製 AI' },
  '규격의': { ja: '仕様の', en: ' format ', 'zh-tw': '規格的' },
  '파일이나 ZIP을 올리면, 내 기기 안에서만 안전하게 실행되고 복기 색상도 자동으로 맞춰드려요.': {
    ja: 'ファイルや ZIP を登録すると、端末内だけで安全に実行され、検討カラーも自動で割り当てられます。',
    en: ' file or ZIP—runs safely on-device with an automatically assigned review color.',
    'zh-tw': '檔案或 ZIP，全程於本機安全執行並自動配對專屬復盤顏色。',
  },
  '사진 인식 모델 (오프라인 국면 제작)': {
    ja: '写真認識モデル（オフライン局面作成）',
    en: 'Photo Vision Model (Offline Board Studio)',
    'zh-tw': '照片辨識模型（離線局面製作）',
  },
  '확인 중…': { ja: '確認中…', en: 'Checking…', 'zh-tw': '確認中…' },
  '파일 받기': { ja: 'ファイルを取得', en: 'Download File', 'zh-tw': '下載檔案' },
  'ONNX · 로컬': { ja: 'ONNX · ローカル', en: 'ONNX · Local', 'zh-tw': 'ONNX · 本地' },
  '커스텀': { ja: 'カスタム', en: 'Custom', 'zh-tw': '自訂' },
  '복기 추천 색상': { ja: '検討おすすめカラー', en: 'Recommended color', 'zh-tw': '推薦復盤配色' },
  '오류 메시지 닫기': { ja: 'エラーメッセージを閉じる', en: 'Dismiss error', 'zh-tw': '關閉錯誤訊息' },
  '예: nanomena/mikiri 또는 GitHub 릴리스 주소 붙여넣기': {
    ja: '例: nanomena/mikiri または GitHub リリースURLを貼り付け',
    en: 'e.g. nanomena/mikiri or paste a GitHub release URL',
    'zh-tw': '例：nanomena/mikiri 或貼上 GitHub Release 網址',
  },
  '파일을 내려받아 위 드롭존에 올려주세요': {
    ja: 'ファイルをダウンロードして上のドロップ領域に入れてください',
    en: 'Download the file and drop it into the upload area above',
    'zh-tw': '請下載檔案並拖曳至上方匯入區',
  },
  '직접 .onnx 모델 파일 올리기 (커스텀 파인튜닝 모델 지원)': {
    ja: '.onnx モデルファイルを手動登録（カスタム微調整モデル対応）',
    en: 'Upload a local .onnx model file (custom fine-tuned models supported)',
    'zh-tw': '手動匯入 .onnx 模型檔案（支援自訂微調模型）',
  },
  'GitHub 저장소 열기': { ja: 'GitHub リポジトリを開く', en: 'Open GitHub repository', 'zh-tw': '開啟 GitHub 儲存庫' },

  // ---- Photo Import Modal & Vision ----
  '준비 완료': { ja: '準備完了', en: 'Ready', 'zh-tw': '準備完成' },
  '최초 1회만 내려받으면 브라우저 로컬에서 오프라인으로 동작합니다.': {
    ja: '初回に一度ダウンロードすれば、ブラウザ内でオフライン動作します。',
    en: 'Download once to run completely offline inside your browser.',
    'zh-tw': '首次下載後即可於瀏覽器本地離線執行。',
  },
  '이전': { ja: '前へ', en: 'Prev', 'zh-tw': '上一個' },
  '다음': { ja: '次へ', en: 'Next', 'zh-tw': '下一個' },
  'AI 추천 후보를 탭하거나 아래에서 직접 고르세요': {
    ja: 'AI候補をタップするか、下から直接選んでください',
    en: 'Tap an AI candidate or pick the tile below',
    'zh-tw': '點擊 AI 推薦候選或直接從下方挑選牌種',
  },
  '아래 전체 패 목록에서 선택해 주세요': {
    ja: '下の全牌一覧から選んでください',
    en: 'Choose the correct tile from the list below',
    'zh-tw': '請從下方全部牌種清單中選擇',
  },
  '? 유지하고 넘어가기': { ja: '「？」のまま次へ', en: 'Keep ? & Skip', 'zh-tw': '保留 ? 並跳過' },
  '내 후로': { ja: '自家副露', en: 'My Melds', 'zh-tw': '自家副露' },
  '인식 결과': { ja: '認識結果', en: 'Recognition Result', 'zh-tw': '辨識結果' },
  '도라표시': { ja: 'ドラ表示', en: 'Dora Ind.', 'zh-tw': '寶牌指示' },
  '내 손패': { ja: '自家手牌', en: 'My Hand', 'zh-tw': '自家手牌' },
  '사진으로 국면 만들기': { ja: '写真から局面を作成', en: 'Create Board from Photo', 'zh-tw': '從照片建立局面' },
  '입체 나니키루': { ja: '立体何切る', en: 'Full Table (3D)', 'zh-tw': '立體何切（全桌）' },
  '오프라인 대국 사진 전체에서 손패·도라·4가 버림패를 자동으로 찾아요': {
    ja: '実写の麻雀卓写真全体から手牌・ドラ・4家の捨て牌を自動で認識します',
    en: 'Automatically detects your hand, dora indicator, and all rivers from a full table photo',
    'zh-tw': '從實體牌桌照片自動辨識手牌、寶牌指示牌與四家捨牌',
  },
  '평면 나니키루': { ja: '平面何切る', en: 'Flat Hand Only', 'zh-tw': '平面何切（手牌）' },
  '손패와 도라표시패 영역만 직접 지정하고 바닥은 자동으로 채워요': {
    ja: '手牌とドラ表示牌の枠だけ指定し、他の河は自動で補完します',
    en: 'Frame only your hand and dora indicator; discards are filled automatically',
    'zh-tw': '僅框選手牌與寶牌區域，其餘牌河將自動補齊',
  },
  '오프라인 마작 사진을 올리거나 붙여넣기 (Ctrl+V)': {
    ja: '麻雀卓の写真をアップロードまたは貼り付け (Ctrl+V)',
    en: 'Upload or paste a mahjong photo (Ctrl+V)',
    'zh-tw': '上傳或貼上實體麻將照片 (Ctrl+V)',
  },
  '촬영한 사진은 외부 서버로 전송되지 않고 기기 내에서만 인식됩니다.': {
    ja: '写真は外部サーバーへ送信されず、端末内だけで認識処理されます。',
    en: 'Photos are processed entirely on your device and never uploaded to any server.',
    'zh-tw': '照片僅於您的裝置本地進行辨識，絕不上傳至外部伺服器。',
  },
  '카메라 촬영': { ja: 'カメラで撮影', en: 'Take Photo', 'zh-tw': '相機拍攝' },
  '갤러리 / 파일': { ja: 'ギャラリー / ファイル', en: 'Gallery / File', 'zh-tw': '相簿 / 檔案' },
  '도라 포함': { ja: 'ドラを含む', en: 'Include Dora', 'zh-tw': '包含寶牌' },
  '이동': { ja: '移動', en: 'Pan', 'zh-tw': '移動' },
  '사진 변경': { ja: '写真を変更', en: 'Change Photo', 'zh-tw': '更換照片' },
  '휠·두 손가락 핀치로 확대하고, 파란 박스(손패)·주황 박스(도라)를 맞춘 뒤': {
    ja: 'ホイール・ピンチで拡大し、青枠（手牌）・橙枠（ドラ）を合わせてから',
    en: 'Zoom with wheel or pinch, align the blue (hand) & orange (dora) boxes, then press ',
    'zh-tw': '使用滾輪或雙指縮放，對齊藍框（手牌）與橘框（寶牌）後點擊',
  },
  '패 인식 실행': { ja: '牌認識を実行', en: 'Detect Tiles', 'zh-tw': '執行牌面辨識' },
  '을 누르세요.': { ja: 'を押してください。', en: '.', 'zh-tw': '。' },
  '휠·두 손가락 핀치·더블클릭으로 사진을 확대해 확인할 수 있습니다.': {
    ja: 'ホイール・ピンチ・ダブルクリックで写真を拡大して確認できます。',
    en: 'Use scroll wheel, pinch, or double-click to zoom in and inspect the photo.',
    'zh-tw': '可用滾輪、雙指縮放或雙擊放大檢視照片細節。',
  },
  '규칙': { ja: 'ルール', en: 'Rules', 'zh-tw': '規則' },
  '자풍': { ja: '自風', en: 'Seat', 'zh-tw': '自風' },
  '국': { ja: '局', en: 'Hand', 'zh-tw': '局' },
  '동': { ja: '東', en: 'East', 'zh-tw': '東' },
  '남': { ja: '南', en: 'South', 'zh-tw': '南' },
  '서': { ja: '西', en: 'West', 'zh-tw': '西' },
  '북': { ja: '北', en: 'North', 'zh-tw': '北' },
  '본장': { ja: '本場', en: 'Honba', 'zh-tw': '本場' },
  '순': { ja: '巡', en: 'Turn', 'zh-tw': '巡' },
  '직접 .onnx 파일 불러오기': { ja: '.onnx ファイルを直接読み込む', en: 'Load local .onnx file', 'zh-tw': '直接匯入 .onnx 檔案' },
  '인식 방식 선택': { ja: '認識モード選択', en: 'Select recognition mode', 'zh-tw': '選擇辨識模式' },
  '사진 확대 축소': { ja: '写真の拡大・縮小', en: 'Photo zoom controls', 'zh-tw': '照片縮放控制' },
  '축소': { ja: '縮小', en: 'Zoom out', 'zh-tw': '縮小' },
  '100% 초기화': { ja: '100% にリセット', en: 'Reset to 100%', 'zh-tw': '重設為 100%' },
  '확대': { ja: '拡大', en: 'Zoom in', 'zh-tw': '放大' },
  '확대된 사진 화면 이동 모드 전환': { ja: '拡大写真のパン移動切替', en: 'Toggle pan mode on zoomed photo', 'zh-tw': '切換放大照片平移模式' },
  '장풍 · 국 · 본장': { ja: '場風・局・本場', en: 'Round · Hand · Honba', 'zh-tw': '場風・局・本場' },
  '본장 조절': { ja: '本場調整', en: 'Adjust Honba', 'zh-tw': '調整本場' },
  '본장 감소': { ja: '本場を減らす', en: 'Decrease Honba', 'zh-tw': '減少本場' },
  '본장 수': { ja: '本場数', en: 'Honba count', 'zh-tw': '本場數' },
  '본장 증가': { ja: '本場を増やす', en: 'Increase Honba', 'zh-tw': '增加本場' },
  '순 직접 조절': { ja: '巡目を調整', en: 'Adjust turn number', 'zh-tw': '直接調整巡數' },
  '순 감소': { ja: '巡目を減らす', en: 'Decrease turn', 'zh-tw': '減少巡數' },
  '순 수': { ja: '巡目', en: 'Turn number', 'zh-tw': '巡數' },
  '순 증가': { ja: '巡目を増やす', en: 'Increase turn', 'zh-tw': '增加巡數' },
  '손패 영역': { ja: '手牌エリア', en: 'Hand Area', 'zh-tw': '手牌區域' },
  '도라 영역': { ja: 'ドラエリア', en: 'Dora Area', 'zh-tw': '寶牌區域' },
  '인식 중…': { ja: '認識中…', en: 'Recognizing…', 'zh-tw': '辨識中…' },
  '사진 인식 모델 불러오는 중…': {
    ja: '写真認識モデルを読み込み中…',
    en: 'Loading photo vision model…',
    'zh-tw': '正在載入照片辨識模型…',
  },
  '국면에 적용하기': { ja: '局面に適用する', en: 'Apply to Board', 'zh-tw': '套用至局面' },
  '다시 인식': { ja: '再認識', en: 'Re-detect', 'zh-tw': '重新辨識' },

  // ---- Nanikiru Image Export Modal ----
  '나니키루 이미지': { ja: '何切る画像', en: 'What-to-Discard Image', 'zh-tw': '何切圖片' },
  '나니키루': { ja: '何切る', en: 'Quiz', 'zh-tw': '何切出題' },
  '나니키루 결과': { ja: '何切る結果', en: 'AI Result', 'zh-tw': 'AI 結果' },
  '문제 + 결과': { ja: '問題 + 結果', en: 'Quiz + Result', 'zh-tw': '題目 + 結果' },
  '추천도': { ja: '推奨度', en: 'Bars', 'zh-tw': '推薦度' },
  '현재 모델만': { ja: '現在のモデルのみ', en: 'Current Only', 'zh-tw': '僅目前模型' },
  '특정 모델': { ja: 'モデル選択', en: 'Pick Models', 'zh-tw': '指定模型' },
  '추천 UI': { ja: '表示形式', en: 'Summary UI', 'zh-tw': '推薦樣式' },
  '엔진 비교': { ja: 'エンジン比較', en: 'Matrix', 'zh-tw': '引擎比較' },
  '모델별': { ja: 'モデル別', en: 'By Model', 'zh-tw': '依模型' },
  '닉네임 가리기': { ja: 'ニックネームを隠す', en: 'Hide Nicknames', 'zh-tw': '隱藏暱稱' },
  '이미지 생성 중…': { ja: '画像を生成中…', en: 'Rendering image…', 'zh-tw': '正在產生圖片…' },
  '클립보드에 이미지 복사': { ja: '画像をクリップボードにコピー', en: 'Copy Image to Clipboard', 'zh-tw': '複製圖片至剪貼簿' },
  'PNG 저장': { ja: 'PNG 保存', en: 'Save PNG', 'zh-tw': '儲存 PNG' },
  '모바일 공유': { ja: '共有', en: 'Share', 'zh-tw': '分享' },
  '추천도 표시 모델': { ja: '推奨度を表示するモデル', en: 'Models to show', 'zh-tw': '顯示推薦度的模型' },
  '추천 타패 표시 형식': { ja: '推奨打牌の表示形式', en: 'Candidate summary style', 'zh-tw': '推薦捨牌顯示格式' },

  // ---- Photo Reference Viewer ----
  '사진 보기': { ja: '写真を見る', en: 'View Photo', 'zh-tw': '檢視照片' },
  '원본 사진': { ja: '元の写真', en: 'Original Photo', 'zh-tw': '原始照片' },
  '사진': { ja: '写真', en: 'Photo', 'zh-tw': '照片' },
  '손패': { ja: '手牌', en: 'Hand', 'zh-tw': '手牌' },
  '도라': { ja: 'ドラ', en: 'Dora', 'zh-tw': '寶牌' },
  '중앙': { ja: '中央', en: 'Center', 'zh-tw': '中央' },
  '투명': { ja: '透過', en: 'Ghost', 'zh-tw': '半透明' },
  '박스': { ja: '枠', en: 'Boxes', 'zh-tw': '辨識框' },
  '재인식': { ja: '再認識', en: 'Re-scan', 'zh-tw': '重掃' },
  '팝업': { ja: 'ポップアップ', en: 'Popup', 'zh-tw': '彈窗' },
  '접기': { ja: '折りたたむ', en: 'Collapse', 'zh-tw': '收合' },
  '탭해서 사진 팝업 띄우기 · 드래그해 위치 이동': {
    ja: 'タップで写真ポップアップ表示・ドラッグで位置移動',
    en: 'Tap to open photo popup · drag to reposition',
    'zh-tw': '點擊開啟照片彈窗・拖曳可移動位置',
  },
  '사진 닫기': { ja: '写真を閉じる', en: 'Close photo', 'zh-tw': '關閉照片' },
  '원본 사진 비교 패널 열기': { ja: '元写真の比較パネルを開く', en: 'Open original photo reference panel', 'zh-tw': '開啟原圖對照面板' },
  '드래그해 팝업 창 이동': { ja: 'ドラッグしてポップアップを移動', en: 'Drag to move popup', 'zh-tw': '拖曳移動彈窗' },
  '반투명 모드로 아래 보드와 겹쳐 보기': {
    ja: '半透明モードで下の盤面と重ねて確認',
    en: 'Overlay semi-transparently over the board',
    'zh-tw': '以半透明模式疊加對照下方牌桌',
  },
  '인식 박스 표시': { ja: '認識枠を表示', en: 'Show detection boxes', 'zh-tw': '顯示辨識框' },
  '90° 회전': { ja: '90° 回転', en: 'Rotate 90°', 'zh-tw': '旋轉 90°' },
  '다시 인식 / 사진 변경': { ja: '再認識 / 写真を変更', en: 'Re-detect / Change photo', 'zh-tw': '重新辨識 / 更換照片' },
  '팝업 창으로 전환': { ja: 'ポップアップ表示へ切替', en: 'Switch to popup', 'zh-tw': '切換為彈窗' },
  '전체화면 확대': { ja: '全画面拡大', en: 'Fullscreen zoom', 'zh-tw': '全螢幕放大' },
  '작은 버튼으로 접기': { ja: '小さなボタンに折りたたむ', en: 'Minimize to pill', 'zh-tw': '縮小為懸浮按鈕' },
  '사진 참조 닫기': { ja: '写真参照を閉じる', en: 'Close photo reference', 'zh-tw': '關閉照片對照' },
  '휠 / 두 손가락 핀치로 확대 · 드래그로 이동 · 더블탭 초기화': {
    ja: 'ホイール・ピンチで拡大 / ドラッグで移動 / ダブルタップでリセット',
    en: 'Wheel or pinch to zoom · drag to pan · double-tap to reset',
    'zh-tw': '滾輪／雙指縮放・拖曳移動・雙擊重設',
  },
  '드래그해 팝업 크기 조절': { ja: 'ドラッグでポップアップのサイズ調整', en: 'Drag to resize popup', 'zh-tw': '拖曳調整彈窗大小' },
  '팝업 크기 조절': { ja: 'ポップアップのサイズ調整', en: 'Resize popup', 'zh-tw': '調整彈窗大小' },
  '사진 패널 너비 조절': { ja: '写真パネルの幅調整', en: 'Resize photo panel', 'zh-tw': '調整照片面板寬度' },
  '좌우로 드래그해 사진 영역 너비 조절': {
    ja: '左右ドラッグで写真パネルの幅を調整',
    en: 'Drag horizontally to resize the photo panel',
    'zh-tw': '左右拖曳以調整照片區域寬度',
  },

  // ---- Mat Image Cropper ----
  '탁자 이미지 영역 선택': { ja: '卓画像の切り抜き範囲を選択', en: 'Crop Table Mat Image', 'zh-tw': '選擇麻將桌圖片裁切範圍' },
  '드래그로 위치 이동 · 휠/슬라이더로 확대': {
    ja: 'ドラッグで位置調整・ホイール/スライダーで拡大',
    en: 'Drag to pan · wheel or slider to zoom',
    'zh-tw': '拖曳調整位置・滾輪或滑桿縮放',
  },
  '이 영역으로 적용': { ja: 'この範囲を適用', en: 'Apply Crop', 'zh-tw': '套用此範圍' },
  '내 탁자 이미지 관리': { ja: 'マイ卓画像の管理', en: 'My Table Mat Images', 'zh-tw': '管理我的牌桌圖片' },
  '+ 새 이미지 등록': { ja: '+ 新しい画像を追加', en: '+ Add Image', 'zh-tw': '+ 新增圖片' },
  '이미지 적용 해제 (기본 색상)': { ja: '画像を解除（デフォルト色）', en: 'Clear Image (Default Color)', 'zh-tw': '取消套用（恢復預設顏色）' },
  '아직 등록된 탁자 이미지가 없습니다.': {
    ja: 'まだ登録された卓画像がありません。',
    en: 'No custom table mat images saved yet.',
    'zh-tw': '尚未登錄任何自訂牌桌圖片。',
  },
  '상단의': { ja: '上部の', en: 'Click ', 'zh-tw': '點擊上方的' },
  '으로 원하는 이미지를 잘라 로컬에 보관해보세요.': {
    ja: 'から好きな画像を切り抜いてローカル保存できます。',
    en: ' above to crop and save an image locally.',
    'zh-tw': '即可裁切並將喜愛的圖片儲存在本機。',
  },
  '사용 중': { ja: '使用中', en: 'Active', 'zh-tw': '使用中' },
  '탁자 이미지 영역 자르기': { ja: '卓画像の切り抜き', en: 'Crop Table Image', 'zh-tw': '裁切牌桌圖片' },
  '이름 변경': { ja: '名前を変更', en: 'Rename', 'zh-tw': '重新命名' },

  // ---- Scenario Editor / Board Studio ----
  '복기 보기': { ja: '解析を見る', en: 'View Review', 'zh-tw': '查看復盤' },
  '자동 기록됨': { ja: '自動記録済み', en: 'Auto-saved', 'zh-tw': '已自動記錄' },
  '사진 인식': { ja: '写真認識', en: 'Photo', 'zh-tw': '照片辨識' },
  '아직 제작 기록이 없어요. 위에서 사진을 올리거나 빈 국면으로 시작해 보세요.': {
    ja: 'まだ作成履歴がありません。上から写真を読み込むか、空の局面から始めてみてください。',
    en: 'No recent boards yet. Upload a photo above or start from a blank board.',
    'zh-tw': '尚無製作紀錄，請從上方匯入照片或以空白局面開始。',
  },
  '아직 제작 기록이 없어요. AI 분석이나 편집을 하면 자동으로 기록돼요.': {
    ja: 'まだ作成履歴がありません。AI解析や編集を行うと自動で記録されます。',
    en: 'No recent boards yet. Edited boards and AI reviews are saved automatically.',
    'zh-tw': '尚無製作紀錄，編輯局面或進行 AI 分析時會自動記錄。',
  },
  '저장된 국면이 아직 없어요.': { ja: '保存された局面はまだありません。', en: 'No saved boards yet.', 'zh-tw': '尚未儲存任何局面。' },
  '편집한 국면과 AI 복기 결과가 압축되어 자동으로 기록돼요.': {
    ja: '編集した局面とAI解析結果が圧縮されて自動で記録されます。',
    en: 'Edited boards and AI review results are compressed and recorded automatically.',
    'zh-tw': '編輯的局面與 AI 復盤結果會自動壓縮並記錄。',
  },
  '아직 제작 기록이 없습니다. 위에서 사진을 올리거나 빈 국면으로 시작해 보세요.': {
    ja: 'まだ作成履歴がありません。上から写真を読み込むか、空の局面から始めてみてください。',
    en: 'No recent boards yet. Upload a photo above or start from a blank board.',
    'zh-tw': '尚無製作紀錄，請從上方匯入照片或以空白局面開始。',
  },
  '저장된 국면이 아직 없습니다.': { ja: '保存された局面はまだありません。', en: 'No saved boards yet.', 'zh-tw': '尚未儲存任何局面。' },
  '국면 제작': { ja: '局面作成', en: 'Board Studio', 'zh-tw': '局面編輯' },
  '오프라인 마작 사진 자동 인식 또는 직접 입력으로 원하는 국면을 만들고 즉시 AI 분석 · 이어 치기를 실행하세요.': {
    ja: '実写麻雀卓の写真自動認識や手動入力で好きな局面を作成し、そのままAI解析・続きから対局できます。',
    en: 'Build any mahjong position from a photo or manual setup, then run AI analysis or play on.',
    'zh-tw': '透過實體照片自動辨識或手動輸入建立任意局面，立即進行 AI 分析或接續對局。',
  },
  '임시저장': { ja: '一時保存', en: 'Draft', 'zh-tw': '草稿' },
  '이어서 편집 →': { ja: '編集を続ける →', en: 'Resume Editing →', 'zh-tw': '繼續編輯 →' },
  '비우기': { ja: 'クリア', en: 'Clear', 'zh-tw': '清空' },
  '자유편집 · 순서대로 입력': { ja: '自由編集・手順入力', en: 'Free Edit · Step-by-Step', 'zh-tw': '自由編輯・依序輸入' },
  '빈 국면에서 직접 제작': { ja: '空の局面から作成', en: 'Start from Blank Board', 'zh-tw': '從空白局面建立' },
  '빈 국면에서 손패, 도라표시패, 버림패, 후로, 점수를 직접 배치합니다.': {
    ja: '空の卓に手牌・ドラ表示牌・捨て牌・副露・点数を自由に配置します。',
    en: 'Place hands, dora indicators, discards, melds, and scores directly on a blank table.',
    'zh-tw': '在空白牌桌上自由配置手牌、寶牌指示牌、捨牌、副露與點數。',
  },
  '4인 마작 시작': { ja: '4人麻雀で開始', en: 'Start 4-Player', 'zh-tw': '開始四人麻將' },
  '3인 마작 시작': { ja: '3人麻雀で開始', en: 'Start 3-Player', 'zh-tw': '開始三人麻將' },
  '기기 내 로컬 AI': { ja: '端末内ローカルAI', en: 'On-Device Local AI', 'zh-tw': '裝置端本地 AI' },
  '오프라인 대국 사진으로 국면 만들기': {
    ja: '実写の麻雀卓写真から局面を作成',
    en: 'Create Board from Table Photo',
    'zh-tw': '從實體牌桌照片建立局面',
  },
  '오프라인 대국 사진에서 손패, 버림패, 후로패, 도라표시패 등을 자동 인식합니다. 입체 나니키루와 평면 나니키루를 모두 지원합니다.': {
    ja: '実写写真から手牌・捨て牌・副露・ドラ表示牌を自動認識します。立体何切ると平面何切るの両方に対応しています。',
    en: 'Automatically detects hands, rivers, melds, and dora indicators from offline photos. Supports both Full Table and Flat Hand modes.',
    'zh-tw': '從實體對局照片自動辨識手牌、捨牌、副露與寶牌指示牌，同時支援立體何切與平面何切模式。',
  },
  '사진 올리기 · 촬영': { ja: '写真を選択・撮影', en: 'Upload / Take Photo', 'zh-tw': '上傳或拍攝照片' },
  '사진 드래그 & 드롭 가능': { ja: '写真のドラッグ＆ドロップ対応', en: 'Drag & drop photo supported', 'zh-tw': '支援拖曳照片上傳' },
  '천봉 JSON / MJAI 가져오기': { ja: '天鳳 JSON / MJAI を読み込む', en: 'Import Tenhou JSON / MJAI', 'zh-tw': '匯入天鳳 JSON / MJAI' },
  '직전 삭제': { ja: '直前を削除', en: 'Delete Last', 'zh-tw': '刪除最後一張' },
  '테다시': { ja: '手出し', en: 'From Hand', 'zh-tw': '手切' },
  '쯔모기리': { ja: 'ツモ切り', en: 'Tsumogiri', 'zh-tw': '摸切' },
  '리치 선언패 꺾기': { ja: '立直宣言牌を横向き', en: 'Mark Riichi Discard', 'zh-tw': '橫放立直宣言牌' },
  '후로 편집': { ja: '副露を編集', en: 'Edit Melds', 'zh-tw': '編輯副露' },
  '후로': { ja: '副露', en: 'Melds', 'zh-tw': '副露' },
  '이 타패 대응 분석 (후로·론·스킵)': {
    ja: 'この打牌への対応解析（鳴き・ロン・スルー）',
    en: 'Analyze Call / Ron / Pass on this discard',
    'zh-tw': '分析對此捨牌的副露／榮和／跳過判斷',
  },
  '◀ 앞으로': { ja: '◀ 前へ', en: '◀ Earlier', 'zh-tw': '◀ 往前' },
  '▶ 뒤로': { ja: '▶ 後ろへ', en: '▶ Later', 'zh-tw': '▶ 往後' },
  '끝 1장 삭제': { ja: '末尾1枚を削除', en: 'Remove Last Tile', 'zh-tw': '刪除末尾 1 張' },
  '가능한 조합 없음': { ja: '可能な組み合わせなし', en: 'No valid combinations', 'zh-tw': '無可用組合' },
  '적5': { ja: '赤5', en: 'Red 5', 'zh-tw': '赤5' },
  '꾹 눌러 드래그': { ja: '長押しドラッグ', en: 'Press & drag', 'zh-tw': '長按拖曳' },
  '하거나 짧게': { ja: 'またはタップ', en: ' or tap', 'zh-tw': '或輕點' },
  '암깡 (멘젠 유지)': { ja: '暗槓（門前維持）', en: 'Closed Kan (Menzen)', 'zh-tw': '暗槓（維持門清）' },
  '후로패 변경': { ja: '副露を変更', en: 'Change Meld', 'zh-tw': '變更副露' },
  '+ 가깡': { ja: '+ 加槓', en: '+ Added Kan', 'zh-tw': '+ 加槓' },
  '울음패(눕힘)': { ja: '鳴いた牌（横向き）', en: 'Called Tile (Sideways)', 'zh-tw': '鳴牌（橫放）' },
  '현재 도라표시패': { ja: '現在のドラ表示牌', en: 'Current Dora Indicators', 'zh-tw': '目前寶牌指示牌' },
  '비공개 상태로 두기': { ja: '非公開のままにする', en: 'Keep Hidden', 'zh-tw': '維持不公開' },
  '적용': { ja: '適用', en: 'Apply', 'zh-tw': '套用' },
  '비공개 상태에서는 복기·이어 치기 시 남은 비공개 패를 자동으로 자연스럽게 구성·셔플합니다.': {
    ja: '非公開のままでも、解析や続きから対局時に残りの山から自然にシャッフルして補完します。',
    en: 'Hidden hands are automatically sampled from the remaining unseen tiles during analysis or play.',
    'zh-tw': '維持不公開時，進行分析或接續對局會自動從剩餘牌山合理分配與洗牌。',
  },
  '北 빼기': { ja: '北抜き', en: 'Kita', 'zh-tw': '拔北' },
  '암깡': { ja: '暗槓', en: 'Ankan', 'zh-tw': '暗槓' },
  '쯔모패로': { ja: 'ツモ牌に', en: 'Set Drawn', 'zh-tw': '設為摸牌' },
  '손패 비우기': { ja: '手牌クリア', en: 'Clear Hand', 'zh-tw': '清空手牌' },
  '버림패 비우기': { ja: '河クリア', en: 'Clear River', 'zh-tw': '清空牌河' },
  '전체 비우기': { ja: '全クリア', en: 'Clear All', 'zh-tw': '全部清空' },
  '+ 후로': { ja: '+ 副露', en: '+ Meld', 'zh-tw': '+ 副露' },
  '적도라': { ja: '赤ドラ', en: 'Red Five', 'zh-tw': '赤寶牌' },
  '국 · 봉': { ja: '局・本場', en: 'Round · Sticks', 'zh-tw': '局數・棒數' },
  '본': { ja: '本', en: 'H', 'zh-tw': '本' },
  '공': { ja: '供', en: 'R', 'zh-tw': '供' },
  '내 자풍': { ja: '自家自風', en: 'My Seat Wind', 'zh-tw': '自家自風' },
  '동·남·서·북 자동 순환': { ja: '東・南・西・北を自動循環', en: 'Cycles E · S · W · N', 'zh-tw': '自動循環東・南・西・北' },
  '차례': { ja: '手番', en: 'Turn', 'zh-tw': '回合' },
  '내 쯔모': { ja: '自家ツモ', en: 'My Draw', 'zh-tw': '自家摸牌' },
  '후로 직후': { ja: '鳴き直後', en: 'After Call', 'zh-tw': '副露後打牌' },
  '상대 타패': { ja: '他家打牌', en: 'Opponent Discard', 'zh-tw': '他家捨牌' },
  '타패자': { ja: '打牌者', en: 'Discarder', 'zh-tw': '捨牌者' },
  '점수 · 리치 · 이름': { ja: '点数・立直・名前', en: 'Scores · Riichi · Names', 'zh-tw': '點數・立直・名稱' },
  '합계 보정': { ja: '合計補正', en: 'Balance Total', 'zh-tw': '校正總分' },
  '하단의': { ja: '下部の', en: 'Press ', 'zh-tw': '點擊下方的' },
  'AI 분석': { ja: 'AI解析', en: 'Analyze', 'zh-tw': 'AI 分析' },
  '을 누르면 현재 국면의 추천 타패·방총률·멀티모델 비교가 여기에 표시됩니다.': {
    ja: 'を押すと、現在の局面の推奨打牌・放銃率・複数モデル比較がここに表示されます。',
    en: ' below to see recommended moves, deal-in rates, and multi-model comparisons here.',
    'zh-tw': '即可在此檢視目前局面的推薦捨牌、放銃率與多模型比較。',
  },
  '텐파이 예상': { ja: '聴牌予想', en: 'Est. Tenpai', 'zh-tw': '預估聽牌' },
  'AI 분석 결과': { ja: 'AI解析結果', en: 'AI Analysis', 'zh-tw': 'AI 分析結果' },
  '복기 뷰어': { ja: '検討ビューア', en: 'Viewer', 'zh-tw': '檢討檢視器' },
  '기록 저장': { ja: '履歴保存', en: 'Save', 'zh-tw': '儲存紀錄' },
  '이미지': { ja: '画像', en: 'Image', 'zh-tw': '圖片' },
  'JSON 복사': { ja: 'JSONコピー', en: 'Copy JSON', 'zh-tw': '複製 JSON' },
  '천봉 열기': { ja: '天鳳で開く', en: 'Open Tenhou', 'zh-tw': '在天鳳開啟' },
  'MJAI 복사': { ja: 'MJAIコピー', en: 'Copy MJAI', 'zh-tw': '複製 MJAI' },
  '+후로': { ja: '+副露', en: '+Meld', 'zh-tw': '+副露' },
  '도라 필요': { ja: 'ドラ必要', en: 'Need Dora', 'zh-tw': '需設定寶牌' },
  '남은 패': { ja: '残り牌', en: 'Left', 'zh-tw': '剩餘牌' },
  '장': { ja: '枚', en: '', 'zh-tw': '張' },
  '본장 · 공탁': { ja: '本場・供託', en: 'Honba · Riichi Sticks', 'zh-tw': '本場・供託' },
  '공탁': { ja: '供託', en: 'Riichi Sticks', 'zh-tw': '供託' },
  '클릭해 이동': { ja: 'クリックで移動', en: 'Click to jump', 'zh-tw': '點擊跳轉' },
  '현재': { ja: '現在', en: 'Current', 'zh-tw': '目前' },
  '앞으로': { ja: '進む', en: 'Redo', 'zh-tw': '重做' },
  '로비': { ja: 'ロビー', en: 'Lobby', 'zh-tw': '大廳' },
  '+1순': { ja: '+1巡', en: '+1 Turn', 'zh-tw': '+1巡' },
  '-1순': { ja: '-1巡', en: '-1 Turn', 'zh-tw': '-1巡' },
  '뒤로': { ja: '戻す', en: 'Undo', 'zh-tw': '復原' },
  '가져오기': { ja: 'インポート', en: 'Import', 'zh-tw': '匯入' },
  '자유편집': { ja: '自由編集', en: 'Free Edit', 'zh-tw': '自由編輯' },
  '순서대로 입력': { ja: '手順入力', en: 'Step Mode', 'zh-tw': '依序輸入' },
  '✓ 올바른 국면입니다. AI 분석이 가능합니다.': {
    ja: '✓ 有効な局面です。AI解析を実行できます。',
    en: '✓ Valid board. Ready for AI analysis.',
    'zh-tw': '✓ 局面有效，可執行 AI 分析。',
  },
  '자동 보정': { ja: '自動補正', en: 'Auto-Fix', 'zh-tw': '自動校正' },
  '모델 추가': { ja: 'モデル追加', en: 'Add Model', 'zh-tw': '新增模型' },
  '이어 치기': { ja: '続きを打つ', en: 'Play On', 'zh-tw': '接續對局' },
  '국면 기록 · 저장 관리': { ja: '局面履歴・保存管理', en: 'Board History & Saved Presets', 'zh-tw': '局面紀錄與儲存管理' },
  '자동 임시저장': { ja: '自動一時保存', en: 'Auto-Draft', 'zh-tw': '自動草稿' },
  '지금 저장': { ja: '今すぐ保存', en: 'Save Now', 'zh-tw': '立即儲存' },
  '내 국면 저장': { ja: '局面を保存', en: 'Save Board', 'zh-tw': '儲存此局面' },
  '기록 전체 삭제': { ja: '履歴をすべて削除', en: 'Clear All History', 'zh-tw': '清除全部紀錄' },
  '아직 제작 기록이 없습니다. AI 분석·이어 치기·편집 시 자동으로 기록됩니다.': {
    ja: 'まだ履歴がありません。AI解析・続きから対局・編集を行うと自動で記録されます。',
    en: 'No history yet. Boards are recorded automatically when you analyze, play on, or edit.',
    'zh-tw': '尚無製作紀錄，進行 AI 分析、接續對局或編輯時會自動記錄。',
  },
  '이름': { ja: '名前', en: 'Name', 'zh-tw': '名稱' },
  '천봉 JSON / MJAI에서 국면 가져오기': {
    ja: '天鳳 JSON / MJAI から局面を読み込む',
    en: 'Import Board from Tenhou JSON / MJAI',
    'zh-tw': '從天鳳 JSON / MJAI 匯入局面',
  },
  '이어서 하기': { ja: '続きから', en: 'Resume', 'zh-tw': '繼續編輯' },
  '쯔모?': { ja: 'ツモ?', en: 'Draw?', 'zh-tw': '摸牌?' },
  '+손패': { ja: '+手牌', en: '+Hand', 'zh-tw': '+手牌' },
  '국·점수': { ja: '局・点数', en: 'Round/Pts', 'zh-tw': '局・點數' },
  '▴ 편집 열기': { ja: '▴ 編集を開く', en: '▴ Open Editor', 'zh-tw': '▴ 開啟編輯' },
  '▾ 보드': { ja: '▾ 盤面', en: '▾ Board', 'zh-tw': '▾ 牌桌' },
  '국면': { ja: '局面', en: 'Board', 'zh-tw': '局面' },
  '현재차례': { ja: '手番', en: 'Turn', 'zh-tw': '目前回合' },
  '미확인 패 · 클릭해 직접 고치거나 그대로 AI 분석을 실행할 수 있어요': {
    ja: '不明な牌・クリックして修正するか、そのままAI解析できます',
    en: 'Unknown tile · click to fix or run AI analysis as-is',
    'zh-tw': '未確認牌・可點擊修正或直接執行 AI 分析',
  },
  '클릭해 후로 위치·순서 조정': { ja: 'クリックして副露の位置・順序を調整', en: 'Click to adjust meld order', 'zh-tw': '點擊調整副露位置與順序' },
  '임시저장 비우기': { ja: '一時保存をクリア', en: 'Clear draft', 'zh-tw': '清除草稿' },
  '테다시 쯔모기리 토글': { ja: '手出し・ツモ切り切替', en: 'Toggle hand discard / tsumogiri', 'zh-tw': '切換手切／摸切' },
  '치는 상가의 버림패에서만 가능': { ja: 'チーは上家の捨て牌のみ可能です', en: 'Chi is only allowed from Kamicha’s discard', 'zh-tw': '僅可吃上家的捨牌' },
  '이 타패에 대한 치·퐁·깡·론·스킵(미노가시) 판단을 AI로 분석합니다': {
    ja: 'この打牌に対するチー・ポン・カン・ロン・スルー判断をAIで解析します',
    en: 'Analyze Chi, Pon, Kan, Ron, or Pass on this discard with AI',
    'zh-tw': '以 AI 分析對此捨牌的吃、碰、槓、榮和或跳過判斷',
  },
  '오픈 후로로 리치 불가': { ja: '副露しているため立直できません', en: 'Cannot Riichi with open melds', 'zh-tw': '有明副露時無法立直' },
  '버림패 입력 방식': { ja: '捨て牌の入力方式', en: 'Discard input mode', 'zh-tw': '捨牌輸入方式' },
  '이 후로패의 패 구성·종류를 교체': { ja: 'この副露の構成・種類を変更', en: 'Change this meld’s tiles or type', 'zh-tw': '更換此副露的牌組與種類' },
  '클릭 시 삭제': { ja: 'クリックで削除', en: 'Click to remove', 'zh-tw': '點擊刪除' },
  '상대 손패 속기 (예: 123m456p789s1112z)': {
    ja: '他家手牌の短縮入力（例: 123m456p789s1112z）',
    en: 'Opponent hand shorthand (e.g. 123m456p789s1112z)',
    'zh-tw': '他家手牌速記（例：123m456p789s1112z）',
  },
  '내 자풍 선택': { ja: '自家自風を選択', en: 'Select my seat wind', 'zh-tw': '選擇自家自風' },
  '클릭해 북빼기(北) 개수 편집': { ja: 'クリックして北抜き枚数を編集', en: 'Click to edit Kita count', 'zh-tw': '點擊編輯拔北數量' },
  '상대 후로 추가': { ja: '他家の副露を追加', en: 'Add opponent meld', 'zh-tw': '新增他家副露' },
  '내 후로 추가': { ja: '自家の副露を追加', en: 'Add my meld', 'zh-tw': '新增自家副露' },
  '클릭해 동·남·서·북 자풍 순환': { ja: 'クリックで東・南・西・北を循環', en: 'Click to cycle seat wind', 'zh-tw': '點擊循環切換自風' },
  '클릭해 점수·리치·이름 편집': { ja: 'クリックで点数・立直・名前を編集', en: 'Click to edit score, Riichi & name', 'zh-tw': '點擊編輯點數、立直與名稱' },
  '클릭해 점수·이름·리치 편집': { ja: 'クリックで点数・名前・立直を編集', en: 'Click to edit score, name & Riichi', 'zh-tw': '點擊編輯點數、名稱與立直' },
  '도라표시패 선택': { ja: 'ドラ表示牌を選択', en: 'Select dora indicator', 'zh-tw': '選擇寶牌指示牌' },
  '클릭해 반장전·동풍전·일국전 전환': {
    ja: 'クリックで半荘・東風・一局戦を切替',
    en: 'Click to switch South / East / Single Hand',
    'zh-tw': '點擊切換半莊戰／東風戰／一局戰',
  },
  '클릭해 국 바로 변경': { ja: 'クリックで局をすぐ変更', en: 'Click to change round', 'zh-tw': '點擊立即切換局數' },
  '클릭해 본장·공탁 바로 변경': { ja: 'クリックで本場・供託を変更', en: 'Click to change Honba & Riichi sticks', 'zh-tw': '點擊立即修改本場與供託' },
  '국 바로 변경': { ja: '局をすぐ変更', en: 'Quick round select', 'zh-tw': '快速切換局數' },
  '본장 · 공탁 바로 변경': { ja: '本場・供託を変更', en: 'Quick Honba & Riichi sticks', 'zh-tw': '快速調整本場與供託' },
  '점수 바로 변경': { ja: '点数をすぐ変更', en: 'Quick score edit', 'zh-tw': '快速修改點數' },
  '플레이어 이름': { ja: 'プレイヤー名', en: 'Player name', 'zh-tw': '玩家名稱' },
  '이 패 삭제': { ja: 'この牌を削除', en: 'Remove this tile', 'zh-tw': '刪除此牌' },
  '사진 인식 신뢰도 65% 미만 · 원본 사진 확인 권장': {
    ja: '認識信頼度65%未満・元の写真の確認をおすすめします',
    en: 'Low confidence (<65%) · check original photo',
    'zh-tw': '照片辨識信心度低於 65%，建議核對原始照片',
  },
  '쯔모패 선택 (필요)': { ja: 'ツモ牌を選択（必須）', en: 'Select drawn tile (required)', 'zh-tw': '選擇摸牌（必填）' },
  '편집 히스토리': { ja: '編集履歴', en: 'Edit History', 'zh-tw': '編輯紀錄' },
  '국면 제작 로비로 돌아가기': { ja: '局面作成ロビーに戻る', en: 'Back to Board Studio Lobby', 'zh-tw': '返回局面編輯大廳' },
  '오프라인 사진에서 국면 자동 인식': { ja: '実写写真から局面を自動認識', en: 'Auto-detect board from photo', 'zh-tw': '從實體照片自動辨識局面' },
  '4가 버림패 1순 진행': { ja: '4家の捨て牌を1巡進める', en: 'Advance 1 turn of discards', 'zh-tw': '四家捨牌前進 1 巡' },
  '4가 버림패 1순 되돌리기': { ja: '4家の捨て牌を1巡戻す', en: 'Rewind 1 turn of discards', 'zh-tw': '四家捨牌退回 1 巡' },
  '상대 손패 공개/비공개 전환': { ja: '他家手牌の公開・非公開を切替', en: 'Toggle opponent hand visibility', 'zh-tw': '切換他家手牌公開／隱藏' },
  '편집 히스토리 보기': { ja: '編集履歴を見る', en: 'View edit history', 'zh-tw': '檢視編輯紀錄' },
  '손패·버림패·후로·도라·리치 등 전체 국면을 한꺼번에 비우기': {
    ja: '手牌・捨て牌・副露・ドラ・立直など局面をすべてクリア',
    en: 'Clear hands, rivers, melds, dora, and Riichi all at once',
    'zh-tw': '一次清空手牌、捨牌、副露、寶牌與立直等所有設定',
  },
  'JSON / MJAI 불러오기': { ja: 'JSON / MJAI を読み込む', en: 'Import JSON / MJAI', 'zh-tw': '匯入 JSON / MJAI' },
  '국면 제작 기록 및 저장 국면 관리': {
    ja: '局面履歴と保存済み局面の管理',
    en: 'Manage board history and saved presets',
    'zh-tw': '管理局面製作紀錄與已儲存局面',
  },
  '입력 방식 전환': { ja: '入力方式を切替', en: 'Switch input mode', 'zh-tw': '切換輸入方式' },
  '인원 전환': { ja: '人数切替', en: 'Switch 4P / 3P', 'zh-tw': '切換人數' },
  '대국 길이 전환': { ja: '対局長さ切替', en: 'Switch game length', 'zh-tw': '切換局制' },
  '클릭해 해당 위치로 이동': { ja: 'クリックしてその位置へ移動', en: 'Click to jump here', 'zh-tw': '點擊跳至該位置' },
  '추가 국면 오류': { ja: 'その他の局面エラー', en: 'Additional board issues', 'zh-tw': '其他局面錯誤' },
  '국면 제작 기록 및 저장 관리': { ja: '局面履歴・保存管理', en: 'Board History & Saves', 'zh-tw': '局面紀錄與儲存管理' },
  '국면 제목 입력': { ja: '局面のタイトルを入力', en: 'Enter board title', 'zh-tw': '輸入局面標題' },
  '내 저장 국면에 고정 저장': { ja: '保存済み局面に固定保存', en: 'Pin to saved boards', 'zh-tw': '固定儲存至我的局面' },
  '천봉 JSON, tenhou.net/6/#json=... 주소 또는 MJAI JSONL을 붙여넣으세요.': {
    ja: '天鳳 JSON、tenhou.net/6/#json=... のURL、または MJAI JSONL を貼り付けてください。',
    en: 'Paste Tenhou JSON, a tenhou.net/6/#json=... URL, or MJAI JSONL.',
    'zh-tw': '請貼上天鳳 JSON、tenhou.net/6/#json=... 網址或 MJAI JSONL。',
  },
  '속기: 234067m3456p067s': { ja: '短縮: 234067m3456p067s', en: 'Shorthand: 234067m3456p067s', 'zh-tw': '速記：234067m3456p067s' },
  '내 손패 실시간 속기 입력': { ja: '自家手牌のリアルタイム短縮入力', en: 'Live hand shorthand input', 'zh-tw': '自家手牌即時速記輸入' },
  '편집 패널 전환': { ja: '編集パネル切替', en: 'Switch editor panel', 'zh-tw': '切換編輯面板' },
  '패 입력 키패드': { ja: '牌入力キーパッド', en: 'Tile input keypad', 'zh-tw': '牌種輸入鍵盤' },
  '쯔모패 필요': { ja: 'ツモ牌が必要', en: 'Drawn tile needed', 'zh-tw': '需要摸牌' },
  '선택한 패로 기존 퐁을 가깡으로 업그레이드': {
    ja: '選択した牌で既存のポンを加槓にアップグレード',
    en: 'Upgrade an existing Pon to Added Kan with this tile',
    'zh-tw': '使用所選牌將現有碰牌升級為加槓',
  },
  '내 손패 정렬': { ja: '自家手牌を理牌', en: 'Sort my hand', 'zh-tw': '整理自家手牌' },
  '위아래로 드래그해 보드·패널 크기 자유 조정': {
    ja: '上下ドラッグで盤面とパネルの比率を調整',
    en: 'Drag vertically to resize board and panel',
    'zh-tw': '上下拖曳自由調整牌桌與面板比例',
  },

  // ---- Analytics Batch Review & Miai Metric Tooltips ----
  '기존 패보에 새 모델을 한 번에 추가 복기': {
    ja: '既存牌譜へ新モデルを一括追加解析',
    en: 'Batch-review existing logs with a new model',
    'zh-tw': '對現有牌譜批次追加新模型復盤',
  },
  '추가 복기 모델 선택': { ja: '追加解析モデルを選択', en: 'Select model to add', 'zh-tw': '選擇要追加復盤的模型' },
  '복기 대상 범위': { ja: '解析対象の範囲', en: 'Target scope', 'zh-tw': '復盤目標範圍' },
  '어그리먼트 설명': { ja: 'アグリーメントの説明', en: 'About Agreement', 'zh-tw': '契合度說明' },
  '악수율 설명': { ja: '悪手率の説明', en: 'About Blunder Rate', 'zh-tw': '惡手率說明' },

  // ---- AccountView & PlayView (Live AI Play) remaining strings ----
  'FHD(1920×1080), QHD(2560×1440), 4K, 16:10, 4:3, 21:9 등 원하는 창 크기를 선택합니다.': {
    ja: 'FHD(1920×1080)・QHD(2560×1440)・4K・16:10・4:3・21:9など好みのウィンドウサイズを選べます。',
    en: 'Pick a window size preset such as FHD (1920×1080), QHD, 4K, 16:10, 4:3, or 21:9.',
    'zh-tw': '可選擇 FHD(1920×1080)、QHD(2560×1440)、4K、16:10、4:3、21:9 等常用視窗尺寸。',
  },
  '앱 내부 글자·화면 확대 배율을 조절합니다. (60%~160%)': {
    ja: 'アプリ内の文字・画面倍率を調整します（60%〜160%）。',
    en: 'Adjusts the in-app text and interface scale (60%–160%).',
    'zh-tw': '調整應用程式內的文字與畫面縮放倍率（60%–160%）。',
  },
  '+ 이미지': { ja: '+ 画像', en: '+ Image', 'zh-tw': '+ 圖片' },
  '1탭 국면 저장 · 길게 눌러 메모': {
    ja: '1タップで局面保存 · 長押しでメモ',
    en: 'Tap to bookmark board · long-press to add note',
    'zh-tw': '單擊儲存局面 · 長按新增備忘',
  },
  '1탭 국면 저장 (S) · 길게 눌러 메모': {
    ja: '1タップで局面保存 (S) · 長押しでメモ',
    en: 'Tap to bookmark board (S) · long-press to add note',
    'zh-tw': '單擊儲存局面 (S) · 長按新增備忘',
  },
  '2D · 3D 탁자 시점 지원': { ja: '2D・3D 卓視点に対応', en: '2D & 3D table views supported', 'zh-tw': '支援 2D 與 3D 牌桌視角' },
  '2D 탁자': { ja: '2D 卓', en: '2D Table', 'zh-tw': '2D 牌桌' },
  '3D 탁자': { ja: '3D 卓', en: '3D Table', 'zh-tw': '3D 牌桌' },
  '3마 자동 북빼기': { ja: '三麻 自動北抜き', en: '3P Auto Kita', 'zh-tw': '三麻自動拔北' },
  'AI 대국 빠른 도구': { ja: 'AI対局クイックツール', en: 'AI Play quick tools', 'zh-tw': 'AI 對局快捷工具' },
  'AI 대국 안내': { ja: 'AI対局のご案内', en: 'AI Play Guide', 'zh-tw': 'AI 對局說明' },
  'AI 대국 첫 실행 안내': { ja: 'AI対局 初回ガイド', en: 'Welcome to AI Play', 'zh-tw': 'AI 對局初次使用導覽' },
  'JSONL 저장': { ja: 'JSONL 保存', en: 'Save JSONL', 'zh-tw': '儲存 JSONL' },
  '· 방총': { ja: '· 放銃', en: '· Deal-in', 'zh-tw': '· 放銃' },
  '· 악수': { ja: '· 悪手', en: '· Blunder', 'zh-tw': '· 惡手' },
  '← 마지막 국': { ja: '← 最終局へ', en: '← Last Hand', 'zh-tw': '← 最後一局' },
  '← 패보 복기로': { ja: '← 検討に戻る', en: '← Back to Review', 'zh-tw': '← 返回牌譜復盤' },
  '← 패보 복기로 돌아가기': { ja: '← 牌譜検討に戻る', en: '← Return to Review', 'zh-tw': '← 返回牌譜復盤' },
  '▶ 이어하기': { ja: '▶ 再開', en: '▶ Resume', 'zh-tw': '▶ 繼續對局' },
  '결과창 다시 열기': { ja: '結果画面を再表示', en: 'Reopen Result', 'zh-tw': '重新開啟結果視窗' },
  '결과창을 접고 탁자 위 공개된 손패를 확인합니다': {
    ja: '結果画面を閉じて卓上の手牌を確認します',
    en: 'Hide the result dialog to inspect the hands on the table',
    'zh-tw': '收起結果視窗以檢視牌桌上的公開手牌',
  },
  '3D 모드': { ja: '3Dモード', en: '3D Mode', 'zh-tw': '3D 模式' },
  '3D 모드 켜기/끄기': { ja: '3Dモードのオン/オフ', en: 'Toggle 3D mode', 'zh-tw': '開啟/關閉 3D 模式' },
  '경량 3D 모드': { ja: '軽量3Dモード', en: 'Lightweight 3D mode', 'zh-tw': '輕量 3D 模式' },
  '사운드 설정': { ja: 'サウンド設定', en: 'Sound Settings', 'zh-tw': '音效設定' },
  '세부 음량': { ja: '詳細音量', en: 'Volume Details', 'zh-tw': '細部音量' },
  '전체 꺼짐': { ja: 'すべてオフ', en: 'All Off', 'zh-tw': '全部關閉' },
  '마스터 볼륨': { ja: 'マスター音量', en: 'Master Volume', 'zh-tw': '主音量' },
  '마스터': { ja: 'マスター', en: 'Master', 'zh-tw': '主音量' },
  '전체 사운드 볼륨 조절': { ja: '全体のサウンド音量を調整', en: 'Adjust overall game audio volume', 'zh-tw': '調整整體遊戲音量' },
  '볼륨 조절': { ja: '音量調整', en: 'Volume', 'zh-tw': '調整音量' },
  '마스터 음소거': { ja: 'マスターをミュート', en: 'Mute Master', 'zh-tw': '靜音主音量' },
  '마스터 음소거 해제': { ja: 'マスターのミュート解除', en: 'Unmute Master', 'zh-tw': '取消主音量靜音' },
  '타패 · 리치': { ja: '打牌・リーチ', en: 'Tile & Riichi', 'zh-tw': '捨牌・立直' },
  '후로 · 론': { ja: '鳴き・ロン', en: 'Call & Ron', 'zh-tw': '副露・榮和' },
  'AI 일치': { ja: 'AI一致', en: 'AI Match', 'zh-tw': 'AI 一致' },
  'AI 악수': { ja: 'AI悪手', en: 'AI Blunder', 'zh-tw': 'AI 惡手' },
  '효과음 세부 설정': { ja: '効果音の詳細設定', en: 'SFX Detail Settings', 'zh-tw': '音效細部設定' },
  '효과음 꺼짐': { ja: '効果音オフ', en: 'SFX Muted', 'zh-tw': '音效已關閉' },
  '사운드 세부 설정': { ja: 'サウンド詳細設定', en: 'Audio Mixer', 'zh-tw': '音效細部設定' },
  '상황별 음소거 · 음량 조절': { ja: '状況別のミュート・音量調整', en: 'Per-event mute & volume', 'zh-tw': '依情境靜音與音量調整' },
  '전체 효과음': { ja: '効果音全体', en: 'Master SFX', 'zh-tw': '整體音效' },
  '타패·알림·평가 효과음 전체 볼륨': { ja: '打牌・通知・評価の効果音全体ボリューム', en: 'Overall volume for tile, alert, and coach SFX', 'zh-tw': '捨牌、提示與評估音效的整體音量' },
  '음성 호출': { ja: 'ボイス', en: 'Voice Calls', 'zh-tw': '語音播報' },
  '리치·치·퐁·깡·론·쯔모 음성': { ja: 'リーチ・チー・ポン・カン・ロン・ツモ音声', en: 'Riichi, Chi, Pon, Kan, Ron, Tsumo voices', 'zh-tw': '立直、吃、碰、槓、榮、自摸語音' },
  '타패 · 리치 소리': { ja: '打牌・リーチ音', en: 'Tile & Riichi SFX', 'zh-tw': '捨牌與立直音效' },
  '패를 버리거나 리치할 때 나는 소리': { ja: '打牌やリーチ時の効果音', en: 'Sound when discarding or declaring Riichi', 'zh-tw': '捨牌或立直時的音效' },
  '후로 · 론 알림음': { ja: '鳴き・ロン通知音', en: 'Call & Ron Alert', 'zh-tw': '副露與榮和提示音' },
  '울거나 론할 수 있는 패가 나왔을 때 알림': { ja: '鳴きやロンが可能な牌が出たときの通知音', en: 'Chime when a Chi, Pon, Kan, or Ron is available', 'zh-tw': '出現可副露或榮和牌時的提示音' },
  'AI 일치 정답음': { ja: 'AI一致の正解音', en: 'AI Match Chime', 'zh-tw': 'AI 一致提示音' },
  '켜면 연속 일치 콤보에 따라 음정이 높아져요': { ja: 'オンにすると連続一致コンボで音程が上がります', en: 'Pitch climbs with consecutive AI match combos when enabled', 'zh-tw': '開啟後會隨連續一致連擊升高音調' },
  'AI 악수 효과음': { ja: 'AI悪手の効果音', en: 'AI Blunder SFX', 'zh-tw': 'AI 惡手音效' },
  '버린 직후 악수 판정 시 힘 빠지는 효과음': { ja: '打牌直後に悪手と判定されたときの効果音', en: 'Subtle deflate sound on an immediate coach blunder', 'zh-tw': '捨牌後判定為惡手時的輕微音效' },
  '미리듣기': { ja: '試聴', en: 'Preview', 'zh-tw': '試聽' },
  '경량 3D 모드 켜기/끄기': {
    ja: '軽量3Dモードのオン/オフ',
    en: 'Toggle lightweight 3D mode',
    'zh-tw': '開啟/關閉輕量 3D 模式',
  },
  '경량 3D 원근 탁자': { ja: '軽量3D遠近卓', en: 'Lightweight 3D table', 'zh-tw': '輕量 3D 透視牌桌' },
  '경량 3D 원근 탁자 시점 켜기/끄기': {
    ja: '軽量3D遠近卓視点のオン/オフ',
    en: 'Toggle lightweight 3D perspective table view',
    'zh-tw': '開啟／關閉輕量 3D 透視牌桌視角',
  },
  '고민했던 이유나 복기할 포인트를 간단히 적어두세요…': {
    ja: '迷った理由や振り返りたいポイントをメモしてください…',
    en: 'Jot down why you hesitated or what to review later…',
    'zh-tw': '簡單記下猶豫的原因或之後想復盤的重點…',
  },
  '관리': { ja: '管理', en: 'Manage', 'zh-tw': '管理' },
  '국면 기대가치 (Miai 분포 평균)': {
    ja: '局面期待値（Miai分布平均）',
    en: 'Position EV (Miai average)',
    'zh-tw': '局面期望值（Miai 分佈平均）',
  },
  '국면 메모': { ja: '局面メモ', en: 'Board Note', 'zh-tw': '局面備忘' },
  '국면 편집': { ja: '局面編集', en: 'Edit Board', 'zh-tw': '編輯局面' },
  '기록 삭제': { ja: '履歴を削除', en: 'Delete Record', 'zh-tw': '刪除紀錄' },
  '기본': { ja: '標準', en: 'Default', 'zh-tw': '預設' },
  '기본값': { ja: '初期値', en: 'Default', 'zh-tw': '預設值' },
  '깔끔한 2D 탑뷰뿐만 아니라 입체 3D 탁자 버전도 지원합니다. 대국 중에도 버튼 한 번으로 즉시 전환할 수 있어요.': {
    ja: '見やすい2Dトップビューだけでなく立体3D卓にも対応しています。対局中でもワンタップで切替できます。',
    en: 'Switch seamlessly between a clean 2D top-down view and a 3D perspective table anytime during play.',
    'zh-tw': '除了清爽的 2D 俯視視角外也支援立體 3D 牌桌，對局中也能一鍵即時切換。',
  },
  '깔끔한 평면 탑뷰': { ja: '見やすい平面トップビュー', en: 'Clean flat top-down view', 'zh-tw': '清爽平面俯視視角' },
  '끄면 손패를 좌우로 드래그해 수동 리패할 수 있습니다': {
    ja: 'オフにすると手牌を左右にドラッグして手動で理牌できます',
    en: 'Turn off to manually drag and sort tiles in your hand',
    'zh-tw': '關閉後可左右拖曳手牌進行手動理牌',
  },
  '내 점수': { ja: '自分の点数', en: 'My Score', 'zh-tw': '我的點數' },
  '느림': { ja: 'ゆっくり', en: 'Slow', 'zh-tw': '慢速' },
  '대국 기록은 자동으로 비트 압축 저장되며, 언제든 AI 복기 화면으로 넘길 수 있습니다.': {
    ja: '対局履歴は自動保存され、いつでもAI検討画面へ送って振り返ることができます。',
    en: 'Games are automatically saved and can be sent to AI Review at any time.',
    'zh-tw': '對局紀錄會自動壓縮儲存，隨時可送往 AI 復盤畫面檢討。',
  },
  '대국 설정 및 AI 조합을 기본값으로 초기화': {
    ja: '対局設定とAI構成を初期値にリセット',
    en: 'Reset match settings and AI opponents to defaults',
    'zh-tw': '將對局設定與 AI 組合重設為預設值',
  },
  '대국 시작하기': { ja: '対局を始める', en: 'Start Match', 'zh-tw': '開始對局' },
  '대국 연출': { ja: '対局演出', en: 'Table Animation', 'zh-tw': '對局動畫' },
  '마우스를 올리거나 누르고 있는 동안 대기패 표시': {
    ja: 'ホバーまたは長押し中に待ち牌を表示',
    en: 'Hover or hold to show waits',
    'zh-tw': '游標停留或長按時顯示聽牌',
  },
  '마지막 국 화료·유국 결과창으로 돌아가기': {
    ja: '最終局の和了・流局結果画面へ戻る',
    en: 'Return to the last hand result dialog',
    'zh-tw': '返回最後一局的和牌／流局結果視窗',
  },
  '매 턴 추천': { ja: '毎巡推奨', en: 'Every Turn', 'zh-tw': '每巡推薦' },
  '모션': { ja: 'モーション', en: 'Motion', 'zh-tw': '動態' },
  '모션 (기본)': { ja: 'モーション（標準）', en: 'Motion (Default)', 'zh-tw': '動態（預設）' },
  '몰입 모드 해제': { ja: '集中モード解除', en: 'Exit Focus Mode', 'zh-tw': '退出專注模式' },
  '무르기': { ja: '待った', en: 'Undo', 'zh-tw': '悔棋' },
  '발성 음성': { ja: '発声ボイス', en: 'Call Voice', 'zh-tw': '喊牌語音' },
  '방총률 · 위험도 표시': { ja: '放銃率・危険度表示', en: 'Show Deal-in Risk', 'zh-tw': '顯示放銃率與風險' },
  '끄면 2D 평면 탁자 시점으로 전환해요': {
    ja: 'オフにすると2D平面の卓視点に切り替わります',
    en: 'Turn off to switch to the flat 2D top-down table view',
    'zh-tw': '關閉時會切換為 2D 平面牌桌視角',
  },
  '손패 아래에 방총률과 위험도를 함께 보여줘요': {
    ja: '手牌の下に放銃率と危険度を表示します',
    en: 'Shows deal-in rate and danger bars below your hand',
    'zh-tw': '在手牌下方顯示放銃率與風險條',
  },
  '버림패 음영과 쯔·테 표기로 쯔모기리와 테다시를 구분해요': {
    ja: '捨て牌の陰影とツモ切り・手出し表示で区別します',
    en: 'Distinguishes tsumogiri and tedashi with tile shading and tags',
    'zh-tw': '透過捨牌陰影與摸切・手切標記區分出牌',
  },
  '우클릭 쯔모기리 · 패스': { ja: '右クリックでツモ切り・パス', en: 'Right-Click Tsumogiri & Pass', 'zh-tw': '右鍵摸切・跳過' },
  '우클릭으로 쯔모기리하거나 후로를 패스해요': { ja: '右クリックでツモ切りまたは鳴きパスします', en: 'Right-click to tsumogiri or pass a call', 'zh-tw': '點擊右鍵即可摸切或跳過鳴牌' },
  '더블탭 쯔모기리 · 패스': { ja: 'ダブルタップでツモ切り・パス', en: 'Double-Tap Tsumogiri & Pass', 'zh-tw': '雙擊摸切・跳過' },
  '탁자 빈 곳을 두 번 탭해 쯔모기리하거나 후로를 패스해요': { ja: '卓の空きスペースを2回タップしてツモ切りまたは鳴きパスします', en: 'Double-tap empty tabletop to tsumogiri or pass a call', 'zh-tw': '雙擊牌桌空白處即可摸切或跳過鳴牌' },
  '우클릭 쯔모·패스': { ja: '右クリック省略', en: 'R-Click Skip', 'zh-tw': '右鍵摸切・跳過' },
  '우클릭으로 쯔모기리 · 후로 패스': { ja: '右クリックでツモ切り・鳴きパス', en: 'Right-click to tsumogiri or pass', 'zh-tw': '右鍵摸切・跳過鳴牌' },
  '더블탭 쯔모·패스': { ja: 'ダブルタップ省略', en: '2-Tap Skip', 'zh-tw': '雙擊摸切・跳過' },
  '탁자 빈 곳 더블탭으로 쯔모기리 · 후로 패스': { ja: '卓の空きスペースをダブルタップでツモ切り・鳴きパス', en: 'Double-tap empty table to tsumogiri or pass', 'zh-tw': '雙擊牌桌空白處摸切・跳過鳴牌' },
  '더블탭 쯔모기리': { ja: 'ダブルタップでツモ切り', en: 'Double-Tap Tsumogiri', 'zh-tw': '雙擊摸切' },
  '내 차례에 탁자 빈 곳을 두 번 탭해 쯔모기리해요': {
    ja: '自分の番に卓の空き部分を2回タップしてツモ切りします',
    en: 'Double-tap empty tabletop on your turn to tsumogiri',
    'zh-tw': '輪到自己時雙擊牌桌空白處直接摸切',
  },
  '더블탭 패스': { ja: 'ダブルタップでスキップ', en: 'Double-Tap Pass', 'zh-tw': '雙擊跳過' },
  '후로 선택 시 탁자 빈 곳을 두 번 탭해 패스해요': {
    ja: '鳴き選択時に卓の空き部分を2回タップしてスキップします',
    en: 'Double-tap empty tabletop on call prompts to pass',
    'zh-tw': '出現副露提示時雙擊牌桌空白處跳過',
  },
  '대국 기록은 자동으로 저장되며, 언제든 AI 복기 화면으로 넘길 수 있어요.': {
    ja: '対局記録は自動で保存され、いつでもAI牌譜検討へ送れます。',
    en: 'Match logs are saved automatically and can be sent to AI review anytime.',
    'zh-tw': '對局紀錄會自動儲存，隨時可送往 AI 復盤畫面檢視。',
  },
  '방총 위험도 표시': { ja: '放銃リスク表示', en: 'Show Deal-in Risk', 'zh-tw': '顯示放銃風險' },
  '배면': { ja: '牌背', en: 'Tile Back', 'zh-tw': '牌背' },
  '버린 뒤 평가': { ja: '打牌後に評価', en: 'After Discard', 'zh-tw': '捨牌後評價' },
  '버림패 음영과 직전 타패 쯔/테 표기로 쯔모기리·테다시 구분': {
    ja: '捨て牌の濃淡と直前打牌のツモ/手出し表示で区別',
    en: 'Highlight tsumogiri vs hand discards with shading and badges',
    'zh-tw': '以牌面陰影與最新捨牌標記區分摸切與手切',
  },
  '버림패 쯔모기리·테다시 음영 구분 켜기/끄기': {
    ja: '捨て牌のツモ切り・手出し色分けをオン/オフ',
    en: 'Toggle tsumogiri vs hand discard shading',
    'zh-tw': '開啟／關閉捨牌摸切與手切陰影區分',
  },
  '상단 2D / 3D 버튼': { ja: '上部の 2D / 3D ボタン', en: 'Top 2D / 3D button', 'zh-tw': '頂部 2D / 3D 按鈕' },
  '상단 AI 버튼 · 단축키 A': { ja: '上部 AI ボタン・ショートカット A', en: 'Top AI button · Shortcut A', 'zh-tw': '頂部 AI 按鈕・快捷鍵 A' },
  '상세': { ja: '詳細', en: 'Details', 'zh-tw': '詳細' },
  '상황·고민 정도에 따라 사람처럼 자연스럽게 딜레이': {
    ja: '状況や思考量に合わせて人間らしい自然な間を取ります',
    en: 'Natural human-like thinking delay based on complexity',
    'zh-tw': '依局面複雜度模擬接近真人的自然思考停頓',
  },
  '새 탁자 이미지 등록': { ja: '新しい卓画像を登録', en: 'Add new table mat image', 'zh-tw': '新增牌桌圖片' },
  '색상 초기화': { ja: '色をリセット', en: 'Reset Colors', 'zh-tw': '重設配色' },
  '손패 하단에 복기 화면과 동일한 패별 방총률(%)·위험도 바 표시': {
    ja: '手牌の下に検討画面と同じ牌別放銃率(%)・危険度バーを表示',
    en: 'Display per-tile deal-in probability (%) bars under your hand',
    'zh-tw': '於手牌下方顯示與復盤畫面相同的各牌放銃率(%)與風險條',
  },
  '실시간 AI 가이드 수준': { ja: 'リアルタイムAIガイド水準', en: 'Live AI Guide Level', 'zh-tw': '即時 AI 輔助等級' },
  '실시간 AI 가이드 수준 조정': { ja: 'リアルタイムAIガイド水準を変更', en: 'Adjust Live AI guide level', 'zh-tw': '調整即時 AI 輔助等級' },
  '실시간 AI 일치율': { ja: 'リアルタイムAI一致率', en: 'Live AI Match Rate', 'zh-tw': '即時 AI 一致率' },
  '실시간 AI 전환 (A: OFF → 직후 → 상시)': {
    ja: 'リアルタイムAI切替 (A: OFF → 打牌後 → 常時)',
    en: 'Cycle Live AI guide (A: OFF → After → Always)',
    'zh-tw': '切換即時 AI 輔助 (A：關閉 → 捨牌後 → 常駐)',
  },
  '실전 모드': { ja: '実戦モード', en: 'Practice Mode', 'zh-tw': '實戰模式' },
  '실전처럼 가이드 없이 두거나, 타패 직후 피드백만 보거나, 매 차례 추천 타패·확률을 상시로 표시할 수 있습니다.': {
    ja: '実戦同様にガイドなしで打つことも、打牌直後のフィードバックのみ表示したり、毎巡推奨打牌・確率を常時表示することもできます。',
    en: 'Play with no hints, get post-discard feedback only, or keep AI recommendations visible every turn.',
    'zh-tw': '可像實戰般完全不開提示、僅在捨牌後顯示評價，或每巡常駐顯示推薦捨牌與機率。',
  },
  '아까 보던 패보 복기 화면으로 돌아가기': {
    ja: '直前に見ていた牌譜検討画面へ戻る',
    en: 'Return to the paipu review you were viewing',
    'zh-tw': '返回剛才檢視的牌譜復盤畫面',
  },
  '외부 라이브러리 없이 가볍게 동작하는 입체 3D 마작 탁자 시점': {
    ja: '外部ライブラリなしで軽快に動く立体3D麻雀卓ビュー',
    en: 'Lightweight 3D perspective mahjong table with zero heavy dependencies',
    'zh-tw': '無須外部引擎即可流暢運行的輕量立體 3D 麻將桌視角',
  },
  '우라도라': { ja: '裏ドラ', en: 'Ura Dora', 'zh-tw': '裡寶牌' },
  '위': { ja: '位', en: '', 'zh-tw': '位' },
  '음성': { ja: 'ボイス', en: 'Voice', 'zh-tw': '語音' },
  '음성 볼륨': { ja: 'ボイス音量', en: 'Voice Volume', 'zh-tw': '語音音量' },
  '입체 원근 시점': { ja: '立体遠近ビュー', en: '3D perspective view', 'zh-tw': '立體透視視角' },
  '자가': { ja: '自家', en: 'Self', 'zh-tw': '自家' },
  '자동 북빼기': { ja: '自動北抜き', en: 'Auto Kita', 'zh-tw': '自動拔北' },
  '자동 옵션 툴바': { ja: 'オート操作バー', en: 'Auto-action toolbar', 'zh-tw': '自動操作列' },
  '자동 정리': { ja: '自動理牌', en: 'Auto Sort', 'zh-tw': '自動理牌' },
  '자동 조화': { ja: '自動調和', en: 'Auto Match', 'zh-tw': '自動配色' },
  '자동 쯔모기리': { ja: '自動ツモ切り', en: 'Auto Tsumogiri', 'zh-tw': '自動摸切' },
  '자동 화료 (론·쯔모)': { ja: '自動和了（ロン・ツモ）', en: 'Auto Win (Ron/Tsumo)', 'zh-tw': '自動和牌（榮和・自摸）' },
  '자연': { ja: '自然', en: 'Natural', 'zh-tw': '自然' },
  '저장된 탁자 이미지 관리': { ja: '保存済み卓画像の管理', en: 'Manage saved table mat images', 'zh-tw': '管理已儲存的牌桌圖片' },
  '점': { ja: '点', en: 'pts', 'zh-tw': '點' },
  '정': { ja: '理', en: 'S', 'zh-tw': '理' },
  '버': { ja: '切', en: 'D', 'zh-tw': '切' },
  '종국': { ja: '終局', en: 'End', 'zh-tw': '終局' },
  '지금까지 수순 중간 복기': { ja: 'ここまでの手順を途中検討', en: 'Review hands played so far', 'zh-tw': '中途中斷並復盤至今手順' },
  '직전 판단으로 무르기 (Z)': { ja: '直前の判断へ戻す (Z)', en: 'Undo to previous decision (Z)', 'zh-tw': '退回上一次判斷 (Z)' },
  '직접 색상 선택': { ja: '色を手動で選択', en: 'Pick custom color', 'zh-tw': '手動選擇顏色' },
  '쯔·테 구분': { ja: 'ツモ/手出', en: 'Tsumo/Hand', 'zh-tw': '摸切/手切' },
  '쯔모기리·테다시 구분': { ja: 'ツモ切り・手出し区別', en: 'Tsumogiri / Hand Distinction', 'zh-tw': '摸切與手切區分' },
  '처음 1회만 표시': { ja: '初回のみ表示', en: 'Shown once', 'zh-tw': '僅首次顯示' },
  '최근 AI 대국 기록': { ja: '最近のAI対局履歴', en: 'Recent AI Matches', 'zh-tw': '近期 AI 對局紀錄' },
  '최종 결과 →': { ja: '最終結果 →', en: 'Final Result →', 'zh-tw': '最終結果 →' },
  '클릭하면 파동 연출': { ja: 'クリックで波紋演出', en: 'Ripple animation on click', 'zh-tw': '點擊時顯示波紋特效' },
  '타패 곡선 이동·손패 정렬 모션 켜기/끄기': {
    ja: '打牌の軌道・手牌理牌モーションのオン/オフ',
    en: 'Toggle discard arc and hand sort animations',
    'zh-tw': '開啟／關閉捨牌軌跡與理牌動畫',
  },
  '탁자': { ja: '卓面', en: 'Mat', 'zh-tw': '牌桌' },
  '탁자 바깥': { ja: '卓の外枠', en: 'Outer Frame', 'zh-tw': '桌外背景' },
  '탁자 바깥 색상 직접 선택': { ja: '卓の外枠の色を手動選択', en: 'Pick custom outer frame color', 'zh-tw': '手動選擇桌外背景色' },
  '탁자 보기': { ja: '卓を見る', en: 'View Table', 'zh-tw': '檢視牌桌' },
  '탁자 색상 · 이미지': { ja: '卓の色・画像', en: 'Table Color & Image', 'zh-tw': '牌桌顏色與圖片' },
  '탁자 색상 직접 선택': { ja: '卓面の色を手動選択', en: 'Pick custom mat color', 'zh-tw': '手動選擇牌桌顏色' },
  '탁자 색상·이미지 및 다크/라이트 모드에 맞춰 자동 조화': {
    ja: '卓の色・画像やダーク/ライトモードに合わせて自動で調和',
    en: 'Automatically harmonizes with table mat color/image and light/dark theme',
    'zh-tw': '依牌桌配色、圖片及深淺主題自動調和',
  },
  '탁자 시점': { ja: '卓視点', en: 'Table View', 'zh-tw': '牌桌視角' },
  '탁자·바깥·배면 색상 선택을 기본값으로 초기화': {
    ja: '卓面・外枠・牌背の色を初期値にリセット',
    en: 'Reset mat, outer frame, and tile back colors to defaults',
    'zh-tw': '將牌桌、桌外與牌背顏色重設為預設值',
  },
  '테다시 빈칸 표시 후 깔끔하게 채움 (이동 모션 없음)': {
    ja: '手出しの隙間を表示してすっきり整理（移動アニメなし）',
    en: 'Clean gap-fill hand sort with minimal motion',
    'zh-tw': '顯示手切空位後俐落補齊（無移動動畫）',
  },
  '테다시 빈칸 후 스르륵 정렬 · 3D 곡선 타패 이동': {
    ja: '手出し後の滑らかな理牌・3D曲線打牌モーション',
    en: 'Smooth hand sliding sort and 3D curved discard motion',
    'zh-tw': '手切後滑順理牌與 3D 曲線捨牌動畫',
  },
  '판': { ja: '飜', en: 'Han', 'zh-tw': '飜' },
  '패': { ja: '牌', en: 'Tile', 'zh-tw': '牌' },
  '패 배면 색상': { ja: '牌背の色', en: 'Tile Back Color', 'zh-tw': '牌背顏色' },
  '패 배면 색상 직접 선택': { ja: '牌背の色を手動選択', en: 'Pick custom tile back color', 'zh-tw': '手動選擇牌背顏色' },
  '패 자동 정리': { ja: '自動理牌', en: 'Auto-Sort Hand', 'zh-tw': '自動整理手牌' },
  '패 정리': { ja: '理牌', en: 'Sort', 'zh-tw': '理牌' },
  '패별 방총 위험도 켜기/끄기': { ja: '牌別放銃リスク表示のオン/オフ', en: 'Toggle per-tile deal-in risk', 'zh-tw': '開啟／關閉各牌放銃風險顯示' },
  '패보 보기': { ja: '牌譜を見る', en: 'View Log', 'zh-tw': '檢視牌譜' },
  '편집': { ja: '編集', en: 'Edit', 'zh-tw': '編輯' },
  '현재 국면을 국면 제작기에서 바로 편집·분석': {
    ja: '現在の局面を局面作成エディタですぐ編集・解析',
    en: 'Open this position in Board Studio to edit and analyze',
    'zh-tw': '於局面編輯器直接編輯與分析目前局面',
  },
  '현재 국면을 국면 제작기에서 자유 편집': {
    ja: '現在の局面を局面作成エディタで自由編集',
    en: 'Freely edit this board in Board Studio',
    'zh-tw': '在局面編輯器自由編輯目前局面',
  },
  '호버: 점수차 미리보기 · 클릭: 1.5초 고정 (재클릭 해제)': {
    ja: 'ホバーで点差表示・クリックで1.5秒固定（再クリック解除）',
    en: 'Hover for point diff · click to pin 1.5s (click again to unpin)',
    'zh-tw': '懸停預覽分差・點擊固定 1.5 秒（再次點擊取消）',
  },
  '화': { ja: '和', en: 'W', 'zh-tw': '和' },
  '효과': { ja: '効果', en: 'SFX', 'zh-tw': '音效' },
  '효과음': { ja: '効果音', en: 'Sound FX', 'zh-tw': '音效' },
  '효과음 볼륨': { ja: '効果音音量', en: 'SFX Volume', 'zh-tw': '音效音量' },
  '후': { ja: '鳴', en: 'C', 'zh-tw': '副' },
  '후로 끄기': { ja: '鳴きなし', en: 'No Calls', 'zh-tw': '不副露' },
  '후로 끄기 (치·퐁·깡 스킵)': { ja: '鳴きなし（チー・ポン・カンをスルー）', en: 'No Calls (auto-pass Chi/Pon/Kan)', 'zh-tw': '關閉副露（自動跳過吃・碰・槓）' },
  '클릭해 접기': { ja: 'クリックして折りたたむ', en: 'Click to collapse', 'zh-tw': '點擊收合' },
  '클릭해 전체 설명 보기 · 위치로 이동': {
    ja: 'クリックして全文を表示・該当箇所へ移動',
    en: 'Click to expand full message & jump to location',
    'zh-tw': '點擊展開完整說明並跳至該位置',
  },
  '접기 ▴': { ja: '閉じる ▴', en: 'Collapse ▴', 'zh-tw': '收合 ▴' },
  '오류 목록 접기': { ja: 'エラー一覧を閉じる', en: 'Collapse issue list', 'zh-tw': '收合錯誤清單' },
  '도라 표시패를 최소 1장 설정하세요.': {
    ja: 'ドラ表示牌を少なくとも1枚設定してください。',
    en: 'Set at least 1 dora indicator tile.',
    'zh-tw': '請至少設定 1 張寶牌指示牌。',
  },
  '내 쯔모 차례입니다. 쯔모패 1장을 선택하세요.': {
    ja: '自家ツモ番です。ツモ牌を1枚選択してください。',
    en: 'It is your draw turn. Please select 1 drawn tile.',
    'zh-tw': '目前為自家摸牌回合，請選擇 1 張摸牌。',
  },
  '울기/론 판단할 상대와 그 상대의 버림패가 최소 1장 필요합니다.': {
    ja: '鳴き・ロン判定の対象となる他家と、その捨て牌が最低1枚必要です。',
    en: 'Select an opponent with at least 1 discard to analyze Call/Ron.',
    'zh-tw': '請選擇至少有 1 張捨牌的他家作為副露／榮和對象。',
  },
  '후로 직후 차례입니다. 국·점수에서 [후로 직후]로 전환하거나 자동 보정을 누르세요.': {
    ja: '副露直後の手番です。局・点数で「鳴き直後」へ切替えるか自動補正を押してください。',
    en: 'Turn is right after a call. Switch to "After Call" or press Auto-Fix.',
    'zh-tw': '目前為副露後打牌回合，請切換為「副露後打牌」或點擊自動校正。',
  },
  '일반 쯔모 차례입니다. 국·점수에서 [내 쯔모]로 전환하거나 자동 보정을 누르세요.': {
    ja: '通常ツモの手番です。局・点数で「自家ツモ」へ切替えるか自動補正を押してください。',
    en: 'Turn is a normal draw. Switch to "My Draw" or press Auto-Fix.',
    'zh-tw': '目前為一般摸牌回合，請切換為「自家摸牌」或點擊自動校正。',
  },
  '각 자리의 버림패 순차(턴)가 마작 규칙과 맞지 않습니다.': {
    ja: '各家の捨て牌順（巡目）が麻雀のルールと一致しません。',
    en: 'Discard turn order across seats does not match mahjong rules.',
    'zh-tw': '各家的捨牌順序（巡數）不符合麻將規則。',
  },
  // ---- Settings Reset ----
  '설정 초기화': { ja: '設定をリセット', en: 'Reset Settings', 'zh-tw': '重設設定' },
  '설정을 초기화할까요?': { ja: '設定をリセットしますか？', en: 'Reset all settings?', 'zh-tw': '要重設所有設定嗎？' },
  '테마, 화면 배율, 복기 화면 표시, 모델 색상, 탁별 Miai 설정, AI 대국 옵션을 모두 처음 상태로 되돌려요. 복기 기록, 다운로드한 모델, 북마크, 닉네임, 로그인 정보는 그대로 유지돼요.': {
    ja: 'テーマ・画面倍率・検討画面の表示設定・モデル配色・卓別 Miai 設定・AI対局オプションをすべて初期状態に戻します。解析履歴・ダウンロード済みモデル・ブックマーク・ニックネーム・ログイン情報はそのまま残ります。',
    en: 'Restores theme, display scale, review indicators, model colors, room Miai defaults, and AI Play options to defaults. Your reviews, downloaded models, bookmarks, nicknames, and login stay untouched.',
    'zh-tw': '將主題、畫面倍率、復盤介面顯示、模型配色、各場 Miai 設定與 AI 對局選項全部還原為預設值。復盤紀錄、已下載模型、書籤、暱稱與登入狀態皆會完整保留。',
  },
  '테마, 화면 배율, 복기 화면 표시, 모델 색상, 탁별 Miai 설정, AI 대국 옵션을 처음 상태로 되돌려요. 복기 기록, 다운로드한 모델, 북마크, 닉네임, 로그인 정보는 그대로 유지돼요.': {
    ja: 'テーマ・画面倍率・検討画面の表示設定・モデル配色・卓別 Miai 設定・AI対局オプションを初期状態に戻します。解析履歴・ダウンロード済みモデル・ブックマーク・ニックネーム・ログイン情報はそのまま残ります。',
    en: 'Restores theme, display scale, review indicators, model colors, room Miai defaults, and AI Play options to defaults. Your reviews, downloaded models, bookmarks, nicknames, and login stay untouched.',
    'zh-tw': '將主題、畫面倍率、復盤介面顯示、模型配色、各場 Miai 設定與 AI 對局選項還原為預設值。復盤紀錄、已下載模型、書籤、暱稱與登入狀態皆會完整保留。',
  },
  '모든 설정을 기본값으로 되돌렸어요.': {
    ja: 'すべての設定を初期値に戻しました。',
    en: 'All settings have been reset to defaults.',
    'zh-tw': '已將所有設定還原為預設值。',
  },
  // ---- PlayView / Models / Settings / Editor dynamic strings ----
  '진행 중인 대국': { ja: '進行中の対局', en: 'Game in Progress', 'zh-tw': '進行中的對局' },
  '남입 허용 · 3만점 미만': { ja: '南入あり · 3万点未満', en: 'Allow South Round · <30,000', 'zh-tw': '允許南入 · 未滿 3 萬點' },
  '남입 허용 · 4만점 미만': { ja: '南入あり · 4万点未満', en: 'Allow South Round · <40,000', 'zh-tw': '允許南入 · 未滿 4 萬點' },
  '서입 허용 · 3만점 미만': { ja: '西入あり · 3万点未満', en: 'Allow West Round · <30,000', 'zh-tw': '允許西入 · 未滿 3 萬點' },
  '서입 허용 · 4만점 미만': { ja: '西入あり · 4万点未満', en: 'Allow West Round · <40,000', 'zh-tw': '允許西入 · 未滿 4 萬點' },
  '서입 허용 (3만점 미만)': { ja: '西入あり（3万点未満）', en: 'Allow West Round (<30,000)', 'zh-tw': '允許西入（未滿 3 萬點）' },
  '서입 허용 (4만점 미만)': { ja: '西入あり（4万点未満）', en: 'Allow West Round (<40,000)', 'zh-tw': '允許西入（未滿 4 萬點）' },
  '비트 압축 자동 저장': { ja: '圧縮自動保存', en: 'Auto-saved (compressed)', 'zh-tw': '壓縮自動儲存' },
  '반장': { ja: '半荘', en: 'South', 'zh-tw': '半莊' },
  '동풍': { ja: '東風', en: 'East', 'zh-tw': '東風' },
  '4인 복기 기록 모델 우선순위': { ja: '4人麻雀 履歴モデル優先順', en: '4P Review History Model Priority', 'zh-tw': '四人復盤紀錄模型優先順序' },
  '3인 복기 기록 모델 우선순위': { ja: '3人麻雀 履歴モデル優先順', en: '3P Review History Model Priority', 'zh-tw': '三人復盤紀錄模型優先順序' },
  '오프라인 실물 마작 사진에서 손패·도라·버림패를 기기 내 ONNX로 자동 인식 (mAP50 91%)': {
    ja: '実写の麻雀卓写真から手牌・ドラ・捨て牌を端末内ONNXで自動認識 (mAP50 91%)',
    en: 'Detects hands, dora indicators, and discards from table photos offline via on-device ONNX (mAP50 91%)',
    'zh-tw': '透過裝置端 ONNX 從實體麻將照片自動辨識手牌、寶牌與捨牌 (mAP50 91%)',
  },
  '임시저장된 국면을 불러와 이어서 편집합니다.': {
    ja: '一時保存された局面を読み込んで編集を続けます。',
    en: 'Resumed your saved draft board.',
    'zh-tw': '已載入草稿局面並繼續編輯。',
  },
  '임시저장된 국면을 이어서 편집합니다': {
    ja: '一時保存された局面の編集を続けます',
    en: 'Resuming your saved draft board',
    'zh-tw': '繼續編輯草稿局面',
  },
  'Miai B · 밸런스': { ja: 'Miai B · バランス', en: 'Miai B · Balanced', 'zh-tw': 'Miai B · 均衡' },
  'Miai H · 대인 특화': { ja: 'Miai H · 人間寄り', en: 'Miai H · Human-like', 'zh-tw': 'Miai H · 人類風格' },
  'Miai 3P A · 1위 지향': { ja: 'Miai 3P A · トップ狙い', en: 'Miai 3P A · 1st-place', 'zh-tw': 'Miai 3P A · 爭一導向' },
  'Miai 3P B · 밸런스': { ja: 'Miai 3P B · バランス', en: 'Miai 3P B · Balanced', 'zh-tw': 'Miai 3P B · 均衡' },
  'Miai 3P C · 라스 회피': { ja: 'Miai 3P C · ラス回避', en: 'Miai 3P C · 4th-avoid', 'zh-tw': 'Miai 3P C · 避四導向' },
  'Miai A · 1위': { ja: 'Miai A · トップ', en: 'Miai A · 1st', 'zh-tw': 'Miai A · 爭一' },
  'Miai C · 라스회피': { ja: 'Miai C · ラス回避', en: 'Miai C · 4th-avoid', 'zh-tw': 'Miai C · 避四' },
  'Miai H · 인간': { ja: 'Miai H · 人間', en: 'Miai H · Human', 'zh-tw': 'Miai H · 人類' },
  'Miai 공통 핑크': { ja: 'Miai 共通ピンク', en: 'Miai Shared Pink', 'zh-tw': 'Miai 共用粉色' },
  '1위 지향': { ja: 'トップ狙い', en: '1st-place', 'zh-tw': '爭一導向' },
  '라스 회피': { ja: 'ラス回避', en: '4th-avoid', 'zh-tw': '避四導向' },
  '대인 특화': { ja: '人間寄り', en: 'Human-like', 'zh-tw': '人類風格' },
  '밸런스': { ja: 'バランス', en: 'Balanced', 'zh-tw': '均衡' },
  '16:9 (와이드 · FHD/QHD/4K)': { ja: '16:9（ワイド・FHD/QHD/4K）', en: '16:9 (Wide · FHD/QHD/4K)', 'zh-tw': '16:9（寬螢幕・FHD/QHD/4K）' },
  '21:9 (울트라와이드)': { ja: '21:9（ウルトラワイド）', en: '21:9 (Ultrawide)', 'zh-tw': '21:9（超寬螢幕）' },
  '3인마작 패보를 불러올 때 게임과 탁(Room)을 자동 인식해 기본 Miai 스타일(A·B·C)을 맞춰줍니다. 순정 기본값은 홀로라이브 마작 플래티넘·래디언스 A, 그 외 전부 B입니다.': {
    ja: '三麻の牌譜を読み込む際にプラットフォームと卓を自動判定し、既定の Miai スタイル（A・B・C）を選びます。初期値はホロライブ麻雀 -ホロじゃん- プラチナ・ラディアンスが A、その他はすべて B です。',
    en: 'Automatically selects the default 3P Miai style (A, B, or C) based on the platform and room. Built-in default is A for hololive Mahjong -HOLOJONG- Platinum/Radiance and B for all others.',
    'zh-tw': '載入三人麻將牌譜時會自動識別平台與場別並套用預設 Miai 風格（A・B・C）。原廠預設為 hololive 麻將 -HOLOJONG- 白金／璀璨 A，其餘皆為 B。',
  },
  '3인마작 패보를 불러올 때 게임과 탁을 자동 인식해 기본 Miai 스타일을 맞춰줘요. 기본값은 홀로라이브 마작 플래티넘·래디언스 A, 그 외는 B예요.': {
    ja: '三麻の牌譜を読み込む際にプラットフォームと卓を自動判定し、既定の Miai スタイルを合わせます。初期値はホロライブ麻雀 -ホロじゃん- プラチナ・ラディアンスが A、その他は B です。',
    en: 'Automatically matches the default 3P Miai style to the platform and room. Built-in default is A for hololive Mahjong -HOLOJONG- Platinum/Radiance and B for all others.',
    'zh-tw': '載入三人麻將牌譜時會自動識別平台與場別並套用預設 Miai 風格。預設為 hololive 麻將 -HOLOJONG- 白金／璀璨 A，其餘皆為 B。',
  },
  '4인마작 패보를 불러올 때 게임과 탁을 자동 인식해 기본 Miai 스타일을 맞춰줘요. 게임 기본값을 정한 뒤 탁별로 따로 덮어쓸 수 있어요.': {
    ja: '四麻の牌譜を読み込む際にプラットフォームと卓を自動判定し、既定の Miai スタイルを合わせます。プラットフォーム別の既定値を決めたあと、卓ごとに上書きできます。',
    en: 'Automatically matches the default 4P Miai style to the platform and room. Set a platform default and override individual rooms below.',
    'zh-tw': '載入四人麻將牌譜時會自動識別平台與場別並套用預設 Miai 風格。可先設定平台預設，再依各場別覆寫。',
  },
  '4인마작 패보를 불러올 때 게임과 탁을 자동 인식해 기본 Prism 4.0 스타일을 맞춰줘요. 기본값은 Miai 4인마작과 동일하게 Miai B는 Balance, Miai C는 Defense로 연결돼요.': {
    ja: '四麻の牌譜を読み込む際にプラットフォームと卓を自動判定し、既定の Prism 4.0 スタイルを合わせます。初期値は Miai 四麻と同じく Miai B が Balance、Miai C が Defense に対応します。',
    en: 'Automatically matches the default 4P Prism 4.0 style to the platform and room. Built-in defaults mirror 4P Miai: Miai B maps to Balance and Miai C maps to Defense.',
    'zh-tw': '載入四人麻將牌譜時會自動識別平台與場別並套用預設 Prism 4.0 風格。預設與 Miai 四麻一致，Miai B 對應 Balance、Miai C 對應 Defense。',
  },
  '게임 · 탁별 기본 AI 설정': {
    ja: 'ゲーム・卓別の既定 AI 設定',
    en: 'Default AI by Game & Room',
    'zh-tw': '各遊戲與場別預設 AI 設定',
  },
  '종목별 기본 AI 설정': {
    ja: '種目別の既定 AI 設定',
    en: 'Default AI settings by mode',
    'zh-tw': '各模式預設 AI 設定',
  },
  '로컬 모델에서 Prism 4.0이나 Miai를 한 번 받아두면, 다음부터는 인터넷 없이도 바로 복기할 수 있어요.': {
    ja: 'ローカルモデルから Prism 4.0 や Miai を一度取得しておけば、次からはオフラインでもすぐ検討できます。',
    en: 'Download Prism 4.0 or Miai once in Local Models, and you can review games anytime even offline.',
    'zh-tw': '在本地模型中下載一次 Prism 4.0 或 Miai，之後即使離線也能立即開始複盤。',
  },
  '1. 작혼·천봉·마작일번가·홀로라이브 마작 패보 링크를 넣거나 패보 파일을 불러와요.': {
    ja: '1. 雀魂・天鳳・麻雀一番街・ホロライブ麻雀 -ホロじゃん- の牌譜リンクやファイルを読み込みます。',
    en: '1. Paste a Mahjong Soul, Tenhou, Riichi City, or hololive Mahjong -HOLOJONG- replay link or load a replay file.',
    'zh-tw': '1. 貼上雀魂、天鳳、麻雀一番街或 hololive 麻將 -HOLOJONG- 牌譜連結，或匯入牌譜檔案。',
  },
  '탭에서 Prism 4.0이나 Miai, PxR 모델을 내려받아 주세요.': {
    ja: 'タブから Prism 4.0 や Miai、PxR モデルをダウンロードしてください。',
    en: 'tab to download Prism 4.0, Miai, or PxR models.',
    'zh-tw': '分頁下載 Prism 4.0、Miai 或 PxR 模型。',
  },
  '3. 복기를 시작하면 퀴즈와 국면 편집까지 내 기기 안에서 바로 이어서 쓸 수 있어요.': {
    ja: '3. 検討を始めると、クイズや局面編集まで端末内ですぐ続けて使えます。',
    en: '3. Once reviewed, you can jump straight into blunder quizzes and Board Studio right on your device.',
    'zh-tw': '3. 開始複盤後，測驗模式與局面編輯也能直接在本機內無縫銜接使用。',
  },
  'Miai 4인': { ja: 'Miai 四麻', en: 'Miai 4P', 'zh-tw': 'Miai 四麻' },
  'Miai 3인': { ja: 'Miai 三麻', en: 'Miai 3P', 'zh-tw': 'Miai 三麻' },
  'Prism v4 4인': { ja: 'Prism v4 四麻', en: 'Prism v4 4P', 'zh-tw': 'Prism v4 四麻' },
  'Miai 4인 초기화': { ja: 'Miai 四麻を初期化', en: 'Reset Miai 4P', 'zh-tw': '重設 Miai 四麻' },
  'Miai 3인 초기화': { ja: 'Miai 三麻を初期化', en: 'Reset Miai 3P', 'zh-tw': '重設 Miai 三麻' },
  'Prism v4 초기화': { ja: 'Prism v4 を初期化', en: 'Reset Prism v4', 'zh-tw': '重設 Prism v4' },
  '구버전': { ja: '旧バージョン', en: 'Legacy', 'zh-tw': '舊版本' },
  'Prism 4.0으로 갈아타 보세요': {
    ja: 'Prism 4.0 に乗り換えてみましょう',
    en: 'Switch to Prism 4.0',
    'zh-tw': '試試升級至 Prism 4.0',
  },
  '현재 설치된 Prism 3.0은 이전 버전이에요. 스타일별 4.0 모델로 더 정확하게 복기할 수 있어요.': {
    ja: '現在の Prism 3.0 は旧バージョンです。スタイル別の 4.0 モデルでより高精度に検討できます。',
    en: 'Your installed Prism 3.0 is a previous version. Review more accurately with style-specific 4.0 models.',
    'zh-tw': '目前已安裝的 Prism 3.0 為舊版本，改用不同風格的 4.0 模型可獲得更精準的複盤結果。',
  },
  '4.0 3종 받기': { ja: '4.0 全3種を取得', en: 'Get all 3 v4.0', 'zh-tw': '下載全部 3 款 4.0' },
  'Prism 4.0이 새로 나왔어요': {
    ja: 'Prism 4.0 が登場しました',
    en: 'Prism 4.0 is now available',
    'zh-tw': 'Prism 4.0 已推出',
  },
  '기존 Prism 3.0보다 훨씬 강한 새 버전이에요. Balance · Defense · Attack 3종으로 바로 업그레이드해 보세요.': {
    ja: '従来の Prism 3.0 より大幅に強い新バージョンです。Balance・Defense・Attack の 3 種へぜひアップグレードしてください。',
    en: 'Much stronger than Prism 3.0. Upgrade to the new Balance, Defense, and Attack models.',
    'zh-tw': '比舊版 Prism 3.0 更強大的新版本，歡迎升級體驗 Balance・Defense・Attack 3 種風格模型。',
  },
  '새 버전 Epsilon-Prism 4.0 모델이 추가됐어요. Balance · Defense · Attack 스타일별 최신 모델로 복기해 보세요.': {
    ja: '新バージョンの Epsilon-Prism 4.0 が追加されました。Balance・Defense・Attack のスタイル別最新モデルで検討してみてください。',
    en: 'New Epsilon-Prism 4.0 models are here. Review with the latest Balance, Defense, and Attack styles.',
    'zh-tw': '新增 Epsilon-Prism 4.0 模型，立即下載 Balance・Defense・Attack 最新風格模型進行複盤。',
  },
  '기존 Prism 3.0보다 훨씬 강한 새 버전이에요. Balance · Defense · Attack 3종을 설치해 대국해 보세요.': {
    ja: '従来の Prism 3.0 より大幅に強い新バージョンです。Balance・Defense・Attack の 3 種を入れて対局してみてください。',
    en: 'Much stronger than Prism 3.0. Install the new Balance, Defense, and Attack models to play against.',
    'zh-tw': '比舊版 Prism 3.0 更強大的新版本，安裝 Balance・Defense・Attack 3 種模型即可開局對戰。',
  },
  '새 버전 Epsilon-Prism 4.0 모델이 추가됐어요. Balance · Defense · Attack 스타일별 모델로 대국해 보세요.': {
    ja: '新バージョンの Epsilon-Prism 4.0 が追加されました。Balance・Defense・Attack のスタイル別モデルと対局してみてください。',
    en: 'New Epsilon-Prism 4.0 models are here. Install Balance, Defense, or Attack to play against them.',
    'zh-tw': '新增 Epsilon-Prism 4.0 模型，安裝 Balance・Defense・Attack 風格模型即可開局對戰。',
  },
  'Prism 4.0 설치하기': {
    ja: 'Prism 4.0 をインストール',
    en: 'Install Prism 4.0',
    'zh-tw': '安裝 Prism 4.0',
  },
  'Balance · Defense · Attack 스타일별 최신 모델로 복기해 보세요.': {
    ja: 'Balance・Defense・Attack の最新モデルで検討してみましょう。',
    en: 'Review with the latest Balance, Defense, and Attack models.',
    'zh-tw': '使用最新的 Balance・Defense・Attack 風格模型進行複盤。',
  },
  'Balance 받기': { ja: 'Balance を取得', en: 'Get Balance', 'zh-tw': '下載 Balance' },
  '3종 보기': { ja: '3種を見る', en: 'View all 3', 'zh-tw': '查看 3 款' },
  '4인마작은 Prism 4.0이나 Miai부터 받아두면 바로 복기할 수 있어요.': {
    ja: '四麻は Prism 4.0 または Miai を入れておくとすぐ検討できます。',
    en: 'For 4P reviews, start by downloading Prism 4.0 or Miai.',
    'zh-tw': '四人麻將建議先下載 Prism 4.0 或 Miai 即可立即開始複盤。',
  },
  '4인마작 밸런스 · 평균 순위 최적화 기본 추천 AI': {
    ja: '四麻バランス・平均順位最適化の基本おすすめ AI',
    en: '4P Balance · Average-placement default AI',
    'zh-tw': '四麻平衡型・平均順位最佳化推薦 AI',
  },
  '4인마작 수비형 · 라스 회피 천봉 단 포인트 AI': {
    ja: '四麻守備型・ラス回避・天鳳段位ポイント AI',
    en: '4P Defense · Avoid-4th Tenhou dan-pt AI',
    'zh-tw': '四麻防守型・避四天鳳段位點數 AI',
  },
  '4인마작 공격형 · 1위 지향 판단 AI': {
    ja: '四麻攻撃型・1位志向の判断 AI',
    en: '4P Attack · 1st-place aggressive AI',
    'zh-tw': '四麻攻擊型・追求第 1 名 AI',
  },
  '이전 버전 · 가볍고 빠른 4인마작 기대점수 AI': {
    ja: '旧バージョン・軽量で高速な四麻期待値 AI',
    en: 'Previous version · Lightweight fast 4P EV AI',
    'zh-tw': '舊版本・輕量快速的四麻期望值 AI',
  },
  '모바일에서는 가볍고 빠른 Prism v4나 PxR을 추천해요. Miai는 모델이 무거워 버벅일 수 있어요.': {
    ja: 'モバイルでは軽量で高速な Prism v4 や PxR がおすすめです。Miai は重く動作がカクつく場合があります。',
    en: 'On mobile, lightweight Prism v4 or PxR is recommended. Miai is heavier and may feel sluggish.',
    'zh-tw': '行動裝置建議使用輕量快速的 Prism v4 或 PxR，Miai 模型較重可能會稍微卡頓。',
  },
  'Balance · 균형': { ja: 'Balance · バランス', en: 'Balance', 'zh-tw': 'Balance · 平衡' },
  'Defense · 라스 회피': { ja: 'Defense · ラス回避', en: 'Defense · Avoid 4th', 'zh-tw': 'Defense · 避四' },
  'Attack · 1등 지향': { ja: 'Attack · トップ狙い', en: 'Attack · 1st place', 'zh-tw': 'Attack · 爭一' },
  '4.0 밸런스 · 평균 순위 최적화 AI': {
    ja: '4.0 バランス・平均順位最適化 AI',
    en: '4.0 Balance · Average-placement AI',
    'zh-tw': '4.0 平衡型・平均順位最佳化 AI',
  },
  '4.0 수비형 · 라스 회피 · 천봉 단 포인트': {
    ja: '4.0 守備型・ラス回避・天鳳段位ポイント',
    en: '4.0 Defense · Avoid 4th · Tenhou dan pt',
    'zh-tw': '4.0 防守型・避四・天鳳段位點數',
  },
  '4.0 공격형 · 1위 지향 판단 AI': {
    ja: '4.0 攻撃型・1位志向 AI',
    en: '4.0 Attack · 1st-place focus AI',
    'zh-tw': '4.0 攻擊型・追求第 1 名 AI',
  },
  '3.0 이전 버전 · 가볍고 빠른 4인마작 AI': {
    ja: '3.0 旧バージョン・軽量で高速な四麻 AI',
    en: '3.0 Legacy · Lightweight fast 4P AI',
    'zh-tw': '3.0 舊版本・輕量快速四麻 AI',
  },
  'AI 모델 색상과 그라데이션을 기본값으로 되돌렸습니다.': {
    ja: 'AIモデルの配色とグラデーションを初期値に戻しました。',
    en: 'AI model colors and gradients reset to defaults.',
    'zh-tw': '已將 AI 模型配色與漸層重設為預設值。',
  },
  '게임·탁별 Miai 기본 설정을 전체 초기화했습니다.': {
    ja: 'プラットフォーム・卓別の Miai 既定設定をすべてリセットしました。',
    en: 'Reset all platform and room Miai defaults.',
    'zh-tw': '已重設全部平台與場別的 Miai 預設設定。',
  },
  'AI 대국 설정을 기본값으로 초기화했습니다.': {
    ja: 'AI対局の設定を初期値に戻しました。',
    en: 'AI Play settings reset to defaults.',
    'zh-tw': '已將 AI 對局設定重設為預設值。',
  },
  '이어할 수 있는 진행 중인 대국이 없습니다.': {
    ja: '再開できる進行中の対局がありません。',
    en: 'No saved game in progress to resume.',
    'zh-tw': '目前沒有可繼續的進行中對局。',
  },
  '탐색 중…': { ja: '検索中…', en: 'Searching…', 'zh-tw': '搜尋中…' },
  '릴리스 탐색': { ja: 'リリース検索', en: 'Find Releases', 'zh-tw': '搜尋版本' },
  '직접 링크': { ja: '直リンク', en: 'Direct link', 'zh-tw': '直接連結' },
  '바로 등록': { ja: 'すぐ登録', en: 'Install', 'zh-tw': '立即安裝' },
  '저장 중…': { ja: '保存中…', en: 'Saving…', 'zh-tw': '儲存中…' },
  '연결 중…': { ja: '接続中…', en: 'Connecting…', 'zh-tw': '連線中…' },
  '미설치': { ja: '未導入', en: 'Not Installed', 'zh-tw': '未安裝' },
  'AI끔': { ja: 'AIオフ', en: 'AI Off', 'zh-tw': 'AI 關' },
  'AI상시': { ja: 'AI常時', en: 'AI Always', 'zh-tw': 'AI 常駐' },
  'AI직후': { ja: 'AI直後', en: 'AI After', 'zh-tw': 'AI 事後' },
  'AI 끄기': { ja: 'AI オフ', en: 'AI Off', 'zh-tw': '關閉 AI' },
  'AI 버린 직후': { ja: 'AI 打牌直後', en: 'AI After Discard', 'zh-tw': '打牌後顯示 AI' },
  'AI 항상 보기': { ja: 'AI 常時表示', en: 'AI Always On', 'zh-tw': '常駐顯示 AI' },
  '실시간 AI 전환 · 단축키 A: OFF → 직후 → 상시': {
    ja: 'リアルタイムAI切替・ショートカット A: OFF → 直後 → 常時',
    en: 'Toggle Live AI · Key A: OFF → After → Always',
    'zh-tw': '切換即時 AI・快捷鍵 A：關閉 → 打牌後 → 常駐',
  },
  '← 패보 복기': { ja: '← 検討へ', en: '← Review', 'zh-tw': '← 復盤' },
  '✓ 일치': { ja: '✓ 一致', en: '✓ Match', 'zh-tw': '✓ 一致' },
  '✕ 악수': { ja: '✕ 悪手', en: '✕ Blunder', 'zh-tw': '✕ 惡手' },
  '? 대기패': { ja: '? 待ち牌', en: '? Waits', 'zh-tw': '? 聽牌' },
  '국 종료': { ja: '局終了', en: 'Hand End', 'zh-tw': '本局結束' },
  '놓으면 리치 선언': { ja: '離すとリーチ宣言', en: 'Release to declare Riichi', 'zh-tw': '放開即宣告立直' },
  '놓으면 타패': { ja: '離すと打牌', en: 'Release to discard', 'zh-tw': '放開即捨牌' },
  '채워넣을 남은 패가 부족합니다.': { ja: '補充できる残り牌が不足しています。', en: 'Not enough remaining tiles to fill.', 'zh-tw': '剩餘牌數不足，無法補齊。' },
  '남은 패산이 부족해 1순 진행할 수 없습니다.': {
    ja: '残りの牌山が不足しているため1巡進められません。',
    en: 'Not enough tiles left in the wall to advance 1 turn.',
    'zh-tw': '剩餘牌山不足，無法前進 1 巡。',
  },
  // ---- Loading screens, Feedback modal, Alt texts, Tooltips ----
  '국면 제작기 준비 중': { ja: '局面作成エディタを準備中', en: 'Preparing Board Studio…', 'zh-tw': '正在準備局面編輯器…' },
  '경향': { ja: '傾向', en: 'Tendency', 'zh-tw': '傾向' },
  '이메일 복사': { ja: 'メールをコピー', en: 'Copy Email', 'zh-tw': '複製信箱' },
  '탁자 확인 중': { ja: '卓を確認中', en: 'Viewing Table', 'zh-tw': '檢視牌桌中' },
  '나니키루 미리보기': { ja: '何切るプレビュー', en: 'What-to-Discard preview', 'zh-tw': '何切預覽圖' },
  '원본 확대 사진': { ja: '元の拡大写真', en: 'Zoomed original photo', 'zh-tw': '原始放大照片' },
  '업로드된 마작 사진': { ja: 'アップロードされた麻雀写真', en: 'Uploaded mahjong photo', 'zh-tw': '已上傳的麻將照片' },
  '원본 마작 사진': { ja: '元の麻雀写真', en: 'Original mahjong photo', 'zh-tw': '原始麻將照片' },
  '이미지는 이 기기에만 저장되며 외부로 전송되지 않습니다': {
    ja: '画像はこの端末内のみに保存され、外部へ送信されません',
    en: 'Images are stored only on this device and never uploaded',
    'zh-tw': '圖片僅儲存在本機裝置，絕不傳送至外部伺服器',
  },
  '내용을 5자 이상 적어 주세요.': {
    ja: '内容を5文字以上で入力してください。',
    en: 'Please enter at least 5 characters.',
    'zh-tw': '請輸入至少 5 個字元的內容。',
  },
  '보내는 중…': { ja: '送信中…', en: 'Sending…', 'zh-tw': '傳送中…' },
  '지금은 전송하지 못했어요. 잠시 후 다시 시도해 주세요.': {
    ja: '現在送信できませんでした。少し時間をおいてお試しください。',
    en: 'Could not send right now. Please try again shortly.',
    'zh-tw': '目前無法傳送，請稍後再試。',
  },
  '피드백을 잘 받았어요.': {
    ja: 'フィードバックを受け取りました。',
    en: 'Feedback received. Thank you!',
    'zh-tw': '已收到您的意見回饋，感謝您！',
  },
  '전송하지 못했어요. 아래 이메일이나 GitHub를 이용해 주세요.': {
    ja: '送信できませんでした。下のメールまたは GitHub をご利用ください。',
    en: 'Failed to send. Please use the email or GitHub link below.',
    'zh-tw': '傳送失敗，請改用下方的電子郵件或 GitHub。',
  },
  '동장': { ja: '東場', en: 'East Round', 'zh-tw': '東場' },
  '남장': { ja: '南場', en: 'South Round', 'zh-tw': '南場' },
  '서장': { ja: '西場', en: 'West Round', 'zh-tw': '西場' },
  '북장': { ja: '北場', en: 'North Round', 'zh-tw': '北場' },
  '4인 마작 (없음)': { ja: '4人麻雀 (未導入)', en: '4P (None)', 'zh-tw': '四人麻將 (無模型)' },
  '3인 마작 (없음)': { ja: '3人麻雀 (未導入)', en: '3P (None)', 'zh-tw': '三人麻將 (無模型)' },
  '등록 시 자동 선택': { ja: '登録時に自動選択', en: 'Auto-selected when registered', 'zh-tw': '登錄時自動選取' },
  '미확인 패 · 눌러서 바로 고치기': {
    ja: '不明な牌・タップしてすぐ修正',
    en: 'Unknown tile · tap to fix',
    'zh-tw': '未確認牌・點擊立即修正',
  },
  '? 바로 고치기': { ja: '「?」をすぐ修正', en: 'Quick-Fix ?', 'zh-tw': '一鍵修正 ?' },
  '후로패 변경 중': { ja: '副露を変更中', en: 'Editing Meld', 'zh-tw': '正在變更副露' },
  '전체 음소거': { ja: 'すべてミュート', en: 'Mute All', 'zh-tw': '全部靜音' },
  '전체 음소거 해제': { ja: 'すべてミュート解除', en: 'Unmute All', 'zh-tw': '取消全部靜音' },
  '효과음 음소거': { ja: '効果音をミュート', en: 'Mute SFX', 'zh-tw': '靜音音效' },
  '효과음 음소거 해제': { ja: '効果音ミュート解除', en: 'Unmute SFX', 'zh-tw': '取消音效靜音' },
  '음성 음소거': { ja: 'ボイスをミュート', en: 'Mute Voice', 'zh-tw': '靜音語音' },
  '음성 음소거 해제': { ja: 'ボイスミュート解除', en: 'Unmute Voice', 'zh-tw': '取消語音靜音' },
  '2D 탑뷰 탁자로 전환': { ja: '2Dトップビュー卓に切替', en: 'Switch to 2D top-down table', 'zh-tw': '切換為 2D 俯視牌桌' },
  '3D 탁자 시점으로 전환': { ja: '3D卓視点に切替', en: 'Switch to 3D table view', 'zh-tw': '切換為 3D 牌桌視角' },
  '툴바 접기': { ja: 'ツールバーを閉じる', en: 'Collapse toolbar', 'zh-tw': '收合工具列' },
  '툴바 펼치기': { ja: 'ツールバーを開く', en: 'Expand toolbar', 'zh-tw': '展開工具列' },
  '리치 상태': { ja: '立直状態', en: 'Riichi declared', 'zh-tw': '立直狀態' },
  '클릭해 상대 손패 설정': { ja: 'クリックして他家手牌を設定', en: 'Click to edit opponent hand', 'zh-tw': '點擊設定他家手牌' },
  '상대 손패 장수가 부족합니다 (클릭해 수정)': {
    ja: '他家の手牌枚数が不足しています（クリックで修正）',
    en: 'Opponent hand is missing tiles (click to fix)',
    'zh-tw': '他家手牌張數不足（點擊修正）',
  },
  '도라표시패 1장 이상 필요합니다 (클릭해 입력)': {
    ja: 'ドラ表示牌が1枚以上必要です（クリックで入力）',
    en: 'At least 1 dora indicator required (click to add)',
    'zh-tw': '至少需要 1 張寶牌指示牌（點擊輸入）',
  },
  '클릭해 도라표시패 편집': { ja: 'クリックしてドラ表示牌を編集', en: 'Click to edit dora indicators', 'zh-tw': '點擊編輯寶牌指示牌' },
  '뒤로가기 (Ctrl+Z)': { ja: '元に戻す (Ctrl+Z)', en: 'Undo (Ctrl+Z)', 'zh-tw': '復原 (Ctrl+Z)' },
  '앞으로가기 (Ctrl+Y)': { ja: 'やり直す (Ctrl+Y)', en: 'Redo (Ctrl+Y)', 'zh-tw': '重做 (Ctrl+Y)' },
  '쯔모패 버리기 (쯔모기리)': { ja: 'ツモ牌を切る（ツモ切り）', en: 'Discard drawn tile (Tsumogiri)', 'zh-tw': '打出摸牌（摸切）' },
  '손패 버리기 (테다시)': { ja: '手牌から切る（手出し）', en: 'Discard from hand', 'zh-tw': '從手牌打出（手切）' },
  'Microsoft Store에서 바로 설치해요': {
    ja: 'Microsoft Store からすぐインストールできます',
    en: 'Install directly from Microsoft Store',
    'zh-tw': '直接從 Microsoft Store 安裝',
  },
  'Windows 설치 파일을 내려받아요': {
    ja: 'Windows インストーラーをダウンロードします',
    en: 'Download Windows installer',
    'zh-tw': '下載 Windows 安裝檔',
  },
  'Google Play에서 바로 설치해요': {
    ja: 'Google Play からすぐインストールできます',
    en: 'Install directly from Google Play',
    'zh-tw': '直接從 Google Play 安裝',
  },
  'Android 설치 파일을 내려받아요': {
    ja: 'Android インストールファイル (APK) をダウンロードします',
    en: 'Download Android APK installer',
    'zh-tw': '下載 Android 安裝檔 (APK)',
  },
  // ---- Scenario Editor tabs, toolbar, lobby, cursor header ----
  '분석·공유': { ja: '解析・共有', en: 'Analyze/Share', 'zh-tw': '分析・分享' },
  '손패 비공개': { ja: '手牌非公開', en: 'Hide Hands', 'zh-tw': '隱藏手牌' },
  '손패 공개': { ja: '手牌公開', en: 'Show Hands', 'zh-tw': '顯示手牌' },
  '기록·저장': { ja: '履歴・保存', en: 'Saves', 'zh-tw': '紀錄・儲存' },
  '자동 기록': { ja: '自動記録', en: 'Auto-saved', 'zh-tw': '自動紀錄' },
  '내보내기': { ja: 'エクスポート', en: 'Export', 'zh-tw': '匯出' },
  '기록': { ja: '記録', en: 'Saved', 'zh-tw': '紀錄' },
  '내 쯔모패 선택': { ja: '自家ツモ牌を選択', en: 'Select Drawn Tile', 'zh-tw': '選擇自家摸牌' },
  '3인 북빼기(北) 편집': { ja: '三麻 北抜き編集', en: 'Edit 3P Kita (North)', 'zh-tw': '編輯三人拔北 (北)' },
  // ---- Home Download Badges & Multiline Paragraphs ----
  'Windows 앱 받기': { ja: 'Windows アプリを入手', en: 'Get Windows App', 'zh-tw': '下載 Windows 版' },
  'Android 앱 받기': { ja: 'Android アプリを入手', en: 'Get Android App', 'zh-tw': '下載 Android 版' },
  '내 기기에 저장된': { ja: '端末に保存された', en: 'Review replays instantly on-device using locally stored ', 'zh-tw': '使用儲存在裝置本機的' },
  '모델로 서버 대기 없이 패보를 복기해요.': {
    ja: 'モデルで、サーバー待ちなしに牌譜を検討できます。',
    en: ' models—no server queue required.',
    'zh-tw': '模型，無須等待伺服器即可立即復盤。',
  },
  '직접 배포한': { ja: '自分でデプロイした', en: 'Convert replay URLs directly with your self-hosted ', 'zh-tw': '使用自行架設的' },
  '로 작혼·천봉 패보 URL을 바로 변환합니다.': {
    ja: 'で雀魂・天鳳などの牌譜URLを直接変換します。',
    en: ' server.',
    'zh-tw': '立即轉換雀魂與天鳳等牌譜網址。',
  },
  '로그인하면': { ja: 'ログインすると', en: 'Sign in to automatically sync ', 'zh-tw': '登入後即可於電腦網頁、手機網頁與 App 間自動同步' },
  '이 PC 웹 · 모바일 웹 · 앱 간 자동으로 동기화됩니다.': {
    ja: 'が PC Web・モバイル Web・アプリ間で自動同期されます。',
    en: ' across desktop web, mobile web, and native apps.',
    'zh-tw': '。',
  },
  '로그인하지 않아도 아래 닉네임과 메인 모델 설정은 브라우저 로컬에 저장되어 바로 적용됩니다.': {
    ja: 'ログインしなくても、下のニックネームとメインモデル設定はブラウザに保存されすぐ適用されます。',
    en: 'Even without signing in, nicknames and primary model settings below are saved locally and applied right away.',
    'zh-tw': '即使不登入，下方的暱稱與主要模型設定也會儲存在瀏覽器本機並立即生效。',
  },
  '여러 모델을 함께 복기한 경우 여기서 정한 우선순위대로 복기 기록 왼쪽부터 표시되며 1순위 모델이 기본으로 열립니다.': {
    ja: '複数モデルで解析した場合、ここで設定した優先順に左から表示され、1位のモデルが既定で開きます。',
    en: 'When multiple models review the same game, they appear left-to-right in this order and #1 opens by default.',
    'zh-tw': '同時以多個模型復盤時，將依此處順序由左至右顯示，並預設開啟第 1 順位模型。',
  },
  '복기 화면의 기본 레이아웃과 보조 지표를 개별적으로 켜거나 끌 수 있습니다. (복기 화면 우측 상단 「표시」 버튼에서도 즉시 전환 가능)': {
    ja: '検討画面の既定レイアウトや補助指標を個別にオン/オフできます（検討画面右上の設定ボタンからもすぐ切替可能）。',
    en: 'Toggle default review layout and secondary metrics individually (also accessible via the top-right settings button during review).',
    'zh-tw': '可個別開關復盤畫面的預設版面與輔助指標（亦可於復盤畫面右上角設定按鈕隨時切換）。',
  },
  '로그인 없이 사용 중이라면 복기 기록, 북마크, 닉네임과 설정을 파일로 안전하게 보관해 두세요. 기기를 바꾸거나 브라우저 기록을 정리할 때 바로 불러올 수 있어요.': {
    ja: 'ログインせずに利用している場合は、解析履歴・ブックマーク・ニックネーム・設定をファイルに保存しておくと安心です。機種変更やブラウザ整理のときにすぐ復元できます。',
    en: 'Using without sign-in? Save your reviews, bookmarks, nicknames, and settings to a backup file so you can restore anytime on a new device.',
    'zh-tw': '若未登入使用，建議將復盤紀錄、書籤、暱稱與設定匯出成備份檔，更換裝置或清除瀏覽器資料時即可一鍵還原。',
  },
  '필터를 완화하거나 [새 복기] 탭에서 패보를 분석해 보세요.': {
    ja: 'フィルター条件を緩めるか、「新規解析」タブから牌譜を解析してみてください。',
    en: 'Try relaxing your filters or review a game in the Review tab.',
    'zh-tw': '請放寬篩選條件，或前往「新復盤」分頁分析牌譜。',
  },
  'ZIP이나 폴더를 통째로 올려도 필요한 파일만 알아서 찾아 등록해요.': {
    ja: 'ZIP やフォルダごと入れても、必要なファイルだけを自動で見つけて登録します。',
    en: 'Drop an entire ZIP or folder—only the required model files are automatically extracted and registered.',
    'zh-tw': '即使整個 ZIP 或資料夾一起匯入，也會自動找出所需模型檔案並登錄。',
  },
  '를 지원해요.': { ja: 'に対応しています。', en: ' are supported.', 'zh-tw': '。' },
  '폴더 통째로 선택': { ja: 'フォルダごと選択', en: 'Select Folder', 'zh-tw': '選擇整個資料夾' },
  '올린 모델은 내 기기에만 저장되며 외부로 전송되지 않아요. 다른 구조로 만든 모델은': {
    ja: '登録したモデルは端末内のみに保存され、外部には送信されません。別構造のモデルは',
    en: 'Uploaded models stay strictly on your device and are never transmitted externally. Other architectures can be converted to ',
    'zh-tw': '匯入的模型僅儲存在您的裝置本機，絕不傳送至外部。其他架構的模型可轉換為',
  },
  '형식으로 변환해 올려 주세요.': {
    ja: '形式に変換して登録してください。',
    en: ' format before uploading.',
    'zh-tw': '格式後再匯入。',
  },
  '로그인이나 서버 대기 없이, 지금 쓰는 기기에서': {
    ja: 'ログインもサーバー待ちもなく、お使いの端末で',
    en: 'No login or server queue—analyze ',
    'zh-tw': '無須登入或等待伺服器，直接在您的裝置上分析',
  },
  '를 바로 분석할 수 있어요.': { ja: 'をすぐ解析できます。', en: ' right on your device.', 'zh-tw': '。' },
  '샘플 패보로 10초 체험하기': { ja: 'サンプル牌譜で10秒体験', en: 'Try 10-Second Sample Review', 'zh-tw': '10 秒體驗範例牌譜' },
  '.onnx 올리기': { ja: '.onnx を読み込む', en: 'Upload .onnx', 'zh-tw': '匯入 .onnx' },
  '국면 제작기에 채워넣기 →': { ja: '局面エディタに反映 →', en: 'Load into Board Studio →', 'zh-tw': '載入至局面編輯器 →' },
  // ---- Mahjong Yaku, Score Tiers & Ryukyoku Reasons (riichiGame.ts) ----
  '더블 리치': { ja: 'ダブル立直', en: 'Double Riichi', 'zh-tw': '雙立直' },
  '일발': { ja: '一発', en: 'Ippatsu', 'zh-tw': '一發' },
  '멘젠 쯔모': { ja: '門前清自摸和', en: 'Menzen Tsumo', 'zh-tw': '門前清自摸和' },
  '핑후': { ja: '平和', en: 'Pinfu', 'zh-tw': '平和' },
  '탕야오': { ja: '断幺九', en: 'Tanyao', 'zh-tw': '斷么九' },
  '이페코': { ja: '一盃口', en: 'Iipeikou', 'zh-tw': '一杯口' },
  '량페코': { ja: '二盃口', en: 'Ryanpeikou', 'zh-tw': '兩杯口' },
  '백': { ja: '役牌 白', en: 'White Dragon', 'zh-tw': '役牌 白' },
  '발': { ja: '役牌 發', en: 'Green Dragon', 'zh-tw': '役牌 發' },
  '중': { ja: '役牌 中', en: 'Red Dragon', 'zh-tw': '役牌 中' },
  '장풍패': { ja: '場風牌', en: 'Prevalent Wind', 'zh-tw': '場風牌' },
  '자풍패': { ja: '自風牌', en: 'Seat Wind', 'zh-tw': '自風牌' },
  '해저로월': { ja: '海底摸月', en: 'Haitei Raoyue', 'zh-tw': '海底撈月' },
  '하저로어': { ja: '河底撈魚', en: 'Houtei Raoyui', 'zh-tw': '河底撈魚' },
  '영상개화': { ja: '嶺上開花', en: 'Rinshan Kaihou', 'zh-tw': '嶺上開花' },
  '창깡': { ja: '槍槓', en: 'Chankan', 'zh-tw': '搶槓' },
  '삼색동순': { ja: '三色同順', en: 'Sanshoku Doujun', 'zh-tw': '三色同順' },
  '삼색동각': { ja: '三色同刻', en: 'Sanshoku Doukou', 'zh-tw': '三色同刻' },
  '일기통관': { ja: '一気通貫', en: 'Ittsu', 'zh-tw': '一氣通貫' },
  '찬타': { ja: '混全帯幺九', en: 'Chanta', 'zh-tw': '混全帶么九' },
  '준찬타': { ja: '純全帯幺九', en: 'Junchan', 'zh-tw': '純全帶么九' },
  '또이또이': { ja: '対々和', en: 'Toitoi', 'zh-tw': '對對和' },
  '산안커': { ja: '三暗刻', en: 'Sanankou', 'zh-tw': '三暗刻' },
  '산깡쯔': { ja: '三槓子', en: 'Sankantsu', 'zh-tw': '三槓子' },
  '치또이츠': { ja: '七対子', en: 'Chiitoitsu', 'zh-tw': '七對子' },
  '혼노두': { ja: '混老頭', en: 'Honroutou', 'zh-tw': '混老頭' },
  '소삼원': { ja: '小三元', en: 'Shousangen', 'zh-tw': '小三元' },
  '혼일색': { ja: '混一色', en: 'Honitsu', 'zh-tw': '混一色' },
  '청일색': { ja: '清一色', en: 'Chinitsu', 'zh-tw': '清一色' },
  '국사무쌍': { ja: '国士無双', en: 'Kokushi Musou', 'zh-tw': '國士無雙' },
  '스안커': { ja: '四暗刻', en: 'Suuankou', 'zh-tw': '四暗刻' },
  '대삼원': { ja: '大三元', en: 'Daisangen', 'zh-tw': '大三元' },
  '소사희': { ja: '小四喜', en: 'Shousuushii', 'zh-tw': '小四喜' },
  '대사희': { ja: '大四喜', en: 'Daisuushii', 'zh-tw': '大四喜' },
  '자일색': { ja: '字一色', en: 'Tsuuiisou', 'zh-tw': '字一色' },
  '청노두': { ja: '清老頭', en: 'Chinroutou', 'zh-tw': '清老頭' },
  '녹일색': { ja: '緑一色', en: 'Ryuuiisou', 'zh-tw': '綠一色' },
  '구련보등': { ja: '九蓮宝燈', en: 'Chuuren Poutou', 'zh-tw': '九蓮寶燈' },
  '스깡쯔': { ja: '四槓子', en: 'Suukantsu', 'zh-tw': '四槓子' },
  '천화': { ja: '天和', en: 'Tenhou', 'zh-tw': '天和' },
  '지화': { ja: '地和', en: 'Chiihou', 'zh-tw': '地和' },
  '뒷도라': { ja: '裏ドラ', en: 'Ura Dora', 'zh-tw': '裡寶牌' },
  '유국 (황패)': { ja: '荒牌流局', en: 'Exhaustive Draw', 'zh-tw': '荒牌流局' },
  '구종구패 유국': { ja: '九種九牌流局', en: 'Nine Terminals Draw', 'zh-tw': '九種九牌流局' },
  '사풍연타 유국': { ja: '四風連打流局', en: 'Four Winds Draw', 'zh-tw': '四風連打流局' },
  '사깡유국': { ja: '四槓散了', en: 'Four Kans Draw', 'zh-tw': '四槓散了' },
  '사가리치 유국': { ja: '四家立直流局', en: 'Four Riichi Draw', 'zh-tw': '四家立直流局' },
  '도중 유국': { ja: '途中流局', en: 'Abortive Draw', 'zh-tw': '途中流局' },
  // ---- Desktop Download Warning & Account Deletion Confirm Modals ----
  'macOS 앱 받기': { ja: 'macOS アプリを入手', en: 'Get macOS App', 'zh-tw': '下載 macOS 版' },
  'Linux 앱 받기': { ja: 'Linux アプリを入手', en: 'Get Linux App', 'zh-tw': '下載 Linux 版' },
  '다른 기기': { ja: '他の端末', en: 'Other OS', 'zh-tw': '其他裝置' },
  '다른 기기 앱 다운로드': {
    ja: '他の端末向けアプリをダウンロード',
    en: 'Download app for other platforms',
    'zh-tw': '下載其他裝置版本',
  },
  'Apple Silicon과 Intel Mac 모두 지원하는 설치 파일을 내려받아요': {
    ja: 'Apple Silicon と Intel Mac の両方に対応するインストーラーをダウンロードします',
    en: 'Download Universal installer for Apple Silicon and Intel Macs',
    'zh-tw': '下載支援 Apple Silicon 與 Intel Mac 的通用安裝檔',
  },
  'Linux 실행 파일을 내려받아요': {
    ja: 'Linux 実行ファイルをダウンロードします',
    en: 'Download Linux AppImage',
    'zh-tw': '下載 Linux 執行檔',
  },
  'macOS에서 앱이 열리지 않을 때 해결 방법': {
    ja: 'macOS でアプリが開けないときの対処法',
    en: 'How to open the app on macOS',
    'zh-tw': '在 macOS 上無法開啟應用程式的解決方式',
  },
  'macOS 최초 실행 안내': {
    ja: 'macOS 初回起動ガイド',
    en: 'macOS First Launch Guide',
    'zh-tw': 'macOS 首次啟動說明',
  },
  'Linux에서 앱 실행 방법': {
    ja: 'Linux でのアプリ実行方法',
    en: 'How to run the app on Linux',
    'zh-tw': '在 Linux 上執行應用程式的方法',
  },
  'Linux 앱 실행 안내': {
    ja: 'Linux アプリ実行ガイド',
    en: 'Linux App Launch Guide',
    'zh-tw': 'Linux 應用程式執行說明',
  },
  'macOS에서 앱이 열리지 않을 때': {
    ja: 'macOS でアプリが開けないとき',
    en: 'If macOS Blocks Opening the App',
    'zh-tw': '當 macOS 無法開啟應用程式時',
  },
  'Apple 공증이 없는 오픈소스 무료 앱이라 처음 열 때 확인되지 않은 개발자 또는 손상된 앱 경고가 뜰 수 있어요.\n\n1. 내려받은 설치 파일을 열어 앱을 응용 프로그램 폴더로 옮겨 주세요.\n2. 처음 열 때 경고가 뜨면 시스템 설정 → 개인정보 보호 및 보안 아래쪽에서 확인 없이 열기를 눌러 주세요.\n3. 그래도 열리지 않으면 터미널 앱을 열고 아래 명령을 한 번 실행해 주세요.\nxattr -cr /Applications/paipu-review.app\n\n모든 소스코드와 빌드 과정은 GitHub에 투명하게 공개되어 있어요.': {
    ja: 'Apple の公証がないオープンソース無料アプリのため、初回起動時に「確認されていない開発元」または「壊れているため開けません」と表示されることがあります。\n\n1. ダウンロードしたインストールファイルを開き、アプリを「アプリケーション」フォルダへ移動してください。\n2. 初回起動時に警告が出たら、システム設定 → プライバシーとセキュリティの下部にある「このまま開く」を押してください。\n3. それでも開けない場合は、ターミナルで次のコマンドを一度実行してください。\nxattr -cr /Applications/paipu-review.app\n\nすべてのソースコードとビルド手順は GitHub で公開されています。',
    en: 'Because this free open-source app is not Apple-notarized, macOS may show an unidentified developer or damaged app warning on first launch.\n\n1. Open the downloaded disk image and drag the app into your Applications folder.\n2. If a warning appears, open System Settings → Privacy & Security and click Open Anyway near the bottom.\n3. If it still will not open, run this command once in Terminal:\nxattr -cr /Applications/paipu-review.app\n\nAll source code and build workflows are transparently published on GitHub.',
    'zh-tw': '由於這是未經 Apple 公證的免費開源應用程式，首次開啟時可能會顯示「無法驗證開發者」或「已損毀」警告。\n\n1. 開啟下載的安裝檔，將應用程式拖曳至「應用程式」資料夾。\n2. 首次開啟出現警告時，請前往「系統設定」→「隱私權與安全性」，點擊下方的「強制打開」。\n3. 若仍無法開啟，請在終端機執行一次以下指令：\nxattr -cr /Applications/paipu-review.app\n\n所有原始碼與建置流程均公開透明地託管於 GitHub。',
  },
  'Linux에서 앱 실행하기': {
    ja: 'Linux でアプリを実行する方法',
    en: 'Running the App on Linux',
    'zh-tw': '在 Linux 上執行應用程式',
  },
  'AppImage 파일은 별도 설치 없이 바로 실행할 수 있어요.\n\n1. 파일 속성에서 실행 허용을 켜거나 터미널에서 chmod +x 명령으로 실행 권한을 주세요.\n2. Ubuntu나 Debian 계열에서는 GitHub 릴리스 페이지의 deb 설치 파일도 이용할 수 있어요.\n\n모든 소스코드와 빌드 과정은 GitHub에 투명하게 공개되어 있어요.': {
    ja: 'AppImage ファイルはインストール不要ですぐに実行できます。\n\n1. ファイルのプロパティで実行を許可するか、ターミナルで chmod +x コマンドにより実行権限を付与してください。\n2. Ubuntu や Debian 系では、GitHub リリースページの deb パッケージも利用できます。\n\nすべてのソースコードとビルド手順は GitHub で公開されています。',
    en: 'The AppImage file runs directly without installation.\n\n1. Allow executing the file as a program in Properties, or run chmod +x in a terminal.\n2. On Ubuntu or Debian-based distributions, you can also install the .deb package from the GitHub Releases page.\n\nAll source code and build workflows are transparently published on GitHub.',
    'zh-tw': 'AppImage 檔案免安裝即可直接執行。\n\n1. 請在檔案屬性中勾選允許以程式執行，或在終端機使用 chmod +x 賦予執行權限。\n2. Ubuntu 或 Debian 系列發行版也可於 GitHub 發布頁下載 deb 安裝檔。\n\n所有原始碼與建置流程均公開透明地託管於 GitHub。',
  },
  '설치 파일을 열었어요. 앱을 응용 프로그램 폴더로 옮겨 주세요.': {
    ja: 'インストールファイルを開きました。アプリを「アプリケーション」フォルダへ移動してください。',
    en: 'Installer opened. Drag the app into your Applications folder to finish updating.',
    'zh-tw': '已開啟安裝檔，請將應用程式拖曳至「應用程式」資料夾完成更新。',
  },
  '새 버전 파일을 다운로드 폴더에 저장했어요. 폴더에서 바로 실행할 수 있어요.': {
    ja: '新バージョンのファイルをダウンロードフォルダに保存しました。フォルダからすぐに実行できます。',
    en: 'Saved the new version to your Downloads folder. You can run it right away.',
    'zh-tw': '已將新版本儲存至下載資料夾，您可以直接從資料夾執行。',
  },
  '화면 표시 모드': { ja: '画面表示モード', en: 'Display Mode', 'zh-tw': '顯示模式' },
  '창 모드': { ja: 'ウィンドウ', en: 'Windowed', 'zh-tw': '視窗模式' },
  '전체 창모드': { ja: 'ボーダーレス全画面', en: 'Borderless Fullscreen', 'zh-tw': '無邊框全螢幕' },
  '전체 창모드 전환 · F11': { ja: 'フルスクリーン切替 · F11', en: 'Borderless Fullscreen · F11', 'zh-tw': '切換無邊框全螢幕 · F11' },
  '창 모드로 돌아가기 · F11': { ja: 'ウィンドウに戻す · F11', en: 'Exit Fullscreen · F11', 'zh-tw': '返回視窗模式 · F11' },
  '전체 창모드 전환': { ja: 'フルスクリーン切替', en: 'Toggle Fullscreen', 'zh-tw': '切換全螢幕' },
  '타이틀바와 창 테두리 없이 화면 전체를 가득 채워 보여줘요. F11이나 Alt+Enter로도 바로 전환할 수 있어요.': {
    ja: 'タイトルバーや枠なしで画面いっぱいに表示します。F11 や Alt+Enter でもすぐに切り替えられます。',
    en: 'Fill the entire screen without a title bar or window borders. You can also toggle anytime with F11 or Alt+Enter.',
    'zh-tw': '隱藏標題列與視窗邊框並填滿整個畫面，也可以隨時按 F11 或 Alt+Enter 切換。',
  },
  '전체 창모드로 전환했어요.': { ja: '全画面モードに切り替えました。', en: 'Switched to borderless fullscreen.', 'zh-tw': '已切換為無邊框全螢幕。' },
  '창 모드로 전환했어요.': { ja: 'ウィンドウモードに切り替えました。', en: 'Switched to windowed mode.', 'zh-tw': '已切換為視窗模式。' },
  'Windows 다운로드 경고가 뜰 때': {
    ja: 'Windows のダウンロード警告が表示されたとき',
    en: 'If Windows Shows a Download Warning',
    'zh-tw': '當 Windows 顯示下載警告時',
  },
  '새 버전 설치 파일이 올라온 직후에는 Edge나 Windows에서 확인되지 않은 프로그램 경고가 뜰 수 있어요.\n\n1. Edge에서 다운로드가 막히면 다운로드 항목의 점 세 개 버튼을 누르고 유지 → 자세히 표시 → 그래도 계속을 선택해 주세요.\n2. Windows의 PC 보호 창이 뜨면 추가 정보 → 실행을 눌러 설치를 이어갈 수 있어요.\n\n모든 소스코드와 빌드 과정은 GitHub에 투명하게 공개되어 있어요.': {
    ja: '新バージョンのインストーラー公開直後は、Edge や Windows で「認識されないアプリ」の警告が表示されることがあります。\n\n1. Edge でブロックされた場合は、ダウンロード項目の「···」を押して「保存」→「詳細を表示」→「保持する」を選んでください。\n2. 「Windows によって PC が保護されました」が表示された場合は、「詳細情報」→「実行」を押すとインストールを続行できます。\n\nすべてのソースコードとビルド手順は GitHub で公開されています。',
    en: 'Right after a new release is published, Microsoft Edge or Windows may show an unrecognized app warning.\n\n1. If Edge blocks the download, click the three dots (···) on the download item and choose Keep → Show more → Keep anyway.\n2. If "Windows protected your PC" appears, click More info → Run anyway to continue installing.\n\nAll source code and build workflows are transparently published on GitHub.',
    'zh-tw': '新版本安裝檔剛發布時，Microsoft Edge 或 Windows 可能會顯示無法辨識的應用程式警告。\n\n1. 若 Edge 阻擋下載，請點擊下載項目的「···」按鈕，依序選擇「保留」→「顯示更多」→「仍然保留」。\n2. 若出現「Windows 已保護您的電腦」視窗，請點擊「其他資訊」→「仍要執行」即可繼續安裝。\n\n所有原始碼與建置流程均公開透明地託管於 GitHub。',
  },
  '클라우드 계정 영구 삭제': {
    ja: 'クラウドアカウントを完全削除',
    en: 'Delete Cloud Account Permanently',
    'zh-tw': '永久刪除雲端帳號',
  },
  '영구 삭제': { ja: '完全削除', en: 'Delete Permanently', 'zh-tw': '永久刪除' },
  '클라우드 계정과 서버에 저장된 복기 기록, 북마크, 설정이 모두 즉시 삭제되고 되돌릴 수 없어요.\n이 기기에 저장된 기록과 모델은 그대로 남아요.\n정말 계정을 영구 삭제할까요?': {
    ja: 'クラウドアカウントとサーバー上の解析履歴・ブックマーク・設定がすべて即座に削除され、元に戻せません。\nこの端末内に保存された記録とモデルはそのまま残ります。\n本当にアカウントを完全削除しますか？',
    en: 'Your cloud account and all synced reviews, bookmarks, and settings on our server will be erased immediately and cannot be recovered.\nLocal reviews and AI models stored on this device will remain untouched.\nAre you sure you want to permanently delete your account?',
    'zh-tw': '雲端帳號及伺服器上的所有復盤紀錄、書籤與設定都會立即永久刪除且無法復原。\n儲存在此裝置本機的紀錄與模型將不受影響。\n確定要永久刪除帳號嗎？',
  },
  '클라우드 계정과 서버 데이터를 모두 삭제했어요.': {
    ja: 'クラウドアカウントとサーバー上のデータをすべて削除しました。',
    en: 'Deleted your cloud account and all server data.',
    'zh-tw': '已永久刪除雲端帳號與所有伺服器資料。',
  },
  '계정을 삭제하지 못했어요. 잠시 후 다시 시도해 주세요.': {
    ja: 'アカウントを削除できませんでした。少し時間をおいてお試しください。',
    en: 'Could not delete your account. Please try again shortly.',
    'zh-tw': '無法刪除帳號，請稍後再試。',
  },
};

function translatePlatform(raw: string, lang: AppLang): string {
  const hit = DICT[raw.trim()];
  return hit ? hit[lang === 'ko' ? 'en' : lang] : raw;
}

function translateWind(w: string, lang: AppLang): string {
  const m: Record<string, LangPack> = {
    동: { ja: '東', en: 'E', 'zh-tw': '東' },
    남: { ja: '南', en: 'S', 'zh-tw': '南' },
    서: { ja: '西', en: 'W', 'zh-tw': '西' },
    북: { ja: '北', en: 'N', 'zh-tw': '北' },
  };
  const e = m[w];
  return e && lang !== 'ko' ? e[lang] : w;
}

type PatternRule = {
  re: RegExp;
  fn: (m: RegExpMatchArray, lang: Exclude<AppLang, 'ko'>) => string;
};

const PATTERNS: PatternRule[] = [
  // Round labels: 동2국 1본장 / 동2국 5순 / 남4국 결과 / 동2국
  {
    re: /^([동남서북])(\d+)국(?:\s+(\d+)본장)?(?:\s+(\d+)순)?$/,
    fn: (m, l) => {
      const w = translateWind(m[1], l);
      const n = m[2];
      const honba = m[3];
      const turn = m[4];
      if (l === 'en') {
        let out = `${w}${n}`;
        if (honba) out += `-${honba}`;
        if (turn) out += ` T${turn}`;
        return out;
      }
      let out = `${w}${n}局`;
      if (honba) out += ` ${honba}本場`;
      if (turn) out += ` ${turn}巡`;
      return out;
    },
  },
  {
    re: /^([동남서북])(\d+)국 결과$/,
    fn: (m, l) => {
      const w = translateWind(m[1], l);
      if (l === 'en') return `${w}${m[2]} Result`;
      return l === 'ja' ? `${w}${m[2]}局 結果` : `${w}${m[2]}局 結果`;
    },
  },
  // Counts & units
  {
    re: /^총 (\d+)국$/,
    fn: (m, l) => (l === 'ja' ? `全${m[1]}局` : l === 'en' ? `${m[1]} rounds` : `共 ${m[1]} 局`),
  },
  {
    re: /^(\d+)국$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}局` : l === 'en' ? `${m[1]}R` : `${m[1]}局`),
  },
  {
    re: /^(\d+)본장$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}本場` : l === 'en' ? `${m[1]} Honba` : `${m[1]}本場`),
  },
  {
    re: /^(\d+)순$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}巡` : l === 'en' ? `T${m[1]}` : `${m[1]}巡`),
  },
  {
    re: /^(\d+)개 등록$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}件登録` : l === 'en' ? `${m[1]} registered` : `已登錄 ${m[1]} 個`),
  },
  {
    re: /^등록된 모델 · (\d+)$/,
    fn: (m, l) => (l === 'ja' ? `登録済みモデル · ${m[1]}` : l === 'en' ? `Installed Models · ${m[1]}` : `已安裝模型 · ${m[1]}`),
  },
  {
    re: /^로컬 모델 · (\d+)$/,
    fn: (m, l) => (l === 'ja' ? `ローカルモデル · ${m[1]}` : l === 'en' ? `Local Models · ${m[1]}` : `本地模型 · ${m[1]}`),
  },
  {
    re: /^로컬 모델 \((\d+)\/(\d+)\)$/,
    fn: (m, l) => (l === 'ja' ? `ローカルモデル (${m[1]}/${m[2]})` : l === 'en' ? `Local Models (${m[1]}/${m[2]})` : `本地模型 (${m[1]}/${m[2]})`),
  },
  {
    re: /^복기 실행 중… (\d+)%$/,
    fn: (m, l) => (l === 'ja' ? `解析実行中… ${m[1]}%` : l === 'en' ? `Reviewing… ${m[1]}%` : `復盤執行中… ${m[1]}%`),
  },
  {
    re: /^(\d+)개 모델 동시 비교 복기 시작$/,
    fn: (m, l) =>
      l === 'ja'
        ? `${m[1]}モデル同時比較解析を開始`
        : l === 'en'
          ? `Start ${m[1]}-Model Comparison Review`
          : `開始 ${m[1]} 模型同時比較復盤`,
  },
  {
    re: /^(\d+)개 복기 시작$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}件の解析開始` : l === 'en' ? `Start ${m[1]} Reviews` : `開始 ${m[1]} 項復盤`),
  },
  {
    re: /^모델 비교 복기 진행 중 · (\d+)\/(\d+)$/,
    fn: (m, l) =>
      l === 'ja'
        ? `モデル比較解析中 · ${m[1]}/${m[2]}`
        : l === 'en'
          ? `Multi-model review · ${m[1]}/${m[2]}`
          : `多模型比較復盤中 · ${m[1]}/${m[2]}`,
  },
  {
    re: /^(\d+)개 모델 비교 복기 완료$/,
    fn: (m, l) =>
      l === 'ja'
        ? `${m[1]}モデル比較解析完了`
        : l === 'en'
          ? `${m[1]}-model review complete`
          : `${m[1]} 模型比較復盤完成`,
  },
  {
    re: /^복기 완료$/,
    fn: (_m, l) => (l === 'ja' ? '解析完了' : l === 'en' ? 'Review complete' : '復盤完成'),
  },
  {
    re: /^([\d.]+)초$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}秒` : l === 'en' ? `${m[1]}s` : `${m[1]}秒`),
  },
  {
    re: /^전부 받기 \((\d+)\)$/,
    fn: (m, l) => (l === 'ja' ? `まとめて入手 (${m[1]})` : l === 'en' ? `Download All (${m[1]})` : `全部下載 (${m[1]})`),
  },
  {
    re: /^전부 받는 중 \((\d+)\/(\d+)\)…$/,
    fn: (m, l) =>
      l === 'ja'
        ? `まとめて取得中 (${m[1]}/${m[2]})…`
        : l === 'en'
          ? `Downloading All (${m[1]}/${m[2]})…`
          : `全部下載中 (${m[1]}/${m[2]})…`,
  },
  {
    re: /^공식 모델 (\d+)개 모두 설치 완료$/,
    fn: (m, l) =>
      l === 'ja'
        ? `公式モデル ${m[1]}件をすべて導入しました`
        : l === 'en'
          ? `Installed all ${m[1]} official models`
          : `已完成安裝全部 ${m[1]} 個官方模型`,
  },
  {
    re: /^(\d+)개 설치 완료 · (\d+)개 실패$/,
    fn: (m, l) =>
      l === 'ja'
        ? `${m[1]}件導入完了 · ${m[2]}件失敗`
        : l === 'en'
          ? `${m[1]} installed · ${m[2]} failed`
          : `${m[1]} 個安裝完成 · ${m[2]} 個失敗`,
  },
  {
    re: /^받는 중 (\d+)%$/,
    fn: (m, l) => (l === 'ja' ? `取得中 ${m[1]}%` : l === 'en' ? `Downloading ${m[1]}%` : `下載中 ${m[1]}%`),
  },
  {
    re: /^([34]P) 호환 모델이 없습니다$/,
    fn: (m, l) =>
      l === 'ja'
        ? `${m[1]}対応モデルがありません`
        : l === 'en'
          ? `No compatible ${m[1]} models`
          : `沒有相容的 ${m[1]} 模型`,
  },
  {
    re: /^([34]P) 로컬 모델이 없습니다\. 먼저 모델을 등록해 주세요\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `${m[1]}ローカルモデルがありません。先にモデルを登録してください。`
        : l === 'en'
          ? `No local ${m[1]} model installed. Please install one first.`
          : `尚未安裝 ${m[1]} 本地模型，請先下載或匯入模型。`,
  },
  {
    re: /^(Windows|macOS|Linux) 네이티브\(([^)]+) 멀티스레드\) 자동 가속 적용$/,
    fn: (m, l) =>
      l === 'ja'
        ? `${m[1]}ネイティブ（${m[2]} マルチスレッド）自動高速化が有効`
        : l === 'en'
          ? `${m[1]} native (${m[2]} multi-threaded) acceleration active`
          : `已啟用 ${m[1]} 原生（${m[2]} 多執行緒）自動加速`,
  },
  {
    re: /^(\d+)번 자리 · (.+)$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}番席 · ${m[2]}` : l === 'en' ? `Seat ${m[1]} · ${m[2]}` : `${m[1]} 號位 · ${m[2]}`),
  },
  {
    re: /^(.+) 닉네임 추가$/,
    fn: (m, l) => {
      const p = translatePlatform(m[1], l);
      return l === 'ja' ? `${p} ニックネーム追加` : l === 'en' ? `Add ${p} Nickname` : `新增 ${p} 暱稱`;
    },
  },
  {
    re: /^(.+) 닉네임 입력 \(쉼표로 여러 부계 동시 등록 가능\)$/,
    fn: (m, l) => {
      const p = translatePlatform(m[1], l);
      return l === 'ja'
        ? `${p} ニックネーム入力（カンマ区切りで複数登録可）`
        : l === 'en'
          ? `Enter ${p} nickname (comma-separated for multiple)`
          : `輸入 ${p} 暱稱（可用逗號同時登錄多個分身）`;
    },
  },
  {
    re: /^표시할 계정명 입력 \(예: (.+)\)$/,
    fn: (m, l) =>
      l === 'ja'
        ? `表示アカウント名を入力（例: ${m[1]}）`
        : l === 'en'
          ? `Enter display name (e.g. ${m[1]})`
          : `輸入顯示名稱（例：${m[1]}）`,
  },
  {
    re: /^([^·]+) 삭제$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]} を削除` : l === 'en' ? `Delete ${m[1]}` : `刪除 ${m[1]}`),
  },
  {
    re: /^\+ (.+) 내 닉네임 등록$/,
    fn: (m, l) => (l === 'ja' ? `+ ${m[1]} を自分のニックネームに登録` : l === 'en' ? `+ Register "${m[1]}" as my nickname` : `+ 登錄「${m[1]}」為我的暱稱`),
  },
  // Library / Analytics dynamic strings
  {
    re: /^(\d+)대국 \((\d+)건\)$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}対局 (${m[2]}件)` : l === 'en' ? `${m[1]} games (${m[2]} reviews)` : `${m[1]} 場對局 (${m[2]} 筆)`),
  },
  {
    re: /^(\d+)대국$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}対局` : l === 'en' ? `${m[1]} games` : `${m[1]} 場`),
  },
  {
    re: /^([\d,]+)판단$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}判断` : l === 'en' ? `${m[1]} decisions` : `${m[1]} 次判斷`),
  },
  {
    re: /^복기한 (\d+)대국 \(([\d,]+)국\) 기준$/,
    fn: (m, l) =>
      l === 'ja'
        ? `解析済み${m[1]}対局（${m[2]}局）基準`
        : l === 'en'
          ? `Based on ${m[1]} reviewed games (${m[2]} rounds)`
          : `以已復盤 ${m[1]} 場對局（${m[2]} 局）為基準`,
  },
  {
    re: /^화료 (\d+)회$/,
    fn: (m, l) => (l === 'ja' ? `和了 ${m[1]}回` : l === 'en' ? `${m[1]} wins` : `和牌 ${m[1]} 次`),
  },
  {
    re: /^필터(?:\s*\((\d+)\))?\s*([▴▾])$/,
    fn: (m, l) => {
      const base = l === 'ja' ? 'フィルター' : l === 'en' ? 'Filters' : '篩選';
      return `${base}${m[1] ? ` (${m[1]})` : ''} ${m[2]}`;
    },
  },
  {
    re: /^일치 ([\d.]+%)$/,
    fn: (m, l) => (l === 'ja' ? `一致 ${m[1]}` : l === 'en' ? `Match ${m[1]}` : `一致 ${m[1]}`),
  },
  {
    re: /^대악수 ([\d.]+%)$/,
    fn: (m, l) => (l === 'ja' ? `大悪手 ${m[1]}` : l === 'en' ? `Major ${m[1]}` : `大惡手 ${m[1]}`),
  },
  {
    re: /^악수 ([\d.]+%)$/,
    fn: (m, l) => (l === 'ja' ? `悪手 ${m[1]}` : l === 'en' ? `Blunder ${m[1]}` : `惡手 ${m[1]}`),
  },
  {
    re: /^손실 ([^·]+)$/,
    fn: (m, l) => (l === 'ja' ? `損失 ${m[1]}` : l === 'en' ? `Loss ${m[1]}` : `損失 ${m[1]}`),
  },
  {
    re: /^복기 기록 · (\d+)대국$/,
    fn: (m, l) =>
      l === 'ja'
        ? `解析履歴 · ${m[1]}対局`
        : l === 'en'
          ? `History · ${m[1]} games`
          : `復盤紀錄 · ${m[1]} 局`,
  },
  {
    re: /^대국 (\d[^·]*)$/,
    fn: (m, l) => (l === 'ja' ? `対局 ${m[1]}` : l === 'en' ? `Played ${m[1]}` : `對局 ${m[1]}`),
  },
  {
    re: /^복기 (\d+)건$/,
    fn: (m, l) => (l === 'ja' ? `解析 ${m[1]}件` : l === 'en' ? `${m[1]} reviews` : `復盤 ${m[1]} 筆`),
  },
  {
    re: /^복기 (\d[^·]*)$/,
    fn: (m, l) => (l === 'ja' ? `解析 ${m[1]}` : l === 'en' ? `Reviewed ${m[1]}` : `復盤 ${m[1]}`),
  },
  {
    re: /^상대: ([^·]+)$/,
    fn: (m, l) => (l === 'ja' ? `相手: ${m[1]}` : l === 'en' ? `Opponents: ${m[1]}` : `對手：${m[1]}`),
  },
  {
    re: /^공통 분석 (\d+)대국 직접 비교 \((.+) 전체 (\d+) \/ (.+) 전체 (\d+)\)$/,
    fn: (m, l) =>
      l === 'ja'
        ? `共通解析 ${m[1]}対局を直接比較（${m[2]} 全${m[3]} / ${m[4]} 全${m[5]}）`
        : l === 'en'
          ? `Direct comparison across ${m[1]} shared games (${m[2]}: ${m[3]} total / ${m[4]}: ${m[5]} total)`
          : `直接比較 ${m[1]} 場共同分析對局（${m[2]} 共 ${m[3]} / ${m[4]} 共 ${m[5]}）`,
  },
  {
    re: /^공통 대국이 없어 각 모델 전체 통계로 비교 중 \((.+) (\d+) \/ (.+) (\d+)\)$/,
    fn: (m, l) =>
      l === 'ja'
        ? `共通対局がないため各モデルの全体統計で比較中（${m[1]} ${m[2]} / ${m[3]} ${m[4]}）`
        : l === 'en'
          ? `No shared games — comparing overall stats (${m[1]}: ${m[2]} / ${m[3]}: ${m[4]})`
          : `無共同對局，改以各模型整體統計比較中（${m[1]} ${m[2]} / ${m[3]} ${m[4]}）`,
  },
  {
    re: /^공통 대국 추이 \((\d+)대국\)$/,
    fn: (m, l) => (l === 'ja' ? `共通対局推移 (${m[1]}対局)` : l === 'en' ? `Shared Games Trend (${m[1]} games)` : `共同對局趨勢 (${m[1]} 場)`),
  },
  {
    re: /^(.+) × (.+) 비교$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]} × ${m[2]} 比較` : l === 'en' ? `${m[1]} vs ${m[2]}` : `${m[1]} × ${m[2]} 比較`),
  },
  {
    re: /^(\d+)모델 공통$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}モデル共通` : l === 'en' ? `${m[1]}-Model Consensus` : `${m[1]} 模型共通`),
  },
  {
    re: /^악수 모음 \((\d+)\)$/,
    fn: (m, l) => (l === 'ja' ? `悪手集 (${m[1]})` : l === 'en' ? `Blunders (${m[1]})` : `惡手集 (${m[1]})`),
  },
  {
    re: /^★ 북마크 \((\d+)\)$/,
    fn: (m, l) => (l === 'ja' ? `★ ブックマーク (${m[1]})` : l === 'en' ? `★ Bookmarks (${m[1]})` : `★ 書籤 (${m[1]})`),
  },
  {
    re: /^조건 일치 (\d+)문제$/,
    fn: (m, l) => (l === 'ja' ? `条件一致 ${m[1]}問` : l === 'en' ? `${m[1]} matching spots` : `符合條件 ${m[1]} 題`),
  },
  {
    re: /^전체 대국 \((\d+)\)$/,
    fn: (m, l) => (l === 'ja' ? `全対局 (${m[1]})` : l === 'en' ? `All Games (${m[1]})` : `全部對局 (${m[1]})`),
  },
  {
    re: /^퀴즈 시작 \((\d+)\)$/,
    fn: (m, l) => (l === 'ja' ? `クイズ開始 (${m[1]})` : l === 'en' ? `Start Quiz (${m[1]})` : `開始測驗 (${m[1]})`),
  },
  {
    re: /^문제 목록 \((\d+)\)$/,
    fn: (m, l) => (l === 'ja' ? `問題一覧 (${m[1]})` : l === 'en' ? `Question List (${m[1]})` : `題目列表 (${m[1]})`),
  },
  {
    re: /^\/ (\d+)번 문제$/,
    fn: (m, l) => (l === 'ja' ? `/ ${m[1]}問` : l === 'en' ? `/ ${m[1]} spots` : `/ 共 ${m[1]} 題`),
  },
  {
    re: /^· 세션 정답 (\d+)\/(\d+) \((\d+)%\)$/,
    fn: (m, l) =>
      l === 'ja'
        ? `・セッション正答 ${m[1]}/${m[2]} (${m[3]}%)`
        : l === 'en'
          ? `· Session ${m[1]}/${m[2]} (${m[3]}%)`
          : `・本輪答對 ${m[1]}/${m[2]} (${m[3]}%)`,
  },
  // Live AI Play dynamic strings
  {
    re: /^본장 \(연장봉\) (\d+)개$/,
    fn: (m, l) => (l === 'ja' ? `本場 ${m[1]}本` : l === 'en' ? `${m[1]} Honba sticks` : `本場棒 ${m[1]} 根`),
  },
  {
    re: /^공탁 \(리치봉\) (\d+)개$/,
    fn: (m, l) => (l === 'ja' ? `供託（リーチ棒）${m[1]}本` : l === 'en' ? `${m[1]} Riichi sticks` : `供托棒 ${m[1]} 根`),
  },
  {
    re: /^치 \((\d+)\)$/,
    fn: (m, l) => (l === 'ja' ? `チー (${m[1]})` : l === 'en' ? `Chi (${m[1]})` : `吃 (${m[1]})`),
  },
  {
    re: /^퐁 \((\d+)\)$/,
    fn: (m, l) => (l === 'ja' ? `ポン (${m[1]})` : l === 'en' ? `Pon (${m[1]})` : `碰 (${m[1]})`),
  },
  {
    re: /^(.+) 생각 중…$/,
    fn: (m, l) => {
      const who = translateText(m[1], l);
      return l === 'ja' ? `${who} 思考中…` : l === 'en' ? `${who} thinking…` : `${who} 思考中…`;
    },
  },
  {
    re: /^텐파이 확률 (\d+)%$/,
    fn: (m, l) => (l === 'ja' ? `聴牌確率 ${m[1]}%` : l === 'en' ? `Tenpai ${m[1]}%` : `聽牌機率 ${m[1]}%`),
  },
  {
    re: /^론 \((.+) 방총\)$/,
    fn: (m, l) => {
      const who = translateText(m[1], l);
      return l === 'ja' ? `ロン（${who} 放銃）` : l === 'en' ? `Ron (Deal-in: ${who})` : `榮和（${who} 放銃）`;
    },
  },
  {
    re: /^(\d+)판 (\d+)부$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}翻 ${m[2]}符` : l === 'en' ? `${m[1]} Han ${m[2]} Fu` : `${m[1]}番 ${m[2]}符`),
  },
  {
    re: /^(\d+)배 역만$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}倍役満` : l === 'en' ? `${m[1]}x Yakuman` : `${m[1]}倍役滿`),
  },
  // Update dialogs & status
  {
    re: /^새 버전\(([^)]+)\)이 있습니다\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `新しいバージョン（${m[1]}）があります。`
        : l === 'en'
          ? `New version (${m[1]}) is available.`
          : `有新版本（${m[1]}）可供更新。`,
  },
  {
    re: /^새 버전\(([^)]+)\)으로 업데이트 하시겠습니까\?$/,
    fn: (m, l) =>
      l === 'ja'
        ? `新しいバージョン（${m[1]}）に更新しますか？`
        : l === 'en'
          ? `Update to version ${m[1]}?`
          : `是否更新至新版本（${m[1]}）？`,
  },
  {
    re: /^새 버전\(([^)]+)\)까지 총 (\d+)개 버전의 변경사항이 있습니다\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `最新バージョン（${m[1]}）まで全${m[2]}バージョンの変更点があります。`
        : l === 'en'
          ? `${m[2]} versions of updates up to ${m[1]}.`
          : `至最新版本（${m[1]}）共有 ${m[2]} 個版本的更新內容。`,
  },
  {
    re: /^최신 버전\(([^)]+)\)을 사용 중입니다\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `最新バージョン（${m[1]}）を使用中です。`
        : l === 'en'
          ? `You are using the latest version (${m[1]}).`
          : `您目前使用的是最新版本（${m[1]}）。`,
  },
  {
    re: /^v([^\s]+) 다운로드 중… (\d+)% \(백그라운드 진행 중\)$/,
    fn: (m, l) =>
      l === 'ja'
        ? `v${m[1]} ダウンロード中… ${m[2]}%（バックグラウンド進行中）`
        : l === 'en'
          ? `Downloading v${m[1]}… ${m[2]}% (in background)`
          : `正在下載 v${m[1]}… ${m[2]}%（背景進行中）`,
  },
  {
    re: /^v([^\s]+) 다운로드 완료 · 설치 준비됨$/,
    fn: (m, l) =>
      l === 'ja'
        ? `v${m[1]} ダウンロード完了・インストール準備完了`
        : l === 'en'
          ? `v${m[1]} downloaded · Ready to install`
          : `v${m[1]} 下載完成・可立即安裝`,
  },
  {
    re: /^(APK|설치 파일) 다운로드 중… (\d+)%(.*)$/,
    fn: (m, l) => {
      const kind = m[1] === 'APK' ? 'APK' : l === 'ja' ? 'インストーラー' : l === 'en' ? 'Installer' : '安裝檔';
      const hasBg = m[3].includes('백그라운드');
      if (l === 'ja') return `${kind} ダウンロード中… ${m[2]}%${hasBg ? ' · バックグラウンドで継続します' : ''}`;
      if (l === 'en') return `Downloading ${kind}… ${m[2]}%${hasBg ? ' · continues in background' : ''}`;
      return `正在下載 ${kind}… ${m[2]}%${hasBg ? ' · 縮至背景仍會繼續下載' : ''}`;
    },
  },
  {
    re: /^업데이트 실패: (.+)$/,
    fn: (m, l) => {
      const translatedReason = translateText(m[1], l);
      const reason = HANGUL_RE.test(translatedReason)
        ? l === 'ja' ? '詳細を確認できません' : l === 'en' ? 'Details unavailable' : '無法顯示詳細資訊'
        : translatedReason;
      return l === 'ja' ? `更新失敗: ${reason}` : l === 'en' ? `Update failed: ${reason}` : `更新失敗：${reason}`;
    },
  },
  // Runner progress details
  {
    re: /^Miai ([A-Z]) · 네이티브 모델 준비 중…$/,
    fn: (m, l) =>
      l === 'ja'
        ? `Miai ${m[1]} · ネイティブモデル準備中…`
        : l === 'en'
          ? `Miai ${m[1]} · Preparing native model…`
          : `Miai ${m[1]} · 準備原生模型中…`,
  },
  {
    re: /^Miai ([A-Z]) · 시점 (\d+)\/(\d+) 초기화 중…$/,
    fn: (m, l) =>
      l === 'ja'
        ? `Miai ${m[1]} · 視点 ${m[2]}/${m[3]} 初期化中…`
        : l === 'en'
          ? `Miai ${m[1]} · Initializing seat ${m[2]}/${m[3]}…`
          : `Miai ${m[1]} · 初始化視角 ${m[2]}/${m[3]}…`,
  },
  {
    re: /^Miai ([A-Z]) · ([A-Z0-9_-]+) · 시점 (\d+)\/(\d+) · (\d+)\/(\d+)국$/,
    fn: (m, l) =>
      l === 'ja'
        ? `Miai ${m[1]} · ${m[2]} · 視点 ${m[3]}/${m[4]} · ${m[5]}/${m[6]}局`
        : l === 'en'
          ? `Miai ${m[1]} · ${m[2]} · Seat ${m[3]}/${m[4]} · Round ${m[5]}/${m[6]}`
          : `Miai ${m[1]} · ${m[2]} · 視角 ${m[3]}/${m[4]} · 第 ${m[5]}/${m[6]} 局`,
  },
  {
    re: /^(Epsilon-Prism|PxR) · (\d+)\/(\d+)국 분석 중…$/,
    fn: (m, l) =>
      l === 'ja'
        ? `${m[1]} · ${m[2]}/${m[3]}局 解析中…`
        : l === 'en'
          ? `${m[1]} · Analyzing round ${m[2]}/${m[3]}…`
          : `${m[1]} · 分析第 ${m[2]}/${m[3]} 局中…`,
  },
  {
    re: /^([^·]+) 로드 중…$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]} 読み込み中…` : l === 'en' ? `Loading ${m[1]}…` : `載入 ${m[1]} 中…`),
  },
  {
    re: /^([^·]+) 준비 중…$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]} 準備中…` : l === 'en' ? `Preparing ${m[1]}…` : `準備 ${m[1]} 中…`),
  },
  {
    re: /^([^·]+) 복기 중$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]} 解析中` : l === 'en' ? `Reviewing with ${m[1]}` : `使用 ${m[1]} 復盤中`),
  },
  {
    re: /^백그라운드 복기 중$/,
    fn: (_m, l) => (l === 'ja' ? 'バックグラウンド解析中' : l === 'en' ? 'Background review' : '背景復盤中'),
  },
  // Toasts & dynamic notices
  {
    re: /^로그인 오류: (.+)$/,
    fn: (m, l) => (l === 'ja' ? `ログインエラー: ${m[1]}` : l === 'en' ? `Sign-in error: ${m[1]}` : `登入錯誤：${m[1]}`),
  },
  {
    re: /^복기 오류: (.+)$/,
    fn: (m, l) => (l === 'ja' ? `解析エラー: ${m[1]}` : l === 'en' ? `Review error: ${m[1]}` : `復盤錯誤：${m[1]}`),
  },
  {
    re: /^(Discord|GitHub) 계정이 연결되었습니다\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `${m[1]} アカウントを連携しました。`
        : l === 'en'
          ? `${m[1]} account linked.`
          : `已連結 ${m[1]} 帳號。`,
  },
  {
    re: /^(Discord|GitHub) 계정이 연결되었습니다\. 이제 두 방식 모두로 로그인할 수 있습니다\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `${m[1]} アカウントを連携しました。どちらの方法でもログインできます。`
        : l === 'en'
          ? `${m[1]} account linked. You can now sign in with either method.`
          : `已連結 ${m[1]} 帳號，現在兩種方式皆可登入。`,
  },
  {
    re: /^(Discord|GitHub) 연결이 해제되었습니다\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `${m[1]} の連携を解除しました。`
        : l === 'en'
          ? `${m[1]} unlinked.`
          : `已解除 ${m[1]} 連結。`,
  },
  {
    re: /^(.+)님 환영합니다 · 클라우드 동기화 중…$/,
    fn: (m, l) =>
      l === 'ja'
        ? `${m[1]}さん、ようこそ · クラウド同期中…`
        : l === 'en'
          ? `Welcome, ${m[1]} · Syncing with cloud…`
          : `歡迎，${m[1]} · 雲端同步中…`,
  },
  {
    re: /^클라우드 동기화 완료 · (.+)$/,
    fn: (m, l) => {
      const rest = translateText(m[1], l);
      return l === 'ja' ? `クラウド同期完了 · ${rest}` : l === 'en' ? `Cloud sync complete · ${rest}` : `雲端同步完成 · ${rest}`;
    },
  },
  {
    re: /^받음 (\d+)$/,
    fn: (m, l) => (l === 'ja' ? `取得 ${m[1]}` : l === 'en' ? `Downloaded ${m[1]}` : `下載 ${m[1]}`),
  },
  {
    re: /^올림 (\d+)$/,
    fn: (m, l) => (l === 'ja' ? `送信 ${m[1]}` : l === 'en' ? `Uploaded ${m[1]}` : `上傳 ${m[1]}`),
  },
  {
    re: /^정리 (\d+)$/,
    fn: (m, l) => (l === 'ja' ? `整理 ${m[1]}` : l === 'en' ? `Cleaned ${m[1]}` : `清理 ${m[1]}`),
  },
  {
    re: /^([34]P) 패보 변환 완료$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]} 牌譜変換完了` : l === 'en' ? `${m[1]} paipu converted` : `${m[1]} 牌譜轉換完成`),
  },
  {
    re: /^([34]P) 패보 로드 완료$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]} 牌譜読み込み完了` : l === 'en' ? `${m[1]} paipu loaded` : `${m[1]} 牌譜載入完成`),
  },
  {
    re: /^이미 복기한 패보입니다$/,
    fn: (_m, l) => (l === 'ja' ? 'すでに解析済みの牌譜です' : l === 'en' ? 'Paipu already reviewed' : '此牌譜已完成復盤'),
  },
  {
    re: /^패보 링크 복사됨: (.+)$/,
    fn: (m, l) => (l === 'ja' ? `牌譜リンクをコピーしました: ${m[1]}` : l === 'en' ? `Paipu link copied: ${m[1]}` : `已複製牌譜連結：${m[1]}`),
  },
  {
    re: /^패보 JSON 저장됨: (.+)$/,
    fn: (m, l) => (l === 'ja' ? `牌譜JSONを保存しました: ${m[1]}` : l === 'en' ? `Paipu JSON saved: ${m[1]}` : `已儲存牌譜 JSON：${m[1]}`),
  },
  {
    re: /^연결 정상(.*)$/,
    fn: (m, l) => (l === 'ja' ? `接続正常${m[1]}` : l === 'en' ? `Connected${m[1]}` : `連線正常${m[1]}`),
  },
  {
    re: /^([^·]+) 설치 완료$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]} 導入完了` : l === 'en' ? `${m[1]} installed` : `${m[1]} 安裝完成`),
  },
  {
    re: /^모델 (\d+)개 등록 완료$/,
    fn: (m, l) => (l === 'ja' ? `モデル ${m[1]}件を登録しました` : l === 'en' ? `Registered ${m[1]} model(s)` : `已匯入 ${m[1]} 個模型`),
  },
  {
    re: /^(\d+)건 삭제$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}件を削除` : l === 'en' ? `Delete ${m[1]}` : `刪除 ${m[1]} 筆`),
  },
  {
    re: /^복기 기록 (\d+)건을 삭제했습니다\.$/,
    fn: (m, l) => (l === 'ja' ? `解析履歴 ${m[1]}件を削除しました。` : l === 'en' ? `Deleted ${m[1]} review(s).` : `已刪除 ${m[1]} 筆復盤紀錄。`),
  },
  {
    re: /^이 대국의 복기 기록 (\d+)건을 모두 삭제하시겠습니까\?\n삭제 후에는 되돌릴 수 없으며 동기화된 기기에서도 함께 제거됩니다\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `この対局の解析履歴 ${m[1]}件をすべて削除しますか？\n削除後は元に戻せず、同期された端末からも削除されます。`
        : l === 'en'
          ? `Delete all ${m[1]} reviews for this game?\nThis cannot be undone and also removes them from synced devices.`
          : `確定要刪除此對局的全部 ${m[1]} 筆復盤紀錄嗎？\n刪除後無法復原，並將從所有同步裝置移除。`,
  },
  {
    re: /^(.+) 모델을 기기 저장소에서 삭제하시겠습니까\?\n필요할 때 다시 내려받을 수 있습니다\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `${m[1]} モデルを端末ストレージから削除しますか？\n必要になればいつでも再ダウンロードできます。`
        : l === 'en'
          ? `Delete model "${m[1]}" from device storage?\nYou can download it again anytime.`
          : `確定要從裝置儲存空間刪除「${m[1]}」模型嗎？\n有需要時隨時可以重新下載。`,
  },
  {
    re: /^([34])인마작 메인 모델: (.+)$/,
    fn: (m, l) =>
      l === 'ja'
        ? `${m[1] === '3' ? '三麻' : '四麻'}メインモデル: ${m[2]}`
        : l === 'en'
          ? `${m[1]}P Primary Model: ${m[2]}`
          : `${m[1] === '3' ? '三人' : '四人'}麻將主模型：${m[2]}`,
  },
  {
    re: /^([34])인 모델 표시 우선순위를 초기화했습니다\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `${m[1]}人モデルの表示優先順位をリセットしました。`
        : l === 'en'
          ? `Reset ${m[1]}P model display order.`
          : `已重設 ${m[1]} 人模型顯示優先順序。`,
  },
  {
    re: /^닉네임이 "(.+)"\(으\)로 변경되었습니다\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `ニックネームを「${m[1]}」に変更しました。`
        : l === 'en'
          ? `Display name changed to "${m[1]}".`
          : `暱稱已更改為「${m[1]}」。`,
  },
  {
    re: /^표시 계정명이 "(.+)"\(으\)로 저장되었습니다\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `表示アカウント名を「${m[1]}」に保存しました。`
        : l === 'en'
          ? `Display name saved as "${m[1]}".`
          : `顯示名稱已儲存為「${m[1]}」。`,
  },
  {
    re: /^화면 비율을 (\d+)%로 변경했습니다\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `画面倍率を ${m[1]}% に変更しました。`
        : l === 'en'
          ? `Display scale set to ${m[1]}%.`
          : `已將畫面比例設為 ${m[1]}%。`,
  },
  {
    re: /^복기 화면 기본 레이아웃을 (.+)로 설정했습니다\.$/,
    fn: (m, l) => {
      const lbl = translateText(m[1], l);
      return l === 'ja'
        ? `解析画面の基本レイアウトを「${lbl}」に設定しました。`
        : l === 'en'
          ? `Default viewer layout set to ${lbl}.`
          : `已將復盤畫面預設介面設為「${lbl}」。`;
    },
  },
  {
    re: /^(.+)에 (.+) 등록됨$/,
    fn: (m, l) => {
      const p = translatePlatform(m[1], l);
      return l === 'ja' ? `${p} に ${m[2]} を登録しました` : l === 'en' ? `Registered ${m[2]} for ${p}` : `已於 ${p} 登錄 ${m[2]}`;
    },
  },
  {
    re: /^(.+) 닉네임(?:에)? (.+) 등록됨$/,
    fn: (m, l) => {
      const p = translatePlatform(m[1], l);
      return l === 'ja' ? `${p} ニックネームに ${m[2]} を登録しました` : l === 'en' ? `Registered ${p} nickname ${m[2]}` : `已登錄 ${p} 暱稱 ${m[2]}`;
    },
  },
  {
    re: /^하단 배너에서 바로 열 수 있습니다\.$/,
    fn: (_m, l) =>
      l === 'ja'
        ? '下部バナーからすぐ開けます。'
        : l === 'en'
          ? 'Open it from the bottom banner.'
          : '可從下方橫幅立即開啟。',
  },
  {
    re: /^탭하여 결과를 확인하세요\.$/,
    fn: (_m, l) => (l === 'ja' ? 'タップして結果を確認してください。' : l === 'en' ? 'Tap to view results.' : '點擊以查看結果。'),
  },
  // ---- Photo Import & Vision dynamic strings ----
  {
    re: /^(.+) 로컬 준비 완료$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]} ローカル準備完了` : l === 'en' ? `${m[1]} Ready Locally` : `${m[1]} 本機準備完成`),
  },
  {
    re: /^오프라인 대국 사진 전체에서 손패와 버림패를 자동 인식합니다 \((.+)\)$/,
    fn: (m, l) =>
      l === 'ja'
        ? `実写写真全体から手牌と捨て牌を自動認識します（${m[1]}）`
        : l === 'en'
          ? `Auto-detecting hands and discards from full table photo (${m[1]})`
          : `正在從實體牌桌照片自動辨識手牌與捨牌（${m[1]}）`,
  },
  {
    re: /^평면 나니키루 \((\d+)순\)$/,
    fn: (m, l) => (l === 'ja' ? `平面何切る（${m[1]}巡）` : l === 'en' ? `Flat Hand (T${m[1]})` : `平面何切（${m[1]}巡）`),
  },
  {
    re: /^버림패 (\d+)장$/,
    fn: (m, l) => (l === 'ja' ? `捨て牌 ${m[1]}枚` : l === 'en' ? `${m[1]} discards` : `捨牌 ${m[1]} 張`),
  },
  {
    re: /^후로 (\d+)개$/,
    fn: (m, l) => (l === 'ja' ? `副露 ${m[1]}つ` : l === 'en' ? `${m[1]} melds` : `副露 ${m[1]} 組`),
  },
  {
    re: /^내 손패 (\d+)번째$/,
    fn: (m, l) => (l === 'ja' ? `自家手牌 ${m[1]}枚目` : l === 'en' ? `My Hand #${m[1]}` : `自家手牌第 ${m[1]} 張`),
  },
  {
    re: /^도라표시패 (\d+)번째$/,
    fn: (m, l) => (l === 'ja' ? `ドラ表示牌 ${m[1]}枚目` : l === 'en' ? `Dora Indicator #${m[1]}` : `寶牌指示牌第 ${m[1]} 張`),
  },
  {
    re: /^(.+) 버림패 (\d+)번째$/,
    fn: (m, l) => {
      const seat = translateText(m[1], l);
      return l === 'ja' ? `${seat}の捨て牌 ${m[2]}枚目` : l === 'en' ? `${seat} Discard #${m[2]}` : `${seat}捨牌第 ${m[2]} 張`;
    },
  },
  {
    re: /^([동남서북])가$/,
    fn: (m, l) => {
      const w = translateWind(m[1], l);
      return l === 'en' ? w : `${w}家`;
    },
  },
  {
    re: /^확인 필요한 패가 (\d+)장 있어요\. 확대 사진과 AI 후보를 보며 1탭으로 고쳐 보세요\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `確認が必要な牌が${m[1]}枚あります。拡大写真とAI候補を見ながら1タップで修正できます。`
        : l === 'en'
          ? `${m[1]} tile(s) need confirmation. Check the zoomed crop and tap an AI suggestion to fix.`
          : `有 ${m[1]} 張牌需要確認，請對照放大截圖與 AI 候選點擊一鍵修正。`,
  },
  {
    re: /^타가 버림패에 \?가 (\d+)장 있어요\. 그대로 두고 AI 복기를 돌려도 남은 패에서 자동으로 보완해요\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `他家の河に「?」が${m[1]}枚あります。そのままAI解析しても残りの牌山から自動で補完されます。`
        : l === 'en'
          ? `${m[1]} opponent discard(s) are marked "?". You can leave them as-is—AI will sample from remaining tiles.`
          : `他家牌河中有 ${m[1]} 張標記為 ?，直接進行 AI 分析時會自動從剩餘牌山補完。`,
  },
  // ---- Account / Settings / Models dynamic strings ----
  {
    re: /^복기 색상 (#[0-9a-fA-F]{3,8})$/,
    fn: (m, l) => (l === 'ja' ? `検討カラー ${m[1]}` : l === 'en' ? `Review Color ${m[1]}` : `復盤配色 ${m[1]}`),
  },
  {
    re: /^(.+) 색상$/,
    fn: (m, l) => {
      const base = translateText(m[1], l);
      return l === 'ja' ? `${base} カラー` : l === 'en' ? `${base} color` : `${base} 顏色`;
    },
  },
  {
    re: /^(.+) ([34])인 Miai 기본값$/,
    fn: (m, l) => {
      const plat = translateText(m[1], l);
      return l === 'ja'
        ? `${plat} ${m[2]}麻 Miai 既定値`
        : l === 'en'
          ? `${plat} ${m[2]}P Miai default`
          : `${plat} ${m[2]}人 Miai 預設`;
    },
  },
  {
    re: /^선택한 조건\((.+)\)의 복기 기록이 없습니다\.?$/,
    fn: (m, l) => {
      const cond = translateText(m[1], l);
      return l === 'ja'
        ? `選択した条件（${cond}）の解析履歴はありません。`
        : l === 'en'
          ? `No reviews match the selected filter (${cond}).`
          : `沒有符合所選條件（${cond}）的復盤紀錄。`;
    },
  },
  {
    re: /^([34]P) 로컬 모델이 아직 없습니다\.?$/,
    fn: (m, l) =>
      l === 'ja'
        ? `${m[1]} 用のローカルモデルがまだありません。`
        : l === 'en'
          ? `No ${m[1]} local AI models installed yet.`
          : `尚未安裝 ${m[1]} 本地 AI 模型。`,
  },
  {
    re: /^추천 색상\(([^)]+)\)을 적용했습니다\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `おすすめカラー（${m[1]}）を適用しました。`
        : l === 'en'
          ? `Applied recommended color (${m[1]}).`
          : `已套用推薦顏色（${m[1]}）。`,
  },
  {
    re: /^복기 기록 (\d+)건을 백업 파일로 저장했어요\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `解析履歴 ${m[1]}件をバックアップファイルに保存しました。`
        : l === 'en'
          ? `Exported ${m[1]} review(s) to backup file.`
          : `已將 ${m[1]} 筆復盤紀錄匯出為備份檔。`,
  },
  {
    re: /^복기 (\d+)건 · 북마크 (\d+)건 · 닉네임 (\d+)개를 불러왔어요\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `解析 ${m[1]}件・ブックマーク ${m[2]}件・ニックネーム ${m[3]}件を復元しました。`
        : l === 'en'
          ? `Restored ${m[1]} review(s), ${m[2]} bookmark(s), and ${m[3]} nickname(s).`
          : `已還原 ${m[1]} 筆復盤、${m[2]} 個書籤與 ${m[3]} 個暱稱。`,
  },
  {
    re: /^복기 화면 기본 레이아웃을 (.+)로 설정했습니다\.$/,
    fn: (m, l) => {
      const lbl = translateText(m[1], l);
      return l === 'ja'
        ? `検討画面の既定レイアウトを「${lbl}」に設定しました。`
        : l === 'en'
          ? `Default review layout set to ${lbl}.`
          : `已將預設復盤介面設為「${lbl}」。`;
    },
  },
  {
    re: /^화면 비율이 (.+)로 고정되었습니다\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `画面比率を ${m[1]} に固定しました。`
        : l === 'en'
          ? `Aspect ratio locked to ${m[1]}.`
          : `畫面比例已鎖定為 ${m[1]}。`,
  },
  {
    re: /^창 크기를 (\d+×\d+) \(([^)]+)\)\(으\)로 변경했습니다\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `ウィンドウサイズを ${m[1]} (${m[2]}) に変更しました。`
        : l === 'en'
          ? `Window resized to ${m[1]} (${m[2]}).`
          : `視窗大小已調整為 ${m[1]} (${m[2]})。`,
  },
  {
    re: /^기기 시스템 설정에 따라 자동으로 전환됩니다 \(현재 (.+)\)\.?$/,
    fn: (m, l) => {
      const cur = translateText(m[1], l);
      return l === 'ja'
        ? `端末のシステム設定に合わせて自動切替されます（現在: ${cur}）`
        : l === 'en'
          ? `Follows your system appearance automatically (currently ${cur}).`
          : `依裝置系統設定自動切換（目前為 ${cur}）。`;
    },
  },
  {
    re: /^이메일 주소를 복사했어요 · (.+)$/,
    fn: (m, l) =>
      l === 'ja'
        ? `メールアドレスをコピーしました · ${m[1]}`
        : l === 'en'
          ? `Copied email address · ${m[1]}`
          : `已複製電子郵件 · ${m[1]}`,
  },
  {
    re: /^(.+) 릴리스에서 호환 가능한 모델 파일\(([^)]+)\)을 찾지 못했습니다\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `${m[1]} のリリースから対応モデルファイル（${m[2]}）が見つかりませんでした。`
        : l === 'en'
          ? `No compatible model files (${m[2]}) found in ${m[1]} releases.`
          : `在 ${m[1]} 的 Release 中找不到相容的模型檔案（${m[2]}）。`,
  },
  {
    re: /^(.+) 적용$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]} を適用` : l === 'en' ? `Apply ${m[1]}` : `套用 ${m[1]}`),
  },
  {
    re: /^(.+) 저장됨$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]} を保存しました` : l === 'en' ? `Saved ${m[1]}` : `已儲存 ${m[1]}`),
  },
  {
    re: /^이미지 생성 실패: (.+)$/,
    fn: (m, l) => {
      const translatedReason = translateText(m[1], l);
      const reason = HANGUL_RE.test(translatedReason)
        ? l === 'ja' ? '詳細を確認できません' : l === 'en' ? 'Details unavailable' : '無法顯示詳細資訊'
        : translatedReason;
      return l === 'ja' ? `画像生成に失敗しました: ${reason}` : l === 'en' ? `Image render failed: ${reason}` : `圖片產生失敗：${reason}`;
    },
  },
  {
    re: /^(.+) · 상가$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]} · 上家` : l === 'en' ? `${m[1]} · Left` : `${m[1]} · 上家`),
  },
  // ---- Scenario Validator warnings ----
  {
    re: /^⚠ (\d+)건$/,
    fn: (m, l) => (l === 'ja' ? `⚠ ${m[1]}件` : l === 'en' ? `⚠ ${m[1]}` : `⚠ ${m[1]} 項`),
  },
  {
    re: /^나머지 (\d+)건 오류 더 보기$/,
    fn: (m, l) =>
      l === 'ja'
        ? `残り${m[1]}件のエラーを表示`
        : l === 'en'
          ? `Show ${m[1]} more issue(s)`
          : `展開其餘 ${m[1]} 項錯誤`,
  },
  {
    re: /^· (.+)$/,
    fn: (m, l) => {
      const inner = translateText(m[1], l);
      return inner !== m[1] ? `· ${inner}` : m[0];
    },
  },
  {
    re: /^([동남서북])가의 버림패가 부족하거나 다른 자리의 버림패 수가 맞지 않습니다\.$/,
    fn: (m, l) => {
      const w = translateWind(m[1], l);
      return l === 'ja'
        ? `${w}家の捨て牌が不足しているか、他家との枚数が一致しません。`
        : l === 'en'
          ? `${w} seat is missing discards or river counts do not align across seats.`
          : `${w}家的捨牌不足，或與其他座位的捨牌數量不一致。`;
    },
  },
  {
    re: /^([동남서북])가의 버림패 1장이 더 필요합니다 \(현재 차례가 ([동남서북])가에 도달하지 않음\)\.$/,
    fn: (m, l) => {
      const w1 = translateWind(m[1], l);
      const w2 = translateWind(m[2], l);
      return l === 'ja'
        ? `${w1}家の捨て牌がもう1枚必要です（手番が${w2}家に届きません）。`
        : l === 'en'
          ? `${w1} seat needs 1 more discard for the turn to reach ${w2} seat.`
          : `${w1}家還需要多 1 張捨牌（目前回合尚未輪到${w2}家）。`;
    },
  },
  {
    re: /^내 손패가 (\d+)장입니다 \((\d+)장 \+ 쯔모패 1장 필요\)\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `自家手牌が${m[1]}枚です（${m[2]}枚＋ツモ牌1枚が必要）。`
        : l === 'en'
          ? `Your hand has ${m[1]} tiles (needs ${m[2]} + 1 drawn tile).`
          : `自家手牌目前為 ${m[1]} 張（需要 ${m[2]} 張＋摸牌 1 張）。`,
  },
  // ---- AI Play / History / Analytics / Account dynamic patterns ----
  {
    re: /^(\d{2}\/\d{2} \d{2}:\d{2}) 저장$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]} 保存` : l === 'en' ? `Saved ${m[1]}` : `${m[1]} 儲存`),
  },
  {
    re: /^남은 패 (\d+)[매장]$/,
    fn: (m, l) => (l === 'ja' ? `残り ${m[1]}枚` : l === 'en' ? `${m[1]} left` : `剩餘 ${m[1]} 張`),
  },
  {
    re: /^(\d+)건$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}件` : l === 'en' ? `${m[1]} games` : `${m[1]} 筆`),
  },
  {
    re: /^관리 \((\d+)\)$/,
    fn: (m, l) => (l === 'ja' ? `管理 (${m[1]})` : l === 'en' ? `Manage (${m[1]})` : `管理 (${m[1]})`),
  },
  {
    re: /^(\d+)위 \(([\d,\-+]+)\)$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}位 (${m[2]})` : l === 'en' ? `#${m[1]} (${m[2]})` : `第${m[1]}名 (${m[2]})`),
  },
  {
    re: /^(\d+)국 \(중단\)$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}局 (中断)` : l === 'en' ? `${m[1]}R (Paused)` : `${m[1]}局 (中斷)`),
  },
  {
    re: /^\+(\d+)본장 \(([\d,]+)\)$/,
    fn: (m, l) => (l === 'ja' ? `+${m[1]}本場 (${m[2]})` : l === 'en' ? `+${m[1]} Honba (${m[2]})` : `+${m[1]}本場 (${m[2]})`),
  },
  {
    re: /^\+(\d+)본장$/,
    fn: (m, l) => (l === 'ja' ? `+${m[1]}本場` : l === 'en' ? `+${m[1]} Honba` : `+${m[1]}本場`),
  },
  {
    re: /^\+공탁 ([\d,]+)$/,
    fn: (m, l) => (l === 'ja' ? `+供託 ${m[1]}` : l === 'en' ? `+Riichi ${m[1]}` : `+供託 ${m[1]}`),
  },
  {
    re: /^\+공탁$/,
    fn: (_m, l) => (l === 'ja' ? '+供託' : l === 'en' ? '+Riichi' : '+供託'),
  },
  {
    re: /^공탁 \(리치봉\) (\d+)개$/,
    fn: (m, l) => (l === 'ja' ? `供託（リーチ棒）${m[1]}本` : l === 'en' ? `${m[1]} Riichi sticks` : `供託（立直棒）${m[1]} 根`),
  },
  {
    re: /^큰 손실 \((\d+)\)$/,
    fn: (m, l) => (l === 'ja' ? `大きな損失 (${m[1]})` : l === 'en' ? `Big Losses (${m[1]})` : `大損失 (${m[1]})`),
  },
  {
    re: /^위험했던 타패 \((\d+)\)$/,
    fn: (m, l) => (l === 'ja' ? `危険だった打牌 (${m[1]})` : l === 'en' ? `Risky Discards (${m[1]})` : `危險捨牌 (${m[1]})`),
  },
  {
    re: /^(.+) 초기화 중…$/,
    fn: (m, l) => {
      const inner = translateText(m[1], l);
      return l === 'ja' ? `${inner} 初期化中…` : l === 'en' ? `Initializing ${inner}…` : `正在初始化 ${inner}…`;
    },
  },
  {
    re: /^([34])인 초기화$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}人麻雀リセット` : l === 'en' ? `Reset ${m[1]}P` : `重設 ${m[1]}人`),
  },
  {
    re: /^(\d+)개 맞춤$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}件カスタム` : l === 'en' ? `${m[1]} custom` : `${m[1]} 項自訂`),
  },
  {
    re: /^([34])인마작 \((\d+)\)$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}人麻雀 (${m[2]})` : l === 'en' ? `${m[1]}P (${m[2]})` : `${m[1]}人麻將 (${m[2]})`),
  },
  {
    re: /^탁별 세부 설정 \((\d+)\)$/,
    fn: (m, l) => (l === 'ja' ? `卓別詳細設定 (${m[1]})` : l === 'en' ? `Per-room overrides (${m[1]})` : `各場細部設定 (${m[1]})`),
  },
  {
    re: /^기본 자동\(([A-Z])\)$/,
    fn: (m, l) => (l === 'ja' ? `既定 自動(${m[1]})` : l === 'en' ? `Default Auto(${m[1]})` : `預設 自動(${m[1]})`),
  },
  {
    re: /^기본 ([A-Z])$/,
    fn: (m, l) => (l === 'ja' ? `既定 ${m[1]}` : l === 'en' ? `Default ${m[1]}` : `預設 ${m[1]}`),
  },
  {
    re: /^기본\((.+)\)$/,
    fn: (m, l) => {
      const inner = translateText(m[1], l);
      return l === 'ja' ? `既定(${inner})` : l === 'en' ? `Default(${inner})` : `預設(${inner})`;
    },
  },
  {
    re: /^([34])인 모델 표시 우선순위를 초기화했습니다\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `${m[1]}人麻雀のモデル表示優先順をリセットしました。`
        : l === 'en'
          ? `Reset ${m[1]}P model display priority.`
          : `已重設 ${m[1]} 人模型顯示優先順序。`,
  },
  {
    re: /^([34])인마작 게임·탁별 Miai 기본 설정을 초기화했습니다\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `${m[1]}人麻雀の卓別 Miai 設定をリセットしました。`
        : l === 'en'
          ? `Reset ${m[1]}P room Miai defaults.`
          : `已重設 ${m[1]} 人麻將各場 Miai 預設設定。`,
  },
  {
    re: /^([34])인마작 메인 모델: (.+)$/,
    fn: (m, l) =>
      l === 'ja'
        ? `${m[1]}人麻雀メインモデル: ${m[2]}`
        : l === 'en'
          ? `${m[1]}P primary model: ${m[2]}`
          : `${m[1]}人麻將主要模型：${m[2]}`,
  },
  {
    re: /^(\d+)판 (\d+)부$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}飜 ${m[2]}符` : l === 'en' ? `${m[1]} Han ${m[2]} Fu` : `${m[1]} 飜 ${m[2]} 符`),
  },
  {
    re: /^(\d+)판$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}飜` : l === 'en' ? `${m[1]} Han` : `${m[1]} 飜`),
  },
  {
    re: /^([\d,]+) 올$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]} オール` : l === 'en' ? `${m[1]} all` : `${m[1]} All`),
  },
  {
    re: /^([\d,]+)점$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}点` : l === 'en' ? `${m[1]} pts` : `${m[1]} 點`),
  },
  {
    re: /^(\d+)명 텐파이$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}人聴牌` : l === 'en' ? `${m[1]} Tenpai` : `${m[1]} 人聽牌`),
  },
  {
    re: /^(치|퐁|깡) \((\d+)\)$/,
    fn: (m, l) => {
      const k = m[1] === '치' ? (l === 'ja' ? 'チー' : l === 'en' ? 'Chi' : '吃') : m[1] === '퐁' ? (l === 'ja' ? 'ポン' : l === 'en' ? 'Pon' : '碰') : l === 'ja' ? 'カン' : l === 'en' ? 'Kan' : '槓';
      return `${k} (${m[2]})`;
    },
  },
  // ---- AnalyticsView / Library / Account / Play / Editor comprehensive dynamic patterns ----
  {
    re: /^순위 ([\d.-]+)$/,
    fn: (m, l) => (l === 'ja' ? `平均順位 ${m[1]}` : l === 'en' ? `Avg Rank ${m[1]}` : `平均順位 ${m[1]}`),
  },
  {
    re: /^(?:국|판|게임)당 ([\d.]+)회$/,
    fn: (m, l) => (l === 'ja' ? `1戦あたり ${m[1]}回` : l === 'en' ? `${m[1]} / game` : `每場 ${m[1]} 次`),
  },
  {
    re: /^· 전체 악수의 ([\d.]+%)$/,
    fn: (m, l) => (l === 'ja' ? `· 全悪手の ${m[1]}` : l === 'en' ? `· ${m[1]} of blunders` : `· 佔全部惡手 ${m[1]}`),
  },
  {
    re: /^(\d+)게임 · ([\d,]+)$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}戦 · ${m[2]}` : l === 'en' ? `${m[1]} games · ${m[2]}` : `${m[1]}場 · ${m[2]}`),
  },
  {
    re: /^(\d+)게임$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}戦` : l === 'en' ? `${m[1]} games` : `${m[1]}場`),
  },
  {
    re: /^치명 ([\d.]+%)$/,
    fn: (m, l) => (l === 'ja' ? `致命的 ${m[1]}` : l === 'en' ? `Critical ${m[1]}` : `致命 ${m[1]}`),
  },
  {
    re: /^(\d+)대국 평균$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}対局平均` : l === 'en' ? `Avg over ${m[1]} games` : `${m[1]} 場平均`),
  },
  {
    re: /^최대 ([\d.+-]+)$/,
    fn: (m, l) => (l === 'ja' ? `最大 ${m[1]}` : l === 'en' ? `Max ${m[1]}` : `最大 ${m[1]}`),
  },
  {
    re: /^같은 국면에서 (.+) 비교$/,
    fn: (m, l) =>
      l === 'ja'
        ? `同一局面で ${m[1]} と比較`
        : l === 'en'
          ? `vs ${m[1]} on same turns`
          : `於相同局面與 ${m[1]} 比較`,
  },
  {
    re: /^\((\d+)회\)$/,
    fn: (m, l) => (l === 'ja' ? `(${m[1]}回)` : l === 'en' ? `(${m[1]})` : `(${m[1]}次)`),
  },
  {
    re: /^과잉 리치 악수 (\d+)$/,
    fn: (m, l) => (l === 'ja' ? `過剰リーチ悪手 ${m[1]}` : l === 'en' ? `Over-riichi blunders ${m[1]}` : `過度立直惡手 ${m[1]}`),
  },
  {
    re: /^다마 악수 (\d+)$/,
    fn: (m, l) => (l === 'ja' ? `ダマ悪手 ${m[1]}` : l === 'en' ? `Missed-riichi blunders ${m[1]}` : `默聽惡手 ${m[1]}`),
  },
  {
    re: /^과잉 후로 악수 (\d+)$/,
    fn: (m, l) => (l === 'ja' ? `過剰鳴き悪手 ${m[1]}` : l === 'en' ? `Over-call blunders ${m[1]}` : `過度副露惡手 ${m[1]}`),
  },
  {
    re: /^스킵 악수 (\d+)$/,
    fn: (m, l) => (l === 'ja' ? `スルー悪手 ${m[1]}` : l === 'en' ? `Missed-call blunders ${m[1]}` : `跳過惡手 ${m[1]}`),
  },
  {
    re: /^(\d+)회 \(([\d.]+%)\)$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}回 (${m[2]})` : l === 'en' ? `${m[1]} (${m[2]})` : `${m[1]} 次 (${m[2]})`),
  },
  {
    re: /^평가 ([\d.-]+)$/,
    fn: (m, l) => (l === 'ja' ? `評価 ${m[1]}` : l === 'en' ? `Rating ${m[1]}` : `評分 ${m[1]}`),
  },
  {
    re: /^([1-4])위$/,
    fn: (m, l) => {
      if (l === 'en') {
        const ord = ['1st', '2nd', '3rd', '4th'];
        return ord[Number(m[1]) - 1] || `#${m[1]}`;
      }
      return `${m[1]}位`;
    },
  },
  {
    re: /^\((\d+)대국$/,
    fn: (m, l) => (l === 'ja' ? `(${m[1]}対局` : l === 'en' ? `(${m[1]} games` : `(${m[1]} 場`),
  },
  {
    re: /^플레이 스타일 \((3인 마작|4인 마작)\)$/,
    fn: (m, l) => {
      const mode = m[1].startsWith('3') ? (l === 'en' ? '3P' : l === 'ja' ? '3人麻雀' : '三人麻將') : l === 'en' ? '4P' : l === 'ja' ? '4人麻雀' : '四人麻將';
      return l === 'ja' ? `プレイスタイル（${mode}）` : l === 'en' ? `Play Style (${mode})` : `打法風格（${mode}）`;
    },
  },
  {
    re: /^클릭 시 해당 유형 퀴즈 \((\d+)모델\)$/,
    fn: (m, l) =>
      l === 'ja'
        ? `クリックで該当タイプのクイズ (${m[1]}モデル)`
        : l === 'en'
          ? `Click to quiz this type (${m[1]} models)`
          : `點擊進入該類型測驗 (${m[1]} 模型)`,
  },
  {
    re: /^통계 제외 토글된 (\d+)건은 집계에서 빠집니다\.$/,
    fn: (m, l) =>
      l === 'ja'
        ? `統計除外に設定された${m[1]}件は集計から除かれます。`
        : l === 'en'
          ? `${m[1]} excluded game(s) are omitted from stats.`
          : `已標記排除統計的 ${m[1]} 筆對局不列入計算。`,
  },
  {
    re: /^자세한 기록 요약 \((\d+)대국\)$/,
    fn: (m, l) => (l === 'ja' ? `詳細記録サマリー (${m[1]}対局)` : l === 'en' ? `Detailed Game Summary (${m[1]} games)` : `詳細紀錄摘要 (${m[1]} 場)`),
  },
  {
    re: /^(3P|4P) \(미복기 (\d+)대국\)$/,
    fn: (m, l) =>
      l === 'ja'
        ? `${m[1]} (未解析 ${m[2]}対局)`
        : l === 'en'
          ? `${m[1]} (${m[2]} unreviewed)`
          : `${m[1]} (未復盤 ${m[2]} 場)`,
  },
  {
    re: /^현재 목록 \((\d+)\)$/,
    fn: (m, l) => (l === 'ja' ? `現在のリスト (${m[1]})` : l === 'en' ? `Current List (${m[1]})` : `目前清單 (${m[1]})`),
  },
  {
    re: /^전체 미복기 \((\d+)\)$/,
    fn: (m, l) => (l === 'ja' ? `未解析すべて (${m[1]})` : l === 'en' ? `All Unreviewed (${m[1]})` : `全部未復盤 (${m[1]})`),
  },
  {
    re: /^(\d+)대국 일괄 복기 시작$/,
    fn: (m, l) =>
      l === 'ja'
        ? `${m[1]}対局の一括解析を開始`
        : l === 'en'
          ? `Start Batch Review (${m[1]} games)`
          : `開始批次復盤 (${m[1]} 場)`,
  },
  {
    re: /^(\d+)개$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}件` : l === 'en' ? `${m[1]}` : `${m[1]} 個`),
  },
  {
    re: /^총 (\d+)개$/,
    fn: (m, l) => (l === 'ja' ? `計 ${m[1]}件` : l === 'en' ? `${m[1]} total` : `共 ${m[1]} 個`),
  },
  {
    re: /^복기 (\d+)건$/,
    fn: (m, l) => (l === 'ja' ? `解析 ${m[1]}件` : l === 'en' ? `${m[1]} reviews` : `復盤 ${m[1]} 筆`),
  },
  {
    re: /^(\d+)모델 공통$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}モデル共通` : l === 'en' ? `Shared by ${m[1]} models` : `${m[1]} 模型共同`),
  },
  {
    re: /^(\d+)문제$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}問` : l === 'en' ? `${m[1]} Q` : `${m[1]} 題`),
  },
  {
    re: /^([동남서북]\d+국(?:\s+\d+본장)?) (\d+)순$/,
    fn: (m, l) => {
      const rnd = translateText(m[1], l);
      return l === 'en' ? `${rnd} T${m[2]}` : `${rnd} ${m[2]}巡`;
    },
  },
  {
    re: /^사진 인식 모델 필요 \(Mahjong-YOLO26n · ([^)]+)\)$/,
    fn: (m, l) =>
      l === 'ja'
        ? `写真認識モデルが必要です (Mahjong-YOLO26n · ${m[1]})`
        : l === 'en'
          ? `Photo vision model required (Mahjong-YOLO26n · ${m[1]})`
          : `需要照片辨識模型 (Mahjong-YOLO26n · ${m[1]})`,
  },
  {
    re: /^신뢰도 (\d+)%$/,
    fn: (m, l) => (l === 'ja' ? `信頼度 ${m[1]}%` : l === 'en' ? `Confidence ${m[1]}%` : `信心度 ${m[1]}%`),
  },
  {
    re: /^(\d+)매$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}枚` : l === 'en' ? `${m[1]}` : `${m[1]} 張`),
  },
  {
    re: /^(\d+)부$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}符` : l === 'en' ? `${m[1]} Fu` : `${m[1]} 符`),
  },
  {
    re: /^✕ 악수 \(<(\d+)%\)$/,
    fn: (m, l) => (l === 'ja' ? `✕ 悪手 (<${m[1]}%)` : l === 'en' ? `✕ Blunder (<${m[1]}%)` : `✕ 惡手 (<${m[1]}%)`),
  },
  {
    re: /^판단 (\d+)$/,
    fn: (m, l) => (l === 'ja' ? `判断 ${m[1]}` : l === 'en' ? `Decisions ${m[1]}` : `判斷 ${m[1]}`),
  },
  {
    re: /^불일치 (\d+)$/,
    fn: (m, l) => (l === 'ja' ? `不一致 ${m[1]}` : l === 'en' ? `Diff ${m[1]}` : `不一致 ${m[1]}`),
  },
  {
    re: /^악수 (\d+)$/,
    fn: (m, l) => (l === 'ja' ? `悪手 ${m[1]}` : l === 'en' ? `Blunders ${m[1]}` : `惡手 ${m[1]}`),
  },
  {
    re: /^(\d+)배 역만$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]}倍役満` : l === 'en' ? `${m[1]}× Yakuman` : `${m[1]} 倍役滿`),
  },
  {
    re: /^방총률 (.+)$/,
    fn: (m, l) => (l === 'ja' ? `放銃率 ${m[1]}` : l === 'en' ? `Deal-in ${m[1]}` : `放銃率 ${m[1]}`),
  },
  {
    re: /^방총 (.+)$/,
    fn: (m, l) => (l === 'ja' ? `放銃 ${m[1]}` : l === 'en' ? `Deal-in ${m[1]}` : `放銃 ${m[1]}`),
  },
  {
    re: /^마스터 (\d+)%$/,
    fn: (m, l) => (l === 'ja' ? `マスター ${m[1]}%` : l === 'en' ? `Master ${m[1]}%` : `主音量 ${m[1]}%`),
  },
  {
    re: /^효과 (\d+)% · 음성 (\d+)%$/,
    fn: (m, l) =>
      l === 'ja'
        ? `効果音 ${m[1]}%・ボイス ${m[2]}%`
        : l === 'en'
          ? `SFX ${m[1]}% · Voice ${m[2]}%`
          : `音效 ${m[1]}% · 語音 ${m[2]}%`,
  },
  {
    re: /^효과음 (\d+)%$/,
    fn: (m, l) => (l === 'ja' ? `効果音 ${m[1]}%` : l === 'en' ? `SFX ${m[1]}%` : `音效 ${m[1]}%`),
  },
  {
    re: /^음성 (\d+)%$/,
    fn: (m, l) => (l === 'ja' ? `ボイス ${m[1]}%` : l === 'en' ? `Voice ${m[1]}%` : `語音 ${m[1]}%`),
  },
  {
    re: /^효과음 음소거( 해제)? \((\d+)%\)$/,
    fn: (m, l) =>
      m[1]
        ? l === 'ja'
          ? `効果音ミュート解除 (${m[2]}%)`
          : l === 'en'
            ? `Unmute SFX (${m[2]}%)`
            : `取消音效靜音 (${m[2]}%)`
        : l === 'ja'
          ? `効果音をミュート (${m[2]}%)`
          : l === 'en'
            ? `Mute SFX (${m[2]}%)`
            : `靜音音效 (${m[2]}%)`,
  },
  {
    re: /^음성 음소거( 해제)? \((\d+)%\)$/,
    fn: (m, l) =>
      m[1]
        ? l === 'ja'
          ? `ボイスミュート解除 (${m[2]}%)`
          : l === 'en'
            ? `Unmute Voice (${m[2]}%)`
            : `取消語音靜音 (${m[2]}%)`
        : l === 'ja'
          ? `ボイスをミュート (${m[2]}%)`
          : l === 'en'
            ? `Mute Voice (${m[2]}%)`
            : `靜音語音 (${m[2]}%)`,
  },
  {
    re: /^원본 ([\d,]+)B → PME3 ([\d,]+)B \((\d+)% 압축\)$/,
    fn: (m, l) =>
      l === 'ja'
        ? `原本 ${m[1]}B → PME3 ${m[2]}B (${m[3]}% 圧縮)`
        : l === 'en'
          ? `Raw ${m[1]}B → PME3 ${m[2]}B (${m[3]}% saved)`
          : `原始 ${m[1]}B → PME3 ${m[2]}B (壓縮 ${m[3]}%)`,
  },
  {
    re: /^치 \(([^)]+)\)$/,
    fn: (m, l) => (l === 'ja' ? `チー (${m[1]})` : l === 'en' ? `Chi (${m[1]})` : `吃 (${m[1]})`),
  },
  {
    re: /^최근 제작 기록 \((\d+)\)$/,
    fn: (m, l) => (l === 'ja' ? `最近の作成履歴 (${m[1]})` : l === 'en' ? `Recent Boards (${m[1]})` : `近期製作紀錄 (${m[1]})`),
  },
  {
    re: /^최근 기록 (\d+)건 · 오류 (\d+)건$/,
    fn: (m, l) =>
      l === 'ja'
        ? `直近 ${m[1]}件 · エラー ${m[2]}件`
        : l === 'en'
          ? `${m[1]} events · ${m[2]} errors`
          : `近期 ${m[1]} 筆 · 錯誤 ${m[2]} 筆`,
  },
  {
    re: /^최근 기록 (\d+)건$/,
    fn: (m, l) => (l === 'ja' ? `直近 ${m[1]}件` : l === 'en' ? `${m[1]} events` : `近期 ${m[1]} 筆`),
  },
  {
    re: /^내 저장 국면 \((\d+)\)$/,
    fn: (m, l) => (l === 'ja' ? `保存済み局面 (${m[1]})` : l === 'en' ? `Saved Boards (${m[1]})` : `我的儲存局面 (${m[1]})`),
  },
  {
    re: /^제작 기록 \((\d+)\)$/,
    fn: (m, l) => (l === 'ja' ? `作成履歴 (${m[1]})` : l === 'en' ? `History (${m[1]})` : `製作紀錄 (${m[1]})`),
  },
  {
    re: /^편집 히스토리 \((\d+)\/(\d+)\)$/,
    fn: (m, l) => (l === 'ja' ? `編集履歴 (${m[1]}/${m[2]})` : l === 'en' ? `Edit History (${m[1]}/${m[2]})` : `編輯紀錄 (${m[1]}/${m[2]})`),
  },
  {
    re: /^임시저장 \((.+)\)$/,
    fn: (m, l) => (l === 'ja' ? `一時保存 (${m[1]})` : l === 'en' ? `Draft (${m[1]})` : `草稿 (${m[1]})`),
  },
  {
    re: /^([34]P) 모델 없음$/,
    fn: (m, l) => (l === 'ja' ? `${m[1]} モデルなし` : l === 'en' ? `No ${m[1]} model` : `無 ${m[1]} 模型`),
  },
  {
    re: /^([^·]+) (치|퐁|깡|北 빼기|암\/가깡)$/,
    fn: (m, l) => {
      const seat = translateText(m[1], l);
      const actMap: Record<string, LangPack> = {
        치: { ja: 'チー', en: 'Chi', 'zh-tw': '吃' },
        퐁: { ja: 'ポン', en: 'Pon', 'zh-tw': '碰' },
        깡: { ja: 'カン', en: 'Kan', 'zh-tw': '槓' },
        '北 빼기': { ja: '北抜き', en: 'Kita', 'zh-tw': '拔北' },
        '암/가깡': { ja: '暗/加槓', en: 'Closed/Added Kan', 'zh-tw': '暗/加槓' },
      };
      return `${seat} ${actMap[m[2]][l]}`;
    },
  },
  {
    re: /^(.+) 후로 연결됨$/,
    fn: (m, l) => {
      const seat = translateText(m[1], l);
      return l === 'ja' ? `${seat}の副露に連動` : l === 'en' ? `Linked to ${seat} meld` : `已連結至${seat}副露`;
    },
  },
  {
    re: /^기존 (.+) \((.+)\)$/,
    fn: (m, l) => {
      const kind = translateText(m[1], l);
      return l === 'ja' ? `現在: ${kind} (${m[2]})` : l === 'en' ? `Current: ${kind} (${m[2]})` : `目前：${kind} (${m[2]})`;
    },
  },
  {
    re: /^상대 강 #(\d+)$/,
    fn: (m, l) => (l === 'ja' ? `他家の河 #${m[1]}` : l === 'en' ? `Opponent River #${m[1]}` : `他家牌河 #${m[1]}`),
  },
  {
    re: /^채워넣기 \((\d+)장\)$/,
    fn: (m, l) => (l === 'ja' ? `自動補充 (${m[1]}枚)` : l === 'en' ? `Fill Hand (${m[1]})` : `自動補滿 (${m[1]}張)`),
  },
  {
    re: /^국 변경 \(([동남서북])(\d+)국\)$/,
    fn: (m, l) => {
      const w = translateWind(m[1], l);
      return l === 'ja' ? `局変更 (${w}${m[2]}局)` : l === 'en' ? `Change Round (${w}${m[2]})` : `變更局數 (${w}${m[2]}局)`;
    },
  },
  {
    re: /^(.+) 점수$/,
    fn: (m, l) => {
      const seat = translateText(m[1], l);
      return l === 'ja' ? `${seat} 点数` : l === 'en' ? `${seat} Score` : `${seat} 點數`;
    },
  },
  {
    re: /^−(\d+)장$/,
    fn: (m, l) => (l === 'ja' ? `−${m[1]}枚` : l === 'en' ? `−${m[1]}` : `−${m[1]}張`),
  },
  {
    re: /^합계 (-?[\d,]+) 자동 보정$/,
    fn: (m, l) => (l === 'ja' ? `合計 ${m[1]} 自動補正` : l === 'en' ? `Auto-balance to ${m[1]}` : `自動校正總分為 ${m[1]}`),
  },
  {
    re: /^4가 점수 합계\(([\d,]+)\)에 맞춰 자동 보정$/,
    fn: (m, l) =>
      l === 'ja'
        ? `4家の点数合計（${m[1]}）に自動補正`
        : l === 'en'
          ? `Auto-balance all 4 scores to ${m[1]}`
          : `自動校正四家總分為 ${m[1]}`,
  },
  {
    re: /^손패 (\d+)\/(\d+)(\+\d+)?$/,
    fn: (m, l) => {
      const tail = m[3] || '';
      return l === 'en' ? `Hand ${m[1]}/${m[2]}${tail}` : `手牌 ${m[1]}/${m[2]}${tail}`;
    },
  },
  {
    re: /^([0-9][mpsz]|[ESWNPFC]) \((테다시|쯔모기리|쯔모패)\)$/,
    fn: (m, l) => `${m[1]} (${translateText(m[2], l)})`,
  },
  {
    re: /^([0-9][mpsz]|[ESWNPFC]) \(남은 (\d+)장\)$/,
    fn: (m, l) =>
      l === 'ja'
        ? `${m[1]} (残り${m[2]}枚)`
        : l === 'en'
          ? `${m[1]} (${m[2]} left)`
          : `${m[1]} (剩餘${m[2]}張)`,
  },
  {
    re: /^손패 추가 \((\d+)장 부족\)$/,
    fn: (m, l) => (l === 'ja' ? `手牌追加 (${m[1]}枚不足)` : l === 'en' ? `Add Hand Tiles (${m[1]} short)` : `新增手牌 (少 ${m[1]} 張)`),
  },
  {
    re: /^손패 (\d+)장 부족$/,
    fn: (m, l) => (l === 'ja' ? `手牌 ${m[1]}枚不足` : l === 'en' ? `Hand short by ${m[1]}` : `手牌少 ${m[1]} 張`),
  },
  {
    re: /^뒤로가기: (.+) \(Ctrl\+Z\)$/,
    fn: (m, l) => {
      const inner = translateText(m[1], l);
      return l === 'ja' ? `元に戻す: ${inner} (Ctrl+Z)` : l === 'en' ? `Undo: ${inner} (Ctrl+Z)` : `復原：${inner} (Ctrl+Z)`;
    },
  },
  {
    re: /^앞으로가기: (.+) \(Ctrl\+Y\)$/,
    fn: (m, l) => {
      const inner = translateText(m[1], l);
      return l === 'ja' ? `やり直す: ${inner} (Ctrl+Y)` : l === 'en' ? `Redo: ${inner} (Ctrl+Y)` : `重做：${inner} (Ctrl+Y)`;
    },
  },
  // ---- Scenario Editor lobby / cursor / toolbar dynamic strings ----
  {
    re: /^분석·공유 \((\d+)\)$/,
    fn: (m, l) => (l === 'ja' ? `解析・共有 (${m[1]})` : l === 'en' ? `Analyze/Share (${m[1]})` : `分析・分享 (${m[1]})`),
  },
  {
    re: /^기록·저장\((\d+)\)$/,
    fn: (m, l) => (l === 'ja' ? `履歴・保存(${m[1]})` : l === 'en' ? `Saves (${m[1]})` : `紀錄・儲存(${m[1]})`),
  },
  {
    re: /^([34])마 ([동남서북])(\d+)국(?:\s+(\d+)본장)?$/,
    fn: (m, l) => {
      const w = translateWind(m[2], l);
      const hb = m[4] ? (l === 'en' ? `-${m[4]}` : ` ${m[4]}本場`) : '';
      return l === 'en' ? `${m[1]}P ${w}${m[3]}${hb}` : `${m[1]}麻 ${w}${m[3]}局${hb}`;
    },
  },
  {
    re: /^타패 (\d+)$/,
    fn: (m, l) => (l === 'ja' ? `打牌 ${m[1]}` : l === 'en' ? `Discards ${m[1]}` : `捨牌 ${m[1]}`),
  },
  {
    re: /^후로 (\d+)$/,
    fn: (m, l) => (l === 'ja' ? `副露 ${m[1]}` : l === 'en' ? `Melds ${m[1]}` : `副露 ${m[1]}`),
  },
  {
    re: /^(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.\s*(오전|오후)\s*(\d{1,2}):(\d{2})(?::(\d{2}))?$/,
    fn: (m, l) => {
      const y = m[1];
      const mo = m[2].padStart(2, '0');
      const d = m[3].padStart(2, '0');
      const isPm = m[4] === '오후';
      let hr = Number(m[5]);
      if (isPm && hr < 12) hr += 12;
      if (!isPm && hr === 12) hr = 0;
      const hh = String(hr).padStart(2, '0');
      const sec = m[7] ? `:${m[7]}` : '';
      return l === 'en' ? `${y}-${mo}-${d} ${hh}:${m[6]}${sec}` : `${y}/${mo}/${d} ${hh}:${m[6]}${sec}`;
    },
  },
  {
    re: /^내 손패 입력 \((\d+)\/(\d+)\)$/,
    fn: (m, l) => (l === 'ja' ? `自家手牌入力 (${m[1]}/${m[2]})` : l === 'en' ? `Enter My Hand (${m[1]}/${m[2]})` : `輸入自家手牌 (${m[1]}/${m[2]})`),
  },
  {
    re: /^내 쯔모패 \(([^)]+)\)$/,
    fn: (m, l) => (l === 'ja' ? `自家ツモ牌 (${m[1]})` : l === 'en' ? `My Drawn Tile (${m[1]})` : `自家摸牌 (${m[1]})`),
  },
  {
    re: /^내 손패 #(\d+) \(([^)]+)\)$/,
    fn: (m, l) => (l === 'ja' ? `自家手牌 #${m[1]} (${m[2]})` : l === 'en' ? `My Hand #${m[1]} (${m[2]})` : `自家手牌 #${m[1]} (${m[2]})`),
  },
  {
    re: /^내 차례 \(([^)]+)\)$/,
    fn: (m, l) => {
      const s = translateText(m[1], l);
      return l === 'ja' ? `自分の番 (${s})` : l === 'en' ? `My Turn (${s})` : `自家回合 (${s})`;
    },
  },
  {
    re: /^(.+) 차례$/,
    fn: (m, l) => {
      const s = translateText(m[1], l);
      return l === 'ja' ? `${s}の番` : l === 'en' ? `${s}'s Turn` : `${s}回合`;
    },
  },
  {
    re: /^(.+) 버림패 추가 \((\d+)장\)$/,
    fn: (m, l) => {
      const s = translateText(m[1], l);
      return l === 'ja' ? `${s}の捨て牌追加 (${m[2]}枚)` : l === 'en' ? `Add ${s} Discard (${m[2]})` : `新增${s}捨牌 (${m[2]}張)`;
    },
  },
  {
    re: /^(.+) 버림패 #(\d+)(?: \(([^)]+)\))?$/,
    fn: (m, l) => {
      const s = translateText(m[1], l);
      const t = m[3] ? ` (${m[3]})` : '';
      return l === 'ja' ? `${s}の捨て牌 #${m[2]}${t}` : l === 'en' ? `${s} Discard #${m[2]}${t}` : `${s}捨牌 #${m[2]}${t}`;
    },
  },
  {
    re: /^(.+) 후로 추가$/,
    fn: (m, l) => {
      const s = translateText(m[1], l);
      return l === 'ja' ? `${s}の副露追加` : l === 'en' ? `Add ${s} Meld` : `新增${s}副露`;
    },
  },
  {
    re: /^(.+) 후로 편집$/,
    fn: (m, l) => {
      const s = translateText(m[1], l);
      return l === 'ja' ? `${s}の副露編集` : l === 'en' ? `Edit ${s} Meld` : `編輯${s}副露`;
    },
  },
  {
    re: /^도라표시패 \((\d+)\/5\)$/,
    fn: (m, l) => (l === 'ja' ? `ドラ表示牌 (${m[1]}/5)` : l === 'en' ? `Dora Indicators (${m[1]}/5)` : `寶牌指示牌 (${m[1]}/5)`),
  },
  {
    re: /^(나|하가|대면|상가)\((동|남|서|북)\)$/,
    fn: (m, l) => {
      const seatMap: Record<string, { ja: string; en: string; 'zh-tw': string }> = {
        나: { ja: '自家', en: 'Self', 'zh-tw': '自家' },
        하가: { ja: '下家', en: 'Shimocha', 'zh-tw': '下家' },
        대면: { ja: '対面', en: 'Toimen', 'zh-tw': '對家' },
        상가: { ja: '上家', en: 'Kamicha', 'zh-tw': '上家' },
      };
      const windMap: Record<string, { ja: string; en: string; 'zh-tw': string }> = {
        동: { ja: '東', en: 'E', 'zh-tw': '東' },
        남: { ja: '南', en: 'S', 'zh-tw': '南' },
        서: { ja: '西', en: 'W', 'zh-tw': '西' },
        북: { ja: '北', en: 'N', 'zh-tw': '北' },
      };
      const s = seatMap[m[1]]?.[l] ?? m[1];
      const w = windMap[m[2]]?.[l] ?? m[2];
      return `${s}(${w})`;
    },
  },
  {
    re: /^선택 ([^·]+) · Space 또는 Enter로 입력 · Esc 해제$/,
    fn: (m, l) => {
      const tile = m[1].trim();
      return l === 'ja'
        ? `選択 ${tile} · Space / Enter で入力 · Esc 解除`
        : l === 'en'
          ? `Selected ${tile} · Space/Enter to input · Esc clear`
          : `已選 ${tile} · Space / Enter 輸入 · Esc 取消`;
    },
  },
  {
    re: /^선택 ([^·]+) · 남은 패 없음 · 다른 키로 이동$/,
    fn: (m, l) => {
      const tile = m[1].trim();
      return l === 'ja'
        ? `選択 ${tile} · 残り牌なし · 他のキーで移動`
        : l === 'en'
          ? `Selected ${tile} · None left · Press another key`
          : `已選 ${tile} · 無剩餘牌 · 按其他鍵切換`;
    },
  },
  {
    re: /^(.+) 상대 손패$/,
    fn: (m, l) => {
      const s = translateText(m[1], l);
      return l === 'ja' ? `${s} 他家手牌` : l === 'en' ? `${s} Opponent Hand` : `${s} 他家手牌`;
    },
  },
];

const TRANSLATE_CACHE: Record<AppLang, Map<string, string>> = {
  ko: new Map(),
  ja: new Map(),
  en: new Map(),
  'zh-tw': new Map(),
};
const TRANSLATE_CACHE_MAX = 4000;

export function translateText(text: string, lang: AppLang): string {
  if (lang === 'ko' || !text || !HANGUL_RE.test(text)) return text;

  const cache = TRANSLATE_CACHE[lang];
  const cached = cache.get(text);
  if (cached !== undefined) return cached;

  const store = (out: string): string => {
    if (cache.size >= TRANSLATE_CACHE_MAX) cache.clear();
    cache.set(text, out);
    return out;
  };

  const leading = text.match(/^\s*/)?.[0] ?? '';
  const trailing = text.match(/\s*$/)?.[0] ?? '';
  const core = text.slice(leading.length, text.length - trailing.length);
  if (!core) return store(text);

  const normCore = core.includes('\n') || core.includes('  ') ? core.replace(/\s+/g, ' ') : core;
  const exact = DICT[core] || (normCore !== core ? DICT[normCore] : undefined);
  if (exact) return store(`${leading}${exact[lang]}${trailing}`);

  for (const rule of PATTERNS) {
    const m = core.match(rule.re) || (normCore !== core ? normCore.match(rule.re) : null);
    if (m) return store(`${leading}${rule.fn(m, lang)}${trailing}`);
  }

  // Compound strings separated by middle dot ` · `
  if (normCore.includes(' · ')) {
    const parts = normCore.split(' · ');
    let changed = false;
    const mapped = parts.map((part) => {
      const t = translateText(part, lang);
      if (t !== part) changed = true;
      return t;
    });
    if (changed) return store(`${leading}${mapped.join(' · ')}${trailing}`);
  }

  return store(text);
}

const SKIP_TEXT_TAGS = new Set(['CODE', 'SCRIPT', 'STYLE', 'TEXTAREA', 'NOSCRIPT']);
const SKIP_ATTR_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT']);
const SKIP_IDS = new Set(['rv-mount', 'pr-viewer-mount', 'pr-quiz-mount']);

function isInsideSkippedSubtree(el: Element | null, skipTags: Set<string>): boolean {
  let cur: Element | null = el;
  while (cur) {
    if (skipTags.has(cur.tagName) || SKIP_IDS.has(cur.id) || cur.hasAttribute('data-no-i18n')) {
      return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

export function translateDomTree(root: ParentNode | null | undefined, lang: AppLang): void {
  if (lang === 'ko' || !root || typeof document === 'undefined') return;

  if (root instanceof Element && !isInsideSkippedSubtree(root, SKIP_ATTR_TAGS)) {
    for (const attr of ['placeholder', 'title', 'aria-label', 'alt', 'data-ed-tip'] as const) {
      const val = root.getAttribute(attr);
      if (val && HANGUL_RE.test(val)) {
        const next = translateText(val, lang);
        if (next !== val) root.setAttribute(attr, next);
      }
    }
  }

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let node: Node | null = walker.nextNode();
  while (node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const val = node.nodeValue;
      if (val && HANGUL_RE.test(val) && !isInsideSkippedSubtree(node.parentElement, SKIP_TEXT_TAGS)) {
        const next = translateText(val, lang);
        if (next !== val) node.nodeValue = next;
      }
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      if (!isInsideSkippedSubtree(el, SKIP_ATTR_TAGS)) {
        for (const attr of ['placeholder', 'title', 'aria-label', 'alt', 'data-ed-tip'] as const) {
          const val = el.getAttribute(attr);
          if (val && HANGUL_RE.test(val)) {
            const next = translateText(val, lang);
            if (next !== val) el.setAttribute(attr, next);
          }
        }
      }
    }
    node = walker.nextNode();
  }
}

export const SHELL_NAV_LABELS: Record<
  AppLang,
  {
    review: string;
    library: string;
    analytics: string;
    blunders: string;
    quiz: string;
    play: string;
    editor: string;
    models: string;
    account: string;
    accountTitle: string;
    accountAria: string;
    themeTitle: string;
    zoomAria: string;
    zoomOutTitle: string;
    zoomOutAria: string;
    zoomResetTitle: string;
    zoomInTitle: string;
    zoomInAria: string;
  }
> = {
  ko: {
    review: '새 복기',
    library: '복기 기록',
    analytics: '내 데이터',
    blunders: '악수 모음',
    quiz: '퀴즈',
    play: 'AI 대국',
    editor: '국면 제작',
    models: '로컬 모델',
    account: '설정',
    accountTitle: '프로필 · 닉네임 · 통계 · 동기화 설정',
    accountAria: '프로필 및 설정',
    themeTitle: '테마 전환',
    zoomAria: '화면 크기',
    zoomOutTitle: '화면 축소 (Ctrl - / Ctrl+휠)',
    zoomOutAria: '화면 축소',
    zoomResetTitle: '기본 크기 100% (Ctrl 0)',
    zoomInTitle: '화면 확대 (Ctrl + / Ctrl+휠)',
    zoomInAria: '화면 확대',
  },
  ja: {
    review: '新規解析',
    library: '解析履歴',
    analytics: 'AI分析',
    blunders: '悪手集',
    quiz: 'クイズ',
    play: 'AI対局',
    editor: '局面作成',
    models: 'ローカルモデル',
    account: '設定',
    accountTitle: 'プロフィール・ニックネーム・統計・同期設定',
    accountAria: 'プロフィールと設定',
    themeTitle: 'テーマ切替',
    zoomAria: '画面倍率',
    zoomOutTitle: '縮小 (Ctrl - / Ctrl+ホイール)',
    zoomOutAria: '画面縮小',
    zoomResetTitle: '標準サイズ 100% (Ctrl 0)',
    zoomInTitle: '拡大 (Ctrl + / Ctrl+ホイール)',
    zoomInAria: '画面拡大',
  },
  en: {
    review: 'Review',
    library: 'History',
    analytics: 'AI Stats',
    blunders: 'Blunders',
    quiz: 'Quiz',
    play: 'AI Play',
    editor: 'Studio',
    models: 'Models',
    account: 'Settings',
    accountTitle: 'Profile · Nicknames · Stats · Sync settings',
    accountAria: 'Profile & Settings',
    themeTitle: 'Toggle theme',
    zoomAria: 'Zoom',
    zoomOutTitle: 'Zoom out (Ctrl - / Ctrl+Wheel)',
    zoomOutAria: 'Zoom out',
    zoomResetTitle: 'Reset zoom 100% (Ctrl 0)',
    zoomInTitle: 'Zoom in (Ctrl + / Ctrl+Wheel)',
    zoomInAria: 'Zoom in',
  },
  'zh-tw': {
    review: '新復盤',
    library: '復盤紀錄',
    analytics: 'AI 分析',
    blunders: '惡手集',
    quiz: '測驗',
    play: 'AI 對局',
    editor: '局面編輯',
    models: '本地模型',
    account: '設定',
    accountTitle: '個人檔案・暱稱・統計・同步設定',
    accountAria: '個人檔案與設定',
    themeTitle: '切換主題',
    zoomAria: '畫面縮放',
    zoomOutTitle: '縮小 (Ctrl - / Ctrl+滾輪)',
    zoomOutAria: '畫面縮小',
    zoomResetTitle: '重設縮放 100% (Ctrl 0)',
    zoomInTitle: '放大 (Ctrl + / Ctrl+滾輪)',
    zoomInAria: '畫面放大',
  },
};

export function applyShellI18n(lang: AppLang, langLocked = getLangLocked()): void {
  if (typeof document === 'undefined') return;
  const norm = normalizeLang(lang);
  document.documentElement.lang = norm;
  const lbl = SHELL_NAV_LABELS[norm];

  // Topbar language switcher visibility (hidden when language is locked in Settings)
  document.documentElement.dataset.langLocked = langLocked ? '1' : '0';
  const topLangSeg = document.querySelector<HTMLElement>('.topbar .pr-lang-seg');
  topLangSeg?.classList.toggle('hidden', Boolean(langLocked));

  document.querySelectorAll<HTMLButtonElement>('[data-lang]').forEach((btn) => {
    const active = btn.dataset.lang === norm;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });

  const setNavText = (id: string, text: string) => {
    const btn = document.getElementById(id);
    if (!btn) return;
    btn.title = text;
    btn.setAttribute('aria-label', text);
    const span = btn.querySelector<HTMLElement>('.pr-nav-lbl');
    if (span) span.textContent = text;
  };
  setNavText('nav-btn-review', lbl.review);
  setNavText('nav-btn-library', lbl.library);
  setNavText('nav-btn-analytics', lbl.analytics);
  setNavText('nav-btn-blunders', lbl.blunders);
  setNavText('nav-btn-quiz', lbl.quiz);
  setNavText('nav-btn-play', lbl.play);
  setNavText('nav-btn-editor', lbl.editor);
  setNavText('nav-btn-account', lbl.account);

  const themeBtn = document.getElementById('pr-theme-btn');
  if (themeBtn) {
    themeBtn.title = lbl.themeTitle;
    themeBtn.setAttribute('aria-label', lbl.themeTitle);
  }

  const zoomSeg = document.getElementById('pr-zoom-seg');
  zoomSeg?.setAttribute('aria-label', lbl.zoomAria);
  const zoomOut = document.getElementById('pr-zoom-out');
  if (zoomOut) {
    zoomOut.title = lbl.zoomOutTitle;
    zoomOut.setAttribute('aria-label', lbl.zoomOutAria);
  }
  const zoomReset = document.getElementById('pr-zoom-reset');
  if (zoomReset) zoomReset.title = lbl.zoomResetTitle;

  const footer = document.getElementById('pr-site-footer');
  if (footer) {
    footer.querySelectorAll<HTMLElement>('a, button').forEach((el) => {
      if (el.classList.contains('pr-site-footer-gh')) return;
      const orig = el.dataset.koOrig || (el.textContent || '').trim();
      if (!el.dataset.koOrig) el.dataset.koOrig = orig;
      el.textContent = norm === 'ko' ? orig : translateText(orig, norm);
      if (el.tagName === 'A') {
        const baseHref = el.dataset.baseHref || (el.getAttribute('href') || '').split('#')[0];
        if (/^\/(?:privacy|terms|support|delete-account)\/?$/i.test(baseHref)) {
          if (!el.dataset.baseHref) el.dataset.baseHref = baseHref;
          el.setAttribute('href', `${baseHref}#${norm}`);
        }
      }
    });
  }
  const zoomIn = document.getElementById('pr-zoom-in');
  if (zoomIn) {
    zoomIn.title = lbl.zoomInTitle;
    zoomIn.setAttribute('aria-label', lbl.zoomInAria);
  }
}
