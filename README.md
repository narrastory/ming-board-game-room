# 黑白棋在线对弈平台 · Reversi Online

React + Vite 静态网页。Ming-Reversi h1 模型随站点发布，ONNX 推理、搜索和残局求解都在浏览器中运行。

## 功能

- **对战 AI**支持执黑或执白、五档强度、一至三十秒单步思考上限和悔棋。
- **棋局分析**实时显示候选胜率、主要变化、胜率曲线和精确残局子差。支持浏览历史、从历史改走、导入和复制棋谱。每个局面搜索 30,000 次后暂停，点击继续可追加搜索。
- **双人对战**可在同一台设备轮流落子、查看历史和悔棋，直接打开时无需引擎。
- **规则与关于**包含翻子示例、Edax 对战数据、模型结构图和预渲染公式。全站支持简体中文、英文和竖屏。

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

端到端测试使用本机 Chrome 和 Playwright，在本地子路径启动构建产物。覆盖真实下载与离线重载、缓存换版、单线程回退、AI 和双人完整对局、分析历史和精确残局、规则页，以及交接文档指定的六种分辨率。截图写入 Git 忽略的 `shots/`。构建后可用 `npx tsx scripts/bench-levels.ts 4` 实测大师与入门的对局。

## 引擎

| 文件 | 内容 |
|---|---|
| `src/engine/board.ts` | 64 位位棋盘、合法着法、翻子和强制弃权 |
| `src/engine/solver.ts` | 精确残局求解 |
| `src/engine/mcts.ts` | 批量 PUCT 搜索、子树复用和残局精确求解 |
| `src/engine/net.ts` | ONNX Runtime 推理，大批量可走 WebGPU，小批量走最多四线程 WASM |
| `src/engine/worker.ts` | Web Worker，负责模型推理和搜索 |

当前模型为 `public/models/model.onnx`（Ming-Reversi h1，FP16，1.95 MB）。替换该文件后重新构建，构建步骤根据内容哈希更新引擎缓存版本，同时生成静态公式 SVG。语言、设置和棋局保留在当前页面内存中。

## 部署

将 `dist/` 的内容整体部署到 HTTPS 静态服务器。入口使用哈希路由，例如 `/reversi/#/analysis`，资源路径相对入口目录。Service Worker 会补充 COOP/COEP 响应头并缓存模型、运行时和应用资源。首次建立跨源隔离时可能刷新一次，浏览器限制隔离时使用单线程 WASM。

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
