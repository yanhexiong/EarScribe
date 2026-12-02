# 第十一轮后端验收：本地 OCR 提速、worker 内存与剩余截断

范围仅 B-10、B-04、B-06；B-05 未继续量化实验，保留第十轮门槛。未访问用户数据目录或 API 配置，真实视觉/ASR/翻译调用均为 **0**。未修改前端/UI e2e、未发布资源。

## 结论与口径

- 本地英文 OCR 使用既有 `outlined-mask-local-v2` 变化检测（0.03），不变画面复用结果，每 750 ms 至少重新取一个识别观察。保留 4 fps 全部时间戳；`recognitionAtMs` 区别复用帧和独立取样观察。双语本地引擎未经过这次英文区域实验，维持全帧处理。
- 时间共识和词投票均不把复用帧当多张独立观察。观察不足时沿用已有投票的弃权规则，不猜词。静态字幕的变化检测、词投票、断点恢复都有回归测试。
- 状态轮询和进度更新不再把整个检查点树读回 Node；SQLite 内保留检查点 JSON，复用固定预编译语句。`pnpm start/dev` 仅给 worker 设置 192 MiB V8 old-space、Linux `MALLOC_ARENA_MAX=2` / `MALLOC_TRIM_THRESHOLD_=131072`，保留显式环境覆盖。直接运行 worker 时需自行使用同样环境；server/web 不受影响。已运行的启动器不会自动取得新环境参数，下次 `pnpm dev/start` 启动时生效，本轮未重启用户服务。
- 原轨 VAD 的受限前移在调参片减少一处截断，但主片另一个已验证端点绝对误差变大，因此**没有上线边界修正**。
- 14 帧参考集最好的上部 80% 裁剪在整片产生明显退化，**没有成为默认**。放大、检测阈值和 server 识别器也未通过跨视频准入。`a` 的默认遗漏仍未解决。

本报告的主片为 BV1ceYR65ERT（590.557 s），调参片为 BV1M5miBiEQd（921.664 s）。只在调参片选参数，再报告主片。主片全任务实测、调参片逐帧识别实测与缓存帧重放分别标识，不能把缓存回放称为新识别。时间均为本机实测单次 wall time，未锁 CPU 频率；部分独立实验并行，不能推断其他客户端速度。

## B-10：关键帧与整片文本

| 视频   | 识别阶段输入帧      | OCR耗时前→后                                | 最终字幕条前→后 | 句数前→后 | 每条平均独立观察前→后 | 少于3次观察的字幕条前→后 |
| ------ | ------------------- | ------------------------------------------- | --------------- | --------- | --------------------- | ------------------------ |
| 主片   | 2363→1184（−49.9%） | 624.377→404.803 s（取帧+检测+识别，−35.2%） | 197→196         | 125→124   | 10.55→5.01            | 15→33                    |
| 调参片 | 3687→1952（−47.1%） | 791.794→374.526 s（固定裁片的纯识别）       | 336→336         | 239→242   | 9.70→4.89             | 38→75                    |

主片334.401 s为关键帧识别，70.402 s为取帧/检测。调参片基线是本轮同CPU环境新跑的3687帧全量识别，未拿旧CUDA耗时作对照。仅关键帧、保留CPU arena的中间结果是500.642 s；最终关闭arena的结果单列。调参片纯识别独立子进程未设置worker的glibc环境参数：arena开启/关闭的峰值分别628.0/589.3MiB；它不是完整worker进程树。原始采样时间点仍为2363/3687，复用不改变采样间隔。

| 冻结配对组 | 句数 | 已验证首/尾端点数 | 首/尾截断前→后 | 合并绝对误差中位/P95 ms 前→后 | MMS辅助首/尾截断前→后 | MMS辅助中位/P95 ms 前→后 | 回退 |
| ---------- | ---: | ----------------- | -------------- | ----------------------------- | --------------------- | ------------------------ | ---- |
| 主片       |  117 | 49/9              | 2/0→2/0        | 68/140→68/140                 | 10/3→10/2             | 80/920→80/900            | 0→0  |
| 调参片     |  223 | 49/8              | 4/0→4/0        | 64/132→64/132                 | 13/14→13/14           | 80/480→80/560            | 0→0  |

VAD配对指标不变；MMS辅助调参片P95 **480→560 ms退化**，不写成全指标改善。主片8组文字差异中，3组改善、4组变差、1组仅大小写；调参片13组中，2组改善、5组变差、5组等价/仍错误、1组混合。分类是逐图判断，不是全片人工WER。

关键帧中间版本曾把269–272秒字幕拆开，导致调参片旧第76句播放终点272460→270780 ms，新增MMS尾截断1句。失败测试复现后，加入仅对关键帧的短时空OCR恢复：同一视觉组≤2250ms、唯一非空候选≥3词且置信度≥.9、与紧邻前帧文字一致。真空白视觉组不会满足该条件。修复后该句终点回到272460 ms，MMS尾截断回到14；相邻两句同步重新对齐。没有把文稿多出的词静默交给语言模型补全。

变化检测核验沿用第三轮脚本 `audit-keyframe-reuse.py`。主片 65 张文字不一致帧归为 49 个候选区间，调参片 90 张归为 65 个候选区间；逐一查看原帧及被复用帧，共 269 个图块。确认漏掉字幕切换 **0 / 0**，确认最大延迟 **0 / 0 ms**。未经画面核验的 OCR 字符差异最长均为 500 ms，均属于同一可见字幕的 OCR 抖动或背景变化。限制：此法不能发现基线 OCR 自身在不同字幕画面上都返回相同文本的情况，不能宣称全片人工真值零漏检。

独立观察数统计以不同取样时间为单位，字节完全相同的图像仍可能命中既有精确缓存，不代表额外模型调用。`recognitionAtMs` 用于防止关键帧展开产生的人工多数票。平均观察帧数变少不等于每条都够：低于 3 次的条目在证据表中单列，原有低支持投票继续弃权。

完整逐条前后文本、画面核验结论和冻结参考配对索引见 `scripts/fixtures/round11-acceptance.json`。字符、标点、大小写差异均保留，不以“文本差不多”略过。部分字幕条发生拆并，不能用全片不同分母的分数充当改善；配对只取文本完全相同且时间范围对应唯一的句子。

## B-10：内存剖析

| 同一第十轮 OCR 检查点重放          | 进程树峰值 MiB | wall s |
| ---------------------------------- | -------------: | -----: |
| 原状态读写                         |          909.9 | 100.33 |
| 仅固定 SQL 语句缓存                |          904.3 |  98.00 |
| 小状态投影、SQLite 内保留检查点    |          854.7 |  60.31 |
| 再加 Linux allocator 参数          |          829.6 |  75.35 |
| 小状态投影 + 192 MiB old-space     |          802.8 |  73.75 |
| 小状态投影 + old-space + allocator |      **782.9** |  94.49 |

原状态与仅语句缓存两次重放还包含约35秒素材导入；其wall时间不能直接归因于状态改动。无导入的轻量状态/allocator对照也未证明延迟改善：受 GC/allocator 和并行实验影响，这组内存更低但 wall time 更高。采用该点以控制客户端常驻 worker 峰值；不是 CTC 推理算法提速。Linux 参数来源：[glibc allocator tunables](https://sourceware.org/glibc/manual/latest/html_node/Memory-Allocation-Tunables.html)。显式 `NODE_OPTIONS` / allocator 配置优先，设置 192 MiB 并不是进程总 RSS 上限。

原重放 Node RSS 峰值 445.4 MiB，heapUsed 201.7 MiB、heapPhysical 295.2 MiB；检查点序列化大小只有约 0.61 MiB，ArrayBuffer 峰值 2.85 MiB。轻量状态版本在 CTC 阶段 heapUsed 约 90 MiB、heapPhysical 103–105 MiB，但 Node RSS 仍约 359–360 MiB。由此能确认反复 JSON 分配与原生分配保留均有贡献；**不能把 RSS 减 heapUsed 的余额全部归因于 SQLite**。SQLite JSON 在原生代码里仍需处理，本轮没有精确拆出其原生缓存与 malloc 碎片各占多少。JPEG 帧缓冲受批量 8 帧和 64 项精确缓存限制，不能解释数百 MiB 差距。Python CTC 单独进程树约 590 MiB；完整 worker 须另外承担 Node 常驻对象。

OCR 在进入合并/对齐前已关闭子进程，不是本轮新增优化。首次空缓存量化实验任务峰值 **1547.4 MiB**（463.25 s、包含后来拒绝的裁剪候选），远高于重放峰值，B-05 仍未解决；不把“已有模型时 ≤800”写成“首次准备 ≤800”。

最终完整新任务（新material/job、无OCR检查点；使用本轮新建运行环境中已经准备好的CTC模型）完成：**526.725 s，峰值798.836 MiB**；实际CTC引擎为 `wav2vec2-base-960h-onnx-int8-v2-c9567efbe9c1`。最初真正空缓存的准备实验单独在上表说明，不将有缓存任务称为全新客户端模型下载。

| 阶段              | 旧完整关键帧任务峰值MiB（arena开启） | 最终完整任务采样峰值MiB | 最终Node RSS峰值MiB | Node heapUsed峰值MiB | Node ArrayBuffer峰值MiB |
| ----------------- | -----------------------------------: | ----------------------: | ------------------: | -------------------: | ----------------------: |
| 取帧/变化检测     |                                628.4 |                   613.4 |               254.1 |                 87.4 |                    23.8 |
| OCR识别与短暂合并 |                                978.9 |                   537.1 |               347.3 |                116.9 |                    19.6 |
| CTC               |                                826.5 |                   797.9 |               330.6 |                 85.8 |                    2.15 |

这里的worker进程树不含独立server/Vite及pnpm/tsx监视器。总峰值20ms采样时的进程拆分为 **Node 330.375 + Python 468.461 = 798.836 MiB**；阶段表采用200ms样本，不能与20ms总峰值混同。当前OCR检查点约0.862MiB。首次取帧还包括FFmpeg子进程，因此不能把取帧总峰值都算作JPEG缓存。关闭RapidOCR公开的 `enable_cpu_mem_arena` 后，29张真实参考/诊断图文本、主片2363及调参片3687个保存帧结果都与开启arena完全相同；不是换模型或修改ORT内部函数。

最终检查点重放：**170.088 s，784.734 MiB**（Node317.238 + Python467.496）。这次计时的审计入口复制了OCR帧检查点，但重新计算约70秒关键帧计划，未重新识别已保存OCR批次；后续审计入口也复制有效计划以避免这项额外成本。最终124句保存文本及播放范围全部与独立生产CTC适配器输出一致。798.8接近800目标，不保证其他硬件、更多句子和不同素材也不超出；第一次量化仍单独超标。

## B-04：六处首端截断的逐句证据

时间单位 ms；编号为第十轮文稿 **1 起始**编号。参考为冻结的 MMS 人声端点经 VAD 验证，不是新人工听写真值。后验列是适配器的句边界置信度（两端统计），不能当作逐词正确概率。查看了对应文字与原轨幅度波形，原因是证据支持的工程判断；没有声称人工试听排除呼吸/音乐等干扰。

| 视频/句 | 文本                                                                                                        | VAD参考 |    MMS | CTC首端 | 播放首端 | 播放误差 |    后验 | 重点试听 |
| ------- | ----------------------------------------------------------------------------------------------------------- | ------: | -----: | ------: | -------: | -------: | ------: | -------- |
| 主109   | And I encountered multiple instances of games that should work with Proton on Linux that just, didn't.      |  526720 | 526780 |  526900 |   526820 |     +100 | .973602 | **否**   |
| 主112   | In recent months, community development around these …（四份损坏/重复文字，完整原文见fixture）              |  534240 | 534260 |  536180 |   536100 |    +1860 | 7.51e-8 | 是       |
| 调105   | Wsl.exe.                                                                                                    |  384384 | 384440 |  384520 |   384440 |      +56 | .032296 | **否**   |
| 调117   | Like, is this, oh yeah, it's done, it loaded.                                                               |  417600 | 417520 |  417860 |   417780 |     +180 | 2.00e-5 | 是       |
| 调203   | This fantasy MMORPG still has thousands s of gamers playing it to this day.                                 |  785760 | 785720 |  786940 |   786860 |    +1100 | 1.11e-6 | 是       |
| 调235   | If you guys enjoyed this video, why not check out the time that we installed 10 gig internet at our office? |  899872 | 899940 |  900000 |   899920 |      +48 | .953940 | **否**   |

分类：短词起音/模型边界偏晚 2（主109、调235）；缩写读法及弱起音的边界疑点 1（调105）；清晰起音后仍定位偏晚 1（调117）；损坏/重复文稿关联的长偏移 2（主112、调203）。没有足够证据将任何一条归为“参考错”，也没有把所有低幅度信号解释为呼吸。调203的多余 `s` 与异常共存，不能断言它单独造成 1.1 s 的首端漂移。

局部实验：用既有**原轨** Silero VAD，最多前移 250 ms，不能早于前一句播放结束。只在调参片选择 posterior < .05、VAD 前 16 ms：调参片 4→3 首截断，改2句、已验证端点无变差。主片仍2处首截断，改2句，其中第54句误差 **+4→−16 ms**，绝对误差变大；因此未上线。把阈值放开到全部句子虽可使主片2→1、调参片4→2，但分别有2/4个已验证端点变差。完整阈值网格在fixture。调117受“不侵入前句播放范围”约束，主112/调203的长偏移也超出250 ms局部修正规则的能力。

剩余6处里 **3处已重点标记，3处未重点标记**，表中明确列出；所有自动对齐仍要求人工确认。没有为了清零而平移冻结参考或扩大整段播放余量。

## B-06：真实英文 OCR 对照

ORT 1.31 / RapidOCR 3.4.1 CPU（intra/inter 2线程），固定原图。主片11张有字幕参考共113词，调参片12张共120词；各自另有空字幕帧，总计各14帧。下表时间是14帧识别总时间、不含模型初始化；内存为各 profile 独立进程覆盖两片及额外 `a` 诊断帧的峰值。

| 参数                  | 主 WER / 漏词 | 调 WER / 漏词 | 主/调秒           | 峰值 MiB |
| --------------------- | ------------- | ------------- | ----------------- | -------: |
| 原默认 EN             | 14.16% / 0    | 10.83% / 13   | 2.786 / 2.713     |    316.3 |
| 1.5×                  | 13.27% / 0    | 13.33% / 9    | 4.422 / 4.622     |    732.2 |
| 2×                    | 23.89% / 12   | 17.50% / 13   | 6.035 / 6.103     |    666.6 |
| box=.3, unclip=1.8    | 14.16% / 0    | 10.83% / 13   | 2.771 / 2.736     |    295.9 |
| box=.2, unclip=2      | 14.16% / 0    | 10.83% / 13   | 2.724 / 2.699     |    347.2 |
| 1.5× + .3/1.8         | 13.27% / 0    | 13.33% / 9    | 4.500 / 4.674     |    630.8 |
| 已选英文区域再取上80% | **3.54% / 0** | **0.83% / 0** | **2.649 / 2.687** |    303.4 |
| PP-OCRv5 server       | 38.94% / 16   | 40.83% / 34   | 5.577 / 4.806     |    490.0 |

“漏词”是与人工参考的词级编辑距离 deletion 数；不含未在14帧参考内的51.75 s诊断例。基线已是用户选择的英文字幕区域裁剪，不是整屏 OCR；再裁剪这一列是更紧区域实验。上80%在诊断帧直接识别出 `a decent 1080p class GPU with support for hardware ray tracing,`，没有语言模型补词。参考集完整匹配主9/11→10/11，调11/12→11/12；无字幕误报保持0，2×调参片出现1次误报。

RapidOCR 3.4.1 registry 没有英文专用 v5 server 项；测试的是官方登记的 CH/多语言 server（同样只送英文区域），并不将其称为英文专用识别器，也不替换默认EN模型。公开模型来源为 RapidAI/RapidOCR ModelScope v3.4.0 的 `ch_PP-OCRv5_rec_server_infer.onnx`，模型80.66 MiB，SHA256 `e09385400eaaaef34ceff54aeb7c4f0f1fe014c27fa8b9905d4709b65746562a`。

上80%虽通过14帧准入数字，但整片候选有27/46组文本差异，全部查看了相应画面。明确退化包括主片95.75 s把背景 `Unified Memory: CPU and GPU share the same 16GB pool` 混入字幕、179 s把`and even`粘成`andeven`；调参片146.5 s删掉`not`、580.5 s混入背景标题。故拒绝该默认，保留离线实验入口；小参考集获益不能替代整片验证。

## 重现、测试与清理

- `pnpm exec tsx scripts/audit-keyframe-selection.ts --crops DIR --plan-only --max-reuse-ms 750 --output PLAN.json`：重建与生产一致的选择映射。
- `scripts/audit-local-ocr-variants.py --profile baseline --main-crops DIR --holdout-crops DIR --output REPORT.json`：八个参数组合，固定人工参考；只访问公开本地模型。
- `scripts/audit-local-keyframe-ocr.py --plan ... --frames ... --crops ... --output ... --no-refine`：真实关键帧识别并保留每个时间戳；省略 `--no-refine` 只用于被拒绝的裁剪实验。
- `scripts/audit-keyframe-reuse.py --plan ... --frames ... --reviews ... --output ...`：绑定输入hash的逐图区间核验。
- `scripts/audit-fresh-local-worker.ts` / `measure-local-worker.py`：实际JobRunner、临时数据目录，Node内存与进程树采样；`--resume-task` 为重放，`--legacy-replay` 严格要求旧OCR检查点命中，否则失败。
- `scripts/audit-vad-boundary-refinement.py --output RESULT.json`：固定第十轮参考的原轨VAD网格，不修改生产端点。
- CTC评分使用 `score-ctc-production.py` 的冻结配对模式，不传新参考。

验证：全仓 Vitest **70文件、561通过、2跳过**；`pnpm check`（含domain边界）通过；Python CTC回归 **13通过**；裁剪隔离回归 **2通过**；29张真实参考/诊断图、主片2363和调参片3687个保存OCR帧在CPU arena开/关时逐项一致。新空洞回归先失败后通过；最终124句落库文本和播放范围与独立生产适配器一致。未运行UI e2e（本轮未要求、未改UI规格），未调用用户API。

三个客户端/重放临时目录已在2026-10-19 05:11:56（Asia/Shanghai）删除并检查不存在：`/tmp/listening-round11-cold-wiuBjkR0`、`/tmp/listening-round11-replay-before`、`/tmp/listening-round11-replay-after`。审计数值、原始帧JSON和派生核验图保留于 `/tmp/listening-acceptance-round11`；删除的是本轮客户端数据、媒体副本、缓存及独立运行环境，不是历史评测参考。

完整冷准备裁剪候选、原裁剪关键帧任务、最终低内存关键帧任务均独立记录，没有只挑最快一次冒充重复均值。最终关键帧任务的OCR后处理空洞修复另经检查点重放与独立CTC重新评分。

后端契约补充见 FE-32；无需修改前端布局。数值、diff、采样与输入hash的可审计副本见 `scripts/fixtures/round11-acceptance.json`；媒体、模型、用户配置不提交。

## 最终文字差异逐组复核

完整前后字幕条也保存在fixture；“等价”不表示原有背景误识别已经正确。多条变体以换行分隔。所有组均查看了对应保存原图，删条还检查了相邻正确条是否仍保留。

| 视频/组    | 首个差异时间 ms | 原字幕条                                                                                                                                 | 最终字幕条                                                                                                             | 判断        | 画面与相邻条证据                                              |
| ---------- | --------------: | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------- |
| main/1     |           47500 | Basic I/O and-cooling,-a-six-core-AMD-CPU                                                                                                | Basic I/O and cooling, a six-core AMD CPU,                                                                             | 改善        | 移除错误连字符，图中CPU规格文字一致。                         |
| main/2     |          127750 | （无新增条；相邻条见证据）                                                                                                               | x Cyberpunk, for instance, manages around 50 to nearly 100 FPS,                                                        | 变差        | 同一Cyberpunk字幕增加一条带背景x的重复变体，旧x A变体仍在。   |
| main/3     |          179250 | （无新增条；相邻条见证据）                                                                                                               | and"even writing detailed guides that help new users                                                                   | 变差        | 同一and even字幕增加and"even变体，形成重复。                  |
| main/4     |          254750 | Remember earlier when I said the CpU and GPU were cut down?                                                                              | Remember earlier when I said the CPU and GPU were cut down?                                                            | 等价/仍错误 | 画面为CPU，CpU改为CPU；只纠正大小写，不计新增词。             |
| main/5     |          375500 | mean, there's no question the performance per dollar is there.                                                                           | mean, there's no question the performance per @ollar is there.                                                         | 变差        | 清晰的dollar误成@ollar。                                      |
| main/6     |          380000 | Ajddns JoMod dojsoop e pue ass 09$ e snjd osz=og V<br>A BC-250 plus a $60 SsD and a-doorstop.power supply                                | （无新增条；相邻条见证据）                                                                                             | 改善        | 删去翻转过场乱码和相同规格重复条，已有正确条保留。            |
| main/7     |          486250 | but there's only-so many ports on-this thing                                                                                             | but there's only-so'many ports on this thing                                                                           | 变差        | only so many之间增加错误撇号，其他连字符有减少。              |
| main/8     |          518500 | game compatibility.                                                                                                                      | （无新增条；相邻条见证据）                                                                                             | 改善        | 删去game compatibility残片，完整is game compatibility条仍在。 |
| holdout/1  |           10250 | （无新增条；相邻条见证据）                                                                                                               | id with the early excitement around communication over the information superhighwa                                     | 变差        | 已有相同裁切字幕前增加id开头的残缺重复条。                    |
| holdout/2  |           56750 | over 150, 000 households, even in the US,                                                                                                | over 150, 000 households, even in the US                                                                               | 等价/仍错误 | 词一致，仅句尾逗号差异。                                      |
| holdout/3  |           79750 | e<br>te                                                                                                                                  | （无新增条；相邻条见证据）                                                                                             | 改善        | 删除无字幕时从衣服/背景识别出的e和te。                        |
| holdout/4  |           85000 | It's a segue to our sponsor.                                                                                                             | It's a segue to our sponsor                                                                                            | 等价/仍错误 | 词一致，仅句尾句号丢失。                                      |
| holdout/5  |          108000 | （无新增条；相邻条见证据）                                                                                                               | No, no, we did not, which is why we're at James's house,<br>No, no, we did not, which is why we're at James's I house, | 变差        | James house字幕被I变体拆成三条，画面只显示一条。              |
| holdout/6  |          224250 | urly and personal life [ edit ]                                                                                                          | urly and personal life [ edit ]                                                                                        | 等价/仍错误 | 背景文字仍混入，区别只是多一空格，没有纠正背景。              |
| holdout/7  |          331000 | and so does turning off non-critical service while you're trying to browse.                                                              | :and so does turning off non-critical service while you're trying to browse.                                           | 变差        | and前新增错误冒号。                                           |
| holdout/8  |          457250 | LT                                                                                                                                       | IT                                                                                                                     | 等价/仍错误 | 背景LTT图标LT变为IT，二者均不是字幕。                         |
| holdout/9  |          765750 | and are still actively maintained like Vendetta Online.                                                                                  | andare still actively maintained like Vendetta Online.                                                                 | 变差        | and are变成andare粘词。                                       |
| holdout/10 |          804000 | I can't go like 30 seconds without like grabbing my phone or like answering an email<br>Lo I p!p jd                                      | I can't go like 30 seconds without like grabbing my phone or like answering an email.<br>Lo I p! jid                   | 混合        | 正确句新增句号；后续What did I do仍为不同乱码，没有修复。     |
| holdout/11 |          844000 | for folks stuck without their AOL lifeline to the internet?                                                                              | for folks stuck without their AoL lifeline to the internet?                                                            | 等价/仍错误 | AOL变成AoL，词本身未改变。                                    |
| holdout/12 |          875000 | as much as it pains me to say this, having just used d one of them,<br>as much as it pains me to say this, having just used one of them, | （无新增条；相邻条见证据）                                                                                             | 改善        | 去掉多余d变体与重复条，保留完整的一条。                       |
| holdout/13 |          893500 | We'll have a link down below,                                                                                                            | We'll have a-link down below,<br>and we'll I also have a link, thank God this is over, to our sponsor.                 | 变差        | 新增a-link错误连字符，also前多出I的变体导致重复字幕。         |
