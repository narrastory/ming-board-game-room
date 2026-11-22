# 黑白棋 · 神经网络引擎（纯静态网页）

React + Vite 前端。模型权重（Ming-Reversi h1，ONNX，FP16，1.95 MB）随网页一起发布，推理和搜索全部在用户浏览器里完成，不需要后端。

## 功能

- **双人对战**：同一设备轮流落子，可前后翻阅棋谱、从任意一手继续。
- **人机对战**：选择执黑或执白，五档强度（新手 / 入门 / 中级 / 高级 / 大师），支持悔棋。
- **分析模式**：持续搜索当前局面，在棋盘上标出每个可落点的预计子差和胜率，显示胜率条、预计子差、主变；“全盘分析”逐手评估整局，生成胜率 / 子差曲线（可点击跳转），并给每一手标注 最佳 / 好棋 / 欠佳 / 失误 / 恶手 及损失子数。

## 引擎

| 文件 | 内容 |
|---|---|
| `src/engine/board.ts` | 两个 32 位整数拼成的 64 位位棋盘、合法着法、翻子、强制弃权 |
| `src/engine/solver.ts` | 精确残局求解（负极大 α-β，最快优先排序，零窗口找最优手） |
| `src/engine/mcts.ts` | 批量 PUCT 搜索：虚拟损失合批、子树复用、叶子 ≤ N 空精确求值、根 ≤ N 空直接精确求解 |
| `src/engine/net.ts` | onnxruntime-web 推理：随机 D4 对称输入；有 WebGPU 时大批量（≥24）走 GPU，小批量走 4 线程 WASM |
| `src/engine/worker.ts` | Web Worker，保证界面不卡顿 |

多线程 WASM 需要跨源隔离。`public/coi-serviceworker.min.js`（npm 包 coi-serviceworker）通过 Service Worker 补上 COOP/COEP 头，因此 GitHub Pages 等普通静态托管也能用多线程；不支持时自动退回单线程。

## 开发

```bash
npm install
npm run dev          # 开发服务器
npm run build        # 产物在 dist/，可直接部署到任意静态托管（相对路径）
npx vite preview     # 本地预览构建产物
npm run test:engine  # 位棋盘 + 求解器对照 C++ 参考实现（300 个局面）
```

`scripts/e2e.ts`、`scripts/e2e2.ts` 用本机 Chrome（playwright-core）跑端到端测试：加载引擎、分析、人机对局一整盘、全盘分析、手机宽度截图。

当前模型：Ming-Reversi h1（`../Ming-Reversi/ming_reversi/weights/ming-reversi-h1.onnx`，1.95 MB）。更换模型时把新的 ONNX 文件复制为 `public/models/model.onnx`。
