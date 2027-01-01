(() => {
  window.HoloPortal = window.HoloPortal || {};

  const severityClass = (value) =>
    ['match', 'minor', 'bad', 'major', 'critical'].includes(value) ? value : 'match';

  const quizFeedback = (() => {
    const SFX_KEY = 'pr_quiz_sfx_v1';
    const HAPTIC_KEY = 'pr_quiz_haptic_v1';
    let audioCtx = null;

    const readPref = (key, fallback = true) => {
      try {
        const v = localStorage.getItem(key);
        if (v === '0' || v === 'false') return false;
        if (v === '1' || v === 'true') return true;
      } catch (_) {}
      return fallback;
    };
    const writePref = (key, val) => {
      try {
        localStorage.setItem(key, val ? '1' : '0');
      } catch (_) {}
    };

    const ensureCtx = () => {
      if (typeof window === 'undefined') return null;
      if (!audioCtx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return null;
        try {
          audioCtx = new Ctx();
        } catch (_) {
          return null;
        }
      }
      if (audioCtx.state === 'suspended') {
        try { audioCtx.resume(); } catch (_) {}
      }
      return audioCtx;
    };

    const vibrate = (pattern) => {
      if (!readPref(HAPTIC_KEY, true)) return;
      try {
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate(pattern);
        }
      } catch (_) {}
    };

    const playNoiseClick = (ctx, master, t, freq, q, gainAmt, decaySec) => {
      const dur = Math.max(0.025, decaySec * 5);
      const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * decaySec));
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const flt = ctx.createBiquadFilter();
      flt.type = 'bandpass';
      flt.frequency.value = freq;
      flt.Q.value = q;
      const g = ctx.createGain();
      g.gain.setValueAtTime(gainAmt, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      src.connect(flt);
      flt.connect(g);
      g.connect(master);
      src.start(t);
    };

    const playKick = (ctx, master, t, startHz, endHz, gainAmt, durSec) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(startHz, t);
      osc.frequency.exponentialRampToValueAtTime(Math.max(28, endHz), t + durSec);
      const g = ctx.createGain();
      g.gain.setValueAtTime(gainAmt, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + durSec + 0.015);
      osc.connect(g);
      g.connect(master);
      osc.start(t);
      osc.stop(t + durSec + 0.02);
    };

    const playNote = (ctx, master, t, freq, type, gainAmt, decaySec) => {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(gainAmt, t + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0008, t + decaySec);
      osc.connect(g);
      g.connect(master);
      osc.start(t);
      osc.stop(t + decaySec + 0.02);
    };

    const api = {
      isSfxEnabled: () => readPref(SFX_KEY, true),
      isHapticEnabled: () => readPref(HAPTIC_KEY, true),
      setSfxEnabled: (on) => writePref(SFX_KEY, Boolean(on)),
      setHapticEnabled: (on) => writePref(HAPTIC_KEY, Boolean(on)),
      toggleSfx: () => {
        const next = !readPref(SFX_KEY, true);
        writePref(SFX_KEY, next);
        if (next) api.playTap();
        return next;
      },
      toggleHaptic: () => {
        const next = !readPref(HAPTIC_KEY, true);
        writePref(HAPTIC_KEY, next);
        if (next) vibrate(14);
        return next;
      },
      playTap: () => {
        vibrate(10);
        if (!readPref(SFX_KEY, true)) return;
        const ctx = ensureCtx();
        if (!ctx) return;
        const now = ctx.currentTime;
        const master = ctx.createGain();
        master.gain.value = 0.65;
        master.connect(ctx.destination);
        playNoiseClick(ctx, master, now, 3400, 2.2, 0.55, 0.004);
        playNote(ctx, master, now, 980, 'triangle', 0.22, 0.032);
      },
      playVerdict: (verdict, combo = 0, prevCombo = 0) => {
        const v = String(verdict || 'skip');
        const streak = Math.max(0, Number(combo) || 0);
        const broken = Math.max(0, Number(prevCombo) || 0);

        if (v === 'exact') {
          vibrate(streak >= 5 ? [18, 22, 18, 22, 34] : [16, 24, 28]);
        } else if (v === 'good') {
          vibrate([18]);
        } else if (v === 'wrong') {
          vibrate(broken >= 1 ? [38, 34, 62] : [28, 32, 44]);
        } else {
          vibrate(8);
        }

        if (!readPref(SFX_KEY, true)) return;
        const ctx = ensureCtx();
        if (!ctx) return;
        const now = ctx.currentTime;
        const master = ctx.createGain();
        master.gain.value = 0.82;
        master.connect(ctx.destination);

        if (v === 'exact') {
          // Rhythm-game PERFECT hit: snappy click + tight sub punch + rising crystal triad (pitch climbs with combo!)
          const pitchLift = Math.pow(2, Math.min(streak, 10) / 24);
          playNoiseClick(ctx, master, now, 4100, 1.8, 0.95, 0.0045);
          playKick(ctx, master, now, 178, 56, 0.85, 0.068);
          playNote(ctx, master, now + 0.004, 1046.5 * pitchLift, 'triangle', 0.34, 0.24);
          playNote(ctx, master, now + 0.036, 1318.5 * pitchLift, 'sine', 0.28, 0.26);
          playNote(ctx, master, now + 0.068, 1567.98 * pitchLift, 'sine', 0.26, 0.32);
          if (streak >= 3) {
            playNote(ctx, master, now + 0.102, 2093.0 * pitchLift, 'sine', 0.22, 0.38);
          }
        } else if (v === 'good') {
          // Rhythm-game GREAT hit: crisp tick + warm fifth chime
          const pitchLift = Math.pow(2, Math.min(streak, 8) / 30);
          playNoiseClick(ctx, master, now, 3200, 2.0, 0.72, 0.005);
          playKick(ctx, master, now, 150, 62, 0.55, 0.055);
          playNote(ctx, master, now + 0.006, 783.99 * pitchLift, 'triangle', 0.28, 0.2);
          playNote(ctx, master, now + 0.048, 1174.66 * pitchLift, 'sine', 0.24, 0.26);
        } else if (v === 'wrong') {
          // Rhythm-game MISS / COMBO BREAK: low thud + sharp double buzz (+ glass crack on combo break!)
          playKick(ctx, master, now, 148, 44, 0.92, 0.12);
          if (broken >= 1) {
            playNoiseClick(ctx, master, now + 0.015, 2200, 1.1, 0.85, 0.016);
          }
          const lp = ctx.createBiquadFilter();
          lp.type = 'lowpass';
          lp.frequency.value = 920;
          lp.connect(master);
          playNote(ctx, lp, now + 0.01, 215, 'sawtooth', 0.22, 0.14);
          playNote(ctx, lp, now + 0.01, 202, 'sawtooth', 0.18, 0.14);
          playNote(ctx, lp, now + 0.095, 162, 'sawtooth', 0.2, 0.18);
        } else {
          // Neutral reveal / skip tap
          playNote(ctx, master, now, 540, 'triangle', 0.16, 0.08);
          playNote(ctx, master, now + 0.045, 430, 'sine', 0.14, 0.11);
        }
      },
    };
    window.HoloPortal.quizFeedback = api;
    return api;
  })();

  function createViewerModule(ctx) {
    const {
      root: defaultRoot,
      esc,
      fmtPct,
      fmtTime,
      withLangPath,
      syncNavControls,
      bindSpaLinks,
      showToast,
      goBack,
      getCurrentRoute,
      getCurrentLang,
      openBookmarkModal,
      openNanikiruShare,
    } = ctx;

    const {
      renderTile,
      renderActionMeldBlock,
      renderActionToken,
      renderRatingPill,
      renderGradeBadge,
      unifiedLossScore,
      fmtMoveLoss,
      fmtRawEvLoss,
      fmtMoveLossDual,
      fmtAvgLoss,
      renderModelPill,
      shortModelLabel,
      isExtraModel,
      isMiaiModel,
      isProbModelVer,
      severityLabel,
      severitySymbol,
      categoryLabel,
    } = window.HoloPortal.ai;

    const normLang = (raw) => {
      const s = String(raw || '').trim().toLowerCase();
      if (s === 'zh-tw' || s === 'zh-hant' || s.startsWith('zh')) return 'zh-tw';
      if (s === 'ja' || s === 'en' || s === 'ko') return s;
      return 'ko';
    };

    const WINDS = {
      ko: ['동', '남', '서', '북'],
      ja: ['東', '南', '西', '北'],
      en: ['E', 'S', 'W', 'N'],
      'zh-tw': ['東', '南', '西', '北'],
    };
    const COMPASS_WIND = ['E', 'S', 'W', 'N'];
    const COMPASS_WIND_JA = ['東', '南', '西', '北'];

    const VT = {
      ko: {
        tenpai: '텐파이',
        shantenN: (n) => `${n}샹텐`,
        seatSelf: '나',
        seatShimo: '하가',
        seatToimen: '대면',
        seatKami: '상가',
        tsumo: '쯔모',
        ron: '론',
        dealInParen: ' (방총)',
        draw: '유국',
        drawReason: (r) => `유국 (${r})`,
        loading: 'AI 복기 데이터를 불러오는 중...',
        pendingTitle: 'AI 자동 복기 대기 중',
        processingTitle: 'AI 자동 복기 분석 중',
        failedTitle: 'AI 복기 일시 오류',
        notQueuedTitle: '패보 동기화 대기 중',
        pendingDesc: (pid) => `패보 <code>${pid}</code>가 AI 자동 복기 큐에 등록되었습니다. 차례가 되면 분석이 시작되고 완료 시 자동으로 복기 화면으로 이동합니다.`,
        processingDesc: (pid) => `워커가 패보 <code>${pid}</code>의 AI 복기를 분석하고 있습니다. 완료되면 자동으로 복기 화면으로 이동합니다.`,
        failedDesc: (pid) => `패보 <code>${pid}</code>의 AI 복기 처리 중 오류가 발생했습니다. 재시도 대기 중이거나 잠시 후 다시 확인해 주세요.`,
        notQueuedDesc: (pid) => `패보 <code>${pid}</code>의 대국 기록을 확인 중입니다. 등록되면 자동으로 AI 복기를 시작합니다.`,
        pendingQueue: (p, c, d) => `전체 큐: 대기 ${p}국 · 분석 중 ${c}국 · 완료 ${d}국`,
        waitStepQueued: '대기 큐',
        waitStepProcessing: 'AI 복기 중',
        waitStepDone: '복기 완료',
        waitBadgeQueued: (pos) => (pos === 1 ? '대기열 1번째 · 곧 시작' : (pos > 1 ? `대기열 ${pos}번째 (앞선 대기 ${pos - 1}국)` : '대기 큐 등록됨')),
        waitBadgeProcessing: (sec) => (sec > 0 ? `복기 분석 중 · 경과 ${sec}초` : '복기 분석 중…'),
        waitBadgeFailed: '처리 오류',
        waitBadgeNotQueued: '패보 대기 중',
        waitAutoNote: '완료되면 자동으로 복기 화면으로 넘어갑니다 · 3초마다 상태 갱신',
        waitJobQueued: (pos) => (pos ? `대기 ${pos}번째` : '대기 중'),
        waitJobRunning: (sec) => (sec > 0 ? `복기 중 · ${sec}초` : '복기 중'),
        waitJobDone: '완료',
        waitJobFailed: '오류',
        refreshStatus: '지금 확인',
        openHoloPaipu: '외부 복기',
        backPrev: '이전 화면으로',
        dealInLegendTip: '방총률 게이지 (0~50%: 2줄 표시 · 50%~: 보스 체력바 색상 중첩 빨강/진홍 → 보라 → 흑남)',
        toastNoBlunders: '이 좌석에 기록된 악수가 없습니다.',
        pageTitle: (name, rnd) => `AI 복기 · ${name} (${rnd}) - holo-tracker`,
        clickSwitchSeat: '클릭 시 시점 전환',
        clickToggleOppHands: '클릭 시 전체 타가 손패 공개/숨김',
        riichi: '리치',
        markMatch: '일치',
        markActual: '실제',
        drawnLbl: '쯔모',
        drawnTitle: ' (쯔모)',
        minogashi: '미노가시',
        tedashi: '테다시',
        tsumogiri: '쯔모기리',
        turnFmt: (n) => `${n}순`,
        noDecsInRound: '이 국에서 선택한 좌석의 AI 판단 기록이 없습니다.',
        quizTitle: (cat, t) => `퀴즈 모드 (${cat} · ${t})`,
        quizDesc: '하단 손패에서 패를 클릭하거나 아래 버튼을 눌러 AI 최선타와 비교해 보세요.',
        quizRevealBtn: '정답 보기',
        quizRevealKeyHint: ' (Space / Enter)',
        verdictOk: '✓ AI 일치',
        verdictDiff: '✕ AI와 불일치',
        lossNum: (v) => `손실 ${v}`,
        viewingOppStep: (t) => `상대 진행 스텝 보기 중 (가장 가까운 내 판단: ${t})`,
        quizPickPrefix: '내 퀴즈 선택:',
        quizPickMatch: 'AI 최선타 일치',
        quizPickBest: '→ AI 최선타:',
        aiBestWho: 'AI 추천',
        probGap: '추천율 차',
        aiCandRank: (r) => `AI 후보 중 <strong>${r}순위</strong>`,
        infoNote: 'AI는 공개된 정보(버림패·후로·리치·도라표시패·남은 패)와 본인 손패만 보고 판단합니다.',
        noSeatBlunders: '이 좌석의 악수가 없습니다.',
        majorTag: (n) => `대악수 ${n}`,
        badTag: (n) => `악수 ${n}`,
        noBadTag: '악수 없음',
        aiStatsBtn: 'AI 통계 ↗',
        aiStatsTip: (name) => `${name} AI 통계 페이지로 이동`,
        allRatingsBtn: '내 등급',
        allRatingsTitle: '내 AI 레이팅 · 악수율',
        allRatingsHint: '현재 시점 기준',
        kyokuLedgerBtn: '국면 수지',
        kyokuLedgerTitle: '국면 수지',
        kyokuLedgerHint: '행 클릭: 국 이동 · 표시 클릭: 최악수 이동',
        kyokuColRound: '국',
        kyokuColMark: '표시',
        kyokuFinalRow: '종국',
        kyokuLegend: '?? 대악수 · ? 악수 · ?! 부정확',
        centerRoundTip: '클릭: 전원 AI 등급 · 국면 수지 한눈에 보기',
        overviewModalTitle: '내 레이팅 · 국면 수지',
        closeModal: '닫기',
        fabBadShort: '악수',
        fabExpand: '빠른 조작',
        fabCollapseTip: '접기',
        fabDragTip: '드래그하여 위치 이동',
        fabMoreTip: '추가 옵션 · 크기 · 투명도',
        fabSecJump: '빠른 이동',
        fabSecView: '표시 · 도구',
        fabSecStyle: '플로팅 바 설정',
        fabPrevRound: '이전 국',
        fabNextRound: '다음 국',
        fabPrevTurn: '이전 순',
        fabNextTurn: '다음 순',
        fabPrevStep: '이전 차례',
        fabNextStep: '다음 차례',
        fabOverview: '국면·등급',
        fabSeatNext: (name) => `시점: ${name}`,
        fabSizeLbl: '크기',
        fabOpacityLbl: '투명도',
        fabSlimLbl: '슬림',
        fabMode4Lbl: '4버튼',
        fabMode6Lbl: '6버튼',
        fabResetPos: '초기화',
        fabDragHint: '바 아무 곳이나 잡고 드래그해 이동',
        mobHeadExpandTip: '상단 메뉴 펼치기',
        mobHeadCollapseTip: '상단 메뉴 접기',
        splitTip: '위아래로 드래그해 마작탁·손패 크기 조절 (더블클릭: 기본값)',
        roomSplitTip: '좌우로 드래그해 게임판·오른쪽 패널 너비 조절 (더블클릭: 기본값)',
        resWinTitle: '화료',
        resDoubleRon: '더블론',
        resTripleRon: '트리플론',
        resDrawTitle: '유국',
        resTsumo: '쯔모',
        resRon: '론',
        resTenpai: '텐파이',
        resTenpaiHands: '텐파이 손패',
        resNoTenpai: '전원 노텐',
        resBeforeCol: '이전',
        resDeltaCol: '변동',
        resAfterCol: '결과',
        resBackBtn: '이전',
        resNextRoundBtn: '다음 국',
        resGameEndBtn: '경기 결과',
        resFinishBtn: '닫기 (종국)',
        resHanFmt: (n) => `${n}판`,
        resYakuman: '역만',
        resDoraLbl: '도라',
        geTitle: '대국 결과',
        geRoundsMeta: (n) => `총 ${n}국`,
        geStartLbl: '개시',
        geEndLbl: '종국',
        geChartTitle: '국별 점수 추이',
        geChartHint: '클릭 시 해당 국으로 이동',
        geColRank: '순위',
        geColScore: '최종 점수',
        geBackLastBtn: '마지막 국 결과',
        geRestartBtn: '처음부터',
        kyokuMarkTip: (sevLbl) => `${sevLbl} · 이 국의 가장 나쁜 수로 이동`,
        kyokuDealInAvoid: '방총 (AI는 회피 추천) · 해당 수로 이동',
        kyokuDealInAiAlso: '방총 (AI도 같은 패 추천) · 해당 수로 이동',
        seatMeCol: '자가',
        scrollCueLabel: '아래에 상세 정보',
        scrollCueRounds: (n) => `국 목록 (${n})`,
        scrollCueBlunders: (n) => `악수 목록 (${n})`,
        scrollCueSeats: '전원 AI 요약',
        scrollCueLedger: '국별 기록',
        povBadge: '시점',
        roundBadSuffix: (n) => ` (악수 ${n})`,
        eastNotice: '<strong>ℹ 동풍전 분석 보정</strong>: AI는 반장전만 배워서, 국 번호만 남은 국 수가 같은 남장으로 알려 주었습니다. <strong>장풍은 동(東) 그대로</strong>입니다.',
        nagashiBridgeNotice: '<strong>⚠ 유국만관 화료 취급 자동 보정</strong>: 홀로라이브 마작의 유국만관 친 넘김 처리와 천봉 규칙(친 텐파이 연짱) 차이로 인해 브릿지국 자동 보정이 적용되었습니다. <strong>해당 국 이후 점수·공탁봉 상황 판단에 미세한 오차</strong>가 있을 수 있습니다.',
        seatSelectAria: '시점 선택',
        eastPill: '동풍전',
        swMarks: '마크',
        swMarksTip: '손패 위에 AI 추천 바 표시',
        swCompare: '모델 비교',
        swCompareTip: 'Prism · Miai · PxR 추천을 한 화면에 동시 비교 (끄면 현재 모델만 표시)',
        swReveal: '손패 공개',
        swRevealTip: '상대방 손패 공개 (타가 손패 클릭 또는 우클릭 홀드로도 가능)',
        swQuiz: '퀴즈',
        swQuizTip: '정답 숨기고 퀴즈 풀이 (단축키 Q)',
        stageTip: '좌클릭: 다음 스텝 · 휠: 이전/다음 스텝 · 우클릭 홀드: 상대 손패 보기',
        honba: '본장',
        kyotaku: '공탁',
        remaining: '남은',
        roundSelectAria: '국 선택',
        matchRateShort: '일치율',
        btnPrevRound: '« 국',
        tipPrevRound: '이전 국 ([)',
        btnPrevStep: '◀ 이전',
        tipPrevStep: '이전 스텝 (←)',
        btnNextStep: '다음 ▶',
        tipNextStep: '다음 스텝 (→)',
        btnNextRound: '국 »',
        tipNextRound: '다음 국 (])',
        btnPrevBad: '← 악수',
        tipPrevBad: '이전 악수 (Shift+↑)',
        btnNextBad: '악수 →',
        tipNextBad: '다음 악수 (Shift+↓)',
        btnPrevTurn: '⤺ 내 턴',
        tipPrevTurn: '이전 내 턴 (↑)',
        btnNextTurn: '내 턴 ⤻',
        tipNextTurn: '다음 내 턴 (↓)',
        noDecisions: '판단 없음',
        btnBookmark: '★ 북마크',
        tipBookmark: '단축키 M',
        btnLink: '링크',
        btnSummary: '요약',
        btnPaipu: '패보 ID',
        tipPaipu: (ref) => `패보 링크 복사 (${ref})`,
        btnExtReview: '외부 복기',
        shortcutsAria: '단축키',
        helpRows: (pnum) => [
          ['보드 좌클릭 / 휠', '스텝 이동'],
          ['타가 손패 클릭', '전체 타가 손패 공개 토글'],
          ['보드 우클릭 홀드', '상대 손패 보기'],
          ['버림패 더블클릭', '해당 순목 이동'],
          ['← / →', '이전 / 다음 스텝'],
          ['↑ / ↓', '이전 / 다음 내 턴'],
          ['Shift + ↑ / ↓', '이전 / 다음 악수'],
          ['[ / ]', '이전 / 다음 국'],
          [`1 ~ ${pnum}`, '시점 좌석 전환'],
          ['Q / M', '퀴즈 / 북마크'],
        ],
        blunderListTitle: (n) => `악수 목록 (${n})`,
        clickToJump: '클릭 이동',
        roundListTitle: (n) => `국 선택 (${n}국)`,
        expandLbl: '펼치기',
        allSeatTitle: '전 좌석 AI 복기 요약 (행 클릭 시 시점 전환)',
        allSeatMeta: (r, d, m) => `${r}국 · ${d}판단 · ${m}`,
        thPlayer: '플레이어',
        thRating: '레이팅',
        thMatch: '일치율',
        thBadRate: '악수율',
        thMajor: '대악수',
        thAvgLoss: '평균 손실',
        roundLedgerTitle: (name) => `국별 대국 요약 (${name} 시점 · 클릭 시 해당 국 이동)`,
        roundsUnit: (n) => `${n}국`,
        thRound: '국',
        thOutcome: '결과',
        thScoreDelta: '점수 변동',
        thAiVerdict: 'AI 판정',
        toastLinkCopied: '국면 링크가 복사되었습니다.',
        toastSummaryCopied: '요약이 복사되었습니다.',
        toastPaipuCopied: (ref) => `패보 링크가 복사되었습니다. (${ref})`,
        shareHead: (mode, mv) => `[AI 복기 · ${mode} · ${mv}]`,
        shareRow: (name, r, m, b, maj) => `• ${name}: AI ${r} | 일치 ${m} | 악수 ${b} (대악수 ${maj})`,
        shareViewer: (url) => `뷰어: ${url}`,
        otherRecTitle: (m) => `${m} 추천`,
        engineCompare: '엔진 비교',
        agreeBest: '✓ 엔진 일치',
        diffBest: '≠ 의견 다름',
        switchToModel: '전환 ⇄',
        otherLoading: (m) => `${m} 추천 불러오는 중...`,
        otherNoDec: (m) => `이 순목에는 ${m} 판단 기록이 없습니다.`,
        otherActualSummary: (r, p) => `실제타 #${r} (${p})`,
        thAction: '액션',
        ariaProgress: '진행 상태',
        ariaRemove: '삭제',
        ariaBlunderFilter: '악수 등급 필터',
        ariaBlunderSort: '악수 정렬 순서',
        ariaAiModel: 'AI 모델',
        ariaAiModelSwitch: 'AI 모델 전환',
        ariaTimeline: '순목 타임라인',
      },
      ja: {
        tenpai: '聴牌',
        shantenN: (n) => `${n}向聴`,
        seatSelf: '自分',
        seatShimo: '下家',
        seatToimen: '対面',
        seatKami: '上家',
        tsumo: 'ツモ',
        ron: 'ロン',
        dealInParen: ' (放銃)',
        draw: '流局',
        drawReason: (r) => `流局 (${r})`,
        loading: 'AI解析データを読み込み中...',
        pendingTitle: 'AI自動解析 待機中',
        processingTitle: 'AI自動解析 処理中',
        failedTitle: 'AI解析 一時エラー',
        notQueuedTitle: '牌譜登録 待機中',
        pendingDesc: (pid) => `牌譜 <code>${pid}</code> はAI自動解析キューに登録されました。順番が来ると解析が始まり、完了すると自動で検討画面へ切り替わります。`,
        processingDesc: (pid) => `ワーカーが牌譜 <code>${pid}</code> をAI解析中です。完了すると自動で検討画面へ切り替わります。`,
        failedDesc: (pid) => `牌譜 <code>${pid}</code> の解析中にエラーが発生しました。再試行または少し待ってからご確認ください。`,
        notQueuedDesc: (pid) => `牌譜 <code>${pid}</code> の対局記録を確認中です。登録されると自動で解析を開始します。`,
        pendingQueue: (p, c, d) => `全体キュー: 待機 ${p}戦 · 解析中 ${c}戦 · 完了 ${d}戦`,
        waitStepQueued: '待機キュー',
        waitStepProcessing: 'AI解析中',
        waitStepDone: '解析完了',
        waitBadgeQueued: (pos) => (pos === 1 ? '待機1番目 · まもなく開始' : (pos > 1 ? `待機 ${pos}番目 (先待ち ${pos - 1}戦)` : '待機キュー登録済')),
        waitBadgeProcessing: (sec) => (sec > 0 ? `AI解析中 · 経過 ${sec}秒` : 'AI解析中…'),
        waitBadgeFailed: '処理エラー',
        waitBadgeNotQueued: '牌譜待機中',
        waitAutoNote: '完了すると自動で検討画面へ移動します · 3秒ごとに自動更新',
        waitJobQueued: (pos) => (pos ? `待機 ${pos}番目` : '待機中'),
        waitJobRunning: (sec) => (sec > 0 ? `解析中 · ${sec}秒` : '解析中'),
        waitJobDone: '完了',
        waitJobFailed: 'エラー',
        refreshStatus: '今すぐ更新',
        openHoloPaipu: '外部牌譜',
        backPrev: '前の画面に戻る',
        dealInLegendTip: '放銃率ゲージ（0〜50%: 2段表示 · 50%〜: 重ねゲージ 赤/紅 → 紫 → 濃紺）',
        toastNoBlunders: 'この席に記録された悪手はありません。',
        pageTitle: (name, rnd) => `AI解析 · ${name} (${rnd}) - holo-tracker`,
        clickSwitchSeat: 'クリックで視点切替',
        clickToggleOppHands: 'クリックで全他家の手牌を表示/非表示',
        riichi: '立直',
        markMatch: '一致',
        markActual: '実際',
        drawnLbl: 'ツモ',
        drawnTitle: ' (ツモ)',
        minogashi: '見逃し',
        tedashi: '手出し',
        tsumogiri: 'ツモ切り',
        turnFmt: (n) => `${n}巡`,
        noDecsInRound: 'この局では選択した席のAI判断記録がありません。',
        quizTitle: (cat, t) => `クイズモード (${cat} · ${t})`,
        quizDesc: '手牌の牌をクリックするか、下のボタンを押してAI最善手と比較してみましょう。',
        quizRevealBtn: '答えを見る',
        quizRevealKeyHint: ' (Space / Enter)',
        verdictOk: '✓ AI一致',
        verdictDiff: '✕ AI不一致',
        lossNum: (v) => `損失 ${v}`,
        viewingOppStep: (t) => `他家の進行を表示中 (最も近い自番判断: ${t})`,
        quizPickPrefix: 'あなたの選択:',
        quizPickMatch: 'AI最善手と一致',
        quizPickBest: '→ AI最善手:',
        aiBestWho: 'AI推奨',
        probGap: '推奨率差',
        aiCandRank: (r) => `AI候補 <strong>${r}位</strong>`,
        infoNote: 'AIは公開情報（捨て牌・鳴き・立直・ドラ表示牌・残り枚数）と自分の手牌のみで判断します。',
        noSeatBlunders: 'この席の悪手はありません。',
        majorTag: (n) => `大悪手 ${n}`,
        badTag: (n) => `悪手 ${n}`,
        noBadTag: '悪手なし',
        aiStatsBtn: 'AI統計 ↗',
        aiStatsTip: (name) => `${name}のAI統計ページへ移動`,
        allRatingsBtn: '自分の評価',
        allRatingsTitle: '自分のAIレーティング・悪手率',
        allRatingsHint: '現在の視点',
        kyokuLedgerBtn: '局別収支',
        kyokuLedgerTitle: '局別収支',
        kyokuLedgerHint: '行クリック: 局へ移動 · 記号: 最悪手へ移動',
        kyokuColRound: '局',
        kyokuColMark: '記号',
        kyokuFinalRow: '終局',
        kyokuLegend: '?? 大悪手 · ? 悪手 · ?! 不正確',
        centerRoundTip: 'クリック: 全員AI評価・局別収支を一覧表示',
        overviewModalTitle: '自分の評価・局別収支',
        closeModal: '閉じる',
        fabBadShort: '悪手',
        fabExpand: 'クイック',
        fabCollapseTip: '折りたたむ',
        fabDragTip: 'ドラッグして位置を移動',
        fabMoreTip: 'オプション・サイズ・透明度',
        fabSecJump: 'クイック移動',
        fabSecView: '表示・ツール',
        fabSecStyle: 'フローティングバー設定',
        fabPrevRound: '前の局',
        fabNextRound: '次の局',
        fabPrevTurn: '前の巡',
        fabNextTurn: '次の巡',
        fabPrevStep: '前の一打',
        fabNextStep: '次の一打',
        fabOverview: '局別・評価',
        fabSeatNext: (name) => `視点: ${name}`,
        fabSizeLbl: 'サイズ',
        fabOpacityLbl: '透明度',
        fabSlimLbl: 'スリム',
        fabMode4Lbl: '4ボタン',
        fabMode6Lbl: '6ボタン',
        fabResetPos: 'リセット',
        fabDragHint: 'バーのどこでもドラッグして移動',
        mobHeadExpandTip: '上部メニューを展開',
        mobHeadCollapseTip: '上部メニューを折りたたむ',
        splitTip: '上下ドラッグで盤面・手牌サイズを調整 (ダブルクリックで初期化)',
        roomSplitTip: '左右ドラッグで盤面・右パネル幅を調整 (ダブルクリックで初期化)',
        resWinTitle: '和了',
        resDoubleRon: 'ダブロン',
        resTripleRon: 'トリロン',
        resDrawTitle: '流局',
        resTsumo: 'ツモ',
        resRon: 'ロン',
        resTenpai: '聴牌',
        resTenpaiHands: '聴牌手牌',
        resNoTenpai: '全員不聴',
        resBeforeCol: '開始',
        resDeltaCol: '収支',
        resAfterCol: '結果',
        resBackBtn: '戻る',
        resNextRoundBtn: '次の局へ',
        resGameEndBtn: '対局結果',
        resFinishBtn: '閉じる (終局)',
        resHanFmt: (n) => `${n}翻`,
        resYakuman: '役満',
        resDoraLbl: 'ドラ',
        geTitle: '対局結果',
        geRoundsMeta: (n) => `全${n}局`,
        geStartLbl: '開始',
        geEndLbl: '終局',
        geChartTitle: '局別スコア推移',
        geChartHint: 'クリックで該当局へ移動',
        geColRank: '順位',
        geColScore: '最終点',
        geBackLastBtn: '最終局の結果',
        geRestartBtn: '最初から',
        kyokuMarkTip: (sevLbl) => `${sevLbl} · この局で最も悪い打牌へ移動`,
        kyokuDealInAvoid: '放銃 (AIは回避推奨) · 該当巡へ移動',
        kyokuDealInAiAlso: '放銃 (AIも同じ打牌推奨) · 該当巡へ移動',
        seatMeCol: '自家',
        scrollCueLabel: '下に詳細情報あり',
        scrollCueRounds: (n) => `局一覧 (${n})`,
        scrollCueBlunders: (n) => `悪手一覧 (${n})`,
        scrollCueSeats: '全員AI要約',
        scrollCueLedger: '局別記録',
        povBadge: '視点',
        roundBadSuffix: (n) => ` (悪手 ${n})`,
        eastNotice: '<strong>ℹ 東風戦の解析補正</strong>: AIは半荘戦のみ学習しているため、局番号だけを残り局数が同じ南場として伝えています。<strong>場風は東のまま</strong>です。',
        nagashiBridgeNotice: '<strong>⚠ 流し満貫の和了扱い自動補正</strong>: ホロライブ麻雀 -ホロじゃん- の流し満貫(親流れ)と天鳳ルール(親聴牌連荘)の差異により、ブリッジ局による自動補正が適用されました。<strong>該当局以降の点数・供託状況の評価にわずかな誤差</strong>が生じる場合があります。',
        seatSelectAria: '視点選択',
        eastPill: '東風戦',
        swMarks: 'マーク',
        swMarksTip: '手牌の上にAI推奨バーを表示',
        swCompare: 'モデル比較',
        swCompareTip: 'Prism・Miai・PxRの推奨を同時表示 (OFFで選択モデルのみ表示)',
        swReveal: '手牌公開',
        swRevealTip: '他家の手牌を表示 (他家手牌クリック・右クリック長押しでも可)',
        swQuiz: 'クイズ',
        swQuizTip: '正解を隠してクイズ (ショートカット Q)',
        stageTip: '左クリック: 次へ · ホイール: 前後移動 · 右クリック長押し: 他家手牌表示',
        honba: '本場',
        kyotaku: '供託',
        remaining: '残り',
        roundSelectAria: '局選択',
        matchRateShort: '一致率',
        btnPrevRound: '« 局',
        tipPrevRound: '前の局 ([)',
        btnPrevStep: '◀ 前へ',
        tipPrevStep: '前のステップ (←)',
        btnNextStep: '次へ ▶',
        tipNextStep: '次のステップ (→)',
        btnNextRound: '局 »',
        tipNextRound: '次の局 (])',
        btnPrevBad: '← 悪手',
        tipPrevBad: '前の悪手 (Shift+↑)',
        btnNextBad: '悪手 →',
        tipNextBad: '次の悪手 (Shift+↓)',
        btnPrevTurn: '⤺ 自番',
        tipPrevTurn: '前の自番 (↑)',
        btnNextTurn: '自番 ⤻',
        tipNextTurn: '次の自番 (↓)',
        noDecisions: '判断なし',
        btnBookmark: '★ 保存',
        tipBookmark: 'ショートカット M',
        btnLink: 'リンク',
        btnSummary: '要約',
        btnPaipu: '牌譜ID',
        tipPaipu: (ref) => `牌譜IDをコピー (${ref})`,
        btnExtReview: '外部牌譜',
        shortcutsAria: 'ショートカット',
        helpRows: (pnum) => [
          ['盤面左クリック / ホイール', 'ステップ移動'],
          ['他家の手牌クリック', '全他家の手牌公開切替'],
          ['盤面右クリック長押し', '他家手牌を表示'],
          ['捨て牌ダブルクリック', '該当巡目へ移動'],
          ['← / →', '前 / 次のステップ'],
          ['↑ / ↓', '前 / 次の自番'],
          ['Shift + ↑ / ↓', '前 / 次の悪手'],
          ['[ / ]', '前 / 次の局'],
          [`1 ~ ${pnum}`, '視点席切替'],
          ['Q / M', 'クイズ / ブックマーク'],
        ],
        blunderListTitle: (n) => `悪手一覧 (${n})`,
        clickToJump: 'クリックで移動',
        roundListTitle: (n) => `局選択 (${n}局)`,
        expandLbl: '開く',
        allSeatTitle: '全席 AI解析サマリー (行クリックで視点切替)',
        allSeatMeta: (r, d, m) => `${r}局 · ${d}判断 · ${m}`,
        thPlayer: 'プレイヤー',
        thRating: 'レーティング',
        thMatch: '一致率',
        thBadRate: '悪手率',
        thMajor: '大悪手',
        thAvgLoss: '平均損失',
        roundLedgerTitle: (name) => `局別サマリー (${name}視点 · クリックで移動)`,
        roundsUnit: (n) => `${n}局`,
        thRound: '局',
        thOutcome: '結果',
        thScoreDelta: '点数収支',
        thAiVerdict: 'AI判定',
        toastLinkCopied: '局面のリンクをコピーしました。',
        toastSummaryCopied: '要約をコピーしました。',
        toastPaipuCopied: (ref) => `牌譜IDをコピーしました。(${ref})`,
        shareHead: (mode, mv) => `[AI解析 · ${mode} · ${mv}]`,
        shareRow: (name, r, m, b, maj) => `• ${name}: AI ${r} | 一致 ${m} | 悪手 ${b} (大悪手 ${maj})`,
        shareViewer: (url) => `ビューア: ${url}`,
        otherRecTitle: (m) => `${m} 推奨`,
        engineCompare: 'エンジン比較',
        agreeBest: '✓ エンジン一致',
        diffBest: '≠ 意見相違',
        switchToModel: '切替 ⇄',
        otherLoading: (m) => `${m}の推奨を読み込み中...`,
        otherNoDec: (m) => `この巡目には${m}の判断記録がありません。`,
        otherActualSummary: (r, p) => `実際 #${r} (${p})`,
        thAction: 'アクション',
        ariaProgress: '進捗状況',
        ariaRemove: '削除',
        ariaBlunderFilter: '悪手フィルター',
        ariaBlunderSort: '悪手並び順',
        ariaAiModel: 'AIモデル',
        ariaAiModelSwitch: 'AIモデル切替',
        ariaTimeline: '巡目タイムライン',
      },
      en: {
        tenpai: 'Tenpai',
        shantenN: (n) => `${n}-Shanten`,
        seatSelf: 'Self',
        seatShimo: 'Right',
        seatToimen: 'Across',
        seatKami: 'Left',
        tsumo: 'Tsumo',
        ron: 'Ron',
        dealInParen: ' (Deal-in)',
        draw: 'Draw',
        drawReason: (r) => `Draw (${r})`,
        loading: 'Loading AI review data...',
        pendingTitle: 'AI Review Queued',
        processingTitle: 'AI Review Analyzing',
        failedTitle: 'AI Review Error',
        notQueuedTitle: 'Waiting for Replay',
        pendingDesc: (pid) => `Paipu <code>${pid}</code> is queued for AI review. Analysis will begin shortly and this page will open automatically once complete.`,
        processingDesc: (pid) => `The worker is currently analyzing paipu <code>${pid}</code>. This page will transition to the review viewer automatically once complete.`,
        failedDesc: (pid) => `An error occurred while reviewing paipu <code>${pid}</code>. Please check again shortly.`,
        notQueuedDesc: (pid) => `Waiting for paipu <code>${pid}</code> to sync. AI review will start automatically once registered.`,
        pendingQueue: (p, c, d) => `Queue: ${p} pending · ${c} running · ${d} done`,
        waitStepQueued: 'Queued',
        waitStepProcessing: 'Analyzing',
        waitStepDone: 'Ready',
        waitBadgeQueued: (pos) => (pos === 1 ? 'Queue #1 · Starting soon' : (pos > 1 ? `Queue #${pos} (${pos - 1} ahead)` : 'Queued')),
        waitBadgeProcessing: (sec) => (sec > 0 ? `Analyzing · ${sec}s elapsed` : 'Analyzing…'),
        waitBadgeFailed: 'Error',
        waitBadgeNotQueued: 'Waiting',
        waitAutoNote: 'Automatically opens when ready · checking every 3s',
        waitJobQueued: (pos) => (pos ? `#${pos} queued` : 'Queued'),
        waitJobRunning: (sec) => (sec > 0 ? `Analyzing · ${sec}s` : 'Analyzing'),
        waitJobDone: 'Done',
        waitJobFailed: 'Error',
        refreshStatus: 'Check Now',
        openHoloPaipu: 'External',
        backPrev: 'Back',
        dealInLegendTip: 'Deal-in gauge (0–50%: 2 bars · 50%+: boss-HP color overlay Red/Crimson → Purple → Obsidian)',
        toastNoBlunders: 'No blunders recorded for this seat.',
        pageTitle: (name, rnd) => `AI Review · ${name} (${rnd}) - holo-tracker`,
        clickSwitchSeat: 'Click to switch POV',
        clickToggleOppHands: 'Click to toggle all opponent hands',
        riichi: 'Riichi',
        markMatch: 'Match',
        markActual: 'Act',
        drawnLbl: 'Draw',
        drawnTitle: ' (Drawn)',
        minogashi: 'Minogashi',
        tedashi: 'Tedashi',
        tsumogiri: 'Tsumogiri',
        turnFmt: (n) => `T${n}`,
        noDecsInRound: 'No AI decisions recorded for this seat in this round.',
        quizTitle: (cat, t) => `Quiz Mode (${cat} · ${t})`,
        quizDesc: 'Click a tile in your hand or press the button below to reveal the AI best move.',
        quizRevealBtn: 'Reveal Answer',
        quizRevealKeyHint: ' (Space / Enter)',
        verdictOk: '✓ AI Match',
        verdictDiff: '✕ Differs from AI',
        lossNum: (v) => `Loss ${v}`,
        viewingOppStep: (t) => `Viewing opponent step (nearest own decision: ${t})`,
        quizPickPrefix: 'Your pick:',
        quizPickMatch: 'Matches AI best',
        quizPickBest: '→ AI best:',
        aiBestWho: 'AI Best',
        probGap: 'Prob gap',
        aiCandRank: (r) => `AI rank <strong>#${r}</strong>`,
        infoNote: 'AI evaluates using only public table info (discards, melds, riichi, dora, wall) and your own hand.',
        noSeatBlunders: 'No blunders for this seat.',
        majorTag: (n) => `Blunder ${n}`,
        badTag: (n) => `Bad ${n}`,
        noBadTag: 'Clean',
        aiStatsBtn: 'AI Stats ↗',
        aiStatsTip: (name) => `View ${name}'s AI stats`,
        allRatingsBtn: 'My Rating',
        allRatingsTitle: 'My AI Rating & Blunder Rate',
        allRatingsHint: 'Current POV',
        kyokuLedgerBtn: 'Round Ledger',
        kyokuLedgerTitle: 'Round Score Ledger',
        kyokuLedgerHint: 'Click row: jump to round · Mark: worst move',
        kyokuColRound: 'Round',
        kyokuColMark: 'Mark',
        kyokuFinalRow: 'Final',
        kyokuLegend: '?? Blunder · ? Bad · ?! Inacc',
        centerRoundTip: 'Click: All AI ratings & round score ledger',
        overviewModalTitle: 'AI Ratings & Round Ledger',
        closeModal: 'Close',
        fabBadShort: 'Bad',
        fabExpand: 'Nav',
        fabCollapseTip: 'Minimize',
        fabDragTip: 'Drag to move',
        fabMoreTip: 'Options · Size · Opacity',
        fabSecJump: 'Quick Jump',
        fabSecView: 'View & Tools',
        fabSecStyle: 'Floating Bar Settings',
        fabPrevRound: 'Prev Rd',
        fabNextRound: 'Next Rd',
        fabPrevTurn: 'Prev Turn',
        fabNextTurn: 'Next Turn',
        fabPrevStep: 'Prev Step',
        fabNextStep: 'Next Step',
        fabOverview: 'Overview',
        fabSeatNext: (name) => `POV: ${name}`,
        fabSizeLbl: 'Size',
        fabOpacityLbl: 'Opacity',
        fabSlimLbl: 'Slim',
        fabMode4Lbl: '4-Btn',
        fabMode6Lbl: '6-Btn',
        fabResetPos: 'Reset',
        fabDragHint: 'Drag anywhere on the bar to move',
        mobHeadExpandTip: 'Expand header options',
        mobHeadCollapseTip: 'Collapse header options',
        splitTip: 'Drag up/down to resize board & hand (double-click to reset)',
        roomSplitTip: 'Drag left/right to resize board & side panel (double-click to reset)',
        resWinTitle: 'Win',
        resDoubleRon: 'Double Ron',
        resTripleRon: 'Triple Ron',
        resDrawTitle: 'Draw',
        resTsumo: 'Tsumo',
        resRon: 'Ron',
        resTenpai: 'Tenpai',
        resTenpaiHands: 'Tenpai Hands',
        resNoTenpai: 'All Noten',
        resBeforeCol: 'Before',
        resDeltaCol: 'Delta',
        resAfterCol: 'After',
        resBackBtn: 'Back',
        resNextRoundBtn: 'Next Round',
        resGameEndBtn: 'Match Summary',
        resFinishBtn: 'Close (End)',
        resHanFmt: (n) => `${n} Han`,
        resYakuman: 'Yakuman',
        resDoraLbl: 'Dora',
        geTitle: 'Match Summary',
        geRoundsMeta: (n) => `${n} rounds`,
        geStartLbl: 'Start',
        geEndLbl: 'End',
        geChartTitle: 'Score Progression',
        geChartHint: 'Click point to jump to round',
        geColRank: 'Rank',
        geColScore: 'Final',
        geBackLastBtn: 'Last Round',
        geRestartBtn: 'Restart',
        kyokuMarkTip: (sevLbl) => `${sevLbl} · Jump to worst move in round`,
        kyokuDealInAvoid: 'Deal-in (AI recommended safe) · Jump to move',
        kyokuDealInAiAlso: 'Deal-in (AI also chose same tile) · Jump to move',
        seatMeCol: 'Self',
        scrollCueLabel: 'More details below',
        scrollCueRounds: (n) => `Rounds (${n})`,
        scrollCueBlunders: (n) => `Blunders (${n})`,
        scrollCueSeats: 'All Seats',
        scrollCueLedger: 'Round Log',
        povBadge: 'POV',
        roundBadSuffix: (n) => ` (${n} bad)`,
        eastNotice: '<strong>ℹ East-Only Round Adjustment</strong>: Since the AI is trained on South games, only the round number is shifted to match remaining rounds. <strong>The prevalent wind remains East.</strong>',
        nagashiBridgeNotice: '<strong>⚠ Nagashi Mangan Rule Bridge Applied</strong>: Due to HoloMahjong treating Nagashi Mangan as a dealer-rotating win (vs. Tenhou dealer tenpai renchan), an automatic bridge round was applied. <strong>Score/riichi-stick evaluations in subsequent rounds may have minor variance.</strong>',
        seatSelectAria: 'Select POV seat',
        eastPill: 'East-Only',
        swMarks: 'Marks',
        swMarksTip: 'Show AI preference bars above hand tiles',
        swCompare: 'Compare',
        swCompareTip: 'Show Prism, Miai & PxR side-by-side (turn off for single-model view)',
        swReveal: 'Reveal',
        swRevealTip: 'Show opponent hands (click opponent hand or hold right-click)',
        swQuiz: 'Quiz',
        swQuizTip: 'Hide answer for quiz mode (Shortcut Q)',
        stageTip: 'Left-click: next · Wheel: step · Hold right-click: reveal hands',
        honba: 'Honba',
        kyotaku: 'Sticks',
        remaining: 'Left',
        roundSelectAria: 'Select round',
        matchRateShort: 'Match',
        btnPrevRound: '« Rnd',
        tipPrevRound: 'Prev round ([)',
        btnPrevStep: '◀ Prev',
        tipPrevStep: 'Prev step (←)',
        btnNextStep: 'Next ▶',
        tipNextStep: 'Next step (→)',
        btnNextRound: 'Rnd »',
        tipNextRound: 'Next round (])',
        btnPrevBad: '← Bad',
        tipPrevBad: 'Prev blunder (Shift+↑)',
        btnNextBad: 'Bad →',
        tipNextBad: 'Next blunder (Shift+↓)',
        btnPrevTurn: '⤺ Turn',
        tipPrevTurn: 'Prev own turn (↑)',
        btnNextTurn: 'Turn ⤻',
        tipNextTurn: 'Next own turn (↓)',
        noDecisions: 'No decisions',
        btnBookmark: '★ Save',
        tipBookmark: 'Shortcut M',
        btnLink: 'Link',
        btnSummary: 'Summary',
        btnPaipu: 'Paipu ID',
        tipPaipu: (ref) => `Copy Paipu ID (${ref})`,
        btnExtReview: 'External',
        shortcutsAria: 'Shortcuts',
        helpRows: (pnum) => [
          ['Board click / wheel', 'Step forward/back'],
          ['Click opponent hand', 'Toggle all opponent hands'],
          ['Hold right-click', 'Reveal opponent hands'],
          ['Double-click discard', 'Jump to that turn'],
          ['← / →', 'Prev / Next step'],
          ['↑ / ↓', 'Prev / Next own turn'],
          ['Shift + ↑ / ↓', 'Prev / Next blunder'],
          ['[ / ]', 'Prev / Next round'],
          [`1 ~ ${pnum}`, 'Switch POV seat'],
          ['Q / M', 'Quiz / Bookmark'],
        ],
        blunderListTitle: (n) => `Blunders (${n})`,
        clickToJump: 'Click to jump',
        roundListTitle: (n) => `Rounds (${n})`,
        expandLbl: 'Expand',
        allSeatTitle: 'All-Seat AI Review Summary (Click row to switch POV)',
        allSeatMeta: (r, d, m) => `${r} rnds · ${d} decs · ${m}`,
        thPlayer: 'Player',
        thRating: 'Rating',
        thMatch: 'Match%',
        thBadRate: 'Bad%',
        thMajor: 'Blunders',
        thAvgLoss: 'Avg Loss',
        roundLedgerTitle: (name) => `Round Summary (${name} POV · Click to jump)`,
        roundsUnit: (n) => `${n} rnds`,
        thRound: 'Round',
        thOutcome: 'Outcome',
        thScoreDelta: 'Score Δ',
        thAiVerdict: 'AI Verdict',
        toastLinkCopied: 'Moment link copied.',
        toastSummaryCopied: 'Summary copied.',
        toastPaipuCopied: (ref) => `Paipu ID copied. (${ref})`,
        shareHead: (mode, mv) => `[AI Review · ${mode} · ${mv}]`,
        shareRow: (name, r, m, b, maj) => `• ${name}: AI ${r} | Match ${m} | Bad ${b} (Blunder ${maj})`,
        shareViewer: (url) => `Viewer: ${url}`,
        otherRecTitle: (m) => `${m} Picks`,
        engineCompare: 'Engine Compare',
        agreeBest: '✓ Engines Agree',
        diffBest: '≠ Engines Differ',
        switchToModel: 'Switch ⇄',
        otherLoading: (m) => `Loading ${m} picks...`,
        otherNoDec: (m) => `No ${m} decision at this step.`,
        otherActualSummary: (r, p) => `Actual #${r} (${p})`,
        thAction: 'Action',
        ariaProgress: 'Progress',
        ariaRemove: 'Remove',
        ariaBlunderFilter: 'Blunder Severity Filter',
        ariaBlunderSort: 'Blunder Sort Order',
        ariaAiModel: 'AI Model',
        ariaAiModelSwitch: 'AI Model Switch',
        ariaTimeline: 'Turn timeline',
      },
      'zh-tw': {
        tenpai: '聽牌',
        shantenN: (n) => `${['', '一', '二', '三', '四', '五', '六'][n] || n}向聽`,
        seatSelf: '自家',
        seatShimo: '下家',
        seatToimen: '對家',
        seatKami: '上家',
        tsumo: '自摸',
        ron: '榮和',
        dealInParen: ' (放銃)',
        draw: '流局',
        drawReason: (r) => `流局 (${r})`,
        loading: '正在載入 AI 檢討資料...',
        pendingTitle: 'AI 自動解析排隊中',
        processingTitle: 'AI 自動解析中',
        failedTitle: 'AI 解析暫時發生錯誤',
        notQueuedTitle: '等待牌譜同步',
        pendingDesc: (pid) => `牌譜 <code>${pid}</code> 已加入 AI 自動解析佇列。輪到後將開始解析，完成時會自動切換至檢討畫面。`,
        processingDesc: (pid) => `系統正在對牌譜 <code>${pid}</code> 進行 AI 解析，完成後將自動切換至檢討畫面。`,
        failedDesc: (pid) => `解析牌譜 <code>${pid}</code> 時發生錯誤。系統將重新嘗試，請稍後再查看。`,
        notQueuedDesc: (pid) => `正在確認牌譜 <code>${pid}</code> 的對局紀錄。登錄完成後將自動開始 AI 解析。`,
        pendingQueue: (p, c, d) => `目前佇列：排隊中 ${p} 場 · 解析中 ${c} 場 · 已完成 ${d} 場`,
        waitStepQueued: '排隊中',
        waitStepProcessing: 'AI 解析中',
        waitStepDone: '解析完成',
        waitBadgeQueued: (pos) => (pos === 1 ? '順位第 1 · 即將開始' : (pos > 1 ? `順位第 ${pos} (前方尚有 ${pos - 1} 場)` : '已加入排隊佇列')),
        waitBadgeProcessing: (sec) => (sec > 0 ? `AI 解析中 · 已歷時 ${sec} 秒` : 'AI 解析中…'),
        waitBadgeFailed: '處理錯誤',
        waitBadgeNotQueued: '等待牌譜',
        waitAutoNote: '解析完成後將自動進入檢討畫面 · 每 3 秒自動更新狀態',
        waitJobQueued: (pos) => (pos ? `排隊第 ${pos}` : '排隊中'),
        waitJobRunning: (sec) => (sec > 0 ? `解析中 · ${sec} 秒` : '解析中'),
        waitJobDone: '完成',
        waitJobFailed: '錯誤',
        refreshStatus: '立即更新',
        openHoloPaipu: '外部牌譜',
        backPrev: '返回上一頁',
        dealInLegendTip: '放銃率計量條（0~50%：雙條顯示 · 50%~：多層血條覆蓋 紅/緋紅 → 紫 → 深藍黑）',
        toastNoBlunders: '此座位沒有紀錄到惡手。',
        pageTitle: (name, rnd) => `AI 檢討 · ${name} (${rnd}) - holo-tracker`,
        clickSwitchSeat: '點擊切換視角',
        clickToggleOppHands: '點擊切換公開/隱藏全他家手牌',
        riichi: '立直',
        markMatch: '一致',
        markActual: '實戰',
        drawnLbl: '摸牌',
        drawnTitle: ' (摸牌)',
        minogashi: '漏和',
        tedashi: '手切',
        tsumogiri: '摸切',
        turnFmt: (n) => `第 ${n} 巡`,
        noDecsInRound: '本局所選座位沒有 AI 判斷紀錄。',
        quizTitle: (cat, t) => `測驗模式 (${cat} · ${t})`,
        quizDesc: '點擊下方手牌或按下按鈕，與 AI 最佳打法進行比較。',
        quizRevealBtn: '查看答案',
        quizRevealKeyHint: ' (Space / Enter)',
        verdictOk: '✓ 與 AI 一致',
        verdictDiff: '✕ 與 AI 不一致',
        lossNum: (v) => `損失 ${v}`,
        viewingOppStep: (t) => `正在檢視他家進度（最接近的自家判斷：${t}）`,
        quizPickPrefix: '你的選擇：',
        quizPickMatch: '與 AI 最佳打法一致',
        quizPickBest: '→ AI 最佳打法：',
        aiBestWho: 'AI 推薦',
        probGap: '推薦度差',
        aiCandRank: (r) => `AI 候選第 <strong>${r}</strong> 順位`,
        infoNote: 'AI 僅依據場上公開資訊（捨牌、副露、立直、寶牌指示牌、剩餘張數）與自家手牌進行判斷。',
        noSeatBlunders: '此座位沒有惡手紀錄。',
        majorTag: (n) => `大惡手 ${n}`,
        badTag: (n) => `惡手 ${n}`,
        noBadTag: '無惡手',
        aiStatsBtn: 'AI 統計 ↗',
        aiStatsTip: (name) => `前往 ${name} 的 AI 統計頁面`,
        allRatingsBtn: '我的評分',
        allRatingsTitle: '我的 AI 評分 · 惡手率',
        allRatingsHint: '目前視角',
        kyokuLedgerBtn: '各局收支',
        kyokuLedgerTitle: '各局收支',
        kyokuLedgerHint: '點擊列：跳至該局 · 點擊標記：跳至最差一手',
        kyokuColRound: '局',
        kyokuColMark: '標記',
        kyokuFinalRow: '終局',
        kyokuLegend: '?? 大惡手 · ? 惡手 · ?! 疑問手',
        centerRoundTip: '點擊：總覽全員 AI 等級與各局收支',
        overviewModalTitle: '我的評分 · 各局收支',
        closeModal: '關閉',
        fabBadShort: '惡手',
        fabExpand: '快捷',
        fabCollapseTip: '收合',
        fabDragTip: '拖曳移動位置',
        fabMoreTip: '更多選項 · 大小 · 透明度',
        fabSecJump: '快速跳轉',
        fabSecView: '顯示 · 工具',
        fabSecStyle: '懸浮列設定',
        fabPrevRound: '上一局',
        fabNextRound: '下一局',
        fabPrevTurn: '上一巡',
        fabNextTurn: '下一巡',
        fabPrevStep: '上一步',
        fabNextStep: '下一步',
        fabOverview: '局況·等級',
        fabSeatNext: (name) => `視角：${name}`,
        fabSizeLbl: '大小',
        fabOpacityLbl: '透明度',
        fabSlimLbl: '精簡',
        fabMode4Lbl: '4鍵',
        fabMode6Lbl: '6鍵',
        fabResetPos: '重設',
        fabDragHint: '按住浮動列任意位置拖曳移動',
        mobHeadExpandTip: '展開頂部選單',
        mobHeadCollapseTip: '收合頂部選單',
        splitTip: '上下拖曳調整牌桌與手牌大小（雙擊恢復預設）',
        roomSplitTip: '左右拖曳調整牌桌與右側面板寬度（雙擊恢復預設）',
        resWinTitle: '和牌',
        resDoubleRon: '雙響',
        resTripleRon: '三響',
        resDrawTitle: '流局',
        resTsumo: '自摸',
        resRon: '榮和',
        resTenpai: '聽牌',
        resTenpaiHands: '聽牌手牌',
        resNoTenpai: '全員未聽',
        resBeforeCol: '局前',
        resDeltaCol: '變動',
        resAfterCol: '局後',
        resBackBtn: '返回',
        resNextRoundBtn: '下一局',
        resGameEndBtn: '對局結果',
        resFinishBtn: '關閉 (終局)',
        resHanFmt: (n) => `${n}番`,
        resYakuman: '役滿',
        resDoraLbl: '寶牌',
        geTitle: '對局結果',
        geRoundsMeta: (n) => `共 ${n} 局`,
        geStartLbl: '開局',
        geEndLbl: '終局',
        geChartTitle: '各局點數走勢',
        geChartHint: '點擊可跳至該局',
        geColRank: '順位',
        geColScore: '最終點數',
        geBackLastBtn: '最後一局結果',
        geRestartBtn: '從頭開始',
        kyokuMarkTip: (sevLbl) => `${sevLbl} · 跳至本局最差一手`,
        kyokuDealInAvoid: '放銃（AI 建議避銃）· 跳至該巡',
        kyokuDealInAiAlso: '放銃（AI 亦推薦同牌）· 跳至該巡',
        seatMeCol: '自家',
        scrollCueLabel: '下方尚有詳細資訊',
        scrollCueRounds: (n) => `各局列表 (${n})`,
        scrollCueBlunders: (n) => `惡手列表 (${n})`,
        scrollCueSeats: '全員 AI 摘要',
        scrollCueLedger: '各局紀錄',
        povBadge: '視角',
        roundBadSuffix: (n) => ` (惡手 ${n})`,
        eastNotice: '<strong>ℹ 東風戰解析校正</strong>：AI 僅學習半莊戰，因此局數將對應至剩餘局數相同的南場進行推算。<strong>場風仍維持東風</strong>。',
        nagashiBridgeNotice: '<strong>⚠ 流局滿貫和牌處理自動校正</strong>：因 HoloMahjong 的流局滿貫輪莊規則與天鳳規則（莊家聽牌連莊）不同，已自動套用過渡局校正。<strong>該局之後的點數與供託棒評估可能略有誤差</strong>。',
        seatSelectAria: '選擇視角座位',
        eastPill: '東風戰',
        swMarks: '標記',
        swMarksTip: '在手牌上方顯示 AI 推薦條',
        swCompare: '模型比較',
        swCompareTip: '同時比較 Prism・Miai・PxR 的推薦打法（關閉則僅顯示目前模型）',
        swReveal: '公開手牌',
        swRevealTip: '顯示他家手牌（點擊他家手牌或按住右鍵亦可）',
        swQuiz: '測驗',
        swQuizTip: '隱藏答案進行測驗（快捷鍵 Q）',
        stageTip: '左鍵：下一步 · 滾輪：上/下一步 · 按住右鍵：查看他家手牌',
        honba: '本場',
        kyotaku: '供託',
        remaining: '餘牌',
        roundSelectAria: '選擇局數',
        matchRateShort: '一致率',
        btnPrevRound: '« 上局',
        tipPrevRound: '上一局 ([)',
        btnPrevStep: '◀ 上步',
        tipPrevStep: '上一步 (←)',
        btnNextStep: '下步 ▶',
        tipNextStep: '下一步 (→)',
        btnNextRound: '下局 »',
        tipNextRound: '下一局 (])',
        btnPrevBad: '← 惡手',
        tipPrevBad: '上一個惡手 (Shift+↑)',
        btnNextBad: '惡手 →',
        tipNextBad: '下一個惡手 (Shift+↓)',
        btnPrevTurn: '⤺ 上巡',
        tipPrevTurn: '上一自家巡 (↑)',
        btnNextTurn: '下巡 ⤻',
        tipNextTurn: '下一自家巡 (↓)',
        noDecisions: '無判斷',
        btnBookmark: '★ 書籤',
        tipBookmark: '快捷鍵 M',
        btnLink: '連結',
        btnSummary: '摘要',
        btnPaipu: '牌譜ID',
        tipPaipu: (ref) => `複製牌譜 ID (${ref})`,
        btnExtReview: '外部牌譜',
        shortcutsAria: '快捷鍵',
        helpRows: (pnum) => [
          ['牌桌左鍵 / 滾輪', '前後移動步驟'],
          ['點擊他家手牌', '切換公開全他家手牌'],
          ['牌桌按住右鍵', '查看他家手牌'],
          ['雙擊捨牌', '跳至該巡'],
          ['← / →', '上一步 / 下一步'],
          ['↑ / ↓', '上一 / 下一自家巡'],
          ['Shift + ↑ / ↓', '上一個 / 下一個惡手'],
          ['[ / ]', '上一局 / 下一局'],
          [`1 ~ ${pnum}`, '切換視角座位'],
          ['Q / M', '測驗 / 書籤'],
        ],
        blunderListTitle: (n) => `惡手列表 (${n})`,
        clickToJump: '點擊跳轉',
        roundListTitle: (n) => `局數選擇 (共 ${n} 局)`,
        expandLbl: '展開',
        allSeatTitle: '全座位 AI 檢討摘要（點擊列可切換視角）',
        allSeatMeta: (r, d, m) => `${r} 局 · ${d} 次判斷 · ${m}`,
        thPlayer: '玩家',
        thRating: '評分',
        thMatch: '一致率',
        thBadRate: '惡手率',
        thMajor: '大惡手',
        thAvgLoss: '平均損失',
        roundLedgerTitle: (name) => `各局對局摘要（${name} 視角 · 點擊跳轉至該局）`,
        roundsUnit: (n) => `${n} 局`,
        thRound: '局',
        thOutcome: '結果',
        thScoreDelta: '點數變動',
        thAiVerdict: 'AI 判定',
        toastLinkCopied: '已複製局面連結。',
        toastSummaryCopied: '已複製摘要。',
        toastPaipuCopied: (ref) => `已複製牌譜 ID。(${ref})`,
        shareHead: (mode, mv) => `[AI 檢討 · ${mode} · ${mv}]`,
        shareRow: (name, r, m, b, maj) => `• ${name}: AI ${r} | 一致 ${m} | 惡手 ${b} (大惡手 ${maj})`,
        shareViewer: (url) => `檢討連結：${url}`,
        otherRecTitle: (m) => `${m} 推薦`,
        engineCompare: '引擎比較',
        agreeBest: '✓ 引擎一致',
        diffBest: '≠ 意見不同',
        switchToModel: '切換 ⇄',
        otherLoading: (m) => `正在載入 ${m} 推薦...`,
        otherNoDec: (m) => `本巡沒有 ${m} 的判斷紀錄。`,
        otherActualSummary: (r, p) => `實戰 #${r} (${p})`,
        thAction: '動作',
        ariaProgress: '進度狀態',
        ariaRemove: '移除',
        ariaBlunderFilter: '惡手等級篩選',
        ariaBlunderSort: '惡手排序方式',
        ariaAiModel: 'AI 模型',
        ariaAiModelSwitch: '切換 AI 模型',
        ariaTimeline: '巡目時間軸',
      },
    };
    const V = (lang) => VT[normLang(lang)] || VT.ko;

    function fmtRoundTitle(roundNo, honba, lang) {
      const nl = normLang(lang);
      const ws = WINDS[nl] || WINDS.ko;
      const w = ws[Math.floor(Number(roundNo || 0) / 4) % 4];
      const k = (Number(roundNo || 0) % 4) + 1;
      if (nl === 'ja' || nl === 'zh-tw') return `${w}${k}局${honba > 0 ? ` ${honba}本場` : ''}`;
      if (nl === 'en') return `${w}${k}${honba > 0 ? ` (${honba}B)` : ''}`;
      return `${w}${k}국${honba > 0 ? ` ${honba}본장` : ''}`;
    }

    const YAKU_TRANS = {
      '立直': { ko: '리치', en: 'Riichi', 'zh-tw': '立直' },
      '一発': { ko: '일발', en: 'Ippatsu', 'zh-tw': '一發' },
      '門前清自摸和': { ko: '멘젠쯔모', en: 'Menzen Tsumo', 'zh-tw': '門前清自摸和' },
      '断幺九': { ko: '탕야오', en: 'Tanyao', 'zh-tw': '斷么九' },
      '断么九': { ko: '탕야오', en: 'Tanyao', 'zh-tw': '斷么九' },
      '平和': { ko: '핑후', en: 'Pinfu', 'zh-tw': '平和' },
      '一盃口': { ko: '이페코', en: 'Iipeikou', 'zh-tw': '一杯口' },
      '役牌 白': { ko: '백', en: 'White Dragon', 'zh-tw': '役牌 白' },
      '役牌 發': { ko: '발', en: 'Green Dragon', 'zh-tw': '役牌 發' },
      '役牌 発': { ko: '발', en: 'Green Dragon', 'zh-tw': '役牌 發' },
      '役牌 中': { ko: '중', en: 'Red Dragon', 'zh-tw': '役牌 中' },
      '役牌:白': { ko: '백', en: 'White Dragon', 'zh-tw': '役牌 白' },
      '役牌:發': { ko: '발', en: 'Green Dragon', 'zh-tw': '役牌 發' },
      '役牌:発': { ko: '발', en: 'Green Dragon', 'zh-tw': '役牌 發' },
      '役牌:中': { ko: '중', en: 'Red Dragon', 'zh-tw': '役牌 中' },
      '場風 東': { ko: '장풍 동', en: 'Prevalent East', 'zh-tw': '場風 東' },
      '場風 南': { ko: '장풍 남', en: 'Prevalent South', 'zh-tw': '場風 南' },
      '場風 西': { ko: '장풍 서', en: 'Prevalent West', 'zh-tw': '場風 西' },
      '場風 北': { ko: '장풍 북', en: 'Prevalent North', 'zh-tw': '場風 北' },
      '自風 東': { ko: '자풍 동', en: 'Seat East', 'zh-tw': '自風 東' },
      '自風 南': { ko: '자풍 남', en: 'Seat South', 'zh-tw': '自風 南' },
      '自風 西': { ko: '자풍 서', en: 'Seat West', 'zh-tw': '自風 西' },
      '自風 北': { ko: '자풍 북', en: 'Seat North', 'zh-tw': '自風 北' },
      '嶺上開花': { ko: '영상개화', en: 'Rinshan Kaihou', 'zh-tw': '嶺上開花' },
      '槍槓': { ko: '창깡', en: 'Chankan', 'zh-tw': '搶槓' },
      '搶槓': { ko: '창깡', en: 'Chankan', 'zh-tw': '搶槓' },
      '海底摸月': { ko: '해저로월', en: 'Haitei Raoyue', 'zh-tw': '海底撈月' },
      '海底撈月': { ko: '해저로월', en: 'Haitei Raoyue', 'zh-tw': '海底撈月' },
      '河底撈魚': { ko: '하저로어', en: 'Houtei Raoyui', 'zh-tw': '河底撈魚' },
      'ダブル立直': { ko: '더블 리치', en: 'Double Riichi', 'zh-tw': '雙立直' },
      '両立直': { ko: '더블 리치', en: 'Double Riichi', 'zh-tw': '雙立直' },
      '七対子': { ko: '치또이츠', en: 'Chiitoitsu', 'zh-tw': '七對子' },
      '混全帯幺九': { ko: '찬타', en: 'Chanta', 'zh-tw': '混全帶么九' },
      '混全帯么九': { ko: '찬타', en: 'Chanta', 'zh-tw': '混全帶么九' },
      '一気通貫': { ko: '일기통관', en: 'Ittsu', 'zh-tw': '一氣通貫' },
      '三色同順': { ko: '삼색동순', en: 'Sanshoku Doujun', 'zh-tw': '三色同順' },
      '三色同刻': { ko: '삼색동각', en: 'Sanshoku Doukou', 'zh-tw': '三色同刻' },
      '三槓子': { ko: '산깡쯔', en: 'Sankantsu', 'zh-tw': '三槓子' },
      '対々和': { ko: '또이또이', en: 'Toitoi', 'zh-tw': '對對和' },
      '三暗刻': { ko: '산안커', en: 'Sanankou', 'zh-tw': '三暗刻' },
      '小三元': { ko: '소삼원', en: 'Shousangen', 'zh-tw': '小三元' },
      '混老頭': { ko: '혼노두', en: 'Honroutou', 'zh-tw': '混老頭' },
      '二盃口': { ko: '량페코', en: 'Ryanpeikou', 'zh-tw': '二杯口' },
      '純全帯幺九': { ko: '준찬타', en: 'Junchan', 'zh-tw': '純全帶么九' },
      '純全帯么九': { ko: '준찬타', en: 'Junchan', 'zh-tw': '純全帶么九' },
      '混一色': { ko: '혼일색', en: 'Honitsu', 'zh-tw': '混一色' },
      '清一色': { ko: '청일색', en: 'Chinitsu', 'zh-tw': '清一色' },
      '流し満貫': { ko: '유국만관', en: 'Nagashi Mangan', 'zh-tw': '流局滿貫' },
      'ドラ': { ko: '도라', en: 'Dora', 'zh-tw': '寶牌' },
      '赤ドラ': { ko: '적도라', en: 'Red Dora', 'zh-tw': '赤寶牌' },
      '裏ドラ': { ko: '우라도라', en: 'Ura Dora', 'zh-tw': '裡寶牌' },
      '抜きドラ': { ko: '북빼기 도라', en: 'Kita Dora', 'zh-tw': '拔北寶牌' },
      '天和': { ko: '천화', en: 'Tenhou', 'zh-tw': '天和' },
      '地和': { ko: '지화', en: 'Chiihou', 'zh-tw': '地和' },
      '国士無双': { ko: '국사무쌍', en: 'Kokushi Musou', 'zh-tw': '國士無雙' },
      '国士無双１３面待ち': { ko: '국사무쌍 13면대기', en: 'Kokushi 13-Wait', 'zh-tw': '國士無雙十三面聽' },
      '国士無双十三面待ち': { ko: '국사무쌍 13면대기', en: 'Kokushi 13-Wait', 'zh-tw': '國士無雙十三面聽' },
      '四暗刻': { ko: '스안커', en: 'Suuankou', 'zh-tw': '四暗刻' },
      '四暗刻単騎': { ko: '스안커 단기', en: 'Suuankou Tanki', 'zh-tw': '四暗刻單騎' },
      '大三元': { ko: '대삼원', en: 'Daisangen', 'zh-tw': '大三元' },
      '字一色': { ko: '자일색', en: 'Tsuuiisou', 'zh-tw': '字一色' },
      '小四喜': { ko: '소사희', en: 'Shousuushii', 'zh-tw': '小四喜' },
      '大四喜': { ko: '대사희', en: 'Daisuushii', 'zh-tw': '大四喜' },
      '緑一色': { ko: '녹일색', en: 'Ryuuiisou', 'zh-tw': '綠一色' },
      '清老頭': { ko: '청노두', en: 'Chinroutou', 'zh-tw': '清老頭' },
      '四槓子': { ko: '스깡쯔', en: 'Suukantsu', 'zh-tw': '四槓子' },
      '九蓮宝燈': { ko: '구련보등', en: 'Chuuren Poutou', 'zh-tw': '九蓮寶燈' },
      '純正九蓮宝燈': { ko: '순정 구련보등', en: 'Pure Chuuren', 'zh-tw': '純正九蓮寶燈' },
    };

    function parseYakuEntry(rawStr, lang = 'ko') {
      const nl = normLang(lang);
      const s = String(rawStr || '').trim();
      const vtx = V(nl);
      const m = s.match(/^(.+?)\(([^)]+)\)$/);
      const rawName = (m ? m[1] : s).trim();
      const rawVal = (m ? m[2] : '').trim();
      const i18nFmt = window.HoloPortal && window.HoloPortal.i18n && window.HoloPortal.i18n.fmtYakuName;
      const mapped = YAKU_TRANS[rawName];
      let name = rawName;
      if (nl !== 'ja') {
        const viaI18n = typeof i18nFmt === 'function' ? i18nFmt(rawName, nl) : rawName;
        if (viaI18n && viaI18n !== rawName) {
          name = viaI18n;
        } else if (mapped && mapped[nl]) {
          name = mapped[nl];
        } else {
          name = viaI18n || rawName;
        }
      }
      let val = '';
      let isYakuman = false;
      if (rawVal.includes('役満')) {
        val = vtx.resYakuman;
        isYakuman = true;
      } else {
        const hm = rawVal.match(/(\d+)/);
        if (hm) val = vtx.resHanFmt(Number(hm[1]));
        else val = rawVal;
      }
      return { name, val, isYakuman };
    }

    function translateScoreDesc(rawStr, lang = 'ko') {
      const nl = normLang(lang);
      const s = String(rawStr || '').trim();
      if (!s || nl === 'ja') return s;
      const tierMap = {
        '満貫': nl === 'en' ? 'Mangan' : (nl === 'zh-tw' ? '滿貫' : '만관'),
        '跳満': nl === 'en' ? 'Haneman' : (nl === 'zh-tw' ? '跳滿' : '하네만'),
        '倍満': nl === 'en' ? 'Baiman' : (nl === 'zh-tw' ? '倍滿' : '배만'),
        '三倍満': nl === 'en' ? 'Sanbaiman' : (nl === 'zh-tw' ? '三倍滿' : '삼배만'),
        '数え役満': nl === 'en' ? 'Kazoe Yakuman' : (nl === 'zh-tw' ? '累計役滿' : '헤아림 역만'),
        'トリプル役満': nl === 'en' ? 'Triple Yakuman' : (nl === 'zh-tw' ? '三倍役滿' : '트리플 역만'),
        '三倍役満': nl === 'en' ? 'Triple Yakuman' : (nl === 'zh-tw' ? '三倍役滿' : '3배 역만'),
        '3倍役満': nl === 'en' ? 'Triple Yakuman' : (nl === 'zh-tw' ? '三倍役滿' : '3배 역만'),
        'ダブル役満': nl === 'en' ? 'Double Yakuman' : (nl === 'zh-tw' ? '雙倍役滿' : '더블 역만'),
        '二倍役満': nl === 'en' ? 'Double Yakuman' : (nl === 'zh-tw' ? '雙倍役滿' : '2배 역만'),
        '2倍役満': nl === 'en' ? 'Double Yakuman' : (nl === 'zh-tw' ? '雙倍役滿' : '2배 역만'),
        '役満': nl === 'en' ? 'Yakuman' : (nl === 'zh-tw' ? '役滿' : '역만'),
      };
      const allSuffix = nl === 'en' ? ' all' : (nl === 'zh-tw' ? ' ALL' : ' 올');
      const fuHan = s.match(/^(\d+)符(\d+)飜(.*)$/);
      if (fuHan) {
        const fu = fuHan[1];
        const han = fuHan[2];
        const ptPart = fuHan[3].replace(/点/g, '').replace(/∀/g, allSuffix);
        return nl === 'en'
          ? `${han} Han ${fu} Fu · ${ptPart}`
          : (nl === 'zh-tw' ? `${han}番 ${fu}符 · ${ptPart}` : `${han}판 ${fu}부 · ${ptPart}`);
      }
      for (const [jaK, locV] of Object.entries(tierMap)) {
        if (s.startsWith(jaK)) {
          const rest = s.slice(jaK.length).replace(/点/g, '').replace(/∀/g, allSuffix).trim();
          return rest ? `${locV} · ${rest}` : locV;
        }
      }
      return s.replace(/点/g, '');
    }

    function translateDrawLabel(rawStr, lang = 'ko') {
      const nl = normLang(lang);
      const s = String(rawStr || '').trim();
      const map = {
        '流局': { ko: '유국', ja: '流局', en: 'Exhaustive Draw', 'zh-tw': '流局' },
        '全員聴牌': { ko: '전원 텐파이', ja: '全員聴牌', en: 'All Tenpai', 'zh-tw': '全員聽牌' },
        '全員不聴': { ko: '전원 노텐', ja: '全員不聴', en: 'All Noten', 'zh-tw': '全員未聽' },
        '流し満貫': { ko: '유국만관', ja: '流し満貫', en: 'Nagashi Mangan', 'zh-tw': '流局滿貫' },
        '九種九牌': { ko: '구종구패 유국', ja: '九種九牌', en: 'Nine Terminals Draw', 'zh-tw': '九種九牌' },
        '四風連打': { ko: '사풍연타 유국', ja: '四風連打', en: 'Four Winds Draw', 'zh-tw': '四風連打' },
        '四家立直': { ko: '사가리치 유국', ja: '四家立直', en: 'Four Riichi Draw', 'zh-tw': '四家立直' },
        '四槓散了': { ko: '사깡유국', ja: '四槓散了', en: 'Four Kans Draw', 'zh-tw': '四槓散了' },
        '三家和了': { ko: '삼가화료 유국', ja: '三家和了', en: 'Triple Ron Draw', 'zh-tw': '三家和了' },
      };
      if (map[s]) return map[s][nl] || map[s].ko;
      return s || V(nl).resDrawTitle;
    }

    function fmtScoreMiai(val) {
      const n = Number(val || 0);
      const sign = n < 0 ? '-' : '';
      const abs = Math.abs(n);
      const hi = Math.floor(abs / 100);
      const lo = String(abs % 100).padStart(2, '0');
      return `${sign}${hi}<small>${lo}</small>`;
    }

    function fmtScoreDiffMiai(diff) {
      const n = Number(diff || 0);
      if (n === 0) return '±0';
      const sign = n > 0 ? '+' : '-';
      const abs = Math.abs(n);
      const hi = Math.floor(abs / 100);
      const lo = String(abs % 100).padStart(2, '0');
      return `${sign}${hi}<small>${lo}</small>`;
    }

    const TILE_ORDER = (() => {
      const m = {};
      for (let i = 1; i <= 9; i++) {
        m[`${i}m`] = i;
        m[`${i}p`] = 10 + i;
        m[`${i}s`] = 20 + i;
      }
      m['5mr'] = 5.5;
      m['5pr'] = 15.5;
      m['5sr'] = 25.5;
      m.E = 31; m.S = 32; m.W = 33; m.N = 34; m.P = 35; m.F = 36; m.C = 37;
      return m;
    })();
    const sortTiles = (arr) => [...arr].sort((a, b) => (TILE_ORDER[a] || 99) - (TILE_ORDER[b] || 99));

    function baseTile(code) {
      const s = String(code || '').trim();
      if (s === '5mr') return '5m';
      if (s === '5pr') return '5p';
      if (s === '5sr') return '5s';
      return s;
    }

    function fmtShantenLabel(sh, lang = 'ko') {
      if (sh == null || Number.isNaN(Number(sh))) return '';
      const vtx = V(lang);
      const n = Number(sh);
      if (n <= 0) return vtx.tenpai;
      return vtx.shantenN(n);
    }

    function relSeatLabel(seatIdx, povSeat, pnum, lang = 'ko') {
      const vtx = V(lang);
      // HoloMahjong 3P leaves physical seat 3 (North) empty, so relative table seating
      // from initial East(0)/South(1)/West(2) always uses modulo 4:
      // 0=self(bottom), 1=shimo(right), 2=toimen(across), 3=kami(left).
      const rel = (Number(seatIdx) - Number(povSeat) + 4) % 4;
      if (rel === 0) return vtx.seatSelf;
      if (rel === 1) return vtx.seatShimo;
      if (rel === 2) return vtx.seatToimen;
      return vtx.seatKami;
    }

    function summarizeRoundOutcome(rnd, povSeat, pnum, lang = 'ko') {
      const vtx = V(lang);
      const evs = (rnd && rnd.events) || [];
      const horas = evs.filter((e) => e && e.type === 'hora');
      const ryu = evs.find((e) => e && e.type === 'ryukyoku');
      let povDelta = 0;
      let isDealIn = false;
      let isSelfWin = false;
      let labelParts = [];

      if (horas.length) {
        horas.forEach((h) => {
          const actor = Number(h.actor ?? -1);
          const target = Number(h.target ?? -1);
          const deltas = Array.isArray(h.deltas) ? h.deltas : [];
          if (deltas[povSeat] != null) povDelta += Number(deltas[povSeat] || 0);
          const winPts = deltas[actor] != null ? Math.abs(Number(deltas[actor] || 0)) : 0;
          const isTsumo = actor === target;
          const who = relSeatLabel(actor, povSeat, pnum, lang);
          if (actor === povSeat) isSelfWin = true;
          if (!isTsumo && target === povSeat && actor !== povSeat) isDealIn = true;
          const suffix = (!isTsumo && target === povSeat && actor !== povSeat) ? vtx.dealInParen : '';
          labelParts.push(`${who} ${isTsumo ? vtx.tsumo : vtx.ron}${winPts ? ` ${winPts.toLocaleString()}` : ''}${suffix}`);
        });
      } else if (ryu) {
        const deltas = Array.isArray(ryu.deltas) ? ryu.deltas : [];
        if (deltas[povSeat] != null) povDelta += Number(deltas[povSeat] || 0);
        const reason = String(ryu.reason || '').trim();
        labelParts.push(reason && reason !== 'fanpai' && reason !== 'ryukyoku' ? vtx.drawReason(reason) : vtx.draw);
      } else if (Array.isArray(rnd && rnd.outcome) && rnd.outcome.length) {
        const kind = String(rnd.outcome[0] || '');
        const deltas = Array.isArray(rnd.outcome[1]) ? rnd.outcome[1] : [];
        if (deltas[povSeat] != null) povDelta = Number(deltas[povSeat] || 0);
        if (kind.includes('和了')) {
          const info = Array.isArray(rnd.outcome[2]) ? rnd.outcome[2] : [];
          const actor = Number(info[0] ?? -1);
          const target = Number(info[1] ?? -1);
          const isTsumo = actor === target;
          if (actor === povSeat) isSelfWin = true;
          if (!isTsumo && target === povSeat && actor !== povSeat) isDealIn = true;
          const who = actor >= 0 ? relSeatLabel(actor, povSeat, pnum, lang) : '';
          const suffix = (!isTsumo && target === povSeat && actor !== povSeat) ? vtx.dealInParen : '';
          labelParts.push(`${who ? `${who} ` : ''}${isTsumo ? vtx.tsumo : vtx.ron}${suffix}`);
        } else {
          labelParts.push(kind === '流局' || kind === '全員聴牌' || kind === '全員不聴' ? vtx.draw : (kind || vtx.draw));
        }
      } else {
        labelParts.push('-');
      }

      return {
        text: labelParts.join(' / '),
        povDelta,
        isDealIn,
        isSelfWin,
      };
    }

    function fmtActionDisplay(actionStr) {
      const s = String(actionStr || '')
        .replace(/5mr/g, '0m')
        .replace(/5pr/g, '0p')
        .replace(/5sr/g, '0s');
      const HONOR_SHORT = { E: '1z', S: '2z', W: '3z', N: '4z', P: '5z', F: '6z', C: '7z' };
      const mapHonorRun = (run) => {
        if (/^[ESWNPFC]+$/.test(run)) {
          return run.split('').map((ch) => HONOR_SHORT[ch] || ch).join('');
        }
        return run;
      };
      if (s.includes(':')) {
        const [prefix, rest] = s.split(':', 2);
        return `${prefix}:${mapHonorRun(rest)}`;
      }
      if (HONOR_SHORT[s]) {
        const fmtFn = window.HoloPortal.tiles && window.HoloPortal.tiles.formatTileLabel;
        return typeof fmtFn === 'function' ? fmtFn(s) : HONOR_SHORT[s];
      }
      return s;
    }

    function actionTileCode(actionStr) {
      const s = String(actionStr || '').trim();
      if (!s || s === 'skip' || s === 'pass' || s === 'none') return '';
      if (s.includes(':')) return s.split(':')[1] || '';
      return s;
    }

    function actionTileList(actionStr, fallbackTile = '') {
      const raw = actionTileCode(actionStr);
      if (raw) {
        const clean = raw.replace(/5mr/g, '0m').replace(/5pr/g, '0p').replace(/5sr/g, '0s');
        const tokens = clean.match(/(?:[0-9][mps]|[ESWNPFC])/g);
        if (tokens && tokens.length) return tokens;
      }
      if (fallbackTile) {
        const cleanFb = String(fallbackTile).replace(/5mr/g, '0m').replace(/5pr/g, '0p').replace(/5sr/g, '0s');
        const fbTokens = cleanFb.match(/(?:[0-9][mps]|[ESWNPFC])/g);
        if (fbTokens && fbTokens.length) return fbTokens;
      }
      return [];
    }

    function renderVsTiles(actionStr, fallbackTile = '', triggerPai = '', sidePos = 'left') {
      if (typeof renderActionMeldBlock === 'function') {
        const meldHtml = renderActionMeldBlock(actionStr, { size: 'sm', triggerPai: triggerPai || fallbackTile, sidePos });
        if (meldHtml) return `<span class="rv-vs-tiles is-meld">${meldHtml}</span>`;
      }
      const tiles = actionTileList(actionStr, fallbackTile);
      if (!tiles.length) return '';
      if (tiles.length === 1) return renderTile(tiles[0], { size: 'vs' });
      return `<span class="rv-vs-tiles">${tiles.map((t) => renderTile(t, { size: 'sm' })).join('')}</span>`;
    }

    function isDiscardLikeAction(actionStr) {
      const s = String(actionStr || '').trim();
      if (!s) return false;
      const low = s.toLowerCase();
      if (low.startsWith('riichi:')) return true;
      if (low.includes(':')) return false;
      return !['skip', 'pass', 'none', 'ron', 'tsumo', 'hora', 'kita', 'nukidora', 'kyushu'].includes(low);
    }

    function actionVerbLabel(actionStr, lang) {
      const nl = normLang(lang);
      const s = String(actionStr || '').trim();
      const low = s.toLowerCase();
      if (!s || low === 'skip' || low === 'pass' || low === 'none') {
        return nl === 'ja' ? 'スルー' : (nl === 'en' ? 'Pass' : (nl === 'zh-tw' ? '跳過' : '패스'));
      }
      if (low.startsWith('riichi:')) return nl === 'ja' ? 'リーチ' : (nl === 'en' ? 'Riichi' : (nl === 'zh-tw' ? '立直' : '리치'));
      if (low.startsWith('chi:')) return nl === 'ja' ? 'チー' : (nl === 'en' ? 'Chi' : (nl === 'zh-tw' ? '吃' : '치'));
      if (low.startsWith('pon:')) return nl === 'ja' ? 'ポン' : (nl === 'en' ? 'Pon' : (nl === 'zh-tw' ? '碰' : '퐁'));
      if (low.startsWith('kan:') || low.startsWith('ankan:') || low.startsWith('kakan:') || low.startsWith('daiminkan:')) {
        return nl === 'ja' ? 'カン' : (nl === 'en' ? 'Kan' : (nl === 'zh-tw' ? '槓' : '깡'));
      }
      if (low.startsWith('kita:') || low === 'kita' || low.startsWith('nukidora:') || low === 'nukidora') {
        return nl === 'ja' ? '北抜き' : (nl === 'en' ? 'Kita' : (nl === 'zh-tw' ? '拔北' : '북빼기'));
      }
      if (low === 'kyushu') return nl === 'ja' ? '九種九牌' : (nl === 'en' ? 'Nine Terminals' : (nl === 'zh-tw' ? '九種九牌' : '구종구패'));
      if (low === 'hora' || low === 'tsumo' || low === 'ron') return nl === 'ja' ? '和了' : (nl === 'en' ? 'Win' : (nl === 'zh-tw' ? '和牌' : '화료'));
      return nl === 'ja' ? '打牌' : (nl === 'en' ? 'Discard' : (nl === 'zh-tw' ? '切牌' : '타패'));
    }

    function fmtProbPct(prob) {
      if (prob == null || Number.isNaN(Number(prob))) return '';
      const pct = Number(prob) * 100;
      if (pct >= 99.5) return '100%';
      if (pct >= 1) return `${Math.round(pct)}%`;
      if (pct > 0) return '<1%';
      return '0%';
    }

    function isStepEvent(ev) {
      if (!ev) return false;
      const t = ev.type;
      return t === 'dahai' || t === 'chi' || t === 'pon' || t === 'daiminkan' || t === 'ankan' || t === 'kakan' || t === 'nukidora' || t === 'kita' || t === 'hora' || t === 'ryukyoku';
    }

    function resolveMeldSidePos(type, actor, target, playerCount) {
      if (type === 'chi') return 'left';
      if (target == null || Number.isNaN(Number(target))) return 'left';
      const pnum = Number(playerCount) === 3 ? 3 : 4;
      const rel = ((Number(target) - Number(actor)) % pnum + pnum) % pnum;
      if (rel === 1) return 'right';
      if (pnum === 4 && rel === 2) return 'mid';
      return 'left';
    }

    function resolveActionMeldSidePos(actionStr, actorSeat, triggerActor, playerCount, existingMelds) {
      const s = String(actionStr || '').trim().toLowerCase();
      if (s.startsWith('chi:')) return 'left';
      if (s.startsWith('kakan:')) {
        const tile = actionTileList(actionStr)[0] || '';
        const bTile = tile ? baseTile(tile) : '';
        const hit = Array.isArray(existingMelds)
          ? existingMelds.find((m) => m && (m.type === 'pon' || m.type === 'kakan') && baseTile(m.called || (m.consumed && m.consumed[0])) === bTile)
          : null;
        if (hit && (hit.sidePos === 'left' || hit.sidePos === 'mid' || hit.sidePos === 'right')) {
          return hit.sidePos;
        }
        return 'left';
      }
      if (s.startsWith('pon:') || s.startsWith('daiminkan:') || s.startsWith('kan:')) {
        return resolveMeldSidePos('pon', actorSeat, triggerActor, playerCount);
      }
      return 'left';
    }

    function reconstructBoardAtEvent(roundObj, stopEventIdx, playerCount) {
      const events = roundObj.events || [];
      const hands = Array.from({ length: playerCount }, () => []);
      const rivers = Array.from({ length: playerCount }, () => []);
      const melds = Array.from({ length: playerCount }, () => []);
      const kita = Array.from({ length: playerCount }, () => 0);
      const riichi = new Set();
      const scores = [...(roundObj.scores || Array(playerCount).fill(playerCount === 3 ? 35000 : 25000))];
      const dora = [...(roundObj.dora_markers || []).slice(0, 1)];
      let remaining = playerCount === 3 ? 55 : 70;
      let kyotaku = Number(roundObj.kyotaku || 0);
      let lastActor = Number(roundObj.oya || 0);
      let lastDiscardSeat = -1;
      let pendingRiichiActor = -1;
      const drawn = Array(playerCount).fill(null);

      const limit = Math.min(events.length, Math.max(0, Number(stopEventIdx)));
      for (let i = 0; i < limit; i++) {
        const ev = events[i];
        if (!ev) continue;
        const t = ev.type;
        if (t === 'start_kyoku') {
          const tehais = ev.tehais || [];
          for (let s = 0; s < playerCount; s++) hands[s] = sortTiles(tehais[s] || []);
          if (Array.isArray(ev.scores)) {
            for (let s = 0; s < playerCount; s++) scores[s] = Number(ev.scores[s] || 0);
          }
          if (ev.dora_marker) dora.splice(0, dora.length, ev.dora_marker);
          kyotaku = Number(ev.kyotaku ?? kyotaku);
        } else if (t === 'dora') {
          if (ev.dora_marker) dora.push(ev.dora_marker);
        } else if (t === 'tsumo') {
          const a = Number(ev.actor || 0);
          if (a >= 0 && a < playerCount) {
            hands[a].push(ev.pai);
            drawn[a] = ev.pai;
            lastActor = a;
            remaining = Math.max(0, remaining - 1);
          }
        } else if (t === 'reach') {
          pendingRiichiActor = Number(ev.actor ?? -1);
        } else if (t === 'reach_accepted') {
          const a = Number(ev.actor ?? -1);
          if (a >= 0 && a < playerCount) {
            riichi.add(a);
            scores[a] -= 1000;
            kyotaku += 1;
          }
        } else if (t === 'dahai') {
          const a = Number(ev.actor || 0);
          if (a >= 0 && a < playerCount) {
            const idx = hands[a].indexOf(ev.pai);
            if (idx >= 0) hands[a].splice(idx, 1);
            hands[a] = sortTiles(hands[a]);
            rivers[a].push({
              pai: ev.pai,
              tsumogiri: Boolean(ev.tsumogiri),
              riichi: pendingRiichiActor === a,
              called: false,
              eventIdx: i + 1,
            });
            if (pendingRiichiActor === a) pendingRiichiActor = -1;
            drawn[a] = null;
            lastActor = a;
            lastDiscardSeat = a;
          }
        } else if (t === 'nukidora' || t === 'kita') {
          const a = Number(ev.actor || 0);
          if (a >= 0 && a < playerCount) {
            const idx = hands[a].indexOf(ev.pai || 'N');
            if (idx >= 0) hands[a].splice(idx, 1);
            kita[a] += 1;
            drawn[a] = null;
            lastActor = a;
          }
        } else if (t === 'chi' || t === 'pon' || t === 'daiminkan') {
          const a = Number(ev.actor || 0);
          if (a >= 0 && a < playerCount) {
            const cons = Array.isArray(ev.consumed) ? [...ev.consumed] : [];
            cons.forEach((c) => {
              const idx = hands[a].indexOf(c);
              if (idx >= 0) hands[a].splice(idx, 1);
            });
            const tgt = ev.target != null ? Number(ev.target) : lastDiscardSeat;
            if (tgt >= 0 && tgt < playerCount && rivers[tgt].length) {
              rivers[tgt][rivers[tgt].length - 1].called = true;
            }
            const consSlots = cons
              .map((tile, ci) => ({ tile, slotIdx: ci + 1 }))
              .sort((x, y) => (TILE_ORDER[x.tile] || 99) - (TILE_ORDER[y.tile] || 99));
            melds[a].push({
              type: t,
              actor: a,
              target: tgt,
              called: ev.pai || '',
              consumed: consSlots.map((x) => x.tile),
              consumedSlots: consSlots,
              sidePos: resolveMeldSidePos(t, a, tgt, playerCount),
              added: null,
            });
            drawn[a] = null;
            lastActor = a;
            lastDiscardSeat = -1;
          }
        } else if (t === 'ankan') {
          const a = Number(ev.actor || 0);
          if (a >= 0 && a < playerCount) {
            const cons = Array.isArray(ev.consumed) ? [...ev.consumed] : [];
            cons.forEach((c) => {
              const idx = hands[a].indexOf(c);
              if (idx >= 0) hands[a].splice(idx, 1);
            });
            const consSlots = cons
              .map((tile, ci) => ({ tile, slotIdx: ci }))
              .sort((x, y) => (TILE_ORDER[x.tile] || 99) - (TILE_ORDER[y.tile] || 99));
            melds[a].push({
              type: 'ankan',
              actor: a,
              target: a,
              called: '',
              consumed: consSlots.map((x) => x.tile),
              consumedSlots: consSlots,
              sidePos: 'none',
              added: null,
            });
            drawn[a] = null;
            lastActor = a;
            lastDiscardSeat = -1;
          }
        } else if (t === 'kakan') {
          const a = Number(ev.actor || 0);
          if (a >= 0 && a < playerCount) {
            const added = ev.pai || '';
            if (added) {
              const idx = hands[a].indexOf(added);
              if (idx >= 0) hands[a].splice(idx, 1);
            }
            const bAdded = baseTile(added);
            const existingPon = melds[a].find(
              (m) => m.type === 'pon' && baseTile(m.called || (m.consumed && m.consumed[0])) === bAdded
            );
            if (existingPon) {
              existingPon.type = 'kakan';
              existingPon.added = added;
            } else {
              const cons = Array.isArray(ev.consumed) ? [...ev.consumed] : [];
              const consSlots = cons.slice(1)
                .map((tile, ci) => ({ tile, slotIdx: ci + 1 }))
                .sort((x, y) => (TILE_ORDER[x.tile] || 99) - (TILE_ORDER[y.tile] || 99));
              melds[a].push({
                type: 'kakan',
                actor: a,
                target: (a + playerCount - 1) % playerCount,
                called: cons[0] || added,
                consumed: consSlots.map((x) => x.tile),
                consumedSlots: consSlots,
                sidePos: 'left',
                added,
              });
            }
            drawn[a] = null;
            lastActor = a;
            lastDiscardSeat = -1;
          }
        }
      }
      return {
        hands,
        rivers,
        melds,
        kita,
        riichi,
        scores,
        dora,
        remaining,
        kyotaku,
        honba: Number(roundObj.honba || 0),
        lastActor,
        lastDiscardSeat,
        drawn,
      };
    }

    let keyHandler = null;
    let resizeObs = null;
    let resizeRafId = null;
    let globalMouseUpHandler = null;
    let globalPopClickHandler = null;
    let globalFabOutsideCaptureHandler = null;
    let globalTlMoveHandler = null;
    let globalTlUpHandler = null;
    let globalFabMoveHandler = null;
    let globalFabUpHandler = null;
    let globalFabResizeHandler = null;
    let globalSplitMoveHandler = null;
    let globalSplitUpHandler = null;
    let globalRoomSplitMoveHandler = null;
    let globalRoomSplitUpHandler = null;
    let pendingPollTimer = null;
    let pendingElapsedTimer = null;
    let pendingVisibilityHandler = null;
    let extraPollTimer = null;
    let activeLoadSeq = 0;

    function stopPendingPoll() {
      if (pendingPollTimer) {
        clearTimeout(pendingPollTimer);
        pendingPollTimer = null;
      }
      if (pendingElapsedTimer) {
        clearInterval(pendingElapsedTimer);
        pendingElapsedTimer = null;
      }
      if (pendingVisibilityHandler) {
        document.removeEventListener('visibilitychange', pendingVisibilityHandler);
        pendingVisibilityHandler = null;
      }
      if (extraPollTimer) {
        clearTimeout(extraPollTimer);
        extraPollTimer = null;
      }
    }

    function detachHandlers() {
      activeLoadSeq += 1;
      stopPendingPoll();
      if (typeof document !== 'undefined' && document.body) {
        document.body.classList.remove('pr-has-rv-room', 'pr-rv-minimal');
      }
      if (keyHandler) {
        window.removeEventListener('keydown', keyHandler);
        keyHandler = null;
      }
      if (resizeObs) {
        resizeObs.disconnect();
        resizeObs = null;
      }
      if (resizeRafId) {
        cancelAnimationFrame(resizeRafId);
        resizeRafId = null;
      }
      if (globalMouseUpHandler) {
        window.removeEventListener('mouseup', globalMouseUpHandler);
        globalMouseUpHandler = null;
      }
      if (globalPopClickHandler) {
        document.removeEventListener('click', globalPopClickHandler);
        globalPopClickHandler = null;
      }
      if (globalFabOutsideCaptureHandler) {
        document.removeEventListener('click', globalFabOutsideCaptureHandler, true);
        globalFabOutsideCaptureHandler = null;
      }
      if (globalTlMoveHandler) {
        window.removeEventListener('pointermove', globalTlMoveHandler);
        globalTlMoveHandler = null;
      }
      if (globalTlUpHandler) {
        window.removeEventListener('pointerup', globalTlUpHandler);
        window.removeEventListener('pointercancel', globalTlUpHandler);
        globalTlUpHandler = null;
      }
      if (globalFabMoveHandler) {
        window.removeEventListener('pointermove', globalFabMoveHandler);
        globalFabMoveHandler = null;
      }
      if (globalFabUpHandler) {
        window.removeEventListener('pointerup', globalFabUpHandler);
        window.removeEventListener('pointercancel', globalFabUpHandler);
        globalFabUpHandler = null;
      }
      if (globalFabResizeHandler) {
        window.removeEventListener('resize', globalFabResizeHandler);
        globalFabResizeHandler = null;
      }
      if (globalSplitMoveHandler) {
        window.removeEventListener('pointermove', globalSplitMoveHandler);
        globalSplitMoveHandler = null;
      }
      if (globalSplitUpHandler) {
        window.removeEventListener('pointerup', globalSplitUpHandler);
        window.removeEventListener('pointercancel', globalSplitUpHandler);
        globalSplitUpHandler = null;
      }
      if (globalRoomSplitMoveHandler) {
        window.removeEventListener('pointermove', globalRoomSplitMoveHandler);
        globalRoomSplitMoveHandler = null;
      }
      if (globalRoomSplitUpHandler) {
        window.removeEventListener('pointerup', globalRoomSplitUpHandler);
        window.removeEventListener('pointercancel', globalRoomSplitUpHandler);
        globalRoomSplitUpHandler = null;
      }
      if (rv3dRenderer) {
        try { rv3dRenderer.destroy(); } catch (_) {}
        rv3dRenderer = null;
        rv3dCanvasEl = null;
      }
      if (rv3dDiffTimer) {
        clearTimeout(rv3dDiffTimer);
        rv3dDiffTimer = null;
      }
    }

    let rv3dRenderer = null;
    let rv3dCanvasEl = null;
    let rv3dLastSnap = null;
    let rv3dDiffHovered = false;
    let rv3dDiffPinned = false;
    let rv3dDiffTimer = null;

    const DESKTOP_SELF_H_KEY = 'holo_rv_self_bar_h_v1';
    function loadDesktopSelfBarH() {
      try {
        const raw = localStorage.getItem(DESKTOP_SELF_H_KEY);
        if (raw == null || raw === '') return null;
        const n = Number(raw);
        return Number.isFinite(n) ? Math.round(Math.min(220, Math.max(72, n))) : null;
      } catch (_) {
        return null;
      }
    }
    function saveDesktopSelfBarH(h) {
      try {
        if (h == null) localStorage.removeItem(DESKTOP_SELF_H_KEY);
        else localStorage.setItem(DESKTOP_SELF_H_KEY, String(Math.round(h)));
      } catch (_) {}
    }

    const DESKTOP_SIDE_W_KEY = 'holo_rv_side_col_w_v1';
    function loadDesktopSideColW() {
      try {
        const raw = localStorage.getItem(DESKTOP_SIDE_W_KEY);
        if (raw == null || raw === '') return null;
        const n = Number(raw);
        return Number.isFinite(n) ? Math.round(Math.min(680, Math.max(300, n))) : null;
      } catch (_) {
        return null;
      }
    }
    function saveDesktopSideColW(w) {
      try {
        if (w == null) localStorage.removeItem(DESKTOP_SIDE_W_KEY);
        else localStorage.setItem(DESKTOP_SIDE_W_KEY, String(Math.round(w)));
      } catch (_) {}
    }

    const MOB_FAB_STORAGE_KEY = 'holo_rv_mob_fab_v1';
    function loadMobFabPrefs() {
      const def = { collapsed: false, slim: false, simple: false, x: null, y: null, scale: 1, opacity: 0.92 };
      try {
        const raw = localStorage.getItem(MOB_FAB_STORAGE_KEY);
        if (!raw) return def;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return def;
        const scale = Number(parsed.scale);
        const opacity = Number(parsed.opacity);
        const x = parsed.x != null && Number.isFinite(Number(parsed.x)) ? Number(parsed.x) : null;
        const y = parsed.y != null && Number.isFinite(Number(parsed.y)) ? Number(parsed.y) : null;
        return {
          collapsed: Boolean(parsed.collapsed),
          slim: Boolean(parsed.slim),
          simple: Boolean(parsed.simple),
          x,
          y,
          scale: Number.isFinite(scale) ? Math.min(1.25, Math.max(0.75, scale)) : 1,
          opacity: Number.isFinite(opacity) ? Math.min(1, Math.max(0.3, opacity)) : 0.92,
        };
      } catch (_) {
        return def;
      }
    }
    function saveMobFabPrefs(prefs) {
      try {
        localStorage.setItem(MOB_FAB_STORAGE_KEY, JSON.stringify({
          collapsed: Boolean(prefs.collapsed),
          slim: Boolean(prefs.slim),
          simple: Boolean(prefs.simple),
          x: prefs.x != null ? Math.round(prefs.x) : null,
          y: prefs.y != null ? Math.round(prefs.y) : null,
          scale: Number(Number(prefs.scale || 1).toFixed(2)),
          opacity: Number(Number(prefs.opacity != null ? prefs.opacity : 0.92).toFixed(2)),
        }));
      } catch (_) {}
    }

    const REVIEW_CLIENT_CACHE_MAX = 24;
    const REVIEW_CLIENT_CACHE_TTL_MS = 10 * 60 * 1000;
    const reviewClientCache = new Map(); // apiUrl -> { ts, data }
    const reviewInflight = new Map(); // apiUrl -> Promise<data>
    let reviewPrefetchCount = 0;
    let reviewPrefetchPausedUntil = 0;
    let lastViewBeaconKey = '';
    let lastViewBeaconTs = 0;

    function reportReviewView(info) {
      // sendBeacon does not pass through the local fetch adapter.
      if (ctx.localOnly === true) return;
      try {
        const pid = String((info && info.paipuId) || '').trim();
        if (!pid) return;
        const mv = String((info && info.modelVersion) || '').trim();
        const via = String((info && info.via) || 'direct').trim();
        const rev = Boolean(info && info.reviewed);
        const isQuiz = Boolean(info && info.quiz);
        const dedupKey = `${pid}|${mv}|${rev ? 1 : 0}|${isQuiz ? 1 : 0}|${via}`;
        const now = Date.now();
        if (dedupKey === lastViewBeaconKey && now - lastViewBeaconTs < 1500) return;
        lastViewBeaconKey = dedupKey;
        lastViewBeaconTs = now;
        const attr = (window.HoloPortal && typeof window.HoloPortal.getInflowAttribution === 'function')
          ? window.HoloPortal.getInflowAttribution()
          : {};
        const payload = JSON.stringify({
          paipu_id: pid,
          mode: String((info && info.mode) || ''),
          model_version: mv,
          seat: info && info.seat != null ? Number(info.seat) : null,
          round_idx: info && info.roundIdx != null ? Number(info.roundIdx) : null,
          step_idx: info && info.stepIdx != null ? Number(info.stepIdx) : null,
          lang: String((info && info.lang) || normLang(getCurrentLang()) || ''),
          reviewed: rev,
          quiz: isQuiz,
          via,
          source: String(attr.source || 'direct'),
          referrer: String(attr.referrer || ''),
          ref_path: String(attr.ref_path || ''),
          entry_path: String(attr.entry_path || ''),
          utm_source: String(attr.utm_source || ''),
          utm_medium: String(attr.utm_medium || ''),
          utm_campaign: String(attr.utm_campaign || ''),
          webdriver: Boolean(navigator && navigator.webdriver),
        });
        const endpoint = '/api/portal/reviews/view';
        if (navigator && typeof navigator.sendBeacon === 'function') {
          const ok = navigator.sendBeacon(endpoint, new Blob([payload], { type: 'application/json' }));
          if (ok) return;
        }
        fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
          keepalive: true,
        }).catch(() => {});
      } catch (_) {}
    }

    function buildReviewApiUrl(paipuId, requestedModel = '', { roundIdx = null } = {}) {
      const m = String(requestedModel || '').trim();
      const q = new URLSearchParams();
      if (m) q.set('model', m);
      if (roundIdx != null && Number.isFinite(Number(roundIdx)) && Number(roundIdx) >= 0) {
        q.set('round_idx', String(Math.floor(Number(roundIdx))));
      }
      const qsStr = q.toString();
      return qsStr
        ? `/api/portal/reviews/${encodeURIComponent(paipuId)}?${qsStr}`
        : `/api/portal/reviews/${encodeURIComponent(paipuId)}`;
    }

    function getCachedReviewData(apiUrl) {
      const hit = reviewClientCache.get(apiUrl);
      if (!hit) return null;
      if (Date.now() - hit.ts > REVIEW_CLIENT_CACHE_TTL_MS) {
        reviewClientCache.delete(apiUrl);
        return null;
      }
      return hit.data;
    }

    function putCachedReviewData(apiUrl, data) {
      if (!apiUrl || !data || !data.reviewed) return;
      reviewClientCache.delete(apiUrl);
      reviewClientCache.set(apiUrl, { ts: Date.now(), data });
      while (reviewClientCache.size > REVIEW_CLIENT_CACHE_MAX) {
        reviewClientCache.delete(reviewClientCache.keys().next().value);
      }
    }

    function invalidateClientCacheForPaipu(paipuId) {
      const prefix = `/api/portal/reviews/${encodeURIComponent(String(paipuId || '').trim())}`;
      for (const k of Array.from(reviewClientCache.keys())) {
        if (k === prefix || k.startsWith(`${prefix}?`)) {
          reviewClientCache.delete(k);
        }
      }
    }

    function fetchReviewJsonDedup(apiUrl) {
      const hit = getCachedReviewData(apiUrl);
      if (hit) return Promise.resolve(hit);
      const existing = reviewInflight.get(apiUrl);
      if (existing) return existing;
      // Use bg=1 on data fetch; actual view telemetry is emitted once via reportReviewView()
      // Always revalidate via ETag (304 Not Modified when unchanged, fresh 200 when new models/bookmarks arrive)
      const bgUrl = `${apiUrl}${apiUrl.includes('?') ? '&' : '?'}bg=1`;
      const prom = fetch(bgUrl, { cache: 'no-cache' })
        .then(async (resp) => {
          const d = await resp.json();
          if (!resp.ok || !d || !d.ok) throw new Error((d && d.error) || `HTTP ${resp.status}`);
          if (d.reviewed) putCachedReviewData(apiUrl, d);
          return d;
        })
        .finally(() => {
          reviewInflight.delete(apiUrl);
        });
      reviewInflight.set(apiUrl, prom);
      return prom;
    }

    function prefetchReview(rawHrefOrPaipuId, explicitModel = '', { roundIdx = null } = {}) {
      if (Date.now() < reviewPrefetchPausedUntil || reviewPrefetchCount >= 1) return;
      const raw = String(rawHrefOrPaipuId || '').trim();
      if (!raw) return;
      let pid = raw;
      let model = String(explicitModel || '').trim();
      if (raw.includes('/review/')) {
        try {
          const u = new URL(raw, window.location.origin);
          const idx = u.pathname.indexOf('/review/');
          pid = decodeURIComponent(u.pathname.slice(idx + '/review/'.length).replace(/\/+$/, ''));
          if (!model) model = (u.searchParams.get('model') || '').trim();
        } catch (_) {
          return;
        }
      }
      if (!pid) return;
      const apiUrl = buildReviewApiUrl(pid, model, { roundIdx });
      if (getCachedReviewData(apiUrl) || reviewInflight.has(apiUrl)) return;
      // Add bg=1 on prefetch so we don't inflate usage logs if user never clicks
      const bgUrl = `${apiUrl}${apiUrl.includes('?') ? '&' : '?'}bg=1`;
      reviewPrefetchCount += 1;
      const prom = fetch(bgUrl, { cache: 'default' })
        .then(async (resp) => {
          if (resp.status === 429 || resp.status === 403) {
            const ra = Number(resp.headers.get('Retry-After') || 60);
            const waitSec = Number.isFinite(ra) && ra > 0 ? Math.min(600, ra) : 60;
            reviewPrefetchPausedUntil = Date.now() + waitSec * 1000;
            throw new Error(`HTTP ${resp.status}`);
          }
          const d = await resp.json();
          if (!resp.ok || !d || !d.ok) throw new Error((d && d.error) || `HTTP ${resp.status}`);
          if (d.reviewed) putCachedReviewData(apiUrl, d);
          return d;
        })
        .finally(() => {
          reviewPrefetchCount = Math.max(0, reviewPrefetchCount - 1);
          reviewInflight.delete(apiUrl);
        });
      reviewInflight.set(apiUrl, prom);
      prom.catch(() => {});
    }

    function renderReviewLoadingSkeleton(lang, paipuId) {
      const title = lang === 'ja'
        ? 'AI牌譜を読み込み中...'
        : (lang === 'zh-tw'
          ? '正在載入 AI 牌譜...'
          : (lang === 'en'
            ? 'Loading AI review...'
            : 'AI 복기 불러오는 중...'));
      const shortId = String(paipuId || '').split('@')[0].slice(0, 12);
      return `
        <div class="rv-loading-shell" role="status" aria-live="polite">
          <div class="rv-loading-card">
            <div class="rv-loading-progress"><div class="rv-loading-progress-bar"></div></div>
            <div class="rv-loading-inner">
              <span class="rv-loading-spinner" aria-hidden="true"></span>
              <div class="rv-loading-title" id="rv-loading-step-txt">${esc(title)}</div>
              ${shortId ? `<div class="rv-loading-pid">${esc(shortId)}</div>` : ''}
            </div>
          </div>
        </div>
      `;
    }

    let quizSessionUiMode = 'minimal';

    async function loadReviewViewer(paipuId, prefetchedData = null, opts = null) {
      const root = (opts && opts.mountEl) || defaultRoot;
      const isEmbedQuiz = Boolean(opts && opts.embedQuiz);
      detachHandlers();
      if (window.HoloPortal.tiles && typeof window.HoloPortal.tiles.preloadTiles === 'function') {
        void window.HoloPortal.tiles.preloadTiles();
      }
      const myLoadSeq = activeLoadSeq;
      const lang = normLang(getCurrentLang());
      const vtx = V(lang);
      const t4 = (ko, ja, en, zhTw) => (lang === 'ja' ? ja : (lang === 'en' ? en : (lang === 'zh-tw' ? zhTw : ko)));
      const qs = isEmbedQuiz ? new URLSearchParams() : new URLSearchParams(window.location.search);
      const requestedModel = isEmbedQuiz ? String(opts.modelVersion || '').trim() : (qs.get('model') || '').trim();
      const quizRoundSliceIdx = (isEmbedQuiz && opts && opts.roundIdx != null && Number.isFinite(Number(opts.roundIdx)) && Number(opts.roundIdx) >= 0)
        ? Math.floor(Number(opts.roundIdx))
        : null;
      const apiUrl = buildReviewApiUrl(paipuId, requestedModel, { roundIdx: quizRoundSliceIdx });
      const cachedHit = getCachedReviewData(apiUrl);
      const loadVia = prefetchedData
        ? 'poll_ready'
        : (cachedHit ? 'cache' : (reviewInflight.has(apiUrl) ? 'prefetch' : 'direct'));
      const fastCached = prefetchedData || cachedHit;
      let loadingStepTimers = [];
      const clearLoadingTimers = () => {
        loadingStepTimers.forEach((tid) => clearTimeout(tid));
        loadingStepTimers = [];
      };
      if (!fastCached) {
        if (!isEmbedQuiz) syncNavControls(getCurrentRoute(), null);
        root.innerHTML = renderReviewLoadingSkeleton(lang, paipuId);
        const nextMsg = lang === 'ja'
          ? '局面データを展開中...'
          : (lang === 'zh-tw'
            ? '正在展開局面資料...'
            : (lang === 'en'
              ? 'Preparing replay data...'
              : '국면 데이터 준비 중...'));
        loadingStepTimers.push(setTimeout(() => {
          const el = document.getElementById('rv-loading-step-txt');
          if (el) el.textContent = nextMsg;
        }, 900));
      }

      const hasExplicitSeat = isEmbedQuiz
        ? (opts.seat != null && opts.seat !== '')
        : (qs.has('seat') && String(qs.get('seat') || '').trim() !== '');
      const requestedPlayer = isEmbedQuiz ? String(opts.player || '').trim() : String(qs.get('player') || '').trim();
      const state = {
        paipuId,
        modelVersion: requestedModel,
        seat: hasExplicitSeat ? Math.max(0, parseInt(isEmbedQuiz ? String(opts.seat) : (qs.get('seat') || '0'), 10) || 0) : 0,
        roundIdx: isEmbedQuiz ? Math.max(0, parseInt(String(opts.roundIdx ?? 0), 10) || 0) : Math.max(0, parseInt(qs.get('round') || '0', 10) || 0),
        stepParam: isEmbedQuiz
          ? (opts.stepIdx != null && opts.stepIdx !== '' ? parseInt(String(opts.stepIdx), 10) : null)
          : (qs.has('step') ? parseInt(qs.get('step') || '0', 10) : null),
        decIdx: 0,
        eventIdx: 0,
        showMarks: true,
        compareModels: (() => {
          try {
            return localStorage.getItem('holo_rv_compare') !== '0';
          } catch (_) {
            return true;
          }
        })(),
        revealHands: false,
        tempReveal: false,
        rv3dMode: (() => {
          try {
            return localStorage.getItem('pr_rv_tilt3d_v1') === '1';
          } catch (_) {
            return false;
          }
        })(),
        mobFab: loadMobFabPrefs(),
        desktopSelfBarH: loadDesktopSelfBarH(),
        desktopSideColW: loadDesktopSideColW(),
        mobFabDrawerOpen: false,
        mobFabModeOpen: false,
        mobHeadExpanded: false,
        showRoundResult: false,
        showGameSummary: false,
        miaiReportOpen: false,
        miaiReportTab: 'summary',
        miaiReportHelpKey: null,
        _miaiInitOpened: false,
        miaiDefenceOn: (() => {
          try {
            const v = localStorage.getItem('pr_miai_def');
            if (v === '1') return true;
            if (v === '0') return false;
            return !(typeof window !== 'undefined' && Boolean(window.PaipuAndroid));
          } catch (_) {
            return !(typeof window !== 'undefined' && Boolean(window.PaipuAndroid));
          }
        })(),
        miaiAttackOn: (() => {
          try {
            const v = localStorage.getItem('pr_miai_atk');
            if (v === '1') return true;
            if (v === '0') return false;
            return !(typeof window !== 'undefined' && Boolean(window.PaipuAndroid));
          } catch (_) {
            return !(typeof window !== 'undefined' && Boolean(window.PaipuAndroid));
          }
        })(),
        miaiPopMode: (() => {
          try { return localStorage.getItem('pr_miai_pop_mode') !== '0'; } catch (_) { return true; }
        })(),
        showDealIn: (() => {
          try { return localStorage.getItem('pr_rv_dealin') !== '0'; } catch (_) { return true; }
        })(),
        showDangerPts: (() => {
          try { return localStorage.getItem('pr_rv_danger_pts') !== '0'; } catch (_) { return true; }
        })(),
        showTenpai: (() => {
          try { return localStorage.getItem('pr_rv_tenpai') !== '0'; } catch (_) { return true; }
        })(),
        showEv: (() => {
          try { return localStorage.getItem('pr_rv_ev') !== '0'; } catch (_) { return true; }
        })(),
        showVerdict: (() => {
          try { return localStorage.getItem('pr_rv_verdict') !== '0'; } catch (_) { return true; }
        })(),
        uiMode: (() => {
          if (isEmbedQuiz) return quizSessionUiMode || 'minimal';
          try {
            const v = localStorage.getItem('pr_rv_ui_mode');
            if (v === 'minimal' || v === 'compact' || v === 'detail') return v;
          } catch (_) {}
          const isMobDef = typeof window !== 'undefined' && (
            Boolean(window.PaipuAndroid) ||
            window.innerWidth <= 760 ||
            Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches)
          );
          return isMobDef ? 'minimal' : 'detail';
        })(),
        preQuizUiMode: null,
        dispPopOpen: false,
        simpleUiTipOpen: (() => {
          if (isEmbedQuiz) return false;
          const isPc = typeof window !== 'undefined' && !window.PaipuAndroid && window.innerWidth > 760;
          if (!isPc) return false;
          try {
            if (qs.get('showUiTip') === '1') return true;
            if (localStorage.getItem('pr_rv_ui_mode') === 'minimal') return false;
            return localStorage.getItem('pr_rv_simple_ui_tip_seen_v1') !== '1';
          } catch (_) {
            return false;
          }
        })(),
        miaiFloatTab: null, // null | 'defence' | 'attack'
        miaiDefW: (() => {
          try {
            const n = parseInt(localStorage.getItem('pr_miai_def_w') || '', 10);
            return Number.isFinite(n) && n >= 130 && n <= 380 ? n : null;
          } catch (_) { return null; }
        })(),
        miaiAtkW: (() => {
          try {
            const n = parseInt(localStorage.getItem('pr_miai_atk_w') || '', 10);
            return Number.isFinite(n) && n >= 130 && n <= 380 ? n : null;
          } catch (_) { return null; }
        })(),
        _preResultEventIdx: null,
        _resultOpenedAt: 0,
        _fabShieldUntil: 0,
        quizMode: isEmbedQuiz,
        quizRevealed: Boolean(isEmbedQuiz && opts && opts.quizSavedResult),
        quizPick: (opts && opts.quizSavedResult && (opts.quizSavedResult.pickedTile || actionTileCode(opts.quizSavedResult.pickedAction))) || '',
        quizPickAction: (opts && opts.quizSavedResult && opts.quizSavedResult.pickedAction) || '',
        quizPickIsDrawn: (opts && opts.quizSavedResult && opts.quizSavedResult.pickedIsDrawn != null) ? opts.quizSavedResult.pickedIsDrawn : null,
        quizRiichiToggle: false,
        quizAnswered: Boolean(isEmbedQuiz && opts && opts.quizSavedResult),
        quizGradeResult: (isEmbedQuiz && opts && opts.quizSavedResult) || null,
        quizCombo: Number((opts && opts.quizStreak) || 0),
        quizLocalStreak: Number((opts && opts.quizStreak) || 0),
        quizPendingBreak: Number((opts && opts.quizBrokenCombo) || 0),
        quizLiked: Boolean(opts && opts.quizLike && opts.quizLike.liked),
        quizLikeCount: Number((opts && opts.quizLike && opts.quizLike.count) || 0),
        quizLikeBusy: false,
        review: null,
        optionalModels: [],
        extraPopOpen: false,
        overviewModalOpen: false,
        wallModalOpen: false,
        ratingsPopOpen: false,
        ledgerPopOpen: false,
        extraBusyIds: {},
        otherModelVersion: '',
        otherReview: null,
        otherLoading: false,
        companionReviews: {},
        companionLoading: {},
        hiddenCompareModels: (() => {
          try {
            const raw = localStorage.getItem('holo_rv_hidden_models');
            const arr = raw ? JSON.parse(raw) : [];
            return new Set(Array.isArray(arr) ? arr.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean) : []);
          } catch (_) {
            return new Set();
          }
        })(),
        compareFilterOpen: false,
        bookmarks: [],
        blunderTab: 'all',
        blunderNavMode: 'all', // 'all' | 'common' | 'unique'
        blunderSort: (() => {
          try {
            return localStorage.getItem('holo_rv_blunder_sort') === 'loss' ? 'loss' : 'order';
          } catch (_) {
            return 'order';
          }
        })(),
        whatifEnabled: false,
        prismWhatifEnabled: false,
        extraWhatifEnabled: false,
        miaiWhatifEnabled: false,
        editMode: false,
        editTarget: null,
        editPickerFocusTile: null,
        edits: { hand: [], rivers: [], dora: [], melds: [], scores: null, honba: null, kyotaku: null },
        editScoresOpen: false,
        editShowAllCands: false,
        editLoading: false,
        editError: '',
        editResult: null,
        editResultsByModel: {},
        editLoadingModels: {},
        editReqSeq: 0,
      };

      try {
        let data = fastCached;
        if (!data) {
          data = await fetchReviewJsonDedup(apiUrl);
          if (myLoadSeq !== activeLoadSeq) {
            clearLoadingTimers();
            return;
          }
        }
        clearLoadingTimers();
        if (!isEmbedQuiz) syncNavControls(getCurrentRoute(), data.roster || []);

        function copyText(txt, msg) {
          const fallback = () => {
            const ta = document.createElement('textarea');
            ta.value = txt;
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            ta.remove();
            showToast(msg);
          };
          if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            navigator.clipboard.writeText(txt).then(() => showToast(msg)).catch(fallback);
          } else {
            fallback();
          }
        }
        const COPY_ICON_SVG = '<svg class="rv-ext-svg" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
        const BACK_ICON_SVG = '<svg class="rv-back-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5"/><polyline points="12 19 5 12 12 5"/></svg>';
        const triggerBack = (fallbackMode = '') => {
          if (typeof goBack === 'function') goBack(fallbackMode);
          else window.history.back();
        };

        if (!data.reviewed || !data.review) {
          if (isEmbedQuiz) {
            if (typeof opts.onUnavailable === 'function') {
              opts.onUnavailable(data);
              return;
            }
            const unavailMsg = lang === 'ja'
              ? 'この牌譜はまだAI解析が完了していません。'
              : (lang === 'en'
                ? 'AI review is not ready for this game yet.'
                : (lang === 'zh-tw'
                  ? '此牌譜尚未完成 AI 解析。'
                  : '이 패보는 아직 AI 복기가 완료되지 않았습니다.'));
            const skipLbl = lang === 'ja' ? '次の問題へ →' : (lang === 'en' ? 'Next Problem →' : (lang === 'zh-tw' ? '下一題 →' : '다음 문제 →'));
            root.innerHTML = `<div class="state-box" style="padding:36px 20px;display:flex;flex-direction:column;align-items:center;gap:12px;"><span>${esc(unavailMsg)}</span>${typeof opts.onNext === 'function' ? `<button type="button" class="btn btn-solid btn-sm" id="rv-qz-unavail-next">${esc(skipLbl)}</button>` : ''}</div>`;
            document.getElementById('rv-qz-unavail-next')?.addEventListener('click', () => opts.onNext?.());
            return;
          }
          const effRequestedModel = String(data.requested_model ?? '').trim();
          if (!isEmbedQuiz && requestedModel && effRequestedModel !== requestedModel) {
            try {
              const u = new URL(window.location.href);
              if (effRequestedModel) u.searchParams.set('model', effRequestedModel);
              else u.searchParams.delete('model');
              window.history.replaceState(window.history.state, '', u.pathname + u.search);
            } catch (_) {
              // ignore URL rewrite errors
            }
          }
          const viewLbl = lang === 'ja' ? '見る' : (lang === 'en' ? 'View' : (lang === 'zh-tw' ? '查看' : '보기'));
          let pollInFlight = false;
          let liveElapsedAnchorMs = Date.now();
          let liveElapsedBaseSec = 0;

          const renderWaitCard = (curData) => {
            const gm = curData.game_meta || {};
            const qCounts = (curData.queue && curData.queue.counts) || {};
            const js = curData.job_status || {};
            const phase = String(js.phase || 'queued');
            const qPos = typeof js.queue_position === 'number' ? js.queue_position : null;
            const elapsedSec = Math.max(0, Number(js.elapsed_sec) || 0);
            const jobs = Array.isArray(js.jobs) ? js.jobs : [];
            const availMods = Array.isArray(curData.available_models) ? curData.available_models : [];
            liveElapsedAnchorMs = Date.now();
            liveElapsedBaseSec = elapsedSec;

            const isProc = phase === 'processing';
            const isQueued = phase === 'queued';
            const isFailed = phase === 'failed';
            const isNotQueued = phase === 'not_queued';

            const headTitle = isProc
              ? vtx.processingTitle
              : (isFailed ? vtx.failedTitle : (isNotQueued ? vtx.notQueuedTitle : vtx.pendingTitle));
            const descHtml = isProc
              ? vtx.processingDesc(esc(paipuId))
              : (isFailed ? vtx.failedDesc(esc(paipuId)) : (isNotQueued ? vtx.notQueuedDesc(esc(paipuId)) : vtx.pendingDesc(esc(paipuId))));
            const badgeText = isProc
              ? vtx.waitBadgeProcessing(elapsedSec)
              : (isFailed ? vtx.waitBadgeFailed : (isNotQueued ? vtx.waitBadgeNotQueued : vtx.waitBadgeQueued(qPos)));
            const badgeCls = isProc
              ? 'is-processing'
              : (isFailed ? 'is-failed' : (isQueued ? 'is-queued' : 'is-idle'));

            const step1Cls = isProc ? 'is-done' : (isQueued ? 'is-active' : '');
            const step2Cls = isProc ? 'is-active' : '';
            const step3Cls = '';

            const modelChipsHtml = jobs.length
              ? `<div class="rv-wait-models">${jobs.map((j) => {
                  const mv = String(j.model_version || '');
                  const mlbl = shortModelLabel(mv) || mv;
                  const jst = String(j.status || 'pending');
                  let stTxt = vtx.waitJobQueued(j.queue_position);
                  let chipCls = 'is-queued';
                  if (jst === 'claimed') {
                    stTxt = vtx.waitJobRunning(Math.max(0, Number(j.elapsed_sec) || 0));
                    chipCls = 'is-processing';
                  } else if (jst === 'done') {
                    stTxt = vtx.waitJobDone;
                    chipCls = 'is-done';
                  } else if (jst === 'failed') {
                    stTxt = vtx.waitJobFailed;
                    chipCls = 'is-failed';
                  }
                  const clickable = jst === 'done' && availMods.includes(mv);
                  if (clickable) {
                    return `<button type="button" class="rv-wait-model-chip ${chipCls} is-clickable" data-rv-switch-model="${esc(mv)}"><span class="rv-wait-m-dot"></span><strong>${esc(mlbl)}</strong><span>${esc(stTxt)} · ${esc(viewLbl)}</span></button>`;
                  }
                  return `<span class="rv-wait-model-chip ${chipCls}" data-rv-job-model="${esc(mv)}" data-rv-job-status="${esc(jst)}" data-rv-job-base-sec="${Math.max(0, Number(j.elapsed_sec) || 0)}"><span class="rv-wait-m-dot"></span><strong>${esc(mlbl)}</strong><span class="rv-wait-job-txt">${esc(stTxt)}</span></span>`;
                }).join('')}</div>`
              : '';

            const switchAvailHtml = availMods
              .filter((mv) => !jobs.some((j) => j.model_version === mv && j.status === 'done'))
              .map((mv) => `
                <button type="button" class="btn btn-sm${mv === 'holo-2' ? ' is-holo2-btn' : ''}" data-rv-switch-model="${esc(mv)}">${esc(shortModelLabel(mv) || mv)} ${esc(viewLbl)}</button>
              `).join('');

            const errBoxHtml = isFailed && js.error
              ? `<div class="rv-wait-err">${esc(js.error)}</div>`
              : '';

            root.innerHTML = `
              <section class="box rv-wait-card">
                <div class="box-head">
                  <div class="rv-wait-head-left">
                    <button type="button" class="rv-back-btn is-card" id="rv-wait-back-btn" title="${esc(vtx.backPrev)}" aria-label="${esc(vtx.backPrev)}">${BACK_ICON_SVG}</button>
                    <h2 class="box-title">${esc(headTitle)}${effRequestedModel ? ` · ${esc(shortModelLabel(effRequestedModel) || effRequestedModel)}` : ''}</h2>
                    <span class="rv-wait-badge ${badgeCls}" id="rv-wait-badge">
                      <span class="rv-wait-dot"></span>
                      <span id="rv-wait-badge-text">${esc(badgeText)}</span>
                    </span>
                  </div>
                  <span class="ai-pill">${esc((gm.mode || '4p').toUpperCase())}</span>
                </div>

                <div class="rv-wait-stepper" aria-label="${esc(vtx.ariaProgress)}">
                  <div class="rv-wait-step ${step1Cls}">
                    <span class="rv-wait-step-num">1</span>
                    <span>${esc(vtx.waitStepQueued)}</span>
                  </div>
                  <span class="rv-wait-step-line ${isProc ? 'is-active' : ''}"></span>
                  <div class="rv-wait-step ${step2Cls}">
                    <span class="rv-wait-step-num">2</span>
                    <span>${esc(vtx.waitStepProcessing)}</span>
                  </div>
                  <span class="rv-wait-step-line"></span>
                  <div class="rv-wait-step ${step3Cls}">
                    <span class="rv-wait-step-num">3</span>
                    <span>${esc(vtx.waitStepDone)}</span>
                  </div>
                </div>

                <p class="sub">${descHtml}</p>
                ${modelChipsHtml}
                ${errBoxHtml}
                <div class="rv-wait-meta muted">
                  <span>${esc(vtx.pendingQueue(qCounts.pending || 0, qCounts.claimed || 0, qCounts.done || 0))}</span>
                  ${isNotQueued ? '' : `<span class="rv-wait-auto-note">${esc(vtx.waitAutoNote)}</span>`}
                </div>
                <div class="row-gap">
                  ${(isExtraModel(effRequestedModel) || isMiaiModel(effRequestedModel) || effRequestedModel === 'holo-2') && (isNotQueued || isFailed) ? `<button type="button" class="btn btn-solid btn-sm" id="rv-wait-request-extra" data-rv-req-extra="${esc(effRequestedModel)}">${esc(shortModelLabel(effRequestedModel) || effRequestedModel)} ${esc(lang === 'ja' ? '解析を開始' : (lang === 'en' ? 'Start Analysis' : (lang === 'zh-tw' ? '開始解析' : '추가 분석 시작')))}</button>` : ''}
                  <button type="button" class="btn ${(isExtraModel(effRequestedModel) || isMiaiModel(effRequestedModel) || effRequestedModel === 'holo-2') && (isNotQueued || isFailed) ? '' : 'btn-solid '}btn-sm" id="rv-refresh-btn">${esc(vtx.refreshStatus)}</button>
                  ${switchAvailHtml}
                  ${(() => {
                    const wPid = String(curData.paipu_id || paipuId || '').split('@')[0].trim();
                    const wRef = wPid ? `${wPid}@0` : '';
                    return wRef ? `<button type="button" class="btn btn-sm rv-ext-btn" id="rv-wait-copy-paipu" data-paipu-ref="${esc(wRef)}" title="${esc(vtx.tipPaipu(wRef))}">${COPY_ICON_SVG}<span>${esc(vtx.btnPaipu)}</span></button>` : '';
                  })()}
                  ${curData.holo_paipu_url && /^https?:\/\//i.test(String(curData.holo_paipu_url).trim()) ? `<a class="btn btn-sm rv-ext-btn" href="${esc(curData.holo_paipu_url)}" target="_blank" rel="noopener"><svg class="rv-ext-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg><span>${esc(vtx.openHoloPaipu)}</span></a>` : ''}
                </div>
              </section>
            `;

            document.getElementById('rv-wait-back-btn')?.addEventListener('click', (ev) => {
              ev.stopPropagation();
              triggerBack(gm.mode || '');
            });
            document.getElementById('rv-refresh-btn')?.addEventListener('click', () => {
              void pollOnce(true);
            });
            document.getElementById('rv-wait-request-extra')?.addEventListener('click', async (ev) => {
              const btnEl = ev.currentTarget;
              const reqMv = btnEl.getAttribute('data-rv-req-extra') || effRequestedModel;
              if (!reqMv || btnEl.disabled) return;
              btnEl.disabled = true;
              try {
                const r = await fetch(`/api/portal/reviews/${encodeURIComponent(paipuId)}/request`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ model_version: reqMv }),
                });
                const d = await r.json().catch(() => null);
                if (!r.ok || !d || !d.ok) {
                  showToast((d && d.error) || `HTTP ${r.status}`, true);
                  btnEl.disabled = false;
                  return;
                }
                if (d.already_reviewed) {
                  loadReviewViewer(paipuId);
                  return;
                }
                void pollOnce(true);
              } catch (err) {
                showToast((err && err.message) || 'Request failed', true);
                btnEl.disabled = false;
              }
            });
            document.getElementById('rv-wait-copy-paipu')?.addEventListener('click', (ev) => {
              const ref = ev.currentTarget.getAttribute('data-paipu-ref') || '';
              if (ref) copyText(ref, vtx.toastPaipuCopied(ref));
            });
            root.querySelectorAll('[data-rv-switch-model]').forEach((btn) => {
              btn.addEventListener('click', () => {
                const targetMv = btn.getAttribute('data-rv-switch-model') || '';
                const u = new URL(window.location.href);
                if (targetMv) u.searchParams.set('model', targetMv);
                else u.searchParams.delete('model');
                window.history.replaceState(window.history.state, '', u.pathname + u.search);
                loadReviewViewer(paipuId);
              });
            });

            if (pendingElapsedTimer) {
              clearInterval(pendingElapsedTimer);
              pendingElapsedTimer = null;
            }
            if (isProc || jobs.some((j) => j.status === 'claimed')) {
              pendingElapsedTimer = setInterval(() => {
                if (myLoadSeq !== activeLoadSeq) {
                  stopPendingPoll();
                  return;
                }
                const delta = Math.max(0, Math.floor((Date.now() - liveElapsedAnchorMs) / 1000));
                if (isProc) {
                  const bt = document.getElementById('rv-wait-badge-text');
                  if (bt) bt.textContent = vtx.waitBadgeProcessing(liveElapsedBaseSec + delta);
                }
                root.querySelectorAll('[data-rv-job-status="claimed"]').forEach((chip) => {
                  const baseS = Math.max(0, parseInt(chip.getAttribute('data-rv-job-base-sec') || '0', 10) || 0);
                  const txtEl = chip.querySelector('.rv-wait-job-txt');
                  if (txtEl) txtEl.textContent = vtx.waitJobRunning(baseS + delta);
                });
              }, 1000);
            }
          };

          const pollUrl = effRequestedModel
            ? `/api/portal/reviews/${encodeURIComponent(paipuId)}?model=${encodeURIComponent(effRequestedModel)}&bg=1`
            : `/api/portal/reviews/${encodeURIComponent(paipuId)}?bg=1`;

          const scheduleNextPoll = (phase) => {
            if (myLoadSeq !== activeLoadSeq || !window.location.pathname.includes('/review/')) return;
            if (pendingPollTimer) clearTimeout(pendingPollTimer);
            if (phase === 'not_queued') return;
            const delayMs = document.hidden
              ? 10000
              : (phase === 'failed' ? 15000 : 3000);
            pendingPollTimer = setTimeout(() => {
              void pollOnce(false);
            }, delayMs);
          };

          let lastWaitPhase = String((data.job_status && data.job_status.phase) || 'queued');
          const pollOnce = async (manual = false) => {
            if (pollInFlight || myLoadSeq !== activeLoadSeq) return;
            if (!window.location.pathname.includes('/review/')) {
              stopPendingPoll();
              return;
            }
            pollInFlight = true;
            const btn = document.getElementById('rv-refresh-btn');
            if (manual && btn) btn.disabled = true;
            let nextPhase = 'queued';
            try {
              const r = await fetch(pollUrl, { cache: 'no-store' });
              const d = await r.json();
              if (myLoadSeq !== activeLoadSeq) return;
              if (r.ok && d && d.ok) {
                if (d.reviewed && d.review) {
                  stopPendingPoll();
                  loadReviewViewer(paipuId, d);
                  return;
                }
                nextPhase = String((d.job_status && d.job_status.phase) || 'queued');
                lastWaitPhase = nextPhase;
                renderWaitCard(d);
              }
            } catch (_) {
              // Keep waiting silently on transient network errors
            } finally {
              pollInFlight = false;
              const curBtn = document.getElementById('rv-refresh-btn');
              if (curBtn) curBtn.disabled = false;
              if (myLoadSeq === activeLoadSeq) {
                scheduleNextPoll(nextPhase);
              }
            }
          };

          pendingVisibilityHandler = () => {
            if (!document.hidden && myLoadSeq === activeLoadSeq && lastWaitPhase !== 'not_queued') {
              void pollOnce(false);
            }
          };
          document.addEventListener('visibilitychange', pendingVisibilityHandler);

          renderWaitCard(data);
          reportReviewView({
            paipuId,
            mode: String((data.job_status && data.job_status.mode) || data.mode || ''),
            modelVersion: effRequestedModel,
            seat: hasExplicitSeat ? state.seat : null,
            roundIdx: qs.has('round') ? state.roundIdx : null,
            stepIdx: state.stepParam,
            lang,
            reviewed: false,
            quiz: isEmbedQuiz,
            via: loadVia,
          });
          scheduleNextPoll(String((data.job_status && data.job_status.phase) || 'queued'));
          return;
        }

        state.review = data.review;
        state.modelVersion = String(data.review.model_version || requestedModel || '');
        if (!isEmbedQuiz && !qs.has('round') && !qs.has('step') && !state._miaiInitOpened) {
          state._miaiInitOpened = true;
          state.miaiReportOpen = true;
          state.miaiReportTab = 'summary';
        }
        if (!isEmbedQuiz && requestedModel && state.modelVersion && requestedModel !== state.modelVersion) {
          try {
            const u = new URL(window.location.href);
            u.searchParams.set('model', state.modelVersion);
            window.history.replaceState(window.history.state, '', u.pathname + u.search);
          } catch (_) {
            // ignore URL rewrite errors
          }
        }
        state.optionalModels = Array.isArray(data.optional_models) ? data.optional_models : [];
        state.bookmarks = data.bookmarks || [];
        state.whatifEnabled = Boolean(data.whatif_enabled);
        state.prismWhatifEnabled = Boolean(data.prism_whatif_enabled);
        state.extraWhatifEnabled = Boolean(data.extra_whatif_enabled);
        state.miaiWhatifEnabled = Boolean(data.miai_whatif_enabled);
        const pnum = state.review.mode === '3p' ? 3 : 4;
        if (!hasExplicitSeat) {
          const seatsArr = Array.isArray(state.review.seats) ? state.review.seats : [];
          let autoSeat = -1;
          if (requestedPlayer) {
            const reqLow = requestedPlayer.toLowerCase();
            autoSeat = seatsArr.findIndex(
              (s) =>
                s &&
                (String(s.tracked_key || '').toLowerCase() === reqLow ||
                  String(s.display_name || '').toLowerCase() === reqLow)
            );
          }
          if (autoSeat < 0) {
            autoSeat = seatsArr.findIndex((s) => Boolean(s && s.tracked_key));
          }
          if (autoSeat >= 0) {
            state.seat = autoSeat;
          }
        }
        state.seat = Math.max(0, Math.min(pnum - 1, state.seat));
        state.roundIdx = Math.max(0, Math.min((state.review.rounds || []).length - 1, state.roundIdx));
        reportReviewView({
          paipuId,
          mode: String(state.review.mode || ''),
          modelVersion: state.modelVersion,
          seat: state.seat,
          roundIdx: state.roundIdx,
          stepIdx: state.stepParam,
          lang,
          reviewed: true,
          quiz: isEmbedQuiz,
          via: loadVia,
        });

        // Load companion models in the background so multiple AI picks show side-by-side (4P & 3P)
        const MODEL_COMPARE_ORDER = [
          'kraken', 'miai-b', 'epsilon-prism-v4-balance', 'epsilon-prism-v4-defence', 'epsilon-prism-v4-attack', 'epsilon-prism-v760', 'holo-2',
          'miai-a', 'miai-c', 'miai-h', 'orca', 'neptune',
          'epsilon-prism-3p-u3-v413', 'miai-3p-b', 'miai-3p-a', 'miai-3p-c',
        ];
        function companionModelFor(rev) {
          if (!rev) return '';
          const mv = String(rev.model_version || '').trim().toLowerCase();
          const avail = Array.isArray(rev.available_models) ? rev.available_models : [];
          const findAvail = (target) => avail.find((a) => String(a || '').trim().toLowerCase() === target) || '';
          const anyOther = () => avail.find((a) => String(a || '').trim().toLowerCase() !== mv) || '';
          if (rev.mode === '3p') {
            const prefs = mv === 'epsilon-prism-3p-u3-v413'
              ? ['miai-3p-b', 'miai-3p-a', 'miai-3p-c']
              : ['epsilon-prism-3p-u3-v413', 'miai-3p-b', 'miai-3p-a', 'miai-3p-c'];
            for (const p of prefs) {
              if (p !== mv) {
                const hit = findAvail(p);
                if (hit) return hit;
              }
            }
            return anyOther();
          }
          const isPrism4p = mv.startsWith('epsilon-prism') && !mv.includes('3p');
          const prefs = mv === 'kraken'
            ? ['miai-b', 'epsilon-prism-v4-balance', 'epsilon-prism-v4-defence', 'epsilon-prism-v4-attack', 'epsilon-prism-v760', 'holo-2', 'miai-h', 'miai-a', 'miai-c']
            : (mv === 'miai-b'
              ? ['epsilon-prism-v4-balance', 'epsilon-prism-v4-defence', 'epsilon-prism-v4-attack', 'epsilon-prism-v760', 'miai-h', 'miai-a', 'miai-c', 'kraken', 'holo-2']
              : (isPrism4p
                ? ['miai-b', 'miai-h', 'miai-a', 'miai-c', 'kraken', 'holo-2']
                : ['epsilon-prism-v4-balance', 'epsilon-prism-v4-defence', 'epsilon-prism-v4-attack', 'epsilon-prism-v760', 'miai-b', 'miai-h', 'miai-a', 'miai-c', 'kraken']));
          for (const p of prefs) {
            if (p !== mv) {
              const hit = findAvail(p);
              if (hit) return hit;
            }
          }
          return anyOther();
        }

        function miaiToneCls(mv) {
          const low = String(mv || '').trim().toLowerCase();
          if (low === 'miai-a' || low === 'miai-3p-a') return 'is-miai is-miai-a';
          if (low === 'miai-c' || low === 'miai-3p-c') return 'is-miai is-miai-c';
          if (low === 'miai-h') return 'is-miai is-miai-h';
          return 'is-miai is-miai-b';
        }
        function customToneCls(mv) {
          const slot = typeof window !== 'undefined' && typeof window.__paipuCustomColorSlot === 'function'
            ? Number(window.__paipuCustomColorSlot(mv)) || 0
            : 0;
          return `is-custom is-custom-${Math.max(0, Math.min(7, slot))}`;
        }
        function isCustomModelVer(mv) {
          const low = String(mv || '').trim().toLowerCase();
          return low.startsWith('custom-');
        }
        function modelBarToneCls(mv) {
          const low = String(mv || '').trim().toLowerCase();
          if (isCustomModelVer(low)) return customToneCls(low);
          if (low.startsWith('pxr')) return 'is-pxr';
          if (low === 'orca' || low === 'neptune' || low === 'kraken') return `is-${low}`;
          if (isMiaiModel(low)) return miaiToneCls(low);
          return isProbModelVer(low) ? 'is-h' : 'is-p';
        }
        function modelShortDisplay(mv) {
          const low = String(mv || '').trim().toLowerCase();
          if (isCustomModelVer(low)) return String(mv || '').replace(/^custom-/i, '').slice(0, 14) || 'Custom';
          if (low === 'epsilon-prism-v4-balance' || low === 'epsilon-prism-v4.0-balance') return 'Prism v4 BAL';
          if (low === 'epsilon-prism-v4-attack' || low === 'epsilon-prism-v4.0-attack') return 'Prism v4 ATK';
          if (low === 'epsilon-prism-v4-defence' || low === 'epsilon-prism-v4.0-defence' || low === 'epsilon-prism-v4-defense' || low === 'epsilon-prism-v4.0-defense') return 'Prism v4 DEF';
          if (low.startsWith('epsilon-prism-3p')) return 'Prism 3P';
          if (low.includes('prism') || low.includes('epsilon')) return 'Prism v3';
          if (isExtraModel(low) || isMiaiModel(low)) return shortModelLabel(low, { compact: true }) || low;
          return isProbModelVer(low) ? 'alpha-2' : 'Prism v3';
        }
        function modelAbbr2(mv) {
          const low = String(mv || '').trim().toLowerCase();
          if (isCustomModelVer(low)) return (low.replace(/^custom-/, '').slice(0, 2) || 'Cu').toUpperCase();
          if (low === 'epsilon-prism-v4-balance' || low === 'epsilon-prism-v4.0-balance') return 'P4B';
          if (low === 'epsilon-prism-v4-attack' || low === 'epsilon-prism-v4.0-attack') return 'P4A';
          if (low === 'epsilon-prism-v4-defence' || low === 'epsilon-prism-v4.0-defence' || low === 'epsilon-prism-v4-defense' || low === 'epsilon-prism-v4.0-defense') return 'P4D';
          if (low.startsWith('epsilon-prism-3p')) return 'Pr';
          if (low.includes('prism') || low.includes('epsilon')) return 'P3';
          if (low.startsWith('pxr')) return 'Px';
          if (low === 'kraken') return 'Kr';
          if (low === 'miai-b' || low === 'miai-3p-b') return 'MB';
          if (low === 'miai-a' || low === 'miai-3p-a') return 'MA';
          if (low === 'miai-c' || low === 'miai-3p-c') return 'MC';
          if (low === 'miai-h') return 'MH';
          if (low === 'holo-2' || low === 'alpha-2') return 'a2';
          if (low === 'orca') return 'Or';
          if (low === 'neptune') return 'Ne';
          return 'P3';
        }
        function saveHiddenCompareModels() {
          try {
            localStorage.setItem('holo_rv_hidden_models', JSON.stringify(Array.from(state.hiddenCompareModels || [])));
          } catch (_) { /* ignore */ }
        }
        function isCompareModelHidden(mv) {
          const low = String(mv || '').trim().toLowerCase();
          return Boolean(low && state.hiddenCompareModels && state.hiddenCompareModels.has(low));
        }

        function orderedAvailableCompanions(rev) {
          if (!rev) return [];
          const curMv = String(rev.model_version || '').trim().toLowerCase();
          const avail = Array.isArray(rev.available_models) ? rev.available_models : [];
          const seen = new Set([curMv]);
          const ordered = [];
          const primaryComp = companionModelFor(rev);
          if (primaryComp && !seen.has(primaryComp.toLowerCase())) {
            seen.add(primaryComp.toLowerCase());
            ordered.push(primaryComp);
          }
          MODEL_COMPARE_ORDER.forEach((m) => {
            if (!seen.has(m) && avail.some((a) => String(a || '').trim().toLowerCase() === m)) {
              seen.add(m);
              ordered.push(m);
            }
          });
          avail.forEach((a) => {
            const low = String(a || '').trim().toLowerCase();
            if (low && !seen.has(low)) {
              seen.add(low);
              ordered.push(a);
            }
          });
          return ordered;
        }

        const initialOtherMv = companionModelFor(state.review);
        if (initialOtherMv) {
          state.otherModelVersion = initialOtherMv;
        }
        function ensureCompanionReviewLoaded() {
          if (!state.review) return;
          // In Quiz mode, only auto-fetch 1 primary companion (and only the single quiz round!)
          // instead of downloading up to 4 full-game companion payloads per question.
          const allTargets = orderedAvailableCompanions(state.review);
          const targets = isEmbedQuiz ? allTargets.slice(0, 1) : allTargets;
          if (!targets.length) return;
          targets.forEach((mv) => {
            if (!mv || state.companionReviews[mv] || state.companionLoading[mv]) return;
            state.companionLoading[mv] = true;
            if (mv === state.otherModelVersion) state.otherLoading = true;
            const compRoundIdx = isEmbedQuiz ? state.roundIdx : null;
            fetchReviewJsonDedup(buildReviewApiUrl(paipuId, mv, { roundIdx: compRoundIdx }))
              .then((d) => {
                if (myLoadSeq !== activeLoadSeq || state.paipuId !== paipuId) return;
                delete state.companionLoading[mv];
                if (mv === state.otherModelVersion) state.otherLoading = false;
                if (d && d.ok && d.reviewed && d.review) {
                  state.companionReviews[mv] = d.review;
                  if (mv === state.otherModelVersion) state.otherReview = d.review;
                }
                render();
              })
              .catch(() => {
                if (myLoadSeq !== activeLoadSeq || state.paipuId !== paipuId) return;
                delete state.companionLoading[mv];
                if (mv === state.otherModelVersion) state.otherLoading = false;
                render();
              });
          });
        }
        // In Quiz mode, defer companion model downloads until answer is revealed (cuts R2 GETs & bandwidth in half!)
        if (orderedAvailableCompanions(state.review).length && (!isEmbedQuiz || state.quizRevealed)) {
          ensureCompanionReviewLoaded();
        }
        // If opened from in-memory SPA cache (`fastCached`), silently revalidate via ETag so newly analyzed
        // optional models (Orca/Neptune/Kraken) or bookmarks appear immediately without blocking first paint.
        if (cachedHit && !isEmbedQuiz && state.review) {
          const revalUrl = `${apiUrl}${apiUrl.includes('?') ? '&' : '?'}bg=1`;
          fetch(revalUrl, { cache: 'no-cache' })
            .then((r) => (r.ok ? r.json() : null))
            .then((fresh) => {
              if (!fresh || !fresh.ok || !fresh.reviewed || !fresh.review) return;
              if (myLoadSeq !== activeLoadSeq || state.paipuId !== paipuId) return;
              putCachedReviewData(apiUrl, fresh);
              const freshAvail = Array.isArray(fresh.review.available_models) ? fresh.review.available_models : [];
              const prevAvail = Array.isArray(state.review.available_models) ? state.review.available_models : [];
              const freshOpt = Array.isArray(fresh.optional_models) ? fresh.optional_models : [];
              const availChanged = freshAvail.join(',') !== prevAvail.join(',');
              const optChanged = JSON.stringify(freshOpt) !== JSON.stringify(state.optionalModels || []);
              if (availChanged || optChanged) {
                state.review.available_models = freshAvail;
                if (freshOpt.length) state.optionalModels = freshOpt;
                if (Array.isArray(fresh.bookmarks)) state.bookmarks = fresh.bookmarks;
                ensureCompanionReviewLoaded();
                if (freshOpt.some((m) => m && (m.status === 'queued' || m.status === 'running'))) {
                  ensureExtraModelsPolling();
                }
                render();
              }
            })
            .catch(() => {});
        }

        const extraCopy = lang === 'ja'
          ? {
              btn: '追加モデル',
              title: '追加解析可能な AI モデル',
              note: 'スタイル別 Miai や他モデルで追加検討できます。',
              run: '追加解析',
              view: '表示',
              active: '表示中',
              running: '解析中...',
              offline: '準備中',
              started: (l) => `${l} の追加解析を開始しました（約10〜25秒）`,
              done: (l) => `${l} の解析が完了しました！`,
              probPill: (p) => `選択率 ${p}`,
              kaiTitle: 'KAI',
              kaiNote: 'alpha-2 より強い AI モデルです。',
              miaiTitle: 'Miai',
              miaiNote: 'Epsilon Prism より強い AI モデルです。',
              miaiNote3p: '三麻スタイル別 AI モデル',
              desc: {
                orca: '速いテンポ・素早い攻守切替',
                neptune: '高門前・高打点',
                kraken: 'バランス型',
                'holo-2': 'レガシーモデル（旧デフォルト）',
                'miai-b': 'バランス・雀魂王座相当配点',
                'miai-a': 'トップ狙い・高い1位報酬配点',
                'miai-c': 'ラス回避・天鳳鳳凰7段配点',
                'miai-h': '対人特化・人間相手への最適応答 (実験)',
                'miai-3p-b': '三麻バランス',
                'miai-3p-a': '三麻トップ狙い',
                'miai-3p-c': '三麻ラス回避',
                'epsilon-prism-v4-balance': '4.0 バランス・平均順位重視',
                'epsilon-prism-v4-defence': '4.0 守備型・天鳳段位戦向け',
                'epsilon-prism-v4-attack': '4.0 攻撃型・1位志向',
                'epsilon-prism-v760': '3.0 旧バージョン・軽量モデル',
                pxr: 'RiichiLab棋譜 + 自己対戦',
              },
            }
          : (lang === 'en'
            ? {
                btn: 'More AI',
                title: 'Optional AI Models',
                note: 'Run additional Miai styles or stronger AI models.',
                run: 'Analyze',
                view: 'View',
                active: 'Active',
                running: 'Analyzing...',
                offline: 'Offline',
                started: (l) => `Started ${l} analysis (~10–25s)`,
                done: (l) => `${l} review is ready!`,
                probPill: (p) => `Choice ${p}`,
                kaiTitle: 'KAI',
                kaiNote: 'Stronger AI models than alpha-2.',
                miaiTitle: 'Miai',
                miaiNote: 'Stronger AI models than Epsilon Prism.',
                miaiNote3p: '3P playstyle AI models',
                desc: {
                  orca: 'Fast tempo · Quick offense/defense pivots',
                  neptune: 'Closed hands · High value',
                  kraken: 'Balanced style',
                  'holo-2': 'Legacy model (previous default)',
                  'miai-b': 'Balanced · Majsoul Throne-like pt',
                  'miai-a': 'Chase 1st · High 1st-place reward',
                  'miai-c': 'Avoid 4th · Tenhou Houou 7-dan pt',
                  'miai-h': 'Anti-human · Best-response to humans (Exp.)',
                  'miai-3p-b': '3P Balanced',
                  'miai-3p-a': '3P Chase 1st',
                  'miai-3p-c': '3P Avoid 3rd',
                  'epsilon-prism-v4-balance': '4.0 Balance · Average placement',
                  'epsilon-prism-v4-defence': '4.0 Defense · Avoid 4th / Tenhou dan',
                  'epsilon-prism-v4-attack': '4.0 Attack · 1st-place focus',
                  'epsilon-prism-v760': '3.0 Legacy · Lightweight model',
                  pxr: 'RiichiLab logs + self-play',
                },
              }
            : (lang === 'zh-tw'
              ? {
                  btn: '更多模型',
                  title: '可追加解析的 AI 模型',
                  note: '可選擇不同風格的 Miai 或其他 AI 模型進行額外檢討。',
                  run: '開始解析',
                  view: '檢視',
                  active: '檢視中',
                  running: '解析中...',
                  offline: '準備中',
                  started: (l) => `已開始 ${l} 額外解析（約 10~25 秒）`,
                  done: (l) => `${l} 解析已完成！`,
                  probPill: (p) => `選擇率 ${p}`,
                  kaiTitle: 'KAI',
                  kaiNote: '比 alpha-2 更強的 AI 模型。',
                  miaiTitle: 'Miai',
                  miaiNote: '比 Epsilon Prism 更強的 AI 模型。',
                  miaiNote3p: '三麻風格 AI 模型',
                  desc: {
                    orca: '快節奏・快速攻守轉換',
                    neptune: '高門清・高打點',
                    kraken: '均衡型',
                    'holo-2': '舊版模型（原預設）',
                    'miai-b': '均衡型・雀魂王座相當配點',
                    'miai-a': '爭取首位・高首位獎勵配點',
                    'miai-c': '迴避四位・天鳳鳳凰7段配點',
                    'miai-h': '對人特化・對人類玩家最佳回應（實驗）',
                    'miai-3p-b': '三麻均衡型',
                    'miai-3p-a': '三麻爭取首位',
                    'miai-3p-c': '三麻迴避末位',
                    'epsilon-prism-v4-balance': '4.0 平衡型・平均順位最佳化',
                    'epsilon-prism-v4-defence': '4.0 防守型・避四天鳳段位向',
                    'epsilon-prism-v4-attack': '4.0 攻擊型・追求第 1 名',
                    'epsilon-prism-v760': '3.0 舊版本・輕量模型',
                    pxr: 'RiichiLab 棋譜 + 自我對局',
                  },
                }
              : {
                  btn: '추가 모델',
                  title: '추가 분석 가능 AI 모델',
                  note: 'Miai 스타일별 모델 및 추가 AI로 복기할 수 있습니다.',
                  run: '추가 분석',
                  view: '보기',
                  active: '현재 보기',
                  running: '분석 중...',
                  offline: '준비 중',
                  started: (l) => `${l} 추가 분석을 시작했습니다. (~10~25초 소요)`,
                  done: (l) => `${l} 분석이 완료되었습니다!`,
                  probPill: (p) => `선택 확률 ${p}`,
                  kaiTitle: 'KAI',
                  kaiNote: 'alpha-2보다 강한 AI 모델입니다.',
                  miaiTitle: 'Miai',
                  miaiNote: 'Epsilon Prism보다 강한 AI 모델입니다.',
                  miaiNote3p: '3인마작 스타일별 AI 모델',
                  desc: {
                    orca: '빠른 템포 · 빠른 공수전환',
                    neptune: '고멘젠 · 고타점',
                    kraken: '밸런스',
                    'holo-2': '레거시 모델 (이전 기본 모델)',
                    'miai-b': '밸런스 · 작혼 왕좌탁 유사 배분',
                    'miai-a': '1위 지향 · 높은 1위 보상 배분',
                    'miai-c': '라스 회피 · 천봉 봉황탁 7단 배분',
                    'miai-h': '대인 특화 · 인간 플레이어 최적 대응 (실험)',
                    'miai-3p-b': '3마 밸런스',
                    'miai-3p-a': '3마 1위 지향',
                    'miai-3p-c': '3마 라스 회피',
                    'epsilon-prism-v4-balance': '4.0 밸런스 · 평균 순위 최적화',
                    'epsilon-prism-v4-defence': '4.0 수비형 · 라스 회피 천봉 단',
                    'epsilon-prism-v4-attack': '4.0 공격형 · 1위 지향',
                    'epsilon-prism-v760': '3.0 구버전 · 경량 모델',
                    pxr: 'RiichiLab 기보 + 자가학습',
                  },
                }));

        function getModelTipMeta(mv) {
          const low = String(mv || '').trim().toLowerCase();
          if (isCustomModelVer(low)) {
            const cleanName = String(mv || '').replace(/^custom-/i, '') || 'Custom ONNX';
            return {
              name: cleanName,
              tone: customToneCls(low),
              trait: '사용자 커스텀 ONNX AI (paipu-onnx-v1)',
              sub: '사용자가 직접 등록한 로컬 ONNX 마작 AI 모델입니다. 브라우저 내 샌드박스 워커에서 오프라인으로 추론됩니다.',
              isExtra: true,
            };
          }
          if (low.startsWith('pxr')) {
            return {
              name: shortModelLabel(low) || 'PxR 7M',
              tone: 'is-pxr',
              trait: (extraCopy.desc && extraCopy.desc.pxr) || '',
              sub: lang === 'ja'
                ? '天鳳半荘ルール準拠の4人麻雀AI。RiichiLab棋譜学習と自己対戦で強化されたモデルです。'
                : (lang === 'en'
                  ? '4-player Tenhou-rule AI trained on RiichiLab logs and strengthened with self-play.'
                  : (lang === 'zh-tw'
                    ? '天鳳半莊規則四人麻將 AI，以 RiichiLab 棋譜訓練並經自我對局強化。'
                    : '천봉 반장전 규칙 기반 4인마작 AI예요. RiichiLab 기보 학습과 자가학습으로 강화된 모델이에요.')),
              isExtra: true,
            };
          }
          if (low === 'orca' || low === 'neptune' || low === 'kraken') {
            return {
              name: shortModelLabel(low) || low,
              tone: `is-${low}`,
              trait: (extraCopy.desc && extraCopy.desc[low]) || '',
              sub: extraCopy.kaiNote || extraCopy.note || '',
              isExtra: true,
            };
          }
          if (isMiaiModel(low)) {
            const isMiaiH = low === 'miai-h';
            const isMiai3p = low.startsWith('miai-3p-');
            return {
              name: shortModelLabel(low) || low,
              tone: 'is-miai',
              trait: (extraCopy.desc && extraCopy.desc[low]) || '',
              sub: isMiai3p
                ? (extraCopy.miaiNote3p || '')
                : (isMiaiH
                  ? (lang === 'ja'
                    ? 'Epsilon Prism より強い AI。人間牌譜でファインチューニングした対人最適応答の実験モデルです。'
                    : (lang === 'en'
                      ? 'Stronger than Epsilon Prism. Experimental model fine-tuned on human gameplay to best respond to humans.'
                      : (lang === 'zh-tw'
                        ? '比 Epsilon Prism 更強的 AI，以人類牌譜微調的對人最佳回應實驗模型。'
                        : 'Epsilon Prism보다 강한 AI. 인간 기보로 파인튜닝해 인간 플레이어 풀에 최적 대응하는 실험 모델입니다.')))
                  : (extraCopy.miaiNote || '')),
              isExtra: false,
            };
          }
          if (low === 'holo-2' || low === 'alpha-2') {
            return {
              name: 'alpha-2',
              tone: 'is-h',
              trait: '',
              sub: lang === 'ja'
                ? 'Epsilon Prismと同等水準のAIです。'
                : (lang === 'en'
                  ? 'Comparable in strength to Epsilon Prism.'
                  : (lang === 'zh-tw'
                    ? '與 Epsilon Prism 實力相當的 AI。'
                    : 'Epsilon Prism과 비슷한 수준의 AI입니다.')),
              isExtra: false,
            };
          }
          if (low.includes('prism') || low.includes('epsilon')) {
            const isV4B = low.includes('v4') && low.includes('balance');
            const isV4A = low.includes('v4') && low.includes('attack');
            const isV4D = low.includes('v4') && (low.includes('defence') || low.includes('defense'));
            const is3p = low.includes('3p');
            const pName = isV4B
              ? 'Prism 4.0 · Balance'
              : isV4A
                ? 'Prism 4.0 · Attack'
                : isV4D
                  ? 'Prism 4.0 · Defense'
                  : (is3p ? 'Prism 3P' : 'Prism 3.0 · 구버전');
            const pNameLocalized = (!isV4B && !isV4A && !isV4D && !is3p)
              ? (lang === 'ja' ? 'Prism 3.0 · 旧バージョン' : (lang === 'en' ? 'Prism 3.0 · Legacy' : (lang === 'zh-tw' ? 'Prism 3.0 · 舊版本' : 'Prism 3.0 · 구버전')))
              : pName;
            const pSub = isV4A
              ? (lang === 'ja' ? '1位志向の攻撃型 v4.0 モデルです。' : (lang === 'en' ? '1st-place aggressive v4.0 model.' : (lang === 'zh-tw' ? '追求第 1 名的攻擊型 v4.0 模型。' : '1위 지향 공격형 4.0 모델이에요.')))
              : isV4D
                ? (lang === 'ja' ? '4位回避・天鳳段位戦向け v4.0 モデルです。' : (lang === 'en' ? '4th-avoidance Tenhou dan v4.0 model.' : (lang === 'zh-tw' ? '避四・天鳳段位向 v4.0 模型。' : '라스 회피 천봉 단 포인트 4.0 모델이에요.')))
                : isV4B
                  ? (lang === 'ja' ? '平均順位重視のバランス型 v4.0 モデルです。' : (lang === 'en' ? 'Balanced average-placement v4.0 model.' : (lang === 'zh-tw' ? '重視平均順位的平衡型 v4.0 模型。' : '평균 순위 최적화 밸런스 4.0 모델이에요.')))
                  : is3p
                    ? (lang === 'ja' ? '3人麻雀向けの軽量 AI モデルです。' : (lang === 'en' ? 'Lightweight 3P AI review model.' : (lang === 'zh-tw' ? '3人麻將輕量 AI 複盤模型。' : '3인마작 경량 고성능 AI 모델이에요.')))
                    : (lang === 'ja'
                      ? '旧バージョンの4人麻雀モデルです。最新の Prism 4.0 の導入をおすすめします。'
                      : (lang === 'en'
                        ? 'Previous-generation 4P model. Installing Prism 4.0 is recommended.'
                        : (lang === 'zh-tw'
                          ? '舊版 4 人麻將模型，建議改用最新的 Prism 4.0。'
                          : '이전 버전 4인마작 모델이에요. 최신 Prism 4.0 설치를 추천해요.')));
            return {
              name: pNameLocalized,
              tone: 'is-p',
              trait: '',
              sub: pSub,
              isExtra: false,
            };
          }
          return null;
        }
        function hideModelTipPop() {
          const el = document.getElementById('rv-model-tip-pop');
          if (el) {
            el.classList.remove('is-open');
            el._rvAnchor = null;
            el._rvMv = '';
          }
        }
        function showModelTipPop(anchorEl, mv) {
          const meta = getModelTipMeta(mv);
          if (!meta || !anchorEl) return;
          const gradeTip = document.getElementById('ai-grade-tooltip');
          if (gradeTip) gradeTip.classList.remove('is-open');
          let pop = document.getElementById('rv-model-tip-pop');
          if (!pop) {
            pop = document.createElement('div');
            pop.id = 'rv-model-tip-pop';
            pop.className = 'rv-model-tip-pop';
            pop.setAttribute('role', 'tooltip');
            document.body.appendChild(pop);
          }
          if (pop.classList.contains('is-open') && pop._rvAnchor === anchorEl && pop._rvMv === mv) {
            return;
          }
          pop._rvAnchor = anchorEl;
          pop._rvMv = mv;
          pop.innerHTML = `
            <div class="rv-mtip-top">
              <i class="rv-leg-swatch ${meta.tone}"></i>
              <strong class="rv-mtip-name ${meta.tone}">${esc(meta.name)}</strong>
              ${meta.trait ? `<span class="rv-mtip-trait">${esc(meta.trait)}</span>` : ''}
            </div>
            ${meta.sub ? `<div class="rv-mtip-sub">${esc(meta.sub)}</div>` : ''}
          `;
          pop.classList.add('is-open');
          const r = anchorEl.getBoundingClientRect();
          const pr = pop.getBoundingClientRect();
          const pad = 8;
          let left = r.left + r.width / 2 - pr.width / 2;
          left = Math.max(pad, Math.min(window.innerWidth - pr.width - pad, left));
          let top = r.top - pr.height - 8;
          let placedBelow = false;
          if (top < pad) {
            top = r.bottom + 8;
            placedBelow = true;
          }
          pop.style.left = `${Math.round(left)}px`;
          pop.style.top = `${Math.round(top)}px`;
          pop.classList.toggle('is-below', placedBelow);
        }

        function ensureExtraModelsPolling() {
          if (extraPollTimer) return;
          const pendingMods = (state.optionalModels || []).filter((m) => m && (m.status === 'queued' || m.status === 'running'));
          if (!pendingMods.length) return;
          extraPollTimer = setTimeout(async () => {
            extraPollTimer = null;
            if (myLoadSeq !== activeLoadSeq || state.paipuId !== paipuId) return;
            const stillPending = (state.optionalModels || []).filter((m) => m && (m.status === 'queued' || m.status === 'running'));
            if (!stillPending.length) return;
            const prevOptSig = JSON.stringify(state.optionalModels || []);
            let anyDone = false;
            for (const pm of stillPending) {
              try {
                const r = await fetch(`/api/portal/reviews/${encodeURIComponent(paipuId)}?model=${encodeURIComponent(pm.id)}&bg=1`, { cache: 'no-store' });
                const d = await r.json().catch(() => null);
                if (myLoadSeq !== activeLoadSeq || state.paipuId !== paipuId) return;
                if (d && d.ok) {
                  if (Array.isArray(d.optional_models) && d.optional_models.length) {
                    state.optionalModels = d.optional_models;
                  }
                  if (d.reviewed && d.review) {
                    anyDone = true;
                    const avail = Array.isArray(state.review.available_models) ? [...state.review.available_models] : [state.review.model_version];
                    if (!avail.includes(pm.id)) avail.push(pm.id);
                    state.review.available_models = avail;
                    state.companionReviews[pm.id] = d.review;
                    Object.values(state.companionReviews).forEach((cr) => {
                      if (cr && Array.isArray(cr.available_models) && !cr.available_models.includes(pm.id)) {
                        cr.available_models = [...cr.available_models, pm.id];
                      }
                    });
                    invalidateClientCacheForPaipu(paipuId);
                    putCachedReviewData(buildReviewApiUrl(paipuId, pm.id), d);
                    showToast(extraCopy.done(shortModelLabel(pm.id) || pm.label || pm.id));
                  }
                }
              } catch (_) {}
            }
            const nextOptSig = JSON.stringify(state.optionalModels || []);
            if (anyDone || nextOptSig !== prevOptSig) {
              render();
            }
            if ((state.optionalModels || []).some((m) => m && (m.status === 'queued' || m.status === 'running'))) {
              ensureExtraModelsPolling();
            }
          }, document.hidden ? 8000 : 3000);
        }

        async function requestExtraModel(modelId) {
          const mid = String(modelId || '').trim().toLowerCase();
          if (!mid || state.extraBusyIds[mid]) return;
          state.extraBusyIds[mid] = true;
          render();
          try {
            const resp = await fetch(`/api/portal/reviews/${encodeURIComponent(paipuId)}/request`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ model_version: mid }),
            });
            const res = await resp.json().catch(() => null);
            if (myLoadSeq !== activeLoadSeq || state.paipuId !== paipuId) return;
            if (!resp.ok || !res || !res.ok) {
              showToast((res && res.error) || `HTTP ${resp.status}`, true);
              return;
            }
            if (Array.isArray(res.optional_models)) {
              state.optionalModels = res.optional_models;
            }
            if (Array.isArray(res.available_models) && res.available_models.length) {
              state.review.available_models = res.available_models;
            }
            invalidateClientCacheForPaipu(paipuId);
            if (res.already_reviewed || res.status === 'done') {
              state.extraPopOpen = false;
              const u = new URL(window.location.href);
              u.searchParams.set('seat', String(state.seat));
              u.searchParams.set('round', String(state.roundIdx));
              u.searchParams.set('step', String(state.eventIdx));
              u.searchParams.set('model', mid);
              window.history.replaceState(window.history.state, '', u.pathname + u.search);
              loadReviewViewer(paipuId);
              return;
            }
            showToast(extraCopy.started(shortModelLabel(mid) || mid));
            ensureExtraModelsPolling();
          } catch (err) {
            showToast((err && err.message) || 'Request failed', true);
          } finally {
            delete state.extraBusyIds[mid];
            render();
          }
        }

        if ((state.optionalModels || []).some((m) => m && (m.status === 'queued' || m.status === 'running'))) {
          ensureExtraModelsPolling();
        }

        function seatDecisionsForRound(rIdx) {
          const rnd = (state.review.rounds || [])[rIdx];
          if (!rnd) return [];
          return (rnd.decisions || []).filter((d) => Number(d.seat) === state.seat);
        }

        function roundEventsFor(revObj, rIdx) {
          const rnd = ((revObj && revObj.rounds) || [])[rIdx];
          return (rnd && rnd.events) || [];
        }

        function roundEvents(rIdx) {
          return roundEventsFor(state.review, rIdx);
        }

        function normActionKey(act) {
          const s = String(act || '').trim();
          if (!s) return '';
          const low = s.toLowerCase();
          if (low === 'pass' || low === 'none' || low === 'skip') return 'skip';
          if (low === 'ryukyoku' || low === 'kyushu') return 'kyushu';
          if (low === 'reach' || low === 'riichi') return 'riichi';
          if (low.startsWith('reach:')) return `riichi:${s.slice(6).trim()}`;
          if (low.startsWith('riichi:')) return `riichi:${s.slice(7).trim()}`;
          return s;
        }

        function parseMeldTiles(rest) {
          const clean = String(rest || '').trim().replace(/5mr/gi, '0m').replace(/5pr/gi, '0p').replace(/5sr/gi, '0s');
          if (!clean) return null;
          const toks = clean.match(/(?:[0-9][mps]|[ESWNPFC])/g);
          return (toks && toks.join('') === clean) ? toks : null;
        }
        function tileBaseCode(t) {
          if (!t) return '';
          return t[0] === '0' ? `5${t[1]}` : t;
        }
        function sortMeldTiles(toks) {
          const rankKey = (t) => {
            if (!t) return '';
            const c0 = t[0];
            if (c0 === '0') return `${t[1]}5_0`;
            if (c0 >= '1' && c0 <= '9') return `${t[1]}${c0}_1`;
            return `z_${t}`;
          };
          return [...toks].sort((x, y) => rankKey(x).localeCompare(rankKey(y)));
        }
        function tileMultisetSubset(small, big, { ignoreRed = false } = {}) {
          const pool = big.map((t) => (ignoreRed ? tileBaseCode(t) : t));
          for (const raw of small) {
            const want = ignoreRed ? tileBaseCode(raw) : raw;
            const i = pool.indexOf(want);
            if (i < 0) return false;
            pool.splice(i, 1);
          }
          return true;
        }
        function meldActionsMatch(kind, restA, restB, triggerPai = '') {
          const ta = parseMeldTiles(restA);
          const tb = parseMeldTiles(restB);
          if (!ta || !tb) return false;
          const trigClean = String(triggerPai || '').trim().replace(/5mr/gi, '0m').replace(/5pr/gi, '0p').replace(/5sr/gi, '0s');
          const ea = (ta.length === 2 && trigClean) ? sortMeldTiles([...ta, trigClean]) : sortMeldTiles(ta);
          const eb = (tb.length === 2 && trigClean) ? sortMeldTiles([...tb, trigClean]) : sortMeldTiles(tb);
          if (ea.length === eb.length) {
            if (ea.join('') === eb.join('')) return true;
            // If 2-tile consumed chi has no 5/0 tile (e.g. chi:4p6p called on 5p/0p), called tile's red flag may differ between engines
            if (kind === 'chi' && ta.length !== tb.length) {
              const sm = ta.length === 2 ? ta : tb;
              const smHasFive = sm.some((t) => tileBaseCode(t)[0] === '5');
              if (!smHasFive && ea.map(tileBaseCode).join('') === eb.map(tileBaseCode).join('')) return true;
            }
            return false;
          }
          if ((ta.length === 2 && tb.length === 3) || (ta.length === 3 && tb.length === 2)) {
            const sm = ta.length === 2 ? ta : tb;
            const lg = ta.length === 3 ? ta : tb;
            if (tileMultisetSubset(sm, lg, { ignoreRed: false })) return true;
            if (kind === 'chi') {
              const smHasFive = sm.some((t) => tileBaseCode(t)[0] === '5');
              if (!smHasFive && tileMultisetSubset(sm, lg, { ignoreRed: true })) return true;
            }
            return false;
          }
          if (kind === 'pon' && (ta.length === 1 || tb.length === 1)) {
            const baseA = tileBaseCode(ta[0]);
            const baseB = tileBaseCode(tb[0]);
            return Boolean(baseA && baseA === baseB);
          }
          return false;
        }

        function actionsMatch(a, b, triggerPai = '') {
          const ka = normActionKey(a);
          const kb = normActionKey(b);
          if (!ka || !kb) return false;
          if (ka === kb) return true;
          if ((ka === 'riichi' && kb.startsWith('riichi:')) || (kb === 'riichi' && ka.startsWith('riichi:'))) return true;
          if ((ka === 'pon' && kb.startsWith('pon:')) || (kb === 'pon' && ka.startsWith('pon:'))) return true;
          if ((ka === 'chi' && kb.startsWith('chi:')) || (kb === 'chi' && ka.startsWith('chi:'))) return true;
          if (ka.startsWith('chi:') && kb.startsWith('chi:')) {
            return meldActionsMatch('chi', ka.slice(4), kb.slice(4), triggerPai);
          }
          if (ka.startsWith('pon:') && kb.startsWith('pon:')) {
            return meldActionsMatch('pon', ka.slice(4), kb.slice(4), triggerPai);
          }
          const isKanA = /^(kan|ankan|kakan|daiminkan)(:|$)/i.test(ka);
          const isKanB = /^(kan|ankan|kakan|daiminkan)(:|$)/i.test(kb);
          if (isKanA && isKanB) {
            const ta = ka.includes(':') ? ka.split(':')[1] : '';
            const tb = kb.includes(':') ? kb.split(':')[1] : '';
            return !ta || !tb || tileBaseCode(ta) === tileBaseCode(tb);
          }
          return false;
        }

        function findDecisionEventIdxFor(revObj, rIdx, dec) {
          const evs = roundEventsFor(revObj, rIdx);
          if (!dec || !evs.length) return Number(dec?.step_idx || 0);
          if (dec.trigger_event_idx != null && Number.isFinite(Number(dec.trigger_event_idx))) {
            return Math.max(1, Math.min(evs.length, Number(dec.trigger_event_idx) + 1));
          }
          const rawIdx = Math.max(0, Math.min(evs.length, Number(dec.step_idx || 0)));
          const seat = Number(dec.seat ?? -1);
          const cat = String(dec.category || 'discard');
          const targetTile = actionTileCode(dec.actual);

          if (cat === 'discard' || cat === 'riichi' || cat === 'kita') {
            // Check if rawIdx already points right at this seat's dahai/kita (with tsumo already in 0..rawIdx-1)
            const evAt = evs[rawIdx];
            if (
              evAt &&
              Number(evAt.actor) === seat &&
              (evAt.type === 'dahai' || evAt.type === 'nukidora' || evAt.type === 'kita')
            ) {
              return rawIdx;
            }
            // If rawIdx points at 'reach' or 'tsumo' by this seat, advance to the matching dahai right after
            for (let j = rawIdx; j < Math.min(evs.length, rawIdx + 5); j++) {
              const e = evs[j];
              if (e && Number(e.actor) === seat && (e.type === 'dahai' || e.type === 'nukidora' || e.type === 'kita')) {
                return j;
              }
            }
            // Match by turn count (or closest matching tile discard by this seat)
            let tCount = 0;
            let turnMatch = -1;
            let bestTileMatch = -1;
            let bestTileDist = 99999;
            for (let i = 0; i < evs.length; i++) {
              const e = evs[i];
              if (!e) continue;
              if (e.type === 'tsumo' && Number(e.actor) === seat) {
                tCount += 1;
              } else if (Number(e.actor) === seat && (e.type === 'dahai' || e.type === 'nukidora' || e.type === 'kita')) {
                if (tCount === Number(dec.turn || 0) && turnMatch < 0) {
                  turnMatch = i;
                }
                if (targetTile && e.pai === targetTile) {
                  const dist = Math.abs(i - rawIdx);
                  if (dist < bestTileDist) {
                    bestTileDist = dist;
                    bestTileMatch = i;
                  }
                }
              }
            }
            if (turnMatch >= 0) return turnMatch;
            if (bestTileMatch >= 0) return bestTileMatch;
          }
          return rawIdx;
        }

        function findDecisionEventIdx(rIdx, dec) {
          return findDecisionEventIdxFor(state.review, rIdx, dec);
        }

        function findCompanionRoundIdx(otherRev, primaryRnd, primaryIdx) {
          const oRounds = (otherRev && otherRev.rounds) || [];
          if (!oRounds.length || !primaryRnd) return -1;
          const direct = oRounds[primaryIdx];
          if (direct && Number(direct.round_no) === Number(primaryRnd.round_no) && Number(direct.honba || 0) === Number(primaryRnd.honba || 0)) {
            return primaryIdx;
          }
          const byKey = oRounds.findIndex(
            (r) => Number(r.round_no) === Number(primaryRnd.round_no) && Number(r.honba || 0) === Number(primaryRnd.honba || 0)
          );
          if (byKey >= 0) return byKey;
          return primaryIdx < oRounds.length ? primaryIdx : -1;
        }

        function findDecisionInReview(targetRev, primaryRnd, primaryRoundIdx, curDec) {
          if (!targetRev || !primaryRnd || !curDec) return null;
          const oRoundIdx = findCompanionRoundIdx(targetRev, primaryRnd, primaryRoundIdx);
          if (oRoundIdx < 0) return null;
          const oRound = targetRev.rounds[oRoundIdx];
          const seat = Number(curDec.seat ?? state.seat);
          const oDecs = (oRound.decisions || []).filter((d) => Number(d.seat) === seat);
          if (!oDecs.length) return null;

          const curEvIdx = findDecisionEventIdx(primaryRoundIdx, curDec);
          const isReact = (d) => Boolean(d.trigger_event_idx != null || normActionKey(d.actual) === 'skip');
          const curReact = isReact(curDec);

          let best = null;
          let bestScore = -1;
          for (const od of oDecs) {
            const oEvIdx = findDecisionEventIdxFor(targetRev, oRoundIdx, od);
            const dist = Math.abs(oEvIdx - curEvIdx);
            const sameAct = actionsMatch(od.actual, curDec.actual);
            const sameTurn = Number(od.turn || 0) === Number(curDec.turn || 0);
            const sameReact = isReact(od) === curReact;

            let sc = -1;
            if (dist === 0) {
              sc = sameAct ? 100 : (sameReact ? 85 : 70);
            } else if (dist <= 2 && sameAct && sameTurn) {
              sc = 92 - dist;
            } else if (dist <= 2 && sameAct && sameReact) {
              sc = 82 - dist;
            } else if (dist <= 5 && sameAct && sameTurn && sameReact) {
              sc = 72 - dist;
            }
            if (sc > bestScore) {
              bestScore = sc;
              best = od;
            }
          }
          return bestScore >= 65 ? best : null;
        }

        function findCompanionDecision(primaryRnd, primaryRoundIdx, curDec) {
          return findDecisionInReview(state.otherReview, primaryRnd, primaryRoundIdx, curDec);
        }

        let consensusCache = { key: '', data: null };
        function getConsensusData() {
          const rev = state.review;
          if (!rev) return null;
          const primaryMv = String(rev.model_version || state.modelVersion || '').trim();
          const compMvs = orderedAvailableCompanions(rev);
          const loadedComps = [];
          for (const mv of compMvs) {
            const cRev = (mv === state.otherModelVersion && state.otherReview)
              ? state.otherReview
              : (state.companionReviews[mv] || null);
            if (cRev && Array.isArray(cRev.rounds)) {
              loadedComps.push({ mv, rev: cRev });
            }
          }
          if (!loadedComps.length) return null;
          const cacheKey = `${primaryMv}|${loadedComps.map((c) => c.mv).join(',')}`;
          if (consensusCache.key === cacheKey && consensusCache.data) {
            return consensusCache.data;
          }
          const isBadSev = (s) => s === 'bad' || s === 'major' || s === 'critical';
          const isMajSev = (s) => s === 'major' || s === 'critical';
          const isBestPick = (d) => {
            if (!d) return false;
            if (d.severity === 'bad' || d.severity === 'major' || d.severity === 'critical' || d.severity === 'minor') return false;
            const rk = Number(d.actual_rank || 0);
            if (rk === 1) return true;
            if (rk > 1) return false;
            return d.severity === 'match' || actionsMatch(d.actual, d.best);
          };
          const pnum = (rev.seats && rev.seats.length) || 4;
          const totalModels = 1 + loadedComps.length;
          const primaryLabel = modelShortDisplay(primaryMv);
          const modelLabels = [primaryLabel, ...loadedComps.map((c) => modelShortDisplay(c.mv))];
          const bySeat = Array.from({ length: pnum }, () => ({
            decisions: 0,
            commonBad: 0,
            commonMajor: 0,
            rate: null,
            items: [],
            uniqueBestItems: [],
          }));
          const commonSet = new Set();
          const badCountByKey = new Map();
          const uniqueBestMap = new Map();

          const roundsArr = rev.rounds || [];
          for (let rIdx = 0; rIdx < roundsArr.length; rIdx++) {
            const rnd = roundsArr[rIdx];
            const decsBySeat = Array.from({ length: pnum }, () => []);
            (rnd.decisions || []).forEach((d) => {
              const s = Number(d.seat);
              if (s >= 0 && s < pnum) decsBySeat[s].push(d);
            });
            for (let s = 0; s < pnum; s++) {
              const sDecs = decsBySeat[s];
              const seatBucket = bySeat[s];
              for (let dIdx = 0; dIdx < sDecs.length; dIdx++) {
                const d = sDecs[dIdx];
                seatBucket.decisions += 1;
                const key = `${s}:${rIdx}:${dIdx}`;
                if (isBadSev(d.severity)) {
                  let badCnt = 1;
                  let majCnt = isMajSev(d.severity) ? 1 : 0;
                  for (let ci = 0; ci < loadedComps.length; ci++) {
                    const od = findDecisionInReview(loadedComps[ci].rev, rnd, rIdx, d);
                    if (od && isBadSev(od.severity)) {
                      badCnt += 1;
                      if (isMajSev(od.severity)) majCnt += 1;
                    }
                  }
                  badCountByKey.set(key, badCnt);
                  if (badCnt === totalModels) {
                    commonSet.add(key);
                    seatBucket.commonBad += 1;
                    if (majCnt === totalModels) seatBucket.commonMajor += 1;
                    seatBucket.items.push({
                      rIdx,
                      dIdx,
                      roundNo: rnd.round_no,
                      honba: rnd.honba,
                      dec: d,
                      badCount: badCnt,
                      totalModels,
                    });
                  }
                } else if (isBestPick(d)) {
                  const otherBadList = [];
                  let maxOtherLoss = 0;
                  for (let ci = 0; ci < loadedComps.length; ci++) {
                    const comp = loadedComps[ci];
                    const od = findDecisionInReview(comp.rev, rnd, rIdx, d);
                    if (od && isBadSev(od.severity)) {
                      const oLoss = unifiedLossScore(od.norm_loss, od.ev_loss, {
                        mode: rev.mode,
                        modelVersion: comp.mv,
                        metricType: comp.rev.metric_type || '',
                      }) || 0;
                      if (oLoss > maxOtherLoss) maxOtherLoss = oLoss;
                      otherBadList.push({
                        mv: comp.mv,
                        label: modelShortDisplay(comp.mv),
                        severity: od.severity,
                        best: od.best,
                        norm_loss: od.norm_loss,
                        ev_loss: od.ev_loss,
                        lossScore: oLoss,
                      });
                    }
                  }
                  if (otherBadList.length > 0) {
                    const uInfo = {
                      rIdx,
                      dIdx,
                      roundNo: rnd.round_no,
                      honba: rnd.honba,
                      dec: d,
                      otherBadList,
                      totalOthers: loadedComps.length,
                      maxOtherLoss,
                    };
                    uniqueBestMap.set(key, uInfo);
                    seatBucket.uniqueBestItems.push(uInfo);
                  }
                }
              }
            }
          }
          for (let s = 0; s < pnum; s++) {
            const b = bySeat[s];
            b.rate = b.decisions > 0 ? (b.commonBad / b.decisions) * 100 : null;
          }
          const result = {
            modelCount: totalModels,
            primaryLabel,
            modelLabels,
            bySeat,
            commonSet,
            badCountByKey,
            uniqueBestMap,
          };
          consensusCache = { key: cacheKey, data: result };
          return result;
        }

        function swapToLoadedModel(targetMv) {
          const mv = String(targetMv || '').trim();
          const mvLow = mv.toLowerCase();
          let nextRev = (mvLow === String(state.otherModelVersion || '').toLowerCase() && state.otherReview)
            ? state.otherReview
            : (state.companionReviews[mv] || null);
          let matchedKey = mv;
          if (!nextRev && state.companionReviews) {
            for (const [ck, cv] of Object.entries(state.companionReviews)) {
              if (cv && String(ck || '').trim().toLowerCase() === mvLow) {
                nextRev = cv;
                matchedKey = ck;
                break;
              }
            }
          }
          if (!nextRev) return false;
          const prevRnd = (state.review.rounds || [])[state.roundIdx] || null;
          const prevEvIdx = state.eventIdx;
          const prevMv = state.modelVersion || String(state.review.model_version || '');
          const prevAvail = Array.isArray(state.review.available_models) ? state.review.available_models : [];
          if (prevMv) state.companionReviews[prevMv] = state.review;
          delete state.companionReviews[matchedKey];
          delete state.companionReviews[mv];
          if (prevAvail.length && Array.isArray(nextRev.available_models)) {
            const merged = [...new Set([...nextRev.available_models, ...prevAvail])];
            nextRev.available_models = merged;
          }
          state.review = nextRev;
          state.modelVersion = mv || String(nextRev.model_version || '');
          if (state.hiddenCompareModels && state.hiddenCompareModels.has(mvLow)) {
            state.hiddenCompareModels.delete(mvLow);
            saveHiddenCompareModels();
          }
          const visibleComps = orderedAvailableCompanions(state.review).filter((m) => !isCompareModelHidden(m));
          const nextOtherMv = visibleComps[0] || companionModelFor(state.review);
          state.otherModelVersion = nextOtherMv || prevMv;
          state.otherReview = state.companionReviews[state.otherModelVersion] || null;

          const newRIdx = findCompanionRoundIdx(state.review, prevRnd, state.roundIdx);
          state.roundIdx = newRIdx >= 0 ? newRIdx : Math.min(state.roundIdx, Math.max(0, (state.review.rounds || []).length - 1));
          const evs = roundEvents(state.roundIdx);
          state.eventIdx = Math.max(0, Math.min(evs.length, prevEvIdx));
          const decs = seatDecisionsForRound(state.roundIdx);
          let matched = -1;
          for (let i = decs.length - 1; i >= 0; i--) {
            if (findDecisionEventIdx(state.roundIdx, decs[i]) === state.eventIdx) {
              matched = i;
              break;
            }
          }
          if (matched >= 0) {
            state.decIdx = matched;
          } else {
            let nearest = 0;
            let bestDist = 99999;
            decs.forEach((d, i) => {
              const dist = Math.abs(findDecisionEventIdx(state.roundIdx, d) - state.eventIdx);
              if (dist < bestDist) {
                bestDist = dist;
                nearest = i;
              }
            });
            state.decIdx = nearest;
          }
          const keepQuizReveal = Boolean(state.quizMode && state.quizRevealed);
          if (!keepQuizReveal) {
            state.quizRevealed = false;
            state.quizPick = '';
            state.quizPickIsDrawn = null;
          }
          state.showRoundResult = false;
          const preserveEdit = Boolean(state.editMode || countActiveEdits(state.edits) > 0);
          let needEvalSwitchedModel = false;
          if (preserveEdit) {
            const targetKey = String(state.modelVersion || '').trim().toLowerCase();
            const cached = state.editResultsByModel ? state.editResultsByModel[targetKey] : null;
            if (
              cached &&
              cached.ok &&
              cached.round_idx === state.roundIdx &&
              cached.step_idx === state.eventIdx &&
              cached.seat === state.seat
            ) {
              state.editResult = cached;
              state.editError = '';
              state.editLoading = false;
            } else {
              state.editResult = null;
              if (countActiveEdits(state.edits) > 0) {
                needEvalSwitchedModel = true;
              }
            }
          } else {
            resetBoardEdit();
          }
          syncUrl();
          ensureCompanionReviewLoaded();
          render();
          if (needEvalSwitchedModel) {
            const swDecs = seatDecisionsForRound(state.roundIdx);
            const swCurDec = swDecs[state.decIdx] || swDecs[0] || { seat: state.seat };
            void submitBoardEdit(swCurDec, null, { onlyPrimary: true });
          }
          reportReviewView({
            paipuId,
            mode: String(state.review.mode || ''),
            modelVersion: state.modelVersion,
            seat: state.seat,
            roundIdx: state.roundIdx,
            stepIdx: state.eventIdx,
            lang,
            reviewed: true,
            quiz: isEmbedQuiz,
            via: 'model_switch',
          });
          return true;
        }

        function swapToCompanionReview() {
          const visibleComps = orderedAvailableCompanions(state.review).filter((m) => !isCompareModelHidden(m));
          const target = (state.otherModelVersion && !isCompareModelHidden(state.otherModelVersion))
            ? state.otherModelVersion
            : (visibleComps[0] || '');
          if (!target) return false;
          return swapToLoadedModel(target);
        }

        function emptyBoardEdits() {
          return { hand: [], rivers: [], dora: [], melds: [], scores: null, honba: null, kyotaku: null };
        }

        function cloneBoardEdits(ed) {
          const src = ed || emptyBoardEdits();
          return {
            hand: (src.hand || []).map((x) => ({ ...x })),
            rivers: (src.rivers || []).map((x) => ({ ...x })),
            dora: (src.dora || []).map((x) => ({ ...x })),
            melds: (src.melds || []).map((x) => ({ ...x })),
            scores: Array.isArray(src.scores) ? [...src.scores] : null,
            honba: src.honba != null ? Number(src.honba) : null,
            kyotaku: src.kyotaku != null ? Number(src.kyotaku) : null,
          };
        }

        function countActiveEdits(ed = state.edits) {
          if (!ed) return 0;
          return (
            (ed.hand ? ed.hand.length : 0) +
            (ed.rivers ? ed.rivers.length : 0) +
            (ed.dora ? ed.dora.length : 0) +
            (ed.melds ? ed.melds.length : 0) +
            (Array.isArray(ed.scores) ? 1 : 0) +
            (ed.honba != null ? 1 : 0) +
            (ed.kyotaku != null ? 1 : 0)
          );
        }

        function resetBoardEdit({ keepMode = false } = {}) {
          if (!keepMode) state.editMode = false;
          state.editTarget = null;
          state.editPickerFocusTile = null;
          state.edits = emptyBoardEdits();
          state.editScoresOpen = false;
          state.editShowAllCands = false;
          state.editLoading = false;
          state.editError = '';
          state.editResult = null;
          state.editResultsByModel = {};
          state.editLoadingModels = {};
          state.editReqSeq += 1;
        }

        async function submitBoardEdit(curDec, prevEditsSnapshot = null, opts = {}) {
          state.editTarget = null;
          state.editPickerFocusTile = null;
          if (countActiveEdits(state.edits) === 0) {
            state.editReqSeq += 1;
            state.editLoading = false;
            state.editError = '';
            state.editResult = null;
            state.editResultsByModel = {};
            state.editLoadingModels = {};
            render();
            return;
          }
          if (!curDec) return;
          const reqSeq = ++state.editReqSeq;
          const reqRound = state.roundIdx;
          const reqStep = state.eventIdx;
          const reqSeat = state.seat;
          const primaryMv = String(state.review?.model_version || state.modelVersion || '');
          const primaryKey = primaryMv.trim().toLowerCase();
          const payloadEdits = cloneBoardEdits(state.edits);
          const preserveOtherCache = Boolean(opts && opts.onlyPrimary);
          if (!preserveOtherCache) {
            state.editResultsByModel = {};
          }
          state.editLoadingModels = { [primaryKey]: true };
          state.editLoading = true;
          state.editError = '';
          render();

          const runOneModelWhatIf = async (mv) => {
            const resp = await fetch(`/api/portal/reviews/${encodeURIComponent(paipuId)}/whatif`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                round_idx: reqRound,
                step_idx: reqStep,
                seat: reqSeat,
                edits: payloadEdits,
                model_version: String(mv || ''),
              }),
            });
            const resData = await resp.json();
            return { resp, resData };
          };

          try {
            const { resp, resData } = await runOneModelWhatIf(primaryMv);
            if (reqSeq !== state.editReqSeq || state.roundIdx !== reqRound || state.seat !== reqSeat || state.eventIdx !== reqStep) {
              return;
            }
            delete state.editLoadingModels[primaryKey];
            state.editLoading = false;
            if (!resp.ok || !resData.ok) {
              if (prevEditsSnapshot) state.edits = cloneBoardEdits(prevEditsSnapshot);
              state.editError = resData.error || `HTTP ${resp.status}`;
              render();
              return;
            }
            const wrapped = { ...resData, round_idx: reqRound, step_idx: reqStep, seat: reqSeat };
            state.editResultsByModel[primaryKey] = wrapped;
            if (String(state.modelVersion || state.review?.model_version || '').trim().toLowerCase() === primaryKey) {
              state.editResult = wrapped;
            }
            state.editError = '';

            // Collect visible comparison models to evaluate together for Multi-AI What-If
            const compMvs = [];
            if (state.compareModels && !preserveOtherCache) {
              const seen = new Set([primaryKey]);
              const availList = Array.isArray(state.review?.available_models) ? state.review.available_models : [];
              const extraKeys = Object.keys(state.companionReviews || {});
              for (const mv of [...availList, ...extraKeys]) {
                const low = String(mv || '').trim().toLowerCase();
                if (!low || seen.has(low) || isCompareModelHidden(mv)) continue;
                seen.add(low);
                compMvs.push(String(mv));
              }
            }
            for (const cmv of compMvs) {
              state.editLoadingModels[cmv.trim().toLowerCase()] = true;
            }
            render();

            // Evaluate companion models sequentially so WebGPU/WASM memory stays smooth
            for (const cmv of compMvs) {
              const cKey = cmv.trim().toLowerCase();
              if (reqSeq !== state.editReqSeq || state.roundIdx !== reqRound || state.seat !== reqSeat || state.eventIdx !== reqStep) {
                return;
              }
              try {
                const { resp: cResp, resData: cData } = await runOneModelWhatIf(cmv);
                if (reqSeq !== state.editReqSeq || state.roundIdx !== reqRound || state.seat !== reqSeat || state.eventIdx !== reqStep) {
                  return;
                }
                delete state.editLoadingModels[cKey];
                if (cResp.ok && cData && cData.ok) {
                  const cWrapped = { ...cData, round_idx: reqRound, step_idx: reqStep, seat: reqSeat };
                  state.editResultsByModel[cKey] = cWrapped;
                  if (String(state.modelVersion || state.review?.model_version || '').trim().toLowerCase() === cKey) {
                    state.editResult = cWrapped;
                  }
                }
              } catch (_) {
                delete state.editLoadingModels[cKey];
              }
              render();
            }
          } catch (err) {
            if (reqSeq !== state.editReqSeq || state.roundIdx !== reqRound || state.seat !== reqSeat || state.eventIdx !== reqStep) {
              return;
            }
            delete state.editLoadingModels[primaryKey];
            state.editLoading = false;
            if (prevEditsSnapshot) state.edits = cloneBoardEdits(prevEditsSnapshot);
            const editFailMsg = lang === 'ja'
              ? '局面編集の推論リクエストに失敗しました'
              : (lang === 'en'
                ? 'Board edit inference request failed'
                : (lang === 'zh-tw' ? '局面編輯推論請求失敗' : '국면 편집 추론 요청 실패'));
            state.editError = err && err.message ? err.message : editFailMsg;
            render();
          }
        }

        function rawMyTurnStopsForRound(rIdx, seatOverride) {
          const evs = roundEvents(rIdx);
          if (!evs.length) return [];
          const outStartIdx = findOutcomeStartIdx(evs);
          const povSeat = Number(seatOverride != null ? seatOverride : state.seat);
          const stops = [];
          for (let k = 1; k < outStartIdx; k++) {
            const ev = evs[k];
            if (!ev) continue;
            const t = ev.type;
            if ((t === 'tsumo' || t === 'chi' || t === 'pon') && Number(ev.actor ?? -1) === povSeat) {
              const pos = k + 1;
              if (pos <= outStartIdx && (!stops.length || stops[stops.length - 1] < pos)) {
                stops.push(pos);
              }
            }
          }
          return stops;
        }

        function setDecIdx(rIdx, dIdx, { preserveQuiz = false } = {}) {
          resetBoardEdit();
          state.showRoundResult = false;
          state.showGameSummary = false;
          state._preResultEventIdx = null;
          const rounds = state.review.rounds || [];
          state.roundIdx = Math.max(0, Math.min(rounds.length - 1, rIdx));
          const decs = seatDecisionsForRound(state.roundIdx);
          if (decs.length > 0) {
            state.decIdx = Math.max(0, Math.min(decs.length - 1, dIdx));
            state.eventIdx = findDecisionEventIdx(state.roundIdx, decs[state.decIdx]);
          } else {
            state.decIdx = 0;
            const rawStops = rawMyTurnStopsForRound(state.roundIdx);
            if (rawStops.length > 0) {
              const pick = Math.max(0, Math.min(rawStops.length - 1, dIdx));
              state.eventIdx = rawStops[pick];
            } else {
              const evs = roundEvents(state.roundIdx);
              let initIdx = Math.min(evs.length, 1);
              if (evs[initIdx] && evs[initIdx].type === 'tsumo') initIdx += 1;
              state.eventIdx = Math.min(evs.length, initIdx);
            }
          }
          state.showRoundResult = false;
          if (!preserveQuiz) {
            state.quizRevealed = false;
            state.quizAnswered = false;
            state.quizPick = '';
            state.quizPickAction = '';
            state.quizPickIsDrawn = null;
            state.quizGradeResult = null;
          }
        }

        function switchSeatKeepingStep(newSeat) {
          if (isEmbedQuiz) return;
          const prevEventIdx = state.eventIdx;
          const keepResult = state.showRoundResult;
          const keepSummary = state.showGameSummary;
          const keepPreResult = state._preResultEventIdx;
          resetBoardEdit();
          state.seat = newSeat;
          const evs = roundEvents(state.roundIdx);
          const clampedEv = Math.max(0, Math.min(evs.length, prevEventIdx));
          state.eventIdx = clampedEv;
          const decs = seatDecisionsForRound(state.roundIdx);
          if (decs.length > 0) {
            let matchIdx = -1;
            for (let i = decs.length - 1; i >= 0; i--) {
              if (findDecisionEventIdx(state.roundIdx, decs[i]) <= clampedEv) {
                matchIdx = i;
                break;
              }
            }
            state.decIdx = matchIdx >= 0 ? matchIdx : 0;
          } else {
            state.decIdx = 0;
          }
          state.showRoundResult = keepResult;
          state.showGameSummary = keepSummary;
          state._preResultEventIdx = keepPreResult;
          state.quizRevealed = false;
          state.quizAnswered = false;
          state.quizPick = '';
          state.quizPickAction = '';
          state.quizPickIsDrawn = null;
          state.quizGradeResult = null;
        }

        // Initialize from ?step=...
        const initPreserveQuiz = Boolean(isEmbedQuiz && opts && opts.quizSavedResult);
        if (state.stepParam !== null && state.stepParam > 0) {
          const decs = seatDecisionsForRound(state.roundIdx);
          const found = decs.findIndex((d) => Number(d.step_idx) === state.stepParam);
          if (found >= 0) {
            setDecIdx(state.roundIdx, found, { preserveQuiz: initPreserveQuiz });
          } else {
            state.eventIdx = Math.max(0, Math.min(roundEvents(state.roundIdx).length, state.stepParam));
            const nearest = decs.findIndex((d) => Number(d.step_idx) >= state.eventIdx);
            state.decIdx = nearest >= 0 ? nearest : Math.max(0, decs.length - 1);
          }
        } else {
          setDecIdx(state.roundIdx, 0, { preserveQuiz: initPreserveQuiz });
        }

        function allBlundersForSeat() {
          const out = [];
          (state.review.rounds || []).forEach((rnd, rIdx) => {
            const decs = (rnd.decisions || []).filter((d) => Number(d.seat) === state.seat);
            decs.forEach((d, dIdx) => {
              if (d.severity === 'bad' || d.severity === 'major' || d.severity === 'critical') {
                out.push({ rIdx, dIdx, roundNo: rnd.round_no, honba: rnd.honba, dec: d });
              }
            });
          });
          return out;
        }

        function syncUrl() {
          if (isEmbedQuiz) return;
          const u = new URL(window.location.href);
          u.searchParams.delete('player');
          if (!u.pathname.includes('/review/')) {
            u.searchParams.set('review', String(paipuId));
          }
          u.searchParams.set('seat', String(state.seat));
          u.searchParams.set('round', String(state.roundIdx));
          u.searchParams.set('step', String(state.eventIdx));
          if (state.modelVersion) u.searchParams.set('model', state.modelVersion);
          window.history.replaceState(window.history.state, '', u.pathname + u.search);
        }

        function findOutcomeStartIdx(evs) {
          if (!Array.isArray(evs) || !evs.length) return 0;
          const idx = evs.findIndex((e) => e && (e.type === 'hora' || e.type === 'ryukyoku' || e.type === 'end_kyoku'));
          return idx >= 0 ? idx : evs.length;
        }

        function openRoundResult() {
          const evs = roundEvents(state.roundIdx);
          const outIdx = findOutcomeStartIdx(evs);
          state._preResultEventIdx = Math.min(state.eventIdx, Math.max(1, outIdx));
          state._resultOpenedAt = Date.now();
          state.eventIdx = evs.length;
          state.showGameSummary = false;
          state.showRoundResult = true;
          syncUrl();
          render();
        }

        function closeRoundResultToLastPlay() {
          const evs = roundEvents(state.roundIdx);
          const outIdx = findOutcomeStartIdx(evs);
          state.showRoundResult = false;
          state.showGameSummary = false;
          if (state._preResultEventIdx != null && state._preResultEventIdx > 0 && state._preResultEventIdx <= outIdx) {
            state.eventIdx = state._preResultEventIdx;
          } else {
            state.eventIdx = Math.max(1, outIdx);
          }
          state._preResultEventIdx = null;
          syncUrl();
          render();
        }

        function continueFromRoundResult() {
          state.showRoundResult = false;
          if (state.roundIdx + 1 < state.review.rounds.length) {
            state._preResultEventIdx = null;
            setDecIdx(state.roundIdx + 1, 0);
          } else {
            state.showGameSummary = true;
          }
          syncUrl();
          render();
        }

        function backFromGameSummary() {
          const roundsArr = Array.isArray(state.review?.rounds) ? state.review.rounds : [];
          const lastIdx = Math.max(0, roundsArr.length - 1);
          if (state.roundIdx !== lastIdx) {
            state.roundIdx = lastIdx;
            const lastDecs = seatDecisionsForRound(lastIdx);
            state.decIdx = Math.max(0, lastDecs.length - 1);
          }
          openRoundResult();
        }

        function closeGameSummary() {
          state.showGameSummary = false;
          state.showRoundResult = false;
          render();
        }

        function stepTurn(delta) {
          if (isEmbedQuiz) return;
          if (state.showGameSummary) {
            if (delta < 0) backFromGameSummary();
            return;
          }
          if (state.showRoundResult) {
            if (delta > 0) continueFromRoundResult();
            else closeRoundResultToLastPlay();
            return;
          }
          const decs = seatDecisionsForRound(state.roundIdx);
          if (decs.length === 0) {
            // Raw paipu replay (no AI decisions yet): step cleanly through state.seat's own turns!
            const rawStops = rawMyTurnStopsForRound(state.roundIdx);
            const curEv = state.eventIdx;
            if (delta > 0) {
              const nextEv = rawStops.find((pos) => pos > curEv);
              if (nextEv != null) {
                state.eventIdx = nextEv;
              } else {
                openRoundResult();
                return;
              }
            } else if (delta < 0) {
              let prevEv = -1;
              for (let i = rawStops.length - 1; i >= 0; i--) {
                if (rawStops[i] < curEv) {
                  prevEv = rawStops[i];
                  break;
                }
              }
              if (prevEv >= 0) {
                state.eventIdx = prevEv;
              } else if (state.roundIdx > 0) {
                const prevStops = rawMyTurnStopsForRound(state.roundIdx - 1);
                setDecIdx(state.roundIdx - 1, Math.max(0, prevStops.length - 1));
              }
            }
            syncUrl();
            render();
            return;
          }
          const next = state.decIdx + delta;
          if (next >= 0 && next < decs.length) {
            setDecIdx(state.roundIdx, next);
          } else if (delta > 0) {
            openRoundResult();
            return;
          } else if (delta < 0 && state.roundIdx > 0) {
            const prevDecs = seatDecisionsForRound(state.roundIdx - 1);
            setDecIdx(state.roundIdx - 1, Math.max(0, prevDecs.length - 1));
          }
          syncUrl();
          render();
        }

        function stepEvent(delta) {
          if (isEmbedQuiz) return;
          resetBoardEdit();
          if (state.showGameSummary) {
            if (delta < 0) backFromGameSummary();
            return;
          }
          if (state.showRoundResult) {
            if (delta > 0) continueFromRoundResult();
            else closeRoundResultToLastPlay();
            return;
          }
          const evs = roundEvents(state.roundIdx);
          if (!evs.length) {
            stepTurn(delta);
            return;
          }
          const outStartIdx = findOutcomeStartIdx(evs);
          const decs = seatDecisionsForRound(state.roundIdx);
          const reactionStops = new Set();
          for (let i = 0; i < decs.length; i++) {
            const d = decs[i];
            const isReact = d.trigger_event_idx != null || d.actual === 'skip' || d.best === 'ron' || d.actual === 'ron';
            if (isReact) {
              reactionStops.add(findDecisionEventIdx(state.roundIdx, d));
            }
          }
          const hasReactionAt = (pos) => reactionStops.has(pos);
          const buildStepStops = () => {
            const stops = [];
            const pushStop = (pos) => {
              if (pos >= 1 && pos <= outStartIdx && (!stops.length || stops[stops.length - 1] < pos)) {
                stops.push(pos);
              }
            };
            const addPostStepStops = (afterPos, prevStepEv = null) => {
              let p = afterPos;
              if (p < outStartIdx && hasReactionAt(p)) {
                pushStop(p);
              }
              while (p < outStartIdx && (evs[p].type === 'reach_accepted' || evs[p].type === 'dora')) {
                p += 1;
                if (p < outStartIdx && hasReactionAt(p)) {
                  pushStop(p);
                }
              }
              if (p < outStartIdx && evs[p].type === 'tsumo') {
                const isPreMyTsumoAfterOppDiscard =
                  prevStepEv &&
                  prevStepEv.type === 'dahai' &&
                  Number(prevStepEv.actor ?? -1) !== Number(state.seat) &&
                  Number(evs[p].actor ?? -1) === Number(state.seat);
                if (hasReactionAt(p) || isPreMyTsumoAfterOppDiscard) {
                  pushStop(p);
                }
                p += 1;
              }
              while (p < outStartIdx && !hasReactionAt(p) && (evs[p].type === 'reach_accepted' || evs[p].type === 'dora')) {
                p += 1;
              }
              pushStop(p);
            };
            if (outStartIdx >= 1) {
              addPostStepStops(1, null);
              for (let k = 1; k < outStartIdx; k++) {
                if (isStepEvent(evs[k])) {
                  addPostStepStops(k + 1, evs[k]);
                }
              }
            }
            return stops;
          };
          const stops = buildStepStops();
          let idx = state.eventIdx;
          if (delta > 0) {
            if (idx >= outStartIdx) {
              openRoundResult();
              return;
            }
            let nextStop = -1;
            for (let i = 0; i < stops.length; i++) {
              if (stops[i] > idx) {
                nextStop = stops[i];
                break;
              }
            }
            if (nextStop < 0) {
              openRoundResult();
              return;
            }
            state.eventIdx = nextStop;
          } else {
            let cur = idx;
            while (cur > 1 && evs[cur - 1]?.type === 'reach') {
              cur -= 1;
            }
            let prevStop = -1;
            for (let i = stops.length - 1; i >= 0; i--) {
              if (stops[i] < cur) {
                prevStop = stops[i];
                break;
              }
            }
            if (prevStop < 0) {
              if (state.roundIdx > 0) {
                const prevEvs = roundEvents(state.roundIdx - 1);
                state.roundIdx -= 1;
                state.eventIdx = prevEvs.length;
              }
            } else {
              state.eventIdx = prevStop;
            }
          }
          // Sync decIdx to matching or closest prior POV decision (prefer non-skip/last decision on shared step_idx)
          const curDecs = seatDecisionsForRound(state.roundIdx);
          let exact = -1;
          for (let i = curDecs.length - 1; i >= 0; i--) {
            if (findDecisionEventIdx(state.roundIdx, curDecs[i]) === state.eventIdx) {
              exact = i;
              break;
            }
          }
          if (exact >= 0) {
            state.decIdx = exact;
          } else {
            let prior = -1;
            for (let i = 0; i < curDecs.length; i++) {
              if (findDecisionEventIdx(state.roundIdx, curDecs[i]) <= state.eventIdx) prior = i;
            }
            if (prior >= 0) state.decIdx = prior;
          }
          state.quizRevealed = false;
          state.quizAnswered = false;
          state.showRoundResult = false;
          state.quizPick = '';
          state.quizPickAction = '';
          state.quizPickIsDrawn = null;
          state.quizGradeResult = null;
          syncUrl();
          render();
        }

        function stepRound(delta) {
          if (isEmbedQuiz) return;
          const nextR = state.roundIdx + delta;
          if (nextR >= 0 && nextR < state.review.rounds.length) {
            setDecIdx(nextR, 0);
            syncUrl();
            render();
          }
        }

        function isDecisionMismatch(d) {
          if (!d) return false;
          const rank = Number(d.actual_rank || 0);
          if (rank > 1) return true;
          if (rank === 1) {
            if (
              typeof d.actual_tsumogiri === 'boolean' &&
              typeof d.best_tsumogiri === 'boolean' &&
              String(d.actual || '') === String(d.best || '') &&
              d.actual_tsumogiri !== d.best_tsumogiri
            ) {
              return true;
            }
            return false;
          }
          const s = d.severity || 'match';
          if (s !== 'match' && s !== 'ok' && s !== 'best') return true;
          return Boolean(d.best && d.actual && String(d.actual) !== String(d.best));
        }

        function allMovesBySeverity(kind) {
          const matches = [];
          (state.review.rounds || []).forEach((rnd, rIdx) => {
            const decs = (rnd.decisions || []).filter((d) => Number(d.seat) === state.seat);
            decs.forEach((d, dIdx) => {
              const s = d.severity || 'match';
              if (
                (kind === 'major' && (s === 'major' || s === 'critical')) ||
                (kind === 'bad' && s === 'bad') ||
                (kind === 'minor' && (s === 'minor' || s === 'bad' || s === 'major' || s === 'critical')) ||
                (kind === 'mismatch' && isDecisionMismatch(d))
              ) {
                matches.push({ rIdx, dIdx, roundNo: rnd.round_no, honba: rnd.honba, dec: d });
              }
            });
          });
          return matches;
        }

        function jumpBySeverity(kind) {
          if (isEmbedQuiz) return;
          if (kind === 'common' || kind === 'unique' || kind === 'major' || kind === 'minor' || kind === 'mismatch') {
            jumpBlunder(1, { forceMode: kind });
            return;
          }
          const matches = allMovesBySeverity(kind);
          if (!matches.length) return;
          const curScore = state.roundIdx * 10000 + state.decIdx;
          const target = matches.find((m) => m.rIdx * 10000 + m.dIdx > curScore) || matches[0];
          setDecIdx(target.rIdx, target.dIdx);
          syncUrl();
          render();
        }

        function jumpBlunder(dir, { forceMode = '' } = {}) {
          if (isEmbedQuiz) return;
          const cons = getConsensusData();
          const hasCons = Boolean(cons && cons.modelCount >= 2);
          const rawMode = forceMode || state.blunderNavMode || 'all';
          const effMode = (rawMode === 'common' || rawMode === 'unique')
            ? (hasCons ? rawMode : 'all')
            : rawMode;
          const bls = effMode === 'common'
            ? ((cons.bySeat[state.seat] && cons.bySeat[state.seat].items) || [])
            : (effMode === 'unique'
              ? ((cons.bySeat[state.seat] && cons.bySeat[state.seat].uniqueBestItems) || [])
              : (effMode === 'major'
                ? allMovesBySeverity('major')
                : (effMode === 'minor'
                  ? allMovesBySeverity('minor')
                  : (effMode === 'mismatch'
                    ? allMovesBySeverity('mismatch')
                    : allBlundersForSeat()))));
          if (!bls.length) {
            if (effMode === 'common') {
              const noCommonMsg = lang === 'ja'
                ? `共通悪手がありません（${cons.modelCount}モデル基準）`
                : (lang === 'en'
                  ? `No consensus blunders (${cons.modelCount} models)`
                  : (lang === 'zh-tw'
                    ? `沒有共通惡手（${cons.modelCount} 模型基準）`
                    : `공통 악수가 없습니다 (${cons.modelCount}모델 기준)`));
              showToast(noCommonMsg);
            } else if (effMode === 'unique') {
              const pName = cons.primaryLabel || 'AI';
              const noUniqueMsg = lang === 'ja'
                ? `${pName}独自の最善手（他AI悪手）がありません`
                : (lang === 'en'
                  ? `No ${pName}-unique best moves (flagged as blunder by other AI)`
                  : (lang === 'zh-tw'
                    ? `沒有 ${pName} 獨有的最佳手（其他 AI 判為惡手）`
                    : `${pName}만의 수(타 AI 악수)가 없습니다`));
              showToast(noUniqueMsg);
            } else if (effMode === 'major') {
              showToast(lang === 'ja' ? '大悪手がありません' : (lang === 'en' ? 'No major blunders' : (lang === 'zh-tw' ? '沒有大惡手' : '대악수가 없습니다')));
            } else if (effMode === 'minor') {
              showToast(lang === 'ja' ? '不正確以上の手がありません' : (lang === 'en' ? 'No inaccuracies or worse' : (lang === 'zh-tw' ? '沒有疑問手以上的失誤' : '부정확 이상인 수가 없습니다')));
            } else if (effMode === 'mismatch') {
              showToast(lang === 'ja' ? '不一致の手がありません' : (lang === 'en' ? 'No AI mismatches' : (lang === 'zh-tw' ? '沒有與 AI 不一致的手' : 'AI와 불일치한 수가 없습니다')));
            } else {
              showToast(vtx.toastNoBlunders);
            }
            return;
          }
          const curScore = state.roundIdx * 10000 + state.decIdx;
          let target = null;
          if (dir > 0) {
            if (state.showGameSummary && !forceMode) return;
            target = bls.find((b) => b.rIdx * 10000 + b.dIdx > curScore) || null;
            if (!target) {
              if (!forceMode) {
                state.showRoundResult = false;
                state.miaiReportOpen = false;
                state.showGameSummary = true;
                syncUrl();
                render();
                return;
              }
              target = bls[0];
            }
          } else {
            if (state.showGameSummary && !forceMode) {
              target = bls[bls.length - 1];
            } else {
              for (let i = bls.length - 1; i >= 0; i--) {
                if (bls[i].rIdx * 10000 + bls[i].dIdx < curScore) {
                  target = bls[i];
                  break;
                }
              }
              if (!target) target = bls[bls.length - 1];
            }
          }
          setDecIdx(target.rIdx, target.dIdx);
          syncUrl();
          render();
        }

        function renderRiverHtml(riverArr, isLastSeat, { seatIdx = -1, isEdit = false, editTarget = null, riverEdits = [] } = {}) {
          if (!riverArr || !riverArr.length) return '';
          const rowDefs = [];
          rowDefs.push({ start: 0, slice: riverArr.slice(0, 6) });
          if (riverArr.length > 6) rowDefs.push({ start: 6, slice: riverArr.slice(6, 12) });
          if (riverArr.length > 12) rowDefs.push({ start: 12, slice: riverArr.slice(12) });
          const rows = rowDefs.map(({ start, slice }) => {
            const tilesHtml = slice.map((rv, i) => {
              const absIdx = start + i;
              const isLastTile = isLastSeat && absIdx === riverArr.length - 1;
              const canEditTile = isEdit && !rv.called && seatIdx >= 0;
              const isSel = canEditTile && editTarget && editTarget.kind === 'river' && editTarget.seat === seatIdx && editTarget.discardIdx === absIdx;
              const isChg = seatIdx >= 0 && riverEdits.some((e) => e.seat === seatIdx && e.discard_idx === absIdx);
              const attrs = [];
              if (rv.eventIdx) attrs.push(`data-rv-ev="${esc(rv.eventIdx)}"`);
              if (canEditTile) {
                attrs.push(`data-edit-kind="river" data-edit-seat="${seatIdx}" data-edit-idx="${absIdx}" data-edit-tile="${esc(rv.pai)}"`);
              }
              const extraCls = [
                canEditTile ? 'rv-edit-tile' : '',
                isSel ? 'is-edit-selected' : '',
                isChg ? 'is-edit-changed' : '',
              ].filter(Boolean).join(' ');
              return renderTile(rv.pai, {
                size: 'rv',
                isRiichi: rv.riichi,
                isTsumogiri: rv.tsumogiri,
                isDim: Boolean(rv.called),
                isLast: isLastTile,
                dataAttr: attrs.join(' '),
                extraClass: extraCls,
              });
            }).join('');
            const rowSizeCls = slice.length >= 11 ? ' is-xlong-row' : (slice.length >= 9 ? ' is-long-row' : '');
            return `<div class="rv-river-row${rowSizeCls}">${tilesHtml}</div>`;
          });
          return rows.join('');
        }

        function renderMeldsHtml(meldArr, tileSize = 'opp', { seatIdx = -1, isEdit = false, editTarget = null, meldEdits = [] } = {}) {
          if (!meldArr || !meldArr.length) return '';
          const mkMeldTile = (tile, mIdx, slotIdx, mType, extraOpts = {}) => {
            const canEditTile = isEdit && seatIdx >= 0 && tile && tile !== 'back';
            const isSel = canEditTile && editTarget && editTarget.kind === 'meld'
              && editTarget.seat === seatIdx && editTarget.meldIdx === mIdx && editTarget.slotIdx === slotIdx;
            const isChg = seatIdx >= 0 && meldEdits.some((e) => e.seat === seatIdx && e.meld_idx === mIdx);
            const dataAttr = canEditTile
              ? `data-edit-kind="meld" data-edit-seat="${seatIdx}" data-edit-meld="${mIdx}" data-edit-slot="${slotIdx}" data-edit-mtype="${esc(mType)}" data-edit-tile="${esc(tile)}"`
              : '';
            const extraClass = [
              canEditTile ? 'rv-edit-tile' : '',
              isSel ? 'is-edit-selected' : '',
              isChg ? 'is-edit-changed' : '',
            ].filter(Boolean).join(' ');
            return renderTile(tile, { size: tileSize, ...extraOpts, dataAttr, extraClass });
          };
          return meldArr.map((m, mIdx) => {
            const cSlots = Array.isArray(m.consumedSlots) && m.consumedSlots.length
              ? m.consumedSlots
              : (m.consumed || []).map((t, ci) => ({ tile: t, slotIdx: m.type === 'ankan' ? ci : ci + 1 }));
            if (m.type === 'ankan') {
              const s1 = cSlots[1] || cSlots[0] || { tile: 'back', slotIdx: 1 };
              const s2 = cSlots[2] || cSlots[0] || { tile: 'back', slotIdx: 2 };
              const parts = [
                renderTile('back', { size: tileSize }),
                mkMeldTile(s1.tile, mIdx, s1.slotIdx, 'ankan'),
                mkMeldTile(s2.tile, mIdx, s2.slotIdx, 'ankan'),
                renderTile('back', { size: tileSize }),
              ];
              return `<span class="rv-meld-group is-ankan">${parts.join('')}</span>`;
            }

            const upTiles = cSlots.map((sObj) => mkMeldTile(sObj.tile, mIdx, sObj.slotIdx, m.type));
            const kakanSlotIdx = 1 + cSlots.length;
            let sidePart = '';
            if (m.type === 'kakan' && m.added && m.called) {
              sidePart = `<span class="rv-kakan-stack">${mkMeldTile(m.added, mIdx, kakanSlotIdx, 'kakan', { isSide: true })}${mkMeldTile(m.called, mIdx, 0, 'kakan', { isSide: true })}</span>`;
            } else if (m.called) {
              sidePart = mkMeldTile(m.called, mIdx, 0, m.type, { isSide: true });
            }

            let ordered = [];
            if (!sidePart) {
              ordered = upTiles;
            } else if (m.sidePos === 'right') {
              ordered = [...upTiles, sidePart];
            } else if (m.sidePos === 'mid') {
              ordered = upTiles.length >= 2
                ? [upTiles[0], sidePart, ...upTiles.slice(1)]
                : [sidePart, ...upTiles];
            } else {
              ordered = [sidePart, ...upTiles];
            }
            return `<span class="rv-meld-group">${ordered.join('')}</span>`;
          }).join('');
        }

        function render() {
          const rev = state.review;
          const rounds = rev.rounds || [];
          const rnd = rounds[state.roundIdx] || rounds[0];
          const decs = seatDecisionsForRound(state.roundIdx);
          if (state.decIdx >= decs.length) state.decIdx = Math.max(0, decs.length - 1);

          // Check if current eventIdx corresponds to a POV decision.
          // IMPORTANT: Multiple decisions (e.g. a call "skip" and the subsequent "discard") can share the same step_idx.
          // Always honor decs[state.decIdx] when its step_idx matches state.eventIdx so jumping to a blunder is never shadowed by an earlier skip!
          const selectedDec = decs[state.decIdx] || null;
          let exactDec = null;
          if (selectedDec && findDecisionEventIdx(state.roundIdx, selectedDec) === state.eventIdx) {
            exactDec = selectedDec;
          } else {
            for (let i = decs.length - 1; i >= 0; i--) {
              if (findDecisionEventIdx(state.roundIdx, decs[i]) === state.eventIdx) {
                exactDec = decs[i];
                break;
              }
            }
          }
          const curDec = exactDec || selectedDec || null;
          const isAtDecision = Boolean(exactDec);

          const seatInfo = (rev.seats || [])[state.seat] || { display_name: `P${state.seat + 1}` };
          const cleanPaipuId = String(rev.paipu_id || paipuId || '').split('@')[0].trim();
          const origSeat = (seatInfo && seatInfo.orig_seat != null && Number.isFinite(Number(seatInfo.orig_seat)))
            ? Number(seatInfo.orig_seat)
            : Number(state.seat || 0);
          const paipuRefCode = cleanPaipuId ? `${cleanPaipuId}@${origSeat}` : '';
          const paipuShareLink = (() => {
            const explicit = String(rev.paipu_url || '').trim();
            if (explicit) return explicit;
            const hint = String(rev.source_name || cleanPaipuId || '').replace(/\.(json|jsonl|txt)$/i, '').trim();
            if (!hint || hint.startsWith('local-')) return paipuRefCode;
            const msM = /(\d{6}-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?:_a?\d+)?(?:_\d+)?)/.exec(hint);
            if (msM) return `https://game.mahjongsoul.com/?paipu=${msM[1]}`;
            const thM = /(\d{10}gm-[0-9a-fA-F]{4}-[0-9a-fA-F]{4,5}-[0-9a-fA-F]{8})/.exec(hint);
            if (thM) return `https://tenhou.net/0/?log=${thM[1]}&tw=${origSeat}`;
            const rcM = /^([a-zA-Z0-9]{20})(?:@([0-3]))?$/.exec(hint);
            if (rcM) return `${rcM[1]}@${rcM[2] ?? origSeat}`;
            const hlM = /([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(?:@([0-3]))?/.exec(hint);
            if (hlM) return `${hlM[1].toLowerCase()}@${hlM[2] ?? origSeat}`;
            return paipuRefCode;
          })();
          const paipuCopyBtnLbl = paipuShareLink && paipuShareLink !== paipuRefCode
            ? (lang === 'en' ? 'Paipu Link' : (lang === 'ja' ? '牌譜リンク' : (lang === 'zh-tw' ? '牌譜連結' : '패보 링크')))
            : vtx.btnPaipu;
          const rawExtPaipuUrl = rev.holo_paipu_url
            ? (paipuRefCode && /@\d+$/.test(rev.holo_paipu_url)
              ? rev.holo_paipu_url.replace(/@\d+$/, `@${origSeat}`)
              : rev.holo_paipu_url)
            : '';
          const extPaipuUrl = /^https?:\/\//i.test(String(rawExtPaipuUrl).trim()) ? rawExtPaipuUrl : '';
          const rTitle = rnd ? fmtRoundTitle(rnd.round_no, rnd.honba, lang) : '-';

          if (!isEmbedQuiz) document.title = vtx.pageTitle(seatInfo.display_name, rTitle);

          const board = rnd ? reconstructBoardAtEvent(rnd, state.eventIdx, pnum) : null;
          const hideAnswer = state.quizMode && !state.quizRevealed;
          const showOppFaces = (!isEmbedQuiz || !hideAnswer) && (state.revealHands || state.tempReveal);

          const isExtraCur = isExtraModel(rev.model_version);
          const isMiaiCur = isMiaiModel(rev.model_version);
          const isProbModelEarly = rev.metric_type === 'prob' || isProbModelVer(rev.model_version);
          const activeWhatifEnabled = isMiaiCur
            ? state.miaiWhatifEnabled
            : (isExtraCur ? state.extraWhatifEnabled : (isProbModelEarly ? state.whatifEnabled : state.prismWhatifEnabled));
          const canBoardEdit = Boolean(
            (isMiaiCur
              ? state.miaiWhatifEnabled
              : (isExtraCur ? (rev.mode === '4p' && state.extraWhatifEnabled) : (isProbModelEarly ? rev.mode === '4p' : true)))
            && isAtDecision
            && curDec
            && !hideAnswer
          );
          const isEditingBoard = Boolean(state.editMode && canBoardEdit);
          const isUiMinimal = !isEditingBoard && state.uiMode === 'minimal';
          const isUiCompact = !isEditingBoard && state.uiMode === 'compact';
          const effShowDealIn = !isUiMinimal && state.showDealIn;
          const effShowDangerPts = !isUiMinimal && state.showDangerPts;
          const effShowTenpai = !isUiMinimal && state.showTenpai;
          const effShowEv = !isUiMinimal && state.showEv;
          const effShowVerdict = !isUiMinimal && state.showVerdict;
          const activeEditCount = countActiveEdits(state.edits);
          const hasEditResult = Boolean(
            state.editResult &&
            state.editResult.ok &&
            state.editResult.round_idx === state.roundIdx &&
            state.editResult.step_idx === state.eventIdx &&
            state.editResult.seat === state.seat
          );
          const er = hasEditResult ? state.editResult : null;

          // Build effective board overlay from live editResult (or original board)
          const effDora = (er && Array.isArray(er.dora)) ? er.dora : ((board && board.dora) || []);
          const effScores = (er && Array.isArray(er.scores) && er.scores.length === pnum)
            ? er.scores.map((x) => Number(x || 0))
            : (board ? [...board.scores] : Array(pnum).fill(25000));
          const effHonba = (er && er.honba != null) ? Number(er.honba) : (board ? board.honba : 0);
          const effKyotaku = (er && er.kyotaku != null) ? Number(er.kyotaku) : (board ? board.kyotaku : 0);
          const effRivers = board
            ? board.rivers.map((rArr, sIdx) => {
                const erRiv = er && Array.isArray(er.rivers) && Array.isArray(er.rivers[sIdx]) ? er.rivers[sIdx] : null;
                return rArr.map((rv, dIdx) => ({
                  ...rv,
                  pai: (erRiv && erRiv[dIdx] && erRiv[dIdx].tile) ? erRiv[dIdx].tile : rv.pai,
                }));
              })
            : Array.from({ length: pnum }, () => []);
          const effMelds = board
            ? board.melds.map((mArr, sIdx) => {
                const erM = er && Array.isArray(er.melds) && Array.isArray(er.melds[sIdx]) ? er.melds[sIdx] : null;
                return mArr.map((m, mi) => {
                  const em = erM && erM[mi];
                  if (!em) return m;
                  const rawCons = Array.isArray(em.consumed) ? em.consumed : [];
                  const cSlots = rawCons
                    .map((tile, ci) => ({ tile, slotIdx: em.type === 'ankan' ? ci : ci + 1 }))
                    .sort((x, y) => (TILE_ORDER[x.tile] || 99) - (TILE_ORDER[y.tile] || 99));
                  return {
                    ...m,
                    type: em.type || m.type,
                    called: em.called || '',
                    consumed: cSlots.map((x) => x.tile),
                    consumedSlots: cSlots,
                    added: em.added || null,
                  };
                });
              })
            : Array.from({ length: pnum }, () => []);

          const isProbModel = rev.metric_type === 'prob' || isProbModelVer(rev.model_version);
          const otherDec = (!hideAnswer && curDec && state.otherReview)
            ? findCompanionDecision(rnd, state.roundIdx, curDec)
            : null;
          const otherIsHolo2 = isProbModelVer(state.otherModelVersion);
          const origAlphaDec = isProbModel ? curDec : (otherIsHolo2 ? otherDec : null);
          const expectedOppCount = pnum - 1;
          const estimateMiaiTenpaiFromDefense = (dec, fallbackSeat = state.seat) => {
            if (!dec || !dec.miai_defense || typeof dec.miai_defense !== 'object') return null;
            const entries = Object.entries(dec.miai_defense);
            if (!entries.length) return null;
            const seen = new Set();
            const sumHit = new Array(expectedOppCount).fill(0);
            const maxHit = new Array(expectedOppCount).fill(0);
            for (const [t, hists] of entries) {
              const base = String(t || '').replace(/r$/, '');
              if (!base || seen.has(base) || !Array.isArray(hists)) continue;
              seen.add(base);
              for (let o = 0; o < expectedOppCount; o++) {
                const hist = hists[o];
                if (!Array.isArray(hist)) continue;
                let hSum = 0;
                for (let k = 0; k < hist.length; k++) hSum += Number(hist[k] || 0);
                const hit = Math.max(0, Math.min(1, hSum / 10000));
                sumHit[o] += hit;
                if (hit > maxHit[o]) maxHit[o] = hit;
              }
            }
            if (!seen.size) return null;
            const totalTypes = pnum === 3 ? 27 : 34;
            const expectedWaits = pnum === 3 ? 1.95 : 1.85;
            const riichiSeats = Array.isArray(dec.context && dec.context.riichi_seats) ? dec.context.riichi_seats : [];
            const decSeat = Number(dec.seat != null ? dec.seat : fallbackSeat);
            return Array.from({ length: expectedOppCount }, (_, o) => {
              const oppSeat = (decSeat + o + 1) % pnum;
              if (riichiSeats.includes(oppSeat)) return 1;
              const scaledSum = sumHit[o] * (totalTypes / seen.size);
              const est = Math.max(maxHit[o], 0.65 * (scaledSum / expectedWaits) + 0.35 * (maxHit[o] * 5.5));
              return Math.max(0, Math.min(0.99, est));
            });
          };
          const resolveDecTenpai = (dec, fallbackSeat = state.seat) => {
            if (!dec) return null;
            if (Array.isArray(dec.tenpai) && dec.tenpai.length === expectedOppCount) {
              return dec.tenpai.map((x) => Number(x || 0));
            }
            return estimateMiaiTenpaiFromDefense(dec, fallbackSeat);
          };
          const curHasReadings = Boolean(
            curDec && (
              (Array.isArray(curDec.tenpai) && curDec.tenpai.length === expectedOppCount) ||
              (curDec.miai_defense && typeof curDec.miai_defense === 'object' && Object.keys(curDec.miai_defense).length > 0) ||
              (curDec.hand_deal_in && typeof curDec.hand_deal_in === 'object' && Object.keys(curDec.hand_deal_in).length > 0) ||
              (Array.isArray(curDec.candidates) && curDec.candidates.some((c) => c && c.deal_in != null))
            )
          );
          const curHasDangerPoints = Boolean(
            curDec && (
              curDec.danger_points != null ||
              (curDec.hand_danger_points && typeof curDec.hand_danger_points === 'object' && Object.keys(curDec.hand_danger_points).length > 0) ||
              (Array.isArray(curDec.candidates) && curDec.candidates.some((c) => c && c.danger_points != null))
            )
          );
          const origReadingDec = !hideAnswer
            ? (curHasReadings ? curDec : (origAlphaDec || null))
            : null;
          const readingModelLbl = (origReadingDec && origReadingDec === curDec)
            ? (shortModelLabel(rev.model_version) || (isProbModel ? 'alpha-2' : 'Prism'))
            : (shortModelLabel(state.otherModelVersion) || 'alpha-2');
          const origTenpaiArr = resolveDecTenpai(origReadingDec);
          const editTenpaiArr = (hasEditResult && er)
            ? ((Array.isArray(er.tenpai) && er.tenpai.length === expectedOppCount)
              ? er.tenpai.map((x) => Number(x || 0))
              : estimateMiaiTenpaiFromDefense({
                  seat: state.seat,
                  miai_defense: er.miai_defense,
                  context: {
                    riichi_seats: (board && Array.isArray(board.riichi))
                      ? board.riichi.map((r, s) => (r ? s : -1)).filter((s) => s >= 0)
                      : [],
                  },
                }))
            : null;
          const liveTenpaiArr = (() => {
            if (hideAnswer) return null;
            if (isAtDecision && origTenpaiArr) return origTenpaiArr;
            let latestArr = null;
            let earliestArr = null;
            for (let i = 0; i < decs.length; i++) {
              const d = decs[i];
              if (!d) continue;
              let dTp = resolveDecTenpai(d);
              if (!dTp && otherIsHolo2 && state.otherReview) {
                const od = findCompanionDecision(rnd, state.roundIdx, d);
                dTp = resolveDecTenpai(od);
              }
              if (!dTp) continue;
              if (!earliestArr) earliestArr = dTp;
              if (findDecisionEventIdx(state.roundIdx, d) <= state.eventIdx) latestArr = dTp;
            }
            const base = latestArr || origTenpaiArr || earliestArr;
            if (!base) return null;
            const out = base.map((x) => Number(x || 0));
            if (board && Array.isArray(board.riichi)) {
              for (let offIdx = 0; offIdx < expectedOppCount; offIdx++) {
                const oppSeat = (state.seat + offIdx + 1) % pnum;
                if (board.riichi[oppSeat]) out[offIdx] = 1;
              }
            }
            return out;
          })();
          const activeTenpaiArr = editTenpaiArr || liveTenpaiArr;
          const tenpaiShortLbl = lang === 'ja' ? '聴' : (lang === 'en' ? 'T' : (lang === 'zh-tw' ? '聽' : '텐'));
          const tenpaiTitleLbl = lang === 'ja' ? '他家聴牌率' : (lang === 'en' ? 'Opp. Tenpai %' : (lang === 'zh-tw' ? '他家聽牌率' : '상대 텐파이 확률'));
          const dealInShortLbl = lang === 'ja' ? '放銃率' : (lang === 'en' ? 'Deal-in' : (lang === 'zh-tw' ? '放銃率' : '방총률'));
          const dangerPtsShortLbl = lang === 'ja' ? '予想放銃打点' : (lang === 'en' ? 'Exp. Deal-in Pts' : (lang === 'zh-tw' ? '預期放銃打點' : '기대 방총 타점'));
          const dangerPtsColLbl = lang === 'ja' ? '予想打点' : (lang === 'en' ? 'Exp.Pts' : (lang === 'zh-tw' ? '預期打點' : '기대타점'));
          const ptLossTipFor = (isMiai) => (isMiai
            ? (lang === 'ja'
              ? 'Miai 期待順位pt損失 (E[V] 差)'
              : (lang === 'en' ? 'Miai expected rank pt loss (ΔE[V])' : (lang === 'zh-tw' ? 'Miai 期望順位 pt 損失 (E[V] 差)' : 'Miai 기대 순위 pt 손실 (E[V] 차이)')))
            : (lang === 'ja'
              ? 'alpha-2 期待順位pt損失'
              : (lang === 'en' ? 'alpha-2 expected rank pt loss' : (lang === 'zh-tw' ? 'alpha-2 期望順位 pt 損失' : 'alpha-2 기대 순위 pt 손실'))));
          const ptLossTipLbl = ptLossTipFor(isMiaiCur);
          const prismPtTip = (evLoss, uniTxt) => {
            if (lang === 'ja') return `Prism 期待順位pt損失 (EV×135 · 統一損失 ${uniTxt})`;
            if (lang === 'en') return `Prism expected rank pt loss (EV×135 · unified ${uniTxt})`;
            if (lang === 'zh-tw') return `Prism 期望順位 pt 損失 (EV×135 · 統一損失 ${uniTxt})`;
            return `Prism 기대 순위 pt 손실 (EV×135 · 통일 손실 ${uniTxt})`;
          };
          const fmtDealInPct = (p) => {
            const v = Math.max(0, Math.min(1, Number(p || 0))) * 100;
            if (v < 0.05) return '0%';
            if (v >= 10) return `${Math.round(v)}%`;
            return `${v.toFixed(1)}%`;
          };
          const fmtDangerPtsShort = (pts) => {
            const n = Math.round(Number(pts) / 100) * 100;
            if (!Number.isFinite(n) || n <= 0) return '';
            return String(n);
          };
          const fmtDangerPtsFull = (pts) => {
            const n = Math.round(Number(pts) / 100) * 100;
            if (!Number.isFinite(n) || n <= 0) return '';
            return n.toLocaleString();
          };
          const dangerPtsToneCls = (pts) => {
            const n = Number(pts || 0);
            if (n >= 12000) return 'is-baiman';
            if (n >= 7700) return 'is-mangan';
            return 'is-normal';
          };
          const dealInToneCls = (p) => {
            const v = Number(p || 0);
            if (v > 0.75) return 'is-lethal';
            if (v > 0.50) return 'is-critical';
            if (v > 0.25) return 'is-extreme';
            if (v >= 0.10) return 'is-high';
            if (v >= 0.04) return 'is-mid';
            return 'is-low';
          };
          const tenpaiToneCls = (p) => {
            const v = Number(p || 0);
            if (v >= 0.70) return 'is-high';
            if (v >= 0.35) return 'is-mid';
            return 'is-low';
          };
          const fmtPtLoss = (v) => {
            if (v == null || !Number.isFinite(Number(v))) return '';
            const n = Math.max(0, Number(v));
            return n < 0.0005 ? '0.000pt' : `-${n.toFixed(3)}pt`;
          };
          const fmtMiaiPtLoss = (v) => {
            if (v == null || !Number.isFinite(Number(v))) return '';
            const n = Math.max(0, Number(v));
            if (n < 0.0005) return '0.0pt';
            if (n < 0.05) return '▲<0.1pt';
            return `▲${n.toFixed(1)}pt`;
          };
          const fmtMiaiEv = (v) => {
            if (v == null || !Number.isFinite(Number(v))) return '';
            const n = Number(v);
            const sign = n >= 0 ? '+' : '−';
            return `E[V] = ${sign}${Math.abs(n).toFixed(1)}pt`;
          };
          const fmtModelPtLoss = (v, isMiai) => (isMiai ? fmtMiaiPtLoss(v) : fmtPtLoss(v));
          const ptLossTitleWithExact = (v, isMiai) => {
            const base = ptLossTipFor(isMiai);
            const ex = fmtPtLoss(v);
            return ex ? `${base} (${ex})` : base;
          };
          const renderDangerPtsIcon = (sz = 10) => `<svg class="rv-dp-ico" width="${sz}" height="${sz}" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 2.2 14.2 13.2a.7.7 0 0 1-.61 1.05H2.41a.7.7 0 0 1-.61-1.05L8 2.2Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M8 6.1v3.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="8" cy="11.9" r="0.9" fill="currentColor"/></svg>`;
          const renderDealInText = (p, { withLabel = false, dangerPts = null, withDpLabel = false, modelLbl = readingModelLbl } = {}) => {
            if (!effShowDealIn) return '';
            if (p == null || !Number.isFinite(Number(p))) return '';
            const pNum = Math.max(0, Math.min(1, Number(p || 0)));
            const pctStr = fmtDealInPct(pNum);
            const exactStr = `${(pNum * 100).toFixed(1)}%`;
            const hasDp = effShowDangerPts && dangerPts != null && Number.isFinite(Number(dangerPts)) && Number(dangerPts) >= 1000 && pNum >= 0.01;
            const tip = `${dealInShortLbl} ${exactStr}${hasDp ? ` · ${dangerPtsShortLbl} ${fmtDangerPtsFull(dangerPts)}` : ''} (${modelLbl})`;
            const pctHtml = `<span class="rv-dealin-txt ${dealInToneCls(pNum)}"${hasDp ? '' : ` title="${esc(tip)}"`}>${withLabel ? `${esc(dealInShortLbl)} ` : ''}${esc(pctStr)}</span>`;
            if (!hasDp) return pctHtml;
            const dpLabelPrefix = withDpLabel ? `<span class="rv-dp-sub-lbl">${esc(dangerPtsColLbl)}</span>` : '';
            return `<span class="rv-dealin-stack" title="${esc(tip)}">${pctHtml}<span class="rv-dp-sub ${dangerPtsToneCls(dangerPts)}">${renderDangerPtsIcon(9.5)}${dpLabelPrefix}<span>${esc(fmtDangerPtsShort(dangerPts))}</span></span></span>`;
          };
          const renderTenpaiStrip = (tpArr, prevTpArr = null, modelLbl = readingModelLbl) => {
            if (!effShowTenpai) return '';
            if (!Array.isArray(tpArr) || tpArr.length !== expectedOppCount) return '';
            const is3p = expectedOppCount === 2;
            // Display left-to-right matching physical table perspective (Kamicha → Toimen → Shimocha).
            // In HoloMahjong 3P, physical seat 3 (North) is empty, so relSeatLabel uses modulo-4 seating:
            //   - East start (0): Across(2) · Right(1)
            //   - South start (1): Left(0) · Right(2)
            //   - West start (2): Left(1) · Across(0)
            const order = is3p ? [1, 0] : [2, 1, 0];
            const items = order.map((offIdx) => {
              const oppSeat = (state.seat + offIdx + 1) % pnum;
              const relLbl = relSeatLabel(oppSeat, state.seat, pnum, lang);
              const oppObj = (rev.seats || [])[oppSeat] || { display_name: `P${oppSeat + 1}` };
              const oppWind = (oppSeat - (rnd.oya || 0) + pnum) % pnum;
              const wTxt = lang === 'en' ? COMPASS_WIND[oppWind] : COMPASS_WIND_JA[oppWind];
              const val = Math.max(0, Math.min(1, Number(tpArr[offIdx] || 0)));
              const pct = Math.round(val * 100);
              const tone = tenpaiToneCls(val);
              let deltaHtml = '';
              if (Array.isArray(prevTpArr) && prevTpArr.length === expectedOppCount) {
                const prevPct = Math.round(Math.max(0, Math.min(1, Number(prevTpArr[offIdx] || 0))) * 100);
                const diff = pct - prevPct;
                if (diff !== 0) {
                  deltaHtml = `<span class="rv-tp-delta ${diff > 0 ? 'is-up' : 'is-dn'}">${diff > 0 ? '+' : ''}${diff}%</span>`;
                }
              }
              return `<button type="button" class="rv-tp-inline-seat ${tone}" data-rv-seat-pick="${oppSeat}" title="${esc(`${relLbl} (${wTxt}) ${oppObj.display_name}: ${pct}%`)}"><span class="rv-tp-seat-lbl">${esc(relLbl)}</span><span class="rv-tp-num"><strong>${pct}%</strong>${deltaHtml}</span></button>`;
            });
            return `<div class="rv-tenpai-line" title="${esc(`${tenpaiTitleLbl} (${modelLbl})`)}"><span class="rv-tenpai-lbl">${esc(tenpaiTitleLbl)}</span><div class="rv-tenpai-seats">${items.join('')}</div></div>`;
          };

          // Physical 4-seat table angles: 0=Bottom(Self), -90=Right(Shimo), 180=Across(Toimen), 90=Left(Kami).
          // In 3P (sanma), initial seats 0/1/2 (E/S/W) sit at physical seats 0..2 and seat 3 (North) stays empty:
          //   - East start (seat 0): Right(Shimo)=1, Across(Toimen)=2, Left=empty
          //   - South start (seat 1): Right(Shimo)=2, Across=empty, Left(Kami)=0
          //   - West start (seat 2): Right=empty, Across(Toimen)=0, Left(Kami)=1
          const TABLE_ANGLES = [0, -90, 180, 90];
          const seatSlots = [];
          for (let tableOff = 0; tableOff < 4; tableOff++) {
            const s = (state.seat + tableOff) % 4;
            if (s < pnum) {
              seatSlots.push({ s, deg: TABLE_ANGLES[tableOff], isSelf: tableOff === 0 });
            }
          }

          const seatGroupsHtml = board
            ? seatSlots.map(({ s, deg, isSelf }) => {
                const sObj = (rev.seats || [])[s] || { display_name: `P${s + 1}` };
                const riverHtml = renderRiverHtml(effRivers[s], board.lastDiscardSeat === s, {
                  seatIdx: s,
                  isEdit: isEditingBoard,
                  editTarget: state.editTarget,
                  riverEdits: state.edits.rivers,
                });
                const kitaCnt = Number(board.kita[s] || 0);
                const kitaRow3Overflow = Array.isArray(effRivers[s]) && effRivers[s].length > 18;
                const seatKitaHtml = kitaCnt > 0
                  ? `<span class="rv-kita-meld is-seat-pocket${isSelf ? ' is-self-pocket' : ''}${kitaRow3Overflow ? ' is-row3-overflow' : ''}" title="北×${kitaCnt}">${renderTile('N', { size: 'opp' })}<span class="rv-kita-mul">×<b>${kitaCnt}</b></span></span>`
                  : '';
                let oppLineHtml = '';
                if (!isSelf) {
                  const hTiles = board.hands[s] || [];
                  const oppHasDrawn = Boolean(board.drawn[s] && hTiles.length > 1);
                  const mList = effMelds[s] || [];
                  const concHtml = hTiles.map((t, ti) => {
                    const isDrawnTile = oppHasDrawn && ti === hTiles.length - 1;
                    return renderTile(showOppFaces ? t : 'back', {
                      size: 'opp',
                      extraClass: isDrawnTile ? 'is-opp-drawn' : '',
                    });
                  }).join('');
                  const meldsHtml = renderMeldsHtml(mList, 'opp', {
                    seatIdx: s,
                    isEdit: isEditingBoard,
                    editTarget: state.editTarget,
                    meldEdits: state.edits.melds,
                  });
                  // Estimate full-size (1.0x) row width so opponent tiles, melds, and Kita stay at a
                  // constant size across draws/melds and only scale down if they would truly collide.
                  const drawnGapW = oppHasDrawn ? 8 : 0;
                  const concW = hTiles.length > 0 ? (hTiles.length * 30 + (hTiles.length - 1) + drawnGapW) : 0;
                  let meldsW = 0;
                  if (mList.length > 0) {
                    meldsW = mList.reduce((acc, m) => {
                      if (m.type === 'ankan') return acc + 123;
                      const upCnt = Array.isArray(m.consumedSlots) && m.consumedSlots.length
                        ? m.consumedSlots.length
                        : (Array.isArray(m.consumed) ? m.consumed.length : 2);
                      const hasSide = Boolean(m.called);
                      const items = upCnt + (hasSide ? 1 : 0);
                      const sideW = m.type === 'kakan' ? 27 : 40;
                      return acc + upCnt * 30 + (hasSide ? sideW : 0) + Math.max(0, items - 1);
                    }, 0) + (mList.length - 1) * 9;
                  }
                  const secCnt = (concW > 0 ? 1 : 0) + (meldsW > 0 ? 1 : 0);
                  const estRowW = concW + meldsW + Math.max(0, secCnt - 1) * 10;
                  const LEFT_LIMIT = -230;
                  const isMinBoard = !isEditingBoard && state.uiMode === 'minimal';
                  // Kamicha (+90deg) grows downward; keep within [-230, +238] in Simple UI so melds align with 3rd river row.
                  const MAX_CORRIDOR_W = (isMinBoard && deg === 90) ? 468 : 510;
                  const oppScale = estRowW > MAX_CORRIDOR_W ? Math.max(0.7, MAX_CORRIDOR_W / estRowW) : 1;
                  const rowLeft = oppScale < 1
                    ? LEFT_LIMIT
                    : Math.round(Math.max(LEFT_LIMIT, -estRowW / 2));
                  const rowStyle = `left:${rowLeft}px;${oppScale < 1 ? `transform:scale(${oppScale.toFixed(4)});` : ''}`;
                  const oppConcAttrs = hTiles.length > 0
                    ? ` data-rv-toggle-reveal="1" role="button" tabindex="0" aria-pressed="${state.revealHands ? 'true' : 'false'}" title="${esc(vtx.clickToggleOppHands)}"`
                    : '';
                  oppLineHtml = `
                    <div class="rv-opp-hand-row" style="${rowStyle}">
                      <span class="rv-opp-conc"${oppConcAttrs}>${concHtml}</span>
                      ${meldsHtml ? `<span class="rv-opp-melds">${meldsHtml}</span>` : ''}
                    </div>
                  `;
                }
                const oppRelOff = !isSelf ? ((s - state.seat + pnum) % pnum) - 1 : -1;
                const plateTpVal = (activeTenpaiArr && oppRelOff >= 0 && oppRelOff < activeTenpaiArr.length) ? activeTenpaiArr[oppRelOff] : null;
                const plateTpHtml = (effShowTenpai && plateTpVal != null)
                  ? `<span class="rv-plate-tp ${tenpaiToneCls(plateTpVal)}" title="${esc(`${tenpaiTitleLbl}: ${Math.round(plateTpVal * 100)}%`)}">${esc(tenpaiShortLbl)} ${Math.round(plateTpVal * 100)}%</span>`
                  : '';
                const isAcross = deg === 180;
                return `
                  <div class="rv-seat-group" style="transform: rotate(${deg}deg);">
                    <div class="rv-river-box">${riverHtml}</div>
                    ${seatKitaHtml}
                    ${oppLineHtml}
                    <div class="rv-plate${isSelf ? ' rv-plate-self' : ''}${isAcross ? ' rv-plate-top' : ''}" data-rv-seat-pick="${s}"${isEmbedQuiz ? '' : ` title="${esc(vtx.clickSwitchSeat)}"`}>
                      <span class="rv-plate-name">${esc(sObj.display_name)}</span>${plateTpHtml}
                    </div>
                  </div>
                `;
              }).join('')
            : '';

          // Compass edges
          const scoresChanged = Boolean(state.edits.scores);
          const editScoreTip = lang === 'ja'
            ? '点数・本場・供託を編集'
            : (lang === 'en'
              ? 'Edit scores · honba · sticks'
              : (lang === 'zh-tw' ? '編輯點數 · 本場 · 供託' : '점수 · 본장 · 공탁 편집'));
          const compassEdgesHtml = board
            ? seatSlots.map(({ s, deg, isSelf }) => {
                const relWind = (s - (rnd.oya || 0) + pnum) % pnum;
                const isDealer = relWind === 0;
                const wTxt = lang === 'en' ? COMPASS_WIND[relWind] : COMPASS_WIND_JA[relWind];
                const isActiveTurn = board.lastActor === s;
                const scoreHtml = isSelf
                  ? `<span class="rv-sc">${fmtScoreMiai(effScores[s])}</span>`
                  : (() => {
                      const diff = Number(effScores[s] || 0) - Number(effScores[state.seat] || 0);
                      const diffCls = diff > 0 ? ' is-diff-pos' : (diff < 0 ? ' is-diff-neg' : ' is-diff-zero');
                      return `<span class="rv-sc has-diff"><span class="rv-sc-abs">${fmtScoreMiai(effScores[s])}</span><span class="rv-sc-diff${diffCls}">${fmtScoreDiffMiai(diff)}</span></span>`;
                    })();
                return `
                  <div class="rv-edge" style="transform: rotate(${deg}deg);">
                    ${isActiveTurn ? '<div class="rv-edge-turn"></div>' : ''}
                    ${board.riichi.has(s) ? `<div class="rv-edge-riichi" title="${esc(vtx.riichi)}"></div>` : ''}
                    <div class="rv-edge-bar${isEditingBoard ? ' is-edit-score-btn' : ''}${scoresChanged ? ' is-edit-changed' : ''}"${isEditingBoard ? ` data-edit-open-scores="1" title="${esc(editScoreTip)}"` : ''}>
                      <span class="rv-wind${isDealer ? ' dealer' : ''}">${esc(wTxt)}</span>
                      ${scoreHtml}
                    </div>
                  </div>
                `;
              }).join('')
            : '';

          // 5-slot Dora Indicator Row (open doras + closed backs)
          const doraSlots = [];
          for (let i = 0; i < 5; i++) {
            const isOpen = i < effDora.length;
            const dCode = isOpen ? effDora[i] : 'back';
            const canEditDora = isEditingBoard && isOpen;
            const isSel = canEditDora && state.editTarget && state.editTarget.kind === 'dora' && state.editTarget.doraIdx === i;
            const isChg = isOpen && state.edits.dora.some((d) => d.dora_idx === i);
            const extraClass = [
              canEditDora ? 'rv-edit-tile' : '',
              isSel ? 'is-edit-selected' : '',
              isChg ? 'is-edit-changed' : '',
            ].filter(Boolean).join(' ');
            const dataAttr = canEditDora
              ? `data-edit-kind="dora" data-edit-dora="${i}" data-edit-tile="${esc(dCode)}"`
              : '';
            doraSlots.push(renderTile(dCode, { size: 'cm', dataAttr, extraClass }));
          }

          // POV Hand (ALWAYS prefer authoritative MJAI board hand + drawn tile so 쯔모패 is never lost!)
          let povHandList = [];
          let povDrawn = board ? board.drawn[state.seat] : null;
          let drawnAuthoritative = false;
          if (board && board.hands[state.seat] && board.hands[state.seat].length) {
            povHandList = [...board.hands[state.seat]];
            drawnAuthoritative = true;
          } else if (isAtDecision && curDec && curDec.context && curDec.context.hand && curDec.context.hand.length) {
            povHandList = [...curDec.context.hand];
            if (Object.prototype.hasOwnProperty.call(curDec.context, 'drawn')) {
              povDrawn = curDec.context.drawn || null;
              drawnAuthoritative = true;
            }
          }

          if (hasEditResult && Array.isArray(er.swapped_hand) && er.swapped_hand.length) {
            povHandList = [...er.swapped_hand];
            povDrawn = er.drawn || null;
            drawnAuthoritative = true;
          }

          // Pull one copy of povDrawn to the far right as drawn tile if hand has it.
          // After chi/pon, `board.drawn[seat]` is authoritatively `null`, so keep all tiles together.
          let mainHand = [...povHandList];
          let drawnTile = null;
          if (povDrawn) {
            const dIdx = mainHand.lastIndexOf(povDrawn);
            if (dIdx >= 0 && (mainHand.length % 3 === 2)) {
              mainHand.splice(dIdx, 1);
              drawnTile = povDrawn;
            }
          } else if (!drawnAuthoritative && mainHand.length % 3 === 2) {
            // Legacy fallback only when no authoritative drawn metadata exists
            drawnTile = mainHand.pop();
          }
          mainHand = sortTiles(mainHand);
          const hasDrawnDupInHand = Boolean(drawnTile && mainHand.includes(drawnTile));
          const displayHandItems = mainHand.map((t) => ({ tile: t, isDrawn: false }));
          if (drawnTile) displayHandItems.push({ tile: drawnTile, isDrawn: true });

          // Build per-tile AI-bar-style vertical bar graph map for POV hand
          const primaryShortLabel = (isExtraCur || isMiaiCur)
            ? (shortModelLabel(rev.model_version, { compact: true }) || rev.model_version)
            : (isProbModel ? 'alpha-2' : 'Prism');
          const primaryFullLabel = shortModelLabel(rev.model_version) || (isProbModel ? 'alpha-2' : 'Prism v760');
          const primaryToneCls = modelBarToneCls(rev.model_version);
          const primaryToneAttr = isMiaiCur ? 'is-miai' : primaryToneCls;
          const cands = (curDec && curDec.candidates) || [];
          const otherCands = (otherDec && otherDec.candidates) || [];
          const otherIsExtra = isExtraModel(state.otherModelVersion);
          const otherIsMiai = isMiaiModel(state.otherModelVersion);
          const otherShortLabel = (otherIsExtra || otherIsMiai)
            ? (shortModelLabel(state.otherModelVersion, { compact: true }) || state.otherModelVersion)
            : (otherIsHolo2 ? 'alpha-2' : 'Prism');
          const otherFullLabel = shortModelLabel(state.otherModelVersion) || (otherIsHolo2 ? 'alpha-2' : 'Prism v760');
          const otherToneCls = modelBarToneCls(state.otherModelVersion);
          const otherBestTile = (!hideAnswer && state.compareModels && otherDec && isAtDecision) ? actionTileCode(otherDec.best) : '';

          // Collect all loaded companion models so every analyzed engine is available, then apply user hide filter
          const allCompareCompanions = (() => {
            if (!state.compareModels || hideAnswer || !curDec) return [];
            const order = orderedAvailableCompanions(rev);
            const out = [];
            order.forEach((mv) => {
              const compRev = mv === state.otherModelVersion
                ? (state.otherReview || state.companionReviews[mv] || null)
                : (state.companionReviews[mv] || null);
              if (!compRev) return;
              const compDec = mv === state.otherModelVersion
                ? otherDec
                : findDecisionInReview(compRev, rnd, state.roundIdx, curDec);
              const compCands = (compDec && Array.isArray(compDec.candidates)) ? compDec.candidates : [];
              if (!compDec || !compCands.length) return;
              const compIsProb = isProbModelVer(mv);
              const compIsExtra = isExtraModel(mv);
              out.push({
                mv,
                shortLabel: modelShortDisplay(mv),
                abbrevLabel: modelAbbr2(mv),
                fullLabel: shortModelLabel(mv) || modelShortDisplay(mv),
                toneCls: modelBarToneCls(mv),
                isProb: compIsProb,
                isExtra: compIsExtra,
                dec: compDec,
                cands: compCands,
                tsute: null,
                tileMarkMap: {},
                tileMarkTsumogiri: {},
                tileMarkTedashi: {},
                canSplitBars: false,
                markedTiles: new Set(),
                markedTedashiTiles: new Set(),
              });
            });
            return out;
          })();
          const compareCompanions = allCompareCompanions.filter((c) => !isCompareModelHidden(c.mv));
          const hiddenCompareCount = allCompareCompanions.length - compareCompanions.length;
          const hasDualBars = Boolean(state.compareModels && state.showMarks && !hideAnswer && curDec && isAtDecision && compareCompanions.length > 0);

          // Resolve tedashi vs tsumogiri flags for a decision (explicit model fields + legacy fallback)
          const resolveDecTsute = (decObj, { isProb = false, decEv = null } = {}) => {
            const list = (decObj && Array.isArray(decObj.candidates)) ? decObj.candidates : [];
            const counts = {};
            list.forEach((c) => {
              const k = String(c.action || '');
              counts[k] = (counts[k] || 0) + 1;
            });
            const hasExplicitTsute = Boolean(
              list.some((c) => c && typeof c.tsumogiri === 'boolean') ||
              (decObj && typeof decObj.best_tsumogiri === 'boolean')
            );
            const supportsTsute = !isProb || hasExplicitTsute;
            const actualTsumo = (() => {
              if (!decObj || !isDiscardLikeAction(decObj.actual)) return null;
              if (typeof decObj.actual_tsumogiri === 'boolean') return decObj.actual_tsumogiri;
              if (decObj.is_tedashi != null) return !Boolean(decObj.is_tedashi);
              if (decEv && decEv.type === 'dahai' && typeof decEv.tsumogiri === 'boolean') return decEv.tsumogiri;
              return null;
            })();
            const rawRank = decObj && Number(decObj.actual_rank || 0) > 0 ? Number(decObj.actual_rank) : 0;
            const flags = list.map((c) => (isDiscardLikeAction(c.action) && typeof c.tsumogiri === 'boolean' ? c.tsumogiri : null));
            if (supportsTsute) {
              Object.keys(counts).forEach((actKey) => {
                if (counts[actKey] <= 1 || !isDiscardLikeAction(actKey)) return;
                const idxs = [];
                list.forEach((c, i) => {
                  if (String(c.action || '') === actKey) idxs.push(i);
                });
                if (idxs.every((i) => flags[i] !== null)) return;
                if (idxs.length === 2) {
                  const [i0, i1] = idxs;
                  if (actualTsumo !== null && rawRank === i0 + 1) {
                    flags[i0] = actualTsumo;
                    flags[i1] = !actualTsumo;
                  } else if (actualTsumo !== null && rawRank === i1 + 1) {
                    flags[i1] = actualTsumo;
                    flags[i0] = !actualTsumo;
                  } else {
                    // Epsilon actionIds order tedashi (0..33) before tsumogiri (34..67) on ties
                    flags[i0] = false;
                    flags[i1] = true;
                  }
                }
              });
              // Single-occurrence discard/riichi inference for legacy reviews without explicit c.tsumogiri
              list.forEach((c, idx) => {
                if (flags[idx] !== null || !isDiscardLikeAction(c.action)) return;
                const tc = actionTileCode(c.action);
                if (!tc) return;
                if (
                  idx === 0 &&
                  decObj &&
                  String(decObj.best || '') === String(decObj.actual || '') &&
                  rawRank > 1 &&
                  actualTsumo !== null
                ) {
                  flags[idx] = !actualTsumo;
                } else if (
                  actualTsumo !== null &&
                  rawRank === idx + 1 &&
                  decObj &&
                  String(c.action || '') === String(decObj.actual || '')
                ) {
                  flags[idx] = actualTsumo;
                } else if (drawnTile) {
                  if (tc !== drawnTile) flags[idx] = false;
                  else if (!hasDrawnDupInHand) flags[idx] = true;
                }
              });
            }
            const bestTsumo = (() => {
              if (!decObj || !supportsTsute || !isDiscardLikeAction(decObj.best)) return null;
              if (typeof decObj.best_tsumogiri === 'boolean') return decObj.best_tsumogiri;
              if (flags[0] !== null && flags[0] !== undefined) return flags[0];
              if (String(decObj.best || '') === String(decObj.actual || '') && rawRank > 1 && actualTsumo !== null) {
                return !actualTsumo;
              }
              return null;
            })();
            const actualCandIdx = (() => {
              if (!decObj) return -1;
              if (rawRank >= 1 && rawRank <= list.length) {
                if (String(list[rawRank - 1]?.action || '') === String(decObj.actual || '')) return rawRank - 1;
              }
              if (rawRank > list.length) return -1;
              if (actualTsumo !== null) {
                const exactIdx = list.findIndex(
                  (c, i) => String(c.action || '') === String(decObj.actual || '') && flags[i] === actualTsumo
                );
                if (exactIdx >= 0) return exactIdx;
              }
              return list.findIndex((c) => String(c.action || '') === String(decObj.actual || ''));
            })();
            const actualRankNum = rawRank > 0 ? rawRank : (actualCandIdx >= 0 ? actualCandIdx + 1 : 0);
            const isTsuteMismatch = Boolean(
              decObj &&
              supportsTsute &&
              String(decObj.actual || '') === String(decObj.best || '') &&
              ((bestTsumo !== null && actualTsumo !== null && bestTsumo !== actualTsumo) || actualRankNum > 1)
            );
            const isExactMatch = Boolean(
              decObj &&
              !isTsuteMismatch &&
              (actualRankNum === 1 || (actualRankNum <= 0 && String(decObj.actual || '') === String(decObj.best || '')))
            );
            return {
              counts,
              flags,
              actualTsumo,
              bestTsumo,
              actualCandIdx,
              actualRankNum,
              isTsuteMismatch,
              isExactMatch,
              supportsTsute,
            };
          };

          const decEvObj = curDec ? (roundEvents(state.roundIdx)[findDecisionEventIdx(state.roundIdx, curDec)] || null) : null;
          const primaryTsute = resolveDecTsute(curDec, { isProb: isProbModel, decEv: decEvObj });
          const otherTsute = otherDec ? resolveDecTsute(otherDec, { isProb: otherIsHolo2, decEv: decEvObj }) : null;
          const primaryHasTsute = Boolean(primaryTsute && primaryTsute.supportsTsute);
          const otherHasTsute = Boolean(otherTsute && otherTsute.supportsTsute);
          const candActionCounts = primaryTsute.counts;
          const candTsumoFlags = primaryTsute.flags;
          const actualTsumoResolved = primaryTsute.actualTsumo;
          const bestTsumoResolved = primaryTsute.bestTsumo;
          const actualCandIdx = primaryTsute.actualCandIdx;
          const actualRankNum = primaryTsute.actualRankNum;
          const isTsuteMismatch = primaryTsute.isTsuteMismatch;
          const isExactMatch = primaryTsute.isExactMatch;

          const isRiichiAction = (actionStr) => {
            const low = String(actionStr || '').trim().toLowerCase();
            return low === 'riichi' || low.startsWith('riichi:');
          };

          const tileMarkMap = {};
          const tileMarkTedashi = {};
          const tileMarkTsumogiri = {};
          const riichiMarkMap = {};
          const riichiMarkTedashi = {};
          const riichiMarkTsumogiri = {};
          const otherTileMarkMap = {};
          const otherTileMarkTedashi = {};
          const otherTileMarkTsumogiri = {};

          const resolveRiichiFallbackTile = (act, riichiTilesList) => {
            const tc = actionTileCode(act);
            if (tc && tc.toLowerCase() !== 'riichi') return tc;
            if (isRiichiAction(act) && Array.isArray(riichiTilesList) && riichiTilesList.length > 0) {
              return actionTileCode(riichiTilesList[0].action);
            }
            return '';
          };

          const actualTile = !hideAnswer && curDec && isAtDecision
            ? (resolveRiichiFallbackTile(curDec.actual, curDec.riichi_tiles) || (isRiichiAction(curDec.actual) && decEvObj ? String(decEvObj.pai || '') : ''))
            : '';
          const bestTile = !hideAnswer && curDec && isAtDecision
            ? resolveRiichiFallbackTile(curDec.best, curDec.riichi_tiles)
            : '';
          const actualIsRiichi = Boolean(!hideAnswer && curDec && isAtDecision && isRiichiAction(curDec.actual));
          const primaryBestIsRiichi = Boolean(!hideAnswer && curDec && isAtDecision && isRiichiAction(curDec.best));

          const populateRiichiFromTiles = (targetMap, riichiCand, riichiCandIdx, riichiTilesList, isActRiichi, actTile) => {
            if (!riichiCand || !Array.isArray(riichiTilesList) || !riichiTilesList.length) return false;
            const totalRProb = Math.max(0, Math.min(1, Number(riichiCand.prob || 0)));
            const rtSum = riichiTilesList.reduce((acc, rt) => acc + Math.max(0, Number(rt.prob || 0)), 0);
            let populated = false;
            riichiTilesList.forEach((rt, rtIdx) => {
              const rtc = actionTileCode(rt.action);
              if (!rtc || rtc.toLowerCase() === 'riichi' || targetMap[rtc]) return;
              const condProb = rtSum > 0 ? Math.max(0, Number(rt.prob || 0)) / rtSum : (rtIdx === 0 ? 1 : 0);
              const tileProb = Math.max(0, Math.min(1, totalRProb * condProb));
              targetMap[rtc] = {
                rank: riichiCandIdx + 1,
                prob: tileProb,
                condProb,
                totalRiichiProb: totalRProb,
                loss: Number(riichiCand.loss || 0),
                isBest: riichiCandIdx === 0 && rtIdx === 0,
                isActual: Boolean(isActRiichi && rtc === actTile),
                isRiichi: true,
              };
              populated = true;
            });
            return populated;
          };

          if (state.showMarks && !hideAnswer && curDec && isAtDecision) {
            let primaryRiichiCand = null;
            let primaryRiichiCandIdx = -1;
            cands.forEach((c, idx) => {
              const prob = c.prob != null ? Number(c.prob) : Math.max(0.01, Math.exp(-Number(c.loss || 0) * 60));
              const clampedProb = Math.max(0, Math.min(1, prob));
              if (isRiichiAction(c.action)) {
                if (!primaryRiichiCand) {
                  primaryRiichiCand = { ...c, prob: clampedProb };
                  primaryRiichiCandIdx = idx;
                }
                if (!isProbModel || !Array.isArray(curDec.riichi_tiles) || !curDec.riichi_tiles.length) {
                  const tc = actionTileCode(c.action);
                  if (!tc || tc.toLowerCase() === 'riichi') return;
                  const rEntry = {
                    rank: idx + 1,
                    prob: clampedProb,
                    loss: Number(c.loss || 0),
                    isBest: idx === 0,
                    isActual: idx === actualCandIdx,
                    tsumogiri: candTsumoFlags[idx],
                    isRiichi: true,
                  };
                  if (!riichiMarkMap[tc]) riichiMarkMap[tc] = rEntry;
                  if (primaryHasTsute) {
                    if (candTsumoFlags[idx] === true && !riichiMarkTsumogiri[tc]) riichiMarkTsumogiri[tc] = rEntry;
                    else if (candTsumoFlags[idx] === false && !riichiMarkTedashi[tc]) riichiMarkTedashi[tc] = rEntry;
                  }
                }
                return;
              }
              if (!isDiscardLikeAction(c.action)) return;
              const tc = actionTileCode(c.action);
              if (!tc) return;
              const entry = {
                rank: idx + 1,
                prob: clampedProb,
                loss: Number(c.loss || 0),
                isBest: idx === 0,
                isActual: idx === actualCandIdx,
                tsumogiri: candTsumoFlags[idx],
                isRiichi: false,
              };
              if (!tileMarkMap[tc]) tileMarkMap[tc] = entry;
              if (primaryHasTsute) {
                if (candTsumoFlags[idx] === true && !tileMarkTsumogiri[tc]) tileMarkTsumogiri[tc] = entry;
                else if (candTsumoFlags[idx] === false && !tileMarkTedashi[tc]) tileMarkTedashi[tc] = entry;
              }
            });
            if (isProbModel && primaryRiichiCand && Array.isArray(curDec.riichi_tiles) && curDec.riichi_tiles.length) {
              populateRiichiFromTiles(riichiMarkMap, primaryRiichiCand, primaryRiichiCandIdx, curDec.riichi_tiles, actualIsRiichi, actualTile);
            }
            const populateCompanionTileMarks = (compDec, compCands, compIsProb, compTsute, mapAll, mapTs, mapTe) => {
              if (!compDec || !compCands.length) return;
              const cFlags = compTsute ? compTsute.flags : [];
              const compSupportsTsute = Boolean(compTsute && compTsute.supportsTsute);
              let compRiichiCand = null;
              let compRiichiIdx = -1;
              compCands.forEach((oc, idx) => {
                const prob = oc.prob != null ? Number(oc.prob) : Math.max(0.01, Math.exp(-Number(oc.loss || 0) * 60));
                const clampedProb = Math.max(0, Math.min(1, prob));
                if (isRiichiAction(oc.action)) {
                  if (!compRiichiCand) {
                    compRiichiCand = { ...oc, prob: clampedProb };
                    compRiichiIdx = idx;
                  }
                  if (compIsProb && Array.isArray(compDec.riichi_tiles) && compDec.riichi_tiles.length) return;
                } else if (!isDiscardLikeAction(oc.action)) {
                  return;
                }
                const tc = actionTileCode(oc.action);
                if (!tc || tc.toLowerCase() === 'riichi') return;
                const oEntry = {
                  rank: idx + 1,
                  prob: clampedProb,
                  isBest: idx === 0,
                  tsumogiri: cFlags[idx] ?? null,
                  isRiichi: isRiichiAction(oc.action),
                };
                if (!mapAll[tc] || clampedProb > mapAll[tc].prob) mapAll[tc] = oEntry;
                if (compSupportsTsute) {
                  if (cFlags[idx] === true && (!mapTs[tc] || clampedProb > mapTs[tc].prob)) mapTs[tc] = oEntry;
                  else if (cFlags[idx] === false && (!mapTe[tc] || clampedProb > mapTe[tc].prob)) mapTe[tc] = oEntry;
                }
              });
              if (compIsProb && compRiichiCand && Array.isArray(compDec.riichi_tiles) && compDec.riichi_tiles.length) {
                const tmpOtherR = {};
                populateRiichiFromTiles(tmpOtherR, compRiichiCand, compRiichiIdx, compDec.riichi_tiles, false, '');
                Object.keys(tmpOtherR).forEach((rtc) => {
                  if (!mapAll[rtc] || tmpOtherR[rtc].prob > mapAll[rtc].prob) {
                    mapAll[rtc] = tmpOtherR[rtc];
                  }
                });
              }
            };
            if (otherDec && otherCands.length) {
              populateCompanionTileMarks(otherDec, otherCands, otherIsHolo2, otherTsute, otherTileMarkMap, otherTileMarkTsumogiri, otherTileMarkTedashi);
            }
            compareCompanions.forEach((comp) => {
              comp.tsute = comp.mv === state.otherModelVersion
                ? otherTsute
                : resolveDecTsute(comp.dec, { isProb: comp.isProb, decEv: decEvObj });
              comp.canSplitBars = Boolean(comp.tsute && comp.tsute.supportsTsute && hasDrawnDupInHand && drawnTile);
              if (comp.mv === state.otherModelVersion && otherDec && otherCands.length) {
                comp.tileMarkMap = otherTileMarkMap;
                comp.tileMarkTsumogiri = otherTileMarkTsumogiri;
                comp.tileMarkTedashi = otherTileMarkTedashi;
              } else {
                populateCompanionTileMarks(
                  comp.dec,
                  comp.cands,
                  comp.isProb,
                  comp.tsute,
                  comp.tileMarkMap,
                  comp.tileMarkTsumogiri,
                  comp.tileMarkTedashi
                );
              }
            });
          }

          // Build edited-board tile mark map when a live Board Edit result is active
          const editTileMarkMap = {};
          const editRiichiMarkMap = {};
          let editBestTile = '';
          let editBestIsRiichi = false;
          if (hasEditResult) {
            const wCands = Array.isArray(er.candidates) ? er.candidates : [];
            const editBestAct = er.best || (wCands[0] && wCands[0].action) || '';
            editBestTile = resolveRiichiFallbackTile(editBestAct, er.riichi_tiles);
            editBestIsRiichi = isRiichiAction(editBestAct);
            let editRiichiCand = null;
            let editRiichiIdx = -1;
            wCands.forEach((wc, idx) => {
              const clampedProb = Math.max(0, Math.min(1, Number(wc.prob || 0)));
              if (isRiichiAction(wc.action)) {
                if (!editRiichiCand) {
                  editRiichiCand = { ...wc, prob: clampedProb };
                  editRiichiIdx = idx;
                }
                if (!Array.isArray(er.riichi_tiles) || !er.riichi_tiles.length) {
                  const tc = actionTileCode(wc.action);
                  if (tc && tc.toLowerCase() !== 'riichi' && !editRiichiMarkMap[tc]) {
                    editRiichiMarkMap[tc] = {
                      rank: idx + 1,
                      prob: clampedProb,
                      loss: Number(wc.loss || 0),
                      isBest: idx === 0,
                      isRiichi: true,
                    };
                  }
                }
                return;
              }
              if (!isDiscardLikeAction(wc.action)) return;
              const tc = actionTileCode(wc.action);
              if (!tc || editTileMarkMap[tc]) return;
              editTileMarkMap[tc] = {
                rank: idx + 1,
                prob: clampedProb,
                loss: Number(wc.loss || 0),
                isBest: idx === 0,
                isRiichi: false,
              };
            });
            if (editRiichiCand && Array.isArray(er.riichi_tiles) && er.riichi_tiles.length) {
              populateRiichiFromTiles(editRiichiMarkMap, editRiichiCand, editRiichiIdx, er.riichi_tiles, false, '');
            }
          }

          const fmtBarPct = (prob) => {
            const p = Math.max(0, Math.min(1, Number(prob || 0)));
            if (p >= 0.01) return `${Math.max(1, Math.min(100, Math.round(p * 100)))}%`;
            return '<1%';
          };
          const toRecBarStyle = (prob) => {
            const p = Math.max(0, Math.min(1, Number(prob || 0)));
            if (p <= 0) return 'height:0';
            return `height:calc(var(--bar-max, 68px) * ${p.toFixed(4)})`;
          };

          const activeTileMarkMap = hasEditResult ? editTileMarkMap : tileMarkMap;
          const activeRiichiMarkMap = hasEditResult ? editRiichiMarkMap : riichiMarkMap;
          const activeBestTile = hasEditResult ? editBestTile : bestTile;
          const activeBestIsRiichi = hasEditResult ? editBestIsRiichi : primaryBestIsRiichi;
          const editEngineName = (isExtraCur || isMiaiCur) ? (shortModelLabel(rev.model_version) || rev.model_version) : (isProbModel ? 'alpha-2' : 'Prism');
          const editToneCls = (isExtraCur || isMiaiCur) ? primaryToneCls : (isProbModel ? 'is-h' : 'is-p');
          const activeBarToneCls = hasEditResult ? editToneCls : primaryToneCls;
          // Overlay companion What-If results onto compareCompanions when active!
          let hasAnyCompEditResult = false;
          if (hasEditResult && compareCompanions.length > 0 && state.editResultsByModel) {
            compareCompanions.forEach((comp) => {
              const cKey = String(comp.mv || '').trim().toLowerCase();
              const cRes = state.editResultsByModel[cKey];
              if (
                cRes &&
                cRes.ok &&
                cRes.round_idx === state.roundIdx &&
                cRes.step_idx === state.eventIdx &&
                cRes.seat === state.seat
              ) {
                hasAnyCompEditResult = true;
                comp.editRes = cRes;
                comp.tileMarkMap = {};
                comp.tileMarkTsumogiri = {};
                comp.tileMarkTedashi = {};
                comp.canSplitBars = false;
                const ccList = Array.isArray(cRes.candidates) ? cRes.candidates : [];
                ccList.forEach((wc, idx) => {
                  const tc = actionTileCode(wc.action);
                  if (!tc || tc.toLowerCase() === 'riichi') return;
                  const p = Math.max(0, Math.min(1, Number(wc.prob || 0)));
                  if (!comp.tileMarkMap[tc] || p > comp.tileMarkMap[tc].prob) {
                    comp.tileMarkMap[tc] = {
                      rank: idx + 1,
                      prob: p,
                      ev: wc.ev != null ? Number(wc.ev) : null,
                      action: wc.action,
                      isBest: idx === 0,
                    };
                  }
                });
              } else {
                comp.editRes = null;
                comp.tileMarkMap = {};
              }
            });
          }
          const showDualNow = hasDualBars && (!hasEditResult || hasAnyCompEditResult);

          // Track swapped hand tiles (supports multiple stacked swaps)
          const pendingSwapFrom = state.edits.hand.map((h) => ({ oldTile: h.old_tile, newTile: h.new_tile, used: false }));

          const editedModelLbl = lang === 'ja' ? `${editEngineName} (編集)` : (lang === 'en' ? `${editEngineName} (Edited)` : (lang === 'zh-tw' ? `${editEngineName} (已編輯)` : `${editEngineName} (편집)`));
          const canSplitPrimaryBars = !hasEditResult && primaryHasTsute;
          const canSplitOtherBars = showDualNow && otherHasTsute;
          const otherBestTsumo = otherTsute ? otherTsute.bestTsumo : null;
          const activeDealInByTile = {};
          const activeDangerPtsByTile = {};
          const _baseFiveOf = (tc) => ({ '5mr': '5m', '5pr': '5p', '5sr': '5s' }[tc] || tc);
          const _collectDealInFromSource = (srcObj) => {
            if (!srcObj || typeof srcObj !== 'object') return;
            if (srcObj.hand_deal_in && typeof srcObj.hand_deal_in === 'object') {
              Object.entries(srcObj.hand_deal_in).forEach(([k, v]) => {
                if (k && v != null && Number.isFinite(Number(v))) activeDealInByTile[k] = Number(v);
              });
            }
            if (srcObj.hand_danger_points && typeof srcObj.hand_danger_points === 'object') {
              Object.entries(srcObj.hand_danger_points).forEach(([k, v]) => {
                if (k && v != null && Number.isFinite(Number(v))) activeDangerPtsByTile[k] = Number(v);
              });
            }
            if (Array.isArray(srcObj.candidates)) {
              srcObj.candidates.forEach((c) => {
                if (!c) return;
                const tc = actionTileCode(c.action);
                if (!tc) return;
                if (c.deal_in != null && Number.isFinite(Number(c.deal_in)) && activeDealInByTile[tc] == null) {
                  activeDealInByTile[tc] = Number(c.deal_in);
                }
                if (c.danger_points != null && Number.isFinite(Number(c.danger_points)) && activeDangerPtsByTile[tc] == null) {
                  activeDangerPtsByTile[tc] = Number(c.danger_points);
                }
              });
            }
            if (Array.isArray(srcObj.riichi_tiles)) {
              srcObj.riichi_tiles.forEach((rt) => {
                if (!rt) return;
                const tc = actionTileCode(rt.action);
                if (!tc) return;
                if (rt.deal_in != null && Number.isFinite(Number(rt.deal_in)) && activeDealInByTile[tc] == null) {
                  activeDealInByTile[tc] = Number(rt.deal_in);
                }
                if (rt.danger_points != null && Number.isFinite(Number(rt.danger_points)) && activeDangerPtsByTile[tc] == null) {
                  activeDangerPtsByTile[tc] = Number(rt.danger_points);
                }
              });
            }
          };
          if (state.showMarks && !hideAnswer && isAtDecision) {
            if (hasEditResult && er) _collectDealInFromSource(er);
            else if (curDec && (isProbModel || curHasReadings)) _collectDealInFromSource(curDec);
          }
          const lookupHandDealIn = (tc) => {
            if (activeDealInByTile[tc] != null) return activeDealInByTile[tc];
            const b = _baseFiveOf(tc);
            if (activeDealInByTile[b] != null) return activeDealInByTile[b];
            return null;
          };
          const lookupHandDangerPts = (tc) => {
            if (activeDangerPtsByTile[tc] != null) return activeDangerPtsByTile[tc];
            const b = _baseFiveOf(tc);
            if (activeDangerPtsByTile[b] != null) return activeDangerPtsByTile[b];
            return null;
          };
          const fmtUnderDealInPct = (p) => {
            const v = Math.max(0, Math.min(1, Number(p || 0))) * 100;
            if (v < 0.05) return '0%';
            if (v >= 10) return `${Math.round(v)}%`;
            return `${v.toFixed(1)}%`;
          };
          const maxHandDealIn = displayHandItems.reduce((mx, item) => {
            const v = lookupHandDealIn(item.tile);
            return (v != null && v > mx) ? v : mx;
          }, -1);
          const hasAnyHandDealIn = effShowDealIn && maxHandDealIn >= 0.01;
          const hasAnyExtremeDealIn = hasAnyHandDealIn && maxHandDealIn >= 0.25;
          const normQuizAct = (a) => {
            const raw = String(a || '').trim();
            if (!raw) return '';
            const low = raw.toLowerCase();
            if (low === 'pass' || low === 'none' || low === 'skip') return 'skip';
            if (low === 'reach' || low === 'riichi') return 'riichi';
            if (low === 'kita' || low === 'nukidora' || low === 'nukidora:n') return 'nukidora';
            if (low === 'ron' || low === 'tsumo' || low === 'kyushu') return low;
            if (raw.includes(':')) {
              const [p, r] = raw.split(':', 2);
              const pl = p.toLowerCase() === 'reach' ? 'riichi' : p.toLowerCase();
              const cleanR = String(r || '').replace(/5mr/g, '0m').replace(/5pr/g, '0p').replace(/5sr/g, '0s');
              return `${pl}:${cleanR}`;
            }
            return raw.replace(/5mr/g, '0m').replace(/5pr/g, '0p').replace(/5sr/g, '0s');
          };
          const quizPickActionRaw = (state.quizMode && !hideAnswer && isAtDecision && !hasEditResult)
            ? String(state.quizPickAction || (state.quizGradeResult && state.quizGradeResult.pickedAction) || '').trim()
            : '';
          const quizPickNorm = normQuizAct(quizPickActionRaw);
          const quizPickTile = quizPickActionRaw ? (state.quizPick || actionTileCode(quizPickActionRaw) || '') : '';
          const quizPickIsDrawn = state.quizPickIsDrawn !== null && state.quizPickIsDrawn !== undefined
            ? state.quizPickIsDrawn
            : ((state.quizGradeResult && state.quizGradeResult.pickedIsDrawn != null) ? state.quizGradeResult.pickedIsDrawn : null);
          const quizPickIsRiichi = Boolean(quizPickActionRaw && isRiichiAction(quizPickActionRaw));
          const hasQuizPick = Boolean(quizPickActionRaw);
          const legMyPickTxt = lang === 'ja' ? '自分の選択' : (lang === 'en' ? 'Your Pick' : (lang === 'zh-tw' ? '我的選擇' : '내 선택'));
          const myPickTileTag = lang === 'ja' ? '自分' : (lang === 'en' ? 'YOU' : (lang === 'zh-tw' ? '我選' : '내 선택'));
          const myPickRowTag = lang === 'ja' ? '自分' : (lang === 'en' ? 'YOU' : (lang === 'zh-tw' ? '我選' : '나'));

          let mkA = false;
          let mkB = false;
          let mkOB = false;
          let mkMy = false;
          let hasAnyRiichiBar = false;
          const markedTiles = new Set();
          const markedTedashiTiles = new Set();
          const markedRiichiTiles = new Set();
          const markedRiichiTedashiTiles = new Set();
          const markedOtherTiles = new Set();
          const markedOtherTedashiTiles = new Set();
          const povHandHtml = displayHandItems.map((item, slotIdx) => {
            const t = item.tile;
            const hasCopyInMain = mainHand.includes(t);
            const matchActSlot =
              actualTile &&
              t === actualTile &&
              (actualTsumoResolved === true && drawnTile === actualTile
                ? item.isDrawn
                : (actualTsumoResolved === false && mainHand.includes(actualTile) ? !item.isDrawn : true));
            const matchBestSlot =
              activeBestTile &&
              t === activeBestTile &&
              (canSplitPrimaryBars && bestTsumoResolved === true && drawnTile === activeBestTile
                ? item.isDrawn
                : (canSplitPrimaryBars && bestTsumoResolved === false && mainHand.includes(activeBestTile) ? !item.isDrawn : true));
            const matchOtherBestSlot =
              otherBestTile &&
              t === otherBestTile &&
              (canSplitOtherBars && otherBestTsumo === true && drawnTile === otherBestTile
                ? item.isDrawn
                : (canSplitOtherBars && otherBestTsumo === false && mainHand.includes(otherBestTile) ? !item.isDrawn : true));
            const matchMyPickSlot =
              hasQuizPick &&
              quizPickTile &&
              t === quizPickTile &&
              (quizPickIsDrawn === true && drawnTile === quizPickTile
                ? item.isDrawn
                : (quizPickIsDrawn === false && mainHand.includes(quizPickTile) ? !item.isDrawn : true));

            const isA = !hasEditResult && !mkA && Boolean(matchActSlot);
            const isB = !mkB && Boolean(matchBestSlot);
            const isOB = showDualNow && !mkOB && Boolean(matchOtherBestSlot) && (otherBestTile !== bestTile || (canSplitOtherBars && bestTsumoResolved !== null && otherBestTsumo !== bestTsumoResolved));
            const isMyPick = !hasEditResult && !mkMy && Boolean(matchMyPickSlot);
            const swapEntry = hasEditResult ? pendingSwapFrom.find((sw) => !sw.used && sw.newTile === t) : null;
            if (swapEntry) swapEntry.used = true;
            const isSwappedNew = Boolean(swapEntry);
            if (isA) mkA = true;
            if (isB) mkB = true;
            if (isOB) mkOB = true;
            if (isMyPick) mkMy = true;

            let markHtml = '';
            const tsuteSlotSuffix = hasCopyInMain && drawnTile === t
              ? ` (${item.isDrawn ? vtx.tsumogiri : vtx.tedashi})`
              : '';
            let tileTip = `${fmtActionDisplay(t)}${item.isDrawn ? vtx.drawnTitle : ''}${tsuteSlotSuffix}`;
            if (state.showMarks) {
              if (!hideAnswer && isAtDecision) {
                let info = null;
                if (canSplitPrimaryBars) {
                  if (item.isDrawn) {
                    info = tileMarkTsumogiri[t] || (!hasCopyInMain ? tileMarkMap[t] : null);
                  } else if (!markedTedashiTiles.has(t)) {
                    info = tileMarkTedashi[t] || (!(drawnTile === t && tileMarkTsumogiri[t]) ? tileMarkMap[t] : null);
                  }
                } else {
                  info = !markedTiles.has(t) ? activeTileMarkMap[t] : null;
                }

                let rInfo = null;
                if (canSplitPrimaryBars) {
                  if (item.isDrawn) {
                    rInfo = riichiMarkTsumogiri[t] || (!hasCopyInMain ? riichiMarkMap[t] : null);
                  } else if (!markedRiichiTedashiTiles.has(t)) {
                    rInfo = riichiMarkTedashi[t] || (!(drawnTile === t && riichiMarkTsumogiri[t]) ? riichiMarkMap[t] : null);
                  }
                } else {
                  rInfo = !markedRiichiTiles.has(t) ? activeRiichiMarkMap[t] : null;
                }

                const compInfos = showDualNow
                  ? compareCompanions.map((comp) => {
                      let ci = null;
                      if (comp.canSplitBars) {
                        if (item.isDrawn) {
                          ci = comp.tileMarkTsumogiri[t] || (!hasCopyInMain ? comp.tileMarkMap[t] : null);
                        } else if (!comp.markedTedashiTiles.has(t)) {
                          ci = comp.tileMarkTedashi[t] || (!(drawnTile === t && comp.tileMarkTsumogiri[t]) ? comp.tileMarkMap[t] : null);
                        }
                      } else if (!comp.markedTiles.has(t)) {
                        ci = comp.tileMarkMap[t] || null;
                      }
                      return { comp, info: ci };
                    })
                  : [];
                const anyCompInfo = compInfos.some((x) => Boolean(x.info));

                const isActNormal = isA && !actualIsRiichi && !hasEditResult;
                const isActRiichi = isA && actualIsRiichi && !hasEditResult;
                const isMyNormal = isMyPick && !quizPickIsRiichi && !hasEditResult;
                const isMyRiichi = isMyPick && quizPickIsRiichi && !hasEditResult;
                const isBestNormal = isB && !activeBestIsRiichi;
                const isBestRiichi = isB && activeBestIsRiichi;
                const pProb = info ? info.prob : 0;
                const rProb = rInfo ? rInfo.prob : 0;
                const hasRiichiBar = Boolean((rInfo && rProb > 0) || isActRiichi || isMyRiichi);
                const hasNormalBar = Boolean((info && pProb > 0) || isActNormal || isMyNormal || (info && !hasRiichiBar));
                const isPairNow = hasNormalBar && hasRiichiBar;
                if (hasRiichiBar) hasAnyRiichiBar = true;

                let showNormalPct = (hasNormalBar && pProb >= 0.01) || isActNormal || isMyNormal;
                let showRiichiPct = (hasRiichiBar && rProb >= 0.01) || isActRiichi || isMyRiichi;
                if (isPairNow && showNormalPct && showRiichiPct) {
                  if (pProb < 0.05 && !isBestNormal && !isActNormal && !isMyNormal && rProb >= 0.15) showNormalPct = false;
                  else if (rProb < 0.05 && !isBestRiichi && !isActRiichi && !isMyRiichi && pProb >= 0.15) showRiichiPct = false;
                }
                const pairCloseH = isPairNow && showNormalPct && showRiichiPct && Math.abs(pProb - rProb) < 0.30;
                const staggerNormal = pairCloseH && pProb > rProb;
                const staggerRiichi = pairCloseH && rProb >= pProb;
                const riichiMicroLbl = lang === 'en' ? 'R' : (lang === 'ja' || lang === 'zh-tw' ? '立直' : '리치');

                const normalPctCls = [
                  'rv-rec-pct',
                  isBestNormal ? `is-best ${activeBarToneCls}` : (isActNormal ? 'is-act' : (isMyNormal ? 'is-mypick' : '')),
                  (isBestNormal || isActNormal || isMyNormal || pProb >= 0.10) ? 'is-hi' : 'is-minor',
                  isPairNow ? 'is-pair-pct' : '',
                  staggerNormal ? 'is-pair-stagger' : '',
                ].filter(Boolean).join(' ');
                const riichiPctCls = [
                  'rv-rec-pct is-riichi',
                  isBestRiichi ? 'is-best' : (isActRiichi ? 'is-act' : (isMyRiichi ? 'is-mypick' : '')),
                  (isBestRiichi || isActRiichi || isMyRiichi || rProb >= 0.10) ? 'is-hi' : 'is-minor',
                  isPairNow ? 'is-pair-pct' : '',
                  staggerRiichi ? 'is-pair-stagger' : '',
                ].filter(Boolean).join(' ');

                const normalPctSpan = showNormalPct ? `<span class="${normalPctCls}">${fmtBarPct(pProb)}</span>` : '';
                const riichiPctSpan = showRiichiPct ? `<span class="${riichiPctCls}"><i class="rv-riichi-micro">${esc(riichiMicroLbl)}</i><span>${fmtBarPct(rProb)}</span></span>` : '';

                const markPrimarySlot = () => {
                  if (canSplitPrimaryBars) {
                    if (!item.isDrawn && (info || isActNormal || isMyNormal)) markedTedashiTiles.add(t);
                    if (!item.isDrawn && (rInfo || isActRiichi || isMyRiichi)) markedRiichiTedashiTiles.add(t);
                  } else {
                    if (info || isActNormal || isMyNormal) markedTiles.add(t);
                    if (rInfo || isActRiichi || isMyRiichi) markedRiichiTiles.add(t);
                  }
                };
                const discardWord = lang === 'ja' ? '打牌' : (lang === 'en' ? 'Discard' : (lang === 'zh-tw' ? '切牌' : '타패'));
                const buildPrimaryTip = (lbl) => {
                  if (hasNormalBar && hasRiichiBar) {
                    return ` · ${lbl} ${discardWord} ${fmtProbPct(pProb)} · ${vtx.riichi} ${fmtProbPct(rProb)}`;
                  }
                  if (hasRiichiBar) {
                    return ` · ${lbl} ${vtx.riichi} ${fmtProbPct(rProb)}`;
                  }
                  return ` · ${lbl} ${info ? fmtProbPct(pProb) : '0.0%'}`;
                };

                if (showDualNow && (hasNormalBar || hasRiichiBar || anyCompInfo || isA || isMyPick)) {
                  markPrimarySlot();
                  const multiComp = compareCompanions.length >= 2;
                  let subBarsHtml = '';
                  let visibleSubCount = 0;
                  let compTipParts = '';
                  compInfos.forEach(({ comp, info: ci }) => {
                    if (comp.canSplitBars) {
                      if (!item.isDrawn && ci) comp.markedTedashiTiles.add(t);
                    } else if (ci) {
                      comp.markedTiles.add(t);
                    }
                    const cProb = ci ? ci.prob : 0;
                    const cRiichiTag = ci && ci.isRiichi ? ` ${vtx.riichi}` : '';
                    compTipParts += ` · ${comp.shortLabel}${cRiichiTag} ${ci ? fmtProbPct(cProb) : '-'}`;
                    if (cProb > 0) {
                      visibleSubCount += 1;
                      const tone = ci && ci.isRiichi
                        ? (multiComp ? `${comp.toneCls} is-riichi-cap` : 'is-riichi-sub')
                        : comp.toneCls;
                      subBarsHtml += `<span class="rv-rec-bar is-sub ${tone}" style="${toRecBarStyle(cProb)}"></span>`;
                    }
                  });
                  tileTip += `${(hasNormalBar || hasRiichiBar) ? buildPrimaryTip(primaryShortLabel) : ` · ${primaryShortLabel} -`}${compTipParts}`;
                  const barSizeCls = isPairNow ? 'is-pair' : 'is-main';
                  const pBar = (hasNormalBar && (pProb > 0 || normalPctSpan))
                    ? `<span class="rv-rec-bar ${barSizeCls} ${activeBarToneCls}${pProb <= 0 ? ' is-zero' : ''}" style="${toRecBarStyle(pProb)}">${normalPctSpan}</span>`
                    : '';
                  const rBar = (hasRiichiBar && (rProb > 0 || riichiPctSpan))
                    ? `<span class="rv-rec-bar ${barSizeCls} is-riichi${rProb <= 0 ? ' is-zero' : ''}" style="${toRecBarStyle(rProb)}">${riichiPctSpan}</span>`
                    : '';
                  const totalVisibleBars = (pBar ? 1 : 0) + (rBar ? 1 : 0) + visibleSubCount;
                  const barsCls = totalVisibleBars >= 7
                    ? 'is-many'
                    : (totalVisibleBars === 6
                      ? 'is-hexa'
                      : (totalVisibleBars === 5
                        ? 'is-penta'
                        : (totalVisibleBars === 4 ? 'is-quad' : (totalVisibleBars === 3 ? 'is-triple' : 'is-dual'))));
                  markHtml = `<span class="rv-rec-bars ${barsCls}">${pBar}${rBar}${subBarsHtml}</span>`;
                } else if (hasNormalBar || hasRiichiBar || isA || isMyPick) {
                  markPrimarySlot();
                  const lblModel = hasEditResult ? editedModelLbl : primaryShortLabel;
                  tileTip += buildPrimaryTip(lblModel);
                  if (isPairNow) {
                    const pBar = `<span class="rv-rec-bar is-pair ${activeBarToneCls}${pProb <= 0 ? ' is-zero' : ''}" style="${toRecBarStyle(pProb)}">${normalPctSpan}</span>`;
                    const rBar = `<span class="rv-rec-bar is-pair is-riichi${rProb <= 0 ? ' is-zero' : ''}" style="${toRecBarStyle(rProb)}">${riichiPctSpan}</span>`;
                    markHtml = `<span class="rv-rec-bars is-pair-wrap">${pBar}${rBar}</span>`;
                  } else if (hasRiichiBar) {
                    const rBar = `<span class="rv-rec-bar is-single is-riichi${rProb <= 0 ? ' is-zero' : ''}" style="${toRecBarStyle(rProb)}">${riichiPctSpan}</span>`;
                    markHtml = `<span class="rv-rec-bars">${rBar}</span>`;
                  } else {
                    const sBar = `<span class="rv-rec-bar is-single ${activeBarToneCls}${pProb <= 0 ? ' is-zero' : ''}" style="${toRecBarStyle(pProb)}">${normalPctSpan}</span>`;
                    markHtml = `<span class="rv-rec-bars">${sBar}</span>`;
                  }
                } else {
                  markHtml = `<span class="rv-rec-bars${showDualNow ? ' is-dual' : ''}"></span>`;
                }
              } else {
                markHtml = `<span class="rv-rec-bars${showDualNow ? ' is-dual' : ''}"></span>`;
              }
            }

            if (isMyPick) {
              tileTip += ` · ${legMyPickTxt}`;
            }
            const isHandPickSel = isEditingBoard && state.editTarget && state.editTarget.kind === 'hand' && state.editTarget.slotIdx === slotIdx;
            let recFrameCls = '';
            if (isHandPickSel) {
              recFrameCls = ' is-whatif-pick';
            } else if (isSwappedNew) {
              recFrameCls = ' is-whatif-new';
            } else if (state.showMarks && !hideAnswer && isAtDecision) {
              if (isA && isB) recFrameCls = ' is-rec-match';
              else if (isA) recFrameCls = ' is-rec-act';
              else if (isB) recFrameCls = ` is-rec-ai ${activeBarToneCls}`;
              else if (isOB) recFrameCls = ` is-rec-other ${otherToneCls}`;
              if (isMyPick) {
                recFrameCls += recFrameCls ? ' is-has-mypick' : ' is-rec-mypick';
              }
            }
            const tileWrapCls = `rv-choice-tile${recFrameCls}`;
            const myPickTileTagHtml = (isMyPick && state.showMarks && !hideAnswer && isAtDecision && !isEditingBoard)
              ? `<span class="rv-mypick-tag" aria-hidden="true">${esc(myPickTileTag)}</span>`
              : '';
            let underDealInHtml = '';
            let hoverDangerPtsHtml = '';
            if (hasAnyHandDealIn && !isSwappedNew) {
              const diVal = lookupHandDealIn(t);
              if (diVal != null) {
                const diTone = dealInToneCls(diVal);
                let tracksHtml = '';
                if (diVal <= 0.25) {
                  // 0% ~ 25%: single bar
                  const w1 = diVal <= 0.0005 ? 0 : Math.min(100, Math.max(4, (diVal / 0.25) * 100));
                  tracksHtml = `<span class="rv-di-track"><span class="rv-di-fill ${diTone}" style="width:${w1.toFixed(1)}%"></span></span>`;
                } else if (diVal <= 0.50) {
                  // 25% ~ 50%: two bars (Bar 1 full Red + Bar 2 fills Crimson)
                  const w2 = Math.min(100, Math.max(6, ((diVal - 0.25) / 0.25) * 100));
                  tracksHtml =
                    `<span class="rv-di-track"><span class="rv-di-fill is-high" style="width:100%"></span></span>` +
                    `<span class="rv-di-track is-second"><span class="rv-di-fill is-extreme" style="width:${w2.toFixed(1)}%"></span></span>`;
                } else if (diVal <= 0.75) {
                  // 50% ~ 75%: Boss HP wrap onto Bar 1 (Purple overlapping full Red) + Bar 2 stays full Crimson
                  const w3 = Math.min(100, Math.max(6, ((diVal - 0.50) / 0.25) * 100));
                  const edge3 = w3 < 99.5 ? ' is-edge' : '';
                  tracksHtml =
                    `<span class="rv-di-track is-base-red"><span class="rv-di-fill is-critical${edge3}" style="width:${w3.toFixed(1)}%"></span></span>` +
                    `<span class="rv-di-track is-second"><span class="rv-di-fill is-extreme" style="width:100%"></span></span>`;
                } else {
                  // 75% ~ 100%: Bar 1 full Purple + Boss HP wrap onto Bar 2 (Obsidian overlapping full Crimson)
                  const w4 = Math.min(100, Math.max(6, ((diVal - 0.75) / 0.25) * 100));
                  const edge4 = w4 < 99.5 ? ' is-edge' : '';
                  tracksHtml =
                    `<span class="rv-di-track"><span class="rv-di-fill is-critical" style="width:100%"></span></span>` +
                    `<span class="rv-di-track is-second is-base-crimson"><span class="rv-di-fill is-lethal${edge4}" style="width:${w4.toFixed(1)}%"></span></span>`;
                }
                const diPctTxt = fmtUnderDealInPct(diVal);
                const dpVal = effShowDangerPts ? lookupHandDangerPts(t) : null;
                const hasHoverDp = effShowDangerPts && dpVal != null && Number.isFinite(dpVal) && dpVal >= 1000 && diVal >= 0.01;
                tileTip += ` · ${dealInShortLbl} ${fmtDealInPct(diVal)}${hasHoverDp ? ` · ${dangerPtsShortLbl} ${fmtDangerPtsFull(dpVal)}` : ''}`;
                underDealInHtml = `<span class="rv-di-under ${diTone}"><span class="rv-di-tracks">${tracksHtml}</span><span class="rv-di-pct">${esc(diPctTxt)}</span></span>`;
                if (hasHoverDp) {
                  hoverDangerPtsHtml = `<span class="rv-dp-hover ${diTone}"><span class="rv-dp-h-di">${esc(dealInShortLbl)} <b>${esc(diPctTxt)}</b></span><span class="rv-dp-h-dp ${dangerPtsToneCls(dpVal)}">${renderDangerPtsIcon(11)}<span class="rv-dp-h-lbl">${esc(dangerPtsShortLbl)}</span><b class="rv-dp-h-pts">${esc(fmtDangerPtsShort(dpVal))}</b></span></span>`;
                }
              } else {
                underDealInHtml = '<span class="rv-di-under is-empty"></span>';
              }
            }

            return `
              <button type="button" class="rv-choice${item.isDrawn ? ' is-drawn' : ''}${isEditingBoard ? ' is-whatif-hover' : ''}" data-quiz-tile="${esc(t)}" data-hand-drawn="${item.isDrawn ? '1' : '0'}" data-hand-idx="${slotIdx}" title="${esc(tileTip)}">
                ${markHtml}
                <span class="${tileWrapCls}">
                  ${renderTile(t, { size: 'hd', clickable: true })}
                  ${myPickTileTagHtml}
                  ${hoverDangerPtsHtml}
                </span>
                ${isSwappedNew ? `<span class="rv-swap-lbl">${esc(fmtActionDisplay(swapEntry.oldTile))}→</span>` : underDealInHtml}
              </button>
            `;
          }).join('');

          // 37-tile Picker Popover (works for hand, river, dora, and meld edits with live unseen counts!)
          const editPickerHtml = (() => {
            if (!isEditingBoard || !state.editTarget) return '';
            const tgt = state.editTarget;
            const baseOf = (tc) => ({ '5mr': '5m', '5pr': '5p', '5sr': '5s' }[tc] || tc);
            const isHonor = (tc) => ['E', 'S', 'W', 'N', 'P', 'F', 'C'].includes(tc);
            const seenBase = {};
            const seenExact = {};
            const addSeen = (tc) => {
              if (!tc || tc === 'back') return;
              const b = baseOf(tc);
              seenBase[b] = (seenBase[b] || 0) + 1;
              seenExact[tc] = (seenExact[tc] || 0) + 1;
            };
            const removeSeen = (tc) => {
              if (!tc || tc === 'back') return;
              const b = baseOf(tc);
              seenBase[b] = Math.max(0, (seenBase[b] || 0) - 1);
              seenExact[tc] = Math.max(0, (seenExact[tc] || 0) - 1);
            };
            effDora.forEach(addSeen);
            effRivers.forEach((rv) => (rv || []).forEach((d) => {
              if (d && !d.called) addSeen(d.pai);
            }));
            effMelds.forEach((ml) => (ml || []).forEach((m) => {
              if (!m) return;
              if (m.called) addSeen(m.called);
              (m.consumed || []).forEach(addSeen);
              if (m.added) addSeen(m.added);
            }));
            povHandList.forEach(addSeen);

            // Exclude the tile(s) currently being replaced
            let meldTargetObj = null;
            let meldSize = 0;
            if (tgt.kind === 'meld') {
              meldTargetObj = (effMelds[tgt.seat] || [])[tgt.meldIdx] || null;
              if (meldTargetObj) {
                meldSize = (meldTargetObj.called ? 1 : 0) + (meldTargetObj.consumed || []).length + (meldTargetObj.added ? 1 : 0);
                // Temporarily free all tiles of this meld when estimating non-same-base replacement availability
                if (meldTargetObj.called) removeSeen(meldTargetObj.called);
                (meldTargetObj.consumed || []).forEach(removeSeen);
                if (meldTargetObj.added) removeSeen(meldTargetObj.added);
              }
            } else {
              removeSeen(tgt.tile);
            }

            const remFor = (tc) => {
              const b = baseOf(tc);
              const baseLeft = Math.max(0, 4 - (seenBase[b] || 0));
              if (baseLeft <= 0) return 0;
              if (tc === '5mr' || tc === '5pr' || tc === '5sr') {
                return (seenExact[tc] || 0) >= 1 ? 0 : 1;
              }
              if (tc === '5m' || tc === '5p' || tc === '5s') {
                return Math.max(0, Math.min(baseLeft, 3 - (seenExact[tc] || 0)));
              }
              return baseLeft;
            };

            // Check meld-specific legality for candidate tile tc
            const canPickTile = (tc) => {
              if (tc === tgt.tile) return false;
              if (tgt.kind === 'meld' && meldTargetObj) {
                const mType = meldTargetObj.type;
                const sameBase = baseOf(tc) === baseOf(tgt.tile);
                if (sameBase) {
                  // Red-5 toggle on the single slot: check only other tiles in meld + rest of board
                  const otherMeldTiles = [
                    ...(meldTargetObj.called ? [meldTargetObj.called] : []),
                    ...(meldTargetObj.consumed || []),
                    ...(meldTargetObj.added ? [meldTargetObj.added] : []),
                  ];
                  let skipOne = false;
                  let ex = seenExact[tc] || 0;
                  otherMeldTiles.forEach((mt) => {
                    if (!skipOne && mt === tgt.tile) { skipOne = true; return; }
                    if (mt === tc) ex += 1;
                  });
                  if (tc === '5mr' || tc === '5pr' || tc === '5sr') return ex < 1;
                  if (tc === '5m' || tc === '5p' || tc === '5s') return ex < 3;
                  return true;
                }
                if (mType === 'chi') {
                  return !isHonor(tc) && remFor(tc) > 0;
                }
                // pon / daiminkan / ankan / kakan: needs full 3 or 4 copies of base tile
                const need = meldSize >= 4 ? 4 : 3;
                return (4 - (seenBase[baseOf(tc)] || 0)) >= need && remFor(tc) > 0;
              }
              return remFor(tc) > 0;
            };

            const groups = [
              pnum === 3
                ? ['1m', '9m']
                : ['1m', '2m', '3m', '4m', '5mr', '5m', '6m', '7m', '8m', '9m'],
              ['1p', '2p', '3p', '4p', '5pr', '5p', '6p', '7p', '8p', '9p'],
              ['1s', '2s', '3s', '4s', '5sr', '5s', '6s', '7s', '8s', '9s'],
              ['E', 'S', 'W', 'N', 'P', 'F', 'C'],
            ];
            let pickTitle = '';
            const tileDisp = fmtActionDisplay(tgt.tile);
            if (tgt.kind === 'hand') {
              pickTitle = lang === 'ja' ? `手牌 ${tileDisp} を入れ替え` : (lang === 'en' ? `Replace hand tile ${tileDisp}` : (lang === 'zh-tw' ? `替換手牌 ${tileDisp}` : `손패 ${tileDisp} 대신 넣을 패 선택`));
            } else if (tgt.kind === 'dora') {
              pickTitle = lang === 'ja' ? `ドラ表示牌 #${tgt.doraIdx + 1} (${tileDisp}) を変更` : (lang === 'en' ? `Edit dora indicator #${tgt.doraIdx + 1} (${tileDisp})` : (lang === 'zh-tw' ? `變更寶牌指示牌 #${tgt.doraIdx + 1} (${tileDisp})` : `도라 표시패 #${tgt.doraIdx + 1} (${tileDisp}) 변경`));
            } else if (tgt.kind === 'river') {
              const who = relSeatLabel(tgt.seat, state.seat, pnum, lang);
              pickTitle = lang === 'ja' ? `${who}の捨て牌 (${tileDisp}) を変更` : (lang === 'en' ? `Edit ${who} discard (${tileDisp})` : (lang === 'zh-tw' ? `變更 ${who} 的捨牌 (${tileDisp})` : `${who} 버림패 (${tileDisp}) 변경`));
            } else if (tgt.kind === 'meld') {
              const who = relSeatLabel(tgt.seat, state.seat, pnum, lang);
              const mtLbl = tgt.mtype === 'chi'
                ? (lang === 'ja' ? 'チー' : (lang === 'en' ? 'Chi' : (lang === 'zh-tw' ? '吃' : '치')))
                : (tgt.mtype === 'pon'
                  ? (lang === 'ja' ? 'ポン' : (lang === 'en' ? 'Pon' : (lang === 'zh-tw' ? '碰' : '퐁')))
                  : (lang === 'ja' ? 'カン' : (lang === 'en' ? 'Kan' : (lang === 'zh-tw' ? '槓' : '깡'))));
              pickTitle = lang === 'ja'
                ? `${who}の副露(${mtLbl} · ${tileDisp})を変更`
                : (lang === 'en'
                  ? `Edit ${who} ${mtLbl} meld (${tileDisp})`
                  : (lang === 'zh-tw' ? `變更 ${who} 的副露 (${mtLbl} · ${tileDisp})` : `${who} ${mtLbl} 후로 (${tileDisp}) 변경`));
            }
            const kbdHintText = lang === 'ja'
              ? '1~9・0・m/s/p/z 選択 · Enter/Space 適用'
              : (lang === 'en'
                ? '1-9 · 0 · m/s/p/z cycle · Enter/Space apply'
                : (lang === 'zh-tw'
                  ? '1~9・0・m/s/p/z 切換 · Enter/Space 套用'
                  : '1~9 · 0 · m·s·p·z 순환 · Enter/Space 적용'));
            return `
              <div class="rv-whatif-picker" id="rv-whatif-picker">
                <div class="rv-whatif-picker-head">
                  <span class="rv-whatif-picker-title">${esc(pickTitle)}</span>
                  <span class="rv-whatif-kbd-hint" id="rv-whatif-kbd-hint">${esc(kbdHintText)}</span>
                  <button type="button" class="btn btn-sm" id="rv-whatif-close-picker">✕</button>
                </div>
                <div class="rv-whatif-groups">
                  ${groups.map((grp) => `
                    <div class="rv-whatif-row">
                      ${grp.map((tc) => {
                        const rem = remFor(tc);
                        const disabled = !canPickTile(tc) || state.editLoading;
                        return `
                          <button type="button" class="rv-whatif-tile-btn${disabled ? ' is-disabled' : ''}" data-whatif-new="${esc(tc)}"${disabled ? ' disabled' : ''} title="${esc(fmtActionDisplay(tc))} (${rem})">
                            ${renderTile(tc, { size: 'xs' })}
                            <span class="rv-whatif-rem">${rem}</span>
                          </button>
                        `;
                      }).join('')}
                    </div>
                  `).join('')}
                </div>
              </div>
            `;
          })();

          const legActTxt = lang === 'ja' ? '実打' : (lang === 'en' ? 'Actual' : (lang === 'zh-tw' ? '實戰切牌' : '실제 타패'));
          const legAiTxt = lang === 'ja' ? 'AI推奨' : (lang === 'en' ? 'AI #1' : (lang === 'zh-tw' ? 'AI 推薦' : 'AI 1순위'));
          const editBtnLbl = lang === 'ja' ? '局面編集' : (lang === 'en' ? 'Edit Board' : (lang === 'zh-tw' ? '局面編輯' : '국면 편집'));
          const editExitLbl = lang === 'ja' ? '編集終了' : (lang === 'en' ? 'Done Editing' : (lang === 'zh-tw' ? '結束編輯' : '편집 끝내기'));
          const editResetAllLbl = lang === 'ja' ? 'すべて戻す' : (lang === 'en' ? 'Reset All' : (lang === 'zh-tw' ? '全部重設' : '모두 되돌리기'));
          const editHintShort = lang === 'ja'
            ? '手牌・捨て牌・ドラ表示牌・副露牌・点数/本場/供託をクリック'
            : (lang === 'en'
              ? 'Click hand, river, dora, meld, or score/honba/sticks'
              : (lang === 'zh-tw' ? '點擊手牌、捨牌、寶牌指示牌、副露牌或點數/本場/供託' : '손패·버림패·도라표시패·후로패·점수/본장/공탁 클릭'));
          const isRawPaipu = Boolean(rev && (rev.is_raw_paipu || rev.model_version === 'raw-paipu'));
          const canStartAiFromRaw = isRawPaipu && !isEmbedQuiz && typeof window.__paipuStartAiReviewFromRaw === 'function';
          const startAiFromRawLbl = lang === 'ja' ? 'AI検討を開始' : (lang === 'en' ? 'Start AI Review' : (lang === 'zh-tw' ? '開始 AI 覆盤' : 'AI 복기하기'));
          const playFromHereLbl = lang === 'ja' ? '▶ 続きから' : (lang === 'en' ? '▶ Play On' : (lang === 'zh-tw' ? '▶ 接續對局' : '▶ 이어 치기'));
          const returnMatchLbl = lang === 'ja' ? '← 対局に戻る' : (lang === 'en' ? '← Back to Match' : (lang === 'zh-tw' ? '← 返回對局' : '← 대국 복귀'));
          const canPlayFromHere = !isEmbedQuiz && !isRawPaipu && typeof window.__paipuPlayFromPosition === 'function' && Array.isArray(rnd?.events) && rnd.events.length > 0;
          const canOpenFreeEditor = !isEmbedQuiz && typeof window.__paipuOpenInEditor === 'function' && Array.isArray(rnd?.events) && rnd.events.length > 0;
          const freeEditBtnLbl = lang === 'ja' ? '自由編集' : (lang === 'en' ? 'Free Edit' : (lang === 'zh-tw' ? '自由編輯' : '자유 편집'));
          const canReturnLiveMatch = !isEmbedQuiz && typeof window.__paipuCanReturnToLiveMatch === 'function' && window.__paipuCanReturnToLiveMatch();
          const editControlsHtml = (canBoardEdit || canPlayFromHere || canOpenFreeEditor)
            ? `<span class="rv-hand-whatif-ctrl">
                ${canBoardEdit && !isRawPaipu ? `<button type="button" class="rv-whatif-btn${isEditingBoard ? ' active' : ''}" id="rv-edit-toggle" title="${esc(`${editEngineName} ${editBtnLbl}`)}">${esc(isEditingBoard ? editExitLbl : editBtnLbl)}${activeEditCount > 0 ? ` (${activeEditCount})` : ''}</button>` : ''}
                ${canOpenFreeEditor ? `<button type="button" class="rv-whatif-btn is-free-edit" id="rv-open-scenario-editor" title="${esc(t4('현재 국면을 국면 제작기로 열어 버림패·후로·리치 자유 편집', 'この局面を局面作成エディタで自由に編集（捨て牌・副露・立直）', 'Open this exact board in Scenario Studio to freely edit discards, melds, and riichi', '在局面製作器開啟此局面，自由編輯捨牌、副露與立直'))}">${esc(freeEditBtnLbl)}</button>` : ''}
                ${canPlayFromHere ? `<button type="button" class="rv-whatif-btn is-playon" id="rv-play-from-here" title="${esc(t4('이 국면부터 AI 대국으로 이어 치기', 'この局面からAI対局で続きを打つ', 'Continue playing this position against live AI', '從此局面接續進行 AI 對局'))}">${esc(playFromHereLbl)}</button>` : ''}
                ${activeEditCount > 0 ? `<button type="button" class="rv-whatif-reset-btn" id="rv-edit-reset-bar">${esc(editResetAllLbl)}</button>` : ''}
                ${isEditingBoard && !state.editTarget ? `<span class="rv-whatif-hint">${esc(editHintShort)}</span>` : ''}
              </span>`
            : '';
          // Self Kita now lives cleanly inside self's board river-right pocket (.rv-kita-meld.is-seat-pocket)
          const selfKitaHtml = '';
          const selfKitaBoardHtml = '';
          const handEditControlsHtml = ((canBoardEdit || canPlayFromHere) && (!state.quizMode || isEditingBoard)) ? editControlsHtml : '';
          const useCompactLegend = Boolean(showDualNow && compareCompanions.length >= 2);
          const legPrimaryLbl = hasEditResult
            ? editedModelLbl
            : (useCompactLegend ? modelAbbr2(rev.model_version) : primaryFullLabel);
          const legActDisp = useCompactLegend
            ? t4('실제', '打', 'Act', '實戰')
            : legActTxt;
          const legAiDisp = useCompactLegend
            ? t4('1위', '1位', '#1', '第1')
            : legAiTxt;
          const showLegendGroup = Boolean(state.showMarks && !hideAnswer && !isRawPaipu);
          const handLegendHtml = showLegendGroup || Boolean(handEditControlsHtml)
            ? `<div class="rv-hand-legend${useCompactLegend ? ' is-compact-leg' : ''}">
                ${showLegendGroup ? `
                  <div class="rv-hand-leg-group">
                    <span class="rv-hand-leg-item"${!hasEditResult ? ` data-rv-model-tip="${esc(rev.model_version)}"` : ''} title="${esc(hasEditResult ? editedModelLbl : primaryFullLabel)}"><i class="rv-leg-swatch ${activeBarToneCls}"></i>${esc(legPrimaryLbl)}</span>
                    ${hasAnyRiichiBar ? `<span class="rv-hand-leg-item"><i class="rv-leg-swatch is-riichi"></i>${esc(vtx.riichi)}</span>` : ''}
                    ${showDualNow ? compareCompanions.map((comp) => `<button type="button" class="rv-hand-leg-btn" data-rv-switch-model="${esc(comp.mv)}" data-rv-model-tip="${esc(comp.mv)}" title="${esc(comp.fullLabel)}" aria-label="${esc(`${comp.fullLabel} · ${vtx.switchToModel}`)}"><i class="rv-leg-swatch ${comp.toneCls}"></i>${esc(useCompactLegend ? comp.abbrevLabel : comp.shortLabel)}</button>`).join('') : ''}
                    ${!hasEditResult ? `<span class="rv-hand-leg-item" title="${esc(legActTxt)}"><i class="rv-leg-frame is-act"></i>${esc(legActDisp)}</span>` : ''}
                    <span class="rv-hand-leg-item" title="${esc(legAiTxt)}"><i class="rv-leg-frame ${activeBarToneCls}"></i>${esc(legAiDisp)}</span>
                    ${hasQuizPick && quizPickTile ? `<span class="rv-hand-leg-item"><i class="rv-leg-frame is-mypick"></i>${esc(legMyPickTxt)}</span>` : ''}
                    ${hasAnyHandDealIn ? `<span class="rv-hand-leg-item" title="${esc(vtx.dealInLegendTip)}"><i class="rv-leg-swatch is-dealin"></i>${esc(dealInShortLbl)}</span>` : ''}
                  </div>
                ` : ''}
                ${handEditControlsHtml}
              </div>`
            : '';

          const selfMeldsHtml = board
            ? renderMeldsHtml(effMelds[state.seat], 'ml', {
                seatIdx: state.seat,
                isEdit: isEditingBoard,
                editTarget: state.editTarget,
                meldEdits: state.edits.melds,
              })
            : '';

          // Decision analysis card (Gokujan conclusion + Miai dcard vs + unified Engine Comparison Matrix)
          const bestCand = cands[0] || null;
          const actualCand = actualCandIdx >= 0 ? cands[actualCandIdx] : null;
          const bestProb = bestCand && bestCand.prob != null ? Number(bestCand.prob) : 1.0;
          const actProb = actualCand && actualCand.prob != null
            ? Number(actualCand.prob)
            : (curDec && curDec.prob != null ? Number(curDec.prob) : (curDec ? Math.max(0.01, Math.exp(-Number(curDec.ev_loss || 0) * 60)) : 0));
          const trigPai = (curDec && (curDec.trigger_pai || (curDec.context && curDec.context.trigger_pai))) || '';
          const prevEvForMeld = (rnd && Array.isArray(rnd.events) && state.eventIdx > 0 && state.eventIdx <= rnd.events.length)
            ? rnd.events[state.eventIdx - 1]
            : null;
          const meldTrigPai = trigPai || (
            prevEvForMeld && (prevEvForMeld.type === 'dahai' || prevEvForMeld.type === 'kakan' || prevEvForMeld.type === 'nukidora' || prevEvForMeld.type === 'kita')
              ? String(prevEvForMeld.pai || (prevEvForMeld.type === 'nukidora' || prevEvForMeld.type === 'kita' ? 'N' : ''))
              : ''
          );
          const meldTrigActor =
            prevEvForMeld && prevEvForMeld.actor != null
              ? Number(prevEvForMeld.actor)
              : (board && board.lastDiscardSeat >= 0 ? board.lastDiscardSeat : null);
          const meldSideFor = (actStr) =>
            resolveActionMeldSidePos(actStr, state.seat, meldTrigActor, pnum, effMelds[state.seat]);
          const bestVsTilesHtml = curDec ? renderVsTiles(curDec.best, String(curDec.best || '').toLowerCase() === 'ron' ? meldTrigPai : '', meldTrigPai, meldSideFor(curDec.best)) : '';
          const actVsTilesHtml = curDec ? renderVsTiles(curDec.actual, String(curDec.actual || '').toLowerCase() === 'ron' ? meldTrigPai : '', meldTrigPai, meldSideFor(curDec.actual)) : '';
          const bestVsIsMeld = bestVsTilesHtml.includes('is-meld');
          const actVsIsMeld = actVsTilesHtml.includes('is-meld');
          const isMinogashiDec = curDec && curDec.category === 'agari' && String(curDec.actual || '').toLowerCase() === 'skip';
          const decCatBadge = curDec ? (isMinogashiDec ? vtx.minogashi : categoryLabel(curDec.category, lang)) : '';
          const probGapPct = Math.max(0, (bestProb - actProb) * 100);

          // Inline Call / Special-Action recommendation box
          // - Strictly only when `isAtDecision` is true (never lingers on other steps!)
          // - Pure call/reaction turns: rendered INSIDE `.rv-self-row` right over the empty `.rv-rec-bars`
          //   vertical band (0px height change across Detail UI, Simple UI, and mobile!)
          // - Own-turn special non-discard actions (ankan/kakan/tsumo/kita/kyushu): rendered as a slim
          //   inline pill inside `.rv-hand-legend` / top-right corner (0px height change, zero bar overlap!)
          const callRecSetup = (() => {
            if (!curDec || !isAtDecision || !state.showMarks || hideAnswer || isEditingBoard || isRawPaipu) {
              return { barHtml: '', ownInlineHtml: '', hasBar: false, isPureCall: false };
            }
            const rawList = Array.isArray(cands) && cands.length > 0
              ? cands
              : [
                  curDec.best ? { action: curDec.best, prob: curDec.best_prob ?? bestProb } : null,
                  curDec.actual && !actionsMatch(curDec.actual, curDec.best, trigPai)
                    ? { action: curDec.actual, prob: curDec.actual_prob ?? actProb }
                    : null,
                ].filter(Boolean);
            const nonDiscardCands = rawList.filter((c) => c && c.action && !isDiscardLikeAction(c.action));
            if (nonDiscardCands.length === 0) {
              return { barHtml: '', ownInlineHtml: '', hasBar: false, isPureCall: false };
            }
            const hasDiscardCands = rawList.some((c) => c && c.action && isDiscardLikeAction(c.action));
            const isPureCall = !hasDiscardCands;

            // Keep meaningful options (best, actual, skip on pure call, or prob >= 1%)
            // so multi-Chi + aka spots show all relevant options without 0% noise.
            const filtered = nonDiscardCands.filter((c) => {
              const p = c.prob != null ? Number(c.prob) : 0;
              const isB = actionsMatch(c.action, curDec.best, trigPai);
              const isA = actionsMatch(c.action, curDec.actual, trigPai);
              const isS = isPureCall && /^(skip|pass|none)$/i.test(String(c.action || ''));
              return isB || isA || isS || p >= 0.01;
            });
            const pool = filtered.length > 0 ? filtered : nonDiscardCands.slice(0, 2);

            const shownCands = [];
            const seenActs = new Set();
            const pushCand = (c) => {
              if (!c || !c.action) return;
              const key = String(c.action);
              if (seenActs.has(key)) return;
              seenActs.add(key);
              shownCands.push(c);
            };
            const maxItems = isPureCall ? 8 : 3;
            pool.slice(0, maxItems).forEach(pushCand);
            if (isPureCall && curDec.actual && !isDiscardLikeAction(curDec.actual)) {
              const hasAct = shownCands.some((c) => actionsMatch(c.action, curDec.actual, trigPai));
              if (!hasAct) {
                const actFound = nonDiscardCands.find((c) => actionsMatch(c.action, curDec.actual, trigPai))
                  || { action: curDec.actual, prob: curDec.actual_prob ?? actProb };
                pushCand(actFound);
              }
            }

            const prevEvCall = (rnd && Array.isArray(rnd.events) && state.eventIdx > 0 && state.eventIdx <= rnd.events.length)
              ? rnd.events[state.eventIdx - 1]
              : null;
            const effCallTrigPai = trigPai || (
              isPureCall && prevEvCall && (prevEvCall.type === 'dahai' || prevEvCall.type === 'kakan' || prevEvCall.type === 'nukidora' || prevEvCall.type === 'kita')
                ? String(prevEvCall.pai || (prevEvCall.type === 'nukidora' || prevEvCall.type === 'kita' ? 'N' : ''))
                : ''
            );
            const hasRonInShown = shownCands.some((c) => String(c.action || '').toLowerCase() === 'ron');
            const hasCallInShown = shownCands.some((c) => /^(chi|pon|daiminkan)/i.test(String(c.action || '')));
            const trigLbl = hasRonInShown && !hasCallInShown
              ? (lang === 'ja' ? '和了' : (lang === 'en' ? 'Win' : (lang === 'zh-tw' ? '和牌' : '화료')))
              : (lang === 'ja' ? '鳴き' : (lang === 'en' ? 'Call' : (lang === 'zh-tw' ? '副露' : '후로')));
            const actTagLbl = lang === 'ja' ? '実打' : (lang === 'en' ? 'Act' : (lang === 'zh-tw' ? '實際' : '실제'));
            const matchTagLbl = lang === 'ja' ? '一致' : (lang === 'en' ? 'OK' : (lang === 'zh-tw' ? '一致' : '일치'));

            // Render full authentic meld blocks (5_46 sideways Chi, sideways Pon, stacked Kakan, Ankan)
            const renderCompactCallTok = (rawAct) => {
              const s = String(rawAct || '').trim();
              return renderActionToken(s, { size: 'xs', lang, triggerPai: effCallTrigPai });
            };

            const isDense = shownCands.length >= 4;
            const chipsHtml = shownCands.map((c, idx) => {
              const prob = c.prob != null && Number.isFinite(Number(c.prob)) ? Math.max(0, Math.min(1, Number(c.prob))) : 0;
              const pctTxt = fmtBarPct(prob);
              const isBestAct = idx === 0 && actionsMatch(c.action, curDec.best, effCallTrigPai);
              const isActAct = Boolean(curDec.actual && actionsMatch(c.action, curDec.actual, effCallTrigPai));
              const isSkipAct = /^(skip|pass|none)$/i.test(String(c.action || ''));

              let subHtml = '';
              const tipParts = [`${primaryShortLabel}: ${(prob * 100).toFixed(1)}%`];
              if (showDualNow && compareCompanions.length > 0) {
                const subItems = [];
                compareCompanions.forEach((comp) => {
                  const cList = (comp && comp.dec && Array.isArray(comp.dec.candidates)) ? comp.dec.candidates : [];
                  const matched = cList.find((oc) => oc && actionsMatch(oc.action, c.action, effCallTrigPai));
                  const cp = matched && matched.prob != null && Number.isFinite(Number(matched.prob))
                    ? Math.max(0, Math.min(1, Number(matched.prob)))
                    : null;
                  if (cp != null) {
                    tipParts.push(`${comp.shortLabel}: ${(cp * 100).toFixed(1)}%`);
                    if (isPureCall && !isDense && subItems.length < 3) {
                      subItems.push(`<span class="rv-call-sub" title="${esc(`${comp.fullLabel}: ${(cp * 100).toFixed(1)}%`)}"><i class="rv-leg-swatch ${comp.toneCls}"></i>${esc(fmtBarPct(cp))}</span>`);
                    }
                  }
                });
                if (subItems.length > 0) {
                  subHtml = `<span class="rv-call-subs">${subItems.join('')}</span>`;
                }
              }

              const actLow = String(c.action || '').trim().toLowerCase();
              const callKindCls = actLow.startsWith('chi')
                ? 'is-kind-chi'
                : (actLow.startsWith('pon')
                  ? 'is-kind-pon'
                  : (/^(?:daiminkan|ankan|kakan|kan)/.test(actLow)
                    ? 'is-kind-kan'
                    : ((actLow === 'ron' || actLow === 'tsumo')
                      ? 'is-kind-win'
                      : (isSkipAct ? 'is-kind-skip' : ''))));

              const cls = [
                'rv-call-chip',
                callKindCls,
                isBestAct ? `is-best ${activeBarToneCls}` : '',
                isActAct ? 'is-actual' : '',
                isSkipAct ? 'is-skip' : '',
                !isPureCall ? 'is-inline-mini' : '',
              ].filter(Boolean).join(' ');
              const actBadge = isActAct
                ? `<span class="rv-call-act-tag${isBestAct ? ' is-match' : ''}">${esc(isBestAct ? matchTagLbl : actTagLbl)}</span>`
                : '';
              return `
                <div class="${cls}" title="${esc(tipParts.join(' · '))}">
                  <div class="rv-call-chip-main">
                    <span class="rv-call-tok">${renderCompactCallTok(c.action)}</span>
                    <strong class="rv-call-pct${isBestAct ? ' is-best' : ''}">${esc(pctTxt)}</strong>
                    ${actBadge}
                  </div>
                  ${subHtml}
                  <span class="rv-call-fill${isBestAct ? ' is-best' : ''}" style="width:${(prob * 100).toFixed(1)}%"></span>
                </div>
              `;
            }).join('');

            if (!isPureCall) {
              return {
                barHtml: '',
                ownInlineHtml: `<div class="rv-call-own-inline" role="region" aria-label="${esc(trigLbl)}">${chipsHtml}</div>`,
                hasBar: false,
                isPureCall: false,
              };
            }

            const trigHtml = effCallTrigPai
              ? `<div class="rv-call-trig" title="${esc(trigLbl)}">${renderTile(effCallTrigPai, { size: 'xs' })}<span class="rv-call-trig-lbl">${esc(trigLbl)}</span></div>`
              : '';

            return {
              barHtml: `<div class="rv-call-rec-bar${isDense ? ' is-dense' : ''}" role="region" aria-label="${esc(trigLbl)}"><div class="rv-call-rec-inner">${trigHtml}<div class="rv-call-chips">${chipsHtml}</div></div></div>`,
              ownInlineHtml: '',
              hasBar: true,
              isPureCall: true,
            };
          })();

          const renderTsuteBadge = (tsumoFlag) => {
            if (tsumoFlag === null || tsumoFlag === undefined) return '';
            return `<span class="rv-tsute-tag ${tsumoFlag ? 'is-tsumogiri' : 'is-tedashi'}">${esc(tsumoFlag ? vtx.tsumogiri : vtx.tedashi)}</span>`;
          };
          const hasTsuteCoexist = (actKey) => {
            const k = String(actKey || '');
            if (!isDiscardLikeAction(k)) return false;
            if (candActionCounts[k] > 1) return true;
            if (isTsuteMismatch && curDec && (k === String(curDec.best || '') || k === String(curDec.actual || ''))) {
              return true;
            }
            const tc = actionTileCode(k);
            return Boolean(hasDrawnDupInHand && drawnTile && tc === drawnTile);
          };
          const shouldShowCandTsute = (c, idx) => {
            if (!c) return false;
            const flag = candTsumoFlags[idx];
            if (flag === null || flag === undefined) return false;
            if (!primaryHasTsute) return false;
            return hasTsuteCoexist(c.action);
          };
          const showBestTsute = Boolean(curDec && primaryHasTsute && hasTsuteCoexist(curDec.best));
          const showActualTsute = Boolean(curDec && primaryHasTsute && hasTsuteCoexist(curDec.actual));
          const bestVsTsuteHtml = showBestTsute ? renderTsuteBadge(bestTsumoResolved) : '';
          const actVsTsuteHtml = showActualTsute ? renderTsuteBadge(actualTsumoResolved) : '';
          const isCandActualAt = (c, idx) => {
            if (!curDec) return false;
            if (actualCandIdx >= 0) return idx === actualCandIdx;
            if (actualRankNum > cands.length) return false;
            const sameAct = String(c.action) === String(curDec.actual);
            if (!sameAct) return false;
            if (candActionCounts[String(c.action || '')] > 1) {
              if (actualTsumoResolved !== null && candTsumoFlags[idx] !== null) {
                return candTsumoFlags[idx] === actualTsumoResolved;
              }
            }
            return true;
          };

          const primaryLossOpts = { mode: rev.mode || '4p', modelVersion: rev.model_version || '', metricType: isProbModel ? 'prob' : 'ev' };
          const otherLossOpts = { mode: rev.mode || '4p', modelVersion: state.otherModelVersion || '', metricType: otherIsHolo2 ? 'prob' : 'ev' };
          const curModelDisp = shortModelLabel(rev.model_version) || (isMiaiCur ? 'Miai' : 'Prism');
          const otherModelDisp = shortModelLabel(state.otherModelVersion) || 'Miai';
          const unifiedLossTipFor = (isProb, modelName) => {
            const mLbl = modelName || (isProb ? 'Miai' : 'Prism');
            if (isProb) {
              return lang === 'ja'
                ? `前の数値: Prism・Miai・PxR共通の統一損失スコア(0=最善) / 括弧内: ${mLbl}の期待pt損失`
                : (lang === 'en'
                  ? `First number: unified loss score across Prism, Miai & PxR (0 = best) / In parentheses: ${mLbl} expected pt loss`
                  : (lang === 'zh-tw'
                    ? `前方數字：Prism・Miai・PxR 共通統一損失分數（0=最佳）／括號內：${mLbl} 期望 pt 損失`
                    : `앞 숫자: Prism · Miai · PxR 공통 통일 손실 점수(0=최선) / 괄호 안: ${mLbl} 기대 순위 pt 손실`));
            }
            return lang === 'ja'
              ? '前の数値: Prism・Miai・PxR共通の統一損失スコア(0=最善) / 括弧内: Epsilon(Prism)生EV損失'
              : (lang === 'en'
                ? 'First number: unified loss score across Prism, Miai & PxR (0 = best) / In parentheses: raw Epsilon (Prism) EV loss'
                : (lang === 'zh-tw'
                  ? '前方數字：Prism・Miai・PxR 共通統一損失分數（0=最佳）／括號內：Epsilon (Prism) 原始 EV 損失'
                  : '앞 숫자: Prism · Miai · PxR 공통 통일 손실 점수(0=최선) / 괄호 안: Epsilon(Prism) 원 EV 손실'));
          };
          const unifiedLossTip = unifiedLossTipFor(isProbModel, curModelDisp);
          const otherUnifiedLossTip = unifiedLossTipFor(otherIsHolo2, otherModelDisp);
          const lossHelpTipHtml = (() => {
            const titleTxt = lang === 'ja' ? '数値の見方' : (lang === 'en' ? 'How to read metrics' : (lang === 'zh-tw' ? '數值說明' : '수치 보는 법'));
            if (isMiaiCur) {
              const evLbl = lang === 'ja' ? 'E[V] (例: +25.3pt)' : (lang === 'en' ? 'E[V] (e.g. +25.3pt)' : (lang === 'zh-tw' ? 'E[V] (例: +25.3pt)' : 'E[V] (예: +25.3pt)'));
              const evDesc = lang === 'ja'
                ? `${curModelDisp} が推定した現在局面の期待順位ポイント(pt)です。`
                : (lang === 'en'
                  ? `Expected rank points (pt) of the current position estimated by ${curModelDisp}.`
                  : (lang === 'zh-tw'
                    ? `${curModelDisp} 估計的目前局面期望順位點數 (pt)。`
                    : `${curModelDisp}가 추정한 현재 국면의 기대 순위 포인트(pt)입니다.`));
              const ptLbl = lang === 'ja' ? '▲pt (例: ▲0.1pt)' : (lang === 'en' ? '▲pt (e.g. ▲0.1pt)' : (lang === 'zh-tw' ? '▲pt (例: ▲0.1pt)' : '▲pt (예: ▲0.1pt)'));
              const ptDesc = lang === 'ja'
                ? `${curModelDisp} の最善打に対する期待順位ポイント(pt)損失。0.21pt以上で疑問手、1.0pt以上で大悪手基準です。`
                : (lang === 'en'
                  ? `Expected rank-pt loss vs. ${curModelDisp}'s best move (0.21pt+ doubtful, 1.0pt+ big blunder).`
                  : (lang === 'zh-tw'
                    ? `相對於 ${curModelDisp} 最佳打法的期望順位點數 (pt) 損失（0.21pt 以上疑問手、1.0pt 以上大惡手）。`
                    : `${curModelDisp} 최선수 대비 기대 순위 포인트(pt) 손실입니다. 0.21pt 이상 의문수, 1.0pt 이상 대악수 기준입니다.`));
              const readingRow = `<div class="rv-loss-tip-item"><b>${esc(lang === 'ja' ? '聴牌率 / 放銃率' : (lang === 'en' ? 'Tenpai / Deal-in' : (lang === 'zh-tw' ? '聽牌率 / 放銃率' : '텐파이율 / 방총률')))}</b><span>${esc(lang === 'ja' ? `${curModelDisp} が推定した他家聴牌確率と、その牌を切った直後の放銃確率です。` : (lang === 'en' ? `${curModelDisp} estimated probability that each opponent is tenpai and that a discard deals in right now.` : (lang === 'zh-tw' ? `${curModelDisp} 估計的他家聽牌機率，以及打出該牌當下的放銃機率。` : `${curModelDisp}가 추정한 타가 텐파이 확률과 해당 패 타패 시 즉시 방총률입니다.`)))}</span></div>`;
              const ariaLbl = lang === 'ja' ? '損失スコアの説明' : (lang === 'en' ? 'Explain loss score' : (lang === 'zh-tw' ? '損失分數說明' : '손실 점수 설명'));
              const tipInner = `
                <div class="rv-loss-tip-title">${esc(titleTxt)}</div>
                <div class="rv-loss-tip-item"><b>${esc(evLbl)}</b><span>${esc(evDesc)}</span></div>
                <div class="rv-loss-tip-item"><b>${esc(ptLbl)}</b><span>${esc(ptDesc)}</span></div>
                ${readingRow}
              `;
              return `
                <span class="rv-metric-help">
                  <button type="button" class="rv-metric-q" id="rv-metric-q-btn" aria-label="${esc(ariaLbl)}" aria-describedby="rv-loss-float-tip">?</button>
                  <template id="rv-metric-tip-tpl">${tipInner}</template>
                </span>
              `;
            }
            const mainLbl = lang === 'ja' ? '前の数値 (例: 0.4)' : (lang === 'en' ? 'Main number (e.g. 0.4)' : (lang === 'zh-tw' ? '前方數字 (例: 0.4)' : '앞 숫자 (예: 0.4)'));
            const mainDesc = lang === 'ja'
              ? 'Prism・Miai・PxR 共通スケールの統一損失スコア。0が最善で、1.2以上から悪手寄り。'
              : (lang === 'en'
                ? 'Normalized loss score shared across Prism, Miai & PxR. 0 is best; 1.2+ indicates a noticeable mistake.'
                : (lang === 'zh-tw'
                  ? 'Prism・Miai・PxR 共通的正規化統一損失分數。0 為最佳，1.2 以上代表較明顯失誤。'
                  : 'Prism · Miai · PxR을 같은 기준으로 비교하는 통일 손실 점수. 0이 최선이며 1.2 이상부터 주의/악수입니다.'));
            const parenLbl = isProbModel
              ? (lang === 'ja' ? '括弧内 (例: -0.042pt)' : (lang === 'en' ? 'Parentheses (e.g. -0.042pt)' : (lang === 'zh-tw' ? '括號內 (例: -0.042pt)' : '괄호 안 (예: -0.042pt)')))
              : (lang === 'ja' ? '括弧内 (例: -0.001)' : (lang === 'en' ? 'Parentheses (e.g. -0.001)' : (lang === 'zh-tw' ? '括號內 (例: -0.001)' : '괄호 안 (예: -0.001)')));
            const parenDesc = isProbModel
              ? (lang === 'ja'
                ? `${curModelDisp} の最善打に対する期待順位ポイント(pt)損失。`
                : (lang === 'en'
                  ? `Expected rank-pt cost vs. ${curModelDisp}’s best move.`
                  : (lang === 'zh-tw'
                    ? `相對於 ${curModelDisp} 最佳打法的期望順位 pt 損失。`
                    : `${curModelDisp} 최선 타패 대비 기대 순위 포인트(pt) 손실.`)))
              : (lang === 'ja'
                ? 'Epsilon (Prism) の最善打に対する生の期待値(EV)損失。'
                : (lang === 'en'
                  ? 'Raw expected-utility (EV) loss vs. Epsilon (Prism)’s best move.'
                  : (lang === 'zh-tw'
                    ? '相對於 Epsilon (Prism) 最佳打法的原始期望值 (EV) 損失。'
                    : 'Epsilon(Prism) 최선 타패 대비 원 기대값(EV) 손실.')));
            const readingRow = isProbModel
              ? `<div class="rv-loss-tip-item"><b>${esc(lang === 'ja' ? '聴牌率 / 放銃率' : (lang === 'en' ? 'Tenpai / Deal-in' : (lang === 'zh-tw' ? '聽牌率 / 放銃率' : '텐파이율 / 방총률')))}</b><span>${esc(lang === 'ja' ? `${curModelDisp} が推定した他家聴牌確率と、その牌を切った直後の放銃確率です。` : (lang === 'en' ? `${curModelDisp} estimated probability that each opponent is tenpai and that a discard deals in right now.` : (lang === 'zh-tw' ? `${curModelDisp} 估計的他家聽牌機率，以及打出該牌當下的放銃機率。` : `${curModelDisp}가 추정한 타가 텐파이 확률과 해당 패 타패 시 즉시 방총률입니다.`)))}</span></div>`
              : (curHasReadings
                ? `<div class="rv-loss-tip-item"><b>${esc(lang === 'ja' ? '聴牌率 / 放銃率 / 予想打点 (Prism)' : (lang === 'en' ? 'Tenpai / Deal-in / Exp. Pts (Prism)' : (lang === 'zh-tw' ? '聽牌率 / 放銃率 / 預期失分 (Prism)' : '텐파이율 / 방총률 / 예상 타점 (Prism)')))}</b><span>${esc(lang === 'ja' ? 'Prism 補助ヘッドが推定した他家聴牌率・牌別放銃率・放銃時予想打点です（手牌にホバーすると予想打点を表示）。' : (lang === 'en' ? 'Prism reading heads estimate opponent tenpai %, per-tile deal-in %, and expected deal-in points (hover hand tiles to inspect points).' : (lang === 'zh-tw' ? 'Prism 輔助讀牌頭估計的他家聽牌率、單牌放銃率與放銃預期失分（將游標移至手牌即可查看預期失分）。' : 'Prism 보조 리딩 헤드가 추정한 타가 텐파이 확률·패별 방총률·방총 시 예상 실점입니다 (손패에 마우스를 올리면 예상 타점이 표시됩니다).')))}</span></div>`
                : (otherIsHolo2
                  ? `<div class="rv-loss-tip-item"><b>${esc(lang === 'ja' ? `聴牌率 (${otherModelDisp})` : (lang === 'en' ? `Tenpai (${otherModelDisp})` : (lang === 'zh-tw' ? `聽牌率 (${otherModelDisp})` : `텐파이율 (${otherModelDisp})`)))}</b><span>${esc(lang === 'ja' ? `${otherModelDisp} が推定した他家の聴牌確率です。` : (lang === 'en' ? `${otherModelDisp} estimated probability that each opponent is tenpai.` : (lang === 'zh-tw' ? `${otherModelDisp} 估計的他家聽牌機率。` : `${otherModelDisp}가 추정한 타가 텐파이 확률입니다.`)))}</span></div>`
                  : ''));
            const cmpPtRow = (rev.mode === '4p' && (isProbModel || otherIsHolo2))
              ? `<div class="rv-loss-tip-item"><b>${esc(lang === 'ja' ? 'エンジン比較 pt 損失' : (lang === 'en' ? 'Engine Compare pt loss' : (lang === 'zh-tw' ? '引擎比較 pt 損失' : '엔진 비교 pt 손실')))}</b><span>${esc(lang === 'ja' ? `4人戦では Prism(EV×135) と ${isProbModel ? curModelDisp : otherModelDisp} が同じ順位配分(+90/+45/0/-135)のため、同じ pt 単位で直接比較できます。` : (lang === 'en' ? `In 4P, Prism (EV×135) and ${isProbModel ? curModelDisp : otherModelDisp} share the same rank scale (+90/+45/0/-135), allowing direct pt comparison.` : (lang === 'zh-tw' ? `四麻中 Prism (EV×135) 與 ${isProbModel ? curModelDisp : otherModelDisp} 採用相同的順位權重 (+90/+45/0/-135)，可用相同 pt 單位直接對照。` : `4인전에서는 Prism(EV×135)과 ${isProbModel ? curModelDisp : otherModelDisp}가 동일한 순위 가중치(+90/+45/0/-135)를 써서 같은 pt 단위로 직접 비교할 수 있습니다.`)))}</span></div>`
              : '';
            const ariaLbl = lang === 'ja' ? '損失スコアの説明' : (lang === 'en' ? 'Explain loss score' : (lang === 'zh-tw' ? '損失分數說明' : '손실 점수 설명'));
            const tipInner = `
              <div class="rv-loss-tip-title">${esc(titleTxt)}</div>
              <div class="rv-loss-tip-item"><b>${esc(mainLbl)}</b><span>${esc(mainDesc)}</span></div>
              <div class="rv-loss-tip-item"><b>${esc(parenLbl)}</b><span>${esc(parenDesc)}</span></div>
              ${cmpPtRow}
              ${readingRow}
            `;
            return `
              <span class="rv-metric-help">
                <button type="button" class="rv-metric-q" id="rv-metric-q-btn" aria-label="${esc(ariaLbl)}" aria-describedby="rv-loss-float-tip">?</button>
                <template id="rv-metric-tip-tpl">${tipInner}</template>
              </span>
            `;
          })();
          const fmtLossHtml = (normLoss, evLoss, opts) => {
            const base = fmtMoveLoss(normLoss, evLoss, opts);
            if (opts.metricType === 'prob' || base === '-' || base === '0.0') return esc(base);
            const raw = fmtRawEvLoss(evLoss);
            return raw ? `${esc(base)}<span class="rv-raw-ev">(${esc(raw)})</span>` : esc(base);
          };
          const curLossScore = curDec ? unifiedLossScore(curDec.norm_loss, curDec.ev_loss, primaryLossOpts) : null;
          const curRawEvTxt = !curDec
            ? ''
            : (!isProbModel
              ? fmtRawEvLoss(curDec.ev_loss)
              : (curDec.pt_loss != null ? fmtPtLoss(curDec.pt_loss) : ''));
          const curMiaiPtNum = (isMiaiCur && curDec && curDec.pt_loss != null && Number.isFinite(Number(curDec.pt_loss)))
            ? Math.max(0, Number(curDec.pt_loss))
            : null;
          const curMiaiEvTxt = (effShowEv && isMiaiCur && curDec && curDec.value_pt != null && Number.isFinite(Number(curDec.value_pt)))
            ? fmtMiaiEv(curDec.value_pt)
            : '';
          const decHeaderMetricHtml = (!curDec || !effShowEv)
            ? (curDec && isExtraCur
              ? `<span class="rv-loss-group"><strong class="rv-loss-num ${curDec.prob != null && Number(curDec.prob) < 0.1 ? 'neg' : 'pos'}" title="${esc(extraCopy.note)}">${esc(extraCopy.probPill(fmtProbPct(curDec.prob)))}</strong></span>`
              : '')
            : (isExtraCur
              ? `<span class="rv-loss-group"><strong class="rv-loss-num ${curDec.prob != null && Number(curDec.prob) < 0.1 ? 'neg' : 'pos'}" title="${esc(extraCopy.note)}">${esc(extraCopy.probPill(fmtProbPct(curDec.prob)))}</strong></span>`
              : (isMiaiCur && curMiaiPtNum != null
                ? `<span class="rv-loss-group"><strong class="rv-loss-num ${curMiaiPtNum >= 0.21 ? 'neg' : 'pos'}" title="${esc(ptLossTitleWithExact(curMiaiPtNum, true))}">${esc(vtx.lossNum(fmtMiaiPtLoss(curMiaiPtNum)))}</strong>${lossHelpTipHtml}</span>`
                : `<span class="rv-loss-group"><strong class="rv-loss-num ${(curLossScore || 0) >= 1.2 ? 'neg' : 'pos'}" title="${esc(unifiedLossTip)}">${esc(vtx.lossNum(fmtMoveLoss(curDec.norm_loss, curDec.ev_loss, primaryLossOpts)))}${curRawEvTxt ? `<span class="rv-raw-ev">(${esc(curRawEvTxt)})</span>` : ''}</strong>${lossHelpTipHtml}</span>`));
          const dealInMetaHtml = '';
          const tenpaiStripHtml = (!hideAnswer && activeTenpaiArr) ? renderTenpaiStrip(activeTenpaiArr) : '';

          const isActionMyPick = (act, tsumoFlag = null) => {
            if (!hasQuizPick || !quizPickNorm) return false;
            const an = normQuizAct(act);
            if (!an) return false;
            if (quizPickIsRiichi) {
              if (an === 'riichi') return true;
              return an === quizPickNorm;
            }
            if (an !== quizPickNorm) return false;
            if (
              !isProbModel &&
              hasDrawnDupInHand &&
              tsumoFlag !== null &&
              tsumoFlag !== undefined &&
              quizPickIsDrawn !== null &&
              actionTileCode(act) === drawnTile
            ) {
              return Boolean(tsumoFlag) === Boolean(quizPickIsDrawn);
            }
            return true;
          };
          const isRiichiDiscardMyPick = (tile, tsumoFlag = null) => {
            if (!hasQuizPick || !quizPickIsRiichi || !quizPickTile || tile !== quizPickTile) return false;
            if (
              !isProbModel &&
              hasDrawnDupInHand &&
              tsumoFlag !== null &&
              tsumoFlag !== undefined &&
              quizPickIsDrawn !== null &&
              tile === drawnTile
            ) {
              return Boolean(tsumoFlag) === Boolean(quizPickIsDrawn);
            }
            return true;
          };
          const myPickRowBadgeHtml = `<span class="rv-my-pick-pill" title="${esc(legMyPickTxt)}">${esc(myPickRowTag)}</span>`;

          const riichiDiscardLbl = lang === 'ja'
            ? '立直宣言牌'
            : (lang === 'en' ? 'Riichi discard' : (lang === 'zh-tw' ? '立直宣言牌' : '리치 후 버릴 패'));
          const renderRiichiNestedSingleHtml = (discards, { showDealIn = false, modelLbl = primaryShortLabel } = {}) => {
            if (!Array.isArray(discards) || !discards.length) return '';
            const visDiscards = discards.slice(0, 5);
            const extraMy = discards.slice(5).find((d) => d && (d.isMyPick || isRiichiDiscardMyPick(d.tile, d.tsumogiri)));
            if (extraMy) visDiscards.push(extraMy);
            const subRowsHtml = visDiscards.map((item) => {
              const pVal = item.prob != null ? Number(item.prob) : 0;
              const pctW = pVal > 0 ? Math.min(100, pVal * 100).toFixed(1) : '0';
              const probTxt = item.prob != null ? fmtProbPct(item.prob) : '-';
              const tsHtml = renderTsuteBadge(item.tsumogiri);
              const ptLossHtml = (isProbModel && item.ptLoss != null)
                ? (isMiaiCur
                  ? `<span class="rv-cand-loss" title="${esc(ptLossTitleWithExact(item.ptLoss, true))}">${esc(fmtMiaiPtLoss(item.ptLoss))}</span>`
                  : `<span class="rv-raw-ev" title="${esc(ptLossTipLbl)}">(${esc(fmtPtLoss(item.ptLoss))})</span>`)
                : '';
              const lossHtml = isExtraCur
                ? ''
                : (isMiaiCur && item.ptLoss != null
                  ? ptLossHtml
                  : (item.loss != null
                    ? `<span class="rv-cand-loss" title="${esc(unifiedLossTip)}">${fmtLossHtml(null, item.loss, primaryLossOpts)}${ptLossHtml}</span>`
                    : (ptLossHtml ? `<span class="rv-cand-loss">${ptLossHtml}</span>` : '')));
              const itemMy = Boolean(item.isMyPick || isRiichiDiscardMyPick(item.tile, item.tsumogiri));
              const rowTipParts = [];
              if (item.isActual) rowTipParts.push(vtx.markActual);
              if (itemMy) rowTipParts.push(legMyPickTxt);
              return `
                <div class="rv-cand-row is-riichi-sub${item.isBest ? ' is-best' : ''}${item.isActual ? ' is-actual' : ''}${itemMy ? ' is-my-pick' : ''}"${rowTipParts.length ? ` title="${esc(rowTipParts.join(' · '))}"` : ''}>
                  <div class="rv-cand-act">
                    ${renderTile(item.tile, { size: 'sm' })}
                    ${tsHtml}
                    ${itemMy ? myPickRowBadgeHtml : ''}
                  </div>
                  ${showDealIn ? `<div class="rv-matrix-di-cell">${item.dealIn != null ? renderDealInText(item.dealIn, { dangerPts: item.dangerPts, modelLbl }) : '<span class="muted">–</span>'}</div>` : ''}
                  <div class="rv-cand-bar-track"><div class="rv-cand-bar-fill${Number(pctW) > 0 ? ' has-val' : ''}" style="width:${pctW}%"></div></div>
                  <div class="rv-cand-nums">
                    <strong class="rv-cand-pct">${probTxt}</strong>
                    ${lossHtml}
                  </div>
                </div>
              `;
            }).join('');
            return `
              <div class="rv-riichi-nested">
                <span class="rv-riichi-nested-lbl">${esc(riichiDiscardLbl)}</span>
                <div class="rv-riichi-nested-rows">${subRowsHtml}</div>
              </div>
            `;
          };
          const findCandMatchIn = (candsList, act, wantTsumo = null) => {
            if (!Array.isArray(candsList) || !candsList.length) return null;
            if (isRiichiAction(act)) {
              let bestRank = 0;
              let probSum = 0;
              let minLoss = null;
              let bestCand = null;
              candsList.forEach((oc, i) => {
                if (!oc || !isRiichiAction(oc.action)) return;
                const p = oc.prob != null ? Number(oc.prob) : Math.max(0.01, Math.exp(-Number(oc.loss || 0) * 60));
                const l = Number(oc.loss || 0);
                probSum += p;
                if (bestRank === 0) {
                  bestRank = i + 1;
                  bestCand = oc;
                }
                if (minLoss === null || l < minLoss) minLoss = l;
              });
              if (bestRank === 0) return null;
              return { rank: bestRank, prob: Math.min(1, probSum), loss: minLoss ?? 0, cand: bestCand };
            }
            const listHasTsute = candsList.some((oc) => oc && typeof oc.tsumogiri === 'boolean');
            let idx = -1;
            if (typeof wantTsumo === 'boolean' && listHasTsute) {
              // Strictly match tsumogiri vs tedashi so a model's 99% tedashi never duplicates onto tsumogiri
              idx = candsList.findIndex(
                (oc) => oc && actionsMatch(oc.action, act, trigPai) && oc.tsumogiri === wantTsumo
              );
              if (idx < 0) return null;
            } else {
              idx = candsList.findIndex((oc) => oc && actionsMatch(oc.action, act, trigPai));
              if (idx < 0) return null;
            }
            const oc = candsList[idx];
            const prob = oc.prob != null ? Number(oc.prob) : Math.max(0.01, Math.exp(-Number(oc.loss || 0) * 60));
            return { rank: idx + 1, prob, loss: Number(oc.loss || 0), cand: oc };
          };
          const findRiichiDiscardMatchIn = (comp, tile) => {
            if (!comp || !tile) return { prob: null, isBest: false, ptLoss: null, evLoss: null };
            const rts = comp.dec && Array.isArray(comp.dec.riichi_tiles) ? comp.dec.riichi_tiles : [];
            if (rts.length) {
              const hit = rts.find((rt) => actionTileCode(rt.action) === tile);
              if (hit) {
                return {
                  prob: hit.prob != null ? Number(hit.prob) : null,
                  isBest: rts[0] === hit,
                  ptLoss: (!comp.isExtra && hit.pt_loss != null) ? Number(hit.pt_loss) : null,
                  evLoss: null,
                };
              }
            }
            const rMatches = (comp.cands || []).filter((oc) => oc && isRiichiAction(oc.action) && actionTileCode(oc.action) === tile);
            if (rMatches.length) {
              const pSum = Math.min(1, rMatches.reduce((acc, oc) => acc + (oc.prob != null ? Number(oc.prob) : 0), 0));
              const evL = !comp.isProb ? Math.min(...rMatches.map((oc) => Number(oc.loss || 0))) : null;
              const isTop = Boolean(comp.cands[0] && isRiichiAction(comp.cands[0].action) && actionTileCode(comp.cands[0].action) === tile);
              return { prob: pSum, isBest: isTop, ptLoss: null, evLoss: evL };
            }
            return { prob: null, isBest: false, ptLoss: null, evLoss: null };
          };
          const renderRiichiNestedMatrixHtml = (discards, { showDealIn = false, modelLbl = primaryShortLabel, companions = compareCompanions, isDenseAlt = false } = {}) => {
            if (!Array.isArray(discards) || !discards.length) return '';
            const comps = Array.isArray(companions) && companions.length ? companions : [];
            const visDiscards = discards.slice(0, 5);
            const extraMy = discards.slice(5).find((d) => d && (d.isMyPick || isRiichiDiscardMyPick(d.tile, d.tsumogiri)));
            if (extraMy) visDiscards.push(extraMy);
            const subRowsHtml = visDiscards.map((item) => {
              const pW = item.prob != null && item.prob > 0 ? Math.min(100, item.prob * 100).toFixed(1) : '0';
              const prismPtVal = (rev.mode === '4p' && item.prismEvLoss != null && Number.isFinite(Number(item.prismEvLoss)))
                ? Math.max(0, Number(item.prismEvLoss) * 135)
                : null;
              const prismUniTxt = item.prismEvLoss != null ? fmtMoveLoss(null, item.prismEvLoss, { mode: '4p', metricType: 'ev' }) : '-';
              const alphaPtSub = (!isExtraCur && item.ptLoss != null && item.ptLoss >= 0.001)
                ? `<span class="rv-matrix-pt" title="${esc(ptLossTitleWithExact(item.ptLoss, isMiaiCur))}">${esc(fmtModelPtLoss(item.ptLoss, isMiaiCur))}</span>`
                : '';
              const prismPtSub = (prismPtVal != null && prismPtVal >= 0.001)
                ? `<span class="rv-matrix-pt" title="${esc(prismPtTip(item.prismEvLoss, prismUniTxt))}">${esc(fmtPtLoss(prismPtVal))}</span>`
                : '';
              const pSubHtml = isExtraCur ? '' : (isProbModel ? alphaPtSub : prismPtSub);
              const compEntries = comps.map((comp, ci) => {
                const isFirstComp = ci === 0 && comp.mv === state.otherModelVersion;
                const hit = isFirstComp && item.oProb != null
                  ? {
                      prob: item.oProb,
                      isBest: Boolean(item.isOtherBest),
                      ptLoss: (!comp.isExtra && comp.isProb && item.ptLoss != null) ? Number(item.ptLoss) : null,
                      evLoss: (!comp.isProb && item.prismEvLoss != null) ? Number(item.prismEvLoss) : null,
                    }
                  : findRiichiDiscardMatchIn(comp, item.tile);
                const w = hit.prob != null && hit.prob > 0 ? Math.min(100, hit.prob * 100).toFixed(1) : '0';
                let sub = '';
                if (!comp.isExtra) {
                  if (comp.isProb && hit.ptLoss != null && hit.ptLoss >= 0.001) {
                    const compIsMiai = isMiaiModel(comp.mv);
                    sub = `<span class="rv-matrix-pt" title="${esc(ptLossTitleWithExact(hit.ptLoss, compIsMiai))}">${esc(fmtModelPtLoss(hit.ptLoss, compIsMiai))}</span>`;
                  } else if (rev.mode === '4p' && !comp.isProb && hit.evLoss != null && Number.isFinite(hit.evLoss)) {
                    const pv = Math.max(0, hit.evLoss * 135);
                    if (pv >= 0.001) {
                      const uni = fmtMoveLoss(null, hit.evLoss, { mode: '4p', metricType: 'ev' });
                      sub = `<span class="rv-matrix-pt" title="${esc(prismPtTip(hit.evLoss, uni))}">${esc(fmtPtLoss(pv))}</span>`;
                    }
                  }
                }
                return { comp, prob: hit.prob, isBest: hit.isBest, w, sub };
              });
              const compTracksHtml = compEntries.map(({ comp, w }) => (
                `<div class="rv-prob-track"><div class="rv-prob-fill ${comp.toneCls}${Number(w) > 0 ? ' has-val' : ''}" style="width:${w}%"></div></div>`
              )).join('');
              const compColsHtml = compEntries.map(({ comp, prob, isBest, w, sub }) => (
                `<div class="rv-matrix-pct-col is-alt-col${isDenseAlt ? ' is-dense-cell' : ''}">
                  <strong class="rv-matrix-pct is-alt${isBest ? ` is-top ${comp.toneCls}` : ''}">${prob != null ? fmtProbPct(prob) : '-'}</strong>
                  ${sub}
                  ${isDenseAlt ? `<span class="rv-dense-bar"><i class="rv-prob-fill ${comp.toneCls}${Number(w) > 0 ? ' has-val' : ''}" style="width:${w}%"></i></span>` : ''}
                </div>`
              )).join('');
              const itemMy = Boolean(item.isMyPick || isRiichiDiscardMyPick(item.tile, item.tsumogiri));
              const rowTipParts = [];
              if (item.isActual) rowTipParts.push(vtx.markActual);
              if (itemMy) rowTipParts.push(legMyPickTxt);
              const primaryCellHtml = isDenseAlt
                ? `<div class="rv-matrix-pct-col is-primary-col is-dense-cell">
                    <strong class="rv-matrix-pct${item.isBest ? ` is-top ${primaryToneCls}` : ''}">${item.prob != null ? fmtProbPct(item.prob) : '-'}</strong>
                    ${pSubHtml}
                    <span class="rv-dense-bar"><i class="rv-prob-fill ${primaryToneCls}${Number(pW) > 0 ? ' has-val' : ''}" style="width:${pW}%"></i></span>
                  </div>`
                : `<div class="rv-matrix-bars-cell">
                    <div class="rv-prob-stack">
                      <div class="rv-prob-track"><div class="rv-prob-fill ${primaryToneCls}${Number(pW) > 0 ? ' has-val' : ''}" style="width:${pW}%"></div></div>
                      ${compTracksHtml}
                    </div>
                    <div class="rv-matrix-pct-col">
                      <strong class="rv-matrix-pct${item.isBest ? ` is-top ${primaryToneCls}` : ''}">${item.prob != null ? fmtProbPct(item.prob) : '-'}</strong>
                      ${pSubHtml}
                    </div>
                  </div>`;
              return `
                <div class="rv-matrix-row is-riichi-sub${item.isBest ? ' is-best' : ''}${item.isActual ? ' is-actual' : ''}${itemMy ? ' is-my-pick' : ''}"${rowTipParts.length ? ` title="${esc(rowTipParts.join(' · '))}"` : ''}>
                  <div class="rv-cand-act">
                    ${renderTile(item.tile, { size: 'sm' })}
                    ${renderTsuteBadge(item.tsumogiri)}
                    ${itemMy ? myPickRowBadgeHtml : ''}
                  </div>
                  ${showDealIn ? `<div class="rv-matrix-di-cell">${item.dealIn != null ? renderDealInText(item.dealIn, { dangerPts: item.dangerPts, modelLbl }) : '<span class="muted">–</span>'}</div>` : ''}
                  ${primaryCellHtml}
                  ${compColsHtml}
                </div>
              `;
            }).join('');
            return `
              <div class="rv-riichi-nested">
                <span class="rv-riichi-nested-lbl">${esc(riichiDiscardLbl)}</span>
                <div class="rv-riichi-nested-rows">${subRowsHtml}</div>
              </div>
            `;
          };

          const collectRiichiDiscardsFromAlpha = (decObj, { markActual = false, asCompanion = false } = {}) => {
            if (!decObj || !Array.isArray(decObj.riichi_tiles) || !decObj.riichi_tiles.length) return [];
            const actTile = (markActual && curDec && isRiichiAction(curDec.actual)) ? actionTileCode(curDec.actual) : '';
            return decObj.riichi_tiles.slice(0, 5).map((rt, rIdx) => {
              const tc = actionTileCode(rt.action);
              if (!tc) return null;
              const di = rt.deal_in != null ? Number(rt.deal_in) : lookupHandDealIn(tc);
              const dp = rt.danger_points != null ? Number(rt.danger_points) : lookupHandDangerPts(tc);
              const rtProb = rt.prob != null ? Number(rt.prob) : null;
              const rtLoss = rt.loss != null ? Number(rt.loss) : null;
              const rtPtLoss = rt.pt_loss != null ? Number(rt.pt_loss) : null;
              return {
                tile: tc,
                tsumogiri: null,
                prob: asCompanion ? null : rtProb,
                oProb: asCompanion ? rtProb : null,
                loss: asCompanion ? null : rtLoss,
                ptLoss: rtPtLoss,
                prismEvLoss: null,
                dealIn: di,
                dangerPts: dp,
                isBest: !asCompanion && rIdx === 0,
                isOtherBest: asCompanion && rIdx === 0,
                isActual: Boolean(actTile && tc === actTile),
              };
            }).filter(Boolean);
          };

          const findOtherCandMatch = (act, wantTsumo = null) => findCandMatchIn(otherCands, act, wantTsumo);

          let hasNestedRiichiInCands = false;
          const hasUnifiedMatrix = Boolean(state.compareModels && curDec && !hideAnswer && otherDec && otherCands.length > 0);
          const candidateBlockHtml = (() => {
            if (!curDec || hideAnswer) return '';
            if (hasUnifiedMatrix) {
              const tsuteAgree = !(
                primaryHasTsute &&
                otherHasTsute &&
                bestTsumoResolved !== null &&
                otherBestTsumo !== null &&
                bestTsumoResolved !== otherBestTsumo &&
                (otherDec.severity === 'bad' || otherDec.severity === 'major')
              );
              const modelsAgree = actionsMatch(curDec.best, otherDec.best, trigPai) && tsuteAgree;
              const otherTrigPai = otherDec.trigger_pai || (otherDec.context && otherDec.context.trigger_pai) || trigPai;
              const otherLossScore = unifiedLossScore(otherDec.norm_loss, otherDec.ev_loss, otherLossOpts);
              const otherRawParenTxt = !otherIsHolo2
                ? ''
                : (otherDec.pt_loss != null ? `<span class="rv-raw-ev">(${esc(fmtPtLoss(otherDec.pt_loss))})</span>` : '');
              const otherMetricBadge = `<span class="rv-other-metric ${(otherLossScore || 0) >= 1.2 ? 'neg' : 'pos'}" title="${esc(otherUnifiedLossTip)}">${fmtLossHtml(otherDec.norm_loss, otherDec.ev_loss, otherLossOpts)}${otherRawParenTxt}</span>`;

              // Build unified candidate matrix rows (grouping all Riichi actions into one summed row + nested discard chips)
              const usePrimaryReadingsInMatrix = isProbModel || curHasReadings;
              const matrixReadingLbl = usePrimaryReadingsInMatrix ? primaryShortLabel : (otherIsHolo2 ? 'alpha-2' : primaryShortLabel);
              const rows = [];
              let riichiMatrixRow = null;
              const riichiCandCount = cands.filter((c) => c && isRiichiAction(c.action)).length;
              cands.forEach((c, idx) => {
                if (!c) return;
                const isR = isRiichiAction(c.action);
                if (!isR && rows.length >= 5) return;
                const pProb = c.prob != null ? Number(c.prob) : Math.max(0.01, Math.exp(-Number(c.loss || 0) * 60));
                const showTs = shouldShowCandTsute(c, idx);
                const rowTs = showTs ? candTsumoFlags[idx] : null;
                const oM = findOtherCandMatch(c.action, isR ? null : rowTs);
                const alphaCand = isProbModel ? c : (oM ? oM.cand : null);
                const readCand = usePrimaryReadingsInMatrix ? c : (oM ? oM.cand : null);
                const cLoss = Number(c.loss || 0);
                const cDi = readCand && readCand.deal_in != null ? Number(readCand.deal_in) : null;
                const cDp = readCand && readCand.danger_points != null ? Number(readCand.danger_points) : null;
                const cPt = alphaCand && alphaCand.pt_loss != null ? Number(alphaCand.pt_loss) : null;
                const cPrismLoss = !isProbModel ? cLoss : (oM ? oM.loss : null);
                const cAct = isCandActualAt(c, idx);

                if (isR) {
                  const tc = actionTileCode(c.action);
                  const otherRtMatch = (tc && otherDec && Array.isArray(otherDec.riichi_tiles))
                    ? otherDec.riichi_tiles.find((rt) => actionTileCode(rt.action) === tc)
                    : null;
                  const discardItem = tc
                    ? {
                        tile: tc,
                        tsumogiri: showTs ? candTsumoFlags[idx] : null,
                        prob: pProb,
                        oProb: otherRtMatch && otherRtMatch.prob != null ? Number(otherRtMatch.prob) : null,
                        loss: cLoss,
                        ptLoss: otherRtMatch && otherRtMatch.pt_loss != null ? Number(otherRtMatch.pt_loss) : null,
                        prismEvLoss: !isProbModel ? cLoss : null,
                        dealIn: cDi != null ? cDi : lookupHandDealIn(tc),
                        dangerPts: cDp != null ? cDp : lookupHandDangerPts(tc),
                        isBest: idx === 0,
                        isOtherBest: Boolean(otherRtMatch && otherDec.riichi_tiles[0] === otherRtMatch),
                        isActual: cAct,
                      }
                    : null;
                  if (!riichiMatrixRow) {
                    riichiMatrixRow = {
                      action: 'riichi',
                      isRiichiGroup: true,
                      tsumogiri: null,
                      pRank: idx + 1,
                      pProb,
                      pLoss: cLoss,
                      oRank: oM ? oM.rank : 0,
                      oProb: oM ? oM.prob : null,
                      oLoss: oM ? oM.loss : null,
                      dealIn: null,
                      dangerPts: null,
                      ptLoss: cPt,
                      prismEvLoss: cPrismLoss,
                      isPrimaryBest: idx === 0,
                      isOtherBest: Boolean(oM && oM.rank === 1),
                      isActual: cAct,
                      riichiDiscards: discardItem ? [discardItem] : [],
                    };
                    rows.push(riichiMatrixRow);
                  } else {
                    riichiMatrixRow.pProb = Math.min(1, (riichiMatrixRow.pProb || 0) + pProb);
                    riichiMatrixRow.pLoss = Math.min(riichiMatrixRow.pLoss, cLoss);
                    if (cPt != null && (riichiMatrixRow.ptLoss == null || cPt < riichiMatrixRow.ptLoss)) riichiMatrixRow.ptLoss = cPt;
                    if (cPrismLoss != null && (riichiMatrixRow.prismEvLoss == null || cPrismLoss < riichiMatrixRow.prismEvLoss)) riichiMatrixRow.prismEvLoss = cPrismLoss;
                    riichiMatrixRow.isPrimaryBest = riichiMatrixRow.isPrimaryBest || idx === 0;
                    riichiMatrixRow.isActual = riichiMatrixRow.isActual || cAct;
                    if (discardItem) riichiMatrixRow.riichiDiscards.push(discardItem);
                  }
                  return;
                }

                rows.push({
                  action: c.action,
                  tsumogiri: showTs ? candTsumoFlags[idx] : null,
                  pRank: idx + 1,
                  pProb,
                  pLoss: cLoss,
                  oRank: oM ? oM.rank : 0,
                  oProb: oM ? oM.prob : null,
                  oLoss: oM ? oM.loss : null,
                  dealIn: cDi,
                  dangerPts: cDp,
                  ptLoss: cPt,
                  prismEvLoss: cPrismLoss,
                  isPrimaryBest: idx === 0,
                  isOtherBest: Boolean(oM && oM.rank === 1),
                  isActual: cAct,
                });
              });

              const fillFallbackRiichiDiscards = (targetRow, { asCompanion = false } = {}) => {
                if (!targetRow || (targetRow.riichiDiscards && targetRow.riichiDiscards.length > 0)) return;
                if (!asCompanion) {
                  const fromCurAlpha = collectRiichiDiscardsFromAlpha(curDec, { markActual: true, asCompanion: false });
                  if (fromCurAlpha.length) {
                    // Attach matching companion Prism riichi:<tile> prob/loss if available
                    fromCurAlpha.forEach((item) => {
                      const oMatches = otherCands.filter((oc) => oc && isRiichiAction(oc.action) && actionTileCode(oc.action) === item.tile);
                      if (oMatches.length) {
                        item.oProb = Math.min(1, oMatches.reduce((acc, oc) => acc + (oc.prob != null ? Number(oc.prob) : 0), 0));
                        item.prismEvLoss = Math.min(...oMatches.map((oc) => Number(oc.loss || 0)));
                        item.isOtherBest = otherCands[0] && isRiichiAction(otherCands[0].action) && actionTileCode(otherCands[0].action) === item.tile;
                      }
                    });
                    targetRow.riichiDiscards = fromCurAlpha;
                    return;
                  }
                }
                const fromOtherPrism = otherCands
                  .filter((oc) => oc && isRiichiAction(oc.action) && actionTileCode(oc.action))
                  .map((oc, rIdx) => {
                    const tc = actionTileCode(oc.action);
                    const ocProb = oc.prob != null ? Number(oc.prob) : null;
                    const ocLoss = Number(oc.loss || 0);
                    return {
                      tile: tc,
                      tsumogiri: typeof oc.tsumogiri === 'boolean' && otherCands.filter((x) => x && x.action === oc.action).length > 1 ? oc.tsumogiri : null,
                      prob: null,
                      oProb: ocProb,
                      loss: null,
                      ptLoss: null,
                      prismEvLoss: ocLoss,
                      dealIn: oc.deal_in != null ? Number(oc.deal_in) : lookupHandDealIn(tc),
                      dangerPts: oc.danger_points != null ? Number(oc.danger_points) : lookupHandDangerPts(tc),
                      isBest: false,
                      isOtherBest: rIdx === 0,
                      isActual: Boolean(curDec && isRiichiAction(curDec.actual) && actionTileCode(curDec.actual) === tc),
                    };
                  });
                if (fromOtherPrism.length) {
                  targetRow.riichiDiscards = fromOtherPrism;
                  return;
                }
                const fromOtherAlpha = collectRiichiDiscardsFromAlpha(otherDec, { markActual: true, asCompanion: true });
                if (fromOtherAlpha.length) targetRow.riichiDiscards = fromOtherAlpha;
              };
              if (riichiMatrixRow) fillFallbackRiichiDiscards(riichiMatrixRow);

              const oTop = otherCands[0];
              const oTopTs = otherHasTsute && otherTsute ? otherTsute.bestTsumo : null;
              const showOtherTopRow = compareCompanions.some((c) => c.mv === state.otherModelVersion);
              if (
                showOtherTopRow &&
                oTop &&
                !rows.some(
                  (r) =>
                    actionsMatch(r.action, oTop.action, trigPai) &&
                    (oTopTs === null || r.tsumogiri === null || r.tsumogiri === oTopTs)
                )
              ) {
                const oTopIsRiichi = isRiichiAction(oTop.action);
                const oMatched = oTopIsRiichi ? findOtherCandMatch('riichi') : null;
                const oProb = oMatched ? oMatched.prob : (oTop.prob != null ? Number(oTop.prob) : Math.max(0.01, Math.exp(-Number(oTop.loss || 0) * 60)));
                const oTopCoexist = Boolean(
                  !oTopIsRiichi &&
                  oTopTs !== null &&
                  isDiscardLikeAction(oTop.action) &&
                  ((otherTsute && otherTsute.counts && otherTsute.counts[String(oTop.action || '')] > 1) ||
                    (hasDrawnDupInHand && drawnTile && actionTileCode(oTop.action) === drawnTile))
                );
                const oTopTile = actionTileCode(oTop.action);
                const oTopDi = oTopIsRiichi
                  ? null
                  : (usePrimaryReadingsInMatrix
                    ? (oTopTile ? lookupHandDealIn(oTopTile) : null)
                    : (oTop.deal_in != null ? Number(oTop.deal_in) : null));
                const oTopDp = oTopIsRiichi
                  ? null
                  : (usePrimaryReadingsInMatrix
                    ? (oTopTile ? lookupHandDangerPts(oTopTile) : null)
                    : (oTop.danger_points != null ? Number(oTop.danger_points) : null));
                const extraRow = {
                  action: oTopIsRiichi ? 'riichi' : oTop.action,
                  isRiichiGroup: oTopIsRiichi,
                  tsumogiri: oTopCoexist ? oTopTs : null,
                  pRank: 0,
                  pProb: null,
                  pLoss: null,
                  oRank: 1,
                  oProb,
                  oLoss: oMatched ? oMatched.loss : Number(oTop.loss || 0),
                  dealIn: oTopDi,
                  dangerPts: oTopDp,
                  ptLoss: otherIsHolo2 && oTop.pt_loss != null ? Number(oTop.pt_loss) : null,
                  prismEvLoss: !otherIsHolo2 ? (oMatched ? oMatched.loss : Number(oTop.loss || 0)) : null,
                  isPrimaryBest: false,
                  isOtherBest: true,
                  isActual: actualCandIdx < 0 && actualRankNum <= 0 && actionsMatch(oTop.action, curDec.actual, trigPai),
                  riichiDiscards: [],
                };
                if (oTopIsRiichi) {
                  fillFallbackRiichiDiscards(extraRow, { asCompanion: true });
                  riichiMatrixRow = extraRow;
                }
                rows.push(extraRow);
              }
              if (curDec.actual && !rows.some((r) => r.isActual)) {
                const actIsRiichi = isRiichiAction(curDec.actual);
                if (actIsRiichi && riichiMatrixRow) {
                  riichiMatrixRow.isActual = true;
                  const actTc = actionTileCode(curDec.actual);
                  if (actTc && !riichiMatrixRow.riichiDiscards.some((d) => d.tile === actTc)) {
                    riichiMatrixRow.riichiDiscards.push({
                      tile: actTc,
                      tsumogiri: null,
                      prob: actProb,
                      dealIn: curDec.deal_in != null ? Number(curDec.deal_in) : lookupHandDealIn(actTc),
                      dangerPts: curDec.danger_points != null ? Number(curDec.danger_points) : lookupHandDangerPts(actTc),
                      isBest: false,
                      isActual: true,
                    });
                  }
                } else {
                  const showActRowTs = Boolean(
                    !actIsRiichi &&
                    primaryHasTsute &&
                    actualTsumoResolved !== null &&
                    hasTsuteCoexist(curDec.actual)
                  );
                  const actRowTs = showActRowTs ? actualTsumoResolved : null;
                  const oM = findOtherCandMatch(curDec.actual, actRowTs);
                  const aDi = actIsRiichi
                    ? null
                    : (usePrimaryReadingsInMatrix
                      ? (curDec.deal_in != null ? Number(curDec.deal_in) : null)
                      : (origAlphaDec && origAlphaDec.deal_in != null ? Number(origAlphaDec.deal_in) : (oM && oM.cand && oM.cand.deal_in != null ? Number(oM.cand.deal_in) : null)));
                  const aDp = actIsRiichi
                    ? null
                    : (usePrimaryReadingsInMatrix
                      ? (curDec.danger_points != null ? Number(curDec.danger_points) : null)
                      : (oM && oM.cand && oM.cand.danger_points != null ? Number(oM.cand.danger_points) : null));
                  const aPt = origAlphaDec && origAlphaDec.pt_loss != null ? Number(origAlphaDec.pt_loss) : (oM && oM.cand && oM.cand.pt_loss != null ? Number(oM.cand.pt_loss) : null);
                  const actRow = {
                    action: actIsRiichi ? 'riichi' : curDec.actual,
                    isRiichiGroup: actIsRiichi,
                    tsumogiri: showActRowTs ? actualTsumoResolved : null,
                    pRank: actualRankNum,
                    pProb: actProb,
                    pLoss: Number(curDec.ev_loss || 0),
                    oRank: oM ? oM.rank : Number(otherDec.actual_rank || 0),
                    oProb: oM ? oM.prob : (otherDec.prob != null ? Number(otherDec.prob) : null),
                    oLoss: oM ? oM.loss : (otherDec.ev_loss != null ? Number(otherDec.ev_loss) : null),
                    dealIn: aDi,
                    dangerPts: aDp,
                    ptLoss: aPt,
                    prismEvLoss: !isProbModel ? Number(curDec.ev_loss || 0) : (oM ? oM.loss : (otherDec.ev_loss != null ? Number(otherDec.ev_loss) : null)),
                    isPrimaryBest: false,
                    isOtherBest: Boolean(oM && oM.rank === 1),
                    isActual: true,
                    riichiDiscards: [],
                  };
                  if (actIsRiichi) {
                    const actTc = actionTileCode(curDec.actual);
                    if (actTc) {
                      actRow.riichiDiscards.push({
                        tile: actTc,
                        tsumogiri: (!isProbModel && actualTsumoResolved !== null && hasTsuteCoexist(curDec.actual)) ? actualTsumoResolved : null,
                        prob: actProb,
                        oProb: null,
                        loss: Number(curDec.ev_loss || 0),
                        ptLoss: aPt,
                        prismEvLoss: !isProbModel ? Number(curDec.ev_loss || 0) : null,
                        dealIn: curDec.deal_in != null ? Number(curDec.deal_in) : lookupHandDealIn(actTc),
                        dangerPts: curDec.danger_points != null ? Number(curDec.danger_points) : lookupHandDangerPts(actTc),
                        isBest: false,
                        isOtherBest: false,
                        isActual: true,
                      });
                    } else {
                      fillFallbackRiichiDiscards(actRow);
                    }
                  }
                  rows.push(actRow);
                }
              }
              rows.forEach((r) => {
                r.isMyPick = isActionMyPick(r.action, r.tsumogiri);
                if (Array.isArray(r.riichiDiscards)) {
                  r.riichiDiscards.forEach((d) => {
                    d.isMyPick = isRiichiDiscardMyPick(d.tile, d.tsumogiri);
                  });
                }
              });
              if (hasQuizPick) {
                const existingMyRow = rows.find((r) => r.isMyPick);
                if (quizPickIsRiichi && riichiMatrixRow) {
                  riichiMatrixRow.isMyPick = true;
                  if (quizPickTile && !riichiMatrixRow.riichiDiscards.some((d) => d.tile === quizPickTile)) {
                    const myPickProbFallback = (state.quizGradeResult && state.quizGradeResult.pickProb != null)
                      ? Number(state.quizGradeResult.pickProb)
                      : 0;
                    riichiMatrixRow.riichiDiscards.push({
                      tile: quizPickTile,
                      tsumogiri: (!isProbModel && quizPickIsDrawn !== null && hasTsuteCoexist(quizPickActionRaw)) ? quizPickIsDrawn : null,
                      prob: myPickProbFallback,
                      oProb: null,
                      loss: null,
                      ptLoss: null,
                      prismEvLoss: null,
                      dealIn: lookupHandDealIn(quizPickTile),
                      dangerPts: lookupHandDangerPts(quizPickTile),
                      isBest: false,
                      isOtherBest: false,
                      isActual: false,
                      isMyPick: true,
                    });
                  }
                } else if (!existingMyRow) {
                  const myC = cands.find((c) => isActionMyPick(c.action, typeof c.tsumogiri === 'boolean' ? c.tsumogiri : null)) || null;
                  const myOm = findOtherCandMatch(quizPickActionRaw);
                  const myProb = myC && myC.prob != null
                    ? Number(myC.prob)
                    : ((state.quizGradeResult && state.quizGradeResult.pickProb != null) ? Number(state.quizGradeResult.pickProb) : 0);
                  const myLoss = myC && myC.loss != null ? Number(myC.loss) : null;
                  const myDi = quizPickIsRiichi
                    ? null
                    : (myC && myC.deal_in != null ? Number(myC.deal_in) : (quizPickTile ? lookupHandDealIn(quizPickTile) : null));
                  const myDp = quizPickIsRiichi
                    ? null
                    : (myC && myC.danger_points != null ? Number(myC.danger_points) : (quizPickTile ? lookupHandDangerPts(quizPickTile) : null));
                  const myPt = myC && myC.pt_loss != null ? Number(myC.pt_loss) : (myOm && myOm.cand && myOm.cand.pt_loss != null ? Number(myOm.cand.pt_loss) : null);
                  const myRow = {
                    action: quizPickIsRiichi ? 'riichi' : quizPickActionRaw,
                    isRiichiGroup: quizPickIsRiichi,
                    tsumogiri: (!quizPickIsRiichi && !isProbModel && quizPickIsDrawn !== null && hasTsuteCoexist(quizPickActionRaw)) ? quizPickIsDrawn : null,
                    pRank: 0,
                    pProb: myProb,
                    pLoss: myLoss,
                    oRank: myOm ? myOm.rank : 0,
                    oProb: myOm ? myOm.prob : null,
                    oLoss: myOm ? myOm.loss : null,
                    dealIn: myDi,
                    dangerPts: myDp,
                    ptLoss: myPt,
                    prismEvLoss: !isProbModel ? myLoss : (myOm ? myOm.loss : null),
                    isPrimaryBest: false,
                    isOtherBest: Boolean(myOm && myOm.rank === 1),
                    isActual: false,
                    isMyPick: true,
                    riichiDiscards: [],
                  };
                  if (quizPickIsRiichi && quizPickTile) {
                    myRow.riichiDiscards.push({
                      tile: quizPickTile,
                      tsumogiri: (!isProbModel && quizPickIsDrawn !== null && hasTsuteCoexist(quizPickActionRaw)) ? quizPickIsDrawn : null,
                      prob: myProb,
                      oProb: null,
                      loss: myLoss,
                      ptLoss: myPt,
                      prismEvLoss: !isProbModel ? myLoss : null,
                      dealIn: lookupHandDealIn(quizPickTile),
                      dangerPts: lookupHandDangerPts(quizPickTile),
                      isBest: false,
                      isOtherBest: false,
                      isActual: false,
                      isMyPick: true,
                    });
                  }
                  rows.push(myRow);
                }
              }

              const showMatrixDealIn = effShowDealIn && rows.some((r) => (r.dealIn != null && r.dealIn >= 0.01) || (Array.isArray(r.riichiDiscards) && r.riichiDiscards.some((d) => d.dealIn != null && d.dealIn >= 0.01)));
              const showMatrixDp = effShowDangerPts && showMatrixDealIn && rows.some((r) => (r.dangerPts != null && r.dealIn != null && r.dealIn >= 0.01) || (Array.isArray(r.riichiDiscards) && r.riichiDiscards.some((d) => d.dangerPts != null && d.dealIn != null && d.dealIn >= 0.01)));
              const totalCompareModels = 1 + compareCompanions.length;
              const allCompareModelsTotal = 1 + allCompareCompanions.length;
              const isDenseAlt = totalCompareModels >= 5;
              const primaryHdrLbl = isDenseAlt ? modelAbbr2(rev.model_version) : primaryShortLabel;
              const cmpFilterBtnLbl = hiddenCompareCount > 0
                ? (lang === 'ja' ? `AI ${totalCompareModels}/${allCompareModelsTotal}` : (lang === 'en' ? `Engines ${totalCompareModels}/${allCompareModelsTotal}` : (lang === 'zh-tw' ? `引擎 ${totalCompareModels}/${allCompareModelsTotal}` : `엔진 ${totalCompareModels}/${allCompareModelsTotal}`)))
                : (lang === 'ja' ? 'AI表示' : (lang === 'en' ? 'Engines' : (lang === 'zh-tw' ? '顯示引擎' : '엔진 표시')));
              const cmpFilterAllLbl = lang === 'ja' ? '全て表示' : (lang === 'en' ? 'Show All' : (lang === 'zh-tw' ? '全部顯示' : '전체 표시'));
              const cmpFilterDefLbl = lang === 'ja' ? '基本3種' : (lang === 'en' ? 'Core 3' : (lang === 'zh-tw' ? '預設3種' : '기본 3종'));
              const cmpFilterCurTag = lang === 'ja' ? '表示中' : (lang === 'en' ? 'Active' : (lang === 'zh-tw' ? '目前' : '현재'));
              const cmpFilterTip = lang === 'ja'
                ? '比較表と手牌バーに表示するAIエンジンを選択（非表示設定を保存）'
                : (lang === 'en'
                  ? 'Choose which AI engines to show in Engine Compare & hand bars (saved locally)'
                  : (lang === 'zh-tw'
                    ? '選擇要在引擎比較與手牌條中顯示的 AI 引擎（自動記憶）'
                    : '엔진 비교표와 손패 막대에 표시할 AI 엔진 선택 (설정 자동 저장)'));
              const cmpFilterHtml = allCompareCompanions.length >= 1
                ? `
                  <div class="rv-cmp-filter-wrap" id="rv-cmp-filter-wrap">
                    <button type="button" class="rv-cmp-filter-btn${hiddenCompareCount > 0 ? ' is-filtered' : ''}${state.compareFilterOpen ? ' is-open' : ''}" id="rv-cmp-filter-btn" aria-expanded="${state.compareFilterOpen ? 'true' : 'false'}" title="${esc(cmpFilterTip)}">
                      <span>${esc(cmpFilterBtnLbl)}</span>
                      <span class="rv-ratings-caret" aria-hidden="true">▾</span>
                    </button>
                    <div class="rv-cmp-filter-pop${state.compareFilterOpen ? '' : ' hidden'}" id="rv-cmp-filter-pop" role="dialog" aria-label="${esc(cmpFilterBtnLbl)}">
                      <div class="rv-cmp-fpop-head">
                        <strong>${esc(cmpFilterBtnLbl)}</strong>
                        <div class="rv-cmp-fpop-acts">
                          <button type="button" class="rv-cmp-fpop-act" data-rv-cmp-preset="all">${esc(cmpFilterAllLbl)}</button>
                          ${rev.mode === '4p' && allCompareCompanions.length >= 2 ? `<button type="button" class="rv-cmp-fpop-act" data-rv-cmp-preset="core">${esc(cmpFilterDefLbl)}</button>` : ''}
                        </div>
                      </div>
                      <div class="rv-cmp-fpop-list${allCompareCompanions.length >= 4 ? ' is-grid' : ''}">
                        ${(() => {
                          const allPopItems = [
                            {
                              mv: String(rev.model_version || ''),
                              shortLabel: primaryShortLabel,
                              abbrevLabel: modelAbbr2(rev.model_version),
                              toneCls: primaryToneCls,
                              isPrimary: true,
                              isOn: true,
                            },
                            ...allCompareCompanions.map((comp) => ({
                              mv: comp.mv,
                              shortLabel: comp.shortLabel,
                              abbrevLabel: comp.abbrevLabel,
                              toneCls: comp.toneCls,
                              isPrimary: false,
                              isOn: !isCompareModelHidden(comp.mv),
                            })),
                          ];
                          const ordIdx = (mv) => {
                            const low = String(mv || '').trim().toLowerCase();
                            const i = MODEL_COMPARE_ORDER.indexOf(low);
                            return i >= 0 ? i : 999;
                          };
                          allPopItems.sort((a, b) => ordIdx(a.mv) - ordIdx(b.mv) || a.mv.localeCompare(b.mv));
                          return allPopItems.map((item) => {
                            if (item.isPrimary) {
                              if (compareCompanions.length >= 1) {
                                return `<button type="button" class="rv-cmp-fpop-item is-on is-primary" data-rv-cmp-toggle-primary="1" aria-pressed="true" title="${esc(lang === 'ja' ? `${item.shortLabel} をオフにして ${compareCompanions[0].shortLabel} に切替` : (lang === 'en' ? `Turn off ${item.shortLabel} and switch to ${compareCompanions[0].shortLabel}` : (lang === 'zh-tw' ? `關閉 ${item.shortLabel} 並切換至 ${compareCompanions[0].shortLabel}` : `${item.shortLabel} 끄고 ${compareCompanions[0].shortLabel}(으)로 전환`)))}">
                                  <span class="rv-cmp-fpop-chk" aria-hidden="true">✓</span>
                                  <i class="rv-leg-swatch ${item.toneCls}"></i>
                                  <span class="rv-cmp-fpop-lbl">${esc(item.shortLabel)}</span>
                                  <span class="rv-cmp-fpop-tag">${esc(cmpFilterCurTag)}</span>
                                </button>`;
                              }
                              return `<div class="rv-cmp-fpop-item is-on is-locked" title="${esc(item.shortLabel)}">
                                <span class="rv-cmp-fpop-chk" aria-hidden="true">✓</span>
                                <i class="rv-leg-swatch ${item.toneCls}"></i>
                                <span class="rv-cmp-fpop-lbl">${esc(item.shortLabel)}</span>
                                <span class="rv-cmp-fpop-tag">${esc(cmpFilterCurTag)}</span>
                              </div>`;
                            }
                            return `<button type="button" class="rv-cmp-fpop-item${item.isOn ? ' is-on' : ' is-off'}" data-rv-cmp-toggle="${esc(item.mv)}" aria-pressed="${item.isOn ? 'true' : 'false'}">
                              <span class="rv-cmp-fpop-chk" aria-hidden="true">${item.isOn ? '✓' : ''}</span>
                              <i class="rv-leg-swatch ${item.toneCls}"></i>
                              <span class="rv-cmp-fpop-lbl">${esc(item.shortLabel)}</span>
                              <span class="rv-cmp-fpop-abbr">${esc(item.abbrevLabel)}</span>
                            </button>`;
                          }).join('');
                        })()}
                      </div>
                    </div>
                  </div>
                `
                : '';
              const headComp = compareCompanions[0] || null;
              const headUsesDefaultOther = Boolean(headComp && headComp.mv === state.otherModelVersion);
              const headCompDec = headComp ? (headUsesDefaultOther ? otherDec : headComp.dec) : null;
              const headCompAgree = headComp
                ? (headUsesDefaultOther ? modelsAgree : Boolean(headCompDec && actionsMatch(curDec.best, headCompDec.best, trigPai)))
                : false;
              const headCompShortLbl = headComp ? (headUsesDefaultOther ? otherShortLabel : headComp.shortLabel) : '';
              const headCompFullLbl = headComp ? (headUsesDefaultOther ? otherFullLabel : headComp.fullLabel) : '';
              const headCompMetricBadge = (() => {
                if (!headComp || !headCompDec) return '';
                if (headUsesDefaultOther) return otherMetricBadge;
                const hOpts = { mode: rev.mode, metricType: headComp.isProb ? 'prob' : 'ev', modelVersion: headComp.mv };
                const hScore = unifiedLossScore(headCompDec.norm_loss, headCompDec.ev_loss, hOpts);
                const hTip = unifiedLossTipFor(Boolean(headComp.isProb), headCompFullLbl || headCompShortLbl);
                return `<span class="rv-other-metric ${(hScore || 0) >= 1.2 ? 'neg' : 'pos'}" title="${esc(hTip)}">${fmtLossHtml(headCompDec.norm_loss, headCompDec.ev_loss, hOpts)}</span>`;
              })();
              const matrixDiHdrHtml = showMatrixDp
                ? `<span class="rv-mh-di is-stack" title="${esc(`${dealInShortLbl} / ${dangerPtsShortLbl}`)}"><span>${esc(dealInShortLbl)}</span><span class="rv-mh-di-sub">${esc(dangerPtsColLbl)}</span></span>`
                : `<span class="rv-mh-di">${esc(dealInShortLbl)}</span>`;
              return `
                <div class="rv-matrix">
                  <div class="rv-matrix-head">
                    <div class="rv-other-head-l">
                      <span class="rv-matrix-title">${esc(headComp ? vtx.engineCompare : primaryShortLabel)}</span>
                      ${headComp && headCompDec ? `<span class="rv-agree-pill ${headCompAgree ? 'is-agree' : 'is-diff'}">${esc(headCompAgree ? vtx.agreeBest : vtx.diffBest)}</span>` : ''}
                      ${headComp && headCompDec ? `<span class="sev-badge sev-${severityClass(headCompDec.severity)}" title="${esc(headCompFullLbl)}">${esc(headCompShortLbl)} ${esc(severityLabel(headCompDec.severity, lang))}</span>` : ''}
                    </div>
                    <div class="rv-other-head-r">
                      ${headCompMetricBadge}
                      ${headComp ? `<button type="button" class="rv-other-switch-btn" data-rv-switch-model="${esc(headComp.mv)}">${esc(vtx.switchToModel)}</button>` : ''}
                      ${cmpFilterHtml}
                    </div>
                  </div>
                  <div class="rv-matrix-tbl${showMatrixDealIn ? ' has-di-col' : ''}${compareCompanions.length === 0 ? ' is-no-alt' : ''}${compareCompanions.length >= 2 ? ' is-multi-alt' : ''}${isDenseAlt ? ' is-dense-alt' : ''}" style="--rv-alt-cols:${Math.max(1, compareCompanions.length)};--rv-total-cols:${totalCompareModels};">
                    <div class="rv-matrix-hdr">
                      <span>${esc(vtx.thAction)}</span>
                      ${showMatrixDealIn ? matrixDiHdrHtml : ''}
                      <span class="rv-mh-engine${isDenseAlt ? ' is-num is-primary-hdr' : ''} ${primaryToneCls}" data-rv-model-tip="${esc(rev.model_version)}" title="${esc(primaryShortLabel)}"><i class="rv-leg-swatch ${primaryToneCls}"></i><span>${esc(primaryHdrLbl)}</span></span>
                      ${compareCompanions.map((comp) => (
                        `<button type="button" class="rv-mh-engine is-num is-clickable ${comp.toneCls}" data-rv-switch-model="${esc(comp.mv)}" data-rv-model-tip="${esc(comp.mv)}" title="${esc(comp.fullLabel)}" aria-label="${esc(`${comp.fullLabel} · ${vtx.switchToModel}`)}"><i class="rv-leg-swatch ${comp.toneCls}"></i><span>${esc(isDenseAlt ? comp.abbrevLabel : comp.shortLabel)}</span></button>`
                      )).join('')}
                    </div>
                    ${rows.map((row) => {
                      const pW = row.pProb != null && row.pProb > 0 ? Math.min(100, row.pProb * 100).toFixed(1) : '0';
                      const rowCls = `rv-matrix-row${row.isPrimaryBest ? ' is-best' : ''}${row.isActual ? ' is-actual' : ''}${row.isMyPick ? ' is-my-pick' : ''}`;
                      const rowTipParts = [];
                      if (row.isActual) rowTipParts.push(vtx.markActual);
                      if (row.isMyPick) rowTipParts.push(legMyPickTxt);
                      const prismPtVal = (rev.mode === '4p' && row.prismEvLoss != null && Number.isFinite(Number(row.prismEvLoss)))
                        ? Math.max(0, Number(row.prismEvLoss) * 135)
                        : null;
                      const prismUniTxt = row.prismEvLoss != null ? fmtMoveLoss(null, row.prismEvLoss, { mode: '4p', metricType: 'ev' }) : '-';
                      const alphaPtSub = (!isExtraCur && row.ptLoss != null && row.ptLoss >= 0.001)
                        ? `<span class="rv-matrix-pt" title="${esc(ptLossTitleWithExact(row.ptLoss, isMiaiCur))}">${esc(fmtModelPtLoss(row.ptLoss, isMiaiCur))}</span>`
                        : '';
                      const prismPtSub = (prismPtVal != null && prismPtVal >= 0.001)
                        ? `<span class="rv-matrix-pt" title="${esc(prismPtTip(row.prismEvLoss, prismUniTxt))}">${esc(fmtPtLoss(prismPtVal))}</span>`
                        : '';
                      const pSubHtml = (!effShowEv || isExtraCur) ? '' : (isProbModel ? alphaPtSub : prismPtSub);
                      const compRowData = compareCompanions.map((comp, ci) => {
                        const isFirstComp = ci === 0 && comp.mv === state.otherModelVersion;
                        const m = isFirstComp
                          ? { prob: row.oProb, rank: row.oRank, loss: row.oLoss, cand: null }
                          : findCandMatchIn(comp.cands, row.action, row.isRiichiGroup ? null : row.tsumogiri);
                        const cProb = m && m.prob != null ? Number(m.prob) : null;
                        const cTop = isFirstComp ? Boolean(row.isOtherBest) : Boolean(m && m.rank === 1);
                        const cW = cProb != null && cProb > 0 ? Math.min(100, cProb * 100).toFixed(1) : '0';
                        let cSub = '';
                        if (effShowEv && !comp.isExtra) {
                          if (comp.isProb) {
                            const ptVal = isFirstComp
                              ? row.ptLoss
                              : (m && m.cand && m.cand.pt_loss != null ? Number(m.cand.pt_loss) : null);
                            if (ptVal != null && ptVal >= 0.001) {
                              const compIsMiai = isMiaiModel(comp.mv);
                              cSub = `<span class="rv-matrix-pt" title="${esc(ptLossTitleWithExact(ptVal, compIsMiai))}">${esc(fmtModelPtLoss(ptVal, compIsMiai))}</span>`;
                            }
                          } else if (rev.mode === '4p') {
                            const evVal = isFirstComp ? row.prismEvLoss : (m ? m.loss : null);
                            if (evVal != null && Number.isFinite(Number(evVal))) {
                              const pv = Math.max(0, Number(evVal) * 135);
                              if (pv >= 0.001) {
                                const uni = fmtMoveLoss(null, evVal, { mode: '4p', metricType: 'ev' });
                                cSub = `<span class="rv-matrix-pt" title="${esc(prismPtTip(evVal, uni))}">${esc(fmtPtLoss(pv))}</span>`;
                              }
                            }
                          }
                        }
                        return { comp, cProb, cTop, cW, cSub };
                      });
                      const compTracksHtml = compRowData.map(({ comp, cW }) => (
                        `<div class="rv-prob-track"><div class="rv-prob-fill ${comp.toneCls}${Number(cW) > 0 ? ' has-val' : ''}" style="width:${cW}%"></div></div>`
                      )).join('');
                      const compColsHtml = compRowData.map(({ comp, cProb, cTop, cW, cSub }) => (
                        `<div class="rv-matrix-pct-col is-alt-col${isDenseAlt ? ' is-dense-cell' : ''}">
                          <strong class="rv-matrix-pct is-alt${cTop ? ` is-top ${comp.toneCls}` : ''}">${cProb != null ? fmtProbPct(cProb) : '-'}</strong>
                          ${cSub}
                          ${isDenseAlt ? `<span class="rv-dense-bar"><i class="rv-prob-fill ${comp.toneCls}${Number(cW) > 0 ? ' has-val' : ''}" style="width:${cW}%"></i></span>` : ''}
                        </div>`
                      )).join('');
                      const primaryCellHtml = isDenseAlt
                        ? `<div class="rv-matrix-pct-col is-primary-col is-dense-cell">
                            <strong class="rv-matrix-pct${row.isPrimaryBest ? ` is-top ${primaryToneCls}` : ''}">${row.pProb != null ? fmtProbPct(row.pProb) : '-'}</strong>
                            ${pSubHtml}
                            <span class="rv-dense-bar"><i class="rv-prob-fill ${primaryToneCls}${Number(pW) > 0 ? ' has-val' : ''}" style="width:${pW}%"></i></span>
                          </div>`
                        : `<div class="rv-matrix-bars-cell">
                            <div class="rv-prob-stack">
                              <div class="rv-prob-track"><div class="rv-prob-fill ${primaryToneCls}${Number(pW) > 0 ? ' has-val' : ''}" style="width:${pW}%"></div></div>
                              ${compTracksHtml}
                            </div>
                            <div class="rv-matrix-pct-col">
                              <strong class="rv-matrix-pct${row.isPrimaryBest ? ` is-top ${primaryToneCls}` : ''}">${row.pProb != null ? fmtProbPct(row.pProb) : '-'}</strong>
                              ${pSubHtml}
                            </div>
                          </div>`;
                      const nestedHtml = row.isRiichiGroup
                        ? renderRiichiNestedMatrixHtml(row.riichiDiscards, { showDealIn: showMatrixDealIn, modelLbl: matrixReadingLbl, companions: compareCompanions, isDenseAlt })
                        : '';
                      if (nestedHtml) hasNestedRiichiInCands = true;
                      return `
                        <div class="${rowCls}"${rowTipParts.length ? ` title="${esc(rowTipParts.join(' · '))}"` : ''}>
                          <div class="rv-cand-act">
                            ${renderActionToken(row.action, { size: 'sm', lang, triggerPai: otherTrigPai || meldTrigPai, sidePos: meldSideFor(row.action) })}
                            ${renderTsuteBadge(row.tsumogiri)}
                            ${row.isMyPick ? myPickRowBadgeHtml : ''}
                          </div>
                          ${showMatrixDealIn ? `<div class="rv-matrix-di-cell">${row.dealIn != null ? renderDealInText(row.dealIn, { dangerPts: row.dangerPts, modelLbl: matrixReadingLbl }) : '<span class="muted">–</span>'}</div>` : ''}
                          ${primaryCellHtml}
                          ${compColsHtml}
                        </div>
                        ${nestedHtml}
                      `;
                    }).join('')}
                  </div>
                </div>
              `;
            }

            // Fallback single-model candidate list (3P, companion loading, or step missing in companion)
            // Group all Riichi candidates into ONE summed `리치` row + nested `리치 후 버릴 패` sub-row
            const groupedCands = [];
            let riichiGroup = null;
            cands.forEach((c, idx) => {
              if (!c) return;
              const isBest = idx === 0;
              const isAct = isCandActualAt(c, idx);
              const cProb = c.prob != null ? Number(c.prob) : Math.max(0.01, Math.exp(-Number(c.loss || 0) * 60));
              const showTs = shouldShowCandTsute(c, idx);
              const cLoss = Number(c.loss || 0);
              const cPtLoss = (isProbModel && c.pt_loss != null) ? Number(c.pt_loss) : null;
              const cDi = c.deal_in != null ? Number(c.deal_in) : null;
              const cDp = c.danger_points != null ? Number(c.danger_points) : null;
              if (isRiichiAction(c.action)) {
                const tc = actionTileCode(c.action);
                const discardItem = tc
                  ? {
                      tile: tc,
                      tsumogiri: showTs ? candTsumoFlags[idx] : null,
                      prob: cProb,
                      loss: cLoss,
                      ptLoss: cPtLoss,
                      dealIn: cDi != null ? cDi : lookupHandDealIn(tc),
                      dangerPts: cDp != null ? cDp : lookupHandDangerPts(tc),
                      isBest,
                      isActual: isAct,
                    }
                  : null;
                if (!riichiGroup) {
                  riichiGroup = {
                    action: 'riichi',
                    isRiichiGroup: true,
                    isBest,
                    isAct,
                    prob: cProb,
                    loss: cLoss,
                    ptLoss: cPtLoss,
                    dealIn: null,
                    dangerPts: null,
                    tsumogiri: null,
                    riichiDiscards: discardItem ? [discardItem] : [],
                  };
                  groupedCands.push(riichiGroup);
                } else {
                  riichiGroup.prob = Math.min(1, riichiGroup.prob + cProb);
                  riichiGroup.loss = Math.min(riichiGroup.loss, cLoss);
                  if (cPtLoss != null && (riichiGroup.ptLoss == null || cPtLoss < riichiGroup.ptLoss)) riichiGroup.ptLoss = cPtLoss;
                  riichiGroup.isBest = riichiGroup.isBest || isBest;
                  riichiGroup.isAct = riichiGroup.isAct || isAct;
                  if (discardItem) riichiGroup.riichiDiscards.push(discardItem);
                }
                return;
              }
              groupedCands.push({
                action: c.action,
                isRiichiGroup: false,
                isBest,
                isAct,
                prob: cProb,
                loss: cLoss,
                ptLoss: cPtLoss,
                dealIn: cDi,
                dangerPts: cDp,
                tsumogiri: showTs ? candTsumoFlags[idx] : null,
                riichiDiscards: [],
              });
            });
            if (riichiGroup && riichiGroup.riichiDiscards.length === 0) {
              riichiGroup.riichiDiscards = collectRiichiDiscardsFromAlpha(curDec, { markActual: true });
            }
            groupedCands.forEach((g) => {
              g.isMyPick = isActionMyPick(g.action, g.tsumogiri);
              if (Array.isArray(g.riichiDiscards)) {
                g.riichiDiscards.forEach((d) => {
                  d.isMyPick = isRiichiDiscardMyPick(d.tile, d.tsumogiri);
                });
              }
            });
            if (hasQuizPick) {
              if (quizPickIsRiichi && riichiGroup) {
                riichiGroup.isMyPick = true;
                if (quizPickTile && !riichiGroup.riichiDiscards.some((d) => d.tile === quizPickTile)) {
                  const myPickProbFallback = (state.quizGradeResult && state.quizGradeResult.pickProb != null)
                    ? Number(state.quizGradeResult.pickProb)
                    : 0;
                  riichiGroup.riichiDiscards.push({
                    tile: quizPickTile,
                    tsumogiri: (!isProbModel && quizPickIsDrawn !== null && hasTsuteCoexist(quizPickActionRaw)) ? quizPickIsDrawn : null,
                    prob: myPickProbFallback,
                    loss: null,
                    ptLoss: null,
                    dealIn: lookupHandDealIn(quizPickTile),
                    dangerPts: lookupHandDangerPts(quizPickTile),
                    isBest: false,
                    isActual: false,
                    isMyPick: true,
                  });
                }
              } else if (!groupedCands.some((g) => g.isMyPick)) {
                const myProb = (state.quizGradeResult && state.quizGradeResult.pickProb != null)
                  ? Number(state.quizGradeResult.pickProb)
                  : 0;
                const myGroup = {
                  action: quizPickIsRiichi ? 'riichi' : quizPickActionRaw,
                  isRiichiGroup: quizPickIsRiichi,
                  isBest: false,
                  isAct: false,
                  isMyPick: true,
                  isExtraPickRow: true,
                  prob: myProb,
                  loss: null,
                  ptLoss: null,
                  dealIn: quizPickIsRiichi ? null : (quizPickTile ? lookupHandDealIn(quizPickTile) : null),
                  dangerPts: quizPickIsRiichi ? null : (quizPickTile ? lookupHandDangerPts(quizPickTile) : null),
                  tsumogiri: (!quizPickIsRiichi && !isProbModel && quizPickIsDrawn !== null && hasTsuteCoexist(quizPickActionRaw)) ? quizPickIsDrawn : null,
                  riichiDiscards: [],
                };
                if (quizPickIsRiichi && quizPickTile) {
                  myGroup.riichiDiscards.push({
                    tile: quizPickTile,
                    tsumogiri: (!isProbModel && quizPickIsDrawn !== null && hasTsuteCoexist(quizPickActionRaw)) ? quizPickIsDrawn : null,
                    prob: myProb,
                    loss: null,
                    ptLoss: null,
                    dealIn: lookupHandDealIn(quizPickTile),
                    dangerPts: lookupHandDangerPts(quizPickTile),
                    isBest: false,
                    isActual: false,
                    isMyPick: true,
                  });
                }
                groupedCands.push(myGroup);
              }
            }

            const showSingleDealIn = effShowDealIn && groupedCands.some((g) => g && ((g.dealIn != null && g.dealIn >= 0.01) || (Array.isArray(g.riichiDiscards) && g.riichiDiscards.some((d) => d.dealIn != null && d.dealIn >= 0.01))));
            const showSingleDp = effShowDangerPts && showSingleDealIn && groupedCands.some((g) => g && ((g.dangerPts != null && g.dealIn != null && g.dealIn >= 0.01) || (Array.isArray(g.riichiDiscards) && g.riichiDiscards.some((d) => d.dangerPts != null && d.dealIn != null && d.dealIn >= 0.01))));
            const singleDiHdrHtml = showSingleDp
              ? `<span class="rv-mh-di is-stack" title="${esc(`${dealInShortLbl} / ${dangerPtsShortLbl}`)}"><span>${esc(dealInShortLbl)}</span><span class="rv-mh-di-sub">${esc(dangerPtsColLbl)}</span></span>`
              : `<span class="rv-mh-di">${esc(dealInShortLbl)}</span>`;
            const singleRowsHtml = `
              <div class="rv-cand-list${showSingleDealIn ? ' has-di-col' : ''}">
                ${showSingleDealIn ? `
                  <div class="rv-cand-hdr">
                    <span>#</span>
                    <span>${esc(vtx.thAction)}</span>
                    ${singleDiHdrHtml}
                    <span></span>
                    <span class="rv-mh-di">${esc(primaryShortLabel)}</span>
                  </div>
                ` : ''}
                ${groupedCands.map((g, idx) => {
                  const pctW = g.prob > 0 ? Math.min(100, g.prob * 100).toFixed(1) : '0';
                  const probTxt = fmtProbPct(g.prob);
                  const tsuteTag = renderTsuteBadge(g.tsumogiri);
                  const cPtLossHtml = (isProbModel && g.ptLoss != null)
                    ? (isMiaiCur
                      ? `<span class="rv-cand-loss" title="${esc(ptLossTitleWithExact(g.ptLoss, true))}">${esc(fmtMiaiPtLoss(g.ptLoss))}</span>`
                      : `<span class="rv-raw-ev" title="${esc(ptLossTipLbl)}">(${esc(fmtPtLoss(g.ptLoss))})</span>`)
                    : '';
                  const nestedHtml = g.isRiichiGroup
                    ? renderRiichiNestedSingleHtml(g.riichiDiscards, { showDealIn: showSingleDealIn, modelLbl: primaryShortLabel })
                    : '';
                  if (nestedHtml) hasNestedRiichiInCands = true;
                  const rowTipParts = [];
                  if (g.isAct) rowTipParts.push(vtx.markActual);
                  if (g.isMyPick) rowTipParts.push(legMyPickTxt);
                  const lossCellHtml = (!effShowEv || isExtraCur)
                    ? ''
                    : (isMiaiCur && g.ptLoss != null
                      ? cPtLossHtml
                      : (g.loss != null
                        ? `<span class="rv-cand-loss" title="${esc(unifiedLossTip)}">${fmtLossHtml(null, g.loss, primaryLossOpts)}${cPtLossHtml}</span>`
                        : ''));
                  return `
                    <div class="rv-cand-row${g.isBest ? ' is-best' : ''}${g.isAct ? ' is-actual' : ''}${g.isMyPick ? ' is-my-pick' : ''}"${rowTipParts.length ? ` title="${esc(rowTipParts.join(' · '))}"` : ''}>
                      <span class="rv-cand-rank">${g.isExtraPickRow ? '–' : `#${idx + 1}`}</span>
                      <div class="rv-cand-act">
                        ${renderActionToken(g.action, { size: 'sm', lang, triggerPai: meldTrigPai, sidePos: meldSideFor(g.action) })}
                        ${tsuteTag}
                        ${g.isMyPick ? myPickRowBadgeHtml : ''}
                      </div>
                      ${showSingleDealIn ? `<div class="rv-matrix-di-cell">${g.dealIn != null ? renderDealInText(g.dealIn, { dangerPts: g.dangerPts, modelLbl: primaryShortLabel }) : '<span class="muted">–</span>'}</div>` : ''}
                      <div class="rv-cand-bar-track"><div class="rv-cand-bar-fill${Number(pctW) > 0 ? ' has-val' : ''}" style="width:${pctW}%"></div></div>
                      <div class="rv-cand-nums">
                        <strong class="rv-cand-pct">${probTxt}</strong>
                        ${lossCellHtml}
                      </div>
                    </div>
                    ${nestedHtml}
                  `;
                }).join('')}
              </div>
            `;
            let statusNote = '';
            if (state.compareModels && state.otherModelVersion) {
              if (state.otherLoading) {
                statusNote = `<div class="rv-other-note muted">${esc(vtx.otherLoading(otherShortLabel))}</div>`;
              } else if (state.otherReview && !otherDec) {
                statusNote = `<div class="rv-other-note muted"><span>${esc(vtx.otherNoDec(otherFullLabel))}</span><button type="button" class="rv-other-switch-btn" data-rv-switch-model="${esc(state.otherModelVersion)}">${esc(vtx.switchToModel)}</button></div>`;
              }
            }
            return singleRowsHtml + statusNote;
          })();
          const riichiTilesHtml = (!hasNestedRiichiInCands && isProbModel && curDec && Array.isArray(curDec.riichi_tiles) && curDec.riichi_tiles.length > 1)
            ? `<div class="rv-vs-meta" style="margin-top:6px;flex-wrap:wrap;"><span>${esc(lang === 'ja' ? '立直宣言牌候補:' : (lang === 'en' ? 'Riichi discard:' : (lang === 'zh-tw' ? '立直宣言牌候選：' : '리치 선언패 후보:')))}</span>${curDec.riichi_tiles.slice(0, 4).map((rt) => `<span class="ai-inline-row" style="gap:3px;">${renderTile(rt.action, { size: 'xs' })}<strong>${fmtProbPct(rt.prob)}</strong>${rt.deal_in != null && Number(rt.deal_in) >= 0.01 ? renderDealInText(rt.deal_in) : ''}</span>`).join('')}</div>`
            : '';

          // Full Board Editor right-side panel ('국면 편집' — mjnyan-inspired)
          const boardEditorPanelHtml = (() => {
            if (!isEditingBoard) return '';
            const origEditDec = isProbModel ? origAlphaDec : curDec;
            const origCands = (origEditDec && Array.isArray(origEditDec.candidates)) ? origEditDec.candidates : [];
            const editedCands = (hasEditResult && Array.isArray(er.candidates)) ? er.candidates : [];

            const chips = [];
            const rmAria = esc(vtx.ariaRemove);
            state.edits.hand.forEach((h, i) => {
              chips.push(`
                <span class="rv-edit-chip">
                  <span class="rv-edit-chip-k">${esc(lang === 'ja' ? '手牌' : (lang === 'en' ? 'Hand' : (lang === 'zh-tw' ? '手牌' : '손패')))}</span>
                  ${renderTile(h.old_tile, { size: 'xs' })}<span class="muted">→</span>${renderTile(h.new_tile, { size: 'xs' })}
                  <button type="button" class="rv-edit-chip-x" data-edit-rm-kind="hand" data-edit-rm-idx="${i}" aria-label="${rmAria}">×</button>
                </span>
              `);
            });
            state.edits.rivers.forEach((r, i) => {
              const origR = (board && board.rivers[r.seat] && board.rivers[r.seat][r.discard_idx]) ? board.rivers[r.seat][r.discard_idx].pai : '';
              const who = relSeatLabel(r.seat, state.seat, pnum, lang);
              chips.push(`
                <span class="rv-edit-chip">
                  <span class="rv-edit-chip-k">${esc(who)}</span>
                  ${origR ? `${renderTile(origR, { size: 'xs' })}<span class="muted">→</span>` : ''}${renderTile(r.new_tile, { size: 'xs' })}
                  <button type="button" class="rv-edit-chip-x" data-edit-rm-kind="rivers" data-edit-rm-idx="${i}" aria-label="${rmAria}">×</button>
                </span>
              `);
            });
            state.edits.dora.forEach((d, i) => {
              const origD = (board && board.dora && board.dora[d.dora_idx]) || '';
              chips.push(`
                <span class="rv-edit-chip">
                  <span class="rv-edit-chip-k">${esc(lang === 'ja' ? `ドラ#${d.dora_idx + 1}` : (lang === 'en' ? `Dora#${d.dora_idx + 1}` : (lang === 'zh-tw' ? `寶牌#${d.dora_idx + 1}` : `도라#${d.dora_idx + 1}`)))}</span>
                  ${origD ? `${renderTile(origD, { size: 'xs' })}<span class="muted">→</span>` : ''}${renderTile(d.new_tile, { size: 'xs' })}
                  <button type="button" class="rv-edit-chip-x" data-edit-rm-kind="dora" data-edit-rm-idx="${i}" aria-label="${rmAria}">×</button>
                </span>
              `);
            });
            state.edits.melds.forEach((m, i) => {
              const who = relSeatLabel(m.seat, state.seat, pnum, lang);
              chips.push(`
                <span class="rv-edit-chip">
                  <span class="rv-edit-chip-k">${esc(who)} ${esc(lang === 'ja' ? '副露' : (lang === 'en' ? 'Meld' : (lang === 'zh-tw' ? '副露' : '후로')))}</span>
                  ${renderTile(m.new_tile, { size: 'xs' })}
                  <button type="button" class="rv-edit-chip-x" data-edit-rm-kind="melds" data-edit-rm-idx="${i}" aria-label="${rmAria}">×</button>
                </span>
              `);
            });
            if (Array.isArray(state.edits.scores)) {
              chips.push(`
                <span class="rv-edit-chip">
                  <span class="rv-edit-chip-k">${esc(lang === 'ja' ? '点数変更' : (lang === 'en' ? 'Scores' : (lang === 'zh-tw' ? '變更點數' : '점수 변경')))}</span>
                  <button type="button" class="rv-edit-chip-x" data-edit-rm-kind="scores" data-edit-rm-idx="0" aria-label="${rmAria}">×</button>
                </span>
              `);
            }
            if (state.edits.honba != null) {
              chips.push(`
                <span class="rv-edit-chip">
                  <span class="rv-edit-chip-k">${esc(vtx.honba)} ${state.edits.honba}</span>
                  <button type="button" class="rv-edit-chip-x" data-edit-rm-kind="honba" data-edit-rm-idx="0" aria-label="${rmAria}">×</button>
                </span>
              `);
            }
            if (state.edits.kyotaku != null) {
              chips.push(`
                <span class="rv-edit-chip">
                  <span class="rv-edit-chip-k">${esc(vtx.kyotaku)} ${state.edits.kyotaku}</span>
                  <button type="button" class="rv-edit-chip-x" data-edit-rm-kind="kyotaku" data-edit-rm-idx="0" aria-label="${rmAria}">×</button>
                </span>
              `);
            }

            const defaultBoardTotal = pnum === 3 ? 105000 : 100000;
            const origBoardSum = board && Array.isArray(board.scores)
              ? board.scores.reduce((acc, v) => acc + Number(v || 0), 0) + Number(board.kyotaku || 0) * 1000
              : defaultBoardTotal;
            const scoreTargetTotal = (origBoardSum >= 40000 && origBoardSum % 1000 === 0) ? origBoardSum : defaultBoardTotal;
            const scoresSum = effScores.reduce((acc, v) => acc + Number(v || 0), 0) + effKyotaku * 1000;
            const scoresLbl = lang === 'ja' ? '点数 · 本場 · 供託' : (lang === 'en' ? 'Scores · Honba · Sticks' : (lang === 'zh-tw' ? '點數 · 本場 · 供託' : '점수 · 본장 · 공탁'));
            const applyLbl = lang === 'ja' ? '適用' : (lang === 'en' ? 'Apply' : (lang === 'zh-tw' ? '套用' : '적용'));
            const autoFillLbl = lang === 'ja' ? '自動補完' : (lang === 'en' ? 'Auto-fill' : (lang === 'zh-tw' ? '自動補齊' : '자동 채우기'));
            const autoOneLbl = lang === 'ja' ? '自動' : (lang === 'en' ? 'Auto' : (lang === 'zh-tw' ? '自動' : '자동'));
            const autoOneTip = lang === 'ja'
              ? `合計 ${scoreTargetTotal.toLocaleString()} の残りをこの席に入力`
              : (lang === 'en'
                ? `Set this seat to balance total to ${scoreTargetTotal.toLocaleString()}`
                : (lang === 'zh-tw'
                  ? `自動填入此座位剩餘點數，使總計為 ${scoreTargetTotal.toLocaleString()}`
                  : `합계 ${scoreTargetTotal.toLocaleString()}에 맞게 이 자리 점수를 자동 맞춤`));
            const autoFillTip = lang === 'ja'
              ? `空欄（または未編集の席）を自動調整して合計 ${scoreTargetTotal.toLocaleString()} に揃えます`
              : (lang === 'en'
                ? `Fill blank (or other) seats to balance total to ${scoreTargetTotal.toLocaleString()}`
                : (lang === 'zh-tw'
                  ? `自動調整空白（或未編輯）座位，使總計為 ${scoreTargetTotal.toLocaleString()}`
                  : `비워둔 칸(또는 다른 자리)을 자동 계산해 합계 ${scoreTargetTotal.toLocaleString()}에 맞춥니다`));
            const scoreAutoHint = lang === 'ja'
              ? `点数を空欄にすると合計 ${scoreTargetTotal.toLocaleString()} に合わせて自動補完されます`
              : (lang === 'en'
                ? `Leave any score blank to auto-fill to ${scoreTargetTotal.toLocaleString()}`
                : (lang === 'zh-tw'
                  ? `留空點數將自動補齊至總計 ${scoreTargetTotal.toLocaleString()}`
                  : `점수를 비워두면 합계 ${scoreTargetTotal.toLocaleString()}에 맞게 자동 채워집니다`));
            const changedTitle = lang === 'ja' ? `変更 ${activeEditCount}` : (lang === 'en' ? `Changes (${activeEditCount})` : (lang === 'zh-tw' ? `已變更 ${activeEditCount} 項` : `바꾼 것 ${activeEditCount}`));
            const hintLine = lang === 'ja'
              ? '手牌・捨て牌・ドラ表示牌・副露牌・点数・本場・供託をクリックして変更できます。'
              : (lang === 'en'
                ? 'Click hand, river, dora indicator, meld tiles, or scores, honba & riichi sticks on the table to edit.'
                : (lang === 'zh-tw'
                  ? '點擊牌桌上的手牌、捨牌、寶牌指示牌、副露牌、點數、本場或供託即可修改。'
                  : '손패 · 버림패 · 도라표시패 · 후로패 · 점수 · 본장 · 공탁을 눌러 바꿀 수 있습니다.'));

            const statusBannerHtml = state.editLoading
              ? `<div class="rv-whatif-box is-loading"><span class="rv-whatif-badge">${esc(editEngineName)}</span><span>${esc(lang === 'ja' ? '推論中… (初回起動時は3〜5秒)' : (lang === 'en' ? 'Evaluating… (3–5s on cold wake)' : (lang === 'zh-tw' ? '推論中…（首次啟動約需 3~5 秒）' : `${editEngineName} 추론 중… (첫 호출 시 3~5초)`)))}</span></div>`
              : (state.editError
                ? `<div class="rv-whatif-box is-error"><div class="row-gap" style="justify-content:space-between;"><span class="rv-whatif-badge">Error</span><button type="button" class="rv-whatif-reset-btn" id="rv-whatif-dismiss">✕</button></div><div style="font-size:12px;">${esc(state.editError)}</div></div>`
                : (!activeWhatifEnabled
                  ? `<div class="rv-whatif-box is-notice"><span class="rv-whatif-badge">${esc(editEngineName)}</span><span style="font-size:12px;">${esc(lang === 'ja' ? `リアルタイム ${editEngineName} 推論サーバーが未接続です。` : (lang === 'en' ? `Live ${editEngineName} server is not configured.` : (lang === 'zh-tw' ? `即時 ${editEngineName} 推論伺服器尚未連線。` : `실시간 ${editEngineName} 추론 서버가 연결되지 않았습니다.`)))}</span></div>`
                  : ''));

            // Side-by-side Original vs Edited comparison rows
            const origMap = new Map();
            origCands.forEach((c, idx) => {
              const key = normActionKey(c.action);
              if (key && !origMap.has(key)) {
                origMap.set(key, {
                  action: c.action,
                  prob: Number(c.prob || 0),
                  rank: idx + 1,
                  dealIn: c.deal_in != null ? Number(c.deal_in) : null,
                  dangerPts: c.danger_points != null ? Number(c.danger_points) : null,
                  ptLoss: c.pt_loss != null ? Number(c.pt_loss) : null,
                });
              }
            });
            const editMap = new Map();
            editedCands.forEach((c, idx) => {
              const key = normActionKey(c.action);
              if (key && !editMap.has(key)) {
                editMap.set(key, {
                  action: c.action,
                  prob: Number(c.prob || 0),
                  rank: idx + 1,
                  dealIn: c.deal_in != null ? Number(c.deal_in) : null,
                  dangerPts: c.danger_points != null ? Number(c.danger_points) : null,
                  ptLoss: c.pt_loss != null ? Number(c.pt_loss) : null,
                });
              }
            });

            const cmpRows = [];
            const seenKeys = new Set();
            const pushKey = (key, act) => {
              if (!key || seenKeys.has(key)) return;
              seenKeys.add(key);
              const oObj = origMap.get(key) || null;
              const eObj = editMap.get(key) || null;
              cmpRows.push({
                action: (eObj && eObj.action) || (oObj && oObj.action) || act,
                oProb: oObj ? oObj.prob : null,
                oRank: oObj ? oObj.rank : 0,
                eProb: eObj ? eObj.prob : null,
                eRank: eObj ? eObj.rank : 0,
                dealIn: eObj && eObj.dealIn != null ? eObj.dealIn : (oObj && oObj.dealIn != null ? oObj.dealIn : null),
                dangerPts: eObj && eObj.dangerPts != null ? eObj.dangerPts : (oObj && oObj.dangerPts != null ? oObj.dangerPts : null),
                ptLoss: eObj && eObj.ptLoss != null ? eObj.ptLoss : (oObj && oObj.ptLoss != null ? oObj.ptLoss : null),
              });
            };
            if (hasEditResult) {
              const eSlice = state.editShowAllCands ? editedCands : editedCands.slice(0, 5);
              eSlice.forEach((c) => pushKey(normActionKey(c.action), c.action));
              const oSlice = state.editShowAllCands ? origCands : origCands.slice(0, 3);
              oSlice.forEach((c) => pushKey(normActionKey(c.action), c.action));
            } else {
              const oSlice = state.editShowAllCands ? origCands : origCands.slice(0, 6);
              oSlice.forEach((c) => pushKey(normActionKey(c.action), c.action));
            }
            const totalUnionCount = new Set([
              ...editedCands.map((c) => normActionKey(c.action)),
              ...origCands.map((c) => normActionKey(c.action)),
            ]).size;
            const canExpandAll = totalUnionCount > cmpRows.length || state.editShowAllCands;

            const origSh = origEditDec && origEditDec.shanten != null ? fmtShantenLabel(origEditDec.shanten, lang) : '';
            const editSh = hasEditResult && er.shanten != null ? fmtShantenLabel(er.shanten, lang) : '';
            const shDiffPill = hasEditResult && editSh
              ? `<span class="ai-pill">${esc(origSh && origSh !== editSh ? `${origSh} → ${editSh}` : editSh)}</span>`
              : (origSh ? `<span class="ai-pill">${esc(origSh)}</span>` : '');
            const eRiichiHtml = hasEditResult && Array.isArray(er.riichi_tiles) && er.riichi_tiles.length > 0
              ? `<div class="rv-vs-meta" style="margin:6px 0 0;flex-wrap:wrap;"><span>${esc(lang === 'ja' ? '立直宣言牌:' : (lang === 'en' ? 'Riichi:' : (lang === 'zh-tw' ? '立直宣言牌：' : '리치 선언패:')))}</span>${er.riichi_tiles.slice(0, 4).map((rt) => `<span class="ai-inline-row" style="gap:3px;">${renderTile(rt.action, { size: 'xs' })}<strong>${fmtProbPct(rt.prob)}</strong>${rt.deal_in != null && Number(rt.deal_in) >= 0.01 ? renderDealInText(rt.deal_in, { dangerPts: rt.danger_points, modelLbl: editEngineName }) : ''}</span>`).join('')}</div>`
              : '';
            const editTenpaiHtml = editTenpaiArr
              ? renderTenpaiStrip(editTenpaiArr, origTenpaiArr, editEngineName)
              : (origTenpaiArr ? renderTenpaiStrip(origTenpaiArr) : '');

            const colOrigLbl = lang === 'ja' ? '元の局面' : (lang === 'en' ? 'Original' : (lang === 'zh-tw' ? '原始局面' : '원래 국면'));
            const colEditLbl = lang === 'ja' ? '変更後' : (lang === 'en' ? 'Edited' : (lang === 'zh-tw' ? '編輯後' : '바꾼 국면'));
            const seatRange = Array.from({ length: pnum }, (_, i) => i);

            return `
              <div class="rv-edit-panel">
                <div class="rv-edit-head">
                  <div class="row-gap" style="gap:6px;">
                    <strong class="rv-edit-title">${esc(editBtnLbl)}</strong>
                    <span class="rv-whatif-badge">${esc(editEngineName)}</span>
                    ${shDiffPill}
                  </div>
                  <div class="row-gap" style="gap:6px;">
                    ${canPlayFromHere ? `<button type="button" class="rv-whatif-btn is-playon" id="rv-edit-play-from-here">${esc(playFromHereLbl)}</button>` : ''}
                    <button type="button" class="rv-whatif-reset-btn" id="rv-edit-exit">${esc(editExitLbl)}</button>
                  </div>
                </div>

                <div class="rv-edit-changes">
                  <div class="rv-edit-changes-top">
                    <span class="rv-edit-changes-lbl">${esc(changedTitle)}</span>
                    ${activeEditCount > 0 ? `<button type="button" class="rv-whatif-reset-btn" id="rv-edit-reset-all">${esc(editResetAllLbl)}</button>` : ''}
                  </div>
                  ${chips.length ? `<div class="rv-edit-chips">${chips.join('')}</div>` : `<div class="rv-edit-hint-line">${esc(hintLine)}</div>`}
                </div>

                <div class="rv-edit-scores-wrap">
                  <button type="button" class="rv-edit-scores-toggle" id="rv-edit-scores-toggle" aria-expanded="${state.editScoresOpen ? 'true' : 'false'}">
                    <span>${esc(scoresLbl)}</span>
                    <span class="muted" style="font-size:11px;">${esc(vtx.honba)} ${effHonba} · ${esc(vtx.kyotaku)} ${effKyotaku} ${state.editScoresOpen ? '▴' : '▾'}</span>
                  </button>
                  ${state.editScoresOpen ? `
                    <div class="rv-edit-scores-body">
                      <div class="rv-edit-scores-grid">
                        ${seatRange.map((sIdx) => {
                          const sObj = (rev.seats || [])[sIdx] || { display_name: `P${sIdx + 1}` };
                          const relWind = (sIdx - (rnd.oya || 0) + pnum) % pnum;
                          const wTxt = lang === 'en' ? COMPASS_WIND[relWind] : COMPASS_WIND_JA[relWind];
                          const inpId = `rv-edit-score-inp-${sIdx}`;
                          return `
                            <div class="rv-edit-score-field">
                              <div class="rv-edit-score-hd">
                                <label for="${inpId}"><strong>${esc(wTxt)}</strong> ${esc(sObj.display_name)}</label>
                                <button type="button" class="rv-edit-seat-auto" data-edit-autofill-seat="${sIdx}" title="${esc(autoOneTip)}">${esc(autoOneLbl)}</button>
                              </div>
                              <input type="number" step="100" min="-50000" max="150000" class="rv-edit-num" id="${inpId}" data-edit-score-seat="${sIdx}" value="${Number.isFinite(Number(effScores[sIdx])) ? Number(effScores[sIdx]) : 0}" />
                            </div>
                          `;
                        }).join('')}
                      </div>
                      <div class="rv-edit-score-hint">${esc(scoreAutoHint)}</div>
                      <div class="rv-edit-meta-row">
                        <label class="rv-edit-score-field is-sm">
                          <span>${esc(vtx.honba)}</span>
                          <input type="number" step="1" min="0" max="20" class="rv-edit-num" id="rv-edit-honba" value="${effHonba}" />
                        </label>
                        <label class="rv-edit-score-field is-sm">
                          <span>${esc(vtx.kyotaku)}</span>
                          <input type="number" step="1" min="0" max="20" class="rv-edit-num" id="rv-edit-kyotaku" value="${effKyotaku}" />
                        </label>
                        <div class="rv-edit-sum-box">
                          <span class="muted" style="font-size:10.5px;">${esc(lang === 'ja' ? '合計' : (lang === 'en' ? 'Total' : (lang === 'zh-tw' ? '總計' : '합계')))}</span>
                          <strong id="rv-edit-score-sum" class="${scoresSum === scoreTargetTotal ? 'pos' : 'warn'}">${scoresSum.toLocaleString()}</strong>
                        </div>
                        <div class="rv-edit-score-btns">
                          <button type="button" class="btn btn-sm rv-edit-autofill-btn${scoresSum !== scoreTargetTotal ? ' is-active' : ''}" id="rv-edit-autofill-scores" title="${esc(autoFillTip)}"${state.editLoading ? ' disabled' : ''}>${esc(autoFillLbl)}</button>
                          <button type="button" class="btn btn-solid btn-sm" id="rv-edit-apply-scores"${state.editLoading ? ' disabled' : ''}>${esc(applyLbl)}</button>
                        </div>
                      </div>
                    </div>
                  ` : ''}
                </div>

                ${statusBannerHtml}

                ${editTenpaiHtml}

                ${(() => {
                  const multiModels = [];
                  const curMvLow = String(rev.model_version || state.modelVersion || '').trim().toLowerCase();
                  const availAll = Array.isArray(rev.available_models) ? rev.available_models : [];
                  const seenM = new Set();
                  const pushM = (mv, isCur) => {
                    const low = String(mv || '').trim().toLowerCase();
                    if (!low || seenM.has(low)) return;
                    seenM.add(low);
                    const resObj = state.editResultsByModel ? state.editResultsByModel[low] : null;
                    const validRes = resObj && resObj.ok && resObj.round_idx === state.roundIdx && resObj.step_idx === state.eventIdx && resObj.seat === state.seat ? resObj : null;
                    const isLd = Boolean(state.editLoadingModels && state.editLoadingModels[low]);
                    multiModels.push({ mv: String(mv), low, isCur, label: shortModelLabel(mv) || mv, res: validRes, loading: isLd });
                  };
                  pushM(rev.model_version || state.modelVersion, true);
                  compareCompanions.forEach((c) => pushM(c.mv, false));
                  availAll.forEach((mv) => pushM(mv, false));
                  if (multiModels.length <= 1) return '';
                  return `
                    <div class="rv-edit-models-bar" title="${esc(t4('다른 AI 모델을 눌러도 편집한 국면이 그대로 유지됩니다', '別のAIモデルに切り替えても編集した局面はそのまま維持されます', 'Your edited board is preserved when switching AI models', '切換其他 AI 模型時也會保留目前編輯的局面'))}">
                      ${multiModels.map((mm) => {
                        const stMark = mm.loading ? '⏳' : (mm.res ? '✓' : '');
                        const bestTag = mm.res && mm.res.best ? fmtActionDisplay(mm.res.best) : '';
                        return `<button type="button" class="rv-edit-model-chip${mm.isCur ? ' is-active' : ''}${mm.res ? ' is-done' : ''}" data-rv-switch-model="${esc(mm.mv)}"><span>${esc(mm.label)}</span>${bestTag ? `<strong>${esc(bestTag)}</strong>` : ''}${stMark ? `<span class="rv-edit-m-st">${stMark}</span>` : ''}</button>`;
                      }).join('')}
                    </div>
                  `;
                })()}

                <div class="rv-edit-cmp">
                  <div class="rv-edit-cmp-head">
                    <span>${esc(lang === 'ja' ? `AI判断 · ${editEngineName}` : (lang === 'en' ? `AI Evaluation · ${editEngineName}` : (lang === 'zh-tw' ? `AI 判斷 · ${editEngineName}` : `AI 판단 · ${editEngineName}`)))}</span>
                    ${hasEditResult && er.elapsed_ms != null ? `<span class="muted" style="font-size:10.5px;font-variant-numeric:tabular-nums;">${Number(er.elapsed_ms).toFixed(0)}ms</span>` : ''}
                  </div>
                  <div class="rv-edit-cmp-hdr">
                    <span>${esc(vtx.thAction)}</span>
                    <span class="is-num">${esc(colOrigLbl)}</span>
                    <span class="is-num is-edit-col">${esc(colEditLbl)}</span>
                  </div>
                  <div class="rv-edit-cmp-rows">
                    ${cmpRows.map((row) => {
                      const oW = row.oProb != null && row.oProb > 0 ? Math.min(100, row.oProb * 100).toFixed(1) : '0';
                      const eW = row.eProb != null && row.eProb > 0 ? Math.min(100, row.eProb * 100).toFixed(1) : '0';
                      const isNewBest = hasEditResult && row.eRank === 1;
                      const compBadgesHtml = hasEditResult
                        ? compareCompanions
                            .filter((c) => c.editRes && Array.isArray(c.editRes.candidates))
                            .map((c) => {
                              const kRow = normActionKey(row.action);
                              const mIdx = c.editRes.candidates.findIndex((cc) => normActionKey(cc.action) === kRow);
                              const mObj = mIdx >= 0 ? c.editRes.candidates[mIdx] : null;
                              const pVal = mObj && mObj.prob != null ? Number(mObj.prob) : 0;
                              if (pVal < 0.01 && mIdx !== 0) return '';
                              return `<span class="rv-edit-cmp-alt${mIdx === 0 ? ' is-top' : ''}" title="${esc(`${c.fullLabel}: ${fmtProbPct(pVal)}`)}"><i class="rv-leg-swatch ${c.toneCls}"></i><span>${esc(c.shortLabel)}</span><strong>${fmtProbPct(pVal)}</strong></span>`;
                            })
                            .filter(Boolean)
                            .join('')
                        : '';
                      return `
                        <div class="rv-edit-cmp-row${isNewBest ? ' is-best' : ''}">
                          <div class="rv-cand-act">
                            ${renderActionToken(row.action, { size: 'xs', lang, triggerPai: meldTrigPai, sidePos: meldSideFor(row.action) })}
                            ${row.dealIn != null && row.dealIn >= 0.01 ? renderDealInText(row.dealIn, { dangerPts: row.dangerPts, withDpLabel: true, modelLbl: editEngineName }) : ''}
                            ${row.ptLoss != null && row.ptLoss >= 0.001 ? `<span class="rv-pt-loss-pill" title="${esc(ptLossTitleWithExact(row.ptLoss, isMiaiCur))}">${esc(fmtModelPtLoss(row.ptLoss, isMiaiCur))}</span>` : ''}
                            ${compBadgesHtml ? `<span class="rv-edit-cmp-alts">${compBadgesHtml}</span>` : ''}
                          </div>
                          <div class="rv-edit-bar-cell">
                            <div class="rv-prob-track"><div class="rv-prob-fill is-orig${Number(oW) > 0 ? ' has-val' : ''}" style="width:${oW}%"></div></div>
                            <span class="rv-edit-pct${row.oRank === 1 ? ' is-top' : ''}">${row.oProb != null ? fmtProbPct(row.oProb) : '-'}</span>
                          </div>
                          <div class="rv-edit-bar-cell">
                            <div class="rv-prob-track"><div class="rv-prob-fill ${editToneCls}${Number(eW) > 0 ? ' has-val' : ''}" style="width:${eW}%"></div></div>
                            <strong class="rv-edit-pct${isNewBest ? ` is-top ${editToneCls}` : ''}">${hasEditResult ? (row.eProb != null ? fmtProbPct(row.eProb) : '-') : '·'}</strong>
                          </div>
                        </div>
                      `;
                    }).join('')}
                  </div>
                  ${eRiichiHtml}
                  ${canExpandAll ? `
                    <button type="button" class="rv-edit-more-btn" id="rv-edit-show-all">
                      ${esc(state.editShowAllCands
                        ? (lang === 'ja' ? '上位のみ表示' : (lang === 'en' ? 'Show top moves' : (lang === 'zh-tw' ? '僅顯示前段候選' : '상위 후보만 보기')))
                        : (lang === 'ja' ? `候補をすべて表示 (${totalUnionCount})` : (lang === 'en' ? `Show all candidates (${totalUnionCount})` : (lang === 'zh-tw' ? `顯示全部候選打法 (${totalUnionCount})` : `후보 모두 보기 (${totalUnionCount})`))))}
                    </button>
                  ` : ''}
                </div>
              </div>
            `;
          })();

          const quizMeta = (isEmbedQuiz && opts && opts.quizMeta) || null;
          const qzCopy = lang === 'ja'
            ? {
                callPrompt: '鳴き・行動を選択してください',
                riichiCat: '立直判断',
                riichiToggle: '立直',
                riichiArmedHint: '立直宣言牌を手牌からクリックしてください',
                riichiHint: '立直する場合は手牌上の「立直」を押してから切る牌をクリック。ダマ・テンパイ崩しはそのまま手牌をクリックしてください。',
                orDiscard: 'または手牌から切る牌をクリック',
                eastGame: '東風戦',
                southGame: '半荘戦',
                skipBtn: 'スキップ',
                retryBtn: 'もう一度解く',
                prevBtn: '← 前へ',
                nextBtn: (opts && opts.isLast) ? '結果を見る →' : '次の問題 →',
                openFull: '牌譜全体を見る',
                exact: '正解！AI最善手と一致',
                good: '好手（許容範囲）',
                wrong: '不正解',
                revealed: '答えを確認',
                yourPick: 'あなたの選択',
                aiBest: 'AI最善手',
                actualPlay: '実戦',
                lossLbl: '損失',
                memoTitle: 'ブックマークメモ',
                likeBtn: 'いいね',
                likeCancelTip: 'いいね解除',
              }
            : (lang === 'en'
              ? {
                  callPrompt: 'Choose an action below',
                  riichiCat: 'Riichi Decision',
                  riichiToggle: 'Riichi',
                  riichiArmedHint: 'Click a hand tile to declare Riichi',
                  riichiHint: 'Click "Riichi" above your hand then pick a tile to declare Riichi, or click any tile directly to stay dama / fold.',
                  orDiscard: 'Or click a tile in your hand to discard',
                  eastGame: 'East-Only',
                  southGame: 'Hanchan (South)',
                  skipBtn: 'Skip',
                  retryBtn: 'Retry',
                  prevBtn: '← Prev',
                  nextBtn: (opts && opts.isLast) ? 'View Results →' : 'Next Problem →',
                  openFull: 'Open Full Review',
                  exact: 'Exact Match! AI Best Move',
                  good: 'Solid Choice (Low Loss)',
                  wrong: 'Miss',
                  revealed: 'Answer Revealed',
                  yourPick: 'Your pick',
                  aiBest: 'AI Best',
                  actualPlay: 'Actual',
                  lossLbl: 'Loss',
                  memoTitle: 'Bookmark Note',
                  likeBtn: 'Like',
                  likeCancelTip: 'Unlike',
                }
              : (lang === 'zh-tw'
                ? {
                    callPrompt: '請選擇要執行的動作',
                    riichiCat: '立直判斷',
                    riichiToggle: '立直',
                    riichiArmedHint: '請點擊手牌選擇立直宣言牌',
                    riichiHint: '若要立直請先點擊手牌上方的「立直」再選牌；默聽或拆聽防守請直接點擊手牌。',
                    orDiscard: '或點擊下方手牌切牌',
                    eastGame: '東風戰',
                    southGame: '半莊戰',
                    skipBtn: '略過',
                    retryBtn: '重新作答',
                    prevBtn: '← 上一題',
                    nextBtn: (opts && opts.isLast) ? '查看結果 →' : '下一題 →',
                    openFull: '開啟完整檢討',
                    exact: '答對！與 AI 最佳打法一致',
                    good: '不錯的選擇（低損失）',
                    wrong: '答錯',
                    revealed: '已查看答案',
                    yourPick: '你的選擇',
                    aiBest: 'AI 最佳',
                    actualPlay: '實戰',
                    lossLbl: '損失',
                    memoTitle: '書籤備註',
                    likeBtn: '讚',
                    likeCancelTip: '取消按讚',
                  }
                : {
                    callPrompt: '아래에서 행동을 선택하세요',
                    riichiCat: '리치 판단',
                    riichiToggle: '리치',
                    riichiArmedHint: '리치 선언할 패를 손패에서 클릭하세요',
                    riichiHint: '리치하려면 손패 위 「리치」 버튼을 누른 뒤 버릴 패를 클릭하세요. 다마·텐 깨기(수비)는 바로 손패를 클릭하면 됩니다.',
                    orDiscard: '또는 하단 손패에서 버릴 패를 클릭',
                    eastGame: '동풍전',
                    southGame: '반장전',
                    skipBtn: '건너뛰기',
                    retryBtn: '다시 풀기',
                    prevBtn: '← 이전',
                    nextBtn: (opts && opts.isLast) ? '결과 보기 →' : '다음 문제 →',
                    openFull: '전체 복기 열기',
                    exact: '정답! AI 최선타 일치',
                    good: '준수한 선택 (허용 범위)',
                    wrong: '오답',
                    revealed: '정답 확인',
                    yourPick: '내 선택',
                    aiBest: 'AI',
                    actualPlay: '실제 타패',
                    lossLbl: '손실',
                    memoTitle: '북마크 메모',
                    likeBtn: '좋아요',
                    likeCancelTip: '좋아요 취소',
                  }));

          const quizActionSetup = (() => {
            if (!curDec || !hideAnswer) {
              return { isActionOnly: false, hasTileRiichi: false, hasPureRiichi: false, isRiichiDecision: false, isReactionDecision: false, effTrigPai: '', actionChoices: [] };
            }
            const cat = String(curDec.category || 'discard');
            const pool = [];
            const seen = new Set();
            const addAct = (raw) => {
              const norm = normQuizAct(raw);
              if (!norm || seen.has(norm)) return;
              seen.add(norm);
              pool.push({ raw: String(raw), norm });
            };
            (Array.isArray(curDec.candidates) ? curDec.candidates : []).forEach((c) => addAct(c.action));
            addAct(curDec.best);
            addAct(curDec.actual);

            const isPlainTile = (n) => /^(?:[0-9][mps]|[ESWNPFC])$/.test(n);
            const isTileRiichi = (n) => /^riichi:(?:[0-9][mps]|[ESWNPFC])$/.test(n);
            const hasTileRiichiInPool = pool.some((x) => isTileRiichi(x.norm));
            const hasPureRiichi = pool.some((x) => x.norm === 'riichi');
            const is3pMode = rev.mode === '3p' || pnum === 3;

            const selfHand = (board && Array.isArray(board.hands[state.seat])) ? board.hands[state.seat] : [];
            const selfMelds = (board && Array.isArray(board.melds[state.seat])) ? board.melds[state.seat] : [];
            const selfDrawn = (board && board.drawn) ? board.drawn[state.seat] : null;
            const hasDrawnTile = Boolean(selfDrawn);

            const hasReactionInPool = pool.some(
              (x) => x.norm === 'skip' || x.norm === 'ron' || x.norm.startsWith('chi:') || x.norm.startsWith('pon:') || x.norm.startsWith('daiminkan:')
            );
            const isReactionDecision = Boolean(
              curDec.trigger_event_idx != null ||
              hasReactionInPool ||
              (cat === 'call' && !hasDrawnTile && selfHand.length % 3 === 1)
            );
            const isOwnTurn = !isReactionDecision && Boolean(
              hasDrawnTile ||
              selfHand.length % 3 === 2 ||
              cat === 'discard' ||
              cat === 'riichi' ||
              cat === 'kita' ||
              cat === 'agari'
            );
            // Only reaction turns (responding to an opponent's discard/kan) disable hand-tile clicking;
            // own turns (including tsumo-available / kita-available spots) always allow clicking hand tiles.
            const isActionOnly = isReactionDecision || !isOwnTurn;

            const isMenzen = selfMelds.every((m) => m && m.type === 'ankan');
            const inRiichi = Boolean(board && board.riichi && board.riichi.has(state.seat));
            const hasEnoughScore = Number((board && board.scores && board.scores[state.seat]) ?? 0) >= 1000;
            const remainingWall = Number((board && board.remaining) ?? 0);
            const hasEnoughWall = remainingWall >= pnum;
            const totalKansInRound = board && Array.isArray(board.melds)
              ? board.melds.reduce((acc, ms) => acc + (Array.isArray(ms) ? ms.filter((m) => m && (m.type === 'ankan' || m.type === 'kakan' || m.type === 'daiminkan')).length : 0), 0)
              : 0;

            const roundEvents = (rnd && Array.isArray(rnd.events)) ? rnd.events : [];
            const prevEvObj = (state.eventIdx > 0 && state.eventIdx <= roundEvents.length) ? roundEvents[state.eventIdx - 1] : null;
            const effTrigPai = trigPai || (
              prevEvObj && (prevEvObj.type === 'dahai' || prevEvObj.type === 'kakan' || prevEvObj.type === 'nukidora' || prevEvObj.type === 'kita')
                ? String(prevEvObj.pai || (prevEvObj.type === 'nukidora' || prevEvObj.type === 'kita' ? 'N' : ''))
                : ''
            );

            // Always use the consistent Riichi ON/OFF toggle (NEVER a separate `riichi` or `riichi:<tile>` button!)
            // whenever Riichi is in the decision pool or legally available on a menzen tenpai own turn.
            let hasTileRiichi = false;
            if (!isActionOnly) {
              if (hasTileRiichiInPool || hasPureRiichi) {
                hasTileRiichi = true;
              } else if (board && hasDrawnTile && isMenzen && !inRiichi && hasEnoughScore && hasEnoughWall) {
                const isTenpaiShanten = curDec.shanten != null && Number(curDec.shanten) <= 0;
                const hasRiichiTilesField = Array.isArray(curDec.riichi_tiles) && curDec.riichi_tiles.length > 0;
                if (isTenpaiShanten || hasRiichiTilesField) {
                  hasTileRiichi = true;
                }
              }
            }

            const actOrder = (n) => {
              if (n === 'skip') return 90;
              if (n.startsWith('chi:')) return 10;
              if (n.startsWith('pon:') || n === 'pon') return 20;
              if (n.startsWith('kan:') || n === 'kan' || n.startsWith('ankan:') || n.startsWith('kakan:') || n.startsWith('daiminkan:')) return 30;
              if (n === 'nukidora') return 40;
              if (n === 'ron') return 50;
              if (n === 'tsumo') return 55;
              if (n === 'kyushu') return 60;
              return 70;
            };

            let actionChoices = [];
            const seenChoice = new Set();
            const pushChoice = (raw) => {
              const norm = normQuizAct(raw);
              if (!norm || seenChoice.has(norm)) return;
              seenChoice.add(norm);
              actionChoices.push({ raw: String(raw), norm });
            };

            if (isActionOnly) {
              // Reaction turn (chi/pon/daiminkan/ron/skip): rely on AI candidates + actual/best pool
              // (covers minogashi ron vs skip cleanly without false-positive yaku/furiten inference)
              pool
                .filter((x) => !isPlainTile(x.norm) && !isTileRiichi(x.norm) && x.norm !== 'riichi')
                .forEach((x) => pushChoice(x.raw));
              pushChoice('skip');
            } else {
              // Own turn: NEVER expose plain discards, `riichi:<tile>`, `riichi`, or `skip` as action buttons.
              // Keep pool special actions (tsumo, kita, ankan, kakan, kyushu) and ensure unambiguous simple rules
              // (3P kita, menzen tsumo, non-riichi ankan/kakan) always appear without spoiling AI's choice.
              pool
                .filter((x) => !isPlainTile(x.norm) && !isTileRiichi(x.norm) && x.norm !== 'riichi' && x.norm !== 'skip')
                .forEach((x) => pushChoice(x.raw));

              if (board && hasDrawnTile) {
                // 1) 3P Kita (북빼기): always show whenever North is held on own turn (drawn N if in riichi)
                if (is3pMode && remainingWall > 0) {
                  const canKita = inRiichi ? (baseTile(selfDrawn) === 'N') : selfHand.some((t) => baseTile(t) === 'N');
                  if (canKita) {
                    pushChoice('nukidora:N');
                  }
                }

                // 2) Menzen Tsumo (멘젠 쯔모 화료): closed shanten == -1 guarantees Menzen Tsumo (1 han)
                if (!seenChoice.has('tsumo') && isMenzen && curDec.shanten != null && Number(curDec.shanten) === -1) {
                  pushChoice('tsumo');
                }

                // 3) Non-riichi Ankan / Kakan (안깡 / 가깡): unambiguous 4-of-a-kind or open pon + 4th tile
                if (!inRiichi && remainingWall > 0 && totalKansInRound < 4) {
                  const hasGenericKan = seenChoice.has('kan');
                  const baseCounts = {};
                  for (const t of selfHand) {
                    const bt = baseTile(t);
                    if (bt) baseCounts[bt] = (baseCounts[bt] || 0) + 1;
                  }
                  for (const [bt, cnt] of Object.entries(baseCounts)) {
                    if (cnt !== 4) continue;
                    const alreadyHas = hasGenericKan || actionChoices.some(
                      (x) => (x.norm.startsWith('ankan:') || x.norm.startsWith('kan:')) && baseTile(actionTileCode(x.raw)) === bt
                    );
                    if (!alreadyHas) {
                      pushChoice(`ankan:${bt}`);
                    }
                  }
                  for (const m of selfMelds) {
                    if (!m || m.type !== 'pon') continue;
                    const mBase = baseTile(m.called || (m.consumed && m.consumed[0]) || '');
                    if (!mBase) continue;
                    const matchInHand = selfHand.find((t) => baseTile(t) === mBase);
                    if (!matchInHand) continue;
                    const alreadyHas = hasGenericKan || actionChoices.some(
                      (x) => (x.norm.startsWith('kakan:') || x.norm.startsWith('kan:')) && baseTile(actionTileCode(x.raw)) === mBase
                    );
                    if (!alreadyHas) {
                      pushChoice(`kakan:${matchInHand}`);
                    }
                  }
                }
              }
            }

            // Sort deterministically by action kind (never by AI probability so order doesn't spoil answer!)
            actionChoices.sort((a, b) => (actOrder(a.norm) - actOrder(b.norm)) || a.norm.localeCompare(b.norm));
            const isRiichiDecision = Boolean(
              !isActionOnly && (cat === 'riichi' || hasTileRiichi || hasPureRiichi)
            );
            return { isActionOnly, hasTileRiichi, hasPureRiichi, isRiichiDecision, isReactionDecision, effTrigPai, actionChoices };
          })();

          const evaluateQuizPick = (dec, pickedRaw, pickIsDrawn) => {
            const pNorm = normQuizAct(pickedRaw);
            const bNorm = normQuizAct(dec.best);
            const aNorm = normQuizAct(dec.actual);
            const cands = Array.isArray(dec.candidates) ? dec.candidates : [];
            const actualLossVal = unifiedLossScore(dec.norm_loss, dec.ev_loss, primaryLossOpts);

            if (!pNorm) {
              return {
                verdict: 'skip',
                isExactBest: false,
                isGood: false,
                pickedAction: '',
                pickedTile: '',
                bestAction: dec.best,
                actualAction: dec.actual,
                pickRank: 0,
                pickProb: null,
                pickLoss: null,
                actualLoss: actualLossVal,
                category: dec.category || 'discard',
                severity: dec.severity || 'bad',
                roundTitle: rTitle,
                turn: dec.turn,
                playerName: seatInfo.display_name,
                paipuId: rev.paipu_id,
                seat: state.seat,
                roundIdx: state.roundIdx,
                stepIdx: dec.step_idx,
                modelVersion: rev.model_version || '',
                gaveUp: true,
              };
            }

            // Find matching candidate (including `riichi:<tile>` mapped to pure `riichi` + `riichi_tiles` on prob models)
            let matchIdx = cands.findIndex((c) => {
              const cn = normQuizAct(c.action);
              if (cn !== pNorm) return false;
              if (!isProbModel && hasDrawnDupInHand && pickIsDrawn !== null && c.tsumogiri != null && pNorm === normQuizAct(drawnTile)) {
                return Boolean(c.tsumogiri) === Boolean(pickIsDrawn);
              }
              return true;
            });
            let matchedCand = matchIdx >= 0 ? cands[matchIdx] : cands.find((c) => normQuizAct(c.action) === pNorm) || null;
            let pickRank = matchIdx >= 0 ? matchIdx + 1 : (matchedCand ? cands.indexOf(matchedCand) + 1 : 0);
            let pickProb = matchedCand && matchedCand.prob != null ? Number(matchedCand.prob) : null;
            let riichiTileExactOk = true;
            let riichiTileExtraLoss = 0;

            if (!matchedCand && (pNorm.startsWith('ankan:') || pNorm.startsWith('kakan:') || pNorm.startsWith('daiminkan:') || pNorm.startsWith('pon:') || pNorm.startsWith('chi:'))) {
              const pPrefix = pNorm.split(':', 1)[0];
              const pBaseTiles = actionTileList(pickedRaw).map((tk) => baseTile(tk)).sort().join('');
              const altIdx = cands.findIndex((c) => {
                const cn = normQuizAct(c.action);
                if (pPrefix === 'ankan' || pPrefix === 'kakan') {
                  if (cn === 'kan') return true;
                  if (cn.startsWith(`${pPrefix}:`) || cn.startsWith('kan:')) {
                    return baseTile(actionTileCode(c.action)) === baseTile(actionTileCode(pickedRaw));
                  }
                  return false;
                }
                if (cn === pPrefix) return true;
                if (cn.startsWith(`${pPrefix}:`)) {
                  const cBaseTiles = actionTileList(c.action).map((tk) => baseTile(tk)).sort().join('');
                  if (pPrefix === 'pon' || pPrefix === 'daiminkan') {
                    return baseTile(actionTileCode(c.action)) === baseTile(actionTileCode(pickedRaw)) || cBaseTiles.includes(baseTile(actionTileCode(pickedRaw)));
                  }
                  return isProbModel && cBaseTiles === pBaseTiles;
                }
                return false;
              });
              if (altIdx >= 0) {
                matchedCand = cands[altIdx];
                pickRank = altIdx + 1;
                pickProb = matchedCand.prob != null ? Number(matchedCand.prob) : null;
              }
            }

            if (!matchedCand && pNorm.startsWith('riichi:')) {
              const pureRIdx = cands.findIndex((c) => normQuizAct(c.action) === 'riichi');
              const pureRCand = pureRIdx >= 0 ? cands[pureRIdx] : null;
              const rtList = Array.isArray(dec.riichi_tiles) ? dec.riichi_tiles : [];
              const pickTileN = normQuizAct(actionTileCode(pickedRaw));
              if (pureRCand) {
                if (rtList.length > 0 && pickTileN) {
                  const rtIdx = rtList.findIndex((rt) => normQuizAct(actionTileCode(rt.action)) === pickTileN);
                  if (rtIdx >= 0) {
                    const rtHit = rtList[rtIdx];
                    const rtSum = rtList.reduce((acc, rt) => acc + Math.max(0, Number(rt.prob || 0)), 0);
                    const condProb = rtSum > 0 ? Math.max(0, Number(rtHit.prob || 0)) / rtSum : (rtIdx === 0 ? 1 : 0);
                    matchedCand = pureRCand;
                    pickRank = pureRIdx + 1;
                    pickProb = Math.max(0, Math.min(1, Number(pureRCand.prob || 0) * condProb));
                    riichiTileExactOk = rtIdx === 0;
                    if (rtHit.loss != null && Number.isFinite(Number(rtHit.loss))) {
                      riichiTileExtraLoss = Math.abs(Number(rtHit.loss));
                    }
                  } else {
                    pickProb = 0;
                    riichiTileExactOk = false;
                  }
                } else {
                  matchedCand = pureRCand;
                  pickRank = pureRIdx + 1;
                  pickProb = pureRCand.prob != null ? Number(pureRCand.prob) : null;
                }
              } else {
                pickProb = 0;
                riichiTileExactOk = false;
              }
            }

            const quizNeedsTsute = Boolean(
              !isProbModel &&
              hasDrawnDupInHand &&
              bestTsumoResolved !== null &&
              pNorm === normQuizAct(drawnTile) &&
              pickIsDrawn !== null
            );
            const exactActionMatch =
              pNorm === bNorm ||
              (bNorm === 'riichi' && pNorm.startsWith('riichi:') && riichiTileExactOk) ||
              (matchedCand && pickRank === 1 && (pNorm.startsWith('ankan:') || pNorm.startsWith('kakan:') || pNorm.startsWith('daiminkan:') || pNorm.startsWith('pon:') || pNorm.startsWith('chi:')));
            const isExactBest = Boolean(exactActionMatch && (!quizNeedsTsute || Boolean(pickIsDrawn) === Boolean(bestTsumoResolved)));

            let pickLoss = null;
            if (isExactBest) {
              pickLoss = 0;
            } else if (matchedCand) {
              const candEvLoss = matchedCand.loss != null
                ? Math.abs(Number(matchedCand.loss))
                : (matchedCand.ev_loss != null
                  ? Math.abs(Number(matchedCand.ev_loss))
                  : (matchedCand.q_diff != null ? Math.abs(Number(matchedCand.q_diff)) : null));
              const totalEvLoss = candEvLoss != null ? (candEvLoss + riichiTileExtraLoss) : (riichiTileExtraLoss > 0 ? riichiTileExtraLoss : null);
              if (matchedCand.norm_loss != null && riichiTileExtraLoss <= 0) {
                pickLoss = unifiedLossScore(matchedCand.norm_loss, candEvLoss, primaryLossOpts);
              } else if (totalEvLoss != null) {
                pickLoss = unifiedLossScore(null, totalEvLoss, primaryLossOpts);
              } else if (pickProb != null && bestProb > 0) {
                pickLoss = isProbModel ? Math.max(0, (bestProb - pickProb) * 4.0) : Math.max(0, (bestProb - pickProb) * 5.0);
              }
            } else if (pNorm === aNorm) {
              pickLoss = actualLossVal;
            }

            const isGood = Boolean(
              isExactBest ||
              (pickLoss != null && pickLoss < 1.2) ||
              (pickRank > 0 && pickRank <= 2 && pickProb != null && pickProb >= 0.25)
            );
            const verdict = isExactBest ? 'exact' : (isGood ? 'good' : 'wrong');

            return {
              verdict,
              isExactBest,
              isGood,
              pickedAction: pickedRaw,
              pickedTile: actionTileCode(pickedRaw) || '',
              pickedIsDrawn: pickIsDrawn,
              bestAction: dec.best,
              actualAction: dec.actual,
              pickRank,
              pickProb,
              pickLoss,
              actualLoss: actualLossVal,
              category: dec.category || 'discard',
              severity: dec.severity || 'bad',
              roundTitle: rTitle,
              turn: dec.turn,
              playerName: seatInfo.display_name,
              paipuId: rev.paipu_id,
              seat: state.seat,
              roundIdx: state.roundIdx,
              stepIdx: dec.step_idx,
              modelVersion: rev.model_version || '',
              gaveUp: false,
            };
          };

          const fullReviewHref = `${withLangPath(`/review/${encodeURIComponent(rev.paipu_id)}`)}?seat=${state.seat}&round=${state.roundIdx}&step=${curDec ? curDec.step_idx : state.eventIdx}${rev.model_version ? `&model=${encodeURIComponent(rev.model_version)}` : ''}`;
          const isSingleGame = Number(rev.round_type || 0) === 1;
          const isEastGame = !isSingleGame && Boolean(rev.is_east_only || Number(rev.round_type || 0) === 2);
          const rtToneCls = isSingleGame ? 'is-single' : (isEastGame ? 'is-east' : 'is-south');
          const rtLongLabel = isSingleGame
            ? (lang === 'ja' ? '一局戦' : (lang === 'en' ? '1-Round' : (lang === 'zh-tw' ? '一局戰' : '일국전')))
            : (isEastGame ? qzCopy.eastGame : qzCopy.southGame);
          const rtShortLabel = isSingleGame
            ? (lang === 'ja' ? '一局' : (lang === 'en' ? '1R' : (lang === 'zh-tw' ? '一局' : '일국')))
            : (isEastGame
              ? (lang === 'ja' ? '東風' : (lang === 'en' ? 'East' : (lang === 'zh-tw' ? '東風' : '동풍')))
              : (lang === 'ja' ? '半荘' : (lang === 'en' ? 'South' : (lang === 'zh-tw' ? '半莊' : '반장'))));
          const roundTypeBadgeHtml = `<span class="qz-rt-pill ${rtToneCls}">${esc(rtLongLabel)}</span>`;
          const headRoundTypePillHtml = `<span class="qz-rt-pill is-rv-head ${rtToneCls}" title="${esc(rtLongLabel)}">${esc(rtShortLabel)}</span>`;
          const quizModelBadgeHtml = `<span class="qz-model-pill ${primaryToneCls}" title="${esc(primaryFullLabel)}">${esc(primaryFullLabel)}</span>`;
          const quizCatDisplay = (() => {
            if (!curDec) return '';
            if (hideAnswer) {
              // Derive category label strictly from legal board state (never from curDec.category / best / actual)
              // so badges like "북빼기" or "화료" never leak AI's preference on ambiguous turns.
              if (quizActionSetup.isReactionDecision) {
                const hasCallAct = quizActionSetup.actionChoices.some((ch) => ch.norm.startsWith('chi:') || ch.norm.startsWith('pon:') || ch.norm === 'pon' || ch.norm.startsWith('daiminkan:'));
                const hasRonAct = quizActionSetup.actionChoices.some((ch) => ch.norm === 'ron');
                return (hasRonAct && !hasCallAct) ? categoryLabel('agari', lang) : categoryLabel('call', lang);
              }
              if (quizActionSetup.hasTileRiichi) return qzCopy.riichiCat;
              if (quizActionSetup.actionChoices.some((ch) => ch.norm === 'tsumo')) return categoryLabel('agari', lang);
              return categoryLabel('discard', lang);
            }
            return quizActionSetup.isRiichiDecision ? qzCopy.riichiCat : categoryLabel(curDec.category, lang);
          })();
          const qzTargetSvg = '<svg class="qz-ico is-sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5h4a2 2 0 1 1 4 0h4a2 2 0 0 1 2 2v4a2 2 0 1 1 0 4v4a2 2 0 0 1-2 2h-4a2 2 0 1 0-4 0H5a2 2 0 0 1-2-2v-4a2 2 0 1 0 0-4V7a2 2 0 0 1 2-2z"/></svg>';
          const qzBmSvg = '<svg class="qz-ico is-sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>';
          const qzHeartSvg = '<svg class="qz-ico is-sm qz-heart-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>';
          const qzFlameSvg = '<svg class="qz-ico is-sm qz-flame-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></svg>';
          const isCurQuizBookmarked = (() => {
            if (!curDec) return false;
            try {
              const raw = localStorage.getItem('holo_tracker_local_bookmarks_v1');
              const arr = raw ? JSON.parse(raw) : [];
              const sIdx = curDec ? curDec.step_idx : state.eventIdx;
              return Array.isArray(arr) && arr.some(
                (b) => b && b.scope !== 'game' && b.paipu_id === rev.paipu_id && Number(b.round_idx) === Number(state.roundIdx) && Number(b.step_idx) === Number(sIdx) && Number(b.seat_id) === Number(state.seat),
              );
            } catch (_) {
              return false;
            }
          })();
          const qzBmTip = isCurQuizBookmarked
            ? (lang === 'ja' ? 'ブックマーク解除' : (lang === 'en' ? 'Remove bookmark' : (lang === 'zh-tw' ? '取消書籤' : '북마크 해제')))
            : (lang === 'ja' ? 'ブックマークに保存' : (lang === 'en' ? 'Save bookmark' : (lang === 'zh-tw' ? '加入書籤' : '북마크 저장')));
          const quizLikeBtnHtml = (extraCls = '') => `
            <button type="button" class="qz-like-btn is-bm-btn${isCurQuizBookmarked ? ' is-bookmarked' : ''}${extraCls ? ` ${extraCls}` : ''}" data-quiz-bookmark="1" aria-pressed="${isCurQuizBookmarked ? 'true' : 'false'}" aria-label="${esc(qzBmTip)}" title="${esc(qzBmTip)}">
              ${qzBmSvg}
            </button>
          `;

          const qzSfxOn = quizFeedback.isSfxEnabled();
          const qzHapticOn = quizFeedback.isHapticEnabled();
          const qzSfxSvg = qzSfxOn
            ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>'
            : '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>';
          const qzHapSvg = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="7" y="4" width="10" height="16" rx="2"/><path d="M3 8v8"/><path d="M21 8v8"/></svg>';
          const qzHasHaptic = Boolean(typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function' && !(typeof window !== 'undefined' && window.PaipuAndroid));
          const qzFeedbackTogsHtml = `
            <span class="qz-fb-togs">
              <button type="button" class="qz-fb-tog${qzSfxOn ? ' is-on' : ''}" data-quiz-toggle-sfx="1" aria-pressed="${qzSfxOn ? 'true' : 'false'}" title="${esc(qzSfxOn ? t4('퀴즈 효과음 끄기', 'クイズ効果音をオフ', 'Mute quiz sound', '關閉測驗音效') : t4('퀴즈 효과음 켜기', 'クイズ効果音をオン', 'Enable quiz sound', '開啟測驗音效'))}">${qzSfxSvg}</button>
              ${qzHasHaptic ? `<button type="button" class="qz-fb-tog${qzHapticOn ? ' is-on' : ''}" data-quiz-toggle-haptic="1" aria-pressed="${qzHapticOn ? 'true' : 'false'}" title="${esc(qzHapticOn ? t4('퀴즈 진동 끄기', 'クイズ振動をオフ', 'Disable quiz vibration', '關閉測驗震動') : t4('퀴즈 진동 켜기', 'クイズ振動をオン', 'Enable quiz vibration', '開啟測驗震動'))}">${qzHapSvg}</button>` : ''}
            </span>
          `;

          const quizHandBarHtml = (() => {
            if (!state.quizMode || !curDec || isEditingBoard) return '';
            if (hideAnswer) {
              const hasControls = quizActionSetup.hasTileRiichi || quizActionSetup.actionChoices.length > 0;
              if (!hasControls) return '';
              return `
                <div class="qz-hand-bar${state.quizRiichiToggle ? ' is-riichi-on' : ''}">
                  <div class="qz-hand-bar-actions">
                    ${quizActionSetup.hasTileRiichi ? `
                      ${state.quizRiichiToggle ? `<span class="qz-hand-hint is-armed">${esc(qzCopy.riichiArmedHint)}</span>` : ''}
                      <button type="button" class="qz-hand-riichi-btn${state.quizRiichiToggle ? ' is-on' : ''}" data-quiz-riichi-toggle="1" aria-pressed="${state.quizRiichiToggle ? 'true' : 'false'}">
                        <span class="qz-riichi-dot"></span>
                        <span>${esc(qzCopy.riichiToggle)}</span>
                        <span class="qz-riichi-state">${state.quizRiichiToggle ? 'ON' : 'OFF'}</span>
                      </button>
                    ` : ''}
                    ${quizActionSetup.actionChoices.map((ch) => `
                      <button type="button" class="qz-act-btn is-hand${ch.norm === 'skip' ? ' is-skip' : (ch.norm === 'riichi' ? ' is-riichi' : '')}" data-quiz-action="${esc(ch.raw)}">
                        ${renderActionToken(ch.raw, { size: 'xs', lang, triggerPai: quizActionSetup.effTrigPai || trigPai })}
                      </button>
                    `).join('')}
                  </div>
                </div>
              `;
            }
            if (state.quizRevealed) {
              if (state.uiMode === 'minimal' && !isEditingBoard) return '';
              return `
                <div class="qz-hand-bar is-revealed">
                  <div class="qz-hand-bar-actions">
                    ${isEmbedQuiz && typeof opts.onPrev === 'function' ? `<button type="button" class="btn btn-sm" data-quiz-prev="1">${esc(qzCopy.prevBtn)}</button>` : ''}
                    ${quizLikeBtnHtml('is-hand')}
                    ${isEmbedQuiz ? `<button type="button" class="btn btn-sm" data-quiz-retry="1">${esc(qzCopy.retryBtn)}</button>` : ''}
                    ${isEmbedQuiz && typeof opts.onNext === 'function' ? `<button type="button" class="btn btn-solid btn-sm qz-next-btn" data-quiz-next="1">${esc(qzCopy.nextBtn)}</button>` : ''}
                  </div>
                </div>
              `;
            }
            return '';
          })();

          const candPanelHtml = !curDec
            ? (isRawPaipu
                ? `
                  <div class="rv-raw-panel">
                    <div class="rv-raw-panel-title">${esc(t4('패보 보기 모드', '牌譜ビューア', 'Raw Paipu Viewer', '牌譜檢視模式'))}</div>
                    <p class="muted" style="margin:6px 0 12px;font-size:13px;line-height:1.5;">
                      ${esc(t4('방향키나 하단 버튼으로 수순을 자유롭게 볼 수 있습니다. 원하는 시점에 바로 AI 복기를 진행할 수 있어요.', '矢印キーやボタンで自由に手順を確認できます。いつでもこの牌譜をAI検討できます。', 'Browse every turn freely with arrow keys or buttons. Launch AI review anytime to analyze mistakes and candidate moves.', '可使用方向鍵或按鈕自由瀏覽每一手，並隨時開始 AI 牌譜檢討。'))}
                    </p>
                    ${canStartAiFromRaw ? `<button type="button" class="btn btn-solid" id="rv-raw-start-ai-panel">${esc(startAiFromRawLbl)} ▶</button>` : ''}
                  </div>
                `
                : `<div class="muted" style="padding:12px 0;font-size:13.5px;">${esc(vtx.noDecsInRound)}</div>`)
            : (hideAnswer
                ? `
                  <div class="qz-prompt-card">
                    <div class="qz-prompt-head">
                      ${roundTypeBadgeHtml}
                      ${quizModelBadgeHtml}
                      <span class="ai-pill${quizActionSetup.isRiichiDecision ? ' is-riichi-pill' : ''}">${esc(quizCatDisplay)}</span>
                      <span class="rv-turn-tag">${esc(rTitle)} · ${esc(vtx.turnFmt(curDec.turn))}</span>
                      ${quizMeta && quizMeta.sourceLabel ? `<span class="qz-src-pill">${esc(quizMeta.sourceLabel)}</span>` : ''}
                      ${qzFeedbackTogsHtml}
                    </div>
                    <div class="qz-prompt-title">${qzTargetSvg}<span>${esc(vtx.quizTitle(quizCatDisplay, vtx.turnFmt(curDec.turn)))}</span></div>
                    <p class="sub qz-prompt-desc">${esc(quizActionSetup.isActionOnly ? qzCopy.callPrompt : (quizActionSetup.hasTileRiichi ? qzCopy.riichiHint : vtx.quizDesc))}</p>
                    ${quizActionSetup.hasTileRiichi ? `
                      <div class="qz-riichi-bar">
                        <button type="button" class="qz-riichi-toggle${state.quizRiichiToggle ? ' is-on' : ''}" data-quiz-riichi-toggle="1" aria-pressed="${state.quizRiichiToggle ? 'true' : 'false'}">
                          <span class="qz-riichi-dot"></span>
                          <span>${esc(qzCopy.riichiToggle)} ${state.quizRiichiToggle ? 'ON' : 'OFF'}</span>
                        </button>
                      </div>
                    ` : ''}
                    ${quizActionSetup.actionChoices.length ? `
                      <div class="qz-action-grid">
                        ${quizActionSetup.actionChoices.map((ch) => `
                          <button type="button" class="qz-act-btn${ch.norm === 'skip' ? ' is-skip' : (ch.norm === 'riichi' ? ' is-riichi' : '')}" data-quiz-action="${esc(ch.raw)}">
                            ${renderActionToken(ch.raw, { size: 'sm', lang, triggerPai: quizActionSetup.effTrigPai || trigPai })}
                          </button>
                        `).join('')}
                      </div>
                      ${!quizActionSetup.isActionOnly ? `<div class="qz-or-hint muted">${esc(qzCopy.orDiscard)}</div>` : ''}
                    ` : ''}
                    <div class="qz-prompt-foot">
                      <button type="button" class="btn btn-solid btn-sm" id="rv-quiz-reveal" data-quiz-reveal="1">${esc(vtx.quizRevealBtn)}<span class="qz-key-hint">${esc(vtx.quizRevealKeyHint || '')}</span></button>
                      ${isEmbedQuiz && typeof opts.onSkip === 'function' ? `<button type="button" class="btn btn-sm" id="rv-quiz-skip" data-quiz-skip="1">${esc(qzCopy.skipBtn)}</button>` : ''}
                      <button type="button" class="btn btn-sm rv-ext-btn" data-rv-nanikiru-share="quiz" title="${esc(t4('나니키루 이미지 보기 / 복사 / 저장', '何切る画像を表示 / コピー / 保存', 'View / Copy / Save What-to-Discard image', '檢視 / 複製 / 儲存何切圖片'))}"><svg class="rv-ext-svg" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg><span>${esc(t4('이미지', '画像', 'Image', '圖片'))}</span></button>
                      ${!isEmbedQuiz ? `<button type="button" class="btn btn-sm" data-quiz-exit="1">${esc(t4('퀴즈 끄기', 'クイズ終了', 'Exit Quiz', '關閉測驗'))}</button>` : ''}
                    </div>
                  </div>
                `
                : (isEditingBoard
                  ? boardEditorPanelHtml
                  : `
                  ${state.quizMode && state.quizRevealed && state.quizGradeResult ? (() => {
                    const gr = state.quizGradeResult;
                    const vCls = gr.verdict === 'exact' ? 'is-exact' : (gr.verdict === 'good' ? 'is-good' : (gr.verdict === 'wrong' ? 'is-wrong' : 'is-skip'));
                    const vIcon = gr.verdict === 'exact' ? '✓' : (gr.verdict === 'good' ? '○' : (gr.verdict === 'wrong' ? '✕' : '•'));
                    const vTitle = gr.verdict === 'exact' ? qzCopy.exact : (gr.verdict === 'good' ? qzCopy.good : (gr.verdict === 'wrong' ? qzCopy.wrong : qzCopy.revealed));
                    const pickHtml = gr.pickedAction ? renderActionToken(gr.pickedAction, { size: 'sm', lang, triggerPai: meldTrigPai, sidePos: meldSideFor(gr.pickedAction) }) : '';
                    const sameModelAsGr = !gr.modelVersion || String(gr.modelVersion).toLowerCase() === String(rev.model_version || '').toLowerCase();
                    const pickProbVal = (() => {
                      if (!gr.pickedAction) return null;
                      const gNorm = normQuizAct(gr.pickedAction);
                      const exactCand = cands.find((c) => {
                        if (normQuizAct(c.action) !== gNorm) return false;
                        if (!isProbModel && hasDrawnDupInHand && quizPickIsDrawn !== null && typeof c.tsumogiri === 'boolean' && actionTileCode(c.action) === drawnTile) {
                          return Boolean(c.tsumogiri) === Boolean(quizPickIsDrawn);
                        }
                        return true;
                      }) || null;
                      if (exactCand && exactCand.prob != null) return Number(exactCand.prob);
                      if (gNorm.startsWith('riichi:')) {
                        const pureR = cands.find((c) => normQuizAct(c.action) === 'riichi') || null;
                        if (pureR && pureR.prob != null) {
                          const rtList = Array.isArray(curDec.riichi_tiles) ? curDec.riichi_tiles : [];
                          const pTileN = normQuizAct(actionTileCode(gr.pickedAction));
                          if (rtList.length > 0 && pTileN) {
                            const rtHit = rtList.find((rt) => normQuizAct(actionTileCode(rt.action)) === pTileN);
                            if (!rtHit) return 0;
                            const rtSum = rtList.reduce((acc, rt) => acc + Math.max(0, Number(rt.prob || 0)), 0);
                            const cond = rtSum > 0 ? Math.max(0, Number(rtHit.prob || 0)) / rtSum : 1;
                            return Math.max(0, Math.min(1, Number(pureR.prob) * cond));
                          }
                          return Number(pureR.prob);
                        }
                      }
                      return (sameModelAsGr && gr.pickProb != null) ? Number(gr.pickProb) : 0;
                    })();
                    const lossBadge = gr.pickLoss != null ? `<span class="qz-v-loss">${esc(qzCopy.lossLbl)} ${Number(gr.pickLoss).toFixed(2)}</span>` : '';
                    const pickProbPill = pickProbVal != null ? `<span class="qz-v-pick-pct">${fmtProbPct(pickProbVal)}</span>` : '';
                    const memoHtml = (quizMeta && (quizMeta.memo || (Array.isArray(quizMeta.tags) && quizMeta.tags.length)))
                      ? `<div class="qz-bm-note"><div class="qz-bm-note-head">${qzBmSvg}<span>${esc(quizMeta.title || qzCopy.memoTitle)}</span>${Array.isArray(quizMeta.tags) && quizMeta.tags.length ? ` <span class="qz-bm-tags">${quizMeta.tags.map((t) => `#${esc(t)}`).join(' ')}</span>` : ''}</div>${quizMeta.memo ? `<div class="qz-bm-note-body">${esc(quizMeta.memo)}</div>` : ''}</div>`
                      : '';
                    return `
                      <div class="qz-verdict-banner ${vCls}">
                        <div class="qz-v-top">
                          <span class="qz-v-badge"><span class="qz-v-icon">${vIcon}</span>${esc(vTitle)}</span>
                          <span class="qz-v-metrics">
                            ${(gr.verdict === 'exact' || gr.verdict === 'good') && state.quizCombo >= 1 ? `<span class="qz-v-combo${state.quizCombo >= 3 ? ' is-hot' : ''}">${qzFlameSvg}${state.quizCombo} Combo!</span>` : ''}
                            ${lossBadge}
                          </span>
                        </div>
                        ${pickHtml ? `<div class="qz-v-pick"><span class="muted">${esc(qzCopy.yourPick)}:</span> <span class="qz-v-pick-act">${pickHtml}</span> ${pickProbPill}</div>` : ''}
                        ${memoHtml}
                        ${isEmbedQuiz ? `
                          <div class="qz-v-actions">
                            ${typeof opts.onNext === 'function' ? `<button type="button" class="btn btn-solid btn-sm qz-next-btn" data-quiz-next="1">${esc(qzCopy.nextBtn)}</button>` : ''}
                            ${quizLikeBtnHtml()}
                            ${canBoardEdit ? `<button type="button" class="btn btn-sm" data-rv-edit-trigger="1">${esc(editBtnLbl)}</button>` : ''}
                            <button type="button" class="btn btn-sm" data-quiz-retry="1">${esc(qzCopy.retryBtn)}</button>
                          </div>
                        ` : `
                          <div class="qz-v-actions">
                            ${quizLikeBtnHtml()}
                            ${canBoardEdit ? `<button type="button" class="btn btn-sm" data-rv-edit-trigger="1">${esc(editBtnLbl)}</button>` : ''}
                          </div>
                        `}
                      </div>
                    `;
                  })() : ''}
                  <div class="rv-dcard-head">
                    <div class="row-gap" style="gap:6px;">
                      ${effShowVerdict ? `<span class="rv-verdict ${isExactMatch ? 'is-ok' : 'is-diff'}">${esc(isExactMatch ? vtx.verdictOk : vtx.verdictDiff)}</span>` : ''}
                      ${effShowVerdict ? `<span class="sev-badge sev-${severityClass(curDec.severity)}">${severitySymbol(curDec.severity) ? `<span class="rv-sev-sym">${esc(severitySymbol(curDec.severity))}</span> ` : ''}${esc(severityLabel(curDec.severity, lang))}</span>` : ''}
                      ${(() => {
                        if (!effShowVerdict) return '';
                        const consHead = !hideAnswer ? getConsensusData() : null;
                        if (!consHead || consHead.modelCount < 2) return '';
                        const ck = `${state.seat}:${state.roundIdx}:${state.decIdx}`;
                        const isCurBad = curDec.severity === 'bad' || curDec.severity === 'major' || curDec.severity === 'critical';
                        if (consHead.commonSet.has(ck)) {
                          const lbl = lang === 'ja'
                            ? `共通悪手 ${consHead.modelCount}/${consHead.modelCount}`
                            : (lang === 'en'
                              ? `Consensus ${consHead.modelCount}/${consHead.modelCount}`
                              : (lang === 'zh-tw'
                                ? `共通惡手 ${consHead.modelCount}/${consHead.modelCount}`
                                : `공통 악수 ${consHead.modelCount}/${consHead.modelCount}`));
                          const tip = lang === 'ja'
                            ? `読み込み済み全${consHead.modelCount}モデル (${consHead.modelLabels.join('·')}) が悪手判定`
                            : (lang === 'en'
                              ? `All ${consHead.modelCount} loaded models (${consHead.modelLabels.join(' · ')}) flagged as blunder`
                              : (lang === 'zh-tw'
                                ? `全部 ${consHead.modelCount} 個模型 (${consHead.modelLabels.join('·')}) 皆判定為惡手`
                                : `로드된 ${consHead.modelCount}개 모델(${consHead.modelLabels.join('·')}) 모두 악수로 판정`));
                          return `<span class="rv-common-badge is-all" title="${esc(tip)}"><span class="rv-sev-sym">???</span> ${esc(lbl)}</span>`;
                        }
                        if (isCurBad) {
                          const bc = consHead.badCountByKey.get(ck) || 1;
                          const lbl = lang === 'ja'
                            ? `${bc}/${consHead.modelCount} 悪手`
                            : (lang === 'en'
                              ? `${bc}/${consHead.modelCount} bad`
                              : (lang === 'zh-tw'
                                ? `${bc}/${consHead.modelCount} 惡手`
                                : `${bc}/${consHead.modelCount} 악수`));
                          const tip = lang === 'ja'
                            ? `他のAIモデルのうち少なくとも1つはこの打牌を肯定（悪手ではない）と評価しています (${consHead.modelLabels.join('·')})`
                            : (lang === 'en'
                              ? `At least one loaded AI model approves this move (${consHead.modelLabels.join(' · ')})`
                              : (lang === 'zh-tw'
                                ? `至少有一個 AI 模型認同此手（未判定為惡手）(${consHead.modelLabels.join('·')})`
                                : `다른 AI 모델 중 최소 1개는 이 선택을 긍정(악수 아님)으로 평가했습니다 (${consHead.modelLabels.join('·')})`));
                          return `<span class="rv-common-badge is-split" title="${esc(tip)}">${esc(lbl)}</span>`;
                        }
                        const uHit = consHead.uniqueBestMap && consHead.uniqueBestMap.get(ck);
                        if (uHit && uHit.otherBadList && uHit.otherBadList.length) {
                          const pName = consHead.primaryLabel || primaryShortLabel;
                          const oNames = uHit.otherBadList.map((o) => o.label).join('·');
                          const lbl = lang === 'ja'
                            ? `★ ${pName}独自最善`
                            : (lang === 'en'
                              ? `★ ${pName} Unique`
                              : (lang === 'zh-tw'
                                ? `★ ${pName} 獨有最佳`
                                : `★ ${pName}만의 수`));
                          const tip = lang === 'ja'
                            ? `${pName}は最善手と評価しましたが、他AI(${oNames})は悪手と評価した局面です`
                            : (lang === 'en'
                              ? `${pName} rates this as best move, while ${oNames} flagged it as a blunder`
                              : (lang === 'zh-tw'
                                ? `${pName} 評為最佳手，但其他 AI (${oNames}) 判定為惡手`
                                : `${pName}은(는) 최선수로 평가했지만, 다른 AI(${oNames})는 악수로 평가한 수입니다`));
                          return `<span class="rv-common-badge is-unique" title="${esc(tip)}">${esc(lbl)}</span>`;
                        }
                        return '';
                      })()}
                      <span class="ai-pill">${esc(decCatBadge)}</span>
                      ${curDec.shanten != null ? `<span class="ai-pill">${esc(fmtShantenLabel(curDec.shanten, lang))}</span>` : ''}
                      ${curDec.is_tedashi != null && showActualTsute ? `<span class="ai-model-badge">${esc(curDec.is_tedashi ? vtx.tedashi : vtx.tsumogiri)}</span>` : ''}
                      <span class="rv-turn-tag">${esc(vtx.turnFmt(curDec.turn))}</span>
                    </div>
                    <div class="row-gap" style="gap:6px;">
                      ${decHeaderMetricHtml}
                      ${canBoardEdit ? `<button type="button" class="rv-whatif-btn" id="rv-edit-toggle-head" title="${esc(`${editEngineName} ${editBtnLbl}`)}">${esc(editBtnLbl)}</button>` : ''}
                    </div>
                  </div>
                  ${!isAtDecision ? `<div class="muted" style="font-size:12px;margin-bottom:8px;">${esc(vtx.viewingOppStep(vtx.turnFmt(curDec.turn)))}</div>` : ''}
                  ${state.quizMode && !state.quizGradeResult && state.quizPick ? (() => {
                    const quizNeedsTsute = Boolean(!isProbModel && hasDrawnDupInHand && bestTsumoResolved !== null && state.quizPick === drawnTile && state.quizPickIsDrawn !== null);
                    const quizMatched = state.quizPick === bestTile && (!quizNeedsTsute || state.quizPickIsDrawn === bestTsumoResolved);
                    const pickSuffix = quizNeedsTsute ? ` (${state.quizPickIsDrawn ? vtx.tsumogiri : vtx.tedashi})` : '';
                    const bestSuffix = !isProbModel && bestTsumoResolved !== null && (quizNeedsTsute || showBestTsute) ? ` (${bestTsumoResolved ? vtx.tsumogiri : vtx.tedashi})` : '';
                    return `<div class="notice-line" style="margin-bottom:10px;font-size:13px;">${esc(vtx.quizPickPrefix)} <strong>${esc(state.quizPick + pickSuffix)}</strong> ${quizMatched ? esc(vtx.quizPickMatch) : `${esc(vtx.quizPickBest)} <strong>${esc(curDec.best + bestSuffix)}</strong>`}</div>`;
                  })() : ''}
                  <div class="rv-dcard-vs">
                    <div class="rv-vs-col is-ai" style="--vs-fill:${Math.max(8, Math.round(bestProb * 100))}%">
                      <div class="rv-vs-top">
                        <span class="rv-vs-who">${esc(vtx.aiBestWho)}</span>
                        <span class="rv-vs-pct">${fmtProbPct(bestProb)}</span>
                      </div>
                      <div class="rv-vs-act">
                        ${bestVsTilesHtml}
                        ${bestVsIsMeld ? '' : `<span class="rv-vs-verb">${esc(actionVerbLabel(curDec.best, lang))}</span>`}
                        ${bestVsTsuteHtml}
                        ${curMiaiEvTxt ? `<span class="rv-vs-ev" title="${esc(`${curModelDisp} E[V]`)}">${esc(curMiaiEvTxt)}</span>` : ''}
                      </div>
                    </div>
                    <div class="rv-vs-mid ${isExactMatch ? 'is-eq' : 'is-neq'}" aria-label="${esc(isExactMatch ? t4('AI 추천과 일치', 'AI推奨と一致', 'Matches AI recommendation', '與 AI 推薦一致') : t4('AI 추천 우세', 'AI推奨が優位', 'AI prefers another move', 'AI 推薦較優'))}">${isExactMatch ? '=' : '&gt;'}</div>
                    <div class="rv-vs-col ${isExactMatch ? 'is-match' : 'is-act'}" style="--vs-fill:${Math.max(8, Math.round(actProb * 100))}%">
                      <div class="rv-vs-top">
                        <span class="rv-vs-who">${esc(seatInfo.display_name)}</span>
                        <span class="rv-vs-pct">${fmtProbPct(actProb)}</span>
                      </div>
                      <div class="rv-vs-act">
                        ${actVsTilesHtml}
                        ${actVsIsMeld ? '' : `<span class="rv-vs-verb">${esc(actionVerbLabel(curDec.actual, lang))}</span>`}
                        ${actVsTsuteHtml}
                        ${effShowEv && !isExactMatch && curMiaiPtNum != null ? `<span class="rv-vs-ptloss ${curMiaiPtNum >= 0.21 ? 'is-warn' : ''}" title="${esc(ptLossTitleWithExact(curMiaiPtNum, true))}">${esc(fmtMiaiPtLoss(curMiaiPtNum))}</span>` : ''}
                      </div>
                    </div>
                  </div>
                  ${effShowVerdict && !isExactMatch ? `<div class="rv-vs-meta"><span>${esc(vtx.probGap)} <strong>${probGapPct.toFixed(1)}%</strong></span>${actualRankNum > 0 ? `<span>·</span><span>${vtx.aiCandRank(actualRankNum)}</span>` : ''}</div>` : ''}
                  ${dealInMetaHtml}
                  ${tenpaiStripHtml}
                  ${riichiTilesHtml}
                  ${candidateBlockHtml}
                  <div class="rv-info-note">${esc(vtx.infoNote)}</div>
                `));

          // Consensus blunders & focused-AI unique best moves across loaded 4P models (display-only, never persisted to stats)
          const consensus = !isEmbedQuiz ? getConsensusData() : null;
          const hasConsensus = Boolean(consensus && consensus.modelCount >= 2);
          const seatConsensus = hasConsensus ? (consensus.bySeat[state.seat] || { decisions: 0, commonBad: 0, commonMajor: 0, rate: null, items: [], uniqueBestItems: [] }) : null;
          const commonOnlyActive = Boolean(hasConsensus && state.blunderNavMode === 'common');
          const uniqueOnlyActive = Boolean(hasConsensus && state.blunderNavMode === 'unique');
          const majorOnlyActive = state.blunderNavMode === 'major';
          const minorOnlyActive = state.blunderNavMode === 'minor';
          const mismatchOnlyActive = state.blunderNavMode === 'mismatch';
          const effNavMode = commonOnlyActive
            ? 'common'
            : (uniqueOnlyActive ? 'unique' : (majorOnlyActive ? 'major' : (minorOnlyActive ? 'minor' : (mismatchOnlyActive ? 'mismatch' : 'all'))));
          const focusAiName = hasConsensus ? (consensus.primaryLabel || primaryShortLabel) : primaryShortLabel;
          const cTx = lang === 'ja' ? {
            commonShort: '共通悪手',
            commonRateLbl: '共通悪手率',
            commonOnlyLbl: '共通悪手のみ',
            uniqueLbl: `${focusAiName}独自手`,
            uniqueShort: '独自手',
            uniqueTip: `${focusAiName}は最善手と評価し、他のAIが悪手と評価した「${focusAiName}ならではの一手」だけを集めて表示します`,
            modelsUnit: (n) => `${n}モデル`,
            commonBadge: '共通',
            commonNote: (m) => `読み込み済み ${m.length}モデル (${m.join('·')}) 全てが悪手判定した打牌のみ表示（統計には未反映・表示専用）`,
            prevCommon: '◀ 共通悪手',
            nextCommon: '共通悪手 ▶',
            prevUnique: `◀ ${focusAiName}`,
            nextUnique: `${focusAiName} ▶`,
            viewCommonBtn: (n) => `共通悪手を見る (${n})`,
            otherBadTag: (names) => `他AI悪手: ${names}`,
            noUniqueList: `${focusAiName}が最善手で他AIが悪手と評価した局面はありません。`,
          } : (lang === 'en' ? {
            commonShort: 'Common',
            commonRateLbl: 'Common Bad%',
            commonOnlyLbl: 'Consensus Only',
            uniqueLbl: `${focusAiName} Unique`,
            uniqueShort: 'Unique',
            uniqueTip: `Moves rated Best (#1) by ${focusAiName} while flagged as a blunder by another loaded AI`,
            modelsUnit: (n) => `${n} models`,
            commonBadge: 'All',
            commonNote: (m) => `Moves flagged as blunders by all ${m.length} loaded models (${m.join(' · ')}) — display only, not counted in stats`,
            prevCommon: '◀ Consensus',
            nextCommon: 'Consensus ▶',
            prevUnique: `◀ ${focusAiName}`,
            nextUnique: `${focusAiName} ▶`,
            viewCommonBtn: (n) => `Review Consensus (${n})`,
            otherBadTag: (names) => `Blunder in ${names}`,
            noUniqueList: `No moves rated best by ${focusAiName} and blunder by another AI.`,
          } : (lang === 'zh-tw' ? {
            commonShort: '共通惡手',
            commonRateLbl: '共通惡手率',
            commonOnlyLbl: '只看共通惡手',
            uniqueLbl: `${focusAiName} 獨有手`,
            uniqueShort: '獨有手',
            uniqueTip: `只檢視 ${focusAiName} 評為最佳手、但其他 AI 判定為惡手的「${focusAiName} 專屬一手」`,
            modelsUnit: (n) => `${n}模型`,
            commonBadge: '共通',
            commonNote: (m) => `已載入的全部 ${m.length} 個模型 (${m.join('·')}) 皆判定為惡手之局面（僅供檢視，不計入統計）`,
            prevCommon: '◀ 共通惡手',
            nextCommon: '共通惡手 ▶',
            prevUnique: `◀ ${focusAiName}`,
            nextUnique: `${focusAiName} ▶`,
            viewCommonBtn: (n) => `檢視共通惡手 (${n})`,
            otherBadTag: (names) => `他AI惡手: ${names}`,
            noUniqueList: `沒有 ${focusAiName} 評為最佳手且其他 AI 評為惡手的局面。`,
          } : {
            commonShort: '공통악수',
            commonRateLbl: '공통악수율',
            commonOnlyLbl: '공통악수만',
            uniqueLbl: `${focusAiName}만의 수`,
            uniqueShort: '만의 수',
            uniqueTip: `${focusAiName}은(는) 최선수로 평가했지만 다른 AI는 악수로 평가한 ${focusAiName}만의 수만 모아봅니다`,
            modelsUnit: (n) => `${n}모델`,
            commonBadge: '공통',
            commonNote: (m) => `로드된 ${m.length}개 모델(${m.join('·')}) 모두가 악수로 판정한 수만 표시 (현재 복기 표시 전용 · 통계 미반영)`,
            prevCommon: '◀ 공통악수',
            nextCommon: '공통악수 ▶',
            prevUnique: `◀ ${focusAiName}`,
            nextUnique: `${focusAiName} ▶`,
            viewCommonBtn: (n) => `공통악수 보기 (${n})`,
            otherBadTag: (names) => `${names} 악수`,
            noUniqueList: `${focusAiName}은(는) 최선수인데 다른 AI가 악수로 평가한 수가 없습니다.`,
          }));
          const consensusTipTxt = hasConsensus ? cTx.commonNote(consensus.modelLabels) : '';

          // Timeline & Round selector & Blunder jumps
          const timelineHtml = decs.map((d, idx) => {
            const uScore = unifiedLossScore(d.norm_loss, d.ev_loss, primaryLossOpts) || 0;
            const dMiaiPt = (isMiaiCur && d.pt_loss != null && Number.isFinite(Number(d.pt_loss)))
              ? Math.max(0, Number(d.pt_loss))
              : null;
            const h = dMiaiPt != null
              ? Math.max(5, Math.min(24, Math.round(5 + Math.min(2.5, dMiaiPt) * 7.6)))
              : Math.max(5, Math.min(24, Math.round(5 + uScore * 1.4)));
            const sevCls = hideAnswer && idx === state.decIdx ? 'sev-minor' : `sev-${severityClass(d.severity)}`;
            const ck = `${state.seat}:${state.roundIdx}:${idx}`;
            const isCom = hasConsensus && consensus.commonSet.has(ck);
            const isUniq = hasConsensus && consensus.uniqueBestMap && consensus.uniqueBestMap.has(ck);
            const comCls = isCom
              ? (uniqueOnlyActive ? ' is-common-dim' : ' is-common-blunder')
              : (isUniq
                ? ' is-unique-best'
                : ((commonOnlyActive && (d.severity === 'bad' || d.severity === 'major' || d.severity === 'critical')) || uniqueOnlyActive
                  ? ' is-common-dim'
                  : ''));
            const tipMetric = dMiaiPt != null
              ? fmtMiaiPtLoss(dMiaiPt)
              : fmtMoveLossDual(d.norm_loss, d.ev_loss, primaryLossOpts);
            const tip = (hideAnswer && idx === state.decIdx)
              ? vtx.turnFmt(d.turn)
              : `${vtx.turnFmt(d.turn)} · ${severityLabel(d.severity, lang)} (${tipMetric})${isCom ? ` · ${cTx.commonShort}` : (isUniq ? ` · ${cTx.uniqueLbl}` : '')}`;
            return `<div class="rv-tl-col${idx === state.decIdx ? ' active' : ''}" data-rv-dec="${idx}" title="${esc(tip)}"><span class="rv-tl-bar ${sevCls}${comCls}${idx === state.decIdx ? ' active' : ''}" style="height:${h}px"></span></div>`;
          }).join('');

          const roundBarHtml = rounds.map((r, idx) => {
            const sDecs = (r.decisions || []).filter((d) => Number(d.seat) === state.seat);
            const hasMajor = sDecs.some((d) => d.severity === 'major' || d.severity === 'critical');
            const hasBad = sDecs.some((d) => d.severity === 'bad');
            const dot = hasMajor ? '<span class="rv-round-dot major"></span>' : (hasBad ? '<span class="rv-round-dot"></span>' : '');
            return `<button type="button" class="rv-round-btn${idx === state.roundIdx ? ' active' : ''}" data-rv-round="${idx}">${esc(fmtRoundTitle(r.round_no, r.honba, lang))}${dot}</button>`;
          }).join('');

          const allBls = allBlundersForSeat();
          const inaccPlusBls = allMovesBySeverity('minor');
          const mismatchBls = allMovesBySeverity('mismatch');
          const commonBls = hasConsensus && seatConsensus ? seatConsensus.items : [];
          const uniqueBls = hasConsensus && seatConsensus ? seatConsensus.uniqueBestItems : [];
          const blBadOnlyCnt = allBls.filter((b) => b.dec.severity === 'bad').length;
          const blMajorCnt = allBls.filter((b) => b.dec.severity === 'major' || b.dec.severity === 'critical').length;
          const effBlunderTab = ((state.blunderTab === 'common' || state.blunderTab === 'unique') && !hasConsensus) ? 'all' : state.blunderTab;
          const filteredBlsRaw = effBlunderTab === 'unique'
            ? uniqueBls
            : (effBlunderTab === 'common'
              ? commonBls
              : (effBlunderTab === 'major'
                ? allBls.filter((b) => b.dec.severity === 'major' || b.dec.severity === 'critical')
                : (effBlunderTab === 'bad'
                  ? allBls.filter((b) => b.dec.severity === 'bad')
                  : (effBlunderTab === 'minor'
                    ? inaccPlusBls
                    : (effBlunderTab === 'mismatch'
                      ? mismatchBls
                      : allBls)))));
          const filteredBls = state.blunderSort === 'loss'
            ? [...filteredBlsRaw].sort((a, b) => {
                if (effBlunderTab === 'unique') {
                  const la = Number(a.maxOtherLoss || 0);
                  const lb = Number(b.maxOtherLoss || 0);
                  if (lb !== la) return lb - la;
                  return (a.rIdx - b.rIdx) || (a.dIdx - b.dIdx);
                }
                const sa = unifiedLossScore(a.dec.norm_loss, a.dec.ev_loss, primaryLossOpts) ?? 0;
                const sb = unifiedLossScore(b.dec.norm_loss, b.dec.ev_loss, primaryLossOpts) ?? 0;
                if (sb !== sa) return sb - sa;
                const ea = Number(a.dec.ev_loss || 0);
                const eb = Number(b.dec.ev_loss || 0);
                if (eb !== ea) return eb - ea;
                return (a.rIdx - b.rIdx) || (a.dIdx - b.dIdx);
              })
            : filteredBlsRaw;
          const blTabAllLbl = lang === 'ja' ? '悪手以上' : (lang === 'en' ? 'Bad+' : (lang === 'zh-tw' ? '惡手以上' : '악수+'));
          const blTabBadLbl = lang === 'ja' ? '悪手' : (lang === 'en' ? 'Bad' : (lang === 'zh-tw' ? '惡手' : '악수'));
          const blTabMajLbl = lang === 'ja' ? '大悪手' : (lang === 'en' ? 'Blunder' : (lang === 'zh-tw' ? '大惡手' : '대악수'));
          const blTabInaccLbl = lang === 'ja' ? '不正確+' : (lang === 'en' ? 'Inacc+' : (lang === 'zh-tw' ? '疑問手+' : '부정확+'));
          const blTabMismatchLbl = lang === 'ja' ? '不一致' : (lang === 'en' ? 'Diff' : (lang === 'zh-tw' ? '不一致' : '불일치'));
          const blSortOrderLbl = lang === 'ja' ? '時系列' : (lang === 'en' ? 'Order' : (lang === 'zh-tw' ? '依時序' : '시간순'));
          const blSortLossLbl = lang === 'ja' ? '損失順' : (lang === 'en' ? 'Loss ↓' : (lang === 'zh-tw' ? '依損失' : '손실순'));
          const blunderFilterTabsHtml = `
            <div class="rv-bl-tabs" role="tablist" aria-label="${esc(vtx.ariaBlunderFilter)}">
              <button type="button" class="rv-bl-tab${effBlunderTab === 'all' ? ' active' : ''}" data-rv-bl-tab="all">${esc(blTabAllLbl)} <span>${allBls.length}</span></button>
              ${hasConsensus ? `<button type="button" class="rv-bl-tab is-common${effBlunderTab === 'common' ? ' active' : ''}" data-rv-bl-tab="common" title="${esc(consensusTipTxt)}">??? ${esc(cTx.commonShort)} <span>${commonBls.length}</span></button>` : ''}
              ${hasConsensus ? `<button type="button" class="rv-bl-tab is-unique${effBlunderTab === 'unique' ? ' active' : ''}" data-rv-bl-tab="unique" title="${esc(cTx.uniqueTip)}">★ ${esc(cTx.uniqueLbl)} <span>${uniqueBls.length}</span></button>` : ''}
              <button type="button" class="rv-bl-tab is-major${effBlunderTab === 'major' ? ' active' : ''}" data-rv-bl-tab="major">${esc(blTabMajLbl)} <span>${blMajorCnt}</span></button>
              <button type="button" class="rv-bl-tab is-bad${effBlunderTab === 'bad' ? ' active' : ''}" data-rv-bl-tab="bad">${esc(blTabBadLbl)} <span>${blBadOnlyCnt}</span></button>
              <button type="button" class="rv-bl-tab is-minor${effBlunderTab === 'minor' ? ' active' : ''}" data-rv-bl-tab="minor">${esc(blTabInaccLbl)} <span>${inaccPlusBls.length}</span></button>
              <button type="button" class="rv-bl-tab is-mismatch${effBlunderTab === 'mismatch' ? ' active' : ''}" data-rv-bl-tab="mismatch">${esc(blTabMismatchLbl)} <span>${mismatchBls.length}</span></button>
            </div>
            <div class="rv-bl-tabs is-sort" role="group" aria-label="${esc(vtx.ariaBlunderSort)}">
              <button type="button" class="rv-bl-tab${state.blunderSort !== 'loss' ? ' active' : ''}" data-rv-bl-sort="order">${esc(blSortOrderLbl)}</button>
              <button type="button" class="rv-bl-tab${state.blunderSort === 'loss' ? ' active' : ''}" data-rv-bl-sort="loss">${esc(blSortLossLbl)}</button>
            </div>
          `;
          const jumpListHtml = filteredBls.length
            ? filteredBls.map((b) => {
                const isCur = b.rIdx === state.roundIdx && b.dIdx === state.decIdx;
                if (effBlunderTab === 'unique') {
                  const actDisp = fmtActionDisplay(b.dec.actual);
                  const oBad = Array.isArray(b.otherBadList) ? b.otherBadList : [];
                  const oNames = oBad.map((o) => o.label).join('·');
                  const worstSev = oBad.some((o) => o.severity === 'critical' || o.severity === 'major') ? 'major' : 'bad';
                  const firstAltBest = oBad[0] && oBad[0].best ? fmtActionDisplay(oBad[0].best) : '';
                  return `
                    <button type="button" class="rv-jump-item is-unique-item${isCur ? ' active' : ''}" data-rv-jump-r="${b.rIdx}" data-rv-jump-d="${b.dIdx}">
                      <span><strong>${esc(fmtRoundTitle(b.roundNo, b.honba, lang))}</strong> ${esc(vtx.turnFmt(b.dec.turn))} · <strong>${esc(actDisp)}</strong>${firstAltBest ? ` <span class="muted">(${esc(oBad[0].label)}: ${esc(firstAltBest)})</span>` : ''}</span>
                      <span class="rv-common-badge is-unique">${esc(cTx.otherBadTag(oNames))}${worstSev === 'major' ? ' !!' : ''}</span>
                    </button>
                  `;
                }
                const isComRow = hasConsensus && consensus.commonSet.has(`${state.seat}:${b.rIdx}:${b.dIdx}`);
                const sameAct = !isProbModel && String(b.dec.actual || '') === String(b.dec.best || '');
                let actDisp = fmtActionDisplay(b.dec.actual);
                let bestDisp = fmtActionDisplay(b.dec.best);
                if (sameAct) {
                  const aTs = typeof b.dec.actual_tsumogiri === 'boolean'
                    ? b.dec.actual_tsumogiri
                    : (b.dec.is_tedashi != null ? !Boolean(b.dec.is_tedashi) : null);
                  const bTs = typeof b.dec.best_tsumogiri === 'boolean'
                    ? b.dec.best_tsumogiri
                    : (aTs !== null ? !aTs : null);
                  if (aTs !== null) actDisp += `(${aTs ? vtx.tsumogiri : vtx.tedashi})`;
                  if (bTs !== null) bestDisp += `(${bTs ? vtx.tsumogiri : vtx.tedashi})`;
                }
                return `
                  <button type="button" class="rv-jump-item${isCur ? ' active' : ''}${isComRow ? ' is-common-item' : ''}" data-rv-jump-r="${b.rIdx}" data-rv-jump-d="${b.dIdx}">
                    <span><strong>${esc(fmtRoundTitle(b.roundNo, b.honba, lang))}</strong> ${esc(vtx.turnFmt(b.dec.turn))} · ${esc(actDisp)} → ${esc(bestDisp)}${isComRow ? ` <span class="rv-common-mini">??? ${esc(cTx.commonBadge)}</span>` : ''}</span>
                    <span class="sev-badge sev-${severityClass(b.dec.severity)}">${esc(fmtMoveLossDual(b.dec.norm_loss, b.dec.ev_loss, primaryLossOpts))}</span>
                  </button>
                `;
              }).join('')
            : `<div class="muted" style="padding:6px 0;">${esc(effBlunderTab === 'unique' ? cTx.noUniqueList : (effBlunderTab === 'mismatch' ? (lang === 'ja' ? 'この座席の不一致はありません。' : (lang === 'en' ? 'No AI mismatches for this seat.' : (lang === 'zh-tw' ? '此座位沒有與 AI 不一致的手。' : '이 좌석의 불일치가 없습니다.'))) : (effBlunderTab === 'minor' ? (lang === 'ja' ? 'この座席の不正確以上はありません。' : (lang === 'en' ? 'No inaccuracies or worse for this seat.' : (lang === 'zh-tw' ? '此座位沒有疑問手以上的失誤。' : '이 좌석의 부정확 이상이 없습니다.'))) : vtx.noSeatBlunders)))}</div>`;

          const seatOptsHtml = (rev.seats || []).map((s, idx) => `
            <option value="${idx}"${idx === state.seat ? ' selected' : ''}>${esc(s.display_name)} (${Number(s.rating || 0).toFixed(1)})</option>
          `).join('');

          const roundLedgerRows = rounds.map((r, idx) => {
            const sDecs = (r.decisions || []).filter((d) => Number(d.seat) === state.seat);
            const badCnt = sDecs.filter((d) => d.severity === 'bad' || d.severity === 'major' || d.severity === 'critical').length;
            const majCnt = sDecs.filter((d) => d.severity === 'major' || d.severity === 'critical').length;
            const inaccCnt = sDecs.filter((d) => d.severity === 'minor').length;
            const out = summarizeRoundOutcome(r, state.seat, pnum, lang);
            const deltaTxt = out.povDelta > 0 ? `+${out.povDelta.toLocaleString()}` : (out.povDelta < 0 ? out.povDelta.toLocaleString() : '0');
            const deltaCls = out.povDelta > 0 ? 'pos' : (out.povDelta < 0 ? 'neg' : 'muted');
            const outCls = out.isDealIn ? 'neg' : (out.isSelfWin ? 'pos' : '');
            const inaccLbl = lang === 'ja' ? `不正確 ${inaccCnt}` : (lang === 'en' ? `Inacc ${inaccCnt}` : (lang === 'zh-tw' ? `疑問手 ${inaccCnt}` : `부정확 ${inaccCnt}`));
            const inaccTag = inaccCnt > 0 ? ` <span class="sev-badge sev-minor">${esc(inaccLbl)}</span>` : '';
            const aiTag = majCnt > 0
              ? `<span class="sev-badge sev-major">${esc(vtx.majorTag(majCnt))}</span>${badCnt > majCnt ? ` <span class="sev-badge sev-bad">${esc(vtx.badTag(badCnt - majCnt))}</span>` : ''}${inaccTag}`
              : (badCnt > 0 ? `<span class="sev-badge sev-bad">${esc(vtx.badTag(badCnt))}</span>${inaccTag}` : `<span class="sev-badge sev-match">${esc(vtx.noBadTag)}</span>${inaccTag}`);
            return `
              <tr class="${idx === state.roundIdx ? 'is-self-row' : ''}" data-rv-round="${idx}" style="cursor:pointer;">
                <td><strong>${esc(fmtRoundTitle(r.round_no, r.honba, lang))}</strong></td>
                <td class="${outCls}" style="font-weight:${out.isDealIn || out.isSelfWin ? '700' : '500'};">${esc(out.text)}</td>
                <td class="${deltaCls}" style="font-weight:700;">${deltaTxt}</td>
                <td>${aiTag}</td>
              </tr>
            `;
          }).join('');

          const badRateShortLbl = lang === 'ja' ? '悪手率' : (lang === 'en' ? 'Bad%' : (lang === 'zh-tw' ? '惡手率' : '악수율'));
          const badRateTierCls = (rate) => {
            if (rate == null || Number.isNaN(Number(rate))) return 'is-na';
            const v = Number(rate);
            if (v < 6) return 'is-good';
            if (v < 9) return 'is-ok';
            if (v < 12) return 'is-warn';
            return 'is-high';
          };
          const renderBadRatePill = (rate, { count = null, major = null, showLabel = false } = {}) => {
            const cls = badRateTierCls(rate);
            const valTxt = rate != null ? fmtPct(rate) : '-';
            const cntTxt = count != null
              ? (major != null && major > 0 ? `(${count}/${major})` : `(${count})`)
              : '';
            return `<span class="rv-bad-pill ${cls}">${showLabel ? `<span class="rv-bad-lbl">${esc(badRateShortLbl)}</span>` : ''}<strong>${esc(valTxt)}</strong>${cntTxt ? `<small>${esc(cntTxt)}</small>` : ''}</span>`;
          };

          const seatSummaryRows = (rev.seats || []).map((s, idx) => {
            const pAiHref = s.tracked_key
              ? withLangPath(`/player/${encodeURIComponent(s.tracked_key)}/${rev.mode}/ai`)
              : '';
            const pAiLink = pAiHref
              ? ` <a class="rv-player-ai-btn" href="${esc(pAiHref)}" data-spa-player="${esc(s.tracked_key)}" data-spa-mode="${esc(rev.mode)}" data-spa-tab="ai" title="${esc(vtx.aiStatsTip(s.display_name))}">${esc(vtx.aiStatsBtn)}</a>`
              : '';
            const oSeat = state.compareModels && state.otherReview && Array.isArray(state.otherReview.seats) ? state.otherReview.seats[idx] : null;
            const oRatingBadge = oSeat && oSeat.rating != null
              ? ` <span class="rv-seat-other-pill ${otherIsHolo2 ? 'is-holo2' : 'is-prism'}" title="${esc(otherFullLabel)}">${esc(otherShortLabel)} ${oSeat.grade ? renderGradeBadge(oSeat.grade, { size: 'xs' }) : ''} ${Number(oSeat.rating).toFixed(1)}</span>`
              : '';
            const oMatchSub = oSeat && oSeat.match_rate != null
              ? ` <span class="muted" style="font-size:11px;">(${esc(otherShortLabel)} ${fmtPct(oSeat.match_rate)})</span>`
              : '';
            const cSeatRow = hasConsensus ? consensus.bySeat[idx] : null;
            return `
            <tr class="${idx === state.seat ? 'is-self-row' : ''}" data-rv-seat-row="${idx}" style="cursor:pointer;">
              <td><strong>${esc(s.display_name)}</strong>${idx === state.seat ? ` <span class="ai-pill">${esc(vtx.povBadge)}</span>` : ''}${pAiLink}</td>
              <td><span class="ai-inline-row">${s.grade ? renderGradeBadge(s.grade, { size: 'sm' }) : ''}${renderRatingPill(s.rating)}${oRatingBadge}</span></td>
              <td>${fmtPct(s.match_rate)}${oMatchSub}</td>
              <td>${renderBadRatePill(s.bad_move_rate, { count: s.bad_moves || 0 })}</td>
              ${hasConsensus ? `<td title="${esc(consensusTipTxt)}">${cSeatRow ? renderBadRatePill(cSeatRow.rate, { count: cSeatRow.commonBad }) : '-'}</td>` : ''}
              <td class="neg">${Number.isSafeInteger(s.major_blunders) ? s.major_blunders : 0}</td>
              <td>${fmtAvgLoss(s.avg_norm_loss, s.avg_ev_loss, primaryLossOpts)}</td>
            </tr>
          `;
          }).join('');

          const roundSelectOptsHtml = rounds.map((r, idx) => {
            const sDecs = (r.decisions || []).filter((d) => Number(d.seat) === state.seat);
            const badCnt = sDecs.filter((d) => d.severity === 'bad' || d.severity === 'major' || d.severity === 'critical').length;
            const suffix = badCnt > 0 ? vtx.roundBadSuffix(badCnt) : '';
            return `<option value="${idx}"${idx === state.roundIdx ? ' selected' : ''}>${esc(fmtRoundTitle(r.round_no, r.honba, lang))}${esc(suffix)}</option>`;
          }).join('');
          const totalRoundEvs = roundEvents(state.roundIdx).length;
          const seatMatchRateTxt = seatInfo.match_rate != null ? fmtPct(seatInfo.match_rate) : '-';
          const seatRatingTxt = seatInfo.rating != null ? Number(seatInfo.rating).toFixed(1) : '-';
          const seatBadRateTxt = seatInfo.bad_move_rate != null ? fmtPct(seatInfo.bad_move_rate) : '-';
          const seatBadTierCls = badRateTierCls(seatInfo.bad_move_rate);

          let seatMajorCnt = 0;
          let seatBadOnlyCnt = 0;
          let seatInaccCnt = 0;
          rounds.forEach((r) => {
            (r.decisions || []).forEach((d) => {
              if (Number(d.seat) !== state.seat) return;
              const s = d.severity || 'match';
              if (s === 'major' || s === 'critical') seatMajorCnt += 1;
              else if (s === 'bad') seatBadOnlyCnt += 1;
              else if (s === 'minor') seatInaccCnt += 1;
            });
          });
          const seatInaccPlusCnt = inaccPlusBls.length;
          const seatMismatchCnt = mismatchBls.length;
          const otherPovSeat = state.compareModels && state.otherReview && Array.isArray(state.otherReview.seats)
            ? state.otherReview.seats[state.seat]
            : null;
          const switchModelTip = (name) => (lang === 'ja' ? `${name} モデルへ切替` : (lang === 'en' ? `Switch to ${name}` : (lang === 'zh-tw' ? `切換至 ${name} 模型` : `${name} 모델로 전환`)));
          const currentModelTip = (name) => (lang === 'ja' ? `現在表示中: ${name}` : (lang === 'en' ? `Current model: ${name}` : (lang === 'zh-tw' ? `目前檢視：${name}` : `현재 보는 모델: ${name}`)));
          const modelSwitchLbl = lang === 'ja' ? 'AI切替' : (lang === 'en' ? 'Model' : (lang === 'zh-tw' ? '切換 AI' : 'AI 전환'));
          const lblMajShort = lang === 'ja' ? '大悪手' : (lang === 'en' ? 'Blunder' : (lang === 'zh-tw' ? '大惡手' : '대악수'));
          const lblBadShort = lang === 'ja' ? '悪手' : (lang === 'en' ? 'Bad' : (lang === 'zh-tw' ? '惡手' : '악수'));
          const lblInaccShort = lang === 'ja' ? '不正確' : (lang === 'en' ? 'Inacc' : (lang === 'zh-tw' ? '疑問手' : '부정확'));
          const lblMismatchShort = lang === 'ja' ? '不一致' : (lang === 'en' ? 'Diff' : (lang === 'zh-tw' ? '不一致' : '불일치'));
          const gradeStripHtml = `
            <div class="rv-grade-strip">
              <div class="rv-grade-strip-row">
                <div class="rv-grade-left">
                  ${renderGradeBadge(seatInfo.grade, { size: 'md', empty: '-' })}
                </div>
                <div class="rv-sev-buckets">
                  ${hasConsensus ? `<button type="button" class="rv-sev-bk is-common${effNavMode === 'common' ? ' is-on' : ''}${seatConsensus.commonBad === 0 ? ' is-zero' : ''}" data-rv-jump-sev="common" title="${esc(consensusTipTxt)}"><span class="rv-sev-sym">???</span><span class="rv-sev-lbl">${esc(cTx.commonShort)}</span><strong>${seatConsensus.commonBad}</strong></button>` : ''}
                  <button type="button" class="rv-sev-bk is-major${effNavMode === 'major' ? ' is-on' : ''}${seatMajorCnt === 0 ? ' is-zero' : ''}" data-rv-jump-sev="major" title="${esc(t4(`${lblMajShort} 이동 (${seatMajorCnt})`, `${lblMajShort}へ移動 (${seatMajorCnt})`, `Jump to ${lblMajShort} (${seatMajorCnt})`, `跳至${lblMajShort} (${seatMajorCnt})`))}"><span class="rv-sev-sym">??</span><span class="rv-sev-lbl">${esc(lblMajShort)}</span><strong>${seatMajorCnt}</strong></button>
                  <button type="button" class="rv-sev-bk is-bad${effNavMode === 'all' ? ' is-on' : ''}${allBls.length === 0 ? ' is-zero' : ''}" data-rv-jump-sev="all" title="${esc(t4(`${lblBadShort} 이상 이동 (${allBls.length})`, `${lblBadShort}以上へ移動 (${allBls.length})`, `Jump to ${lblBadShort}+ (${allBls.length})`, `跳至${lblBadShort}以上 (${allBls.length})`))}"><span class="rv-sev-sym">?</span><span class="rv-sev-lbl">${esc(lblBadShort)}</span><strong>${seatBadOnlyCnt}</strong></button>
                  <button type="button" class="rv-sev-bk is-inacc${effNavMode === 'minor' ? ' is-on' : ''}${seatInaccPlusCnt === 0 ? ' is-zero' : ''}" data-rv-jump-sev="minor" title="${esc(t4(`${lblInaccShort} 이상 이동 (${seatInaccPlusCnt})`, `${lblInaccShort}以上へ移動 (${seatInaccPlusCnt})`, `Jump to ${lblInaccShort}+ (${seatInaccPlusCnt})`, `跳至${lblInaccShort}以上 (${seatInaccPlusCnt})`))}"><span class="rv-sev-sym">?!</span><span class="rv-sev-lbl">${esc(lblInaccShort)}</span><strong>${seatInaccCnt}</strong></button>
                  <button type="button" class="rv-sev-bk is-mismatch${effNavMode === 'mismatch' ? ' is-on' : ''}${seatMismatchCnt === 0 ? ' is-zero' : ''}" data-rv-jump-sev="mismatch" title="${esc(t4(`${lblMismatchShort} 전체 이동 (${seatMismatchCnt})`, `${lblMismatchShort}すべてへ移動 (${seatMismatchCnt})`, `Jump to all ${lblMismatchShort} (${seatMismatchCnt})`, `跳至所有${lblMismatchShort} (${seatMismatchCnt})`))}"><span class="rv-sev-sym">≠</span><span class="rv-sev-lbl">${esc(lblMismatchShort)}</span><strong>${seatMismatchCnt}</strong></button>
                </div>
              </div>
            </div>
          `;
          const consensusBarHtml = hasConsensus ? `
            <div class="rv-consensus-bar${commonOnlyActive ? ' is-active' : (uniqueOnlyActive ? ' is-unique-active' : '')}">
              <div class="rv-consensus-toggles">
                <button type="button" class="rv-consensus-toggle${commonOnlyActive ? ' is-on' : ''}" id="rv-toggle-common-only" aria-pressed="${commonOnlyActive ? 'true' : 'false'}" title="${esc(consensusTipTxt)}">
                  <span class="rv-ctog-dot" aria-hidden="true"></span>
                  <span class="rv-sev-sym" aria-hidden="true">???</span>
                  <span>${esc(cTx.commonOnlyLbl)}</span>
                  <b>${seatConsensus.commonBad}</b>
                </button>
                <button type="button" class="rv-consensus-toggle is-unique${uniqueOnlyActive ? ' is-on' : ''}" id="rv-toggle-unique-only" aria-pressed="${uniqueOnlyActive ? 'true' : 'false'}" title="${esc(cTx.uniqueTip)}">
                  <span class="rv-ctog-dot" aria-hidden="true"></span>
                  <span>${esc(cTx.uniqueLbl)}</span>
                  <b>${uniqueBls.length}</b>
                </button>
              </div>
              <span class="rv-consensus-rate" title="${esc(consensusTipTxt)}">
                <span class="rv-crate-lbl">${esc(cTx.commonRateLbl)}</span>
                <strong>${seatConsensus.rate != null ? fmtPct(seatConsensus.rate) : '-'}</strong>
                <small>(${seatConsensus.commonBad}/${seatConsensus.decisions} · ${esc(cTx.modelsUnit(consensus.modelCount))})</small>
              </span>
            </div>
          ` : '';

          const holo2AboutNotice = lang === 'ja'
            ? '<strong>alpha-2</strong>: Epsilon Prismと同等水準のAIです。'
            : (lang === 'en'
              ? '<strong>alpha-2</strong>: An AI comparable in strength to Epsilon Prism.'
              : (lang === 'zh-tw'
                ? '<strong>alpha-2</strong>：與 Epsilon Prism 實力相當的 AI。'
                : '<strong>alpha-2</strong>: Epsilon Prism과 비슷한 수준의 AI입니다.'));
          const extraCurKey = String(rev.model_version || '').trim().toLowerCase();
          const extraCurDesc = (extraCopy.desc && extraCopy.desc[extraCurKey]) || '';
          const extraAboutNotice = lang === 'ja'
            ? `<strong>${esc(primaryFullLabel)}</strong>: alpha-2より強いAIモデルです。${extraCurDesc ? `（${esc(extraCurDesc)}）` : ''}`
            : (lang === 'en'
              ? `<strong>${esc(primaryFullLabel)}</strong>: A stronger AI model than alpha-2.${extraCurDesc ? ` (${esc(extraCurDesc)})` : ''}`
              : (lang === 'zh-tw'
                ? `<strong>${esc(primaryFullLabel)}</strong>：比 alpha-2 更強的 AI 模型。${extraCurDesc ? `（${esc(extraCurDesc)}）` : ''}`
                : `<strong>${esc(primaryFullLabel)}</strong>: alpha-2보다 강한 AI 모델입니다.${extraCurDesc ? ` (${esc(extraCurDesc)})` : ''}`));
          const extraNoticeStyle = extraCurKey === 'neptune'
            ? 'margin-top:10px;border-color:rgba(99,102,241,0.45);background:rgba(99,102,241,0.08);'
            : (extraCurKey === 'kraken'
              ? 'margin-top:10px;border-color:rgba(225,29,72,0.45);background:rgba(225,29,72,0.08);'
              : 'margin-top:10px;border-color:rgba(6,182,212,0.45);background:rgba(6,182,212,0.08);');
          const miaiCurDesc = (extraCopy.desc && extraCopy.desc[extraCurKey]) || '';
          const miai3pSentence = (() => {
            if (extraCurKey === 'miai-3p-a') {
              return lang === 'ja' ? '三麻トップ狙い型AIモデルです。'
                : (lang === 'en' ? 'A chase-1st playstyle AI model for 3-player mahjong.'
                  : (lang === 'zh-tw' ? '三麻爭取首位型 AI 模型。' : '3인마작 1위 지향 모델입니다.'));
            }
            if (extraCurKey === 'miai-3p-c') {
              return lang === 'ja' ? '三麻ラス回避型AIモデルです。'
                : (lang === 'en' ? 'An avoid-3rd playstyle AI model for 3-player mahjong.'
                  : (lang === 'zh-tw' ? '三麻迴避末位型 AI 模型。' : '3인마작 라스 회피 모델입니다.'));
            }
            return lang === 'ja' ? '三麻バランス型AIモデルです。'
              : (lang === 'en' ? 'A balanced playstyle AI model for 3-player mahjong.'
                : (lang === 'zh-tw' ? '三麻均衡型 AI 模型。' : '3인마작 밸런스 모델입니다.'));
          })();
          const miaiAboutNotice = rev.mode === '3p'
            ? `<strong>${esc(primaryFullLabel)}</strong>: ${esc(miai3pSentence)}`
            : `<strong>${esc(primaryFullLabel)}</strong>: ${esc(extraCopy.miaiNote || '')}${miaiCurDesc ? ` (${esc(miaiCurDesc)})` : ''}`;
          const eastNoticeHtml = isExtraCur
            ? `<div class="notice-line" style="${extraNoticeStyle}">${extraAboutNotice}</div>`
            : (isMiaiCur
              ? `<div class="notice-line" style="margin-top:10px;border-color:rgba(236,72,153,0.42);background:rgba(236,72,153,0.08);">${miaiAboutNotice}</div>`
              : (isProbModel
                ? `<div class="notice-line" style="margin-top:10px;border-color:rgba(16,185,129,0.45);background:rgba(16,185,129,0.08);">${holo2AboutNotice}</div>`
                : (rev.is_east_only
                  ? `<div class="notice-line" style="margin-top:10px;border-color:rgba(59,130,246,0.4);background:rgba(59,130,246,0.07);">${vtx.eastNotice}</div>`
                  : '')));
          const hasNagashiBridge = Array.isArray(rev.rule_notes) && rev.rule_notes.some((n) => n && n.type === 'nagashi_bridge');
          const bridgeNoticeHtml = hasNagashiBridge
            ? `<div class="notice-line" style="margin-top:10px;border-color:rgba(245,158,11,0.5);background:rgba(245,158,11,0.1);">${vtx.nagashiBridgeNotice}</div>`
            : '';
          const holo2RuleNotesRaw = (Array.isArray(rev.rule_notes) ? rev.rule_notes : [])
            .filter((n) => n && /^(holo2_|miai_|prism_|pxr_)/.test(String(n.type || '')));
          const fmtHolo2RuleBullet = (n) => {
            const c = String(n.code || '');
            const ks = Array.isArray(n.kyokus) ? n.kyokus : [];
            const fmtShift = () => {
              const shifts = [...new Set(ks.map((k) => Number(k.shift || 0)).filter((v) => v !== 0))];
              if (shifts.length === 1) {
                const abs = Math.abs(shifts[0]).toLocaleString();
                if (lang === 'ja') return shifts[0] > 0 ? `全員の点数を${abs}点下げて調整しました（点差は維持）` : `全員の点数を${abs}点上げて調整しました（点差は維持）`;
                if (lang === 'en') return shifts[0] > 0 ? `Shifted all 4 scores down by ${abs} (gaps unchanged)` : `Shifted all 4 scores up by ${abs} (gaps unchanged)`;
                if (lang === 'zh-tw') return shifts[0] > 0 ? `已將全員點數統一調降 ${abs} 點（維持分差不變）` : `已將全員點數統一調升 ${abs} 點（維持分差不變）`;
                return shifts[0] > 0 ? `네 명 점수를 똑같이 ${abs}점 낮춰 알려 주었습니다. 점수 차는 그대로입니다.` : `네 명 점수를 똑같이 ${abs}점 올려 알려 주었습니다. 점수 차는 그대로입니다.`;
              }
              if (lang === 'ja') return '標準点数(25,000点開始)に合わせて全員の点数を調整しました（点差は維持）';
              if (lang === 'en') return 'Adjusted all 4 scores uniformly to match standard starting total (gaps unchanged)';
              if (lang === 'zh-tw') return '已配合標準起始點數（25,000 點）統一調整全員點數（維持分差不變）';
              return '표준 시작 점수(25,000점)에 맞춰 네 명 점수를 똑같이 조정했습니다. 점수 차는 그대로입니다.';
            };
            if (c === 'east_only') {
              return lang === 'ja'
                ? '東風戦: 残り局数が同じ南場として補正しました。場風は東のままです。'
                : (lang === 'en'
                  ? 'East-only: Adjusted round count while keeping East prevalent wind.'
                  : (lang === 'zh-tw'
                    ? '東風戰：已對應至剩餘局數相同的南場進行校正，場風仍維持東風。'
                    : '동풍전: 남은 국 수가 같은 남장 기준으로 보정했습니다. 장풍은 동 그대로입니다.'));
            }
            if (c === 'no_red_fives') {
              return lang === 'ja'
                ? '赤ドラなし: 赤5は既に出たものとして解析しました。'
                : (lang === 'en'
                  ? 'No red fives: Reviewed with red fives treated as unavailable.'
                  : (lang === 'zh-tw'
                    ? '無赤寶牌：已視為場上無赤五進行解析。'
                    : '적도라 없음: 적5가 없는 대국으로 보정해 분석했습니다.'));
            }
            if (c === 'start_scores') {
              return (lang === 'ja' ? '開始点数が異なる: ' : (lang === 'en' ? 'Different start scores: ' : (lang === 'zh-tw' ? '起始點數不同：' : '시작 점수가 다름: '))) + fmtShift();
            }
            if (c === 'below_zero') {
              return lang === 'ja'
                ? `0点未満の継続 (${ks.length}局): 該当局は全員の点数を同じだけ上げて解析しました。`
                : (lang === 'en'
                  ? `Below-zero play (${ks.length} round(s)): Lifted all 4 scores uniformly in those rounds.`
                  : (lang === 'zh-tw'
                    ? `負分續戰 (${ks.length} 局)：已於該局統一調升全員點數進行解析。`
                    : `0점 미만 진행 (${ks.length}국): 해당 국은 네 명 점수를 똑같이 올려 분석했습니다.`));
            }
            if (c === 'riichi_under_1000') {
              return lang === 'ja'
                ? `1,000点未満の立直 (${ks.length}局): 該当局は全員の点数を同じだけ上げて解析しました。`
                : (lang === 'en'
                  ? `Riichi under 1,000 pts (${ks.length} round(s)): Lifted all 4 scores uniformly in those rounds.`
                  : (lang === 'zh-tw'
                    ? `未滿 1,000 點立直 (${ks.length} 局)：已於該局統一調升全員點數進行解析。`
                    : `1,000점 미만 리치 (${ks.length}국): 해당 국은 네 명 점수를 똑같이 올려 분석했습니다.`));
            }
            if (c === 'excess_red_fives') {
              return lang === 'ja'
                ? `赤ドラ超過 (${ks.length}局): 1色2枚目以降の赤5は通常5として解析しました。`
                : (lang === 'en'
                  ? `Extra red fives (${ks.length} round(s)): Excess red 5s beyond 1 per suit were treated as regular 5s.`
                  : (lang === 'zh-tw'
                    ? `赤寶牌超額 (${ks.length} 局)：同花色第 2 張以上的赤五已視為一般五進行解析。`
                    : `적도라 초과 (${ks.length}국): 문양당 2장째 이상 적5는 일반 5로 보정해 분석했습니다.`));
            }
            if (c === 'kan_dora_reordered') {
              return lang === 'ja'
                ? `槓ドラ開示順の補正 (${ks.length}局): 先めくり槓ドラを標準MJAI順（打牌後）に補正して解析しました。`
                : (lang === 'en'
                  ? `Kan-dora timing normalized (${ks.length} round(s)): Immediate open-kan doras were aligned to standard post-discard order.`
                  : (lang === 'zh-tw'
                    ? `槓寶牌翻開順序校正 (${ks.length} 局)：已將即翻槓寶牌對齊至標準出牌後順序解析。`
                    : `깡도라 오픈 순서 보정 (${ks.length}국): 선오픈 깡도라를 표준 타패 후 순서로 맞춰 분석했습니다.`));
            }
            if (c === 'nagashi_mangan') {
              return lang === 'ja'
                ? `流し満貫 (${ks.length}局): ホロライブ麻雀 -ホロじゃん-・特殊和了／流局ルールに合わせて補正して解析しました。`
                : (lang === 'en'
                  ? `Nagashi Mangan (${ks.length} round(s)): Normalized for hololive Mahjong -HOLOJONG- / custom rule handling.`
                  : (lang === 'zh-tw'
                    ? `流局滿貫 (${ks.length} 局)：已依 hololive 麻將 -HOLOJONG- 與特殊和牌／流局規則進行校正解析。`
                    : `유국만관 (${ks.length}국): 홀로라이브 마작·특수 룰 화료/유국 처리에 맞춰 보정해 분석했습니다.`));
            }
            if (c === 'suukaikan_immediate') {
              return lang === 'ja'
                ? `四槓散了・即時流局 (${ks.length}局): 4回目の槓直後の流局として解析しました。`
                : (lang === 'en'
                  ? `Immediate 4-Kan abort (${ks.length} round(s)): Handled round ending directly on the 4th kan.`
                  : (lang === 'zh-tw'
                    ? `四槓散了即時流局 (${ks.length} 局)：已處理第 4 次槓牌後直接流局的情況。`
                    : `사깡유국 즉시 유국 (${ks.length}국): 4번째 깡 직후 즉시 유국 규칙에 맞춰 분석했습니다.`));
            }
            if (c === 'moves_skipped' || c === 'outside_rules') {
              const cnt = Number(n.count || 0);
              return lang === 'ja'
                ? `AIのルールにない選択 ${cnt}件は評価対象外としました。`
                : (lang === 'en'
                  ? `${cnt} move(s) outside standard rules were skipped from grading.`
                  : (lang === 'zh-tw'
                    ? `${cnt} 手非標準規則的選擇已排除於評分之外。`
                    : `AI가 배운 룰에 없는 수 ${cnt}개는 평가하지 않았습니다.`));
            }
            return c;
          };
          const holo2RuleNotesTitle = lang === 'ja'
            ? '⚠ AIが学習したルールと異なる対局です'
            : (lang === 'en'
              ? '⚠ Game rules differ from standard training rules'
              : (lang === 'zh-tw'
                ? '⚠ 本局規則與 AI 訓練的標準規則不同'
                : '⚠ AI가 배운 룰과 다른 대국입니다'));
          const holo2RuleNotesHtml = holo2RuleNotesRaw.length
            ? `<details class="rv-fold" style="margin-top:10px;border-color:rgba(245,158,11,0.4);background:rgba(245,158,11,0.06);padding:6px 12px;">
                <summary class="rv-fold-head" style="font-size:12.5px;">
                  <span>${esc(holo2RuleNotesTitle)} (${holo2RuleNotesRaw.length})</span>
                  <span class="muted" style="font-size:11px;">▾</span>
                </summary>
                <ul style="margin:6px 0 4px 18px;padding:0;font-size:12.5px;line-height:1.6;">
                  ${holo2RuleNotesRaw.map((n) => `<li>${esc(fmtHolo2RuleBullet(n))}</li>`).join('')}
                </ul>
              </details>`
            : '';

          const availModelsSet = new Set(Array.isArray(rev.available_models) ? rev.available_models : [rev.model_version]);
          const curMvLow = String(rev.model_version || '').trim().toLowerCase();
          const optModsList = Array.isArray(state.optionalModels) ? state.optionalModels : [];
          const doneOptMods = optModsList.filter((m) => m && (m.status === 'done' || availModelsSet.has(m.id)));
          const runningOptMods = optModsList.filter((m) => m && (m.status === 'queued' || m.status === 'running'));

          const getSeatGradeForModel = (mv) => {
            const mLow = String(mv || '').trim().toLowerCase();
            if (!mLow) return '';
            const normKey = (k) => {
              const lk = String(k || '').trim().toLowerCase();
              return lk === 'alpha-2' ? 'holo-2' : lk;
            };
            const want = normKey(mLow);
            let targetRev = null;
            if (normKey(curMvLow) === want) {
              targetRev = rev;
            } else if (state.companionReviews) {
              for (const [ck, cv] of Object.entries(state.companionReviews)) {
                if (cv && normKey(ck) === want) {
                  targetRev = cv;
                  break;
                }
              }
            }
            if (!targetRev && state.otherReview && normKey(state.otherModelVersion) === want) {
              targetRev = state.otherReview;
            }
            const sObj = targetRev && Array.isArray(targetRev.seats) ? targetRev.seats[state.seat] : null;
            return sObj && sObj.grade ? String(sObj.grade) : '';
          };
          const renderModelSwitchBtns = (btnCls, { fullPrism = false, responsiveShort = false, showGrade = false } = {}) => {
            const wrapLbl = (fullHtml, abbr) => (
              responsiveShort
                ? `<span class="rv-m-full">${fullHtml}</span><span class="rv-m-abbr" aria-hidden="true">${esc(abbr)}</span>`
                : `<span>${fullHtml}</span>`
            );
            const renderTrail = (mv, isAct) => {
              const g = showGrade ? getSeatGradeForModel(mv) : '';
              if (g) return renderGradeBadge(g, { size: 'xs' });
              return !isAct ? '<span class="rv-switch-arrow" aria-hidden="true">⇄</span>' : '';
            };
            if (rev.mode === '3p') {
              const p3Active = !isProbModel;
              const mb3Active = curMvLow === 'miai-3p-b';
              const hasMb3 = availModelsSet.has('miai-3p-b') || doneOptMods.some((m) => String(m.id || '').toLowerCase() === 'miai-3p-b');
              const mb3InFlight = runningOptMods.some((m) => String(m.id || '').toLowerCase() === 'miai-3p-b');
              const p3LblHtml = 'Prism';
              const mb3BtnHtml = (hasMb3 || mb3InFlight || mb3Active)
                ? `
                  <button type="button" class="${btnCls} is-miai is-miai-3p-b${mb3Active ? ' active' : ''}${!hasMb3 ? ' is-pending' : ''}" data-rv-switch-model="miai-3p-b" data-rv-model-tip="miai-3p-b" aria-pressed="${mb3Active ? 'true' : 'false'}" aria-label="${esc(mb3Active ? currentModelTip('Miai B') : switchModelTip('Miai B'))}">
                    ${mb3Active ? '<span class="rv-sw-chk" aria-hidden="true">✓</span>' : '<i class="ov-ai-dot is-miai is-miai-b"></i>'}
                    ${wrapLbl('Miai B', 'MB')}
                    ${renderTrail('miai-3p-b', mb3Active)}
                  </button>
                `
                : '';
              const opt3DoneBtns = doneOptMods
                .filter((m) => {
                  const lid = String(m.id || '').toLowerCase();
                  return lid !== 'miai-3p-b' && !lid.includes('prism');
                })
                .map((m) => {
                  const mId = String(m.id || '').toLowerCase();
                  const mLbl = shortModelLabel(mId, { compact: true }) || m.label || mId;
                  const mAct = curMvLow === mId;
                  return `
                    <button type="button" class="${btnCls} is-miai is-${esc(mId)}${mAct ? ' active' : ''}" data-rv-switch-model="${esc(mId)}" data-rv-model-tip="${esc(mId)}" aria-pressed="${mAct ? 'true' : 'false'}" aria-label="${esc(mAct ? currentModelTip(mLbl) : switchModelTip(mLbl))}">
                      ${mAct ? '<span class="rv-sw-chk" aria-hidden="true">✓</span>' : `<i class="ov-ai-dot ${miaiToneCls(mId)}"></i>`}
                      ${wrapLbl(esc(mLbl), modelAbbr2(mId))}
                      ${renderTrail(mId, mAct)}
                    </button>
                  `;
                }).join('');
              return `
                <button type="button" class="${btnCls}${p3Active ? ' active' : ''}${!availModelsSet.has('epsilon-prism-3p-u3-v413') ? ' is-pending' : ''}" data-rv-switch-model="epsilon-prism-3p-u3-v413" data-rv-model-tip="epsilon-prism-3p-u3-v413" aria-pressed="${p3Active ? 'true' : 'false'}" aria-label="${esc(p3Active ? currentModelTip('Prism') : switchModelTip('Prism'))}">
                  ${p3Active ? '<span class="rv-sw-chk" aria-hidden="true">✓</span>' : '<i class="ov-ai-dot is-p"></i>'}
                  ${wrapLbl(p3LblHtml, 'Pr')}
                  ${renderTrail('epsilon-prism-3p-u3-v413', p3Active)}
                </button>
                ${mb3BtnHtml}
                ${opt3DoneBtns}
              `;
            }
            const pLabelHtml = 'Prism';
            const kActive = curMvLow === 'kraken';
            const mbActive = curMvLow === 'miai-b';
            const hActive = curMvLow === 'holo-2' || curMvLow === 'alpha-2';
            const pActive = !isProbModel;
            const hasKraken = availModelsSet.has('kraken') || doneOptMods.some((m) => String(m.id || '').toLowerCase() === 'kraken');
            const krakenInFlight = runningOptMods.some((m) => String(m.id || '').toLowerCase() === 'kraken');
            const hasMiaiB = availModelsSet.has('miai-b') || doneOptMods.some((m) => String(m.id || '').toLowerCase() === 'miai-b');
            const miaiBInFlight = runningOptMods.some((m) => String(m.id || '').toLowerCase() === 'miai-b');
            const hasHolo2 = availModelsSet.has('holo-2') || hActive || doneOptMods.some((m) => String(m.id || '').toLowerCase() === 'holo-2');
            const krakenBtnHtml = (hasKraken || krakenInFlight || kActive)
              ? `
                <button type="button" class="${btnCls} is-extra is-kraken${kActive ? ' active' : ''}${!hasKraken ? ' is-pending' : ''}" data-rv-switch-model="kraken" data-rv-model-tip="kraken" aria-pressed="${kActive ? 'true' : 'false'}" aria-label="${esc(kActive ? currentModelTip('Kraken') : switchModelTip('Kraken'))}">
                  ${kActive ? '<span class="rv-sw-chk" aria-hidden="true">✓</span>' : '<i class="ov-ai-dot is-kraken"></i>'}
                  ${wrapLbl('Kraken', 'Kr')}
                  ${renderTrail('kraken', kActive)}
                </button>
              `
              : '';
            const miaiBBtnHtml = (hasMiaiB || miaiBInFlight || mbActive)
              ? `
                <button type="button" class="${btnCls} is-miai is-miai-b${mbActive ? ' active' : ''}${!hasMiaiB ? ' is-pending' : ''}" data-rv-switch-model="miai-b" data-rv-model-tip="miai-b" aria-pressed="${mbActive ? 'true' : 'false'}" aria-label="${esc(mbActive ? currentModelTip('Miai B') : switchModelTip('Miai B'))}">
                  ${mbActive ? '<span class="rv-sw-chk" aria-hidden="true">✓</span>' : '<i class="ov-ai-dot is-miai is-miai-b"></i>'}
                  ${wrapLbl('Miai B', 'MB')}
                  ${renderTrail('miai-b', mbActive)}
                </button>
              `
              : '';
            const holo2BtnHtml = hasHolo2
              ? `
                <button type="button" class="${btnCls} is-holo2${hActive ? ' active' : ''}" data-rv-switch-model="holo-2" data-rv-model-tip="holo-2" aria-pressed="${hActive ? 'true' : 'false'}" aria-label="${esc(hActive ? currentModelTip('alpha-2') : switchModelTip('alpha-2'))}">
                  ${hActive ? '<span class="rv-sw-chk" aria-hidden="true">✓</span>' : '<i class="ov-ai-dot is-h"></i>'}
                  ${wrapLbl('alpha-2', 'a2')}
                  ${renderTrail('holo-2', hActive)}
                </button>
              `
              : '';
            const optDoneBtns = doneOptMods
              .filter((m) => {
                const mid = String(m.id || '').toLowerCase();
                return mid !== 'kraken' && mid !== 'miai-b' && mid !== 'holo-2' && mid !== 'alpha-2' && !mid.includes('prism');
              })
              .map((m) => {
                const mId = String(m.id || '').toLowerCase();
                const mLbl = shortModelLabel(mId) || m.label || mId;
                const mAct = curMvLow === mId;
                const mIsMiai = isMiaiModel(mId);
                const mIsPxr = mId.startsWith('pxr');
                const mIsCustom = isCustomModelVer(mId);
                const dotCls = mIsMiai
                  ? miaiToneCls(mId)
                  : mIsCustom
                    ? customToneCls(mId)
                    : (mIsPxr ? 'is-pxr' : `is-${esc(mId)}`);
                const btnKindCls = mIsMiai
                  ? `is-miai is-${esc(mId)}`
                  : mIsCustom
                    ? `is-extra ${customToneCls(mId)}`
                    : (mIsPxr ? 'is-extra is-pxr' : `is-extra is-${esc(mId)}`);
                return `
                  <button type="button" class="${btnCls} ${btnKindCls}${mAct ? ' active' : ''}" data-rv-switch-model="${esc(mId)}" data-rv-model-tip="${esc(mId)}" aria-pressed="${mAct ? 'true' : 'false'}" aria-label="${esc(mAct ? currentModelTip(mLbl) : switchModelTip(mLbl))}">
                    ${mAct ? '<span class="rv-sw-chk" aria-hidden="true">✓</span>' : `<i class="ov-ai-dot ${dotCls}"></i>`}
                    ${wrapLbl(esc(mLbl), modelAbbr2(mId))}
                    ${renderTrail(mId, mAct)}
                  </button>
                `;
              }).join('');
            const prismOrderRank = (id) => {
              const l = String(id || '').toLowerCase();
              if (l === 'epsilon-prism-v4-balance' || l === 'epsilon-prism-v4.0-balance') return 0;
              if (l === 'epsilon-prism-v4-defence' || l === 'epsilon-prism-v4.0-defence' || l === 'epsilon-prism-v4-defense') return 1;
              if (l === 'epsilon-prism-v4-attack' || l === 'epsilon-prism-v4.0-attack') return 2;
              if (l.includes('v4')) return 3;
              return 4;
            };
            const prismIdsSet = new Set();
            availModelsSet.forEach((id) => {
              if (id.includes('prism') && !id.includes('3p')) prismIdsSet.add(id);
            });
            doneOptMods.forEach((m) => {
              const id = String(m.id || '').toLowerCase();
              if (id.includes('prism') && !id.includes('3p')) prismIdsSet.add(id);
            });
            runningOptMods.forEach((m) => {
              const id = String(m.id || '').toLowerCase();
              if (id.includes('prism') && !id.includes('3p')) prismIdsSet.add(id);
            });
            if (curMvLow.includes('prism') && !curMvLow.includes('3p')) prismIdsSet.add(curMvLow);
            if (prismIdsSet.size === 0 && !isProbModel) prismIdsSet.add('epsilon-prism-v760');
            const prismBtnsHtml = Array.from(prismIdsSet)
              .sort((a, b) => prismOrderRank(a) - prismOrderRank(b))
              .map((pid) => {
                const isAct = curMvLow === pid;
                const pLbl = modelShortDisplay(pid);
                const pAbbr = modelAbbr2(pid);
                const isPend = !availModelsSet.has(pid) && !isAct;
                return `
                  <button type="button" class="${btnCls}${isAct ? ' active' : ''}${isPend ? ' is-pending' : ''}" data-rv-switch-model="${esc(pid)}" data-rv-model-tip="${esc(pid)}" aria-pressed="${isAct ? 'true' : 'false'}" aria-label="${esc(isAct ? currentModelTip(pLbl) : switchModelTip(pLbl))}">
                    ${isAct ? '<span class="rv-sw-chk" aria-hidden="true">✓</span>' : '<i class="ov-ai-dot is-p"></i>'}
                    ${wrapLbl(esc(pLbl), pAbbr)}
                    ${renderTrail(pid, isAct)}
                  </button>
                `;
              }).join('');
            return `
              ${krakenBtnHtml}
              ${miaiBBtnHtml}
              ${prismBtnsHtml}
              ${holo2BtnHtml}
              ${optDoneBtns}
            `;
          };

          const extraModelsPopHtml = (!isEmbedQuiz && optModsList.length > 0)
            ? (() => {
                const runLbl = runningOptMods.length > 0
                  ? `${shortModelLabel(runningOptMods[0].id) || runningOptMods[0].label} ${extraCopy.running}`
                  : extraCopy.btn;
                const renderOptRow = (m) => {
                  const mId = String(m.id || '').toLowerCase();
                  const mLbl = shortModelLabel(mId) || m.label || mId;
                  const mDesc = (extraCopy.desc && extraCopy.desc[mId]) || '';
                  const isDone = m.status === 'done' || availModelsSet.has(mId);
                  const isBusy = Boolean(state.extraBusyIds[mId]) || m.status === 'queued' || m.status === 'running';
                  const isCur = curMvLow === mId || (mId === 'holo-2' && curMvLow === 'alpha-2');
                  const dotCls = modelBarToneCls(mId);
                  let actHtml = '';
                  if (isCur) {
                    actHtml = `<span class="rv-ex-pill is-cur">${esc(extraCopy.active)}</span>`;
                  } else if (isDone) {
                    actHtml = `<button type="button" class="btn btn-sm rv-ex-act-btn is-view" data-rv-switch-model="${esc(mId)}">${esc(extraCopy.view)}</button>`;
                  } else if (isBusy) {
                    actHtml = `<span class="rv-ex-pill is-busy"><span class="rv-ex-spin" aria-hidden="true"></span>${esc(extraCopy.running)}</span>`;
                  } else if (!m.enabled) {
                    actHtml = `<span class="rv-ex-pill is-off">${esc(extraCopy.offline)}</span>`;
                  } else {
                    actHtml = `<button type="button" class="btn btn-solid btn-sm rv-ex-act-btn" data-rv-req-extra="${esc(mId)}">${esc(extraCopy.run)}</button>`;
                  }
                  return `
                    <div class="rv-ex-row${isCur ? ' is-cur' : ''}">
                      <div class="rv-ex-info">
                        <div class="rv-ex-name"><i class="ov-ai-dot ${dotCls}"></i><strong>${esc(mLbl)}</strong></div>
                        <span class="rv-ex-desc">${esc(mDesc)}</span>
                      </div>
                      <div class="rv-ex-act">${actHtml}</div>
                    </div>
                  `;
                };
                const kaiOrder = ['kraken', 'orca', 'neptune', 'holo-2'];
                const kaiMods = optModsList
                  .filter((m) => kaiOrder.includes(String(m.id || '').toLowerCase()))
                  .sort((a, b) => kaiOrder.indexOf(String(a.id || '').toLowerCase()) - kaiOrder.indexOf(String(b.id || '').toLowerCase()));
                const miaiMods = optModsList.filter((m) => isMiaiModel(String(m.id || '').toLowerCase()));
                const otherOptMods = optModsList.filter((m) => {
                  const lid = String(m.id || '').toLowerCase();
                  return !kaiOrder.includes(lid) && !isMiaiModel(lid);
                });
                const groupsHtml = [
                  kaiMods.length
                    ? `<div class="rv-ex-group">
                        <div class="rv-ex-group-head">
                          <span class="rv-ex-group-title">${esc(extraCopy.kaiTitle || 'KAI')}</span>
                          <span class="rv-ex-group-sub">${esc(extraCopy.kaiNote || '')}</span>
                        </div>
                        <div class="rv-extra-pop-list">${kaiMods.map(renderOptRow).join('')}</div>
                      </div>`
                    : '',
                  miaiMods.length
                    ? `<div class="rv-ex-group">
                        <div class="rv-ex-group-head">
                          <span class="rv-ex-group-title">${esc(extraCopy.miaiTitle || 'Miai')}</span>
                          <span class="rv-ex-group-sub">${esc(rev.mode === '3p' ? (extraCopy.miaiNote3p || '') : (extraCopy.miaiNote || ''))}</span>
                        </div>
                        <div class="rv-extra-pop-list">${miaiMods.map(renderOptRow).join('')}</div>
                      </div>`
                    : '',
                  otherOptMods.length
                    ? `<div class="rv-extra-pop-list">${otherOptMods.map(renderOptRow).join('')}</div>`
                    : '',
                ].filter(Boolean).join('');
                return `
                  <div class="rv-extra-wrap" id="rv-extra-wrap">
                    <button type="button" class="rv-extra-trigger${runningOptMods.length > 0 ? ' is-running' : ''}${state.extraPopOpen ? ' is-open' : ''}" id="rv-extra-model-btn" aria-expanded="${state.extraPopOpen ? 'true' : 'false'}" title="${esc(runLbl)}" aria-label="${esc(runLbl)}">
                      ${runningOptMods.length > 0 ? '<span class="rv-ex-spin" aria-hidden="true"></span>' : '<span class="rv-ex-plus" aria-hidden="true">+</span>'}
                      <span class="rv-ex-lbl">${esc(runLbl)}</span>
                    </button>
                    <div class="rv-extra-pop${state.extraPopOpen ? '' : ' hidden'}" id="rv-extra-pop" role="dialog" aria-label="${esc(extraCopy.title)}">
                      <div class="rv-extra-pop-head">
                        <strong>${esc(extraCopy.title)}</strong>
                      </div>
                      ${groupsHtml}
                    </div>
                  </div>
                `;
              })()
            : '';

          const viewerModelSwitchHtml = `<div class="rv-model-switch" role="group" aria-label="${esc(vtx.ariaAiModel)}">
                ${renderModelSwitchBtns('rv-model-btn', { fullPrism: true, responsiveShort: true })}
              </div>${extraModelsPopHtml}`;
          const dockModelToggleHtml = `<div class="rv-dock-model-row">
                <span class="rv-dock-model-lbl">${esc(modelSwitchLbl)}</span>
                <div class="rv-dock-model-bar" role="group" aria-label="${esc(vtx.ariaAiModelSwitch)}">
                  ${renderModelSwitchBtns('rv-dock-model-btn', { showGrade: true })}
                  ${!isEmbedQuiz && optModsList.length > 0 && doneOptMods.length < optModsList.length ? `<button type="button" class="rv-dock-model-btn is-extra-add" data-rv-open-extra="1">+ ${esc(extraCopy.btn)}</button>` : ''}
                </div>
              </div>`;

          const seatAiHref = seatInfo.tracked_key
            ? withLangPath(`/player/${encodeURIComponent(seatInfo.tracked_key)}/${rev.mode}/ai`)
            : '';
          const seatAiBtnHtml = seatAiHref
            ? `<a class="rv-player-ai-btn" href="${esc(seatAiHref)}" data-spa-player="${esc(seatInfo.tracked_key)}" data-spa-mode="${esc(rev.mode)}" data-spa-tab="ai" title="${esc(vtx.aiStatsTip(seatInfo.display_name))}">${esc(vtx.aiStatsBtn)}</a>`
            : '';

          const seatWinds = WINDS[lang] || WINDS.ko;
          const mySeatObj = (rev.seats || [])[state.seat] || seatInfo || {};
          const myModelRatingRows = (() => {
            const rows = [];
            const seenMv = new Set();
            const addRow = (mv, sObj, isCur) => {
              if (!sObj || seenMv.has(mv)) return;
              seenMv.add(mv);
              const mvLow = String(mv || '').toLowerCase();
              const mLbl = mvLow.includes('prism')
                ? 'Prism'
                : (shortModelLabel(mv) || mv);
              rows.push(`
                <button type="button" class="rv-rpop-row${isCur ? ' is-active' : ' is-clickable'}"${!isCur ? ` data-rv-switch-model="${esc(mv)}" title="${esc(t4(`${mLbl} 복기 화면으로 전환`, `${mLbl} の検討画面に切り替え`, `Switch to ${mLbl} review`, `切換至 ${mLbl} 檢討畫面`))}"` : ''}>
                  <span class="rv-rpop-name">
                    <strong title="${esc(sObj.display_name || '')}">${esc(mLbl)}</strong>
                    ${isCur ? `<span class="rv-rpop-pov">${esc(sObj.display_name || vtx.povBadge)}</span>` : '<span class="rv-rpop-sw" aria-hidden="true">⇄</span>'}
                  </span>
                  <span class="rv-rpop-metrics">
                    ${sObj.grade ? renderGradeBadge(sObj.grade, { size: 'xs' }) : ''}
                    <span class="rv-rpop-rating">${sObj.rating != null ? Number(sObj.rating).toFixed(1) : '-'}</span>
                    ${renderBadRatePill(sObj.bad_move_rate, { count: sObj.bad_moves || 0, showLabel: true })}
                    ${isCur && hasConsensus && consensus.bySeat[state.seat] ? `<span class="rv-rpop-common" title="${esc(consensusTipTxt)}">${esc(cTx.commonBadge)} <strong>${fmtPct(consensus.bySeat[state.seat].rate)}</strong></span>` : ''}
                    <span class="rv-rpop-sub">${esc(vtx.matchRateShort)} ${fmtPct(sObj.match_rate)}</span>
                  </span>
                </button>
              `);
            };
            addRow(rev.model_version, mySeatObj, true);
            if (state.otherReview && Array.isArray(state.otherReview.seats) && state.otherModelVersion) {
              addRow(state.otherModelVersion, state.otherReview.seats[state.seat], false);
            }
            if (state.companionReviews && typeof state.companionReviews === 'object') {
              Object.keys(state.companionReviews).forEach((mv) => {
                const cr = state.companionReviews[mv];
                if (cr && Array.isArray(cr.seats)) addRow(mv, cr.seats[state.seat], false);
              });
            }
            return rows.join('');
          })();
          const ratingsPopRowsHtml = myModelRatingRows;
          const myHeadRateTxt = mySeatObj && mySeatObj.rating != null ? ` ${Number(mySeatObj.rating).toFixed(1)}` : '';
          const allRatingsHtml = `
            <div class="rv-ratings-wrap" id="rv-ratings-wrap">
              <button type="button" class="rv-ratings-btn" id="rv-ratings-btn" aria-expanded="${state.ratingsPopOpen ? 'true' : 'false'}" aria-controls="rv-ratings-pop">
                ${mySeatObj && mySeatObj.grade ? renderGradeBadge(mySeatObj.grade, { size: 'xs' }) : ''}
                <span>${esc(vtx.allRatingsBtn)}${esc(myHeadRateTxt)}</span>
                <span class="rv-ratings-caret" aria-hidden="true">▾</span>
              </button>
              <div class="rv-ratings-pop${state.ratingsPopOpen ? '' : ' hidden'}" id="rv-ratings-pop" role="dialog" aria-label="${esc(vtx.allRatingsTitle)}">
                <div class="rv-rpop-head">
                  <strong>${esc(vtx.allRatingsTitle)}</strong>
                  <span class="muted">${esc(mySeatObj.display_name || vtx.allRatingsHint)}</span>
                </div>
                <div class="rv-rpop-list">${ratingsPopRowsHtml}</div>
              </div>
            </div>
          `;

          // Compact Kyoku Ledger Popover (per-round score deltas + worst move / deal-in jump marks)
          const ledgerSeats = pnum === 3
            ? [
                { idx: state.seat, lbl: vtx.seatMeCol, isMe: true },
                { idx: (state.seat + 1) % 3, lbl: relSeatLabel((state.seat + 1) % 3, state.seat, pnum, lang), isMe: false },
                { idx: (state.seat + 2) % 3, lbl: relSeatLabel((state.seat + 2) % 3, state.seat, pnum, lang), isMe: false },
              ]
            : [
                { idx: state.seat, lbl: vtx.seatMeCol, isMe: true },
                { idx: (state.seat + 1) % 4, lbl: vtx.seatShimo, isMe: false },
                { idx: (state.seat + 2) % 4, lbl: vtx.seatToimen, isMe: false },
                { idx: (state.seat + 3) % 4, lbl: vtx.seatKami, isMe: false },
              ];
          const initDefScore = pnum === 3 ? 35000 : 25000;
          const computeRoundNetDeltas = (rIdx) => {
            const r = rounds[rIdx] || {};
            const curSc = Array.isArray(r.scores) && r.scores.length >= pnum
              ? r.scores.slice(0, pnum).map((x) => Number(x || 0))
              : Array(pnum).fill(initDefScore);
            const nxt = rounds[rIdx + 1];
            if (nxt && Array.isArray(nxt.scores) && nxt.scores.length >= pnum) {
              return curSc.map((sc, s) => Number(nxt.scores[s] || 0) - sc);
            }
            const deltas = Array(pnum).fill(0);
            const evs = Array.isArray(r.events) ? r.events : [];
            const horas = evs.filter((e) => e && e.type === 'hora');
            const ryu = evs.find((e) => e && e.type === 'ryukyoku');
            if (horas.length) {
              horas.forEach((h) => {
                const hd = Array.isArray(h.deltas) ? h.deltas : [];
                for (let s = 0; s < pnum; s++) deltas[s] += Number(hd[s] || 0);
              });
            } else if (ryu && Array.isArray(ryu.deltas)) {
              for (let s = 0; s < pnum; s++) deltas[s] += Number(ryu.deltas[s] || 0);
            } else if (Array.isArray(r.outcome) && Array.isArray(r.outcome[1])) {
              for (let s = 0; s < pnum; s++) deltas[s] += Number(r.outcome[1][s] || 0);
            }
            return deltas;
          };
          const fmtLedgerDelta = (v) => (v > 0 ? `+${v.toLocaleString()}` : (v < 0 ? v.toLocaleString() : '0'));
          const ledgerDeltaCls = (v) => {
            if (v >= 8000) return 'is-big-win';
            if (v > 0) return 'is-win';
            if (v <= -8000) return 'is-big-loss';
            if (v < 0) return 'is-loss';
            return 'is-zero';
          };

          const kyokuPopRowsHtml = rounds.map((r, rIdx) => {
            const sDecs = (r.decisions || []).filter((d) => Number(d.seat) === state.seat);
            let worstRank = 0; // 3=major/critical, 2=bad, 1=minor
            let worstDIdx = -1;
            let worstLoss = -1;
            let dealInDIdx = -1;
            let dealInAiAlso = false;
            sDecs.forEach((d, dIdx) => {
              const sv = String(d.severity || 'match');
              const rk = (sv === 'major' || sv === 'critical') ? 3 : (sv === 'bad' ? 2 : (sv === 'minor' ? 1 : 0));
              const ls = unifiedLossScore(d.norm_loss, d.ev_loss, primaryLossOpts) ?? Number(d.ev_loss || 0);
              if (rk > worstRank || (rk === worstRank && rk > 0 && ls > worstLoss)) {
                worstRank = rk;
                worstLoss = ls;
                worstDIdx = dIdx;
              }
              if (d.led_to_deal_in) {
                dealInDIdx = dIdx;
                dealInAiAlso = sv === 'match' || Number(d.actual_rank || 0) === 1 || String(d.actual || '') === String(d.best || '');
              }
            });
            let marksHtml = '';
            if (worstRank > 0 && worstDIdx >= 0) {
              const sym = worstRank === 3 ? '??' : (worstRank === 2 ? '?' : '?!');
              const mCls = worstRank === 3 ? 'is-blunder' : (worstRank === 2 ? 'is-mistake' : 'is-inacc');
              const sevName = severityLabel(worstRank === 3 ? 'major' : (worstRank === 2 ? 'bad' : 'minor'), lang);
              marksHtml += `<button type="button" class="rv-kpop-mark ${mCls}" data-rv-jump-r="${rIdx}" data-rv-jump-d="${worstDIdx}" title="${esc(vtx.kyokuMarkTip(sevName))}">${sym}</button>`;
            }
            if (dealInDIdx >= 0) {
              const dCls = dealInAiAlso ? 'is-deal-ai' : 'is-deal-avoid';
              const dTip = dealInAiAlso ? vtx.kyokuDealInAiAlso : vtx.kyokuDealInAvoid;
              marksHtml += `<button type="button" class="rv-kpop-deal ${dCls}" data-rv-jump-r="${rIdx}" data-rv-jump-d="${dealInDIdx}" title="${esc(dTip)}" aria-label="${esc(dTip)}"></button>`;
            }
            const netDeltas = computeRoundNetDeltas(rIdx);
            const cellsHtml = ledgerSeats.map((ls) => {
              const dv = netDeltas[ls.idx] || 0;
              return `<td class="rv-kpop-num ${ledgerDeltaCls(dv)}${ls.isMe ? ' is-me-col' : ''}">${esc(fmtLedgerDelta(dv))}</td>`;
            }).join('');
            return `
              <tr class="rv-kpop-row${rIdx === state.roundIdx ? ' is-current' : ''}" data-rv-round="${rIdx}">
                <td class="rv-kpop-rnd">${esc(fmtRoundTitle(r.round_no, r.honba, lang))}</td>
                <td class="rv-kpop-marks">${marksHtml}</td>
                ${cellsHtml}
              </tr>
            `;
          }).join('');

          let finalScores = Array(pnum).fill(initDefScore);
          if (rounds.length > 0) {
            const lastIdx = rounds.length - 1;
            const lastR = rounds[lastIdx] || {};
            const lastBase = Array.isArray(lastR.scores) && lastR.scores.length >= pnum
              ? lastR.scores.slice(0, pnum).map((x) => Number(x || 0))
              : Array(pnum).fill(initDefScore);
            const lastDeltas = computeRoundNetDeltas(lastIdx);
            finalScores = lastBase.map((sc, s) => sc + (lastDeltas[s] || 0));
          }
          const kyokuFinalCellsHtml = ledgerSeats.map((ls) => (
            `<td class="rv-kpop-num${ls.isMe ? ' is-me-col' : ''}">${esc(Number(finalScores[ls.idx] || 0).toLocaleString())}</td>`
          )).join('');
          const kyokuHeadColsHtml = ledgerSeats.map((ls) => {
            const sObj = (rev.seats || [])[ls.idx] || {};
            return `<th class="${ls.isMe ? 'is-me-col' : ''}" title="${esc(sObj.display_name || ls.lbl)}">${esc(ls.lbl)}</th>`;
          }).join('');

          const kyokuLedgerBtnHtml = rounds.length > 0
            ? `<div class="rv-ratings-wrap" id="rv-ledger-wrap">
                <button type="button" class="rv-ratings-btn" id="rv-ledger-btn" aria-expanded="${state.ledgerPopOpen ? 'true' : 'false'}" aria-controls="rv-ledger-pop">
                  <span>${esc(vtx.kyokuLedgerBtn)}</span>
                  <span class="rv-ratings-caret" aria-hidden="true">▾</span>
                </button>
                <div class="rv-ratings-pop rv-kpop${state.ledgerPopOpen ? '' : ' hidden'}" id="rv-ledger-pop" role="dialog" aria-label="${esc(vtx.kyokuLedgerTitle)}">
                  <div class="rv-rpop-head">
                    <strong>${esc(vtx.kyokuLedgerTitle)}</strong>
                    <span class="muted">${esc(vtx.kyokuLedgerHint)}</span>
                  </div>
                  <div class="rv-kpop-scroll">
                    <table class="rv-kpop-tbl">
                      <thead>
                        <tr>
                          <th class="rv-kpop-rnd">${esc(vtx.kyokuColRound)}</th>
                          <th class="rv-kpop-marks" title="${esc(vtx.kyokuLegend)}">${esc(vtx.kyokuColMark)}</th>
                          ${kyokuHeadColsHtml}
                        </tr>
                      </thead>
                      <tbody>
                        ${kyokuPopRowsHtml}
                        <tr class="rv-kpop-final" data-rv-open-game-end="1" role="button" tabindex="0" title="${esc(vtx.resGameEndBtn)}">
                          <td class="rv-kpop-rnd">${esc(vtx.kyokuFinalRow)}<span class="rv-kpop-final-go" aria-hidden="true">›</span></td>
                          <td class="rv-kpop-marks"></td>
                          ${kyokuFinalCellsHtml}
                        </tr>
                      </tbody>
                    </table>
                  </div>
                  <div class="rv-kpop-legend muted">${esc(vtx.kyokuLegend)}</div>
                </div>
              </div>`
            : '';

          const helpRowsHtml = vtx.helpRows(pnum)
            .map(([k, v]) => `<div class="rv-help-row"><b>${esc(k)}</b><span>${esc(v)}</span></div>`)
            .join('');

          const roundResultModalHtml = (() => {
            if (!state.showRoundResult || !rnd) return '';
            const evs = roundEvents(state.roundIdx);
            const outIdx = findOutcomeStartIdx(evs);
            const preBoard = reconstructBoardAtEvent(rnd, outIdx, pnum);
            const outcome = Array.isArray(rnd.outcome) ? rnd.outcome : [];
            const outcomeKind = String(outcome[0] || '');
            const oyaSeat = Number(rnd.oya || 0);
            const startSc = Array.isArray(rnd.scores) && rnd.scores.length >= pnum
              ? rnd.scores.slice(0, pnum).map((x) => Number(x || 0))
              : Array(pnum).fill(initDefScore);
            const netDeltas = computeRoundNetDeltas(state.roundIdx);
            const afterSc = startSc.map((sc, s) => sc + (netDeltas[s] || 0));
            const seatNameOf = (s) => ((rev.seats || [])[s]?.display_name || `P${s + 1}`);
            const roundWindOf = (s) => seatWinds[((s - oyaSeat) % pnum + pnum) % pnum] || '';

            const winners = [];
            if (outcomeKind === '和了') {
              for (let i = 1; i + 1 < outcome.length; i += 2) {
                const wd = Array.isArray(outcome[i]) ? outcome[i] : [];
                const dt = Array.isArray(outcome[i + 1]) ? outcome[i + 1] : [];
                if (dt.length >= 2) {
                  const ws = Number(dt[0]);
                  const ps = Number(dt[1]);
                  winners.push({
                    wSeat: ws,
                    pSeat: ps,
                    isTsumo: ws === ps,
                    deltas: wd,
                    scoreDesc: String(dt[3] || ''),
                    yakuRaw: dt.slice(4),
                  });
                }
              }
            }
            if (winners.length === 0) {
              evs.filter((e) => e && e.type === 'hora').forEach((h) => {
                const ws = Number(h.actor ?? 0);
                const ps = h.target != null ? Number(h.target) : ws;
                winners.push({
                  wSeat: ws,
                  pSeat: ps,
                  isTsumo: ws === ps,
                  deltas: Array.isArray(h.deltas) ? h.deltas : [],
                  scoreDesc: '',
                  yakuRaw: [],
                });
              });
            }

            const isWin = winners.length > 0;
            const badgeTone = isWin ? (winners.length > 1 ? 'is-multi' : 'is-win') : 'is-draw';
            const badgeLabel = isWin
              ? (winners.length >= 3 ? vtx.resTripleRon : (winners.length === 2 ? vtx.resDoubleRon : vtx.resWinTitle))
              : translateDrawLabel(outcomeKind, lang);

            const findRonTile = (pSeat) => {
              for (let i = Math.min(evs.length, outIdx) - 1; i >= 0; i--) {
                const e = evs[i];
                if (!e) continue;
                if (Number(e.actor) === pSeat && (e.type === 'dahai' || e.type === 'kakan' || e.type === 'nukidora' || e.type === 'kita') && e.pai) {
                  return e.pai;
                }
                if (Number(e.actor) === pSeat && e.type === 'ankan' && Array.isArray(e.consumed) && e.consumed[0]) {
                  return e.consumed[0];
                }
              }
              for (let i = Math.min(evs.length, outIdx) - 1; i >= 0; i--) {
                const e = evs[i];
                if (e && e.type === 'dahai' && e.pai) return e.pai;
              }
              return '';
            };

            const doraStripHtml = preBoard && preBoard.dora && preBoard.dora.length
              ? `<div class="rv-res-dora"><span class="muted">${esc(vtx.resDoraLbl)}</span>${preBoard.dora.map((d) => renderTile(d, { size: 'xs' })).join('')}</div>`
              : '';

            let bodyCardsHtml = '';
            if (isWin) {
              bodyCardsHtml = winners.map((w) => {
                const winTile = w.isTsumo ? (preBoard?.drawn?.[w.wSeat] || '') : findRonTile(w.pSeat);
                let conc = preBoard && preBoard.hands && preBoard.hands[w.wSeat] ? [...preBoard.hands[w.wSeat]] : [];
                if (w.isTsumo && winTile) {
                  const rmIdx = conc.indexOf(winTile);
                  if (rmIdx >= 0) conc.splice(rmIdx, 1);
                }
                conc = sortTiles(conc);
                const meldsHtml = preBoard && preBoard.melds && preBoard.melds[w.wSeat]?.length
                  ? `<span class="rv-res-melds">${renderMeldsHtml(preBoard.melds[w.wSeat], 'xs')}</span>`
                  : '';
                const kCnt = Number(preBoard?.kita?.[w.wSeat] || 0);
                const kitaBadge = kCnt > 0
                  ? `<span class="rv-res-kita">${renderTile('N', { size: 'xs' })}<b>×${kCnt}</b></span>`
                  : '';
                const methodTxt = w.isTsumo
                  ? vtx.resTsumo
                  : `${vtx.resRon} ← ${seatNameOf(w.pSeat)}`;
                const gainVal = Number((w.deltas && w.deltas[w.wSeat]) ?? netDeltas[w.wSeat] ?? 0);
                const scoreTxt = translateScoreDesc(w.scoreDesc, lang);
                const yakuParsed = (w.yakuRaw || []).map((y) => parseYakuEntry(y, lang)).filter((y) => y.name);
                const yakuHtml = yakuParsed.length
                  ? `<ul class="rv-res-yaku">${yakuParsed.map((y) => `<li class="${y.isYakuman ? 'is-yakuman' : ''}"><span>${esc(y.name)}</span>${y.val ? `<strong>${esc(y.val)}</strong>` : ''}</li>`).join('')}</ul>`
                  : '';
                return `
                  <div class="rv-res-card is-winner${w.wSeat === state.seat ? ' is-pov' : ''}">
                    <div class="rv-res-who-row">
                      <div class="rv-res-who-l">
                        <span class="rv-res-wind">${esc(roundWindOf(w.wSeat))}</span>
                        <strong class="rv-res-name">${esc(seatNameOf(w.wSeat))}</strong>
                        ${w.wSeat === state.seat ? `<span class="rv-rpop-pov">${esc(vtx.povBadge)}</span>` : ''}
                        <span class="rv-res-method ${w.isTsumo ? 'is-tsumo' : 'is-ron'}">${esc(methodTxt)}</span>
                      </div>
                      <div class="rv-res-total-pill">
                        ${scoreTxt ? `<span class="rv-res-sdesc">${esc(scoreTxt)}</span>` : ''}
                        ${gainVal > 0 ? `<strong class="rv-res-gain">+${gainVal.toLocaleString()}</strong>` : ''}
                      </div>
                    </div>
                    <div class="rv-res-hand-row">
                      <div class="rv-res-conc">${conc.map((t) => renderTile(t, { size: 'sm' })).join('')}</div>
                      ${winTile ? `<span class="rv-res-win-tile" title="${esc(w.isTsumo ? vtx.resTsumo : vtx.resRon)}">${renderTile(winTile, { size: 'sm' })}</span>` : ''}
                      ${meldsHtml}
                      ${kitaBadge}
                    </div>
                    ${yakuHtml}
                  </div>
                `;
              }).join('');
            } else {
              const ryuEv = evs.find((e) => e && e.type === 'ryukyoku');
              const ryuDeltas = (ryuEv && Array.isArray(ryuEv.deltas) && ryuEv.deltas.length >= pnum)
                ? ryuEv.deltas.map((x) => Number(x || 0))
                : (Array.isArray(outcome[1]) ? outcome[1].map((x) => Number(x || 0)) : netDeltas);
              const tenpaiSeats = [];
              if (outcomeKind === '全員聴牌') {
                for (let s = 0; s < pnum; s++) tenpaiSeats.push(s);
              } else if (outcomeKind === '流局' || outcomeKind === '流し満貫' || !outcomeKind) {
                for (let s = 0; s < pnum; s++) {
                  if ((ryuDeltas[s] || 0) > 0) tenpaiSeats.push(s);
                }
              }
              const tenpaiRowsHtml = tenpaiSeats.map((s) => {
                const conc = sortTiles(preBoard?.hands?.[s] || []);
                const mHtml = preBoard?.melds?.[s]?.length
                  ? `<span class="rv-res-melds">${renderMeldsHtml(preBoard.melds[s], 'xs')}</span>`
                  : '';
                return `
                  <div class="rv-res-tenpai-item">
                    <div class="rv-res-who-l" style="margin-bottom:4px;">
                      <span class="rv-res-wind">${esc(roundWindOf(s))}</span>
                      <strong class="rv-res-name">${esc(seatNameOf(s))}</strong>
                      ${s === state.seat ? `<span class="rv-rpop-pov">${esc(vtx.povBadge)}</span>` : ''}
                      <span class="rv-res-method is-tenpai">${esc(vtx.resTenpai)}</span>
                    </div>
                    <div class="rv-res-hand-row">
                      <div class="rv-res-conc">${conc.map((t) => renderTile(t, { size: 'xs' })).join('')}</div>
                      ${mHtml}
                    </div>
                  </div>
                `;
              }).join('');
              bodyCardsHtml = `
                <div class="rv-res-card is-draw-card">
                  <div class="rv-res-draw-banner">${esc(badgeLabel)}</div>
                  ${tenpaiRowsHtml ? `<div class="rv-res-tenpai-list">${tenpaiRowsHtml}</div>` : ''}
                </div>
              `;
            }

            const scoreRowsHtml = Array.from({ length: pnum }, (_, s) => {
              const d = netDeltas[s] || 0;
              const dCls = d > 0 ? 'is-pos' : (d < 0 ? 'is-neg' : 'is-zero');
              const dTxt = d > 0 ? `+${d.toLocaleString()}` : (d < 0 ? d.toLocaleString() : '0');
              return `
                <tr class="${s === state.seat ? 'is-pov' : ''}">
                  <td class="rv-res-sc-who">
                    <div class="rv-res-sc-who-in">
                      <span class="rv-res-wind">${esc(roundWindOf(s))}</span>
                      <span class="rv-res-sc-name">${esc(seatNameOf(s))}</span>
                      ${s === state.seat ? `<span class="rv-rpop-pov">${esc(vtx.povBadge)}</span>` : ''}
                    </div>
                  </td>
                  <td class="rv-res-sc-num muted">${startSc[s].toLocaleString()}</td>
                  <td class="rv-res-sc-delta ${dCls}">${dTxt}</td>
                  <td class="rv-res-sc-after"><strong>${afterSc[s].toLocaleString()}</strong></td>
                </tr>
              `;
            }).join('');

            const hasNextRound = state.roundIdx + 1 < rounds.length;
            return `
              <div class="rv-ov-backdrop rv-res-backdrop" id="rv-result-modal" role="dialog" aria-modal="true" aria-label="${esc(rTitle)} ${esc(badgeLabel)}">
                <div class="rv-ov-dialog rv-res-dialog">
                  <div class="rv-ov-head rv-res-head">
                    <div class="rv-ov-head-l">
                      <span class="rv-res-badge ${badgeTone}">${esc(badgeLabel)}</span>
                      <strong>${esc(rTitle)}</strong>
                      ${doraStripHtml}
                    </div>
                    <button type="button" class="rv-ov-close" id="rv-res-close" aria-label="${esc(vtx.closeModal)}" title="${esc(vtx.closeModal)}">×</button>
                  </div>
                  <div class="rv-res-body">
                    ${bodyCardsHtml}
                    <div class="rv-res-scores-wrap">
                      <table class="rv-res-scores">
                        <thead>
                          <tr>
                            <th>${esc(vtx.thPlayer)}</th>
                            <th>${esc(vtx.resBeforeCol)}</th>
                            <th>${esc(vtx.resDeltaCol)}</th>
                            <th>${esc(vtx.resAfterCol)}</th>
                          </tr>
                        </thead>
                        <tbody>${scoreRowsHtml}</tbody>
                      </table>
                    </div>
                  </div>
                  <div class="rv-res-actions">
                    <button type="button" class="rv-res-btn is-back" id="rv-res-prev">◀ ${esc(vtx.resBackBtn)}</button>
                    <button type="button" class="rv-res-btn is-next" id="rv-res-next">${esc(hasNextRound ? `${vtx.resNextRoundBtn} ▶` : `${vtx.resGameEndBtn} ▶`)}</button>
                  </div>
                </div>
              </div>
            `;
          })();

          // Miai Defense/Attack side panels & Luck/Skill summary report
          const MIAI_TIERS = [1000, 2000, 4000, 8000, 12000, 18000];
          const MIAI_HIST_UNIT = 10000;
          const MIAI_DEF_FULL = 0.15;
          const MIAI_ATK_FULL = 0.30;
          const miaiBotCode = (() => {
            const m = /-(a|b|c|h)(?:$|[^a-z])/i.exec(String(rev.model_version || ''));
            return m ? m[1].toUpperCase() : 'B';
          })();
          const miaiScoring = (() => {
            const key = pnum === 3 ? '3' : '4';
            const weights = {
              '3': { A: [12, 6, 1], B: [8, 8, 1], C: [6, 12, 1] },
              '4': { A: [9, 3, 3, 1], B: [6, 6, 6, 1], C: [3, 3, 9, 1], H: [3, 3, 9, 1] },
            };
            const places = {
              '3': { A: [50, -10, -40], B: [40, 0, -40], C: [40, 10, -50] },
              '4': { A: [48.75, 3.75, -11.25, -41.25], B: [45, 15, -15, -45], C: [41.25, 11.25, -3.75, -48.75], H: [41.25, 11.25, -3.75, -48.75] },
            };
            const w = (weights[key] && weights[key][miaiBotCode]) || (pnum === 3 ? [8, 8, 1] : [6, 6, 6, 1]);
            const raw = w[pnum - 1];
            const unit = (pnum === 3 ? 17500 : 12500) / raw;
            const norm = pnum === 3 ? 2.0 : 1.5;
            const total = w.reduce((a, b) => a + b, 0);
            const pointsPerPt = pnum === 3 ? 10500 : 10000;
            const startPoints = pnum === 3 ? 35000 : 25000;
            const ptPerUnit = (unit * total) / (norm * pointsPerPt);
            const placePoints = (places[key] && places[key][miaiBotCode]) || (pnum === 3 ? [40, 0, -40] : [45, 15, -15, -45]);
            return { placePoints, pointsPerPt, startPoints, ptPerUnit };
          })();

          const miaiFmtPct = (p) => {
            const v = Math.max(0, Number(p || 0));
            if (v <= 0) return '0%';
            if (v < 0.01) return '<1%';
            return `${Math.round(v * 100)}%`;
          };
          const miaiBarH = (p, full) => Math.min(100, Math.max(0, (Number(p || 0) / full) * 100)).toFixed(1);
          const miaiShortActionHtml = (act) => {
            const s = String(act || '');
            if (!s || s === 'skip' || s === 'none') return `<span class="miai-od-verb">${esc(t4('패스', 'パス', 'Pass', '跳過'))}</span>`;
            if (s === 'tsumo') return `<span class="miai-od-verb">${esc(vtx.tsumo)}</span>`;
            if (s === 'ron') return `<span class="miai-od-verb">${esc(vtx.ron)}</span>`;
            if (s === 'kita') return `<span class="miai-od-head-pair"><span>${esc(t4('북', '北', 'Kita', '北'))}</span>${renderTile('N', { size: 'sm' })}</span>`;
            if (s === 'riichi' || s === 'reach') return `<span class="miai-od-verb is-riichi">${esc(vtx.riichi)}</span>`;
            if (s.startsWith('riichi:') || s.startsWith('reach:')) {
              const p = s.startsWith('riichi:') ? s.slice(7) : s.slice(6);
              return `<span class="miai-od-head-pair"><span class="miai-od-verb is-riichi">${esc(vtx.riichi)}</span>${renderTile(p, { size: 'sm' })}</span>`;
            }
            if (s.startsWith('chi:') || s.startsWith('pon:') || s.startsWith('kan:') || s.startsWith('daiminkan:') || s.startsWith('ankan:') || s.startsWith('kakan:')) {
              const [kind, rest] = s.split(':');
              const kLbl = kind === 'chi' ? t4('치', 'チー', 'Chi', '吃') : (kind === 'pon' ? t4('퐁', 'ポン', 'Pon', '碰') : t4('깡', 'カン', 'Kan', '槓'));
              const firstTile = (rest || '').match(/^(?:5[mps]r|[1-9][mps]|[ESWNPFC])/);
              return `<span class="miai-od-head-pair"><span class="miai-od-verb">${esc(kLbl)}</span>${firstTile ? renderTile(firstTile[0], { size: 'sm' }) : ''}</span>`;
            }
            return renderTile(s, { size: 'sm' });
          };
          const miaiActionPlainLbl = (act) => {
            const s = String(act || '');
            if (s === 'skip' || s === 'none') return t4('패스', 'パス', 'Pass', '跳過');
            if (s === 'riichi' || s === 'reach') return vtx.riichi;
            if (s.startsWith('riichi:')) return `${vtx.riichi} ${s.slice(7)}`;
            if (s.startsWith('reach:')) return `${vtx.riichi} ${s.slice(6)}`;
            return s;
          };

          const miaiActiveDefense = (er && er.miai_defense) || (curDec && curDec.miai_defense) || null;
          const miaiActiveCands = (er && Array.isArray(er.candidates) ? er.candidates : (curDec && Array.isArray(curDec.candidates) ? curDec.candidates : []));
          const miaiHasOutcome18 = miaiActiveCands.some((c) => Array.isArray(c.outcome18) && c.outcome18.length >= 18);
          const miaiNeedsReanalyze = Boolean(
            isMiaiCur && curDec && !miaiActiveDefense && !miaiHasOutcome18 &&
            !rounds.some((r) => (r.decisions || []).some((d) => d.miai_defense || (d.candidates || []).some((c) => Array.isArray(c.outcome18) && c.outcome18.length >= 18)))
          );
          const hasMiaiFeature = Boolean(isMiaiCur && !hideAnswer && !isEmbedQuiz);
          const showMiaiWingDef = Boolean(hasMiaiFeature && !isUiMinimal && state.miaiDefenceOn);
          const showMiaiWingAtk = Boolean(hasMiaiFeature && !isUiMinimal && state.miaiAttackOn);
          const showMiaiPanels = showMiaiWingDef || showMiaiWingAtk;
          const miaiZoomPayloadMap = new Map();

          const defLblText = t4('수비', '守備', 'Defence', '防守');
          const atkLblText = t4('공격', '攻撃', 'Attack', '進攻');

          const buildMiaiDefTableHtml = (forceRows) => {
            // Match physical table seating left-to-right: Kamicha (left), Toimen (across), Shimocha (right)
            const defCols = [
              { pos: 3, lbl: vtx.seatKami, oppIdx: null },
              { pos: 2, lbl: vtx.seatToimen, oppIdx: null },
              { pos: 1, lbl: vtx.seatShimo, oppIdx: null },
            ];
            for (let i = 0; i < pnum - 1; i++) {
              const oppSeat = (state.seat + i + 1) % pnum;
              const rel4 = (oppSeat - state.seat + 4) % 4;
              const col = defCols.find((c) => c.pos === rel4);
              if (col) col.oppIdx = i;
            }
            const dealAllLbl = t4('전체 방총', '全体放銃', 'Any deal-in', '整體放銃');
            const handTilesUniq = [];
            const seenT = new Set();
            if (miaiActiveDefense) {
              for (const t of Object.keys(miaiActiveDefense)) {
                if (!seenT.has(t)) { seenT.add(t); handTilesUniq.push(t); }
              }
            }
            const candProbByTile = new Map();
            const bestAct = miaiActiveCands[0]?.action || '';
            const actualAct = (!er && curDec) ? String(curDec.actual || '') : '';
            miaiActiveCands.forEach((c) => {
              const a = String(c.action || '');
              const t = a.startsWith('riichi:') ? a.slice(7) : a;
              candProbByTile.set(t, Math.max(candProbByTile.get(t) || 0, Number(c.prob || 0)));
            });
            const defRows = handTilesUniq.map((tile) => {
              const oppArr = miaiActiveDefense[tile] || [];
              const groups = defCols.map((col) => {
                if (col.oppIdx === null || !Array.isArray(oppArr[col.oppIdx])) return null;
                return oppArr[col.oppIdx].slice(0, 6).map((v) => Number(v || 0) / MIAI_HIST_UNIT);
              });
              const tierTotals = [0, 1, 2, 3, 4, 5].map((k) =>
                groups.reduce((acc, g) => acc + (g ? g[k] : 0), 0));
              const total = tierTotals.reduce((a, b) => a + b, 0);
              const risk = Math.round(total * MIAI_HIST_UNIT) < 100
                ? 0
                : tierTotals.reduce((acc, p, k) => acc + p * MIAI_TIERS[k], 0);
              const p = candProbByTile.get(tile) || 0;
              const isPick = bestAct === tile || bestAct === `riichi:${tile}`;
              const isPlayed = actualAct === tile || actualAct === `riichi:${tile}`;
              return { tile, groups, tierTotals, total, risk, p, isPick, isPlayed };
            }).sort((a, b) => (a.risk - b.risk) || (b.p - a.p) || ((TILE_ORDER[a.tile] || 99) - (TILE_ORDER[b.tile] || 99)));

            const activeOn = forceRows || state.miaiDefenceOn;
            const rowsHtml = activeOn && defRows.length > 0
              ? defRows.map((row) => {
                  const rowKey = `def:${row.tile}`;
                  miaiZoomPayloadMap.set(rowKey, {
                    side: 'defence',
                    tile: row.tile,
                    title: dealAllLbl,
                    values: row.tierTotals,
                  });
                  const cellsHtml = defCols.map((col, ci) => {
                    const vals = row.groups[ci];
                    if (!vals) return `<td class="miai-od-empty"></td>`;
                    const cellKey = `def:${row.tile}:${ci}`;
                    const cellTotal = vals.reduce((a, b) => a + b, 0);
                    miaiZoomPayloadMap.set(cellKey, {
                      side: 'defence',
                      tile: row.tile,
                      title: `${col.lbl} ${t4('방총', '放銃', 'deal-in', '放銃')}`,
                      values: vals,
                    });
                    const bars = vals.map((v, k) =>
                      `<span><i class="${k >= 3 ? 'is-big' : ''}" style="height:${miaiBarH(v, MIAI_DEF_FULL)}%"></i></span>`).join('');
                    return `<td data-miai-zoom="${esc(cellKey)}"><div class="miai-od-hist" title="${esc(`${col.lbl} ${miaiFmtPct(cellTotal)}`)}">${bars}</div></td>`;
                  }).join('');
                  const rowCls = `miai-od-row${row.isPick ? ' is-pick' : ''}${row.isPlayed ? ' is-played' : ''}`;
                  return `
                    <tr class="${rowCls}" data-miai-zoom-row="${esc(rowKey)}">
                      <td class="miai-od-head-cell" data-miai-zoom="${esc(rowKey)}">${renderTile(row.tile, { size: 'sm' })}</td>
                      ${cellsHtml}
                    </tr>
                  `;
                }).join('')
              : `<tr><td colspan="4" class="miai-od-placeholder">${
                  activeOn
                    ? (miaiNeedsReanalyze
                      ? `<div class="miai-reanalyze-box"><span>${esc(t4('이전 버전 복기 데이터입니다', '旧バージョンの検討データです', 'Legacy review data', '舊版本檢討資料'))}</span><button type="button" class="miai-reanalyze-btn" data-miai-reanalyze="1">${esc(state.miaiReanalyzing ? t4('재분석 중…', '再解析中…', 'Re-analyzing…', '重新分析中…') : t4('수비·공격 재분석', '守備・攻撃を再解析', 'Re-analyze Defence & Attack', '重新分析攻守資料'))}</button></div>`
                      : esc(t4('내 타패 순목에서 표시됩니다', '自家の打牌巡で表示されます', 'Move to a discard turn', '將於自家捨牌巡顯示')))
                    : ''
                }</td></tr>`;
            return { defCols, rowsHtml };
          };

          const buildMiaiAtkTableHtml = (forceRows) => {
            const winModes = t4(['리치', '다마', '울기'], ['立直', 'ダマ', '鳴き'], ['Riichi', 'Dama', 'Open'], ['立直', '默聽', '副露']);
            const winAllLbl = t4('전체 화료', '全体和了', 'Any win', '整體和牌');
            const actualAct = (!er && curDec) ? String(curDec.actual || '') : '';
            const atkCands = miaiActiveCands
              .filter((c) => Array.isArray(c.outcome18) && c.outcome18.length >= 18)
              .map((c, idx) => {
                const o18 = c.outcome18.slice(0, 18).map((v) => Number(v || 0) / MIAI_HIST_UNIT);
                const groups = [o18.slice(0, 6), o18.slice(6, 12), o18.slice(12, 18)];
                const tierTotals = [0, 1, 2, 3, 4, 5].map((k) => groups[0][k] + groups[1][k] + groups[2][k]);
                const total = tierTotals.reduce((a, b) => a + b, 0);
                return {
                  action: String(c.action || ''),
                  p: Number(c.prob || 0),
                  groups,
                  tierTotals,
                  total,
                  isPick: idx === 0,
                  isPlayed: Boolean(actualAct && String(c.action || '') === actualAct),
                };
              });
            const hi = atkCands.filter((r) => r.p >= 0.01).sort((a, b) => b.p - a.p);
            const lo = atkCands.filter((r) => r.p < 0.01).sort((a, b) => b.total - a.total);
            const ranked = [...hi, ...lo];
            const visible = ranked.slice(0, 10);
            const playedRow = ranked.find((r) => r.isPlayed);
            if (playedRow && !visible.includes(playedRow)) {
              visible[visible.length - 1] = playedRow;
              visible.sort((a, b) => b.p - a.p);
            }

            const activeOn = forceRows || state.miaiAttackOn;
            const rowsHtml = activeOn && visible.length > 0
              ? visible.map((row, ri) => {
                  const rowKey = `atk:${ri}:${row.action}`;
                  miaiZoomPayloadMap.set(rowKey, {
                    side: 'attack',
                    action: row.action,
                    title: winAllLbl,
                    values: row.tierTotals,
                  });
                  const cellsHtml = row.groups.map((vals, mi) => {
                    const cellKey = `atk:${ri}:${mi}`;
                    const cellTotal = vals.reduce((a, b) => a + b, 0);
                    miaiZoomPayloadMap.set(cellKey, {
                      side: 'attack',
                      action: row.action,
                      title: `${winModes[mi]} ${t4('화료', '和了', 'win', '和牌')}`,
                      values: vals,
                    });
                    const bars = vals.map((v, k) =>
                      `<span><i class="${k >= 3 ? 'is-big' : ''}" style="height:${miaiBarH(v, MIAI_ATK_FULL)}%"></i></span>`).join('');
                    return `<td data-miai-zoom="${esc(cellKey)}"><div class="miai-od-hist" title="${esc(`${winModes[mi]} ${miaiFmtPct(cellTotal)}`)}">${bars}</div></td>`;
                  }).join('');
                  const rowCls = `miai-od-row${row.isPick ? ' is-pick' : ''}${row.isPlayed ? ' is-played' : ''}`;
                  return `
                    <tr class="${rowCls}" data-miai-zoom-row="${esc(rowKey)}">
                      ${cellsHtml}
                      <td class="miai-od-head-cell is-right" data-miai-zoom="${esc(rowKey)}">${miaiShortActionHtml(row.action)}</td>
                    </tr>
                  `;
                }).join('')
              : `<tr><td colspan="4" class="miai-od-placeholder">${
                  activeOn
                    ? (miaiNeedsReanalyze
                      ? `<div class="miai-reanalyze-box"><button type="button" class="miai-reanalyze-btn" data-miai-reanalyze="1">${esc(state.miaiReanalyzing ? t4('재분석 중…', '再解析中…', 'Re-analyzing…', '重新分析中…') : t4('공격 타점 분포 재분석', '攻撃打点分布を再解析', 'Re-analyze Attack Distribution', '重新分析進攻打點分佈'))}</button></div>`
                      : esc(t4('판단 순목에서 표시됩니다', '判断巡で表示されます', 'Shown on decision steps', '將於判斷巡顯示')))
                    : ''
                }</td></tr>`;
            return { winModes, rowsHtml };
          };

          // Build Defense panel (left of board, only rendered when enabled)
          const miaiDefencePanelHtml = (() => {
            if (!showMiaiWingDef) return '';
            const { defCols, rowsHtml } = buildMiaiDefTableHtml(false);
            return `
              <aside class="miai-od-panel is-defence" aria-label="${esc(defLblText)}">
                <div class="miai-od-body is-bad">
                  <table class="miai-od-table">
                    <thead>
                      <tr>
                        <th class="miai-od-head-th">
                          <label class="miai-od-switch">
                            <input type="checkbox" id="rv-miai-def-toggle" checked />
                            <span class="rv-switch-track"></span>
                            <span>${esc(defLblText)}</span>
                          </label>
                        </th>
                        ${defCols.map((c) => `<th>${c.oppIdx !== null ? esc(c.lbl) : ''}</th>`).join('')}
                      </tr>
                    </thead>
                    <tbody>${rowsHtml}</tbody>
                  </table>
                </div>
              </aside>
            `;
          })();

          // Build Attack panel (far-right wing beside existing side panel, only rendered when enabled)
          const miaiAttackPanelHtml = (() => {
            if (!showMiaiWingAtk) return '';
            const { winModes, rowsHtml } = buildMiaiAtkTableHtml(false);
            return `
              <aside class="miai-od-panel is-attack" aria-label="${esc(atkLblText)}">
                <div class="miai-od-body is-good">
                  <table class="miai-od-table">
                    <thead>
                      <tr>
                        ${winModes.map((m) => `<th>${esc(m)}</th>`).join('')}
                        <th class="miai-od-head-th is-right">
                          <label class="miai-od-switch">
                            <input type="checkbox" id="rv-miai-atk-toggle" checked />
                            <span class="rv-switch-track"></span>
                            <span>${esc(atkLblText)}</span>
                          </label>
                        </th>
                      </tr>
                    </thead>
                    <tbody>${rowsHtml}</tbody>
                  </table>
                </div>
              </aside>
            `;
          })();

          // Translucent corner quick pills (zero extra header row height):
          // Top-left: Miai Defence / Attack; Top-right: Display Settings gear icon
          const gearSvg = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
          const uiModeQuickBtnHtml = (!isEditingBoard)
            ? `<button type="button" class="miai-corner-btn is-uimode${isUiMinimal ? ' is-active' : ''}" id="rv-uimode-quick-btn" data-rv-uimode="${isUiMinimal ? 'detail' : 'minimal'}" role="switch" aria-checked="${isUiMinimal ? 'true' : 'false'}" title="${esc(isUiMinimal ? t4('상세 UI로 전환', '詳細UIに切り替え', 'Switch to Detailed UI', '切換至詳細介面') : t4('단순 UI로 전환', 'シンプルUIに切り替え', 'Switch to Simple UI', '切換至極簡介面'))}"><span class="rv-ui-tog-dot" aria-hidden="true"></span><span>${esc(isUiMinimal ? t4('상세 UI', '詳細UI', 'Detailed', '詳細介面') : t4('단순 UI', 'シンプルUI', 'Simple UI', '極簡介面'))}</span></button>`
            : '';
          const miaiCornerBtnsHtml = isEditingBoard
            ? ''
            : (isUiMinimal
              ? (isEmbedQuiz
                ? ''
                : `
                  <div class="miai-corner-btns is-left" id="rv-miai-corner-left">
                    <button type="button" class="miai-corner-btn is-min-back" id="rv-min-back-btn" title="${esc(vtx.backPrev)}" aria-label="${esc(vtx.backPrev)}">←</button>
                  </div>
                `)
              : `
                ${(!hideAnswer && !isEmbedQuiz && hasMiaiFeature) ? `
                  <div class="miai-corner-btns is-left" id="rv-miai-corner-left">
                    <button type="button" class="miai-corner-btn is-def${(state.miaiFloatTab === 'defence' || (!state.miaiPopMode && state.miaiDefenceOn)) ? ' is-active' : ''}" id="rv-miai-corner-def" title="${esc(state.miaiPopMode ? t4(`${defLblText} 반투명 팝업 열기`, `${defLblText}ポップアップを開く`, `Open ${defLblText} popup`, `開啟${defLblText}半透明彈窗`) : t4(`${defLblText} 패널 표시 전환`, `${defLblText}パネル表示を切替`, `Toggle ${defLblText} panel`, `切換${defLblText}面板顯示`))}">${esc(defLblText)}</button>
                    <button type="button" class="miai-corner-btn is-atk${(state.miaiFloatTab === 'attack' || (!state.miaiPopMode && state.miaiAttackOn)) ? ' is-active' : ''}" id="rv-miai-corner-atk" title="${esc(state.miaiPopMode ? t4(`${atkLblText} 반투명 팝업 열기`, `${atkLblText}ポップアップを開く`, `Open ${atkLblText} popup`, `開啟${atkLblText}半透明彈窗`) : t4(`${atkLblText} 패널 표시 전환`, `${atkLblText}パネル表示を切替`, `Toggle ${atkLblText} panel`, `切換${atkLblText}面板顯示`))}">${esc(atkLblText)}</button>
                  </div>
                ` : ''}
                <div class="miai-corner-btns is-right" id="rv-miai-corner-right">
                  ${uiModeQuickBtnHtml}
                  ${(!hideAnswer && !isEmbedQuiz) ? `<button type="button" class="miai-corner-btn is-disp is-gear${state.dispPopOpen ? ' is-active' : ''}" id="rv-disp-pop-btn" aria-label="${esc(t4('표시 지표 설정', '表示指標の設定', 'Indicator settings', '顯示指標設定'))}" title="${esc(t4('UI 모드 · 방총률 · 기대타점 · 텐파이율 · 기댓값 표시 설정', 'UIモード・放銃率・期待打点・聴牌率・期待値の表示設定', 'Configure UI mode, deal-in rate, expected loss, tenpai rate, and E[V]', '設定介面模式、放銃率、期望失點、聽牌率與期望值'))}">${gearSvg}</button>` : ''}
                </div>
              `);

          const simpleUiTipHtml = (!isEmbedQuiz && !isEditingBoard && state.simpleUiTipOpen)
            ? (() => {
                const inSimple = isUiMinimal;
                const tipCopy = lang === 'ja'
                  ? {
                      badge: 'TIP',
                      title: inSimple ? 'シンプルUIに切り替えました' : 'シンプルUIも使えます',
                      desc: inSimple
                        ? '気に入ったら設定画面からシンプルUIを既定に変更できます。元の画面に戻すには下のボタンを押してください。'
                        : 'よりすっきりした画面で見たいときは、右下の「シンプルUI」ボタンからすぐ切り替えられます。基本の画面モードは設定画面からいつでも変更できます。',
                      toggleBtn: inSimple ? '詳細UIに戻る' : 'シンプルUIに切替',
                      settingsBtn: '設定で変更',
                      okBtn: '閉じる',
                    }
                  : (lang === 'en'
                    ? {
                        badge: 'TIP',
                        title: inSimple ? 'Switched to Simple UI' : 'Simple UI is also available',
                        desc: inSimple
                          ? 'You can set Simple UI as your default in Settings, or switch right back to Detail UI below.'
                          : 'Prefer a cleaner layout? Click the "Simple UI" button at the bottom-right to switch anytime. You can also change the default layout in Settings.',
                        toggleBtn: inSimple ? 'Back to Detail UI' : 'Switch to Simple UI',
                        settingsBtn: 'Open Settings',
                        okBtn: 'Got it',
                      }
                    : (lang === 'zh-tw'
                      ? {
                          badge: 'TIP',
                          title: inSimple ? '已切換為極簡介面' : '也可以使用極簡介面模式',
                          desc: inSimple
                            ? '若喜歡此模式可在設定中改為預設，也可點擊下方按鈕立即切回詳細介面。'
                            : '如果想用更清爽的介面復盤，可點擊右下角「極簡介面」按鈕立即切換；也可在設定中隨時更改預設介面模式。',
                          toggleBtn: inSimple ? '返回詳細介面' : '切換極簡介面',
                          settingsBtn: '前往設定',
                          okBtn: '知道了',
                        }
                      : {
                          badge: 'TIP',
                          title: inSimple ? '단순 UI로 전환되었습니다' : '단순 UI 모드도 사용할 수 있어요',
                          desc: inSimple
                            ? '이 화면이 편하다면 설정에서 단순 UI를 기본값으로 바꿀 수 있어요. 기존 화면으로 돌아가려면 아래 버튼을 눌러주세요.'
                            : '더 깔끔한 화면으로 보고 싶다면 우측 하단 「단순 UI」 버튼으로 바로 전환할 수 있습니다. 기본 UI 모드는 설정에서 언제든 변경할 수 있어요.',
                          toggleBtn: inSimple ? '상세 UI로 돌아가기' : '단순 UI로 전환',
                          settingsBtn: '설정 열기',
                          okBtn: '확인',
                        }));
                const hasSettingsBtn = Boolean(document.getElementById('pr-account-btn'));
                return `
                  <aside class="rv-ui-tip-pop" id="rv-simple-ui-tip" role="dialog" aria-label="${esc(tipCopy.title)}">
                    <div class="rv-ui-tip-hd">
                      <span class="rv-ui-tip-badge">${esc(tipCopy.badge)}</span>
                      <strong>${esc(tipCopy.title)}</strong>
                      <button type="button" class="rv-ui-tip-x" id="rv-ui-tip-close" aria-label="${esc(tipCopy.okBtn)}">×</button>
                    </div>
                    <p class="rv-ui-tip-desc">${esc(tipCopy.desc)}</p>
                    <div class="rv-ui-tip-acts">
                      <button type="button" class="rv-ui-tip-btn is-primary" id="rv-ui-tip-try">${esc(tipCopy.toggleBtn)}</button>
                      ${hasSettingsBtn ? `<button type="button" class="rv-ui-tip-btn" id="rv-ui-tip-settings">${esc(tipCopy.settingsBtn)}</button>` : ''}
                      <button type="button" class="rv-ui-tip-btn is-ghost" id="rv-ui-tip-ok">${esc(tipCopy.okBtn)}</button>
                    </div>
                  </aside>
                `;
              })()
            : '';

          const rvDispPopupHtml = (!hideAnswer && !isEmbedQuiz && state.dispPopOpen)
            ? `
              <div class="miai-float-pop is-disp-pop" id="rv-disp-pop" role="dialog" aria-label="${esc(t4('복기 지표 표시 설정', '検討指標の表示設定', 'Review indicator settings', '檢討指標顯示設定'))}">
                <div class="miai-float-head">
                  <strong class="rv-disp-pop-title">${esc(t4('화면 · 표시 지표 설정', '画面・表示指標の設定', 'Layout & Indicator Settings', '畫面與顯示指標設定'))}</strong>
                  <div class="miai-float-right">
                    <button type="button" class="miai-float-close" id="rv-disp-pop-close" aria-label="${esc(vtx.closeModal)}">×</button>
                  </div>
                </div>
                <div class="rv-disp-pop-body">
                  <div class="rv-disp-uimode-seg" role="group" aria-label="${esc(t4('복기 UI 모드', '検討UIモード', 'Review UI mode', '檢討介面模式'))}">
                    <button type="button" class="rv-disp-mode-btn${state.uiMode === 'detail' ? ' is-active' : ''}" data-rv-uimode="detail">${esc(t4('상세 UI', '詳細UI', 'Detailed', '詳細介面'))}</button>
                    <button type="button" class="rv-disp-mode-btn${state.uiMode === 'compact' ? ' is-active' : ''}" data-rv-uimode="compact">${esc(t4('컴팩트', 'コンパクト', 'Compact', '精簡'))}</button>
                    <button type="button" class="rv-disp-mode-btn${state.uiMode === 'minimal' ? ' is-active' : ''}" data-rv-uimode="minimal">${esc(t4('단순 UI', 'シンプルUI', 'Simple', '極簡介面'))}</button>
                  </div>
                  <div class="rv-disp-sep"></div>
                  ${isUiMinimal ? `<div class="rv-disp-min-note">${esc(t4('단순 UI에서는 모든 보조 지표가 자동 숨김되며, 상세·컴팩트 UI로 돌아오면 기존 설정이 복원됩니다.', 'シンプルUIでは補助指標がすべて自動で非表示になり、詳細・コンパクトUIに戻すと元の設定が復元されます。', 'All secondary metrics are automatically hidden in Simple UI and restored when switching back to Detailed or Compact UI.', '極簡介面會自動隱藏所有輔助指標，切回詳細或精簡介面時將自動還原原本設定。'))}</div>` : ''}
                  <div class="rv-disp-inds-wrap${isUiMinimal ? ' is-minimal-muted' : ''}">
                  <div class="rv-disp-preset-row">
                    <button type="button" class="rv-disp-preset-btn" id="rv-disp-all-on">${esc(t4('싹 다 켜기', 'すべてON', 'All On', '全部開啟'))}</button>
                    <button type="button" class="rv-disp-preset-btn" id="rv-disp-all-off">${esc(t4('싹 다 끄기 (추천율만)', 'すべてOFF (推奨率のみ)', 'Minimal (Rate only)', '全部關閉 (僅顯示機率)'))}</button>
                  </div>
                  <label class="rv-disp-row"><span>${esc(t4('판정 · 악수 배지 · 추천율 차', '判定・悪手バッジ・推奨率差', 'Verdict · Blunder badge · Prob diff', '判定・惡手徽章・機率差'))}</span><input type="checkbox" id="rv-disp-verdict"${state.showVerdict ? ' checked' : ''} /></label>
                  <label class="rv-disp-row"><span>${esc(t4('기댓값 (E[V] · 손실)', '期待値 (E[V]・損失)', 'Expected Value (E[V] · Loss)', '期望值 (E[V]・損失)'))}</span><input type="checkbox" id="rv-disp-ev"${state.showEv ? ' checked' : ''} /></label>
                  <label class="rv-disp-row"><span>${esc(t4('방총률', '放銃率', 'Deal-in Rate', '放銃率'))}</span><input type="checkbox" id="rv-disp-dealin"${state.showDealIn ? ' checked' : ''} /></label>
                  <label class="rv-disp-row"><span>${esc(t4('기대타점 (예상 실점)', '期待打点 (予想失点)', 'Expected Loss (Points)', '期望失點'))}</span><input type="checkbox" id="rv-disp-danger-pts"${state.showDangerPts ? ' checked' : ''} /></label>
                  <label class="rv-disp-row"><span>${esc(t4('텐파이율', '聴牌率', 'Tenpai Rate', '聽牌率'))}</span><input type="checkbox" id="rv-disp-tenpai"${state.showTenpai ? ' checked' : ''} /></label>
                  ${hasMiaiFeature ? `
                    <div class="rv-disp-sep"></div>
                    <label class="rv-disp-row"><span>${esc(t4('Miai 수비 패널 고정', 'Miai 守備パネル固定', 'Dock Miai Defence Panel', '固定 Miai 防守面板'))}</span><input type="checkbox" id="rv-disp-miai-def"${state.miaiDefenceOn ? ' checked' : ''} /></label>
                    <label class="rv-disp-row"><span>${esc(t4('Miai 공격 패널 고정', 'Miai 攻撃パネル固定', 'Dock Miai Attack Panel', '固定 Miai 進攻面板'))}</span><input type="checkbox" id="rv-disp-miai-atk"${state.miaiAttackOn ? ' checked' : ''} /></label>
                    <label class="rv-disp-row"><span>${esc(t4('수비·공격 반투명 팝업', '守備・攻撃の半透明ポップアップ', 'Translucent Defence/Attack Popups', '半透明攻守彈窗'))}</span><input type="checkbox" id="rv-disp-miai-pop"${state.miaiPopMode ? ' checked' : ''} /></label>
                  ` : ''}
                  </div>
                </div>
              </div>
            `
            : '';

          // Ultra-Simple Mode ('초단순'): Mortal-style clean nav + glanceable action box (zero loss/EV clutter)
          const minimalDeckHtml = isUiMinimal ? (() => {
            const isPlainDiscard = (a) => {
              const low = String(a || '').trim().toLowerCase();
              if (!low || low.includes(':')) return false;
              return !['skip', 'pass', 'none', 'ron', 'tsumo', 'hora', 'kita', 'nukidora', 'kyushu'].includes(low);
            };
            const qzGr = state.quizMode && state.quizRevealed ? state.quizGradeResult : null;
            const qzPickedAct = qzGr && qzGr.pickedAction ? String(qzGr.pickedAction).trim() : '';
            const isEffCandActual = (c, ci) => {
              if (qzPickedAct) {
                if (normQuizAct(c.action) !== normQuizAct(qzPickedAct)) return false;
                if (!isProbModel && hasDrawnDupInHand && quizPickIsDrawn !== null && typeof c.tsumogiri === 'boolean' && actionTileCode(c.action) === drawnTile) {
                  return Boolean(c.tsumogiri) === Boolean(quizPickIsDrawn);
                }
                return true;
              }
              return isCandActualAt(c, ci);
            };
            const minBarsHtml = (() => {
              if (hideAnswer || !isAtDecision || !curDec || !Array.isArray(curDec.candidates) || !curDec.candidates.length) return '';
              const actStr = qzPickedAct || String(curDec.actual || '').trim();
              const bestStr = String(curDec.best || '').trim();
              const isSignificantNonPlain = (c) => {
                if (!c || isPlainDiscard(c.action)) return false;
                const a = String(c.action || '').trim();
                const p = Math.max(0, Number(c.prob != null ? c.prob : 0));
                return p >= 0.01 || a === actStr || a === bestStr || (qzPickedAct && normQuizAct(a) === normQuizAct(qzPickedAct));
              };
              const sigNonPlain = curDec.candidates.filter(isSignificantNonPlain);
              if (!sigNonPlain.length) return '';
              const callMiniTiles = (act) => {
                const low = String(act || '').trim().toLowerCase();
                const tList = actionTileList(act);
                if (!tList.length) return [];
                if (low.startsWith('chi:')) return tList.slice(0, 2);
                if (low.startsWith('pon:') || low.startsWith('kan:') || low.startsWith('ankan:') || low.startsWith('kakan:') || low.startsWith('daiminkan:')) {
                  const red = tList.find((t) => t.startsWith('0'));
                  return [red || tList[0]];
                }
                return tList.slice(0, 1);
              };
              const hasRealRiichi = sigNonPlain.some((c) => String(c.action || '').toLowerCase().startsWith('riichi:'));
              const barItems = [];
              if (hasRealRiichi) {
                const seen = new Map();
                curDec.candidates.forEach((c, ci) => {
                  if (!c) return;
                  const actKey = String(c.action || '').trim();
                  const p = Math.max(0, Number(c.prob != null ? c.prob : 0));
                  const tsShow = Boolean(isTsuteMismatch && shouldShowCandTsute(c, ci));
                  const tsFlag = tsShow ? candTsumoFlags[ci] : null;
                  const isAct = isEffCandActual(c, ci);
                  const isTop = actKey === bestStr && (!tsShow || bestTsumoResolved === null || tsFlag === bestTsumoResolved);
                  if (p < 0.01 && !isAct && !isTop) return;
                  const lbl = actionVerbLabel(actKey, lang);
                  const tiles = callMiniTiles(actKey);
                  const key = `${lbl}|${tiles.join(',')}|${tsFlag === null ? '' : (tsFlag ? '1' : '0')}`;
                  const prev = seen.get(key);
                  if (prev) {
                    prev.prob = Math.min(1, prev.prob + p);
                    prev.isAct = prev.isAct || isAct;
                    prev.isTop = prev.isTop || isTop;
                  } else {
                    seen.set(key, { lbl, tiles, tsFlag, prob: Math.min(1, p), isTop, isAct });
                  }
                });
                seen.forEach((v) => barItems.push(v));
              } else {
                const seen = new Map();
                curDec.candidates.forEach((c, ci) => {
                  if (!c || isPlainDiscard(c.action)) return;
                  const actKey = String(c.action || '').trim();
                  const p = Math.max(0, Number(c.prob != null ? c.prob : 0));
                  const isAct = isEffCandActual(c, ci);
                  const isTop = actKey === bestStr;
                  if (p < 0.01 && !isAct && !isTop) return;
                  const lbl = actionVerbLabel(actKey, lang);
                  const tiles = callMiniTiles(actKey);
                  const key = `${lbl}|${tiles.join(',')}`;
                  const prev = seen.get(key);
                  if (prev) {
                    prev.prob = Math.min(1, prev.prob + p);
                    prev.isAct = prev.isAct || isAct;
                    prev.isTop = prev.isTop || isTop;
                  } else {
                    seen.set(key, { action: actKey, lbl, tiles, tsFlag: null, prob: Math.min(1, p), isTop, isAct });
                  }
                });
                seen.forEach((v) => barItems.push(v));
              }
              if (!barItems.length) return '';
              const priorityRows = [];
              const topItem = barItems.find((x) => x.isTop);
              const actItem = barItems.find((x) => x.isAct && x !== topItem);
              if (topItem) priorityRows.push(topItem);
              if (actItem) priorityRows.push(actItem);
              for (const x of barItems) {
                if (priorityRows.length >= 2) break;
                if (!priorityRows.includes(x)) priorityRows.push(x);
              }
              const myTagTxt = (state.quizMode && !qzPickedAct)
                ? t4('실제', '実戦', 'Act', '實戰')
                : t4('내', '自', 'Me', '我');
              return `<div class="rv-min-call-list">${priorityRows.map((item) => {
                const meldHtml = item.action && typeof renderActionMeldBlock === 'function'
                  ? renderActionMeldBlock(item.action, { size: 'xs', triggerPai: meldTrigPai, sidePos: meldSideFor(item.action), title: item.lbl })
                  : '';
                const tilesHtml = meldHtml
                  ? meldHtml
                  : (item.tiles && item.tiles.length
                    ? `<span class="rv-min-cbar-tiles">${item.tiles.map((tc) => renderTile(tc, { size: 'sm' })).join('')}</span>`
                    : '');
                const tsHtml = item.tsFlag !== null && item.tsFlag !== undefined
                  ? `<span class="rv-min-tsute ${item.tsFlag ? 'is-tsumogiri' : 'is-tedashi'}">${esc(item.tsFlag ? vtx.tsumogiri : vtx.tedashi)}</span>`
                  : '';
                const tagHtml = (item.isTop && item.isAct)
                  ? `<span class="rv-min-ctag is-both">AI·${esc(myTagTxt)}</span>`
                  : (item.isTop
                    ? '<span class="rv-min-ctag is-ai">AI</span>'
                    : (item.isAct ? `<span class="rv-min-ctag is-me">${esc(myTagTxt)}</span>` : ''));
                return `<div class="rv-min-crow${item.isTop ? ' is-top' : ''}${item.isAct ? ' is-act' : ''}"><span class="rv-min-crow-l">${tagHtml}${meldHtml ? '' : `<span class="rv-min-cbar-lbl">${esc(item.lbl)}</span>`}${tilesHtml}${tsHtml}</span><strong class="rv-min-crow-pct">${esc(fmtProbPct(item.prob))}</strong></div>`;
              }).join('')}</div>`;
            })();
            const minVsHtml = (!hideAnswer && isAtDecision && curDec)
              ? (() => {
                  const renderMinTsute = (showFlag, tsumoFlag) => {
                    if (!showFlag || tsumoFlag === null || tsumoFlag === undefined) return '';
                    return `<span class="rv-min-tsute ${tsumoFlag ? 'is-tsumogiri' : 'is-tedashi'}">${esc(tsumoFlag ? vtx.tsumogiri : vtx.tedashi)}</span>`;
                  };
                  const renderMinAct = (actStr, tsHtml) => {
                    const verb = actionVerbLabel(actStr, lang);
                    if (typeof renderActionMeldBlock === 'function') {
                      const meldHtml = renderActionMeldBlock(actStr, { size: 'xs', triggerPai: meldTrigPai, sidePos: meldSideFor(actStr), title: verb });
                      if (meldHtml) {
                        return `<span class="rv-min-vs-call">${meldHtml}</span>`;
                      }
                    }
                    const low = String(actStr || '').trim().toLowerCase();
                    const rawTiles = actionTileList(actStr);
                    const tList = low.startsWith('chi:')
                      ? rawTiles.slice(0, 2)
                      : ((low.startsWith('pon:') || low.startsWith('kan:') || low.startsWith('ankan:') || low.startsWith('kakan:') || low.startsWith('daiminkan:'))
                        ? (rawTiles.length ? [rawTiles.find((t) => t.startsWith('0')) || rawTiles[0]] : [])
                        : rawTiles.slice(0, 1));
                    if (tList.length > 1) {
                      return `<span class="rv-min-vs-call"><span class="rv-min-cbar-tiles">${tList.map((tc) => renderTile(tc, { size: 'sm' })).join('')}</span><span class="rv-min-vs-subverb">${esc(verb)}</span></span>`;
                    }
                    if (tList.length === 1) {
                      const isCall = !isPlainDiscard(actStr);
                      if (isCall) {
                        return `<span class="rv-min-vs-call">${renderTile(tList[0], { size: 'sm' })}<span class="rv-min-vs-subverb">${esc(verb)}</span>${tsHtml}</span>`;
                      }
                      return tsHtml
                        ? `<span class="rv-min-vs-call">${renderTile(tList[0], { size: 'sm' })}${tsHtml}</span>`
                        : renderTile(tList[0], { size: 'sm' });
                    }
                    return `<span class="rv-min-vs-verb">${esc(verb)}</span>`;
                  };
                  const sumProbForAct = (actStr, tsFilter) => {
                    const normT = normQuizAct(actStr);
                    if (!normT) return null;
                    let total = 0;
                    let matched = false;
                    cands.forEach((c, ci) => {
                      if (!c || normQuizAct(c.action) !== normT) return;
                      if (tsFilter !== null && tsFilter !== undefined && candTsumoFlags[ci] !== null && candTsumoFlags[ci] !== tsFilter) return;
                      matched = true;
                      total += Math.max(0, Number(c.prob != null ? c.prob : 0));
                    });
                    return matched ? Math.min(1, total) : null;
                  };
                  const effBestProb = isTsuteMismatch ? bestProb : (sumProbForAct(curDec.best, null) ?? bestProb);
                  const effRealProb = isTsuteMismatch ? actProb : (sumProbForAct(curDec.actual, null) ?? actProb);
                  if (state.quizMode) {
                    let myPickProb = null;
                    let myPickMatch = false;
                    let myTsFlag = null;
                    let showMyTs = false;
                    let showAiTs = Boolean(isTsuteMismatch);
                    const showRealTs = Boolean(isTsuteMismatch);
                    if (qzPickedAct) {
                      const sameModelAsGr = !qzGr.modelVersion || String(qzGr.modelVersion).toLowerCase() === String(rev.model_version || '').toLowerCase();
                      const qzSameAct = normQuizAct(qzPickedAct) === normQuizAct(curDec.best);
                      const qzTsMismatch = Boolean(qzSameAct && !isProbModel && hasDrawnDupInHand && quizPickIsDrawn !== null && bestTsumoResolved !== null && Boolean(quizPickIsDrawn) !== Boolean(bestTsumoResolved));
                      myPickMatch = qzSameAct && !qzTsMismatch;
                      myTsFlag = quizPickIsDrawn;
                      showMyTs = Boolean(qzTsMismatch);
                      showAiTs = Boolean(showAiTs || qzTsMismatch);
                      const exactSum = sumProbForAct(qzPickedAct, qzTsMismatch ? quizPickIsDrawn : null);
                      if (exactSum != null) {
                        myPickProb = exactSum;
                      } else if (normQuizAct(qzPickedAct).startsWith('riichi:')) {
                        const pureR = cands.find((c) => normQuizAct(c.action) === 'riichi') || null;
                        myPickProb = pureR && pureR.prob != null ? Number(pureR.prob) : (sameModelAsGr && qzGr.pickProb != null ? Number(qzGr.pickProb) : 0);
                      } else {
                        myPickProb = (sameModelAsGr && qzGr.pickProb != null) ? Number(qzGr.pickProb) : 0;
                      }
                    }
                    const aiTsHtml = renderMinTsute(showAiTs, bestTsumoResolved);
                    const realTsHtml = renderMinTsute(showRealTs, actualTsumoResolved);
                    const myTsHtml = renderMinTsute(showMyTs, myTsFlag);
                    const myToneCls = !qzPickedAct
                      ? 'is-empty'
                      : (myPickMatch || (qzGr && (qzGr.verdict === 'exact' || qzGr.verdict === 'good')) ? 'is-match' : 'is-wrong');
                    const realToneCls = isExactMatch ? 'is-match' : '';
                    return `
                      <div class="rv-min-vs is-triple">
                        <div class="rv-min-vs-item is-ai">
                          <span class="rv-min-vs-lbl">AI <b>${esc(fmtProbPct(effBestProb))}</b></span>
                          <div class="rv-min-vs-body">${renderMinAct(curDec.best, aiTsHtml)}</div>
                        </div>
                        <div class="rv-min-vs-item is-real ${realToneCls}">
                          <span class="rv-min-vs-lbl">${esc(t4('실제', '実戦', 'Actual', '實戰'))} <b>${esc(fmtProbPct(effRealProb))}</b></span>
                          <div class="rv-min-vs-body">${renderMinAct(curDec.actual, realTsHtml)}</div>
                        </div>
                        <div class="rv-min-vs-item is-me ${myToneCls}">
                          <span class="rv-min-vs-lbl">${esc(t4('내 선택', '自分の選択', 'My Pick', '我的選擇'))}${myPickProb != null ? ` <b>${esc(fmtProbPct(myPickProb))}</b>` : ''}</span>
                          <div class="rv-min-vs-body">${qzPickedAct ? renderMinAct(qzPickedAct, myTsHtml) : '<span class="rv-min-vs-empty">—</span>'}</div>
                        </div>
                      </div>
                    `;
                  }
                  const meAct = curDec.actual;
                  const meProb = effRealProb;
                  const meLbl = t4('내 선택', '自分の選択', 'Played', '實戰選擇');
                  const meIsEq = isExactMatch;
                  const meTsFlag = actualTsumoResolved;
                  const showMeTs = Boolean(isTsuteMismatch || showActualTsute);
                  const showAiTs = Boolean(isTsuteMismatch || showBestTsute);
                  const minBestTsHtml = renderMinTsute(showAiTs, bestTsumoResolved);
                  const minActTsHtml = renderMinTsute(showMeTs, meTsFlag);
                  const sevCls = `is-sev-${severityClass(curDec.severity)}`;
                  return `
                    <div class="rv-min-vs ${sevCls}">
                      <div class="rv-min-vs-item is-ai">
                        <span class="rv-min-vs-lbl">AI <b>${esc(fmtProbPct(effBestProb))}</b></span>
                        ${renderMinAct(curDec.best, minBestTsHtml)}
                      </div>
                      <span class="rv-min-vs-eq ${meIsEq ? 'is-eq' : 'is-neq'}" aria-label="${esc(meIsEq ? t4('AI 추천과 일치', 'AI推奨と一致', 'Matches AI recommendation', '與 AI 推薦一致') : t4('AI 추천 우세', 'AI推奨が優位', 'AI prefers another move', 'AI 推薦較優'))}">${meIsEq ? '=' : '&gt;'}</span>
                      <div class="rv-min-vs-item is-me${meIsEq ? ' is-match' : ''}">
                        <span class="rv-min-vs-lbl">${esc(meLbl)} <b>${esc(fmtProbPct(meProb))}</b></span>
                        ${renderMinAct(meAct, minActTsHtml)}
                      </div>
                    </div>
                  `;
                })()
              : `<div class="rv-min-idle">${esc(rTitle)}</div>`;
            const minNavMeta = effNavMode === 'common'
              ? { cls: 'is-common', lbl: cTx.commonShort, short: cTx.commonBadge, cnt: commonBls.length }
              : (effNavMode === 'unique'
                ? { cls: 'is-unique', lbl: focusAiName, short: focusAiName, cnt: uniqueBls.length }
                : (effNavMode === 'major'
                  ? { cls: 'is-major', lbl: lblMajShort, short: lblMajShort, cnt: seatMajorCnt }
                  : (effNavMode === 'minor'
                    ? { cls: 'is-minor', lbl: lblInaccShort, short: lblInaccShort, cnt: seatInaccPlusCnt }
                    : (effNavMode === 'mismatch'
                      ? { cls: 'is-mismatch', lbl: lblMismatchShort, short: lblMismatchShort, cnt: seatMismatchCnt }
                      : { cls: '', lbl: vtx.fabBadShort, short: vtx.fabBadShort, cnt: allBls.length }))));
            const minAvailModels = [rev.model_version];
            orderedAvailableCompanions(rev).forEach((mv) => {
              if (mv && !isCompareModelHidden(mv) && !minAvailModels.includes(mv)) minAvailModels.push(mv);
            });
            const minCycleOrder = [
              'miai-b', 'miai-a', 'miai-c', 'miai-h',
              'miai-3p-b', 'miai-3p-a', 'miai-3p-c',
              'epsilon-prism-v4-balance', 'epsilon-prism-v4-defence', 'epsilon-prism-v4-attack',
              'epsilon-prism-v760', 'epsilon-prism-3p-u3-v413',
              'pxr-7m-v1.2', 'holo-2', 'kraken',
            ];
            minAvailModels.sort((a, b) => {
              const ia = minCycleOrder.indexOf(a);
              const ib = minCycleOrder.indexOf(b);
              if (ia !== -1 && ib !== -1) return ia - ib;
              if (ia !== -1) return -1;
              if (ib !== -1) return 1;
              return String(a).localeCompare(String(b));
            });
            const minCurModelIdx = minAvailModels.indexOf(rev.model_version);
            const minNextModel = minAvailModels.length > 1
              ? minAvailModels[(minCurModelIdx + 1) % minAvailModels.length]
              : '';
            const minPrevModel = minAvailModels.length > 1
              ? minAvailModels[(minCurModelIdx - 1 + minAvailModels.length) % minAvailModels.length]
              : '';
            const modelAccentHex = (mv) => {
              const s = String(mv || '').toLowerCase();
              if (s.includes('miai') && s.endsWith('-a')) return '#f97316';
              if (s.includes('miai') && s.endsWith('-b')) return '#10b981';
              if (s.includes('miai') && s.endsWith('-c')) return '#0ea5e9';
              if (s.includes('miai') && s.endsWith('-h')) return '#a855f7';
              if (s.includes('miai')) return '#ec4899';
              if (s.startsWith('pxr')) return '#eab308';
              if (s.startsWith('holo')) return '#ec4899';
              return '#3b82f6';
            };
            const minCompactModelName = (mv) => {
              const s = String(mv || '').toLowerCase();
              if (s.includes('prism') && s.includes('v4') && s.includes('balance')) return 'Pr v4 B';
              if (s.includes('prism') && s.includes('v4') && (s.includes('defence') || s.includes('defense'))) return 'Pr v4 D';
              if (s.includes('prism') && s.includes('v4') && s.includes('attack')) return 'Pr v4 A';
              if (s.includes('prism') && s.includes('3p')) return 'Pr 3P';
              if (s.includes('prism')) return 'Pr v3';
              if (s.includes('miai') && s.endsWith('-a')) return 'Miai A';
              if (s.includes('miai') && s.endsWith('-b')) return 'Miai B';
              if (s.includes('miai') && s.endsWith('-c')) return 'Miai C';
              if (s.includes('miai') && s.endsWith('-h')) return 'Miai H';
              if (s.includes('miai')) return 'Miai';
              if (s.startsWith('pxr')) return 'PxR';
              if (s.startsWith('holo')) return 'Holo 2';
              if (s.startsWith('kraken')) return 'Kraken';
              return shortModelLabel(mv) || mv;
            };
            const minUltraCompactModelName = (mv) => {
              const s = String(mv || '').toLowerCase();
              if (s.includes('prism') && s.includes('v4') && s.includes('balance')) return 'P4B';
              if (s.includes('prism') && s.includes('v4') && (s.includes('defence') || s.includes('defense'))) return 'P4D';
              if (s.includes('prism') && s.includes('v4') && s.includes('attack')) return 'P4A';
              if (s.includes('prism') && s.includes('3p')) return 'Pr';
              if (s.includes('prism')) return 'P3';
              return minCompactModelName(mv);
            };
            const koRoParticle = (label) => {
              const s = String(label || '').trim().replace(/[\s)\]}'".,!?·-]+$/, '');
              if (!s) return '로';
              const lastCh = s[s.length - 1];
              const code = lastCh.charCodeAt(0);
              if (code >= 0xac00 && code <= 0xd7a3) {
                const jong = (code - 0xac00) % 28;
                return (jong === 0 || jong === 8) ? '로' : '으로';
              }
              if (/[0-9]/.test(lastCh)) {
                return (lastCh === '0' || lastCh === '3' || lastCh === '6') ? '으로' : '로';
              }
              if (/[A-Z]/.test(lastCh)) {
                return (lastCh === 'M' || lastCh === 'N') ? '으로' : '로';
              }
              const wordMatch = s.match(/[A-Za-z]+$/);
              if (wordMatch) {
                const w = wordMatch[0];
                if (w.length === 1) {
                  const u = w.toUpperCase();
                  return (u === 'M' || u === 'N') ? '으로' : '로';
                }
                const low = w.toLowerCase();
                if (/(?:ng|ck|[mnkpb])$/.test(low)) return '으로';
                return '로';
              }
              return '로';
            };
            const curAiHex = modelAccentHex(rev.model_version);
            const prevAiHex = minPrevModel ? modelAccentHex(minPrevModel) : curAiHex;
            const nextAiHex = minNextModel ? modelAccentHex(minNextModel) : curAiHex;
            const minCurShort = minCompactModelName(rev.model_version);
            const minCurUltra = minUltraCompactModelName(rev.model_version);
            const minNextShort = minNextModel ? minCompactModelName(minNextModel) : minCurShort;
            const minNextUltra = minNextModel ? minUltraCompactModelName(minNextModel) : minCurUltra;
            const minNextRo = lang === 'ko' ? koRoParticle(minNextShort) : '';
            const minSwitchTitle = t4(
              `${minNextShort}${minNextRo} 전환 (현재: ${minCurShort})`,
              `${minNextShort}へ切替 (現在: ${minCurShort})`,
              `Switch to ${minNextShort} (current: ${minCurShort})`,
              `切換至 ${minNextShort} (目前: ${minCurShort})`,
            );
            const minSwitchSub = t4(`${minNextRo} 전환`, 'へ切替', 'Switch', '切換');
            const minBadgeTip = t4(
              `클릭: ${minNextShort}${minNextRo} 전환`,
              `クリック: ${minNextShort}へ切替`,
              `Click to switch to ${minNextShort}`,
              `點擊切換至 ${minNextShort}`,
            );
            const renderMinCycleLbl = (std, xs) =>
              std !== xs
                ? `<span class="rv-ai-lbl-std">${esc(std)}</span><span class="rv-ai-lbl-xs" aria-hidden="true">${esc(xs)}</span>`
                : esc(std);
            const minAiCycleBtnHtml = minNextModel
              ? `<button type="button" class="rv-min-tool is-ai-cycle" data-rv-switch-model="${esc(minNextModel)}" style="--prev-ai-c:${prevAiHex};--cur-ai-c:${curAiHex};--next-ai-c:${nextAiHex};" title="${esc(minSwitchTitle)}"><span class="rv-ai-peek is-prev" aria-hidden="true"></span><span class="rv-ai-cycle-stack"><span class="rv-ai-cycle-top"><i class="rv-leg-swatch" style="background:${nextAiHex};"></i><span class="rv-ai-cycle-lbl">${renderMinCycleLbl(minNextShort, minNextUltra)}</span></span><span class="rv-ai-cycle-sub">${esc(minSwitchSub)}</span></span><span class="rv-ai-peek is-next" aria-hidden="true"></span></button>`
              : `<span class="rv-min-tool is-ai-cycle is-single" style="--cur-ai-c:${curAiHex};" title="${esc(primaryFullLabel)}"><i class="rv-leg-swatch" style="background:${curAiHex};"></i><span class="rv-ai-cycle-lbl">${renderMinCycleLbl(minCurShort, minCurUltra)}</span></span>`;
            const minModelBadgeHtml = (minNextModel && !hideAnswer)
              ? `<button type="button" class="rv-min-model-tag is-switchable" data-rv-switch-model="${esc(minNextModel)}" style="--prev-ai-c:${prevAiHex};--next-ai-c:${nextAiHex};" title="${esc(minBadgeTip)}"><i class="rv-leg-swatch ${activeBarToneCls}"></i><span>${esc(minCurShort)}</span><svg class="rv-min-m-sw" width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg></button>`
              : `<span class="rv-min-model-tag" title="${esc(primaryFullLabel)}"><i class="rv-leg-swatch ${activeBarToneCls}"></i><span>${esc(minCurShort)}</span></span>`;
            const minRtPillHtml = `<span class="qz-rt-pill is-min-qz ${rtToneCls}" title="${esc(rtLongLabel)}">${esc(rtShortLabel)}</span>`;
            const minQuitQuizLbl = t4('퀴즈 끄기', 'クイズ終了', 'Exit Quiz', '關閉測驗');
            const minImgLbl = t4('이미지', '画像', 'Image', '圖片');
            const minImgTip = t4('나니키루 이미지', '何切る画像', 'What-to-Discard Image', '何切圖片');
            const minDetailLbl = t4('상세 UI', '詳細UI', 'Detail', '詳細');
            const minDetailTip = t4('상세 UI로 전환', '詳細UIに切り替え', 'Switch to Detailed UI', '切換至詳細介面');
            const minPrevRndLbl = t4('‹ 이전 국', '‹ 前の局', '‹ Prev Hand', '‹ 上一局');
            const minNextRndLbl = t4('다음 국 ›', '次の局 ›', 'Next Hand ›', '下一局 ›');
            const minPrevStepLbl = t4('‹ 이전 타패', '‹ 前の打牌', '‹ Prev Play', '‹ 上一手');
            const minNextStepLbl = t4('다음 타패 ›', '次の打牌 ›', 'Next Play ›', '下一手 ›');
            const minPrevTurnLbl = t4('‹ 이전 순', '‹ 前の巡', '‹ Prev Turn', '‹ 上一巡');
            const minNextTurnLbl = t4('다음 순 ›', '次の巡 ›', 'Next Turn ›', '下一巡 ›');
            const minPrevBadLbl = t4(`‹ 이전 ${minNavMeta.short}`, `‹ 前の${minNavMeta.short}`, `‹ Prev ${minNavMeta.short}`, `‹ 上個${minNavMeta.short}`);
            const minNextBadLbl = t4(`다음 ${minNavMeta.short} ›`, `次の${minNavMeta.short} ›`, `Next ${minNavMeta.short} ›`, `下個${minNavMeta.short} ›`);
            const minFilterTip = t4('불일치 / 부정확 / 악수 / 대악수 / 공통 악수 필터 전환', '不一致 / 不正確 / 悪手 / 大悪手 / 共通悪手 フィルター切替', 'Cycle filter: Diff / Inacc / Bad / Major / Common', '切換篩選：不一致 / 疑問手 / 惡手 / 大惡手 / 共同惡手');
            const minInfoLbl = t4('정보', '情報', 'Info', '資訊');
            const minSettingsLbl = t4('설정', '設定', 'Settings', '設定');

            if (state.quizMode) {
              if (hideAnswer) {
                const promptHint = quizActionSetup.isActionOnly
                  ? qzCopy.callPrompt
                  : (quizActionSetup.hasTileRiichi ? qzCopy.riichiHint : vtx.quizDesc);
                return `
                  <div class="rv-min-deck is-quiz-deck is-quiz-ask" id="rv-min-deck">
                    <div class="rv-min-qz-head">
                      ${minRtPillHtml}
                      <span class="rv-min-rnd">${esc(rTitle)}${curDec ? ` · ${esc(vtx.turnFmt(curDec.turn))}` : ''}</span>
                      <span class="ai-pill${quizActionSetup.isRiichiDecision ? ' is-riichi-pill' : ''}">${esc(quizCatDisplay)}</span>
                      ${minModelBadgeHtml}
                      ${qzFeedbackTogsHtml}
                    </div>
                    <div class="rv-min-qz-prompt">${esc(promptHint)}</div>
                    <div class="rv-min-qz-acts">
                      <button type="button" class="rv-min-btn is-qz-primary" data-quiz-reveal="1">${esc(vtx.quizRevealBtn)}</button>
                      ${isEmbedQuiz && typeof opts.onSkip === 'function' ? `<button type="button" class="rv-min-btn" data-quiz-skip="1">${esc(qzCopy.skipBtn)}</button>` : ''}
                      ${!isEmbedQuiz ? `<button type="button" class="rv-min-btn is-sub" data-quiz-exit="1">${esc(minQuitQuizLbl)}</button>` : ''}
                      <button type="button" class="rv-min-tool" data-rv-nanikiru-share="quiz" title="${esc(minImgTip)}">${esc(minImgLbl)}</button>
                      <button type="button" class="rv-min-tool is-detail" data-rv-uimode="detail" title="${esc(minDetailTip)}">${esc(minDetailLbl)}</button>
                    </div>
                  </div>
                `;
              }
              const qvCls = qzGr ? (qzGr.verdict === 'exact' ? 'is-exact' : (qzGr.verdict === 'good' ? 'is-good' : (qzGr.verdict === 'wrong' ? 'is-wrong' : 'is-skip'))) : 'is-skip';
              const qvIcon = qzGr ? (qzGr.verdict === 'exact' ? '✓' : (qzGr.verdict === 'good' ? '○' : (qzGr.verdict === 'wrong' ? '✕' : '•'))) : '•';
              const qvTitle = qzGr ? (qzGr.verdict === 'exact' ? qzCopy.exact : (qzGr.verdict === 'good' ? qzCopy.good : (qzGr.verdict === 'wrong' ? qzCopy.wrong : qzCopy.revealed))) : qzCopy.revealed;
              const qvComboHtml = qzGr && (qzGr.verdict === 'exact' || qzGr.verdict === 'good') && state.quizCombo >= 1
                ? `<span class="rv-min-qz-combo${state.quizCombo >= 3 ? ' is-hot' : ''}">${qzFlameSvg}${state.quizCombo}</span>`
                : '';
              if (isEmbedQuiz) {
                return `
                  <div class="rv-min-deck is-quiz-deck is-quiz-res" id="rv-min-deck">
                    <div class="rv-min-glance-box is-quiz-res-box ${qvCls}">
                      <div class="rv-min-glance-hd">
                        <span class="rv-min-qz-verdict ${qvCls}">${minRtPillHtml}<i>${qvIcon}</i><span>${esc(qvTitle)}</span>${qvComboHtml}</span>
                        ${minModelBadgeHtml}
                        ${qzFeedbackTogsHtml}
                      </div>
                      ${minVsHtml}
                    </div>
                    <div class="rv-min-qz-res-ctrl">
                      <div class="rv-min-qz-res-main">
                        ${typeof opts.onPrev === 'function' ? `<button type="button" class="rv-min-btn" data-quiz-prev="1">${esc(qzCopy.prevBtn)}</button>` : ''}
                        <button type="button" class="rv-min-btn" data-quiz-retry="1">${esc(qzCopy.retryBtn)}</button>
                        ${typeof opts.onNext === 'function' ? `<button type="button" class="rv-min-btn is-qz-primary" data-quiz-next="1">${esc(qzCopy.nextBtn)}</button>` : ''}
                      </div>
                      <div class="rv-min-qz-res-tools${minNextModel ? ' has-ai-sw' : ''}">
                        ${quizLikeBtnHtml('rv-min-tool is-qz-like')}
                        ${minNextModel ? minAiCycleBtnHtml : ''}
                        <button type="button" class="rv-min-tool is-detail" data-rv-uimode="detail" title="${esc(minDetailTip)}">${esc(minDetailLbl)}</button>
                      </div>
                    </div>
                  </div>
                `;
              }
              return `
                <div class="rv-min-deck is-quiz-review" id="rv-min-deck">
                  ${decs.length > 0 && !hideAnswer ? `<div class="rv-min-pc-tl"><div class="rv-timeline is-mob-tl is-locked" aria-label="${esc(vtx.ariaTimeline)}">${timelineHtml}</div></div>` : ''}
                  <div class="rv-min-nav-grid">
                    <button type="button" class="rv-min-btn" id="rv-min-prev-round">${esc(minPrevRndLbl)}</button>
                    <button type="button" class="rv-min-btn" id="rv-min-next-round">${esc(minNextRndLbl)}</button>
                    <button type="button" class="rv-min-btn is-sub" data-quiz-retry="1">${esc(qzCopy.retryBtn)}</button>
                    <button type="button" class="rv-min-btn is-sub" data-quiz-exit="1">${esc(minQuitQuizLbl)}</button>
                    <button type="button" class="rv-min-btn is-bad${minNavMeta.cls ? ` ${minNavMeta.cls}` : ''}" id="rv-min-prev-bad"${minNavMeta.cnt === 0 ? ' disabled' : ''}>${esc(minPrevBadLbl)}</button>
                    <button type="button" class="rv-min-btn is-bad${minNavMeta.cls ? ` ${minNavMeta.cls}` : ''}" id="rv-min-next-bad"${minNavMeta.cnt === 0 ? ' disabled' : ''}>${esc(minNextBadLbl)}</button>
                    <button type="button" class="rv-min-btn" id="rv-min-prev-turn">${esc(minPrevTurnLbl)}</button>
                    <button type="button" class="rv-min-btn" id="rv-min-next-turn">${esc(minNextTurnLbl)}</button>
                  </div>
                  <div class="rv-min-info-col">
                    <div class="rv-min-glance-box is-quiz-res-box ${qvCls}">
                      <div class="rv-min-glance-hd">
                        <span class="rv-min-qz-verdict ${qvCls}"><i>${qvIcon}</i><span>${esc(qvTitle)}</span>${qvComboHtml}</span>
                        ${minModelBadgeHtml}
                      </div>
                      ${minVsHtml}
                    </div>
                    <div class="rv-min-foot-btns">
                      <div class="rv-min-foot-row1">
                        <button type="button" class="rv-min-tool is-filter${minNavMeta.cls ? ` ${minNavMeta.cls}` : ''}" id="rv-min-filter" title="${esc(minFilterTip)}"><svg class="rv-min-flt-ico" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg><span class="rv-min-flt-txt">${esc(minNavMeta.lbl)}</span><span class="rv-min-flt-cnt">${minNavMeta.cnt}</span><svg class="rv-min-flt-sw" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg></button>
                        ${minAiCycleBtnHtml}
                      </div>
                      <div class="rv-min-foot-row2">
                        <button type="button" class="rv-min-tool" id="rv-min-info">${esc(minInfoLbl)}</button>
                        <button type="button" class="rv-min-tool" data-rv-nanikiru-share="quiz" title="${esc(minImgTip)}">${esc(minImgLbl)}</button>
                        <button type="button" class="rv-min-tool${state.dispPopOpen ? ' is-on' : ''}" id="rv-min-settings">${esc(minSettingsLbl)}</button>
                        <button type="button" class="rv-min-tool is-detail" data-rv-uimode="detail" title="${esc(minDetailTip)}">${esc(minDetailLbl)}</button>
                      </div>
                    </div>
                  </div>
                </div>
              `;
            }

            return `
              <div class="rv-min-deck" id="rv-min-deck">
                ${decs.length > 0 ? `<div class="rv-min-pc-tl"><div class="rv-timeline is-mob-tl" aria-label="${esc(vtx.ariaTimeline)}">${timelineHtml}</div></div>` : ''}
                <div class="rv-min-nav-grid">
                  <button type="button" class="rv-min-btn" id="rv-min-prev-round">${esc(minPrevRndLbl)}</button>
                  <button type="button" class="rv-min-btn" id="rv-min-next-round">${esc(minNextRndLbl)}</button>
                  <button type="button" class="rv-min-btn is-sub" id="rv-min-prev-step">${esc(minPrevStepLbl)}</button>
                  <button type="button" class="rv-min-btn is-sub" id="rv-min-next-step">${esc(minNextStepLbl)}</button>
                  <button type="button" class="rv-min-btn is-bad${minNavMeta.cls ? ` ${minNavMeta.cls}` : ''}" id="rv-min-prev-bad"${minNavMeta.cnt === 0 ? ' disabled' : ''}>${esc(minPrevBadLbl)}</button>
                  <button type="button" class="rv-min-btn is-bad${minNavMeta.cls ? ` ${minNavMeta.cls}` : ''}" id="rv-min-next-bad"${minNavMeta.cnt === 0 ? ' disabled' : ''}>${esc(minNextBadLbl)}</button>
                  <button type="button" class="rv-min-btn" id="rv-min-prev-turn">${esc(minPrevTurnLbl)}</button>
                  <button type="button" class="rv-min-btn" id="rv-min-next-turn">${esc(minNextTurnLbl)}</button>
                </div>
                <div class="rv-min-info-col">
                  <div class="rv-min-glance-box">
                    <div class="rv-min-glance-hd">
                      <span class="rv-min-rnd">${minRtPillHtml}${esc(rTitle)}${curDec ? ` · ${esc(vtx.turnFmt(curDec.turn))}` : ''}</span>
                      ${minModelBadgeHtml}
                    </div>
                    ${minBarsHtml || minVsHtml}
                  </div>
                  <div class="rv-min-foot-btns">
                    <div class="rv-min-foot-row1">
                      <button type="button" class="rv-min-tool is-filter${minNavMeta.cls ? ` ${minNavMeta.cls}` : ''}" id="rv-min-filter" title="${esc(minFilterTip)}"><svg class="rv-min-flt-ico" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg><span class="rv-min-flt-txt">${esc(minNavMeta.lbl)}</span><span class="rv-min-flt-cnt">${minNavMeta.cnt}</span><svg class="rv-min-flt-sw" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg></button>
                      ${minAiCycleBtnHtml}
                    </div>
                    <div class="rv-min-foot-row2">
                      <button type="button" class="rv-min-tool" id="rv-min-info">${esc(minInfoLbl)}</button>
                      <button type="button" class="rv-min-tool" data-rv-nanikiru-share="quiz" title="${esc(minImgTip)}">${esc(minImgLbl)}</button>
                      <button type="button" class="rv-min-tool${state.dispPopOpen ? ' is-on' : ''}" id="rv-min-settings">${esc(minSettingsLbl)}</button>
                      <button type="button" class="rv-min-tool is-detail" data-rv-uimode="detail" title="${esc(minDetailTip)}">${esc(minDetailLbl)}</button>
                    </div>
                  </div>
                </div>
              </div>
            `;
          })() : '';

          const miaiFloatPopupHtml = (() => {
            if (!hasMiaiFeature || isUiMinimal || !state.miaiFloatTab) return '';
            const isDef = state.miaiFloatTab === 'defence';
            const pinned = isDef ? state.miaiDefenceOn : state.miaiAttackOn;
            const tableInnerHtml = isDef
              ? (() => {
                  const { defCols, rowsHtml } = buildMiaiDefTableHtml(true);
                  return `
                    <div class="miai-od-body is-bad">
                      <table class="miai-od-table">
                        <thead>
                          <tr>
                            <th class="miai-od-head-th">${esc(t4('패', '牌', 'Tile', '牌'))}</th>
                            ${defCols.map((c) => `<th>${c.oppIdx !== null ? esc(c.lbl) : ''}</th>`).join('')}
                          </tr>
                        </thead>
                        <tbody>${rowsHtml}</tbody>
                      </table>
                    </div>
                  `;
                })()
              : (() => {
                  const { winModes, rowsHtml } = buildMiaiAtkTableHtml(true);
                  return `
                    <div class="miai-od-body is-good">
                      <table class="miai-od-table">
                        <thead>
                          <tr>
                            ${winModes.map((m) => `<th>${esc(m)}</th>`).join('')}
                            <th class="miai-od-head-th is-right">${esc(t4('선택', '選択', 'Move', '選擇'))}</th>
                          </tr>
                        </thead>
                        <tbody>${rowsHtml}</tbody>
                      </table>
                    </div>
                  `;
                })();
            const pinLbl = t4('패널 고정', '固定', 'Dock', '固定面板');
            return `
              <div class="miai-float-pop${isDef ? ' is-def' : ' is-atk'}" id="rv-miai-float-pop" role="dialog" aria-label="${esc(isDef ? defLblText : atkLblText)}">
                <div class="miai-float-head">
                  <div class="miai-float-tabs">
                    <button type="button" class="miai-float-tab${isDef ? ' is-active' : ''}" data-miai-float-tab="defence">${esc(defLblText)}</button>
                    <button type="button" class="miai-float-tab${!isDef ? ' is-active' : ''}" data-miai-float-tab="attack">${esc(atkLblText)}</button>
                  </div>
                  <div class="miai-float-right">
                    <label class="miai-od-switch miai-float-pin" title="${esc(pinLbl)}">
                      <input type="checkbox" id="rv-miai-float-pin"${pinned ? ' checked' : ''} />
                      <span class="rv-switch-track"></span>
                      <span>${esc(pinLbl)}</span>
                    </label>
                    <button type="button" class="miai-float-close" id="rv-miai-float-close" aria-label="${esc(vtx.closeModal)}">×</button>
                  </div>
                </div>
                <div class="miai-float-scroll">
                  ${tableInnerHtml}
                </div>
              </div>
            `;
          })();

          // Build unified Review Summary & per-round breakdown (Miai, Prism, PxR)
          const miaiReportHtml = (() => {
            if (!rounds.length) return '';
            const isPxrCur = String(rev.engine || '').toLowerCase() === 'pxr' || /^pxr/i.test(String(rev.model_version || ''));
            const engineShortName = isMiaiCur ? 'Miai' : (isPxrCur ? 'PxR' : 'Prism');
            const starPath = 'M12 2.6l2.82 5.72c.15.3.43.5.76.55l6.31.92c.82.12 1.15 1.13.55 1.71l-4.56 4.45c-.24.23-.35.57-.29.9l1.08 6.28c.14.82-.72 1.44-1.45 1.06l-5.65-2.97a1 1 0 0 0-.93 0l-5.65 2.97c-.73.38-1.59-.24-1.45-1.06l1.08-6.28c.06-.33-.05-.67-.29-.9L2.24 11.5c-.6-.58-.27-1.59.55-1.71l6.31-.92c.33-.05.61-.25.76-.55z';
            const renderMiaiStars = (val, sm = false) => [1, 2, 3, 4, 5].map((i) => {
              const fillRatio = Math.max(0, Math.min(1, val - (i - 1)));
              const clipW = Math.round(fillRatio * 24);
              return `<svg class="miai-star${sm ? ' is-sm' : ''}" viewBox="0 0 24 24" aria-hidden="true"><path class="miai-star-empty" d="${starPath}" />${clipW > 0 ? `<svg width="${clipW}" height="24" viewBox="0 0 ${clipW} 24"><path class="miai-star-full" d="${starPath}" /></svg>` : ''}</svg>`;
            }).join('');
            const tileLocName = (t) => {
              const s = String(t || '');
              if (lang === 'en') {
                const mapEn = { E: 'East', S: 'South', W: 'West', N: 'North', P: 'White', F: 'Green', C: 'Red', '5mr': 'Red 5m', '5pr': 'Red 5p', '5sr': 'Red 5s', '0m': 'Red 5m', '0p': 'Red 5p', '0s': 'Red 5s' };
                return mapEn[s] || s;
              }
              if (lang === 'ja') {
                const mapJa = { E: '東', S: '南', W: '西', N: '北', P: '白', F: '發', C: '中', '5mr': '赤5m', '5pr': '赤5p', '5sr': '赤5s', '0m': '赤5m', '0p': '赤5p', '0s': '赤5s' };
                return mapJa[s] || s;
              }
              if (lang === 'zh-tw') {
                const mapTw = { E: '東', S: '南', W: '西', N: '北', P: '白', F: '發', C: '中', '5mr': '赤5萬', '5pr': '赤5筒', '5sr': '赤5索', '0m': '赤5萬', '0p': '赤5筒', '0s': '赤5索' };
                if (mapTw[s]) return mapTw[s];
                const m = /^([1-9])([mps])$/.exec(s);
                if (m) return `${m[1]}${m[2] === 'm' ? '萬' : (m[2] === 'p' ? '筒' : '索')}`;
                return s;
              }
              const mapKo = { E: '동', S: '남', W: '서', N: '북', P: '백', F: '발', C: '중', '5mr': '적5만', '5pr': '적5통', '5sr': '적5삭', '0m': '적5만', '0p': '적5통', '0s': '적5삭' };
              if (mapKo[s]) return mapKo[s];
              const m = /^([1-9])([mps])$/.exec(s);
              if (m) return `${m[1]}${m[2] === 'm' ? '만' : (m[2] === 'p' ? '통' : '삭')}`;
              return s;
            };
            const movePhrase = (act) => {
              const s = String(act || '');
              if (s === 'skip' || s === 'none' || s === 'pass') return t4('패스', 'スルー', 'Pass', '跳過');
              if (s === 'tsumo') return t4('쯔모', 'ツモ', 'Tsumo', '自摸');
              if (s === 'ron') return t4('론', 'ロン', 'Ron', '榮和');
              if (s === 'kita' || s === 'nukidora') return t4('북 빼기', '北抜き', 'Kita', '拔北');
              if (s === 'kyushu') return t4('구종구패', '九種九牌', 'Nine Terminals', '九種九牌');
              if (s === 'riichi' || s === 'reach') return t4('리치', 'リーチ', 'Riichi', '立直');
              if (s.startsWith('riichi:')) return `${t4('리치', 'リーチ', 'Riichi', '立直')} ${tileLocName(s.slice(7))}`;
              if (s.startsWith('reach:')) return `${t4('리치', 'リーチ', 'Riichi', '立直')} ${tileLocName(s.slice(6))}`;
              if (s.startsWith('chi')) return t4('치', 'チー', 'Chi', '吃');
              if (s.startsWith('pon')) return t4('퐁', 'ポン', 'Pon', '碰');
              if (s.startsWith('kan:') || s.startsWith('daiminkan:') || s.startsWith('ankan:') || s.startsWith('kakan:') || s === 'kan' || s === 'daiminkan' || s === 'ankan' || s === 'kakan') return t4('깡', 'カン', 'Kan', '槓');
              const tn = tileLocName(s);
              return t4(`${tn} 버림`, `打 ${tn}`, `Discard ${tn}`, `打 ${tn}`);
            };
            const moveTile = (act) => {
              const s = String(act || '');
              if (s.startsWith('riichi:')) return s.slice(7);
              if (s.startsWith('reach:')) return s.slice(6);
              if (/^(?:5[mps]r|0[mps]|[1-9][mps]|[ESWNPFC])$/.test(s)) return s;
              return '';
            };
            const botStyleLbl = isMiaiCur
              ? (miaiBotCode === 'A'
                ? t4('1위 지향', 'トップ狙い', '1st-place focus', '爭一導向')
                : (miaiBotCode === 'C'
                  ? t4('라스 회피', 'ラス回避', '4th avoidance', '避四導向')
                  : (miaiBotCode === 'H'
                    ? t4('인간형', '人間寄り', 'Human-like', '人類風格')
                    : t4('균형', 'バランス', 'Balanced', '均衡'))))
              : (isPxrCur ? 'PxR 4P' : `Prism ${pnum}P`);
            const gameLenLbl = Number(rev.round_type || 0) === 1
              ? t4('일국전', '一局戦', 'Single Hand', '一局戰')
              : (rev.round_type === 2
                ? t4('동풍전', '東風戦', 'East Game', '東風戰')
                : t4('반장전', '半荘戦', 'South Game', '半莊戰'));

            let judged = 0;
            let agreementSum = 0;
            let exactMatches = 0;
            let badCnt = 0;
            let bigBadCnt = 0;
            let totalLoss = 0;
            let badTotalLoss = 0;
            let wins = 0;
            let winPoints = 0;
            let dealIns = 0;
            let dealInPoints = 0;
            let riichiCnt = 0;
            let callHands = 0;
            const mistakeList = [];
            const roundBreakdown = [];

            const ws = WINDS[lang] || WINDS.ko;
            for (let ri = 0; ri < rounds.length; ri++) {
              const r = rounds[ri];
              const wStr = ws[Math.floor(Number(r.round_no || 0) / 4) % 4];
              const kNum = (Number(r.round_no || 0) % 4) + 1;
              const hbNum = Number(r.honba || 0);
              const shortRndLbl = fmtRoundTitle(r.round_no, hbNum, lang);
              let dealtInHand = false;
              let calledHand = false;
              const horas = [];
              let ryuEv = null;
              for (const ev of (r.events || [])) {
                if (ev.type === 'hora') {
                  horas.push(ev);
                  if (Number(ev.actor ?? -1) === state.seat) {
                    wins += 1;
                    if (Array.isArray(ev.deltas)) winPoints += Number(ev.deltas[state.seat] || 0);
                  } else if (Number(ev.target ?? -1) === state.seat) {
                    if (Array.isArray(ev.deltas)) dealInPoints += Math.max(0, -Number(ev.deltas[state.seat] || 0));
                    if (!dealtInHand) { dealIns += 1; dealtInHand = true; }
                  }
                } else if (ev.type === 'ryukyoku') {
                  ryuEv = ev;
                } else if (ev.type === 'reach' && Number(ev.actor ?? -1) === state.seat) {
                  riichiCnt += 1;
                } else if ((ev.type === 'chi' || ev.type === 'pon' || ev.type === 'daiminkan') && Number(ev.actor ?? -1) === state.seat && !calledHand) {
                  callHands += 1;
                  calledHand = true;
                }
              }

              let outcomeText = t4('유국', '流局', 'Draw', '流局');
              if (horas.length > 0) {
                outcomeText = horas.map((h) => {
                  const a = Number(h.actor ?? -1);
                  const t = Number(h.target ?? a);
                  const aLbl = relSeatLabel(a, state.seat, pnum, lang);
                  const tLbl = relSeatLabel(t, state.seat, pnum, lang);
                  if (a === state.seat) {
                    return t === a
                      ? t4('쯔모', 'ツモ', 'Tsumo', '自摸')
                      : t4(`${tLbl}에게 론`, `${tLbl}からロン`, `Ron off ${tLbl}`, `榮和 ${tLbl}`);
                  }
                  if (t === state.seat) return t4(`${aLbl}에게 방총`, `${aLbl}へ放銃`, `Dealt into ${aLbl}`, `放銃 ${aLbl}`);
                  if (t === a) return t4(`${aLbl} 쯔모`, `${aLbl} ツモ`, `${aLbl} Tsumo`, `${aLbl} 自摸`);
                  return t4(`${aLbl} 론 · ${tLbl} 방총`, `${aLbl} ロン・${tLbl} 放銃`, `${aLbl} Ron off ${tLbl}`, `${aLbl} 榮和・${tLbl} 放銃`);
                }).join(' / ');
              } else if (ryuEv && ryuEv.reason && ryuEv.reason !== 'fanpai' && ryuEv.reason !== 'exhaustive_draw') {
                outcomeText = t4('유국', '流局', 'Draw', '流局');
              }

              const netDeltaArr = computeRoundNetDeltas(ri);
              const myRndDelta = Number(netDeltaArr[state.seat] || 0);
              let rJudged = 0;
              let rAgreeSum = 0;
              let rBad = 0;
              let rLoss = 0;
              let firstValPt = null;
              let lastValPt = null;

              const seatDecs = (r.decisions || []).filter((d) => d.seat === state.seat);
              for (let di = 0; di < seatDecs.length; di++) {
                const d = seatDecs[di];
                if (typeof d.value_pt === 'number' && Number.isFinite(d.value_pt)) {
                  if (firstValPt === null) firstValPt = d.value_pt;
                  lastValPt = d.value_pt;
                }
                if (!Array.isArray(d.candidates) || d.candidates.length < 2) continue;
                judged += 1;
                rJudged += 1;
                if (isMiaiCur) {
                  // Official Miai agreement: continuous closeness (actual_prob / best_prob), 1.0 on exact match
                  let closeness = 0;
                  if (d.actual_rank === 1) {
                    closeness = 1;
                  } else {
                    const maxP = Math.max(
                      Number(d.best_prob || 0),
                      ...d.candidates.map((c) => Number(c.prob || 0)),
                    );
                    closeness = maxP > 0 ? Math.max(0, Math.min(1, Number(d.prob || 0) / maxP)) : 0;
                  }
                  agreementSum += closeness;
                  rAgreeSum += closeness;
                  let loss = null;
                  if (typeof d.pt_loss === 'number' && Number.isFinite(d.pt_loss)) {
                    loss = Math.max(0, d.pt_loss);
                  } else if (typeof d.temperature === 'number' && typeof d.logit_gap === 'number') {
                    loss = Math.max(0, d.temperature * Math.max(0, d.logit_gap) * miaiScoring.ptPerUnit);
                  } else if (d.actual_rank === 1) {
                    loss = 0;
                  }
                  const lv = loss || 0;
                  totalLoss += lv;
                  rLoss += lv;
                  if (d.actual_rank === 1) {
                    exactMatches += 1;
                  } else {
                    const actProb = Number(d.prob ?? 0);
                    // Official Miai BAD_MOVE = 0.01 (played move probability < 1%)
                    const isBadMove = actProb < 0.01;
                    if (loss !== null && lv >= 1.0) {
                      bigBadCnt += 1;
                    }
                    if (isBadMove) {
                      badCnt += 1;
                      rBad += 1;
                      badTotalLoss += lv;
                    }
                    if (lv >= 0.15 || isBadMove) {
                      mistakeList.push({
                        rIdx: ri,
                        dIdx: di,
                        stepIdx: Number(d.step_idx ?? 0),
                        turn: Number(d.turn || 1),
                        shortRndLbl,
                        actual: String(d.actual || ''),
                        best: String(d.best || ''),
                        ptLoss: lv,
                        isBad: isBadMove,
                      });
                    }
                  }
                } else {
                  // Prism / PxR: exact AI-1st match rate & unifiedLossScore (same scale as decision card, e.g. -15.1)
                  const isExact = d.actual_rank === 1 || String(d.severity || '') === 'match';
                  if (isExact) {
                    agreementSum += 1;
                    rAgreeSum += 1;
                    exactMatches += 1;
                  }
                  const uScore = unifiedLossScore(d.norm_loss, d.ev_loss, primaryLossOpts);
                  const normL = uScore !== null && Number.isFinite(uScore) ? Math.max(0, uScore) : 0;
                  totalLoss += normL;
                  rLoss += normL;
                  const sev = String(d.severity || '');
                  const isBadMove = sev === 'bad' || sev === 'major' || sev === 'critical';
                  const isMajorMove = sev === 'major' || sev === 'critical';
                  if (isMajorMove) bigBadCnt += 1;
                  if (isBadMove) {
                    badCnt += 1;
                    rBad += 1;
                    badTotalLoss += normL;
                  }
                  if (!isExact && (isBadMove || normL >= 1.2)) {
                    mistakeList.push({
                      rIdx: ri,
                      dIdx: di,
                      stepIdx: Number(d.step_idx ?? 0),
                      turn: Number(d.turn || 1),
                      shortRndLbl,
                      actual: String(d.actual || ''),
                      best: String(d.best || ''),
                      ptLoss: normL,
                      isBad: isBadMove,
                    });
                  }
                }
              }

              const rAvgLoss = rJudged > 0 ? rLoss / rJudged : 0;
              const rAgreePct = rJudged > 0 ? ((rAgreeSum / rJudged) * 100).toFixed(1) : null;
              const rBadRate = rJudged > 0 ? rBad / rJudged : 0;
              const rBadPct = rJudged > 0 ? (rBadRate * 100).toFixed(1) : null;
              const rGrade = (() => {
                if (rJudged === 0) return null;
                const sc = isMiaiCur
                  ? Math.max(0, Math.min(100, 100 - rAvgLoss * 320 - rBadRate * 40))
                  : Math.max(0, Math.min(100, 100 - rAvgLoss * 24 - rBadRate * 30));
                if (sc >= 93) return 'S+';
                if (sc >= 86) return 'S';
                if (sc >= 80) return 'S-';
                if (sc >= 72) return 'A';
                if (sc >= 62) return 'B';
                if (sc >= 50) return 'C';
                return 'D';
              })();
              roundBreakdown.push({
                rIdx: ri,
                nameMain: `${wStr}${kNum}`,
                honba: hbNum,
                outcomeText,
                grade: rGrade,
                agreePct: rAgreePct,
                badPct: rBadPct,
                badVal: rBadRate * 100,
                scoreDelta: myRndDelta,
                skillPt: -rLoss,
                firstValPt,
                lastValPt,
              });
            }

            // Compute per-round luckPt from consecutive round start value_pt (or score delta fallback)
            const endSc = Array.isArray(finalScores) && finalScores.length >= pnum ? finalScores : Array(pnum).fill(miaiScoring.startPoints);
            const rankedSeats = endSc.map((sc, s) => ({ s, sc: Number(sc || 0) })).sort((a, b) => (b.sc - a.sc) || (a.s - b.s));
            const place = Math.max(1, rankedSeats.findIndex((x) => x.s === state.seat) + 1);
            const myFinalSc = Number(endSc[state.seat] ?? miaiScoring.startPoints);
            const placeBonus = miaiScoring.placePoints[place - 1] ?? 0;
            const gameResultPt = (myFinalSc - miaiScoring.startPoints) / miaiScoring.pointsPerPt + placeBonus;
            const skillPt = -totalLoss;
            const luckPt = gameResultPt - skillPt;

            for (let i = 0; i < roundBreakdown.length; i++) {
              const cur = roundBreakdown[i];
              const nxt = roundBreakdown[i + 1];
              let deltaPt;
              if (cur.firstValPt !== null && nxt && nxt.firstValPt !== null) {
                deltaPt = nxt.firstValPt - cur.firstValPt;
              } else if (cur.firstValPt !== null && !nxt) {
                deltaPt = gameResultPt - cur.firstValPt;
              } else {
                deltaPt = cur.scoreDelta / miaiScoring.pointsPerPt;
              }
              cur.luckPt = deltaPt - cur.skillPt;
            }

            const avgLossPt = judged > 0 ? totalLoss / judged : 0;
            const agreeRateVal = judged > 0 ? (agreementSum / judged) * 100 : 0;
            const badRateVal = judged > 0 ? (badCnt / judged) * 100 : 0;
            const bigBadRateVal = judged > 0 ? (bigBadCnt / judged) * 100 : 0;
            const agreeRateTxt = agreeRateVal.toFixed(1);
            const badRateTxt = badRateVal.toFixed(1);
            const bigBadRateTxt = bigBadRateVal.toFixed(1);
            const agreeLabel = isMiaiCur
              ? (lang === 'en' ? 'Agreement' : (lang === 'ja' ? 'アグリーメント' : (lang === 'zh-tw' ? '契合度' : '어그리먼트')))
              : (lang === 'en' ? 'Match' : (lang === 'ja' || lang === 'zh-tw' ? '一致率' : '일치율'));
            const agreeShortPrefix = isMiaiCur
              ? (lang === 'en' ? 'Agree' : (lang === 'ja' ? '一致度' : (lang === 'zh-tw' ? '契合' : '어그리먼트')))
              : (lang === 'en' ? 'Match' : (lang === 'ja' || lang === 'zh-tw' ? '一致' : '일치'));
            const miaiHelpCopy = {
              agreement: lang === 'en'
                ? "Measures how likely Miai is to take the action you played in each decision, relative to its own first choice. Unlike exact match rate, which only counts picking Miai's #1 choice, close alternatives still receive partial credit. According to Miai's analysis, agreement correlates with player strength."
                : lang === 'ja'
                  ? '各局面で自分の打牌をMiaiが最善手と比べてどれほど選びやすいと見ているかを平均した指標です。最善手と完全に一致した割合である一致率とは異なり、最善手に近い次善手を選んだ場合もその分だけ反映されます。Miaiの分析によると、アグリーメントは打ち手の実力と一定の相関を示します。'
                  : lang === 'zh-tw'
                    ? '衡量在每個決策中，Miai 相對於自身首選有多大傾向採取你實際打出的選擇。這與只計算完全命中首選的一致率不同，接近首選的次佳打法也會獲得相應分數。根據 Miai 的分析，契合度與雀士的實力具有一定的相關性。'
                    : '각 장면에서 내가 둔 수를 Miai가 자신의 최선 수와 비교해 얼마나 선택할 만하다고 보는지 평균낸 지표입니다. Miai의 1순위 추천과 완전히 똑같이 둔 비율인 일치율과는 다르며, 최선 수에 가까운 차선책을 골랐을 때도 그만큼 점수가 반영됩니다. Miai 분석에 따르면 어그리먼트는 플레이어의 실력과 일정한 상관관계를 보입니다.',
              blunder: lang === 'en'
                ? 'The share of decisions where Miai would choose the action you played with less than 1% probability.'
                : lang === 'ja'
                  ? '自分が選んだ手をMiaiが1%未満の確率でしか選ばない局面の割合です。'
                  : lang === 'zh-tw'
                    ? 'Miai 選擇你實際打出的那一手之機率低於 1% 的決策比例。'
                    : 'Miai가 내가 둔 수를 1% 미만의 확률로만 선택할 장면의 비율입니다.',
            };
            const seatGrade = seatInfo.grade || (() => {
              if (judged === 0) return null;
              const sc = Math.max(0, Math.min(100, 100 - avgLossPt * 320 - (badCnt / judged) * 40));
              if (sc >= 93) return 'S+';
              if (sc >= 86) return 'S';
              if (sc >= 80) return 'S-';
              if (sc >= 72) return 'A';
              if (sc >= 62) return 'B';
              if (sc >= 50) return 'C';
              return 'D';
            })();
            const seatRatingNum = seatInfo.rating != null && Number.isFinite(Number(seatInfo.rating)) ? Number(seatInfo.rating) : null;
            const fmtSignedPt = (v, digits = 1) => {
              const pow = Math.pow(10, digits);
              const r = Math.round(v * pow) / pow;
              if (Math.abs(r) < 0.5 / pow) return `±${(0).toFixed(digits)}`;
              return r > 0 ? `+${r.toFixed(digits)}` : `−${Math.abs(r).toFixed(digits)}`;
            };
            const fmtSignedScore = (d) => (d > 0 ? `+${d.toLocaleString()}` : (d < 0 ? `−${Math.abs(d).toLocaleString()}` : '±0'));
            const isGoodGrade = seatGrade === 'S+' || seatGrade === 'S' || seatGrade === 'S-' || seatGrade === 'A';
            const isBadGrade = seatGrade === 'C' || seatGrade === 'D';
            const skillVerdictCls = isGoodGrade ? 'is-good' : (isBadGrade ? 'is-bad' : 'is-even');
            const skillVerdictLbl = isGoodGrade
              ? t4('실력 좋음', '好内容', 'Strong play', '發揮出色')
              : (isBadGrade ? t4('실력 아쉬움', '要改善', 'Needs work', '尚有改進空間') : t4('실력 보통', '標準的', 'Solid play', '發揮穩健'));
            const luckVerdictCls = luckPt >= 20 ? 'is-good' : (luckPt <= -20 ? 'is-bad' : 'is-even');
            const luckVerdictLbl = luckPt >= 20
              ? t4('운 좋음', '好調', 'Good luck', '運氣不錯')
              : (luckPt <= -20 ? t4('운 나쁨', '不調', 'Bad luck', '運氣欠佳') : t4('운 보통', '普通', 'Average luck', '運氣普通'));
            const placeTxt = lang === 'en' ? `#${place}` : (lang === 'ja' || lang === 'zh-tw' ? `${place}位` : `${place}위`);
            const basisTip = t4(
              `${miaiScoring.placePoints.map((pt, i) => `${i + 1}위 ${pt > 0 ? `+${pt}` : pt}pt`).join(' / ')} · ${miaiScoring.pointsPerPt.toLocaleString()}점당 1pt`,
              `${miaiScoring.placePoints.map((pt, i) => `${i + 1}位 ${pt > 0 ? `+${pt}` : pt}pt`).join(' / ')} · ${miaiScoring.pointsPerPt.toLocaleString()}点あたり 1pt`,
              `${miaiScoring.placePoints.map((pt, i) => `#${i + 1} ${pt > 0 ? `+${pt}` : pt}pt`).join(' / ')} · 1pt per ${miaiScoring.pointsPerPt.toLocaleString()} pts`,
              `${miaiScoring.placePoints.map((pt, i) => `${i + 1}位 ${pt > 0 ? `+${pt}` : pt}pt`).join(' / ')} · 每 ${miaiScoring.pointsPerPt.toLocaleString()} 點 1pt`,
            );

            // Split bar proportions (matching miai.gmsin.dev ph-split!)
            const maxAbs = Math.max(Math.abs(skillPt), Math.abs(luckPt), 0.1);
            const negSpan = Math.max(Math.abs(Math.min(0, skillPt)), Math.abs(Math.min(0, luckPt)), 0.1);
            const posSpan = Math.max(Math.max(0, skillPt), Math.max(0, luckPt), 0.1);
            const totalSpan = negSpan + posSpan;
            const zeroPct = (negSpan / totalSpan) * 100;
            const barStyleFor = (v) => {
              const w = Math.min(50, (Math.abs(v) / Math.max(maxAbs, totalSpan * 0.5)) * 50);
              const pctW = (Math.abs(v) / totalSpan) * 100;
              if (v < 0) return `left:${Math.max(0, zeroPct - pctW).toFixed(2)}%;width:${Math.min(zeroPct, pctW).toFixed(2)}%;`;
              return `left:${zeroPct.toFixed(2)}%;width:${Math.min(100 - zeroPct, pctW).toFixed(2)}%;`;
            };

            const worstTop = [...mistakeList].sort((a, b) => b.ptLoss - a.ptLoss).slice(0, 3);
            const firstMistake = mistakeList.find((m) => m.isBad) || mistakeList[0] || null;
            const scoreNetFromStart = myFinalSc - miaiScoring.startPoints;
            const activeTab = state.miaiReportTab === 'hands' ? 'hands' : 'summary';

            const repBadWord = t4('악수', '悪手', 'Blunder', '惡手');
            const repLossWord = t4('손실', '損失', 'Loss', '損失');
            const repBlunderRateLbl = t4('악수율', '悪手率', 'Blunder', '惡手率');
            const repBlunderRateTitle = t4('악수율', '悪手率', 'Blunder Rate', '惡手率');
            const repMajorRateLbl = t4('대악수율', '大悪手率', 'Major', '大惡手率');
            const repRecWord = t4('추천', '推奨', 'recommends', '推薦');

            const worstRowsHtml = worstTop.length > 0
              ? `
                <div class="miai-worst-card">
                  <div class="miai-sub-title"><strong>${esc(t4('주요 악수 장면', '主な悪手シーン', 'Key Mistakes', '主要惡手局面'))}</strong><span class="muted">${esc(t4('클릭 시 이동', 'クリックで移動', 'Click to jump', '點擊跳轉'))}</span></div>
                  <div class="miai-worst-list">
                    ${worstTop.map((m) => {
                      const t = moveTile(m.actual);
                      return `
                        <button type="button" class="miai-worst-row" data-miai-jump-round="${m.rIdx}" data-miai-jump-dec="${m.dIdx}">
                          <span class="miai-worst-face">${t ? renderTile(t, { size: 'sm' }) : `<span class="miai-od-verb">${esc(movePhrase(m.actual))}</span>`}</span>
                          <span class="miai-worst-words">
                            <b>${esc(movePhrase(m.actual))}</b>
                            <span>${esc(m.shortRndLbl)} ${esc(vtx.turnFmt(m.turn))} · ${esc(engineShortName)} ${esc(repRecWord)} ${esc(movePhrase(m.best))}</span>
                          </span>
                          <b class="miai-worst-loss">${isMiaiCur ? `−${m.ptLoss.toFixed(2)}pt` : `−${m.ptLoss.toFixed(1)}`}</b>
                        </button>
                      `;
                    }).join('')}
                  </div>
                </div>
              `
              : '';

            const handsTabHtml = `
              <div class="miai-hands-wrap">
                <div class="miai-hands-total">
                  <b>${esc(t4('전체', '合計', 'Total', '總計'))}</b>
                  <div class="miai-stars-row">${renderGradeBadge(seatGrade, { size: 'sm', empty: '-' })}${seatRatingNum != null ? `<strong>${seatRatingNum.toFixed(1)}</strong>` : ''}</div>
                  <div class="miai-hands-figs">
                    <b class="${scoreNetFromStart > 0 ? 'is-pos' : (scoreNetFromStart < 0 ? 'is-neg' : '')}">${esc(fmtSignedScore(scoreNetFromStart))}</b>
                    <span>${esc(agreeShortPrefix)} ${agreeRateTxt}% · ${esc(repBadWord)} ${badRateTxt}%</span>
                  </div>
                </div>
                <div class="miai-hands-list">
                  ${roundBreakdown.map((rb) => `
                    <button type="button" class="miai-hand-row" data-miai-jump-round="${rb.rIdx}">
                      <span class="miai-hand-name"><b>${esc(rb.nameMain)}</b>${rb.honba > 0 ? `<small>${esc(t4(`${rb.honba}본장`, `${rb.honba}本場`, `${rb.honba}B`, `${rb.honba}本場`))}</small>` : ''}</span>
                      <span class="miai-hand-mid">
                        <span class="miai-hand-out">${esc(rb.outcomeText)}</span>
                        <span class="miai-stars-row">${renderGradeBadge(rb.grade, { size: 'xs', empty: '-' })}${rb.agreePct != null ? `<span class="miai-who-sub" style="margin-left:4px;">${esc(agreeShortPrefix)} ${rb.agreePct}%${rb.badVal > 0 ? ` · ${esc(repBadWord)} ${rb.badPct}%` : ''}</span>` : ''}</span>
                      </span>
                      <span class="miai-hands-figs">
                        <b class="${rb.scoreDelta > 0 ? 'is-pos' : (rb.scoreDelta < 0 ? 'is-neg' : '')}">${esc(fmtSignedScore(rb.scoreDelta))}</b>
                        <span>${isMiaiCur ? `${esc(repLossWord)} ▲${Math.abs(rb.skillPt).toFixed(2)}pt` : `${esc(repLossWord)} ▲${Math.abs(rb.skillPt).toFixed(1)}`}</span>
                      </span>
                      <span class="miai-hand-chev" aria-hidden="true">›</span>
                    </button>
                  `).join('')}
                </div>
              </div>
            `;

            const activeHelpKey = state.miaiReportHelpKey || null;
            const activeHelpTitle = activeHelpKey === 'agreement'
              ? agreeLabel
              : activeHelpKey === 'blunder'
                ? repBlunderRateTitle
                : '';
            const activeHelpBody = activeHelpKey ? (miaiHelpCopy[activeHelpKey] || '') : '';
            const scoreWithUnit = t4(
              `${myFinalSc.toLocaleString()}점`,
              `${myFinalSc.toLocaleString()}点`,
              `${myFinalSc.toLocaleString()} pts`,
              `${myFinalSc.toLocaleString()}點`,
            );
            const summaryTabHtml = `
              <div class="miai-report-card">
                <div class="miai-report-head">
                  <div class="miai-report-head-l">
                    <span class="miai-place-pill is-p${place}">${esc(placeTxt)}</span>
                    <div class="miai-who-stack">
                      <strong>${esc(seatInfo.display_name || `P${state.seat + 1}`)}</strong>
                      <span class="miai-who-sub">${esc(scoreWithUnit)} · ${esc(gameLenLbl)} · ${esc(botStyleLbl)}</span>
                    </div>
                  </div>
                  <div class="miai-head-rating">
                    <div class="miai-stars-row">${renderGradeBadge(seatGrade, { size: 'md', empty: '-' })}${seatRatingNum != null ? `<strong>${seatRatingNum.toFixed(1)}</strong>` : ''}</div>
                  </div>
                </div>
                <div class="miai-report-rates is-three">
                  <div class="miai-rate-box">
                    <strong>${agreeRateTxt}%</strong>
                    <span class="miai-rate-lbl">${esc(agreeLabel)}${isMiaiCur ? `<button type="button" class="miai-help-q${activeHelpKey === 'agreement' ? ' is-open' : ''}" data-miai-rep-help="agreement" aria-expanded="${activeHelpKey === 'agreement' ? 'true' : 'false'}" aria-label="${esc(t4(`${agreeLabel} 설명`, `${agreeLabel}の説明`, `About ${agreeLabel}`, `${agreeLabel}說明`))}">?</button>` : ''}</span>
                  </div>
                  <div class="miai-rate-box">
                    <strong class="${badRateVal > 0 ? 'is-neg' : ''}">${badRateTxt}%</strong>
                    <span class="miai-rate-lbl">${esc(repBlunderRateLbl)}${isMiaiCur ? `<button type="button" class="miai-help-q${activeHelpKey === 'blunder' ? ' is-open' : ''}" data-miai-rep-help="blunder" aria-expanded="${activeHelpKey === 'blunder' ? 'true' : 'false'}" aria-label="${esc(t4('악수율 설명', '悪手率の説明', 'About Blunder Rate', '惡手率說明'))}">?</button>` : ''}</span>
                  </div>
                  <div class="miai-rate-box">
                    <strong class="${bigBadRateVal > 0 ? 'is-neg' : ''}">${bigBadRateTxt}%</strong>
                    <span class="miai-rate-lbl">${esc(repMajorRateLbl)}</span>
                  </div>
                </div>
                ${
                  isMiaiCur && activeHelpBody
                    ? `<div class="miai-help-card" role="note">
                        <div class="miai-help-card-hd">
                          <strong>${esc(activeHelpTitle)}</strong>
                          <button type="button" class="miai-help-x" data-miai-rep-help="" aria-label="${esc(t4('설명 닫기', '説明を閉じる', 'Close help', '關閉說明'))}">×</button>
                        </div>
                        <p>${esc(activeHelpBody)}</p>
                      </div>`
                    : ''
                }
                ${worstRowsHtml}
                <div class="miai-report-stats">
                  <div class="miai-stat" title="${esc(basisTip)}"><span>${esc(isMiaiCur ? t4('추정 평균 손실', '推定平均損失', 'Est. Avg Loss', '預估平均損失') : t4('평균 통일 손실', '平均統一損失', 'Avg Norm Loss', '平均標準損失'))}</span><b>${isMiaiCur ? `▲${avgLossPt.toFixed(3)}pt` : `▲${avgLossPt.toFixed(2)}`}</b></div>
                  <div class="miai-stat"><span>${esc(t4('악수 누적 손실', '悪手累計損失', 'Total Blunder Loss', '惡手累計損失'))}</span><b>${isMiaiCur ? `▲${badTotalLoss.toFixed(1)}pt` : `▲${badTotalLoss.toFixed(1)}`}</b></div>
                  <div class="miai-stat"><span>${esc(t4('국 수', '局数', 'Hands', '局數'))}</span><b>${rounds.length}</b></div>
                  <div class="miai-stat"><span>${esc(t4('판단 횟수', '判断回数', 'Decisions', '判斷次數'))}</span><b>${judged}</b></div>
                  <div class="miai-stat"><span>${esc(t4('화료', '和了', 'Wins', '和牌'))}</span><b>${wins} (${winPoints.toLocaleString()})</b></div>
                  <div class="miai-stat"><span>${esc(t4('방총', '放銃', 'Deal-ins', '放銃'))}</span><b>${dealIns} (${dealInPoints.toLocaleString()})</b></div>
                  <div class="miai-stat"><span>${esc(t4('리치', '立直', 'Riichi', '立直'))}</span><b>${riichiCnt}</b></div>
                  <div class="miai-stat"><span>${esc(t4('울기 국 수', '副露局数', 'Open Hands', '副露局數'))}</span><b>${callHands}</b></div>
                </div>
              </div>
            `;

            const reportFootHtml = `
              <div class="miai-report-foot is-pinned">
                ${firstMistake ? `<button type="button" class="miai-primary-cta" data-miai-jump-round="${firstMistake.rIdx}" data-miai-jump-dec="${firstMistake.dIdx}">${esc(t4('첫 악수부터 보기', '最初の悪手から見る', 'Jump to First Mistake', '從第一個惡手開始'))}</button>` : ''}
                <button type="button" class="miai-secondary-cta" data-miai-jump-start="1">${esc(t4('처음부터 보기', '最初から見る', 'Start from Beginning', '從頭開始看'))}</button>
              </div>
            `;

            return { summaryTabHtml, handsTabHtml, reportFootHtml, activeTab };
          })();

          const miaiReportBodyHtml = miaiReportHtml
            ? `
              <div class="miai-rep-tabs" role="tablist">
                <button type="button" class="miai-rep-tab${miaiReportHtml.activeTab === 'summary' ? ' is-active' : ''}" data-miai-rep-tab="summary">${esc(t4('요약', '要約', 'Summary', '摘要'))}</button>
                <button type="button" class="miai-rep-tab${miaiReportHtml.activeTab === 'hands' ? ' is-active' : ''}" data-miai-rep-tab="hands">${esc(t4('국별', '局別', 'By Hand', '各局'))}</button>
                <button type="button" class="miai-rep-tab" data-miai-jump-start="1">${esc(t4('처음부터', '最初から', 'From Start', '從頭開始'))}</button>
              </div>
              <div class="miai-rep-scroll">${miaiReportHtml.activeTab === 'hands' ? miaiReportHtml.handsTabHtml : miaiReportHtml.summaryTabHtml}</div>
              ${miaiReportHtml.reportFootHtml}
            `
            : '';

          const repTitleText = t4('복기 요약', '検討要約', 'Review Summary', '檢討摘要');
          const miaiReportModalHtml = (state.miaiReportOpen && miaiReportBodyHtml)
            ? `
              <div class="rv-ov-backdrop is-miai-report-fixed" id="rv-miai-report-modal" role="dialog" aria-modal="true" aria-label="${esc(repTitleText)}">
                <div class="rv-ov-dialog miai-report-dialog">
                  <div class="rv-ov-head">
                    <div class="rv-ov-head-l">
                      <strong>${esc(repTitleText)}</strong>
                      ${renderModelPill(rev.model_version, { compact: true })}
                    </div>
                    <button type="button" class="rv-ov-close" id="rv-miai-report-close" aria-label="${esc(vtx.closeModal)}">×</button>
                  </div>
                  ${miaiReportBodyHtml}
                </div>
              </div>
            `
            : '';

          const gameEndModalHtml = (() => {
            if (!state.showGameSummary || !rounds.length) return '';
            const SEAT_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ec4899'];
            const shortRoundTick = (r) => {
              const ws = WINDS[lang] || WINDS.ko;
              const w = ws[Math.floor(Number(r.round_no || 0) / 4) % 4];
              const k = (Number(r.round_no || 0) % 4) + 1;
              const hb = Number(r.honba || 0);
              return hb > 0 ? `${w}${k}-${hb}` : `${w}${k}`;
            };

            // Build score timeline: point 0 = round 0 start, point k = after round k-1 (k = 1..rounds.length)
            const timelineScores = [];
            const tickLabels = [vtx.geStartLbl];
            const firstBase = Array.isArray(rounds[0].scores) && rounds[0].scores.length >= pnum
              ? rounds[0].scores.slice(0, pnum).map((x) => Number(x || 0))
              : Array(pnum).fill(initDefScore);
            timelineScores.push(firstBase);
            for (let i = 0; i < rounds.length; i++) {
              const nxt = rounds[i + 1];
              if (nxt && Array.isArray(nxt.scores) && nxt.scores.length >= pnum) {
                timelineScores.push(nxt.scores.slice(0, pnum).map((x) => Number(x || 0)));
              } else {
                const base = Array.isArray(rounds[i].scores) && rounds[i].scores.length >= pnum
                  ? rounds[i].scores.slice(0, pnum).map((x) => Number(x || 0))
                  : timelineScores[timelineScores.length - 1];
                const d = computeRoundNetDeltas(i);
                timelineScores.push(base.map((sc, s) => sc + (d[s] || 0)));
              }
              tickLabels.push(i === rounds.length - 1 ? vtx.geEndLbl : shortRoundTick(rounds[i]));
            }
            const endScores = timelineScores[timelineScores.length - 1] || finalScores;

            // Standings sorted by final score desc (tie-break by seat index asc)
            const standings = Array.from({ length: pnum }, (_, s) => ({
              seat: s,
              score: Number(endScores[s] || 0),
              info: (rev.seats || [])[s] || {},
              other: state.compareModels && state.otherReview && Array.isArray(state.otherReview.seats)
                ? state.otherReview.seats[s]
                : null,
              color: SEAT_COLORS[s % SEAT_COLORS.length],
            })).sort((a, b) => (b.score - a.score) || (a.seat - b.seat));

            const rankBadgeTxt = (rk) => (lang === 'ja' || lang === 'zh-tw' ? `${rk}位` : (lang === 'en' ? `#${rk}` : `${rk}위`));
            const standingsRowsHtml = standings.map((row, rIdx) => {
              const rk = rIdx + 1;
              const s = row.info;
              const isCur = row.seat === state.seat;
              const badCls = (s.bad_move_rate || 0) >= 12 ? ' is-bad-hi' : '';
              const otherMini = row.other && row.other.rating != null
                ? `<span class="rv-ge-other ${otherIsHolo2 ? 'is-holo2' : 'is-prism'}" title="${esc(otherFullLabel)}">${esc(otherShortLabel)} ${Number(row.other.rating).toFixed(1)}</span>`
                : '';
              const deltaFromInit = row.score - initDefScore;
              const dSign = deltaFromInit > 0 ? `+${deltaFromInit.toLocaleString()}` : deltaFromInit.toLocaleString();
              const dCls = deltaFromInit > 0 ? 'is-pos' : (deltaFromInit < 0 ? 'is-neg' : 'is-zero');
              return `
                <tr class="${isCur ? 'is-pov' : ''}" data-rv-ge-seat="${row.seat}">
                  <td class="rv-ge-rk"><span class="rv-ge-rk-badge rk-${rk}">${esc(rankBadgeTxt(rk))}</span></td>
                  <td class="rv-ge-who">
                    <div class="rv-ge-who-in">
                      <i class="rv-ge-swatch" style="background:${row.color};"></i>
                      <span class="rv-ge-name">${esc(s.display_name || `P${row.seat + 1}`)}</span>
                      ${isCur ? `<span class="rv-rpop-pov">${esc(vtx.povBadge)}</span>` : ''}
                    </div>
                  </td>
                  <td class="rv-ge-sc">
                    <div class="rv-ge-sc-in">
                      <strong>${row.score.toLocaleString()}</strong>
                      <span class="rv-ge-sc-diff ${dCls}">${dSign}</span>
                    </div>
                  </td>
                  <td class="rv-ge-ai">
                    <span class="ai-inline-row" style="justify-content:flex-end;gap:4px;">
                      ${s.grade ? renderGradeBadge(s.grade, { size: 'xs' }) : ''}
                      ${renderRatingPill(s.rating)}
                      ${otherMini}
                    </span>
                  </td>
                  <td class="rv-ge-num">${fmtPct(s.match_rate)}</td>
                  <td class="rv-ge-num">${renderBadRatePill(s.bad_move_rate, { count: s.bad_moves || 0, major: s.major_blunders || 0 })}</td>
                  ${hasConsensus ? `<td class="rv-ge-num" title="${esc(consensusTipTxt)}">${consensus.bySeat[row.seat] ? renderBadRatePill(consensus.bySeat[row.seat].rate, { count: consensus.bySeat[row.seat].commonBad }) : '-'}</td>` : ''}
                </tr>
              `;
            }).join('');

            // Build crisp SVG score trajectory line chart
            const W = 540;
            const H = 196;
            const padL = 44;
            const padR = 16;
            const padT = 14;
            const padB = 26;
            const plotW = W - padL - padR;
            const plotH = H - padT - padB;
            const allVals = timelineScores.flat();
            const rawMin = Math.min(...allVals, initDefScore - 5000);
            const rawMax = Math.max(...allVals, initDefScore + 5000);
            const stepUnit = (rawMax - rawMin) > 50000 ? 20000 : ((rawMax - rawMin) > 26000 ? 10000 : 5000);
            let yMin = Math.floor(rawMin / stepUnit) * stepUnit;
            let yMax = Math.ceil(rawMax / stepUnit) * stepUnit;
            if (yMax - yMin < 10000) {
              yMin -= 5000;
              yMax += 5000;
            }
            const nPts = timelineScores.length;
            const xOf = (i) => (nPts <= 1 ? padL + plotW * 0.5 : padL + (i / (nPts - 1)) * plotW);
            const yOf = (v) => padT + ((yMax - v) / (yMax - yMin)) * plotH;

            // Gridlines & Y labels
            const gridLines = [];
            for (let v = yMin; v <= yMax; v += stepUnit) {
              const y = yOf(v);
              const isBase = v === initDefScore;
              const lbl = v === 0 ? '0' : `${(v / 1000).toFixed(v % 1000 === 0 ? 0 : 1)}k`;
              gridLines.push(`
                <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" class="rv-ge-grid${isBase ? ' is-base' : ''}" />
                <text x="${padL - 6}" y="${(y + 3.5).toFixed(1)}" class="rv-ge-ylab">${esc(lbl)}</text>
              `);
            }
            // Also draw baseline at initDefScore if not aligned with stepUnit
            if (initDefScore > yMin && initDefScore < yMax && (initDefScore - yMin) % stepUnit !== 0) {
              const y = yOf(initDefScore);
              gridLines.push(`<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" class="rv-ge-grid is-base" />`);
            }

            // X labels (auto-thin if many rounds)
            const labelStride = nPts > 14 ? 3 : (nPts > 9 ? 2 : 1);
            const xLabels = tickLabels.map((lbl, i) => {
              const show = i === 0 || i === nPts - 1 || i % labelStride === 0;
              if (!show) return '';
              return `<text x="${xOf(i).toFixed(1)}" y="${H - 7}" class="rv-ge-xlab">${esc(lbl)}</text>`;
            }).join('');

            // Draw non-POV lines first, POV line on top
            const seatDrawOrder = Array.from({ length: pnum }, (_, s) => s).sort((a, b) => (a === state.seat ? 1 : (b === state.seat ? -1 : a - b)));
            const linesSvg = seatDrawOrder.map((s) => {
              const color = SEAT_COLORS[s % SEAT_COLORS.length];
              const isCur = s === state.seat;
              const sName = (rev.seats || [])[s]?.display_name || `P${s + 1}`;
              const ptsStr = timelineScores.map((sc, i) => `${xOf(i).toFixed(1)},${yOf(sc[s]).toFixed(1)}`).join(' ');
              const dots = timelineScores.map((sc, i) => {
                const rIdx = Math.min(rounds.length - 1, Math.max(0, i - 1));
                const prevVal = i > 0 ? Number(timelineScores[i - 1][s]) : Number(sc[s]);
                const stepDiff = Number(sc[s]) - prevVal;
                const diffTxt = i > 0 && stepDiff !== 0 ? ` (${stepDiff > 0 ? '+' : ''}${stepDiff.toLocaleString()})` : '';
                const tipTxt = `${sName} · ${tickLabels[i]}: ${Number(sc[s]).toLocaleString()}${diffTxt}`;
                return `<circle cx="${xOf(i).toFixed(1)}" cy="${yOf(sc[s]).toFixed(1)}" r="${isCur ? 3.8 : 2.9}" fill="${color}" class="rv-ge-dot" data-rv-ge-round="${rIdx}"><title>${esc(tipTxt)}</title></circle>`;
              }).join('');
              return `
                <g class="rv-ge-series${isCur ? ' is-pov' : ''}">
                  <polyline fill="none" stroke="${color}" stroke-width="${isCur ? 2.8 : 1.9}" stroke-linejoin="round" stroke-linecap="round" opacity="${isCur ? 1 : 0.8}" points="${ptsStr}" />
                  ${dots}
                </g>
              `;
            }).join('');

            const legendHtml = standings.map((row) => {
              const sName = row.info.display_name || `P${row.seat + 1}`;
              return `<span class="rv-ge-leg-item${row.seat === state.seat ? ' is-pov' : ''}"><i class="rv-ge-swatch" style="background:${row.color};"></i><span>${esc(sName)}</span><b>${row.score.toLocaleString()}</b></span>`;
            }).join('');

            return `
              <div class="rv-ov-backdrop rv-res-backdrop rv-ge-backdrop" id="rv-game-end-modal" role="dialog" aria-modal="true" aria-label="${esc(vtx.geTitle)}">
                <div class="rv-ov-dialog rv-ge-dialog">
                  <div class="rv-ov-head rv-res-head">
                    <div class="rv-ov-head-l">
                      <span class="rv-res-badge is-win">${esc(vtx.geTitle)}</span>
                      <strong>${esc(vtx.geRoundsMeta(rounds.length))}</strong>
                      ${renderModelPill(rev.model_version, { compact: true })}
                      ${hasConsensus ? `<span class="rv-ge-consensus-pill" title="${esc(consensusTipTxt)}">${esc(cTx.commonShort)} · ${esc(cTx.modelsUnit(consensus.modelCount))}</span>` : ''}
                    </div>
                    <button type="button" class="rv-ov-close" id="rv-ge-close" aria-label="${esc(vtx.closeModal)}" title="${esc(vtx.closeModal)}">×</button>
                  </div>
                  <div class="rv-ge-body">
                    ${miaiReportBodyHtml}
                    <div class="rv-ge-chart-card">
                      <div class="rv-ge-chart-head">
                        <strong>${esc(vtx.geChartTitle)}</strong>
                        <span class="muted">${esc(vtx.geChartHint)}</span>
                      </div>
                      <div class="rv-ge-legend">${legendHtml}</div>
                      <div class="rv-ge-svg-wrap">
                        <svg class="rv-ge-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="${esc(vtx.geChartTitle)}">
                          ${gridLines.join('')}
                          ${xLabels}
                          ${linesSvg}
                        </svg>
                      </div>
                    </div>
                    <div class="rv-res-scores-wrap rv-ge-tbl-wrap">
                      <table class="rv-res-scores rv-ge-tbl">
                        <thead>
                          <tr>
                            <th style="text-align:center;">${esc(vtx.geColRank)}</th>
                            <th style="text-align:left;">${esc(vtx.thPlayer)}</th>
                            <th>${esc(vtx.geColScore)}</th>
                            <th>${esc(vtx.thRating)}</th>
                            <th>${esc(vtx.thMatch)}</th>
                            <th>${esc(vtx.thBadRate)}</th>
                            ${hasConsensus ? `<th title="${esc(consensusTipTxt)}">${esc(cTx.commonRateLbl)}</th>` : ''}
                          </tr>
                        </thead>
                        <tbody>${standingsRowsHtml}</tbody>
                      </table>
                    </div>
                  </div>
                  <div class="rv-res-actions rv-ge-actions">
                    <button type="button" class="rv-res-btn is-back" id="rv-ge-prev">◀ ${esc(vtx.geBackLastBtn)}</button>
                    <div class="rv-ge-actions-r">
                      ${hasConsensus && seatConsensus ? `<button type="button" class="rv-res-btn is-common" id="rv-ge-common"${seatConsensus.commonBad === 0 ? ' disabled' : ''} title="${esc(consensusTipTxt)}">${esc(cTx.viewCommonBtn(seatConsensus.commonBad))}</button>` : ''}
                      <button type="button" class="rv-res-btn is-back" id="rv-ge-restart">↺ ${esc(vtx.geRestartBtn)}</button>
                      <button type="button" class="rv-res-btn is-next" id="rv-ge-close-btn">${esc(vtx.closeModal)}</button>
                    </div>
                  </div>
                </div>
              </div>
            `;
          })();

          const headerBrandLbl = isEmbedQuiz
            ? (lang === 'ja' ? 'クイズ局面' : (lang === 'en' ? 'Quiz Position' : (lang === 'zh-tw' ? '測驗局面' : '퀴즈 국면')))
            : (lang === 'ja' ? 'AI解析' : (lang === 'en' ? 'AI Review' : (lang === 'zh-tw' ? 'AI 檢討' : 'AI 복기')));
          const curFxStep = `${paipuId}|${state.roundIdx}|${state.eventIdx}|${state.seat}`;
          const curFxRev = state.quizRevealed ? '1' : '0';
          const preservedQuizFx = [];
          if (state.quizMode) {
            const prevSelfBar = document.getElementById('rv-self-bar');
            if (prevSelfBar) {
              const nowFxTs = Date.now();
              prevSelfBar.querySelectorAll('.qz-combo-fx, .qz-combo-break').forEach((el) => {
                const exp = Number(el.dataset.qzFxExpire || 0);
                const st = Number(el.dataset.qzFxStart || 0);
                if (exp > nowFxTs + 60 && el.dataset.qzFxStep === curFxStep && el.dataset.qzFxRev === curFxRev) {
                  preservedQuizFx.push({ el, elapsed: Math.max(0, nowFxTs - st), remain: exp - nowFxTs });
                }
              });
            }
          }
          const prevDcardScrollTop = state.compareFilterOpen
            ? (root.querySelector('.rv-side-col > .rv-dcard, .rv-dcard')?.scrollTop || 0)
            : 0;
          const prevWinScrollY = state.compareFilterOpen ? window.scrollY : 0;
          const prevOvGridScrollTop = state.overviewModalOpen
            ? (root.querySelector('#rv-overview-modal .rv-ov-grid')?.scrollTop || 0)
            : 0;
          const prevOvKscrollTop = state.overviewModalOpen
            ? (root.querySelector('#rv-overview-modal .rv-ov-kscroll')?.scrollTop || 0)
            : 0;
          const prevLedgerScrollTop = state.ledgerPopOpen
            ? (root.querySelector('#rv-ledger-pop .rv-kpop-scroll')?.scrollTop || 0)
            : 0;
          const prevModelSwitchScrollLeft = root.querySelector('.rv-model-switch')?.scrollLeft || 0;
          const prevSevBucketsScrollLeft = root.querySelector('.rv-sev-buckets')?.scrollLeft || 0;
          const prevDockModelScrollLeft = root.querySelector('.rv-dock-model-bar')?.scrollLeft || 0;
          root.setAttribute('data-rv-model-tone', primaryToneAttr);
          const roomStyleParts = [];
          const availRoomW = Math.min(window.innerWidth || 1440, showMiaiPanels ? 1880 : 1680) - 28;
          let effSideW = state.desktopSideColW;
          let effDefW = state.miaiDefW;
          let effAtkW = state.miaiAtkW;
          if (showMiaiPanels && window.innerWidth >= 1180) {
            const defBase = showMiaiWingDef ? (effDefW ?? (window.innerWidth >= 1360 ? 190 : 154)) : 0;
            const atkBase = showMiaiWingAtk ? (effAtkW ?? (window.innerWidth >= 1360 ? 190 : 154)) : 0;
            const splitTotal = (showMiaiWingDef ? 10 : 0) + (showMiaiWingAtk ? 10 : 0) + 10;
            const maxSideAllowed = Math.max(300, availRoomW - defBase - atkBase - splitTotal - 460);
            if (effSideW != null && effSideW > maxSideAllowed) effSideW = Math.round(maxSideAllowed);
            const activeWingCnt = (showMiaiWingDef ? 1 : 0) + (showMiaiWingAtk ? 1 : 0);
            const maxWing = Math.max(136, Math.min(260, Math.floor((availRoomW - (effSideW ?? 380) - 460 - splitTotal) / Math.max(1, activeWingCnt))));
            if (effDefW != null && effDefW > maxWing) effDefW = maxWing;
            if (effAtkW != null && effAtkW > maxWing) effAtkW = maxWing;
          }
          if (effSideW != null) roomStyleParts.push(`--side-w:${effSideW}px`);
          if (effDefW != null) roomStyleParts.push(`--miai-def-w:${effDefW}px`);
          if (effAtkW != null) roomStyleParts.push(`--miai-atk-w:${effAtkW}px`);
          const roomStyleAttr = roomStyleParts.length ? ` style="${roomStyleParts.join(';')};"` : '';
          if (typeof document !== 'undefined' && document.body) {
            document.body.classList.add('pr-has-rv-room');
            document.body.classList.toggle('pr-rv-minimal', isUiMinimal);
          }
          root.innerHTML = `
            <div class="rv-room${isEmbedQuiz ? ' is-embed-quiz' : ''}${isUiMinimal ? ' is-ui-minimal' : ''}${isUiCompact ? ' is-ui-compact' : ''}${state.quizMode ? ' is-quiz-mode' : ''}${state.quizMode && hideAnswer ? ' is-quiz-hide' : ''}${showMiaiPanels && !isUiMinimal ? ' has-miai-panels' : ''}${showMiaiWingDef && !isUiMinimal ? ' has-miai-def' : ''}${showMiaiWingAtk && !isUiMinimal ? ' has-miai-atk' : ''}${state.desktopSideColW != null && !isUiMinimal ? ' is-custom-side-w' : ''}" id="rv-room"${roomStyleAttr}>
              ${miaiDefencePanelHtml}
              ${showMiaiWingDef ? `<div class="rv-room-splitter is-miai-splitter" id="rv-miai-def-splitter" role="separator" aria-orientation="vertical" title="${esc(t4('드래그: 수비 패널 너비 조절 (더블클릭: 초기화)', 'ドラッグ: 守備パネル幅を調整 (ダブルクリックでリセット)', 'Drag to resize Defence panel (double-click to reset)', '拖曳調整防守面板寬度 (雙擊重設)'))}" aria-label="${esc(t4('수비 패널 너비 조절', '守備パネル幅の調整', 'Resize Defence panel', '調整防守面板寬度'))}"><span class="rv-splitter-grip is-vertical" aria-hidden="true"></span></div>` : ''}
              <div class="rv-table-pane">
                <header class="rv-pane-head${state.mobHeadExpanded ? ' is-mob-expanded' : ''}" id="rv-pane-head">
                  <div class="rv-head-left">
                    ${isEmbedQuiz ? '' : `<button type="button" class="rv-back-btn" id="rv-back-btn" title="${esc(vtx.backPrev)}" aria-label="${esc(vtx.backPrev)}">${BACK_ICON_SVG}</button>`}
                    ${canReturnLiveMatch ? `<button type="button" class="rv-head-pill-btn is-return-match" id="rv-return-live-match">${esc(returnMatchLbl)}</button>` : ''}
                    ${canStartAiFromRaw ? `<button type="button" class="rv-head-pill-btn is-start-ai" id="rv-raw-start-ai-head">${esc(startAiFromRawLbl)} ▶</button>` : ''}
                    <span class="rv-live-dot" aria-hidden="true"></span>
                    <strong class="rv-head-brand">${esc(isRawPaipu ? t4('패보 보기', '牌譜ビューア', 'Paipu', '檢視牌譜') : headerBrandLbl)}</strong>
                    <span class="rv-sep">·</span>
                    ${isEmbedQuiz && hideAnswer
                      ? `${roundTypeBadgeHtml}${quizModelBadgeHtml}<span class="ai-pill">${esc(rTitle)}</span><span class="ai-pill">${esc(rev.mode === '3p' ? '3P' : '4P')}</span>`
                      : `${isEmbedQuiz ? roundTypeBadgeHtml : headRoundTypePillHtml}<select id="rv-seat-select" class="rv-seat-select" aria-label="${esc(vtx.seatSelectAria)}"${isEmbedQuiz ? ' disabled' : ''}>${seatOptsHtml}</select>`}
                    ${(isEmbedQuiz && hideAnswer) || isRawPaipu ? '' : allRatingsHtml}
                    ${isEmbedQuiz && hideAnswer ? '' : kyokuLedgerBtnHtml}
                    ${isEmbedQuiz && hideAnswer ? '' : `<button type="button" class="rv-head-pill-btn is-wall-btn${state.wallModalOpen ? ' is-active' : ''}" id="rv-wall-btn" title="${esc(t4('남은 패산 · 향후 쯔모 · 왕패 보기', '残りの牌山・今後のツモ・王牌を表示', 'Remaining Wall & Upcoming Draws', '檢視剩餘牌山、後續自摸與王牌'))}">${esc(t4('패산', '牌山', 'Wall', '牌山'))}</button>`}
                    ${(isEmbedQuiz && hideAnswer) || isRawPaipu ? '' : `<button type="button" class="rv-head-pill-btn is-miai-rep" id="rv-miai-report-btn" title="${esc(repTitleText)}"><span class="rv-rep-full">${esc(t4('복기 요약', '検討要約', 'Report', '檢討摘要'))}</span><span class="rv-rep-short" aria-hidden="true">${esc(t4('요약', '要約', 'Report', '摘要'))}</span></button>`}
                    ${(isEmbedQuiz && hideAnswer) || isRawPaipu ? '' : seatAiBtnHtml}
                    ${(isEmbedQuiz && hideAnswer) || isRawPaipu ? '' : viewerModelSwitchHtml}
                    ${isEmbedQuiz && hideAnswer ? '' : `<span class="rv-head-time">${esc(fmtTime(rev.start_at))}</span>`}
                    <div class="rv-mob-head-actions">
                      ${isEmbedQuiz && hideAnswer ? '' : `<button type="button" class="rv-mob-head-btn" id="rv-mob-head-ov" title="${esc(vtx.centerRoundTip)}">${esc(vtx.fabOverview)}</button>`}
                      <button type="button" class="rv-mob-head-btn is-exp" id="rv-mob-head-more" aria-expanded="${state.mobHeadExpanded ? 'true' : 'false'}" title="${esc(state.mobHeadExpanded ? vtx.mobHeadCollapseTip : vtx.mobHeadExpandTip)}">${state.mobHeadExpanded ? '▴' : '▾'}</button>
                    </div>
                  </div>
                  <div class="rv-head-right">
                    ${isEmbedQuiz && hideAnswer ? '' : `
                    ${state.otherModelVersion ? `
                    <label class="rv-switch" title="${esc(vtx.swCompareTip)}">
                      <input type="checkbox" id="rv-toggle-compare"${state.compareModels ? ' checked' : ''} />
                      <span class="rv-switch-track"></span>
                      <span>${esc(vtx.swCompare)}</span>
                    </label>
                    ` : ''}
                    ${isRawPaipu ? '' : `
                    <label class="rv-switch" title="${esc(vtx.swMarksTip)}">
                      <input type="checkbox" id="rv-toggle-marks"${state.showMarks ? ' checked' : ''} />
                      <span class="rv-switch-track"></span>
                      <span>${esc(vtx.swMarks)}</span>
                    </label>
                    `}
                    <label class="rv-switch" title="${esc(vtx.swRevealTip)}">
                      <input type="checkbox" id="rv-toggle-reveal"${state.revealHands ? ' checked' : ''} />
                      <span class="rv-switch-track"></span>
                      <span>${esc(vtx.swReveal)}</span>
                    </label>
                    ${(!isEmbedQuiz && !isEditingBoard && window.HoloPortal && window.HoloPortal.table3d) ? `
                    <label class="rv-switch" title="${esc(t4('3D 원근 탁자 보기', '3D 視点で卓を表示', '3D perspective table view', '3D 透視麻將桌檢視'))}">
                      <input type="checkbox" id="rv-toggle-3d"${state.rv3dMode ? ' checked' : ''} />
                      <span class="rv-switch-track"></span>
                      <span>3D</span>
                    </label>
                    ` : ''}
                    ${isEmbedQuiz ? '' : `
                    <label class="rv-switch" title="${esc(vtx.swQuizTip)}">
                      <input type="checkbox" id="rv-toggle-quiz"${state.quizMode ? ' checked' : ''} />
                      <span class="rv-switch-track"></span>
                      <span>${esc(vtx.swQuiz)}</span>
                    </label>
                    `}
                    ${hasMiaiFeature ? `
                    <label class="rv-switch" title="${esc(t4(`${defLblText} 패널 표시`, `${defLblText}パネルを表示`, `Show ${defLblText} panel`, `顯示${defLblText}面板`))}">
                      <input type="checkbox" id="rv-head-miai-def"${state.miaiDefenceOn ? ' checked' : ''} />
                      <span class="rv-switch-track"></span>
                      <span>${esc(defLblText)}</span>
                    </label>
                    <label class="rv-switch" title="${esc(t4(`${atkLblText} 패널 표시`, `${atkLblText}パネルを表示`, `Show ${atkLblText} panel`, `顯示${atkLblText}面板`))}">
                      <input type="checkbox" id="rv-head-miai-atk"${state.miaiAttackOn ? ' checked' : ''} />
                      <span class="rv-switch-track"></span>
                      <span>${esc(atkLblText)}</span>
                    </label>
                    ` : ''}
                    `}
                  </div>
                </header>

                ${(() => {
                  const t3d = window.HoloPortal && window.HoloPortal.table3d;
                  const isRv3dActive = Boolean(state.rv3dMode && !isEditingBoard && !isEmbedQuiz && t3d);
                  const tPrefs = isRv3dActive ? t3d.readTablePrefs() : null;
                  const tPal = isRv3dActive ? t3d.resolveMatTheme(tPrefs.matTheme, tPrefs.customMatColor || undefined) : null;
                  const tbPal = isRv3dActive && tPrefs.customTileBackColor && t3d.resolveTileBackTheme
                    ? t3d.resolveTileBackTheme(tPrefs.tileBackTheme, tPrefs.customTileBackColor)
                    : null;
                  const rv3dAttrs = isRv3dActive
                    ? ` data-mat-theme="${esc(tPrefs.matTheme)}" data-mat-tone="${tPrefs.customMatImage || (tPal && tPal.isDarkMat) ? 'dark' : 'light'}" data-tile-back="${esc(tPrefs.tileBackTheme)}"${tbPal ? ` style="--pr-tile-back-mid:${tbPal.mid};--pr-tile-back-light:${tbPal.light};--pr-tile-back-dark:${tbPal.dark};"` : ''}`
                    : '';
                  return `<div class="rv-table-stage${isRv3dActive ? ' is-rv-3d is-tilt-3d' : ''}" id="rv-table-stage"${rv3dAttrs}${state.quizMode ? '' : ` title="${esc(vtx.stageTip)}"`}>
                  ${miaiCornerBtnsHtml}
                  <div class="rv-board-outer" id="rv-board-outer">
                    ${isRv3dActive ? '<canvas class="pr-play-3d-canvas" id="rv-3d-canvas"></canvas>' : ''}`;
                })()}
                    <div class="rv-board${isEditingBoard ? ' is-edit-mode' : ''}">
                      ${seatGroupsHtml}
                      <div class="rv-center-box${isEditingBoard ? ' is-edit-mode' : ''}" id="rv-center-box"${isEditingBoard ? '' : ` title="${esc(vtx.centerRoundTip)}"`}>
                        <div class="rv-center-core">
                          <span class="rv-core-rt-tag ${rtToneCls}">${esc(rtLongLabel)}</span>
                          <div class="rv-dora-row">${doraSlots.join('')}</div>
                          <button type="button" class="rv-round-name${effHonba > 0 ? ' has-honba' : ''}" id="rv-center-round-btn">${esc(rTitle)}</button>
                          <div class="rv-center-meta${isEditingBoard ? ' is-edit-score-btn' : ''}"${isEditingBoard ? ' data-edit-open-scores="1"' : ''}>
                            <span>${lang === 'ko' ? `남은 패 <b>${board ? board.remaining : '-'}</b>장` : (lang === 'en' ? `<b>${board ? board.remaining : '-'}</b> left` : `${esc(vtx.remaining)} <b>${board ? board.remaining : '-'}</b>`)}</span>
                          </div>
                          <div class="rv-tenbo-row${isEditingBoard ? ' is-edit-score-btn' : ''}"${isEditingBoard ? ' data-edit-open-scores="1"' : ''}>
                            <span class="rv-tenbo-item${effHonba > 0 ? ' is-nonzero' : ''}" title="${esc(vtx.honba)} ${effHonba}">
                              <span class="rv-tenbo is-honba" aria-hidden="true"><svg class="rv-tenbo-svg" viewBox="0 0 26 10" width="26" height="10" shape-rendering="geometricPrecision"><rect x="0.6" y="0.6" width="24.8" height="8.8" rx="4.4" fill="#ffffff" stroke="#9e917d" stroke-width="1"/><circle cx="6.4" cy="3.4" r="1.15" fill="#0f172a"/><circle cx="10.8" cy="3.4" r="1.15" fill="#0f172a"/><circle cx="15.2" cy="3.4" r="1.15" fill="#0f172a"/><circle cx="19.6" cy="3.4" r="1.15" fill="#0f172a"/><circle cx="6.4" cy="6.6" r="1.15" fill="#0f172a"/><circle cx="10.8" cy="6.6" r="1.15" fill="#0f172a"/><circle cx="15.2" cy="6.6" r="1.15" fill="#0f172a"/><circle cx="19.6" cy="6.6" r="1.15" fill="#0f172a"/></svg></span>
                              <b>×${effHonba}</b>
                            </span>
                            <span class="rv-tenbo-item${effKyotaku > 0 ? ' is-nonzero is-riichi' : ''}" title="${esc(vtx.kyotaku)} ${effKyotaku}">
                              <span class="rv-tenbo is-riichi" aria-hidden="true"><svg class="rv-tenbo-svg" viewBox="0 0 26 10" width="26" height="10" shape-rendering="geometricPrecision"><rect x="0.6" y="0.6" width="24.8" height="8.8" rx="4.4" fill="#ffffff" stroke="#9e917d" stroke-width="1"/><circle cx="13" cy="5" r="2.35" fill="#dc2626"/></svg></span>
                              <b>×${effKyotaku}</b>
                            </span>
                          </div>
                        </div>
                        ${compassEdgesHtml}
                      </div>
                    </div>
                    ${selfKitaBoardHtml}
                  </div>

                  <div class="rv-stage-splitter" id="rv-stage-splitter" role="separator" aria-orientation="horizontal" title="${esc(vtx.splitTip)}" aria-label="${esc(vtx.splitTip)}">
                    <span class="rv-splitter-grip" aria-hidden="true"></span>
                  </div>

                  <div class="rv-self-bar${isEditingBoard ? ' is-edit-mode' : ''}${state.quizMode ? ' is-quiz-mode' : ''}${state.quizMode && hideAnswer && state.quizRiichiToggle ? ' is-riichi-armed' : ''}${state.quizMode && state.quizRevealed && state.quizGradeResult && state.quizGradeResult.verdict ? ` is-quiz-${state.quizGradeResult.verdict}` : ''}${callRecSetup.hasBar ? ' has-call-rec' : ''}${callRecSetup.isPureCall ? ' has-call-rec-only' : ''}${hasAnyHandDealIn ? ' has-di-bars' : ''}${hasAnyExtremeDealIn ? ' has-di-extreme' : ''}${state.desktopSelfBarH != null && !isEditingBoard ? ' is-custom-h' : ''}" id="rv-self-bar"${state.desktopSelfBarH != null && !isEditingBoard ? ` style="--self-h:${state.desktopSelfBarH}px;"` : ''}>
                    ${state.quizMode && state.quizCombo >= 1 ? (() => {
                      const c = state.quizCombo;
                      const tierCls = c >= 8 ? ' is-god' : (c >= 5 ? ' is-fever' : (c >= 3 ? ' is-hot' : ''));
                      return `
                        <div class="qz-combo-hud${tierCls}" id="qz-combo-hud" aria-live="polite">
                          <span class="qz-combo-hud-num">${c}</span>
                          <span class="qz-combo-hud-right">
                            <span class="qz-combo-hud-lbl">COMBO</span>
                          </span>
                        </div>
                      `;
                    })() : ''}
                    ${state.quizMode
                      ? (isUiMinimal
                        ? (quizHandBarHtml ? `<div class="rv-self-top-bar is-min-qz-bar"><div class="qz-top-row-main">${quizHandBarHtml}</div></div>` : '')
                        : `<div class="rv-self-top-bar"><div class="qz-top-row-main">${!isEditingBoard ? `<span class="qz-rt-pill is-hand ${rtToneCls}">${esc(rtLongLabel)}</span>` : ''}${quizHandBarHtml}</div>${handLegendHtml}</div>`)
                      : (state.rv3dMode && !isEditingBoard && !isEmbedQuiz && window.HoloPortal && window.HoloPortal.table3d ? '' : `${handLegendHtml}`)}
                    ${editPickerHtml}
                    <div class="rv-self-row">
                      ${callRecSetup.barHtml}
                      ${callRecSetup.ownInlineHtml}
                      <div class="rv-self-tiles">${state.rv3dMode && !isEditingBoard && !isEmbedQuiz && !state.quizMode && showLegendGroup && window.HoloPortal && window.HoloPortal.table3d ? `<div class="rv-3d-hand-legend">${handLegendHtml}</div>` : ''}${povHandHtml || '<span class="muted">-</span>'}</div>
                      ${(selfMeldsHtml || selfKitaHtml) ? `<div class="rv-self-melds-col${!selfMeldsHtml && selfKitaHtml ? ' is-kita-only-col' : ''}">${selfKitaHtml}${selfMeldsHtml ? `<div class="rv-self-melds">${selfMeldsHtml}</div>` : ''}</div>` : ''}
                    </div>
                  </div>

                  <div class="rv-ov-backdrop${state.overviewModalOpen ? '' : ' hidden'}" id="rv-overview-modal" role="dialog" aria-modal="true" aria-label="${esc(vtx.overviewModalTitle)}">
                    <div class="rv-ov-dialog">
                      <div class="rv-ov-head">
                        <div class="rv-ov-head-l">
                          <strong>${esc(vtx.overviewModalTitle)}</strong>
                          <span class="rv-ov-pill">${esc(rTitle)}</span>
                          ${renderModelPill(rev.model_version, { compact: true })}
                        </div>
                        <button type="button" class="rv-ov-close" id="rv-overview-close" aria-label="${esc(vtx.closeModal)}" title="${esc(vtx.closeModal)}">×</button>
                      </div>
                      <div class="rv-ov-grid">
                        <div class="rv-ov-card">
                          <div class="rv-rpop-head">
                            <strong>${esc(vtx.allRatingsTitle)}</strong>
                            <span class="muted">${esc(vtx.allRatingsHint)}</span>
                          </div>
                          <div class="rv-rpop-list">${ratingsPopRowsHtml}</div>
                        </div>
                        ${rounds.length > 0 ? `
                        <div class="rv-ov-card">
                          <div class="rv-rpop-head">
                            <strong>${esc(vtx.kyokuLedgerTitle)}</strong>
                            <span class="muted">${esc(vtx.kyokuLedgerHint)}</span>
                          </div>
                          <div class="rv-kpop-scroll rv-ov-kscroll">
                            <table class="rv-kpop-tbl">
                              <thead>
                                <tr>
                                  <th class="rv-kpop-rnd">${esc(vtx.kyokuColRound)}</th>
                                  <th class="rv-kpop-marks" title="${esc(vtx.kyokuLegend)}">${esc(vtx.kyokuColMark)}</th>
                                  ${kyokuHeadColsHtml}
                                </tr>
                              </thead>
                              <tbody>
                                ${kyokuPopRowsHtml}
                                <tr class="rv-kpop-final" data-rv-open-game-end="1" role="button" tabindex="0" title="${esc(vtx.resGameEndBtn)}">
                                  <td class="rv-kpop-rnd">${esc(vtx.kyokuFinalRow)}<span class="rv-kpop-final-go" aria-hidden="true">›</span></td>
                                  <td class="rv-kpop-marks"></td>
                                  ${kyokuFinalCellsHtml}
                                </tr>
                              </tbody>
                            </table>
                          </div>
                          <div class="rv-kpop-legend muted">${esc(vtx.kyokuLegend)}</div>
                        </div>
                        ` : ''}
                      </div>
                    </div>
                  </div>
                  ${state.wallModalOpen && board ? (() => {
                    const evsAll = Array.isArray(rnd?.events) ? rnd.events : [];
                    const oyaSeat = Number(rnd?.oya || 0);
                    const seatOrder = Array.from({ length: pnum }, (_, i) => (oyaSeat + i) % pnum);
                    const startEv = evsAll.find((e) => e && e.type === 'start_kyoku');

                    // Section 1: Opening Deal (배패) in authentic Mahjong dealing order:
                    // 3 rounds x 4 tiles per seat (東→南→西[→北]) + 1 tile per seat + Oya's 1st opening draw!
                    const dealtTiles = [];
                    const firstOyaTsumoIdx = evsAll.findIndex(
                      (e, idx) => idx > 0 && e && e.type === 'tsumo' && e.pai && Number(e.actor ?? -1) === oyaSeat,
                    );
                    if (startEv && Array.isArray(startEv.tehais)) {
                      for (let r = 0; r < 3; r++) {
                        for (const s of seatOrder) {
                          const hArr = Array.isArray(startEv.tehais[s]) ? startEv.tehais[s] : [];
                          for (let j = r * 4; j < r * 4 + 4; j++) {
                            if (hArr[j]) dealtTiles.push({ pai: hArr[j], isSelf: s === Number(state.seat) });
                          }
                        }
                      }
                      for (const s of seatOrder) {
                        const hArr = Array.isArray(startEv.tehais[s]) ? startEv.tehais[s] : [];
                        if (hArr[12]) dealtTiles.push({ pai: hArr[12], isSelf: s === Number(state.seat) });
                      }
                      if (firstOyaTsumoIdx >= 0 && evsAll[firstOyaTsumoIdx]?.pai) {
                        dealtTiles.push({
                          pai: evsAll[firstOyaTsumoIdx].pai,
                          isSelf: oyaSeat === Number(state.seat),
                        });
                      }
                    }

                    // Separate Live Wall Draws vs Rinshan Draws (after ankan / kakan / daiminkan / nukidora / kita)
                    const liveWallDraws = [];
                    const rinshanDraws = [];
                    const allTsumoPais = [];
                    let expectRinshan = false;
                    for (let k = 0; k < evsAll.length; k++) {
                      const ev = evsAll[k];
                      if (!ev) continue;
                      if (ev.type === 'ankan' || ev.type === 'kakan' || ev.type === 'daiminkan' || ev.type === 'nukidora' || ev.type === 'kita') {
                        expectRinshan = true;
                        continue;
                      }
                      if (ev.type === 'dora') continue;
                      if (ev.type === 'tsumo' && ev.pai) {
                        allTsumoPais.push(ev.pai);
                        if (k === firstOyaTsumoIdx) {
                          expectRinshan = false;
                          continue;
                        }
                        const aSeat = Number(ev.actor ?? 0);
                        const item = {
                          pai: ev.pai,
                          isPast: k < state.eventIdx,
                          isSelfDraw: aSeat === Number(state.seat),
                        };
                        if (expectRinshan) {
                          rinshanDraws.push(item);
                          expectRinshan = false;
                        } else {
                          liveWallDraws.push(item);
                        }
                      } else if (ev.type === 'dahai' || ev.type === 'chi' || ev.type === 'pon') {
                        expectRinshan = false;
                      }
                    }

                    // Parse authentic full wall when present in the paipu (never fabricate fake sorted tiles!).
                    // Supports:
                    //  1) `startEv.wall_live` & `startEv.wall_dead` (attached by local AI Play RiichiLiveGame)
                    //  2) `startEv.paishan` / `rnd.paishan` (Majsoul 2-char tile string, e.g. "1m0p7z...")
                    const parsePaishanStr = (raw) => {
                      if (Array.isArray(raw)) return raw.filter((x) => typeof x === 'string' && x.length > 0);
                      if (typeof raw !== 'string' || raw.length < 4) return null;
                      const out = [];
                      const zMap = { '1': 'E', '2': 'S', '3': 'W', '4': 'N', '5': 'P', '6': 'F', '7': 'C' };
                      for (let i = 0; i + 1 < raw.length; i += 2) {
                        const d = raw[i];
                        const s = raw[i + 1];
                        if (s === 'z' && zMap[d]) out.push(zMap[d]);
                        else if (d === '0' && (s === 'm' || s === 'p' || s === 's')) out.push(`5${s}r`);
                        else if (d >= '1' && d <= '9' && (s === 'm' || s === 'p' || s === 's')) out.push(`${d}${s}`);
                      }
                      return out.length >= 20 ? out : null;
                    };

                    const openDoras = Array.isArray(effDora) ? [...effDora] : [];
                    const horaEv = evsAll.find((e) => e && e.type === 'hora' && Array.isArray(e.ura_markers) && e.ura_markers.length);
                    const knownUras = horaEv ? [...horaEv.ura_markers] : [];

                    let realLiveFull = Array.isArray(startEv?.wall_live) && startEv.wall_live.length > 0
                      ? [...startEv.wall_live]
                      : null;
                    let realDeadFull = Array.isArray(startEv?.wall_dead) && startEv.wall_dead.length === 14
                      ? [...startEv.wall_dead]
                      : null;
                    if (!realLiveFull) {
                      const ps = parsePaishanStr(startEv?.paishan || rnd?.paishan);
                      if (ps && ps.length >= dealtTiles.length + 14) {
                        realDeadFull = ps.slice(-14);
                        realLiveFull = ps.slice(dealtTiles.length, ps.length - 14);
                      }
                    }

                    // Authentic Mahjong Soul Dead Wall (왕패) Geometry:
                    // - 4P: 5 Dora/Ura pairs on LEFT + 4 Rinshan on RIGHT (= 14 base tiles)
                    // - 3P: 3 Dora/Ura pairs on LEFT + 8 Rinshan (4 Kan + 4 Kita) on RIGHT (= 14 base tiles)
                    // - Rinshan draws ALWAYS come from the VERY LAST tile (rightmost) going right-to-left!
                    const rinshanSlotsCount = pnum === 3 ? 8 : 4;
                    const basePairs = pnum === 3 ? 3 : 5;
                    const pairCount = pnum === 3 ? Math.max(basePairs, openDoras.length) : 5;
                    const extraPairs = Math.max(0, pairCount - basePairs);
                    const pastRinshanCount = rinshanDraws.filter((d) => d.isPast).length;
                    const totalRinshanDrawn = rinshanDraws.length;
                    const replenishCount = Math.max(0, pastRinshanCount - extraPairs * 2);

                    const totalDeckCount = pnum === 3 ? 108 : 136;
                    const dealtCount = dealtTiles.length || (pnum * 13 + 1);
                    const baseLiveMax = Math.max(0, totalDeckCount - dealtCount - 14);
                    // RiichiLiveGame stores `wall_live` before Oya's 1st draw (`baseLiveMax + 1`);
                    // since Oya's 1st draw is already included in `dealtTiles`, drop index 0 to align with `liveWallDraws[0]`.
                    if (realLiveFull && firstOyaTsumoIdx >= 0 && realLiveFull.length === baseLiveMax + 1) {
                      realLiveFull = realLiveFull.slice(1);
                    }
                    const maxLiveDrawsAfterKans = Math.max(0, baseLiveMax - totalRinshanDrawn);
                    const undrawnLiveCount = Math.max(0, maxLiveDrawsAfterKans - liveWallDraws.length);

                    // 1) Dead-wall replenishment tiles (from real live tail if known, else face-down 'back')
                    const replenishTiles = [];
                    for (let i = 0; i < replenishCount; i++) {
                      const realIdx = realLiveFull ? realLiveFull.length - 1 - i : -1;
                      const pai = realLiveFull && realIdx >= 0 ? realLiveFull[realIdx] : 'back';
                      replenishTiles.push({ pai, cls: pai === 'back' ? 'is-unknown' : 'is-future' });
                    }

                    // 2) Build Dora/Uradora pairs from leftmost (highest index) to rightmost (Dora 1 + Ura 1)
                    const doraPairCells = [];
                    const dora1DeadIdx = pnum === 3 ? 4 : 8;
                    for (let pi = pairCount - 1; pi >= 0; pi--) {
                      const isOpened = pi < openDoras.length;
                      const isUraKnown = pi < knownUras.length;
                      const deadIdxD = dora1DeadIdx - pi * 2;
                      const realD = realDeadFull && deadIdxD >= 0 && deadIdxD < realDeadFull.length ? realDeadFull[deadIdxD] : null;
                      const realU = realDeadFull && deadIdxD + 1 >= 0 && deadIdxD + 1 < realDeadFull.length ? realDeadFull[deadIdxD + 1] : null;
                      const dPai = isOpened ? openDoras[pi] : (realD || 'back');
                      const uPai = isUraKnown ? knownUras[pi] : (realU || 'back');
                      doraPairCells.push({ pai: dPai, cls: isOpened ? 'is-dora' : (dPai === 'back' ? 'is-unknown' : 'is-future') });
                      doraPairCells.push({ pai: uPai, cls: isUraKnown ? 'is-ura' : (uPai === 'back' ? 'is-unknown' : 'is-future') });
                    }

                    // 3) Build Rinshan (영상패) slots to the RIGHT of [Dora 1, Ura 1]
                    const totalRinshan = Math.max(rinshanSlotsCount, rinshanDraws.length);
                    const rinshanCells = Array.from({ length: totalRinshan }, () => null);
                    for (let ri = 0; ri < rinshanDraws.length; ri++) {
                      const slotIdx = totalRinshan - 1 - ri;
                      const rd = rinshanDraws[ri];
                      rinshanCells[slotIdx] = { pai: rd.pai, cls: rd.isPast ? 'is-past' : 'is-future' };
                    }
                    for (let slotIdx = 0; slotIdx < totalRinshan; slotIdx++) {
                      if (!rinshanCells[slotIdx]) {
                        const deadRinIdx = realDeadFull ? (realDeadFull.length - totalRinshan + slotIdx) : -1;
                        const realR = realDeadFull && deadRinIdx >= 0 && deadRinIdx < realDeadFull.length ? realDeadFull[deadRinIdx] : null;
                        rinshanCells[slotIdx] = { pai: realR || 'back', cls: realR ? 'is-future' : 'is-unknown' };
                      }
                    }

                    // 4) Unplayed live wall: use real paishan tiles if provided by paipu, otherwise honest face-down 'back' tiles!
                    const unplayedLiveTiles = [];
                    const liveStartIdx = liveWallDraws.length;
                    for (let i = 0; i < undrawnLiveCount; i++) {
                      const realP = realLiveFull && (liveStartIdx + i) < (realLiveFull.length - totalRinshanDrawn)
                        ? realLiveFull[liveStartIdx + i]
                        : null;
                      unplayedLiveTiles.push({ pai: realP || 'back', cls: realP ? 'is-future' : 'is-unknown' });
                    }

                    const dealtRowTiles = dealtTiles.map((d) =>
                      `<span class="rv-yama-tile ${d.isSelf ? 'is-dealt-self' : 'is-past'}">${renderTile(d.pai, { size: 'sm' })}</span>`,
                    );
                    const liveRowTiles = [
                      ...liveWallDraws.map((d) => {
                        const cls = d.isPast ? 'is-past' : 'is-future';
                        return `<span class="rv-yama-tile ${cls}">${renderTile(d.pai, { size: 'sm' })}</span>`;
                      }),
                      ...unplayedLiveTiles.map((d) => `<span class="rv-yama-tile ${d.cls}">${renderTile(d.pai, { size: 'sm' })}</span>`),
                    ];
                    const deadRowTiles = [...replenishTiles, ...doraPairCells, ...rinshanCells].map((d) =>
                      `<span class="rv-yama-tile ${d.cls}">${renderTile(d.pai, { size: 'sm' })}</span>`,
                    );
                    return `
                      <div class="rv-yama-backdrop" id="rv-wall-modal" role="dialog" aria-modal="true" aria-label="${esc(t4('패산', '牌山', 'Wall', '牌山'))}">
                        <div class="rv-yama-box">
                          <div class="rv-yama-scroll">
                            ${dealtRowTiles.length ? `<div class="rv-yama-grid">${dealtRowTiles.join('')}</div><div class="rv-yama-sep"></div>` : ''}
                            <div class="rv-yama-grid">${liveRowTiles.join('')}</div>
                            <div class="rv-yama-sep"></div>
                            <div class="rv-yama-grid">${deadRowTiles.join('')}</div>
                          </div>
                        </div>
                      </div>
                    `;
                  })() : ''}
                  ${roundResultModalHtml}
                  ${gameEndModalHtml}
                  ${miaiReportModalHtml}
                  ${miaiFloatPopupHtml}
                  ${rvDispPopupHtml}
                </div>
                ${decs.length > 0 && !hideAnswer ? `<div class="rv-mob-tl-strip"><div class="rv-timeline is-mob-tl${state.quizMode ? ' is-locked' : ''}" aria-label="${esc(vtx.ariaTimeline)}">${timelineHtml}</div></div>` : ''}
              </div>
              ${minimalDeckHtml}

              <div class="rv-room-splitter" id="rv-room-splitter" role="separator" aria-orientation="vertical" title="${esc(vtx.roomSplitTip)}" aria-label="${esc(vtx.roomSplitTip)}">
                <span class="rv-splitter-grip is-vertical" aria-hidden="true"></span>
              </div>

              <aside class="rv-side-col">
                <section class="rv-dcard">
                  ${candPanelHtml}
                </section>

                ${isEmbedQuiz && hideAnswer ? '' : (() => {
                  const quizNavLockedTip = lang === 'ja'
                    ? 'クイズモードでは無効です（「牌譜全体を見る」から移動できます）'
                    : (lang === 'en'
                      ? 'Disabled in Quiz mode (open Full Review to navigate)'
                      : (lang === 'zh-tw'
                        ? '測驗模式下已停用（請於「完整檢討」中移動）'
                        : '퀴즈 모드에서는 비활성화됩니다 (전체 복기에서 이동 가능)'));
                  const navDisAttr = isEmbedQuiz ? ' disabled aria-disabled="true"' : '';
                  const navTipOf = (origTip) => esc(isEmbedQuiz ? quizNavLockedTip : origTip);
                  return `
                <section class="rv-controls-dock">
                  <div class="rv-ctrl-top">
                    <div class="rv-ctrl-round">
                      <select id="rv-round-select" class="rv-round-select" aria-label="${esc(vtx.roundSelectAria)}"${navDisAttr}${isEmbedQuiz ? ` title="${esc(quizNavLockedTip)}"` : ''}>${roundSelectOptsHtml}</select>
                      <span class="rv-step-pos">${state.eventIdx}/${totalRoundEvs}</span>
                    </div>
                    <div class="rv-ctrl-stats">
                      <div class="rv-ctrl-stat"><span>AI</span><strong>${seatRatingTxt}</strong></div>
                      <div class="rv-ctrl-stat is-bad ${seatBadTierCls}"><span>${esc(badRateShortLbl)}</span><strong>${seatBadRateTxt}</strong></div>
                      <div class="rv-ctrl-stat"><span>${esc(vtx.matchRateShort)}</span><strong>${seatMatchRateTxt}</strong></div>
                    </div>
                  </div>
                  ${gradeStripHtml}
                  ${dockModelToggleHtml}
                  ${consensusBarHtml}
                  <div class="rv-nav-grid-4${isEmbedQuiz ? ' is-quiz-locked' : ''}">
                    <button type="button" class="rv-nav-btn" id="rv-prev-round" title="${navTipOf(vtx.tipPrevRound)}"${navDisAttr}>${esc(vtx.btnPrevRound)}</button>
                    <button type="button" class="rv-nav-btn" id="rv-next-round" title="${navTipOf(vtx.tipNextRound)}"${navDisAttr}>${esc(vtx.btnNextRound)}</button>
                    <button type="button" class="rv-nav-btn" id="rv-prev-step" title="${navTipOf(vtx.tipPrevStep)}"${navDisAttr}>${esc(vtx.btnPrevStep)}</button>
                    <button type="button" class="rv-nav-btn primary" id="rv-next-step" title="${navTipOf(vtx.tipNextStep)}"${navDisAttr}>${esc(vtx.btnNextStep)}</button>
                    <button type="button" class="rv-nav-btn ${commonOnlyActive ? 'is-common-nav' : (uniqueOnlyActive ? 'is-unique-nav' : (majorOnlyActive ? 'is-major-nav' : (minorOnlyActive ? 'is-minor-nav' : (mismatchOnlyActive ? 'is-mismatch-nav' : 'warn'))))}" id="rv-prev-blunder" title="${navTipOf(commonOnlyActive ? consensusTipTxt : (uniqueOnlyActive ? cTx.uniqueTip : vtx.tipPrevBad))}"${navDisAttr}>${esc(commonOnlyActive ? cTx.prevCommon : (uniqueOnlyActive ? cTx.prevUnique : (majorOnlyActive ? `◀ ${lblMajShort}` : (minorOnlyActive ? `◀ ${lblInaccShort}` : (mismatchOnlyActive ? `◀ ${lblMismatchShort}` : vtx.btnPrevBad)))))}</button>
                    <button type="button" class="rv-nav-btn ${commonOnlyActive ? 'is-common-nav' : (uniqueOnlyActive ? 'is-unique-nav' : (majorOnlyActive ? 'is-major-nav' : (minorOnlyActive ? 'is-minor-nav' : (mismatchOnlyActive ? 'is-mismatch-nav' : 'warn'))))}" id="rv-next-blunder" title="${navTipOf(commonOnlyActive ? consensusTipTxt : (uniqueOnlyActive ? cTx.uniqueTip : vtx.tipNextBad))}"${navDisAttr}>${esc(commonOnlyActive ? cTx.nextCommon : (uniqueOnlyActive ? cTx.nextUnique : (majorOnlyActive ? `${lblMajShort} ▶` : (minorOnlyActive ? `${lblInaccShort} ▶` : (mismatchOnlyActive ? `${lblMismatchShort} ▶` : vtx.btnNextBad)))))}</button>
                    <button type="button" class="rv-nav-btn" id="rv-prev-turn" title="${navTipOf(vtx.tipPrevTurn)}"${navDisAttr}>${esc(vtx.btnPrevTurn)}</button>
                    <button type="button" class="rv-nav-btn" id="rv-next-turn" title="${navTipOf(vtx.tipNextTurn)}"${navDisAttr}>${esc(vtx.btnNextTurn)}</button>
                  </div>
                  ${!(state.quizMode && hideAnswer) ? `<div class="rv-timeline${state.quizMode ? ' is-locked' : ''}">${timelineHtml || `<span class="muted" style="font-size:11px;">${esc(vtx.noDecisions)}</span>`}</div>` : ''}
                  <div class="rv-ctrl-actions">
                    <div class="btn-row-nowrap">
                      <button type="button" class="btn btn-sm${(() => {
                        try {
                          const raw = localStorage.getItem('holo_tracker_local_bookmarks_v1');
                          const arr = raw ? JSON.parse(raw) : [];
                          const sIdx = curDec ? curDec.step_idx : state.eventIdx;
                          if (Array.isArray(arr) && arr.some((b) => b && b.scope !== 'game' && b.paipu_id === rev.paipu_id && Number(b.round_idx) === Number(state.roundIdx) && Number(b.step_idx) === Number(sIdx) && Number(b.seat_id) === Number(state.seat))) {
                            return ' is-bookmarked';
                          }
                        } catch (_) {}
                        return '';
                      })()}" id="rv-bm-btn" title="${esc(vtx.tipBookmark)}">${esc(vtx.btnBookmark)}</button>
                      <button type="button" class="btn btn-sm" id="rv-copy-link">${esc(vtx.btnLink)}</button>
                      <button type="button" class="btn btn-sm rv-ext-btn rv-nk-open-btn" data-rv-nanikiru-share="quiz" title="${esc(t4('나니키루 이미지 보기 / 복사 / 저장', '何切る画像を表示 / コピー / 保存', 'View / Copy / Save What-to-Discard image', '檢視 / 複製 / 儲存何切圖片'))}"><svg class="rv-ext-svg" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg><span>${esc(t4('이미지', '画像', 'Image', '圖片'))}</span></button>
                      ${paipuShareLink ? `<button type="button" class="btn btn-sm rv-ext-btn" id="rv-copy-paipu" title="${esc(vtx.tipPaipu(paipuShareLink))}">${COPY_ICON_SVG}<span>${esc(paipuCopyBtnLbl)}</span></button>` : ''}
                      ${extPaipuUrl ? `<a class="btn btn-sm rv-ext-btn" href="${esc(extPaipuUrl)}" target="_blank" rel="noopener"><svg class="rv-ext-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg><span>${esc(vtx.btnExtReview)}</span></a>` : ''}
                    </div>
                    <div class="rv-ctrl-actions-r">
                      <button type="button" class="btn btn-sm rv-ctrl-simple-btn" data-rv-uimode="minimal" title="${esc(t4('단순 UI로 전환', 'シンプルUIに切り替え', 'Switch to Simple UI', '切換至極簡介面'))}">${esc(t4('단순 UI', 'シンプルUI', 'Simple UI', '極簡介面'))}</button>
                      <div class="rv-help-wrap">
                        <button type="button" class="btn btn-sm" aria-label="${esc(vtx.shortcutsAria)}">?</button>
                        <div class="rv-help-tip" role="tooltip">
                          ${helpRowsHtml}
                        </div>
                      </div>
                    </div>
                  </div>
                </section>
                `;
                })()}
              </aside>
              ${showMiaiWingAtk ? `<div class="rv-room-splitter is-miai-splitter" id="rv-miai-atk-splitter" role="separator" aria-orientation="vertical" title="${esc(t4('드래그: 공격 패널 너비 조절 (더블클릭: 초기화)', 'ドラッグ: 攻撃パネル幅を調整 (ダブルクリックでリセット)', 'Drag to resize Attack panel (double-click to reset)', '拖曳調整進攻面板寬度 (雙擊重設)'))}" aria-label="${esc(t4('공격 패널 너비 조절', '攻撃パネル幅の調整', 'Resize Attack panel', '調整進攻面板寬度'))}"><span class="rv-splitter-grip is-vertical" aria-hidden="true"></span></div>` : ''}
              ${miaiAttackPanelHtml}
              ${(showMiaiPanels || (hasMiaiFeature && state.miaiFloatTab)) ? `<div class="miai-od-zoom" id="rv-miai-od-zoom" aria-hidden="true"></div>` : ''}
            </div>

            ${isEmbedQuiz ? '' : `
            <div class="rv-scroll-cue" id="rv-scroll-cue">
              <button type="button" class="rv-scroll-cue-main" data-rv-scroll-to="rv-sec-rounds">
                <span class="rv-scroll-arrow" aria-hidden="true">↓</span>
                <span>${esc(vtx.scrollCueLabel)}</span>
              </button>
              <div class="rv-scroll-cue-links">
                <button type="button" class="rv-scroll-chip" data-rv-scroll-to="rv-sec-rounds">${esc(vtx.scrollCueRounds(rounds.length))}</button>
                <button type="button" class="rv-scroll-chip${allBls.length > 0 ? ' is-warn' : ''}" data-rv-scroll-to="rv-sec-blunders">${esc(vtx.scrollCueBlunders(allBls.length))}</button>
                <button type="button" class="rv-scroll-chip" data-rv-scroll-to="rv-sec-seats">${esc(vtx.scrollCueSeats)}</button>
                <button type="button" class="rv-scroll-chip" data-rv-scroll-to="rv-sec-ledger">${esc(vtx.scrollCueLedger)}</button>
              </div>
            </div>

            ${eastNoticeHtml}
            ${bridgeNoticeHtml}
            ${holo2RuleNotesHtml}

            <section class="box rv-below-box" id="rv-sec-rounds" style="margin-top:10px;">
              <div class="box-head">
                <h3 class="box-title">${esc(vtx.roundListTitle(rounds.length))}</h3>
                <span class="muted">${esc(vtx.clickToJump)}</span>
              </div>
              <div class="rv-round-bar">${roundBarHtml}</div>
            </section>

            <section class="box rv-below-box" id="rv-sec-blunders" style="margin-top:12px;">
              <div class="box-head">
                <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
                  <h3 class="box-title">${esc(vtx.blunderListTitle(allBls.length))}</h3>
                  ${blunderFilterTabsHtml}
                  ${(rev.mode === '4p' || availModelsSet.size >= 2) ? `<div class="rv-dock-model-bar is-inline" role="group" aria-label="${esc(vtx.ariaAiModelSwitch)}">
                    ${renderModelSwitchBtns('rv-dock-model-btn', { showGrade: true })}
                  </div>` : ''}
                </div>
                <span class="muted">${esc(vtx.clickToJump)}</span>
              </div>
              <div class="rv-blunder-jump-list">${jumpListHtml}</div>
            </section>

            <section class="box" id="rv-sec-seats" style="margin-top:12px;">
              <div class="box-head">
                <h3 class="box-title">${esc(vtx.allSeatTitle)}</h3>
                <span class="muted">${esc(vtx.allSeatMeta(rev.total_rounds || rounds.length, rev.total_decisions || Object.values(rev.seat_summaries || {}).reduce((acc, s) => acc + Number(s?.decisions || 0), 0), rev.model_version))}</span>
              </div>
              <div class="table-wrap">
                <table class="tbl">
                  <thead>
                    <tr><th>${esc(vtx.thPlayer)}</th><th>${esc(vtx.thRating)}</th><th>${esc(vtx.thMatch)}</th><th>${esc(vtx.thBadRate)}</th>${hasConsensus ? `<th title="${esc(consensusTipTxt)}">${esc(cTx.commonRateLbl)} (${esc(cTx.modelsUnit(consensus.modelCount))})</th>` : ''}<th>${esc(vtx.thMajor)}</th><th>${esc(vtx.thAvgLoss)}</th></tr>
                  </thead>
                  <tbody>${seatSummaryRows}</tbody>
                </table>
              </div>
            </section>

            <section class="box" id="rv-sec-ledger" style="margin-top:12px;">
              <div class="box-head">
                <h3 class="box-title">${esc(vtx.roundLedgerTitle(seatInfo.display_name))}</h3>
                <span class="muted">${esc(vtx.roundsUnit(rounds.length))}</span>
              </div>
              <div class="table-wrap">
                <table class="tbl">
                  <thead>
                    <tr><th>${esc(vtx.thRound)}</th><th>${esc(vtx.thOutcome)}</th><th>${esc(vtx.thScoreDelta)}</th><th>${esc(vtx.thAiVerdict)}</th></tr>
                  </thead>
                  <tbody>${roundLedgerRows}</tbody>
                </table>
              </div>
            </section>

            ${(() => {
              const fabP = state.mobFab;
              const fabHasPos = fabP.x != null && fabP.y != null;
              const fabScale = Math.min(1.25, Math.max(0.75, Number(fabP.scale || 1)));
              const fabOpacity = Math.min(1, Math.max(0.3, Number(fabP.opacity != null ? fabP.opacity : 0.92)));
              const fabScalePct = Math.round(fabScale * 100);
              const fabOpacityPct = Math.round(fabOpacity * 100);
              const fabStyle = `--fab-scale:${fabScale};--fab-opacity:${fabOpacity};${fabHasPos ? `left:${Math.round(fabP.x)}px;top:${Math.round(fabP.y)}px;` : ''}`;
              const fabDrawerOpen = !fabP.collapsed && Boolean(state.mobFabDrawerOpen);
              const fabModeOpen = !fabP.collapsed && Boolean(state.mobFabModeOpen);
              const fabFilterSvg = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" y1="6" x2="20" y2="6"/><line x1="7" y1="12" x2="17" y2="12"/><line x1="10" y1="18" x2="14" y2="18"/></svg>';
              const fabGearSvg = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
              const fabPrevRndSvg = '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="4" y="5" width="3" height="14" rx="1"/><polygon points="20 5 9 12 20 19 20 5"/></svg>';
              const fabNextRndSvg = '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="4 5 15 12 4 19 4 5"/><rect x="17" y="5" width="3" height="14" rx="1"/></svg>';
              const fabPrevTriSvg = '<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="18 4 5 12 18 20 18 4"/></svg>';
              const fabNextTriSvg = '<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 19 12 6 20 6 4"/></svg>';
              const fabPrevChvSvg = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>';
              const fabNextChvSvg = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>';
              const fabModeBtnTip = lang === 'ja' ? 'ジャンプ対象フィルタ' : (lang === 'en' ? 'Jump filter' : (lang === 'zh-tw' ? '跳轉篩選' : '이동 필터 선택'));
              const canCompare = Boolean(state.otherModelVersion);
              const povNameShort = String(seatInfo.display_name || '').slice(0, 10);
              const fabNavMeta = effNavMode === 'common'
                ? { cls: 'is-common', lbl: cTx.commonBadge, cnt: commonBls.length, prevTip: cTx.prevCommon, nextTip: cTx.nextCommon }
                : (effNavMode === 'unique'
                  ? { cls: 'is-unique', lbl: focusAiName, cnt: uniqueBls.length, prevTip: cTx.prevUnique, nextTip: cTx.nextUnique }
                  : (effNavMode === 'major'
                    ? { cls: 'is-major', lbl: lblMajShort, cnt: seatMajorCnt, prevTip: `◀ ${lblMajShort}`, nextTip: `${lblMajShort} ▶` }
                    : (effNavMode === 'minor'
                      ? { cls: 'is-minor', lbl: lblInaccShort, cnt: seatInaccPlusCnt, prevTip: `◀ ${lblInaccShort}`, nextTip: `${lblInaccShort} ▶` }
                      : (effNavMode === 'mismatch'
                        ? { cls: 'is-mismatch', lbl: lblMismatchShort, cnt: seatMismatchCnt, prevTip: `◀ ${lblMismatchShort}`, nextTip: `${lblMismatchShort} ▶` }
                        : { cls: '', lbl: vtx.fabBadShort, cnt: allBls.length, prevTip: vtx.tipPrevBad, nextTip: vtx.tipNextBad }))));
              return `
            <div class="rv-mob-fab${fabP.collapsed ? ' is-collapsed' : ''}${fabP.slim ? ' is-slim' : ''}${fabP.simple ? ' is-simple' : ''}${fabHasPos ? ' is-custom-pos' : ''}${fabDrawerOpen ? ' is-drawer-open' : ''}" id="rv-mob-fab" style="${fabStyle}" role="region" aria-label="${esc(vtx.fabExpand)}">
              ${fabP.collapsed ? `
                <div class="rv-fab-shell is-pill" id="rv-fab-shell">
                  <button type="button" class="rv-fab-pill" id="rv-fab-pill" title="${esc(vtx.fabExpand)} · ${esc(vtx.fabDragTip)}">
                    <span class="rv-fab-grip-mini" aria-hidden="true">⋮⋮</span>
                    <span>⚡ ${esc(fabNavMeta.lbl)}</span>${fabNavMeta.cnt > 0 ? `<span class="rv-fab-cnt">${fabNavMeta.cnt}</span>` : ''}
                  </button>
                </div>
              ` : `
                <div class="rv-fab-drawer${fabDrawerOpen ? '' : ' hidden'}" id="rv-fab-drawer" role="dialog" aria-label="${esc(vtx.fabMoreTip)}">
                  <div class="rv-fab-sec">
                    <div class="rv-fab-sec-hd">${esc(vtx.fabSecJump)}</div>
                    <div class="rv-fab-jump-grid">
                      <button type="button" class="rv-fab-dact" id="rv-fab-prev-round" title="${esc(vtx.tipPrevRound)}">⏮ ${esc(vtx.fabPrevRound)}</button>
                      <button type="button" class="rv-fab-dact" id="rv-fab-next-round" title="${esc(vtx.tipNextRound)}">${esc(vtx.fabNextRound)} ⏭</button>
                      <button type="button" class="rv-fab-dact" id="rv-fab-prev-step" title="${esc(vtx.tipPrevStep)}">◀ ${esc(vtx.fabPrevStep)}</button>
                      <button type="button" class="rv-fab-dact" id="rv-fab-next-step" title="${esc(vtx.tipNextStep)}">${esc(vtx.fabNextStep)} ▶</button>
                    </div>
                  </div>
                  <div class="rv-fab-sec">
                    <div class="rv-fab-sec-hd">${esc(vtx.fabSecView)}</div>
                    <div class="rv-fab-chip-row">
                      <button type="button" class="rv-fab-chip${state.revealHands ? ' is-on' : ''}" id="rv-fab-opt-reveal">${esc(vtx.swReveal)}</button>
                      <button type="button" class="rv-fab-chip${state.showMarks ? ' is-on' : ''}" id="rv-fab-opt-marks">${esc(vtx.swMarks)}</button>
                      <button type="button" class="rv-fab-chip${state.quizMode ? ' is-on' : ''}" id="rv-fab-opt-quiz">${esc(vtx.swQuiz)}</button>
                      ${canCompare ? `<button type="button" class="rv-fab-chip${state.compareModels ? ' is-on' : ''}" id="rv-fab-opt-compare">${esc(vtx.swCompare)}</button>` : ''}
                      <button type="button" class="rv-fab-chip" id="rv-fab-opt-overview">${esc(vtx.fabOverview)}</button>
                      ${pnum > 1 ? `<button type="button" class="rv-fab-chip" id="rv-fab-opt-seat">⇄ ${esc(vtx.fabSeatNext(povNameShort))}</button>` : ''}
                      <button type="button" class="rv-fab-chip${state.uiMode === 'compact' ? ' is-on' : ''}" data-rv-uimode="${state.uiMode === 'compact' ? 'detail' : 'compact'}">${esc(t4('컴팩트', 'コンパクト', 'Compact', '精簡'))}</button>
                      <button type="button" class="rv-fab-chip${state.uiMode === 'minimal' ? ' is-on' : ''}" data-rv-uimode="${state.uiMode === 'minimal' ? 'detail' : 'minimal'}">${esc(t4('단순 UI', 'シンプルUI', 'Simple UI', '極簡介面'))}</button>
                    </div>
                  </div>
                  <div class="rv-fab-sec">
                    <div class="rv-fab-sec-hd">
                      <span>${esc(vtx.fabSecStyle)}</span>
                      <div class="rv-fab-hd-btns">
                        <button type="button" class="rv-fab-slim-btn${!fabP.simple ? ' is-on' : ''}" id="rv-fab-mode4">${esc(vtx.fabMode4Lbl)}</button>
                        <button type="button" class="rv-fab-slim-btn${fabP.simple ? ' is-on' : ''}" id="rv-fab-mode6">${esc(vtx.fabMode6Lbl)}</button>
                        <button type="button" class="rv-fab-slim-btn${fabP.slim ? ' is-on' : ''}" id="rv-fab-slim">${esc(vtx.fabSlimLbl)}</button>
                        <button type="button" class="rv-fab-reset" id="rv-fab-reset">${esc(vtx.fabResetPos)}</button>
                      </div>
                    </div>
                    <label class="rv-fab-slider-row">
                      <span class="rv-fab-sl-lbl">${esc(vtx.fabSizeLbl)}</span>
                      <input type="range" class="rv-fab-range" id="rv-fab-scale" min="75" max="125" step="5" value="${fabScalePct}" />
                      <strong class="rv-fab-sl-val" id="rv-fab-scale-val">${fabScalePct}%</strong>
                    </label>
                    <label class="rv-fab-slider-row">
                      <span class="rv-fab-sl-lbl">${esc(vtx.fabOpacityLbl)}</span>
                      <input type="range" class="rv-fab-range" id="rv-fab-opacity" min="30" max="100" step="5" value="${fabOpacityPct}" />
                      <strong class="rv-fab-sl-val" id="rv-fab-opacity-val">${fabOpacityPct}%</strong>
                    </label>
                    <div class="rv-fab-drag-hint">${esc(vtx.fabDragHint)}</div>
                  </div>
                </div>
                <div class="rv-fab-mode-bar${fabModeOpen ? ' is-open' : ''}" id="rv-fab-mode-bar" role="tablist" aria-label="${esc(fabModeBtnTip)}" aria-hidden="${fabModeOpen ? 'false' : 'true'}">
                  <button type="button" class="rv-fab-mchip is-all${effNavMode === 'all' ? ' is-on' : ''}${allBls.length === 0 ? ' is-zero' : ''}" data-rv-fab-mode="all"><span>${esc(vtx.fabBadShort)}</span><b>${allBls.length}</b></button>
                  ${hasConsensus && seatConsensus ? `<button type="button" class="rv-fab-mchip is-common${effNavMode === 'common' ? ' is-on' : ''}${commonBls.length === 0 ? ' is-zero' : ''}" data-rv-fab-mode="common"><span>${esc(cTx.commonBadge)}</span><b>${commonBls.length}</b></button>` : ''}
                  <button type="button" class="rv-fab-mchip is-major${effNavMode === 'major' ? ' is-on' : ''}${seatMajorCnt === 0 ? ' is-zero' : ''}" data-rv-fab-mode="major"><span>${esc(lblMajShort)}</span><b>${seatMajorCnt}</b></button>
                  <button type="button" class="rv-fab-mchip is-minor${effNavMode === 'minor' ? ' is-on' : ''}${seatInaccPlusCnt === 0 ? ' is-zero' : ''}" data-rv-fab-mode="minor"><span>${esc(lblInaccShort)}</span><b>${seatInaccPlusCnt}</b></button>
                  <button type="button" class="rv-fab-mchip is-mismatch${effNavMode === 'mismatch' ? ' is-on' : ''}${seatMismatchCnt === 0 ? ' is-zero' : ''}" data-rv-fab-mode="mismatch"><span>${esc(lblMismatchShort)}</span><b>${seatMismatchCnt}</b></button>
                  ${hasConsensus && seatConsensus ? `<button type="button" class="rv-fab-mchip is-unique${effNavMode === 'unique' ? ' is-on' : ''}${uniqueBls.length === 0 ? ' is-zero' : ''}" data-rv-fab-mode="unique"><span>${esc(focusAiName)}</span><b>${uniqueBls.length}</b></button>` : ''}
                </div>
                ${fabP.simple ? `
                <div class="rv-fab-shell is-bar is-simple" id="rv-fab-shell">
                  <div class="rv-fab-simple-util">
                    <button type="button" class="rv-fab-more${fabDrawerOpen ? ' is-active' : ''}" id="rv-fab-more" aria-expanded="${fabDrawerOpen ? 'true' : 'false'}" title="${esc(vtx.fabMoreTip)}" aria-label="${esc(vtx.fabMoreTip)}">${fabGearSvg}</button>
                    <button type="button" class="rv-fab-min" id="rv-fab-toggle" title="${esc(vtx.fabCollapseTip)}" aria-label="${esc(vtx.fabCollapseTip)}">▾</button>
                  </div>
                  <div class="rv-fab-simple-btns">
                    <button type="button" class="rv-fab-sbtn is-rnd" id="rv-fab-s-prev-round" title="${esc(vtx.tipPrevRound)}"><i>${fabPrevRndSvg}</i><span>${esc(t4('이전 국', '前の局', 'Prev Hand', '上一局'))}</span></button>
                    <button type="button" class="rv-fab-sbtn is-bad${fabNavMeta.cls ? ` ${fabNavMeta.cls}` : ''}" id="rv-fab-prev-bad"${fabNavMeta.cnt === 0 ? ' disabled' : ''} title="${esc(fabNavMeta.prevTip)}"><i>${fabPrevTriSvg}</i><span>${esc(t4(`이전 ${fabNavMeta.lbl}`, `前の${fabNavMeta.lbl}`, `Prev ${fabNavMeta.lbl}`, `上個${fabNavMeta.lbl}`))}</span></button>
                    <button type="button" class="rv-fab-sbtn is-turn" id="rv-fab-prev-turn" title="${esc(vtx.tipPrevTurn)}"><i>${fabPrevChvSvg}</i><span>${esc(t4('이전 순', '前の巡', 'Prev Turn', '上一巡'))}</span></button>
                    <button type="button" class="rv-fab-sbtn is-turn" id="rv-fab-next-turn" title="${esc(vtx.tipNextTurn)}"><i>${fabNextChvSvg}</i><span>${esc(t4('다음 순', '次の巡', 'Next Turn', '下一巡'))}</span></button>
                    <button type="button" class="rv-fab-sbtn is-bad${fabNavMeta.cls ? ` ${fabNavMeta.cls}` : ''}" id="rv-fab-next-bad"${fabNavMeta.cnt === 0 ? ' disabled' : ''} title="${esc(fabNavMeta.nextTip)}"><i>${fabNextTriSvg}</i><span>${esc(t4(`다음 ${fabNavMeta.lbl}`, `次の${fabNavMeta.lbl}`, `Next ${fabNavMeta.lbl}`, `下個${fabNavMeta.lbl}`))}</span></button>
                    <button type="button" class="rv-fab-sbtn is-rnd" id="rv-fab-s-next-round" title="${esc(vtx.tipNextRound)}"><i>${fabNextRndSvg}</i><span>${esc(t4('다음 국', '次の局', 'Next Hand', '下一局'))}</span></button>
                  </div>
                  <button type="button" class="rv-fab-ui-btn is-simple-ui" data-rv-uimode="minimal" title="${esc(t4('단순 UI로 전환', 'シンプルUIに切り替え', 'Switch to Simple UI', '切換至極簡介面'))}"><span>${esc(t4('단순', '簡潔', 'Simple', '極簡'))}</span><span>UI</span></button>
                </div>
                ` : `
                <div class="rv-fab-shell is-bar is-compact-nav" id="rv-fab-shell">
                  <button type="button" class="rv-fab-more${fabDrawerOpen ? ' is-active' : ''}" id="rv-fab-more" aria-expanded="${fabDrawerOpen ? 'true' : 'false'}" title="${esc(vtx.fabMoreTip)}" aria-label="${esc(vtx.fabMoreTip)}">${fabGearSvg}</button>
                  <button type="button" class="rv-fab-ui-btn" data-rv-uimode="minimal" title="${esc(t4('단순 UI로 전환', 'シンプルUIに切り替え', 'Switch to Simple UI', '切換至極簡介面'))}"><span>${esc(t4('단순', '簡潔', 'Simple', '極簡'))}</span><span>UI</span></button>
                  <button type="button" class="rv-fab-btn is-bad${fabNavMeta.cls ? ` ${fabNavMeta.cls}` : ''}" id="rv-fab-prev-bad"${fabNavMeta.cnt === 0 ? ' disabled' : ''} title="${esc(fabNavMeta.prevTip)}">${fabPrevTriSvg}<span class="rv-fab-bad-txt">${esc(fabNavMeta.lbl)}</span></button>
                  <button type="button" class="rv-fab-btn is-step" id="rv-fab-prev-turn" title="${esc(vtx.tipPrevTurn)}" aria-label="${esc(vtx.tipPrevTurn)}">${fabPrevChvSvg}</button>
                  <button type="button" class="rv-fab-btn is-step" id="rv-fab-next-turn" title="${esc(vtx.tipNextTurn)}" aria-label="${esc(vtx.tipNextTurn)}">${fabNextChvSvg}</button>
                  <button type="button" class="rv-fab-btn is-bad${fabNavMeta.cls ? ` ${fabNavMeta.cls}` : ''}" id="rv-fab-next-bad"${fabNavMeta.cnt === 0 ? ' disabled' : ''} title="${esc(fabNavMeta.nextTip)}"><span class="rv-fab-bad-txt">${esc(fabNavMeta.lbl)}</span>${fabNextTriSvg}</button>
                  <button type="button" class="rv-fab-mode-btn${fabModeOpen ? ' is-active' : ''}${fabNavMeta.cls ? ` ${fabNavMeta.cls}` : ''}" id="rv-fab-mode-btn" aria-expanded="${fabModeOpen ? 'true' : 'false'}" title="${esc(fabModeBtnTip)}" aria-label="${esc(fabModeBtnTip)}">${fabFilterSvg}</button>
                  <button type="button" class="rv-fab-min" id="rv-fab-toggle" title="${esc(vtx.fabCollapseTip)}" aria-label="${esc(vtx.fabCollapseTip)}">▾</button>
                </div>
                `}
              `}
            </div>
              `;
            })()}
            ${simpleUiTipHtml}
            `}
          `;

          // Responsive board scaling & single-row hand tile sizing via ResizeObserver
          // Only observe `outerEl` (never `selfBarEl`, whose own height/classes we mutate) to prevent
          // mobile resize feedback oscillation.
          const outerEl = document.getElementById('rv-board-outer');
          const selfBarEl = document.getElementById('rv-self-bar');
          if (state.overviewModalOpen) {
            const ovGridEl = root.querySelector('#rv-overview-modal .rv-ov-grid');
            if (ovGridEl && prevOvGridScrollTop > 0) ovGridEl.scrollTop = prevOvGridScrollTop;
            const ovKscrollEl = root.querySelector('#rv-overview-modal .rv-ov-kscroll');
            if (ovKscrollEl && prevOvKscrollTop > 0) ovKscrollEl.scrollTop = prevOvKscrollTop;
          }
          if (state.ledgerPopOpen && prevLedgerScrollTop > 0) {
            const ledScrollEl = root.querySelector('#rv-ledger-pop .rv-kpop-scroll');
            if (ledScrollEl) ledScrollEl.scrollTop = prevLedgerScrollTop;
          }
          const alignRvHScroll = (el, prevLeft) => {
            if (!el) return;
            if (prevLeft > 0) el.scrollLeft = prevLeft;
            const maxS = el.scrollWidth - el.clientWidth;
            if (maxS <= 2) return;
            const act = el.querySelector('.is-active, .active, [aria-selected="true"]');
            if (!act) return;
            const er = el.getBoundingClientRect();
            const ar = act.getBoundingClientRect();
            if (er.width <= 0 || ar.width <= 0) return;
            const itemLeft = ar.left - er.left + el.scrollLeft;
            const pad = Math.min(14, Math.max(0, Math.floor((el.clientWidth - ar.width) / 2)));
            if (itemLeft < el.scrollLeft + pad || itemLeft + ar.width > el.scrollLeft + el.clientWidth - pad) {
              const target = Math.round(itemLeft - (el.clientWidth - ar.width) / 2);
              el.scrollLeft = Math.max(0, Math.min(maxS, target));
            }
          };
          const syncRvHScrolls = () => {
            alignRvHScroll(root.querySelector('.rv-model-switch'), prevModelSwitchScrollLeft);
            alignRvHScroll(root.querySelector('.rv-sev-buckets'), prevSevBucketsScrollLeft);
            alignRvHScroll(root.querySelector('.rv-dock-model-bar'), prevDockModelScrollLeft);
          };
          syncRvHScrolls();
          window.requestAnimationFrame(syncRvHScrolls);
          if (preservedQuizFx.length && selfBarEl) {
            preservedQuizFx.forEach(({ el, elapsed, remain }) => {
              selfBarEl.appendChild(el);
              void el.offsetWidth;
              if (typeof el.getAnimations === 'function') {
                el.getAnimations({ subtree: true }).forEach((anim) => {
                  try {
                    anim.currentTime = elapsed;
                  } catch (_) {}
                });
              }
              setTimeout(() => {
                if (el.parentNode) el.remove();
              }, Math.max(50, remain));
            });
          }
          const handTileCount = Math.max(1, displayHandItems.length);
          const hasDrawnInHand = Boolean(drawnTile);
          let lastOuterW = -1;
          let lastOuterH = -1;
          let lastScaleStr = '';
          let lastHdW = -1;
          let lastMlW = -1;
          const updateResponsiveLayout = (force = false) => {
            const w = outerEl ? Math.round(outerEl.clientWidth || 0) : 0;
            const h = outerEl ? Math.round(outerEl.clientHeight || 0) : 0;
            if (!force && lastOuterW >= 0 && Math.abs(w - lastOuterW) < 2 && Math.abs(h - lastOuterH) < 2) {
              return;
            }
            if (w > 0 && h > 0) {
              lastOuterW = w;
              lastOuterH = h;
              const boardVW = isUiMinimal ? 572 : (isUiCompact ? 612 : 700);
              const boardVH = isUiMinimal ? 530 : (isUiCompact ? 556 : 610);
              const scaleStr = Math.min(w / boardVW, h / boardVH, isUiMinimal ? 1.9 : 1.35).toFixed(4);
              if (scaleStr !== lastScaleStr) {
                lastScaleStr = scaleStr;
                outerEl.style.setProperty('--rv-scale', scaleStr);
              }
            }
            if (selfBarEl) {
              const stageEl = selfBarEl.parentElement;
              const t3dApi = window.HoloPortal && window.HoloPortal.table3d;
              const isRv3dNow = Boolean(state.rv3dMode && !isEditingBoard && !isEmbedQuiz && t3dApi && stageEl && stageEl.classList.contains('is-rv-3d'));
              if (isRv3dNow) {
                const stW = Math.round(stageEl.clientWidth || w || window.innerWidth || 900);
                const stH = Math.round(stageEl.clientHeight || h || 600);
                const selfMeldCnt = (board && effMelds[state.seat]) ? effMelds[state.seat].length : 0;
                const lockedTiles = Math.max(handTileCount, Math.max(2, 14 - selfMeldCnt * 3));
                const lay3d = t3dApi.compute3DSelfHandLayout(stW, stH, selfMeldCnt, lockedTiles);
                selfBarEl.style.removeProperty('--rec-bar-h');
                selfBarEl.style.removeProperty('--bar-max');
                selfBarEl.style.removeProperty('--custom-bar-max');
                selfBarEl.style.setProperty('--hd-w', `${lay3d.hdW}px`);
                selfBarEl.style.setProperty('--ml-w', `${Math.max(18, Math.round(lay3d.hdW * 0.65))}px`);
                selfBarEl.style.setProperty('--pr-3d-hand-shift-x', `${lay3d.offsetX.toFixed(1)}px`);
                selfBarEl.style.setProperty('--pr-3d-hand-bottom-px', `${lay3d.bottomOffsetPx}px`);
                selfBarEl.classList.toggle('is-compact', lay3d.hdW < 34);
                selfBarEl.classList.toggle('is-compact-hand', lay3d.hdW <= 38);
                selfBarEl.classList.toggle('is-xs-hand', lay3d.hdW < 25);
                lastHdW = lay3d.hdW;
                positionHandLegendClearOfBars();
                return;
              }
              selfBarEl.style.setProperty('--pr-3d-hand-shift-x', '0px');
              selfBarEl.style.setProperty('--pr-3d-hand-bottom-px', '0px');
              const vwCap = Math.max(240, (window.innerWidth || 360) - 16);
              const stageCap = stageEl && stageEl.clientWidth > 0 ? stageEl.clientWidth - 10 : vwCap;
              const rawBarW = Math.min(selfBarEl.clientWidth || w || vwCap, stageCap, vwCap);
              const barW = Math.max(220, rawBarW);
              const uprightMeldCnt = selfBarEl.querySelectorAll('.rv-self-melds .mj-tile-svg.ml:not(.is-side)').length;
              const kakanStackCnt = selfBarEl.querySelectorAll('.rv-self-melds .rv-kakan-stack').length;
              const sideMeldCnt = Math.max(0, selfBarEl.querySelectorAll('.rv-self-melds .mj-tile-svg.ml.is-side').length - kakanStackCnt);
              const meldGrpCnt = selfBarEl.querySelectorAll('.rv-self-melds .rv-meld-group').length;
              const kitaEl = selfBarEl.querySelector('.rv-kita-meld.is-self');
              const isTopKita = Boolean(kitaEl && window.innerWidth <= 520);
              const isInlineKita = Boolean(kitaEl && !isTopKita && (window.innerWidth <= 640 || meldGrpCnt === 0));
              const mlRatio = 0.80;
              const stableHandSlots = Math.max(handTileCount, Math.max(1, 14 - meldGrpCnt * 3));
              const totalUnits = stableHandSlots + uprightMeldCnt * mlRatio + sideMeldCnt * (mlRatio * 1.34);
              const padPx = barW < 420 ? 12 : (barW < 560 ? 18 : 22);
              const gapPx = barW < 420 ? 1.5 : (barW < 560 ? 2 : 3);
              const drawnGap = barW < 420 ? 5 : (barW < 560 ? 6 : 14);
              const rowGap = (meldGrpCnt > 0 || isInlineKita) ? (barW < 420 ? 6 : (barW < 560 ? 10 : 16)) : 0;
              const meldGapTotal = meldGrpCnt > 0
                ? (barW < 420
                    ? (meldGrpCnt - 1) * 4 + (uprightMeldCnt + sideMeldCnt) * 1.2
                    : (meldGrpCnt - 1) * 10 + (uprightMeldCnt + sideMeldCnt) * 1.5)
                : 0;
              const kitaExtraW = isInlineKita ? (barW < 420 ? 44 : 56) : 0;
              const baseAvailW = Math.max(120, barW - padPx - 13 * gapPx - drawnGap - kitaExtraW);
              const baseRawW = Math.floor(baseAvailW / 14);
              const availW = Math.max(120, barW - padPx - Math.max(0, stableHandSlots - 1) * gapPx - drawnGap - rowGap - meldGapTotal - kitaExtraW);
              // Cap at baseRawW (14-tile width) so making 1~4 melds never causes hand tile size to grow/jump!
              const rawW = Math.min(baseRawW, Math.floor(availW / Math.max(1, totalUnits)));
              const isDesktopCustomH = window.innerWidth > 1080 && !isEditingBoard && !isUiMinimal && state.desktopSelfBarH != null;
              const maxHdCap = isUiMinimal && window.innerWidth > 900 ? 66 : (isDesktopCustomH ? 54 : 52);
              let hdW = Math.max(12, Math.min(maxHdCap, rawW));
              if (isDesktopCustomH) {
                // Clamp stored desktop self-bar height to <= 44% of stage so the board can NEVER collapse to 0px!
                const stageH = stageEl ? Math.round(stageEl.clientHeight || 0) : 0;
                const effSelfBarH = stageH >= 320
                  ? Math.max(88, Math.min(state.desktopSelfBarH, Math.floor(stageH * 0.44)))
                  : state.desktopSelfBarH;
                if (effSelfBarH !== state.desktopSelfBarH) {
                  selfBarEl.style.setProperty('--self-h', `${effSelfBarH}px`);
                }
                // Account for the isolated slim top legend strip (normal review mode only; quiz uses floating .rv-self-top-bar)
                // + fixed bottom deal-in padding so hand tiles & AI bars stay stable per step.
                const topStripEl = !state.quizMode ? selfBarEl.querySelector(':scope > .rv-hand-legend') : null;
                const topStripH = topStripEl ? Math.ceil(topStripEl.offsetHeight || 20) + 4 : 0;
                const padVert = (rawW < 25 ? 24 : 28) + topStripH;
                const availH = Math.max(54, effSelfBarH - padVert);
                const hasRecBars = Boolean(selfBarEl.querySelector('.rv-rec-bars'));
                if (hasRecBars) {
                  const minRecBarH = Math.max(56, Math.min(112, Math.round(availH * 0.48)));
                  const heightHdW = Math.floor(Math.max(24, availH - minRecBarH) / 1.34);
                  hdW = Math.max(16, Math.min(54, rawW, heightHdW));
                  const tileH = Math.ceil(hdW * 1.34);
                  const recBarH = Math.max(46, Math.min(136, Math.floor(availH - tileH)));
                  const barMax = Math.max(28, recBarH - 18);
                  selfBarEl.style.setProperty('--rec-bar-h', `${recBarH}px`);
                  selfBarEl.style.setProperty('--bar-max', `${barMax}px`);
                  selfBarEl.style.setProperty('--custom-bar-max', `${barMax}px`);
                } else {
                  const heightHdW = Math.floor(availH / 1.34);
                  hdW = Math.max(16, Math.min(54, rawW, heightHdW));
                }
              } else {
                selfBarEl.style.removeProperty('--rec-bar-h');
                selfBarEl.style.removeProperty('--bar-max');
                selfBarEl.style.removeProperty('--custom-bar-max');
              }
              const maxMlCap = isUiMinimal && window.innerWidth > 900 ? 52 : (isDesktopCustomH ? 42 : 40);
              const mlW = Math.max(10, Math.min(maxMlCap, Math.floor(hdW * mlRatio)));
              if (hdW !== lastHdW || force) {
                lastHdW = hdW;
                selfBarEl.style.setProperty('--hd-w', `${hdW}px`);
                selfBarEl.classList.toggle('is-compact', hdW < 34);
                selfBarEl.classList.toggle('is-xs-hand', hdW < 25);
              }
              if (mlW !== lastMlW || force) {
                lastMlW = mlW;
                selfBarEl.style.setProperty('--ml-w', `${mlW}px`);
              }
              positionHandLegendClearOfBars();
            }
          };
          const positionHandLegendClearOfBars = () => {
            // Legend now lives in its own isolated slim top strip (top-left fixed), never overlapping bars.
            if (!selfBarEl) return;
            const legendEl = selfBarEl.querySelector('.rv-hand-legend');
            if (!legendEl) return;
            const legGrp = legendEl.querySelector('.rv-hand-leg-group');
            const editCtrl = legendEl.querySelector('.rv-hand-whatif-ctrl');
            [legGrp, editCtrl].forEach((el) => {
              if (!el) return;
              el.style.position = '';
              el.style.left = '';
              el.style.right = '';
              el.style.top = '';
              el.style.maxWidth = '';
              el.style.marginLeft = '';
              el.classList.remove('is-stacked', 'is-floating-pill');
            });
          };
          updateResponsiveLayout(true);
          requestAnimationFrame(() => {
            updateResponsiveLayout(true);
            positionHandLegendClearOfBars();
          });
          if (resizeObs) resizeObs.disconnect();
          if (resizeRafId) {
            cancelAnimationFrame(resizeRafId);
            resizeRafId = null;
          }
          if (typeof ResizeObserver !== 'undefined' && outerEl) {
            resizeObs = new ResizeObserver(() => {
              if (resizeRafId) return;
              resizeRafId = requestAnimationFrame(() => {
                resizeRafId = null;
                updateResponsiveLayout(false);
              });
            });
            resizeObs.observe(outerEl);
          }

          // Bind header & switches & round dropdown
          hideModelTipPop();

          // Sync Review Viewer lightweight 3D tabletop canvas when 3D mode is ON (0% idle CPU!)
          const t3dApi = window.HoloPortal && window.HoloPortal.table3d;
          const isRv3dActiveNow = Boolean(state.rv3dMode && !isEditingBoard && !isEmbedQuiz && t3dApi && board);
          if (isRv3dActiveNow) {
            t3dApi.preloadAll3DTileTextures();
            void t3dApi.refreshCustomMatImage().then((changed) => {
              if (changed && state.rv3dMode) render();
            });
            if (selfBarEl) {
              selfBarEl.querySelectorAll('.rv-self-tiles img.mj-tile-img').forEach((imgEl) => {
                const m = (imgEl.getAttribute('src') || '').match(/\/([0-9][mps]|[ESWNPFC])\.svg/i);
                const code = m ? m[1] : '';
                if (!code) return;
                const applyUrl = () => {
                  const u = t3dApi.getBorderless3DTileUrl(code);
                  if (u && imgEl.isConnected) imgEl.src = u;
                };
                const u = t3dApi.getBorderless3DTileUrl(code, applyUrl);
                if (u) imgEl.src = u;
              });
            }
            const rvCanvasEl = document.getElementById('rv-3d-canvas');
            if (rvCanvasEl) {
              if (rv3dCanvasEl !== rvCanvasEl) {
                if (rv3dRenderer) { try { rv3dRenderer.destroy(); } catch (_) {} }
                rv3dCanvasEl = rvCanvasEl;
                rv3dRenderer = new t3dApi.Table3DCanvasRenderer(rvCanvasEl);
              }
              const mapRvMelds3D = (mList, ownerSeat) =>
                (mList || []).map((m) => {
                  if (m.type === 'ankan') {
                    const t4 = Array.isArray(m.consumed) && m.consumed.length >= 4
                      ? m.consumed.slice(0, 4)
                      : [m.called || '1m', m.called || '1m', m.called || '1m', m.called || '1m'];
                    return { type: 'ankan', tiles: t4 };
                  }
                  const called = m.called || (m.consumed && m.consumed[0]) || '1m';
                  const cons = Array.isArray(m.consumed) ? [...m.consumed] : [];
                  const effSidePos =
                    m.type === 'chi'
                      ? 'left'
                      : (m.sidePos === 'left' || m.sidePos === 'mid' || m.sidePos === 'right')
                        ? m.sidePos
                        : resolveMeldSidePos(m.type, ownerSeat, m.target != null ? m.target : m.from, pnum);
                  const sideIdx = effSidePos === 'right' ? cons.length : (effSidePos === 'mid' ? 1 : 0);
                  const ordered = [...cons];
                  const clampedIdx = Math.max(0, Math.min(ordered.length, sideIdx));
                  ordered.splice(clampedIdx, 0, called);
                  return {
                    type: m.type === 'daiminkan' ? 'daiminkan' : m.type,
                    tiles: ordered,
                    sideIdx: Math.max(0, Math.min(ordered.length - 1, clampedIdx)),
                    kakanTile: m.type === 'kakan' ? (m.added || m.addedTile || called) : undefined,
                  };
                });
              const tPrefs = t3dApi.readTablePrefs();
              const rvMode3d = pnum === 3 ? '3p' : '4p';
              const seats3D = seatSlots.map(({ s, deg, isSelf }) => {
                const dir = isSelf ? 'bottom' : (deg === -90 ? 'right' : (deg === 180 ? 'top' : 'left'));
                const relWind = (s - (rnd.oya || 0) + pnum) % pnum;
                const visRv = (effRivers[s] || []).filter((r) => r && !r.called);
                const hTiles = board.hands[s] || [];
                return {
                  seat: s,
                  dir,
                  wind: COMPASS_WIND_JA[relWind] || '東',
                  isDealer: relWind === 0,
                  isActiveTurn: board.lastActor === s,
                  score: Number(effScores[s] || 0),
                  scoreDiff: Number(effScores[s] || 0) - Number(effScores[state.seat] || 0),
                  riichi: Boolean(board.riichi && typeof board.riichi.has === 'function' ? board.riichi.has(s) : false),
                  river: visRv.map((r, ri) => ({
                    tile: r.pai,
                    tsumogiri: Boolean(r.tsumogiri),
                    riichi: Boolean(r.riichi),
                    isLast: board.lastDiscardSeat === s && ri === visRv.length - 1,
                    isDoraGlow: t3dApi.isDoraOrRedTile(r.pai, effDora, rvMode3d),
                  })),
                  melds: mapRvMelds3D(effMelds[s] || [], s),
                  kitaCount: Number(board.kita[s] || 0),
                  concealedCount: hTiles.length,
                  hasDrawn: Boolean(board.drawn[s] && hTiles.length > 1),
                  revealHand: !isSelf && showOppFaces ? hTiles : null,
                  revealWinTile: null,
                  revealIsTsumo: false,
                };
              });
              rv3dLastSnap = {
                mode: rvMode3d,
                darkTheme: document.documentElement.dataset.theme === 'dark',
                matTheme: tPrefs.matTheme,
                customMatColor: tPrefs.customMatColor || undefined,
                customMatImage: tPrefs.customMatImage || undefined,
                customMatImageAvgColor: tPrefs.customMatImageAvgColor || undefined,
                customSurroundColor: tPrefs.customSurroundColor || undefined,
                tileBackTheme: tPrefs.tileBackTheme,
                customTileBackColor: tPrefs.customTileBackColor || undefined,
                matchLenLabel: rtLongLabel,
                roundLabel: rTitle,
                remainingWall: Number(board.remaining || 0),
                honba: Number(effHonba || 0),
                kyotaku: Number(effKyotaku || 0),
                doraIndicators: effDora,
                showScoreDiff: rv3dDiffPinned || rv3dDiffHovered,
                showTsumogiri: true,
                assistHighlight: true,
                seats: seats3D,
              };
              rv3dRenderer.setSnapshot(rv3dLastSnap);
              const syncRv3dDiff = () => {
                if (!rv3dRenderer || !rv3dLastSnap) return;
                rv3dLastSnap = { ...rv3dLastSnap, showScoreDiff: rv3dDiffPinned || rv3dDiffHovered };
                rv3dRenderer.setSnapshot(rv3dLastSnap);
              };
              rvCanvasEl.addEventListener('pointermove', (ev) => {
                if (ev.pointerType !== 'mouse' || !rv3dRenderer) return;
                const hit = Boolean(rv3dRenderer.hitTestCenterBox(ev.clientX, ev.clientY));
                rvCanvasEl.style.cursor = hit ? 'pointer' : '';
                if (hit !== rv3dDiffHovered) {
                  rv3dDiffHovered = hit;
                  syncRv3dDiff();
                }
              });
              rvCanvasEl.addEventListener('pointerleave', () => {
                rvCanvasEl.style.cursor = '';
                if (rv3dDiffHovered) {
                  rv3dDiffHovered = false;
                  syncRv3dDiff();
                }
              });
              rvCanvasEl.addEventListener('click', (ev) => {
                if (rv3dRenderer && rv3dRenderer.hitTestCenterBox(ev.clientX, ev.clientY)) {
                  ev.stopPropagation();
                  if (rv3dDiffTimer) { clearTimeout(rv3dDiffTimer); rv3dDiffTimer = null; }
                  if (rv3dDiffPinned) {
                    rv3dDiffPinned = false;
                    rv3dDiffHovered = false;
                    syncRv3dDiff();
                    return;
                  }
                  rv3dDiffPinned = true;
                  syncRv3dDiff();
                  rv3dDiffTimer = setTimeout(() => {
                    rv3dDiffTimer = null;
                    rv3dDiffPinned = false;
                    syncRv3dDiff();
                  }, 1500);
                }
              });
            }
          } else if (rv3dRenderer) {
            try { rv3dRenderer.destroy(); } catch (_) {}
            rv3dRenderer = null;
            rv3dCanvasEl = null;
          }
          const isOverGradeTipTarget = (ev) => !!(
            ev && ev.target && ev.target.closest
            && ev.target.closest('.ai-grade-badge[data-grade], .ai-grade-chip[data-grade]')
          );
          root.querySelectorAll('[data-rv-model-tip]').forEach((el) => {
            const mv = el.getAttribute('data-rv-model-tip') || '';
            if (!mv) return;
            el.addEventListener('mouseenter', (ev) => {
              if (isOverGradeTipTarget(ev)) {
                hideModelTipPop();
                return;
              }
              showModelTipPop(el, mv);
            });
            el.addEventListener('mouseover', (ev) => {
              if (isOverGradeTipTarget(ev)) {
                hideModelTipPop();
              } else {
                showModelTipPop(el, mv);
              }
            });
            el.addEventListener('focus', () => showModelTipPop(el, mv));
            el.addEventListener('mouseleave', hideModelTipPop);
            el.addEventListener('blur', hideModelTipPop);
            el.addEventListener('click', hideModelTipPop);
          });
          const extraWrap = document.getElementById('rv-extra-wrap');
          const extraBtn = document.getElementById('rv-extra-model-btn');
          const extraPopEl = document.getElementById('rv-extra-pop');
          const positionExtraPop = (anchorEl) => {
            if (!extraPopEl || extraPopEl.classList.contains('hidden')) return;
            const refEl = anchorEl || extraBtn;
            const vw = window.innerWidth || 360;
            const vh = window.innerHeight || 640;
            const popW = Math.min(300, Math.max(240, vw - 20));
            extraPopEl.style.width = `${popW}px`;
            const popH = extraPopEl.offsetHeight || 220;
            let left = Math.round((vw - popW) / 2);
            let top = 56;
            if (refEl && typeof refEl.getBoundingClientRect === 'function') {
              const rect = refEl.getBoundingClientRect();
              if (rect.width > 0 || rect.height > 0) {
                left = rect.left;
                if (left + popW > vw - 10) left = rect.right - popW;
                left = Math.max(10, Math.min(vw - popW - 10, Math.round(left)));
                top = rect.bottom + 6;
                if (top + popH > vh - 10 && rect.top - popH - 6 >= 10) {
                  top = rect.top - popH - 6;
                }
                top = Math.max(10, Math.min(vh - Math.min(popH, vh - 20) - 10, Math.round(top)));
              }
            }
            extraPopEl.style.left = `${left}px`;
            extraPopEl.style.top = `${top}px`;
          };
          const closeExtraPop = () => {
            if (!state.extraPopOpen) return;
            state.extraPopOpen = false;
            extraPopEl?.classList.add('hidden');
            extraBtn?.classList.remove('is-open');
            extraBtn?.setAttribute('aria-expanded', 'false');
          };
          if (state.extraPopOpen && extraPopEl) {
            requestAnimationFrame(() => positionExtraPop(extraBtn));
          }
          extraBtn?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.extraPopOpen = !state.extraPopOpen;
            extraPopEl?.classList.toggle('hidden', !state.extraPopOpen);
            extraBtn.classList.toggle('is-open', state.extraPopOpen);
            extraBtn.setAttribute('aria-expanded', state.extraPopOpen ? 'true' : 'false');
            if (state.extraPopOpen) {
              requestAnimationFrame(() => positionExtraPop(extraBtn));
            }
          });
          extraPopEl?.addEventListener('click', (ev) => ev.stopPropagation());
          root.querySelectorAll('[data-rv-open-extra]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              state.extraPopOpen = true;
              extraPopEl?.classList.remove('hidden');
              extraBtn?.classList.add('is-open');
              extraBtn?.setAttribute('aria-expanded', 'true');
              requestAnimationFrame(() => positionExtraPop(btn));
            });
          });
          root.querySelectorAll('[data-rv-req-extra]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              const mid = btn.getAttribute('data-rv-req-extra') || '';
              if (mid) void requestExtraModel(mid);
            });
          });
          root.querySelectorAll('[data-rv-switch-model]').forEach((btn) => {
            btn.addEventListener('click', async (ev) => {
              ev.stopPropagation();
              const targetMv = btn.getAttribute('data-rv-switch-model') || '';
              if (!targetMv || targetMv === state.modelVersion) return;
              state.overviewModalOpen = false;
              state.ratingsPopOpen = false;
              if (swapToLoadedModel(targetMv)) {
                return;
              }
              if (isEmbedQuiz) {
                if (state.companionLoading[targetMv]) return;
                state.companionLoading[targetMv] = true;
                if (targetMv === state.otherModelVersion) state.otherLoading = true;
                render();
                try {
                  const d = await fetchReviewJsonDedup(buildReviewApiUrl(paipuId, targetMv, { roundIdx: state.roundIdx }));
                  if (myLoadSeq !== activeLoadSeq || state.paipuId !== paipuId) return;
                  delete state.companionLoading[targetMv];
                  if (targetMv === state.otherModelVersion) state.otherLoading = false;
                  if (d && d.ok && d.reviewed && d.review) {
                    state.companionReviews[targetMv] = d.review;
                    if (swapToLoadedModel(targetMv)) return;
                  }
                } catch (_) {
                  if (myLoadSeq !== activeLoadSeq || state.paipuId !== paipuId) return;
                  delete state.companionLoading[targetMv];
                  if (targetMv === state.otherModelVersion) state.otherLoading = false;
                }
                render();
                return;
              }
              const u = new URL(window.location.href);
              u.searchParams.set('seat', String(state.seat));
              u.searchParams.set('round', String(state.roundIdx));
              u.searchParams.set('step', String(state.eventIdx));
              u.searchParams.set('model', targetMv);
              window.history.replaceState(window.history.state, '', u.pathname + u.search);
              loadReviewViewer(paipuId);
            });
          });
          document.getElementById('rv-round-select')?.addEventListener('change', (e) => {
            if (isEmbedQuiz) return;
            setDecIdx(Number(e.target.value) || 0, 0);
            syncUrl();
            render();
          });
          document.getElementById('rv-back-btn')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            triggerBack(rev.mode || '');
          });
          document.getElementById('rv-return-live-match')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (typeof window.__paipuReturnToLiveMatch === 'function') {
              window.__paipuReturnToLiveMatch();
            }
          });
          const triggerStartAiFromRaw = (ev) => {
            ev.stopPropagation();
            if (typeof window.__paipuStartAiReviewFromRaw === 'function') {
              window.__paipuStartAiReviewFromRaw(
                Number(state.seat || 0),
                Number(state.roundIdx || 0),
                Number(state.eventIdx || 0),
              );
            }
          };
          document.getElementById('rv-raw-start-ai-head')?.addEventListener('click', triggerStartAiFromRaw);
          document.getElementById('rv-raw-start-ai-panel')?.addEventListener('click', triggerStartAiFromRaw);
          const triggerPlayFromHere = (ev) => {
            ev.stopPropagation();
            if (typeof window.__paipuPlayFromPosition !== 'function' || !rnd || !Array.isArray(rnd.events)) return;
            const seatNum = Number(state.seat || 0);
            const evList = rnd.events;
            let targetStepIdx;
            if (curDec && typeof curDec.trigger_event_idx === 'number' && curDec.trigger_event_idx >= 0) {
              // Reaction decision (chi/pon/daiminkan/ron): stop right ON the triggering opponent's discard.
              targetStepIdx = Math.min(evList.length - 1, curDec.trigger_event_idx);
            } else {
              // Own-turn decision: curDec.step_idx points to the player's actual action (dahai/reach/kan),
              // so stop right BEFORE it (and before any immediately preceding reach event by the same seat)
              // to land directly on the player's own tsumo / call-discard state!
              let cut = typeof curDec?.step_idx === 'number'
                ? curDec.step_idx
                : (typeof state.eventIdx === 'number' ? state.eventIdx : evList.length - 1);
              cut = Math.max(0, Math.min(evList.length - 1, cut));
              const evAtCut = evList[cut];
              const isOwnAct =
                evAtCut &&
                Number(evAtCut.actor) === seatNum &&
                ['dahai', 'reach', 'ankan', 'kakan', 'kita', 'nukidora', 'hora'].includes(String(evAtCut.type || ''));
              if (isOwnAct && cut > 0) {
                while (cut > 1 && evList[cut - 1] && evList[cut - 1].type === 'reach' && Number(evList[cut - 1].actor) === seatNum) {
                  cut -= 1;
                }
                targetStepIdx = cut - 1;
              } else {
                targetStepIdx = cut;
              }
            }
            window.__paipuPlayFromPosition({
              mode: rev.mode === '3p' ? '3p' : '4p',
              events: evList,
              stepIdx: targetStepIdx,
              editStepIdx: typeof curDec?.step_idx === 'number' ? curDec.step_idx : state.eventIdx,
              seatNames: (rev.seats || []).map((s) => String(s?.nickname || '')),
              humanSeat: seatNum,
              edits: activeEditCount > 0 ? cloneBoardEdits(state.edits) : undefined,
            });
          };
          document.getElementById('rv-play-from-here')?.addEventListener('click', triggerPlayFromHere);
          document.getElementById('rv-edit-play-from-here')?.addEventListener('click', triggerPlayFromHere);
          document.getElementById('rv-seat-select')?.addEventListener('change', (e) => {
            if (isEmbedQuiz) return;
            switchSeatKeepingStep(Number(e.target.value) || 0);
            syncUrl();
            render();
          });
          document.getElementById('rv-mob-head-ov')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const ov = document.getElementById('rv-overview-modal');
            if (!ov) return;
            state.ratingsPopOpen = false;
            state.ledgerPopOpen = false;
            state.overviewModalOpen = true;
            document.getElementById('rv-ratings-pop')?.classList.add('hidden');
            document.getElementById('rv-ratings-btn')?.setAttribute('aria-expanded', 'false');
            document.getElementById('rv-ledger-pop')?.classList.add('hidden');
            document.getElementById('rv-ledger-btn')?.setAttribute('aria-expanded', 'false');
            ov.classList.remove('hidden');
          });
          document.getElementById('rv-mob-head-more')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.mobHeadExpanded = !state.mobHeadExpanded;
            const headEl = document.getElementById('rv-pane-head');
            const btn = ev.currentTarget;
            if (headEl) headEl.classList.toggle('is-mob-expanded', state.mobHeadExpanded);
            if (btn) {
              btn.setAttribute('aria-expanded', state.mobHeadExpanded ? 'true' : 'false');
              btn.textContent = state.mobHeadExpanded ? '▴' : '▾';
              btn.title = state.mobHeadExpanded ? vtx.mobHeadCollapseTip : vtx.mobHeadExpandTip;
            }
          });
          const setMiaiDef = (on) => {
            state.miaiDefenceOn = Boolean(on);
            try { localStorage.setItem('pr_miai_def', state.miaiDefenceOn ? '1' : '0'); } catch (_) {}
            render();
          };
          const setMiaiAtk = (on) => {
            state.miaiAttackOn = Boolean(on);
            try { localStorage.setItem('pr_miai_atk', state.miaiAttackOn ? '1' : '0'); } catch (_) {}
            render();
          };
          const setMiaiPopMode = (on) => {
            state.miaiPopMode = Boolean(on);
            try { localStorage.setItem('pr_miai_pop_mode', state.miaiPopMode ? '1' : '0'); } catch (_) {}
            render();
          };
          const setDispFlag = (prop, key, on) => {
            state[prop] = Boolean(on);
            try { localStorage.setItem(key, state[prop] ? '1' : '0'); } catch (_) {}
            render();
          };
          const persistSimpleUiTipSeen = () => {
            try { localStorage.setItem('pr_rv_simple_ui_tip_seen_v1', '1'); } catch (_) {}
          };
          const markSimpleUiTipSeen = () => {
            state.simpleUiTipOpen = false;
            persistSimpleUiTipSeen();
          };
          const setUiMode = (mode, keepTip = false) => {
            if (mode !== 'detail' && mode !== 'compact' && mode !== 'minimal') return;
            state.uiMode = mode;
            if (mode === 'minimal') {
              if (keepTip) persistSimpleUiTipSeen();
              else markSimpleUiTipSeen();
            }
            if (isEmbedQuiz) {
              quizSessionUiMode = mode;
            } else {
              try { localStorage.setItem('pr_rv_ui_mode', mode); } catch (_) {}
            }
            state.dispPopOpen = false;
            state.mobFabDrawerOpen = false;
            render();
          };
          const toggleReviewQuizMode = (nextOn) => {
            const on = Boolean(nextOn);
            state.preQuizUiMode = null;
            state.quizMode = on;
            state.quizRevealed = false;
            state.quizAnswered = false;
            state.quizCombo = 0;
            state.quizLocalStreak = 0;
            state.showRoundResult = false;
            state.quizPick = '';
            state.quizPickAction = '';
            state.quizPickIsDrawn = null;
            state.quizRiichiToggle = false;
            state.quizGradeResult = null;
            render();
          };
          const setAllDispFlags = (on) => {
            const v = on ? '1' : '0';
            state.showDealIn = on;
            state.showDangerPts = on;
            state.showTenpai = on;
            state.showEv = on;
            state.showVerdict = on;
            if (hasMiaiFeature) {
              state.miaiDefenceOn = on;
              state.miaiAttackOn = on;
            }
            try {
              localStorage.setItem('pr_rv_dealin', v);
              localStorage.setItem('pr_rv_danger_pts', v);
              localStorage.setItem('pr_rv_tenpai', v);
              localStorage.setItem('pr_rv_ev', v);
              localStorage.setItem('pr_rv_verdict', v);
              if (hasMiaiFeature) {
                localStorage.setItem('pr_miai_def', v);
                localStorage.setItem('pr_miai_atk', v);
              }
            } catch (_) {}
            render();
          };
          root.querySelectorAll('[data-rv-uimode]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              const m = btn.getAttribute('data-rv-uimode');
              if (m) setUiMode(m);
            });
          });
          document.getElementById('rv-ui-tip-try')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            persistSimpleUiTipSeen();
            setUiMode(state.uiMode === 'minimal' ? 'detail' : 'minimal', true);
          });
          document.getElementById('rv-ui-tip-settings')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            markSimpleUiTipSeen();
            document.getElementById('rv-simple-ui-tip')?.remove();
            document.getElementById('pr-account-btn')?.click();
          });
          const dismissSimpleUiTip = (ev) => {
            ev.stopPropagation();
            markSimpleUiTipSeen();
            document.getElementById('rv-simple-ui-tip')?.remove();
          };
          document.getElementById('rv-ui-tip-close')?.addEventListener('click', dismissSimpleUiTip);
          document.getElementById('rv-ui-tip-ok')?.addEventListener('click', dismissSimpleUiTip);
          document.getElementById('rv-min-back-btn')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            triggerBack(rev.mode || '');
          });
          document.getElementById('rv-min-prev-round')?.addEventListener('click', (ev) => { ev.stopPropagation(); stepRound(-1); });
          document.getElementById('rv-min-next-round')?.addEventListener('click', (ev) => { ev.stopPropagation(); stepRound(1); });
          document.getElementById('rv-min-prev-bad')?.addEventListener('click', (ev) => { ev.stopPropagation(); jumpBlunder(-1); });
          document.getElementById('rv-min-next-bad')?.addEventListener('click', (ev) => { ev.stopPropagation(); jumpBlunder(1); });
          document.getElementById('rv-min-prev-turn')?.addEventListener('click', (ev) => { ev.stopPropagation(); stepTurn(-1); });
          document.getElementById('rv-min-next-turn')?.addEventListener('click', (ev) => { ev.stopPropagation(); stepTurn(1); });
          document.getElementById('rv-min-prev-step')?.addEventListener('click', (ev) => { ev.stopPropagation(); stepEvent(-1); });
          document.getElementById('rv-min-next-step')?.addEventListener('click', (ev) => { ev.stopPropagation(); stepEvent(1); });
          document.getElementById('rv-min-info')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (typeof openOverviewModal === 'function') openOverviewModal();
            else {
              state.overviewModalOpen = true;
              render();
            }
          });
          document.getElementById('rv-min-settings')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.dispPopOpen = !state.dispPopOpen;
            if (state.dispPopOpen) state.miaiFloatTab = null;
            render();
          });
          document.getElementById('rv-min-filter')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const modes = ['mismatch', 'minor', 'all', 'major'];
            if (hasConsensus && seatConsensus) {
              modes.push('common', 'unique');
            }
            const idx = modes.indexOf(effNavMode);
            const nextMode = modes[(idx + 1) % modes.length];
            state.blunderNavMode = nextMode;
            if (nextMode === 'common' || nextMode === 'unique' || nextMode === 'major' || nextMode === 'minor' || nextMode === 'mismatch') {
              state.blunderTab = nextMode;
            } else if (nextMode === 'all') {
              state.blunderTab = 'all';
            }
            render();
          });
          document.getElementById('rv-disp-pop-btn')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.dispPopOpen = !state.dispPopOpen;
            if (state.dispPopOpen) state.miaiFloatTab = null;
            render();
          });
          document.getElementById('rv-disp-pop-close')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.dispPopOpen = false;
            render();
          });
          document.getElementById('rv-disp-pop')?.addEventListener('click', (ev) => ev.stopPropagation());
          document.getElementById('rv-disp-all-on')?.addEventListener('click', (ev) => { ev.stopPropagation(); setAllDispFlags(true); });
          document.getElementById('rv-disp-all-off')?.addEventListener('click', (ev) => { ev.stopPropagation(); setAllDispFlags(false); });
          document.getElementById('rv-disp-verdict')?.addEventListener('change', (e) => setDispFlag('showVerdict', 'pr_rv_verdict', e.target.checked));
          document.getElementById('rv-disp-dealin')?.addEventListener('change', (e) => setDispFlag('showDealIn', 'pr_rv_dealin', e.target.checked));
          document.getElementById('rv-disp-danger-pts')?.addEventListener('change', (e) => setDispFlag('showDangerPts', 'pr_rv_danger_pts', e.target.checked));
          document.getElementById('rv-disp-tenpai')?.addEventListener('change', (e) => setDispFlag('showTenpai', 'pr_rv_tenpai', e.target.checked));
          document.getElementById('rv-disp-ev')?.addEventListener('change', (e) => setDispFlag('showEv', 'pr_rv_ev', e.target.checked));
          document.getElementById('rv-disp-miai-def')?.addEventListener('change', (e) => setMiaiDef(e.target.checked));
          document.getElementById('rv-disp-miai-atk')?.addEventListener('change', (e) => setMiaiAtk(e.target.checked));
          document.getElementById('rv-disp-miai-pop')?.addEventListener('change', (e) => setMiaiPopMode(e.target.checked));
          document.getElementById('rv-miai-def-toggle')?.addEventListener('change', (e) => setMiaiDef(e.target.checked));
          document.getElementById('rv-miai-atk-toggle')?.addEventListener('change', (e) => setMiaiAtk(e.target.checked));
          document.getElementById('rv-head-miai-def')?.addEventListener('change', (e) => setMiaiDef(e.target.checked));
          document.getElementById('rv-head-miai-atk')?.addEventListener('change', (e) => setMiaiAtk(e.target.checked));
          document.getElementById('rv-miai-corner-def')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.dispPopOpen = false;
            if (state.miaiPopMode) {
              state.miaiFloatTab = state.miaiFloatTab === 'defence' ? null : 'defence';
              render();
            } else {
              setMiaiDef(!state.miaiDefenceOn);
            }
          });
          document.getElementById('rv-miai-corner-atk')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.dispPopOpen = false;
            if (state.miaiPopMode) {
              state.miaiFloatTab = state.miaiFloatTab === 'attack' ? null : 'attack';
              render();
            } else {
              setMiaiAtk(!state.miaiAttackOn);
            }
          });
          document.getElementById('rv-miai-float-close')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.miaiFloatTab = null;
            render();
          });
          root.querySelectorAll('[data-miai-float-tab]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              const next = btn.getAttribute('data-miai-float-tab');
              if (next === 'defence' || next === 'attack') {
                state.miaiFloatTab = next;
                render();
              }
            });
          });
          document.getElementById('rv-miai-float-pin')?.addEventListener('change', (ev) => {
            ev.stopPropagation();
            const checked = Boolean(ev.target.checked);
            if (state.miaiFloatTab === 'defence') {
              setMiaiDef(checked);
            } else if (state.miaiFloatTab === 'attack') {
              setMiaiAtk(checked);
            }
          });
          document.getElementById('rv-miai-float-pop')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
          });
          document.getElementById('rv-miai-float-pop')?.addEventListener('wheel', (ev) => {
            ev.stopPropagation();
          }, { passive: true });
          root.querySelectorAll('[data-miai-reanalyze]').forEach((btn) => {
            btn.addEventListener('click', async (ev) => {
              ev.stopPropagation();
              if (state.miaiReanalyzing) return;
              state.miaiReanalyzing = true;
              render();
              try {
                const resp = await fetch(`/api/portal/reviews/${encodeURIComponent(paipuId)}/reanalyze-miai`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ model_version: rev.model_version, seat: state.seat }),
                });
                const data = await resp.json().catch(() => ({}));
                if (!resp.ok || !data.ok || !data.review) {
                  throw new Error(data.error || t4('재분석에 실패했습니다.', '再解析に失敗しました。', 'Re-analysis failed.', '重新分析失敗。'));
                }
                state.review = data.review;
                state.miaiReanalyzing = false;
                showToast(t4('Miai 수비·공격 분석 데이터를 업데이트했습니다.', 'Miaiの守備・攻撃データを更新しました。', 'Updated Miai Defence & Attack data.', '已更新 Miai 攻守分析資料。'));
                render();
              } catch (err) {
                state.miaiReanalyzing = false;
                showToast(err instanceof Error ? err.message : String(err));
                render();
              }
            });
          });
          document.getElementById('rv-miai-report-btn')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.miaiReportOpen = !state.miaiReportOpen;
            if (state.miaiReportOpen) state.miaiReportTab = 'summary';
            render();
          });
          document.getElementById('rv-miai-report-close')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.miaiReportOpen = false;
            render();
          });
          document.getElementById('rv-miai-report-modal')?.addEventListener('click', (ev) => {
            if (ev.target && ev.target.id === 'rv-miai-report-modal') {
              state.miaiReportOpen = false;
              render();
            }
          });
          document.getElementById('rv-miai-report-modal')?.addEventListener('wheel', (ev) => {
            ev.stopPropagation();
          }, { passive: true });
          root.querySelectorAll('[data-miai-rep-tab]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              const tab = btn.getAttribute('data-miai-rep-tab') || 'summary';
              state.miaiReportTab = tab;
              state.miaiReportHelpKey = null;
              render();
            });
          });
          root.querySelectorAll('[data-miai-rep-help]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              const key = btn.getAttribute('data-miai-rep-help') || '';
              state.miaiReportHelpKey = !key || state.miaiReportHelpKey === key ? null : key;
              render();
            });
          });
          root.querySelectorAll('[data-miai-close-report]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              state.miaiReportOpen = false;
              state.showGameSummary = false;
              render();
            });
          });
          root.querySelectorAll('[data-miai-jump-start]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              state.miaiReportOpen = false;
              state.showGameSummary = false;
              const rDecs = seatDecisionsForRound(0);
              state.roundIdx = 0;
              state.decIdx = 0;
              state.eventIdx = rDecs.length ? findDecisionEventIdx(0, rDecs[0]) : 0;
              render();
            });
          });
          root.querySelectorAll('[data-miai-jump-round]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              const rIdx = Number(btn.getAttribute('data-miai-jump-round'));
              const dAttr = btn.getAttribute('data-miai-jump-dec');
              if (!Number.isFinite(rIdx)) return;
              state.miaiReportOpen = false;
              state.showGameSummary = false;
              if (dAttr !== null && dAttr !== '') {
                const dIdx = Number(dAttr);
                const rDecs = seatDecisionsForRound(rIdx);
                const targetDec = rDecs[dIdx];
                state.roundIdx = rIdx;
                state.decIdx = Math.max(0, Math.min(rDecs.length - 1, dIdx));
                state.eventIdx = targetDec ? findDecisionEventIdx(rIdx, targetDec) : 0;
              } else {
                const rDecs = seatDecisionsForRound(rIdx);
                state.roundIdx = rIdx;
                state.decIdx = 0;
                state.eventIdx = rDecs.length ? findDecisionEventIdx(rIdx, rDecs[0]) : 0;
              }
              render();
            });
          });
          const miaiZoomEl = document.getElementById('rv-miai-od-zoom');
          if (miaiZoomEl && miaiZoomPayloadMap.size > 0) {
            const hideMiaiZoom = () => {
              miaiZoomEl.classList.remove('is-open');
              miaiZoomEl.setAttribute('aria-hidden', 'true');
            };
            const showMiaiZoom = (key, anchorEl) => {
              const payload = miaiZoomPayloadMap.get(key);
              if (!payload) return;
              const isAtk = payload.side === 'attack';
              const full = isAtk ? MIAI_ATK_FULL : MIAI_DEF_FULL;
              const total = payload.values.reduce((a, b) => a + b, 0);
              const headIcon = payload.tile
                ? renderTile(payload.tile, { size: 'sm' })
                : miaiShortActionHtml(payload.action);
              const barsHtml = payload.values.map((v, i) => `
                <div class="miai-z-col">
                  <span class="miai-z-pct">${esc(miaiFmtPct(v))}</span>
                  <div class="miai-z-track"><i class="${i >= 3 ? 'is-big' : ''}" style="height:${miaiBarH(v, full)}%"></i></div>
                  <span class="miai-z-tier${i >= 3 ? ' is-big' : ''}">${MIAI_TIERS[i]}</span>
                </div>
              `).join('');
              miaiZoomEl.className = `miai-od-zoom ${isAtk ? 'is-good' : 'is-bad'} is-open`;
              miaiZoomEl.setAttribute('aria-hidden', 'false');
              miaiZoomEl.innerHTML = `
                <div class="miai-z-head">
                  <div class="miai-z-head-l">${headIcon}<span>${esc(payload.title)}</span></div>
                  <b>${esc(miaiFmtPct(total))}</b>
                </div>
                <div class="miai-z-bars">${barsHtml}</div>
              `;
              const rect = anchorEl.getBoundingClientRect();
              const vw = window.innerWidth || 360;
              const vh = window.innerHeight || 640;
              const zw = Math.min(268, vw - 16);
              miaiZoomEl.style.width = `${zw}px`;
              const zh = miaiZoomEl.offsetHeight || 160;
              let left = isAtk ? rect.left - zw - 8 : rect.right + 8;
              if (left < 8 || left + zw > vw - 8) {
                left = Math.max(8, Math.min(vw - zw - 8, rect.left + rect.width / 2 - zw / 2));
              }
              let top = rect.top + rect.height / 2 - zh / 2;
              top = Math.max(8, Math.min(vh - zh - 8, top));
              miaiZoomEl.style.left = `${Math.round(left)}px`;
              miaiZoomEl.style.top = `${Math.round(top)}px`;
            };
            root.querySelectorAll('[data-miai-zoom]').forEach((el) => {
              const key = el.getAttribute('data-miai-zoom') || '';
              el.addEventListener('mouseenter', () => showMiaiZoom(key, el));
              el.addEventListener('mouseleave', hideMiaiZoom);
              el.addEventListener('click', (ev) => {
                ev.stopPropagation();
                if (miaiZoomEl.classList.contains('is-open') && miaiZoomEl.dataset.activeKey === key) {
                  hideMiaiZoom();
                } else {
                  miaiZoomEl.dataset.activeKey = key;
                  showMiaiZoom(key, el);
                }
              });
            });
          }
          document.getElementById('rv-toggle-compare')?.addEventListener('change', (e) => {
            state.compareModels = Boolean(e.target.checked);
            try {
              localStorage.setItem('holo_rv_compare', state.compareModels ? '1' : '0');
            } catch (_) {}
            render();
          });
          document.getElementById('rv-toggle-marks')?.addEventListener('change', (e) => {
            state.showMarks = Boolean(e.target.checked);
            render();
          });
          document.getElementById('rv-wall-btn')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.wallModalOpen = !state.wallModalOpen;
            render();
          });
          document.getElementById('rv-wall-close')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.wallModalOpen = false;
            render();
          });
          document.getElementById('rv-wall-modal')?.addEventListener('click', (ev) => {
            if (ev.target && ev.target.id === 'rv-wall-modal') {
              ev.stopPropagation();
              state.wallModalOpen = false;
              render();
            }
          });
          document.getElementById('rv-toggle-reveal')?.addEventListener('change', (e) => {
            state.revealHands = Boolean(e.target.checked);
            render();
          });
          document.getElementById('rv-toggle-3d')?.addEventListener('change', (e) => {
            state.rv3dMode = Boolean(e.target.checked);
            try { localStorage.setItem('pr_rv_tilt3d_v1', state.rv3dMode ? '1' : '0'); } catch (_) {}
            render();
          });
          document.getElementById('rv-toggle-quiz')?.addEventListener('change', (e) => {
            toggleReviewQuizMode(Boolean(e.target.checked));
          });

          // Table mouse interactions (Miai: left-click next step, wheel prev/next step, hold right-click reveal hands!)
          const stageEl = document.getElementById('rv-table-stage');
          const isFabShielded = () => performance.now() < (state._fabShieldUntil || 0);
          stageEl?.addEventListener('click', (ev) => {
            if (isFabShielded() || state.mobFabDrawerOpen || ev.target.closest('#rv-mob-fab')) return;
            if (isEditingBoard) {
              if (ev.target.closest('[data-edit-kind]') || ev.target.closest('[data-edit-open-scores]') || ev.target.closest('#rv-self-bar') || ev.target.closest('[data-rv-seat-pick]') || ev.target.closest('[data-rv-toggle-reveal]')) return;
              if (state.editTarget) {
                state.editTarget = null;
                render();
              }
              return;
            }
            if (isEmbedQuiz) return;
            if (ev.target.closest('#rv-self-bar') || ev.target.closest('.rv-3d-hand-legend') || ev.target.closest('#rv-stage-splitter') || ev.target.closest('[data-rv-seat-pick]') || ev.target.closest('[data-rv-toggle-reveal]') || ev.target.closest('#rv-center-box') || ev.target.closest('#rv-overview-modal') || ev.target.closest('#rv-wall-modal') || ev.target.closest('#rv-result-modal') || ev.target.closest('#rv-game-end-modal') || ev.target.closest('#rv-miai-report-modal') || ev.target.closest('#rv-miai-float-pop') || ev.target.closest('#rv-disp-pop') || ev.target.closest('#rv-miai-corner-left') || ev.target.closest('#rv-miai-corner-right')) return;
            stepEvent(1);
          });
          root.querySelectorAll('[data-rv-toggle-reveal]').forEach((el) => {
            const toggleOppHands = (ev) => {
              if (isFabShielded() || state.mobFabDrawerOpen) return;
              ev.stopPropagation();
              state.revealHands = !state.revealHands;
              state.tempReveal = false;
              render();
            };
            el.addEventListener('click', toggleOppHands);
            el.addEventListener('keydown', (ev) => {
              if (ev.key === 'Enter' || ev.key === ' ') {
                ev.preventDefault();
                toggleOppHands(ev);
              }
            });
          });
          const splitterEl = document.getElementById('rv-stage-splitter');
          if (splitterEl && stageEl && selfBarEl) {
            splitterEl.addEventListener('click', (ev) => ev.stopPropagation());
            splitterEl.addEventListener('dblclick', (ev) => {
              ev.preventDefault();
              ev.stopPropagation();
              state.desktopSelfBarH = null;
              saveDesktopSelfBarH(null);
              selfBarEl.classList.remove('is-custom-h');
              selfBarEl.style.removeProperty('--self-h');
              requestAnimationFrame(() => updateResponsiveLayout(true));
            });
            splitterEl.addEventListener('pointerdown', (ev) => {
              if (ev.pointerType === 'mouse' && ev.button !== 0) return;
              if (window.innerWidth <= 1080 || isEditingBoard) return;
              ev.preventDefault();
              ev.stopPropagation();
              const startY = ev.clientY;
              const startH = Math.round(selfBarEl.getBoundingClientRect().height);
              const stageH = Math.round(stageEl.clientHeight || 600);
              const maxH = Math.max(120, Math.min(220, stageH - 250));
              const minH = 72;
              splitterEl.classList.add('is-dragging');
              document.body.style.cursor = 'row-resize';

              if (globalSplitMoveHandler) window.removeEventListener('pointermove', globalSplitMoveHandler);
              if (globalSplitUpHandler) {
                window.removeEventListener('pointerup', globalSplitUpHandler);
                window.removeEventListener('pointercancel', globalSplitUpHandler);
              }
              globalSplitMoveHandler = (mvEv) => {
                const dy = mvEv.clientY - startY;
                const nextH = Math.round(Math.min(maxH, Math.max(minH, startH - dy)));
                state.desktopSelfBarH = nextH;
                selfBarEl.classList.add('is-custom-h');
                selfBarEl.style.setProperty('--self-h', `${nextH}px`);
                updateResponsiveLayout(true);
                requestAnimationFrame(() => positionHandLegendClearOfBars());
              };
              globalSplitUpHandler = () => {
                if (globalSplitMoveHandler) {
                  window.removeEventListener('pointermove', globalSplitMoveHandler);
                  globalSplitMoveHandler = null;
                }
                if (globalSplitUpHandler) {
                  window.removeEventListener('pointerup', globalSplitUpHandler);
                  window.removeEventListener('pointercancel', globalSplitUpHandler);
                  globalSplitUpHandler = null;
                }
                splitterEl.classList.remove('is-dragging');
                document.body.style.cursor = '';
                armFabShield(220);
                if (state.desktopSelfBarH != null) {
                  saveDesktopSelfBarH(state.desktopSelfBarH);
                }
              };
              window.addEventListener('pointermove', globalSplitMoveHandler);
              window.addEventListener('pointerup', globalSplitUpHandler);
              window.addEventListener('pointercancel', globalSplitUpHandler);
            });
          }
          const roomElForSplit = document.getElementById('rv-room');
          const roomSplitterEl = document.getElementById('rv-room-splitter');
          const sideColEl = roomElForSplit?.querySelector('.rv-side-col');
          const bindMiaiWingSplitter = (splitterId, panelSel, cssVar, stateKey, storageKey, dirSign) => {
            const spEl = document.getElementById(splitterId);
            const panelEl = roomElForSplit?.querySelector(panelSel);
            if (!spEl || !roomElForSplit || !panelEl) return;
            spEl.addEventListener('click', (ev) => ev.stopPropagation());
            spEl.addEventListener('dblclick', (ev) => {
              ev.preventDefault();
              ev.stopPropagation();
              state[stateKey] = null;
              try { localStorage.removeItem(storageKey); } catch (_) {}
              roomElForSplit.style.removeProperty(cssVar);
              requestAnimationFrame(() => {
                updateResponsiveLayout(true);
                positionHandLegendClearOfBars();
              });
            });
            spEl.addEventListener('pointerdown', (ev) => {
              if (ev.pointerType === 'mouse' && ev.button !== 0) return;
              if (window.innerWidth <= 1080) return;
              ev.preventDefault();
              ev.stopPropagation();
              const startX = ev.clientX;
              const startW = Math.round(panelEl.getBoundingClientRect().width);
              const minW = 130;
              const maxW = 380;
              spEl.classList.add('is-dragging');
              document.body.style.cursor = 'col-resize';
              const onMove = (mvEv) => {
                const dx = (mvEv.clientX - startX) * dirSign;
                const nextW = Math.round(Math.min(maxW, Math.max(minW, startW + dx)));
                state[stateKey] = nextW;
                roomElForSplit.style.setProperty(cssVar, `${nextW}px`);
                updateResponsiveLayout(true);
                requestAnimationFrame(() => positionHandLegendClearOfBars());
              };
              const onUp = () => {
                window.removeEventListener('pointermove', onMove);
                window.removeEventListener('pointerup', onUp);
                window.removeEventListener('pointercancel', onUp);
                spEl.classList.remove('is-dragging');
                document.body.style.cursor = '';
                if (state[stateKey] != null) {
                  try { localStorage.setItem(storageKey, String(state[stateKey])); } catch (_) {}
                }
                requestAnimationFrame(() => {
                  updateResponsiveLayout(true);
                  positionHandLegendClearOfBars();
                });
              };
              window.addEventListener('pointermove', onMove);
              window.addEventListener('pointerup', onUp);
              window.addEventListener('pointercancel', onUp);
            });
          };
          bindMiaiWingSplitter('rv-miai-def-splitter', '.miai-od-panel.is-defence', '--miai-def-w', 'miaiDefW', 'pr_miai_def_w', 1);
          bindMiaiWingSplitter('rv-miai-atk-splitter', '.miai-od-panel.is-attack', '--miai-atk-w', 'miaiAtkW', 'pr_miai_atk_w', -1);
          if (roomSplitterEl && roomElForSplit && sideColEl) {
            roomSplitterEl.addEventListener('click', (ev) => ev.stopPropagation());
            roomSplitterEl.addEventListener('dblclick', (ev) => {
              ev.preventDefault();
              ev.stopPropagation();
              state.desktopSideColW = null;
              saveDesktopSideColW(null);
              roomElForSplit.classList.remove('is-custom-side-w');
              roomElForSplit.style.removeProperty('--side-w');
              requestAnimationFrame(() => {
                updateResponsiveLayout(true);
                positionHandLegendClearOfBars();
              });
            });
            roomSplitterEl.addEventListener('pointerdown', (ev) => {
              if (ev.pointerType === 'mouse' && ev.button !== 0) return;
              if (window.innerWidth <= 1080) return;
              ev.preventDefault();
              ev.stopPropagation();
              const startX = ev.clientX;
              const startW = Math.round(sideColEl.getBoundingClientRect().width);
              const roomW = Math.round(roomElForSplit.clientWidth || window.innerWidth || 1280);
              const defW = showMiaiPanels && window.innerWidth >= 1180 ? Math.round(roomElForSplit.querySelector('.miai-od-panel.is-defence')?.getBoundingClientRect().width || 0) : 0;
              const atkW = showMiaiPanels && window.innerWidth >= 1180 ? Math.round(roomElForSplit.querySelector('.miai-od-panel.is-attack')?.getBoundingClientRect().width || 0) : 0;
              const minW = 300;
              const maxW = Math.max(340, Math.min(680, roomW - defW - atkW - 460));
              roomSplitterEl.classList.add('is-dragging');
              document.body.style.cursor = 'col-resize';

              if (globalRoomSplitMoveHandler) window.removeEventListener('pointermove', globalRoomSplitMoveHandler);
              if (globalRoomSplitUpHandler) {
                window.removeEventListener('pointerup', globalRoomSplitUpHandler);
                window.removeEventListener('pointercancel', globalRoomSplitUpHandler);
              }
              globalRoomSplitMoveHandler = (mvEv) => {
                const dx = mvEv.clientX - startX;
                const nextW = Math.round(Math.min(maxW, Math.max(minW, startW - dx)));
                state.desktopSideColW = nextW;
                roomElForSplit.classList.add('is-custom-side-w');
                roomElForSplit.style.setProperty('--side-w', `${nextW}px`);
                updateResponsiveLayout(true);
                requestAnimationFrame(() => positionHandLegendClearOfBars());
              };
              globalRoomSplitUpHandler = () => {
                if (globalRoomSplitMoveHandler) {
                  window.removeEventListener('pointermove', globalRoomSplitMoveHandler);
                  globalRoomSplitMoveHandler = null;
                }
                if (globalRoomSplitUpHandler) {
                  window.removeEventListener('pointerup', globalRoomSplitUpHandler);
                  window.removeEventListener('pointercancel', globalRoomSplitUpHandler);
                  globalRoomSplitUpHandler = null;
                }
                roomSplitterEl.classList.remove('is-dragging');
                document.body.style.cursor = '';
                armFabShield(220);
                if (state.desktopSideColW != null) {
                  saveDesktopSideColW(state.desktopSideColW);
                }
              };
              window.addEventListener('pointermove', globalRoomSplitMoveHandler);
              window.addEventListener('pointerup', globalRoomSplitUpHandler);
              window.addEventListener('pointercancel', globalRoomSplitUpHandler);
            });
          }
          stageEl?.addEventListener('wheel', (ev) => {
            if (isEditingBoard || isFabShielded() || state.quizMode) return;
            if (isEmbedQuiz) return;
            if (state.wallModalOpen || ev.target.closest('#rv-wall-modal') || ev.target.closest('#rv-overview-modal') || ev.target.closest('#rv-game-end-modal') || ev.target.closest('#rv-mob-fab')) return;
            if (Math.abs(ev.deltaY) < 4) return;
            const inResModal = ev.target.closest('#rv-result-modal');
            if (inResModal) {
              const bodyEl = inResModal.querySelector('.rv-res-body');
              const isOverBody = Boolean(bodyEl && bodyEl.contains(ev.target));
              const canScrollBody = Boolean(isOverBody && bodyEl.scrollHeight > bodyEl.clientHeight + 2);
              if (canScrollBody) {
                const atTop = bodyEl.scrollTop <= 1;
                const atBottom = bodyEl.scrollTop + bodyEl.clientHeight >= bodyEl.scrollHeight - 2;
                if ((ev.deltaY > 0 && !atBottom) || (ev.deltaY < 0 && !atTop)) {
                  return;
                }
              }
              ev.preventDefault();
              if (Date.now() - (state._resultOpenedAt || 0) < 240) return;
              stepEvent(ev.deltaY > 0 ? 1 : -1);
              return;
            }
            ev.preventDefault();
            stepEvent(ev.deltaY > 0 ? 1 : -1);
          }, { passive: false });
          stageEl?.addEventListener('contextmenu', (ev) => ev.preventDefault());
          stageEl?.addEventListener('mousedown', (ev) => {
            if (isFabShielded() || (isEmbedQuiz && hideAnswer) || state.wallModalOpen || ev.target.closest('#rv-wall-modal') || ev.target.closest('#rv-overview-modal') || ev.target.closest('#rv-result-modal') || ev.target.closest('#rv-game-end-modal') || ev.target.closest('#rv-mob-fab')) return;
            if (ev.button === 2 && !state.revealHands) {
              state.tempReveal = true;
              render();
            }
          });
          if (globalMouseUpHandler) window.removeEventListener('mouseup', globalMouseUpHandler);
          globalMouseUpHandler = (ev) => {
            if (ev.button === 2 && state.tempReveal) {
              state.tempReveal = false;
              render();
            }
          };
          window.addEventListener('mouseup', globalMouseUpHandler);

          // River double-click: jump straight to that discard step (Miai pattern)
          root.querySelectorAll('[data-rv-ev]').forEach((tileEl) => {
            tileEl.addEventListener('dblclick', (ev) => {
              if (isEditingBoard || isEmbedQuiz) return;
              ev.stopPropagation();
              const targetEv = Number(tileEl.getAttribute('data-rv-ev') || 0);
              if (targetEv > 0) {
                state.eventIdx = targetEv;
                const decs2 = seatDecisionsForRound(state.roundIdx);
                const exact = decs2.findIndex((d) => Number(d.step_idx) === targetEv);
                if (exact >= 0) state.decIdx = exact;
                syncUrl();
                render();
              }
            });
          });

          // Seat pick from board edge/plate or summary table / header popovers (All Ratings & Kyoku Ledger)
          const ratingsBtn = document.getElementById('rv-ratings-btn');
          const ratingsPop = document.getElementById('rv-ratings-pop');
          const ratingsWrap = document.getElementById('rv-ratings-wrap');
          const ledgerBtn = document.getElementById('rv-ledger-btn');
          const ledgerPop = document.getElementById('rv-ledger-pop');
          const ledgerWrap = document.getElementById('rv-ledger-wrap');
          const overviewModal = document.getElementById('rv-overview-modal');
          const overviewCloseBtn = document.getElementById('rv-overview-close');
          const centerBoxEl = document.getElementById('rv-center-box');
          const closeRatingsPop = () => {
            state.ratingsPopOpen = false;
            if (ratingsPop) ratingsPop.classList.add('hidden');
            if (ratingsBtn) ratingsBtn.setAttribute('aria-expanded', 'false');
          };
          const closeLedgerPop = () => {
            state.ledgerPopOpen = false;
            if (ledgerPop) ledgerPop.classList.add('hidden');
            if (ledgerBtn) ledgerBtn.setAttribute('aria-expanded', 'false');
          };
          const closeOverviewModal = () => {
            state.overviewModalOpen = false;
            if (overviewModal) overviewModal.classList.add('hidden');
          };
          const openOverviewModal = () => {
            if (!overviewModal) return;
            closeRatingsPop();
            closeLedgerPop();
            state.overviewModalOpen = true;
            overviewModal.classList.remove('hidden');
          };
          centerBoxEl?.addEventListener('click', (ev) => {
            if (isEditingBoard) return;
            ev.stopPropagation();
            openOverviewModal();
          });
          overviewCloseBtn?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            closeOverviewModal();
          });
          overviewModal?.addEventListener('click', (ev) => {
            if (ev.target === overviewModal) {
              closeOverviewModal();
            }
          });
          const resModalEl = document.getElementById('rv-result-modal');
          resModalEl?.addEventListener('mousedown', (ev) => {
            if (ev.button === 1) {
              ev.preventDefault();
              ev.stopPropagation();
              continueFromRoundResult();
            }
          });
          resModalEl?.addEventListener('click', (ev) => {
            if (ev.target === resModalEl) {
              ev.stopPropagation();
              closeRoundResultToLastPlay();
            }
          });
          document.getElementById('rv-res-close')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            closeRoundResultToLastPlay();
          });
          document.getElementById('rv-res-prev')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            closeRoundResultToLastPlay();
          });
          document.getElementById('rv-res-next')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            continueFromRoundResult();
          });
          const geModalEl = document.getElementById('rv-game-end-modal');
          geModalEl?.addEventListener('wheel', (ev) => {
            ev.stopPropagation();
          }, { passive: true });
          geModalEl?.addEventListener('click', (ev) => {
            if (ev.target === geModalEl) {
              ev.stopPropagation();
              closeGameSummary();
            }
          });
          document.getElementById('rv-ge-close')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            closeGameSummary();
          });
          document.getElementById('rv-ge-close-btn')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            closeGameSummary();
          });
          document.getElementById('rv-ge-prev')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            backFromGameSummary();
          });
          document.getElementById('rv-ge-common')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.showGameSummary = false;
            state.blunderNavMode = 'common';
            state.blunderTab = 'common';
            const consNow = getConsensusData();
            const cItems = consNow && consNow.bySeat[state.seat] ? consNow.bySeat[state.seat].items : [];
            if (cItems.length) {
              setDecIdx(cItems[0].rIdx, cItems[0].dIdx);
            }
            syncUrl();
            render();
          });
          document.getElementById('rv-ge-restart')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            setDecIdx(0, 0);
            syncUrl();
            render();
          });
          geModalEl?.querySelectorAll('[data-rv-ge-round]').forEach((el) => {
            el.addEventListener('click', (ev) => {
              ev.stopPropagation();
              const rIdx = Number(el.getAttribute('data-rv-ge-round'));
              if (!Number.isNaN(rIdx)) {
                setDecIdx(rIdx, 0);
                syncUrl();
                render();
              }
            });
          });
          geModalEl?.querySelectorAll('[data-rv-ge-seat]').forEach((rowEl) => {
            rowEl.addEventListener('click', (ev) => {
              ev.stopPropagation();
              const s = Number(rowEl.getAttribute('data-rv-ge-seat'));
              if (!Number.isNaN(s) && s !== state.seat) {
                state.seat = s;
                syncUrl();
                render();
              }
            });
          });
          ratingsBtn?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (!ratingsPop) return;
            const willOpen = ratingsPop.classList.contains('hidden');
            closeLedgerPop();
            state.ratingsPopOpen = willOpen;
            ratingsPop.classList.toggle('hidden', !willOpen);
            ratingsBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
          });
          ledgerBtn?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (!ledgerPop) return;
            const willOpen = ledgerPop.classList.contains('hidden');
            closeRatingsPop();
            state.ledgerPopOpen = willOpen;
            ledgerPop.classList.toggle('hidden', !willOpen);
            ledgerBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
          });
          if (globalPopClickHandler) {
            document.removeEventListener('click', globalPopClickHandler);
          }
          if (globalFabOutsideCaptureHandler) {
            document.removeEventListener('click', globalFabOutsideCaptureHandler, true);
          }
          const armFabShield = (ms = 340) => {
            state._fabShieldUntil = Math.max(state._fabShieldUntil || 0, performance.now() + ms);
          };
          globalFabOutsideCaptureHandler = (ev) => {
            if (ev.target && ev.target.closest && ev.target.closest('#pr-clip-banner')) return;
            const fabWrap = document.getElementById('rv-mob-fab');
            const insideFab = Boolean(fabWrap && fabWrap.contains(ev.target));
            if (!insideFab && isFabShielded()) {
              ev.preventDefault();
              ev.stopPropagation();
              return;
            }
            if ((state.mobFabDrawerOpen || state.mobFabModeOpen) && !insideFab) {
              state.mobFabDrawerOpen = false;
              state.mobFabModeOpen = false;
              fabWrap?.classList.remove('is-drawer-open');
              document.getElementById('rv-fab-drawer')?.classList.add('hidden');
              const mb = document.getElementById('rv-fab-more');
              if (mb) {
                mb.classList.remove('is-active');
                mb.setAttribute('aria-expanded', 'false');
              }
              const mBar = document.getElementById('rv-fab-mode-bar');
              if (mBar) {
                mBar.classList.remove('is-open');
                mBar.setAttribute('aria-hidden', 'true');
              }
              const mBtn = document.getElementById('rv-fab-mode-btn');
              if (mBtn) {
                mBtn.classList.remove('is-active');
                mBtn.setAttribute('aria-expanded', 'false');
              }
              armFabShield(260);
              ev.preventDefault();
              ev.stopPropagation();
            }
          };
          document.addEventListener('click', globalFabOutsideCaptureHandler, true);
          globalPopClickHandler = (ev) => {
            if (ratingsWrap && !ratingsWrap.contains(ev.target)) {
              closeRatingsPop();
            }
            if (ledgerWrap && !ledgerWrap.contains(ev.target)) {
              closeLedgerPop();
            }
            if (extraWrap && !extraWrap.contains(ev.target)) {
              closeExtraPop();
            }
            const cmpFilterWrap = document.getElementById('rv-cmp-filter-wrap');
            if (state.compareFilterOpen && (!cmpFilterWrap || !cmpFilterWrap.contains(ev.target))) {
              state.compareFilterOpen = false;
              state._cmpPopAnchor = null;
              document.getElementById('rv-cmp-filter-pop')?.classList.add('hidden');
              const cfb = document.getElementById('rv-cmp-filter-btn');
              if (cfb) {
                cfb.classList.remove('is-open');
                cfb.setAttribute('aria-expanded', 'false');
              }
            }
          };
          document.addEventListener('click', globalPopClickHandler);

          const positionCmpFilterPop = ({ useAnchor = false } = {}) => {
            const btn = document.getElementById('rv-cmp-filter-btn');
            const pop = document.getElementById('rv-cmp-filter-pop');
            if (!btn || !pop || pop.classList.contains('hidden')) return;
            const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
            const vh = window.innerHeight || document.documentElement.clientHeight || 768;
            pop.style.left = '0px';
            pop.style.top = '0px';
            const pw = pop.offsetWidth || 260;
            const ph = pop.offsetHeight || 180;
            const margin = 8;
            let left;
            let top;
            if (useAnchor && state._cmpPopAnchor) {
              left = state._cmpPopAnchor.left;
              top = state._cmpPopAnchor.top;
              if (left < margin) left = margin;
              if (left + pw > vw - margin) left = Math.max(margin, vw - margin - pw);
              if (top < margin) top = margin;
              if (top + ph > vh - margin) top = Math.max(margin, vh - margin - ph);
            } else {
              const br = btn.getBoundingClientRect();
              left = br.right - pw;
              if (left < margin) left = margin;
              if (left + pw > vw - margin) left = Math.max(margin, vw - margin - pw);
              const spaceBelow = vh - br.bottom - margin;
              const spaceAbove = br.top - margin;
              if (spaceBelow >= ph + 6 || spaceBelow >= spaceAbove) {
                top = Math.min(vh - margin - ph, br.bottom + 5);
              } else {
                top = Math.max(margin, br.top - ph - 5);
              }
            }
            const rLeft = Math.round(left);
            const rTop = Math.round(Math.max(margin, top));
            state._cmpPopAnchor = { left: rLeft, top: rTop };
            pop.style.left = `${rLeft}px`;
            pop.style.top = `${rTop}px`;
          };
          if (state.compareFilterOpen) {
            const dcardNow = root.querySelector('.rv-side-col > .rv-dcard, .rv-dcard');
            if (dcardNow && prevDcardScrollTop > 0) {
              dcardNow.scrollTop = prevDcardScrollTop;
            }
            if (Math.abs(window.scrollY - prevWinScrollY) > 1) {
              window.scrollTo(window.scrollX, prevWinScrollY);
            }
            positionCmpFilterPop({ useAnchor: Boolean(state._cmpPopAnchor) });
            dcardNow?.addEventListener('scroll', () => positionCmpFilterPop({ useAnchor: false }), { passive: true });
          }

          document.getElementById('rv-cmp-filter-btn')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.compareFilterOpen = !state.compareFilterOpen;
            state._cmpPopAnchor = null;
            const pop = document.getElementById('rv-cmp-filter-pop');
            const btn = document.getElementById('rv-cmp-filter-btn');
            if (pop) pop.classList.toggle('hidden', !state.compareFilterOpen);
            if (btn) {
              btn.classList.toggle('is-open', state.compareFilterOpen);
              btn.setAttribute('aria-expanded', state.compareFilterOpen ? 'true' : 'false');
            }
            if (state.compareFilterOpen) {
              positionCmpFilterPop({ useAnchor: false });
            }
          });
          root.querySelectorAll('[data-rv-cmp-toggle-primary]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              const nextComp = compareCompanions[0];
              if (!nextComp || !nextComp.mv) return;
              const curMvLow = String(state.modelVersion || (state.review && state.review.model_version) || '').trim().toLowerCase();
              const nextMvLow = String(nextComp.mv || '').trim().toLowerCase();
              if (curMvLow) state.hiddenCompareModels.add(curMvLow);
              if (nextMvLow) state.hiddenCompareModels.delete(nextMvLow);
              saveHiddenCompareModels();
              state.compareFilterOpen = true;
              if (!swapToLoadedModel(nextComp.mv)) {
                render();
              }
            });
          });
          root.querySelectorAll('[data-rv-cmp-toggle]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              const mv = String(btn.getAttribute('data-rv-cmp-toggle') || '').trim().toLowerCase();
              if (!mv) return;
              if (state.hiddenCompareModels.has(mv)) {
                state.hiddenCompareModels.delete(mv);
              } else {
                state.hiddenCompareModels.add(mv);
              }
              saveHiddenCompareModels();
              state.compareFilterOpen = true;
              render();
            });
          });
          root.querySelectorAll('[data-rv-cmp-preset]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              const preset = btn.getAttribute('data-rv-cmp-preset') || '';
              if (preset === 'all') {
                state.hiddenCompareModels.clear();
              } else if (preset === 'core') {
                const coreSet = new Set([
                  'kraken', 'miai-b',
                  'epsilon-prism-v4-balance', 'epsilon-prism-v4-defence', 'epsilon-prism-v4-attack',
                  'epsilon-prism-v760', 'epsilon-prism-3p-u3-v413', 'miai-3p-b',
                ]);
                orderedAvailableCompanions(rev).forEach((m) => {
                  const low = String(m || '').trim().toLowerCase();
                  if (!low) return;
                  if (coreSet.has(low)) state.hiddenCompareModels.delete(low);
                  else state.hiddenCompareModels.add(low);
                });
              }
              saveHiddenCompareModels();
              state.compareFilterOpen = true;
              render();
            });
          });

          root.querySelectorAll('[data-rv-scroll-to]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const targetId = btn.getAttribute('data-rv-scroll-to') || '';
              const el = targetId ? document.getElementById(targetId) : null;
              if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
            });
          });

          root.querySelectorAll('[data-rv-seat-pick], [data-rv-seat-row]').forEach((el) => {
            el.addEventListener('click', (ev) => {
              if (isEmbedQuiz) return;
              if (ev.target && ev.target.closest('a')) return;
              ev.stopPropagation();
              closeRatingsPop();
              closeOverviewModal();
              const s = Number(el.getAttribute('data-rv-seat-pick') ?? el.getAttribute('data-rv-seat-row'));
              if (!Number.isNaN(s) && s !== state.seat) {
                switchSeatKeepingStep(s);
                syncUrl();
                render();
              }
            });
          });

          const scrollBoardIntoViewIfNeeded = () => {
            const roomEl = root.querySelector('.rv-room');
            if (roomEl && roomEl.getBoundingClientRect().top < -40) {
              roomEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
          };

          // Round buttons, timeline bars, blunder jump list
          root.querySelectorAll('[data-rv-round]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              if (isEmbedQuiz) return;
              if (ev.target && ev.target.closest('[data-rv-jump-r]')) return;
              closeLedgerPop();
              closeOverviewModal();
              setDecIdx(Number(btn.getAttribute('data-rv-round')), 0);
              syncUrl();
              render();
              scrollBoardIntoViewIfNeeded();
            });
          });
          root.querySelectorAll('[data-rv-open-game-end]').forEach((el) => {
            const triggerOpenGameEnd = (ev) => {
              if (isEmbedQuiz) return;
              ev.stopPropagation();
              closeLedgerPop();
              closeOverviewModal();
              state.showRoundResult = false;
              state.miaiReportOpen = false;
              state.showGameSummary = true;
              syncUrl();
              render();
              scrollBoardIntoViewIfNeeded();
            };
            el.addEventListener('click', triggerOpenGameEnd);
            el.addEventListener('keydown', (ev) => {
              if (ev.key === 'Enter' || ev.key === ' ') {
                ev.preventDefault();
                triggerOpenGameEnd(ev);
              }
            });
          });
          const tlEls = Array.from(root.querySelectorAll('.rv-timeline'));
          if (state.quizMode) {
            tlEls.forEach((tlEl) => {
              tlEl.addEventListener('click', (ev) => ev.stopPropagation());
            });
          } else if (tlEls.length > 0 && decs.length > 0) {
            const pickNearestSlot = (slots, clientX) => {
              let bestIdx = slots[0].idx;
              let bestDist = Infinity;
              for (let i = 0; i < slots.length; i += 1) {
                const dist = Math.abs(clientX - slots[i].cx);
                if (dist < bestDist) {
                  bestDist = dist;
                  bestIdx = slots[i].idx;
                }
              }
              return bestIdx;
            };
            const applyScrubAt = (clientX, slots) => {
              if (!slots || !slots.length) return;
              const targetIdx = pickNearestSlot(slots, clientX);
              if (targetIdx !== state.decIdx) {
                setDecIdx(state.roundIdx, targetIdx);
                render();
              }
            };
            tlEls.forEach((tlEl) => {
              if (state._tlScrubbing) {
                tlEl.classList.add('is-scrubbing');
                if (state._tlScrollLeft) tlEl.scrollLeft = state._tlScrollLeft;
              }
              tlEl.addEventListener('click', (ev) => ev.stopPropagation());
              tlEl.addEventListener('pointerdown', (ev) => {
                if (ev.pointerType === 'mouse' && ev.button !== 0) return;
                const cols = Array.from(tlEl.querySelectorAll('[data-rv-dec]'));
                if (!cols.length) return;
                ev.preventDefault();
                ev.stopPropagation();
                const slots = cols.map((el) => {
                  const r = el.getBoundingClientRect();
                  return { idx: Number(el.getAttribute('data-rv-dec')), cx: (r.left + r.right) * 0.5 };
                });
                state._tlScrubbing = true;
                state._tlScrollLeft = tlEl.scrollLeft;
                state._tlScrubSlots = slots;
                tlEl.classList.add('is-scrubbing');
                applyScrubAt(ev.clientX, slots);

                if (globalTlMoveHandler) window.removeEventListener('pointermove', globalTlMoveHandler);
                if (globalTlUpHandler) {
                  window.removeEventListener('pointerup', globalTlUpHandler);
                  window.removeEventListener('pointercancel', globalTlUpHandler);
                }
                globalTlMoveHandler = (mvEv) => {
                  if (!state._tlScrubbing || !state._tlScrubSlots) return;
                  applyScrubAt(mvEv.clientX, state._tlScrubSlots);
                };
                globalTlUpHandler = () => {
                  if (!state._tlScrubbing) return;
                  state._tlScrubbing = false;
                  state._tlScrubSlots = null;
                  root.querySelectorAll('.rv-timeline').forEach((el) => el.classList.remove('is-scrubbing'));
                  if (globalTlMoveHandler) {
                    window.removeEventListener('pointermove', globalTlMoveHandler);
                    globalTlMoveHandler = null;
                  }
                  if (globalTlUpHandler) {
                    window.removeEventListener('pointerup', globalTlUpHandler);
                    window.removeEventListener('pointercancel', globalTlUpHandler);
                    globalTlUpHandler = null;
                  }
                  armFabShield(260);
                  syncUrl();
                };
                window.addEventListener('pointermove', globalTlMoveHandler);
                window.addEventListener('pointerup', globalTlUpHandler);
                window.addEventListener('pointercancel', globalTlUpHandler);
              });
            });
          }
          root.querySelectorAll('[data-rv-jump-r]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              if (isEmbedQuiz) return;
              ev.stopPropagation();
              closeLedgerPop();
              closeOverviewModal();
              setDecIdx(Number(btn.getAttribute('data-rv-jump-r')), Number(btn.getAttribute('data-rv-jump-d')));
              syncUrl();
              render();
              scrollBoardIntoViewIfNeeded();
            });
          });

          // Navigation dock buttons
          root.querySelectorAll('[data-rv-jump-sev]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const sev = btn.getAttribute('data-rv-jump-sev') || 'all';
              if (sev === 'all' || sev === 'major' || sev === 'minor' || sev === 'mismatch' || sev === 'common') {
                state.blunderNavMode = sev;
                state.blunderTab = sev;
                jumpBlunder(1, { forceMode: sev });
              } else {
                jumpBySeverity(sev);
              }
            });
          });
          const setNavMode = (modeName, { toggleOff = true, autoJump = true } = {}) => {
            const nextMode = (toggleOff && state.blunderNavMode === modeName && modeName !== 'all') ? 'all' : modeName;
            state.blunderNavMode = nextMode;
            if (nextMode === 'common' || nextMode === 'unique' || nextMode === 'major' || nextMode === 'minor' || nextMode === 'mismatch') {
              state.blunderTab = nextMode;
            } else if (nextMode === 'all' && (state.blunderTab === 'common' || state.blunderTab === 'unique' || state.blunderTab === 'minor' || state.blunderTab === 'mismatch')) {
              state.blunderTab = 'all';
            }
            if (autoJump && nextMode !== 'all') {
              const curKey = `${state.seat}:${state.roundIdx}:${state.decIdx}`;
              const consNow = getConsensusData();
              const curSev = curDec ? (curDec.severity || 'match') : 'match';
              let alreadyOn = false;
              let hasAny = false;
              if (nextMode === 'common') {
                const list = consNow && consNow.bySeat[state.seat] ? consNow.bySeat[state.seat].items : [];
                hasAny = list.length > 0;
                alreadyOn = Boolean(consNow && consNow.commonSet.has(curKey));
              } else if (nextMode === 'unique') {
                const list = consNow && consNow.bySeat[state.seat] ? consNow.bySeat[state.seat].uniqueBestItems : [];
                hasAny = list.length > 0;
                alreadyOn = Boolean(consNow && consNow.uniqueBestMap && consNow.uniqueBestMap.has(curKey));
              } else if (nextMode === 'major') {
                hasAny = seatMajorCnt > 0;
                alreadyOn = curSev === 'major' || curSev === 'critical';
              } else if (nextMode === 'minor') {
                hasAny = seatInaccPlusCnt > 0;
                alreadyOn = curSev === 'minor' || curSev === 'bad' || curSev === 'major' || curSev === 'critical';
              } else if (nextMode === 'mismatch') {
                hasAny = seatMismatchCnt > 0;
                alreadyOn = Boolean(curDec && isDecisionMismatch(curDec));
              }
              if (hasAny && !alreadyOn) {
                jumpBlunder(1, { forceMode: nextMode });
                return;
              }
            }
            render();
          };
          document.getElementById('rv-toggle-common-only')?.addEventListener('click', () => setNavMode('common'));
          document.getElementById('rv-toggle-unique-only')?.addEventListener('click', () => setNavMode('unique'));
          document.getElementById('rv-prev-round')?.addEventListener('click', () => stepRound(-1));
          document.getElementById('rv-next-round')?.addEventListener('click', () => stepRound(1));
          document.getElementById('rv-prev-turn')?.addEventListener('click', () => stepTurn(-1));
          document.getElementById('rv-next-turn')?.addEventListener('click', () => stepTurn(1));
          document.getElementById('rv-prev-blunder')?.addEventListener('click', () => jumpBlunder(-1));
          document.getElementById('rv-next-blunder')?.addEventListener('click', () => jumpBlunder(1));
          document.getElementById('rv-prev-step')?.addEventListener('click', () => stepEvent(-1));
          document.getElementById('rv-next-step')?.addEventListener('click', () => stepEvent(1));

          // Mobile translucent floating quick-nav bar (draggable, resizable, opacity-adjustable, expandable drawer)
          const fabEl = document.getElementById('rv-mob-fab');
          const fabShellEl = document.getElementById('rv-fab-shell');
          const fabModeBarEl = document.getElementById('rv-fab-mode-bar');
          const fabModeBtnEl = document.getElementById('rv-fab-mode-btn');
          const fabDrawerEl = document.getElementById('rv-fab-drawer');
          const fabMoreBtn = document.getElementById('rv-fab-more');

          const positionFabModeBar = () => {
            if (!fabModeBarEl || !fabShellEl) return;
            const vw = window.innerWidth || 360;
            const sr = fabShellEl.getBoundingClientRect();
            const mw = Math.min(fabModeBarEl.scrollWidth + 2, vw - 16);
            const rawLeft = sr.left + (sr.width - mw) * 0.5;
            const clampedLeft = Math.round(Math.min(Math.max(8, rawLeft), Math.max(8, vw - mw - 8)));
            const top = Math.max(8, Math.round(sr.top - (fabModeBarEl.offsetHeight || 30) - 6));
            fabModeBarEl.style.left = `${clampedLeft}px`;
            fabModeBarEl.style.top = `${top}px`;
          };
          const closeFabModeBar = () => {
            state.mobFabModeOpen = false;
            if (fabModeBarEl) {
              fabModeBarEl.classList.remove('is-open');
              fabModeBarEl.setAttribute('aria-hidden', 'true');
            }
            if (fabModeBtnEl) {
              fabModeBtnEl.classList.remove('is-active');
              fabModeBtnEl.setAttribute('aria-expanded', 'false');
            }
          };

          // Prevent any tap, disabled-button touch, drag-release, or scroll on the floating bar/drawer from leaking to elements behind it
          [fabShellEl, fabModeBarEl, fabDrawerEl].forEach((panel) => {
            if (!panel) return;
            ['pointerdown', 'touchstart', 'mousedown', 'click', 'dblclick', 'wheel'].forEach((evtName) => {
              panel.addEventListener(evtName, (ev) => {
                ev.stopPropagation();
                if (evtName === 'pointerdown' || evtName === 'touchstart' || evtName === 'click') {
                  armFabShield(320);
                }
              });
            });
          });

          const positionFabDrawer = () => {
            if (!fabDrawerEl || !fabShellEl || fabDrawerEl.classList.contains('hidden')) return;
            const vw = window.innerWidth || 360;
            const vh = window.innerHeight || 640;
            const sr = fabShellEl.getBoundingClientRect();
            const dw = Math.min(324, vw - 16);
            fabDrawerEl.style.width = `${dw}px`;
            const dh = fabDrawerEl.offsetHeight || 260;
            const rawLeft = sr.left + (sr.width - dw) * 0.5;
            const clampedLeft = Math.round(Math.min(Math.max(8, rawLeft), Math.max(8, vw - dw - 8)));
            const spaceAbove = sr.top - 10;
            const spaceBelow = vh - sr.bottom - 10;
            let top;
            let maxH;
            if (spaceAbove >= dh + 6 || spaceAbove >= spaceBelow) {
              maxH = Math.max(150, Math.round(spaceAbove - 6));
              top = Math.max(8, Math.round(sr.top - Math.min(dh, maxH) - 8));
            } else {
              maxH = Math.max(150, Math.round(spaceBelow - 6));
              top = Math.min(vh - 80, Math.round(sr.bottom + 8));
            }
            fabDrawerEl.style.left = `${clampedLeft}px`;
            fabDrawerEl.style.top = `${top}px`;
            fabDrawerEl.style.maxHeight = `${maxH}px`;
          };

          const applyClampedFabPos = (rawX, rawY) => {
            if (!fabEl || !fabShellEl) return null;
            const vw = window.innerWidth || 360;
            const vh = window.innerHeight || 640;
            const sr = fabShellEl.getBoundingClientRect();
            const maxX = Math.max(8, vw - sr.width - 8);
            const maxY = Math.max(8, vh - sr.height - 8);
            const x = Math.round(Math.min(Math.max(8, rawX), maxX));
            const y = Math.round(Math.min(Math.max(8, rawY), maxY));
            fabEl.classList.add('is-custom-pos');
            fabEl.style.left = `${x}px`;
            fabEl.style.top = `${y}px`;
            state.mobFab.x = x;
            state.mobFab.y = y;
            positionFabDrawer();
            if (state.mobFabModeOpen) positionFabModeBar();
            return { x, y };
          };

          if (fabEl && fabShellEl) {
            if (state.mobFab.x != null && state.mobFab.y != null) {
              requestAnimationFrame(() => {
                if (document.getElementById('rv-mob-fab') === fabEl && state.mobFab.x != null && state.mobFab.y != null) {
                  applyClampedFabPos(state.mobFab.x, state.mobFab.y);
                }
              });
            } else if (state.mobFabDrawerOpen) {
              requestAnimationFrame(() => positionFabDrawer());
            } else if (state.mobFabModeOpen) {
              requestAnimationFrame(() => positionFabModeBar());
            }

            if (globalFabResizeHandler) window.removeEventListener('resize', globalFabResizeHandler);
            globalFabResizeHandler = () => {
              if (!document.getElementById('rv-mob-fab')) return;
              if (state.mobFab.x != null && state.mobFab.y != null) {
                applyClampedFabPos(state.mobFab.x, state.mobFab.y);
              } else {
                positionFabDrawer();
              }
            };
            window.addEventListener('resize', globalFabResizeHandler);
          }

          const bindFabDrag = (handleEl, { expandOnTap = false, passThroughClicks = false } = {}) => {
            if (!handleEl || !fabEl || !fabShellEl) return;
            let suppressClickUntil = 0;
            if (passThroughClicks) {
              handleEl.addEventListener('click', (ev) => {
                if (Date.now() < suppressClickUntil) {
                  ev.preventDefault();
                  ev.stopPropagation();
                }
              }, true);
            }
            handleEl.addEventListener('pointerdown', (ev) => {
              if (ev.pointerType === 'mouse' && ev.button !== 0) return;
              if (!passThroughClicks) ev.preventDefault();
              ev.stopPropagation();
              const startX = ev.clientX;
              const startY = ev.clientY;
              const sr = fabShellEl.getBoundingClientRect();
              const baseLeft = sr.left;
              const baseTop = sr.top;
              const moveThresh = passThroughClicks ? 8 : 6;
              let moved = false;

              if (globalFabMoveHandler) window.removeEventListener('pointermove', globalFabMoveHandler);
              if (globalFabUpHandler) {
                window.removeEventListener('pointerup', globalFabUpHandler);
                window.removeEventListener('pointercancel', globalFabUpHandler);
              }
              globalFabMoveHandler = (mvEv) => {
                const dx = mvEv.clientX - startX;
                const dy = mvEv.clientY - startY;
                if (!moved && Math.hypot(dx, dy) < moveThresh) return;
                if (!moved) {
                  moved = true;
                  fabEl.classList.add('is-dragging');
                }
                applyClampedFabPos(baseLeft + dx, baseTop + dy);
              };
              globalFabUpHandler = () => {
                if (globalFabMoveHandler) {
                  window.removeEventListener('pointermove', globalFabMoveHandler);
                  globalFabMoveHandler = null;
                }
                if (globalFabUpHandler) {
                  window.removeEventListener('pointerup', globalFabUpHandler);
                  window.removeEventListener('pointercancel', globalFabUpHandler);
                  globalFabUpHandler = null;
                }
                fabEl.classList.remove('is-dragging');
                if (moved) {
                  suppressClickUntil = Date.now() + 450;
                  armFabShield(400);
                  saveMobFabPrefs(state.mobFab);
                } else if (expandOnTap) {
                  armFabShield(400);
                  state.mobFab.collapsed = false;
                  saveMobFabPrefs(state.mobFab);
                  render();
                }
              };
              window.addEventListener('pointermove', globalFabMoveHandler);
              window.addEventListener('pointerup', globalFabUpHandler);
              window.addEventListener('pointercancel', globalFabUpHandler);
            });
          };

          if (fabShellEl && fabShellEl.classList.contains('is-bar')) {
            bindFabDrag(fabShellEl, { expandOnTap: false, passThroughClicks: true });
          }
          bindFabDrag(document.getElementById('rv-fab-pill'), { expandOnTap: true });

          document.getElementById('rv-fab-prev-bad')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            jumpBlunder(-1);
          });
          document.getElementById('rv-fab-next-bad')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            jumpBlunder(1);
          });
          document.getElementById('rv-fab-prev-step')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            stepEvent(-1);
          });
          document.getElementById('rv-fab-next-step')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            stepEvent(1);
          });
          document.getElementById('rv-fab-center')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (!overviewModal) return;
            state.mobFabDrawerOpen = false;
            fabEl?.classList.remove('is-drawer-open');
            fabDrawerEl?.classList.add('hidden');
            fabMoreBtn?.classList.remove('is-active');
            fabMoreBtn?.setAttribute('aria-expanded', 'false');
            openOverviewModal();
            scrollBoardIntoViewIfNeeded();
          });
          fabModeBtnEl?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const nextOpen = !state.mobFabModeOpen;
            if (nextOpen && state.mobFabDrawerOpen) {
              state.mobFabDrawerOpen = false;
              fabEl?.classList.remove('is-drawer-open');
              fabDrawerEl?.classList.add('hidden');
              fabMoreBtn?.classList.remove('is-active');
              fabMoreBtn?.setAttribute('aria-expanded', 'false');
            }
            state.mobFabModeOpen = nextOpen;
            if (fabModeBarEl) {
              if (nextOpen) positionFabModeBar();
              fabModeBarEl.classList.toggle('is-open', nextOpen);
              fabModeBarEl.setAttribute('aria-hidden', nextOpen ? 'false' : 'true');
            }
            fabModeBtnEl.classList.toggle('is-active', nextOpen);
            fabModeBtnEl.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
          });
          fabMoreBtn?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            closeFabModeBar();
            state.mobFabDrawerOpen = !state.mobFabDrawerOpen;
            fabEl?.classList.toggle('is-drawer-open', state.mobFabDrawerOpen);
            fabDrawerEl?.classList.toggle('hidden', !state.mobFabDrawerOpen);
            fabMoreBtn.classList.toggle('is-active', state.mobFabDrawerOpen);
            fabMoreBtn.setAttribute('aria-expanded', state.mobFabDrawerOpen ? 'true' : 'false');
            if (state.mobFabDrawerOpen) {
              requestAnimationFrame(() => positionFabDrawer());
            }
          });
          document.getElementById('rv-fab-toggle')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.mobFab.collapsed = true;
            state.mobFabDrawerOpen = false;
            closeFabModeBar();
            saveMobFabPrefs(state.mobFab);
            render();
          });

          // Drawer quick-jump & view-toggle actions
          document.getElementById('rv-fab-prev-round')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            stepRound(-1);
          });
          document.getElementById('rv-fab-next-round')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            stepRound(1);
          });
          document.getElementById('rv-fab-s-prev-round')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            stepRound(-1);
          });
          document.getElementById('rv-fab-s-next-round')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            stepRound(1);
          });
          document.getElementById('rv-fab-prev-turn')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            stepTurn(-1);
          });
          document.getElementById('rv-fab-next-turn')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            stepTurn(1);
          });
          fabModeBarEl?.querySelectorAll('[data-rv-fab-mode]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              const m = btn.getAttribute('data-rv-fab-mode') || 'all';
              closeFabModeBar();
              setTimeout(() => {
                setNavMode(m, { toggleOff: false, autoJump: m !== 'all' });
              }, 140);
            });
          });
          document.getElementById('rv-fab-opt-reveal')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.revealHands = !state.revealHands;
            render();
          });
          document.getElementById('rv-fab-opt-marks')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.showMarks = !state.showMarks;
            render();
          });
          document.getElementById('rv-fab-opt-quiz')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            toggleReviewQuizMode(!state.quizMode);
          });
          document.getElementById('rv-fab-opt-compare')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.compareModels = !state.compareModels;
            try {
              localStorage.setItem('holo_rv_compare', state.compareModels ? '1' : '0');
            } catch (_) {}
            render();
          });
          document.getElementById('rv-fab-opt-overview')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (!overviewModal) return;
            state.mobFabDrawerOpen = false;
            fabEl?.classList.remove('is-drawer-open');
            fabDrawerEl?.classList.add('hidden');
            fabMoreBtn?.classList.remove('is-active');
            fabMoreBtn?.setAttribute('aria-expanded', 'false');
            openOverviewModal();
            scrollBoardIntoViewIfNeeded();
          });
          document.getElementById('rv-fab-opt-seat')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (pnum <= 1) return;
            switchSeatKeepingStep((state.seat + 1) % pnum);
            syncUrl();
            render();
          });

          // Live size & opacity sliders + reset
          const fabScaleInput = document.getElementById('rv-fab-scale');
          const fabScaleVal = document.getElementById('rv-fab-scale-val');
          fabScaleInput?.addEventListener('input', (ev) => {
            ev.stopPropagation();
            const pct = Math.min(125, Math.max(75, Number(fabScaleInput.value) || 100));
            const sc = Number((pct / 100).toFixed(2));
            state.mobFab.scale = sc;
            if (fabEl) fabEl.style.setProperty('--fab-scale', String(sc));
            if (fabScaleVal) fabScaleVal.textContent = `${pct}%`;
            if (state.mobFab.x != null && state.mobFab.y != null) {
              applyClampedFabPos(state.mobFab.x, state.mobFab.y);
            } else {
              positionFabDrawer();
            }
            saveMobFabPrefs(state.mobFab);
          });
          const fabOpacityInput = document.getElementById('rv-fab-opacity');
          const fabOpacityVal = document.getElementById('rv-fab-opacity-val');
          fabOpacityInput?.addEventListener('input', (ev) => {
            ev.stopPropagation();
            const pct = Math.min(100, Math.max(30, Number(fabOpacityInput.value) || 92));
            const op = Number((pct / 100).toFixed(2));
            state.mobFab.opacity = op;
            if (fabEl) fabEl.style.setProperty('--fab-opacity', String(op));
            if (fabOpacityVal) fabOpacityVal.textContent = `${pct}%`;
            saveMobFabPrefs(state.mobFab);
          });
          document.getElementById('rv-fab-mode4')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (!state.mobFab.simple) return;
            state.mobFab.simple = false;
            saveMobFabPrefs(state.mobFab);
            render();
          });
          document.getElementById('rv-fab-mode6')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (state.mobFab.simple) return;
            state.mobFab.simple = true;
            saveMobFabPrefs(state.mobFab);
            render();
          });
          document.getElementById('rv-fab-slim')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.mobFab.slim = !state.mobFab.slim;
            saveMobFabPrefs(state.mobFab);
            fabEl?.classList.toggle('is-slim', state.mobFab.slim);
            ev.currentTarget.classList.toggle('is-on', state.mobFab.slim);
            requestAnimationFrame(() => {
              if (state.mobFab.x != null && state.mobFab.y != null) {
                applyClampedFabPos(state.mobFab.x, state.mobFab.y);
              } else {
                positionFabDrawer();
              }
            });
          });
          document.getElementById('rv-fab-reset')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.mobFab = { collapsed: false, slim: false, simple: false, x: null, y: null, scale: 1, opacity: 0.92 };
            saveMobFabPrefs(state.mobFab);
            render();
          });

          // Quiz tile clicks, Board Editor ('국면 편집') controls & blunder severity tabs
          root.querySelectorAll('[data-rv-bl-tab]').forEach((btn) => {
            btn.addEventListener('click', () => {
              state.blunderTab = btn.getAttribute('data-rv-bl-tab') || 'all';
              render();
            });
          });
          root.querySelectorAll('[data-rv-bl-sort]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const nextSort = btn.getAttribute('data-rv-bl-sort') === 'loss' ? 'loss' : 'order';
              if (state.blunderSort === nextSort) return;
              state.blunderSort = nextSort;
              try {
                localStorage.setItem('holo_rv_blunder_sort', nextSort);
              } catch (_) {}
              render();
            });
          });
          const toggleBoardEditMode = (ev) => {
            ev.stopPropagation();
            if (state.editMode) {
              resetBoardEdit({ keepMode: false });
            } else if (canBoardEdit) {
              state.editMode = true;
              state.editTarget = null;
              state.editError = '';
            }
            render();
          };
          document.getElementById('rv-edit-toggle')?.addEventListener('click', toggleBoardEditMode);
          document.getElementById('rv-edit-toggle-head')?.addEventListener('click', toggleBoardEditMode);
          root.querySelectorAll('[data-rv-edit-trigger]').forEach((btn) => btn.addEventListener('click', toggleBoardEditMode));
          {
            const prevFloatTip = document.getElementById('rv-loss-float-tip');
            if (prevFloatTip) prevFloatTip.classList.remove('is-open');
            const qBtn = document.getElementById('rv-metric-q-btn');
            const qTpl = document.getElementById('rv-metric-tip-tpl');
            if (qBtn && qTpl) {
              let pinnedOpen = false;
              const getTipEl = () => {
                let el = document.getElementById('rv-loss-float-tip');
                if (!el) {
                  el = document.createElement('div');
                  el.id = 'rv-loss-float-tip';
                  el.className = 'rv-loss-tip';
                  el.setAttribute('role', 'tooltip');
                  document.body.appendChild(el);
                }
                return el;
              };
              const showLossTip = () => {
                const el = getTipEl();
                el.replaceChildren(qTpl.content.cloneNode(true));
                el.classList.add('is-open');
                const rect = qBtn.getBoundingClientRect();
                const tipW = el.offsetWidth || 280;
                const tipH = el.offsetHeight || 160;
                // Open toward bottom-left (좌하단) of the ? button, clamped inside viewport
                const left = Math.max(8, Math.min(window.innerWidth - tipW - 8, rect.right - tipW));
                let top = rect.bottom + 6;
                if (top + tipH > window.innerHeight - 8 && rect.top - tipH - 6 >= 8) {
                  top = rect.top - tipH - 6;
                }
                el.style.left = `${Math.round(left)}px`;
                el.style.top = `${Math.round(top)}px`;
              };
              const hideLossTip = () => {
                pinnedOpen = false;
                const el = document.getElementById('rv-loss-float-tip');
                if (el) el.classList.remove('is-open');
              };
              qBtn.addEventListener('mouseenter', showLossTip);
              qBtn.addEventListener('focus', showLossTip);
              qBtn.addEventListener('mouseleave', () => { if (!pinnedOpen) hideLossTip(); });
              qBtn.addEventListener('blur', hideLossTip);
              qBtn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                if (pinnedOpen) {
                  hideLossTip();
                } else {
                  pinnedOpen = true;
                  showLossTip();
                }
              });
            }
          }
          document.getElementById('rv-edit-exit')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            resetBoardEdit({ keepMode: false });
            render();
          });
          document.getElementById('rv-open-scenario-editor')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (typeof window.__paipuOpenInEditor !== 'function') return;
            const curRnd = (state.review?.rounds || [])[state.roundIdx];
            if (!curRnd || !Array.isArray(curRnd.events) || !curRnd.events.length) return;
            const seatNames = (state.review?.seats || []).map((s, i) => String(s?.display_name || s?.nickname || `Player ${i + 1}`));
            window.__paipuOpenInEditor({
              mode: state.review?.mode === '3p' ? '3p' : '4p',
              roundType: Number(state.review?.round_type || 3),
              events: curRnd.events,
              roundIdx: state.roundIdx,
              stepIdx: state.eventIdx,
              heroSeat: state.seat,
              seatNames,
              edits: countActiveEdits(state.edits) > 0 ? cloneBoardEdits(state.edits) : undefined,
              sourceLabel: `${state.review?.source_name || state.review?.title_disp || t4('복기', '検討', 'Review', '檢討')} · ${fmtRoundTitle(curRnd.round_no, curRnd.honba, lang)}`,
            });
          });
          const handleResetAllEdits = (ev) => {
            ev.stopPropagation();
            resetBoardEdit({ keepMode: true });
            render();
          };
          document.getElementById('rv-edit-reset-all')?.addEventListener('click', handleResetAllEdits);
          document.getElementById('rv-edit-reset-bar')?.addEventListener('click', handleResetAllEdits);
          document.getElementById('rv-whatif-dismiss')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.editError = '';
            render();
          });
          document.getElementById('rv-whatif-close-picker')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.editTarget = null;
            render();
          });
          document.getElementById('rv-edit-scores-toggle')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.editScoresOpen = !state.editScoresOpen;
            render();
          });
          root.querySelectorAll('[data-edit-open-scores]').forEach((el) => {
            el.addEventListener('click', (ev) => {
              ev.stopPropagation();
              if (!isEditingBoard) return;
              state.editScoresOpen = true;
              state.editTarget = null;
              render();
            });
          });
          document.getElementById('rv-edit-show-all')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.editShowAllCands = !state.editShowAllCands;
            render();
          });

          // Live score sum updater & empty-field auto-fill inside the scores form
          const seatIndices = Array.from({ length: pnum }, (_, i) => i);
          const defaultBoardTotal = pnum === 3 ? 105000 : 100000;
          const origBoardSum = board && Array.isArray(board.scores)
            ? board.scores.reduce((acc, v) => acc + Number(v || 0), 0) + Number(board.kyotaku || 0) * 1000
            : defaultBoardTotal;
          const scoreTargetTotal = (origBoardSum >= 40000 && origBoardSum % 1000 === 0) ? origBoardSum : defaultBoardTotal;
          const clampScore100 = (v) => Math.max(-50000, Math.min(150000, Math.round(Number(v || 0) / 100) * 100));
          const isScoreInputBlank = (inp) => Boolean(inp && inp.value.trim() === '' && !(inp.validity && inp.validity.badInput));
          const splitRemainder100 = (rem, count) => {
            if (count <= 0) return [];
            const units = Math.round(rem / 100);
            const base = Math.trunc(units / count);
            let extra = units - base * count;
            const step = extra >= 0 ? 1 : -1;
            return Array.from({ length: count }, () => {
              let u = base;
              if (extra !== 0) {
                u += step;
                extra -= step;
              }
              return Math.max(-50000, Math.min(150000, u * 100));
            });
          };
          const editedScoreSeats = new Set();
          let lastEditedScoreSeat = -1;

          const computeAutoScorePlan = () => {
            const inputs = seatIndices.map((sIdx) => root.querySelector(`[data-edit-score-seat="${sIdx}"]`));
            const kyotakuVal = Math.max(0, Math.min(20, Math.round(Number(document.getElementById('rv-edit-kyotaku')?.value || 0))));
            const emptyIndices = [];
            let filledSum = 0;
            inputs.forEach((inp, idx) => {
              if (isScoreInputBlank(inp)) {
                emptyIndices.push(idx);
              } else if (inp) {
                filledSum += Number(inp.value || 0);
              }
            });
            const remForEmpty = scoreTargetTotal - filledSum - kyotakuVal * 1000;
            const autoVals = new Map();
            if (emptyIndices.length > 0) {
              const shares = splitRemainder100(remForEmpty, emptyIndices.length);
              emptyIndices.forEach((seatIdx, i) => autoVals.set(seatIdx, shares[i]));
            }
            const effectiveScores = inputs.map((inp, idx) => {
              if (autoVals.has(idx)) return autoVals.get(idx);
              return clampScore100(inp ? inp.value : effScores[idx]);
            });
            const effectiveGrand = effectiveScores.reduce((acc, v) => acc + v, 0) + kyotakuVal * 1000;
            return { inputs, kyotakuVal, emptyIndices, autoVals, effectiveScores, effectiveGrand };
          };

          const updateLiveScoreSum = () => {
            const sumEl = document.getElementById('rv-edit-score-sum');
            const autoBtn = document.getElementById('rv-edit-autofill-scores');
            const plan = computeAutoScorePlan();
            plan.inputs.forEach((inp, idx) => {
              if (!inp) return;
              if (plan.autoVals.has(idx)) {
                inp.placeholder = String(plan.autoVals.get(idx));
                inp.classList.add('is-autofill');
              } else {
                inp.placeholder = '';
                inp.classList.remove('is-autofill');
              }
            });
            if (sumEl) {
              const grand = plan.effectiveGrand;
              const diff = grand - scoreTargetTotal;
              if (plan.emptyIndices.length > 0) {
                const autoTag = lang === 'ja' ? '自動' : (lang === 'en' ? 'auto' : (lang === 'zh-tw' ? '自動' : '자동'));
                sumEl.textContent = `${grand.toLocaleString()} (${autoTag})`;
              } else if (diff !== 0) {
                const sign = diff > 0 ? '+' : '';
                sumEl.textContent = `${grand.toLocaleString()} (${sign}${diff.toLocaleString()})`;
              } else {
                sumEl.textContent = grand.toLocaleString();
              }
              sumEl.classList.toggle('pos', grand === scoreTargetTotal);
              sumEl.classList.toggle('warn', grand !== scoreTargetTotal);
            }
            if (autoBtn) {
              const needsFill = plan.emptyIndices.length > 0 || plan.effectiveGrand !== scoreTargetTotal;
              autoBtn.classList.toggle('is-active', needsFill);
            }
          };

          const fillEmptyOrBalanceScores = () => {
            const plan = computeAutoScorePlan();
            if (plan.emptyIndices.length > 0) {
              plan.autoVals.forEach((val, seatIdx) => {
                const inp = plan.inputs[seatIdx];
                if (inp) inp.value = String(val);
              });
              updateLiveScoreSum();
              return;
            }
            const diff = scoreTargetTotal - plan.effectiveGrand;
            if (diff === 0) return;
            let targetSeats = seatIndices.filter((s) => !editedScoreSeats.has(s));
            if (targetSeats.length === 0) {
              targetSeats = seatIndices.filter((s) => s !== lastEditedScoreSeat);
            }
            const deltas = splitRemainder100(diff, targetSeats.length);
            targetSeats.forEach((seatIdx, i) => {
              const inp = plan.inputs[seatIdx];
              if (!inp) return;
              const cur = Number(inp.value || 0);
              inp.value = String(clampScore100(cur + deltas[i]));
            });
            updateLiveScoreSum();
          };

          root.querySelectorAll('[data-edit-score-seat]').forEach((inp) => {
            inp.addEventListener('input', () => {
              const sIdx = Number(inp.getAttribute('data-edit-score-seat'));
              if (Number.isInteger(sIdx) && sIdx >= 0 && sIdx < pnum) {
                if (isScoreInputBlank(inp)) {
                  editedScoreSeats.delete(sIdx);
                } else {
                  editedScoreSeats.add(sIdx);
                  lastEditedScoreSeat = sIdx;
                }
              }
              updateLiveScoreSum();
            });
          });
          document.getElementById('rv-edit-kyotaku')?.addEventListener('input', updateLiveScoreSum);
          root.querySelectorAll('[data-edit-score-seat], #rv-edit-honba, #rv-edit-kyotaku').forEach((inp) => {
            inp.addEventListener('keydown', (ev) => {
              if (ev.key === 'Enter') {
                ev.preventDefault();
                document.getElementById('rv-edit-apply-scores')?.click();
              }
            });
          });
          root.querySelectorAll('[data-edit-autofill-seat]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              const sIdx = Number(btn.getAttribute('data-edit-autofill-seat'));
              if (!Number.isInteger(sIdx) || sIdx < 0 || sIdx >= pnum) return;
              const targetInp = root.querySelector(`[data-edit-score-seat="${sIdx}"]`);
              if (!targetInp) return;
              const kyotakuVal = Math.max(0, Math.min(20, Math.round(Number(document.getElementById('rv-edit-kyotaku')?.value || 0))));
              let otherSum = 0;
              seatIndices.forEach((idx) => {
                if (idx === sIdx) return;
                const el = root.querySelector(`[data-edit-score-seat="${idx}"]`);
                if (el && !isScoreInputBlank(el)) otherSum += Number(el.value || 0);
              });
              const rem = scoreTargetTotal - otherSum - kyotakuVal * 1000;
              targetInp.value = String(clampScore100(rem));
              editedScoreSeats.delete(sIdx);
              updateLiveScoreSum();
            });
          });
          document.getElementById('rv-edit-autofill-scores')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            fillEmptyOrBalanceScores();
          });
          document.getElementById('rv-edit-apply-scores')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (!isEditingBoard || !curDec || state.editLoading || !board) return;
            const prevEdits = cloneBoardEdits(state.edits);
            const plan = computeAutoScorePlan();
            if (plan.emptyIndices.length > 0) {
              plan.autoVals.forEach((val, seatIdx) => {
                const inp = plan.inputs[seatIdx];
                if (inp) inp.value = String(val);
              });
            }
            const newScores = plan.effectiveScores;
            const newHonba = Math.max(0, Math.min(20, Math.round(Number(document.getElementById('rv-edit-honba')?.value ?? effHonba))));
            const newKyotaku = plan.kyotakuVal;
            const scoresSame = newScores.every((v, idx) => v === Number(board.scores[idx] || 0));
            state.edits.scores = scoresSame ? null : newScores;
            state.edits.honba = newHonba === Number(board.honba || 0) ? null : newHonba;
            state.edits.kyotaku = newKyotaku === Number(board.kyotaku || 0) ? null : newKyotaku;
            submitBoardEdit(curDec, prevEdits);
          });

          // Remove individual edit chips
          root.querySelectorAll('[data-edit-rm-kind]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              if (!curDec || state.editLoading) return;
              const kind = btn.getAttribute('data-edit-rm-kind') || '';
              const idx = Number(btn.getAttribute('data-edit-rm-idx') ?? -1);
              const prevEdits = cloneBoardEdits(state.edits);
              if (kind === 'hand' && idx >= 0) state.edits.hand.splice(idx, 1);
              else if (kind === 'rivers' && idx >= 0) state.edits.rivers.splice(idx, 1);
              else if (kind === 'dora' && idx >= 0) state.edits.dora.splice(idx, 1);
              else if (kind === 'melds' && idx >= 0) state.edits.melds.splice(idx, 1);
              else if (kind === 'scores') state.edits.scores = null;
              else if (kind === 'honba') state.edits.honba = null;
              else if (kind === 'kyotaku') state.edits.kyotaku = null;
              submitBoardEdit(curDec, prevEdits);
            });
          });

          // Clickable board tiles in edit mode (dora, river, meld)
          root.querySelectorAll('[data-edit-kind]').forEach((tileEl) => {
            tileEl.addEventListener('click', (ev) => {
              if (!isEditingBoard) return;
              ev.stopPropagation();
              const kind = tileEl.getAttribute('data-edit-kind') || '';
              const tile = tileEl.getAttribute('data-edit-tile') || '';
              if (!kind || !tile) return;
              let nextTarget = null;
              if (kind === 'dora') {
                const doraIdx = Number(tileEl.getAttribute('data-edit-dora') ?? -1);
                if (doraIdx >= 0) nextTarget = { kind: 'dora', doraIdx, tile };
              } else if (kind === 'river') {
                const seat = Number(tileEl.getAttribute('data-edit-seat') ?? -1);
                const discardIdx = Number(tileEl.getAttribute('data-edit-idx') ?? -1);
                if (seat >= 0 && discardIdx >= 0) nextTarget = { kind: 'river', seat, discardIdx, tile };
              } else if (kind === 'meld') {
                const seat = Number(tileEl.getAttribute('data-edit-seat') ?? -1);
                const meldIdx = Number(tileEl.getAttribute('data-edit-meld') ?? -1);
                const slotIdx = Number(tileEl.getAttribute('data-edit-slot') ?? 0);
                const mtype = tileEl.getAttribute('data-edit-mtype') || '';
                if (seat >= 0 && meldIdx >= 0) nextTarget = { kind: 'meld', seat, meldIdx, slotIdx, mtype, tile };
              }
              if (!nextTarget) return;
              const isSame = state.editTarget && JSON.stringify(state.editTarget) === JSON.stringify(nextTarget);
              state.editTarget = isSame ? null : nextTarget;
              state.editPickerFocusTile = null;
              state.editError = '';
              render();
            });
          });

          // 37-tile picker selection -> apply edit into state.edits & evaluate
          root.querySelectorAll('[data-whatif-new]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              const newTile = btn.getAttribute('data-whatif-new') || '';
              const tgt = state.editTarget;
              if (!newTile || !tgt || !curDec || state.editLoading) return;
              const prevEdits = cloneBoardEdits(state.edits);
              if (tgt.kind === 'hand') {
                const existingIdx = state.edits.hand.findIndex((h) => h.new_tile === tgt.tile);
                if (existingIdx >= 0) {
                  if (state.edits.hand[existingIdx].old_tile === newTile) {
                    state.edits.hand.splice(existingIdx, 1);
                  } else {
                    state.edits.hand[existingIdx].new_tile = newTile;
                  }
                } else if (tgt.tile !== newTile) {
                  state.edits.hand.push({ old_tile: tgt.tile, new_tile: newTile });
                }
              } else if (tgt.kind === 'dora') {
                const origD = (board && board.dora && board.dora[tgt.doraIdx]) || '';
                state.edits.dora = state.edits.dora.filter((d) => d.dora_idx !== tgt.doraIdx);
                if (newTile !== origD) {
                  state.edits.dora.push({ dora_idx: tgt.doraIdx, new_tile: newTile });
                }
              } else if (tgt.kind === 'river') {
                const origR = (board && board.rivers[tgt.seat] && board.rivers[tgt.seat][tgt.discardIdx])
                  ? board.rivers[tgt.seat][tgt.discardIdx].pai
                  : '';
                state.edits.rivers = state.edits.rivers.filter(
                  (r) => !(r.seat === tgt.seat && r.discard_idx === tgt.discardIdx)
                );
                if (newTile !== origR) {
                  state.edits.rivers.push({ seat: tgt.seat, discard_idx: tgt.discardIdx, new_tile: newTile });
                }
              } else if (tgt.kind === 'meld') {
                const baseOf = (tc) => ({ '5mr': '5m', '5pr': '5p', '5sr': '5s' }[tc] || tc);
                if (baseOf(tgt.tile) === baseOf(newTile)) {
                  state.edits.melds = state.edits.melds.filter(
                    (m) => !(m.seat === tgt.seat && m.meld_idx === tgt.meldIdx && m.tile_idx === tgt.slotIdx)
                  );
                } else {
                  state.edits.melds = state.edits.melds.filter(
                    (m) => !(m.seat === tgt.seat && m.meld_idx === tgt.meldIdx)
                  );
                }
                state.edits.melds.push({
                  seat: tgt.seat,
                  meld_idx: tgt.meldIdx,
                  tile_idx: tgt.slotIdx,
                  new_tile: newTile,
                });
              }
              submitBoardEdit(curDec, prevEdits);
            });
          });
          const spawnQuizComboUpFx = (verdict, comboNum) => {
            const host = document.getElementById('rv-self-bar');
            if (!host) return;
            host.querySelectorAll('.qz-combo-fx, .qz-combo-break').forEach((el) => el.remove());
            const isExact = verdict === 'exact';
            const isGod = comboNum >= 8;
            const isFever = comboNum >= 5;
            const isHot = comboNum >= 3;
            const hud = document.getElementById('qz-combo-hud');
            if (hud) {
              hud.classList.remove('is-pop', 'is-pop-big');
              void hud.offsetWidth;
              hud.classList.add(isFever ? 'is-pop-big' : 'is-pop');
            }
            if (isHot) {
              host.classList.remove('is-combo-kick');
              void host.offsetWidth;
              host.classList.add('is-combo-kick');
              setTimeout(() => host.classList.remove('is-combo-kick'), 420);
            }
            const sparkCols = isGod
              ? ['#38bdf8', '#f472b6', '#fde047', '#34d399', '#a78bfa', '#fb7185', '#ffffff']
              : (isFever
                ? ['#fef08a', '#fb7185', '#f43f5e', '#f59e0b', '#38bdf8', '#ffffff']
                : (isHot
                  ? ['#fde047', '#f59e0b', '#fb923c', '#22c55e', '#ffffff', '#fbbf24']
                  : (isExact
                    ? ['#34d399', '#10b981', '#fde047', '#6ee7b7', '#38bdf8', '#ffffff']
                    : ['#60a5fa', '#38bdf8', '#34d399', '#93c5fd', '#fde047', '#ffffff'])));
            const sparkCount = isGod ? 28 : (isFever ? 22 : (isHot ? 18 : 12));
            const sparksHtml = Array.from({ length: sparkCount }, (_, idx) => {
              const ang = (Math.PI * 2 * idx) / sparkCount + (idx % 2 ? 0.11 : -0.09);
              const dist = (isGod ? 58 : (isFever ? 48 : 36)) + (idx % 4) * 18;
              const dx = Math.round(Math.cos(ang) * dist);
              const dy = Math.round(Math.sin(ang) * dist - (isFever ? 16 : 8));
              const rot = (idx * 47) % 240;
              const col = sparkCols[idx % sparkCols.length];
              const shapeCls = isFever && idx % 3 === 0 ? ' is-star' : (isHot && idx % 4 === 0 ? ' is-streak' : '');
              const delayMs = isFever ? (idx % 3) * 28 : 0;
              return `<span class="qz-combo-spark${shapeCls}" style="--dx:${dx}px;--dy:${dy}px;--rot:${rot}deg;--sc:${col};animation-delay:${delayMs}ms;"></span>`;
            }).join('');
            const verdictTag = isExact ? 'PERFECT!' : 'GOOD!';
            const tierCls = isGod ? ' is-god' : (isFever ? ' is-fever' : (isHot ? ' is-hot' : ''));
            const fx = document.createElement('div');
            fx.className = `qz-combo-fx ${isExact ? 'is-exact' : 'is-good'}${tierCls}`;
            fx.setAttribute('aria-hidden', 'true');
            const fxStartTs = Date.now();
            fx.dataset.qzFxStart = String(fxStartTs);
            fx.dataset.qzFxExpire = String(fxStartTs + 2400);
            fx.dataset.qzFxStep = `${paipuId}|${state.roundIdx}|${state.eventIdx}|${state.seat}`;
            fx.dataset.qzFxRev = state.quizRevealed ? '1' : '0';
            fx.innerHTML = `
              <span class="qz-combo-ring"></span>
              ${isHot ? '<span class="qz-combo-ring is-second"></span>' : ''}
              ${isFever ? '<span class="qz-combo-beam"></span><span class="qz-combo-beam is-cross"></span>' : ''}
              <div class="qz-combo-sparks">${sparksHtml}</div>
              <span class="qz-combo-verdict-tag">${verdictTag}</span>
            `;
            host.appendChild(fx);
            setTimeout(() => {
              if (fx.parentNode) fx.remove();
            }, 2400);
          };
          const spawnQuizComboBreakFx = (brokenNum) => {
            if (!brokenNum || brokenNum < 1) return;
            const host = document.getElementById('rv-self-bar');
            if (!host) return;
            host.querySelectorAll('.qz-combo-fx, .qz-combo-break').forEach((el) => el.remove());
            const isBigBreak = brokenNum >= 3;
            const shardCols = ['#ef4444', '#f87171', '#94a3b8', '#64748b', '#fca5a5', '#fb923c'];
            const shardCnt = isBigBreak ? 16 : 10;
            const shardsHtml = Array.from({ length: shardCnt }, (_, idx) => {
              const spread = (idx - (shardCnt - 1) / 2) * (isBigBreak ? 12 : 14);
              const dy = (isBigBreak ? 34 : 26) + (idx % 4) * 16;
              const rot = (idx % 2 ? 1 : -1) * (50 + idx * 22);
              const col = shardCols[idx % shardCols.length];
              return `<span class="qz-break-shard" style="--dx:${Math.round(spread)}px;--dy:${dy}px;--rot:${rot}deg;--sc:${col};"></span>`;
            }).join('');
            const brk = document.createElement('div');
            brk.className = `qz-combo-break${isBigBreak ? ' is-big-break' : ''}`;
            brk.setAttribute('aria-hidden', 'true');
            const brkStartTs = Date.now();
            brk.dataset.qzFxStart = String(brkStartTs);
            brk.dataset.qzFxExpire = String(brkStartTs + 2550);
            brk.dataset.qzFxStep = `${paipuId}|${state.roundIdx}|${state.eventIdx}|${state.seat}`;
            brk.dataset.qzFxRev = state.quizRevealed ? '1' : '0';
            brk.innerHTML = `
              <div class="qz-break-shards">${shardsHtml}</div>
              <div class="qz-break-body">
                <span class="qz-break-num">${brokenNum}</span>
                <span class="qz-break-lbl">${isBigBreak ? 'COMBO BREAK!!' : 'COMBO BREAK'}</span>
              </div>
            `;
            host.appendChild(brk);
            setTimeout(() => {
              if (brk.parentNode) brk.remove();
            }, 2550);
          };
          if (state.quizPendingBreak > 0) {
            const pend = state.quizPendingBreak;
            state.quizPendingBreak = 0;
            setTimeout(() => spawnQuizComboBreakFx(pend), 40);
          }
          const finishQuizSubmission = ({ tile = '', action = '', isDrawn = null, gaveUp = false } = {}) => {
            if (!curDec || state.quizRevealed) return;
            const picked = gaveUp
              ? ''
              : (action || (tile ? (state.quizRiichiToggle ? `riichi:${tile}` : tile) : ''));
            state.quizPick = tile || '';
            state.quizPickAction = picked;
            state.quizPickIsDrawn = isDrawn;
            state.quizRiichiToggle = false;
            state.quizRevealed = true;
            const gradeRes = evaluateQuizPick(curDec, picked, isDrawn);
            state.quizGradeResult = gradeRes;
            const isWin = gradeRes.verdict === 'exact' || gradeRes.verdict === 'good';
            let prevCombo = state.quizCombo || 0;
            let comboNow = prevCombo;
            if (!state.quizAnswered) {
              state.quizAnswered = true;
              let ansRet = null;
              if (isEmbedQuiz && typeof opts.onAnswer === 'function') {
                ansRet = opts.onAnswer(gradeRes);
              }
              if (ansRet && typeof ansRet.streak === 'number') {
                if (typeof ansRet.prevStreak === 'number') prevCombo = ansRet.prevStreak;
                comboNow = ansRet.streak;
                state.quizLocalStreak = ansRet.streak;
              } else {
                state.quizLocalStreak = isWin ? (state.quizLocalStreak + 1) : 0;
                comboNow = state.quizLocalStreak;
              }
              state.quizCombo = comboNow;
            } else {
              comboNow = isWin ? Math.max(1, state.quizCombo || state.quizLocalStreak || 1) : 0;
            }
            render();
            if (isEmbedQuiz) {
              ensureCompanionReviewLoaded();
            }
            if (isWin && !gaveUp) {
              quizFeedback.playVerdict(gradeRes.verdict, comboNow, prevCombo);
              spawnQuizComboUpFx(gradeRes.verdict, comboNow);
            } else if (!isWin && !gaveUp) {
              quizFeedback.playVerdict('wrong', 0, prevCombo);
              if (prevCombo >= 1) spawnQuizComboBreakFx(prevCombo);
            } else {
              quizFeedback.playVerdict('skip', 0, 0);
            }
          };
          root.querySelectorAll('[data-quiz-toggle-sfx]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              quizFeedback.toggleSfx();
              render();
            });
          });
          root.querySelectorAll('[data-quiz-toggle-haptic]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              quizFeedback.toggleHaptic();
              render();
            });
          });
          root.querySelectorAll('[data-quiz-riichi-toggle]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              quizFeedback.playTap();
              state.quizRiichiToggle = !state.quizRiichiToggle;
              render();
            });
          });
          root.querySelectorAll('[data-quiz-action]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              if (!state.quizMode || state.quizRevealed) return;
              const act = btn.getAttribute('data-quiz-action') || '';
              if (act) finishQuizSubmission({ action: act });
            });
          });
          root.querySelectorAll('[data-quiz-reveal]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              if (curDec) finishQuizSubmission({ gaveUp: true });
              else {
                state.quizRevealed = true;
                render();
              }
            });
          });
          root.querySelectorAll('[data-quiz-skip]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              if (isEmbedQuiz && typeof opts.onSkip === 'function') opts.onSkip();
            });
          });
          root.querySelectorAll('[data-quiz-exit]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              if (!isEmbedQuiz) toggleReviewQuizMode(false);
            });
          });
          root.querySelectorAll('[data-quiz-prev]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              if (isEmbedQuiz && typeof opts.onPrev === 'function') opts.onPrev();
            });
          });
          root.querySelectorAll('[data-quiz-next]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              if (isEmbedQuiz && typeof opts.onNext === 'function') opts.onNext();
            });
          });
          root.querySelectorAll('[data-quiz-retry]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              state.quizRevealed = false;
              state.quizPick = '';
              state.quizPickAction = '';
              state.quizPickIsDrawn = null;
              state.quizRiichiToggle = false;
              state.quizGradeResult = null;
              render();
            });
          });
          const triggerCurrentBookmark = () => {
            const bmTitle = `${seatInfo.display_name} · ${rTitle}${curDec ? ` ${vtx.turnFmt(curDec.turn)} (${curDec.actual}→${curDec.best})` : ''}`;
            const liveHand = (board && board.hands && Array.isArray(board.hands[state.seat]) && board.hands[state.seat].length)
              ? [...board.hands[state.seat]]
              : ((curDec && curDec.context && curDec.context.hand) || []);
            openBookmarkModal?.({
              scope: 'moment',
              paipu_id: rev.paipu_id,
              mode: rev.mode,
              seat_id: state.seat,
              round_idx: state.roundIdx,
              step_idx: curDec ? curDec.step_idx : state.eventIdx,
              title: bmTitle,
              default_title: bmTitle,
              snapshot: curDec
                ? {
                    model_version: rev.model_version || '',
                    actual: curDec.actual,
                    best: curDec.best,
                    ev_loss: curDec.ev_loss,
                    severity: curDec.severity || 'bad',
                    hand: liveHand,
                    drawn: (board && board.drawn && board.drawn[state.seat]) ? board.drawn[state.seat] : null,
                    melds: (board && board.melds && Array.isArray(board.melds[state.seat]))
                      ? board.melds[state.seat].map((m) => ({
                          type: m.type || '',
                          called: m.called || '',
                          consumed: Array.isArray(m.consumed) ? [...m.consumed] : [],
                          added: m.added || '',
                          side_pos: m.sidePos || 'left',
                          tiles: [m.called, ...(m.consumed || []), m.added].filter(Boolean),
                        }))
                      : [],
                    kita: (board && board.kita && Number(board.kita[state.seat] || 0)) || 0,
                  }
                : { model_version: rev.model_version || '', hand: liveHand, drawn: board?.drawn?.[state.seat] || null },
            });
            try {
              const raw = localStorage.getItem('holo_tracker_local_bookmarks_v1');
              const arr = raw ? JSON.parse(raw) : [];
              const sIdx = curDec ? curDec.step_idx : state.eventIdx;
              const isBm = Array.isArray(arr) && arr.some(
                (b) => b && b.scope !== 'game' && b.paipu_id === rev.paipu_id && Number(b.round_idx) === Number(state.roundIdx) && Number(b.step_idx) === Number(sIdx) && Number(b.seat_id) === Number(state.seat),
              );
              document.getElementById('rv-bm-btn')?.classList.toggle('is-bookmarked', isBm);
            } catch (_) {}
          };
          root.querySelectorAll('[data-rv-nanikiru-share]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              if (typeof openNanikiruShare !== 'function') {
                showToast(t4('나니키루 이미지 기능을 사용할 수 없습니다.', '何切る画像機能を利用できません。', 'What-to-Discard image export is unavailable.', '無法使用何切圖片功能。'));
                return;
              }
              try {
                const wantMode = btn.getAttribute('data-rv-nanikiru-share') || 'quiz';
                const windChars = (WINDS[lang] || WINDS.ko).slice(0, pnum);
                const oyaIdx = Number((board && board.oya) ?? (rnd && rnd.oya) ?? 0);
                const seatWinds = Array.from({ length: pnum }, (_, s) => windChars[(s - oyaIdx + pnum * 4) % pnum] || '');
                const seatNames = Array.from({ length: pnum }, (_, s) => {
                  const sm = (rev.seats || []).find((x) => Number(x.seat_id) === s) || (rev.seats || [])[s];
                  return (sm && (sm.display_name || sm.nickname)) || `P${s + 1}`;
                });
                const riversSnap = Array.from({ length: pnum }, (_, s) =>
                  ((effRivers && effRivers[s]) || []).map((r) => ({
                    tile: String((r && (r.pai || r.tile)) || ''),
                    tsumogiri: Boolean(r && r.tsumogiri),
                    riichi: Boolean(r && r.riichi),
                    called: Boolean(r && r.called),
                  })),
                );
                const meldsSnap = Array.from({ length: pnum }, (_, s) =>
                  ((effMelds && effMelds[s]) || []).map((m) => ({
                    type: m && m.type,
                    tiles: Array.isArray(m && m.tiles) ? [...m.tiles] : [],
                    consumed: Array.isArray(m && m.consumed) ? [...m.consumed] : [],
                    called: m && m.called ? String(m.called) : undefined,
                    added: m && m.added ? String(m.added) : undefined,
                    sidePos: (m && (m.sidePos === 'left' || m.sidePos === 'mid' || m.sidePos === 'right')) ? m.sidePos : undefined,
                  })),
                );
                const kitasSnap = Array.from({ length: pnum }, (_, s) => Number((board && board.kita && board.kita[s]) || 0));
                const riichiSnap = Array.from({ length: pnum }, (_, s) => Boolean(board && board.riichi && typeof board.riichi.has === 'function' ? board.riichi.has(s) : (board && Array.isArray(board.riichi) && board.riichi[s])));
                const handClosed = displayHandItems.filter((it) => !it.isDrawn).map((it) => String(it.tile || ''));
                const extractModelProbs = (decObj) => {
                  const tileProbsMap = {};
                  const riichiProbsMap = {};
                  if (decObj && Array.isArray(decObj.candidates)) {
                    decObj.candidates.forEach((c) => {
                      if (!c || !c.action) return;
                      const actStr = String(c.action || '');
                      const tc = actionTileCode(actStr);
                      if (!tc) return;
                      const p = Number(c.prob);
                      if (!Number.isFinite(p) || p <= 0) return;
                      if (/^(riichi|reach):/i.test(actStr)) {
                        riichiProbsMap[tc] = Math.max(riichiProbsMap[tc] || 0, p);
                      } else {
                        tileProbsMap[tc] = Math.max(tileProbsMap[tc] || 0, p);
                      }
                    });
                  }
                  return { tileProbs: tileProbsMap, riichiProbs: riichiProbsMap };
                };
                const tileProbs = extractModelProbs(curDec).tileProbs;
                const readCssVar = (name, fallback) => {
                  try {
                    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
                    return v || fallback;
                  } catch (_) {
                    return fallback;
                  }
                };
                const nkModelColor = (mv) => {
                  const s = String(mv || '').toLowerCase();
                  if (s.includes('miai') && s.endsWith('-a')) return readCssVar('--ai-c-miai-a', '#ea580c');
                  if (s.includes('miai') && s.endsWith('-b')) return readCssVar('--ai-c-miai-b', '#059669');
                  if (s.includes('miai') && s.endsWith('-c')) return readCssVar('--ai-c-miai-c', '#ca8a04');
                  if (s.includes('miai') && s.endsWith('-h')) return readCssVar('--ai-c-miai-h', '#7c3aed');
                  if (s.includes('miai')) return readCssVar('--ai-c-miai-pink', '#db2777');
                  if (s.startsWith('pxr')) return readCssVar('--ai-c-pxr', '#d97706');
                  if (s.startsWith('holo')) return '#db2777';
                  return readCssVar('--ai-c-prism', '#2563eb');
                };
                const nkShortLabel = (mv, lbl) => {
                  const s = String(mv || '').toLowerCase();
                  if (s.includes('miai') && s.endsWith('-a')) return 'MA';
                  if (s.includes('miai') && s.endsWith('-b')) return 'MB';
                  if (s.includes('miai') && s.endsWith('-c')) return 'MC';
                  if (s.includes('miai') && s.endsWith('-h')) return 'MH';
                  if (s.startsWith('pxr')) return 'Px';
                  if (s.includes('prism') && s.includes('v4') && s.includes('balance')) return 'P4B';
                  if (s.includes('prism') && s.includes('v4') && (s.includes('defence') || s.includes('defense'))) return 'P4D';
                  if (s.includes('prism') && s.includes('v4') && s.includes('attack')) return 'P4A';
                  if (s.includes('prism') && s.includes('3p')) return 'Pr';
                  if (s.startsWith('prism') || s.includes('prism')) return 'P3';
                  return String(lbl || mv || 'AI').slice(0, 4);
                };
                const toModelRec = (mv, lbl, decObj) => {
                  if (!decObj) return null;
                  const list = Array.isArray(decObj.candidates) ? decObj.candidates : [];
                  const probs = extractModelProbs(decObj);
                  return {
                    id: String(mv || ''),
                    label: String(lbl || mv || 'AI'),
                    shortLabel: nkShortLabel(mv, lbl),
                    color: nkModelColor(mv),
                    bestAction: String(decObj.best || (list[0] && list[0].action) || ''),
                    bestProb: decObj.best_prob != null ? Number(decObj.best_prob) : (list[0] && list[0].prob != null ? Number(list[0].prob) : null),
                    actualAction: String(decObj.actual || ''),
                    actualProb: decObj.actual_prob != null ? Number(decObj.actual_prob) : null,
                    tileProbs: probs.tileProbs,
                    riichiProbs: probs.riichiProbs,
                    candidates: list.slice(0, 5).map((c) => ({
                      action: String(c.action || ''),
                      prob: c.prob != null ? Number(c.prob) : null,
                      ev: c.ev != null ? Number(c.ev) : null,
                    })),
                  };
                };
                const primaryRec = toModelRec(rev.model_version, primaryFullLabel, curDec);
                const allModels = [];
                if (primaryRec) allModels.push(primaryRec);
                (allCompareCompanions || []).forEach((comp) => {
                  const rec = toModelRec(comp.mv, comp.label || comp.shortLabel || comp.mv, comp.dec);
                  if (rec && !allModels.some((x) => x.id.toLowerCase() === rec.id.toLowerCase())) {
                    allModels.push(rec);
                  }
                });
                const ldSeat = board && board.lastDiscardSeat != null && board.lastDiscardSeat >= 0 ? Number(board.lastDiscardSeat) : -1;
                const lastDiscard = (ldSeat >= 0 && riversSnap[ldSeat] && riversSnap[ldSeat].length > 0)
                  ? { seat: ldSeat, idx: riversSnap[ldSeat].length - 1 }
                  : null;
                const prevEvNk = (rnd && Array.isArray(rnd.events) && state.eventIdx > 0 && state.eventIdx <= rnd.events.length)
                  ? rnd.events[state.eventIdx - 1]
                  : null;
                const nkTrigPai = trigPai || (
                  prevEvNk && (prevEvNk.type === 'dahai' || prevEvNk.type === 'kakan' || prevEvNk.type === 'nukidora' || prevEvNk.type === 'kita')
                    ? String(prevEvNk.pai || (prevEvNk.type === 'nukidora' || prevEvNk.type === 'kita' ? 'N' : ''))
                    : ''
                );
                openNanikiruShare({
                  mode: pnum === 3 ? '3p' : '4p',
                  roundType: isSingleGame ? 1 : (isEastGame ? 2 : 3),
                  roundTitle: rTitle,
                  turn: curDec && curDec.turn != null ? Number(curDec.turn) : null,
                  remaining: board && board.remaining != null ? Number(board.remaining) : null,
                  honba: Number(effHonba || 0),
                  kyotaku: Number(effKyotaku || 0),
                  doraMarkers: Array.isArray(effDora) ? effDora.map(String) : [],
                  seat: state.seat,
                  oya: oyaIdx,
                  seatNames,
                  seatWinds,
                  scores: effScores.map((x) => Number(x || 0)),
                  riichi: riichiSnap,
                  rivers: riversSnap,
                  melds: meldsSnap,
                  kitas: kitasSnap,
                  handTiles: handClosed,
                  drawnTile: drawnTile ? String(drawnTile) : null,
                  triggerPai: nkTrigPai || undefined,
                  actualAction: curDec ? String(curDec.actual || '') : '',
                  bestAction: curDec ? String(curDec.best || '') : '',
                  primaryModel: primaryRec,
                  allModels,
                  tileProbs,
                  lastDiscard,
                }, { initialMode: wantMode === 'answer' ? 'answer' : 'quiz' });
              } catch (err) {
                showToast(`${t4('나니키루 이미지 오류', '何切る画像エラー', 'Image export error', '何切圖片錯誤')}: ${err instanceof Error ? err.message : String(err)}`);
              }
            });
          });
          root.querySelectorAll('[data-quiz-bookmark]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              if (!curDec) return;
              triggerCurrentBookmark();
              render();
            });
          });
          root.querySelectorAll('[data-quiz-tile]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              if (isEditingBoard) {
                const sIdx = Number(btn.getAttribute('data-hand-idx') ?? -1);
                const clickedTile = btn.getAttribute('data-quiz-tile') || '';
                if (sIdx >= 0 && clickedTile) {
                  const isSame = state.editTarget && state.editTarget.kind === 'hand' && state.editTarget.slotIdx === sIdx;
                  state.editTarget = isSame ? null : { kind: 'hand', slotIdx: sIdx, tile: clickedTile };
                  state.editPickerFocusTile = null;
                  state.editError = '';
                  render();
                }
                return;
              }
              if (state.quizMode && !state.quizRevealed && !quizActionSetup.isActionOnly) {
                const clickedTile = btn.getAttribute('data-quiz-tile') || '';
                const isDr = btn.getAttribute('data-hand-drawn') === '1';
                finishQuizSubmission({ tile: clickedTile, isDrawn: isDr });
              }
            });
          });

          // Bookmark & share buttons
          document.getElementById('rv-bm-btn')?.addEventListener('click', () => {
            triggerCurrentBookmark();
          });
          document.getElementById('rv-copy-link')?.addEventListener('click', () => {
            let shareHref = window.location.href;
            try {
              const u = new URL(window.location.href);
              if (!u.pathname.includes('/review/')) {
                u.searchParams.set('review', String(rev.paipu_id || paipuId));
              }
              u.searchParams.set('seat', String(state.seat));
              u.searchParams.set('round', String(state.roundIdx));
              u.searchParams.set('step', String(curDec ? curDec.step_idx : state.eventIdx));
              if (state.modelVersion) u.searchParams.set('model', state.modelVersion);
              shareHref = u.toString();
            } catch (_) {}
            copyText(shareHref, vtx.toastLinkCopied);
          });
          document.getElementById('rv-copy-paipu')?.addEventListener('click', () => {
            if (!paipuShareLink) return;
            copyText(paipuShareLink, vtx.toastPaipuCopied(paipuShareLink));
          });
          document.getElementById('rv-copy-discord')?.addEventListener('click', () => {
            const lines = [
              vtx.shareHead(rev.mode.toUpperCase(), rev.model_version),
              ...(rev.seats || []).map(
                (s) => vtx.shareRow(s.display_name, Number(s.rating || 0).toFixed(1), fmtPct(s.match_rate), s.bad_moves || 0, s.major_blunders || 0)
              ),
              vtx.shareViewer(window.location.href),
            ];
            copyText(lines.join('\n'), vtx.toastSummaryCopied);
          });

          bindSpaLinks(root);
        }

        // Keyboard shortcuts (Miai-aligned!)
        keyHandler = (ev) => {
          if (ev.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(ev.target.tagName)) return;
          if (
            !window.location.pathname.includes('/review/') &&
            !document.getElementById('pr-viewer-mount') &&
            !document.getElementById('pr-quiz-mount')
          ) {
            detachHandlers();
            return;
          }
          if (ev.key === 'Escape') {
            if (state.wallModalOpen) {
              ev.preventDefault();
              state.wallModalOpen = false;
              render();
              return;
            }
            const ovEl = document.getElementById('rv-overview-modal');
            const popEl = document.getElementById('rv-ratings-pop');
            const ledEl = document.getElementById('rv-ledger-pop');
            let closedAny = false;
            if (ovEl && !ovEl.classList.contains('hidden')) {
              state.overviewModalOpen = false;
              ovEl.classList.add('hidden');
              closedAny = true;
            }
            if (popEl && !popEl.classList.contains('hidden')) {
              state.ratingsPopOpen = false;
              popEl.classList.add('hidden');
              document.getElementById('rv-ratings-btn')?.setAttribute('aria-expanded', 'false');
              closedAny = true;
            }
            if (ledEl && !ledEl.classList.contains('hidden')) {
              state.ledgerPopOpen = false;
              ledEl.classList.add('hidden');
              document.getElementById('rv-ledger-btn')?.setAttribute('aria-expanded', 'false');
              closedAny = true;
            }
            if (state.showGameSummary) {
              closeGameSummary();
              closedAny = true;
            }
            if (state.showRoundResult) {
              closeRoundResultToLastPlay();
              closedAny = true;
            }
            if (state.mobFabDrawerOpen) {
              state.mobFabDrawerOpen = false;
              document.getElementById('rv-mob-fab')?.classList.remove('is-drawer-open');
              document.getElementById('rv-fab-drawer')?.classList.add('hidden');
              const mb = document.getElementById('rv-fab-more');
              if (mb) {
                mb.classList.remove('is-active');
                mb.setAttribute('aria-expanded', 'false');
              }
              closedAny = true;
            }
            if (closedAny) {
              ev.preventDefault();
              return;
            }
          }
          if (ev.key === 'Escape' && state.editMode) {
            ev.preventDefault();
            if (state.editTarget) {
              state.editTarget = null;
              state.editPickerFocusTile = null;
            } else {
              resetBoardEdit({ keepMode: false });
            }
            render();
            return;
          }
          if (state.editMode && state.editTarget && !state.editLoading) {
            const pickerEl = document.getElementById('rv-whatif-picker');
            if (pickerEl) {
              const parseEditCycleKey = (e) => {
                if (e.ctrlKey || e.metaKey || e.altKey) return null;
                const code = e.code || '';
                if (/^(Digit|Numpad)[0-9]$/.test(code)) {
                  const d = Number(code.charAt(code.length - 1));
                  return d === 0 ? { kind: 'red5' } : { kind: 'rank', rank: d };
                }
                if (code === 'KeyM') return { kind: 'suit', suit: 'm' };
                if (code === 'KeyS') return { kind: 'suit', suit: 's' };
                if (code === 'KeyP') return { kind: 'suit', suit: 'p' };
                if (code === 'KeyZ') return { kind: 'suit', suit: 'z' };
                const k = (e.key || '').toLowerCase();
                if (/^[0-9]$/.test(k)) {
                  const d = Number(k);
                  return d === 0 ? { kind: 'red5' } : { kind: 'rank', rank: d };
                }
                if (k === 'm' || k === 's' || k === 'p' || k === 'z') return { kind: 'suit', suit: k };
                return null;
              };
              const cyc = parseEditCycleKey(ev);
              if (cyc) {
                const honors = ['E', 'S', 'W', 'N', 'P', 'F', 'C'];
                const is3pMode = pnum === 3;
                let cands = [];
                if (cyc.kind === 'red5') {
                  cands = is3pMode ? ['5sr', '5pr'] : ['5mr', '5sr', '5pr'];
                } else if (cyc.kind === 'rank') {
                  const r = cyc.rank;
                  if (!is3pMode || r === 1 || r === 9) cands.push(`${r}m`);
                  cands.push(`${r}s`, `${r}p`);
                  if (r >= 1 && r <= 7) cands.push(honors[r - 1]);
                } else if (cyc.suit === 'm') {
                  cands = is3pMode ? ['1m', '9m'] : ['1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m'];
                } else if (cyc.suit === 's') {
                  cands = ['1s', '2s', '3s', '4s', '5s', '6s', '7s', '8s', '9s'];
                } else if (cyc.suit === 'p') {
                  cands = ['1p', '2p', '3p', '4p', '5p', '6p', '7p', '8p', '9p'];
                } else {
                  cands = honors.slice();
                }
                const availSet = new Set();
                pickerEl.querySelectorAll('[data-whatif-new]').forEach((b) => {
                  if (!b.disabled) availSet.add(b.getAttribute('data-whatif-new'));
                });
                const redToPlain = { '5mr': '5m', '5sr': '5s', '5pr': '5p' };
                const cur = state.editPickerFocusTile;
                let idx = cur ? cands.indexOf(cur) : -1;
                if (idx < 0 && cur && redToPlain[cur]) idx = cands.indexOf(redToPlain[cur]);
                const start = idx >= 0 ? (idx + 1) % cands.length : 0;
                let nextTile = null;
                for (let i = 0; i < cands.length; i++) {
                  const c = cands[(start + i) % cands.length];
                  if (availSet.has(c)) {
                    nextTile = c;
                    break;
                  }
                }
                if (nextTile) {
                  ev.preventDefault();
                  state.editPickerFocusTile = nextTile;
                  pickerEl.querySelectorAll('[data-whatif-new]').forEach((b) => {
                    b.classList.toggle('is-kbd-focus', b.getAttribute('data-whatif-new') === nextTile);
                  });
                  const hintEl = document.getElementById('rv-whatif-kbd-hint');
                  if (hintEl) {
                    const disp = fmtActionDisplay(nextTile);
                    hintEl.classList.add('is-active');
                    hintEl.textContent = lang === 'ja'
                      ? `選択 ${disp} · Enter/Space 適用`
                      : (lang === 'en'
                        ? `Selected ${disp} · Enter/Space apply`
                        : (lang === 'zh-tw' ? `已選 ${disp} · Enter/Space 套用` : `선택 ${disp} · Enter/Space 적용`));
                  }
                }
                return;
              }
              if ((ev.key === 'Enter' || ev.key === ' ' || ev.code === 'Space') && state.editPickerFocusTile) {
                const targetBtn = pickerEl.querySelector(`[data-whatif-new="${state.editPickerFocusTile}"]`);
                if (targetBtn && !targetBtn.disabled) {
                  ev.preventDefault();
                  state.editPickerFocusTile = null;
                  targetBtn.click();
                  return;
                }
              }
            }
          }
          if (isEmbedQuiz && !state.quizRevealed) {
            if (ev.key === ' ' || ev.key === 'Enter') {
              ev.preventDefault();
              document.getElementById('rv-quiz-reveal')?.click();
            } else if (ev.key === 'r' || ev.key === 'R') {
              const rtBtn = root.querySelector('[data-quiz-riichi-toggle]');
              if (rtBtn) {
                ev.preventDefault();
                rtBtn.click();
              }
            }
            return;
          }
          if (isEmbedQuiz && state.quizRevealed) {
            if (ev.key === 'Enter' || ev.key === 'n' || ev.key === 'N') {
              ev.preventDefault();
              if (typeof opts.onNext === 'function') opts.onNext();
            } else if (ev.key === 'm' || ev.key === 'M') {
              ev.preventDefault();
              document.getElementById('rv-bm-btn')?.click();
            }
            return;
          }
          if (ev.key === 'ArrowRight') {
            ev.preventDefault();
            if (ev.shiftKey) jumpBlunder(1);
            else stepEvent(1);
          } else if (ev.key === 'ArrowLeft') {
            ev.preventDefault();
            if (ev.shiftKey) jumpBlunder(-1);
            else stepEvent(-1);
          } else if (ev.key === 'ArrowDown') {
            ev.preventDefault();
            if (ev.shiftKey) jumpBlunder(1);
            else stepTurn(1);
          } else if (ev.key === 'ArrowUp') {
            ev.preventDefault();
            if (ev.shiftKey) jumpBlunder(-1);
            else stepTurn(-1);
          } else if (ev.key === '[') {
            ev.preventDefault();
            stepRound(-1);
          } else if (ev.key === ']') {
            ev.preventDefault();
            stepRound(1);
          } else if ((ev.key === 'q' || ev.key === 'Q') && !isEmbedQuiz) {
            ev.preventDefault();
            toggleReviewQuizMode(!state.quizMode);
          } else if ((ev.key === ' ' || ev.key === 'Enter') && state.showGameSummary) {
            ev.preventDefault();
            closeGameSummary();
          } else if ((ev.key === ' ' || ev.key === 'Enter') && state.showRoundResult) {
            ev.preventDefault();
            continueFromRoundResult();
          } else if ((ev.key === ' ' || ev.key === 'Enter') && state.quizMode && !state.quizRevealed) {
            ev.preventDefault();
            state.quizRevealed = true;
            render();
          } else if (ev.key === 'm' || ev.key === 'M') {
            ev.preventDefault();
            document.getElementById('rv-bm-btn')?.click();
          } else if (ev.key >= '1' && ev.key <= String(pnum)) {
            const ns = Number(ev.key) - 1;
            if (ns !== state.seat) {
              switchSeatKeepingStep(ns);
              syncUrl();
              render();
            }
          }
        };
        window.addEventListener('keydown', keyHandler);
        render();
      } catch (err) {
        clearLoadingTimers();
        root.innerHTML = `<div class="state-box rv-err-box"><button type="button" class="rv-back-btn is-card" id="rv-err-back-btn" title="${esc(vtx.backPrev)}" aria-label="${esc(vtx.backPrev)}"><svg class="rv-back-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5"/><polyline points="12 19 5 12 12 5"/></svg></button><span>${esc(err.message)}</span></div>`;
        document.getElementById('rv-err-back-btn')?.addEventListener('click', () => {
          if (typeof goBack === 'function') goBack('');
          else window.history.back();
        });
      }
    }

    return {
      loadReviewViewer,
      prefetchReview,
      detachKeyHandler: detachHandlers,
    };
  }

  window.HoloPortal.viewer = {
    createViewerModule,
  };
})();
