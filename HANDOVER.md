# 柏宝绘 · 本 fork 的改动记录与交接说明

> 原版安装地址、已合并提交和后续同步步骤见 [README](./README.md#原版仓库与同步记录)。

## 1. 一句话现状

本仓库 = 上游 `baibai-git/ST-BaiBai-Image`（0.3.10，`65350fa`）+ 中转站、画师串、重试和镜头引导，当前版本 **0.3.25**。
装到酒馆后在「渠道」页多出一个「中转站」页签，可在多个 OpenAI Images 兼容的聚合站之间用**预设**快速切换。

## 2. 改动清单（按提交顺序，`git log b327ba2..main`）

| 版本 | 提交 | 做了什么 | 为什么 |
|---|---|---|---|
| 0.3.10 | `02413b0` | 新增「中转站」生图后端：`src/backends/openaiImages.ts` + 渠道面板 + `generate.ts` 分派 | 插件原本只认 NAI 原生协议与 ComfyUI 原生 API，接不了 OpenAI Images 格式的中转站 |
| 0.3.11 | `79a48e7` | 自动更新源由上游改为本 fork | 指向上游时，上游发版点「更新」会把中转站后端整个覆盖掉 |
| 0.3.12 | `8624eff` | 补上宿主转发通道 `/proxy/<url>`（直连优先、失败回退） | 中转站普遍不发 CORS 头（实测预检 403），浏览器直连必挂；单测跑在 Node 里发现不了 |
| 0.3.13 | `7f90031` | 解析失败时报出 content-type / content-encoding / 字节数 / body 开头；测试连接改为 fail-fast | 「不是 JSON」这种报错没法排查；而且测试连接原来把解析失败 `catch` 掉了，会谎报「连接正常」 |
| 0.3.14 | `c37ddc3` | 插件自带 brotli 解压（惰性加载 204 KB wasm），**只在转发通道解压** | 宿主转发不解压响应体，而 WebView 不解码被拦截的响应；`DecompressionStream` 规范里没有 br |
| 0.3.15 | `20c165a` | 转发两种写法都试（编码优先）+ 识别宿主的 SPA 兜底页 + 报错带上本机版本 | 宿主缺 `/proxy` 路由时，未命中请求会以 200 返回前端首页（831 KB HTML），冒充成响应 |
| 0.3.16 | `c051d1f` | b64 载荷按魔数判 PNG/JPEG/WEBP | 实测 `img.pipiwangcom.com` 的 image-2 回 JPEG，而原实现把 b64 分支写死 `image/png`，会让 JPEG 以 `.png` 扩展名落盘 |
| 0.3.17 | `6221a04` | 中转站渠道增加**预设**（地址 + Key + 模型整套切换）+ 三条内置预设 | 几个站换着用，原来换一次要重填地址/Key/模型三处 |
| 0.3.18 | `0da0353` | 预设增加 **NSFW 开关**（`nsfw: true`），只有 pipi image-2 默认开 | 那是 pipi 智绘 Grok image-2 的专用参数；非标准字段，只在显式开启时才发，免得把不认它的站打 400 |
| 0.3.19 | `f4567f0` | 内置画师串新增 13 条社区常用串（风格 · NAI3 命名）| nai4.top「常用画风串」与「300 画风法典」融合类的常用组合；只读、随版本更新，不进 settings。来源页均标注基于 NAI3，换 4/4.5/V5 需实测重调 |
| 0.3.20 | `1c82446` | 内置画师串改成 V5 Full / V4.5 Full 实测串（共 13 条），删掉 0.3.19 的 NAI3 串 |常用模型是 4.5F / 5F；NAI3 串在这两版上基本哑火。来源：danbooru-search-device 的 V5 画风匹配案例、Tera-Dark 的 NAI5 画师池、酒馆 NAI 教程样例 |
| 0.3.21 | 本次 | 内置画师串再补 10 条：V5 Full 6 条（韩网 N5 高复用串族：漫画人体/高饱和/厚涂/漫画描线/教堂光影/双人线稿）+ V4.5 4 条（山含风/风景人物/简约人物/指南清新少女）| 来源：2799662352/ai-image-master 的 novelai-assistant 技能（kr-high-reuse-recipes.md、artist-strings.md）与 nai4.top「绘画nai4模型」样例；只读、随版本更新 |
| 0.3.22 | 本次 | 自动 tag 失败后加手动重试入口：失败通知可点击重试本楼；设置页「自动生成 tag」与插件题首各加「重试最近一楼 tag」；新增 latestAiStoryFloor 定位最近 AI 剧情楼 | 自动 tag 失败后以前只能回主对话重新生成才会再触发；现在直接针对当前聊天最近一层 AI 剧情楼重跑，已有 tag 时按 replace 重写（旧图保留） |
| 0.3.23 | 本次 | 内置 ComfyUI/NAI 规范与思维链加入构图引导：景别之外必选镜头角度（from above / from below / from side / from behind / dutch angle / foreshortening），主体偏心/视线留白、前景框景与引导线、前后景层次、多人错位站位；思维链新增「镜头构图」槽位并纳入自查；选段弹窗画面要求占位提示补充构图示例 | 之前只约束景别，模型容易默认平视居中大头照；构图是「怎么拍」的一部分，不能只在提示词里偶尔出现，必须成为必填槽位 |
| 0.3.24 | 上游 `65350fa` | 同步 NAI 提示词库、出场角色策略、移动端下拉修复，移除内置 Key | 中转站复制模板后自填 Key |
| 0.3.25 | 本次 | 画师库保留女角厚涂，新增跨媒介 16 条及示意图 | 仅迁移现用旧配方，图集由 public/styles 自动复制到 dist/styles |

（`1dc3f8e` 是纯类型标注修正，不影响产物。）

## 3. 中转站渠道怎么用

**面板**：渠道页 → 「中转站」。顶部下拉切预设；内置预设只读且不含 Key，点「复制为我的预设」
后核对站点并填写自己的 Key；用户预设可改名/改字段/删除。

**内置预设（只读、不入 settings、随插件版本更新）**：

| 预设 | 站点 | 模型 | NSFW | 备注 |
|---|---|---|---|---|
| NexaVlinks(Asia) | `asia.nexavlinks.com` | `gpt-image-2.6-flare` | 关 | **不发 CORS**，必须走 `/proxy` 转发 |
| pipi 网 · image-2 | `img.pipiwangcom.com` | `image-2` | **开** | 发完整 CORS，**直连即可**；回 JPEG；`nsfw=true` 仅 1K 纯文生图支持 |
| pipi 网 · image-1 | `img.pipiwangcom.com` | `image-1` | 关 | 同上；回 PNG；站方说明 image-1（GPT）**不支持 nsfw** |

**两条已知的渠道特性**（实测，别当下 bug 报）：

1. **尺寸普遍不被严格遵守**：image-1 请求 1024×1024 实际回 1254×1254；image-2 请求 832×1216 实际回
   832×1248。响应里连 `size` 回显都没有。故尺寸与画幅锁留在**渠道级**、不随预设走。
2. **返回格式会变**：同一个站不同模型可能回 PNG 或 JPEG；b64 分支已按魔数判格式。
3. **`nsfw` 是 pipi 的专用非标准参数**：站方说明 image-2（Grok）的 `nsfw=true` 仅支持 **1K 纯文生图**，
   携带 `image`/`images` 参考图或走 `/images/edits` 会直接 400（本后端本来就是纯文生图，故安全）。
   实测 `nsfw=true` + `resolution=1k` 与 `nsfw=true` + `b64_json` + `832×1216` 都是 200 正常出图。
   因为是非标准字段，实现上**只在预设显式开启时才发送**；NexaVlinks 收到它会直接忽略（实测 200）。
4. **`resolution` 参数也别信**：请求 `resolution=4k` 实测回的是 **768×1152**（比 1K 那张还小，
   而且方图请求回了竖构图）——站方对 `size`/`resolution` 的处理都相当随意，详见上一条。

## 4. 后续要改，从哪下手（落点索引）

| 想改什么 | 去哪里 |
|---|---|
| 中转站连接三要素（地址 / Key / 模型） | `src/state/settings.ts` 的 `OpenAIPreset` / `BUILTIN_OPENAI_PRESETS` / `openaiDefaults()` / `normalizeOpenAI()` / `activeOpenAIConn()` |
| 内置预设（只加站点和模型，Key 必须留空） | 同上 `BUILTIN_OPENAI_PRESETS`；改完**必须**重打 dist 并升版本号 |
| 出图请求怎么发 | `src/backends/openaiImages.ts`（端点拼接、`proxyFetch` 通道选择、`decodeProxyBody` 解压、`sniffImageFormat`） |
| 后端注册与就绪判据 | `src/generate.ts`：`backendStatus()` 的 `openai` 分支、`generateImage()` 的分派分支 |
| 渠道面板 UI | `src/pages/backend/panels/OpenAIPanel.vue`（页签注册在 `src/pages/backend/index.vue` 的 `PANELS`） |
| 前端类型联合 | `src/state/history.ts`、`src/generationMeta.ts` 的 `backend` 联合类型 |
| 公开接口契约 | `src/public/`（改接口必须同批改 `PUBLIC_API.md`，结构只增不改不删） |

**改动的硬纪律**（踩过就知道疼）：

- 设置项改动 = 类型 + `defaults()` + `normalize()` **三处一起改**；`defaultBackend` 的白名单漏了
  新值，刷新一次配置就丢。
- **改完必须重打 dist 并升 `package.json` 版本号**：ST 加载的是 `dist/index.js?ver=<版本>`，版本不变
  浏览器会继续用缓存里的旧包，改动等于没生效。命令：`node scripts/sync-version.mjs && ./node_modules/.bin/vite build`。
- 单测与源码同目录（`*.test.ts`），跑 `./node_modules/.bin/vitest run`；`vue-tsc` 有 10 条既有的
  `@types/node` 缺失噪声，不是你的锅。
- 类型检查里 `vite.config.ts` 的 `__dirname` 报错同属该噪声（仓库没装 `@types/node`）。

## 5. 已知遗留 / 可推上游的两件事

TauriTavern（移动端宿主，Rust 后端）有两处缺陷，本次是在**插件侧绕过**的：

1. **`/proxy` 路由不解压响应体**：它复制目标的 `content-encoding` 头但 reqwest 用
   `default-features = false`（没编 gzip/brotli feature）。上游 SillyTavern 的 `src/middleware/corsProxy.js`
   有现成对照——它强制把 `accept-encoding` 收窄成 `gzip, deflate, br` 并附了注释说明同一个坑。
   建议修法：转发前**丢掉 `accept-encoding`**（目标即回未压缩体），或开 reqwest 解压 feature。
2. **缺 `/proxy` 路由时静默回 SPA 首页**：未命中的请求以 200 返回前端 `index.html`，调用方只能靠
   content-type 猜。该路由自 Canary 2026.11.16 起才有（本机原为 2.4.0，更新后正常）。

补丁草稿在 `/home/corlin/TauriTavern`（本地克隆，未编译、未提交）。

## 6. 用法速查

```bash
# 构建与验证（仓库根）
./node_modules/.bin/vitest run          # 全量单测
./node_modules/.bin/vue-tsc --noEmit    # 类型检查(10 条既有噪声)
node scripts/sync-version.mjs           # package.json → manifest.json + ?ver= 缓存戳
./node_modules/.bin/vite build          # 产出 dist/（含 brotli wasm）
```

```bash
# 发布到本 fork（这台机器已装 gh 并登录，见 AGENTS.md）
git add -A && git commit -m "..."
git push mine main                      # mine = github.com/28hhkjhj/ST-BaiBai-Image
```

酒馆端：扩展面板更新柏宝绘 → 刷新页面（缓存戳变化即会重新拉包）。
