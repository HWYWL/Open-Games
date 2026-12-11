# NOTICE

## 自研声明

本项目的全部源码（规则内核、AI 引擎、UI、样式、文档）均为原创，**不包含任何
第三方版权代码**。因此整体许可为 MIT（见 `LICENSE`），无 copyleft 传染。

- 无第三方 JS 库（无 DouZero 模型、无 RLCard 代码、无扑克牌图形库）
- 无图片、字体、SVG 资源（扑克牌为 Canvas 程序化绘制：圆角矩形 + 文字 + 花色符号）
- 无构建产物（无 wasm / 打包器输出）
- 无预训练模型权重（AI 是纯算法，见下）

## 算法背景（公开文献与公认技术，非代码引用）

实现参考的是公开的经典算法与通行做法，均为学界/工程界常识而非特定代码的移植：

| 技术 | 背景出处 |
|---|---|
| 斗地主「最少手数」的枚举顺子 + 剩余牌精确 DP | NOIP 2015 提高组「斗地主」（洛谷 P2668）的标准解题思路：DFS 枚举顺子/连对/飞机，剩余按 `{单,对,三,炸}` 四元组记忆化 |
| 手牌计数 `Int8Array(15)` 的无花色编码 | RLCard（datamllab/rlcard）与 DouZero（kwai/DouZero）的公开论文与文档中对斗地主状态的通行编码方式 |
| 记牌推断（由公开出牌反推剩余牌） | 斗地主人类玩家的基本技巧；工程化描述见 DouDiZhu-2（daimons/DouDiZhu-2）的权重规则法文档 |
| softmax 采样与「失误率」弱化 AI | 03.chess_master / 04.Gomoku 系列沿用下来的难度设计手法 |
| Zobrist 哈希、迭代加深等（本项目未使用） | 列出以说明：本作是不完全信息博弈，**刻意不做**固定深度搜索，改为手数 DP + 认知开关 |

## 调研记录（为什么不用 DouZero / RLCard）

调研结论（2026-09-12，联网检索）：

1. **DouZero**（ICML 2021，快手，<https://github.com/kwai/DouZero>）是目前最强
   的开源斗地主 AI：深度蒙特卡洛 + 自博弈，在 Botzone 击败 344 个智能体，
   推理时无需搜索。**许可证 Apache-2.0（代码可商用，模型权重的授权 README
   未单独声明）**。
2. **RLCard**（德州农工，<https://github.com/datamllab/rlcard>）是强化学习
   工具包，把斗地主动作空间压缩到 309 维，**MIT 许可**。
3. 两者都是 **Python/PyTorch** 生态。要在浏览器里用，需要导出 ONNX 再跑
   `onnxruntime-web`（数 MB wasm + 模型权重），与「纯静态、零构建、即开即玩」
   的部署目标冲突。
4. 因此本项目走**自研算法**路线：拆牌手数 DP + 记牌 + 残局，全部是纯 JS。
   若将来要接 DouZero，只需替换 `js/ai/bridge.js` 背后的实现，
   `rules.js` 与全部 UI 一行不用改。

## 运行环境

- 现代浏览器：需支持 ES2020 模块、**ES module Worker**（`new Worker(url,
  { type: 'module' })`，Chrome 80+ / Firefox 114+ / Safari 15+）、Canvas、
  ResizeObserver。
- 本地开发：`python3 server.py`（默认端口 6330）
- 部署：任意静态托管（GitHub Pages 直接推即可，`.nojekyll` 已就位）。
  不需要 COOP/COEP——引擎是普通 ES module Worker，不依赖 SharedArrayBuffer。
