# 听写间跨平台架构与构建

听写间共享 TypeScript 业务层、SQLite 数据库和 React 界面。桌面服务负责导入、推理、任务和数据持久化。Windows 版由 Tauri 2 启动本机服务，以 WebView2 加载同源界面。Android 用浏览器 PWA 或 Capacitor WebView 连接选定的桌面服务。

```mermaid
flowchart LR
    Web[浏览器与 PWA] --> Client[共享 React 页面与 ApiTransport]
    Win[Tauri 2 / WebView2] --> Client
    Android[Android WebView] --> Client
    Client -->|本机 API 或 HTTPS 配对| Server[Fastify 服务]
    Win -->|stdio 就绪和关机| Server
    Server -->|队列唤醒| Worker[按需 worker]
    Server --> Data[(SQLite 和媒体)]
    Worker --> Data
```

## 运行边界

| 能力                                                     | Web 与本机服务                               | Windows 桌面版               | Android PWA / Capacitor                  |
| -------------------------------------------------------- | -------------------------------------------- | ---------------------------- | ---------------------------------------- |
| 今日、每日计划、书架听写、整单元复盘、错词归纳、间隔复习 | 支持                                         | 支持                         | 连接桌面后支持，数据写入同一服务         |
| 音频、视频、字幕和文档导入                               | 桌面服务处理                                 | 桌面服务处理                 | 可访问共享页面，导入和处理在桌面执行     |
| ASR、OCR、CTC 本地推理                                   | 服务所在机器安装 Python 依赖和模型           | 同左，使用 Windows venv 路径 | 推理运行在配对的桌面，手机不安装推理环境 |
| DOCX 和讲义 ZIP                                          | 桌面生成并下载                               | 同左，PDF 需要额外文档环境   | 授权后从桌面下载                         |
| 离线                                                     | 浏览器缓存应用壳，有既有本浏览器听写草稿暂存 | 同一窗口内可用既有暂存       | 应用壳可打开，练习、音频和复习离线包待做 |

- `packages/contracts` 按材料、练习、学习、复习、状态等职责组织，`@listening/contracts` 仍提供原来的导出入口。领域层没有 Node、数据库或远程调用依赖。
- 平台规则在 `packages/platform/src/platform.ts`，由 `@listening/runtime` 暴露给桌面应用。`materials` 只依赖下层平台包，不经过 runtime。数据目录覆写和 Linux 的旧路径保留。Windows 默认 `%LOCALAPPDATA%\Listening`，缓存目录为其 `Cache` 子目录，macOS 使用 `~/Library/Application Support/Listening` 与 `~/Library/Caches/Listening`。Windows 文件的实际访问限于安装目录和用户目录的 ACL，POSIX 使用文件模式。
- `ApiTransport` 统一超时、断连、应答封装、令牌请求头、媒体地址和下载凭证。`PlatformBridge` 负责导航、链接、文件下载、浏览器存储与服务连接。桌面浏览器从设置快捷入口新开一页，Windows 单窗口与触屏客户端在应用内导航。
- `pnpm check` 检查跨包内部深层路径、全库快照、领域依赖和设计变量，还禁止界面组件直发 fetch 或固定 API 前缀，禁止运行时模块自行拼 XDG、venv Python 路径或调用 `fchmodSync`。

## 启用多端接入

默认服务监听 `127.0.0.1`，拒绝外部 Host 和来源。令牌缺失时指定外部监听地址会使进程拒绝启动。多端模式是一位学习者对自己设备的配对，配对后可访问整个应用 API，请只给自己控制的设备使用。

桌面服务和反向代理同机时，服务继续监听回环接口。下面是在既有 HTTPS 代理后运行的例子。将域名换成代理实际提供且设备信任证书的域名。代理保留外部 `Host`，并覆盖传入的 `Forwarded` / `X-Forwarded-*`，向回环服务转发请求。

```sh
export LISTENING_HOST=127.0.0.1
export LISTENING_PORT=4405
export LISTENING_ALLOWED_HOSTS=listening.example.net
export LISTENING_ACCESS_TOKEN="$(node -p "require('node:crypto').randomBytes(32).toString('base64url')")"
pnpm start
```

PowerShell 可以用 `$env:LISTENING_HOST = '127.0.0.1'` 等语句设置同名环境变量。令牌生成命令是 `node -p "require('node:crypto').randomBytes(32).toString('base64url')"`，将结果保存在当前环境的 `LISTENING_ACCESS_TOKEN`。结束服务时可以清除变量。使用 `LISTENING_HOST` 指定具体的局域网 IP 也能直接运行 HTTP，令牌及数据此时不加密传输。Android 壳与可安装的远端 PWA 使用 HTTPS。

- 从同一域名打开 Web，不需要追加跨域来源。独立 Web 部署用 `LISTENING_ALLOWED_ORIGINS` 配置逗号分隔的精确来源，例如 `https://study.example.net`。启用配对时服务接受 `https://localhost`（Android）、`capacitor://localhost`、`tauri://localhost` 的预检，再对实际 API 请求验令牌。
- 在「设置与数据 → 多端接入」输入服务 HTTPS 地址和令牌，点「测试连接」，再保存。令牌通过 `Authorization: Bearer` 发送，保存在客户端的同源存储。服务的状态接口只返回模式和可监听地址。
- 媒体标签通过 20 分钟凭证读取音频、视频和帧图，前台会续期同一凭证。浏览器可按原媒体发 Range 并得到 `206`。备份、讲义下载使用仅匹配该地址的 2 分钟凭证。凭证由进程签发，服务进程重启会使其失效。与应用状态有关的请求和媒体响应不进入 PWA 缓存。
- 单独托管静态 Web 时，请将所有非静态、非 `/api` 的路径回退到 `index.html`，应用与 API 都从对应站点的根路径提供。Android 壳内的 `/settings` 来自包内资源，数据 API 指向配对的服务器。

## Windows

Windows 原生壳、安装器和便携包的构建说明见 [Windows 分支](https://github.com/yanhexiong/EarScribe/tree/windows)。本分支的 Node.js 部署见 [Web 自托管](WEB_DEPLOYMENT.md)。

## Android

在 Android 浏览器打开 Web 版即可使用 PWA。部署方法见 [Web 自托管](WEB_DEPLOYMENT.md)。
