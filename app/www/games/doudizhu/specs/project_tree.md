# 项目目录结构说明 (Project Tree Specification)

## 1. 完整目录树

```text
06.DouDizhu/
├── index.html                  # 页面主入口（HTML5 语义化）
├── js/
│   ├── app.js                  # 主控（ESM）：装配牌桌/裁判/AI；轮次/结算/重开
│   ├── rules.js                # ★ 规则内核（主线程 + AI Worker 共用的事实来源）
│   ├── difficulty.js           # ★ 难度单一事实来源（六档定义 + 根候选采样）
│   ├── ai/
│   │   ├── engine.js           # ★ 自研 AI 本体（纯逻辑，无 Worker 全局，Node 可直接 import）
│   │   ├── engine.worker.js    # ESM module Worker：消息协议薄壳，import engine.js
│   │   └── bridge.js           # AI 门面：Worker 生命周期 + seq 配对 + 结果转发
│   └── ui/
│       ├── table.js            # Canvas 牌桌：手牌/出牌区/底牌/叫分气泡/选牌
│       ├── panel.js            # 侧栏：对局信息、AI 决策表、记牌器、引擎参数
│       └── menu.js             # 多级菜单遮罩与结算浮层
├── styles/
│   ├── tokens.css              # 设计变量（颜色/尺寸/动画）
│   ├── base.css                # 重置与排版
│   ├── components/
│   │   ├── layout.css          # 整体 Grid/Flex 与响应式
│   │   ├── table.css           # 牌桌、扑克牌、出牌区
│   │   ├── panel.css           # 侧栏与决策表、记牌器
│   │   ├── controls.css        # 按钮组、叫分按钮
│   │   └── modal.css           # 菜单遮罩、结算浮层、toast
│   └── main.css                # 统一 @import 入口
├── specs/                      # 项目规格与需求文档 (SDD)
│   ├── prd.md                  # 产品需求文档
│   ├── ui.md                   # UI 界面与交互设计规范
│   └── project_tree.md         # 本文件
├── tools/
│   └── selfplay.mjs            # 纯 Node 自校验：手数精确性 / 自对局合法性 / 难度梯度
├── server.py                   # 本地静态开发服务器
├── .nojekyll                   # GitHub Pages：禁用 Jekyll
├── LICENSE                     # MIT 全文（全自研，无第三方代码）
├── NOTICE.md                   # 自研声明与算法文献出处
├── README.md                   # 英文说明
└── README_CN.md                # 中文说明
```

与 04.Gomoku 相比的结构差异：

| 项 | 04.Gomoku | 本项目 | 原因 |
|---|---|---|---|
| 模块体系 | `difficulty.js`/`bridge.js` 是经典脚本，`rules.js` 是 ESM | **全部 ESM** | 斗地主的「合法出牌生成」是 AI 的一部分，**主线程与 Worker 必须共用同一份**——module Worker 让两边 `import` 同一个 `rules.js` |
| 引擎文件 | 单文件 `engine.worker.js` | `ai/engine.js`（纯逻辑）+ `engine.worker.js`（薄壳） | 纯逻辑部分可被 Node 直接 import，做难度校准不必启动 Worker |
| 状态同步 | 传完整着法序列重放 | 传手牌 + 公开信息 | 斗地主是不完全信息博弈，Worker 只需自己的手牌与公开记录 |
| `test/` | 无 | `tools/selfplay.mjs`（非单元测试） | 不建 `test/` 目录（用户规约）；改为一个可复现的自校验脚本：手数 DP 与暴力精确解对比、机机自对局合法性、难度梯度 |

---

## 2. 核心模块与职责分工

### 2.1 视图层 (`js/ui/`)

* **`table.js`**：只管 Canvas 牌桌。对外暴露
  `createTable(container, callbacks)` → `{ setState(state), setSelection(cards),
  showBubble(seat, text), clearBubbles(), redraw() }`。**不含任何规则判断**——
  选牌合法性、可否出牌全部由 `app.js` 问 `rules.js` 后决定。
* **`panel.js`**：侧栏渲染（对局信息、AI 决策表、记牌器、引擎参数卡）。
  纯函数式渲染，无内部对局状态。
* **`menu.js`**：多级菜单遮罩与结算浮层，档位按钮从 `difficulty.js` 生成。

### 2.2 规则内核 (`js/rules.js`)

全应用唯一的规则权威，ESM，被主线程与 AI Worker 同时 import：

* 卡牌工具：`rankOf` / `suitOf` / `cardLabel` / `countsOf`；
* 牌型：`TYPE` / `classify(cards)` / `beats(a, b)`；
* 出牌生成：`generateMoves(handCounts, pool, lastPlay, opts)`；
* 手数：`minHands(counts, budget)`；
* 状态机：`createGame` / `deal` / `nextBid` / `startPlay` / `play` / `pass`。

### 2.3 难度层 (`js/difficulty.js`)

六档参数与采样算法的**唯一出处**，ESM，`export` 一个 `Difficulty` 对象
（主线程与 `ai/engine.js` 都 import 它）。

* 档位定义见 [prd.md](prd.md) §6；
* 采样入口 `pickMove(candidates, level)`：带损失上限，候选必败或分差
  超阈值时强制回引擎首选。

### 2.4 AI 层 (`js/ai/`)

* `engine.js`：自研 AI 本体。`export function decide(hand, lastPlay, ctx)` →
  `{ action, cards, ... , candidates }`。**纯逻辑**，不依赖 DOM、不依赖 Worker
  全局，因此能在 Node 里直接 import 做校准对局。
* `engine.worker.js`：ESM module Worker，`import { decide } from './engine.js'`，
  把消息转成一次 `decide` 调用再回发。不含算法。
* `bridge.js`：主线程门面 `load()` / `decide(payload)` / `cancel()` / `unload()`，
  内部维护 `seq` 配对，丢弃过期应答，把结果 Promise 化。

> **硬约束**：AI 与 UI 之间只传**消息**——Worker 不读 DOM，主线程不碰 AI 内部
> 状态。这保证引擎可以脱离浏览器在 Node 里直接驱动（难度校准就是这么跑的）。

---

## 3. 数据流（一次出牌）

```text
玩家点击「出牌」
   │
   ├─ app.js 调 rules.play(game, seat, cards) 校验（牌型/压过/是否轮到自己）
   │      └─ 非法 → toast 显示 rules 返回的具体原因，不改变局面
   │
   ├─ 合法 → table.js 刷新牌桌，panel.js 追一行记录
   │
   └─ 轮到 AI → bridge.decide(payload) → Worker → engine.decide(...)
                    │
                    ├─ generateMoves + minHands 打分 → candidates
                    ├─ Difficulty.pickMove 采样 → 选中的一手
                    └─ 回发 result → app.js 调 rules.play 落地（同样过校验）
```

**AI 的出牌同样要过 `rules.play` 校验**——AI 生成的候选理论上一定合法，
但把 AI 也当成「一个会犯错的玩家」走同一条校验路径，能保证规则只有一处实现。
