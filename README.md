# 棋室 · Board Game Room

React + Vite 静态站点。首页提供黑白棋、五子棋、中国象棋和步步为营。四种棋的模型、搜索与棋局分析均在浏览器中运行。

## 功能

- **对战 AI**支持选择执棋方、五档强度、一至三十秒单步思考上限和悔棋。中国象棋可选红方或黑方。
- **棋局分析**支持候选走法、主要变化、局势曲线、历史分支和棋谱导入导出。黑白棋提供精确残局子差，五子棋提供战术证明和预期得分，中国象棋可导入 FEN 局面与 ICCS 棋谱。
- **双人对战**可在同一台设备轮流落子、查看历史和悔棋，直接打开时无需引擎。
- **步步为营**采用 9 × 9 棋盘。黑方先行，每方各有十堵墙，先到达对面底线者胜。把指针移到缝隙可以预览墙、查看放墙后双方的距离变化。棋谱使用目标格或墙名，例如 `e8 e2 e6h d2`。
- **规则与关于**提供各棋种的着法示例和引擎介绍。全站支持简体中文与英文，棋局页在窄屏上切换为单栏。

## 开发与验收

```bash
npm ci
npm run dev
npm run build
npm run preview
npm run lint
npm run test:engine
npm run test:game
npm run test:e2e
```

端到端测试使用本机 Chrome 和 Playwright，在本地子路径验证首页、四种棋的各个模式、模型下载与离线重载，以及不同分辨率下的布局。步步为营的桌面截图写入 `shots/quoridor/`。

## 引擎

| 文件 | 内容 |
|---|---|
| `src/engine/board.ts` | 64 位位棋盘、合法着法、翻子和强制弃权 |
| `src/engine/solver.ts` | 精确残局求解 |
| `src/engine/mcts.ts` | 批量 PUCT 搜索、子树复用和残局精确求解 |
| `src/engine/runtime.ts` | 共享的 ONNX Runtime 会话、WebGPU 和 WASM 回退 |
| `src/gomoku/` | 15×15 自由规则、批量 PUCT、战术证明和五子棋 Worker |
| `src/xiangqi/` | 中国象棋 TypeScript 规则、FEN 与棋谱记法、批量 PUCT 和象棋 Worker |
| `src/quoridor/` | 步步为营 TypeScript 规则、通行图编码、批量 Gumbel 搜索和 Worker |

黑白棋使用 `public/models/model.onnx`（Ming-Reversi h1，FP16，1.95 MB）。五子棋使用 `public/models/gomoku.onnx`（GomokuNet，FP32，6.69 MB）。中国象棋使用 `public/models/xiangqi.onnx`（XiangqiNet，FP32，11,983,558 字节）。进入需要引擎的页面时加载对应棋种的模型。替换权重后重新构建，缓存版本按内容哈希更新。

要从新的五子棋 PyTorch 权重重新导出，在含有 PyTorch、ONNX 和 ONNX Runtime 的 Python 环境中运行：

```bash
python scripts/export-gomoku.py /path/to/Gomoku /path/to/weights.pt
npm run build
```

中国象棋从训练项目的 `experiments` 目录和 Safetensors 权重导出。导出脚本在写入 ONNX 文件前校验 PyTorch 与 ONNX 的推理结果。Px0 原生规则仅用于本地生成对照数据，网站运行独立编写的 TypeScript 规则。

```bash
python scripts/export-xiangqi.py /path/to/Chess/experiments /path/to/relative.safetensors
npm run build
```

象棋的规则对照、Chrome 搜索复测结果和复现命令见[中国象棋网页接入与复测](docs/xiangqi-browser-evaluation.md)。

步步为营使用 `public/models/quoridor.onnx`（`5R+5T`，FP32，3,082,209 字节），由第 980 轮权重导出。该权重在本地 192 局换边复赛中取得 97 胜、91 负、4 局截断，随后选为当前发布模型。导出脚本对照 96 个真实局面，在 batch 1、8、32 上验证原生 PyTorch 输出。生成对照数据需要训练项目中的 `build/quoridor` 原生扩展，浏览器运行独立的 TypeScript 实现。

```bash
python scripts/export-quoridor.py /path/to/Quoridor /path/to/best-round-00000980.pt
python scripts/quoridor-fixtures.py /path/to/Quoridor /path/to/best-round-00000980.pt
npx tsx scripts/bench-quoridor.ts --encode
npm run build
```

## 部署

将 `dist/` 的内容整体部署到 HTTPS 静态服务器。入口使用哈希路由，例如 `/boards/#/gomoku/analysis`。Service Worker 会补充 COOP/COEP 响应头并缓存模型、运行时和应用资源。首次建立跨源隔离时可能刷新一次，浏览器限制隔离时使用单线程 WASM。

推荐在服务器上直接加 COOP/COEP，首访即可获得跨源隔离。以下例子放在 nginx 的 HTTPS `server` 中，对应 `/srv/www/reversi/index.html`。

```nginx
location /reversi/ {
    root /srv/www;
    index index.html;
    try_files $uri $uri/ =404;

    types {
        text/html html;
        text/css css;
        text/javascript js mjs;
        application/json json;
        application/wasm wasm;
        application/octet-stream onnx;
        image/svg+xml svg;
        font/woff2 woff2;
    }
    add_header Cross-Origin-Opener-Policy same-origin always;
    add_header Cross-Origin-Embedder-Policy require-corp always;

    gzip on;
    gzip_vary on;
    gzip_types text/css text/javascript application/json application/wasm application/octet-stream;
}
```

部署时同步替换整个构建目录，确保 `sw.js` 和 HTML 在 CDN 上可以重新验证。也可以在服务器支持时使用 Brotli。加载进度使用解压后的文件大小，与浏览器读取的字节数一致。
