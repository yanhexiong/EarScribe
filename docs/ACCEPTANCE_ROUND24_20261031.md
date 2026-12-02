# 第 24 轮验收：校对工作区与 CPU OCR 第二轮提速

执行日期：2026-10-31。按已提交设计的 3B/3D 实现阶段 2；本轮不接入本地 ASR、不调用真实 ASR、不处理第 22 轮的存储冷路径。4402 及独立部署 worktree 未改动，根目录 dist 未构建。测量、临时副本、截图与原始日志保留在 `~/claude-scratch/round24/`。

## A：修正获取与识别界面

- 无文稿时只渲染获取引导，不渲染空的校对表或旧设置面板。分句、长句阈值、静音与清洗在处理设置抽屉，识别参数仍在对话框高级设置。
- 时长统一 `m:ss`；探测尺寸、帧数使用次要文字；字幕轨探测与已有原文导入归在同一选项。
- 横幅按当前阶段投影一次名称、单位进度和时间；阶段历史仅在任务页，终态可关闭；390 宽允许换行以避免溢出。
- OCR 预设有边框与选中态；左侧提供六帧检查缩略图，设置与获取协调模块按职责拆分。

## B：校对工作区

- 视频静音跟随唯一音频时间轴播放，速度与循环本句共用播放器；音频材料复用已加载的峰值绘制封面。字幕叠加可关闭。
- 完整原文/第二行译文、来源与图标文字状态、虚拟滚动、筛选、搜索替换预览与撤销；当前句编辑、拆分合并、时间微调、排除与清除时间。
- 本地 OCR 与语音候选由明确操作触发，差异高亮后显式采用。ASR 仅浏览器拦截模拟，不发送付费请求。
- 底部复用 `audio-alignment-editor`，缩略图采样跟随其实际视口，不另建播放器或波形解码器；修改边界后不沿用旧的试听 padding。
- 草稿译文与新句/新修订原文同事务保存；原有行独立译文保存保留版本冲突与迟到响应保护。版本列表只读元数据，按需加载对比正文，切换脏稿需明确保存或放弃。
- 处理设置为原生 dialog 右抽屉；1100 以下上下堆叠，390 检查无横向溢出；旧校对面板及专用样式删除。
- 偏差：旧 OCR 记录没有通过接口保留原识别帧的稳定引用，当前句使用标明“按时间取样”的参考画面，不能称作原始识别证据。原始帧持久化与生命周期另行设计。

## C：同机 CPU 测量

本轮 CPU 目标**未达成**：同机完整视频 A 从 486.385 秒降至 316.968 秒（约缩短 34.83%，视频时长 545.011 秒的 58.16%）；要求约 181.7 秒，仍差约 135 秒。保留准确率优先的逐帧双语算法，更快但质量退化的候选不交付。

默认线程预算 `min(8, floor(逻辑核数/2))`（至少 1），支持 `LISTENING_OCR_CPU_THREADS`。本机 224 逻辑核，无 cgroup CPU quota，因此默认预算 8：4 个独立进程，每个进程的模型 ONNX intra=2、inter=1；OpenCV/BLAS/OMP 设为 1，避免嵌套线程。典型 8 逻辑核电脑预算为 4，对应 4×1；本机数字不能直接代表该笔记本速度。首次单帧请求只启动 1 个 worker，后续批次需要更大容量时先等待旧池退出再扩容；大池后的小请求保留暖模型至既有 30 秒 idle 退出，不在空闲时运行推理。

### 同机分阶段耗时

| 阶段 / 计时口径（秒）                 |      第23轮 | 第24轮最终干净副本 |
| ------------------------------------- | ----------: | -----------------: |
| ffmpeg 解码、字幕带 crop 后缩放       |      71.131 |             38.025 |
| 差分筛选与关键帧落盘                  |      33.036 |             36.035 |
| OCR 阶段墙钟，含 RPC、输入/输出展开等 |     322.776 |            182.485 |
| 其中：Python RPC 墙钟累计             |     298.015 |            168.642 |
| 其中：模型检测，跨 worker 调用累计    |      48.796 |             90.887 |
| 其中：方向分类，跨 worker 调用累计    |       6.819 |             12.240 |
| 其中：文字识别，跨 worker 调用累计    |     232.941 |            381.464 |
| 合并 + 拼写检查                       |       1.522 |              1.569 |
| 声学对齐                              |      57.236 |             58.409 |
| 保存                                  |       0.171 |              0.181 |
| 其他调度 / 未包含在上述独占计时的开销 |       0.513 |              0.264 |
| **完整任务**                          | **486.385** |        **316.968** |

“其中”行是嵌套诊断，不与墙钟行相加；并发模型调用累计时间上升，不能据此称单帧模型更快。本次解码+筛选内部计时为 74.060 秒，而旧进度 step 显示 73.099 秒：首批结束才创建 step，漏掉约 0.961 秒。已修为解码前报告 0/total；表内采用内部真实计时，没有把两个不同起点相加。单样本的调度等差值受毫秒舍入影响。

实际 fresh 任务 `5f9db5db-1d62-4bae-b18c-9154fff88167`，未复用 OCR/对齐检查点；2181 个候选、774 个实际识别帧（跳过 64.512%），1548 次 EN/中文模型调用。原始文件：`cpu/final-clean-run-result.json`、`cpu/final-clean-run-quality.json`（均位于 scratch）。

### Worker 扩展曲线

同一 96 张真实字幕带、每批 32 帧、每帧同样 EN+中文两次调用；进程树 RSS 是实际测量的字节/10^9。各组一次测量，包含首次启动，输出顺序、文本及全部 OCR 结果摘要一致。

| worker × intra | CPU 预算 | adapter 墙钟秒 | 相对 1 worker | 峰值进程树 RSS GB |
| -------------- | -------: | -------------: | ------------: | ----------------: |
| 1 × 2          |        2 |         39.522 |         1.00× |             0.774 |
| 2 × 2          |        4 |         26.260 |         1.51× |             1.304 |
| 4 × 2          |        8 |         23.102 |         1.71× |             1.800 |
| 8 × 1          |        8 |         25.161 |         1.57× |             3.352 |

4×2 最快；8 worker 更慢且内存更多，未设为默认。本轮改为按整个帧分配到独立进程，每个 worker 独占完整 session；没有让多个线程共享同一个识别器。固定96帧的早期同算法4×2对照中，线程池约33.14秒、进程池约24.35秒；进程隔离在本机有收益，但没有对GIL、ONNX调度和内存带宽分别做因果消融，不能把全部提速归因于“两个模型争抢”。上述曲线是最终保留算法，不使用被拒绝的共用检测算法数据。原始曲线 `cpu/final-process-worker-scaling.json`，四组 stderr 同前缀日志。另核验配置上限 4×2 的单帧 RPC 实际 workerCount=1，峰值 321,376,256 字节；该次有并行构建，仅作容量核验，不纳入速度曲线。

### 准确率与弃用实验

同一评估脚本与人工参考（105 个参与句，1710 英文词、2855 中文字）：WER 91/1710=5.3216%，CER 441/2855=15.4466%，参考时段覆盖 99.777%。最终 108 条英文、译文、起止时间与 R23 threshold06 输出逐项一致；774 张裁剪图像素及对应 OCR 行/框/词框也一致。

CER 是**完整流程输出**的指标：同一前置修订中 23 条用户译文依照既有规则保留，85 条来自字幕；不能把它称作纯中文 OCR 的独立准确率。首次测量错误地复用了已有失败实验修订的副本，5 条用户译文的继承被破坏，CER 一度为 20.175%；定位后用 R23 未污染起点重新 readonly VACUUM，媒体/文档另复制，三张数据表的数量与哈希一致，再 fresh 重测。本报告最终数字只取后者。

曾试连续 fps 解码、共用检测/关闭分类器/脚本路由/跨帧识别批处理组合；一版约 262.618 秒，但 WER 7.135%、CER 25.289%，已删除，不能将回退单独归因于关闭分类器。连续解码的 PTS 与原寻帧不一致，也未采用。最终沿用 crop→scale 和逐帧模型语义，将 ffmpeg 批次从 8 增到 32，减少约 273→69 次子进程启动。

相邻帧检测框复用、跨帧文字识别批量化尚未交付；已跳过无变化画面，再复用变化帧的框需要额外质量证明。分类器保留，累计约 12 秒且跨进程重叠，优先保持本轮逐帧结果一致。要继续达到 3 分钟，需单独处理约 74 秒的解码/筛选和约 58 秒的对齐成本，不能仅把 worker 数加到 8。

对话框读取当前 CPU 布局专属的 fresh 整段校准：每选中帧 0.3315068 秒、跳过率 0.6451169，视频 A 显示画面阶段约 4 分 17 秒（不含声学校准，界面已说明）；冷单帧预览不替换该校准。恢复关键帧或 OCR 检查点时不覆盖 fresh 校准。API 仍保持旧默认 8 帧检查点身份，避免升级后重新计费；本地改 32 帧的 OCR 检查点独立，旧关键帧计划因算法未变仍可复用。

## 验证与截图

最终根目录与隔离镜像784个源码文件SHA256一致；根目录dist及apps/web/dist的哈希和mtime与开工前相同，设计文档与Claude原件逐字节一致。核对输出 `final-source-and-dist-verification.json`。构建与单测日志分别为 `final-build.log`、`final-check.log`、`final-unit.log`；浏览器原始全量/定向日志为 `final-e2e.log`、`final-failed-specs.log`、`final-remaining-e2e.log`、`final-workspace-e2e.log`。

根目录 `pnpm -s check` 通过（Domain dependency boundary / Full snapshot boundary 均 OK）；`pnpm -s test`：144 files passed，898 passed / 2 既有可选 skipped。OCR 环境中的 Python adapter/pool unittest：12 passed。最初用系统Python执行时缺 cv2，最终使用已安装的 `~/.cache/listening/rapidocr/bin/python` 和 `PYTHONPATH=scripts`，未重新安装环境。

隔离镜像构建通过。唯一一次完整 Playwright 为 **108 passed / 19 failed（127项，8.6m，retries=0）**。随后覆盖原失败文件的47项定向复验为42 passed / 5 failed（5.3m）；修复后剩余四文件 **12 passed（36.9s）**，覆盖上述5项失败及相邻回归。最终工作区/键盘另定向 **9 passed（23.9s）**。19条原失败用例均在修复后的定向运行中通过；未再次全量执行，不能称作“一次全量全绿”。全量发现漏迁移的旧校对面板选择器，以及 `process.pid` 临时目录重用后出现旧规则版本/重复学习历史；改为 `mkdtempSync` 独立测试目录，保留显式 `LISTENING_E2E_DATA_DIR` 覆盖。失败用例逐个按根因修正，不加重试/skip/超时。定向复验定位了两项产品缺陷：手动确认未覆盖低置信队列状态、已合并/拆分句再次改写时错误重用结构迁移分支；补纯逻辑回归，保留建议证据与旧练习不变。获取菜单是popover，测试操作页面横幅前显式关闭菜单，避免点击被菜单挡住。

全量后仅两项产品纯逻辑模块发生修改（review-logic/review-rows）；重新完整check/unit与隔离build，相关浏览器用例定向验证，原始构建后指纹及差异保留 `post-full-run-changes.json`。不是在最终代码上重跑过一次完整套件。原始失败trace保留 `full-run-failures/`，第一次定向失败trace保留 `targeted-first-failures/`，不删除失败证据。

定向调试中还修正：新句临时ID译文写入、焦点中原文未失焦时被任务结果覆盖、区域切换旧候选未失效、保存失败提示被dialog挡住、时间清空后恢复标记、非法时间被回调身份刷新清除、cloze Alt+方向键丢失。波形拖拽的坐标在点击上方表格后必须重取，trace证实旧手柄 y=1327.8 而旧目标 y=695.8；调整测试定位，未放宽拖拽结果。

源码规模：materials.tsx 4434→3504；application.ts 2418→2399；获取协调761→597，OCR设置1051→583；新工作区588行，所有新增代码/测试文件≤600行。没有为总览页另有消费者的 `SegmentTranslations` 删除总览能力。

截图目录 `~/claude-scratch/round24/shots/`：

- `guide-1440.png`：无文稿只显示获取引导（自动区域探测模拟，非真实探测证明）。
- `banner-running-mocked-1440.png`、`banner-failed-mocked-1440.png`、`banner-succeeded-mocked-1440.png`：三态横幅，用 page.route 模拟，未调用真实 ASR。
- `ocr-local-1440.png`：真实本地单帧试识别与实测校准估时。
- `workspace-1440.png`、`workspace-filter-1440.png`、`workspace-replace-preview-1440.png`：真实视频 A、筛选与替换预览。
- `workspace-candidates-local-1440.png`、`workspace-help-1440.png`、`workspace-processing-drawer-1440.png`：本地候选、快捷键、抽屉。
- `workspace-1024.png`、`workspace-390.png`：单列布局，document.scrollWidth 分别1024、390；browser-checks.json 的 pageerror 为0。
- `before-review-1440.png`、`before-empty-1440.png`：旧版对照。

浏览器脚本在 `round24/scripts/screens.cjs`；临时服务只绑定127.0.0.1:4405，脚本finally停止服务。所有真实画面操作只针对 readonly VACUUM 副本和复制媒体，未读取 secrets.json；真实 ASR/LLM/视觉 API 调用次数均为0。

## 尚未完成与取舍

- 一次全量Playwright全绿未达成：遵守本轮只跑一次全量，修复后仅定向验证，不把不同运行的通过结果伪装成同次完整通过。
- OCR完整任务≤视频时长1/3未达成；相邻检测框复用、跨帧识别批量化没有以质量不退化方式交付。
- 当前句参考图是按时间重新取样，不是已持久化的原OCR证据；界面如实标注。
- 版本正文按句序号比较，插入/删除会造成后续序号差异，不声称语义自动对齐。历史单语修订没有独立逐句来源字段时，来源徽标按现有修订/任务/对齐证据回退，不杜撰来源。
- 保留既有三阶段门控导航，工作区工具栏与四区采用新设计；未重写发布/挖空的流程规则。
- 本地ASR CPU评估留第25轮；第22轮最坏冷首笔/40k回填不处理。4402由Claude部署，本轮未停服务、未删除/prune worktree、未执行根目录build，schema仍3。

## 提交清单

每笔只提交所列职责的自有路径，未push。以下是本轮实现/回归提交；本验收与状态/FE-42的文档提交单独收尾，可由 `git log d735efd..HEAD` 查看最终hash。

| 提交      | 内容                                                                               |
| --------- | ---------------------------------------------------------------------------------- |
| `22ba3ae` | feat(server): stream cached video pictures for transcript review                   |
| `ba4b862` | fix(domain): save sentence translations with transcript edits atomically           |
| `b8a70a9` | feat(server): list saved transcript versions without loading their bodies          |
| `8e50754` | fix(web): present task progress once in a compact banner                           |
| `90816ff` | refactor(web): separate OCR settings from frame and sample previews                |
| `4a6efde` | fix(web): group transcript acquisition metadata and import actions                 |
| `fd7870d` | feat(web): adapt the existing timeline for transcript video review                 |
| `c0e54be` | feat(web): model transcript edits and review states outside page components        |
| `e2457b8` | fix(web): preserve translation drafts across task refresh and version races        |
| `1e62aca` | feat(web): define review keyboard commands at a testable boundary                  |
| `5be15d0` | feat(web): compare recognition candidates and saved transcript versions explicitly |
| `19abdcc` | feat(web): render full transcript rows beside video and sentence editing           |
| `ead39dc` | refactor(web): replace legacy transcript panels with the review workspace          |
| `4623513` | fix(web): retain invalid timecode drafts until an explicit reset                   |
| `8e9a354` | fix(web): estimate parallel OCR from whole-task calibration                        |
| `9db12c6` | perf(ocr): isolate frame inference in a bounded CPU process pool                   |
| `7f753d3` | perf(ocr): batch unchanged subtitle sampling and calibrate fresh runs only         |
| `bf1c745` | fix(web): retain cloze sentence navigation after review extraction                 |
| `cce05c6` | fix(web): preserve correction state at timing and media boundaries                 |
| `f656727` | test(ocr): retain the persisted keyframe algorithm identity                        |
| `a195679` | test(web): cover acquisition cleanup and stage-two review interactions             |
| `afa80f7` | test(web): preserve authoring regressions through the workspace replacement        |
| `c77e9ac` | test(ocr): decode stored task input before seeding resume fixtures                 |
| `903a32a` | test(e2e): allocate a unique database directory for each invocation                |
| `01f30ac` | fix(web): reconcile rewritten answers after a prior split or merge                 |
| `c566229` | fix(web): remove manually confirmed sentences from pending review queues           |
| `d70c9d2` | test(web): move legacy review regressions onto the replacement workspace           |
