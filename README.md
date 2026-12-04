# 棱题 · PrismQ Community（开源自托管 AI 刷题与智能组卷平台）

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

一套开箱即用、完全开源自托管的极简 AI 刷题、智能组卷与多端同步学习平台（当前社区版对应纯原生架构 `v2.5.8`）。涵盖 **Web / PWA（暗黑 Obsidian + 日间双主题）**、**Android 原生客户端（Kotlin + Jetpack Compose）** 以及 **微信小程序端**，支持 DeepSeek / OpenAI 兼容 AI 一键解析、全库异步校题与智能建库、全服考试与一键开考、动态均衡组卷、自建服务器 APK 与资源包 OTA 推送，以及 Docker Compose + PostgreSQL 一键独立部署。

---

## 核心功能亮点

1. **多端同步与原生体验（Web + PWA + Android + 微信小程序）**：
   - **Web / PWA**：支持 PC 与移动端响应式适配、亮/暗色主题切换、护眼模式、一键重置进度、A4 打印视图与 Excel/Word 导出。
   - **Android 原生客户端**：`com.prismq.app`（Jetpack Compose 纯原生架构），支持多账号本地数据严格隔离（DataStore 按用户分域 + Android Keystore AES-256-GCM 加密令牌）、120Hz 高刷新率丝滑切题、AI 深度讲题、独立校题 Activity、应用内异常日志收集，并可通过构建参数 `-PPRISMQ_SERVER_URL=https://your-domain.com` 编译并混淆写入你的自建服务器地址。
   - **微信小程序端**：`kaoshibao-miniprogram/` 目录内置完整小程序代码，与 Android 端保持一致的视觉交互体系，支持微信一键登录/账号绑定、自测组卷、考试防切屏与 AI 一键解析。
2. **服务器自托管 APK 更新 & 资源包热更新**：
   - 支持管理员在后台直接上传新版 Android `.apk`（也可放至 `./data/updates` 自动扫描或对接自有 `GITHUB_REPO`），自动解析真实 `AndroidManifest.xml` `versionCode`，通过 SSE 实时推送更新。
   - 支持 **Android 资源包热更新（Resource Pack OTA）**：零重复安装即可下发轻量远程配置与样式/参数增量更新包（带 SHA-256 校验与版本回退兜底）。
3. **行业规范数据契约 & 多格式智能导题**：
   - 统一 `kaoshibao.qbank.v1` JSON Schema（`GET /api/import/schema.json`）与标准文本规范，支持 `.xlsx` / `.xls` / `.csv` / `.docx`（Word）/ `.pdf` / `.txt` / `.md` / `.json` / `.gift`（Moodle GIFT）与 Aiken 格式。
   - **左右分栏智能录题工作台**：左侧带行号标准文本编辑器，右侧实时预览标准考题卡片、自动区分阻塞错误与建议警告。
4. **DeepSeek / OpenAI 兼容 AI 引擎（管理员权限严格隔离）**：
   - **AI 异步建库 & 全库 AI 异步校题（SSE 进度推送）**：将杂乱试卷或讲义清洗为规范题库，支持全题库异步校题审查答案与解析、合并编辑及一键修复异常题。
   - **AI 一键深度讲题 & 智能评级 & 按主题出题**：刷题与交卷后可一键触发考点总结与记忆口诀，并支持难度/星级评级与均衡组卷。
   - **权限隔离**：全局 AI Key 与模型配置仅系统管理员可见与管理；普通成员仅可配置个人 Key（或使用管理员开启的共享额度）。
5. **全模式刷题、题库共享与全服/组织在线考试**：
   - 顺序续刷（记忆断点）、乱序出题（支持原地重新洗牌不丢失本轮答题状态）、选项乱序、章节/题型/难度/星级筛选、背题模式、斩题过滤、收藏笔记与精准学习时长统计。
   - **题库协同分享与实时更新提示**：支持生成 `BK-` 前缀分享码/短链/二维码，共享题库更新后订阅者可收到实时更新提醒。
   - **全服考试 & 一键开考 & 严格防作弊**：支持全服考试广场与预设模板一键开考、8 位分享码/二维码邀请、入场口令、限制作答次数、切屏/分屏/录屏监测、倒计时强制交卷与排行榜看板。
6. **邮件验证码与通知服务（可选）**：
   - 支持管理员配置 SMTP 或 Resend 邮件服务，按需开启注册邮箱验证码校验、密码找回与考试成绩通知。

---

## 一键部署到 Docker 服务器

```bash
# 1. 复制环境变量配置并修改数据库密码、域名与 JWT 密钥
cp .env.example .env

# 2. 启动 PostgreSQL 17 容器与棱题 · PrismQ 应用容器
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
npm test       # 运行服务端与 API 自动化集成测试
npm run build  # 构建前端与服务端生产产物
```

Android 单元测试：

```bash
cd android
./gradlew testDebugUnitTest
```

---

## 开源协议

本项目采用 **[MIT License](LICENSE)** 开源协议，允许自由使用、修改与分发，保留版权与许可声明即可。
