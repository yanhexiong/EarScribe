# EarScribe · 听写间

**Windows desktop edition · Windows 桌面版**

[English](#english) · [简体中文](#简体中文)

## English

EarScribe is a personal English dictation workspace. Turn audio and transcripts into cloze exercises, check your original answers after submission, and revisit mistakes through spaced review with the original sentence and audio.

- **Import and prepare.** Bring in local media and transcripts, Bilibili or YouTube links, and curated materials from ELLLO, IELTS, TOEFL, and Cambridge. The Import Rule Library stores reusable page selectors and cleanup rules. Correct and confirm the transcript before creating cloze exercises and publishing.
- **Work with subtitles.** Import original English SRT, VTT, or ASS subtitles, including SRT files exported by Immersive Translate. Review timestamps and match text to audio in the subtitle workspace, then export the reviewed subtitles directly as SRT.
- **Study and review.** Organize units into Collections with generated or custom covers. Study Calendar tracks activity, Auto Daily Plan schedules practice and due reviews, and customizable keyboard shortcuts control dictation playback and review.
- **Run supported AI tasks locally.** The optional edge inference stack runs without PyTorch and supports speech transcription, text–audio alignment, and subtitle OCR. Available backends depend on the task and hardware. Profiles include CPU, Intel NPU via OpenVINO, AMD GPU via DirectML and Vulkan, and NVIDIA GPU via CUDA. See [edge inference benchmarks](docs/EDGE_INFERENCE_BENCHMARKS.md).
- **Make the Studio yours.** Choose Pine, Slate, Sand, Indigo, Graphite, or Midnight. The dynamic SVG app icon follows the selected palette.

|                     | [`windows`](https://github.com/yanhexiong/EarScribe/tree/windows) · Windows 10/11 desktop (Tauri) | [`web`](https://github.com/yanhexiong/EarScribe/tree/web) · Self-hosted Web |
| ------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Start               | Install the Windows x64 setup, or extract the portable ZIP and run `EarScribe.exe`                | Run the bundled server and worker with Node.js 24 and open it in a browser  |
| Build tools         | Node.js 24, pnpm 10, and the Rust MSVC toolchain                                                  | Node.js 24 and pnpm 10. No Rust toolchain required.                         |
| Data and extensions | Choose Windows folders in the app                                                                 | Configure paths in the server environment                                   |
| Local inference     | Set up compatible optional runtimes in the desktop app                                            | Configure runtimes on the server host                                       |

### Install on Windows

Run `EarScribe_<version>_x64-setup.exe`, or fully extract `earscribe-windows-x64.zip` and open `EarScribe.exe`. GitHub Actions builds the installer and portable ZIP for version tags. The first-run wizard lets you select the study data and extension folders. You can reuse an existing study data folder. The default is `%LOCALAPPDATA%\Listening`. [GitHub Releases](https://github.com/yanhexiong/EarScribe/releases)

For a browser and server deployment on Linux, macOS, or Windows, see the [self-hosted Web edition](https://github.com/yanhexiong/EarScribe/tree/web).

## 简体中文

听写间是个人英语听写与间隔复习工作台。把音频和文稿制作成挖空练习，提交后按原始答卷订正，复习时结合原句、原音频和历次错误。

- **导入与制作。** 支持本地音视频和文稿、B 站与 YouTube 链接，以及 ELLLO、雅思、托福和剑桥系列精选材料。在解析规则库保存可复用的网页选择器和清洗规则。确认文稿后再制作挖空并发布。
- **字幕处理。** 支持导入英文原文 SRT、VTT、ASS 字幕，包括由沉浸式翻译导出的 SRT。在字幕工作区检查时间码、校准文字与音频，再直接导出校对后的 SRT。
- **学习与复习。** 用自动生成或自定义的封面区分合集，在学习日历查看活动，由自动每日计划安排听写和到期复习，并用自定义键盘快捷键控制听写播放与复习。
- **可选端侧 AI。** 本地语音转写、音文对齐与字幕 OCR 无需 PyTorch。可用后端取决于硬件和任务，包含 CPU、Intel NPU（OpenVINO）、AMD GPU（DirectML 与 Vulkan）和 NVIDIA GPU（CUDA）。见[端侧推理基准](docs/EDGE_INFERENCE_BENCHMARKS.md)。
- **工作室配色。** 提供松绿、蓝灰、暖纸、靛蓝、石墨和午夜六套配色，SVG 应用图标随配色切换。

|            | [`windows`](https://github.com/yanhexiong/EarScribe/tree/windows) · Windows 10/11 桌面版（Tauri） | [`web`](https://github.com/yanhexiong/EarScribe/tree/web) · 自托管 Web 版 |
| ---------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| 启动       | 安装 Windows x64 安装包，或解压便携版并运行 `EarScribe.exe`                                       | 用 Node.js 24 启动服务和后台任务，在浏览器中访问                          |
| 构建工具   | Node.js 24、pnpm 10 和 Rust MSVC 工具链                                                           | Node.js 24 与 pnpm 10，无需 Rust                                          |
| 数据与扩展 | 在界面中选择 Windows 文件夹                                                                       | 通过服务端环境变量配置路径                                                |
| 本地推理   | 在桌面版中配置兼容的可选运行环境                                                                  | 在服务所在主机上配置运行环境                                              |

### Windows 安装

运行安装包 `EarScribe_<version>_x64-setup.exe`，或完整解压便携文件 `earscribe-windows-x64.zip` 再运行 `EarScribe.exe`。GitHub Actions 由版本标签触发构建安装包和便携 ZIP。首次启动可选择学习数据和扩展目录，也可继续使用已有数据，默认数据目录是 `%LOCALAPPDATA%\Listening`。[下载发行版](https://github.com/yanhexiong/EarScribe/releases)

如果希望在 Linux、macOS 或 Windows 上自行部署服务和浏览器界面，请参阅[自托管 Web 版](https://github.com/yanhexiong/EarScribe/tree/web)。

## Develop and build · 开发与构建

Use Node.js 24 and pnpm 10. 使用 Node.js 24 和 pnpm 10。

```powershell
corepack pnpm install --frozen-lockfile
corepack pnpm dev
```

The development UI is at `http://127.0.0.1:5173` and the API is at `http://127.0.0.1:4317`. The command also starts the material-processing worker. 开发界面使用 5173 端口，API 使用 4317 端口，同时启动材料处理 Worker。

```powershell
corepack pnpm build
corepack pnpm start
```

The production web UI and API share `http://127.0.0.1:4317`. Set `LISTENING_PORT` to change the port or `LISTENING_DATA_DIR` to select a data directory. The Linux default is `~/.local/share/listening`. 生产界面与 API 共用 4317 端口，可用 `LISTENING_PORT` 修改端口，以 `LISTENING_DATA_DIR` 指定数据目录。Linux 默认数据目录为 `~/.local/share/listening`。

For Windows desktop development on the `windows` branch, install the Rust MSVC toolchain, Visual Studio C++ Build Tools with a Windows SDK, and WebView2 Runtime. 在 `windows` 分支开发 Windows 桌面版还需要 Rust MSVC 工具链、包含 Windows SDK 的 Visual Studio C++ Build Tools 和 WebView2 Runtime。

```powershell
corepack pnpm desktop:dev
corepack pnpm desktop:build
corepack pnpm desktop:portable
```

`desktop:build` writes the installer and portable ZIP to `artifacts/windows-tauri`. `desktop:portable` builds the unpacked portable directory. `desktop:build` 将安装包和便携 ZIP 写入 `artifacts/windows-tauri`，`desktop:portable` 生成已解包的便携目录。

## Verify · 验证

```powershell
corepack pnpm check
corepack pnpm test
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --locked
corepack pnpm test:e2e
```

Tests use isolated data, synthetic media, and mock providers. 测试使用临时数据目录、合成媒体和模拟服务，真实模型密钥与个人学习数据应留在仓库之外。

## Documentation · 文档

- [Provider setup in English](docs/API_INTEGRATION_GUIDE.en.md) · [API 接入教程](docs/API_INTEGRATION_GUIDE.md)
- [Import rules and formats · 解析规则与文件格式](docs/PARSER_AND_API_GUIDE.md)
- [Local English alignment · 本地英文对齐](docs/ENGLISH_CTC_SETUP.md)
- [Requirements · 需求与验收](docs/PLAN.md) · [Architecture · 技术实现](docs/TECHNICAL_DESIGN.md)
- [Implementation status · 实施与验证记录](docs/IMPLEMENTATION_STATUS.md)
