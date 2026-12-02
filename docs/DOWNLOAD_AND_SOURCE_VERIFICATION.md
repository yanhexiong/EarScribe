# Phase 14C 下载与音源实测

实测日期为 **2026-12-03（UTC+08:00）**，平台为 Windows x64、PowerShell 7.7.0、Node 24.20.0。组件使用独立的 `scratch/live-download-test-data`，OCR 续传使用同级 `phase14c-ocr-resume`，音源使用独立 worker。应用代理配置为空，环境未设置 HTTP/HTTPS/ALL_PROXY。WinINET 静态代理已启用，PAC 未配置。国内镜像与 ModelScope CDN 直连成功。海外下载按目标和重定向节点选择系统代理或直连。下表速率按十进制计算，FFmpeg 单件还标出了安装任务显示值。

## 基础组件与端侧环境

FFmpeg 文件的地址前缀为 `https://registry.npmmirror.com/-/binary/ffmpeg-static/b6.1.1/`，实际 CDN 为 `cdn.npmmirror.com`。三个压缩件共 59,115,099 字节。导入独立取得的 1 MiB 分片之后，安装用时 3.389 s，包含剩余下载、校验、解包、执行和发布。Gyan 备用分支本次无需触发。

| 资源                          |                  字节 |                   秒 |               速率 | 验证                                                     |
| ----------------------------- | --------------------: | -------------------: | -----------------: | -------------------------------------------------------- |
| `ffmpeg-win32-x64.gz` 首段    |             1,048,576 |                0.268 |          3.91 MB/s | HTTP 206，写入安装器 `.part`                             |
| `ffmpeg-win32-x64.gz` 续传    |            28,532,731 | 约 1.064（进度区间） | 24.82 MB/s（显示） | 自 1 MiB 继续，合计 29,581,307 字节                      |
| `ffprobe-win32-x64.gz`        |            29,521,644 |    约 1.44（含请求） | 25.42 MB/s（显示） | SHA-256 通过                                             |
| `win32-x64.LICENSE.gz`        |                12,148 |    约 0.53（含请求） |  68.5 KB/s（显示） | SHA-256 通过                                             |
| GitHub `SHA2-256SUMS`         |                 1,595 |                2.370 |        0.0007 MB/s | HTTP 200                                                 |
| GitHub `yt-dlp.exe`           |            17,840,399 |                2.788 |          6.40 MB/s | HTTP 200，安装总耗时 6.124 s                             |
| CPU 推理环境                  | 618,965,794（安装后） |               40.076 |                  — | uv 建环境 6.991 s，安装依赖 29.586 s，其余用于校验与发布 |
| Whisper small.en，GGML Vulkan |           190,098,681 |               17.307 |         10.98 MB/s | 哈希校验与发布通过                                       |

yt-dlp 使用 `https://github.com/yt-dlp/yt-dlp/releases/download/2026.08.19/SHA2-256SUMS` 和 `https://github.com/yt-dlp/yt-dlp/releases/download/2026.08.19/yt-dlp.exe`。CPU 环境使用 Python 下载入口 `https://github.com/astral-sh/python-build-standalone` 与 `https://pypi.org/simple`。uv 子进程日志未记录逐包 HTTP 字节，独立 Python 安装目录为 71,601,019 字节，uv 缓存为 616,916,179 字节。GGML 模型实测地址为 `https://hf-mirror.com/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-small.en-q5_1.bin`。CPU 环境另通过下文 CTC 与 RapidOCR 的实际加载验证。

01:26 再用独立数据目录执行 yt-dlp 的真实 `component_install` 作业，报告下载 17,840,399 字节，6.328 s 后返回 `installed: true`，安装后的 `--version` 再次返回 `2026.08.19`。

```text
ffmpeg -version   -> ffmpeg version 6.1.1-essentials_build-www.gyan.dev
ffprobe -version  -> ffprobe version 6.1.1-essentials_build-www.gyan.dev
yt-dlp --version  -> 2026.08.19
Python            -> 3.11.16 [MSC v.1944 64 bit (AMD64)]
onnxruntime       -> 1.31.0
providers         -> ['AzureExecutionProvider', 'CPUExecutionProvider']
```

| 资产          | 通过的 SHA-256                                                     |
| ------------- | ------------------------------------------------------------------ |
| FFmpeg gzip   | `8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77` |
| FFprobe gzip  | `f309e6223ad89d2fe54bccd420a7709b66fd27540674e92309578ed491a43c8d` |
| 许可 gzip     | `d751d40ef8ba97bf46964ae203bf88e7c0027b5459946ac758403c1bb032523f` |
| yt-dlp exe    | `66674953fe251b89f4d08c5f0e35e0728679bd67ab3d7d05c0562af101dd3e7a` |
| GGML small.en | `bfdff4894dcb76bbf647d56263ea2a96645423f1669176f4844a1bf8e478ad30` |

### RapidOCR 模型

四个路径接在 `https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.4.0/onnx/` 后。HTTP 302 转至直连 `cdn-lfs-cn-1.modelscope.cn`。01:06:43 获取检测器 1 MiB（1.673 s，0.627 MB/s）。01:08:50 续传请求 `bytes=1048576-` 得到 `206 bytes 1048576-4745516/4745517`。

| 路径                                               | 实际返回字节 |    秒 |  MB/s | HTTP |
| -------------------------------------------------- | -----------: | ----: | ----: | ---: |
| `PP-OCRv4/det/ch_PP-OCRv4_det_infer.onnx` 续传     |    3,696,941 | 0.400 |  9.24 |  206 |
| `PP-OCRv4/rec/ch_PP-OCRv4_rec_infer.onnx`          |   10,857,958 | 0.576 | 18.85 |  200 |
| `PP-OCRv4/cls/ch_ppocr_mobile_v2.0_cls_infer.onnx` |      585,532 | 0.017 | 34.44 |  200 |
| `PP-OCRv5/rec/en_PP-OCRv5_rec_mobile_infer.onnx`   |    7,872,351 | 0.336 | 23.43 |  200 |

四个模型共 24,061,358 字节，均符合 RapidOCR 3.4.1 `default_models.yaml` 的 SHA-256。复查网络请求数为 0。`LISTENING_OCR_VERIFY_ONLY=1` 下运行 `subtitle-ocr.py --prepare-models`，1.321 s 打印 `ready` 并退出 0。缓存就绪后实际 `component_install` 作业耗时 3.383 s，返回 `installed: true` 并生成 `.ready`。

### 英文 CTC

- 来源为 `https://huggingface.co/Xenova/wav2vec2-base-960h/resolve/a19f851b3d42865797e410752b4c570c871e4825/onnx/model.onnx`。相同路径在 `https://hf-mirror.com/` 返回 HTTP 308 转官方，实际下载来自 `us.aws.cdn.hf.co`。固定 FP32 资产为 377,887,594 字节，SHA-256 为 `e46614273f03ff4b87923a965e417fa72004825522cb007c9c25633b8475490d`。
- 从 1,048,576 字节分片续传。45 个经 Content-Range 校验的 206 响应共 376,839,018 字节，耗时 16.032 s（23.51 MB/s）。校验、量化和发布耗时 6.961 s，总耗时 23.21 s。单连接恢复探测约 0.20 MB/s，以此增加固定资源的有序并行范围请求和串行回退。
- CPU INT8 模型为 122,446,098 字节，SHA-256 为 `c9567efbe9c1b350c00a89a4cc9afa8456e83f0a632847ac176db66d8dee9a4a`。ONNX Runtime 1.31.0 用 16,000 个 float32 样本进行真实 CPU 推理，返回有限的 float32 `logits [1,49,32]`。

## 实际音源目录、原文与音频

下列主路径经应用的 `safeFetch` 与导入 worker 验证。ETS 的系统 DNS 返回 198.18/15 保留地址，程序经 DoH 查到公开地址。记录保留可复现的请求地址，省略 CDN 短时签名查询。速度含请求延迟。

| 条目                    | HTTP |      字节 |    秒 |  MB/s | 实测地址                                                                                                                            |
| ----------------------- | ---: | --------: | ----: | ----: | ----------------------------------------------------------------------------------------------------------------------------------- |
| ELLLO Talks 目录        |  200 |    50,215 | 2.264 | 0.022 | `https://www.elllo.org/english/talks/index.htm`                                                                                     |
| ELLLO #55 原文          |  200 |    16,247 | 1.085 | 0.015 | `https://www.elllo.org/english/talks/051TLKS/055-Teagan-Dog.htm`                                                                    |
| ELLLO #55 MP3           |  200 | 1,285,876 | 3.977 | 0.323 | `https://elllo.org/Audio/ATLK/051TALKS/055-Teagan-Dog.mp3`                                                                          |
| IELTS Academic 官方目录 |  200 |   227,399 | 2.864 | 0.079 | `https://www.ielts.org/take-a-test/preparation-resources/sample-test-questions/academic-test`                                       |
| IELTS Part 1 PDF        |  200 |    92,292 | 1.918 | 0.048 | `https://ielts.org/cdn/computer-delivered-sample-tests-listening/ielts-listening-computer-delivered-note-completion-transcript.pdf` |
| IELTS Part 1 MP3        |  200 | 2,033,292 | 4.182 | 0.486 | `https://ielts.inspera.com/file/cil/content_item_53239007_189693163/audio?cacheable=true&assessmentRunId=189696078`                 |
| ETS 免费听力目录        |  200 | 1,276,211 | 2.844 | 0.449 | `https://www.ets.org/s/toefl/free-practice/listening.html`                                                                          |
| ETS large-print PDF     |  200 | 1,049,479 | 2.128 | 0.493 | `https://www.ets.org/pdfs/toefl/toefl-ibt-free-practice-test-large-print.pdf`                                                       |

ELLLO 刷新出 Mixers 20、Talks 20、Views 6。Mixers 与 Views 地址分别为 `https://www.elllo.org/english/Mixer.htm`、`https://www.elllo.org/english/index.htm`。#55 导入结果为 53,577 ms 音频与 843 字符原文。IELTS Part 1 为 127,081 ms 音频与 1,757 字符原文。两条任务均到达待校对。

IELTS Part 2–4 的音频入口使用 `https://ielts.inspera.com/file/cil/content_item_53239007_{item}/audio?cacheable=true&assessmentRunId={run}`，随后 302 转 CloudFront。原文使用 `https://ielts.org/cdn/computer-delivered-sample-tests-listening/ielts-listening-computer-delivered-{slug}-transcript.pdf`。下表均为 HTTP 200。额外探测省略 assessmentRunId 的四个地址均返回 403（619 字节，1.479–1.517 s）。

| Part | item / run              | slug                         | MP3 字节 / s / MB/s       | PDF 字节 / s / MB/s    |
| ---- | ----------------------- | ---------------------------- | ------------------------- | ---------------------- |
| 2    | `189692991 / 189695339` | `plan-map-diagram-labelling` | 1,024,152 / 3.954 / 0.259 | 74,970 / 1.494 / 0.050 |
| 3    | `189691940 / 189694885` | `sentence-completion`        | 553,706 / 3.685 / 0.150   | 36,914 / 1.510 / 0.024 |
| 4    | `189688623 / 189652254` | `table-completion`           | 4,350,350 / 4.444 / 0.979 | 30,822 / 1.489 / 0.021 |

ETS Habitat Selection 的切片地址前缀为 `https://www.ets.org/s/toefl/free-practice/Quickprep/`。最终 worker 21.460 s 完成，拼接音频 286,015 ms，并从 PDF 125–139 页抽出 4,781 字符讲话原文。额外探测 `listen3-0-2.mp3` 为 2,557,491 字节（2.466 s，1.037 MB/s），`listen5-0-4.mp3` 为 2,458,017 字节（2.502 s，0.982 MB/s）。

| MP3               | HTTP |    字节 |    秒 |  MB/s |
| ----------------- | ---: | ------: | ----: | ----: |
| `listen4-0-2.mp3` |  200 | 780,328 | 2.054 | 0.380 |
| `listen4-0-3.mp3` |  200 | 506,983 | 1.921 | 0.264 |
| `listen4-0-4.mp3` |  200 | 687,123 | 1.938 | 0.355 |
| `listen4-0-5.mp3` |  200 | 279,195 | 1.726 | 0.162 |
| `listen4-0-6.mp3` |  200 | 469,785 | 1.993 | 0.236 |
| `listen4-0-7.mp3` |  200 | 535,822 | 1.933 | 0.277 |
| `listen4-0-8.mp3` |  200 | 473,964 | 1.900 | 0.249 |
| `listen4-0-9.mp3` |  200 | 846,366 | 1.974 | 0.429 |

IELTS 和 ETS 的在线条目供个人非商业练习，保留原站署名与链接，适用来源网站的版权条款。IELTS 样题入口为 Academic，官方说明两种考试共用听力。ETS 内置与录音可匹配的官方旧版听力。新版 TOEFL 练习 PDF 可访问，本轮查看的 PDF 未提供可配对的音频 URL。剑桥雅思 4–19 与 TOEFL TPO 1–75 的材料包按用户提供的文件或链接整理。仓库验证材料使用合成内容。 [IELTS 样题](https://ielts.org/take-a-test/preparation-resources/sample-test-questions/academic-test) · [IELTS 版权声明](https://ielts.org/legal/ielts-copyright-and-trade-mark-statement) · [ETS 使用条款](https://www.ets.org/legal/terms.html) · [ETS 现行听力格式](https://www.ets.org/toefl/test-takers/ibt/about/content/listening.html)

## 视频链路实测

| 测试地址                                                                                    |    秒 | 结果                                                      |
| ------------------------------------------------------------------------------------------- | ----: | --------------------------------------------------------- |
| `https://www.bilibili.com/video/BV1GJ411x7h7`                                               | 2.908 | 返回标题、BiliBili 提取器与字幕登录要求，0 条可读字幕轨   |
| `https://youtu.be/jNQXAC9IVRw`                                                              | 4.390 | 匹配 YouTube，站点要求登录验证并返回可读提示              |
| `https://www.youtube.com/watch?v=jNQXAC9IVRw`、`https://www.youtube.com/shorts/jNQXAC9IVRw` |     — | 本机路由识别均匹配 YouTube                                |
| `https://b23.tv/`                                                                           |     — | 地址无短链码，未匹配。含短链码及 BV/AV 裸编号由单测覆盖。 |

视频探测使用隔离目录刚安装的工具，仅取得元数据和字幕状态。两次外部探测没有可下载字幕字节。

## 针对实测修正

- yt-dlp 使用按重定向分流的下载请求。安装作业报告字节进度，并在发布可执行文件前校验 GitHub 清单 SHA-256。
- RapidOCR 使用固定资产的 `.part` 续传和 SHA-256，四件资产通过校验且 Python 离线加载之后发布就绪标记。英文 CTC 支持有界并行续传及串行回退。
- ELLLO Talks 增加全文选择器。ETS 目录响应头实测 18,835 字节，单独采用 64 KiB 有界上限。TOEFL 多片段音频修正 Windows 拼接路径。
- 小型日志保存在指定 scratch，音源日志见 `phase14c-source-logs`。自动安全审核拒绝删除三组隔离下载件和运行环境。FFmpeg、Whisper 和边缘运行环境的扩展目录仍位于 `live-download-test-data`，合计约 1.69 GiB。删除操作没有执行。
