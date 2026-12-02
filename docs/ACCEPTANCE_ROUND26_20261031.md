# 第26轮验收：本地语音转写、校对左栏与单模型 OCR

日期：2026-10-31。起点 `1252e29`。仅 Web / CPU；未调用云端 ASR、LLM 或视觉服务，未读取 secrets，也未写入真实数据目录。4402 和 `listening-4402` 部署 worktree 保持原样。构建仅在 `~/claude-scratch/round26/final-mirror`；本轮开始时保留的根构建产物以 SHA256 和 mtime 核对。

## A. 本地语音转写

默认 faster-whisper small.en、int8、CPU，另提供 large-v3-turbo。复用共享 Python 安装环境和从 OCR 提取的 JSONL 进程管理，不另起任务进程框架。CPU 预算沿用 `min(8, floor(逻辑核数/2))` 与 `LISTENING_OCR_CPU_THREADS`；独立 server / worker 连接通过 SQLite 租约串行化 OCR、试识别和 ASR，取消排队任务不影响持有者。任务取消先终止整个进程组，再释放 CPU；过期租约允许恢复，不新增存储 schema。

模型存于 `<数据目录>/models/faster-whisper/<模型名>`。模型目录与下载源属于测试副本，不写到仓库。首次必须点击下载，设置可改 HTTPS 镜像源、查看/删除模型；未配置云 key 不妨碍本地转写。下载任务保留 `.part`，续传验证 Content-Range，服务端忽略 Range 时安全重下；固定 revision、文件大小、SHA256 全部匹配才发布 ready 标记。列表仅核对已验证文件的大小/mtime与清单指纹，不每次重哈希 1.5GiB。加载、下载、删除通过每模型资源租约互斥。

small.en 官方固定 revision 的五个文件实际从 HuggingFace 下载、校验，共 486,100,128 字节（463.58 MiB），29.552 秒，记录见 model-download-real.log (`<SCRATCH_DIR>/round26/model-download-real.log`) 和 进度 (`<SCRATCH_DIR>/round26/model-download-progress.jsonl`)。turbo 完整清单 1,621,667,421 字节，界面按实际清单字节显示；本轮未重新下载或完整推理 turbo，沿用 R25 的选型实测。

文字先保存草稿，再入队；结果是新的 needs_review 修订，不自动确认、不解锁挖空。保存修订和输出检查点在同一事务，重试读检查点而不重复创建版本。英语采用同一共享环境中的既有 CTC 对齐；其他语言保留 Whisper 词级时间。预计耗时初值 small.en=0.19、turbo=0.31，第一次完成后按模型和 CPU 预算分别保存本机整段速率，包含后处理/对齐。

### 真实视频 A 与时间戳对比

测试数据由只读 `DatabaseSync` 的 `VACUUM INTO` 复制 `ltt-test/listening.sqlite`，再正常复制 media/documents，没有复制 secrets。副本 `~/claude-scratch/round26/data` 保留。视频 A 为 BV1dwnM6iEHk，音频 545.280 秒（解码实际 545.237 秒），同机默认 CPU 预算8，beam5、word timestamps、无 VAD 截断，small.en int8。

| 方案                          |           用时 |          英文 WER | 句首绝对偏差 中位数 / P90 | 句尾绝对偏差 中位数 / P90 |
| ----------------------------- | -------------: | ----------------: | ------------------------: | ------------------------: |
| Whisper 词级时间，不追加 CTC  |     106.300 秒 | 80/1710 = 4.6784% |              300 / 520 ms |               40 / 180 ms |
| 同一 Whisper 文本追加现有 CTC | 另加 55.775 秒 | 80/1710 = 4.6784% |                  0 / 0 ms |                  0 / 0 ms |

两方案都按 R25 同样的英文归一化与词级单调编辑匹配评分，1659/1710词匹配；105个参考句中93句的首尾词同时匹配，覆盖88.57%。**参考边界继承了既有 CTC，并不是独立逐句人工声学标注**，因此0ms只说明与既有校对参考时间一致，不能解释为真实语音边界没有误差。采用 CTC 是为了对齐当前校对时间并复用已有边界审核；依然要求用户试听确认。原始 对比数据 (`<SCRATCH_DIR>/round26/asr-scores.json`)、CTC结果 (`<SCRATCH_DIR>/round26/asr-ctc-result.json`)、脚本 (`<SCRATCH_DIR>/round26/scripts/score-asr.py`) 保留。

真实首次任务在102.541秒后被正文/词级内容一致性校验拦下，没有保存修订。原因是 Python 丢掉模型返回的零时长词，但保留 segment 正文；修为合法零时长词保留至少1ms，非法/逆序时间明确报中文错误，增加回归。第二次完整任务成功生成109句待校对版本，上表来自这次运行。评估脚本准备 CTC 时曾直接输入 MP3，因必须16kHz单声道 WAV而失败；改为与生产相同的 WAV 输入后得到真实55.775秒，不把 DTW 回退或失败计时混入 CTC 对比。

最终接入 CTC 后另跑了一次全新真实任务：**160.005 秒，RTF 0.2934，109句**，状态 needs_review。文稿全文与 Whisper-only 运行一致，1728个词的全部 CTC 结果与单独对比运行逐项一致，所有分句均待校对，见 独立核对 (`<SCRATCH_DIR>/round26/asr-product-verification.json`)。这次包含 WAV 转换、模型载入、ASR、CTC/VAD、分句、存档与进程收尾，不能把它写成纯模型推理时间。

实际转写处理到首批词后，第6.527秒取消；从取消到 worker 返回79.830ms，真实 Python PID 1945416 的 /proc 条目随后不存在，无遗留子进程。测试辅助脚本先后修正了异步 timer 重入和宿主/沙箱 PID 映射识别，不把早期未追踪到PID的空列表当作进程退出证据；最终记录保留明确PID。另用 `https://127.0.0.1:44199` 不可连接下载源模拟断网（不修改宿主网络），turbo 下载任务40.5ms失败，中文提示“模型下载未完成，请检查网络或更换下载源后重试；已下载的部分会保留”，之后恢复默认源。取消/离线结果在副本任务页保留。断点续传、坏 SHA、忽略 Range 的实际字节处理另外由流式响应单测覆盖，本轮没有人为打断真实HF下载再续传。

## B. 校对左栏

1440×900 下缩小默认视频高度，本句参考画面默认折叠；原文、译文、起止时间和“确认并下一句 / 拆分 / 合并”保留在编辑区内。句子译文状态与已确认统计同属左侧状态组，不再单独挂在右侧。低高度继续沿用整页滚动，小于1100px上下排列，390仅验横向溢出。

截图审查另修两项：模型卡片右栏使用独立可换行进度布局，避免通用横幅挤在320px列中；校对态不再渲染旧 save-status，避免它自动占30px网格列并多挤出一行。任务横幅、合并提示、保存提示同时存在时，左栏为编辑内容保留固有高度，让视频行缩小，而不是用 overflow:hidden 遮掉按钮。真实该状态编辑器高度323.19px，scrollHeight/clientHeight=321/321，三个主按钮最下边672.5px，小于编辑器底边695px。

最终截图共6张：workspace-1440x900.png、asr-dialog-small-en-download.png、model-download-progress.png、local-asr-task-banner.png、workspace-1024x900.png、workspace-390x900.png。1440页面恰好1440×900，390页面scrollWidth=390，pageErrors=[]。真实副本当前句没有独立参考帧，所以真实截图不能证明展开态；展开参考图的可达性由模拟视频/参考图的viewport E2E覆盖。

浏览器用 page.route 模拟模型下载、取消、云未配置、本地转写任务及设置操作，不打真实 API。真实材料截图对下载和 ASR 横幅的响应也明确模拟；不将截图当成真实模型执行证据。

## C. 单个双语 OCR 模型

| 实现                      | 全片正式 WER | 全片正式 CER | 结论                     |
| ------------------------- | -----------: | -----------: | ------------------------ |
| 既有 EN v5 + CH v4        |      5.3216% |     15.4466% | 保留                     |
| PP-OCRv5 CH mobile 单模型 |      9.5906% |     27.6357% | 准确率明显下降，拒绝接入 |

同一774关键帧、同一字幕带、真实 handler 检查点重放及 R25 标准 scorer，基线逐项复现。单模型 English 多73个错误，中文多348个字符错误。32张图暖态 mobile 11.148秒 vs双模型18.962秒；server 25.361秒 vs同次双模型16.338秒，没有速度收益。mobile全774帧OCR阶段计时86.754/98.695秒，第一次与单测争用CPU，不能当作稳定完整任务提速。server仅小样，不报告正式全片准确率；官方列出的CH v5清单没有相应int8权重，本轮不自行量化。

生产 OCR 识别算法与模型保持 R25，完整任务约317秒是既有 R25数字，**本轮没有复跑原方案完整 OCR，也没有达到182秒目标**。详细来源、错误分类、无效中间评分与完整复现命令见 [单模型评估](OCR_SINGLE_MODEL_EVALUATION_20261031.md)。

## 最终验证产物

- 真实最终任务：asr-full-result.json (`<SCRATCH_DIR>/round26/asr-full-result.json`)。
- 真实取消与不可连接下载源：cancel-offline-result.json (`<SCRATCH_DIR>/round26/cancel-offline-result.json`)。
- 截图：`~/claude-scratch/round26/shots/`，DOM几何与三按钮点击检查：screens-ui-results.json (`<SCRATCH_DIR>/round26/screens-ui-results.json`)。
- `pnpm -s check` 通过：Domain dependency boundary / Full snapshot boundary 均 OK。
- `pnpm -s test`：152文件通过，939 passed / 2 skipped（941），17.26秒；首轮唯一失败为直接调用OCR handler的fixture未模拟runner终态，使正确的新重型队列拒绝第二任务。补真实终态后定向20项通过，再全量通过，不加重试。
- Python完整discover：58 tests / OK，3.047秒。旧CTC比较测试需可选Numba，首次缺依赖；仅在scratch/python-test-deps安装numba0.68.1/llvmlite0.50.0用于测试，没有把Numba加入生产依赖或更改真实推理环境。
- 本轮4文件定向Playwright：14 passed（47.2秒）；截图发现容器问题后，最终两文件8 passed（26.2秒），包括任务与保存提示并存、下载卡片取消按钮完整边界。首次3失败来自旧云场景未显式选择云端及保存提示容器定位错误；保留所有请求/取消/保存断言后通过，没有放宽超时或开重试。
- 原始日志分别为 round26/check-final.log、test-final.log、python-final.log、focused-ui-e2e.log；早期失败日志保留，定向结果不充作全量。
- 最终提交的隔离构建和完整 Playwright：final-validation.json (`<SCRATCH_DIR>/round26/final-validation.json`)，含 commit、退出码、耗时与原文尾部。交付条件为两个退出码0、commit与交付HEAD相同，retries=0；定向测试不替代全量。
- 镜像/根目录源码 SHA256、根 dist SHA256/mtime及设计文档原文：final-source-and-dist-verification.json (`<SCRATCH_DIR>/round26/final-source-and-dist-verification.json`)。

## 留待后续

OCR单模型候选失败，182秒目标未达；下一轮需独立评估其他识别模型/推理后端，不能牺牲现有质量。需要独立人工声学时间边界，才能比较Whisper/CTC真实偏差，当前参考的循环性已明确。turbo本轮完成产品入口、模型清单与模拟覆盖，完整真实质量/速度沿用R25，不冒充本轮重测。第22轮两项存储冷路径继续不做；未调用真实云端ASR。4402由Claude部署，使用最终交付HEAD，不热改在线目录。部署主机先运行 `bash scripts/setup-local-inference.sh` 安装共享依赖，再由用户明确下载所选模型；本轮只在round26副本安装运行，没有向宿主默认环境写入。

## 提交

- f15d6d3：固定版本本地语音模型的显式下载、续传与SHA校验。
- 6479525：跨进程共享CPU队列和资源租约。
- b5165fe：OCR/ASR共用JSONL进程管理与可等待取消。
- 1128556：本地模型、能力与转写任务API，FE-43契约。
- 69c87c5：faster-whisper CPU任务、英语CTC、待校对修订与恢复检查点。
- c0c4bda：单模型OCR正式评估与复现脚本，拒绝质量退化候选。
- 85a5342：OCR直接handler测试补完整任务终态。
- 1130f42：1440×900当前句主动作可见与参考图折叠。
- 68804a3：本地ASR、模型管理界面和统一排队反馈。
- f653148：模型卡片里的下载进度、任务链接与取消完整布局。
- 8f690e1：保存/任务提示并存时保住编辑区，移除旧保存条。
- 本文档与IMPLEMENTATION_STATUS单独提交；最终HEAD、构建与全量浏览器原文摘要以外置final-validation.json为准，不为填入自身hash再制造未经验证的后续提交。
