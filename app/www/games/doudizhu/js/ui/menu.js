/**
 * menu.js - 多级菜单遮罩与结算浮层
 *
 * 菜单流（在牌桌遮罩里翻页）：
 *   主菜单 ──开始游戏──▶ 难度选择 ──开始对局──▶ 回调
 *                 └─说明──▶ 帮助页
 *
 * 难度按钮从 Difficulty.LEVELS 动态生成，不硬编码文案；
 * 选择记在 localStorage，下次打开默认停在上次档位。
 *
 * @license MIT
 */

import Difficulty from '../difficulty.js';

const LEVEL_KEY = 'doudizhu-level';

const $ = (id) => document.getElementById(id);

function show(el) { if (el) el.classList.remove('hide'); }
function hide(el) { if (el) el.classList.add('hide'); }

let selectedLevel = Difficulty.DEFAULT_LEVEL;

/**
 * 初始化菜单。
 * @param {{ onStart:function({level:number}):void }} cb
 */
export function initMenu(cb) {
  const pages = {
    main: $('menu-main'),
    level: $('menu-level'),
    help: $('menu-help')
  };

  const picker = $('level-picker');
  const desc = $('level-desc');

  selectedLevel = loadLevel();

  Difficulty.LEVELS.forEach(function (def) {
    const btn = document.createElement('button');
    btn.className = 'level-btn';
    btn.textContent = def.level + ' · ' + def.label;
    btn.dataset.level = String(def.level);
    btn.addEventListener('click', function () {
      selectedLevel = def.level;
      refreshPicker();
    });
    picker.appendChild(btn);
  });

  function refreshPicker() {
    picker.querySelectorAll('.level-btn').forEach(function (b) {
      b.classList.toggle('active', Number(b.dataset.level) === selectedLevel);
    });
    desc.textContent = Difficulty.getLevel(selectedLevel).desc;
  }
  refreshPicker();

  function loadLevel() {
    let v = NaN;
    try { v = Number(localStorage.getItem(LEVEL_KEY)); } catch (err) { /* 忽略 */ }
    return Difficulty.LEVELS.some(function (l) { return l.level === v; }) ? v : Difficulty.DEFAULT_LEVEL;
  }

  function saveLevel() {
    try { localStorage.setItem(LEVEL_KEY, String(selectedLevel)); } catch (err) { /* 忽略 */ }
  }

  function goto(name) {
    Object.keys(pages).forEach(function (k) { hide(pages[k]); });
    show(pages[name]);
  }

  $('startbtn').addEventListener('click', function () { goto('level'); });
  $('helpbtn').addEventListener('click', function () { goto('help'); });

  $('levelstart').addEventListener('click', function () {
    saveLevel();
    hideOverlay();
    cb.onStart({ level: selectedLevel });
  });

  document.querySelectorAll('.returnbtn').forEach(function (btn) {
    btn.addEventListener('click', function () { goto(btn.dataset.back || 'main'); });
  });

  $('summary-restart').addEventListener('click', function () {
    hide($('game-summary'));
    cb.onStart({ level: selectedLevel });
  });
  $('summary-close').addEventListener('click', function () { hide($('game-summary')); });
}

/** 隐藏牌桌遮罩（开局） */
export function hideOverlay() {
  hide($('board-options'));
}

/** 显示牌桌遮罩（回菜单） */
export function showOverlay() {
  hide($('menu-level'));
  hide($('menu-help'));
  show($('menu-main'));
  show($('board-options'));
}

/**
 * 弹出结算浮层。
 * @param {{title:string, text:string}} content
 */
export function showSummary(content) {
  $('game-summary-title').textContent = content.title;
  $('game-summary-text').innerHTML = content.text;
  show($('game-summary'));
}

export function hideSummary() {
  hide($('game-summary'));
}

export function currentLevel() {
  return selectedLevel;
}

/** 通用 toast */
let toastTimer = null;
export function showToast(text) {
  const el = $('toast');
  if (!el) return;
  el.textContent = text;
  el.classList.remove('hide');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { el.classList.add('hide'); }, 2600);
}
