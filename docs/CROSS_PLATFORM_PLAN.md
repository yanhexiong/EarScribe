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

### 桌面运行

- Rust 壳先显示包内启动页，再以隐藏控制台启动一个 Node 24 Fastify 服务。`LISTENING_HOST=127.0.0.1` 与 `LISTENING_PORT=0` 使系统分配回环端口，窗口收到 stdio 就绪消息后打开 `http://127.0.0.1:<port>/?platform=windows`。Web 与 API 同源，音频范围请求和文件下载由 WebView2 处理，其他 HTTP(S) 地址交给系统浏览器。浏览器存储按本次服务的端口划分，已保存的草稿及学习数据由 SQLite 持久化。
- 服务检查新的队列任务、延期重试、过期租约和派生重建。入队、启动草稿和重试会唤醒同一个 worker。worker 等待当前推理或导出结束，连续空闲 180 秒后退出。刚退出时有新任务会重新启动。桌面新库在 SQLite 初始化事务中建立空派生投影，空队列启动时只有一个 Node server。
- 再次启动应用会聚焦已有窗口。关窗时壳发送 stdio 关机指令，服务向 worker 发 Node IPC 并等待退出。控制管道的 EOF 也触发关闭。Windows Job Object 持有服务与所有后代进程，宿主异常退出时由系统清理。启动失败可在启动页重试或打开日志目录。日志记录生命周期与启动错误代码。 [Windows Job Objects](https://learn.microsoft.com/windows/win32/procthread/job-objects)
- 首次打开可分别选择项目与学习数据目录、扩展与模型目录及界面语言。Windows 默认目录分别为 `%LOCALAPPDATA%\Listening` 和 `%LOCALAPPDATA%\ListeningExtensions`。已有 SQLite 保留原偏好，新库偏好随建库事务写入。勾选的扩展进入后台任务队列。
- 桌面壳在 `app_config_dir()/desktop-config.json` 原子保存两条目录、语言和窗口位置。关窗时记录普通窗口矩形和最大化状态。重开时按当前显示器工作区和 DPI 校验尺寸。若原显示器已断开，窗口回到主屏。 [Win32 窗口位置](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getwindowplacement)
- 「设置 → 存储位置」可修改路径、查看两个已生效目录的分配字节数，或打开学习目录下的 `logs/`。占用扫描在后台执行，跳过目录联接与符号链接。可在这里重新打开初始化向导，预填两条当前路径，从向导返回时重新启动原服务。主窗口须位于当前活动服务的回环端口才能调用这些桌面命令。Windows 隐藏网页配对卡，Web 和 Android 保留多端入口。 [Win32 文件分配大小](https://learn.microsoft.com/windows/win32/api/winbase/ns-winbase-file_standard_info)
- `LISTENING_DATA_DIR` 覆写学习目录并跳过向导。`LISTENING_EXTENSIONS_DIR` 优先于扩展配置，兼容 `LISTENING_CACHE_DIR` 回退。已有版本可继续从旧数据目录和缓存读取组件，新安装写入扩展目录。验证向导应使用 `LISTENING_DESKTOP_CONFIG_DIR`、`LISTENING_DESKTOP_DEFAULT_DATA_DIR` 和 `LISTENING_DESKTOP_DEFAULT_EXTENSIONS_DIR` 隔离真实配置和默认目录，并保持两个活动路径覆写变量未设置。
- 学习目录包含 `logs/desktop.log` 和 `Cache`。每用户程序默认安装到 `%LOCALAPPDATA%\Programs\Listening`，与 `%LOCALAPPDATA%\Listening` 学习目录分开。NSIS 拦截含非 ASCII 字符、包含链接目录或与学习目录冲突的安装路径。壳配置和 WebView2 缓存也不能选为学习目录。卸载的可选壳数据清理限于应用标识符目录 `com.listening.desktop`。
- 打包版的服务和 worker 共用随包的 x64 `node.exe`。开发时按 `LISTENING_NODE_BIN`、`PATH` 查找并校验 Node 24。可执行文件和分发文件使用 ASCII 名称 `Listening`。简体中文窗口标题为「听写间」，英文窗口标题为 `Listening`。

### PowerShell 7 构建

本机构建需 Windows x64、Node 24、pnpm 10.34.5、Rust stable（`x86_64-pc-windows-msvc`）、Visual Studio C++ Build Tools 与 Windows SDK。下列命令在 PowerShell 7 运行。

```powershell
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
$env:npm_config_script_shell = (Get-Command pwsh).Source
$scratch = [IO.Directory]::CreateTempSubdirectory('listening-desktop-').FullName
$env:LISTENING_DATA_DIR = Join-Path $scratch 'study'
$env:LISTENING_EXTENSIONS_DIR = Join-Path $scratch 'extensions'
$env:LISTENING_DESKTOP_CONFIG_DIR = Join-Path $scratch 'shell'
$env:LISTENING_CACHE_DIR = Join-Path $scratch 'cache'
corepack pnpm install --frozen-lockfile
corepack pnpm check
corepack pnpm test
corepack pnpm build
Push-Location apps/desktop/src-tauri
cargo fmt --all --check
cargo check --locked
cargo test --locked
Pop-Location
corepack pnpm desktop:portable
node scripts/verify-desktop-backend.mjs
```

- `corepack pnpm desktop:dev` 编译共享代码并启动开发窗口。`corepack pnpm desktop:portable` 用 Tauri `build --no-bundle` 生成 `artifacts/windows-tauri/listening-portable/EarScribe.exe` 与同目录的静态后端。分发时保留整个目录。`desktop:build` 和 `package:windows:installer` 用于正式制作安装程序和 ZIP。
- NSIS 采用每用户安装。安装器和卸载器按 Windows 用户显示语言自动选择简体中文或英文，所有中文区域使用简体中文。所需 WebView2 在目标机器缺失时由在线引导安装。可用 `corepack pnpm desktop:build --offline-webview` 生成含 WebView2 离线运行库的安装包。`artifacts/windows-tauri/` 下的产物为 `Listening_0.1.0_x64-setup.exe`、`listening-portable/` 和 `listening-tauri-windows-x64.zip`。Tauri 同时保留 `release/bundle/nsis/` 中原始安装包。免安装版需要目标机器已有 WebView2。更新 Tauri CLI 时需复核仓库中固定版本的 NSIS 模板和路径检查。 [Tauri Windows 安装程序](https://v2.tauri.app/distribute/windows-installer/)
- GitHub Actions 的 `Windows CI` 检查 `windows` 分支。推送版本标签会触发 `Windows release`，发布 `EarScribe_<version>_x64-setup.exe`、`earscribe-windows-x64.zip` 和 `SHA256SUMS.txt`。仓库的 `pnpm dev` 和默认 `pnpm start` 保持常驻 Worker，可用 `LISTENING_WORKER_MODE=on-demand` 切换为按需启动。

Tauri 在打包时用 esbuild 将 Node 服务与按需 worker 各自编译为静态 ESM 文件，随包提供静态前端、Python 脚本、Hunspell 词典和 PDF.js 文字层资源。`listening-backend/` 不含 `node_modules`、工作区清单或锁文件。HTML 提取沿用 Readability 和 jsdom，jsdom 的样式表内联，页面脚本保持禁用。PDF.js 从 `assets/pdfjs/` 读取解析模块、worker、CMap、字体和 WASM。媒体工具、Echogarden、Python 环境和模型由用户按需安装。旧浏览器便携版继续使用 pnpm 部署。 [pnpm 10 可搬移部署](https://pnpm.io/10.x/cli/deploy)

### 扩展组件

「设置 → 扩展组件与本地依赖」显示可选软件和模型的来源、空间以及当前任务。安装走现有队列，可取消或重试，并使用应用网络代理设置。Windows x64 的媒体工具使用 Gyan Essentials ZIP 并验证 SHA-256。`LISTENING_FFMPEG_DOWNLOAD_URL` 和 `LISTENING_FFMPEG_DOWNLOAD_SHA256` 可指定镜像与校验值，本机验收用回环 ZIP。工具按显式 `LISTENING_FFMPEG_BIN` / `LISTENING_FFPROBE_BIN`、受管目录、系统 PATH 查找，源码运行仍可使用 npm 安装器。 [Gyan FFmpeg builds](https://www.gyan.dev/ffmpeg/builds/)

本地推理和 PDF 环境复用已有 Python 安装器，需要 uv 或可用的 Python。Whisper、英文 CTC、字幕 OCR 模型及 Echogarden DTW 均可按需安装。媒体工具缺失时可继续导入纯文本、SRT 和带文字层的 PDF，播放已导入素材，使用练习、复习、备份以及无配套音频的 DOCX 导出。字幕 OCR、语音转写、声学对齐、PDF 讲义及音视频处理根据所选功能提示所需的组件。

「设置 → 下载代理」的本机预设填入地址和启用状态，保存后应用于视频信息、YouTube 字幕和受管组件下载。发现页的抓取失败提示可直达代理设置。扫描件和图片导入通过 MinerU 解析，缺少配置时可打开设置中的解析卡和接入教程。

设置顶部显示扩展目录和已安装组件占用。音视频工具组将 Echogarden 放在 FFmpeg 下，本地 AI 组将 Whisper、英文 CTC 与字幕 OCR 放在推理运行时下。PDF 环境单列在文档导出组。新组件使用扩展目录下的 `ffmpeg/`、`echogarden/`、`local-runtime/`、`pdf-export/` 和 `models/`，模型分别位于 `models/whisper/`、`models/english-ctc/`、`models/subtitle-ocr/`。

## Android

在安卓 Chrome 打开 HTTPS 站点，配对桌面服务后，可从菜单将听写间添加到主屏幕。PWA 预缓存构建时生成的页面代码、样式、图标和应用壳，含离线时返回的路由页。系统安全区由 `viewport-fit=cover` 和 CSS inset 处理。局域网 IP 的普通 HTTP 页面可在线访问，浏览器的 Service Worker 和安装体验需要安全上下文。 [Service Worker 的安全上下文要求](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API)

APK 使用同一份 Web 构建和独立的 Capacitor 配置。WebView 载入包内资源，远程请求仍由应用传输层发向配置的 HTTPS 服务。外链交给 Android 浏览器。Android Studio 需要 SDK 36，构建使用 JDK 21。 [Capacitor Android 环境](https://capacitorjs.com/docs/getting-started/environment-setup) [系统安全区](https://capacitorjs.com/docs/apis/system-bars)

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @listening/android sync
pnpm --filter @listening/android open
pnpm --filter @listening/android build:debug
```

GitHub Actions 的 `Build Android debug APK` 工作流在带 Android SDK 的 runner 上生成并上传调试 APK。Android Studio 可以用于本机调试及发布签名，发布签名密钥由发布者在其环境中提供。本轮 Linux 宿主已生成 Android 工程和同步 Web 资源。APK 编译和真机安全区由具备 JDK、SDK、Gradle 的环境验证。

后续离线学习可按单元显式选择下载，用服务标识、练习版本和媒体哈希隔离缓存。离线提交需要持久队列，重连时复用已有 `submissionId` 和版本冲突保护，合并复习事件和草稿前需确认服务身份。当前交付的离线范围是应用壳及现有草稿暂存。
