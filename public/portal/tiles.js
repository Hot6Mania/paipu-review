(() => {
  window.HoloPortal = window.HoloPortal || {};

  // ------------------------------------------------------------------
  // Crisp, Self-Contained SVG Riichi Mahjong Tile Renderer (37 tiles + back)
  // Zero external image requests; cached SVG strings for instant 60fps replay.
  // ------------------------------------------------------------------
  const SVG_CACHE = new Map();

  const MAN_KANJI = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  const HONOR_CHAR = { E: '東', S: '南', W: '西', N: '北', P: '白', F: '發', C: '中' };
  const HONOR_SHORT = { E: '1z', S: '2z', W: '3z', N: '4z', P: '5z', F: '6z', C: '7z' };
  const HONOR_KO = { E: '동', S: '남', W: '서', N: '북', P: '백', F: '발', C: '중' };

  function formatTileLabel(rawCode, { compact = false } = {}) {
    const code = normalizeTileCode(rawCode);
    if (!code) return '';
    if (HONOR_SHORT[code]) {
      const sh = HONOR_SHORT[code];
      if (compact) return sh;
      const docLang = (typeof document !== 'undefined' && document.documentElement && document.documentElement.lang) || '';
      if (docLang.startsWith('ko')) return `${HONOR_KO[code]} (${sh})`;
      if (docLang.startsWith('ja') || docLang.startsWith('zh')) return `${HONOR_CHAR[code]} (${sh})`;
      return sh;
    }
    return code;
  }

  const COL_INK = '#1b2028';
  const COL_RED = '#c92a2a';
  const COL_BLUE = '#1b4f8c';
  const COL_GREEN = '#1b6e3c';

  function pinCircle(cx, cy, r, color) {
    const inner = (r * 0.56).toFixed(1);
    const core = (r * 0.24).toFixed(1);
    return (
      `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}"/>` +
      `<circle cx="${cx}" cy="${cy}" r="${inner}" fill="none" stroke="#fffef9" stroke-width="${(r * 0.19).toFixed(1)}" stroke-dasharray="${(r * 0.45).toFixed(1)} ${(r * 0.26).toFixed(1)}"/>` +
      `<circle cx="${cx}" cy="${cy}" r="${core}" fill="#fffef9"/>`
    );
  }

  function renderPinzuBody(num, isRed) {
    const cB = isRed ? COL_RED : COL_BLUE;
    const cR = COL_RED;
    const cG = isRed ? COL_RED : COL_GREEN;
    const parts = [];
    if (num === 1) {
      parts.push(`<circle cx="30" cy="42" r="20" fill="${COL_BLUE}"/>`);
      parts.push(`<circle cx="30" cy="42" r="15.5" fill="none" stroke="#fffef9" stroke-width="2" stroke-dasharray="4 3"/>`);
      parts.push(`<circle cx="30" cy="42" r="11" fill="${COL_RED}"/>`);
      parts.push(`<circle cx="30" cy="42" r="6.5" fill="none" stroke="#fffef9" stroke-width="1.8" stroke-dasharray="3 2.2"/>`);
      parts.push(`<circle cx="30" cy="42" r="3" fill="#fffef9"/>`);
    } else if (num === 2) {
      parts.push(pinCircle(30, 24, 11, cB));
      parts.push(pinCircle(30, 60, 11, cB));
    } else if (num === 3) {
      parts.push(pinCircle(16, 20, 9.5, cB));
      parts.push(pinCircle(30, 42, 9.5, cR));
      parts.push(pinCircle(44, 64, 9.5, cG));
    } else if (num === 4) {
      parts.push(pinCircle(18, 24, 10, cB), pinCircle(42, 24, 10, cG));
      parts.push(pinCircle(18, 60, 10, cG), pinCircle(42, 60, 10, cB));
    } else if (num === 5) {
      parts.push(pinCircle(17, 21, 9, cB), pinCircle(43, 21, 9, cG));
      parts.push(pinCircle(30, 42, 9, cR));
      parts.push(pinCircle(17, 63, 9, cG), pinCircle(43, 63, 9, cB));
    } else if (num === 6) {
      parts.push(pinCircle(18, 19, 8.8, cG), pinCircle(42, 19, 8.8, cG));
      parts.push(pinCircle(18, 45, 8.8, cR), pinCircle(42, 45, 8.8, cR));
      parts.push(pinCircle(18, 65, 8.8, cR), pinCircle(42, 65, 8.8, cR));
    } else if (num === 7) {
      parts.push(pinCircle(15, 16, 7.6, cG), pinCircle(30, 22, 7.6, cG), pinCircle(45, 28, 7.6, cG));
      parts.push(pinCircle(18, 48, 8.2, cR), pinCircle(42, 48, 8.2, cR));
      parts.push(pinCircle(18, 67, 8.2, cR), pinCircle(42, 67, 8.2, cR));
    } else if (num === 8) {
      [16, 33, 51, 68].forEach((y) => {
        parts.push(pinCircle(18, y, 7.8, cB), pinCircle(42, y, 7.8, cB));
      });
    } else if (num === 9) {
      [18, 42, 66].forEach((y, row) => {
        const col = row === 1 ? cR : cB;
        [14, 30, 46].forEach((x) => parts.push(pinCircle(x, y, 7.4, col)));
      });
    }
    return parts.join('');
  }

  function souStick(x, y, h, color, rot = 0) {
    const w = 7.4;
    const rx = (w / 2).toFixed(1);
    const midY = (y + h / 2).toFixed(1);
    const tf = rot ? ` transform="rotate(${rot} ${(x + w / 2).toFixed(1)} ${midY})"` : '';
    return (
      `<g${tf}>` +
      `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w}" height="${h.toFixed(1)}" rx="${rx}" fill="${color}"/>` +
      `<line x1="${(x + 1.5).toFixed(1)}" y1="${midY}" x2="${(x + w - 1.5).toFixed(1)}" y2="${midY}" stroke="#fffef9" stroke-width="1.5"/>` +
      `<line x1="${(x + w / 2).toFixed(1)}" y1="${(y + 3).toFixed(1)}" x2="${(x + w / 2).toFixed(1)}" y2="${(y + h - 3).toFixed(1)}" stroke="#fffef9" stroke-width="1.1" opacity="0.65"/>` +
      `</g>`
    );
  }

  function renderSouzuBody(num, isRed) {
    const cG = isRed ? COL_RED : COL_GREEN;
    const cR = COL_RED;
    const cB = isRed ? COL_RED : COL_BLUE;
    const p = [];
    if (num === 1) {
      // Stylized peacock/bird 1-sou emblem
      return (
        `<g>` +
        `<ellipse cx="30" cy="46" rx="13" ry="18" fill="${COL_GREEN}"/>` +
        `<path d="M18 54 Q30 74 42 54 Q36 60 30 57 Q24 60 18 54Z" fill="${COL_RED}"/>` +
        `<circle cx="30" cy="24" r="8" fill="${COL_GREEN}"/>` +
        `<path d="M35 22 L44 19 L36 27Z" fill="${COL_RED}"/>` +
        `<circle cx="32" cy="23" r="1.8" fill="#fffef9"/>` +
        `<path d="M24 38 Q30 48 36 38" fill="none" stroke="#fffef9" stroke-width="2" stroke-linecap="round"/>` +
        `<path d="M22 46 Q30 56 38 46" fill="none" stroke="#fffef9" stroke-width="2" stroke-linecap="round"/>` +
        `<path d="M26 64 L23 73 M34 64 L37 73" stroke="${COL_RED}" stroke-width="2.2" stroke-linecap="round"/>` +
        `</g>`
      );
    } else if (num === 2) {
      p.push(souStick(26.3, 13, 25, cG), souStick(26.3, 46, 25, cG));
    } else if (num === 3) {
      p.push(souStick(26.3, 12, 24, cG));
      p.push(souStick(14, 46, 25, cG), souStick(38.6, 46, 25, cG));
    } else if (num === 4) {
      p.push(souStick(15, 13, 25, cG), souStick(37.6, 13, 25, cG));
      p.push(souStick(15, 46, 25, cG), souStick(37.6, 46, 25, cG));
    } else if (num === 5) {
      p.push(souStick(12, 13, 24, cG), souStick(40.6, 13, 24, cG));
      p.push(souStick(26.3, 30, 24, cR));
      p.push(souStick(12, 47, 24, cG), souStick(40.6, 47, 24, cG));
    } else if (num === 6) {
      [11, 26.3, 41.6].forEach((x) => {
        p.push(souStick(x, 13, 25, cG), souStick(x, 46, 25, cG));
      });
    } else if (num === 7) {
      p.push(souStick(26.3, 9, 19, cR));
      [11, 26.3, 41.6].forEach((x) => {
        p.push(souStick(x, 32, 19, cG), souStick(x, 55, 19, cG));
      });
    } else if (num === 8) {
      p.push(souStick(11, 12, 24, cG), souStick(41.6, 12, 24, cG));
      p.push(souStick(21.5, 16, 20, cG, -28), souStick(31.1, 16, 20, cG, 28));
      p.push(souStick(11, 48, 24, cG), souStick(41.6, 48, 24, cG));
      p.push(souStick(21.5, 48, 20, cG, 28), souStick(31.1, 48, 20, cG, -28));
    } else if (num === 9) {
      [10, 33, 56].forEach((y) => {
        p.push(souStick(11, y, 18, cG), souStick(26.3, y, 18, cR), souStick(41.6, y, 18, cB));
      });
    }
    return p.join('');
  }

  function renderManzuBody(num, isRed) {
    const topCol = isRed ? COL_RED : COL_INK;
    return (
      `<text x="30" y="34" text-anchor="middle" font-size="27" font-weight="800" fill="${topCol}" font-family="'Noto Serif JP','Hiragino Mincho ProN','Yu Mincho','Noto Sans JP',serif">${MAN_KANJI[num] || num}</text>` +
      `<text x="30" y="70" text-anchor="middle" font-size="31" font-weight="800" fill="${COL_RED}" font-family="'Noto Serif JP','Hiragino Mincho ProN','Yu Mincho','Noto Sans JP',serif">萬</text>`
    );
  }

  function renderHonorBody(code) {
    if (code === 'P') {
      return (
        `<rect x="11" y="13" width="38" height="58" rx="5" fill="none" stroke="${COL_BLUE}" stroke-width="2.6"/>` +
        `<rect x="16" y="18" width="28" height="48" rx="2.5" fill="none" stroke="${COL_BLUE}" stroke-width="1.2" opacity="0.55"/>`
      );
    }
    const ch = HONOR_CHAR[code] || code;
    const col = code === 'F' ? COL_GREEN : code === 'C' ? COL_RED : COL_INK;
    return `<text x="30" y="56" text-anchor="middle" font-size="40" font-weight="800" fill="${col}" font-family="'Noto Serif JP','Hiragino Mincho ProN','Yu Mincho','Noto Sans JP',serif">${ch}</text>`;
  }

  function buildTileSvg(code) {
    const key = normalizeTileCode(code) || '?';
    if (SVG_CACHE.has(key)) return SVG_CACHE.get(key);

    if (key === 'back' || key === '?') {
      const svg =
        `<svg class="mj-svg" viewBox="0 0 60 84" aria-hidden="true">` +
        `<rect x="1.5" y="1.5" width="57" height="81" rx="7" fill="#2c7056" stroke="#1c4a38" stroke-width="2.4"/>` +
        `<rect x="6" y="6" width="48" height="72" rx="4.5" fill="#378466" stroke="#53a484" stroke-width="1.4"/>` +
        `<rect x="11.5" y="11.5" width="37" height="61" rx="3" fill="none" stroke="rgba(255,255,255,0.2)" stroke-width="1"/>` +
        `</svg>`;
      SVG_CACHE.set(key, svg);
      return svg;
    }

    let body = '';
    let isRed = false;
    if (HONOR_CHAR[key]) {
      body = renderHonorBody(key);
    } else {
      const m0 = /^0([mps])$/.exec(key);
      const m = m0 ? [key, '5', m0[1], 'r'] : /^([1-9])([mps])(r?)$/.exec(key);
      if (m) {
        const n = parseInt(m[1], 10);
        const suit = m[2];
        isRed = m[3] === 'r';
        if (suit === 'm') body = renderManzuBody(n, isRed);
        else if (suit === 'p') body = renderPinzuBody(n, isRed);
        else if (suit === 's') body = renderSouzuBody(n, isRed);
      } else {
        return buildTileSvg('?');
      }
    }

    const redDot = isRed ? `<circle cx="49" cy="12" r="3.4" fill="${COL_RED}"/>` : '';
    const svg =
      `<svg class="mj-svg" viewBox="0 0 60 84" aria-hidden="true">` +
      `<rect x="1.2" y="1.2" width="57.6" height="81.6" rx="7" fill="${isRed ? '#fffaf7' : '#fffef9'}" stroke="${isRed ? '#df8a8a' : '#b8ad98'}" stroke-width="2.2"/>` +
      body +
      redDot +
      `</svg>`;
    SVG_CACHE.set(key, svg);
    return svg;
  }

  const AKA_ALIAS = { '5mr': '0m', '5pr': '0p', '5sr': '0s' };

  function normalizeTileCode(rawCode) {
    const s = String(rawCode || '').trim();
    if (!s) return '';
    if (Object.hasOwn(AKA_ALIAS, s)) return AKA_ALIAS[s];
    return KNOWN_TILES.has(s) || s === 'back' ? s : '?';
  }

  const KNOWN_TILES = new Set([
    '0m', '1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m',
    '0p', '1p', '2p', '3p', '4p', '5p', '6p', '7p', '8p', '9p',
    '0s', '1s', '2s', '3s', '4s', '5s', '6s', '7s', '8s', '9s',
    'E', 'S', 'W', 'N', 'P', 'F', 'C',
  ]);
  const FAILED_STATIC_TILES = new Set();
  const BITMAP_TILE_URLS = new Map();
  const DECODED_TILE_IMGS = new Map();
  let preloadPromise = null;

  function loadImgFromUrl(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => resolve(img);
      img.onerror = (err) => reject(err);
      img.src = url;
    });
  }

  function rasterizeSvgToBlobUrl(svgText, canvas, ctx, width, height) {
    const svgBlob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
    const svgUrl = URL.createObjectURL(svgBlob);
    return loadImgFromUrl(svgUrl)
      .then((svgImg) => {
        ctx.clearRect(0, 0, width, height);
        ctx.drawImage(svgImg, 0, 0, width, height);
        return new Promise((resolve) => {
          if (typeof canvas.toBlob !== 'function') {
            resolve(null);
            return;
          }
          canvas.toBlob(
            (blob) => {
              if (blob && blob.size > 0) {
                resolve(URL.createObjectURL(blob));
              } else {
                canvas.toBlob((pngBlob) => {
                  resolve(pngBlob && pngBlob.size > 0 ? URL.createObjectURL(pngBlob) : null);
                }, 'image/png');
              }
            },
            'image/webp',
            0.9
          );
        });
      })
      .finally(() => {
        URL.revokeObjectURL(svgUrl);
      });
  }

  function preloadTiles() {
    if (preloadPromise) return preloadPromise;
    preloadPromise = (async () => {
      try {
        const resp = await fetch('/portal/tiles/bundle.json', { cache: 'force-cache' });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const bundle = await resp.json();
        if (!bundle || typeof bundle !== 'object') throw new Error('Invalid tile bundle');

        const dpr = Math.min(2, Math.max(1, Number(window.devicePixelRatio) || 1));
        const tileW = Math.round(45 * dpr);
        const tileH = Math.round(60 * dpr);
        const canvas = document.createElement('canvas');
        canvas.width = tileW;
        canvas.height = tileH;
        const ctx = canvas.getContext('2d');

        const codes = Array.from(KNOWN_TILES).filter((c) => typeof bundle[c] === 'string' && bundle[c]);
        for (const code of codes) {
          if (BITMAP_TILE_URLS.has(code)) continue;
          try {
            let finalUrl = null;
            if (ctx) {
              finalUrl = await rasterizeSvgToBlobUrl(bundle[code], canvas, ctx, tileW, tileH);
            }
            if (!finalUrl) {
              finalUrl = `/portal/tiles/${code}.svg`;
            }
            const pinImg = new Image();
            pinImg.decoding = 'sync';
            pinImg.src = finalUrl;
            if (typeof pinImg.decode === 'function') {
              await pinImg.decode().catch(() => {});
            }
            BITMAP_TILE_URLS.set(code, finalUrl);
            DECODED_TILE_IMGS.set(code, pinImg);
          } catch (_) {
            // Keep graceful fallback to static /portal/tiles/<code>.svg
          }
        }
        // Release offscreen canvas backing store once all 37 bitmaps are cached
        canvas.width = 0;
        canvas.height = 0;
      } catch (_) {
        // Fallback: gently warm immutable static tile URLs in browser cache
        for (const code of KNOWN_TILES) {
          if (DECODED_TILE_IMGS.has(code)) continue;
          const img = new Image();
          img.decoding = 'async';
          img.src = `/portal/tiles/${code}.svg`;
          DECODED_TILE_IMGS.set(code, img);
        }
      }
    })();
    return preloadPromise;
  }

  function fallbackImg(imgEl, code) {
    if (!imgEl || !imgEl.parentElement) return;
    FAILED_STATIC_TILES.add(normalizeTileCode(code));
    imgEl.parentElement.innerHTML = buildTileSvg(code);
  }

  document.addEventListener('error', (event) => {
    const img = event.target;
    if (img instanceof HTMLImageElement && img.matches('img.mj-tile-img[data-tile-code]')) {
      fallbackImg(img, img.dataset.tileCode);
    }
  }, true);

  function renderTileElement(rawCode, opts = {}) {
    const {
      size = '',
      isBest = false,
      isActual = false,
      isRiichi = false,
      isSide = false,
      isDim = false,
      isTsumogiri = false,
      isLast = false,
      clickable = false,
      dataAttr = '',
      extraClass = '',
    } = opts;
    const code = normalizeTileCode(rawCode);
    if (!code) return '';
    const isBack = code === 'back' || code === '?';
    const isAka = code === '0m' || code === '0p' || code === '0s';
    const cls = ['mj-tile-svg'];
    if (size && /^[\w-]+$/.test(size)) cls.push(size);
    if (isBack) cls.push('is-back');
    if (isAka) cls.push('is-aka');
    if (isBest) cls.push('is-best');
    if (isActual) cls.push('is-actual');
    if (isRiichi) cls.push('is-riichi');
    if (isSide) cls.push('is-side');
    if (isDim) cls.push('is-dim');
    if (isTsumogiri) cls.push('is-tsumogiri');
    if (isLast) cls.push('is-last');
    if (clickable) cls.push('is-clickable');
    if (extraClass && /^[\w -]+$/.test(extraClass)) cls.push(extraClass);
    const dispTitle = isBack ? '' : formatTileLabel(code);
    const title = isBack ? '' : ` title="${dispTitle.replace(/"/g, '&quot;')}"`;

    let inner = '';
    if (!isBack && KNOWN_TILES.has(code) && !FAILED_STATIC_TILES.has(code)) {
      if (!preloadPromise) void preloadTiles();
      const safeCode = code.replace(/[^a-zA-Z0-9]/g, '');
      const altTxt = formatTileLabel(code, { compact: true }).replace(/"/g, '&quot;');
      const tileSrc = BITMAP_TILE_URLS.get(code) || `/portal/tiles/${safeCode}.svg`;
      inner = `<img class="mj-tile-img" src="${tileSrc}" alt="${altTxt}" width="45" height="60" decoding="sync" draggable="false" data-tile-code="${safeCode}"/>`;
    } else {
      inner = buildTileSvg(code);
    }
    return `<span class="${cls.join(' ')}" ${dataAttr}${title}>${inner}</span>`;
  }

  function getTileUrl(rawCode) {
    const code = normalizeTileCode(rawCode);
    if (!code || code === 'back' || code === '?') return '';
    if (!preloadPromise) void preloadTiles();
    const safeCode = code.replace(/[^a-zA-Z0-9]/g, '');
    return BITMAP_TILE_URLS.get(code) || `/portal/tiles/${safeCode}.svg`;
  }

  window.HoloPortal.tiles = {
    normalizeTileCode,
    formatTileLabel,
    buildTileSvg,
    renderTileElement,
    getTileUrl,
    fallbackImg,
    preloadTiles,
  };
})();
