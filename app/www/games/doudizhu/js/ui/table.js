/**
 * table.js - Canvas 牌桌视图（木质桌面）
 *
 * 只管「把牌局画出来 + 把手牌点击翻译成 card id」，不含任何规则判断：
 * 这一手合不合法由 app.js 问过 rules.js 之后决定要不要采纳。
 *
 * 渲染清单：
 *   - 木纹桌面（程序化纹理，缓存在离屏 canvas，零图片资源）
 *   - 三家席位：头像框 + 张数徽标 + 地主/农民徽章
 *   - 对家手牌：竖向堆叠的牌背（按真实张数逐张错位）
 *   - 底牌：定地主前画牌背，定地主后翻开
 *   - 我的手牌：正面朝上、可点选（选中的上移）、按点数降序排列
 *   - 每家面前的出牌区（最新一手牌）+ 牌型标签
 *   - 叫分气泡 / 思考中气泡 / 当前轮次发光
 *   - 终局：获胜方高亮，其余压暗
 *
 * 牌面全部程序化绘制（圆角矩形 + 文字 + 花色符号），无任何图片资源。
 * 高分屏：canvas 物理尺寸 = CSS 尺寸 × devicePixelRatio，ctx 统一缩放。
 *
 * @license MIT
 */

import { rankOf, suitOf, countsOf, countsLabel, RANK_NAMES } from '../rules.js';

const SUIT_GLYPH = ['♠', '♥', '♣', '♦'];

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

/** 确定性伪随机：同一张桌子每次重绘的纹理一致 */
function seededRandom(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * @param {HTMLCanvasElement} canvas
 * @param {{onCardClick:function(number):void, canClickCard:function(number):boolean}} handlers
 */
export function createTable(canvas, handlers) {
  const ctx = canvas.getContext('2d');

  let W = 0, H = 0, dpr = 1;
  let geo = null;
  let woodTex = null;

  // 视图状态（全部由 app.js 推进来）
  const view = {
    hands: [[], [], []],
    handSizes: [0, 0, 0],
    bottom: null,
    bottomRevealed: false,
    landlord: -1,
    turn: -1,
    phase: 'idle',
    lastPlays: [null, null, null],
    bubbles: [null, null, null],
    selected: [],
    hint: [],
    winnerSeats: null,
    interactive: false
  };

  const palette = {};

  function readPalette() {
    const cs = getComputedStyle(canvas);
    const g = (n, f) => (cs.getPropertyValue(n) || '').trim() || f;
    palette.face = g('--color-card-face', '#fdfbf5');
    palette.edge = g('--color-card-edge', '#d9d2c4');
    palette.red = g('--color-card-red', '#c62828');
    palette.black = g('--color-card-black', '#22252a');
    palette.back = g('--color-card-back', '#ecdcba');
    palette.backEdge = g('--color-card-back-edge', '#a9834f');
    palette.landlord = g('--color-landlord', '#e0a23a');
    palette.farmer = g('--color-farmer', '#5aa9e6');
    palette.ring = g('--color-play-ring', '#ffd76a');
    palette.bubble = g('--color-bubble', 'rgba(18,22,28,0.86)');
    palette.pass = g('--color-pass', '#9aa3b0');
    palette.text = g('--color-text-main', '#e8eaef');
    palette.muted = g('--color-text-muted', '#aeb5c2');
    palette.gold = g('--color-gold', '#f2c96b');
    palette.woodLight = g('--color-wood-light', '#96663a');
    palette.wood = g('--color-wood', '#7a4b24');
    palette.woodDark = g('--color-wood-dark', '#4d2c14');
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    W = rect.width;
    H = rect.height;
    dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(W * dpr));
    canvas.height = Math.max(1, Math.round(H * dpr));
    readPalette();
    geo = computeGeometry(W, H);
    woodTex = W > 1 && H > 1 ? buildWoodTexture(W, H) : null;
    render();
  }

  // ── 桌面纹理 ─────────────────────────────────────────────────────

  function buildWoodTexture(w, h) {
    const off = document.createElement('canvas');
    off.width = Math.max(1, Math.round(w * dpr));
    off.height = Math.max(1, Math.round(h * dpr));
    const x = off.getContext('2d');
    x.setTransform(dpr, 0, 0, dpr, 0, 0);

    const base = x.createLinearGradient(0, 0, 0, h);
    base.addColorStop(0, palette.woodLight);
    base.addColorStop(0.52, palette.wood);
    base.addColorStop(1, palette.woodDark);
    x.fillStyle = base;
    x.fillRect(0, 0, w, h);

    const rnd = seededRandom(0x9e3779b9);

    // 木板：横向拼板，块间暗缝（做得很淡，避免整桌像条纹布）
    const planks = 3;
    const ph = h / planks;
    for (let p = 0; p < planks; p++) {
      const y0 = p * ph;
      x.fillStyle = 'rgba(255, 222, 176, ' + (0.012 + rnd() * 0.022).toFixed(3) + ')';
      x.fillRect(0, y0, w, ph);
      x.fillStyle = 'rgba(28, 13, 3, ' + (0.05 + rnd() * 0.035).toFixed(3) + ')';
      x.fillRect(0, y0, w, 1.2);
      x.fillStyle = 'rgba(255, 226, 180, 0.035)';
      x.fillRect(0, y0 + 1.2, w, 1);
    }

    // 木纹：板内密集的淡波浪线 + 偶发木节
    for (let p = 0; p < planks; p++) {
      const y0 = p * ph;
      const lines = Math.round(ph / 1.8);
      for (let i = 0; i < lines; i++) {
        const ly = y0 + rnd() * ph;
        const amp = 0.6 + rnd() * 1.8;
        const freq = 0.003 + rnd() * 0.009;
        const phase = rnd() * Math.PI * 2;
        const isDark = rnd() > 0.45;
        x.beginPath();
        let first = true;
        for (let px = -10; px <= w + 10; px += Math.max(8, w / 48)) {
          const py = ly + Math.sin(px * freq + phase) * amp;
          if (first) { x.moveTo(px, py); first = false; } else { x.lineTo(px, py); }
        }
        x.lineWidth = 0.5 + rnd() * 1.3;
        x.strokeStyle = isDark
          ? 'rgba(46, 22, 6, ' + (0.035 + rnd() * 0.06).toFixed(3) + ')'
          : 'rgba(255, 228, 182, ' + (0.02 + rnd() * 0.045).toFixed(3) + ')';
        x.stroke();
      }

      if (rnd() > 0.55) {
        const kx = rnd() * w;
        const ky = y0 + ph * (0.25 + rnd() * 0.5);
        const kr = 3 + rnd() * 6;
        for (let r = kr; r > 1.2; r -= 1.6) {
          x.beginPath();
          x.ellipse(kx, ky, r * 2.6, r, 0, 0, Math.PI * 2);
          x.strokeStyle = 'rgba(42, 20, 5, ' + (0.04 + rnd() * 0.035).toFixed(3) + ')';
          x.lineWidth = 1;
          x.stroke();
        }
      }
    }

    // 左上暖光（整体光源感）
    const lamp = x.createRadialGradient(w * 0.28, -h * 0.15, 0, w * 0.28, -h * 0.15, Math.max(w, h) * 0.95);
    lamp.addColorStop(0, 'rgba(255, 214, 150, 0.18)');
    lamp.addColorStop(1, 'rgba(255, 214, 150, 0)');
    x.fillStyle = lamp;
    x.fillRect(0, 0, w, h);

    // 桌面中心微亮（对局区）
    const cx = w / 2, cy = h * 0.5;
    const glow = x.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 0.5);
    glow.addColorStop(0, 'rgba(255, 214, 150, 0.12)');
    glow.addColorStop(1, 'rgba(255, 214, 150, 0)');
    x.fillStyle = glow;
    x.fillRect(0, 0, w, h);

    // 暗角
    const vig = x.createRadialGradient(cx, cy, Math.min(w, h) * 0.2, cx, cy, Math.max(w, h) * 0.72);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, 'rgba(0,0,0,0.44)');
    x.fillStyle = vig;
    x.fillRect(0, 0, w, h);

    // 上沿压暗，顶栏信息更清楚
    const top = x.createLinearGradient(0, 0, 0, h * 0.16);
    top.addColorStop(0, 'rgba(0,0,0,0.26)');
    top.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = top;
    x.fillRect(0, 0, w, h * 0.16);

    return off;
  }

  // ── 几何 ─────────────────────────────────────────────────────────

  function computeGeometry(w, h) {
    const cw = Math.min(w * 0.082, h * 0.176);   // 我的手牌
    const ch = cw * 1.42;
    const sw = Math.min(w * 0.056, ch * 0.64);   // 出牌区的小牌
    const sh = sw * 1.42;
    const bw = cw * 0.48;                        // 对家的牌背
    const bh = bw * 1.42;

    const avW = Math.min(Math.max(42, w * 0.055), 74);
    const avH = avW * 1.2;
    const padX = Math.max(8, w * 0.022);

    return {
      cw: cw, ch: ch, sw: sw, sh: sh, bw: bw, bh: bh, avW: avW, avH: avH,
      selfY: h - ch - Math.max(10, h * 0.035),
      selfRaise: ch * 0.16,
      selfAvatar: { x: padX, y: h - avH - Math.max(16, h * 0.07) },
      leftAvatar: { x: padX, y: h * 0.225 },
      rightAvatar: { x: w - padX - avW, y: h * 0.225 },
      leftPile: { x: padX + avW + w * 0.018, y: h * 0.105 },
      rightPile: { x: w - padX - avW - w * 0.018 - bw, y: h * 0.105 },
      leftPlay: { cx: w * 0.30, cy: h * 0.455 },
      rightPlay: { cx: w * 0.70, cy: h * 0.455 },
      selfPlay: { cx: w * 0.50, cy: h * 0.55 },
      bottom: { cx: w * 0.50, y: h * 0.045 }
    };
  }

  // ── 牌面绘制 ─────────────────────────────────────────────────────

  function drawCardFace(x, y, w, h, card, dim) {
    const r = Math.max(3, w * 0.10);
    ctx.save();
    if (dim) ctx.globalAlpha = 0.38;

    // 投影
    ctx.fillStyle = 'rgba(0,0,0,0.34)';
    roundRect(ctx, x + w * 0.04, y + h * 0.035, w, h, r);
    ctx.fill();

    // 牌面（顶部略亮）
    const g = ctx.createLinearGradient(x, y, x, y + h);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.65, palette.face);
    g.addColorStop(1, '#f2ede2');
    ctx.fillStyle = g;
    roundRect(ctx, x, y, w, h, r);
    ctx.fill();
    ctx.lineWidth = Math.max(0.8, w * 0.018);
    ctx.strokeStyle = palette.edge;
    ctx.stroke();

    const rank = rankOf(card);
    if (card >= 52) {
      // 大小王：竖排大字 + 五角星
      const isBig = card === 53;
      ctx.fillStyle = isBig ? palette.red : palette.black;
      // 竖排在牌面左侧：手牌重叠时也不会被后一张牌盖住
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const fs = w * 0.34;
      ctx.font = '700 ' + fs + 'px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.fillText(isBig ? '大' : '小', x + w * 0.11, y + h * 0.24);
      ctx.fillText('王', x + w * 0.11, y + h * 0.50);
      drawStar(x + w * 0.28, y + h * 0.80, w * 0.11, isBig ? palette.red : palette.black);
      ctx.restore();
      return;
    }

    const suit = suitOf(card);
    const isRed = suit === 1 || suit === 3;
    const color = isRed ? palette.red : palette.black;
    ctx.fillStyle = color;
    ctx.textBaseline = 'top';

    // 左上角：点数 + 花色
    const fs = w * 0.40;
    ctx.font = '700 ' + fs + 'px "PingFang SC", "Microsoft YaHei", Arial, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(RANK_NAMES[rank], x + w * 0.07, y + h * 0.025);
    ctx.font = (fs * 0.88) + 'px Arial, sans-serif';
    ctx.fillText(SUIT_GLYPH[suit], x + w * 0.08, y + h * 0.025 + fs * 1.02);

    // 右下角：花色（小牌时不画免得糊）
    if (w >= 30) {
      ctx.save();
      ctx.translate(x + w * 0.93, y + h * 0.955);
      ctx.rotate(Math.PI);
      ctx.font = (fs * 0.78) + 'px Arial, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(SUIT_GLYPH[suit], 0, 0);
      ctx.restore();
    }

    // 中央大花色
    if (w >= 26) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = (w * 0.54) + 'px Arial, sans-serif';
      ctx.globalAlpha = (dim ? 0.38 : 1) * 0.88;
      ctx.fillText(SUIT_GLYPH[suit], x + w * 0.62, y + h * 0.68);
    }
    ctx.restore();
  }

  function drawStar(cx, cy, r, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const ang = -Math.PI / 2 + i * Math.PI / 5;
      const rad = i % 2 === 0 ? r : r * 0.45;
      const px = cx + Math.cos(ang) * rad;
      const py = cy + Math.sin(ang) * rad;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
  }

  /** 牌背：米黄木质底 + 菱形暗纹 + 双线内框 */
  function drawCardBack(x, y, w, h) {
    const r = Math.max(3, w * 0.10);
    ctx.save();

    ctx.fillStyle = 'rgba(0,0,0,0.34)';
    roundRect(ctx, x + w * 0.04, y + h * 0.035, w, h, r);
    ctx.fill();

    const g = ctx.createLinearGradient(x, y, x, y + h);
    g.addColorStop(0, '#f7ecd2');
    g.addColorStop(0.55, palette.back);
    g.addColorStop(1, '#d3b886');
    ctx.fillStyle = g;
    roundRect(ctx, x, y, w, h, r);
    ctx.fill();
    ctx.lineWidth = Math.max(0.9, w * 0.03);
    ctx.strokeStyle = palette.backEdge;
    ctx.stroke();

    // 菱形纹
    ctx.save();
    roundRect(ctx, x, y, w, h, r);
    ctx.clip();
    ctx.strokeStyle = 'rgba(150, 108, 52, 0.30)';
    ctx.lineWidth = Math.max(0.6, w * 0.012);
    const gap = Math.max(4, w * 0.26);
    for (let d = -h; d < w + h; d += gap) {
      ctx.beginPath();
      ctx.moveTo(x + d, y);
      ctx.lineTo(x + d + h, y + h);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x + d, y + h);
      ctx.lineTo(x + d + h, y);
      ctx.stroke();
    }
    ctx.restore();

    // 内框 + 中心小菱形
    const inset = Math.max(2, w * 0.11);
    ctx.lineWidth = Math.max(0.8, w * 0.017);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
    roundRect(ctx, x + inset, y + inset, w - inset * 2, h - inset * 2, r * 0.7);
    ctx.stroke();

    if (w >= 26) {
      const cx = x + w / 2, cy = y + h / 2, dr = w * 0.16;
      ctx.beginPath();
      ctx.moveTo(cx, cy - dr);
      ctx.lineTo(cx + dr, cy);
      ctx.lineTo(cx, cy + dr);
      ctx.lineTo(cx - dr, cy);
      ctx.closePath();
      ctx.fillStyle = 'rgba(150, 108, 52, 0.42)';
      ctx.fill();
    }
    ctx.restore();
  }

  // ── 位置计算 ─────────────────────────────────────────────────────

  function selfHandLayout() {
    const hand = view.hands[0];
    const n = hand.length;
    const g = geo;
    const left = g.selfAvatar.x + g.avW + Math.max(6, W * 0.008);
    const right = W - Math.max(6, W * 0.008);
    const avail = Math.max(g.cw, right - left);
    const step = n > 1 ? Math.min(g.cw * 0.76, (avail - g.cw) / (n - 1)) : 0;
    const total = g.cw + step * Math.max(0, n - 1);
    const x0 = left + Math.max(0, (avail - total) / 2);
    return { x0: x0, step: Math.max(0, step), n: n, hand: hand };
  }

  function playLayout(cx, cy, cards) {
    const g = geo;
    const n = cards.length;
    const step = Math.min(g.sw * 0.74, n > 1 ? (W * 0.42 - g.sw) / (n - 1) : 0);
    const total = g.sw + step * Math.max(0, n - 1);
    return {
      x0: cx - total / 2,
      y0: cy - g.sh / 2,
      step: Math.max(0, step),
      n: n
    };
  }

  // ── 绘制 ─────────────────────────────────────────────────────────

  function render() {
    if (!geo || W <= 0) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    if (woodTex) ctx.drawImage(woodTex, 0, 0, W, H);
    else { ctx.fillStyle = palette.wood; ctx.fillRect(0, 0, W, H); }

    drawBottomCards();
    drawSeatPlate(2);
    drawSeatPlate(1);
    drawSeatPlate(0);
    drawOpponentPile(2);
    drawOpponentPile(1);
    drawPlayArea(2, geo.leftPlay.cx, geo.leftPlay.cy);
    drawPlayArea(1, geo.rightPlay.cx, geo.rightPlay.cy);
    drawPlayArea(0, geo.selfPlay.cx, geo.selfPlay.cy);
    drawSelfHand();
    drawBubbles();

    canvas.setAttribute('aria-label', ariaText());
  }

  function ariaText() {
    if (view.phase === 'bidding') return '叫分阶段';
    const who = view.turn === 0 ? '轮到你出牌' : view.turn > 0 ? '等待 ' + (view.turn === 1 ? '右家' : '左家') + '出牌' : '对局尚未开始';
    return '你手中有 ' + view.handSizes[0] + ' 张牌，' + who;
  }

  function seatName(seat) {
    return seat === 0 ? '你' : seat === 1 ? '右' : '左';
  }

  function drawBottomCards() {
    const g = geo;
    const n = 3;
    const step = g.sw * 0.9;
    const total = g.sw + step * (n - 1);
    const x0 = g.bottom.cx - total / 2;
    const y0 = g.bottom.y;

    for (let i = 0; i < n; i++) {
      const x = x0 + i * step;
      if (view.bottomRevealed && view.bottom && view.bottom[i] !== undefined) {
        drawCardFace(x, y0, g.sw, g.sh, view.bottom[i]);
      } else {
        drawCardBack(x, y0, g.sw, g.sh);
      }
    }

    // 标签放左侧，避免顶部越界
    if (x0 > g.sw * 1.6) {
      ctx.save();
      ctx.font = '600 ' + Math.max(10, g.sw * 0.4) + 'px "PingFang SC", sans-serif';
      ctx.fillStyle = 'rgba(255, 232, 190, 0.66)';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText('底牌', x0 - g.sw * 0.32, y0 + g.sh / 2);
      ctx.restore();
    }
  }

  /** 席位头像框：头像 + 张数徽标 + 地主/农民徽章 */
  function drawSeatPlate(seat) {
    const g = geo;
    const pos = seat === 0 ? g.selfAvatar : seat === 2 ? g.leftAvatar : g.rightAvatar;
    const w = g.avW;
    const h = g.avH;
    const active = view.turn === seat && (view.phase === 'playing' || view.phase === 'bidding');
    const dimAll = view.winnerSeats && view.winnerSeats.indexOf(seat) < 0;

    ctx.save();
    if (dimAll) ctx.globalAlpha = 0.55;

    // 投影
    ctx.fillStyle = 'rgba(0,0,0,0.42)';
    roundRect(ctx, pos.x + 2, pos.y + 4, w, h, w * 0.2);
    ctx.fill();

    // 头像底
    const gd = ctx.createLinearGradient(pos.x, pos.y, pos.x + w * 0.4, pos.y + h);
    gd.addColorStop(0, seat === 0 ? '#4f7fa8' : seat === 1 ? '#a8634f' : '#6f5f96');
    gd.addColorStop(1, 'rgba(22, 14, 8, 0.92)');
    ctx.fillStyle = gd;
    roundRect(ctx, pos.x, pos.y, w, h, w * 0.2);
    ctx.fill();

    ctx.lineWidth = active ? 3 : 1.5;
    ctx.strokeStyle = active ? palette.gold : 'rgba(242, 201, 107, 0.42)';
    if (active) { ctx.shadowColor = palette.gold; ctx.shadowBlur = 14; }
    ctx.stroke();
    ctx.shadowBlur = 0;

    // 头像字
    ctx.fillStyle = '#fff8ea';
    ctx.font = '700 ' + (w * 0.46) + 'px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(seatName(seat), pos.x + w / 2, pos.y + h * 0.46);

    // 张数徽标（头像下方，深底金字）
    const pillH = Math.max(14, h * 0.28);
    const pw = Math.max(46, w * 0.92);
    const px = pos.x + (w - pw) / 2;
    const py = pos.y + h + Math.max(2, h * 0.06);
    ctx.fillStyle = 'rgba(14, 9, 4, 0.66)';
    roundRect(ctx, px, py, pw, pillH, pillH / 2);
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(242, 201, 107, 0.32)';
    ctx.stroke();
    ctx.fillStyle = palette.gold;
    ctx.font = '700 ' + Math.max(10, pillH * 0.6) + 'px "PingFang SC", sans-serif';
    ctx.fillText(view.handSizes[seat] + ' 张', px + pw / 2, py + pillH / 2 + 0.5);

    // 地主 / 农民徽章
    if (view.landlord >= 0) {
      const isLord = view.landlord === seat;
      const label = isLord ? '地主' : '农民';
      const fs = Math.max(9, w * 0.26);
      ctx.font = '700 ' + fs + 'px "PingFang SC", sans-serif';
      const tw = ctx.measureText(label).width + fs * 1.1;
      const th = Math.max(15, fs * 1.6);
      const bx = pos.x + w - tw * 0.62;
      const by = pos.y - th * 0.5;
      ctx.fillStyle = isLord ? palette.landlord : palette.farmer;
      roundRect(ctx, bx, by, tw, th, th / 2);
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.28)';
      ctx.stroke();
      ctx.fillStyle = '#1d1409';
      ctx.font = '700 ' + fs + 'px "PingFang SC", sans-serif';
      ctx.fillText(label, bx + tw / 2, by + th / 2 + 0.5);
    }
    ctx.restore();
  }

  /** 对家手牌：竖着叠起来的一摞牌背 */
  function drawOpponentPile(seat) {
    const g = geo;
    const n = Math.max(0, view.handSizes[seat]);
    if (!n) return;
    const pile = seat === 2 ? g.leftPile : g.rightPile;
    const maxH = H * 0.44;
    const dy = n > 1 ? Math.min(g.bh * 0.28, Math.max(1.5, (maxH - g.bh) / (n - 1))) : 0;
    for (let i = 0; i < n; i++) {
      drawCardBack(pile.x, pile.y + i * dy, g.bw, g.bh);
    }
  }

  function drawSelfHand() {
    const g = geo;
    const L = selfHandLayout();
    if (!L.n) {
      ctx.save();
      ctx.font = '600 ' + Math.max(12, g.sw * 0.5) + 'px "PingFang SC", sans-serif';
      ctx.fillStyle = 'rgba(255, 240, 210, 0.45)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('（已出完）', W / 2, g.selfY + g.ch * 0.5);
      ctx.restore();
      return;
    }
    const selected = new Set(view.selected);
    const hinted = new Set(view.hint);
    const dimAll = view.winnerSeats && view.winnerSeats.indexOf(0) < 0;

    for (let i = 0; i < L.n; i++) {
      const card = L.hand[i];
      const isSel = selected.has(card);
      const y = g.selfY - (isSel ? g.selfRaise : 0);
      const x = L.x0 + i * L.step;
      drawCardFace(x, y, g.cw, g.ch, card, dimAll && !isSel);

      if (hinted.has(card) && !isSel) {
        ctx.save();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = palette.ring;
        roundRect(ctx, x - 1, y - 1, g.cw + 2, g.ch + 2, Math.max(4, g.cw * 0.1));
        ctx.stroke();
        ctx.restore();
      }
      if (isSel) {
        ctx.save();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = '#7CFC9B';
        roundRect(ctx, x - 1, y - 1, g.cw + 2, g.ch + 2, Math.max(4, g.cw * 0.1));
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  function drawPlayArea(seat, cx, cy) {
    const cards = view.lastPlays[seat];
    const g = geo;

    if (!cards || !cards.length) return;
    const L = playLayout(cx, cy, cards);
    const dim = view.winnerSeats && view.winnerSeats.indexOf(seat) < 0;
    for (let i = 0; i < cards.length; i++) {
      drawCardFace(L.x0 + i * L.step, L.y0, g.sw, g.sh, cards[i], dim);
    }

    // 牌型小标签
    ctx.save();
    ctx.font = '600 ' + Math.max(10, g.sw * 0.36) + 'px "PingFang SC", sans-serif';
    ctx.fillStyle = 'rgba(255, 236, 196, 0.8)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(countsLabel(countsOf(cards)), cx, L.y0 + g.sh + 4);
    ctx.restore();
  }

  // ── 气泡 ─────────────────────────────────────────────────────────

  function bubbleAnchor(seat) {
    const g = geo;
    if (seat === 0) return { x: W / 2, y: g.selfPlay.cy + g.sh * 0.55 };
    if (seat === 1) return { x: g.rightPlay.cx, y: g.rightPlay.cy + g.sh * 0.55 };
    return { x: g.leftPlay.cx, y: g.leftPlay.cy + g.sh * 0.55 };
  }

  function drawBubble(seat, text, cls, below) {
    const g = geo;
    const a = bubbleAnchor(seat);
    const y = a.y + (below ? 0 : -g.sh * 0.15 - 26);
    ctx.save();
    ctx.font = '600 ' + Math.max(11, g.sw * 0.44) + 'px "PingFang SC", sans-serif';
    const tw = ctx.measureText(text).width + 22;
    const th = Math.max(22, g.sw * 0.8);
    const x = a.x - tw / 2;

    ctx.fillStyle = cls === 'pass' ? 'rgba(46, 32, 18, 0.92)' : palette.bubble;
    roundRect(ctx, x, y, tw, th, th / 2);
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = cls === 'pass' ? 'rgba(226, 194, 140, 0.55)'
      : cls === 'lord' ? 'rgba(224,162,58,0.75)'
      : cls === 'thinking' ? 'rgba(120,199,255,0.75)'
      : 'rgba(242, 201, 107, 0.35)';
    ctx.stroke();

    ctx.fillStyle = cls === 'pass' ? '#e2c28c'
      : cls === 'lord' ? '#f0c375'
      : cls === 'thinking' ? '#9fd4ff'
      : palette.text;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, a.x, y + th / 2 + 0.5);
    ctx.restore();
  }

  function drawBubbles() {
    for (let s = 0; s < 3; s++) {
      const b = view.bubbles[s];
      if (b) drawBubble(s, b.text, b.cls, true);
    }
  }

  // ── 事件 ─────────────────────────────────────────────────────────

  function cardAt(x, y) {
    const g = geo;
    const L = selfHandLayout();
    if (!L.n) return -1;
    // 从最后一张往前找（后画的在上层）
    for (let i = L.n - 1; i >= 0; i--) {
      const card = L.hand[i];
      const sel = view.selected.indexOf(card) >= 0;
      const cx = L.x0 + i * L.step;
      const cy = g.selfY - (sel ? g.selfRaise : 0);
      if (x >= cx && x <= cx + g.cw && y >= cy && y <= cy + g.ch) return card;
    }
    return -1;
  }

  canvas.addEventListener('click', function (ev) {
    if (!view.interactive) return;
    const rect = canvas.getBoundingClientRect();
    const card = cardAt(ev.clientX - rect.left, ev.clientY - rect.top);
    if (card < 0) return;
    if (handlers.canClickCard && !handlers.canClickCard(card)) return;
    handlers.onCardClick(card);
  });

  canvas.addEventListener('mousemove', function (ev) {
    if (!view.interactive) return;
    const rect = canvas.getBoundingClientRect();
    const card = cardAt(ev.clientX - rect.left, ev.clientY - rect.top);
    canvas.parentElement.classList.toggle('interactive', card >= 0);
  });

  // ── 对外 API ─────────────────────────────────────────────────────

  const ro = new ResizeObserver(resize);
  ro.observe(canvas);

  return {
    setState(next) {
      Object.assign(view, next);
      render();
    },
    setSelection(cards) {
      view.selected = cards.slice();
      render();
    },
    setHint(cards) {
      view.hint = cards ? cards.slice() : [];
      render();
    },
    redraw: render
  };
}
