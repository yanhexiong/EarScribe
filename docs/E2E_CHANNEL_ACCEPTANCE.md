# Phase 14E 多渠道端到端验收

实测为 2026-12-03（Asia/Shanghai），Windows x64、Node 24、Playwright Edge Chromium。真实 Fastify 服务与 worker 使用回环随机空闲端口、独立 SQLite、媒体目录、扩展目录和桌面配置。FFmpeg 6.1.1、FFprobe 和 yt-dlp 2026.08.19 使用验收 scratch 的已校验组件。语音和声学推理在本机执行，测试环境没有配置外部模型服务。

## 七阶段验收矩阵

| 渠道              | 1 合集与导入 | 2 播放、校对与确认 | 3 字幕 SRT | 4 设空与发布 | 5 听写与判分 | 6 错词与独立复习 | 7 今日计划与日历 |
| ----------------- | ------------ | ------------------ | ---------- | ------------ | ------------ | ---------------- | ---------------- |
| Bilibili 公开样本 | 通过         | 通过               | 通过       | 通过         | 通过         | 通过             | 通过             |
| YouTube 回环夹具  | 通过         | 通过               | 通过       | 通过         | 通过         | 通过             | 通过             |
| ELLLO 公开样本    | 通过         | 通过               | 通过       | 通过         | 通过         | 通过             | 通过             |
| IELTS 官方样本    | 通过         | 通过               | 通过       | 通过         | 通过         | 通过             | 通过             |
| TOEFL 官方样本    | 通过         | 通过               | 通过       | 通过         | 通过         | 通过             |

YouTube 线上验收停在阶段 1，见下方网络记录。YouTube 行的七阶段结果来自单独标记的回环夹具。四个线上样本从发布方实时下载。

## 样本与证据

| 渠道         | 导入后的材料标题                                                                                                                                  |  音频时长 | 初始段数 | 导出 cue 数 | 原文 SRT 字节 | 来源                                                                                                               |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------: | -------: | ----------: | ------------: | ------------------------------------------------------------------------------------------------------------------ |
| Bilibili     | 《BBC一分钟英语课堂》English In A Minute 每天一分钟 口语更轻松！！快速比较单词的不同 p01 001 Mixed conditionals - English In A Minute-K74ym19xdYE |  59.690 s |        0 |          16 |         1,331 | [视频第 1 集](https://www.bilibili.com/video/BV12d6GYsEtg/?p=1)                                                    |
| YouTube 回环 | Phase 14E YouTube fixture \| The red train                                                                                                        |   8.928 s |        3 |           3 |           238 | 合成 ID `p14eFixture`                                                                                              |
| ELLLO        | My Adorable Dog                                                                                                                                   |  53.577 s |        2 |          12 |         1,288 | [Talks 55](https://www.elllo.org/english/talks/051TLKS/055-Teagan-Dog.htm)                                         |
| IELTS        | IELTS Part 1 · Second-hand furniture                                                                                                              | 127.081 s |       24 |          40 |         3,275 | [IELTS Academic 官方样题](https://ielts.org/take-a-test/preparation-resources/sample-test-questions/academic-test) |
| TOEFL        | TOEFL · Graduation Requirements                                                                                                                   | 159.817 s |       16 |          39 |         4,293 | [ETS Listening 官方练习](https://www.ets.org/s/toefl/free-practice/listening.html)                                 |

1. 视频通过导入规则选择器明确选用 B 站和 YouTube 内置规则。ELLLO、IELTS 和 TOEFL 在精选来源页刷新目录并选用内置来源适配器。三个来源的目录刷新作业完成，五条导入作业均在「处理任务」进入待校对。五个合集分别使用视频博主／频道、语料库／专项语料、考试与教材分类。YouTube 合集上传了自定义 PNG，下载内容与上传字节相同，其他四个封面按标题生成。
2. 校对工作区触发音频播放，并验证音频实际前进。五条材料均用设置中录制的 `Alt+U` 切到下一句，修改原文、保存草稿并刷新检查。挖空和发布阶段在草稿保存后仍锁定，只有显式确认文稿才进入挖空。Bilibili 字幕检查提示需登录，应用用端侧 Whisper `small.en`、CPU 和 CTranslate2 生成 16 条定时校对片段。ELLLO、IELTS 和 TOEFL 原文由声学对齐处理。IELTS 的 10 条和 TOEFL 的 4 条缺失边界根据原录音的本地 Whisper 词级时间定位，在校对器手工补齐。IELTS 另微调了相邻一条的起点。
3. 从已确认版本的导出弹窗下载 SRT，逐条核对顺序编号、非空文本、正向有界时间，以及 `HH:MM:SS,mmm --> HH:MM:SS,mmm` 语法。Bilibili 另打开实际视频的大画面，1280×720、59.64 秒，叠加校对字幕后从播放器再次下载同一份 1,331 字节 SRT。YouTube 夹具在工作区输入三句中文译文，再导出 337 字节的 UTF-8 BOM 双语文件，每条字幕先英文、后中文。
4. 每个样本手动选 4 个空，其中 1 个为短语空。从练习草稿进入第三阶段并生成学习材料，随后在对应合集详情核对练习已就绪、标题、封面和练习入口。
5. 五次听写均从今日计划进入。每次实际播放 HTMLAudio，验证 `readyState >= 2`、时长大于零且播放头前进。提交前没有提示或答案，初始会话接口也不返回空格答案。每次填对 1 空、故意填错 1 个短语空、留空 1 空、用 `Alt+K` 显式跳过 1 空。刷新的草稿保留已填答案和跳过状态。确认提交后每次共 4 空、答对 1 空、错 3 空，按空格 ID 核实三类错空各记一次。
6. 每次听写生成 3 条独立错误证据，错词归纳按词条聚合，保留原句、时间范围、真实音频和原始答案。每个样本在错词归纳试听证据并确认一条学习原因「认识，但没听出来」，随后完成 3 张独立复习卡，全部答对并评分「记住」。卡版本和到期时间更新，重新读取的首次听写作答和判分与提交记录一致。
7. 首页首次访问自动安排了默认 2 条新听写。通过「调整学习量」将新听写改为 5，今日计划自动排入五份练习。点击「12月3日星期四」打开 Studio 学习日历，再点当天。明细包含 5 次听写、15 项独立复习、15 条错误记录与 15 条掌握记录，五个计划任务均完成。逐材料核对会话链接、4／1／3 判分、三个复习尝试 ID，以及计划项目完成记录。合计提交 20 空、答对 5 空，首次正确率 25%。

| 渠道         | 浏览器听写音频时长 | `readyState` | 判分（提交／答对／错空） | 错词归纳记录 | 独立复习答对 |
| ------------ | -----------------: | -----------: | -----------------------: | -----------: | -----------: |
| Bilibili     |           59.652 s |            4 |                  4／1／3 |            3 |            3 |
| YouTube 回环 |            8.848 s |            4 |                  4／1／3 |            3 |            3 |
| ELLLO        |           53.577 s |            4 |                  4／1／3 |            3 |            3 |
| IELTS        |          127.081 s |            4 |                  4／1／3 |            3 |            3 |
| TOEFL        |          159.759 s |            4 |                  4／1／3 |            3 |            3 |

## YouTube 线上结果

在应用的真实任务队列提交了 `jNQXAC9IVRw`（Me at the zoo）。yt-dlp 返回登录验证，任务显示可读提示。BBC 公开口语样本 `K74ym19xdYE`、`qTWODHHGjzs`，以及其他英语口语短片也在独立的匿名提取探测中返回同样的门禁。另一次从 UI 提交 `dQw4w9WgXcQ` 有可读的元数据和英文 VTT，完整音轨下载超时。独立 HTTP 对照在 18.010 秒内只收到音轨所报 3,433,755 字节中的 180,224 字节。实测表现包括登录门禁和 CDN 传输停滞。

替代样本使用 `https://www.youtube.com/watch?v=p14eFixture` 进入应用的 YouTube URL 识别和规则选择。scratch worker 的测试加载器只替换该合成 ID 的外部 yt-dlp 元数据与上游媒体传输。回环服务器提供 283,218 字节语音 WAV 和 230 字节定时 VTT，真实应用转换为 143,469 字节 MP3，并继续处理字幕、存储、合集、判分、复习和日历。线上请求和生产 URL 防护保持原有路径。

## 剑桥雅思系列预设

在另一套隔离数据中用真实 Chromium，从发现页打开「剑桥雅思听力系列」，通过文件夹选择导入带四组配对 MP3／SRT 和一份不匹配说明的离线语音夹具。四项自动匹配 `cambridge` 结构化规则，归入 `Cambridge IELTS 19 → Test 4 → Part 1–4`。四项均在任务页进入待校对，每项保留两个定时 cue，时长分别为 13.035、13.192、12.173、12.669 秒。逐一打开校对器，浏览器 `readyState` 均到达 4，播放按钮使时间前进。1440、390 和 320 px 的文件夹导入 UI 无横向溢出。

## 修复与回归

| 问题                                 | 已验证的修复                                                                                                                                                          |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IELTS PDF 标题混入原文               | 针对四份已知官方 PDF，仅去掉匹配的开头标题，保留正文和录音中的数字。                                                                                                  |
| TOEFL PDF 底部页码混入原文           | 按 PDF 物理位置识别页脚，即使 PDF.js 先返回页脚也可移除。回归覆盖正文中与页码相同的数字。                                                                             |
| 对齐完成后保存失败                   | 切句后按原文字符范围重连未匹配词证据，避免引用切句前的句子 ID。保留无法唯一绑定的证据。三条线上原文修复前均在保存时失败，修复后重新导入和对齐通过。                   |
| 跳过键只移动焦点，空答与跳过合并显示 | UI、SQLite 草稿和离线草稿保留显式跳过状态。最终判分区分 `skipped` 和 `empty`，成绩和错词详情分别显示「已跳过」与「留空」。Chromium 回归覆盖刷新、重新填写和显示计数。 |
| 短语错因分组显示英文键名             | 按持久化标签的键读取界面译名，Chromium 回归覆盖错误分组菜单及标题的中文名称。                                                                                         |
| YouTube 不可用视频提示退化           | 识别 yt-dlp 的 `This video is unavailable`，显示原有不可用或私有视频提示，保留任务中的诊断。                                                                          |

- `corepack pnpm check`、`corepack pnpm build` 和 `corepack pnpm test` 通过。Vitest 1,628 项通过，39 项跳过。
- `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --locked` 通过 20 项，`Cargo.lock` 的 SHA-256 一致。
- Chromium 的 26 项相关回归全部通过，覆盖导入规则、合集、字幕、听写、错词、计划及快捷键。Cambridge 结构化导入和五渠道流程另以实际服务、worker 和当前 SQLite 验证。

## 截图与复现记录

截图位于 `<SCRATCH_DIR>`。

- `phase14e-collections-all-channels.png` 显示五个已发表练习的合集、分类和封面。
- `phase14e-proofread-and-srt.png` 显示 Bilibili 校对、沉浸式画面及 SRT 预览。
- `phase14e-dictation-grading.png` 显示首次提交的听写判分，`phase14e-dictation-playback.png` 记录提交前播放。
- `phase14e-error-review-and-calendar.png` 显示当天五条听写明细，`phase14e-calendar-summary.png` 与 `phase14e-calendar-review-list.png` 分别显示汇总和复习列表，`phase14e-error-review.png` 记录单张独立复习卡。四张主图各另有一份 390 px 手机视口截图。

`phase14e-acceptance` 下保留 `browser.mjs`、`services.mjs`、`accepted/evidence/` 逐样本 JSON 和运行日志。独立 Cambridge 记录在 `phase14e-cambridge`，YouTube 回环夹具和匿名外网探测在 `phase14e-video-probes`。验收后关闭三组隔离服务并清理 45 个临时音视频文件，共 85,550,009 字节。截图、回环语音夹具和复跑所需运行时保留。

同机复跑时，在 PowerShell 7 中以 `PHASE_FIXTURE_WORKER=1` 启动 `node services.mjs replay`。另开 PowerShell 7 窗口，将 `PHASE_GENERATION` 设为 `replay`，将 `PHASE_YOUTUBE_URL` 设为回环夹具 URL。在验收脚本所在目录运行 `node browser.mjs init`，再分别为 `bili`、`youtube`、`elllo`、`ielts`、`toefl` 运行 `import`、`acquire`、`proof`、`publish`。五份练习发布后运行 `plan`，然后分别运行 `study` 与 `review`，最后运行 `calendar`。带渠道的命令形如 `node browser.mjs import bili`。
