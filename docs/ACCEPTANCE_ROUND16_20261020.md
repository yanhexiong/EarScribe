# 第十六轮验收（2026-10-20）：Node 进程内存

范围：只看 Node 部分（启动器、server、worker），OCR/CTC 的 Python 子进程不在本轮。平台按用户决定只考虑 Web / Windows / Linux。Claude 定位并修改代码；Sonnet 子代理在独立 worktree 用真实字幕识别任务做测量（不改产品代码），Claude 核对其保存的结果后采用。真实视觉/ASR/翻译 API 请求 **0**；未读写用户数据目录或 API 配置。

提交：`0cce62d`、`62b82af`、`5d54729`、`2b4c613`、`622ba7b`、`427578f`，以及本报告所在的文档提交。

## 1. 闲置内存（生产启动方式，空数据目录）

`node scripts/start.mjs`，启动 12 秒后读 `/proc/<pid>/status` 的 VmRSS。

| 进程               | 改前                                   | 改后                   |
| ------------------ | -------------------------------------- | ---------------------- |
| 启动器 `start.mjs` | 62 MiB                                 | 47 MiB                 |
| `dist/server.js`   | 249 MiB（heapTotal 212 / heapUsed 79） | 147 MiB（108 / 38）    |
| `dist/worker.js`   | 214 MiB（74 / 70）                     | 122–126 MiB（66 / 31） |
| 合计               | 约 522 MiB                             | 约 321 MiB             |

原因与修改：

- **jsdom（0cce62d）**：单独导入即 +112 MiB RSS；与其他依赖同时加载时约占 87 MiB，并让 V8 在启动时把堆扩到约 200 MiB 后不再归还。只有 worker 的网址文章导入用到它，但 `@listening/sources` 统一导出让 server、worker 启动即加载。现在 `parseArticle` 在调用时才 `import('jsdom')` 和 Readability。副作用：worker 导入过一次文章后会常驻 jsdom，直到重启。
- **拼写词典（62b82af）**：判题分析在两个进程启动时各建一份 nspell（每份约 16–33 MiB RSS），server 的文稿拼写检查又会再建一份。现在由 `englishSpellChecker()` 在首次使用时构建，整个进程共用一份；首次判题或拼写检查多花约 0.1 秒。
- **启动器（5d54729）**：`start.mjs` 导入 `worker-environment.ts`，Node 因此加载 TypeScript 剥离器（+17 MiB），且该进程常驻。改为 `scripts/worker-environment.mjs` 加类型声明 `.d.mts`。

## 2. 字幕识别任务期间的 worker

测量：`scripts/audit-fresh-local-worker.ts` 打包后由 `scripts/measure-local-worker.py` 运行；第十三/十四轮同一视频（590.6 s）与音频，已缓存模型，临时数据目录，不开翻译。此前的第十四轮测量**没有**使用生产 worker 的 V8/分配器参数（harness 在进程内运行 JobRunner，没有经过 `workerEnvironment()`）；`622ba7b` 起脚本自动套用，本轮 F/G 实际生效 `NODE_OPTIONS=--max-old-space-size=192 --max-semi-space-size=4`、`MALLOC_ARENA_MAX=2`、`MALLOC_TRIM_THRESHOLD_=131072`。

| 运行 | 代码                          | 任务时长 | Node RSS 中位 / 峰值 | heapTotal 峰值 | heapUsed 中位 / 峰值 | 进程树峰值 |
| ---- | ----------------------------- | -------- | -------------------- | -------------- | -------------------- | ---------- |
| A    | dba8951，手动套用生产参数     | 482.0 s  | 293 / 377 MiB        | 256            | 76 / 161             | 799 MiB    |
| B    | A + `--max-semi-space-size=4` | 497.2 s  | 188 / 247 MiB        | 140            | 74 / 129             | 691 MiB    |
| F    | 622ba7b                       | 455.6 s  | 129 / 193 MiB        | 93             | 34 / 72              | 641 MiB    |
| G    | 622ba7b（重复）               | 474.5 s  | 129 / 180 MiB        | 71             | 34 / 63              | 644 MiB    |

F/G 分阶段（RSS 中位/峰值）：关键帧 128/129–133，逐帧识别 128–129/147–152，裁图观测 148–153/178–193，对齐 173–178/174–180 MiB。F、G、H 三次结果与第十四轮相同：121 句、183 条字幕、17 句低置信、2363 帧，均以 `needs_review` 结束，引擎 CTC。任务时长在这台共享主机上同配置相差约 20 s（A–E 为 448–497 s），本轮无法分辨 20 s 以内的差异，但未见变慢。

原因与修改：

- **检查点整份读写（2b4c613）**：每批 8 帧要把整个任务记录（最终 1.8 MB）解析两三遍、再整体序列化写回。一次任务累计解析 852 MiB、序列化 332 MiB JSON（833 / 328 次），堆里的活数据只有 76–90 MiB（强制 GC 后的堆快照），其余全是待回收的垃圾。现在 `SqliteStore.getCheckpoint/putCheckpoint` 用 SQLite 的 `->` 和 `json_set` 只取、只写一个键，其余检查点不经过 JS；键含双引号时退回旧做法。未变化的 `ocrWarnings` 不再每批重写。插桩复测（H）：超过 100 KB 的解析降到 4 次共 7.2 MiB，序列化 2 次共 2.2 MiB。
- **新生代上限（622ba7b）**：worker 加 `--max-semi-space-size=4`。单独这一项在旧代码上把峰值 377 → 247 MiB，任务时长无可测变化；运维在 `NODE_OPTIONS` 里显式指定时保留其值。
- 未采纳：Node 进程设 `MALLOC_MMAP_THRESHOLD_=1048576` 峰值 377 → 362 MiB，在噪声内，Buffer 碎片不是主因。

## 3. 任务查询接口（427578f）

字幕识别面板每 2 秒请求 `GET /jobs/:id`，任务页每 2.4 秒请求 `GET /jobs`。两者原来都把每个任务的全部检查点（含每任务最多 1.8 MB 的帧/裁图缓存，且历史任务一直保留）解析、深拷贝后发给浏览器。现在接口只返回交接文档列出的证据键：`ocrRetries`、`ocrWarnings`、`ocrCleanup`、`subtitleDeduplication`、`subtitleWordVotes`、`externalPending`、`ocrTaskRef`（仍隐藏签名上传地址）。两个轮询接口在 SQLite 里只取这些键。新增服务端用例覆盖详情、列表与操作响应。

## 4. 验证

- `pnpm check` 通过；全仓 Vitest 77 文件 607 通过、2 跳过；完整 Playwright 91 项全部通过（622ba7b 与 427578f 各跑一次）。
- 新增用例：检查点键含 `.`、`$`、`[0]`、`:`、双引号以及值为 `false` 时的读写；worker 环境只补运维未设置的堆参数；任务接口不返回帧缓存但返回证据键。
- 测量脚本与汇总留在远端 `~/claude-scratch/nodemem/`（闲置测量）和 `/tmp/sonnet-nodemem/summary-per-phase.txt`（A–H 分阶段）；堆快照与临时客户端目录已删除。

## 5. 仍可做（未做）

| 项                                    | 预计收益                                        | 代价 / 风险                          |
| ------------------------------------- | ----------------------------------------------- | ------------------------------------ |
| server 也加 `--max-semi-space-size=4` | 闲置 147 → 126 MiB                              | server 高峰（导出、备份）未测        |
| compromise 改按需加载                 | 每进程约 22 MiB（仅闲置时；练习和导入都会用到） | 多处同步接口要改异步                 |
| jsdom 换 linkedom                     | 导入文章后 worker 不再常驻约 90 MiB             | 新依赖，Readability 解析结果可能不同 |
| 启动器并入 server                     | 约 40 MiB                                       | server 崩溃时需保证 worker 随之退出  |
