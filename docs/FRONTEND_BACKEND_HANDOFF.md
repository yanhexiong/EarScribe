# 前后端交接清单

前端（Claude Code）在此登记需要后端（Codex）提供的接口、字段或契约变更；后端完成后在同一条目补充实现说明并标记完成。分工见 [AGENTS.md](../AGENTS.md)。

## FE-48 按音频证据挖空（第36轮，后端阶段一）

- 状态：后端实现；前端阶段二待接入，本轮不修改 `apps/web`。
- 任务入口：`POST /api/v1/materials/:id/generate` 新增可选 `selector: 'rules' | 'evidence'`、`difficulty: 'easy' | 'medium' | 'hard'`；缺省为 `rules`、`medium`，旧请求仍走原规则或原 AI 路径。任务输入编辑沿用这两个字段。
- 互斥：`useAI: true` 和 `selector: 'evidence'` 同时出现，创建和编辑任务均返回 400，并提示“AI 挖空暂不支持按音频证据选择，请关闭 AI 或选择规则挖空。”
- 共享契约：`GenerateClozeTaskInput`、`ClozeSelector`、`ClozeDifficulty`；`Blank` / `NewBlankInput` 的可选 `selection: ClozeSelection` 含 `model`、`pMiss`、`reasons`（至多3项中文标签）、`features`（0–1特征映射）。旧空没有该字段，前端应正常显示；后端保存会保留请求携带的该字段，逻辑备份和恢复会保留该字段。
- 保存适配：`material-exercise-persistence.ts` 和 `material-revision-persistence.ts` 当前会从位置重建空对象。阶段二应为位置与答案未变的空透传 `prior.selection`，并把它纳入草稿是否变化的比较；手动新增或改动位置的空不要沿用旧证据。本轮未修改这两处前端代码。
- 前端待做：提供可选的新方法及三档难度、展示理由；不要把未校准的 `pMiss` 宣称为实测错误率。默认仍是规则方法，盲测文件只保存在 scratch，未接入页面。
- 降级：没有有效词级对齐或词仍待校对时，不显示听力类理由。现有本地 CTC 产物的词级状态是 `needs_review`，句子确认不会自动构成词级确认；如何让用户确认词级证据，需要阶段二明确，不能由前端或后端悄悄改成 `aligned`。
- 验证：请求/任务编辑校验、可选元数据的逻辑备份往返、worker有效/过期对齐及历史读取、纯函数约束与性能测试；最终结果见第36轮验收文档。

条目格式：

```md
## FE-01 简短标题

- 状态：待实现 | 进行中 | 已完成
- 前端位置：apps/web/src/...
- 需要：接口 / 字段 / 行为说明，期望的请求与响应
- 前端临时处理：在后端完成前界面如何显示（不伪造持久化）
- 后端实现：（后端填写）接口路径、契约类型、验证方式
```

## 条目

前端先行的条目把请求/响应类型写在 `apps/web/src/api/proposed.ts`，后端实现时请移入 `@listening/contracts` 并告知前端改为从 contracts 导入；字段如需调整，改这里的说明，前端随之更新。前端判断“接口尚未提供”的依据是：`404` 且错误没有 `details`（Fastify 未注册路由时的 `接口不存在`），或 `501`。实现后请让记录不存在时的 404 带上 `details`，以免被误判。

## FE-01 画面字幕识别（硬字幕 OCR）

- 状态：接口实现；真实素材端到端验收未完成（2026-10-17 更正，以本轮验收记录为准）
- 背景：LTT（Linus 谈科技，B 站“官方双语”）语速快、俚语多，ASR 断句和用词常出错；而视频画面里已经渲染了中英双语字幕（不是字幕轨道，yt-dlp 拿不到）。需要从视频帧识别字幕文字与出现时间，作为原文和断句依据。
- 前端位置：`apps/web/src/components/subtitle-ocr.tsx`（材料制作第一阶段的“画面字幕 · 逐帧识别”卡片和识别对话框）；`components/video-caption-probe.tsx`（平台没有字幕时提示可用此功能）；类型见 `api/proposed.ts` 的 FE-01 部分；e2e `tests/e2e/subtitle-ocr.spec.ts`（用 mock 固定了请求/响应形状）。
- 需要：
  1. **保留或获取视频画面**。现在 URL 导入只下载音轨，本地导入用 `-vn` 丢弃画面，都需要补：
     - `GET /api/v1/materials/:id/video-source` → `VideoSourceView`：`status` 为 `ready`（已有可用视频）/ `downloading`（下载任务进行中，带 `fetchJobId`）/ `downloadable`（有 B 站或 YouTube 的 `sourceUrl`，可下载）/ `upload_required`（本地导入未保留画面）/ `unsupported`（纯音频材料，前端隐藏卡片）；并返回 `width`、`height`、`durationMs`，不可用时给 `reason`（中文，直接展示）。
     - `POST /api/v1/materials/:id/video-source/fetch` → `TaskRecord`（建议 type `video_fetch`）：用现有 yt-dlp、代理和安全校验下载**低分辨率**画面（建议 ≤720p、只要视频流），必须与已有音轨时间轴一致（同一来源、同一时长；不一致时任务失败并说明原因）。
     - `POST /api/v1/materials/:id/video-source/upload`（multipart 字段 `video`）→ `VideoSourceView`：本地重新选择原视频；校验时长与已有音频一致（容差约 1 秒）。限制沿用视频导入的 256 MB 上限。
     - 画面文件只放在数据目录的媒体缓存里，可以不进学习数据备份（体积大，可重新获取）；删除材料时一并删除。
  2. **取帧**：`GET /api/v1/materials/:id/video-source/frame?atMs=&width=` → `image/jpeg`，宽度不超过请求值（前端用 960）。前端一次取 6 帧用于框选字幕区域，需要在 1 秒左右返回；可缓存。
  3. **试识别**：`POST /api/v1/materials/:id/subtitle-ocr/preview`，请求 `{ region, lineFilter, timestampsMs }`（`region` 为相对画面的 0–1 比例 `{top,bottom,left,right}`，最多 8 个时间点）→ `SubtitleOcrPreview`：`engine`（展示用名称）、`warnings`、每帧 `lines[]`（`text`、`language: 'en'|'zh'|'other'`、`confidence` 0–1 或 null、`kept`：是否按 `lineFilter` 保留）和可选的裁剪图 `cropUrl`。同步返回，建议 10 秒内。
  4. **整段识别任务**：`POST /api/v1/materials/:id/subtitle-ocr`，请求 `SubtitleOcrTaskInput` → `TaskRecord`，type 必须为 `subtitle_ocr`，`input.materialId` 必填（前端按这两个字段恢复显示进行中的任务）。任务要求：
     - 在 `rangeStartMs`–`rangeEndMs` 内（null 表示整段）按 `sampleFps`（2/4/8）取帧，只识别 `region` 内的文字；`lineFilter: 'english'` 时中文行不进入原文（双语字幕按行分开、按文字判断语言）。
     - `chineseAsTranslation: true`（默认，仅在 `lineFilter: 'english'` 时为 true）：同一条字幕里的中文行作为对应句子的中文翻译，按 FE-03 存为 `source: 'subtitle'` 的译文；一句话由多条字幕合并时，译文按同样顺序拼接。
     - 相邻帧文字相同（允许 OCR 的细小差异，如标点、单个字符）视为同一条字幕；得到字幕条的出现/消失时间。
     - `segmentation: 'sentence'`：把跨多条字幕的一句话合并，再按本材料的句子切分设置（`materialProcessingOptions`）切句；`'cue'`：一条字幕一句。
     - `timing: 'align'`：以字幕时间为初值，用现有本地强制对齐修正起止；对齐失败的句子保留字幕时间并标为待复核。`'subtitle'`：直接使用字幕时间。
     - 结果生成**新的待校对修订**（不自动完成第一阶段，不改历史修订/练习/作答）；识别把握低的句子标成第一阶段现有的待试听确认状态，进入“待校对句子”队列。
     - `TaskRecord.output` 为 `SubtitleOcrTaskOutput`：`revisionId`、`cueCount`（字幕条数）、`segmentCount`（生成句数）、`lowConfidenceCount`、`translationCount`（带中文翻译的句数）、`warnings`。前端据此显示“已生成新的待校对版本：N 句（来自 M 条字幕），K 句识别把握较低；T 句带中文翻译”，“载入新版本”后重新读取材料详情。
     - 进度用现有 `TaskProgress` 步骤（如 取帧 → 识别 → 合并字幕条 → 对齐），停止、重试、删除与其他任务一致。
  5. **识别引擎**：优先本地 OCR（例如 PaddleOCR / RapidOCR 的 ONNX 模型，不需要 API Key、不产生费用）；如改用已配置的视觉模型服务，需在设置中可选，并在 `engine` 中写明。英文俚语、缩写（gonna、y'know）按画面原样输出，不做改写。
- 前端临时处理：接口返回 `404 接口不存在` 时，只有 B 站 / YouTube 来源的材料显示卡片，并提示“后端尚未提供画面字幕识别（FE-01），界面已就绪”，按钮不可用；不伪造任何结果。
- 验收：在 LTT 材料上框选底部双语字幕区域，试识别能正确分出英文行与中文行；整段识别后生成新修订，句子边界与英文字幕一致，第一阶段校对队列包含低置信度句。
- 后端实现（2026-10-13）：
  - 已提供本条要求的全部六组路径：`GET video-source`、`POST video-source/fetch`、`POST video-source/upload`、`GET video-source/frame`、`POST subtitle-ocr/preview`、`POST subtitle-ocr`，前缀均为 `/api/v1/materials/:id`。返回共享 `VideoSourceView`、`SubtitleOcrPreview`、`TaskRecord`；记录不存在的 404 带 `details`。
  - `video_fetch` 复用 yt-dlp 的 B 站 / YouTube 适配器、已保存代理与公网 URL 校验，只下载不超过 720p 的直接视频流；无法取得直接流时明确要求上传。视频入库检查与音轨的时长差不超过 1 秒，缓存剥离音轨。本地 `local_import` 视频任务现在同时保留画面；材料删除时删除画面缓存，原学习音频保留。下载由用户点击触发，不在旧 URL 导入时额外发起下载。
  - 本地引擎为 RapidOCR 3.4.1 + ONNX Runtime 1.23.2，安装入口 `bash scripts/setup-subtitle-ocr.sh`；默认环境在 `~/.cache/listening/rapidocr`，可通过 `LISTENING_OCR_PYTHON` 指向其他 Python。无需 API Key，没有接入付费视觉服务。类型与领域返回值集中在 `packages/contracts/src/authoring.ts`。
  - 预览返回逐行语言、置信度和裁剪图。`subtitle_ocr` 支持 2/4/8 fps、指定区域与时间段、字幕条去重、跨字幕句子合并、材料分句规则和声学对齐；对齐失败保留字幕时间。置信度低于 0.85、未知置信度或字幕条内部细分的估计时间进入 `needs_review`。全部输出修订保持 `needs_review`，不能自动进入第二阶段。
  - 中文字幕写入 FE-03 译文层，保留已继承的人工译文。任务有实际帧计数、合并、对齐及保存步骤；停止后不提交，重试复用已识别帧检查点。预览图可缓存，整段识别不长期保存每一帧图片，视频缓存和任务记录不进学习备份。
  - 验证：合成 MP4 真正取帧、画面时长不匹配拒绝、双语行过滤、新修订与原历史隔离、低置信度、对齐失败回退、停止/重试、本地视频保留/删除、下载选择及私网地址拒绝均通过后端测试；实际 RapidOCR 对合成双语画面的英文俚语与中文识别通过。未对用户的 LTT 原视频进行验收，也未访问个人数据或真实模型 API。

- 后端补充（2026-10-14）：B 站 `No video formats found` 现在等待 1 秒后重新提取一次，沿用原时间预算并支持停止；仍失败时通过原有任务错误字段显示中文诊断。音频导入、字幕探测、`video_fetch` 共用此处理，不改接口或布局。使用公开样本 `BV1ceYR65ERT`、独立临时目录实际完成音频导入（590640 ms）及 720p 画面下载（590390 ms）；未发现原生字幕轨道。本轮未复现线上空格式响应，重试与持续失败由模拟回归覆盖，不代表已完成整段硬字幕 OCR 验收。

## FE-02 读物导出为听写讲义（文档 + 切割音频 + 答案）

- 状态：2026-10-17 有界端到端矩阵通过：真实合成音频/DOCX/PDF/ZIP，3 级目录与 8 单元；翻译仅 mock，真实翻译质量未验收。
- 背景：把一个读物（书架中的一个目录/单元）或一个系列（整个书架）导出成离线可用的听写讲义：文档里划定每次听写的内容，配套切好的音频，文末附每一节的答案。
- 前端位置：`apps/web/src/components/shelf-export.tsx`（导出对话框和“导出记录”）；入口在 `pages/bookshelf.tsx` 书架详情页（顶部“导出讲义”导出整个书架，目录行的导出按钮只导出该目录）；类型见 `api/proposed.ts` 的 FE-02 部分；e2e `tests/e2e/shelf-export.spec.ts`。
- 需要：
  1. `POST /api/v1/bookshelves/:id/exports/plan`，请求 `ShelfExportOptions` → `ShelfExportPlan`。前端在选项变化后 400 ms 调用一次（会中止上一次），需要快速返回、不写数据。
     - `entryIds`：前端已展开目录、按目录顺序给出的**单元** id；必须都属于该书架，单元 `unavailable` 时放入 `skipped`。
     - `mode: 'cloze'` 使用单元固定的已发布练习（`exerciseVersionId`），空格按讲义内连续编号；`'sentence'` 每句整句听写，答案为原文。`missingExercise` 决定无练习单元在挖空模式下是跳过还是改为整句。
     - `split`（`ShelfExportSplit`）决定怎样把单元划成“每次听写”，所有切分都只发生在句子之间，排除的句子和元数据不出现在讲义里：
       - `{ kind: 'unit', maxMinutes }`：一个单元一次。
       - `{ kind: 'section', level, maxMinutes }`：按书架目录（系统里的“节”）合成一次。`level` 为数字时按从导出根算起的第几级目录（整书架导出时第 1 级是书架下的顶层目录；导出某个目录时，该目录本身是第 1 级），`'deepest'` 为单元直接所在的目录。同一目录下的单元按目录顺序拼成一次听写（音频按顺序拼接，讲义里保留各单元小标题）；不在任何该级目录里的单元各自一次。
       - `{ kind: 'duration', targetMinutes, crossSections }`：按**原音频时长**打包，每次大约 `targetMinutes` 分钟：依次合并相邻的短单元，超过目标的单元在句子之间切开，使每次尽量接近目标（建议允许 ±30% 偏差，避免切出很短的尾巴）。`crossSections: false` 时不把不同目录的单元合在一次里。
       - `maxMinutes`（unit / section 模式，可为 null）：某次超过该时长时再在句子之间切开。
       - 被切开或合并的部分，标题用“单元名（1/2）”或“目录名”这类可读名称。
     - 返回每次听写 `parts[]`：`index`、`title`、`sectionPath`（所在目录路径）、`entryIds`（这次覆盖的单元，按目录顺序，部分覆盖也列出）、实际 `mode`、`sentenceCount`、`blankCount`、`translatedCount`（已有中文翻译的句数）、`sourceDurationMs`、`audioDurationMs`（加停顿/重复/变速后的长度）、`audioFileName`；以及 `skipped[]`（含中文 `reason`）、`totalAudioMs`、`translation`（未请求译文时为 null，否则 `{ missingCount, modelConfigured }`）、`warnings`。
  2. `POST /api/v1/bookshelves/:id/exports`，请求同上 → `ShelfExportRecord`（含 `jobId`），后台任务（建议 type `library_export`）生成一个 ZIP：
     - **讲义文档**（`document.format`：docx 或 pdf，标题 `document.title`）：封面与目录；每次听写一节，写明标题、所在目录、对应音频文件名和时长；挖空模式印出带编号空格的正文（只有编号和下划线，不提示字母数，与在线听写的无提示原则一致），整句模式每句给书写横线并标句号。
     - **答案**（`document.answers`）：`appendix` 文末附录按目录分节、按每次听写列出编号答案；`after_each` 每次听写后紧跟答案（建议另起一页）；`separate` 生成单独的答案文档。`includeTranscript` 为 true 时答案里附整段原文。
     - **中文翻译**（`translation`，译文来自 FE-03）：`include: 'answers'` 答案中每句英文后附中文；`'handout'` 听写页每句（或每个空所在句）也印中文，作为提示；`'none'` 不附。`layout: 'interleaved'` 译文排在句子下方，`'columns'` 中英左右两栏表格。`missing: 'model'` 时，缺少译文的句子在导出任务里用已配置的文字模型翻译并**按 FE-03 保存**（`source: 'model'`），以后导出复用；`'blank'` 或文字模型未配置时留空，并在 `warnings` 里说明。
     - **音频**（`audio/` 目录，MP3）：每次听写一个文件，按句子区间从材料音频切出；每句播放 `repeat` 遍、句后静音 `pauseSeconds` 秒、按 `speed` 变速（保持音高）。`includeOriginal` 另附原速、无停顿的完整片段；`sentenceClips` 另附逐句文件（子目录按“次”编号）。文件名按 `01-标题.mp3` 编号，与讲义中写的一致，去掉文件系统不允许的字符。
     - 只读已发布修订和练习，不修改学习数据；导出文件存放在数据目录、不进学习数据备份。
  3. `GET /api/v1/bookshelves/:id/exports` → `ShelfExportRecord[]`（新的在前）：`status`（`queued`/`running`/`succeeded`/`failed`/`cancelled`）、`title`、`createdAt`、`completedAt`、`fileName`、`sizeBytes`、`partCount`、`error`。前端在有进行中的记录时每 2.5 秒刷新，并用 `GET /jobs/:jobId` 显示当前步骤（`TaskProgress.currentStepKey` 对应步骤的 `label` 和 `detail`，如“切割音频 · 第 2 / 6 次”）。
  4. `GET /api/v1/exports/:id/download` → `application/zip`，带 `Content-Disposition`（文件名用 `fileName`，含中文时用 RFC 5987 `filename*`）。
  5. `DELETE /api/v1/exports/:id` → `{ deleted: true }`，删除导出文件和记录，不影响学习数据；进行中的导出先停止任务。
- 前端临时处理：`plan` 返回 `404 接口不存在` 时，对话框仍可选择范围和选项，导出内容区显示已选单元数和按 `estimatedMinutes` 合计的学习量，并说明“后端尚未提供导出（FE-02）”；“导出记录”不显示。点击“开始导出”会显示同样的错误，不伪造导出结果。
- 验收：一个含两级目录、包含无练习单元的书架，按“挖空 + 文末答案”和“整句 + 单独答案”各导出一次：讲义里每次听写的内容、编号、音频文件名与 ZIP 内文件一致；音频停顿与重复符合设置；答案与在线判分的标准答案一致。三种切分各验证一次：按第 1 级目录时每个顶层目录一次；按 5 分钟时各次原音频时长接近 5 分钟且切口都在句间。附译文时，有字幕译文的句子用字幕译文，缺失的句子用 AI 补全后能在材料页“中文翻译”看到。
- 后端实现（2026-10-13）：
  - 已实现 `POST /api/v1/bookshelves/:id/exports/plan`、`POST /api/v1/bookshelves/:id/exports`、`GET /api/v1/bookshelves/:id/exports`、`GET /api/v1/exports/:id/download` 和 `DELETE /api/v1/exports/:id`；请求和响应使用 contracts 中的 `ShelfExportOptions`、`ShelfExportPlan`、`ShelfExportRecord`。任务类型为 `library_export`。
  - plan 无数据库写入；创建时固定书架引用的已发布修订、练习与片段快照。支持单元、目录层级、目标时长三种切分和 unit/section 最大时长；只在句间切开，长单句无法切短时给警告。目录中混合挖空/整句回退时保留单次目录分组，part.mode 为 cloze，内部按每个单元的实际模式生成内容。标题、连续编号、单元小标题、目录路径与音频文件名写入讲义。
  - DOCX 通过 OOXML + JSZip 生成，PDF 通过 python-docx 1.2.0 + ReportLab 4.4.9 输出，安装入口 `bash scripts/setup-export-documents.sh`，默认 Python 在 `~/.cache/listening/documents`，可用 `LISTENING_DOCUMENT_PYTHON` 覆盖。支持中文字体，`LISTENING_PDF_FONT` 可指定字体；不依赖当前系统缺少 Writer 的 LibreOffice。
  - FFmpeg 实际生成 MP3，支持重复、静音、保持音高变速、原速片段及逐句文件。答案附录/每节后/独立文档、原文、译文行间/两栏均支持。缺失译文按选项调用文字模型并写回 FE-03；没有配置时留空并在 ZIP 的 `说明.txt` 与任务 output.warnings 中说明。
  - 导出文件及其记录不进入学习备份；删除进行中的导出会先停止任务，禁止已停止的 worker 提交文件。删除对应 library_export 任务也会清理导出记录与文件；不改学习作答数据。下载提供 ZIP 类型及 UTF-8 `filename*`。
  - **前端待补接一个字段，不涉及布局：** `ShelfExportOptions` 新增可选 `rootEntryId?: string | null`。整书架导出传 null，目录导出传当前 `rootId`；`components/shelf-export.tsx` 组装 options 时补传。仅靠 entryIds 无法无歧义区分“选择了全部单元的目录导出”和“整书架导出”，旧客户端未传时后端兼容为：选中全部单元按书架根，否则按最深公共目录推断。需要明确根目录才能严格满足目录层级验收。该字段已经进入共享类型和服务端校验，本轮按分工未修改前端文件。
  - 验证：已用二级目录、缺练习单元覆盖三种切分、明确根目录、最大时长、只读预览与跨书架拒绝；实际 DOCX/PDF/MP3 打包、编号/文件名一致、音频时长、独立答案、译文补全复用、下载/删除/取消以及备份排除通过后端测试。

## FE-03 句子中文翻译

- 状态：2026-10-17 有界端到端矩阵通过：真实合成音频/DOCX/PDF/ZIP，3 级目录与 8 单元；翻译仅 mock，真实翻译质量未验收。
- 背景：导出讲义要附中文翻译；LTT 的双语字幕本身带中文（FE-01 可以直接得到），其他材料需要 AI 翻译或手动填写。译文需要可查看、可修改、可复用。
- 前端位置：`apps/web/src/components/segment-translations.tsx`（材料总览页底部“中文翻译”折叠面板）；`components/subtitle-ocr.tsx`（“把中文行存为该句的中文翻译”）；`components/shelf-export.tsx`（导出时的译文选项）；类型见 `api/proposed.ts` 的 FE-03 部分；e2e `tests/e2e/segment-translations.spec.ts`。
- 需要：
  1. **存储**：译文是挂在修订句子上的一层可编辑数据，按 `(revisionId, segmentId)` 保存 `text`、`source`（`subtitle` / `model` / `user`）、`version`、`updatedAt`；修改译文不产生新修订、不影响练习和作答。随学习数据备份。
  2. **跨修订继承**：生成新修订（校对、重新切分、OCR 等）时，文字完全相同的句子带上原译文；文字变了的句子不继承（前端会显示为缺少译文）。
  3. `GET /api/v1/revisions/:id/translations` → `RevisionTranslations`：`revisionId`、`language: 'zh-CN'`、`items[]`（只返回有译文的句子）、`model: { configured, name }`（已配置的文字模型，用于是否允许 AI 翻译）。
  4. `PUT /api/v1/revisions/:id/translations/:segmentId`，请求 `{ text, expectedVersion }`（新建时 `expectedVersion` 为 null）→ 保存后的 `SegmentTranslation`，`source` 变为 `user`；`text` 为空表示删除，返回 `{ deleted: true }`。版本不符返回 409。
  5. `POST /api/v1/revisions/:id/translations/generate`，请求 `GenerateTranslationsInput`：`scope: 'missing'` 只翻译没有译文的句子；`'model'` 同时重做 `source: 'model'` 的译文（不覆盖 `subtitle` / `user`）；可选 `segmentIds` 限定范围。→ `TaskRecord`（type `translate_segments`），`output` 为 `{ translatedCount, skippedCount, warnings }`。翻译时带上下文（前后几句），口语、俚语译成自然的中文；排除的句子和元数据不翻译。
  6. FE-02 导出（`translation.missing: 'model'`）和 FE-01 识别（`chineseAsTranslation`）都写入这一层，不另存一份。
- 前端临时处理：接口返回 `404 接口不存在` 时，面板显示“后端尚未提供句子翻译（FE-03）”，输入框和 AI 按钮不可用；在线听写和复盘页面不显示译文。
- 验收：LTT 材料经 FE-01 识别后，大部分句子带 `字幕` 来源的译文；AI 补全只填缺失句子；手动修改后来源变为“手动”，再次 AI 生成不会覆盖；重新校对文稿后未改动的句子保留译文。
- 后端实现（2026-10-13）：
  - 已提供 `GET /api/v1/revisions/:id/translations`、`PUT /api/v1/revisions/:id/translations/:segmentId` 和 `POST /api/v1/revisions/:id/translations/generate`，生成返回 `TaskRecord`，任务类型 `translate_segments`。
  - 共享类型为 `SegmentTranslation`、`StoredSegmentTranslation`、`RevisionTranslations`、`GenerateTranslationsInput/Output`。存储在 `AppState.translations`，旧快照缺失此字段仍兼容，备份恢复验证句子/修订引用。存储键为 revisionId + segmentId，新增需 expectedVersion:null；修改或删除需匹配 version，否则 409；人工保存的 source 为 user。
  - 新修订和未发布修订替换句子 ID 时，在同一事务内按完全相同的文字与重复出现次序继承；变化的文字不继承，旧修订译文保留。译文编辑不创建文稿修订，不改练习、作答或首次分数。
  - `missing` 只补缺失；`model` 也可重做模型译文，但不覆盖 subtitle/user。请求带前后两句上下文，元数据与排除句不调用模型；返回时再次校验译文版本，保留任务期间的人工修改。停止任务中止请求并禁止提交，识别/导出共用此存储层。
  - 验证：并发版本冲突、删除、跨修订句子拒绝、404 details、精确继承、人工译文保护、missing/model 范围、停止提交、备份恢复与损坏引用拒绝，以及导出/OCR 写入同一译文层均通过后端测试。

## 共享类型接入说明（后端，2026-10-13）

FE-01/02/03 的公开接口类型已从前端提案复制到 `@listening/contracts`（`authoring.ts`），已有字段未重命名。前端可将 `api/proposed.ts` 中对应类型定义改为从 contracts 导入/再导出；HTTP 调用函数保持现有路径。后端未改 `apps/web/**` 或 UI 测试。FE-02 的 rootEntryId 是唯一需要前端补传的新字段，详见该条目。

## FE-04 字幕区域矩形移动、缩放与 OCR 性能反馈

- 状态：后端性能与前端选区交互均已实现；用户最终验收待确认。
- 用户反馈（2026-10-14）：画面字幕识别慢；已有矩形无法拖动，只能重新画。
- 定位：`apps/web/src/components/subtitle-ocr.tsx` 的 `SubtitleOcrDialog` 原先在 stage 的 `onPointerDown` 中始终记录新框原点，`onPointerMove` 始终重画，因此矩形内部拖动也会重置区域。2026-10-14 按分工仅登记交接；2026-10-15 用户明确再次要求实现可拖动宽高和位置的矩形，本次由 Codex 直接修改该控件及其测试，其他前端模块保持原状。
- 前端实现：区分 `move` / 八方向 resize / `draw`。框内拖动保持宽高并移动，四边整条边和四角手柄可调整大小，框外拖动创建新框；约束到画面内和现有最小尺寸。使用 pointer capture，处理 pointerup/pointercancel/lostpointercapture，Escape 取消本次拖动并恢复原框。百分比实时同步，旧试识别结果失效；拖动期间迟到的旧请求不会重新展示。方向键微调，Shift+方向键加速，手柄可聚焦操作；沿用归一化坐标，不改识别设置布局。
- 接口：继续使用 `SubtitleRegion {top,bottom,left,right}` 的 0–1 归一化坐标，以及现有 preview/task 请求，无需新增接口或假保存。区域校验仍由后端执行。
- 后端实现：任务每批最多 8 帧使用一次 FFmpeg 解码并裁切；任务内复用字节完全相同的裁切画面的原始 OCR 行（缓存最多 64 项），保留每个采样时间及空字幕，不以近似画面跳过识别。预览的远距离采样保留独立定位。任务按已处理帧更新原有 `TaskProgress`（高频更新限制到约 4 次/秒，取帧阶段结束必更新），每批仍保存断点；停止、重试逻辑兼容。
- 验证范围：桌面 1440 px、390 px 和 320 px 浏览器测试覆盖移动、八个手柄缩放、越界和最小尺寸限制、Escape 取消、百分比同步、键盘移动、旧预览失效及预览/正式任务提交新坐标；另保留原有从重新框选到生成任务的完整流程测试。用户最终验收仍由用户进行。

## FE-05 OCR 后英文拼写检查与粘连词候选

- 状态：候选/空格修复已实现；2026-10-17 在 14 帧上未退化，真实全片拼写准确率未验收。
- 用户反馈：字幕 OCR 中出现单词粘连与疑似拼写错误，需要识别后的检查。
- 后端：复用现有 `nspell` + `dictionary-en`，词典拒绝的单词给出拼写候选；使用词典与 word-break 动态规划寻找最多三个词的分词候选。合法词、缩写撇号和常见口语形式保留；专名/技术词只作为可疑项，不自动改写原文，不调用 LLM。原始 OCR 文字仍完整保存在修订中；检查不改变时间、修订状态或校对确认。
- 契约：`TranscriptSpellingIssue {startOffset,endOffset,original,kind,suggestions}`，kind 为 `joined_words` / `possible_spelling`；`TranscriptSpellingCheck {engine,checkedWordCount,issues}`；`RevisionSpellingCheck` 增加 `revisionId,revisionVersion`。以上均由 `@listening/contracts` 导出。
- 预览：`SubtitleOcrPreviewLine.spellingIssues?` 针对英文行，偏移相对该行，warnings 提示存在可疑拼写。整段任务：新增 `spelling` 进度阶段，`SubtitleOcrTaskOutput.spellingCheck?` 保存生成时的报告，偏移相对新修订 `correctedText`，warnings 提示总数。任务不逐帧重复查词，只在合并字幕后检查一次。
- 既有/已编辑文稿：`GET /api/v1/revisions/:id/spelling-check` 返回当前修订版本对应的最新检查；不存在返回带 details 的 404。该接口只读，不持久化第二份会过期的文稿；任务报告只是生成时的快照，编辑后应重新取此接口。
- 前端待办：第一阶段校对原文中定位可疑词、显示候选并允许采用或忽略；采用通过现有文稿编辑/保存流程，保留撤销能力，不凭候选自动确认文稿。应用前核对 revisionVersion 和 `correctedText.slice(startOffset,endOffset) === original`，编辑后重新检查，避免旧偏移套到新文稿。现阶段后端已有报告和提示，候选可视交互尚未实现。

- 2026-10-15 粘连整句补充（覆盖上文“最多三个词”和“只给候选”的旧行为）：用户报告 `But,nowthatthat'snolongerprofitable,`。已改为支持撇号及最多 128 字符粘连串的词频加权 word-break，使用 Wordninja 2.0.0 公共词频前 20,000 词排序，并由 Hunspell 验证单词。最佳拆分代价明显领先时自动插入空格；不是对任意拼写候选自动替换字母，不能当作语义或人名正确性保证。
- 试识别 `SubtitleOcrPreviewLine.text` 直接返回空格修复后的文字，新增可选 `rawText` 保存修复前 OCR 行；现有 UI 已直接显示 text，无需等候选界面即可看到修复结果。整段任务在字幕合并后、句子切分与声学对齐之前修复空格，新文稿 `correctedText`/片段/对齐输入一致，`MaterialRevision.rawText` 保留原始合并字幕；可选 `spacingRepairCount` 返回修复的粘连串数量。warnings 说明已恢复空格并要求校对。未改变旧修订或个人学习数据；已有修订的 GET spelling-check 会返回改进后的候选，但不会偷偷改写文稿。

## FE-06 OCR 声学时间未应用与句首句尾截断

- 状态：未通过真实音轨验收（2026-10-17 更正）；实现了回退和保护，仍有重叠且缺独立人工真值。
- 确定原因：`createEchogardenAligner` 返回带有效时间但 status=`needs_review` 的候选，OCR worker 原来只接受 `aligned`，导致计算完成仍沿用字幕显示时间。字幕文本置信度高时还被误标 `manual`，与音轨实际准确性和人工确认无关。
- 修复：接受 `aligned` / `needs_review` 的有限、正时长且不超出音轨的时间；生成的片段统一待复核。首尾词无法定位时不使用部分词的起止时间截短整句，保留字幕时间并给明确 warning；词级结果保存至已有 `alignments` 存储，供后续按词/句复听使用。
- OCR 选择的字幕条/句子边界明确传给对齐器，避免通用解析器再次切句后偏移范围无法匹配。仅识别一段时使用该段加前后各最多 1 秒的音频上下文，带 `originalOffsetMs` 映射回原始时间轴；截图时间与修订时间仍是原始绝对毫秒。临时 WAV 支持取消并自动清理。对齐阶段转发引擎进度。
- 契约补充：`SubtitleOcrTaskOutput.timingReviewCount?` 表示需要试听确认的句数，`lowConfidenceCount` 仅表示 OCR 文字识别把握较低的句数；前端可分别呈现，不能把全部待试听句子描述成“文字识别把握较低”。现有字段兼容，无布局变动要求。
- 验证：模拟真实 `needs_review` 状态确认音频边界实际写入；含两个句号但选择按字幕条分段的文稿仍作为同一对齐片段；合成音频真实截出上下文并校验时长/偏移/临时文件清理；句首/句尾缺词分别覆盖回退。既有材料不会被后台改写，需用户显式重新处理或校对；没有以合成/模拟测试宣称真实录音已达到逐句准确对齐。

## FE-07 真实样例 OCR 质量验收

- 第四轮：本地 EN 全片邻帧清洗后，既有主片/留出 14 帧参考分别 11/11、12/12 完整匹配，WER 0%，空帧误报 0/3、0/2。不是单帧模型或全片人工准确率；仍有游戏背景残留。API 仍 522，整体未通过，详见 [第四轮报告](ACCEPTANCE_ROUND4_20261018.md)。

- 第三轮状态：字幕识别/音轨质量整体仍未验收通过。两视频全片关键帧差异候选已看图核对；API 整片和留出因 8 轮健康探测全 522 未运行。对齐脚本修复后全片可信参考仍不足。不能将协议测试或局部 WER 宣传为全片可用，详见 [第三轮报告](ACCEPTANCE_ROUND3_20261018.md)。

- 状态：2026-10-18 本轮整片和留出集调用均被上游 522 阻断，质量未通过；见 [第二轮报告](ACCEPTANCE_20261018.md)。2026-10-17 真实 API 的 14 帧和已失败 8 帧回归通过；全片任务三次尝试未完成，整体质量与稳定性未验收。用户要求使用 BV1ceYR65ERT 测试准确率，已重新下载公开样例并经过实际视频准备/裁切流程评估。完整结果见 [OCR_BV1ceYR65ERT_EVALUATION.md](OCR_BV1ceYR65ERT_EVALUATION.md)。本轮没有把实验参数改成默认配置。
- 14 个人工查看的采样画面中，11 个有英文字幕（113 个参考词）、3 个没有听力字幕。当前默认双行区域 + 中文模型 + 空格修复：完整匹配 0/11、WER 119.5%、无字幕误报 2/3。完整双语区域 + 中文模型 + 空格修复为 8/11、WER 24.8%；完整英文行 + 英文 PP-OCRv5 为 9/11、WER 14.2%、无字幕误报 0/3。此结果是本片样本内对比，不是全片或跨视频准确率。
- 前端问题：底部双行/单行预设都以 96% 为下沿，本片英文延伸到约 98%，造成裁断；双行预设上沿 72% 还纳入衣服和网页正文。选区手柄功能已实现，但预设和边界提示需要独立整改，不能把“能拖动”当成区域默认正确。
- 2026-10-15 的后端基线问题（目前默认已由 FE-08 替换）：当时默认识别器为中文 ch-v4，英文需要使用适当的 en 识别器；双语场景必须保留中文译文而非直接改成全英文模型。空格恢复不能修复被裁掉的字母或判断背景文字是否属于字幕；当前模型/区域问题需要优先于继续增加拼写规则。
- 未直接采用的实验：白字阈值分离虽然解决两个背景重叠帧，却在实际处理链路中漏掉另两个正常字幕帧，WER 为 18.6%，不能全局默认启用。需明确适用字色、区域与可复核样本，模型置信度不能代替用户试听/看图验收。

## FE-08 画面字幕改用视觉 API

- 第四轮：应用主机 api.provider.example 与 Codex 的 api.alt-provider.example 不同；开场、收尾共 4 请求/2 图片均 522，未运行整片或 P4，剩余整片预算 3 次。需要检查/更换应用服务，未擅自切换配置。不得把本轮本地 OCR 的 WER 0 宣传为 API 整片已通过。

- 第三轮状态：8 轮最小纯文字与单图探测，16 请求 / 8 图片发送全部为 522，本轮全片未启动，整片链路、v3 留出质量仍未通过；详见 [第三轮报告](ACCEPTANCE_ROUND3_20261018.md)。留出本地 EN OCR 11/12、WER 10.83%、空帧 0/2 是另一引擎的结果，不能用于宣传视觉 API 已验收。

- 状态：2026-10-18 本轮 79 图 / 10 请求全部 522，整片成功 0/1，重试机制生效但完整链路仍未通过。上一轮真实 14 帧 WER 0%、11/11 匹配、无字幕误报 0/3；全片三次任务均未完成，不能标为全片验收通过（2026-10-17 一次性授权实测）。
- 用户要求：本地模型对客户端不友好，改用 API。生产 preview 与 subtitle_ocr worker 均默认 `createConfiguredSubtitleOcrEngine` → `ApiSubtitleOcrEngine`，复用已存在的 `text` 配置。无需新增请求字段或配置存储；旧 UI 请求即可使用新实现。配置模型必须能读图片，不是纯文本模型。
- 协议：OpenAI-compatible Chat Completions，`messages[].content` 的 `image_url` 数据 URL，`response_format=json_object`；不支持直接填 Responses/Messages/MinerU 端点。图片为用户选择的字幕区域，最多 8 张不同图片一批；完全相同图片缓存，保留独立时间戳。返回严格检查帧编号，confidence=null，英文不自动拆词，拼写候选保留。任务继续 needs_review。
- 错误与进度：缺配置明确指向设置；错误不回退本地。2026-10-18 起 preview/worker 的批次调用对可重试错误最多重试 4 次，遵守 Retry-After；结构错误重试 1 次。耗尽后不再叠加整任务自动重试；重发可能计费，实际次数记入 warnings/账本。关键帧检测和识别分别计数，重试等待期间显示原因；见 FE-14/15。停止取消请求且阻止后续写入，不保证远端计算已停止。模型/服务变化不复用旧识别批次。
- 前端待办：字幕面板注明使用设置中的文字模型（需支持图片），提供设置入口；设置页文字模型用途加入字幕视觉识别。不要把 MinerU 文档服务描述成此入口的服务。现有“字幕时间 + 本地对齐校准”仍会调用本地对齐，保留“直接使用字幕出现与消失时间”供完全不运行本地推理时选择。采样频率影响 API 图片量，应在提交前解释。
- FE-07 后续：本次已替换生产中文本地识别模型；底部预设裁切问题仍需前端调整，API 也不能恢复被裁掉的字母。本次一次性授权实测：原 14 帧 v2/v3 均 WER 0%；前 158 秒 30 个句段目视检查有 2 个被网页正文污染，v3 在对应 8 帧连续批次上将 0/7 匹配、WER 433.3%、误报 1/1 改为 7/7、0%、0/1；v3 未跑全片。首尾截断仍无独立试听真值。详见真实评估文档，不能用 mock 或局部满分替代全片质量。

- 保存链路实测限于已有的 632 帧/前 158 秒：33 个输出句段（含背景误识别）、32 条字幕译文、33 个 needs_review；本地对齐运行完成不代表边界正确。全片总句数、译文数、试听数仍未知。
- 2026-10-17 上一轮实际 1483 张图片、212 次视觉请求；3 个全片任务中第 3 个使用了两次检查点恢复。未调用 ASR/翻译 API，未改 AGENTS.md 的长期限制，所有配置副本已删除。前端仍应提供显式试听确认，不依据这次参考集成绩自动放开材料阶段。

- 性能/调用语义：生产默认串行，每批最多 8 图。验收脚本可显式 --concurrency 2 测试两批并发，但本轮并发全片未跑通，仅前 72 秒请求阶段 305.534→199.026 秒，不能宣称全片加速已验收。并发实现保留时间顺序、批次检查点与停止取消；没有新增前端设置字段。

## FE-09 API 接入教程页

- 状态：文档与可直接访问的服务端教程页已完成（2026-10-16）；前端导航入口待接入。遵守目录所有权，未修改 apps/web 页面或布局。
- 页面：`GET /api/v1/help/providers` 返回 HTML 教程，有章节目录、设置/任务链接、移动端表格滚动及打印样式。开发环境通过现有 Vite `/api` 代理可打开同一路径，生产直接由 Fastify 返回。无需模型配置或外部 API 调用。
- 源文档：`docs/API_INTEGRATION_GUIDE.md` 是唯一正文来源；`GET /api/v1/help/providers.md` 返回 text/markdown。发布时须保留仓库 docs 文件；当前 pnpm start 的仓库部署方式已包含该目录。
- 内容：三份配置与四类用途、已实现适配器与按条件接入的 provider、Chat Completions / Transcriptions / MinerU v4 请求响应、文字 json_schema 与视觉 json_object 差异、认证/URL 规则、SSH 网络位置、测试边界、时间戳策略、限额/超时、取消/计费与排错。供应商官方资料已核对，但不声称真实账户全量验证。
- 前端待办：设置页 ProviderProtocolHelp 与解析规则帮助中添加普通 `<a href="/api/v1/help/providers">API 接入教程</a>`（使用普通链接进入 HTML 文档，不用 React Router Link 接管），可选择新标签；源码下载为 `/api/v1/help/providers.md`。原组件的简要说明应与教程一致，尤其补充视觉共用 text、schema 要求与 MinerU 根地址限制。页面入口无新的配置/持久化契约。

## FE-10 声学边界保护与真实验收状态

- 前端接入（2026-10-20，a615a78）：字幕识别表单“高级：句首/句尾保护”提供 0–500 ms 两个整数输入，默认 80/120；只有改过默认值且选择“本地对齐校准”时才发送 `boundaryPadding`，改回默认即省略。

- 第七轮：按用户更新的相对准入规则，标准 BASE int8 已替换默认，DTW 用于交叉检查与故障回退。独立播放范围继续有效，重点试听和模型准备交接 FE-22，共用字幕去重交接 FE-23。此前各轮“未接入”保留作历史状态。

- 第六轮更新：BASE wildcard/整词 skip 仅完成实验，主片仍有首/尾 3/2 截断、37/143 回退，未准入。生产继续使用现有 DTW 和 FE-19 播放范围；新的置信度输出也仅为实验文件，限制见 FE-21。

- 第五轮更新：保护范围已从编辑时间分离为 playback 两字段，正常相邻播放可共享最多 250 ms；见 FE-19。英文 CTC 实测未达全部门槛，未替换默认，见 FE-20。此前本条“保护直接限制在相邻中点”的实现描述保留作历史，不再代表新 OCR 对齐任务。

- 第四轮：已采用整轨人声 MMS + VAD 参考，143/143 可定位，VAD 已验证首端 50、尾端 10、两端均验证 4。生产 DTW+保护对全部 MMS 参考首/尾截断 30/41、起止合并绝对误差中位/P95 160/6410 ms，回退 58/143；未达标。MMS 同源零残差不算独立准确率。保留现有默认和 1.5 秒拒绝门限；可选客户端方案见 FE-18。

- 第三轮修正参考脚本并跑全片原轨/人声对照：前缀起点一致 10/377→61/381，全片 55/1365→128/1260；生产 DTW 回退 183→174/216。可信参考句仍为 0/216，截断和误差验收未通过。没有新增客户端模型依赖或切换默认对齐器；界面继续标待校对，详见 [第三轮报告](ACCEPTANCE_ROUND3_20261018.md)。

- 状态：后端保护逻辑实现，真实音轨验收未通过。实测与限制见 [ACCEPTANCE_20261017.md](ACCEPTANCE_20261017.md)。
- 契约：`SubtitleOcrTaskInput.boundaryPadding?: {startMs:number,endMs:number}`，各为 0–500 的整数，默认 80/120 ms；设为 0 禁用保护。任务修改参数/重试允许此字段。前端可在声音校准设置中提供选项，本轮未修改前端。
- 声学时间离字幕任一端超过 1.5 秒或完全不相交时不采用，保留字幕时间并警告。自动边界始终待校对；已存在重叠时警告，不强行切掉词音。原始词级证据保持原值，句段播放范围可带保护余量。
- 真实样例诊断：224 个 OCR 草稿句段，全片 DTW 12.127 秒；边界回退 100→199，重叠句段 88→39。后两项不是准确率：未有 30 句独立人工 ≤50 ms 真值，首尾截断与误差分位尚未测定，不得显示“已校准准确”。

## FE-11 字幕语言分离、离线引擎与区域预设

- 状态：API 协议经 mock 验证；离线模型已测 14 帧，真实 API 质量等待用户主动运行验收脚本。详见本轮 ACCEPTANCE_20261017.md 的 B。
- preview/task 新增可选 `engine: 'api' | 'local_english' | 'local_bilingual'`，缺省 API；可修改任务参数重试。离线引擎需安装工具，英文用 EN PP-OCRv5，双语模式中文单独 CH PP-OCRv4。`chineseAsTranslation` 行为不变；英文模式没有中文输出时不能凭空生成中文。英文离线按 1280 宽度取帧，API/双语按 960。
- 视觉 provider 内部返回 `frames[].{index,englishLines,chineseLines,backgroundLines}` 三个必填字符串数组；后台只保留字幕两类，公开预览仍返回既有 `lines` 契约，前端无需解析 provider 原始格式。API 身份标为 v2，避免复用旧格式批次。
- 前端预设建议：本样例底部双语 top=0.86,bottom=1,left=0.04,right=0.96；英文单行 top=0.9375,bottom=1，左右相同。96% 下沿会裁掉本样例英文，应改为 100%，保留用户拖动。不是所有视频的通用保证；请显示真实截图，先试识别再整段。前端自行实现，本轮未改 apps/web 或 UI specs。
- 实测英文 9/11、WER 14.16%、空帧误报 0/3；双语 8/11、19.47%、误报 1/3。空格修复收紧为 >=10 字符且代价差 >=ln(8)，两种 14 帧结果均未退化。不可在 UI 表述“识别准确已解决”。
- 用户一键验收：`pnpm exec tsx scripts/audit-subtitle-ocr-api.ts --video VIDEO.mp4 --yes`；不带 --yes 只打印 14 图/14 请求，不读取密钥，--mock 结果明确不代表准确率。教程已补使用方法。

## FE-12 导出端到端验收与时长口径

- 状态：有限矩阵 28/28 通过，未宣称所有素材/真实翻译验收。3 级目录、8 单元、16 句，原音频 52 秒；229 个训练音轨实测与 plan 最大偏差 64 ms，阈值 100 ms。PDF 真实解析确认两列/交错译文位置与文末答案。完整报告见 ACCEPTANCE_20261017.md D。
- 没有新增接口字段。前端显示 `sourceDurationMs` 为分组依据、`audioDurationMs` 为变速/重复/停顿后的播放长度；maxMinutes 与 targetMinutes 均针对源句时长，不应将加工后音轨显示为严格不超过该值。超长单句不强行切词。
- 独立答案模式且 translation.include=answers 时，译文只在答案文件，讲义无译文是正确行为。现有手工/字幕译文被保留，mock 仅补缺失。
- 本轮仅增加真实工具验收脚本和报告，没有改 apps/web / UI specs，也未发现需要修复的产品导出错误。真实模型翻译质量仍未测定。

## FE-13 可选离线 CUDA 与性能/质量状态

- 状态：相同英文模型与生产链路的全片 CPU/CUDA 对照已测，不代表音轨和字幕准确率通过。
- 后端部署配置：`LISTENING_OCR_DEVICE=cpu|cuda`（默认 cpu，只有选择离线引擎才使用）；CUDA 使用独立 rapidocr-cuda Python 环境，可由 LISTENING_OCR_PYTHON 覆盖。默认 API 行为不变。公开预览 engine 名字带 CPU/CUDA，前端可沿用原字段显示，无新 UI 必需字段。
- 真实 590.557 秒 / 2363 帧 / 4 fps：取帧 55.410→55.250 秒，识别 522.906→203.060 秒，合并 0.510→0.429 秒，独立对齐 11.067→10.962 秒；前三阶段墙钟 580.213→260.043 秒。逐帧文字/时间戳差异 0/2363。
- 默认采样下 A 的补充诊断：216 句，重叠 73→4，回退 73→183；不是“精确音轨校准成功”。人工 30 句真值与首尾截断指标仍缺，不能用加速或模型输出一致性替代质量验收。
- 无前端文件变更。请继续区分“任务运行完成”“待人工校对”“质量已经验收”三种状态，真实 API 质量仍待用户按 FE-11 脚本明确调用。

## FE-14 字幕批次重试与逐行诊断（P1）

- 前端接入（2026-10-20，2da89df）：运行中卡片按 `checkpoints.ocrRetries` 条数显示“识别请求重试 N 次”，不标成失败；完成后 `warnings` 收在“处理提示（N 条）”。逐条重试原因与等待时间未单独展示。

- 第三轮补充：上游 5xx 的任务错误与重试 warning 明确为“服务端不可达（HTTP 522），可以稍后从断点继续”（按真实状态码显示）。跨 SQLite 关闭/重开的恢复测试已证明成功批次不重复发送；用户修改模型、区域或关键帧算法版本会改变缓存身份，此时不能声称旧批次仍可复用。真实健康探测与剩余验收见 [第三轮报告](ACCEPTANCE_ROUND3_20261018.md)。

- 后端已加入批次重试，2026-10-18 真实全片仍未通过：9 个请求全部 522，8 次重试等待事件、7 次实际重发后失败。首次请求外最多 4 次重试，2/4/8/16 秒指数退避加 ±20% 抖动；Retry-After 作为等待下限。结构/编号错误最多重试一次；401/403、配置错误立即失败；取消中断等待。耗尽批次预算后不再叠加通用整任务自动重试。
- 无新请求字段。运行中诊断保存在 TaskRecord.checkpoints.ocrRetries（offset/retry/kind/status/delayMs/at）及 ocrWarnings；成功后的 output.warnings 也包含这些记录。前端可将其展示为恢复中的 warning，不应把一次临时请求失败画成整个任务失败。
- 英文通道中含汉字的行移到中文通道，不含汉字的中文行丢弃并记录 warning；其余合法行继续处理。帧结构和编号仍严格验证。
- 调用账本中的 retries 记录每次重试原因与延时，每次实际发送仍独立计数。重试可能重复计费，任务创建仍须由用户明确触发。

## FE-15 字幕关键帧检测进度（P2）

- 第四轮用户验收决定：接受召回/减量取舍，P2 按两视频差异候选核对结果结项。63–67% 减量不再视为未达标项，本轮不再调整阈值；不扩大为任意字幕样式的零漏检保证。

- 第三轮已做两视频全片本地对照和全部 OCR 差异候选看图核对，确认换字幕漏检为 0（限此候选集合）。v2 补单字母、同宽字形、淡入及清晰度变化检测；主片 2363→780、留出 3687→1362，减少 66.99%/63.06%，尚未达 70% 目标，不能沿用 v1 的 78% 作为当前保证。全片远程耗时/稳定性仍待服务恢复。算法版本参与缓存身份；同参数同版本恢复复用成功批次，升级旧算法会重新识别。详见 [第三轮报告](ACCEPTANCE_ROUND3_20261018.md)。

- 后端已实现；2026-10-18 整片验收因连续 HTTP 522 失败，未通过远程质量/稳定性验收。API 引擎在本地对裁切画面做灰度/描边文字掩码变化检测，再发送变化帧；离线引擎仍按原采样处理。复用结果保留每一个原始采样时间点，包括字幕消失期间的空帧。
- 使用现有任务进度契约：先出现 `keyframes`（检测字幕变化，单位为采样帧），再出现 `frames`（识别字幕关键帧，单位为关键帧）。两阶段的 total 不同，前端须沿用各阶段自己的计数，不能把关键帧数当视频时长或漏处理数。
- `ocrKeyframePlan-*` 为内部检查点，固定帧映射以支持同参数恢复；`ocr-frames-*` 仍保存还原后的完整时间序列。输出契约新增可选 `SubtitleOcrTaskOutput.keyframes`（sampledFrames、selectedFrames、extractionMs、selectionMs、threshold），表示本地选择统计，不表示请求量或准确率。无需前端新增配置。内部 threshold=0.03，不能把此样本阈值说明为所有字幕样式的准确率保证。
- BV1ceYR65ERT 实际导入转码后：2,363→507 张候选图片（减少 78.54%）；对上一轮原始 632 帧前缀，81 次英文变化漏检 0、复用后文字差异 0 帧、采样时间误差 0 ms。该数字是本地帧选择回放，不是本轮 API 输出准确率。未再次转码的校准视频为 518 张，二者不能混用。
- 取帧 59.668 秒、变化检测/保存 19.571 秒。当前生产并发仍为 1；本轮审计显式用 2，须在完整运行成功后再决定默认值。仅后端变更。

## FE-16 字幕区域预设保留完整横向文字

- 前端接入（2026-10-20，8f047eb）：三个预设改为 left=0/right=1，底部两个预设 bottom=1；拖动与数值输入保留。

- 状态：已确认真实画面问题，前端待处理；无新增后端契约。
- 证据：BV1M5miBiEQd 的 10.25 秒，left=.04/right=.96 会截去英文行首尾，全宽画面包含完整文字。FE-11 的左右建议只适用于部分画面，不应作为通用安全边界。
- 建议起始 left=0/right=1、bottom=1，保留用户拖动和截图试识别；top 由实际字幕位置确定。不要声称选择区域内换字幕检测没有漏检就等于区域完整。
- 本轮未改 apps/web 或 tests/e2e。

## FE-17 本地字幕清洗证据（后端已实现，质量有界验证）

- 前端接入（2026-10-20，a615a78）：识别完成卡片的折叠区“清洗与合并说明”按原因列出 `ocrCleanup.removed`（含后端新增的短碎片/偏离中轴等原因）、`repairs` 与 `mergedVariants` 计数，每组最多 20 条带时间的原文，注明“文稿仍需校对确认”；暂不跳转到对应时间。

- `SubtitleOcrPreviewLine.bounds?` 返回裁切图片像素坐标 `{left,top,right,bottom}`；本地检测框可用于说明过滤依据，API 没有该字段也正常。`SubtitleOcrPreviewFrame.visualGroupStartMs?` 为绝对毫秒，只用于本地帧共识，不是语音时间或人工确认。
- 现有任务查询返回 `TaskRecord.checkpoints.ocrCleanup`：`version='local-cleanup-v1'`、`dominantHeight`、`removed[{atMs,text,reason}]`（`small_background_text` / `url_overlay`）、`repairs[{atMs,original,replacement,reason}]`、`mergedVariants`；原始帧检查点、rawText 保留，清洗不覆写用户既有修订。
- 前端如展示清洗结果，可在现有任务/文稿校对中展示过滤条数及原文证据，定位到 `atMs`；不要改成自动确认文稿或自动解锁挖空。当前无新增必填请求字段，不要求改布局。
- 英文/双语本地引擎启用，API 不走本地清洗。缺框时不做字高过滤；视觉组和词汇变化联合判断，保护否定词、I/a 与型号数字变更。真实主片 299 行过滤、44 处短时修复、63 处变体合并，仍有背景残留。
- 验证：真实两个视频全片保存帧经过同一生产清洗函数、固定 14 帧评分；worker 原始证据保留、runtime 行顺序及 materials 词汇变化回归通过。整体准确率状态依 FE-07，不以该实现状态替代质量验收。

## FE-18 对齐客户端选项与验收展示（方案数据已提供，新增引擎待决定）

- 生产默认仍为现有 CPU Echogarden DTW、80/120 ms 保护和待校对回退，590.557 秒音轨实测 5.282 秒；1.5 秒门限未放宽。当前产品没有 MMS/Demucs/ONNX-VAD 可选对齐 API，前端不要先做假入口。
- 实测备选：Demucs+整轨 MMS 在 EPYC 7663、4 CPU 线程上为 401.093 秒，权重约 1.35 GB（含参考 VAD、不含框架）；4090 的 MMS 原轨/人声为 8.826/8.210 秒，分离历史实测 14.303 秒。不是笔记本性能承诺。
- 轻量备选：官方 Silero ONNX 2.33 MB，1 CPU 线程整轨 3.130 秒，无 Python；±1 秒唯一停顿修正、接管 DTW 回退已有真实实验入口。组合仍截断首 30/尾 41、回退 43/143，尚不够替换默认。仅在边界窗口分离的方案未实测。
- 由用户决定是否将这些备选产品化；本轮没有增加默认下载、后台付费调用或客户端模型安装。已验证端点与全部 MMS 可定位句必须区分，MMS 对自身的零残差不能显示成“音轨精准”。各方案完整误差/覆盖/体积见 [第四轮报告](ACCEPTANCE_ROUND4_20261018.md)。

## FE-19 句子编辑边界与播放范围分离（第五轮，后端已实现）

- 前端接入（2026-10-20，d0d5673）：听写逐句/单元连续播放、单元复盘、卡片复习、错词证据和校对器“试听当前句”优先使用 playback 范围，缺失时回退编辑范围。保存文稿时，编辑边界未变的句子带回原 playback 两字段，改过边界的句子不带；发送前按服务端规则剔除不含编辑范围、越过媒体末端或与相邻句重叠超过 250 ms 的范围。此前前端每次保存都会丢掉全部 playback 范围和 `alignmentReview`，已修复并有 e2e。导出与长句子句仍按编辑范围（B-08 待用户决定）。

- `Segment`、`NewSegmentInput`、`PracticeSegment`、`ErrorContext`、`ReviewCue` 新增可选成对字段 `playbackStartMs/playbackEndMs`，单位均为原媒体绝对毫秒。材料详情、练习会话和整句复习 cue 返回实际持久化字段；旧材料缺字段时使用 `timeStartMs/timeEndMs`。
- 前端时间轴布局、编辑手柄、保存/校对/非重叠检查继续使用 `timeStartMs/timeEndMs`；逐句试听和听写播放优先使用 playback 两字段。播放范围不是新的句子划分，不应用它解锁文稿确认或触发重叠校对错误。前端尚未消费字段时，浏览器仍按原编辑边界播放，后端不能替代这个接入步骤。
- 字幕识别后的声学对齐现在分别保存编辑边界与播放范围：正常播放按首词前 80 ms、尾词后 120 ms 扩展，只在媒体边缘、相邻共享最多 250 ms 时限制扩展，不再被编辑中点截断。相接句子可共享 200 ms。原始声学词时间保留在 alignment 记录中。
- 已经交叠超过 250 ms 或次序异常的声学核心不能同时满足“不截词”和重叠上限：不生成该对句子的扩展播放字段、保持待校对并明确 warning；编辑显示范围仍分开。这类情况不能标为准确对齐。
- 创建/更新修订接口接受上述字段；必须成对、整数、覆盖编辑范围且不越过媒体末端，相邻播放最多共享 250 ms。人工调整时间或清除时间时应同时清除这两个字段，避免保留旧自动范围；重新生成新范围前播放回退到人工编辑时间。旧前端不传字段不会保留陈旧播放范围。
- 整句复习 cue 返回句子 playback 字段；长句拆出的子句当前仍沿用其既有词级时间，未增加独立子句扩展字段。导出分组时长仍按编辑范围统计，本轮未改导出切片规则。
- 验证：接触边界/250 ms 上限/异常声学范围回退、领域持久化与非法参数、worker 对齐结果实际保存、整句复习 cue 透传均有后端测试；未修改 apps/web 或 tests/e2e。

## FE-20 轻量英文 CTC 准入结果（第五轮，未通过，不提供假入口）

- 第六轮继续测试了 wildcard、整词 skip、低内存分块及逐句置信度；仍未准入，最新数据见 FE-21 与[第六轮报告](ACCEPTANCE_ROUND6_20261019.md)。下列第五轮数值保留作冻结基线。

- 已实测官方 WAV2VEC2_ASR_BASE_960H 导出 ONNX、动态 int8（AVX2 reduce-range）版本：fp32 377.818 MB、int8 122.386 MB；原轨整轨四线程 38.844 秒、单线程 103.033 秒；峰值约 1688/1691 MiB。无 Torch/Torchaudio 的独立环境复跑四线程 39.004 秒，143 句时间与主测一致。
- 固定第四轮 143 句及 VAD 验证端点，放开最多 250 ms 共享后：整轨 BASE 首词截断 5/50、尾词 0/10，起/终点 P95 1584/1596 ms；原轨 DTW 为 7/50、3/10。BASE 有改善，但不满足零截断/P95 ≤300 ms，不接入默认。
- ±1.5 秒边界窗口也实测了字幕/DTW 锚点、单线程/四线程；四线程 45.854/38.772 秒、约 382/384 MiB，校验后两者都回退 50/143。密集边界重复推理约 855 秒音频，不应在前端宣传“窗口精修一定更快”。
- 默认仍为现有 DTW，只实现 FE-19 的独立播放范围。当前没有轻量 CTC 的生产下载接口、下载进度、模型切换或失败回退分支；只有通过全部准入门槛后才实现这些，不提前提供可点击的前端入口。
- LARGE 模型的理想 int8 参数体积下限 315.467 MB 已超过 150 MB，未下载/推理。MMS 放开共享后 VAD 验证端点 0/0，但 1.262 GB 权重和既有 CPU 耗时不满足客户端门槛。
- 全部旧方案重评分、MMS 辅助指标、内存/体积、原词/窗口映射测试及复现命令见 [第五轮报告](ACCEPTANCE_ROUND5_20261019.md)。本轮 API 0 请求/0 图片，未改配置或前端。

## FE-21 对齐置信度实验与默认准入决定（第六轮，未准入）

- 本轮没有新增生产端点、契约字段或模型下载功能。BASE int8 的 wildcard/整词 skip 实验未达准入，前端不应添加该引擎入口，也不能显示“自动对齐已验收”。FE-19 的 `playbackStartMs/playbackEndMs` 接入要求继续有效。
- 实验 JSON 逐句输出 `confidence`、`boundaryPosterior`、`starFraction`、`dtwDisagreementMs`、`skippedWordIndexes`、`needsListeningReview` 和播放范围。跳词原索引保留；不删除原文、不把跳过的首尾词视为定位成功。若今后通过准入再请求生产契约，由后端持久化和返回，前端不可先计算并伪造保存。
- 主片冻结 143 句、已验证首/尾 50/10：首/尾截断 5/0→3/2，合并中位/P95 76/1584→76/2052 ms，回退 0→37/143；调参片 256 句、首/尾 51/7：6/0→5/0，68/1100→64/568 ms，回退 0→48/256。两视频差异说明不能把调参集改善宣传为普遍改善。
- 试听标记阈值只在调参片确定并冻结。主片错误端点召回 3/4=75%、误标已验证句 9、未验证标记句 38；调参片 3/3=100%、误标 0、未验证 55。分数不是准确率，未验证句不能计为“误报”；连续分数高也可能定位到重复短语的错误出现。
- 低内存 CTC 推理主片约 500 MiB，但含 DTW 诊断完整冷启动 62.761 s、进程树峰值 1061 MiB；未达 60 s/600 MiB。int8 模型 122.386 MB 达标，不能代替其他准入条件。
- 无需本轮前端布局变更。完整逐句数据、原因分类、固定参数消融、资源账本、复现入口和测试范围见 [第六轮报告](ACCEPTANCE_ROUND6_20261019.md)。本轮 0 API 请求/0 图片，未改用户配置、前端或 UI 测试。

## FE-22 英文 CTC 默认引擎、首次准备与重点试听（第七轮，后端已实现）

- 前端接入（2026-10-20，d0d5673、2da89df、184f914）：文稿和时间均未改动的句子保存时保留 `alignmentReview`；校对面板显示“重点试听”标记与可读原因，提供“只看重点试听”筛选，确认后跳到下一句重点试听；句子列表标注尚未确认的重点试听句。字幕识别完成卡片显示待试听数、重点试听数和实际引擎（CTC / DTW 回退），并修复任务以 `needs_review` 结束时误显示“识别未完成”。服务端校验不再丢弃 `alignmentReview.modelSha256`。

本条保留第七轮历史实现。首次准备与默认试听诊断已由 FE-24/FE-25 更新，以后两项为准。

- 按本轮“严格优于原默认即可接入”的规则，`defaultAdapters().acousticAligner` 已改为标准英文 BASE ONNX int8；无 star/skip。先验证运行环境、校验/准备模型，再对齐，最后以 DTW 交叉检查。依赖、下载、校验、运行失败会明确回退 DTW；用户取消不会触发回退。已有 DTW 检查点不冒充新 CTC 结果，CTC 失败后的回退结果不写成可复用的 CTC 成功缓存。
- `Segment` / `NewSegmentInput` 新增可选 `alignmentReview: {engine, confidence, needsListeningReview, reasons}`，已通过修订创建持久化；字幕任务及普通音文加工均写入。它是重点试听建议，不是已确认状态或正确率。即使建议为 false，文稿仍必须明确确认，不能因此解锁挖空。旧修订没有该字段时不伪造值。
- `SubtitleOcrTaskOutput` 新增可选 `alignmentEngine`、`listeningReviewCount`；原 `timingReviewCount` 继续表示一般待校对数量。引擎来源为 `wav2vec2-base-960h-onnx-int8-v1` 或实际回退 provider。可用新计数区分“重点试听”和“所有自动定位需确认”，不要把它们相互替代。
- 低于 0.01 的边界后验或与 DTW 分歧超过 500 ms 会标重点试听，交叉检查失败也会标记。`reasons` 保留 `listening_review_recommended`、`dtw_disagreement_ms:数值` 等证据；展示为用户可读原因，不把后验显示成识别准确率。人工更改原文/时间后不要无条件继承旧版本建议，历史修订的证据保留。
- 下载和推理复用任务进度，增加可测量的 completed/total 回调；下载按字节，推理按音频秒数，细节含当前阶段。前端不累加不同阶段/单位的计数，不把导出/CTC 回溯耗时编造成百分比。无需新任务类型或新设置字段。
- 安装和缓存使用说明见 [本地英文对齐指南](ENGLISH_CTC_SETUP.md)。本轮真实官方下载/导出约 72.4 秒，成品 122.386 MB；标准缓存已部署，运行环境无 PyTorch。首次导出构建环境与日常推理环境分开，首次准备成本不能当作日常推理指标。
- 字幕完整范围也先准备为 16 kHz 单声道 WAV，避免 M4A/视频源直接导致 CTC 失败；局部选区保留上下文与绝对时间偏移。新 CTC 不再受旧字幕 ±1.5 秒拒绝门限影响；DTW 回退维持旧检查。FE-19 的编辑/播放分离及最多 250 ms 共享规则保持不变。
- 前端文件未修改。真实两视频、参考集合差异、剩余截断、标记召回和内存限制见 [第七轮报告](ACCEPTANCE_ROUND7_20261019.md)，不是零错误承诺。

## FE-23 两种 OCR 共用字幕去重及证据（第七轮，后端已实现）

- 前端接入（2026-10-20，a615a78）：同一折叠区按 `reason` 分组列出 `subtitleDeduplication.changes` 的时间范围与合并前后文字。

- 本地 OCR 与视觉 API 的字幕条都经过 `deduplicateSubtitleCues`，然后再切句、拼写检查和声学对齐。处理短间隔相同文本、相似识别变体、包含关系及滚动字幕的前后缀重叠，时间取并集。保留中间有其他字幕、较长间隔的重复，以及持续的真实词汇变化；单条字幕内部的重复话语不凭文字自行删除。
- 相邻候选改变代表文本后会回看新暴露的邻居，直到字幕条数不再减少；保留原始代表的稳定程度，避免把一串错误识别累计成“高支持度”。阈值为 750 ms 间隔、0.8 相似度、至少 4 个重叠词，短时首尾残片另受 500 ms 限制；阈值在 BV1M5miBiEQd 上选择，主片用于结构遗漏诊断，不声称它是从未接触的设计留出集。
- `TaskRecord.checkpoints.subtitleDeduplication` 保存 `{version:'temporal-v1', changes:[{reason,startMs,endMs,before,after}]}`。reason 为 `same_text`、`near_text`、`contained_text`、`rolling_overlap`。当前任务的原始帧和 rawText 保留，去重不覆盖用户已校对的旧修订。
- 前端如展示清洗说明，可按原因列出合并数，点击定位到对应时间；不要把“合并完成”显示成“原文已确认”。本轮没有增加新按钮或布局。
- 主片候选 23 处、调参片 19 处已逐组看图核对；完整数字及复扫结果见第七轮报告。两个引擎路径的任务保存回归通过；视觉 API 仅用 mock 验证调用路径，本轮没有调用用户的任何真实 API。

## FE-24 客户端预构建模型与共享运行环境（第八轮历史，默认准备已由FE-30取代）

- FE-22 的“首次下载 `.pth` 后自动导出”已移除。任务只下载预构建 ONNX 并校验 SHA256，下载中断/取消删除临时文件，失败明确回退 DTW；不会自动安装 PyTorch。支持 `LISTENING_CTC_MODEL_URL` + `LISTENING_CTC_MODEL_SHA256`；HF URL 可用 `HF_ENDPOINT` 切镜像，仍验证同一 SHA。
- 已评测的公开 Xenova 固定版本不满足准确率/内存容差，未设成默认来源，也没有代用户发布模型。新客户端尚未配置成品时会明确提示缺少预构建模型并回退；**不能显示“BASE 已安装”或“首次下载即用”**。已验证的既有缓存继续可用。部署者决定成品托管后提供 URL + SHA，无需改变前端契约。
- CPU OCR 与 CTC 共用 `bash scripts/setup-local-inference.sh` 安装的无 PyTorch 环境；原两个 setup 入口也转到它。缺 Python/模块的任务 warning 给出 `bash scripts/setup-english-ctc.sh`。界面应保留错误原因与可复制命令，不能只显示“处理中”。CUDA OCR 仍独立安装。
- 下载阶段按字节、推理按音频秒数；不再显示自动导出阶段。后端未新增 API 设置页面或 HTTP 配置端点，环境变量由启动者设置，前端不要伪造其持久化。
- 真实隔离安装、公开导出对比、下载取消/中断/校验/缺依赖测试见 [第八轮报告](ACCEPTANCE_ROUND8_20261019.md)。本轮没有读取用户 API 配置或调用真实推理 API。

## FE-25 重点试听标记及去重证据更新（第八轮，后端实现）

- 前端接入：见 FE-22 同日条目。未标重点试听的句子仍显示“时间范围待试听确认”，界面不把它说成已正确对齐。

- 默认 CTC 成功后不再运行全轨 DTW 诊断，DTW 只用于失败回退。重点试听阈值从边界后验 `<0.01` 改为 `<0.00032`，仍写入 `alignmentReview.needsListeningReview` 与 `listening_review_recommended`。显式开发者诊断 `crossCheck:true` 才附加 DTW 分歧证据；没有分歧字段不是失败，也不应在 UI 中自动标红。
- 引擎标识更新为 `wav2vec2-base-960h-onnx-int8-v2-<模型SHA前12位>`，使旧对齐检查点不复用旧标记；前端展示实际 provider，不硬编码等于 v1。任务计数和文稿确认门禁的含义不变。
- 第九轮用户已接受约17%的标记比例，不再追15%目标；阈值取舍见报告。不要把无重点标记展示为“已正确对齐”。
- `subtitleDeduplication` 检查点版本为 `temporal-v2`；合并证据增加 `translationsBefore`、`translationAfter`、`inputs`（各原始字幕条的文本、译文、时间和置信度）。相同/相似/包含类型选择代表译文，只有滚动字幕做去重叠拼接。若展示清洗详情，可同时展示译文前后对照。
- 1–2 词重复短句只在时间连续/重叠时合并；本地空白帧修复也保留短句之间的空白。没有改前端布局或 UI 测试。

## FE-26 无 PyTorch 本地量化准备（第九轮历史，第十轮已按FE-30准入默认）

- `ensureEnglishCtcModel` 支持显式 `prepareFromPublicFp32:true`：下载固定 Xenova revision 的 fp32 ONNX → 校验源 SHA256 → ONNX Runtime reduced-range 动态量化 → 校验成品 SHA256 → 删除 fp32 → 原子发布 int8。仅缓存成品；保留进度、HF_ENDPOINT 镜像、任务取消和失败回退。没有启用默认，也没有新增客户端请求字段或设置持久化接口。
- 原因：最接近的“不归一化 + 本地量化”在主片的合并中位绝对误差为72ms，自建基线64ms，差8ms超过本轮5ms容差。默认仍优先已有/配置的自建预构建模型，否则明确回退DTW。不能把实验路径展示成已上线的自动首次准备。
- `LISTENING_CTC_MODEL_URL` + SHA256 的覆盖行为不变。实验安装入口 `bash scripts/setup-english-ctc-quantize.sh` 不含 PyTorch；`audit-ctc-preparation.ts CACHE PYTHON` 可在隔离缓存验证流程。源与成品固定SHA、两次确定性验证及两视频数字见第九轮报告。
- 一次性量化约8.6秒、量化进程约1199MiB；这不是后续推理的内存。下载/源校验/量化/成品校验失败明确回退。量化子进程中止但任务仍活动时回退；用户取消整个任务时停止并清理，不启动新的DTW工作。

- 实验/显式模型覆盖返回的引擎标签已修正为实际成品SHA前12位；默认模型标签不变。前端继续显示实际provider，不把所有CTC都标为自建9227模型。

## FE-27 瞬时字幕残片去重（第九轮，后端已实现）

- 前端接入（2026-10-20，a615a78）：`transient_fragment` 显示为“短暂识别残片”。

- 共用去重器新增 `transient_fragment` 原因，合并与稳定字幕共享足够长后缀的短暂损坏前缀；原始数值不同的字幕保持独立。同一数值的粘连形式不再误判成数值变化。
- `subtitleDeduplication` 检查点升级 `temporal-v3`，证据仍保留合并前后文本、译文、时间和原始输入。若前端显示原因，新增“短暂识别残片”；没有改变文稿确认门禁。
- 主片51–55秒的三份重复OCR变体已合并，后续内存描述不再被推到65秒。另一视频发现同类网页背景前缀，已核图。分句数量会随清洗改变（126→125、241→239），展示新修订的句ID/时间，不能沿用旧数组下标定位。

## FE-28 中文背景行与混合行证据（第九轮，后端已实现，前端已展示）

- 前端接入（2026-10-20，8f047eb）：试识别结果中带 `translationEvidence` 的行显示“不作译文”“译文待检查”及原因；无该字段的行不显示，不用 `kept` 推断。

- `SubtitleOcrPreviewLine` 新增可选 `translationEvidence: {useAsTranslation, needsReview, reasons}`，仅本地OCR启用几何审查；没有框坐标的视觉API路径不会套用该规则。
- reasons包括 `small_unpaired_background`（相对双语字幕对明显偏小且未配对的背景框）、`mixed_script_prefix`（同框混入较长英文前缀）、`low_confidence_caption_row`（低置信度字幕碎片及同一行的其他碎片）。后两类保留译文并建议检查，不自动截掉字符。
- `useAsTranslation:false` 的行不会进入本地或共用字幕合并器的译文，但原行、框、置信度和裁切画面保留。**不能用 `kept:false` 推断“译文已排除”**：英语过滤模式下，正常中文行的 kept 本来也是false；译文排除以新字段为准。
- 65张补测画面的73条中文识别行：8条纯背景被排除，0条真实译文被误删；8条混合行+2条遮挡碎片保留并标记待检查。前端可在原始帧证据中显示原因和高亮框；旧帧没有该字段时不伪造审查结果。

## FE-29 两项“后端未实现”UI规格已过时（第九轮，已修正）

- 已修正（2026-10-20，0c2c3b3）：两个降级用例显式把对应接口 mock 为 501，正常流程用例不变；完整 Playwright 90 项通过。

本轮完整运行现有Playwright：88项，86通过、2失败；没有改前端或UI e2e。

1. `tests/e2e/segment-translations.spec.ts:145`：`sentence translations explain when the backend has not shipped FE-03 yet`。第152行等待“后端尚未提供句子翻译（FE-03）”超时5秒。trace显示 `GET /api/v1/revisions/:id/translations` 实际200；页面正常显示“中文翻译 0 / 2 句”和编辑控件。该用例没有模拟接口缺失，不能再依赖后端未实现。
2. `tests/e2e/shelf-export.spec.ts:203`：`export dialog explains when the backend has not shipped the export API yet`。第210行等待“后端尚未提供导出（FE-02）”超时5秒。`mockShelf`仅mock书架详情；实际 `GET /bookshelves/shelf_export_mock/exports` 与 `POST .../exports/plan` 都返回记录缺失404，页面显示 `shelf was not found`。这是虚构书架ID，不是接口未实现。

建议：保留降级分支测试时显式mock对应接口501；正常流程使用真正创建的书架或完整mock导出接口。不要把正确的记录404改成“尚未实现”，也不要撤掉已经实现的后端接口。失败截图、trace、HTTP状态和复现命令记录在第九轮验收报告中。

## FE-30 默认首次本地量化与实际模型来源（第十轮，后端已实现）

- 前端接入（2026-10-20，a615a78）：完成卡片引擎后显示“模型 c9567efbe9c1”（前 12 位），完整 SHA 在悬停提示。

- 按本轮准入决定，取代FE-24/26“需要部署者提供成品”的默认方式：无已有缓存时固定公开fp32下载 → 本地量化 → 源/成品SHA校验 → 原子发布 → 删除临时fp32。客户端只用共享ONNX环境，不安装Torch；旧9227成品校验通过则直接复用，不再下载。自定义URL+SHA仍优先。
- `AlignmentReview.modelSha256?: string`及`SubtitleOcrTaskOutput.alignmentModelSha256?: string`新增完整成品SHA；旧记录可缺省。默认成品为c9567efbe9c1…dee9a4a，旧自建为9227cd180d8b…b6d7bb00。引擎名和实际SHA都从所选缓存得到，不应硬编码所有CTC都是同一模型。
- 已有任务progress详情会显示下载字节、校验、本地量化、CTC推理。量化前后不使用虚假百分比；下载前与量化前可用内存不足1000MiB（第十四轮由1400下调）时明确warning并回退DTW。缺依赖仍提供可执行安装命令。OCR进程在合并前关闭，避免与模型准备叠加常驻内存。
- c956成品使用raw输入，后验重点试听阈值0.0005；旧自建继续0.00032。冻结调参集选点后，主片19/126标记、2/2召回；调参43/241、3/3召回。字段不替代用户确认。
- 当前安装说明见[CTC安装教程](ENGLISH_CTC_SETUP.md)。全新隔离worker及峰值数据汇总到[第十轮报告](ACCEPTANCE_ROUND10_20261019.md)；不修改前端布局。

- FE-30冷启动真实验收补充：实际新环境完整任务125句，c956成品、无Torch、无DTW引擎回退。完整任务发现保存逻辑仅识别旧v1，导致15句误受1.5秒字幕漂移阈值限制；已修复为识别整个CTC引擎族，失败测试转绿，使用完整真实OCR检查点重放后125句原始及播放边界均与CTC适配器一致。无需前端改字段；已生成的旧修订不静默改写，需要重新执行对齐生成待校对修订。

## FE-31 同字幕跨帧词级投票证据（第十轮，后端已实现）

- 前端接入（2026-10-20，a615a78）：同一折叠区列出 `subtitleWordVotes.changes` 的前后文字与时间。

- 共用字幕去重之后、分句之前增加词对齐投票；只使用该字幕时间范围内经清洗的英文行，按支持帧数、置信度选择词槽。保留数字、否定词和真实内容词；不会以背景前缀、滚动残留或多数空槽删掉原词。两词都可成立的语义替换留给人工。
- `TaskRecord.checkpoints.subtitleWordVotes` 保存 `{version:'word-v1',changes:[{startMs,endMs,before,after,changedWords,observations,evidence:[{atMs,text,confidence}]}]}`。原始帧不改写，仍创建待校对新修订，不自动确认。
- 本轮保存帧复核：主片405秒一处损坏词 `itbut'some` → `some`，看图确认正确；调参片0处修改。规格描述前的`a`没有可靠多帧识别支持，仍未恢复，不能将“投票完成”提示成逐字正确。若展示证据，可显示前后文字并跳到对应帧；无需新增前端自动纠错行为。
- 配对冻结参考：主片124个未变句、调参片239句，VAD与MMS指标均未因投票退化；修改句单列，不混入配对评分。详见第十轮报告。

## FE-32 本地英文 OCR 关键帧计数与观察来源（第十一轮，后端已实现）

- 无布局改动要求。英文 local OCR 的 `SubtitleOcrTaskOutput.keyframes` 继续使用既有契约：`sampledFrames` 是4fps时间点数，`selectedFrames` 是送入识别阶段的关键帧数（字节完全相同仍可能命中精确缓存）。任务步骤区分“选取字幕关键帧”和“识别字幕关键帧”，进度分母不要当成最终字幕条数。
- `SubtitleOcrPreviewFrame.recognitionAtMs?: number` 是该帧沿用的独立取样观察时间；`atMs` 仍为音视频时间。复用帧不能算成新投票。旧检查点没有该字段时按原 `atMs` 处理。
- 阈值0.03、最长复用750ms；两个公开视频的114个差异候选区间逐图核验，确认漏掉字幕切换0，限制和文本退化详见第十一轮验收。双语本地路径保持全帧，不能把英文区域的数字推广到双语。
- B-04六个冻结首端截断中有3个未被“重点试听”标记；普通自动对齐仍需确认，前端不要将“未重点标记”展示为已人工确认。未增加强行前移端点的规则。
- 更窄的上80%裁剪只保留在离线实验入口，整片有背景字/否定词退化，不作为推荐默认预设。前端无需新增此裁剪开关。
- 验证：关键帧逐时间戳展开、750ms独立刷新、完整缓存重放；词投票与共识不重复计票；全仓Vitest和真实测量见 `ACCEPTANCE_ROUND11_20261019.md`。

## FE-33 独立字幕观察与补采样证据（第十二轮，后端已实现）

- 本条替代FE-32的“每750ms刷新”默认描述。英文local引擎现在使用视觉组首尾种子、按字幕补拍，弱置信度组恢复原网格逐帧识别；API及本地双语路径不套用此策略。无需调整布局。
- `SubtitleOcrPreviewFrame.observationOnly?: boolean` 表示额外真实观察，只参与共识/投票，不能当作新的时间网格或字幕条。`recognitionAtMs` 仍标识独立观察来源，复用副本不增加票数。
- 任务新增普通进度步骤 `observations`（补充独立字幕观察）。`SubtitleOcrTaskOutput.keyframes.selectedFrames` 包含种子与实际补充帧；它不是最终字幕条数，也不保证每帧都识别成功。精确相同图片可能命中既有缓存。
- 诊断检查点 `ocrObservations` 保存 `additional`、逐字幕可靠观察 `counts`、不足3次可靠观察的 `insufficient`；`ocrNormalization`保存字典/视觉多数修复的原文、结果、时间和支持数。它们是服务端诊断，不要求前端直接依赖内部检查点结构。已有任务warnings会明确提示不足支持及保留校对要求。
- 取样满3张不代表英文已正确，也不会解除第一阶段人工确认。新任务复用旧计划、可选裁片被清理、独立来源计数和真实I/a/重复保护已有后端回归及实际任务恢复验证。数字和保留问题见[第十二轮报告](ACCEPTANCE_ROUND12_20261019.md)。
- 80%裁剪补充词框只保留为离线实验入口，0个合法插入，未默认启用，不需要新增裁剪开关。

## FE-34 原轨VAD起音提示（第十二轮，后端已实现；前端已接入）

- 前端接入（2026-10-20，d0d5673）：`speech_onset_precedes_ctc` 显示为“语音起音可能早于句首”，作为重点试听原因之一，并提示“请试听后确认”，不表示已纠正。

- 现有句子 `alignmentReview.needsListeningReview` 会包含新增起音提示；`alignmentReview.evidence`新增 `speech_onset_precedes_ctc`，并保留 `listening_review_recommended`。建议文案“语音起音可能早于句首，请试听确认”，不是自动纠正完成。
- 条件为原轨VAD起点比CTC早>100且≤200ms、语音延续足够长。后端不因此移动原始/播放时间范围，也不取消人工文稿确认。两片实际最终标记比例16.26%/17.23%，此前漏标的3处均已标记；实际6处首截断尚在。
- 首次使用下载固定SHA256的Silero VAD ONNX（2327524字节，MIT；共享现有ORT环境，无Torch），复用任务下载进度与取消。后续核验步骤名为“核验语音起音与句首”。
- 可选VAD下载/运行失败返回 `speech_onset_review_unavailable` warning，保留CTC结果和原试听标记；不会仅因这个可选检查失败而改用DTW。可正常继续人工校对，界面不要把warning展示成整项CTC失败。
- 后端验证覆盖SHA失败、下载取消、运行不可用保留CTC、原音频偏移映射及标记写入；没有前端或UI e2e修改。

## FE-35 字幕区域边缘检查与补词证据（第十三轮，后端已实现补词；前端提示已接入）

- 前端接入（2026-10-20，8f047eb）：试识别后若有英文行距选区左右边缘不到半个行高，提示首尾字母可能被裁，并提供“放宽到整行宽度”；不自动重新识别（API 引擎可能计费），也不断言一定漏字。

- 真实主片267.750秒：4%–96%选区把`We`的W裁掉，OCR输入已经不完整；同一帧全宽区域直接识别为`We managed...`。建议在现有字幕试识别预览中提醒用户查看贴近选区左右边缘的首尾字，提供重新调整区域、重新试识别的操作。使用既有`SubtitleOcrPreview.frames[].lines[].bounds`和选区预览，无需新接口；不要将贴边等同于确定漏字。后端尊重用户选区，未自动扩大区域或猜测`We`。
- 后端英文离线制作已加入定向同文本行补充词框：正常行左侧邻接较小背景框时，最多四个实际帧；垂直交集/较小高度≥70%、水平间隙≤1.5行高、词高/行高0.6–1.4，至少两帧独立支持，保留所有正常词/否定词。主片恢复`a decent...`，调参片未插入。生产任务`warnings`说明实际补词数，仍要求文稿校对确认。
- 诊断证据保存在任务检查点`subtitleCropWords`（version=`same-line-v2`，observations/changes/rejected）、`ocrCleanup`（新增reason=`unsupported_short_fragment`）、`ocrPerformance`（images/totalSeconds/detectionSeconds/classificationSeconds/recognitionSeconds）。这些是后台检查点；用户界面继续使用既有任务warning，不需要新增持久化类型。
- 验证：独立观察/几何约束/否定词保护测试，worker保存补词并从检查点恢复不重识别的测试；真实完整冷任务121句，落库时间与CTC派生结果484字段差异0。详见[第十三轮报告](ACCEPTANCE_ROUND13_20261019.md)。完整冷启动峰值1503.4MiB包含首次量化，不能显示为“全部≤800MiB”。

## FE-36 长操作取消、视频画面任务与备份任务（第十八轮，已实现）

- 本轮由用户授权 Codex 同时修改前后端。`POST /materials/:id/subtitle-ocr/preview` 保持 `SubtitleOcrPreview` 返回格式，交互预览只尝试一次，视觉 API 单次上限45秒，整个请求（含抽帧）上限55秒。关闭对话框、取消、切换区域/时间点/语言和卸载均 abort；后端监听未正常结束的响应 `close` 并向取帧/模型传递 signal。结果仍在原对话框显示。
- 上游超时返回504，连接/服务故障、坏响应和不支持能力返回502，配置缺失返回422，统一中文可操作提示，不透传上游正文。请求总超时返回 `operation_timeout`。HTTP400仍用于用户输入校验。
- 视频 URL 导入未取得字幕轨且没有配套原文时，在创建材料的同一事务内自动入队 `video_fetch`，不自动调用任何模型。原 `GET /materials/:id/video-source` 的 `fetchJobId` 和 `GET /jobs/:id`、`TaskRecord.progress` 用于恢复展示、任务链接和取消；不改共享响应类型。
- `POST /backups` 接回已有 `backup` worker任务，返回202和 `{jobId}`；设置页恢复进行中的备份任务，展示进度、任务链接和取消，成功后刷新下载列表。原同步返回 `backupId` 的行为已移除，前端原有 `JobCreated` 契约得到实际执行。
- 视频上传、链接预览、字幕轨探测、服务测试、恢复校验接入取消与严格请求上限；波形和单帧计算共享工作的多个消费者分别取消，只有全部取消才终止子进程。恢复校验维持原结果类型。材料上传/补字幕提交前检查取消，不将已取消工作写成成功。
- 验证及当前真实API阻塞见 [第十八轮验收](ACCEPTANCE_ROUND18_20261021.md)。真实API返回522时不能宣称完整字幕制作已通过；前端最终视觉验收仍由用户完成。

第十九轮补充：讲义 `library_export` 同样按顺序阶段结束前一步，避免整体成功但音频/文档仍显示进行中。沿用 `TaskRecord.progress`，不改接口；修复12bb357，真实新导出三阶段均completed，原错误任务保留。

## FE-37 本地字幕识别引擎入口（第十九轮，已实现）

- 本轮用户明确授权 Codex 整合必要 Web 修改。后端既有 `SubtitleOcrEngineKind`（`api` / `local_english` / `local_bilingual`）及预览、整段识别输入的可选 `engine` 无需改接口；前端 `api/proposed.ts` 补齐镜像字段，识别对话框显式选择并向 `POST /materials/:id/subtitle-ocr/preview` 和 `POST /materials/:id/subtitle-ocr` 发送同一个引擎。
- 引擎切换取消未结束的预览、清空旧结果；本地引擎不回退付费 API。运行环境缺本地 OCR 时，在预览或失败任务旁显示服务端电脑上可运行的安装命令及复制按钮，提示不会误导浏览器电脑执行安装。
- API 故障时仍可通过本地双语引擎走完整任务、保留中文译文。真实项目的六帧和全片运行、质量限制见第十九轮验收；不能把离线识别完成等同于逐字正确或已人工校对。
- 验证：Playwright 用 `page.route` 模拟引擎预览、任务参数与未安装错误，不调用真实模型；真实隔离项目在1440/390宽实测入口、六帧、全片任务恢复。

## FE-38 双语字幕几何清洗诊断（第十九轮，已实现）

- 共用本地字幕清洗新增内部检查点原因 `outside_bilingual_caption_band`，原始帧保持不变；前端证据区显示“字幕双语区域之外的背景文字”，不把过滤数量提示成准确率或人工校对完成。已有 `TaskRecord.checkpoints.ocrCleanup` 承载证据，无新增公共接口。
- 几何规则和实际旧/新修订对照见第十九轮验收；失败现场保留，不覆盖已有用户修订。验收重放只复用原始识别帧，清洗/合并及后续制作使用当前生产逻辑重新执行。

## FE-39 校对阶段逐句译文入口（第十九轮，已实现）

- 实测发现原 `SegmentTranslations` 只挂在总览页，而未完成文稿/挖空的材料会被重定向回编辑器，无法在校对阶段输入译文。现在 transcript stage 复用同一组件及既有 `/revisions/:id/translations` 读写接口，不要求先创建练习；没有新增契约。
- 面板绑定已保存的 revision/segments，并以 revision.id 为 React key，切换修订清空上一份状态。正文或时间存在未保存改动时先提示保存原文，避免译文写到过期片段。
- `c5b7eb7`；`page.route` 回归覆盖待校对且无练习可达、保存/刷新、修订切换和未保存门控。真实 C 材料四条人工译文在发布前完成保存，后续练习/书架继续使用这份已保存数据；没有伪造 AI 译文。

## FE-40 任务摘要与完整结果分离（第二十轮，代码与验证已完成）

- 原因：持久化 `TaskRecord` 包含OCR批次、大输出和完整历史，不能作为全量列表/常规轮询DTO。后端物理拆出payload后，公开查询也必须实际避开大值，而不是只删响应字段。
- `GET /jobs`、`GET /jobs/:id?view=summary` 使用共享 `TaskSummary`，保留状态、进度、时间、次数，提供 `inputSummary`、`outputSummary` 和 `historyCount`；不将摘要冒充 `TaskRecord.output`，不截断正文冒充完整识别结果。原 `GET /jobs/:id` 是显式详情/结果读取，保留完整输入、输出、运行历史及既有允许公开的OCR证据，签名上传URL继续脱敏。
- 前端列表/活跃任务轮询读取摘要；需要识别全文、字幕诊断、参数编辑或完整运行历史时按需读详情。终态结果仍回到原对话框，不要求用户去任务页找结果。不得用旧字段默认空数组掩盖未加载状态，也不得因列表轻量化让历史入口消失。
- 独立代理分别拥有storage、runtime/task routes及Web接入，主管审查字段、取消/重试、终态结果和错误恢复。已完成check、716单测通过/2既有可选跳过、build及113项全量Playwright，包含摘要按需详情、终态结果恢复、小数进度显示及旧任务真实副本复验；实现范围见第二十轮验收。原4402升级和提交受环境阻断，不能据此条视为已部署。

## FE-41 文稿获取与统一识别设置（第23轮，阶段1）

- 按 `docs/DESIGN_TRANSCRIPT_WORKSPACE.md` 实现；本轮用户明确授权 Codex 修改 Web。OCR DTO 改为从 contracts 直接导入，移除 proposed.ts 的重复镜像定义。
- 新增 `GET /materials/:id/transcript-capabilities`：只返回引擎配置状态、公开模型名、本地安装命令和已有实测速率，不返回密钥。首次未测的耗时/服务价格返回 null，界面说明待测/以服务商为准。
- 新增 `POST /materials/:id/subtitle-ocr/detect-region`：只接受本地引擎，在12个分散时点找稳定水平文字带，55秒上限，断开/取消传播到抽帧和识别。无稳定结果时提示手动框选或语音转写；平台字幕轨与烧录字幕分开判断，不能把 no_captions 当作画面无字幕。
- 预览沿用 `/subtitle-ocr/preview`，本地默认 `local_bilingual`，400ms防抖、单帧；视觉 API 必须明确点击才上传。返回 `performance` 区分整次等待与模型暖态帧速率。六帧取样保留为可选检查；末帧严格小于视频时长。
- `/materials/:id/align` 增加 language/chunkSeconds/startMs/endMs，明确转写始终创建新修订，保持原版本。未配置和无效范围在入队前拒绝；请求中任务取消会中止语音 provider。任务摘要增加 lowConfidenceCount；完整OCR清洗、词投票、对齐模型证据仍按需读取，不参与轮询。
- `useTask`/`useMaterialTasks` 共享请求、隐藏暂停、卸载取消、404停止自动重试。本工作区原材料、画面、逐句识别、逐句翻译的网络定时器迁入共享层；剩余1秒 interval 仅显示等待秒数。识别横幅位于主内容全宽区域，完成提示可关闭，失败给出中文操作入口。
- 后端相关单元、模拟浏览器回归、真实CPU识别与ASR外部限制见 [第23轮验收](ACCEPTANCE_ROUND23_20261031.md)。阶段2校对布局未实施；前端最终视觉验收由用户完成。

## FE-42 校对工作区视频与版本、原文译文原子保存（第24轮）

- 用户本轮授权 Codex 统一实施设计 3B/3D。`GET /materials/:id/video-source/playback` 提供已缓存画面的流式 Range 播放，支持 suffix/206/416；不另下载或把文件读进内存，缺画面返回中文404。静音视频跟随现有音频播放器，波形峰值共享。
- `GET /materials/:id/revisions` 返回 `MaterialRevisionSummary[]`，SQL只读版本元数据列，列表不加载原文/句子；版本对比才调用已有材料详情查询。目录失败/保存失败在菜单或对话框内提示，脏稿切换必须明确处理。
- `NewSegmentInput.translation?: string`：省略沿用既有同文本译文，显式文本保存手动译文，空字符串清除；新句ID生成后在同一领域写事务关联译文。拆分后的临时ID不向旧修订的逐句译文接口提交。独立旧句译文写仍使用既有version冲突契约。
- 校对页只保留新的工作区；总览页的既有 `SegmentTranslations` 仍有消费者，保留总览能力，不在校对页渲染第二份。共享 `useTask` 沿用，不新增网络轮询器。
- 后端回归覆盖播放范围、坏范围、缺资源、原子译文/新ID/清除/失败回滚、版本目录。浏览器行为与最终验证见 [第24轮验收](ACCEPTANCE_ROUND24_20261031.md)。

## FE-43 本地 CPU 语音转写与显式模型管理（第26轮，已实现）

- 本轮用户明确授权 Codex 同时实施 Web 与后端。共享契约 `LocalSpeechSettings`、`LocalSpeechModelView`、`LocalTranscriptionRequest` / `Input` / `Output` 放在 contracts；Web 不复制 DTO，不以本地状态伪造模型安装结果。
- `GET/PATCH /local-speech` 读取运行环境、每模型实测速率和 HTTPS 下载源；`POST /local-speech/models/:modelId/download` 返回202与 jobId；`DELETE` 删除模型，有活跃下载或推理时返回中文409。下载是显式可取消任务，保留部分文件，恢复时校验 Range 与固定清单 SHA256；只有验证完成的模型可转写。
- `POST /materials/:id/local-transcription` 校验材料/范围/基准修订，返回202与 jobId，不需要云端 key。`local_transcribe` 生成新的 needs_review 修订并保存词级时间，不确认原文、不解锁挖空。编辑中的文稿先沿用既有原子保存接口保存草稿，再提交任务。
- 本地 ASR 和 OCR（含服务端试识别）共享跨进程 CPU 租约。等待任务保持排队，取消等待不杀正在运行的任务。取消运行任务等待 Python 进程组退出；同模型下载/删除/加载也互斥。云端任务保持既有明确调用入口。
- 设置与对话框沿用 `useTask` 展示下载进度、取消与重试，离开回来按服务端状态恢复。本机速率按模型和 CPU 预算分开记录；初值 small.en=0.19、turbo=0.31，仅作预计。
- 验证：HTTP/下载/共享资源/取消协议单元测试，page.route 模拟本地模型与任务的浏览器覆盖；真实 CPU 完整运行、时间戳方案比较、截图及最终全量结果见第26轮验收文档。

## FE-44 拆分句子的待补译文状态（第28轮，前后端已实现）

- `Segment.translationNeedsReview?: boolean` 和 `NewSegmentInput.translationNeedsReview?: boolean` 标记尚未保存译文的句子。`POST /materials/:id/revisions` 与 `PATCH /revisions/:id` 接受该可选布尔字段。
- 该状态仅在句子没有显式或继承译文时保留；提交了非空译文，或从原句继承到译文后，后端移除待补标记。存储边界也校验该字段必须为布尔值。
- 前端拆分句子时可为后半句发送 `translationNeedsReview: true`；用户填写译文后，在保存的句子输入中省略或清除此标记。校对列表筛选应把该标记视为待处理句。
- 后端回归覆盖 HTTP 类型校验、领域层的显式/继承译文清除语义和 SQLite 行持久化；前端已接入拆分/合并历史、显式提议确认、新ID保存后单句翻译、待补筛选和刷新恢复；用户本轮授权 Codex 统一实施，模拟 e2e 与真实副本复验见第28轮验收。

## FE-45 修订保存保留句子身份（第31轮，前后端已实现）

- `PATCH /revisions/:id` 的 `UpdateRevisionInput.segments` 使用 `UpdateSegmentInput`，增加可选 `id`；创建修订仍使用原 `NewSegmentInput`。编辑器保存时传入现有ID，新拆分草稿可携带未占用的新ID。
- 后端在revision事务里按请求ID批量读取，拒绝重复ID和其他修订占用的ID；保留原句createdAt及译文身份。原文变化而未显式提交译文时保留译文并标 `translationNeedsReview`，已有文案区分待补与待复核，不改视觉样式。
- 练习与复盘未消费提交响应的 `errorGroups`，字段保留但改为空数组；完整历史通过归纳查询获取，前端无额外持久化逻辑。
- 验证：authoring/review-row定向34通过、2既有跳过；258句改字和确认均4行SQL变化。新增 `revision-stable-identities.spec.ts`，最终浏览器验证记录见第31轮验收与外置 `round31/final-validation.json`。

## FE-46 过期对齐证据提示（第32轮，前后端已实现）

- 用户本轮明确授权最小过期提示。`GET /reviews/due` 返回的 `ReviewCue` 新增可选 `alignmentExpired`；只有实际选择的当前或祖先对齐记录中，过期范围影响该句时才为 true。过期范围不提供词级播放证据；已有句子时间仍可用于句子范围播放，无句子时间则明确不可单句播放。
- 复习页沿用原 `.review-alignment-note`，显示“这部分对齐结果已过期，需要重新对齐”，提示当前播放方式，并只在提示内提供“重新对齐”入口，指向 `/materials/:id/edit?step=transcript&review=alignment`。不自动提交识别或对齐任务，不修改其他视觉样式。
- schema5 启动修复只接受同修订、可证明的原序号、原文本完全一致且时间区间正长度重叠的唯一候选；否则保留完整过期证据。新写入拒绝引用其他修订的句子，旧备份在恢复事务内先修复再校验。
- 验证包含唯一/歧义/无证据/零重叠/错误序号、幂等、跨修订写入拒绝、父修订播放继承及旧备份恢复。`review-expired-alignment.spec.ts` 使用 page.route 模拟提示和唯一入口；副本实测修复报告、截图与最终验证见第32轮验收。

## FE-47 派生读模型后台整理状态（第33轮，前后端已实现）

- 用户明确授权最小整理提示。`GET /stats`、`/error-groups`、`/error-groups/:id`、`/errors` 在相应读模型未就绪时返回 HTTP503，`error.code='derived_rebuilding'`，`error.details` 含 `name`、`progressPercent`、`processed`、`total`，共享类型为 `DerivedRebuildProgress` / `DerivedRebuildingErrorDetails`。请求 ID 继续沿用错误信封。
- **2026-11-01 起（第35轮方案B）**：上述四个接口在读模型未就绪时改为 HTTP 200、`Cache-Control: no-store`，信封为 `{data: null, rebuilding: {name, progressPercent, processed, total, message}, requestId}`（`DerivedRebuildingEnvelope`），不再返回503。前端在统一请求入口把它转成 `derived_rebuilding` 失败，页面继续显示整理进度并每2秒重试；`data` 恒为 null，不可能被当作空列表或零统计。
- 今日与错词归纳页沿用 notice 显示“正在整理历史记录（xx%）”，只在该状态每2秒刷新，提供处理任务入口。统计缺失时不显示学习概况或“0到期/没有到期复习”，错词页不显示空历史；材料、会话仍可使用。归纳与错词目前共用 `/errors`，没有新增路由或视觉规则。
- `derived_rebuild` 出现在现有处理任务页，沿用取消和重试；游标在数据库短事务中持久化，恢复备份后自动重新登记任务，正常停止会重新排队并释放租约。页面不伪造持久化状态。
- 验证：结构化503与空来源守卫回归、任务失败/取消/重试/退出、并发新作答、page.route 整理→就绪与假零值抑制；真实副本截图及最终结果见第33轮验收和外置 `round33/final-validation.json`。

## FE-49 模型服务商与按功能分配（第37轮，前后端已实现）

- 类型公开在`@listening/contracts`：`ModelSettingsView`、`ModelProviderProtocol`、`ModelProviderRecord`、`ModelRecord`、`ModelFeatureKey`、`ModelFeatureSelection`、`ModelStructuredOutput`。读取`GET /api/v1/settings/models`，成功封装为`{data: ModelSettingsView}`。`providers`无apiKey，只有keyConfigured；`resolvedFeatures[feature]`含assigned、inherited、available、providerId/providerName/protocol/model/reason。
- `POST /settings/providers`请求`{name,protocol,baseURL,apiKey?,structuredOutput?,models:[{id,label?,capabilities}]}`，服务端分配id；`PATCH /settings/providers/:id`部分更新。省略apiKey保留，`apiKey:''`或`clearApiKey:true`清空，两者不能同时传；不要把整个公开DTO原样当保存请求。Chat以外不能带structuredOutput。新增/修改/删除均返回完整公开设置。
- 删除服务商、移除模型或修改导致已分配模型能力/协议不匹配时409，`error.details.features`包含`{feature,label,inherited}`，需先调整分配。`PUT /settings/features`请求`{features:{defaultText,translation,cloze,summary,subtitleVision,speech}}`整体替换，六个键均必填。值为`{providerId,model}`或null；defaultText/speech的null表示未分配，其他功能表示跟随defaultText。显式能力或协议不匹配400；继承默认但缺vision时`available:false`，使用reason提示重新分配。
- `POST /settings/providers/:id/models/fetch`返回`{models:[{id,label?,capabilities:['text']}],message?}`，所有协议都默认text；用户手动勾选vision/speech。只返回候选，不保存。拉取失败200加中文手填提示。`POST /settings/providers/:id/test`请求`{model}`，模型需先保存到服务商，返回`{ok,durationMs,message}`。文字/图片模型测试最小结构化文本连接，语音模型发送内置1秒静音；测试成功不代表服务商声明的全部能力已验证。请求可取消，测试上限55秒；拉列表上限15秒。
- MinerU独立：`PUT /settings/document-parser`请求`{baseURL,model,apiKey?,clearApiKey?}`，密钥规则同上，返回公开设置。
- v1读取绝不写回。第一次明确调用新保存接口才备份原字节为`secrets.v1.json`（0600、不覆盖），再原子写v2。取消编辑无需保存；不要在页面加载时自动PUT“初始化”。旧视觉OCR曾强制JSON模式，现在遵从服务商配置；网关不支持strict时由用户改模式。
- 证据挖空输入不变：`selector:'evidence'`、`difficulty:'easy'|'medium'|'hard'`。`selection.model`包含`quantile-v1`；理由新增“规则补位”，此时features为空。三档共用适中词频窗口以保持同一分数标尺，按材料分位数取难度；绝对区间保留给后续校准。不要把未校准pMiss显示成已验证的真实错答率。
- 验证：本地假服务器覆盖协议请求、图片、结构化校验、错误/超时、设置CRUD、能力、密钥扫描和取消；真实任务路径用注入适配器验证功能分流。最终check/单测/Python/全量浏览器的确切交付SHA见外置round37/final-validation.json。未修改Web，设置页面、挖空选项和理由展示由Claude接入。

## FE-50 旧服务商接口退场（第39轮，已完成）

- Web已在第38轮主线改用模型设置接口。本轮删除旧服务商投影和旧连接测试端点：GET /settings仅返回preferences/runtime；PATCH /settings传providers（含null/false）返回400；POST /providers/:kind/test返回404。PUT /settings原本未定义，继续404。
- V1密钥文件读取仍只在内存转换，首次新模型设置接口保存前原字节备份为secrets.v1.json（0600、存在不覆盖），再写V2；页面加载不能自动保存。Web私有ServiceSettings已经没有providers字段，contracts没有此同名类型，无额外前端改动。
- 验证：临时假V1配置的HTTP读取/mtime/字节/密钥扫描、首次保存备份和V2、旧写拒绝与404；新模型CRUD和能力校验回归均保留。新接口路径和DTO不变。

## FE-51 自动渐进难度与每日讲义（第40轮，后端完成，前端待接入）

- `GET /api/v1/learning/cloze-level` 返回 `{data:{level,step,basis:{sessions,blanks,updatedAt},history:[{completedAt,sessionId,exerciseTitle,blanks,miss,levelBefore,levelAfter}]},requestId}`。step为1–10，history为最近200次、按完成时间升序，level折叠全部完成会话。basis.updatedAt为最新完成会话时间，冷启动null；sessions包括不足3空但未调级的会话。统计源整理时返回200、Cache-Control:no-store、`{data:null,rebuilding,requestId}`，复用既有前端重建刷新机制。
- 生成输入difficulty新增`auto`，新请求省略时默认auto；selector仍默认rules，自动渐进仅在evidence生效。新界面应显式发`{selector:'evidence',difficulty:'auto'}`，移除三档选择，显示“自动 · 难度 step/10（根据最近 basis.sessions 次练习）”。旧easy/medium/hard继续接受，供旧任务重跑。任务开始时冻结等级并checkpoint，保存的generationSettings包含`{selector:'evidence',difficulty:'auto',level,levelBasis:{sessions,blanks}}`。不得以生成完成后的当前level覆盖这个快照。
- 窗口是本材料候选排序分位，并非已校准的个人错答概率；比例不随level变化。前端进步曲线可直接用history，正确率为1-miss。证据源整理期间生成任务不使用假的初始等级，失败原因提示整理完成后重试。
- 导出split增加`{kind:'daily',minutesPerDay:2,crossSections:true}`，minutesPerDay为1–600整数，crossSections省略默认true。计划响应新增`defaults:{minutesPerDay}`，来自每日计划dailyMinutes；daily部分新增`sectionPaths:string[][]`，表示按目录顺序覆盖的章节。服务端按目录排序entryIds。warnings说明每日计划含复习，而讲义只安排选定的新内容。
- `document.layout`新增`sentences|passage`，省略默认sentences。passage在单元边界、>=1.5秒停顿、满8句时换段；translation.include=handout时中文接在英文段后。与`translation.layout:'columns'`组合返回400中文提示。旧文档选项可照常读取。DOCX标题/页码/答案附录由后端生成，无额外请求字段。
- 契约：ClozeDifficulty、ClozeLevelView/Basis/HistoryEntry、ShelfExportOptions、ShelfExportSplit、ShelfExportPlan/Part。新增字段在共享输出DTO中可选以兼容旧夹具，但服务端实际返回；Web私有导出类型需同步。样例与回归、最终准确SHA见第40轮验收及round40/final-validation.json。本轮未改Web或e2e。

## FE-52 功能禁用与能力失配可保存（第42轮，后端已实现）

本项替代FE-49原先“能力/功能协议不匹配禁止保存”的约定；现改为可保存、读取时报告不可用。

- `ModelFeatureAssignment={providerId,model}|null|'off'`。translation/cloze/summary/subtitleVision的null为跟随默认、off为不使用；defaultText/speech接受off，但读写时归一为null。已有v2文件仅读取不改写，新的v1内存迁移四个子功能改为null，保留旧文字模型text/vision兼容能力。
- resolvedFeatures每项新增off:boolean。子功能关闭时off=true、inherited=false、available=false，providerId/model/providerName/protocol=null，reason为“句子翻译未启用”“AI 挖空未启用”“学习总结未启用”“画面字幕识别未启用”。defaultText/speech归一后off=false、未配置。前端使用中性关闭样式，不把off当成跟随默认。
- 能力/功能协议不匹配保存成功，读取available=false及原reason。仅删除在用服务商/模型、引用不存在的服务商/模型返回409，message固定“服务商仍被功能使用”/“模型仍被功能使用”，details.features精确列{feature,label,inherited}。off不进入引用列表，跟随默认的功能在默认模型受影响时inherited=true。
- 当前Web对assigned.providerId/model的读取和e2e模型夹具的selection读取需要先排除off。用户已授权并按round42原补丁应用两处最小类型守卫，Codex无其他Web/e2e改动；check已解除这两处阻断。完整“不使用”选项、样式及冲突文案仍由Claude接入。

## FE-53 本地环境一键安装、进度单位、MinerU 测试与终态步骤（第43轮）

本轮后端契约变更，前端由Claude接入；不保留installCommand兼容字段。

- `LocalSpeechSettings.runtime`及`TranscriptCapabilities`内OCR/语音的`local`删除`installCommand`，仅保留`configured:boolean`、`reason:string|null`。未安装提示不再附shell命令。前端需要删除local-speech-models、acquisition-source-options、ocr-settings-panel中的命令展示；e2e的transcript-stage-asr、subtitle-ocr、round19-local-engine、transcript-workspace-fixtures、round18-long-operations、round23-transcript-workspace、lazy-page-chunks夹具同步删除该字段。
- `TaskProgressStep`新增可选`unit:'bytes'|'seconds'|'count'`。例：`{key:'download',label:'下载模型',status:'running',completedUnits:319884519,totalUnits:1621667421,unit:'bytes'}`。bytes/seconds由前端格式化，count仍用unitLabel（如帧、句、窗口、条）；旧行unit缺省按旧显示逻辑处理。速度和ETA由连续轮询计算，服务端不新增速度字段。
- `POST /settings/document-parser/test`支持未保存表单值，例如`{"baseURL":"https://mineru.net/api/v4","apiKey":"fake-key"}`，省略的字段使用已保存配置，不回显密钥、不保存配置。返回`{ok:boolean,durationMs:number,message:string}`；缺密钥、连接失败、超时、认证失败分别返回中文说明。断开请求停止探测，测试约15秒超时，不上传文档、不创建解析任务。
- 任务续跑时，前次仍running的步骤转skipped；任务终止后不再留running步骤。currentStepKey指向实际运行的最后步骤；前端无需通过终态任务自行猜测步骤状态。
- `GET /local-speech`新增`pythonIndex:string|null`（null为官方PyPI）；`PUT /local-speech/python-index`请求`{"pythonIndex":"https://packages.example/simple"}`或`{"pythonIndex":null}`，返回更新后的LocalSpeechSettings。只接受无用户名/密码、无查询参数的HTTP(S)地址。模型downloadSource与Python软件包源分别设置。
- `POST /local-runtime/install`返回`{"jobId":"..."}`，重复点击返回同一个queued/running安装任务。任务type为`local_runtime_install`，使用现有任务查询/取消/重试接口。阶段key为venv/install/verify（创建运行环境/安装依赖/验证环境），无可靠总量时无百分比；失败标题为可操作中文，原始诊断在步骤detail中。成功后重新拉取local-speech及材料transcript-capabilities，无需重启服务。
- 前端设置夹具除删除installCommand外，还需给LocalSpeechSettings补`pythonIndex:null`（例如transcript-stage-asr的localSettings构造器）；普通JSON route mock不受静态类型约束也应同步。新JobType增加`local_runtime_install`，任务页按type提供“安装本地运行环境”名称（通用未知type回退可继续用），各阶段无completedUnits时显示不定进度而不是0%。

## FE-54 英文原文净化与安全自动保存（第44轮）

- 共享规范：`@listening/contracts`导出`hasChinese(text)`和`splitSourceChinese(text):{english,chinese}`，语义与原Web的source-language.ts一致。前端可以后续改为从共享包导入；本轮没有修改Web。英文材料的普通句子在创建/更新修订时统一净化，中文材料不改，元数据不作为英文练习句处理。只有中文的行不产生英文segment；它可能并入时间重叠的唯一英文行，否则记录清理依据。
- `MaterialRevision.sourceCleanupEvidence?: SourceCleanupEvidence[]`为后端生成、持久化的只读字段，不能通过写请求伪造。例如`{action:'dropped_existing_translation',fragment:'对。',sourceOrdinal:0,sourceSegmentId:'segment_1',timeStartMs:0,timeEndMs:1000}`。action还包括moved_to_translation、dropped_overlapping_translation、removed_chinese_cue，targetOrdinal/targetSegmentId可选。前端可在清理/校对详情展示片段及处理方式；重复自动保存去重。有空译文时中文移入译文并标translationNeedsReview；有译文时不覆盖，保留处理证据。
- 新增`POST /revisions/:id/autosave`。请求示例：`{expectedVersion:4,correctedText:'Yeah.',segments:[{id:'segment_1',text:'Yeah.',textStartOffset:0,textEndOffset:5,timeStartMs:1200,timeEndMs:1800}]}`；响应为`{revision:MaterialRevision,segmentIdMap:Record<string,string>,forked:boolean}`，套用通常的data信封。
- 首次对ready或已被任何练习引用的修订自动保存，会建立一次工作草稿，返回forked:true及旧→新segmentIdMap。不同修订不能共享全局segment ID，所以仅此次分叉需要前端映射。后续请求必须使用返回的revision.id/version和新句子ID；不要继续向旧基线提交，更不要每次调用createRevision。工作草稿上的后续自动保存保持revision和segment ID稳定。
- 自动保存不要调用publishRevision、create/update/rebaseExercise；练习重定位留给显式保存/确认。已发布练习及历史留在原修订；这样不会每按一次键就再次分叉。如果显式保存后把练习关联到了该草稿，下一轮编辑会再建立一个未引用的工作草稿。
- `PATCH /revisions/:id`仍可用于无引用的draft/needs_review：省略status、alignmentStatus、时间、确认/排除/元数据时保留原值；显式提交才修改。播放缓冲区和自动听力建议只在文本与时间边界均未变时继承：修改上下文会使其失效，不能用旧建议解释新边界；对应词级记录保留为过期证据。连续请求要串行使用前次返回version。过期expectedVersion为409，details带currentVersion（兼容原actualVersion）；遇到工作草稿冲突时用返回的workingRevisionId定位后刷新，不能覆盖重试。自动保存成功提示应等待请求完成，不用“完成校对”的动作替代。
- 用户把某句改成纯中文时，为满足英文原文不含中文的不变量，该行会移除并留下sourceSegmentId证据；这是保留输入ID规则的删除例外。返回后以服务端segments/ID映射为准，不能只凭旧序号重排。
- 字幕文件格式新增ass（.ass/.ssa自动识别），处理Events/Dialogue、样式覆盖和`\\N`双语换行；SRT/VTT继续兼容。
- 自动保存入口同时接受POST和PATCH，工作草稿推荐用`PATCH /revisions/:workingId/autosave`。初次分叉及清理导致句子移除时，可用`GET /materials/:materialId?revisionId=:revisionId`刷新服务端句子/译文；响应revision本身不包含segments。更新本地状态时不得覆盖请求发出后用户的新编辑。
- `NewSegmentInput.translationSource?:'subtitle'|'model'|'user'`同步支持于修订创建/更新/自动保存的segment校验，省略按user。OCR候选使用subtitle，已有人工译文优先保留并生成丢弃证据。
- 不直接复用旧saveMaterialRevision的全部副作用做防抖保存：旧函数会根据编辑主动提交manual确认、创建/重定位练习。自动保存单独串行化请求，以最新成功版本为基线；仅明确确认时发送alignmentStatus，普通文本/时间编辑可省略。遇到409先暂停并刷新workingRevisionId/currentVersion，不做无条件覆盖。
- ASR若识别出与英文材料不一致的非英文语言，会在创建修订前报中文原因，不把中文转写写进英文原文；真正的中文材料仍可走原转写流程。rawText/transcriptText等源诊断保留原始双语内容，净化约束针对显示/练习用correctedText和非元数据segments。
- 格式类型`TextDocumentFormat`和`SourceDocumentFormat`增加`'ass'`；local_import任务format、来源网页规则transcript.format接受ass，.ssa文件同样解析成ass。上传accept列表如需展示，应加入.ass/.ssa。

## FE-55 原文和译文独立获取（第45轮，后端完成）

本轮不改Web。所有路径以下省略`/api/v1`，响应仍套用`{data,requestId}`。数据库schema不变。

### 译文来源与独立导入

`POST /revisions/:id/translations/import`返回202、`{jobId}`。任务type为`translation_import`，沿用任务查询、取消、重试接口。例如：

```json
{
  "source": {
    "kind": "subtitle_file",
    "fileName": "lesson.zh.srt",
    "text": "1\n00:00:00,000 --> 00:00:02,000\nYeah.\n对。\n"
  },
  "overwrite": "empty_only"
}
```

`source`还有两种：

```json
{ "kind": "caption_track", "trackLanguage": "zh-Hans", "bucket": "subtitles", "format": "vtt" }
```

```json
{
  "kind": "ocr",
  "engine": "local_bilingual",
  "region": { "top": 0.72, "bottom": 1, "left": 0, "right": 1 },
  "sampleFps": 2,
  "rangeStartMs": null,
  "rangeEndMs": null
}
```

- 字幕文件支持SRT/VTT/ASS，只有共享`splitSourceChinese`拆出的中文进入译文；平台轨使用现有字幕探测返回的原始`trackLanguage/bucket/format`，不按显示名称猜轨。OCR支持`local_bilingual|api`，本地英文引擎不接受；不会改变英文原文。
- overwrite省略为`empty_only`；`replace_subtitle_and_model`仍保护人工译文；只有`replace_all`允许替换人工译文。任务入队或附加步骤开始时冻结修订/译文版本：原文版本变化则不写；单句译文后来被人工修改则计入conflictCount并保留，replace_all也不会覆盖并发编辑。
- 中文cue按最大正时间交集分配给一句，交集相同取较早句；同句多个cue按开始时间和原输入次序拼接，不加中文空格。无有效时间、元数据、排除句不参与。未匹配cue保留文本和时间；没有cue的有效目标句计noCueCount。
- 输出`{revisionId,filledCount,replacedCount,keptCount,conflictCount,noCueCount,unmatchedCues:[{text,timeStartMs,timeEndMs}]}`。keptCount只表示覆盖策略保留；冲突单列。已存在且内容/来源完全相同的行不重复计为替换。
- 译文保存在独立行，导入不增加revision.version；被写入句子的translationNeedsReview=true，译文自身version递增。前端完成后刷新译文和句子审阅标记，勿用编辑器里的旧嵌入译文重新覆盖。编辑译文继续用原PUT译文接口及expectedVersion。

### 同次获取与重新获取

源任务输入增加可选`translation:{source,overwrite}`和`keepTranslations:boolean`（默认true）。例如本地ASR请求可以带：

```json
{
  "modelId": "small.en",
  "startMs": 0,
  "endMs": 60000,
  "language": "en",
  "translation": {
    "source": {
      "kind": "caption_track",
      "trackLanguage": "zh-Hans",
      "bucket": "subtitles",
      "format": "vtt"
    }
  },
  "keepTranslations": true
}
```

保留各原接口所需的其他字段。源任务先提交原文修订，再在同一个任务执行附加译文步骤；输出增加`translationImport`及`translationCarryover:{carriedCount,droppedCount}`。carriedCount计写入的新目标句数，droppedCount计未被移用的旧译文行数，多句合一时两者不相加等于旧句数。附加步骤失败时原文保留，任务为needs_review，输出带`translationImportError`、中文warnings及当前计数；应提供到该修订的入口和独立导入重试，不要求重做ASR/OCR。取消不会删除已提交的原文。

同步创建/粘贴/补充字幕的HTTP接口继续同步保存原文，若带translation则返回额外`translationJobId`，由独立任务完成译文；不把这些短接口改成等待OCR/字幕下载的长请求。multipart的translation为JSON字符串，keepTranslations为true/false字符串。转写片段预览没有创建修订，不执行附加译文，显式应用成修订后才导入。

重新获取原文时，旧修订及译文保持不变。user/subtitle按相同时间交集规则移到新修订，原文或时间变化时标待校对；已有待校对标记不会自动清除。多句合入一句按时间拼接，含人工内容时继续按user保护。model只在目标原文逐字一致时移用，否则丢弃。keepTranslations=false不继承旧层，但本次来源自己携带的译文仍可保存。编辑器的edited修订保持FE-54原有精确原文继承方式。

### 来源显示与能力

`GET /revisions/:id/translations`每项仍有`source:'subtitle'|'model'|'user'`，新增可选origin：

```json
{ "source": "subtitle", "origin": { "kind": "subtitle_file", "fileName": "lesson.zh.srt" } }
```

其他origin为`{kind:'caption_track',trackLanguage}`、`{kind:'ocr'}`、`{kind:'model',model}`、`{kind:'user'}`。旧行没有origin，直接按source显示，不伪造更细来源。人工编辑后source/origin改为user；AI翻译记model，导出翻译共用同一写入器。

`GET /materials/:id/translations/capabilities`：

```json
{
  "subtitleFile": { "available": true },
  "captionTrack": {
    "available": true,
    "sourceUrl": "https://www.bilibili.com/video/BVexample",
    "requiresProbe": true,
    "reason": "请先检查平台字幕轨。"
  },
  "ocr": { "available": false, "reason": "请先下载或上传视频画面。" }
}
```

该接口不访问平台。captionTrack.available表示有受支持的视频链接，仍需现有probe确定有无中文字幕；OCR需视频就绪且本地双语或图片模型可用。前端需要增加原文/译文独立来源选择、覆盖范围确认、未匹配cue及冲突列表、来源标签，并识别translation_import任务；本轮未改UI或e2e。

FE-55输入路径对照（其余既有字段保持原样）：

| 路径                                                            | 新输入                                             | 处理方式                                                 |
| --------------------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------------- |
| POST /materials/:id/local-transcription                         | translation、keepTranslations                      | local_transcribe同任务附加步骤                           |
| POST /materials/:id/align（transcribe:true为云端ASR）及/process | translation、keepTranslations                      | align/process_text同任务附加步骤                         |
| POST /materials/:id/subtitle-ocr                                | translation、keepTranslations                      | subtitle_ocr同任务附加步骤                               |
| POST /imports/url                                               | translation                                        | url_import同任务附加步骤；本接口创建新材料，无旧层可继承 |
| POST /imports/local、/imports/local/:id                         | multipart translation JSON                         | local_import同任务附加步骤                               |
| POST /imports/ocr                                               | multipart translation JSON                         | ocr_import同任务附加步骤                                 |
| POST /sources/:sourceId/import                                  | translation                                        | source_import同任务附加步骤                              |
| POST /materials/import                                          | multipart translation JSON                         | 同步创建后返回translationJobId                           |
| POST /materials/:id/transcript                                  | multipart translation JSON、keepTranslations字符串 | 同步创建后返回translationJobId                           |
| POST /materials/:id/revisions                                   | translation、keepTranslations                      | 原MaterialRevision响应增加可选translationJobId           |

`/imports/video-captions`仍是纯探测接口，不创建修订、没有translation参数；平台英文字幕的实际导入走/imports/url。`GET /revisions/:id/translations`的列表外壳不变；origin和translationCarryover都是可选新增字段，旧持久数据和旧备份无需迁移。

OCR显式选择旧修订为底稿时，继承该底稿的译文；不选底稿则继承材料当前修订。

FE-55界面联动：若用户为英文OCR另选译文来源，应发`chineseAsTranslation:false`来明确只取原文；否则OCR本身带来的中文也会先进入译文层。默认empty_only同样会保留已继承的字幕/模型译文，需要替换它们时应明确选replace_subtitle_and_model，而非暗中覆盖。两个来源仍需对应同一音频时间轴，后端不猜测整体时间偏移。

### FE-55 第46b轮修正：横幅只读任务摘要（已实现）

原文获取任务（本地ASR、云端ASR、画面OCR及其他创建原文的任务）的最终`output`新增以下白名单顶层字段，并投影到`TaskSummary.outputSummary.fields`。横幅只读这些字段，不得为显示译文结果请求完整任务详情；导入对话框和任务详情仍可按需读取原有嵌套`translationCarryover`、`translationImport`及字幕列表。

| 字段                                              | 类型与含义                                             |
| ------------------------------------------------- | ------------------------------------------------------ |
| translationCarriedCount / translationDroppedCount | 非负整数；继承 / 未能继承的旧译文数量                  |
| translationFilledCount / translationReplacedCount | 非负整数；本次导入填入 / 替换句子数                    |
| translationKeptCount / translationConflictCount   | 非负整数；按覆盖策略保留 / 因并发修改而保留句子数      |
| translationNoCueCount                             | 非负整数；没有匹配字幕的句子数                         |
| translationUnmatchedCueCount                      | 非负整数；没有匹配任何句子的字幕条数；明细仍在任务详情 |
| translationImportError                            | 可选字符串；附加译文失败原因，写入时最多500字符        |

成功摘要示例（其他既有字段省略）：

```json
{
  "outputSummary": {
    "shape": "object",
    "byteLength": 1200,
    "fields": {
      "translationCarriedCount": 2,
      "translationDroppedCount": 1,
      "translationFilledCount": 3,
      "translationReplacedCount": 0,
      "translationKeptCount": 2,
      "translationConflictCount": 0,
      "translationNoCueCount": 1,
      "translationUnmatchedCueCount": 1
    }
  }
}
```

译文导入失败时，只提供`translationImportError`及有效的继承数量，不提供导入结果的六个计数字段，不能用零冒充结果：

```json
{
  "translationCarriedCount": 2,
  "translationDroppedCount": 1,
  "translationImportError": "附加译文未能导入，原文已保留；可在文稿页重试。"
}
```

旧任务没有这些新增字段时，横幅不显示额外译文结果，也不回退为请求详情。非法计数（负数、非整数、非标量）不进入新字段摘要；错误字段只接受字符串。无schema变化、不批量改写旧任务。前端`AcquiredTranslationDetails`已按此接入；独立导入对话框的原有输出形状不变。

## FE-56 跨平台传输与配对（前后端已实现）

- 未设置配对令牌时沿用本机 API。服务以 `127.0.0.1` 为默认监听地址，拒绝外部 Host。显式配置 `LISTENING_ACCESS_TOKEN` 后，可以用 `LISTENING_HOST`、`LISTENING_ALLOWED_HOSTS` 和 `LISTENING_ALLOWED_ORIGINS` 启用多端接入。客户端对远程服务发送 `Authorization: Bearer <配对令牌>`。地址和令牌仅保存在当前客户端，切换服务时按地址隔离本地听写草稿。
- `GET /api/v1/connection` 返回 `{ "data": { "mode": "paired", "addresses": ["http://192.0.2.20:4405"] }, "requestId": "req-1" }`，本机模式的 `mode` 为 `local`。界面先带令牌检查 `GET /api/v1/health`，再读取此接口确认服务已配对。远程请求未带有效令牌时返回 401 和 `{ "error": { "code": "pairing_required", "message": "请输入有效的配对令牌。" }, "requestId": "req-2" }`。
- `POST /api/v1/connection/asset-ticket` 接收 `{ "kind": "media" }`，续期时可带 `previousTicket`。返回 `{ "data": { "ticket": "<短期凭证>", "expiresAt": 1795771200000 }, "requestId": "req-3" }`，到期时间是毫秒时间戳。媒体 URL 示例为 `/api/v1/media/media_sample?assetTicket=<短期凭证>`。同一凭证可用于视频帧和视频源播放 URL，支持 `GET`、`HEAD` 与 Range。
- 备份和讲义下载用 `{ "kind": "download", "path": "/exports/export_sample/download" }` 申请凭证。下载凭证只允许预先绑定的一条路径。媒体和下载凭证均不能读取数据 API 或执行写操作。
- `ApiTransport` 统一解析 `data`、错误码及 `rebuilding` 信封。业务端点沿用原有路径和响应。生成的媒体和下载 URL 由传输层处理，页面通过 `PlatformBridge` 开启设置、外链或下载。详细连接和构建步骤见 [跨平台架构与构建](CROSS_PLATFORM_PLAN.md)。

## FE-57 Windows 首次初始化与可选组件（前后端已实现）

- `GET /api/v1/components` 返回 `ComponentView[]`。每项提供目录检测来源、预计下载空间、实际占用、可清理状态和活跃任务 ID。路径及磁盘占用限服务本机请求。`?status=1` 用于入口门禁，省去路径和占用扫描。
- `POST /api/v1/components/:id/install` 返回 `jobId`，并发点击复用同一活跃任务。组件下载用 `component_install`，本地推理环境及 Whisper 复用原有任务。进度、取消和重试走 `/jobs/:id?view=summary`、`/jobs/:id/stop` 与 `/jobs/:id/retry`。`DELETE /api/v1/components/:id` 清理学习目录内的受管文件。
- `GET /api/v1/settings` 提供 `runtime.ffmpegAvailable` 和桌面 `runtime.localAlignmentAvailable`。桌面本机响应含 `desktop.dataDirectory`。缺少组件的 API 错误含中文信息、`details.componentId` 和 `details.settingsPath`。听写草稿自动保存读取后端 `preferences.autoSave`。
- 设置锚点为 `#components`、`#local-speech`、`#backup-restore`；`#model-settings` 聚焦既有模型区。书架讲义的 `audio.enabled: false` 可导出无配套音频的文档。未传入该字段的导出保留原行为。
- 桌面初始化把新库偏好写入 SQLite 创建事务。临时库回归覆盖首次写入、已有偏好保留、空队列、路径隐私与 opt-in 入队。回环 ZIP 回归覆盖媒体组件安装、解压失败清理和保留系统工具。

## FE-58 桌面存储位置、服务商模板和扩展组件（已实现）

- 桌面 `get_desktop_storage`、`pick_desktop_directory`、`open_desktop_directory`、`update_desktop_storage` 受主窗口标签及当前服务回环地址和端口限制。`update_desktop_storage` 接收 `{ dataDir?, extensionsDir?, restartNow }`。壳原子保存配置，确认重启走 stdio 关机和重新启动。Web 与远端配对页面没有桌面文件夹权限。
- `LISTENING_EXTENSIONS_DIR` 控制新组件和新模型落盘。现有受管组件读旧目录，安装和清理沿用本机组件、运行环境及 Whisper 任务接口。`#components` 提供三组嵌套管理，`#local-speech` 聚焦推理环境；`#storage` 打开双路径设置。文稿校对仍可单独展示本地模型。
- `POST /api/v1/settings/providers/:id/activate` 一次写入可匹配的默认文字、字幕视觉或语音分配，保留翻译、挖空和总结的独立选择。`GET` / `POST /api/v1/settings/provider-template` 导出或合并 `ModelProviderTemplate`，包含服务商描述、模型和映射。新记录无密钥，匹配的本机记录保留密钥。接口回归用本地模拟提供商验证。
- 顶栏和学习偏好共享界面语言，桌面额外保存到壳配置，用于首启与服务重启。MinerU 案例和模型指南随安装资源提供中英两套文案。

## FE-59 桌面存储工具、窗口记忆和导入设置跳转（已实现）

- `get_desktop_storage` 增加 `version`。`get_desktop_storage_usage` 返回 `{ dataBytes, extensionsBytes }`，文件占用通过后台扫描计算，无法读取的目录返回 `null`。`open_desktop_logs` 固定打开当前学习目录的 `logs/`。两项命令均限主窗口的活动服务回环地址。
- `reopen_desktop_setup` 先关闭当前服务，再导航到壳内向导并预填生效目录。向导可通过 `cancel_desktop_setup` 返回原存储位置和数据。显式设置 `LISTENING_DATA_DIR` 时，向导入口沿用启动环境的锁定规则。
- 导入页沿用 `getModelSettings().documentParser.configured` 和 `getSettings().runtime.ffmpegAvailable` 读取缺失状态。`#mineru` 聚焦解析卡并展开教程，`#network` 在设置面板加载完成后聚焦代理区。下载代理预设仍通过既有保存与测试接口提交。
- Rust 测试验证配置兼容、分配字节扫描、服务停机切换和窗口工作区回退。代理持久化与 MinerU、FFmpeg 引导使用隔离 Playwright 夹具。

## FE-60 单服务商的模型级协议与目录分类（已实现）

- `ModelRecord` 新增可选的 `protocol` 和 `structuredOutput`。未设置协议的旧模型继续沿用服务商默认协议。Chat Completions 的结构化输出从模型、服务商到 `json_schema` 依次回退。配置保持 v2，无密钥模板保持 v1。
- `GET /api/v1/settings/models` 的 `resolvedFeatures.protocol` 返回所选模型生效的协议。`POST /api/v1/settings/providers/:id/test` 使用对应的结构化测试或一秒静音转写。`POST /api/v1/settings/providers/:id/activate` 可为同一账户分别启用文字、画面字幕与语音模型。
- `POST /api/v1/settings/providers/:id/models/fetch` 返回 `FetchedModelRecord[]`。文本、多模态和 ASR 带建议协议与能力。待确认项可选、需要手动配置。向量嵌入、重排、生图和视频生成的 `supported` 为 `false`，前端提供手动添加入口。TTS 目录和导入规则见 FE-61。
- 前端模型行保留目录导入的协议和能力，并显示实际路径。更改对话或语音协议时，能力选项随之更新。卡片和功能下拉共用模型级能力判断。Vitest 用回环服务验证文本、视觉、Responses、Messages、语音与无密钥模板。Playwright 覆盖分类筛选、禁用项和窄屏编辑。

## FE-61 云端语音合成、材料信息和学习偏好（已实现）

- `ModelRecord` 支持 `protocol: 'openai-speech'`、`capabilities: ['tts']` 和可选 `voice`。`features.tts` 可独立分配到兼容模型，旧 v2 设置与 v1 模板在缺少该字段时读为 `null`。目录识别 TTS 模型，SiliconFlow 专项列表用于补充主目录的分类信息。导入后可以切换协议或编辑音色。服务商激活和连通性测试覆盖语音合成。
- `POST /api/v1/tts/speak` 接收 `{ text, voice?, speed? }` 并返回 WAV 或 MP3。复习页使用 `POST /api/v1/reviews/:cardId/speak`，服务端读取原句并直接返回音频。到期队列的遮蔽文本和提交后的反馈规则沿用既有契约。
- `POST /api/v1/materials/:id/tts` 接收 `{ revisionId?, voice?, speed? }`，支持取消并返回更新后的 `MaterialDetail`。服务端事务同时提交媒体和目标修订的句段时间，不改变文稿确认状态。WAV 解析和合成不依赖 FFmpeg。已有音频或生成期间目标修订被改动时返回 409。
- `PATCH /api/v1/materials/:id` 接收 `{ title?, series?, chapter?, narrator?, difficulty? }`。标题不能为空，其余四个字段接受 `null` 以清空。返回更新后的 `MaterialDetail`。
- `/settings#text-processing` 管理默认分句、静音与开场清洗。每日目标和到期复习优先级沿用每日计划偏好 API。复习页和学习偏好共用 `preferences.reviewBatchSize`。
- Vitest 与 Playwright 使用回环模拟服务验证旧设置读入、目录推荐、手动添加、材料信息保存、合成取消、准确时轴和复习文本遮蔽。浏览器证据覆盖中英文和桌面、移动视口。

## FE-62 FFmpeg 镜像和多设备端侧推理（已实现）

- `LocalSpeechSettings` 和 `ComponentSettings` 返回 `ffmpegSource`。设置通过 `GET /api/v1/components/settings` 与本机 `PUT /api/v1/components/settings/ffmpeg-source` 读写，缺省为 `auto`。安装任务沿用组件队列和进度接口，下载阶段提供当前源、速度和字节数。
- 本机 `PUT /api/v1/network-proxy` 接受契约中的可选 `bypassDomestic`。Vitest 与 Playwright 验证设置保存和重载，省略时沿用本机原配置。
- 本机 `GET /api/v1/local-inference/hardware` 返回 `LocalHardwareRecommendation`，支持 `?refresh=1`。首启向导在服务启动前调用 `detect_desktop_hardware`，共用中英文推荐规则，并将用户勾选的 `runtimeProfiles` 交给后端队列。
- `GET /api/v1/local-inference/runtimes` 返回 `InferenceRuntimeSettingsView`。本机 `PUT /api/v1/local-inference/settings` 保存 `selectedProfiles` 和 `executionPreference`，`POST /api/v1/local-inference/runtimes/:profile/install` 按 profile 去重入队，`DELETE /api/v1/local-inference/runtimes/:profile` 卸载对应环境。Whisper 加速模型通过 `POST /api/v1/local-inference/models/:modelId/:format/install` 显式下载。模型由各 slot 共用，按环境卸载时可以继续供其他 slot 使用。
- 听写转写、英文对齐和字幕 OCR 可返回 `InferenceDiagnostics`。任务详情展示实际环境、设备、执行后端及回退原因。Windows 实机数据、路由选择依据与限制见 [端侧实测](EDGE_INFERENCE_BENCHMARKS.md)。Playwright 覆盖镜像持久化、同时选择多个环境、设备偏好、向导队列与双语布局。

## FE-63 模型服务和 MinerU 密钥保留（已实现）

- `PATCH /api/v1/settings/providers/:id` 与 `PUT /api/v1/settings/document-parser` 对密钥去除首尾空格和换行。空值与省略字段保留已存密钥，`clearApiKey: true` 显式清除。模型连通性、目录拉取与 MinerU 测试接口只读取配置。MinerU 测试允许带本次未保存的凭据。
- `GET /api/v1/settings/models` 通过 `keyConfigured` 表示保存状态。服务商对话框等待保存完成后测试或拉取，保留已输入的掩码值。再次打开时可直接查看保存状态并更换或清除密钥。
- Vitest 验证回环鉴权、空值 PATCH、失败测试、MinerU 和 Windows 原子替换失败后的重试。Playwright 验证对话框保存、测试、目录拉取、重开、预设切换和显式清除。

## FE-64 处理任务队列与失败详情（已实现）

- `GET /api/v1/jobs` 和 `GET /api/v1/jobs/:id?view=summary` 返回精简的任务状态、阶段、计量、时间和一行错误。详情 `GET /api/v1/jobs/:id` 通过 `TaskFailureDetails` 提供 `code`、`stage`、`message`、`at` 及执行器可用的 `cause`、`stderr`、`stack`。工作进程保存脱敏后的详情，旧任务也在返回时脱敏。
- `DELETE /api/v1/jobs/completed` 清除已成功的用户任务记录。队列显示运行、排队、失败、已完成、已停止和待操作的分组，失败记录可打开详细诊断、复制和从检查点重试。
- Vitest 覆盖运行失败的保存、历史兼容、从检查点重试和密钥脱敏。Playwright 覆盖失败分组、详细字段、复制、速度、取消与清除操作。

## FE-65 链接渠道、导入规则与依赖状态（14C，已实现）

- `GET /imports/channels` 返回稳定渠道标识；`POST /imports/detect` 根据网址或 B 站 BV/AV 号返回标准网址、渠道和匹配规则。接受 B 站视频及 b23.tv 分享，YouTube watch、Shorts、短网址和直播链接，也识别播客/RSS、媒体直链和可读原文文件。
- `POST /imports/preview` 与 `POST /imports/url` 接受 `importRuleId`、内容类型、语言和解析参数。普通无媒体 HTML 页面不再提供链接导入预览；直接原文、配套原文、媒体页面和订阅保留入口。RSS/Atom 预览列出可选音频集和配套原文链接，导入以选定集为准，默认第一集。视频预览读取元数据，提交后才下载媒体。
- `GET /import-rules?q=…` 提供搜索，`POST /import-rules` 创建规则，`PUT /import-rules/:id` 可使用 `expectedVersion` 防止覆盖。启停、复制、恢复内置项和删除自定义项分别使用 `PATCH /import-rules/:id`、`POST /import-rules/:id/duplicate`、`POST /import-rules/:id/reset` 和 `DELETE /import-rules/:id`。复制可提交当前界面语言的名称与说明。内置规则可启停、复制或恢复，规则与启停状态随 SQLite 备份保存。
- 自动匹配按渠道、主机和扩展名选择规则，结构化考试材料还能使用路径中的套题与音轨。提交值覆盖规则默认。视频字幕选择、画面准备和文稿分句、说话人、时间轴及双语处理使用生效参数。文档 OCR 通过独立入口显式启动。URL 导入可指定目标合集。
- `GET /components/capabilities` 返回视频导入、本地媒体、画面字幕 OCR、本地 ASR、英文 CTC、PDF/EPUB 文字提取、文档 OCR 和文档导出的状态、所需组件、下载量、安装任务及设置入口。视频工具区分 yt-dlp 和 FFmpeg/FFprobe。状态请求只检查已有组件及服务配置。
- 使用临时 SQLite 和模拟网络验证规则 CRUD、重开后的持久性、BV/AV 与 YouTube 链接、直接原文、普通 HTML 预览限制、播客选集及配套原文、依赖缺失和安装状态。规则、URL、依赖和服务器相关测试均通过。

## FE-66 合集与导入归属（14C，已实现）

- `/collections` 和 `/collections/:id` 为合集列表和详情。旧 `/bookshelves` 路由继续读取原有 ID。合集返回 `category` 和 `cover`，已有记录按旧 `kind` 映射。新建与编辑接收 JSON 生成封面参数，或 multipart 的 `collection` 与经校验的 `cover` 图片。封面引用随 SQLite 备份保存。
- `/imports/local`、`/imports/url`、`/imports/ocr` 与 `/sources/:id/import` 接收 `collectionId`。空值表示独立材料。创建材料时同一事务写入归属，首次发布固定练习版本。Vitest 验证旧分类读取、封面备份恢复、提交失败时回滚和练习固定。Playwright 验证分类筛选、即时封面预览、上传及快速建合集后保留导入表单。

## FE-67 版本字幕导出（14C，已实现）

- `GET /revisions/:id/subtitle-export/:format` 返回可导出句数、待翻译句段、翻译配置状态与头四个可用字幕的 SRT 预览。`/revisions/:id/subtitle-export/:format/:encoding/download` 下载同一已保存版本的 SRT。模式为 `source`、`translation`、`bilingual-en-zh`、`bilingual-zh-en`，编码为 `utf8` 或 `utf8-bom`。
- 沉浸式播放器、校对工具栏和版本概览共用导出弹窗。用户显式点击后，现有任务机制只补齐缺失译文，保存后下载。Vitest 与 Playwright 验证时间码、空句处理、字节、译文顺序、无服务时的配置跳转和模拟翻译任务。

## FE-68 学习日历与当日明细（14D，已实现）

- `GET /api/v1/study-calendar/month?month=YYYY-MM&timeZone=…` 返回 `StudyCalendarMonth`。`GET /api/v1/study-calendar/day?date=YYYY-MM-DD&timeZone=…` 返回 `StudyCalendarDay`，包括听写会话及当天提交的空格、复习尝试与评分、错误观察、后续答对证据，以及计划任务的安排和完成。日期格式和 IANA 时区由接口验证。
- 首页和每日计划共用 Studio 日历入口及明细视图。活动日提供可读计数，支持键盘移到相邻日期并打开对应记录。SQLite 集成测试覆盖跨午夜、夏令时、答题与评分分日、无效记录过滤、跨计划完成去重和历史索引重建。

## FE-69 今日计划与学习量偏好（14D，已实现）

- `GET /api/v1/daily-plan/today` 首次访问时按学习者本地日期创建计划。`PATCH /api/v1/daily-plan/settings` 按 `expectedVersion` 保存 `workloadPreset`、`dailyReviewCount`、`dailyDictationCount`、`prioritizeOverdueErrors` 及原有时长、合集和复习范围字段。计划刷新用设置版本重排未开始任务，继续保留已有进度。
- `POST /api/v1/daily-plan/today/tasks/:taskId/start` 在事务内启动或继续该任务的会话。计划和常规学习偏好均提供自动保存的 Studio 控件。Vitest 覆盖旧数据读取、跨午夜、频错排序、并发生成与开始、备份恢复期间的写入保护和重排保留进度。

## FE-70 自定义快捷键（14D，已实现）

- `GET` 和 `PUT /api/v1/settings/shortcuts` 读取或保存 `ShortcutOverrides`。每个动作可以覆盖默认按键，`null` 表示解绑。服务端校验按键和作用域冲突。覆盖项存于 SQLite，并随备份还原。
- `/settings#shortcuts` 提供录制、冲突替换、单项恢复和全部恢复。校对、挖空、听写、复习、播放和全局导航的事件从同一套配置匹配。Vitest 覆盖解析、冲突、输入保护、跨重启持久化和真实备份恢复。

## FE-71 听写草稿保留跳过状态（14E，已实现）

- `GET /api/v1/sessions/:id` 的 `SessionDraft` 和 `PATCH /api/v1/sessions/:id/draft` 的 `SaveSessionDraftInput` 增加可选的 `skippedBlankIds`。省略保留仍有效的草稿跳过项，空数组清除。后端去重并移除已提交、超出练习范围或已有答案的项。单元提交沿用原有 `POST /api/v1/sessions/:id/submit` 的 `skippedBlankIds`。
- 配置的跳过快捷键把空格标为「已跳过」并前进，填写后清除该标记。离线和 SQLite 草稿都带上该状态，刷新可恢复。成绩和错词详情区分「已跳过」和「留空」。Vitest 与 Chromium 回归分别验证 `skipped`、`empty` 各计一次错空，以及首次作答和判分的保留。

## FE-72 关于与版本更新（Phase 16，本地已实现）

- `GET /api/v1/health` 返回运行程序的 `version`。`GET /api/v1/updates`、`POST /api/v1/updates/check`、`PUT /api/v1/updates/preferences` 服务 Web 版。公共契约见 `packages/contracts/src/updates.ts` 的 `UpdateStatus`、`UpdatePreferences`、`manifestSchema` 和 `pointerSchema`。
- 桌面前端通过 `app_update` 访问当前窗口及服务端口绑定的原生命令。安装版在显式请求后下载并校验 NSIS，便携调试版可查看说明、跳过版本或延后提醒。自托管页面提供 Web 部署包和升级步骤。
- `/settings#updates` 支持中英文、六套调色板、键盘及窄屏。回环发布夹具驱动下载、取消、损坏拒绝及重试。Playwright 用记录器验证安装交接，Rust 测试验证注册路径、文件锁、最终摘要和安装器参数。
