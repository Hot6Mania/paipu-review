(() => {
  window.HoloPortal = window.HoloPortal || {};

  // ------------------------------------------------------------------
  // Shared Mahjong Tile & AI Action Renderers
  // ------------------------------------------------------------------
  function escText(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[c]);
  }

  const HONOR_LABEL = {
    E: '東',
    S: '南',
    W: '西',
    N: '北',
    P: '白',
    F: '發',
    C: '中',
  };
  const SUIT_CHAR = { m: '萬', p: '筒', s: '索' };

  function ratingTierClass(rating) {
    if (rating === null || rating === undefined || Number.isNaN(Number(rating))) return '';
    const r = Number(rating);
    if (r >= 90) return 'tier-s';
    if (r >= 82) return 'tier-a';
    if (r >= 74) return 'tier-b';
    return 'tier-c';
  }

  const GRADE_CLS_MAP = {
    'S+': 'grade-sp',
    S: 'grade-s',
    'S-': 'grade-sm',
    A: 'grade-a',
    B: 'grade-b',
    C: 'grade-c',
    D: 'grade-d',
  };

  function gradeClassOf(grade) {
    const g = String(grade || '').trim();
    return Object.hasOwn(GRADE_CLS_MAP, g) ? { grade: g, cls: GRADE_CLS_MAP[g] } : null;
  }

  function renderGradeBadge(grade, { size = 'sm', empty = '' } = {}) {
    const g = gradeClassOf(grade);
    if (!g) return empty ? `<span class="muted">${escText(empty)}</span>` : '';
    if (!['xs', 'sm', 'md', 'lg'].includes(size)) size = 'sm';
    return `<span class="ai-grade-badge ${g.cls} is-${size}" data-grade="${g.grade}">${g.grade}</span>`;
  }

  // Lightweight global floating tooltip explaining AI Grade (S+ ~ D) on hover
  (function initGradeTooltip() {
    if (typeof document === 'undefined' || window.__holoGradeTipInit) return;
    window.__holoGradeTipInit = true;

    const ORDER = ['S+', 'S', 'S-', 'A', 'B', 'C', 'D'];
    const COPY = {
      ko: {
        title: 'AI 종합 등급 기준',
        desc: {
          'S+': '최상위 · 완벽에 가까운 판단',
          S: '최우수 · 매우 높은 정확도',
          'S-': '우수 · 안정적인 상위권 내용',
          A: '양호 · 실수가 적은 탄탄한 내용',
          B: '보통 · 평균 수준 (일부 악수)',
          C: '아쉬움 · 악수·손실 빈도 높음',
          D: '주의 · 대악수·치명적 실수 다수',
        },
        basis: 'AI 레이팅·일치율에 누적 손실과 악수·대악수·치명적 실수(방총 등)를 종합 반영한 절대 평가 등급입니다.',
        note: '상대평가가 아닌 고정 기준이며, AI 평가 판단이 10회 이상인 대국부터 부여됩니다.',
      },
      ja: {
        title: 'AI 総合ランク基準',
        desc: {
          'S+': '最高峰 · 完璧に近い打牌',
          S: '最優秀 · 非常に高い精度',
          'S-': '優秀 · 安定した上位内容',
          A: '良好 · ミスの少ない堅実な打牌',
          B: '標準 · 平均レベル（一部悪手あり）',
          C: 'やや不安定 · 悪手・損失が多め',
          D: '要改善 · 大悪手・致命的ミス多数',
        },
        basis: 'AIレーティング・一致率に累積損失と悪手・大悪手・致命的ミスを総合反映した絶対評価ランクです。',
        note: '相対評価ではない固定基準で、AI評価対象が10判断以上ある対局から付与されます。',
      },
      en: {
        title: 'AI Grade Scale',
        desc: {
          'S+': 'Elite · Near-flawless play',
          S: 'Outstanding · Very high accuracy',
          'S-': 'Strong · Consistent top-tier play',
          A: 'Solid · Clean with few mistakes',
          B: 'Average · Some avoidable mistakes',
          C: 'Below Avg · Frequent blunders/loss',
          D: 'Rough · Multiple major blunders',
        },
        basis: 'Fixed absolute grade combining AI rating, match rate, cumulative loss, and bad/major/critical blunder penalties.',
        note: 'Fixed absolute thresholds (not relative ranking); awarded to games with 10+ evaluated decisions.',
      },
      'zh-tw': {
        title: 'AI 綜合等級標準',
        desc: {
          'S+': '頂尖 · 近乎完美的打牌判斷',
          S: '極佳 · 極高準確度',
          'S-': '優秀 · 穩定的高水準表現',
          A: '良好 · 失誤少且紮實的內容',
          B: '普通 · 平均水準（含少數惡手）',
          C: '偏弱 · 惡手與損失頻率偏高',
          D: '需改善 · 大惡手與致命失誤偏多',
        },
        basis: '綜合 AI 評分、一致率、累積損失，以及惡手、大惡手、致命惡手（如放銃等）所計算的絕對評分等級。',
        note: '採用固定絕對標準而非相對排名，AI 評估達 10 次以上判斷的對局即會賦予等級。',
      },
    };

    let tipEl = null;
    let activeTarget = null;

    const detectLang = () => {
      const norm = (raw) => {
        const s = String(raw || '').trim().toLowerCase().replace(/_/g, '-');
        if (s === 'zh-tw' || s === 'zh-hant' || s.startsWith('zh-hant-') || s === 'zh-hk' || s === 'zh-mo' || s === 'zh') {
          return 'zh-tw';
        }
        const p2 = s.slice(0, 2);
        return COPY[p2] ? p2 : '';
      };
      const m = /^\/(ko|ja|en|zh-tw|zh-hant|zh-hk|zh-mo|zh)(?:\/|$)/i.exec(window.location.pathname || '');
      if (m) {
        const hit = norm(m[1]);
        if (hit) return hit;
      }
      return norm(document.documentElement.lang || 'ko') || 'ko';
    };

    const ensureEl = () => {
      if (tipEl && document.body.contains(tipEl)) return tipEl;
      tipEl = document.createElement('div');
      tipEl.id = 'ai-grade-tooltip';
      tipEl.className = 'ai-grade-tip';
      tipEl.setAttribute('role', 'tooltip');
      document.body.appendChild(tipEl);
      return tipEl;
    };

    const hide = () => {
      activeTarget = null;
      if (tipEl) tipEl.classList.remove('is-open');
    };

    const showFor = (el) => {
      const grade = el.getAttribute('data-grade') || '';
      const gInfo = gradeClassOf(grade);
      if (!gInfo) return;
      const modelTip = document.getElementById('rv-model-tip-pop');
      if (modelTip) modelTip.classList.remove('is-open');
      activeTarget = el;
      const lang = detectLang();
      const c = COPY[lang] || COPY.ko;
      const box = ensureEl();

      const scaleHtml = ORDER.map((lbl) => {
        const cls = GRADE_CLS_MAP[lbl] || '';
        const isCur = lbl === gInfo.grade;
        return `<span class="ai-grade-badge ${cls} is-xs${isCur ? ' is-tip-cur' : ' is-tip-dim'}">${lbl}</span>`;
      }).join('');

      box.innerHTML = `
        <div class="ai-grade-tip-head">
          <span class="ai-grade-badge ${gInfo.cls} is-sm">${gInfo.grade}</span>
          <div class="ai-grade-tip-titles">
            <strong>${c.title}</strong>
            <span>${c.desc[gInfo.grade] || ''}</span>
          </div>
        </div>
        <div class="ai-grade-tip-scale">${scaleHtml}</div>
        <div class="ai-grade-tip-body">${c.basis}</div>
        <div class="ai-grade-tip-note">${c.note}</div>
      `;

      box.classList.add('is-open');
      const rect = el.getBoundingClientRect();
      const bw = box.offsetWidth || 260;
      const bh = box.offsetHeight || 110;
      const vw = window.innerWidth || 1024;
      const vh = window.innerHeight || 768;

      let left = rect.left + rect.width / 2 - bw / 2;
      left = Math.max(10, Math.min(vw - bw - 10, left));
      let top = rect.top - bh - 9;
      if (top < 10) {
        top = Math.min(vh - bh - 10, rect.bottom + 9);
      }
      box.style.left = `${Math.round(left)}px`;
      box.style.top = `${Math.round(top)}px`;
    };

    document.addEventListener('mouseover', (ev) => {
      const target = ev.target && ev.target.closest ? ev.target.closest('.ai-grade-badge[data-grade], .ai-grade-chip[data-grade]') : null;
      if (target) {
        if (target !== activeTarget) showFor(target);
      } else if (activeTarget) {
        hide();
      }
    });
    document.addEventListener('mouseout', (ev) => {
      if (!activeTarget) return;
      const rel = ev.relatedTarget && ev.relatedTarget.closest
        ? ev.relatedTarget.closest('.ai-grade-badge[data-grade], .ai-grade-chip[data-grade]')
        : null;
      if (!rel || rel !== activeTarget) hide();
    });
    window.addEventListener('scroll', hide, { passive: true, capture: true });
    window.addEventListener('resize', hide, { passive: true });
  })();

  function severitySymbol(sev) {
    if (sev === 'critical' || sev === 'major') return '??';
    if (sev === 'bad') return '?';
    if (sev === 'minor') return '?!';
    return '';
  }

  const EXTRA_4P_MODELS = new Set(['orca', 'neptune', 'kraken']);
  const MIAI_4P_MODELS = new Set(['miai-b', 'miai-a', 'miai-c', 'miai-h']);
  const MIAI_3P_MODELS = new Set(['miai-3p-b', 'miai-3p-a', 'miai-3p-c']);
  const MIAI_MODELS = new Set([...MIAI_4P_MODELS, ...MIAI_3P_MODELS]);

  function isExtraModel(ver) {
    const low = String(ver || '').trim().toLowerCase();
    return EXTRA_4P_MODELS.has(low) || low.startsWith('pxr');
  }

  function isMiaiModel(ver) {
    const low = String(ver || '').trim().toLowerCase();
    return MIAI_MODELS.has(low) || low.startsWith('miai-');
  }

  function isProbModelVer(ver) {
    const low = String(ver || '').trim().toLowerCase();
    return low === 'holo-2' || low === 'alpha-2' || isExtraModel(low) || isMiaiModel(low);
  }

  function shortModelLabel(ver, { compact = false } = {}) {
    const raw = String(ver || '').trim();
    if (!raw) return '';
    const low = raw.toLowerCase();
    if (low === 'holo-2' || low === 'alpha-2') {
      return 'alpha-2';
    }
    if (low.startsWith('pxr')) {
      return 'PxR';
    }
    if (low === 'orca') return 'Orca';
    if (low === 'neptune') return 'Neptune';
    if (low === 'kraken') return 'Kraken';
    if (low === 'miai-b' || low === 'miai-3p-b') return 'Miai B';
    if (low === 'miai-a' || low === 'miai-3p-a') return 'Miai A';
    if (low === 'miai-c' || low === 'miai-3p-c') return 'Miai C';
    if (low === 'miai-h') return 'Miai H';
    if (low === 'epsilon-prism-v4-balance' || low === 'epsilon-prism-v4.0-balance') {
      return compact ? 'P4B' : 'Prism v4 BAL';
    }
    if (low === 'epsilon-prism-v4-attack' || low === 'epsilon-prism-v4.0-attack') {
      return compact ? 'P4A' : 'Prism v4 ATK';
    }
    if (low === 'epsilon-prism-v4-defence' || low === 'epsilon-prism-v4.0-defence' || low === 'epsilon-prism-v4-defense' || low === 'epsilon-prism-v4.0-defense') {
      return compact ? 'P4D' : 'Prism v4 DEF';
    }
    if (low.startsWith('epsilon-prism-3p')) {
      return compact ? 'Pr' : 'Prism 3P';
    }
    if (low.startsWith('epsilon-prism') || low === 'prism') {
      return compact ? 'P3' : 'Prism v3';
    }
    return raw
      .replace(/^epsilon-prism-3p-/i, 'Epsilon Prism ')
      .replace(/^epsilon-prism-/i, 'Epsilon Prism ')
      .replace(/^epsilon-/i, 'Epsilon ');
  }

  function renderModelPill(ver, { compact = false } = {}) {
    const lbl = shortModelLabel(ver, { compact });
    if (!lbl) return '';
    const low = String(ver || '').trim().toLowerCase();
    const isHolo2 = low === 'holo-2' || low === 'alpha-2';
    const isMiai = isMiaiModel(low);
    const isPxr = low.startsWith('pxr');
    const extraCls = isPxr
      ? ' is-extra is-pxr'
      : (EXTRA_4P_MODELS.has(low)
        ? ` is-extra is-${low}`
        : (MIAI_MODELS.has(low) ? ` is-miai is-${low}` : isMiai ? ' is-miai' : ''));
    const cls = `${compact ? 'ai-model-badge' : 'ai-pill'}${isHolo2 ? ' is-holo2' : ''}${extraCls}`;
    const tipTitle = isHolo2 ? 'alpha-2' : ((isExtraModel(low) || isMiai) ? lbl : String(ver || ''));
    return `<span class="${cls}" title="${escText(tipTitle)}">${escText(lbl)}</span>`;
  }

  const UTILITY_SPAN_4P = 5 / 3;
  const UTILITY_SPAN_3P = 2.0;
  const HOLO2_NORM_SCALE = 0.00063;

  function toNormLoss(evLoss, { mode = '4p', modelVersion = '', metricType = '' } = {}) {
    if (evLoss === null || evLoss === undefined || Number.isNaN(Number(evLoss))) return null;
    const v = Math.max(0, Number(evLoss));
    const isProb = metricType === 'prob' || isProbModelVer(modelVersion);
    if (isProb) return v * HOLO2_NORM_SCALE;
    const span = mode === '3p' ? UTILITY_SPAN_3P : UTILITY_SPAN_4P;
    return v / span;
  }

  function unifiedLossScore(normLoss, evLoss, opts = {}) {
    if (normLoss !== null && normLoss !== undefined && !Number.isNaN(Number(normLoss))) {
      return Math.max(0, Number(normLoss)) * 1000;
    }
    const nl = toNormLoss(evLoss, opts);
    return nl != null ? nl * 1000 : null;
  }

  function fmtMoveLoss(normLoss, evLoss, opts = {}) {
    const s = unifiedLossScore(normLoss, evLoss, opts);
    if (s == null) return '-';
    if (s < 0.05) return '0.0';
    return `-${s.toFixed(1)}`;
  }

  function fmtRawEvLoss(evLoss) {
    if (evLoss === null || evLoss === undefined || Number.isNaN(Number(evLoss))) return '';
    const v = Math.max(0, Number(evLoss));
    if (v < 0.0005) return '';
    return `-${v.toFixed(3)}`;
  }

  function fmtMoveLossDual(normLoss, evLoss, opts = {}) {
    const base = fmtMoveLoss(normLoss, evLoss, opts);
    const isProb = opts.metricType === 'prob' || isProbModelVer(opts.modelVersion);
    if (isProb || base === '-' || base === '0.0') return base;
    const raw = fmtRawEvLoss(evLoss);
    return raw ? `${base} (${raw})` : base;
  }

  function fmtAvgLoss(avgNormLoss, avgEvLoss, opts = {}) {
    const s = unifiedLossScore(avgNormLoss, avgEvLoss, opts);
    if (s == null) return '-';
    return s.toFixed(2);
  }

  function renderRatingPill(rating, { empty = '-' } = {}) {
    if (rating === null || rating === undefined || Number.isNaN(Number(rating))) {
      return `<span class="muted">${empty}</span>`;
    }
    const r = Number(rating);
    return `<span class="ai-pill ${ratingTierClass(r)}">${r.toFixed(1)}</span>`;
  }

  function severityLabel(sev, lang = 'ko') {
    const map = {
      ko: { match: '일치', minor: '부정확', bad: '악수', major: '대악수', critical: '대악수' },
      ja: { match: '一致', minor: '不正確', bad: '悪手', major: '大悪手', critical: '大悪手' },
      en: { match: 'Match', minor: 'Inaccuracy', bad: 'Bad', major: 'Blunder', critical: 'Critical' },
      'zh-tw': { match: '一致', minor: '不精確', bad: '惡手', major: '大惡手', critical: '致命惡手' },
    };
    const m = map[lang] || map.ko;
    return m[sev] || sev || '-';
  }

  function categoryLabel(cat, lang = 'ko') {
    const map = {
      ko: { discard: '타패', call: '울기', riichi: '리치', kita: '북빼기', agari: '화료' },
      ja: { discard: '打牌', call: '鳴き', riichi: '立直', kita: '北抜き', agari: '和了' },
      en: { discard: 'Discard', call: 'Call', riichi: 'Riichi', kita: 'Kita', agari: 'Agari' },
      'zh-tw': { discard: '切牌', call: '副露', riichi: '立直', kita: '拔北', agari: '和牌' },
    };
    const m = map[lang] || map.ko;
    return m[cat] || cat || '-';
  }

  function tendencyLabel(t, kind, lang = 'ko') {
    const maps = {
      ko: {
        call: { aggressive: '적극 후로', balanced: '균형', conservative: '멘젠 선호', neutral: '-' },
        riichi: { aggressive: '적극 리치', balanced: '균형', conservative: '다마 선호', neutral: '-' },
      },
      ja: {
        call: { aggressive: '鳴き寄り', balanced: '均衡', conservative: '門前寄り', neutral: '-' },
        riichi: { aggressive: '立直寄り', balanced: '均衡', conservative: 'ダマ寄り', neutral: '-' },
      },
      en: {
        call: { aggressive: 'Call-heavy', balanced: 'Balanced', conservative: 'Menzen-heavy', neutral: '-' },
        riichi: { aggressive: 'Riichi-heavy', balanced: 'Balanced', conservative: 'Dama-heavy', neutral: '-' },
      },
      'zh-tw': {
        call: { aggressive: '積極副露', balanced: '均衡', conservative: '偏向門清', neutral: '-' },
        riichi: { aggressive: '積極立直', balanced: '均衡', conservative: '偏向默聽', neutral: '-' },
      },
    };
    return ((maps[lang] || maps.ko)[kind] || {})[t] || '-';
  }

  function renderTile(rawCode, opts = {}) {
    if (window.HoloPortal.tiles && window.HoloPortal.tiles.renderTileElement) {
      return window.HoloPortal.tiles.renderTileElement(rawCode, opts);
    }
    const { size = '', isBest = false, isActual = false, isRiichi = false, isTsumogiri = false, clickable = false, dataAttr = '' } = opts;
    const code = String(rawCode || '').trim();
    if (!code) return '';
    const cls = ['mj-tile'];
    if (size) cls.push(size);
    if (isBest) cls.push('is-best');
    if (isActual) cls.push('is-actual');
    if (isRiichi) cls.push('is-riichi');
    if (isTsumogiri) cls.push('is-tsumogiri');
    if (clickable) cls.push('is-clickable');

    if (Object.hasOwn(HONOR_LABEL, code)) {
      cls.push('suit-z', `tile-${code}`);
      const hTitle = (window.HoloPortal.tiles && window.HoloPortal.tiles.formatTileLabel)
        ? window.HoloPortal.tiles.formatTileLabel(code)
        : ({ E: 'E', S: 'S', W: 'W', N: 'N', P: 'Wh', F: 'G', C: 'R' }[code] || code);
      return `<span class="${cls.join(' ')}" ${dataAttr} title="${hTitle}"><span class="mj-num">${HONOR_LABEL[code]}</span></span>`;
    }
    const m = /^([1-9])([mps])(r?)$/.exec(code);
    if (m) {
      const num = m[1];
      const suit = m[2];
      const isRed = m[3] === 'r';
      cls.push(`suit-${suit}`);
      if (isRed) cls.push('is-red');
      return `<span class="${cls.join(' ')}" ${dataAttr} title="${code}"><span class="mj-num">${isRed ? '0' : num}</span><span class="mj-suit">${SUIT_CHAR[suit]}</span></span>`;
    }
    return `<span class="ai-pill" ${dataAttr}>${escText(code)}</span>`;
  }

  function normActTileCode(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (s === '5mr') return '0m';
    if (s === '5pr') return '0p';
    if (s === '5sr') return '0s';
    return s;
  }

  function actTileBaseCode(raw) {
    const n = normActTileCode(raw);
    if (n === '0m') return '5m';
    if (n === '0p') return '5p';
    if (n === '0s') return '5s';
    return n;
  }

  function parseActNumSuit(raw) {
    const b = actTileBaseCode(raw);
    const m = /^([1-9])([mps])$/.exec(b);
    return m ? { num: Number(m[1]), suit: m[2] } : null;
  }

  function extractActTileList(rest) {
    const clean = String(rest || '')
      .replace(/5mr/g, '0m')
      .replace(/5pr/g, '0p')
      .replace(/5sr/g, '0s');
    return clean.match(/(?:[0-9][mps]|[ESWNPFC])/g) || [];
  }

  function renderActionMeldBlock(actionStr, { size = 'sm', triggerPai = '', sidePos = 'left', title = '' } = {}) {
    const raw = String(actionStr || '').trim();
    if (!raw) return '';
    const colonIdx = raw.indexOf(':');
    const prefix = (colonIdx >= 0 ? raw.slice(0, colonIdx) : raw).trim().toLowerCase();
    const rest = colonIdx >= 0 ? raw.slice(colonIdx + 1) : '';
    if (prefix !== 'chi' && prefix !== 'pon' && prefix !== 'daiminkan' && prefix !== 'kan' && prefix !== 'kakan' && prefix !== 'ankan') {
      return '';
    }
    const tiles = extractActTileList(rest);
    const trig = normActTileCode(triggerPai);
    const titleAttr = title ? ` title="${escText(title)}"` : '';

    if (prefix === 'chi') {
      if (tiles.length < 2) return '';
      let called = trig;
      let upright = tiles.slice();
      if (tiles.length >= 3) {
        if (called) {
          let matchIdx = upright.findIndex((t) => t === called);
          if (matchIdx < 0) matchIdx = upright.findIndex((t) => actTileBaseCode(t) === actTileBaseCode(called));
          if (matchIdx >= 0) {
            called = upright[matchIdx];
            upright.splice(matchIdx, 1);
          } else {
            called = upright.shift();
          }
        } else {
          called = upright.shift();
        }
      } else if (!called && upright.length === 2) {
        const a = parseActNumSuit(upright[0]);
        const b = parseActNumSuit(upright[1]);
        if (a && b && a.suit === b.suit && Math.abs(a.num - b.num) === 2) {
          called = `${Math.min(a.num, b.num) + 1}${a.suit}`;
        }
      }
      upright.sort((x, y) => {
        const ax = parseActNumSuit(x);
        const ay = parseActNumSuit(y);
        return (ax ? ax.num : 99) - (ay ? ay.num : 99);
      });
      if (!called) {
        return `<span class="rv-meld-group rv-act-meld" data-meld-type="chi"${titleAttr}>${upright.map((t) => renderTile(t, { size })).join('')}</span>`;
      }
      // Chi is always called from Kamicha (left): e.g. 5_46 = [5 sideways][4][6]
      return `<span class="rv-meld-group rv-act-meld" data-meld-type="chi"${titleAttr}>${renderTile(called, { size, isSide: true })}${upright.slice(0, 2).map((t) => renderTile(t, { size })).join('')}</span>`;
    }

    if (prefix === 'pon') {
      const base = tiles.length ? actTileBaseCode(tiles[0]) : (trig ? actTileBaseCode(trig) : '');
      if (!base) return '';
      const called = (trig && actTileBaseCode(trig) === base) ? trig : (tiles[0] || base);
      let upright = [];
      if (tiles.length >= 3) {
        upright = tiles.slice();
        const matchIdx = upright.findIndex((t) => t === called);
        if (matchIdx >= 0) upright.splice(matchIdx, 1);
        else upright.shift();
        upright = upright.slice(0, 2);
      } else if (tiles.length === 2) {
        upright = tiles.slice();
      } else if (tiles.length === 1) {
        upright = [tiles[0], base];
      } else {
        upright = [base, base];
      }
      const sideHtml = renderTile(called, { size, isSide: true });
      const uHtml = upright.map((t) => renderTile(t, { size }));
      const ordered = sidePos === 'right'
        ? [...uHtml, sideHtml]
        : (sidePos === 'mid' ? [uHtml[0], sideHtml, uHtml[1]] : [sideHtml, ...uHtml]);
      return `<span class="rv-meld-group rv-act-meld" data-meld-type="pon"${titleAttr}>${ordered.join('')}</span>`;
    }

    if (prefix === 'daiminkan' || prefix === 'kan') {
      const base = tiles.length ? actTileBaseCode(tiles[0]) : (trig ? actTileBaseCode(trig) : '');
      if (!base) return '';
      const called = (trig && actTileBaseCode(trig) === base) ? trig : (tiles[0] || base);
      let upright = [];
      if (tiles.length >= 4) {
        upright = tiles.slice();
        const matchIdx = upright.findIndex((t) => t === called);
        if (matchIdx >= 0) upright.splice(matchIdx, 1);
        else upright.shift();
        upright = upright.slice(0, 3);
      } else if (tiles.length === 3) {
        upright = tiles.slice();
      } else {
        const akaInTiles = tiles.find((t) => /^0[mps]$/.test(t));
        const calledIsAka = /^0[mps]$/.test(called);
        upright = (akaInTiles && !calledIsAka) ? [akaInTiles, base, base] : [base, base, base];
      }
      const sideHtml = renderTile(called, { size, isSide: true });
      const uHtml = upright.map((t) => renderTile(t, { size }));
      const ordered = sidePos === 'right'
        ? [...uHtml, sideHtml]
        : (sidePos === 'mid' ? [uHtml[0], sideHtml, uHtml[1], uHtml[2]] : [sideHtml, ...uHtml]);
      return `<span class="rv-meld-group rv-act-meld" data-meld-type="daiminkan"${titleAttr}>${ordered.join('')}</span>`;
    }

    if (prefix === 'kakan') {
      const added = tiles[0] || trig;
      if (!added) return '';
      const base = actTileBaseCode(added);
      const called = base;
      const stackHtml = `<span class="rv-kakan-stack">${renderTile(added, { size, isSide: true })}${renderTile(called, { size, isSide: true })}</span>`;
      const u1 = renderTile(base, { size });
      const u2 = renderTile(base, { size });
      const ordered = sidePos === 'right'
        ? [u1, u2, stackHtml]
        : (sidePos === 'mid' ? [u1, stackHtml, u2] : [stackHtml, u1, u2]);
      return `<span class="rv-meld-group rv-act-meld is-kakan" data-meld-type="kakan"${titleAttr}>${ordered.join('')}</span>`;
    }

    if (prefix === 'ankan') {
      const base = tiles.length ? actTileBaseCode(tiles[0]) : '';
      if (!base) return '';
      const akaTile = tiles.find((t) => /^0[mps]$/.test(t)) || '';
      const mid1 = akaTile || base;
      const mid2 = base;
      return `<span class="rv-meld-group rv-act-meld is-ankan" data-meld-type="ankan"${titleAttr}>${renderTile('back', { size })}${renderTile(mid1, { size })}${renderTile(mid2, { size })}${renderTile('back', { size })}</span>`;
    }

    return '';
  }

  function renderActionToken(actionStr, { size = 'sm', lang = 'ko', triggerPai = '', sidePos = 'left' } = {}) {
    const raw = String(actionStr || '').trim();
    if (!raw) return '<span class="muted">-</span>';
    const low = raw.toLowerCase();
    if (low === 'skip' || low === 'pass' || low === 'none') {
      const lbl = lang === 'zh-tw' ? '跳過' : (lang === 'ja' ? 'スルー' : (lang === 'en' ? 'Skip' : '패스'));
      return `<span class="ai-pill">${lbl}</span>`;
    }
    if (low === 'ron') {
      const lbl = lang === 'zh-tw' ? '榮和' : (lang === 'ja' ? 'ロン' : (lang === 'en' ? 'Ron' : '론 화료'));
      return triggerPai
        ? `<span class="ai-inline-row" style="gap:4px;"><span class="ai-pill">${lbl}</span>${renderTile(triggerPai, { size })}</span>`
        : `<span class="ai-pill">${lbl}</span>`;
    }
    if (low === 'tsumo') {
      const lbl = lang === 'zh-tw' ? '自摸' : (lang === 'ja' ? 'ツモ' : (lang === 'en' ? 'Tsumo' : '쯔모 화료'));
      return `<span class="ai-pill">${lbl}</span>`;
    }
    if (low === 'kyushu') {
      const lbl = lang === 'zh-tw' ? '九種九牌' : (lang === 'ja' ? '九種九牌' : (lang === 'en' ? '9 Terminals' : '구종구패'));
      return `<span class="ai-pill">${lbl}</span>`;
    }
    if (low === 'riichi' || low === 'reach') {
      const lbl = lang === 'zh-tw' ? '立直' : (lang === 'ja' ? '立直' : (lang === 'en' ? 'Riichi' : '리치'));
      return `<span class="ai-pill">${lbl}</span>`;
    }
    if (low === 'kita' || low === 'nukidora' || low === 'nukidora:n') {
      const lbl = lang === 'zh-tw' ? '拔北' : (lang === 'ja' ? '北抜き' : (lang === 'en' ? 'Kita' : '북빼기'));
      return `<span class="row-gap" style="gap:4px;"><span class="ai-pill">${lbl}</span>${renderTile('N', { size })}</span>`;
    }
    const pMap = {
      ko: { riichi: '리치', chi: '치', pon: '퐁', kan: '깡', ankan: '안깡', kakan: '소명깡', daiminkan: '대명깡', nukidora: '북빼기' },
      ja: { riichi: '立直', chi: 'チー', pon: 'ポン', kan: 'カン', ankan: '暗槓', kakan: '加槓', daiminkan: '大明槓', nukidora: '北抜き' },
      en: { riichi: 'Riichi', chi: 'Chi', pon: 'Pon', kan: 'Kan', ankan: 'Ankan', kakan: 'Kakan', daiminkan: 'Daiminkan', nukidora: 'Kita' },
      'zh-tw': { riichi: '立直', chi: '吃', pon: '碰', kan: '槓', ankan: '暗槓', kakan: '加槓', daiminkan: '大明槓', nukidora: '拔北' },
    };
    const labels = Object.hasOwn(pMap, lang) ? pMap[lang] : pMap.ko;
    const prefixKey = (raw.includes(':') ? raw.split(':', 2)[0] : raw).trim().toLowerCase();
    const lbl = Object.hasOwn(labels, prefixKey) ? labels[prefixKey] : prefixKey;
    const meldHtml = renderActionMeldBlock(raw, { size, triggerPai, sidePos, title: lbl });
    if (meldHtml) return meldHtml;

    if (raw.includes(':')) {
      const [, rest] = raw.split(':', 2);
      let tileHtml = '';
      if (rest) {
        const cleanRest = rest.replace(/5mr/g, '0m').replace(/5pr/g, '0p').replace(/5sr/g, '0s');
        const tokens = cleanRest.match(/(?:[0-9][mps]|[ESWNPFC])/g);
        if (tokens && tokens.length <= 4 && tokens.join('') === cleanRest) {
          tileHtml = `<span class="ai-inline-row" style="gap:2px;">${tokens.map((tk) => renderTile(tk, { size })).join('')}</span>`;
        } else {
          tileHtml = `<code>${escText(cleanRest)}</code>`;
        }
      }
      return `<span class="ai-inline-row" style="gap:4px;"><span class="ai-pill">${escText(lbl)}</span>${tileHtml}</span>`;
    }
    const normRaw = raw.replace(/5mr/g, '0m').replace(/5pr/g, '0p').replace(/5sr/g, '0s');
    if (Object.hasOwn(HONOR_LABEL, normRaw) || /^[0-9][mps]$/.test(normRaw)) {
      return renderTile(normRaw, { size });
    }
    return `<span class="ai-pill">${escText(normRaw)}</span>`;
  }

  const TILE_SORT_ORDER = (() => {
    const m = {};
    for (let i = 1; i <= 9; i++) {
      m[`${i}m`] = i;
      m[`${i}p`] = 10 + i;
      m[`${i}s`] = 20 + i;
    }
    m['0m'] = 5.5; m['5mr'] = 5.5;
    m['0p'] = 15.5; m['5pr'] = 15.5;
    m['0s'] = 25.5; m['5sr'] = 25.5;
    m.E = 31; m.S = 32; m.W = 33; m.N = 34; m.P = 35; m.F = 36; m.C = 37;
    return m;
  })();

  function normHandTile(code) {
    const s = String(code || '').trim();
    if (s === '5mr') return '0m';
    if (s === '5pr') return '0p';
    if (s === '5sr') return '0s';
    return s;
  }

  function tileSortRank(code) {
    const n = normHandTile(code);
    return TILE_SORT_ORDER[n] !== undefined ? TILE_SORT_ORDER[n] : 99;
  }

  function renderMiniHand(ctxObj, { best = '', actual = '', size = 'xs', actualTsumogiri = null, bestTsumogiri = null } = {}) {
    if (!ctxObj || !Array.isArray(ctxObj.hand) || !ctxObj.hand.length) return '';
    const rawHand = ctxObj.hand.filter((t) => Boolean(String(t || '').trim()));
    if (!rawHand.length) return '';

    const rawAct = String(actual || '').trim();
    const rawBest = String(best || '').trim();
    const cleanAct = normHandTile(rawAct.includes(':') ? rawAct.split(':')[1] : rawAct);
    const cleanBest = normHandTile(rawBest.includes(':') ? rawBest.split(':')[1] : rawBest);

    // Split drawn tile (쯔모패) only when hand has 3k+2 tiles (14, 11, 8, 5, 2)
    let mainTiles = [...rawHand];
    let drawnTile = null;
    if (rawHand.length >= 2 && rawHand.length % 3 === 2) {
      const hasDrawnKey = Object.prototype.hasOwnProperty.call(ctxObj, 'drawn');
      if (hasDrawnKey && ctxObj.drawn) {
        const targetDrawn = normHandTile(ctxObj.drawn);
        let drawnIdx = -1;
        for (let i = rawHand.length - 1; i >= 0; i--) {
          if (normHandTile(rawHand[i]) === targetDrawn) {
            drawnIdx = i;
            break;
          }
        }
        if (drawnIdx >= 0) {
          drawnTile = rawHand[drawnIdx];
          mainTiles.splice(drawnIdx, 1);
        } else {
          drawnTile = mainTiles.pop();
        }
      } else if ((!hasDrawnKey || rawHand.length === 14) && !ctxObj.trigger_pai) {
        // 14-tile hand always has a drawn tile (last appended tile in MJAI replay)
        drawnTile = mainTiles.pop();
      }
    }

    mainTiles.sort((a, b) => tileSortRank(a) - tileSortRank(b));

    let markedAct = false;
    let markedBest = false;
    const isTsumogiri = typeof actualTsumogiri === 'boolean'
      ? actualTsumogiri
      : (typeof ctxObj.actual_tsumogiri === 'boolean' ? ctxObj.actual_tsumogiri : Boolean(ctxObj.is_tsumogiri));
    const isBestTsumogiri = typeof bestTsumogiri === 'boolean'
      ? bestTsumogiri
      : (typeof ctxObj.best_tsumogiri === 'boolean' ? ctxObj.best_tsumogiri : null);
    let drawnIsAct = false;
    if (isTsumogiri && drawnTile && cleanAct && normHandTile(drawnTile) === cleanAct) {
      drawnIsAct = true;
      markedAct = true;
    }
    let drawnIsBest = false;
    if (isBestTsumogiri === true && drawnTile && cleanBest && normHandTile(drawnTile) === cleanBest) {
      drawnIsBest = true;
      markedBest = true;
    }

    const renderOne = (t, { forceActual = false, forceBest = false } = {}) => {
      const nt = normHandTile(t);
      const isA = forceActual || (!markedAct && Boolean(cleanAct) && nt === cleanAct);
      const isB = forceBest || (!markedBest && Boolean(cleanBest) && nt === cleanBest);
      if (isA) markedAct = true;
      if (isB) markedBest = true;
      return renderTile(t, { size, isActual: isA, isBest: isB });
    };

    const parts = mainTiles.map((t) => renderOne(t));

    // Open melds (후로패: chi/pon/daiminkan/ankan/kakan) & 3P kita (북빼기)
    const meldGroups = [];
    const rawMelds = Array.isArray(ctxObj.melds) ? ctxObj.melds : [];
    rawMelds.forEach((m) => {
      let mType = '';
      let mTiles = [];
      let calledTile = '';
      let consumedTiles = [];
      let addedTile = '';
      let sidePos = 'left';
      if (Array.isArray(m)) {
        mTiles = m.filter((t) => Boolean(String(t || '').trim()));
      } else if (m && typeof m === 'object') {
        mType = String(m.type || '').toLowerCase();
        calledTile = String(m.called || '').trim();
        addedTile = String(m.added || '').trim();
        sidePos = String(m.side_pos || m.sidePos || (mType === 'chi' ? 'left' : 'left')).toLowerCase();
        if (Array.isArray(m.consumed) && m.consumed.length) {
          consumedTiles = m.consumed.filter((t) => Boolean(String(t || '').trim()));
        }
        if (Array.isArray(m.tiles) && m.tiles.length) {
          mTiles = m.tiles.filter((t) => Boolean(String(t || '').trim()));
        } else {
          mTiles = [calledTile, ...consumedTiles, addedTile].filter((t) => Boolean(String(t || '').trim()));
        }
      }
      if (!mTiles.length) return;

      let grpHtml = '';
      if (mType === 'ankan' && mTiles.length === 4) {
        const sortedAnkan = [...mTiles].sort((a, b) => tileSortRank(a) - tileSortRank(b));
        grpHtml = [
          renderTile('back', { size }),
          renderTile(sortedAnkan[1], { size }),
          renderTile(sortedAnkan[2], { size }),
          renderTile('back', { size }),
        ].join('');
      } else if (calledTile) {
        const upSource = consumedTiles.length
          ? consumedTiles
          : (() => {
              const rem = [...mTiles];
              const ci = rem.findIndex((t) => normHandTile(t) === normHandTile(calledTile));
              if (ci >= 0) rem.splice(ci, 1);
              if (addedTile) {
                const ai = rem.findIndex((t) => normHandTile(t) === normHandTile(addedTile));
                if (ai >= 0) rem.splice(ai, 1);
              }
              return rem;
            })();
        const upTiles = [...upSource]
          .sort((a, b) => tileSortRank(a) - tileSortRank(b))
          .map((t) => renderTile(t, { size }));
        const sidePart = mType === 'kakan' && addedTile
          ? `<span class="rv-kakan-stack">${renderTile(addedTile, { size, isSide: true })}${renderTile(calledTile, { size, isSide: true })}</span>`
          : renderTile(calledTile, { size, isSide: true });
        let ordered = [];
        if (sidePos === 'right') {
          ordered = [...upTiles, sidePart];
        } else if (sidePos === 'mid') {
          ordered = upTiles.length >= 2 ? [upTiles[0], sidePart, ...upTiles.slice(1)] : [sidePart, ...upTiles];
        } else {
          ordered = [sidePart, ...upTiles];
        }
        grpHtml = ordered.join('');
      } else {
        const sortedMeld = [...mTiles].sort((a, b) => tileSortRank(a) - tileSortRank(b));
        grpHtml = sortedMeld.map((t) => renderTile(t, { size })).join('');
      }
      meldGroups.push(`<span class="mj-meld-grp${mType ? ` is-${mType}` : ''}">${grpHtml}</span>`);
    });

    const kitaCnt = Number(ctxObj.kita || 0);
    if (kitaCnt > 0) {
      const kitaHtml = Array.from({ length: Math.min(4, kitaCnt) }, () => renderTile('N', { size })).join('');
      meldGroups.push(`<span class="mj-meld-grp is-kita">${kitaHtml}</span>`);
    }

    if (drawnTile) {
      parts.push('<span class="mj-drawn-gap" aria-hidden="true"></span>');
      parts.push(renderOne(drawnTile, { forceActual: drawnIsAct, forceBest: drawnIsBest }));
    }

    const concealedHtml = `<span class="mj-concealed-wrap">${parts.join('')}</span>`;
    if (meldGroups.length) {
      return `<div class="mj-hand">${concealedHtml}<span class="mj-melds-wrap">${meldGroups.join('')}</span></div>`;
    }
    return `<div class="mj-hand">${concealedHtml}</div>`;
  }

  function createAiModule(ctx) {
    const {
      root,
      esc,
      fmtPct,
      fmtNum,
      fmtTime,
      fmtRoomGroupName,
      withLangPath,
      syncNavControls,
      syncAiModelUrl,
      navigate,
      bindSpaLinks,
      showToast,
      getCurrentRoute,
      getCurrentLang,
      getCurrentFilters,
      renderDateRangeDropdown,
      bindDateRangeDropdown,
      openBookmarkModal,
    } = ctx;

    const TX = {
      ko: {
        aiTabTitle: 'AI 정밀 복기 통계',
        noReviewedYet: '아직 AI 자동 복기가 완료된 대국이 없습니다. 워커가 대기 큐를 처리하면 자동으로 집계됩니다.',
        queueStatus: (d, t, p) => `복기 진행: ${d}/${t}국 완료 (대기 ${p}국)`,
        rating: '평균 AI 레이팅',
        matchRate: '평균 AI 일치율',
        top3Rate: 'Top-3 일치율',
        badRate: '평균 악수율',
        majorRate: '평균 대악수율',
        avgLoss: '평균 손실',
        blundersPerGame: '국당 악수',
        worstLoss: '최대 손실',
        trendTitle: '최근 30국 AI 레이팅 추이 (클릭 시 복기 뷰어)',
        trendTitleN: (n, isAll) => (isAll ? `전체 ${n}국 AI 레이팅 추이 (클릭 시 복기 뷰어)` : `최근 ${n}국 AI 레이팅 추이 (클릭 시 복기 뷰어)`),
        trendAll: '전체',
        trendUnit: '국',
        trendCustomPlaceholder: 'N국',
        histTitle: '대국별 AI 레이팅 분포',
        styleTitle: 'AI 대비 플레이 성향 진단',
        callStyle: '후로 성향',
        riichiStyle: '리치 성향',
        dealInBlunder: '방총 직결 악수',
        actualVsAi: (a, b) => `실제 ${a} vs AI ${b}`,
        overUnderCall: (o, u) => `과도 울기 ${o}회 · 소극 패스 ${u}회`,
        overUnderRiichi: (o, u) => `과도 리치 ${o}회 · 다마 선호 ${u}회`,
        breakdownTitle: '상황별·행동별 AI 정확도 분해',
        thGroup: '구분',
        thDecisions: '판단 수',
        thMatch: '일치율',
        thMinor: '의문수율',
        thBad: '악수율',
        thMajor: '대악수율',
        thAvgLoss: '평균 손실',
        thRating: '레이팅',
        stageEarly: '초반 (1~6순)',
        stageMid: '중반 (7~12순)',
        stageLate: '종반 (13순~)',
        shTenpai: '텐파이',
        shIishanten: '이샹텐',
        shRyanshanten: '량샹텐',
        shThreePlus: '3샹텐+',
        sitTedashi: '테다시',
        sitTsumogiri: '쯔모기리',
        sitRiichi: '피리치시',
        sitOya: '오야',
        sitKo: '자',
        sitAllLast: '오라스',
        topBlundersTitle: '최악 대악수 TOP 12',
        bestWorstGames: 'AI 최고 / 최저 레이팅 대국',
        bestGame: 'AI 최고 대국',
        worstGame: 'AI 최저 대국',
        blundersPageTitle: '대악수 모아보기',
        filterAllPlayers: '전체 플레이어',
        filterAllSev: '전체 악수+',
        filterMajorSev: '대악수+',
        filterCritSev: '치명 대악수만',
        filterAllCat: '전체 행동',
        filterAllRound: '전체 (동풍+반장)',
        filterSouth: '반장전',
        filterEast: '동풍전',
        onlyDealIn: '방총 직결만',
        onlyFacingRiichi: '피리치시만',
        sortLoss: '손실 큰 순',
        sortRecent: '최신 순',
        actualLbl: '실제',
        aiBestLbl: 'AI 추천',
        openViewer: '이 국면 복기',
        bmMoment: '북마크',
        eastModelTag: '동풍전 (국 번호 보정 · 장풍 동)',
        eastCaveatBanner: (s, e) => `동풍전 별도 집계 (${e}국) · AI는 반장전 기준으로 학습했으므로 국 번호만 남은 국 수가 같은 남장으로 보정해 분석합니다(장풍은 동 그대로 유지). 반장전 통계(${s}국)와 분리 집계됩니다.`,
        aiScopeSouth: (n) => `반장전 (${n})`,
        aiScopeEast: (n) => `동풍전 별도 (${n})`,
        aiRoomAll: '전체 방',
        aiRoomFilterLbl: '방 필터',
        dealInTag: '방총 직결',
        riichiFaceTag: '피리치시',
        allLastTag: '오라스',
        noBlunders: '조건에 맞는 악수 기록이 없습니다.',
        loadingAiStats: 'AI 통계를 불러오는 중...',
        rankUnknown: '등수 미상',
        ptsSuffix: (n) => ` · ${n}점`,
        tipMatch: '일치율',
        tipBadRate: '악수율',
        tipBad: (b, m) => `악수 <strong class="neg">${b}회</strong> (대악수 ${m})`,
        tipClickReview: '클릭 시 복기 열기',
        gamesShort: (n) => `${n}판`,
        rankKvMatch: '일치율',
        rankKvBad: '악수율',
        rankKvMajor: '대악수율',
        rankKvPerGame: '악수/판',
        rankKvLoss: '평균 손실',
        noGamesReviewed: '분석된 대국 없음',
        turnFmt: (n) => `${n}순`,
        kpiGamesDecs: (g, d) => `${g}국 · ${d}판단`,
        kpiMajorSub: (m, c) => `${m}회 (${c} 치명)`,
        clickColSort: '열 제목 클릭 시 정렬',
        sortResetTip: '기본 순서로 복원',
        sortByTip: (lbl) => `${lbl} 기준 정렬`,
        tipTedashi: '손에서 꺼내 버린 타패',
        tipFacingRiichi: '상대 리치 대응',
        tipBestGame: 'AI 레이팅이 가장 높았던 대국 (숫자는 해당 판 등수)',
        tipWorstGame: 'AI 레이팅이 가장 낮았던 대국 (숫자는 해당 판 등수)',
        tipDealInLink: '이 플레이어의 방총 직결 악수만 모아보기',
        blundersTotalCount: (n) => `총 ${n}건`,
        eastShortNotice: '동풍전은 국 번호만 남은 국 수가 같은 남장으로 보정해 분석하며, 장풍은 동(東) 그대로 유지됩니다.',
      },
      ja: {
        aiTabTitle: 'AI 牌譜解析統計',
        noReviewedYet: 'AI自動解析が完了した対局がまだありません。ワーカー処理後に自動集計されます。',
        queueStatus: (d, t, p) => `解析進捗: ${d}/${t}局 完了 (待機 ${p}局)`,
        rating: '平均AIレーティング',
        matchRate: '平均AI一致率',
        top3Rate: '上位3手一致',
        badRate: '平均悪手率',
        majorRate: '平均大悪手率',
        avgLoss: '平均損失',
        blundersPerGame: '悪手/半荘',
        worstLoss: '最大損失',
        trendTitle: '直近30戦 AIレーティング推移 (クリックで解析画面)',
        trendTitleN: (n, isAll) => (isAll ? `全${n}戦 AIレーティング推移 (クリックで解析画面)` : `直近${n}戦 AIレーティング推移 (クリックで解析画面)`),
        trendAll: '全て',
        trendUnit: '戦',
        trendCustomPlaceholder: 'N戦',
        histTitle: '対局別 AIレーティング分布',
        styleTitle: 'AI比較 プレイスタイル診断',
        callStyle: '鳴き傾向',
        riichiStyle: '立直傾向',
        dealInBlunder: '放銃直結悪手',
        actualVsAi: (a, b) => `実際 ${a} vs AI ${b}`,
        overUnderCall: (o, u) => `鳴き過ぎ ${o}回 · スルー過ぎ ${u}回`,
        overUnderRiichi: (o, u) => `立直寄り ${o}回 · ダマ寄り ${u}回`,
        breakdownTitle: '行動別・巡目別・状況別 AI精度',
        thGroup: '区分',
        thDecisions: '判断数',
        thMatch: '一致率',
        thMinor: '疑問手率',
        thBad: '悪手率',
        thMajor: '大悪手率',
        thAvgLoss: '平均損失',
        thRating: 'レーティング',
        stageEarly: '序盤 (1〜6巡)',
        stageMid: '中盤 (7〜12巡)',
        stageLate: '終盤 (13巡〜)',
        shTenpai: '聴牌',
        shIishanten: '一向聴',
        shRyanshanten: '二向聴',
        shThreePlus: '三向聴〜',
        sitTedashi: '手出し',
        sitTsumogiri: 'ツモ切り',
        sitRiichi: '被立直時',
        sitOya: '親番',
        sitKo: '子番',
        sitAllLast: 'オーラス',
        topBlundersTitle: 'ワースト大悪手 TOP 12',
        bestWorstGames: 'AI最高 / 最低レーティング対局',
        bestGame: 'AI最高対局',
        worstGame: 'AI最低対局',
        blundersPageTitle: '大悪手コレクション',
        filterAllPlayers: '全プレイヤー',
        filterAllSev: '悪手以上',
        filterMajorSev: '大悪手以上',
        filterCritSev: '致命的のみ',
        filterAllCat: '全行動',
        filterAllRound: '全て (東風+半荘)',
        filterSouth: '半荘戦',
        filterEast: '東風戦',
        onlyDealIn: '放銃直結のみ',
        onlyFacingRiichi: '対立直のみ',
        sortLoss: '損失順',
        sortRecent: '新着順',
        actualLbl: '実際',
        aiBestLbl: 'AI最善',
        openViewer: 'この局面を見る',
        bmMoment: 'ブックマーク',
        eastModelTag: '東風戦 (局数補正 · 場風東維持)',
        eastCaveatBanner: (s, e) => `東風戦 独立集計 (${e}戦) · AIは半荘戦基準で学習しているため、局番号のみを残り局数が同じ南場に補正して解析します（場風は東のまま維持）。半荘統計(${s}戦)とは分離して集計しています。`,
        aiScopeSouth: (n) => `半荘戦 (${n})`,
        aiScopeEast: (n) => `東風戦・別集計 (${n})`,
        aiRoomAll: '全卓',
        aiRoomFilterLbl: '卓フィルター',
        dealInTag: '放銃直結',
        riichiFaceTag: '相手立直中',
        allLastTag: 'オーラス',
        noBlunders: '条件に一致する悪手はありません。',
        loadingAiStats: 'AI統計を読み込み中...',
        rankUnknown: '順位不明',
        ptsSuffix: (n) => ` · ${n}点`,
        tipMatch: '一致率',
        tipBadRate: '悪手率',
        tipBad: (b, m) => `悪手 <strong class="neg">${b}回</strong> (大悪手 ${m})`,
        tipClickReview: 'クリックで解析画面へ',
        gamesShort: (n) => `${n}戦`,
        rankKvMatch: '一致率',
        rankKvBad: '悪手率',
        rankKvMajor: '大悪手率',
        rankKvPerGame: '悪手/戦',
        rankKvLoss: '平均損失',
        noGamesReviewed: '解析済みの対局なし',
        turnFmt: (n) => `${n}巡`,
        kpiGamesDecs: (g, d) => `${g}戦 · ${d}判断`,
        kpiMajorSub: (m, c) => `${m}回 (致命 ${c})`,
        clickColSort: '列見出しクリックで並び替え',
        sortResetTip: 'デフォルト順に戻す',
        sortByTip: (lbl) => `${lbl}で並び替え`,
        tipTedashi: '手牌から切った打牌',
        tipFacingRiichi: '相手立直への対応',
        tipBestGame: 'AIレーティングが最も高かった対局 (数字は順位)',
        tipWorstGame: 'AIレーティングが最も低かった対局 (数字は順位)',
        tipDealInLink: 'このプレイヤーの放銃直結悪手のみ表示',
        blundersTotalCount: (n) => `計 ${n}件`,
        eastShortNotice: '東風戦は局番号のみを残り局数が同じ南場に補正して解析し、場風は東のまま維持されます。',
      },
      en: {
        aiTabTitle: 'AI Review Analytics',
        noReviewedYet: 'No AI-reviewed games yet. Games will appear automatically once the review worker processes the queue.',
        queueStatus: (d, t, p) => `Review queue: ${d}/${t} done (${p} pending)`,
        rating: 'Avg AI Rating',
        matchRate: 'Avg Match Rate',
        top3Rate: 'Top-3 Rate',
        badRate: 'Avg Bad Rate',
        majorRate: 'Avg Blunder Rate',
        avgLoss: 'Avg EV Loss',
        blundersPerGame: 'Bad / Game',
        worstLoss: 'Worst Loss',
        trendTitle: 'Recent 30 Games AI Rating Trend (Click to open review)',
        trendTitleN: (n, isAll) => (isAll ? `All ${n} Games AI Rating Trend (Click to open review)` : `Recent ${n} Games AI Rating Trend (Click to open review)`),
        trendAll: 'All',
        trendUnit: 'g',
        trendCustomPlaceholder: 'N',
        histTitle: 'AI Rating Distribution',
        styleTitle: 'Playstyle vs AI Diagnostics',
        callStyle: 'Call Tendency',
        riichiStyle: 'Riichi Tendency',
        dealInBlunder: 'Deal-in Blunders',
        actualVsAi: (a, b) => `Actual ${a} vs AI ${b}`,
        overUnderCall: (o, u) => `Over-calls ${o} · Missed calls ${u}`,
        overUnderRiichi: (o, u) => `Over-riichi ${o} · Dama pref ${u}`,
        breakdownTitle: 'Accuracy Breakdown by Action / Stage / Situation',
        thGroup: 'Category',
        thDecisions: 'Decisions',
        thMatch: 'Match%',
        thMinor: 'Inacc%',
        thBad: 'Bad%',
        thMajor: 'Blunder%',
        thAvgLoss: 'Avg Loss',
        thRating: 'Rating',
        stageEarly: 'Early (T1-6)',
        stageMid: 'Mid (T7-12)',
        stageLate: 'Late (T13+)',
        shTenpai: 'Tenpai',
        shIishanten: '1-Shanten',
        shRyanshanten: '2-Shanten',
        shThreePlus: '3+ Shanten',
        sitTedashi: 'Tedashi',
        sitTsumogiri: 'Tsumogiri',
        sitRiichi: 'Facing Riichi',
        sitOya: 'Dealer (Oya)',
        sitKo: 'Non-dealer',
        sitAllLast: 'All-Last',
        topBlundersTitle: 'Top 12 Worst Blunders',
        bestWorstGames: 'Best / Worst AI Rated Games',
        bestGame: 'Best AI Game',
        worstGame: 'Worst AI Game',
        blundersPageTitle: 'Blunder Gallery',
        filterAllPlayers: 'All Players',
        filterAllSev: 'All Bad+',
        filterMajorSev: 'Major+',
        filterCritSev: 'Critical Only',
        filterAllCat: 'All Actions',
        filterAllRound: 'All (East+South)',
        filterSouth: 'South',
        filterEast: 'East',
        onlyDealIn: 'Deal-in only',
        onlyFacingRiichi: 'Facing Riichi',
        sortLoss: 'Largest Loss',
        sortRecent: 'Most Recent',
        actualLbl: 'Actual',
        aiBestLbl: 'AI Best',
        openViewer: 'Open Moment',
        bmMoment: 'Bookmark',
        eastModelTag: 'East-only (Round-shifted · East wind)',
        eastCaveatBanner: (s, e) => `East-only Separate Stats (${e} games) · Only the round number is shifted to match remaining rounds of a South game while keeping East as the prevalent wind. Kept separate from South stats (${s} games).`,
        aiScopeSouth: (n) => `South (${n})`,
        aiScopeEast: (n) => `East Separate (${n})`,
        aiRoomAll: 'All Rooms',
        aiRoomFilterLbl: 'Room',
        dealInTag: 'Led to Deal-in',
        riichiFaceTag: 'vs Riichi',
        allLastTag: 'All-Last',
        noBlunders: 'No blunders match the selected filters.',
        loadingAiStats: 'Loading AI stats...',
        rankUnknown: 'Rank N/A',
        ptsSuffix: (n) => ` · ${n} pts`,
        tipMatch: 'Match',
        tipBadRate: 'Bad%',
        tipBad: (b, m) => `Bad <strong class="neg">${b}</strong> (Major ${m})`,
        tipClickReview: 'Click to open review',
        gamesShort: (n) => `${n}g`,
        rankKvMatch: 'Match%',
        rankKvBad: 'Bad%',
        rankKvMajor: 'Blunder%',
        rankKvPerGame: 'Bad/G',
        rankKvLoss: 'Avg Loss',
        noGamesReviewed: 'No reviewed games',
        turnFmt: (n) => `T${n}`,
        kpiGamesDecs: (g, d) => `${g}g · ${d} decs`,
        kpiMajorSub: (m, c) => `${m} (${c} critical)`,
        clickColSort: 'Click headers to sort',
        sortResetTip: 'Reset default order',
        sortByTip: (lbl) => `Sort by ${lbl}`,
        tipTedashi: 'Discarded from hand',
        tipFacingRiichi: 'Decisions facing opponent Riichi',
        tipBestGame: 'Highest AI-rated game (badge shows placement)',
        tipWorstGame: 'Lowest AI-rated game (badge shows placement)',
        tipDealInLink: 'View deal-in blunders by this player',
        blundersTotalCount: (n) => `${n} total`,
        eastShortNotice: 'East-only games shift only the round number to match remaining rounds while keeping East as the prevalent wind.',
      },
      'zh-tw': {
        aiTabTitle: 'AI 精密牌譜檢討統計',
        noReviewedYet: '尚無完成 AI 自動檢討的對局。待背景處理完佇列後將會自動統計。',
        queueStatus: (d, t, p) => `檢討進度：已完成 ${d}/${t} 場（等待中 ${p} 場）`,
        rating: '平均 AI 評分',
        matchRate: '平均 AI 一致率',
        top3Rate: 'Top-3 一致率',
        badRate: '平均惡手率',
        majorRate: '平均大惡手率',
        avgLoss: '平均損失',
        blundersPerGame: '每場惡手',
        worstLoss: '最大損失',
        trendTitle: '近 30 場 AI 評分走勢（點擊開啟牌譜檢討）',
        trendTitleN: (n, isAll) => (isAll ? `全部 ${n} 場 AI 評分走勢（點擊開啟牌譜檢討）` : `近 ${n} 場 AI 評分走勢（點擊開啟牌譜檢討）`),
        trendAll: '全部',
        trendUnit: '場',
        trendCustomPlaceholder: 'N場',
        histTitle: '各場 AI 評分分布',
        styleTitle: '對照 AI 的打法傾向診斷',
        callStyle: '副露傾向',
        riichiStyle: '立直傾向',
        dealInBlunder: '直結放銃惡手',
        actualVsAi: (a, b) => `實際 ${a} vs AI ${b}`,
        overUnderCall: (o, u) => `過度副露 ${o} 次 · 錯失副露 ${u} 次`,
        overUnderRiichi: (o, u) => `過度立直 ${o} 次 · 偏向默聽 ${u} 次`,
        breakdownTitle: '各行動・各巡目・各局面 AI 準確度細項',
        thGroup: '項目',
        thDecisions: '判斷數',
        thMatch: '一致率',
        thMinor: '疑問手率',
        thBad: '惡手率',
        thMajor: '大惡手率',
        thAvgLoss: '平均損失',
        thRating: '評分',
        stageEarly: '序盤 (1~6巡)',
        stageMid: '中盤 (7~12巡)',
        stageLate: '終盤 (13巡~)',
        shTenpai: '聽牌',
        shIishanten: '一向聽',
        shRyanshanten: '二向聽',
        shThreePlus: '三向聽+',
        sitTedashi: '手切',
        sitTsumogiri: '摸切',
        sitRiichi: '對立直應對',
        sitOya: '莊家',
        sitKo: '閒家',
        sitAllLast: 'All Last',
        topBlundersTitle: '最嚴重惡手 TOP 12',
        bestWorstGames: 'AI 最高 / 最低評分對局',
        bestGame: 'AI 最高評分對局',
        worstGame: 'AI 最低評分對局',
        blundersPageTitle: '大惡手精選集',
        filterAllPlayers: '全部玩家',
        filterAllSev: '全部惡手以上',
        filterMajorSev: '大惡手以上',
        filterCritSev: '僅致命惡手',
        filterAllCat: '全部行動',
        filterAllRound: '全部（東風+半莊）',
        filterSouth: '半莊戰',
        filterEast: '東風戰',
        onlyDealIn: '僅直結放銃',
        onlyFacingRiichi: '僅對立直應對',
        sortLoss: '依損失由大到小',
        sortRecent: '依最新排序',
        actualLbl: '實際',
        aiBestLbl: 'AI 推薦',
        openViewer: '檢討此局面',
        bmMoment: '加入書籤',
        eastModelTag: '東風戰（局數校正 · 維持東場風）',
        eastCaveatBanner: (s, e) => `東風戰獨立統計（${e} 場）· 因 AI 以半莊戰為基準訓練，僅將局數校正為剩餘局數相同的南場進行分析（場風仍維持東風），並與半莊戰統計（${s} 場）分開計算。`,
        aiScopeSouth: (n) => `半莊戰 (${n})`,
        aiScopeEast: (n) => `東風戰獨立 (${n})`,
        aiRoomAll: '全部場次',
        aiRoomFilterLbl: '場次篩選',
        dealInTag: '直結放銃',
        riichiFaceTag: '對手立直中',
        allLastTag: 'All Last',
        noBlunders: '沒有符合篩選條件的惡手紀錄。',
        loadingAiStats: '正在載入 AI 統計資料...',
        rankUnknown: '順位不明',
        ptsSuffix: (n) => ` · ${n}點`,
        tipMatch: '一致率',
        tipBadRate: '惡手率',
        tipBad: (b, m) => `惡手 <strong class="neg">${b}次</strong>（大惡手 ${m}）`,
        tipClickReview: '點擊開啟牌譜檢討',
        gamesShort: (n) => `${n}場`,
        rankKvMatch: '一致率',
        rankKvBad: '惡手率',
        rankKvMajor: '大惡手率',
        rankKvPerGame: '惡手/場',
        rankKvLoss: '平均損失',
        noGamesReviewed: '尚無檢討對局',
        turnFmt: (n) => `第${n}巡`,
        kpiGamesDecs: (g, d) => `${g}場 · ${d}次判斷`,
        kpiMajorSub: (m, c) => `${m}次（致命 ${c}）`,
        clickColSort: '點擊欄位標題可排序',
        sortResetTip: '恢復預設排序',
        sortByTip: (lbl) => `依${lbl}排序`,
        tipTedashi: '從手牌中打出的切牌',
        tipFacingRiichi: '面對對手立直時的判斷',
        tipBestGame: 'AI 評分最高的對局（數字為該場順位）',
        tipWorstGame: 'AI 評分最低的對局（數字為該場順位）',
        tipDealInLink: '僅檢視此玩家的直結放銃惡手',
        blundersTotalCount: (n) => `共 ${n} 筆`,
        eastShortNotice: '東風戰僅將局數校正為剩餘局數相同的南場進行分析，場風仍維持東風。',
      },
    };

    function T() {
      return TX[getCurrentLang()] || TX.ko;
    }

    function reviewUrl(paipuId, { seat = 0, round = null, step = null, model = '' } = {}) {
      const base = withLangPath(`/review/${encodeURIComponent(paipuId)}`);
      const q = new URLSearchParams();
      if (seat != null) q.set('seat', String(seat));
      if (round != null) q.set('round', String(round));
      if (step != null && Number(step) > 0) q.set('step', String(step));
      if (model) q.set('model', String(model));
      return `${base}?${q.toString()}`;
    }

    function placementColor(rank, mode) {
      const r = Number(rank || 0);
      if (mode === '3p') {
        if (r === 1) return '#22c55e';
        if (r === 2) return '#94a3b8';
        if (r === 3) return '#ef4444';
        return '#60a5fa';
      }
      if (r === 1) return '#22c55e';
      if (r === 2) return '#3b82f6';
      if (r === 3) return '#94a3b8';
      if (r === 4) return '#ef4444';
      return '#60a5fa';
    }

    function placementLabel(rank, lang) {
      const r = Number(rank || 0);
      if (!r) return '-';
      if (lang === 'ja' || lang === 'zh-tw') return `${r}位`;
      if (lang === 'en') return `${r}${r === 1 ? 'st' : (r === 2 ? 'nd' : (r === 3 ? 'rd' : 'th'))}`;
      return `${r}등`;
    }

    let selectedTrendWindow = 30; // Default 30 games; 0 = all available

    function sliceTrendWindow(fullTrend, n) {
      if (!Array.isArray(fullTrend) || !fullTrend.length) return [];
      const num = Number(n);
      if (!Number.isFinite(num) || num <= 0 || num >= fullTrend.length) return fullTrend;
      return fullTrend.slice(-Math.floor(num));
    }

    function renderAiTrendSectionHtml(fullTrend, lang, mode, windowN) {
      const txT = TX[lang] || TX.ko;
      const shownTrend = sliceTrendWindow(fullTrend, windowN);
      if (!shownTrend.length) return '';
      const isAll = Number(windowN) === 0;
      const titleTxt = txT.trendTitleN ? txT.trendTitleN(shownTrend.length, isAll) : txT.trendTitle;
      const presets = [10, 20, 30, 50, 100, 0];
      const presetsHtml = presets.map((p) => {
        const isActive = Number(windowN) === p;
        const lbl = p === 0 ? txT.trendAll : `${p}${txT.trendUnit}`;
        return `<button type="button" class="ai-trend-win-btn${isActive ? ' active' : ''}" data-trend-win="${p}">${esc(lbl)}</button>`;
      }).join('');
      const isCustomVal = Number(windowN) > 0 && !presets.includes(Number(windowN));
      const maxInput = Math.max(500, fullTrend.length);
      return `
        <div class="ai-trend-head-bar">
          <div class="muted">${esc(titleTxt)}</div>
          <div class="ai-trend-controls">
            <div class="ai-trend-presets">${presetsHtml}</div>
            <label class="ai-trend-custom-wrap" title="${esc(txT.trendCustomPlaceholder)}">
              <input type="number" min="2" max="${maxInput}" step="1" class="ai-trend-n-input${isCustomVal ? ' active' : ''}" id="ai-trend-n-input" value="${Number(windowN) > 0 ? Number(windowN) : ''}" placeholder="${esc(txT.trendCustomPlaceholder)}" />
              <span class="ai-trend-n-unit">${esc(txT.trendUnit)}</span>
            </label>
          </div>
        </div>
        ${renderAiTrendSvg(shownTrend, lang, mode)}
      `;
    }

    function renderAiTrendSvg(trend, lang, mode = '4p') {
      if (!trend || !trend.length) return '';
      const is3p = mode === '3p';
      const dense = trend.length > 45;
      const veryDense = trend.length > 90;
      const W = 720;
      const H = 152;
      const padX = 32;
      const padTop = 22;
      const padBot = 18;
      const uw = W - padX * 2;
      const uh = H - padTop - padBot;
      const vals = trend.map((x) => {
        const n = Number(x && x.rating);
        return (x && x.rating != null && Number.isFinite(n)) ? n : 75;
      });
      const rawMin = Math.min(...vals, 60);
      const minV = Math.max(0, Math.floor((rawMin - 4) / 5) * 5);
      const maxV = Math.min(100, Math.ceil((Math.max(...vals, 90) + 2) / 5) * 5);
      const span = Math.max(10, maxV - minV);
      const mapX = (i) => (trend.length === 1 ? W / 2 : padX + (i / (trend.length - 1)) * uw);
      const mapY = (v) => {
        const n = Number(v);
        const clamped = Number.isFinite(n) ? Math.max(minV, Math.min(maxV, n)) : 75;
        return padTop + ((maxV - clamped) / span) * uh;
      };

      const guides = [maxV, Math.round((maxV + minV) / 2), minV].map((gv) => {
        const y = mapY(gv).toFixed(1);
        return `
          <line x1="${padX}" y1="${y}" x2="${W - padX}" y2="${y}" stroke="var(--border)" stroke-width="1" stroke-dasharray="3 3" />
          <text x="${padX - 6}" y="${y}" text-anchor="end" dominant-baseline="central" fill="var(--text-muted)" font-size="10.5">${gv}</text>
        `;
      });
      const path = trend.map((pt, i) => `${i === 0 ? 'M' : 'L'}${mapX(i).toFixed(1)},${mapY(pt.rating).toFixed(1)}`).join('');
      const xs = trend.map((_, i) => mapX(i));
      const dotR = veryDense ? 2.6 : (dense ? 3.4 : 5);
      const dotStrokeW = veryDense ? 1.0 : (dense ? 1.4 : 2);
      const dots = trend.map((pt, i) => {
        const cx = xs[i];
        const cy = mapY(pt.rating);
        const rk = Number(pt.rank || 0);
        const col = rk > 0 ? placementColor(rk, mode) : (pt.rating >= 90 ? '#22c55e' : (pt.rating >= 80 ? '#3b82f6' : (pt.rating >= 70 ? '#f59e0b' : '#ef4444')));
        const href = reviewUrl(pt.paipu_id, { seat: pt.seat_id, round: 0, step: 0, model: pt.model_version || '' });
        const lblY = cy < padTop + 14 ? (cy + 15) : (cy - 10);
        const rkText = (!dense && rk > 0)
          ? `<text x="${cx.toFixed(1)}" y="${lblY.toFixed(1)}" text-anchor="middle" fill="${col}" font-size="10" font-weight="800" style="pointer-events:none;">${rk}</text>`
          : '';
        // Full-height vertical hover column strip so hovering anywhere in that column triggers the tooltip!
        const edgePad = dense ? 6 : 18;
        const leftEdge = i === 0 ? Math.max(0, cx - edgePad) : (xs[i - 1] + cx) / 2;
        const rightEdge = i === trend.length - 1 ? Math.min(W, cx + edgePad) : (cx + xs[i + 1]) / 2;
        const stripW = Math.max(dense ? 2 : 12, rightEdge - leftEdge);
        return `
          <g class="ai-trend-point${dense ? ' is-dense' : ''}" data-trend-idx="${i}" data-review-href="${esc(href)}" data-cx="${cx.toFixed(1)}" style="cursor:pointer;">
            <rect class="ai-trend-strip" x="${leftEdge.toFixed(1)}" y="0" width="${stripW.toFixed(1)}" height="${H}" fill="transparent" />
            <line class="ai-trend-vline" x1="${cx.toFixed(1)}" y1="${padTop - 8}" x2="${cx.toFixed(1)}" y2="${H - padBot + 4}" stroke="var(--text-muted)" stroke-width="1" stroke-dasharray="3 2" opacity="0" style="pointer-events:none;" />
            <circle class="ai-trend-dot" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${dotR}" fill="${col}" stroke="var(--surface)" stroke-width="${dotStrokeW}" />
            ${rkText}
          </g>
        `;
      });

      const rankLegendNums = is3p ? [1, 2, 3] : [1, 2, 3, 4];
      const legendHtml = rankLegendNums.map((rk) =>
        `<span class="ai-rank-leg"><i style="background:${placementColor(rk, mode)}"></i>${esc(placementLabel(rk, lang))}</span>`
      ).join('');

      return `
        <div class="ai-trend-wrap" id="ai-trend-wrap">
          <div class="ai-trend-legend">${legendHtml}</div>
          <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:152px;display:block;overflow:visible;">
            ${guides.join('')}
            <path d="${path}" fill="none" stroke="var(--link)" stroke-width="${veryDense ? '1.6' : '2.2'}" stroke-linejoin="round" opacity="0.85" style="pointer-events:none;" />
            ${dots.join('')}
          </svg>
          <div class="ai-trend-tip hidden" id="ai-trend-tip"></div>
        </div>
      `;
    }

    function bindAiTrendTooltip(container, trend, lang, mode) {
      const wrap = container.querySelector('#ai-trend-wrap');
      const tip = container.querySelector('#ai-trend-tip');
      if (!wrap || !tip || !Array.isArray(trend) || !trend.length) return;

      const points = Array.from(wrap.querySelectorAll('.ai-trend-point'));
      const clearActive = () => {
        points.forEach((el) => el.classList.remove('is-active'));
        tip.classList.add('hidden');
      };

      points.forEach((ptEl) => {
        ptEl.addEventListener('mouseenter', () => {
          const idx = Number(ptEl.getAttribute('data-trend-idx'));
          const pt = trend[idx];
          if (!pt) return;
          points.forEach((el) => el.classList.toggle('is-active', el === ptEl));
          const txTip = TX[lang] || TX.ko;
          const rk = Number(pt.rank || 0);
          const rkBadge = rk > 0
            ? `<span class="r-sq r-${mode}-${rk}" style="width:18px;height:18px;font-size:11px;">${rk}</span><strong>${esc(placementLabel(rk, lang))}</strong>`
            : `<span class="muted">${esc(txTip.rankUnknown)}</span>`;
          const scoreTxt = pt.score != null ? txTip.ptsSuffix(Number(pt.score).toLocaleString()) : '';
          const gradeBadge = pt.grade ? renderGradeBadge(pt.grade, { size: 'xs' }) : '';
          tip.innerHTML = `
            <div class="ai-tip-head">
              <span class="ai-inline-row" style="gap:5px;">${rkBadge}<span class="muted">${esc(scoreTxt)}</span></span>
              <span class="ai-inline-row" style="gap:5px;">${gradeBadge}${renderRatingPill(pt.rating)}</span>
            </div>
            <div class="ai-tip-body">
              <span>${esc(txTip.tipMatch)} <strong>${fmtPct(pt.match_rate)}</strong></span>
              <span>${esc(txTip.tipBadRate)} <strong class="neg">${fmtPct(pt.bad_move_rate)}</strong></span>
            </div>
            <div class="ai-tip-sub">
              <span>${txTip.tipBad(esc(pt.bad_moves || 0), esc(pt.major_blunders || 0))}</span>
            </div>
            <div class="ai-tip-foot">${esc(fmtTime(pt.start_at))} · ${esc(txTip.tipClickReview)}</div>
          `;
          tip.classList.remove('hidden');
          const rect = wrap.getBoundingClientRect();
          const dotEl = ptEl.querySelector('.ai-trend-dot');
          const dRect = dotEl ? dotEl.getBoundingClientRect() : ptEl.getBoundingClientRect();
          const relX = dRect.left + dRect.width / 2 - rect.left;
          const relY = dRect.top - rect.top;
          const clampedX = Math.max(118, Math.min(rect.width - 118, relX));
          tip.style.left = `${clampedX.toFixed(0)}px`;
          tip.style.top = `${Math.max(4, relY - 10).toFixed(0)}px`;
        });
        ptEl.addEventListener('click', () => {
          const href = ptEl.getAttribute('data-review-href');
          if (!href) return;
          window.history.pushState(null, '', href);
          window.dispatchEvent(new PopStateEvent('popstate'));
        });
      });

      wrap.addEventListener('mouseleave', clearActive);
    }

    function renderByRankComparison(byRank, mode, lang, modelVersion = '') {
      if (!byRank || typeof byRank !== 'object') return '';
      const ranks = mode === '3p' ? ['1', '2', '3'] : ['1', '2', '3', '4'];
      const hasAny = ranks.some((rk) => byRank[rk] && Number(byRank[rk].games || 0) > 0);
      if (!hasAny) return '';
      const title = lang === 'zh-tw'
        ? `各順位 AI 統計比較 (1~${ranks.length}位)`
        : (lang === 'ja'
          ? '順位別 AI統計の比較 (1位〜' + ranks.length + '位)'
          : (lang === 'en' ? 'AI Stats Comparison by Placement' : `등수별 AI 통계 차이 (1~${ranks.length}등)`));

      const txRk = TX[lang] || TX.ko;
      const lossOpts = { mode, modelVersion };
      const cards = ranks.map((rk) => {
        const d = byRank[rk] || {};
        const games = Number(d.games || 0);
        const diff = d.rating_diff;
        const diffHtml = diff != null
          ? `<span class="ai-rank-diff ${diff >= 0.5 ? 'pos' : (diff <= -0.5 ? 'neg' : 'muted')}">${diff >= 0 ? '+' : ''}${Number(diff).toFixed(1)}</span>`
          : '';
        return `
          <div class="ai-rank-card${games === 0 ? ' is-empty' : ''}">
            <div class="ai-rank-card-head">
              <div class="ai-rank-card-top">
                <span class="ai-inline-row" style="gap:6px;">
                  <span class="r-sq r-${mode}-${rk}" style="width:20px;height:20px;font-size:11px;">${rk}</span>
                  <strong>${esc(placementLabel(rk, lang))}</strong>
                </span>
                <span class="muted" style="font-size:11px;">${esc(txRk.gamesShort(games))}</span>
              </div>
              <div class="ai-rank-card-rating">
                ${renderRatingPill(d.rating)}
                ${diffHtml}
              </div>
            </div>
            ${games > 0 ? `
              <div class="ai-rank-kv">
                <div><span>${esc(txRk.rankKvMatch)}</span><strong>${fmtPct(d.match_rate)}</strong></div>
                <div><span>${esc(txRk.rankKvBad)}</span><strong class="${(d.bad_move_rate || 0) >= 12 ? 'neg' : ''}">${fmtPct(d.bad_move_rate)}</strong></div>
                <div><span>${esc(txRk.rankKvMajor)}</span><strong class="${(d.major_blunder_rate || 0) >= 4 ? 'neg' : ''}">${fmtPct(d.major_blunder_rate)}</strong></div>
                <div><span>${esc(txRk.rankKvPerGame)}</span><strong>${d.blunders_per_game != null ? Number(d.blunders_per_game).toFixed(1) : '-'}</strong></div>
                <div><span>${esc(txRk.rankKvLoss)}</span><strong>${fmtAvgLoss(d.avg_norm_loss, d.avg_ev_loss, lossOpts)}</strong></div>
              </div>
            ` : `<div class="muted" style="font-size:11.5px;padding:8px 0;">${esc(txRk.noGamesReviewed)}</div>`}
          </div>
        `;
      }).join('');

      return `
        <div style="margin:14px 0;">
          <div class="muted" style="margin-bottom:6px;">${esc(title)}</div>
          <div class="ai-rank-grid cols-${ranks.length}">${cards}</div>
        </div>
      `;
    }

    function renderBlunderCard(b, lang, { showPlayer = true } = {}) {
      const tx = T();
      const rLbl = (b.round_labels && (b.round_labels[lang] || (lang === 'zh-tw' ? b.round_labels.ja : null))) || `R${b.round_idx + 1}`;
      const href = reviewUrl(b.paipu_id, {
        seat: b.seat_id,
        round: b.round_idx,
        step: b.step_idx,
        model: b.model_version || '',
      });
      const playerHtml = showPlayer
        ? (b.tracked_key
            ? `<a class="link-txt" style="font-weight:700;" href="${esc(withLangPath(`/player/${encodeURIComponent(b.tracked_key)}/${b.mode}/ai`))}" data-spa-player="${esc(b.tracked_key)}" data-spa-mode="${esc(b.mode)}" data-spa-tab="ai">${esc(b.display_name)}</a>`
            : `<strong>${esc(b.display_name)}</strong>`)
        : '';

      const flags = [];
      if (b.model_version) flags.push(renderModelPill(b.model_version));
      if (b.round_type === 2) flags.push(`<span class="ai-pill east-note">${esc(tx.eastModelTag)}</span>`);
      if (b.led_to_deal_in) flags.push(`<span class="sev-badge sev-critical">${esc(tx.dealInTag)}</span>`);
      if (b.facing_riichi) flags.push(`<span class="ai-pill">${esc(tx.riichiFaceTag)}</span>`);
      if (b.is_all_last) flags.push(`<span class="ai-pill">${esc(tx.allLastTag)}</span>`);

      const trigPai = (b.context && b.context.trigger_pai) || '';
      const isMinogashi = b.category === 'agari' && String(b.actual || '').toLowerCase() === 'skip';
      const catBadgeLbl = isMinogashi
        ? (lang === 'zh-tw' ? '漏和' : (lang === 'ja' ? '見逃し' : (lang === 'en' ? 'Minogashi' : '미노가시')))
        : categoryLabel(b.category, lang);
      const isProbModel = b.metric_type === 'prob' || isProbModelVer(b.model_version);
      const blLossOpts = { mode: b.mode || '4p', modelVersion: b.model_version || '', metricType: isProbModel ? 'prob' : 'ev' };
      const probPctStr = (p) => {
        const v = Number(p || 0) * 100;
        if (v < 0.1 && v > 0) return `${v.toFixed(2)}%`;
        return `${v.toFixed(1)}%`;
      };
      const sevMetricTxt = fmtMoveLossDual(b.norm_loss, b.ev_loss, blLossOpts);
      const blCtx = (b.context && typeof b.context === 'object') ? b.context : {};
      const blCands = Array.isArray(b.candidates) ? b.candidates : [];
      const blActCounts = {};
      blCands.forEach((c) => {
        const k = String(c?.action || '');
        blActCounts[k] = (blActCounts[k] || 0) + 1;
      });
      const blDrawn = blCtx.drawn ? normHandTile(blCtx.drawn) : '';
      const blActualTsumo = typeof blCtx.actual_tsumogiri === 'boolean'
        ? blCtx.actual_tsumogiri
        : (typeof blCtx.is_tsumogiri === 'boolean' ? blCtx.is_tsumogiri : null);
      const blActualRank = Number(blCtx.actual_rank || 0);
      const blCandFlags = blCands.map((c) => (typeof c?.tsumogiri === 'boolean' ? c.tsumogiri : null));
      if (!isProbModel) {
        Object.keys(blActCounts).forEach((k) => {
          if (blActCounts[k] <= 1) return;
          const idxs = [];
          blCands.forEach((c, i) => {
            if (String(c?.action || '') === k) idxs.push(i);
          });
          if (idxs.every((i) => blCandFlags[i] !== null)) return;
          if (idxs.length === 2) {
            const [i0, i1] = idxs;
            if (blActualTsumo !== null && blActualRank === i0 + 1) {
              blCandFlags[i0] = blActualTsumo;
              blCandFlags[i1] = !blActualTsumo;
            } else if (blActualTsumo !== null && blActualRank === i1 + 1) {
              blCandFlags[i1] = blActualTsumo;
              blCandFlags[i0] = !blActualTsumo;
            } else {
              blCandFlags[i0] = false;
              blCandFlags[i1] = true;
            }
          }
        });
      }
      const blBestTsumo = (() => {
        if (isProbModel) return null;
        if (typeof blCtx.best_tsumogiri === 'boolean') return blCtx.best_tsumogiri;
        if (blCandFlags[0] !== null && blCandFlags[0] !== undefined) return blCandFlags[0];
        if (String(b.actual || '') === String(b.best || '') && blActualTsumo !== null) return !blActualTsumo;
        return null;
      })();
      const tsuteLbl = (isTsumo) => {
        if (isTsumo === null || isTsumo === undefined) return '';
        const txt = isTsumo
          ? (lang === 'zh-tw' ? '摸切' : (lang === 'ja' ? 'ツモ切り' : (lang === 'en' ? 'Tsumogiri' : '쯔모기리')))
          : (lang === 'zh-tw' ? '手切' : (lang === 'ja' ? '手出し' : (lang === 'en' ? 'Tedashi' : '테다시')));
        return `<span class="rv-tsute-tag ${isTsumo ? 'is-tsumogiri' : 'is-tedashi'}">${esc(txt)}</span>`;
      };
      const isBlDiscardLike = (act) => {
        const s = String(act || '').trim();
        if (!s) return false;
        const low = s.toLowerCase();
        if (low.startsWith('riichi:')) return true;
        if (low.includes(':')) return false;
        return !['skip', 'pass', 'none', 'ron', 'tsumo', 'hora', 'kita', 'nukidora', 'kyushu'].includes(low);
      };
      const tileOfAct = (act) => {
        const s = String(act || '').trim();
        const raw = s.includes(':') ? s.split(':')[1] : s;
        return normHandTile(raw);
      };
      const blHandArr = Array.isArray(blCtx.hand) ? blCtx.hand.map(normHandTile) : [];
      const blHasDrawnDup = Boolean(blDrawn && blHandArr.filter((t) => t === blDrawn).length >= 2);
      const blIsTsuteMismatch = Boolean(
        !isProbModel &&
        isBlDiscardLike(b.actual) &&
        String(b.actual || '') === String(b.best || '') &&
        blActualTsumo !== null &&
        blBestTsumo !== null &&
        blActualTsumo !== blBestTsumo
      );
      const blHasTsuteCoexist = (act) => {
        const k = String(act || '');
        if (!isBlDiscardLike(k)) return false;
        if (blActCounts[k] > 1) return true;
        if (blIsTsuteMismatch && (k === String(b.actual || '') || k === String(b.best || ''))) return true;
        return Boolean(blHasDrawnDup && blDrawn && tileOfAct(k) === blDrawn);
      };
      const showBlActualTsute = Boolean(!isProbModel && blHasTsuteCoexist(b.actual));
      const showBlBestTsute = Boolean(!isProbModel && blHasTsuteCoexist(b.best));
      const candList = blCands.slice(0, 3).map((c, idx) => {
        const flag = blCandFlags[idx];
        const showFlag = Boolean(
          !isProbModel &&
          flag !== null &&
          blHasTsuteCoexist(c?.action)
        );
        return `
        <span class="row-gap" style="gap:4px;font-size:11px;">
          <span class="muted">#${idx + 1}</span>
          ${renderActionToken(c.action, { size: 'xs', lang, triggerPai: trigPai })}
          ${showFlag ? tsuteLbl(flag) : ''}
          <span class="num muted">(${c.prob != null ? probPctStr(c.prob) : fmtMoveLoss(null, c.loss, blLossOpts)})</span>
        </span>
      `;
      }).join('<span class="muted">·</span>');

      const bmPayload = encodeURIComponent(JSON.stringify({
        scope: 'moment',
        paipu_id: b.paipu_id,
        mode: b.mode,
        seat_id: b.seat_id,
        round_idx: b.round_idx,
        step_idx: b.step_idx,
        title: `${b.display_name} · ${rLbl} T${b.turn} (${sevMetricTxt})`,
        snapshot: {
          round_label: rLbl,
          turn: b.turn,
          model_version: b.model_version || '',
          actual: b.actual,
          best: b.best,
          ev_loss: b.ev_loss,
          severity: b.severity,
          hand: (b.context && b.context.hand) || [],
          ...(b.context && Object.prototype.hasOwnProperty.call(b.context, 'drawn') ? { drawn: b.context.drawn } : {}),
          ...(b.context && Array.isArray(b.context.melds) && b.context.melds.length ? { melds: b.context.melds } : {}),
          ...(b.context && Number(b.context.kita || 0) > 0 ? { kita: Number(b.context.kita) } : {}),
        },
      }));

      return `
        <article class="blunder-card sev-border-${esc(b.severity)}">
          <div class="row-gap" style="justify-content:space-between;">
            <div class="row-gap" style="gap:6px;">
              ${playerHtml}
              <span class="sev-badge sev-${esc(b.severity)}">${esc(severityLabel(b.severity, lang))} ${esc(sevMetricTxt)}</span>
              <span class="ai-pill">${esc(catBadgeLbl)}</span>
            </div>
            <span class="muted">${esc(rLbl)} · ${esc(tx.turnFmt(b.turn))}</span>
          </div>

          <div class="blunder-compare">
            <div class="blunder-act-box">
              <span class="neg" style="font-weight:700;">${esc(tx.actualLbl)}</span>
              ${renderActionToken(b.actual, { size: 'sm', lang, triggerPai: trigPai })}
              ${showBlActualTsute ? tsuteLbl(blActualTsumo) : ''}
            </div>
            <span class="muted">→</span>
            <div class="blunder-act-box">
              <span class="pos" style="font-weight:700;">${esc(tx.aiBestLbl)}</span>
              ${renderActionToken(b.best, { size: 'sm', lang, triggerPai: trigPai })}
              ${showBlBestTsute ? tsuteLbl(blBestTsumo) : ''}
            </div>
          </div>

          ${b.context && b.context.hand && b.context.hand.length ? `<div class="blunder-hand-row">${renderMiniHand(b.context, { best: b.best, actual: b.actual, size: 'xs', actualTsumogiri: blActualTsumo, bestTsumogiri: blBestTsumo })}</div>` : ''}

          ${candList ? `<div class="row-gap" style="gap:6px;">${candList}</div>` : ''}

          ${flags.length ? `<div class="row-gap" style="gap:5px;">${flags.join('')}</div>` : ''}

          <div class="row-gap" style="justify-content:space-between;margin-top:auto;">
            <span class="muted">${esc(fmtTime(b.start_at))}</span>
            <div class="row-gap" style="gap:6px;">
              <button type="button" class="btn btn-sm" data-quick-bm="${bmPayload}">${esc(tx.bmMoment)}</button>
              <a class="btn btn-solid btn-sm" href="${esc(href)}" data-spa-review="${esc(href)}">${esc(tx.openViewer)}</a>
            </div>
          </div>
        </article>
      `;
    }

    function bindReviewAndBookmarkLinks(container) {
      if (!container) return;
      container.querySelectorAll('[data-spa-review]').forEach((el) => {
        el.addEventListener('click', (ev) => {
          ev.preventDefault();
          const href = el.getAttribute('data-spa-review') || el.getAttribute('href');
          if (!href) return;
          window.history.pushState(null, '', href);
          window.dispatchEvent(new PopStateEvent('popstate'));
        });
      });
      container.querySelectorAll('.ai-trend-dot[data-review-href]').forEach((dot) => {
        dot.addEventListener('click', () => {
          const href = dot.getAttribute('data-review-href');
          if (!href) return;
          window.history.pushState(null, '', href);
          window.dispatchEvent(new PopStateEvent('popstate'));
        });
      });
      container.querySelectorAll('[data-quick-bm]').forEach((btn) => {
        btn.addEventListener('click', () => {
          try {
            const payload = JSON.parse(decodeURIComponent(btn.getAttribute('data-quick-bm') || '{}'));
            openBookmarkModal?.(payload);
          } catch (_) {}
        });
      });
      bindSpaLinks(container);
    }

    // ------------------------------------------------------------------
    // Multi-Model Side-by-Side Comparative Analytics View (4P)
    // ------------------------------------------------------------------
    const COMPARE_MODELS_ORDER = ['kraken', 'miai-b', 'epsilon-prism-v760', 'pxr-7m-v1.2', 'holo-2', 'miai-a', 'miai-c', 'miai-h', 'orca', 'neptune'];
    const VALID_4P_AI_MODELS = new Set(COMPARE_MODELS_ORDER);
    const VALID_3P_AI_MODELS = new Set(['epsilon-prism-3p-u3-v413', 'miai-3p-b', 'miai-3p-a', 'miai-3p-c']);

    function getCompareModelMeta(ver) {
      const low = String(ver || '').trim().toLowerCase();
      if (low.startsWith('custom-')) {
        const slot = typeof window !== 'undefined' && typeof window.__paipuCustomColorSlot === 'function'
          ? Number(window.__paipuCustomColorSlot(low)) || 0
          : 0;
        const hex = typeof window !== 'undefined' && typeof window.__paipuCustomColorHex === 'function'
          ? String(window.__paipuCustomColorHex(low) || '#0891b2')
          : '#0891b2';
        const cleanLbl = String(ver || '').replace(/^custom-/i, '') || 'Custom';
        const cls = `is-custom is-custom-${Math.max(0, Math.min(7, slot))}`;
        return { id: low, slug: 'custom', label: cleanLbl, shortLabel: cleanLbl.slice(0, 14), color: hex, cardCls: cls, pillCls: `is-extra ${cls}`, btnCls: cls, chipCls: cls };
      }
      if (low.startsWith('pxr')) {
        return { id: low, slug: 'pxr', label: 'PxR', shortLabel: 'PxR', color: '#f97316', cardCls: 'is-pxr-card', pillCls: 'is-extra is-pxr', btnCls: 'is-pxr-btn', chipCls: 'is-pxr' };
      }
      if (low === 'kraken') {
        return { id: 'kraken', slug: 'kraken', label: 'Kraken', shortLabel: 'Kraken', color: '#e11d48', cardCls: 'is-kraken-card', pillCls: 'is-extra is-kraken', btnCls: 'is-kraken-btn', chipCls: 'is-kraken' };
      }
      if (isMiaiModel(low)) {
        const lbl = shortModelLabel(low) || low;
        const mCol = (low === 'miai-a' || low === 'miai-3p-a')
          ? '#ef4444'
          : ((low === 'miai-c' || low === 'miai-3p-c')
            ? '#eab308'
            : (low === 'miai-h' ? '#a855f7' : '#22c55e'));
        return { id: low, slug: low, label: lbl, shortLabel: lbl, color: mCol, cardCls: 'is-miai-card', pillCls: `is-miai is-${low}`, btnCls: 'is-miai-btn', chipCls: `is-miai is-${low}` };
      }
      if (low === 'holo-2' || low === 'alpha-2') {
        return { id: 'holo-2', slug: 'alpha-2', label: 'alpha-2', shortLabel: 'alpha-2', color: '#10b981', cardCls: 'is-holo2-card', pillCls: 'is-holo2', btnCls: 'is-holo2-btn', chipCls: 'is-holo2' };
      }
      if (low === 'orca') {
        return { id: 'orca', slug: 'orca', label: 'Orca', shortLabel: 'Orca', color: '#06b6d4', cardCls: 'is-orca-card', pillCls: 'is-extra is-orca', btnCls: 'is-orca-btn', chipCls: 'is-orca' };
      }
      if (low === 'neptune') {
        return { id: 'neptune', slug: 'neptune', label: 'Neptune', shortLabel: 'Neptune', color: '#6366f1', cardCls: 'is-neptune-card', pillCls: 'is-extra is-neptune', btnCls: 'is-neptune-btn', chipCls: 'is-neptune' };
      }
      return { id: 'epsilon-prism-v760', slug: 'prism', label: 'Prism v760', shortLabel: 'Prism', color: '#3b82f6', cardCls: 'is-prism-card', pillCls: '', btnCls: '', chipCls: 'is-prism' };
    }

    function renderDualTrendSvg(sharedGames, lang, metaA, metaB) {
      if (!sharedGames || !sharedGames.length) return '';
      const mA = metaA || getCompareModelMeta('epsilon-prism-v760');
      const mB = metaB || getCompareModelMeta('holo-2');
      const W = 720;
      const H = 166;
      const padX = 34;
      const padTop = 24;
      const padBot = 22;
      const uw = W - padX * 2;
      const uh = H - padTop - padBot;
      const getA = (g) => g.a || g.prism || {};
      const getB = (g) => g.b || g.holo2 || {};
      const allVals = sharedGames.flatMap((g) => [Number(getA(g).rating || 75), Number(getB(g).rating || 75)]);
      const minV = Math.max(30, Math.floor((Math.min(...allVals, 65) - 4) / 5) * 5);
      const maxV = Math.min(100, Math.ceil((Math.max(...allVals, 92) + 2) / 5) * 5);
      const span = Math.max(10, maxV - minV);
      const mapX = (i) => (sharedGames.length === 1 ? W / 2 : padX + (i / (sharedGames.length - 1)) * uw);
      const mapY = (v) => padTop + ((maxV - v) / span) * uh;

      const guides = [maxV, Math.round((maxV + minV) / 2), minV].map((gv) => {
        const y = mapY(gv).toFixed(1);
        return `
          <line x1="${padX}" y1="${y}" x2="${W - padX}" y2="${y}" stroke="var(--border)" stroke-width="1" stroke-dasharray="3 3" />
          <text x="${padX - 6}" y="${y}" text-anchor="end" dominant-baseline="central" fill="var(--text-muted)" font-size="10.5">${gv}</text>
        `;
      }).join('');

      const pathA = sharedGames
        .map((g, i) => `${i === 0 ? 'M' : 'L'}${mapX(i).toFixed(1)},${mapY(Number(getA(g).rating)).toFixed(1)}`)
        .join('');
      const pathB = sharedGames
        .map((g, i) => `${i === 0 ? 'M' : 'L'}${mapX(i).toFixed(1)},${mapY(Number(getB(g).rating)).toFixed(1)}`)
        .join('');

      const dots = sharedGames.map((g, i) => {
        const ga = getA(g);
        const gb = getB(g);
        const cx = mapX(i).toFixed(1);
        const ay = mapY(Number(ga.rating)).toFixed(1);
        const by = mapY(Number(gb.rating)).toFixed(1);
        const hrefA = reviewUrl(g.paipu_id, { seat: g.seat_id, round: 0, step: 0, model: mA.id });
        const hrefB = reviewUrl(g.paipu_id, { seat: g.seat_id, round: 0, step: 0, model: mB.id });
        return `
          <line x1="${cx}" y1="${ay}" x2="${cx}" y2="${by}" stroke="var(--border)" stroke-width="1.2" opacity="0.7" />
          <circle class="ai-trend-dot" data-review-href="${esc(hrefA)}" cx="${cx}" cy="${ay}" r="4.2" fill="${mA.color}" stroke="var(--panel)" stroke-width="1.5" style="cursor:pointer;"><title>${esc(mA.label)}: AI ${Number(ga.rating).toFixed(1)} · ${esc(fmtTime(g.start_at))}</title></circle>
          <circle class="ai-trend-dot" data-review-href="${esc(hrefB)}" cx="${cx}" cy="${by}" r="4.2" fill="${mB.color}" stroke="var(--panel)" stroke-width="1.5" style="cursor:pointer;"><title>${esc(mB.label)}: AI ${Number(gb.rating).toFixed(1)} · ${esc(fmtTime(g.start_at))}</title></circle>
        `;
      }).join('');

      const legendTxt = lang === 'zh-tw'
        ? `${mA.label} vs ${mB.label}（共同對局 · 點擊圓點開啟該模型檢討）`
        : (lang === 'ja'
          ? `${mA.label} vs ${mB.label}（共通対局・クリックで牌譜へ）`
          : (lang === 'en'
            ? `${mA.label} vs ${mB.label} (shared games, click dot to open review)`
            : `${mA.label} vs ${mB.label} (공통 대국 · 점 클릭 시 해당 모델 복기로 이동)`));

      return `
        <div class="ai-trend-wrap">
          <div class="row-gap" style="justify-content:space-between;margin-bottom:4px;">
            <span class="muted" style="font-size:11.5px;">${esc(legendTxt)}</span>
            <span class="row-gap" style="gap:10px;font-size:11.5px;">
              <span><i class="ai-legend-dot" style="background:${mA.color};"></i>${esc(mA.label)}</span>
              <span><i class="ai-legend-dot" style="background:${mB.color};"></i>${esc(mB.label)}</span>
            </span>
          </div>
          <svg viewBox="0 0 ${W} ${H}" width="100%" height="166" style="display:block;">
            ${guides}
            <path d="${pathA}" fill="none" stroke="${mA.color}" stroke-width="2.2" stroke-linejoin="round" opacity="0.9" />
            <path d="${pathB}" fill="none" stroke="${mB.color}" stroke-width="2.2" stroke-linejoin="round" opacity="0.9" />
            ${dots}
          </svg>
        </div>
      `;
    }

    function renderModelComparisonView(comp, detail, lang, activeScope, availModels) {
      const tx = T();
      const modelA = (comp && comp.model_a) || selectedCompareA || 'epsilon-prism-v760';
      const modelB = (comp && comp.model_b) || selectedCompareB || 'holo-2';
      const metaA = getCompareModelMeta(modelA);
      const metaB = getCompareModelMeta(modelB);
      const compModels = (comp && comp.models) || {};
      const mA = compModels[modelA] || {};
      const mB = compModels[modelB] || {};
      const shared = (comp && comp.shared) || {};
      const sharedCount = Number((comp && comp.shared_games_count) || 0);
      const sharedGames = (comp && comp.shared_games) || [];

      const sA = sharedCount > 0 ? (shared.a || shared.prism || {}) : mA;
      const sB = sharedCount > 0 ? (shared.b || shared.holo2 || {}) : mB;

      const countForModel = (mk) => Number(
        (availModels && availModels[mk] != null)
          ? availModels[mk]
          : (compModels[mk]?.games_reviewed ?? 0)
      );
      const pickerModels = COMPARE_MODELS_ORDER.filter((mk) => (
        mk === 'kraken'
        || mk === 'miai-b'
        || mk === 'epsilon-prism-v760'
        || mk === modelA
        || mk === modelB
        || countForModel(mk) > 0
      ));

      const cTx = lang === 'zh-tw' ? {
        title: `${metaA.label} × ${metaB.label} 比較分析`,
        sub: (n, ga, gb) => `共同分析 ${n} 場（${metaA.shortLabel} ${ga} 場 / ${metaB.shortLabel} ${gb} 場）`,
        sharedScope: '以共同對局為基準（相同牌譜直接比較）',
        allScope: '以各模型全體統計為基準（尚無共同對局）',
        baseLbl: '基準 A',
        targetLbl: '比較 B',
        swapTip: '對調 A / B',
        metric: '指標',
        diff: `差值 (${metaB.shortLabel} - ${metaA.shortLabel})`,
        corr: '評分相關係數',
        avgDiff: '平均評分差',
        matchDiff: '一致率差',
        badDiff: '惡手率差',
        styleTitle: `副露與立直傾向比較（實際 vs ${metaA.shortLabel} vs ${metaB.shortLabel}）`,
        actual: '實際',
        bdTitle: '各項目・各局面模型比較',
        gamesTitle: '共同對局逐場比較（近 30 場）',
        thTime: '對局時間',
        thRank: '順位',
        thOpen: '檢討',
        noShared: '尚無兩個模型皆完成檢討的共同對局。請嘗試其他模型組合，或等待分析完成。',
      } : (lang === 'ja' ? {
        title: `${metaA.label} × ${metaB.label} 比較分析`,
        sub: (n, ga, gb) => `共通解析 ${n}戦 (${metaA.shortLabel} ${ga}戦 / ${metaB.shortLabel} ${gb}戦)`,
        sharedScope: '共通対局ベース (同一牌譜での直接比較)',
        allScope: '各モデル全解析ベース (共通対局がまだありません)',
        baseLbl: '基準 A',
        targetLbl: '比較 B',
        swapTip: 'A / B 入替',
        metric: '指標',
        diff: `差 (${metaB.shortLabel} - ${metaA.shortLabel})`,
        corr: '評点相関係数',
        avgDiff: '平均評点差',
        matchDiff: '一致率差',
        badDiff: '悪手率差',
        styleTitle: `鳴き・立直スタイル比較 (実測 vs ${metaA.shortLabel} vs ${metaB.shortLabel})`,
        actual: '実測',
        bdTitle: '場面別 評点・一致率・悪手率 比較',
        gamesTitle: '共通対局 1戦ごとの比較 (直近30戦)',
        thTime: '対局日時',
        thRank: '着順',
        thOpen: '復習',
        noShared: '選択した2モデルの両方で解析済みの共通対局がまだありません。別のモデル組合せをお試しください。',
      } : (lang === 'en' ? {
        title: `${metaA.label} × ${metaB.label} Comparison`,
        sub: (n, ga, gb) => `${n} shared games (${metaA.shortLabel} ${ga} / ${metaB.shortLabel} ${gb})`,
        sharedScope: 'Shared games (apples-to-apples on identical matches)',
        allScope: 'Per-model totals (no shared games yet)',
        baseLbl: 'Model A',
        targetLbl: 'Model B',
        swapTip: 'Swap A / B',
        metric: 'Metric',
        diff: `Delta (${metaB.shortLabel} - ${metaA.shortLabel})`,
        corr: 'Rating Correlation',
        avgDiff: 'Avg Rating Delta',
        matchDiff: 'Match Rate Delta',
        badDiff: 'Bad Rate Delta',
        styleTitle: `Call & Riichi Style (Actual vs ${metaA.shortLabel} vs ${metaB.shortLabel})`,
        actual: 'Actual',
        bdTitle: 'Category & Situation Comparison',
        gamesTitle: 'Per-Game Side-by-Side (Recent 30 Shared)',
        thTime: 'Date',
        thRank: 'Rank',
        thOpen: 'Review',
        noShared: 'No games reviewed by both selected models yet. Try another model pair or wait for analysis.',
      } : {
        title: `${metaA.label} × ${metaB.label} 병행 비교 분석`,
        sub: (n, ga, gb) => `공통 분석 ${n}국 (${metaA.shortLabel} ${ga}국 / ${metaB.shortLabel} ${gb}국)`,
        sharedScope: '공통 대국 기준 (동일 패보 직접 비교)',
        allScope: '모델별 전체 기준 (아직 공통 분석 대국 없음)',
        baseLbl: '기준 A',
        targetLbl: '비교 B',
        swapTip: 'A / B 바꾸기',
        metric: '지표',
        diff: `차이 (${metaB.shortLabel} - ${metaA.shortLabel})`,
        corr: '레이팅 상관계수',
        avgDiff: '평균 레이팅 차',
        matchDiff: '일치율 차',
        badDiff: '악수율 차',
        styleTitle: `후로·리치 성향 비교 (실측 vs ${metaA.shortLabel} vs ${metaB.shortLabel})`,
        actual: '실측',
        bdTitle: '상황·분류별 모델 비교',
        gamesTitle: '공통 대국별 비교 (최근 30국)',
        thTime: '대국 일시',
        thRank: '순위',
        thOpen: '복기',
        noShared: '선택한 두 모델 모두로 복기된 공통 대국이 아직 없습니다. 다른 모델 조합을 선택해 보세요.',
      }));

      const fmtDelta = (va, vb, suffix = '', invert = false) => {
        if (va == null || vb == null) return '-';
        const d = Number(vb) - Number(va);
        const cls = Math.abs(d) < 0.05 ? 'muted' : ((invert ? d < 0 : d > 0) ? 'pos' : 'neg');
        return `<span class="${cls}" style="font-weight:700;">${d > 0 ? '+' : ''}${d.toFixed(2)}${suffix}</span>`;
      };

      const gradeLbl = lang === 'zh-tw' ? '綜合等級' : (lang === 'ja' ? '総合ランク' : (lang === 'en' ? 'Avg Grade' : '평균 등급'));
      const kpiRows = [
        { label: gradeLbl, a: sA.grade ? renderGradeBadge(sA.grade, { size: 'sm' }) : '-', b: sB.grade ? renderGradeBadge(sB.grade, { size: 'sm' }) : '-', d: '-' },
        { label: tx.rating, a: sA.rating != null ? renderRatingPill(sA.rating) : '-', b: sB.rating != null ? renderRatingPill(sB.rating) : '-', d: fmtDelta(sA.rating, sB.rating) },
        { label: tx.matchRate, a: fmtPct(sA.match_rate), b: fmtPct(sB.match_rate), d: fmtDelta(sA.match_rate, sB.match_rate, '%p') },
        { label: tx.top3Rate, a: fmtPct(sA.top3_rate), b: fmtPct(sB.top3_rate), d: fmtDelta(sA.top3_rate, sB.top3_rate, '%p') },
        { label: tx.badRate, a: fmtPct(sA.bad_move_rate), b: fmtPct(sB.bad_move_rate), d: fmtDelta(sA.bad_move_rate, sB.bad_move_rate, '%p', true) },
        { label: tx.majorRate, a: fmtPct(sA.major_blunder_rate), b: fmtPct(sB.major_blunder_rate), d: fmtDelta(sA.major_blunder_rate, sB.major_blunder_rate, '%p', true) },
        { label: tx.blundersPerGame, a: fmtNum(sA.blunders_per_game, 2), b: fmtNum(sB.blunders_per_game, 2), d: fmtDelta(sA.blunders_per_game, sB.blunders_per_game, '', true) },
      ];

      const aStyle = sA.style || {};
      const bStyle = sB.style || {};
      const aBd = sA.breakdown || {};
      const bBd = sB.breakdown || {};
      const bdDefs = [
        { label: categoryLabel('discard', lang), a: aBd.by_category?.discard, b: bBd.by_category?.discard },
        { label: categoryLabel('call', lang), a: aBd.by_category?.call, b: bBd.by_category?.call },
        { label: categoryLabel('riichi', lang), a: aBd.by_category?.riichi, b: bBd.by_category?.riichi },
        { label: tx.sitTedashi, a: aBd.by_situation?.tedashi, b: bBd.by_situation?.tedashi },
        { label: tx.sitRiichi, a: aBd.by_situation?.facing_riichi, b: bBd.by_situation?.facing_riichi },
        { label: tx.shTenpai, a: aBd.by_shanten?.tenpai, b: bBd.by_shanten?.tenpai },
        { label: tx.shIishanten, a: aBd.by_shanten?.iishanten, b: bBd.by_shanten?.iishanten },
        { label: tx.stageEarly, a: aBd.by_stage?.early, b: bBd.by_stage?.early },
        { label: tx.stageMid, a: aBd.by_stage?.mid, b: bBd.by_stage?.mid },
        { label: tx.stageLate, a: aBd.by_stage?.late, b: bBd.by_stage?.late },
        { label: tx.sitAllLast, a: aBd.by_situation?.all_last, b: bBd.by_situation?.all_last },
      ];

      const hasExtraInPair = isExtraModel(modelA) || isExtraModel(modelB);
      const hasMiaiInPair = isMiaiModel(modelA) || isMiaiModel(modelB);
      const cmpDescTxt = (hasMiaiInPair && hasExtraInPair)
        ? (lang === 'zh-tw'
          ? 'Miai 為比 Epsilon Prism 更強的 AI，Kraken · Orca · Neptune 為比 alpha-2 更強的 AI 模型。'
          : (lang === 'ja'
            ? 'MiaiはEpsilon Prismより強いAI、Kraken・Orca・Neptuneはalpha-2より強いAIモデルです。'
            : (lang === 'en'
              ? 'Miai is stronger than Epsilon Prism, and Kraken / Orca / Neptune are stronger than alpha-2.'
              : 'Miai는 Epsilon Prism보다, Kraken · Orca · Neptune은 alpha-2보다 강한 AI 모델입니다.')))
        : (hasMiaiInPair
          ? (lang === 'zh-tw'
            ? 'Miai 為比 Epsilon Prism 更強的 AI 模型。'
            : (lang === 'ja'
              ? 'MiaiはEpsilon Prismより強いAIモデルです。'
              : (lang === 'en'
                ? 'Miai is a stronger AI model than Epsilon Prism.'
                : 'Miai는 Epsilon Prism보다 강한 AI 모델입니다.')))
          : (hasExtraInPair
            ? (lang === 'zh-tw'
              ? 'Kraken · Orca · Neptune 為比 alpha-2 更強的 AI 模型（alpha-2 與 Epsilon Prism 水準相當）。'
              : (lang === 'ja'
                ? 'Kraken・Orca・Neptuneはalpha-2より強いAIモデルです（alpha-2はEpsilon Prismと同等水準）。'
                : (lang === 'en'
                  ? 'Kraken, Orca, and Neptune are stronger AI models than alpha-2 (alpha-2 is comparable to Epsilon Prism).'
                  : 'Kraken · Orca · Neptune은 alpha-2보다 강한 AI 모델입니다. (alpha-2는 Epsilon Prism과 비슷한 수준)')))
            : (lang === 'zh-tw'
              ? 'alpha-2 是與 Epsilon Prism 水準相當的 AI。'
              : (lang === 'ja'
                ? 'alpha-2はEpsilon Prismと同等水準のAIです。'
                : (lang === 'en'
                  ? 'alpha-2 is an AI comparable in strength to Epsilon Prism.'
                  : 'alpha-2는 Epsilon Prism과 비슷한 수준의 AI입니다.')))));

      const renderPickerChips = (side, selectedId) => pickerModels.map((mk) => {
        const mm = getCompareModelMeta(mk);
        const cnt = countForModel(mk);
        const isAct = mk === selectedId;
        return `<button type="button" class="ai-cmp-chip ${mm.chipCls}${isAct ? ' active' : ''}" data-cmp-pick-${side}="${esc(mk)}"><i class="ai-legend-dot" style="background:${mm.color};"></i>${esc(mm.shortLabel)}<span class="ai-cmp-chip-cnt">${cnt}</span></button>`;
      }).join('');

      return `
        <div class="ai-cmp-wrap">
          <div class="ai-cmp-picker-bar">
            <div class="ai-cmp-picker-group">
              <span class="ai-cmp-picker-lbl">${esc(cTx.baseLbl)}</span>
              <div class="ai-cmp-chips">${renderPickerChips('a', modelA)}</div>
            </div>
            <button type="button" class="ai-cmp-swap-btn" data-cmp-swap="1" title="${esc(cTx.swapTip)}" aria-label="${esc(cTx.swapTip)}">⇄</button>
            <div class="ai-cmp-picker-group">
              <span class="ai-cmp-picker-lbl">${esc(cTx.targetLbl)}</span>
              <div class="ai-cmp-chips">${renderPickerChips('b', modelB)}</div>
            </div>
          </div>

          <div class="ai-cmp-banner" style="border-color:${metaB.color}55;background:linear-gradient(90deg, ${metaA.color}16, ${metaB.color}16);">
            <div>
              <strong>${esc(cTx.title)}</strong>
              <span class="muted" style="margin-left:8px;">${esc(cTx.sub(sharedCount, mA.games_reviewed || 0, mB.games_reviewed || 0))}</span>
              <div class="muted" style="font-size:12px;margin-top:3px;">${esc(cmpDescTxt)}</div>
            </div>
            <span class="ai-pill">${esc(sharedCount > 0 ? cTx.sharedScope : cTx.allScope)}</span>
          </div>

          <div class="ai-kpi-grid">
            <div class="ai-kpi-card ${metaA.cardCls}">
              <span><i class="ai-legend-dot" style="background:${metaA.color};"></i>${esc(metaA.label)}</span>
              <strong class="${(sA.rating || 0) >= 85 ? 'pos' : ''}">${sA.rating != null ? Number(sA.rating).toFixed(2) : '-'}</strong>
              <small class="ai-kpi-dual-val"><span>${esc(gradeLbl)}</span>${sA.grade ? renderGradeBadge(sA.grade, { size: 'xs' }) : '<span class="muted">-</span>'}<span>· ${sA.games_reviewed || 0}G</span></small>
            </div>
            <div class="ai-kpi-card ${metaB.cardCls}">
              <span><i class="ai-legend-dot" style="background:${metaB.color};"></i>${esc(metaB.label)}</span>
              <strong class="${(sB.rating || 0) >= 85 ? 'pos' : ''}">${sB.rating != null ? Number(sB.rating).toFixed(2) : '-'}</strong>
              <small class="ai-kpi-dual-val"><span>${esc(gradeLbl)}</span>${sB.grade ? renderGradeBadge(sB.grade, { size: 'xs' }) : '<span class="muted">-</span>'}<span>· ${sB.games_reviewed || 0}G</span></small>
            </div>
            <div class="ai-kpi-card">
              <span>${esc(cTx.avgDiff)}</span>
              <strong>${shared.rating_diff_avg != null ? `${shared.rating_diff_avg > 0 ? '+' : ''}${Number(shared.rating_diff_avg).toFixed(2)}` : '-'}</strong>
              <small>${esc(cTx.matchDiff)}: ${shared.match_rate_diff_avg != null ? `${shared.match_rate_diff_avg > 0 ? '+' : ''}${Number(shared.match_rate_diff_avg).toFixed(1)}%p` : '-'} · ${esc(cTx.badDiff)}: ${shared.bad_rate_diff_avg != null ? `${shared.bad_rate_diff_avg > 0 ? '+' : ''}${Number(shared.bad_rate_diff_avg).toFixed(1)}%p` : '-'}</small>
            </div>
            <div class="ai-kpi-card">
              <span>${esc(cTx.corr)}</span>
              <strong>${shared.rating_correlation != null ? Number(shared.rating_correlation).toFixed(3) : '-'}</strong>
              <small>n = ${sharedCount}</small>
            </div>
          </div>

          ${sharedGames.length ? `<div style="margin:12px 0;">${renderDualTrendSvg(sharedGames, lang, metaA, metaB)}</div>` : `<div class="notice-line" style="margin:10px 0;">${esc(cTx.noShared)}</div>`}

          <div class="table-wrap" style="margin:12px 0;">
            <table class="tbl ai-bd-tbl">
              <thead>
                <tr>
                  <th>${esc(cTx.metric)}</th>
                  <th>${renderModelPill(modelA)}</th>
                  <th>${renderModelPill(modelB)}</th>
                  <th>${esc(cTx.diff)}</th>
                </tr>
              </thead>
              <tbody>
                ${kpiRows.map((r) => `
                  <tr>
                    <td><strong>${esc(r.label)}</strong></td>
                    <td>${r.a}</td>
                    <td>${r.b}</td>
                    <td>${r.d}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>

          <div class="ai-style-grid" style="grid-template-columns:repeat(auto-fit,minmax(260px,1fr));margin:12px 0;">
            <div class="ai-style-card">
              <div class="row-gap" style="justify-content:space-between;margin-bottom:6px;">
                <strong>${esc(tx.callStyle)}</strong>
                <span class="muted">${esc(cTx.actual)} ${fmtPct(aStyle.call_rate_actual ?? bStyle.call_rate_actual)}</span>
              </div>
              <div class="ai-cmp-style-row"><span>${esc(metaA.label)}</span><strong>${fmtPct(aStyle.call_rate_ai)}</strong><span class="ai-pill ${metaA.pillCls}">${esc(tendencyLabel(aStyle.call_tendency, 'call', lang))}</span></div>
              <div class="ai-cmp-style-row"><span>${esc(metaB.label)}</span><strong>${fmtPct(bStyle.call_rate_ai)}</strong><span class="ai-pill ${metaB.pillCls}">${esc(tendencyLabel(bStyle.call_tendency, 'call', lang))}</span></div>
            </div>
            <div class="ai-style-card">
              <div class="row-gap" style="justify-content:space-between;margin-bottom:6px;">
                <strong>${esc(tx.riichiStyle)}</strong>
                <span class="muted">${esc(cTx.actual)} ${fmtPct(aStyle.riichi_rate_actual ?? bStyle.riichi_rate_actual)}</span>
              </div>
              <div class="ai-cmp-style-row"><span>${esc(metaA.label)}</span><strong>${fmtPct(aStyle.riichi_rate_ai)}</strong><span class="ai-pill ${metaA.pillCls}">${esc(tendencyLabel(aStyle.riichi_tendency, 'riichi', lang))}</span></div>
              <div class="ai-cmp-style-row"><span>${esc(metaB.label)}</span><strong>${fmtPct(bStyle.riichi_rate_ai)}</strong><span class="ai-pill ${metaB.pillCls}">${esc(tendencyLabel(bStyle.riichi_tendency, 'riichi', lang))}</span></div>
            </div>
          </div>

          <div style="margin:14px 0;">
            <div class="muted" style="margin-bottom:6px;">${esc(cTx.bdTitle)}</div>
            <div class="table-wrap">
              <table class="tbl ai-bd-tbl">
                <thead>
                  <tr>
                    <th>${esc(tx.thGroup)}</th>
                    <th>${esc(metaA.shortLabel)} ${esc(tx.thRating)}</th>
                    <th>${esc(metaA.shortLabel)} ${esc(tx.thMatch)}</th>
                    <th>${esc(metaA.shortLabel)} ${esc(tx.thBad)}</th>
                    <th>${esc(metaB.shortLabel)} ${esc(tx.thRating)}</th>
                    <th>${esc(metaB.shortLabel)} ${esc(tx.thMatch)}</th>
                    <th>${esc(metaB.shortLabel)} ${esc(tx.thBad)}</th>
                    <th>Δ ${esc(tx.thRating)}</th>
                    <th>Δ ${esc(tx.thBad)}</th>
                  </tr>
                </thead>
                <tbody>
                  ${bdDefs.map((r) => `
                    <tr>
                      <td><strong>${esc(r.label)}</strong></td>
                      <td>${renderRatingPill(r.a?.rating)}</td>
                      <td>${fmtPct(r.a?.match_rate)}</td>
                      <td class="${(r.a?.bad_move_rate || 0) >= 12 ? 'neg' : ''}">${fmtPct(r.a?.bad_move_rate)}</td>
                      <td>${renderRatingPill(r.b?.rating)}</td>
                      <td>${fmtPct(r.b?.match_rate)}</td>
                      <td class="${(r.b?.bad_move_rate || 0) >= 12 ? 'neg' : ''}">${fmtPct(r.b?.bad_move_rate)}</td>
                      <td>${fmtDelta(r.a?.rating, r.b?.rating)}</td>
                      <td>${fmtDelta(r.a?.bad_move_rate, r.b?.bad_move_rate, '%p', true)}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </div>

          ${sharedGames.length ? `
            <div style="margin:14px 0;">
              <div class="muted" style="margin-bottom:6px;">${esc(cTx.gamesTitle)}</div>
              <div class="table-wrap">
                <table class="tbl ai-bd-tbl">
                  <thead>
                    <tr>
                      <th>${esc(cTx.thTime)}</th>
                      <th>${esc(cTx.thRank)}</th>
                      <th>${esc(metaA.label)}</th>
                      <th>${esc(metaB.label)}</th>
                      <th>Δ</th>
                      <th>${esc(cTx.thOpen)}</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${[...sharedGames].reverse().map((g) => {
                      const ga = g.a || g.prism || {};
                      const gb = g.b || g.holo2 || {};
                      const hrefA = reviewUrl(g.paipu_id, { seat: g.seat_id, round: 0, step: 0, model: modelA });
                      const hrefB = reviewUrl(g.paipu_id, { seat: g.seat_id, round: 0, step: 0, model: modelB });
                      const aBad = ga.bad_move_rate != null ? ga.bad_move_rate : (ga.decisions > 0 ? (ga.bad_moves / ga.decisions) * 100 : null);
                      const bBad = gb.bad_move_rate != null ? gb.bad_move_rate : (gb.decisions > 0 ? (gb.bad_moves / gb.decisions) * 100 : null);
                      return `
                        <tr>
                          <td class="muted">${esc(fmtTime(g.start_at))}</td>
                          <td>${g.rank ? `<span class="r-sq r-4p-${g.rank}">${g.rank}</span>` : '-'}</td>
                          <td>${renderRatingPill(ga.rating)} <span class="muted" style="font-size:11px;">${fmtPct(ga.match_rate)}</span> · <span class="${(aBad || 0) >= 12 ? 'neg' : 'muted'}" style="font-size:11px;">${esc(tx.thBad)} ${fmtPct(aBad)}</span></td>
                          <td>${renderRatingPill(gb.rating)} <span class="muted" style="font-size:11px;">${fmtPct(gb.match_rate)}</span> · <span class="${(bBad || 0) >= 12 ? 'neg' : 'muted'}" style="font-size:11px;">${esc(tx.thBad)} ${fmtPct(bBad)}</span></td>
                          <td>${fmtDelta(ga.rating, gb.rating)}</td>
                          <td style="white-space:nowrap;">
                            <a class="btn btn-sm ${metaA.btnCls}" href="${esc(hrefA)}" data-spa-review="${esc(hrefA)}">${esc(metaA.shortLabel)}</a>
                            <a class="btn btn-sm ${metaB.btnCls}" href="${esc(hrefB)}" data-spa-review="${esc(hrefB)}">${esc(metaB.shortLabel)}</a>
                          </td>
                        </tr>
                      `;
                    }).join('')}
                  </tbody>
                </table>
              </div>
            </div>
          ` : ''}
        </div>
      `;
    }

    // ------------------------------------------------------------------
    // Player Detail -> "AI 복기" Tab (Multi-model + Comparison + East separate)
    // ------------------------------------------------------------------
    let selectedAiModel4p = 'auto'; // 'auto' | 'kraken' | 'miai-b' | 'epsilon-prism-v760' | 'holo-2' | 'miai-a' | 'miai-c' | 'miai-h' | 'orca' | 'neptune' | 'compare'
    let selectedAiModel3p = 'epsilon-prism-3p-u3-v413'; // 'epsilon-prism-3p-u3-v413' | 'miai-3p-b' | 'miai-3p-a' | 'miai-3p-c'
    let selectedCompareA = 'epsilon-prism-v760';
    let selectedCompareB = 'kraken';
    let selectedAiRoom = 'all'; // Always defaults to all rooms (전체 방) per player/mode
    let selectedAiScope = 'south'; // Preserves south/east scope across date range updates for same player/mode
    let lastAiPlayerCtx = '';
    let aiTabLoadSeq = 0;

    // Client-side SWR cache + in-flight dedup for instant 0ms AI sub-tab switching
    const AI_TAB_CACHE_FRESH_MS = 90 * 1000;
    const AI_TAB_CACHE_MAX_STALE_MS = 300 * 1000;
    const AI_TAB_CACHE_MAX = 48;
    const aiTabCache = new Map(); // cacheKey -> { ts, data }
    const aiTabInflight = new Map(); // fetchKey -> Promise<data>

    function makeAiTabCacheKey(playerKey, mode, scope, room, modelKey, f) {
      return [
        String(playerKey || '').toLowerCase(),
        mode === '3p' ? '3p' : '4p',
        scope || 'south',
        room || 'all',
        modelKey || 'auto',
        Number(f?.startTs || 0),
        Number(f?.endTs || 0),
        Number(f?.limit || 0),
      ].join('|');
    }

    function putAiTabCache(key, data) {
      if (!key || !data) return;
      aiTabCache.delete(key);
      aiTabCache.set(key, { ts: Date.now(), data });
      while (aiTabCache.size > AI_TAB_CACHE_MAX) {
        const oldest = aiTabCache.keys().next().value;
        aiTabCache.delete(oldest);
      }
    }

    function getAiTabCache(key) {
      const hit = aiTabCache.get(key);
      if (!hit) return null;
      const age = Date.now() - hit.ts;
      if (age > AI_TAB_CACHE_MAX_STALE_MS) {
        aiTabCache.delete(key);
        return null;
      }
      return { data: hit.data, fresh: age < AI_TAB_CACHE_FRESH_MS };
    }

    function fetchAiTabPayload(playerKey, mode, scope, room, reqModel, f, { timeoutMs = 15000, cmpA = '', cmpB = '', bg = false } = {}) {
      const is4p = mode !== '3p';
      const q = new URLSearchParams({
        mode,
        round: scope,
        room,
      });
      if (reqModel && reqModel !== 'auto' && reqModel !== 'compare') {
        q.set('model', reqModel);
      }
      if (is4p && cmpA && cmpB) {
        q.set('cmp_a', cmpA);
        q.set('cmp_b', cmpB);
      }
      if (bg) {
        q.set('bg', '1');
      }
      if (f.startTs > 0) q.set('start_ts', String(f.startTs));
      if (f.endTs > 0) q.set('end_ts', String(f.endTs));
      if (f.limit > 0) q.set('limit', String(f.limit));
      const url = `/api/portal/players/${encodeURIComponent(playerKey)}/ai-stats?${q.toString()}`;
      const existing = aiTabInflight.get(url);
      if (existing) return existing;

      const prom = (async () => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        let resp;
        try {
          resp = await fetch(url, { cache: 'no-store', signal: ctrl.signal });
        } finally {
          clearTimeout(timer);
        }
        const data = await resp.json();
        if (!resp.ok || !data.ok) throw new Error(data.error || `HTTP ${resp.status}`);
        const effM = data.ai?.selected_model || data.ai?.model_version || reqModel;
        const effRm = String(data.ai?.room_group || room || 'all');
        putAiTabCache(makeAiTabCacheKey(playerKey, mode, scope, effRm, effM, f), data);
        if (reqModel === 'auto') {
          putAiTabCache(makeAiTabCacheKey(playerKey, mode, scope, effRm, 'auto', f), data);
        }
        if (is4p && data.ai?.comparison) {
          const cA = data.ai.comparison.model_a || cmpA || 'epsilon-prism-v760';
          const cB = data.ai.comparison.model_b || cmpB || 'kraken';
          putAiTabCache(makeAiTabCacheKey(playerKey, mode, scope, effRm, `compare:${cA}:${cB}`, f), data);
        }
        return data;
      })().finally(() => {
        aiTabInflight.delete(url);
      });
      aiTabInflight.set(url, prom);
      return prom;
    }

    function scheduleSiblingAiPrefetch(playerKey, mode, scope, room, resolvedModel, f) {
      const targets = mode === '3p'
        ? (resolvedModel === 'miai-3p-b' ? ['epsilon-prism-3p-u3-v413'] : ['miai-3p-b'])
        : (resolvedModel === 'kraken'
          ? ['miai-b', 'epsilon-prism-v760']
          : (resolvedModel === 'miai-b'
            ? ['kraken', 'epsilon-prism-v760']
            : ['kraken', 'miai-b']));
      setTimeout(() => {
        for (const m of targets) {
          const ck = makeAiTabCacheKey(playerKey, mode, scope, room, m, f);
          const hit = getAiTabCache(ck);
          if (hit && hit.fresh) continue;
          fetchAiTabPayload(playerKey, mode, scope, room, m, f, { timeoutMs: 15000, bg: true }).catch(() => {});
        }
      }, 120);
    }

    function renderAiSkeletonHtml() {
      return `
        <div class="ai-skel-wrap" aria-busy="true">
          <div class="ai-skel-bar"></div>
          <div class="ai-skel-grid">
            <div class="ai-skel-card"></div>
            <div class="ai-skel-card"></div>
            <div class="ai-skel-card"></div>
            <div class="ai-skel-card"></div>
            <div class="ai-skel-card"></div>
            <div class="ai-skel-card"></div>
          </div>
          <div class="ai-skel-box"></div>
        </div>
      `;
    }

    async function loadPlayerAiTab(detail, panelEl, scopeOverride = null, modelOverride = null, roomOverride = null, opts = null) {
      if (!panelEl || !detail) return;
      const loadSeq = ++aiTabLoadSeq;
      const lang = getCurrentLang();
      const tx = T();

      const ctxKey = `${String(detail.player?.url_key || '').toLowerCase()}:${detail.mode === '3p' ? '3p' : '4p'}`;
      if (ctxKey !== lastAiPlayerCtx) {
        lastAiPlayerCtx = ctxKey;
        selectedAiRoom = 'all';
        selectedAiScope = 'south';
        selectedAiModel3p = 'epsilon-prism-3p-u3-v413';
        selectedCompareA = 'epsilon-prism-v760';
        selectedCompareB = 'kraken';
      }
      if (roomOverride !== null && roomOverride !== undefined) {
        selectedAiRoom = String(roomOverride || 'all').trim().toLowerCase() || 'all';
      }
      if (scopeOverride === 'east' || scopeOverride === 'south') {
        selectedAiScope = scopeOverride;
      }

      const f = getCurrentFilters();
      // Default strictly to South (반장전) across ALL rooms (전체 방), independent of player-page room auto-default
      const activeScope = scopeOverride || selectedAiScope || 'south';
      const activeRoom = selectedAiRoom || 'all';
      const is4p = detail.mode !== '3p';
      if (modelOverride) {
        if (is4p) selectedAiModel4p = modelOverride;
        else if (VALID_3P_AI_MODELS.has(modelOverride)) selectedAiModel3p = modelOverride;
      }
      if (opts && opts.cmpA && VALID_4P_AI_MODELS.has(opts.cmpA)) {
        selectedCompareA = opts.cmpA;
      }
      if (opts && opts.cmpB && VALID_4P_AI_MODELS.has(opts.cmpB)) {
        selectedCompareB = opts.cmpB;
      }
      if (selectedCompareA === selectedCompareB) {
        selectedCompareB = selectedCompareA === 'kraken' ? 'epsilon-prism-v760' : 'kraken';
      }
      const isCompareView = is4p && selectedAiModel4p === 'compare';
      const activeCmpA = isCompareView ? selectedCompareA : '';
      const activeCmpB = isCompareView ? selectedCompareB : '';
      if (is4p && opts && opts.userClick && typeof syncAiModelUrl === 'function') {
        const cmpSlugTag = isCompareView && opts.cmpChanged
          ? `${getCompareModelMeta(activeCmpA).slug}_vs_${getCompareModelMeta(activeCmpB).slug}`
          : '';
        syncAiModelUrl(selectedAiModel4p, {
          replace: Boolean(opts.cmpChanged),
          compareTag: cmpSlugTag,
          report: true,
        });
      }
      const reqModel = is4p
        ? (VALID_4P_AI_MODELS.has(selectedAiModel4p) ? selectedAiModel4p : 'auto')
        : (VALID_3P_AI_MODELS.has(selectedAiModel3p) ? selectedAiModel3p : 'epsilon-prism-3p-u3-v413');

      const cacheLookupModel = isCompareView ? `compare:${activeCmpA}:${activeCmpB}` : reqModel;
      const cacheKey = makeAiTabCacheKey(detail.player.url_key, detail.mode, activeScope, activeRoom, cacheLookupModel, f);
      const cached = getAiTabCache(cacheKey);

      const renderAiPayload = (data) => {
        panelEl.classList.remove('ai-panel-loading');
        const ai = data.ai || {};
        const comp = ai.comparison || null;
        const availModels = ai.available_models || {};
        const effModel = ai.selected_model || ai.model_version || reqModel;
        const effModelLow = String(effModel || '').trim().toLowerCase();
        const isHolo2 = effModelLow === 'holo-2' || effModelLow === 'alpha-2';
        const isExtraEff = isExtraModel(effModelLow);
        const isMiaiEff = isMiaiModel(effModelLow);
        const resolvedModel = isCompareView ? 'compare' : effModel;
        if (is4p) {
          selectedAiModel4p = resolvedModel;
          if (typeof syncAiModelUrl === 'function') {
            syncAiModelUrl(resolvedModel, { replace: true });
          }
        } else if (VALID_3P_AI_MODELS.has(effModelLow)) {
          selectedAiModel3p = effModelLow;
        }
        const queue = data.queue || {};
        const qModelMap = queue.by_model || {};
        const qMode = (qModelMap[effModel]) || (queue.by_mode && queue.by_mode[detail.mode]) || queue.counts || {};
        const qTotal = (qMode.done || 0) + (qMode.pending || 0) + (qMode.claimed || 0) + (qMode.failed || 0);
        const avail = ai.available_rounds || { south: Number(ai.south_games || 0), east: Number(ai.east_games || 0) };
        const availSouth = Number(avail.south || 0);
        const availEast = Number(avail.east || 0);

        if (scopeOverride === null && activeRoom === 'all' && !ai.games_reviewed && availSouth === 0 && availEast > 0) {
          loadPlayerAiTab(detail, panelEl, 'east', selectedAiModel4p, activeRoom);
          return true;
        }

        const effRoom = String(ai.room_group || activeRoom || 'all');
        scheduleSiblingAiPrefetch(detail.player.url_key, detail.mode, activeScope, effRoom, resolvedModel, f);
        const availRooms = Array.isArray(ai.available_room_groups) ? ai.available_room_groups : [];
        const fmtRgLabel = (rg) => {
          if (typeof fmtRoomGroupName === 'function') {
            const lbl = fmtRoomGroupName(rg);
            if (lbl) return lbl;
          }
          if (lang === 'zh-tw') return rg['name_zh-tw'] || rg.name_ja || rg.name_ko || rg.id;
          if (lang === 'ja') return rg.name_ja || rg.name_ko || rg.id;
          if (lang === 'en') return rg.name_en || rg.name_ko || rg.id;
          return rg.name_ko || rg.id;
        };
        const hasRoomChips = availRooms.length > 0 || effRoom !== 'all';
        const aiDateRangeHtml = typeof renderDateRangeDropdown === 'function'
          ? renderDateRangeDropdown(detail.filters?.earliest_game_at, detail.filters?.latest_game_at, { idPrefix: 'ai-dr' })
          : '';
        const roomFilterHtml = (hasRoomChips || aiDateRangeHtml) ? `
          <div class="ai-room-filter-bar">
            ${hasRoomChips ? `
              <span class="ai-room-filter-lbl muted">${esc(tx.aiRoomFilterLbl)}</span>
              <div class="chips">
                <button type="button" class="chip${effRoom === 'all' ? ' active' : ''}" data-ai-room="all">${esc(tx.aiRoomAll)}</button>
                ${availRooms.map((rg) => `<button type="button" class="chip${effRoom === String(rg.id) ? ' active' : ''}" data-ai-room="${esc(rg.id)}">${esc(fmtRgLabel(rg))} ${Number(rg.count || 0)}</button>`).join('')}
              </div>
            ` : ''}
            ${aiDateRangeHtml ? `
              ${hasRoomChips ? '<span class="ai-filter-sep" aria-hidden="true"></span>' : ''}
              <div class="ai-period-filter">${aiDateRangeHtml}</div>
            ` : ''}
          </div>
        ` : '';

        const scopeSwitchHtml = `
          <div class="seg" role="tablist" aria-label="AI Round Scope">
            <button type="button" class="seg-btn${activeScope === 'south' ? ' active' : ''}" data-ai-scope="south">${esc(tx.aiScopeSouth(availSouth))}</button>
            <button type="button" class="seg-btn${activeScope === 'east' ? ' active' : ''}" data-ai-scope="east">${esc(tx.aiScopeEast(availEast))}</button>
          </div>
        `;
        const cmpLabel = lang === 'zh-tw' ? '比較分析' : (lang === 'ja' ? '比較分析' : (lang === 'en' ? 'Compare' : '비교 분석'));
        const krakenCnt = Number(availModels.kraken ?? 0);
        const miaiBCnt = Number(availModels['miai-b'] ?? 0);
        const miaiACnt = Number(availModels['miai-a'] ?? 0);
        const miaiCCnt = Number(availModels['miai-c'] ?? 0);
        const miaiHCnt = Number(availModels['miai-h'] ?? 0);
        const orcaCnt = Number(availModels.orca ?? 0);
        const neptuneCnt = Number(availModels.neptune ?? 0);
        const prismCnt = Number(availModels['epsilon-prism-v760'] ?? comp?.models?.['epsilon-prism-v760']?.games_reviewed ?? 0);
        const holo2Cnt = Number(availModels['holo-2'] ?? comp?.models?.['holo-2']?.games_reviewed ?? 0);
        const sharedCnt = Number(comp?.shared_games_count || 0);
        const prism3pCnt = Number(availModels['epsilon-prism-3p-u3-v413'] ?? 0);
        const miai3pBCnt = Number(availModels['miai-3p-b'] ?? 0);
        const miai3pACnt = Number(availModels['miai-3p-a'] ?? 0);
        const miai3pCCnt = Number(availModels['miai-3p-c'] ?? 0);
        const aiModelHref = (mv) => {
          const low = String(mv || '').toLowerCase();
          const slug = low === 'kraken'
            ? 'kraken'
            : (isMiaiModel(low)
              ? low
              : (low === 'orca'
                ? 'orca'
                : (low === 'neptune'
                  ? 'neptune'
                  : (low === 'holo-2' ? 'alpha-2' : (low === 'compare' ? 'compare' : 'prism')))));
          const base = typeof withLangPath === 'function'
            ? withLangPath(`/player/${encodeURIComponent(detail.player.url_key)}/${detail.mode}/ai/${slug}`)
            : `/player/${encodeURIComponent(detail.player.url_key)}/${detail.mode}/ai/${slug}`;
          return `${base}${window.location.search || ''}`;
        };
        const modelSwitchHtml = is4p ? `
          <div class="seg ai-model-seg" role="tablist" aria-label="AI Model">
            <a class="seg-btn${!isCompareView && effModelLow === 'kraken' ? ' active is-kraken-seg' : ''}" href="${esc(aiModelHref('kraken'))}" data-ai-model="kraken">Kraken (${krakenCnt})</a>
            <a class="seg-btn${!isCompareView && effModelLow === 'miai-b' ? ' active is-miai-seg is-miai-b' : ''}" href="${esc(aiModelHref('miai-b'))}" data-ai-model="miai-b">Miai B (${miaiBCnt})</a>
            <a class="seg-btn${!isCompareView && !isHolo2 && !isExtraEff && !isMiaiEff ? ' active' : ''}" href="${esc(aiModelHref('epsilon-prism-v760'))}" data-ai-model="epsilon-prism-v760">Prism v760 (${prismCnt})</a>
            ${(holo2Cnt > 0 || isHolo2) ? `<a class="seg-btn${!isCompareView && isHolo2 ? ' active is-holo2-seg' : ''}" href="${esc(aiModelHref('holo-2'))}" data-ai-model="holo-2">alpha-2 (${holo2Cnt})</a>` : ''}
            ${(miaiACnt > 0 || effModelLow === 'miai-a') ? `<a class="seg-btn${!isCompareView && effModelLow === 'miai-a' ? ' active is-miai-seg is-miai-a' : ''}" href="${esc(aiModelHref('miai-a'))}" data-ai-model="miai-a">Miai A (${miaiACnt})</a>` : ''}
            ${(miaiCCnt > 0 || effModelLow === 'miai-c') ? `<a class="seg-btn${!isCompareView && effModelLow === 'miai-c' ? ' active is-miai-seg is-miai-c' : ''}" href="${esc(aiModelHref('miai-c'))}" data-ai-model="miai-c">Miai C (${miaiCCnt})</a>` : ''}
            ${(miaiHCnt > 0 || effModelLow === 'miai-h') ? `<a class="seg-btn${!isCompareView && effModelLow === 'miai-h' ? ' active is-miai-seg is-miai-h' : ''}" href="${esc(aiModelHref('miai-h'))}" data-ai-model="miai-h">Miai H (${miaiHCnt})</a>` : ''}
            ${(orcaCnt > 0 || effModelLow === 'orca') ? `<a class="seg-btn${!isCompareView && effModelLow === 'orca' ? ' active is-orca-seg' : ''}" href="${esc(aiModelHref('orca'))}" data-ai-model="orca">Orca (${orcaCnt})</a>` : ''}
            ${(neptuneCnt > 0 || effModelLow === 'neptune') ? `<a class="seg-btn${!isCompareView && effModelLow === 'neptune' ? ' active is-neptune-seg' : ''}" href="${esc(aiModelHref('neptune'))}" data-ai-model="neptune">Neptune (${neptuneCnt})</a>` : ''}
            <a class="seg-btn${isCompareView ? ' active' : ''}" href="${esc(aiModelHref('compare'))}" data-ai-model="compare">${esc(cmpLabel)}${sharedCnt > 0 ? ` (${sharedCnt})` : ''}</a>
          </div>
        ` : `
          <div class="seg ai-model-seg" role="tablist" aria-label="AI Model">
            <a class="seg-btn${!isMiaiEff ? ' active' : ''}" href="${esc(aiModelHref('epsilon-prism-3p-u3-v413'))}" data-ai-model="epsilon-prism-3p-u3-v413">Prism 3P (${prism3pCnt})</a>
            <a class="seg-btn${effModelLow === 'miai-3p-b' ? ' active is-miai-seg is-miai-3p-b' : ''}" href="${esc(aiModelHref('miai-3p-b'))}" data-ai-model="miai-3p-b">Miai 3P B (${miai3pBCnt})</a>
            ${(miai3pACnt > 0 || effModelLow === 'miai-3p-a') ? `<a class="seg-btn${effModelLow === 'miai-3p-a' ? ' active is-miai-seg is-miai-3p-a' : ''}" href="${esc(aiModelHref('miai-3p-a'))}" data-ai-model="miai-3p-a">Miai 3P A (${miai3pACnt})</a>` : ''}
            ${(miai3pCCnt > 0 || effModelLow === 'miai-3p-c') ? `<a class="seg-btn${effModelLow === 'miai-3p-c' ? ' active is-miai-seg is-miai-3p-c' : ''}" href="${esc(aiModelHref('miai-3p-c'))}" data-ai-model="miai-3p-c">Miai 3P C (${miai3pCCnt})</a>` : ''}
          </div>
        `;

        const bindSwitches = () => {
          panelEl.querySelectorAll('[data-ai-scope]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const nextScope = btn.getAttribute('data-ai-scope') === 'east' ? 'east' : 'south';
              if (nextScope !== activeScope) {
                loadPlayerAiTab(detail, panelEl, nextScope, selectedAiModel4p, effRoom);
              }
            });
          });
          panelEl.querySelectorAll('[data-ai-model]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
              if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || (ev.button != null && ev.button !== 0)) return;
              ev.preventDefault();
              const nextModel = btn.getAttribute('data-ai-model') || 'epsilon-prism-v760';
              if (nextModel === resolvedModel) return;
              loadPlayerAiTab(detail, panelEl, activeScope, nextModel, effRoom, { userClick: true });
            });
          });
          panelEl.querySelectorAll('[data-ai-room]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const nextRoom = btn.getAttribute('data-ai-room') || 'all';
              if (nextRoom !== effRoom) {
                loadPlayerAiTab(detail, panelEl, activeScope, selectedAiModel4p, nextRoom);
              }
            });
          });
          panelEl.querySelectorAll('[data-cmp-pick-a]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const pickA = btn.getAttribute('data-cmp-pick-a') || '';
              if (!pickA || pickA === selectedCompareA) return;
              const nextB = pickA === selectedCompareB ? selectedCompareA : selectedCompareB;
              loadPlayerAiTab(detail, panelEl, activeScope, 'compare', effRoom, {
                userClick: true,
                cmpChanged: true,
                cmpA: pickA,
                cmpB: nextB,
              });
            });
          });
          panelEl.querySelectorAll('[data-cmp-pick-b]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const pickB = btn.getAttribute('data-cmp-pick-b') || '';
              if (!pickB || pickB === selectedCompareB) return;
              const nextA = pickB === selectedCompareA ? selectedCompareB : selectedCompareA;
              loadPlayerAiTab(detail, panelEl, activeScope, 'compare', effRoom, {
                userClick: true,
                cmpChanged: true,
                cmpA: nextA,
                cmpB: pickB,
              });
            });
          });
          panelEl.querySelectorAll('[data-cmp-swap]').forEach((btn) => {
            btn.addEventListener('click', () => {
              loadPlayerAiTab(detail, panelEl, activeScope, 'compare', effRoom, {
                userClick: true,
                cmpChanged: true,
                cmpA: selectedCompareB,
                cmpB: selectedCompareA,
              });
            });
          });
          if (typeof bindDateRangeDropdown === 'function') {
            bindDateRangeDropdown({ idPrefix: 'ai-dr' });
          }
        };

        const holo2AboutMsg = lang === 'zh-tw'
          ? 'alpha-2 是與 Epsilon Prism 水準相當的 AI。'
          : (lang === 'ja'
            ? 'alpha-2はEpsilon Prismと同等水準のAIです。'
            : (lang === 'en'
              ? 'alpha-2 is an AI comparable in strength to Epsilon Prism.'
              : 'alpha-2는 Epsilon Prism과 비슷한 수준의 AI입니다.'));

        const extraTraitMap = lang === 'zh-tw'
          ? { kraken: '均衡型', orca: '快節奏・快速攻守轉換', neptune: '高門清・高打點' }
          : (lang === 'ja'
            ? { kraken: 'バランス型', orca: '速いテンポ・素早い攻守切替', neptune: '高門前・高打点' }
            : (lang === 'en'
              ? { kraken: 'Balanced style', orca: 'Fast tempo · Quick offense/defense pivots', neptune: 'Closed hands · High value' }
              : { kraken: '밸런스', orca: '빠른 템포 · 빠른 공수전환', neptune: '고멘젠 · 고타점' }));
        const extraAboutMsg = (mKey) => {
          const mLbl = shortModelLabel(mKey) || mKey;
          const trt = extraTraitMap[mKey] || '';
          if (lang === 'zh-tw') return `${mLbl} 是比 alpha-2 更強的 AI 模型。${trt ? `（${trt}）` : ''}`;
          if (lang === 'ja') return `${mLbl}はalpha-2より強いAIモデルです。${trt ? `（${trt}）` : ''}`;
          if (lang === 'en') return `${mLbl} is a stronger AI model than alpha-2.${trt ? ` (${trt})` : ''}`;
          return `${mLbl}은(는) alpha-2보다 강한 AI 모델입니다.${trt ? ` (${trt})` : ''}`;
        };
        const extraBannerStyle = effModelLow === 'neptune'
          ? 'margin-bottom:10px;border-color:rgba(99,102,241,0.45);background:rgba(99,102,241,0.08);'
          : (effModelLow === 'kraken'
            ? 'margin-bottom:10px;border-color:rgba(225,29,72,0.45);background:rgba(225,29,72,0.08);'
            : 'margin-bottom:10px;border-color:rgba(6,182,212,0.45);background:rgba(6,182,212,0.08);');
        const miaiTraitMap = lang === 'zh-tw'
          ? { 'miai-b': '均衡型・雀魂王座相當配點', 'miai-a': '爭取首位・高首位獎勵配點', 'miai-c': '迴避四位・天鳳鳳凰7段配點', 'miai-h': '對人特化・對人類玩家最佳回應（實驗）', 'miai-3p-b': '三麻均衡型', 'miai-3p-a': '三麻爭取首位', 'miai-3p-c': '三麻迴避末位' }
          : (lang === 'ja'
            ? { 'miai-b': 'バランス・雀魂王座相当配点', 'miai-a': 'トップ狙い・高い1位報酬配点', 'miai-c': 'ラス回避・天鳳鳳凰7段配点', 'miai-h': '対人特化・人間相手への最適応答（実験）', 'miai-3p-b': '三麻バランス', 'miai-3p-a': '三麻トップ狙い', 'miai-3p-c': '三麻ラス回避' }
            : (lang === 'en'
              ? { 'miai-b': 'Balanced · Majsoul Throne-like pt', 'miai-a': 'Chase 1st · High 1st-place reward', 'miai-c': 'Avoid 4th · Tenhou Houou 7-dan pt', 'miai-h': 'Best-response to human players (Experimental)', 'miai-3p-b': '3P Balanced', 'miai-3p-a': '3P Chase 1st', 'miai-3p-c': '3P Avoid 3rd' }
              : { 'miai-b': '밸런스 · 작혼 왕좌탁 유사 배분', 'miai-a': '1위 지향 · 높은 1위 보상 배분', 'miai-c': '라스 회피 · 천봉 봉황탁 7단 배분', 'miai-h': '대인 특화 · 인간 플레이어 최적 대응 (실험)', 'miai-3p-b': '3마 밸런스', 'miai-3p-a': '3마 1위 지향', 'miai-3p-c': '3마 라스 회피' }));
        const miaiAboutMsg = (mKey) => {
          const mLbl = shortModelLabel(mKey) || mKey;
          const trt = miaiTraitMap[mKey] || '';
          if (String(mKey || '').startsWith('miai-3p-')) {
            if (mKey === 'miai-3p-a') {
              if (lang === 'zh-tw') return `${mLbl}：三麻爭取首位型 AI 模型。`;
              if (lang === 'ja') return `${mLbl}：三麻トップ狙い型AIモデルです。`;
              if (lang === 'en') return `${mLbl}: A chase-1st playstyle AI model for 3-player mahjong.`;
              return `${mLbl}: 3인마작 1위 지향 모델입니다.`;
            }
            if (mKey === 'miai-3p-c') {
              if (lang === 'zh-tw') return `${mLbl}：三麻迴避末位型 AI 模型。`;
              if (lang === 'ja') return `${mLbl}：三麻ラス回避型AIモデルです。`;
              if (lang === 'en') return `${mLbl}: An avoid-3rd playstyle AI model for 3-player mahjong.`;
              return `${mLbl}: 3인마작 라스 회피 모델입니다.`;
            }
            if (lang === 'zh-tw') return `${mLbl}：三麻均衡型 AI 模型。`;
            if (lang === 'ja') return `${mLbl}：三麻バランス型AIモデルです。`;
            if (lang === 'en') return `${mLbl}: A balanced playstyle AI model for 3-player mahjong.`;
            return `${mLbl}: 3인마작 밸런스 모델입니다.`;
          }
          if (mKey === 'miai-h') {
            if (lang === 'zh-tw') return `${mLbl} 為比 Epsilon Prism 更強的 Miai 實驗模型（以人類牌譜微調的對人最佳回應）。`;
            if (lang === 'ja') return `${mLbl} は Epsilon Prism より強い Miai 実験モデルです（人間牌譜でファインチューニングした対人最適応答）。`;
            if (lang === 'en') return `${mLbl} is an experimental Miai model stronger than Epsilon Prism (fine-tuned on human gameplay to best respond to humans).`;
            return `${mLbl}는 Epsilon Prism보다 강한 Miai 실험 모델입니다. (인간 기보로 파인튜닝한 대인 최적 대응)`;
          }
          if (lang === 'zh-tw') return `${mLbl} 為比 Epsilon Prism 更強的 AI 模型。${trt ? `（${trt}）` : ''}`;
          if (lang === 'ja') return `${mLbl} は Epsilon Prism より強い AI モデルです。${trt ? `（${trt}）` : ''}`;
          if (lang === 'en') return `${mLbl} is a stronger AI model than Epsilon Prism.${trt ? ` (${trt})` : ''}`;
          return `${mLbl}은(는) Epsilon Prism보다 강한 AI 모델입니다.${trt ? ` (${trt})` : ''}`;
        };
        const holo2InfoBannerHtml = isExtraEff
          ? `<div class="notice-line" style="${extraBannerStyle}">${esc(extraAboutMsg(effModelLow))}</div>`
          : (isMiaiEff
            ? `<div class="notice-line" style="margin-bottom:10px;border-color:rgba(236,72,153,0.48);background:rgba(236,72,153,0.08);">${esc(miaiAboutMsg(effModelLow))}</div>`
            : (isHolo2
              ? `<div class="notice-line" style="margin-bottom:10px;border-color:rgba(16,185,129,0.45);background:rgba(16,185,129,0.08);">${esc(holo2AboutMsg)}</div>`
              : ''));

        const eastCaveatHtml = '';

        if (isCompareView && comp) {
          panelEl.innerHTML = `
            <div class="row-gap" style="justify-content:space-between;margin-bottom:8px;flex-wrap:wrap;gap:8px;">
              <div class="row-gap" style="gap:6px;">
                <strong>${esc(tx.aiTabTitle)}</strong>
                ${modelSwitchHtml}
              </div>
              <div class="row-gap" style="gap:8px;">
                ${scopeSwitchHtml}
              </div>
            </div>
            ${roomFilterHtml}
            ${renderModelComparisonView(comp, detail, lang, activeScope, availModels)}
          `;
          bindSwitches();
          bindReviewAndBookmarkLinks(panelEl);
          return;
        }

        if (!ai.games_reviewed) {
          panelEl.innerHTML = `
            <div class="row-gap" style="justify-content:space-between;margin-bottom:8px;flex-wrap:wrap;gap:8px;">
              <div class="row-gap" style="gap:6px;">
                <strong>${esc(tx.aiTabTitle)}</strong>
                ${modelSwitchHtml}
              </div>
              ${scopeSwitchHtml}
            </div>
            ${roomFilterHtml}
            ${holo2InfoBannerHtml}
            ${eastCaveatHtml}
            <div class="state-box" style="padding:24px;">
              <div style="margin-bottom:8px;">${esc(tx.noReviewedYet)}</div>
              <div class="muted">${esc(tx.queueStatus(qMode.done || 0, qTotal, (qMode.pending || 0) + (qMode.claimed || 0)))}</div>
            </div>
          `;
          bindSwitches();
          return;
        }

        const st = ai.style || {};
        const bd = ai.breakdown || {};
        const hist = ai.rating_histogram || {};
        const histKeys = ['<70', '70-75', '75-80', '80-85', '85-90', '90-95', '95+'];
        const maxHist = Math.max(1, ...histKeys.map((k) => Number(hist[k] || 0)));

        const mainBreakdownRows = [
          ...['discard', 'call', 'riichi', ...(detail.mode === '3p' ? ['kita'] : [])].map((k) => ({
            label: categoryLabel(k, lang),
            d: (bd.by_category && bd.by_category[k]) || {},
          })),
          { label: tx.sitTedashi, tip: tx.tipTedashi, d: (bd.by_situation && bd.by_situation.tedashi) || {} },
          { label: tx.sitRiichi, tip: tx.tipFacingRiichi, d: (bd.by_situation && bd.by_situation.facing_riichi) || {} },
          { label: tx.shTenpai, d: (bd.by_shanten && bd.by_shanten.tenpai) || {} },
          { label: tx.shIishanten, d: (bd.by_shanten && bd.by_shanten.iishanten) || {} },
          { label: tx.shRyanshanten, d: (bd.by_shanten && bd.by_shanten.ryanshanten) || {} },
          { label: tx.stageEarly, d: (bd.by_stage && bd.by_stage.early) || {} },
          { label: tx.stageMid, d: (bd.by_stage && bd.by_stage.mid) || {} },
          { label: tx.stageLate, d: (bd.by_stage && bd.by_stage.late) || {} },
          { label: tx.sitOya, d: (bd.by_situation && bd.by_situation.oya) || {} },
          { label: tx.sitKo, d: (bd.by_situation && bd.by_situation.ko) || {} },
          { label: tx.sitAllLast, d: (bd.by_situation && bd.by_situation.all_last) || {} },
        ];
        const extraDetailRows = [
          { label: tx.sitTsumogiri, d: (bd.by_situation && bd.by_situation.tsumogiri) || {} },
          { label: tx.shThreePlus, d: (bd.by_shanten && bd.by_shanten.three_plus) || {} },
        ];
        const bdSort = { key: 'default', dir: 'desc' };
        const sortBreakdownRows = (rows) => {
          if (bdSort.key === 'default') return rows;
          const mult = bdSort.dir === 'asc' ? 1 : -1;
          return [...rows].sort((a, b) => {
            const va = a.d && a.d[bdSort.key] != null ? Number(a.d[bdSort.key]) : -Infinity;
            const vb = b.d && b.d[bdSort.key] != null ? Number(b.d[bdSort.key]) : -Infinity;
            if (va === vb) return 0;
            return (va - vb) * mult;
          });
        };
        const hasMinorData = [...mainBreakdownRows, ...extraDetailRows].some(
          (r) => r.d && r.d.minor_rate != null && Number(r.d.minor_count || 0) > 0,
        );
        const bdCols = [
          { key: 'default', label: tx.thGroup, tip: tx.sortResetTip },
          { key: 'decisions', label: tx.thDecisions },
          { key: 'rating', label: tx.thRating },
          { key: 'match_rate', label: tx.thMatch },
          ...(hasMinorData ? [{ key: 'minor_rate', label: tx.thMinor }] : []),
          { key: 'bad_move_rate', label: tx.thBad },
          { key: 'major_blunder_rate', label: tx.thMajor },
          ...(!isExtraEff ? [{ key: 'avg_ev_loss', label: tx.thAvgLoss }] : []),
        ];
        const renderBreakdownTable = (rows, { sortable = false } = {}) => {
          const ordered = sortable ? sortBreakdownRows(rows) : rows;
          return `
            <div class="table-wrap">
              <table class="tbl ai-bd-tbl">
                <thead>
                  <tr>
                    ${bdCols.map((c) => {
                      if (!sortable) return `<th>${esc(c.label)}</th>`;
                      const isAct = bdSort.key === c.key && c.key !== 'default';
                      const arrow = isAct ? (bdSort.dir === 'asc' ? ' ▲' : ' ▼') : '';
                      return `<th class="ai-bd-th-sort${isAct ? ' is-sorted' : ''}" data-bd-sort="${c.key}" title="${esc(c.tip || tx.sortByTip(c.label))}">${esc(c.label)}${arrow}</th>`;
                    }).join('')}
                  </tr>
                </thead>
                <tbody>
                  ${ordered.map((r) => `
                    <tr>
                      <td${r.tip ? ` title="${esc(r.tip)}"` : ''}><strong>${esc(r.label)}</strong></td>
                      <td>${Number(r.d.decisions || 0).toLocaleString()}</td>
                      <td>${renderRatingPill(r.d.rating)}</td>
                      <td>${fmtPct(r.d.match_rate)}</td>
                      ${hasMinorData ? `<td class="muted">${fmtPct(r.d.minor_rate)}</td>` : ''}
                      <td class="${(r.d.bad_move_rate || 0) >= 12 ? 'neg' : ''}">${fmtPct(r.d.bad_move_rate)}</td>
                      <td class="${(r.d.major_blunder_rate || 0) >= 4 ? 'neg' : ''}">${fmtPct(r.d.major_blunder_rate)}</td>
                      ${!isExtraEff ? `<td>${fmtAvgLoss(r.d.avg_norm_loss, r.d.avg_ev_loss, { mode: detail.mode, modelVersion: effModel })}</td>` : ''}
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          `;
        };
        const detailToggleTitle = lang === 'zh-tw'
          ? '展開其他細項（摸切・三向聽+）'
          : (lang === 'ja'
            ? 'その他内訳 (ツモ切り・三向聴〜)'
            : (lang === 'en' ? 'More Details (Tsumogiri · 3+ Shanten)' : '기타 상세 펼치기 (쯔모기리 · 3샹텐+)'));

        const bestG = ai.best_game;
        const worstG = ai.worst_game;
        const modelBadgesHtml = renderModelPill(effModel);
        const friendlyModelName = (mk) => {
          const low = String(mk || '').trim().toLowerCase();
          if (low.includes('prism') || low.includes('epsilon')) return 'Prism';
          return shortModelLabel(mk, { compact: true }) || 'AI';
        };
        const aiShortName = friendlyModelName(effModel);
        const aiAccentCls = effModelLow === 'kraken'
          ? 'is-kraken'
          : (isMiaiEff
            ? `is-miai is-${effModelLow}`
            : (effModelLow === 'orca'
              ? 'is-orca'
              : (effModelLow === 'neptune'
                ? 'is-neptune'
                : (isHolo2 ? 'is-holo2' : 'is-prism'))));
        const lossOpts = { mode: detail.mode, modelVersion: effModel };
        const lossLabel = tx.avgLoss;
        const avgLossTxt = fmtAvgLoss(ai.avg_norm_loss, ai.avg_ev_loss, lossOpts);
        const worstLossTxt = fmtMoveLoss(null, ai.worst_move_loss, lossOpts);
        const quickCmpModels = is4p
          ? ['kraken', 'miai-b', 'epsilon-prism-v760', 'holo-2', 'miai-a', 'miai-c', 'miai-h', 'orca', 'neptune']
              .map((mk) => {
                const cnt = Number(availModels[mk] ?? comp?.models?.[mk]?.games_reviewed ?? 0);
                const rt = mk === effModelLow
                  ? ai.rating
                  : (comp?.models?.[mk]?.rating ?? null);
                return { mk, cnt, rt };
              })
              .filter((x) => x.cnt > 0)
          : [];
        const quickCmpStripHtml = is4p && quickCmpModels.length >= 2 ? `
          <div class="ai-quick-cmp-bar">
            <span class="muted" style="font-weight:700;">${esc(lang === 'zh-tw' ? '模型比較' : (lang === 'ja' ? 'モデル比較' : (lang === 'en' ? 'Models' : '모델 요약')))}</span>
            ${quickCmpModels.map((x, idx) => {
              const lbl = friendlyModelName(x.mk);
              const cls = x.mk === 'holo-2'
                ? 'holo2-txt'
                : (x.mk === 'kraken' ? 'kraken-txt' : (isMiaiModel(x.mk) ? 'miai-txt' : (x.mk === 'orca' ? 'orca-txt' : (x.mk === 'neptune' ? 'neptune-txt' : ''))));
              const rtStr = x.rt != null ? ` <strong class="${cls}">${Number(x.rt).toFixed(1)}</strong>` : '';
              return `${idx > 0 ? '<span class="muted">·</span>' : ''}<button type="button" class="ai-quick-cmp-chip${x.mk === effModelLow ? ' is-current' : ''}" data-ai-model="${esc(x.mk)}">${esc(lbl)}${rtStr} <span class="muted">(${x.cnt}G)</span></button>`;
            }).join('')}
            ${sharedCnt > 0 ? `<span class="muted">·</span><button type="button" class="btn btn-sm" data-ai-model="compare">${esc(cmpLabel)} (${sharedCnt}) ↗</button>` : ''}
          </div>
        ` : '';

        const playerBarLbl = lang === 'zh-tw' ? '玩家' : (lang === 'ja' ? 'プレイヤー' : (lang === 'en' ? 'Player' : '플레이어'));
        const riichiWhenLbl = lang === 'zh-tw'
          ? '可以立直時'
          : (lang === 'ja' ? '立直できるとき' : (lang === 'en' ? 'When able to Riichi' : '리치할 수 있을 때'));
        const callWhenLbl = lang === 'zh-tw'
          ? '可以副露時'
          : (lang === 'ja' ? '鳴けるとき' : (lang === 'en' ? 'When able to Call' : '울 수 있을 때'));
        const oppCountFmt = (n) => {
          const num = Number(n || 0).toLocaleString();
          if (lang === 'zh-tw') return `${num} 次中`;
          if (lang === 'ja') return `${num}回中`;
          if (lang === 'en') return `of ${num}`;
          return `${num}번 중`;
        };
        const koHasBatchim = (() => {
          const low = String(aiShortName || '').trim().toLowerCase();
          return low.includes('kraken') || low.includes('prism') || low.includes('neptune');
        })();
        const koWith = koHasBatchim ? '과' : '와';
        const koSubj = koHasBatchim ? '이' : '가';
        const koTopic = koHasBatchim ? '은' : '는';
        const koIf = koHasBatchim ? '이라면' : '라면';
        const leanSectionTitle = lang === 'zh-tw'
          ? `傾向 · 相同局面若由 ${aiShortName} 判斷`
          : (lang === 'ja'
            ? `傾向 · 同じ局面で${aiShortName}なら`
            : (lang === 'en'
              ? `Tendencies · What ${aiShortName} would do`
              : `경향 · 같은 자리에서 ${aiShortName}${koIf}`));
        const hasProbLean = Boolean(st.riichi_ai_is_prob || st.call_ai_is_prob);
        const leanFootnote = hasProbLean
          ? (lang === 'zh-tw'
              ? `玩家為實際執行的比例，${aiShortName} 為在相同局面下選擇該行動的機率平均值。`
              : (lang === 'ja'
                ? `プレイヤーは実際に行った割合、${aiShortName}はその局面ごとに${aiShortName}がそうする確率の平均です。`
                : (lang === 'en'
                  ? `Player shows actual frequency; ${aiShortName} shows average action probability in the same spots.`
                  : `플레이어는 실제로 한 비율, ${aiShortName}${koTopic} 그 자리마다 ${aiShortName}${koSubj} 그렇게 할 확률의 평균입니다.`)))
          : (lang === 'zh-tw'
              ? `玩家為實際執行的比例，${aiShortName} 為在相同局面下以該行動為最善手的比例。`
              : (lang === 'ja'
                ? `プレイヤーは実際に行った割合、${aiShortName}はその局面で最善手として選んだ割合です。`
                : (lang === 'en'
                  ? `Player shows actual frequency; ${aiShortName} shows how often it preferred the action.`
                  : `플레이어는 실제로 한 비율, ${aiShortName}${koTopic} 해당 국면에서 최선수로 선택한 비율입니다.`)));

        const topList = Array.isArray(ai.top_blunders) ? ai.top_blunders : [];
        const riskyList = Array.isArray(ai.risky_discards) ? ai.risky_discards : [];
        const divTitle = lang === 'zh-tw'
          ? `與 ${aiShortName} 分歧的手`
          : (lang === 'ja'
            ? `${aiShortName}と分かれた手`
            : (lang === 'en' ? `Divergences vs ${aiShortName}` : `${aiShortName}${koWith} 갈린 수`));
        const tabConfidentLbl = lang === 'zh-tw'
          ? `${aiShortName} 確信的手 (${topList.length})`
          : (lang === 'ja'
            ? `${aiShortName}が確信した手 (${topList.length})`
            : (lang === 'en' ? `${aiShortName}'s High-Confidence (${topList.length})` : `${aiShortName}${koSubj} 확신한 수 (${topList.length})`));
        const tabRiskyLbl = lang === 'zh-tw'
          ? `危險的捨牌 (${riskyList.length})`
          : (lang === 'ja'
            ? `危険だった打牌 (${riskyList.length})`
            : (lang === 'en' ? `Risky Discards (${riskyList.length})` : `위험했던 타패 (${riskyList.length})`));
        const riskCols = lang === 'zh-tw'
          ? { game: '對局', spot: '局 · 巡', move: `實際 → ${aiShortName}`, risk: '放銃機率', loss: '損失', res: '結果', dealIn: '放銃', board: '牌譜', noRiskTip: '先前解析的對局無放銃機率資料' }
          : (lang === 'ja'
            ? { game: '対局', spot: '局 · 巡', move: `実際 → ${aiShortName}`, risk: '放銃確率', loss: '損失', res: '結果', dealIn: '放銃', board: 'ボード', noRiskTip: '以前の解析対局のため放銃確率データがありません' }
            : (lang === 'en'
              ? { game: 'Game', spot: 'Round · Turn', move: `Actual → ${aiShortName}`, risk: 'Deal-in%', loss: 'Loss', res: 'Result', dealIn: 'Deal-in', board: 'Board', noRiskTip: 'Deal-in probability is unavailable for older reviews' }
              : { game: '대국', spot: '국 · 순', move: `실제 → ${aiShortName}`, risk: '방총 확률', loss: '손실', res: '결과', dealIn: '방총', board: '보드', noRiskTip: '이전 분석 대국으로 방총 확률 데이터가 없습니다' }));
        const hasAnyRiskProb = riskyList.some((b) => b.actual_deal_in != null && b.best_deal_in != null);
        const riskColTip = lang === 'zh-tw'
          ? `實際捨牌的放銃機率 → ${aiShortName} 推薦牌的放銃機率`
          : (lang === 'ja'
            ? `実際の打牌の放銃確率 → ${aiShortName}推奨牌の放銃確率`
            : (lang === 'en'
              ? `Actual discard deal-in probability → ${aiShortName} recommended tile deal-in probability`
              : `실제 버린 패의 방총 확률 → ${aiShortName} 추천 패의 방총 확률`));
        const fmtDiPct = (v) => (v != null && Number.isFinite(Number(v)) ? `${Math.round(Number(v) * 100)}%` : '-');
        const renderRiskyTableHtml = () => {
          if (!riskyList.length) {
            return `<div class="muted" style="padding:14px 4px;font-size:12px;">${esc(tx.noBlunders)}</div>`;
          }
          return `
            <div class="table-wrap ai-risk-wrap">
              <table class="tbl ai-risk-tbl">
                <thead>
                  <tr>
                    <th>${esc(riskCols.game)}</th>
                    <th>${esc(riskCols.spot)}</th>
                    <th>${esc(riskCols.move)}</th>
                    ${hasAnyRiskProb ? `<th class="num" title="${esc(riskColTip)}">${esc(riskCols.risk)}</th>` : ''}
                    <th class="num">${esc(riskCols.loss)}</th>
                    <th>${esc(riskCols.res)}</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  ${riskyList.map((b) => {
                    const rLbl = (b.round_labels && (b.round_labels[lang] || (lang === 'zh-tw' ? b.round_labels.ja : null))) || `R${(b.round_idx || 0) + 1}`;
                    const href = reviewUrl(b.paipu_id, {
                      seat: b.seat_id,
                      round: b.round_idx,
                      step: b.step_idx,
                      model: b.model_version || effModel,
                    });
                    const roomTxt = (b.room_labels && (b.room_labels[lang] || b.room_labels.ko)) || '';
                    const riskProbHtml = (b.actual_deal_in != null && b.best_deal_in != null)
                      ? `<span title="${esc(riskColTip)}"><span class="${Number(b.actual_deal_in || 0) >= 0.15 ? 'ai-risk-hi' : ''}">${esc(fmtDiPct(b.actual_deal_in))}</span><span class="ai-risk-arrow"> → </span><span>${esc(fmtDiPct(b.best_deal_in))}</span></span>`
                      : `<span class="muted" title="${esc(riskCols.noRiskTip)}">-</span>`;
                    const lossCellHtml = `<span class="neg">${esc(fmtMoveLossDual(b.norm_loss, b.ev_loss, { mode: b.mode || detail.mode, modelVersion: b.model_version || effModel, metricType: b.metric_type || (isHolo2 || isExtraEff ? 'prob' : 'ev') }))}</span>`;
                    const resHtml = b.led_to_deal_in
                      ? `<span class="ai-risk-res is-dealin">${esc(riskCols.dealIn)}</span>`
                      : '';
                    return `
                      <tr>
                        <td class="muted ai-risk-date">${esc(fmtTime(b.start_at))}${roomTxt ? ` <span class="ai-risk-room">· ${esc(roomTxt)}</span>` : ''}</td>
                        <td class="ai-risk-spot">${esc(rLbl)} · ${esc(tx.turnFmt(b.turn))}</td>
                        <td>
                          <span class="ai-risk-moves">
                            ${renderActionToken(b.actual, { size: 'sm', lang })}
                            <span class="ai-risk-arrow">→</span>
                            ${renderActionToken(b.best, { size: 'sm', lang })}
                          </span>
                        </td>
                        ${hasAnyRiskProb ? `<td class="num ai-risk-prob">${riskProbHtml}</td>` : ''}
                        <td class="num ai-risk-loss">${lossCellHtml}</td>
                        <td>${resHtml}</td>
                        <td class="num"><a class="link-txt ai-risk-go" href="${esc(href)}" data-spa-review="${esc(href)}">${esc(riskCols.board)} ›</a></td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          `;
        };
        let activeDivTab = topList.length ? 'confident' : 'risky';

        panelEl.innerHTML = `
          <div class="row-gap" style="justify-content:space-between;margin-bottom:8px;flex-wrap:wrap;gap:8px;">
            <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
              <strong>${esc(tx.aiTabTitle)}</strong>
              ${modelSwitchHtml || modelBadgesHtml}
            </div>
            <div class="row-gap" style="gap:8px;">
              ${scopeSwitchHtml}
              <span class="muted">${esc(tx.queueStatus(ai.games_reviewed, qTotal || ai.games_reviewed, (qMode.pending || 0) + (qMode.claimed || 0)))}</span>
            </div>
          </div>
          ${roomFilterHtml}
          ${holo2InfoBannerHtml}
          ${eastCaveatHtml}
          ${quickCmpStripHtml}

          <div class="ai-kpi-grid">
            <div class="ai-kpi-card ai-kpi-grade-card">
              <span>${esc(lang === 'zh-tw' ? '綜合等級' : (lang === 'ja' ? '総合ランク' : (lang === 'en' ? 'Avg Grade' : '평균 등급')))}</span>
              <div class="ai-kpi-grade-val">${ai.grade ? renderGradeBadge(ai.grade, { size: 'md' }) : '<strong class="muted">-</strong>'}</div>
              <small>${esc(tx.kpiGamesDecs(ai.games_reviewed, Number(ai.total_decisions || 0).toLocaleString()))}</small>
            </div>
            <div class="ai-kpi-card"><span>${esc(lang === 'zh-tw' ? '平均 AI 評分' : (lang === 'ja' ? '平均AIレート' : (lang === 'en' ? 'Avg AI Rating' : '평균 레이팅')))}</span><strong class="${ai.rating >= 85 ? 'pos' : (ai.rating < 75 ? 'neg' : '')}">${ai.rating != null ? Number(ai.rating).toFixed(2) : '-'}</strong><small>${isExtraEff ? `${esc(tx.matchRate)}: ${fmtPct(ai.match_rate)}` : `${esc(lossLabel)}: ${avgLossTxt}`}</small></div>
            <div class="ai-kpi-card"><span>${esc(tx.matchRate)}</span><strong>${fmtPct(ai.match_rate)}</strong><small>${esc(tx.top3Rate)}: ${fmtPct(ai.top3_rate)}</small></div>
            <div class="ai-kpi-card"><span>${esc(tx.badRate)}</span><strong class="neg">${fmtPct(ai.bad_move_rate)}</strong><small>${esc(tx.blundersPerGame)}: ${fmtNum(ai.blunders_per_game, 2)}</small></div>
            <div class="ai-kpi-card"><span>${esc(tx.majorRate)}</span><strong class="neg">${fmtPct(ai.major_blunder_rate)}</strong><small>${esc(tx.kpiMajorSub(ai.major_blunders || 0, ai.critical_blunders || 0))}</small></div>
            ${isExtraEff
              ? `<div class="ai-kpi-card"><span>${esc(lang === 'zh-tw' ? 'Top-2 一致率' : (lang === 'ja' ? 'Top-2 一致率' : (lang === 'en' ? 'Top-2 Match' : 'Top-2 일치율')))}</span><strong>${fmtPct(ai.top2_rate)}</strong><small>${esc(tx.top3Rate)}: ${fmtPct(ai.top3_rate)}</small></div>`
              : `<div class="ai-kpi-card"><span>${esc(lossLabel)}</span><strong>${avgLossTxt}</strong><small>${esc(tx.worstLoss)}: ${worstLossTxt}</small></div>`}
          </div>

          <div id="ai-trend-section" style="margin-bottom:14px;">
            ${renderAiTrendSectionHtml(ai.trend || [], lang, detail.mode, selectedTrendWindow)}
          </div>

          ${renderByRankComparison(ai.by_rank, detail.mode, lang, effModel)}

          <div class="ai-lean-section">
            <div class="muted ai-lean-section-head">${esc(leanSectionTitle)}</div>
            <div class="ai-style-grid">
              <div class="ai-style-card ai-lean-card">
                <div class="row-gap" style="justify-content:space-between;gap:6px;">
                  <span class="ai-lean-title">${esc(riichiWhenLbl)} <small class="muted">${esc(oppCountFmt(st.riichi_opps))}</small></span>
                  <span class="ai-pill">${esc(tendencyLabel(st.riichi_tendency, 'riichi', lang))}</span>
                </div>
                <div class="ai-lean-bars">
                  <div class="ai-lean-row">
                    <span class="ai-lean-who">${esc(playerBarLbl)}</span>
                    <div class="ai-lean-track"><i class="ai-lean-fill is-player" style="width:${Math.min(100, Math.max(0, Number(st.riichi_rate_actual || 0)))}%"></i></div>
                    <strong class="ai-lean-val">${fmtPct(st.riichi_rate_actual)}</strong>
                  </div>
                  <div class="ai-lean-row">
                    <span class="ai-lean-who">${esc(aiShortName)}</span>
                    <div class="ai-lean-track"><i class="ai-lean-fill is-model ${aiAccentCls}" style="width:${Math.min(100, Math.max(0, Number(st.riichi_rate_ai || 0)))}%"></i></div>
                    <strong class="ai-lean-val">${fmtPct(st.riichi_rate_ai)}</strong>
                  </div>
                </div>
                <div class="muted ai-lean-sub">${esc(tx.overUnderRiichi(st.over_riichis || 0, st.under_riichis || 0))}</div>
              </div>

              <div class="ai-style-card ai-lean-card">
                <div class="row-gap" style="justify-content:space-between;gap:6px;">
                  <span class="ai-lean-title">${esc(callWhenLbl)} <small class="muted">${esc(oppCountFmt(st.call_opps))}</small></span>
                  <span class="ai-pill">${esc(tendencyLabel(st.call_tendency, 'call', lang))}</span>
                </div>
                <div class="ai-lean-bars">
                  <div class="ai-lean-row">
                    <span class="ai-lean-who">${esc(playerBarLbl)}</span>
                    <div class="ai-lean-track"><i class="ai-lean-fill is-player" style="width:${Math.min(100, Math.max(0, Number(st.call_rate_actual || 0)))}%"></i></div>
                    <strong class="ai-lean-val">${fmtPct(st.call_rate_actual)}</strong>
                  </div>
                  <div class="ai-lean-row">
                    <span class="ai-lean-who">${esc(aiShortName)}</span>
                    <div class="ai-lean-track"><i class="ai-lean-fill is-model ${aiAccentCls}" style="width:${Math.min(100, Math.max(0, Number(st.call_rate_ai || 0)))}%"></i></div>
                    <strong class="ai-lean-val">${fmtPct(st.call_rate_ai)}</strong>
                  </div>
                </div>
                <div class="muted ai-lean-sub">${esc(tx.overUnderCall(st.over_calls || 0, st.under_calls || 0))}</div>
              </div>

              <div class="ai-style-card">
                <div class="row-gap" style="justify-content:space-between;">
                  <span class="muted">${esc(tx.dealInBlunder)}</span>
                  ${(st.deal_in_blunders || 0) > 0
                    ? `<a class="link-txt neg" style="font-weight:800;" href="${esc(withLangPath(`/blunders/${detail.mode}`) + `?player=${encodeURIComponent(detail.player.url_key)}&deal_in=1&severity=all&round=${encodeURIComponent(activeScope)}`)}" data-spa-review="${esc(withLangPath(`/blunders/${detail.mode}`) + `?player=${encodeURIComponent(detail.player.url_key)}&deal_in=1&severity=all&round=${encodeURIComponent(activeScope)}`)}" title="${esc(tx.tipDealInLink)}">${st.deal_in_blunders} (${fmtPct(st.deal_in_blunder_rate)}) ↗</a>`
                    : `<strong>0 (${fmtPct(st.deal_in_blunder_rate)})</strong>`
                  }
                </div>
                <div style="margin-top:8px;padding-top:7px;border-top:1px solid var(--border);font-size:12px;display:flex;flex-direction:column;gap:4px;">
                  ${bestG ? `<div class="row-gap" style="justify-content:space-between;" title="${esc(tx.tipBestGame)}"><span class="muted">${esc(tx.bestGame)}</span><a class="link-txt ai-inline-row" href="${esc(reviewUrl(bestG.paipu_id, { seat: bestG.seat_id, model: effModel }))}" data-spa-review="${esc(reviewUrl(bestG.paipu_id, { seat: bestG.seat_id, model: effModel }))}">${bestG.rank ? `<span class="r-sq r-${detail.mode}-${bestG.rank}" style="width:15px;height:15px;font-size:10px;">${bestG.rank}</span>` : ''}${bestG.rating.toFixed(1)} (${esc(fmtTime(bestG.start_at))})</a></div>` : ''}
                  ${worstG ? `<div class="row-gap" style="justify-content:space-between;" title="${esc(tx.tipWorstGame)}"><span class="muted">${esc(tx.worstGame)}</span><a class="link-txt ai-inline-row" href="${esc(reviewUrl(worstG.paipu_id, { seat: worstG.seat_id, model: effModel }))}" data-spa-review="${esc(reviewUrl(worstG.paipu_id, { seat: worstG.seat_id, model: effModel }))}">${worstG.rank ? `<span class="r-sq r-${detail.mode}-${worstG.rank}" style="width:15px;height:15px;font-size:10px;">${worstG.rank}</span>` : ''}${worstG.rating.toFixed(1)} (${esc(fmtTime(worstG.start_at))})</a></div>` : ''}
                </div>
              </div>
            </div>
            <div class="muted ai-lean-note">${esc(leanFootnote)}</div>
          </div>

          <div style="margin:14px 0;">
            <div class="muted" style="margin-bottom:4px;">${esc(tx.histTitle)}</div>
            <div class="ai-hist-grid">
              ${histKeys.map((k) => {
                const cnt = Number(hist[k] || 0);
                const hPct = Math.round((cnt / maxHist) * 56);
                return `<div class="ai-hist-col"><span class="ai-hist-cnt">${cnt || ''}</span><div class="ai-hist-bar" style="height:${hPct}px"></div><span class="ai-hist-lbl">${k}</span></div>`;
              }).join('')}
            </div>
          </div>

          <div style="margin:14px 0;">
            <div class="row-gap" style="justify-content:space-between;margin-bottom:6px;">
              <div class="muted">${esc(tx.breakdownTitle)}</div>
              <span class="muted" style="font-size:11px;">${esc(tx.clickColSort)}</span>
            </div>
            <div id="ai-bd-main-wrap">${renderBreakdownTable(mainBreakdownRows, { sortable: true })}</div>
            <details class="rv-fold" style="margin-top:8px;">
              <summary class="rv-fold-head">
                <span>${esc(detailToggleTitle)}</span>
                <span class="muted" style="font-size:11px;font-weight:600;">▾</span>
              </summary>
              ${renderBreakdownTable(extraDetailRows)}
            </details>
          </div>

          ${(topList.length || riskyList.length) ? `
            <details class="rv-fold ai-div-card" open style="margin-top:16px;">
              <summary class="rv-fold-head">
                <span class="ai-div-title">${esc(divTitle)}</span>
                <span class="muted ai-div-caret" style="font-size:11px;font-weight:600;">▾</span>
              </summary>
              <div class="chips ai-div-tabs" role="tablist">
                ${topList.length ? `<button type="button" class="chip${activeDivTab === 'confident' ? ' active' : ''}" data-ai-div-tab="confident" aria-pressed="${activeDivTab === 'confident' ? 'true' : 'false'}">${esc(tabConfidentLbl)}</button>` : ''}
                ${riskyList.length ? `<button type="button" class="chip${activeDivTab === 'risky' ? ' active' : ''}" data-ai-div-tab="risky" aria-pressed="${activeDivTab === 'risky' ? 'true' : 'false'}">${esc(tabRiskyLbl)}</button>` : ''}
              </div>
              <div id="ai-div-pane-confident" style="display:${activeDivTab === 'confident' ? '' : 'none'};margin-top:10px;">
                <div class="blunder-grid">
                  ${topList.map((b) => renderBlunderCard(b, lang, { showPlayer: false })).join('')}
                </div>
              </div>
              <div id="ai-div-pane-risky" style="display:${activeDivTab === 'risky' ? '' : 'none'};margin-top:8px;">
                ${renderRiskyTableHtml()}
              </div>
            </details>
          ` : ''}
        `;

        const bindBdSort = () => {
          const wrap = panelEl.querySelector('#ai-bd-main-wrap');
          if (!wrap) return;
          wrap.querySelectorAll('[data-bd-sort]').forEach((th) => {
            th.addEventListener('click', () => {
              const k = th.getAttribute('data-bd-sort') || 'default';
              if (k === 'default') {
                bdSort.key = 'default';
                bdSort.dir = 'desc';
              } else if (bdSort.key === k) {
                bdSort.dir = bdSort.dir === 'desc' ? 'asc' : 'desc';
              } else {
                bdSort.key = k;
                bdSort.dir = 'desc';
              }
              wrap.innerHTML = renderBreakdownTable(mainBreakdownRows, { sortable: true });
              bindBdSort();
            });
          });
        };
        const fullTrend = ai.trend || [];
        const bindTrendSection = () => {
          const secEl = panelEl.querySelector('#ai-trend-section');
          if (!secEl) return;
          bindAiTrendTooltip(secEl, sliceTrendWindow(fullTrend, selectedTrendWindow), lang, detail.mode);
          secEl.querySelectorAll('[data-trend-win]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const nextN = Number(btn.getAttribute('data-trend-win'));
              if (!Number.isFinite(nextN) || nextN < 0) return;
              selectedTrendWindow = nextN;
              secEl.innerHTML = renderAiTrendSectionHtml(fullTrend, lang, detail.mode, selectedTrendWindow);
              bindTrendSection();
            });
          });
          const customInp = secEl.querySelector('#ai-trend-n-input');
          if (customInp) {
            const applyCustomN = () => {
              const raw = String(customInp.value || '').trim();
              if (!raw) {
                selectedTrendWindow = 0;
              } else {
                const parsed = Math.max(2, Math.min(Math.max(500, fullTrend.length), Math.round(Number(raw) || 30)));
                selectedTrendWindow = parsed;
              }
              secEl.innerHTML = renderAiTrendSectionHtml(fullTrend, lang, detail.mode, selectedTrendWindow);
              bindTrendSection();
            };
            customInp.addEventListener('change', applyCustomN);
            customInp.addEventListener('keydown', (ev) => {
              if (ev.key === 'Enter') {
                ev.preventDefault();
                applyCustomN();
              }
            });
          }
        };
        bindBdSort();
        panelEl.querySelectorAll('[data-ai-div-tab]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const nextTab = btn.getAttribute('data-ai-div-tab') === 'risky' ? 'risky' : 'confident';
            activeDivTab = nextTab;
            panelEl.querySelectorAll('[data-ai-div-tab]').forEach((b2) => {
              const isAct = b2.getAttribute('data-ai-div-tab') === nextTab;
              b2.classList.toggle('active', isAct);
              b2.setAttribute('aria-pressed', isAct ? 'true' : 'false');
            });
            const pConf = panelEl.querySelector('#ai-div-pane-confident');
            const pRisk = panelEl.querySelector('#ai-div-pane-risky');
            if (pConf) pConf.style.display = nextTab === 'confident' ? '' : 'none';
            if (pRisk) pRisk.style.display = nextTab === 'risky' ? '' : 'none';
          });
        });
        bindSwitches();
        bindTrendSection();
        bindReviewAndBookmarkLinks(panelEl);
        return false;
      };

      // 1) Instant 0ms render from client SWR cache (if available)
      if (cached) {
        const redirected = renderAiPayload(cached.data);
        if (redirected || cached.fresh) return;
        // Stale cache hit: silently revalidate in the background without flashing the UI
        fetchAiTabPayload(detail.player.url_key, detail.mode, activeScope, activeRoom, reqModel, f, { cmpA: activeCmpA, cmpB: activeCmpB, bg: true })
          .then((freshData) => {
            if (loadSeq !== aiTabLoadSeq || !panelEl.isConnected) return;
            renderAiPayload(freshData);
          })
          .catch(() => {});
        return;
      }

      // 2) Cold miss: keep existing rendered content visible with subtle top progress bar,
      // or show layout-stable skeleton cards on first-ever visit.
      const hasExistingView = Boolean(panelEl.querySelector('.ai-kpi-grid, .ai-cmp-grid, .ai-room-filter-bar'));
      if (hasExistingView) {
        panelEl.classList.add('ai-panel-loading');
      } else {
        panelEl.classList.remove('ai-panel-loading');
        panelEl.innerHTML = renderAiSkeletonHtml();
      }

      try {
        const data = await fetchAiTabPayload(detail.player.url_key, detail.mode, activeScope, activeRoom, reqModel, f, { cmpA: activeCmpA, cmpB: activeCmpB });
        if (loadSeq !== aiTabLoadSeq || !panelEl.isConnected) return;
        renderAiPayload(data);
      } catch (err) {
        if (loadSeq !== aiTabLoadSeq || !panelEl.isConnected) return;
        panelEl.classList.remove('ai-panel-loading');
        const rawMsg = err && err.name === 'AbortError'
          ? (lang === 'ja' ? '応答が遅延しています。再試行してください。' : (lang === 'zh-tw' ? '伺服器回應逾時，請重試。' : (lang === 'en' ? 'Request timed out. Please retry.' : '응답이 지연되고 있습니다. 다시 시도해 주세요.')))
          : (err && err.message ? err.message : String(err));
        const msg = lang !== 'ko' && /[가-힣]/.test(rawMsg)
          ? (lang === 'ja' ? 'エラーが発生しました。もう一度お試しください。' : lang === 'zh-tw' ? '發生錯誤，請重試。' : 'Something went wrong. Please try again.')
          : rawMsg;
        const retryLbl = lang === 'ja' ? '再試行' : (lang === 'zh-tw' ? '重試' : (lang === 'en' ? 'Retry' : '다시 시도'));
        panelEl.innerHTML = `
          <div class="state-box" style="padding:20px;">
            <div style="margin-bottom:10px;">${esc(msg)}</div>
            <button type="button" class="btn btn-solid btn-sm" id="ai-tab-retry-btn">${esc(retryLbl)}</button>
          </div>
        `;
        panelEl.querySelector('#ai-tab-retry-btn')?.addEventListener('click', () => {
          loadPlayerAiTab(detail, panelEl, scopeOverride, modelOverride, roomOverride);
        });
      }
    }

    // ------------------------------------------------------------------
    // Global Blunder Gallery Page (/{lang}/blunders/{mode})
    // ------------------------------------------------------------------
    const blunderFilters = {
      player: 'all',
      model: 'kraken',
      model3p: 'epsilon-prism-3p-u3-v413',
      round: 'south',
      severity: 'major',
      category: 'all',
      dealInOnly: false,
      facingRiichiOnly: false,
      sort: 'loss',
      page: 1,
    };

    async function loadBlundersView(mode = '4p') {
      const lang = getCurrentLang();
      const tx = T();
      const activeMode = mode === '3p' ? '3p' : '4p';
      // Apply URL query presets (e.g. from clicking "방총 직결 악수 22 ↗" on a player's AI tab)
      const urlParams = new URLSearchParams(window.location.search);
      if (urlParams.has('player') || urlParams.has('deal_in') || urlParams.has('severity') || urlParams.has('round') || urlParams.has('model')) {
        if (urlParams.has('player')) blunderFilters.player = urlParams.get('player') || 'all';
        if (urlParams.has('model')) {
          const mParam = urlParams.get('model') || '';
          if (activeMode === '3p') blunderFilters.model3p = mParam || 'epsilon-prism-3p-u3-v413';
          else blunderFilters.model = mParam || 'kraken';
        }
        if (urlParams.has('round')) blunderFilters.round = urlParams.get('round') || 'south';
        if (urlParams.has('severity')) blunderFilters.severity = urlParams.get('severity') || 'all';
        if (urlParams.has('category')) blunderFilters.category = urlParams.get('category') || 'all';
        if (urlParams.has('deal_in')) blunderFilters.dealInOnly = urlParams.get('deal_in') === '1';
        if (urlParams.has('facing_riichi')) blunderFilters.facingRiichiOnly = urlParams.get('facing_riichi') === '1';
        blunderFilters.page = 1;
        window.history.replaceState(null, '', window.location.pathname);
      }
      syncNavControls(getCurrentRoute(), null);
      const modeLbl = activeMode === '3p'
        ? (lang === 'zh-tw' || lang === 'ja' ? '三麻' : (lang === 'en' ? '3P' : '3마'))
        : (lang === 'zh-tw' || lang === 'ja' ? '四麻' : (lang === 'en' ? '4P' : '4마'));
      document.title = `${tx.blundersPageTitle} (${modeLbl}) - holo-tracker`;
      root.innerHTML = `<div class="state-box">Loading...</div>`;

      const effBlunderModel = activeMode === '3p'
        ? (blunderFilters.model3p || 'epsilon-prism-3p-u3-v413')
        : (blunderFilters.model || 'kraken');
      const q = new URLSearchParams({
        mode: activeMode,
        model: effBlunderModel,
        player: blunderFilters.player,
        round: blunderFilters.round,
        severity: blunderFilters.severity,
        category: blunderFilters.category,
        sort: blunderFilters.sort,
        page: String(blunderFilters.page),
        page_size: '24',
      });
      if (blunderFilters.dealInOnly) q.set('deal_in_only', '1');
      if (blunderFilters.facingRiichiOnly) q.set('facing_riichi_only', '1');

      try {
        const resp = await fetch(`/api/portal/blunders?${q.toString()}`, { cache: 'no-store' });
        const data = await resp.json();
        if (!resp.ok || !data.ok) throw new Error(data.error || `HTTP ${resp.status}`);
        syncNavControls(getCurrentRoute(), data.roster || []);

        const rosterOpts = [
          `<option value="all"${blunderFilters.player === 'all' ? ' selected' : ''}>${esc(tx.filterAllPlayers)}</option>`,
          ...(data.roster || []).map(
            (r) => `<option value="${esc(r.url_key)}"${blunderFilters.player === r.url_key ? ' selected' : ''}>${esc(r.display_name)}</option>`
          ),
        ].join('');

        const qMode = (data.queue && data.queue.by_model && data.queue.by_model[effBlunderModel]) || (data.queue && data.queue.by_mode && data.queue.by_mode[activeMode]) || {};
        const qTotal = (qMode.done || 0) + (qMode.pending || 0) + (qMode.claimed || 0) + (qMode.failed || 0);
        const isHolo2Blunder = effBlunderModel === 'holo-2';

        root.innerHTML = `
          <section class="box">
            <div class="box-head">
              <h2 class="box-title">${esc(tx.blundersPageTitle)} · ${activeMode.toUpperCase()}</h2>
              <span class="muted">${esc(tx.queueStatus(qMode.done || 0, qTotal, (qMode.pending || 0) + (qMode.claimed || 0)))} · ${esc(tx.blundersTotalCount(Number(data.total || 0).toLocaleString()))}</span>
            </div>

            <div class="row-gap" style="margin-bottom:10px;">
              ${activeMode === '4p' ? `
                <select id="bl-model" class="select">
                  <option value="kraken"${effBlunderModel === 'kraken' ? ' selected' : ''}>Kraken</option>
                  <option value="miai-b"${effBlunderModel === 'miai-b' ? ' selected' : ''}>Miai B</option>
                  <option value="epsilon-prism-v760"${effBlunderModel === 'epsilon-prism-v760' ? ' selected' : ''}>Prism v760</option>
                  <option value="holo-2"${effBlunderModel === 'holo-2' ? ' selected' : ''}>alpha-2</option>
                  <option value="miai-a"${effBlunderModel === 'miai-a' ? ' selected' : ''}>Miai A</option>
                  <option value="miai-c"${effBlunderModel === 'miai-c' ? ' selected' : ''}>Miai C</option>
                  <option value="miai-h"${effBlunderModel === 'miai-h' ? ' selected' : ''}>Miai H</option>
                  <option value="orca"${effBlunderModel === 'orca' ? ' selected' : ''}>Orca</option>
                  <option value="neptune"${effBlunderModel === 'neptune' ? ' selected' : ''}>Neptune</option>
                </select>
              ` : `
                <select id="bl-model" class="select">
                  <option value="epsilon-prism-3p-u3-v413"${effBlunderModel === 'epsilon-prism-3p-u3-v413' ? ' selected' : ''}>Prism 3P</option>
                  <option value="miai-3p-b"${effBlunderModel === 'miai-3p-b' ? ' selected' : ''}>Miai 3P B</option>
                  <option value="miai-3p-a"${effBlunderModel === 'miai-3p-a' ? ' selected' : ''}>Miai 3P A</option>
                  <option value="miai-3p-c"${effBlunderModel === 'miai-3p-c' ? ' selected' : ''}>Miai 3P C</option>
                </select>
              `}
              <select id="bl-player" class="select">${rosterOpts}</select>
              <select id="bl-sev" class="select">
                <option value="all"${blunderFilters.severity === 'all' ? ' selected' : ''}>${esc(tx.filterAllSev)}</option>
                <option value="major"${blunderFilters.severity === 'major' ? ' selected' : ''}>${esc(tx.filterMajorSev)}</option>
                <option value="critical"${blunderFilters.severity === 'critical' ? ' selected' : ''}>${esc(tx.filterCritSev)}</option>
              </select>
              <select id="bl-cat" class="select">
                <option value="all"${blunderFilters.category === 'all' ? ' selected' : ''}>${esc(tx.filterAllCat)}</option>
                <option value="discard"${blunderFilters.category === 'discard' ? ' selected' : ''}>${esc(categoryLabel('discard', lang))}</option>
                <option value="call"${blunderFilters.category === 'call' ? ' selected' : ''}>${esc(categoryLabel('call', lang))}</option>
                <option value="riichi"${blunderFilters.category === 'riichi' ? ' selected' : ''}>${esc(categoryLabel('riichi', lang))}</option>
                <option value="agari"${blunderFilters.category === 'agari' ? ' selected' : ''}>${esc(lang === 'zh-tw' ? '漏和 (和牌)' : (lang === 'ja' ? '和了 (見逃し)' : (lang === 'en' ? 'Agari / Minogashi' : '화료 (미노가시)')))}</option>
                ${activeMode === '3p' ? `<option value="kita"${blunderFilters.category === 'kita' ? ' selected' : ''}>${esc(categoryLabel('kita', lang))}</option>` : ''}
              </select>
              <select id="bl-round" class="select">
                <option value="south"${blunderFilters.round === 'south' ? ' selected' : ''}>${esc(tx.filterSouth)}</option>
                <option value="east"${blunderFilters.round === 'east' ? ' selected' : ''}>${esc(tx.filterEast)}</option>
                <option value="all"${blunderFilters.round === 'all' ? ' selected' : ''}>${esc(tx.filterAllRound)}</option>
              </select>
              <select id="bl-sort" class="select">
                <option value="loss"${blunderFilters.sort === 'loss' ? ' selected' : ''}>${esc(tx.sortLoss)}</option>
                <option value="recent"${blunderFilters.sort === 'recent' ? ' selected' : ''}>${esc(tx.sortRecent)}</option>
              </select>
              <button type="button" class="chip${blunderFilters.dealInOnly ? ' active' : ''}" id="bl-dealin">${esc(tx.onlyDealIn)}</button>
              <button type="button" class="chip${blunderFilters.facingRiichiOnly ? ' active' : ''}" id="bl-riichi">${esc(tx.onlyFacingRiichi)}</button>
              ${(data.items || []).length > 0 ? (() => {
                const qzParams = new URLSearchParams({
                  source: blunderFilters.player && blunderFilters.player !== 'all' ? 'player' : 'all',
                  severity: blunderFilters.severity === 'all' ? 'bad' : blunderFilters.severity,
                  category: blunderFilters.category || 'all',
                  sort: 'random',
                  count: '10',
                  autostart: '1',
                });
                if (activeMode === '4p' && effBlunderModel) qzParams.set('model', effBlunderModel);
                if (blunderFilters.player && blunderFilters.player !== 'all') qzParams.set('player', blunderFilters.player);
                if (blunderFilters.dealInOnly) qzParams.set('situation', 'deal_in');
                else if (blunderFilters.facingRiichiOnly) qzParams.set('situation', 'facing_riichi');
                const qzHref = `${withLangPath(`/quiz/${activeMode}`)}?${qzParams.toString()}`;
                const qzLbl = lang === 'ja' ? 'この条件でクイズ' : (lang === 'en' ? 'Quiz These' : (lang === 'zh-tw' ? '以此條件測驗' : '이 조건으로 퀴즈'));
                const qzSvg = '<svg class="qz-ico is-sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5h4a2 2 0 1 1 4 0h4a2 2 0 0 1 2 2v4a2 2 0 1 1 0 4v4a2 2 0 0 1-2 2h-4a2 2 0 1 0-4 0H5a2 2 0 0 1-2-2v-4a2 2 0 1 0 0-4V7a2 2 0 0 1 2-2z"/></svg>';
                return `<a class="btn btn-solid btn-sm qz-inline-btn" id="bl-quiz-launch" data-spa-review="${esc(qzHref)}" href="${esc(qzHref)}">${qzSvg}<span>${esc(qzLbl)}</span></a>`;
              })() : ''}
            </div>

            ${
              (data.items || []).length
                ? `<div class="blunder-grid">${data.items.map((b) => renderBlunderCard(b, lang, { showPlayer: true })).join('')}</div>`
                : `<div class="state-box" style="padding:28px;">${esc(tx.noBlunders)}</div>`
            }

            ${
              data.total_pages > 1
                ? `
              <div class="pager" style="margin-top:12px;">
                <span class="muted">${data.page} / ${data.total_pages}</span>
                <div class="row-gap">
                  <button type="button" class="btn btn-sm" id="bl-prev"${data.page <= 1 ? ' disabled' : ''}>←</button>
                  <button type="button" class="btn btn-sm" id="bl-next"${data.page >= data.total_pages ? ' disabled' : ''}>→</button>
                </div>
              </div>
            `
                : ''
            }
          </section>
        `;

        const reload = () => loadBlundersView(activeMode);
        document.getElementById('bl-model')?.addEventListener('change', (e) => {
          if (activeMode === '3p') blunderFilters.model3p = e.target.value;
          else blunderFilters.model = e.target.value;
          blunderFilters.page = 1;
          reload();
        });
        document.getElementById('bl-player')?.addEventListener('change', (e) => { blunderFilters.player = e.target.value; blunderFilters.page = 1; reload(); });
        document.getElementById('bl-sev')?.addEventListener('change', (e) => { blunderFilters.severity = e.target.value; blunderFilters.page = 1; reload(); });
        document.getElementById('bl-cat')?.addEventListener('change', (e) => { blunderFilters.category = e.target.value; blunderFilters.page = 1; reload(); });
        document.getElementById('bl-round')?.addEventListener('change', (e) => { blunderFilters.round = e.target.value; blunderFilters.page = 1; reload(); });
        document.getElementById('bl-sort')?.addEventListener('change', (e) => { blunderFilters.sort = e.target.value; blunderFilters.page = 1; reload(); });
        document.getElementById('bl-dealin')?.addEventListener('click', () => { blunderFilters.dealInOnly = !blunderFilters.dealInOnly; blunderFilters.page = 1; reload(); });
        document.getElementById('bl-riichi')?.addEventListener('click', () => { blunderFilters.facingRiichiOnly = !blunderFilters.facingRiichiOnly; blunderFilters.page = 1; reload(); });
        document.getElementById('bl-prev')?.addEventListener('click', () => { blunderFilters.page = Math.max(1, blunderFilters.page - 1); reload(); });
        document.getElementById('bl-next')?.addEventListener('click', () => { blunderFilters.page = Math.min(data.total_pages, blunderFilters.page + 1); reload(); });

        bindReviewAndBookmarkLinks(root);
      } catch (err) {
        root.innerHTML = `<div class="state-box">${esc(err.message)}</div>`;
      }
    }

    function prefetchPlayerAiTab(detail, modelHint = null) {
      if (!detail || !detail.player || !detail.player.url_key) return;
      const mode = detail.mode === '3p' ? '3p' : '4p';
      const f = getCurrentFilters();
      const scope = 'south';
      const room = 'all';
      const reqModel = mode === '3p'
        ? 'epsilon-prism-3p-u3-v413'
        : (VALID_4P_AI_MODELS.has(modelHint) ? modelHint : 'auto');
      const ck = makeAiTabCacheKey(detail.player.url_key, mode, scope, room, reqModel, f);
      const hit = getAiTabCache(ck);
      if (hit && hit.fresh) return;
      fetchAiTabPayload(detail.player.url_key, mode, scope, room, reqModel, f, { timeoutMs: 15000, bg: true }).catch(() => {});
    }

    return {
      loadPlayerAiTab,
      prefetchPlayerAiTab,
      loadBlundersView,
      reviewUrl,
    };
  }

  window.HoloPortal.ai = {
    createAiModule,
    unifiedLossScore,
    fmtMoveLoss,
    fmtRawEvLoss,
    fmtMoveLossDual,
    fmtAvgLoss,
    renderRatingPill,
    renderGradeBadge,
    gradeClassOf,
    renderModelPill,
    shortModelLabel,
    isExtraModel,
    isMiaiModel,
    isProbModelVer,
    ratingTierClass,
    severityLabel,
    severitySymbol,
    categoryLabel,
    tendencyLabel,
    renderTile,
    renderActionMeldBlock,
    renderActionToken,
    renderMiniHand,
  };
})();
