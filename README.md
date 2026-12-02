# EarScribe · 听写间

**Self-hosted Web edition · 自托管 Web 版**

[English](#english) · [简体中文](#简体中文)

## English

EarScribe turns English audio and transcripts into dictation exercises with spaced error review. This edition runs the Web app, Node.js server, and material-processing worker on Linux, macOS, or Windows.

- Import local media and transcripts, Bilibili and YouTube links, and curated ELLLO, IELTS, TOEFL, and Cambridge materials. Keep reusable page selectors and cleanup rules in the Import Rule Library.
- Review and confirm transcripts, import original subtitles from Immersive Translate, and export the reviewed subtitles directly as SRT.
- Organize practice in Collections with generated or custom covers. Track activity in the Study Calendar, follow an Auto Daily Plan, and control playback and review with customizable keyboard shortcuts.
- Optional edge AI runs without PyTorch. Runtime profiles include CPU, Intel NPU via OpenVINO, AMD GPU via DirectML and Vulkan, and NVIDIA GPU via CUDA. Availability depends on the host and inference task.
- Choose from six Studio palettes. The dynamic SVG app icon follows your palette.

| Branch                                                            | Edition                                                                                                                                                        |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`web`](https://github.com/yanhexiong/EarScribe/tree/web)         | Self-hosted Web with Node.js 24 and pnpm 10                                                                                                                    |
| [`windows`](https://github.com/yanhexiong/EarScribe/tree/windows) | Windows 10/11 desktop app built with Tauri and Rust. Download the installer or portable ZIP from [Releases](https://github.com/yanhexiong/EarScribe/releases). |

### Run from source

```console
git clone --branch web --single-branch https://github.com/yanhexiong/EarScribe.git
cd EarScribe
corepack pnpm install --frozen-lockfile
corepack pnpm build
corepack pnpm start
```

Open `http://127.0.0.1:4317`. If you download an `earscribe-web-<version>.tar.gz` release, the server, worker and frontend are already built. Extract it, install dependencies and run `corepack pnpm start` from the extracted directory. [Releases](https://github.com/yanhexiong/EarScribe/releases)

## 简体中文

听写间把英文音频和文稿制作成听写练习，并安排错题间隔复习。自托管版可在 Linux、macOS 或 Windows 上运行网页、Node.js 服务和材料处理 Worker。

- 导入本地音视频与文稿、B 站和 YouTube 链接，以及 ELLLO、雅思、托福和剑桥精选材料。在解析规则库维护可复用的网页选择器和清洗规则。
- 校对并确认文稿，导入沉浸式翻译提供的原文字幕，并直接导出校对后的 SRT。
- 用自动生成或自定义封面管理合集，在学习日历查看活动，按照自动每日计划复习，使用自定义键盘快捷键控制播放与复习。
- 可选端侧 AI 无需 PyTorch，支持 CPU、Intel NPU（OpenVINO）、AMD GPU（DirectML 与 Vulkan）和 NVIDIA GPU（CUDA）。可用能力取决于服务主机与具体推理任务。
- 提供六套工作室配色，SVG 应用图标随配色切换。

| 分支                                                              | 版本                                                                                                                         |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| [`web`](https://github.com/yanhexiong/EarScribe/tree/web)         | 自托管 Web 版，使用 Node.js 24 和 pnpm 10                                                                                    |
| [`windows`](https://github.com/yanhexiong/EarScribe/tree/windows) | Windows 10/11 桌面版，使用 Tauri 与 Rust。从[发行页](https://github.com/yanhexiong/EarScribe/releases)下载安装包或便携 ZIP。 |

### 从源码启动

按上面的命令克隆 `web` 分支、安装依赖、构建和启动，然后访问 `http://127.0.0.1:4317`。如果下载发行版 `earscribe-web-<version>.tar.gz`，解压后安装依赖并运行 `corepack pnpm start` 即可。压缩包已包含前端、服务和 Worker 的构建产物。[发行页](https://github.com/yanhexiong/EarScribe/releases)

## Develop and test · 开发与测试

```console
corepack pnpm dev
corepack pnpm check
corepack pnpm test
corepack pnpm build
corepack pnpm test:e2e
```

- [Deployment and data paths · 部署与数据目录](docs/WEB_DEPLOYMENT.md)
- [Model provider setup](docs/API_INTEGRATION_GUIDE.en.md) · [模型服务接入](docs/API_INTEGRATION_GUIDE.md)
