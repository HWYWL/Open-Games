/**
 * bridge.js - AI 门面（主线程）
 *
 * 把 ai/engine.worker.js 的消息协议收敛成一个异步门面：
 *
 *   Bridge.load()                       创建 Worker 并等待 ready 握手
 *   Bridge.decide(payload) → Promise    请求一步决策
 *   Bridge.cancel()                     作废在途决策（重开/连点时用）
 *   Bridge.unload()                     终结 Worker
 *
 * ── seq 配对与过期应答 ───────────────────────────────────────────────
 *
 * 玩家重开、连点、或者上一手 AI 还没算完就又轮到了新决策，都会产生过期应答。
 * 每次 decide 自增 seq，Worker 的 result 原样带回；bridge 只把**当前 seq**
 * 的结果交给调用方，旧的静默丢弃（Promise 以 null 兑现，不 reject，
 * 调用方判空即可）。
 *
 * ── 为什么不实现 Worker 内中断 ───────────────────────────────────────
 *
 * AI 单步决策是毫秒级的（真实 17 张手牌下中位 <1ms），玩家重开时旧决策
 * 最多再跑几毫秒就自己结束，不值得为 stop 协议增加「检查点安全退出」的
 * 复杂度。丢弃过期结果是最简单且正确的策略。
 *
 * @license MIT
 */

let worker = null;
let ready = false;
let loading = null;        // load() 的 Promise（防并发重复创建）
let currentSeq = 0;
let pending = null;        // { seq, resolve }

/** 创建 Worker 并等待 ready 握手（幂等，可重复调用） */
export function load() {
  if (ready) return Promise.resolve();
  if (loading) return loading;

  loading = new Promise(function (resolve, reject) {
    let settled = false;

    /** 首次握手失败：一定要让 Promise 结算，否则调用方的 .catch 永远不触发 */
    function fail(err) {
      if (settled) return;
      settled = true;
      ready = false;
      loading = null;
      if (pending) { const done = pending; pending = null; done.resolve(null); }
      reject(err);
    }

    try {
      worker = new Worker('js/ai/engine.worker.js', { type: 'module' });
    } catch (err) {
      fail(err);
      return;
    }
    worker.addEventListener('message', function (ev) {
      const msg = ev.data;
      if (!msg) return;
      if (msg.type === 'ready') {
        if (settled) return;
        settled = true;
        ready = true;
        loading = null;
        resolve();
        return;
      }
      // 只放行当前 seq 的应答；过期的静默丢弃
      if (!pending || msg.seq !== pending.seq) return;
      const done = pending;
      pending = null;
      if (msg.type === 'result') {
        done.resolve(msg);
      } else if (msg.type === 'error') {
        done.resolve(null);
        if (typeof console !== 'undefined') console.error('[doudizhu] engine error:', msg.message);
      }
    });
    worker.addEventListener('error', function (ev) {
      // 脚本 404 / 语法错误 / 浏览器不支持 module worker 都会走到这里
      ready = false;
      if (!settled) {
        fail(new Error('AI Worker 加载失败（' + ((ev && ev.message) || '无法执行 js/ai/engine.worker.js') + '）'));
      } else if (pending) {
        const done = pending;
        pending = null;
        done.resolve(null);
      }
      if (ev && ev.preventDefault) ev.preventDefault();
    });
  });
  return loading;
}

/**
 * 请求一步 AI 决策。
 *
 * @param {{level:number, hand:number[], lastPlay:Object|null, ctx:Object}} payload
 * @returns {Promise<Object|null>} result 消息；被 cancel 或引擎故障时为 null
 */
export function decide(payload) {
  if (!ready || !worker) return Promise.reject(new Error('AI engine not loaded'));
  cancelPending();
  const seq = ++currentSeq;
  return new Promise(function (resolve) {
    pending = { seq: seq, resolve: resolve };
    worker.postMessage({
      type: 'decide',
      seq: seq,
      level: payload.level,
      hand: payload.hand,
      lastPlay: payload.lastPlay,
      ctx: payload.ctx
    });
  });
}

/** 作废在途决策（结果以 null 兑现），不终止 Worker */
export function cancel() {
  cancelPending();
}

function cancelPending() {
  if (pending) {
    const done = pending;
    pending = null;
    done.resolve(null);
  }
}

/** 终结 Worker（页面卸载时才用） */
export function unload() {
  cancelPending();
  if (worker) {
    worker.terminate();
    worker = null;
  }
  ready = false;
  loading = null;
}

export function status() {
  return { loaded: ready, busy: pending !== null };
}

const Bridge = { load, decide, cancel, unload, status };
export default Bridge;
