/**
 * app.js - 主控（装配牌桌、裁判、AI；对局流程）
 *
 * 全应用唯一的调度中心：谁该叫分、谁该出牌、出完判什么、什么时候轮到 AI，
 * 都在这里。牌桌/面板/菜单三个视图模块只负责渲染，规则全交给 rules.js，
 * 难度档位与采样全交给 difficulty.js，AI 计算全在 ai/engine.js（Worker 里）。
 *
 * ── 关键设计：AI 的出牌也要过 rules.play 校验 ────────────────────────
 *
 * AI 生成的候选理论上一定合法，但本应用仍然让它走和玩家完全相同的
 * rules.play() 路径。这样「规则只有一处实现」是**结构上保证**的，
 * 而不是靠两边的实现恰好一致。
 *
 * ── generation 机制 ──────────────────────────────────────────────────
 *
 * 每次重开/回菜单都 +1。AI 结果回来时先对 generation，过期的直接丢弃——
 * 玩家重开时在途的旧决策不会污染新局面。
 *
 * @license MIT
 */

import * as rules from './rules.js';
import Difficulty from './difficulty.js';
import Bridge from './ai/bridge.js';
import { createTable } from './ui/table.js';
import * as panel from './ui/panel.js';
import * as menu from './ui/menu.js';

const HUMAN = 0;
const { SEAT_NAMES, countsOf, countsLabel, minHands } = rules;

const $ = (id) => document.getElementById(id);

let game = rules.createGame();
let table = null;

const state = {
  level: Difficulty.DEFAULT_LEVEL,
  generation: 0,
  thinking: false,
  started: false,
  selected: [],
  hintList: [],
  hintIndex: 0,
  plays: [null, null, null],      // 每家最新的出牌（牌面数组）
  bubbles: [null, null, null],    // {text, cls}
  timer: null
};

// ── 小工具 ───────────────────────────────────────────────────────────

function clearTimer() {
  if (state.timer) { clearTimeout(state.timer); state.timer = null; }
}

function isHumanTurn() {
  if (game.over || !state.started) return false;
  if (game.phase === 'bidding') return game.bidTurn === HUMAN;
  if (game.phase === 'playing') return game.turn === HUMAN && !state.thinking;
  return false;
}

function canHumanSelect() {
  return game.phase === 'playing' && !game.over && game.turn === HUMAN && !state.thinking;
}

function setBubble(seat, text, cls) {
  state.bubbles[seat] = text ? { text: text, cls: cls || '' } : null;
}

function clearBubbles() {
  state.bubbles = [null, null, null];
}

/** 某个座位自己的最少手数（别拿玩家的手数冒充 AI 的） */
function handsLeft(seat) {
  return minHands(countsOf(game.hands[seat]));
}

function myHandsLeft() {
  return handsLeft(HUMAN);
}

// ── 刷新视图 ─────────────────────────────────────────────────────────

function refresh() {
  if (!table) return;

  const winnerSeats = game.over
    ? (game.landlordWin ? [game.landlord] : [0, 1, 2].filter((s) => s !== game.landlord))
    : null;

  table.setState({
    hands: [game.hands[0], [], []],
    handSizes: [game.hands[0].length, game.hands[1].length, game.hands[2].length],
    bottom: game.bottom,
    bottomRevealed: game.landlord >= 0,
    landlord: game.landlord,
    turn: game.over ? -1 : (game.phase === 'bidding' ? game.bidTurn : game.turn),
    phase: game.phase,
    lastPlays: state.plays,
    bubbles: state.bubbles,
    selected: state.selected,
    hint: [],
    winnerSeats: winnerSeats,
    interactive: canHumanSelect()
  });
  table.setSelection(state.selected);

  document.getElementById('table-stage').classList.toggle('thinking', state.thinking);

  panel.setInfo({
    level: state.level,
    phase: game.phase,
    turn: game.over ? -1 : (game.phase === 'bidding' ? game.bidTurn : game.turn),
    landlord: game.landlord,
    handsBefore: myHandsLeft(),
    multiplier: game.multiplier
  });
  panel.setControlPhase(game.phase, isHumanTurn(), !!game.lastPlay);
  panel.renderCounter(game.playedCounts);
  updateBidButtons();
}

function updateBidButtons() {
  const cur = game.highestBid;
  for (let i = 1; i <= 3; i++) {
    const b = $('bid' + i);
    if (b) b.disabled = i <= cur;
  }
}

// ── 开局 ─────────────────────────────────────────────────────────────

function startGame(opts) {
  state.generation += 1;
  clearTimer();
  Bridge.cancel();

  state.level = (opts && opts.level) || menu.currentLevel() || Difficulty.DEFAULT_LEVEL;
  state.thinking = false;
  state.started = true;
  state.selected = [];
  state.hintList = [];
  state.hintIndex = 0;
  state.plays = [null, null, null];
  clearBubbles();

  game = rules.createGame();
  rules.deal(game);

  panel.reset();
  panel.setLevelBadge(state.level);
  panel.setEngineFacts(state.level);
  panel.setMultiplier(game.multiplier);
  menu.hideSummary();
  menu.hideOverlay();
  panel.setCurrent('开始叫分。');
  refresh();
  scheduleBidding();
}

// ── 叫分阶段 ─────────────────────────────────────────────────────────

function scheduleBidding() {
  if (game.phase !== 'bidding') return;
  const seat = game.bidTurn;
  if (seat === HUMAN) { refresh(); return; }

  state.thinking = true;
  setBubble(seat, '思考中…', 'thinking');
  refresh();

  state.timer = setTimeout(function () {
    state.timer = null;
    if (game.phase !== 'bidding') return;
    state.thinking = false;
    setBubble(seat, null);
    applyBid(seat, aiBidScore(game.hands[seat]));
  }, 460);
}

/** AI 叫分：按大牌数量估分（与右侧农民是否配合无关，纯牌力） */
function aiBidScore(hand) {
  const c = countsOf(hand);
  const pts = (c[12] || 0) * 2 + (c[13] ? 1 : 0) * 3 + (c[14] ? 1 : 0) * 3 + (c[11] || 0);
  let score = 0;
  if (pts >= 10) score = 3;
  else if (pts >= 7) score = 2;
  else if (pts >= 5) score = 1;
  // 低难度叫分更随意一点（但不越过 3 分立即结束的规则）
  const def = Difficulty.getLevel(state.level);
  if (def.blunder > 0 && Math.random() < def.blunder * 0.6) {
    score = Math.max(0, score - 1);
  }
  return score;
}

function applyBid(seat, score) {
  // 规则只允许「不叫」或「叫得比当前最高分更高」。AI 只看自己牌力，可能算出
  // 一个已经被人叫过的分（例如当前最高 2 分、它也估 2 分）；直接交给 nextBid
  // 会被判非法，而这里的兜底是重排一次 → 同一个非法分 → 死循环。所以先把
  // 「不高于当前最高分」的意图统一归成「不叫」。
  if (score !== 0 && score <= game.highestBid) score = 0;

  const res = rules.nextBid(game, seat, score);
  if (!res.legal) { scheduleBidding(); return; }

  setBubble(seat, score === 0 ? '不叫' : score + ' 分', score > 0 ? 'lord' : 'pass');
  panel.setCurrent(seatName(seat) + (score === 0 ? ' 不叫。' : ' 叫 ' + score + ' 分。'));
  refresh();

  if (res.redeal) {
    menu.showToast('三家都不叫，重新发牌');
    clearBubbles();
    refresh();
    state.timer = setTimeout(function () { state.timer = null; scheduleBidding(); }, 700);
    return;
  }
  if (res.done) {
    state.timer = setTimeout(function () { state.timer = null; beginPlaying(); }, 620);
    return;
  }
  state.timer = setTimeout(function () { state.timer = null; scheduleBidding(); }, 380);
}

function seatName(seat) {
  return SEAT_NAMES[seat] || '？';
}

// ── 出牌阶段 ─────────────────────────────────────────────────────────

function beginPlaying() {
  rules.startPlay(game);
  clearBubbles();
  state.plays = [null, null, null];
  panel.setMultiplier(game.multiplier);
  panel.setCurrent('地主是 ' + seatName(game.landlord) + '，' + seatName(game.turn) + ' 先出。');
  menu.showToast('地主：' + seatName(game.landlord) + '（底牌已翻开）');
  refresh();
  maybeAiTurn();
}

function maybeAiTurn() {
  if (game.phase !== 'playing' || game.over) { refresh(); return; }
  if (game.turn === HUMAN) { refresh(); return; }
  aiAct();
}

function aiAct() {
  const seat = game.turn;
  const gen = state.generation;
  state.thinking = true;
  setBubble(seat, '思考中…', 'thinking');
  refresh();

  const payload = {
    level: state.level,
    hand: game.hands[seat].slice(),
    lastPlay: game.lastPlay
      ? { seat: game.lastPlay.seat, type: game.lastPlay.type, rank: game.lastPlay.rank, len: game.lastPlay.len }
      : null,
    ctx: rules.aiContext(game, seat)
  };

  Bridge.decide(payload).then(function (res) {
    if (gen !== state.generation) return;      // 过期结果：丢弃
    state.thinking = false;
    setBubble(seat, null);
    if (!res) {
      menu.showToast('AI 无应答，已用兜底出牌继续。');
      fallbackAct(seat, gen);
      return;
    }
    const pick = Difficulty.pickMove(res.candidates, state.level);
    if (!pick) { fallbackAct(seat, gen); return; }

    let cards = pick.cards;
    // 保险：AI 不可能在领出时选择不出，真出现则改出最小的一手
    if (!cards && !game.lastPlay) {
      const fallback = res.candidates.find(function (c) { return c.cards && c.cards.length; });
      cards = fallback ? fallback.cards : null;
    }

    const meta = (pick.candidate && pick.candidate.meta) || {};
    if (!cards) {
      commitPass(seat, meta, res);
    } else {
      commitPlay(seat, cards, {
        source: pick.suboptimal ? 'ai-sub' : 'ai',
        typeName: pick.candidate ? pick.candidate.meta.typeName : '',
        handsBefore: res.info.handsBefore,
        handsAfter: meta.handsAfter,
        timeMs: res.elapsedMs,
        bomb: !!meta.bomb,
        endgame: !!meta.endgame,
        remembered: !!meta.remembered
      });
    }
  }).catch(function (err) {
    if (gen !== state.generation) return;
    state.thinking = false;
    menu.showToast('AI 调用失败：' + err.message + '（已用兜底出牌继续）');
    fallbackAct(seat, gen);
  });
}

/**
 * 兜底出牌：AI 没给出结果（Worker 未加载 / 报错 / 候选为空）时，用规则层
 * 生成的最省牌的一手把对局推下去，绝不让 AI 的回合卡死。侧栏把它标成
 * 「AI·兜底」，不冒充引擎的决策。
 */
function fallbackAct(seat, gen) {
  if (gen !== undefined && gen !== state.generation) return;
  if (game.phase !== 'playing' || game.over) { refresh(); return; }
  state.thinking = false;

  const moves = rules.generateMoves(game.hands[seat], game.lastPlay, {});
  if (!moves.length) { commitPass(seat); return; }

  const pick = moves.slice().sort(function (a, b) {
    return a.cards.length - b.cards.length || a.rank - b.rank;
  })[0];

  // 手数如实算：出牌前 → 出牌后
  const before = handsLeft(seat);
  const rest = countsOf(game.hands[seat]);
  const give = countsOf(pick.cards);
  for (let r = 0; r < rules.RANK_COUNT; r++) rest[r] -= give[r];

  commitPlay(seat, pick.cards, {
    source: 'fallback',
    typeName: rules.TYPE_NAMES[pick.type] || '',
    handsBefore: before,
    handsAfter: minHands(rest)
  });
}

// ── 落地一手牌 / 一次不出 ────────────────────────────────────────────

function commitPlay(seat, cards, entry) {
  const leading = !game.lastPlay;
  const res = rules.play(game, seat, cards);
  if (!res.legal) {
    panel.setCurrent('AI 出的牌不合法（' + res.reason + '），本轮按「不出」处理。');
    commitPass(seat);
    return;
  }

  if (leading) { state.plays = [null, null, null]; clearBubbles(); }   // 新一轮，清空三家出牌区
  state.plays[seat] = cards.slice();
  state.bubbles[seat] = null;

  panel.addMoveRow(Object.assign({
    seat: seat,
    landlord: game.landlord,
    summary: countsLabel(countsOf(cards))
  }, entry || {}));

  if (game.multiplier !== undefined) panel.setMultiplier(game.multiplier);
  refresh();

  if (game.over) { finishGame(); return; }
  panel.setCurrent(seatName(seat) + ' 出了 ' + countsLabel(countsOf(cards)) + '。');
  scheduleNext();
}

function commitPass(seat, meta, res) {
  // 手数取**该座位自己**的牌；引擎的 meta 只有 handsAfter，缺 before 时不能用玩家的
  const before = meta && meta.handsBefore !== undefined ? meta.handsBefore : handsLeft(seat);
  const after = meta && meta.handsAfter !== undefined ? meta.handsAfter : before;

  const r = rules.pass(game, seat);
  if (!r.legal) {
    // 领出时不能过 → 兜底出一手最省牌的
    const moves = rules.generateMoves(game.hands[seat], null, {});
    if (!moves.length) return;
    const cand = moves.slice().sort(function (a, b) {
      return a.cards.length - b.cards.length || a.rank - b.rank;
    })[0];
    commitPlay(seat, cand.cards, {
      source: 'fallback',
      typeName: rules.TYPE_NAMES[cand.type] || ''
    });
    return;
  }

  // 两家连过 → 新一轮，桌面上的旧牌与气泡都该清掉
  if (!game.lastPlay) { state.plays = [null, null, null]; clearBubbles(); }

  state.bubbles[seat] = { text: '不出', cls: 'pass' };
  panel.addMoveRow({
    seat: seat,
    landlord: game.landlord,
    source: 'pass',
    summary: '不出',
    typeName: '不出',
    handsBefore: before,
    handsAfter: after,
    timeMs: res ? res.elapsedMs : null
  });
  refresh();
  panel.setCurrent(seatName(seat) + ' 不出。');
  scheduleNext();
}

function scheduleNext() {
  clearTimer();
  state.timer = setTimeout(function () {
    state.timer = null;
    maybeAiTurn();
  }, game.turn === HUMAN ? 0 : 620);
}

// ── 玩家的操作 ───────────────────────────────────────────────────────

function onCardClick(card) {
  if (!canHumanSelect()) return;
  const i = state.selected.indexOf(card);
  if (i >= 0) state.selected.splice(i, 1);
  else state.selected.push(card);
  state.hintList = [];
  table.setSelection(state.selected);
  refresh();
}

function submitPlay() {
  if (!isHumanTurn() || game.phase !== 'playing') return;
  if (!state.selected.length) { menu.showToast('请先选择要出的牌'); return; }

  const cards = state.selected.slice();
  const wasLeading = !game.lastPlay;
  const beforeCounts = countsOf(game.hands[HUMAN]);

  const res = rules.play(game, HUMAN, cards);
  if (!res.legal) { menu.showToast(res.reason); return; }

  state.selected = [];
  state.hintList = [];
  state.hintIndex = 0;
  if (wasLeading) { state.plays = [null, null, null]; clearBubbles(); }
  state.plays[HUMAN] = cards;

  const cls = rules.classify(cards);
  panel.addMoveRow({
    seat: HUMAN,
    landlord: game.landlord,
    source: 'human',
    summary: countsLabel(countsOf(cards)),
    typeName: cls ? rules.TYPE_NAMES[cls.type] : '',
    handsBefore: minHands(beforeCounts),
    handsAfter: minHands(countsOf(game.hands[HUMAN])),
    timeMs: null
  });
  panel.setMultiplier(game.multiplier);
  refresh();

  if (game.over) { finishGame(); return; }
  panel.setCurrent('你 出了 ' + countsLabel(countsOf(cards)) + '。');
  scheduleNext();
}

function submitPass() {
  if (!isHumanTurn() || game.phase !== 'playing') return;
  if (!game.lastPlay) { menu.showToast('你是领出方，必须出牌'); return; }
  const r = rules.pass(game, HUMAN);
  if (!r.legal) { menu.showToast(r.reason); return; }

  state.selected = [];
  state.hintList = [];
  state.bubbles[HUMAN] = { text: '不出', cls: 'pass' };
  panel.addMoveRow({
    seat: HUMAN,
    landlord: game.landlord,
    source: 'pass',
    summary: '不出',
    typeName: '不出',
    handsBefore: myHandsLeft(),
    handsAfter: myHandsLeft(),
    timeMs: null
  });
  refresh();
  panel.setCurrent('你 不出。');
  scheduleNext();
}

function doHint() {
  if (!isHumanTurn() || game.phase !== 'playing') return;

  if (!state.hintList.length) {
    const moves = rules.generateMoves(game.hands[HUMAN], game.lastPlay, { wingChoices: 2 });
    const list = moves.slice().sort(function (a, b) {
      if (a.cards.length !== b.cards.length) return a.cards.length - b.cards.length;
      return a.rank - b.rank;
    }).map(function (m) { return m.cards; });
    if (game.lastPlay) list.push(null);      // 最后一档给「不出」
    if (!list.length) { menu.showToast('没有能压过的牌'); return; }
    state.hintList = list;
    state.hintIndex = 0;
  } else {
    state.hintIndex = (state.hintIndex + 1) % state.hintList.length;
  }

  const pick = state.hintList[state.hintIndex];
  state.selected = pick ? pick.slice() : [];
  refresh();
  if (!pick) menu.showToast('提示：这一轮可以选择「不出」');
}

function clearSelection() {
  state.selected = [];
  state.hintList = [];
  refresh();
}

// ── 终局 ─────────────────────────────────────────────────────────────

function finishGame() {
  clearTimer();
  state.thinking = false;
  refresh();

  const settle = rules.settle(game);
  const my = settle[HUMAN];
  const win = my > 0;
  const lord = seatName(game.landlord);
  const detail = [];

  detail.push('地主：<strong>' + lord + '</strong>' +
    (game.landlordWin ? ' · 地主胜' : ' · 农民胜'));
  detail.push('倍数：<strong>×' + game.multiplier + '</strong>' +
    (game.bombCount ? '（炸弹/火箭 ' + game.bombCount + ' 个）' : ''));
  const farmers = [0, 1, 2].filter(function (s) { return s !== game.landlord; });
  if (game.landlordWin && farmers.every(function (s) { return game.playCount[s] === 0; })) {
    detail.push('春天！农民一张没出，倍数翻倍');
  }
  if (!game.landlordWin && game.playCount[game.landlord] <= 1) {
    detail.push('反春天！地主只出了一手，倍数翻倍');
  }
  detail.push('你的得分：<span class="' + (win ? 'win' : 'lose') + '">' +
    (my > 0 ? '+' : '') + my + '</span>' +
    '（你' + (HUMAN === game.landlord ? '是地主' : '是农民') + '）');

  menu.showSummary({
    title: win ? '你赢了' : '你输了',
    text: detail.join('<br>')
  });
  panel.setCurrent(game.landlordWin ? '地主获胜。' : '农民获胜。');
}

// ── 装配 ─────────────────────────────────────────────────────────────

function init() {
  table = createTable($('table'), {
    onCardClick: onCardClick,
    canClickCard: function () { return canHumanSelect(); }
  });

  menu.initMenu({
    onStart: function (opts) { startGame(opts); }
  });

  $('playbtn').addEventListener('click', submitPlay);
  $('passbtn').addEventListener('click', submitPass);
  $('hintbtn').addEventListener('click', doHint);
  $('clearbtn').addEventListener('click', clearSelection);
  $('restartbtn').addEventListener('click', function () {
    startGame({ level: state.level });
  });
  $('menubtn').addEventListener('click', function () {
    state.generation += 1;
    clearTimer();
    Bridge.cancel();
    state.started = false;
    state.thinking = false;
    menu.hideSummary();
    menu.showOverlay();
    refresh();
  });

  $('bid0').addEventListener('click', function () { humanBid(0); });
  $('bid1').addEventListener('click', function () { humanBid(1); });
  $('bid2').addEventListener('click', function () { humanBid(2); });
  $('bid3').addEventListener('click', function () { humanBid(3); });

  panel.renderCounter(new Array(rules.RANK_COUNT).fill(0));
  panel.setEngineFacts(Difficulty.DEFAULT_LEVEL);
  panel.setLevelBadge(Difficulty.DEFAULT_LEVEL);
  refresh();

  Bridge.load().then(function () {
    if (!state.started) panel.setCurrent('引擎就绪，选个难度开局。');
  }).catch(function (err) {
    panel.setCurrent('AI 加载失败：' + err.message + '（将用兜底出牌）');
  });
}

function humanBid(score) {
  if (game.phase !== 'bidding' || game.bidTurn !== HUMAN) return;
  applyBid(HUMAN, score);
}

init();
