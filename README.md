# 棱题 · PrismQ Community（开源自托管 AI 刷题与智能组卷平台）

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

一套开箱即用、完全开源自托管的极简 AI 刷题、智能组卷与多端同步学习平台（当前社区版同步至 **`v2.7.6`**）。涵盖 **Web / PWA（暗黑 Obsidian + 日间双主题 + PTA 测试主题）**、**Android 原生客户端（Kotlin + Jetpack Compose）**、**微信小程序端** 以及 **Go + C++17 高性能混编后端底座**，支持 DeepSeek / OpenAI 兼容 AI 一键解析、决策者-执行者双模型与图文多模态导题、BGE-M3 语义检索与聚类、独立内核级 OJ 编程题沙箱、Docker Compose + PostgreSQL 一键独立部署。

---

## 核心功能亮点

1. **Go + C++17 高性能混编后端（零前端改动、平滑可演进）**：
   - **Go 边缘网关 (`ksb-gateway`)**：内置于应用容器监听 `:3000` 并托管内部 Node Worker（`:3001`），提供动态 Gzip 静态资源托管与 SPA 回退、32 MiB 字节上限 LRU 媒体缓存、高并发滑动窗口限流（45/150/600）、SSE 零缓冲反代与统一安全响应头，同时完整保留扫描探针/爬虫审计逻辑。
   - **C++17 Node-API 计算加速核 (`ksb_core.node`)**：基于 ABI 稳定的 N-API v8 与 zlib（零 `node-gyp` 依赖），在进程内加速 `bge-m3` 向量 L2 归一化 / 批量余弦 Top-K / 贪心错题聚类、RGBA 选项截图绿点检测脱敏、原生 PNG 编码及 HUSTOJ `compare_zoj` 输出比对（无原生模块环境自动静默回退 TypeScript）。
   - **Go + C++17 独立 OJ 判题微服务 (`kaoshibao-oj`)**：支持 Python 3 / C / C++ / JavaScript / TypeScript / Java 21，使用 C++17 `ksb-oj-runner`（`fork + setpgid + setrlimit + wait4 + /proc/<pid>/status`）精确统计 CPU 耗时与真实峰值 RSS 内存，支持 HUSTOJ `.in/.out`、OI/ACM 模式及 FPS XML 导入。
2. **多端同步与原生体验（Web + PWA + Android + 微信小程序）**：
   - **Web / PWA**：支持 PC 与移动端响应式适配、亮/暗色主题与 PTA 测试主题切换、护眼模式、全格式智能表格渲染（Markdown 管道表 / 制表符 TSV 表 / 空格对齐数据表）、A4 打印视图与 Excel/Word 导出。
   - **Android 原生客户端**：`com.prismq.app`（Jetpack Compose 纯原生架构），支持多账号本地数据严格隔离（DataStore 分域 + Keystore AES-256-GCM）、120Hz 丝滑切题、AI 深度讲题、独立校题 Activity、整包 Web Bundle 资源包热更新（免重装 OTA），构建参数 `-PPRISMQ_SERVER_URL=https://your-domain.com` 可自定义服务器地址。
   - **微信小程序端**：`kaoshibao-miniprogram/` 目录内置完整小程序代码，支持微信一键登录/账号绑定、自测组卷、考试防切屏与 AI 一键解析。
3. **图文多模态与双模型智能导题**：
   - 统一 `kaoshibao.qbank.v1` JSON Schema（`GET /api/import/schema.json`），支持 `.xlsx` / `.xls` / `.csv` / `.docx`（Word 表格+内嵌 `<table>` 转 Markdown+题图）/ `.pdf`（空间行重构+题图坐标穿插）/ 图片单图 / `.txt` / `.md` / `.json` / `.gift`（Moodle GIFT）与 Aiken 格式。
   - **决策者-执行者双模型架构**：管理员可自由配置高能力决策模型与高性价比执行模型协作规划/抽取/终审，支持单模型自动回退；对普通成员隐藏底层模型名与技术细节。
   - **选项截图 5 图合批视觉识别与防剧透脱敏**：自动将在线作业绿点选项截图左侧绿点中性灰化防止剧透答案，并发批量识别转写文字或判断题（`✓/✗` 自动映射语义答案），纯图像选项精确保留实际选项数量。
   - **题库重导与新老同屏比对**：支持 Word/Excel 重导与现库图文骨架配对、全字段差异高亮、原地更新保留刷题记录。
4. **BGE-M3 语义向量与 AI 引擎**：
   - 支持配置 OpenAI 兼容 Embedding 服务（如 `bge-m3`），实现全局语义/混合搜题、相似真题「举一反三」、错题薄弱知识点聚类与 AI 讲题 RAG 增强。
   - 支持 AI 异步建库、全库异步校题（SSE 进度推送）、AI 流式补全答案解析（`/api/ai/repair-stream`）、管理员精细化 AI Token/速度遥测与调用日志监控。
5. **全模式刷题、协同分享、在线考试与安全防护**：
   - 顺序续刷、乱序与原地重洗牌、默认按题型分类排序、章节/难度/星级筛选、背题/斩题/收藏笔记与考情知识点分析。
   - 题库 `BK-` 分享码/短链/二维码、只读分享禁导出禁克隆、公开转私有即时回收订阅访问权。
   - 全服考试与一键开考、8 位分享码/口令、整卷/单题双模式与右侧进度预览、防切屏/分屏监控与试卷生成日志复查。
   - 内置安全响应头（CSP/HSTS）、CORS 白名单、SSRF 防护、ClamAV 查毒（可选）/防宏/Zip 炸弹拦截、Excel 公式防注入、扫描探针拦截、反爬虫守卫与 3 天日志自动清理。

---

## 一键部署到 Docker 服务器

```bash
# 1. 复制环境变量配置并修改数据库密码、域名、JWT 与 OJ 鉴权密钥
cp .env.example .env

# 2. 启动 PostgreSQL 17、Go+C++ OJ 隔离沙箱与 Go+Node+C++ 主应用
docker compose up -d --build

# 3. 查看服务状态
docker compose ps
```

默认访问地址：`http://<服务器IP>:3000`（生产上线建议前置 OpenResty / Nginx 开启 HTTPS，配置参考 [deploy/nginx.conf.example](deploy/nginx.conf.example)）。

**首次启动说明**：系统不内置任何测试账号。首次打开页面时将引导创建第一个账号，**第一个注册的用户会自动成为系统管理员（admin）**，后续注册的用户均为普通成员（member）。

---

## Android 与微信小程序自建配置

- **Android 客户端**：构建前在 `android/gradle.properties` 或命令参数中传入 `-PPRISMQ_SERVER_URL=https://你的域名` 即可将端点编译并混淆加密进客户端。
- **GitHub Actions 自动构建 APK 并发布到 Release**：仓库已内置 [`.github/workflows/android-release.yml`](.github/workflows/android-release.yml)，每次推送至 `main` 分支或推送 `v*` 标签都会自动运行单元测试、编译 Release APK、生成 `.sha256` 校验文件并上传更新到 GitHub Releases。
  - 可在仓库 **Settings -> Secrets and variables -> Actions** 中配置以下可选项：
    - Secrets：`ANDROID_KEYSTORE_BASE64`（`.jks` 密钥库 Base64 编码）、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`（不配置时自动回退调试签名）。
    - Variable：`PRISMQ_SERVER_URL`（构建时自动注入的自定义服务端地址）。
- **微信小程序**：修改 `kaoshibao-miniprogram/project.config.json` 中的 `appid` 及 `kaoshibao-miniprogram/utils/config.js` 中的 `DEFAULT_BASE_URL` 后用微信开发者工具上传。

---

## 本地开发与自动化测试

```bash
npm install
npm run dev    # 未配置 DATABASE_URL 时自动使用本地 ./data/pglite
npm test       # 运行服务端与 API 自动化集成测试（66/66）
npm run build  # 构建前端与服务端生产产物
```

Go 后端单元测试（需 Go 1.22+）：

```bash
cd backend-go
go test -v ./...
```

Android 单元测试：

```bash
cd android
./gradlew testDebugUnitTest
```

---

## 开源协议

本项目采用 **[MIT License](LICENSE)** 开源协议，允许自由使用、修改与分发，保留版权与许可声明即可。
