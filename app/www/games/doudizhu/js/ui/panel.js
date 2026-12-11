/**
 * panel.js - 侧边栏视图（对局信息 / AI 决策记录 / 记牌器 / 引擎参数）
 *
 * 纯渲染模块：所有内容都由 app.js 推进来，自己不持任何对局状态。
 *
 * @license MIT
 */

import { RANK_NAMES, RANK_COUNT, TOTAL_OF_RANK, SEAT_NAMES } from '../rules.js';
import Difficulty from '../difficulty.js';

const $ = (id) => document.getElementById(id);

const PHASE_NAMES = { idle: '未开始', bidding: '叫分中', playing: '出牌中', over: '已结束' };

function fmtInt(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  return n.toLocaleString('en-US');
}

/** 座位显示名 + 身份 */
function seatLabel(seat, landlord) {
  const name = SEAT_NAMES[seat] || '—';
  if (landlord < 0) return name;
  return name + (seat === landlord ? '·地主' : '·农民');
}

/** 重置全部面板（新对局时调用） */
export function reset() {
  $('ai-stats-body').innerHTML = '';
  $('stats-empty').classList.remove('hide');
  setCurrent('AI 就绪。');
  renderCounter(new Array(RANK_COUNT).fill(0));
}

/** 对局信息区 */
export function setInfo({ level, phase, turn, landlord, handsBefore, multiplier }) {
  const def = level ? Difficulty.getLevel(level) : null;
  $('info-level').textContent = def ? `Lv.${def.level} ${def.label}` : '—';
  $('info-phase').textContent = PHASE_NAMES[phase] || '—';
  $('info-landlord').textContent = landlord >= 0 ? seatLabel(landlord, landlord) : '未定';
  $('info-turn').textContent = turn >= 0 ? seatLabel(turn, landlord) : '—';
  $('info-hands').textContent = handsBefore === undefined || handsBefore === null
    ? '—' : handsBefore + ' 手';
  $('info-mult').textContent = multiplier !== undefined ? '×' + multiplier : '—';
}

/** 顶栏倍数徽章 */
export function setMultiplier(m) {
  const el = $('badge-mult');
  if (!el) return;
  el.textContent = '×' + m;
  el.classList.remove('bump');
  void el.offsetWidth;
  el.classList.add('bump');
}

/** 顶栏难度徽章 */
export function setLevelBadge(level) {
  const el = $('badge-level');
  if (!el) return;
  const def = Difficulty.getLevel(level);
  el.textContent = `Lv.${def.level} ${def.label}`;
}

/**
 * 追加一行决策记录。
 * entry: { seat, source:'human'|'ai'|'ai-sub'|'fallback'|'pass', cards, typeName,
 *          handsBefore, handsAfter, timeMs, bomb, endgame, remembered }
 * source='fallback' 表示引擎没给结果、由规则层兜底出的一手，会如实标注「兜底」。
 */
export function addMoveRow(entry) {
  const body = $('ai-stats-body');
  const empty = $('stats-empty');
  if (empty) empty.classList.add('hide');

  const no = body.children.length + 1;
  const isHuman = entry.source === 'human';
  const srcText = entry.source === 'pass' ? '不出'
    : isHuman ? '玩家'
    : entry.source === 'ai-sub' ? 'AI·次优'
    : entry.source === 'fallback' ? 'AI·兜底' : 'AI';

  const tr = document.createElement('tr');
  if (entry.source === 'ai-sub') tr.className = 'suboptimal';

  const flags = [];
  if (entry.bomb) flags.push('<span class="flag bomb">炸弹</span>');
  if (entry.endgame) flags.push('<span class="flag end">残局</span>');
  if (entry.remembered) flags.push('<span class="flag mem">记牌</span>');
  if (entry.source === 'ai-sub') flags.push('<span class="flag warn">次优</span>');
  if (entry.source === 'fallback') flags.push('<span class="flag warn">兜底</span>');

  const handsCell = (entry.handsBefore !== undefined && entry.handsAfter !== undefined)
    ? `${entry.handsBefore} → ${entry.handsAfter}`
    : '—';

  tr.innerHTML =
    `<td>${no}</td>` +
    `<td>${seatLabel(entry.seat, entry.landlord)}</td>` +
    `<td class="mv ${isHuman ? 'source-human' : 'source-ai'}">${entry.summary || '—'}</td>` +
    `<td>${entry.typeName || '—'}</td>` +
    `<td>${handsCell}</td>` +
    `<td>${entry.timeMs !== undefined && entry.timeMs !== null ? entry.timeMs + 'ms' : '—'}</td>` +
    `<td>${flags.join('') || '—'}</td>`;
  body.appendChild(tr);

  const scroll = body.closest('.table-scroll');
  if (scroll) scroll.scrollTop = scroll.scrollHeight;
}

/** 底部实时状态栏 */
export function setCurrent(text, busy) {
  const el = $('ai-current');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('busy', !!busy);
}

/** 记牌器：由已出牌统计剩余（不含任何隐藏信息） */
export function renderCounter(playedCounts) {
  const grid = $('counter-grid');
  if (!grid) return;
  if (!grid.children.length) {
    for (let r = RANK_COUNT - 1; r >= 0; r--) {
      const cell = document.createElement('div');
      cell.className = 'counter-cell';
      cell.dataset.rank = String(r);
      cell.innerHTML = `<span class="rk">${RANK_NAMES[r]}</span><span class="num">—</span>`;
      grid.appendChild(cell);
    }
  }
  for (let r = 0; r < RANK_COUNT; r++) {
    const cell = grid.querySelector(`[data-rank="${r}"]`);
    if (!cell) continue;
    const played = playedCounts ? (playedCounts[r] || 0) : 0;
    const left = TOTAL_OF_RANK[r] - played;
    cell.querySelector('.num').textContent = left;
    cell.classList.toggle('empty', left <= 0);
  }
}

/** 引擎参数卡：如实展示当前档位生效的开关 */
export function setEngineFacts(level) {
  const def = Difficulty.getLevel(level);
  const on = (v) => v ? '<span class="ok">开</span>' : '<span class="off">关</span>';
  $('engine-facts').innerHTML =
    `算法：拆牌手数 DP + 记牌推断 + 残局求解<br>` +
    `档位：<span class="ok">Lv.${def.level} ${def.label}</span><br>` +
    `翅膀枚举：${def.wingChoices} 种 · 记牌：${on(def.remember)}<br>` +
    `队友配合：${on(def.teamwork)} · 残局求解：${on(def.endgame)}<br>` +
    `采样温度：${def.temperature > 0 ? Math.round(def.temperature / Difficulty.HAND_UNIT * 100) / 100 + ' 手' : '无（永远首选）'}<br>` +
    `失误率：${def.blunder > 0 ? Math.round(def.blunder * 100) + '%' : '无'}`;
}

/** 叫分/出牌控件的显示切换 */
export function setControlPhase(phase, isHumanTurn, canPass) {
  const bid = $('bid-controls');
  const playc = $('play-controls');
  if (bid) bid.classList.toggle('hide', !(phase === 'bidding' && isHumanTurn));
  if (playc) playc.classList.toggle('hide', !(phase === 'playing' && isHumanTurn));
  const passbtn = $('passbtn');
  if (passbtn) passbtn.disabled = !canPass;
  const hintbtn = $('hintbtn');
  if (hintbtn) hintbtn.disabled = false;
}
