/**
 * selfplay.mjs - 规则 / AI 的可复现校验（纯 Node，不需要浏览器）
 *
 *   node tools/selfplay.mjs              # 三组检查都跑（默认精简样本）
 *   node tools/selfplay.mjs exact 300    # ① minHands 与暴力精确解对比
 *   node tools/selfplay.mjs play 200     # ② 机机自对局：合法性 / 卡死 / 非法候选
 *   node tools/selfplay.mjs ladder 150   # ③ 难度梯度（强档 vs 弱档）
 *
 * 之所以能用 Node 直接跑，是因为 rules.js / ai/engine.js / difficulty.js
 * 都不碰 DOM：同一份规则与同一个引擎，浏览器里跑什么、这里就验什么。
 *
 * 退出码：全部通过 = 0，任一检查失败 = 1（可以直接挂到 CI 上）。
 *
 * @license MIT
 */

import * as rules from '../js/rules.js';
import * as engine from '../js/ai/engine.js';
import Difficulty from '../js/difficulty.js';

const {
  classify, beats, countsOf, generateMoves, minHands,
  createGame, deal, startPlay, play, pass, aiContext
} = rules;

// ── 小工具 ────────────────────────────────────────────────────────────

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

function cardsOfRank(rank, n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(rank * 4 + i);
  return out;
}

function countsFrom(obj) {
  const c = new Int8Array(15);
  for (const k in obj) c[Number(k)] = obj[k];
  return c;
}

function cardsFromCounts(obj) {
  const out = [];
  for (const k in obj) out.push(...cardsOfRank(Number(k), obj[k]));
  return out;
}

const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);

// ── ① minHands 与暴力精确解对比 ───────────────────────────────────────

/** 以 classify 为唯一裁判，暴力求最少手数（只适合 <= 10 张） */
function bruteMinHands(cards) {
  const memo = new Map();
  function rec(list) {
    if (!list.length) return 0;
    const key = countsOf(list).join(',');
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    const n = list.length;
    let best = Infinity;
    for (let mask = 1; mask < (1 << n); mask++) {
      const pick = [];
      const rest = [];
      for (let i = 0; i < n; i++) {
        if ((mask >> i) & 1) pick.push(list[i]);
        else rest.push(list[i]);
      }
      if (!classify(pick)) continue;
      const v = 1 + rec(rest);
      if (v < best) best = v;
      if (best === 1) break;
    }
    memo.set(key, best);
    return best;
  }
  return rec(cards);
}

const FIXED = {
  '3333+55（炸弹带一对）': { 0: 4, 2: 2 },
  '3333+5+6（炸弹带两单）': { 0: 4, 2: 1, 3: 1 },
  '3333+8888（两个炸弹）': { 0: 4, 5: 4 },
  '3333+8888+55': { 0: 4, 5: 4, 2: 2 },
  '3333+8888+7777（三个炸弹）': { 0: 4, 5: 4, 10: 4 },
  '3333+小王+大王': { 0: 4, 13: 1, 14: 1 },
  '333+444+小王+大王（飞机带双王）': { 0: 3, 1: 3, 13: 1, 14: 1 },
  '3333+55+66（四带两对）': { 0: 4, 2: 2, 3: 2 },
  '3..7顺子+88+999': { 0: 1, 1: 1, 2: 1, 3: 1, 4: 1, 5: 2, 6: 3 }
};

function checkExact(samples) {
  let fail = 0;
  const t0 = now();

  for (const name in FIXED) {
    const cards = cardsFromCounts(FIXED[name]);
    const dp = minHands(countsOf(cards));
    const bf = bruteMinHands(cards);
    const ok = dp === bf;
    if (!ok) fail++;
    console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${name.padEnd(30)} minHands=${dp} 暴力=${bf}`);
  }

  // 随机手牌：5~10 张（暴力 2^10 上限，够覆盖炸弹/火箭/带牌的各种组合）
  const rnd = rules.mulberry32(20261120);
  const deck = [];
  for (let i = 0; i < 54; i++) deck.push(i);

  for (let s = 0; s < samples; s++) {
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const t = deck[i]; deck[i] = deck[j]; deck[j] = t;
    }
    const n = 5 + Math.floor(rnd() * 6);
    const cards = deck.slice(0, n);
    const dp = minHands(countsOf(cards));
    const bf = bruteMinHands(cards);
    if (dp !== bf) {
      fail++;
      console.log(`  FAIL 随机手牌 dp=${dp} 暴力=${bf} cards=${cards.join(',')}`);
      continue;
    }
    // 一手牌必须被判成 1 手，且 generateMoves 必须能生成「整手出完」那一手
    if (classify(cards)) {
      const whole = generateMoves(cards, null, { wingChoices: 3 }).some((m) => m.cards.length === cards.length);
      if (dp !== 1 || !whole) {
        fail++;
        console.log(`  FAIL 一手牌却 minHands=${dp} / 生成不到整手: ${cards.join(',')}`);
      }
    }
  }

  console.log(`  精确性：定点 ${Object.keys(FIXED).length} 例 + 随机 ${samples} 手，失败 ${fail} 例（${Math.round(now() - t0)}ms）`);
  return fail === 0;
}

// ── ② 机机自对局 ─────────────────────────────────────────────────────

/**
 * 跑一局全 AI 对局。
 * @param {number} seed
 * @param {number|function(number,number):number} level 档位号或 (seat, landlord)=>档位
 * @returns {{ok:boolean, reason?:string, landlordWin:boolean, steps:number, lord:number, ms:number}}
 */
function runGame(seed, level) {
  const g = createGame(seed);
  deal(g);

  // 强制指定地主，隔离叫分运气（README 的校准口径也是这个）
  const lord = seed % 3;
  g.landlord = lord;
  g.highestBid = 3;
  startPlay(g);

  const levelOf = typeof level === 'function' ? level : () => level;
  const t0 = now();
  let steps = 0;

  while (!g.over) {
    if (++steps > 400) return { ok: false, reason: '回合数超限（疑似卡死）', lord, landlordWin: false, steps, ms: now() - t0 };

    const seat = g.turn;
    const lastPlay = g.lastPlay
      ? { seat: g.lastPlay.seat, type: g.lastPlay.type, rank: g.lastPlay.rank, len: g.lastPlay.len }
      : null;
    const res = engine.decide(g.hands[seat].slice(), lastPlay, aiContext(g, seat));

    // 候选必须都合法：牌型可识别、压得过上家、且确实在自己手里
    const have = countsOf(g.hands[seat]);
    for (const cand of res.candidates) {
      if (!cand.cards || !cand.cards.length) continue;
      const cls = classify(cand.cards);
      if (!cls) return { ok: false, reason: `候选牌型非法（${cand.cards.join(',')}）`, lord, landlordWin: false, steps, ms: now() - t0 };
      if (lastPlay && !beats(cls, lastPlay)) return { ok: false, reason: '候选压不过上家', lord, landlordWin: false, steps, ms: now() - t0 };
      const give = countsOf(cand.cards);
      for (let r = 0; r < 15; r++) {
        if (give[r] > have[r]) return { ok: false, reason: `候选用了手里没有的牌（rank ${r}）`, lord, landlordWin: false, steps, ms: now() - t0 };
      }
    }

    const pick = Difficulty.pickMove(res.candidates, levelOf(seat, lord));
    if (!pick) return { ok: false, reason: 'pickMove 返回空', lord, landlordWin: false, steps, ms: now() - t0 };

    let cards = pick.cards;
    if (!cards && !g.lastPlay) {           // 领出不允许过：取引擎给的任意一手
      const fb = res.candidates.find((c) => c.cards && c.cards.length);
      cards = fb ? fb.cards : null;
    }

    if (!cards) {
      const r = pass(g, seat);
      if (!r.legal) return { ok: false, reason: 'pass 非法：' + r.reason, lord, landlordWin: false, steps, ms: now() - t0 };
    } else {
      const r = play(g, seat, cards);
      if (!r.legal) return { ok: false, reason: 'play 非法：' + r.reason, lord, landlordWin: false, steps, ms: now() - t0 };
    }
  }

  return { ok: true, lord, landlordWin: g.landlordWin, steps, ms: now() - t0 };
}

function checkPlay(games) {
  let fail = 0, totalSteps = 0, totalMs = 0, lordWins = 0;
  const times = [];

  for (let s = 1; s <= games; s++) {
    const r = runGame(s, 6);
    if (!r.ok) { fail++; console.log(`  FAIL seed=${s} ${r.reason}`); continue; }
    totalSteps += r.steps;
    totalMs += r.ms;
    times.push(r.ms);
    if (r.landlordWin) lordWins++;
  }
  times.sort((a, b) => a - b);

  const okGames = games - fail;
  console.log(`  自对局：${okGames}/${games} 局正常结束，失败 ${fail} 例`);
  console.log(`  平均 ${(totalSteps / Math.max(1, okGames)).toFixed(1)} 手/局 · ` +
    `地主胜率 ${pct(lordWins, okGames)}% · ` +
    `单局耗时 中位 ${times.length ? times[Math.floor(times.length / 2)].toFixed(1) : '-'}ms / 最大 ${times.length ? times[times.length - 1].toFixed(1) : '-'}ms`);
  return fail === 0;
}

// ── ③ 难度梯度 ───────────────────────────────────────────────────────

function checkLadder(games) {
  const pairs = [[2, 1], [3, 2], [4, 3], [5, 4], [6, 5], [6, 1]];
  let fail = 0;

  for (const [strong, weak] of pairs) {
    let strongAsLordWin = 0, weakAsLordWin = 0;

    for (let s = 0; s < games; s++) {
      // 强档当地主（弱档两农民）
      const a = runGame(s + 1, (seat, lord) => (seat === lord ? strong : weak));
      if (!a.ok) { fail++; console.log(`  FAIL 对局异常：${a.reason}`); continue; }
      if (a.landlordWin) strongAsLordWin++;

      // 弱档当地主（强档两农民）——同样统计「地主胜率」，两个数字才可比
      const b = runGame(s + 100000, (seat, lord) => (seat === lord ? weak : strong));
      if (!b.ok) { fail++; console.log(`  FAIL 对局异常：${b.reason}`); continue; }
      if (b.landlordWin) weakAsLordWin++;
    }

    const strongRate = pct(strongAsLordWin, games);
    const weakRate = pct(weakAsLordWin, games);
    const gap = strongRate - weakRate;

    // 除 L6 vs L5（README 如实记录为「棋力接近」）外，都要求强档确实更强；
    // 每个方向只有 games 局，±5pt 以内视为采样噪声
    const expectGap = !(strong === 6 && weak === 5);
    const ok = !expectGap || gap >= -5;
    if (!ok) fail++;

    console.log(`  ${ok ? 'OK  ' : 'FAIL'} L${strong} vs L${weak}：` +
      `强档当地主胜 ${strongRate}% · 弱档当地主胜 ${weakRate}% · 差 ${gap >= 0 ? '+' : ''}${gap}pt` +
      `（每向 ${games} 局，±5pt 内算噪声）`);
  }
  return fail === 0;
}

// ── CLI ───────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const mode = argv[0] || 'all';
const count = Number(argv[1]) || 0;

const jobs = [];
if (mode === 'all' || mode === 'exact') jobs.push(['① minHands 精确性', () => checkExact(count || 60)]);
if (mode === 'all' || mode === 'play') jobs.push(['② 机机自对局', () => checkPlay(count || 40)]);
if (mode === 'all' || mode === 'ladder') jobs.push(['③ 难度梯度', () => checkLadder(count || 60)]);

if (!jobs.length) {
  console.log('用法：node tools/selfplay.mjs [all|exact|play|ladder] [样本数]');
  process.exit(2);
}

let allOk = true;
for (const [title, job] of jobs) {
  console.log(`\n== ${title} ==`);
  const started = now();
  const ok = job();
  allOk = allOk && ok;
  console.log(`  → ${ok ? '通过' : '失败'}（${Math.round(now() - started)}ms）`);
}

const ladderText = Difficulty.LEVELS.map((l) => 'L' + l.level + ' ' + l.label).join(' / ');
console.log(`\n${allOk ? '全部通过' : '存在失败项'}（档位：${ladderText}）`);
process.exit(allOk ? 0 : 1);
