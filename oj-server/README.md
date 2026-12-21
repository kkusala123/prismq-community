# kaoshibao-oj 独立程序判题微服务

`kaoshibao-oj` 是从主应用 `kaoshibao-app` 中剥离出来的无状态、零第三方 npm 依赖的程序代码编译与判题沙箱微服务（支持 HUSTOJ `.in/.out` + `compare_zoj`、Prepend/Template/Append 驱动拼接及无测试点题目工程检查），参考 `kaoshibao-clamav` 的容器隔离架构。

## 支持语言（6 种）

- **Python 3** (`python3 -I -B` + POSIX `rlimit` CPU/FSIZE/DATA 限制)
- **C** (`gcc -fno-asm -O2 -Wall -lm`)
- **C++ 17** (`g++ -fno-asm -O2 -Wall -lm --static -std=c++17`)
- **JavaScript** (`node --max-old-space-size=...`)
- **TypeScript** (`node --no-warnings --check` 与原生 Type-Stripping 运行)
- **Java 21** (`javac` + `java -XX:+UseSerialGC -XX:TieredStopAtLevel=1`)

## 安全隔离机制

- 运行于仅对内部开放的隔离网络 `oj_internal`（`internal: true`），无法访问外网、PostgreSQL 或 ClamAV。
- 以非特权用户 `ojrunner`（UID `10001`）启动。
- 容器根文件系统只读（`read_only: true`），仅挂载有限容量的可执行 `/tmp` `tmpfs`（`128m`）。
- 启用 `cap_drop: [ALL]`、`no-new-privileges: true`、`pids_limit: 128` 与 `mem_limit: 512m`。
- `/v1/*` 接口支持 `x-oj-token`（常量时间 SHA-256 比对）鉴权，防止未授权调用。

## HTTP 接口

- `GET /health`：返回服务健康状态、并发队列水位与 6 种语言运行时探测详情。
- `POST /v1/run`：执行自测代码运行（HUSTOJ `OJ_TR` 模式）。
- `POST /v1/judge`：执行多测试点/AST 工程判题并返回分数与 `AC/PE/PC/WA/CE/RE/TLE/MLE/OLE` 判定。

## 环境变量

- `OJ_PORT`：监听端口，默认 `3080`。
- `OJ_HOST`：监听地址，默认 `0.0.0.0`。
- `OJ_JUDGE_TOKEN`：内网调用共享密钥，建议生产环境配置随机 32 字节 Hex。
- `OJ_MAX_CONCURRENCY`：最大并发编译/运行槽位数，默认 `3`。
- `OJ_JUDGE_URL`（主站 `kaoshibao-app` 配置）：如 `http://oj:3080`。
- `OJ_FALLBACK_LOCAL`（主站配置）：远程不可达时是否允许本地开发回退，默认 `true`。
