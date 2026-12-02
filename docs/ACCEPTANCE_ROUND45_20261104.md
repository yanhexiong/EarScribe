# 第45轮：原文与译文独立来源

日期：2026-11-04。基线11a3221。本轮仅后端、共享契约和文档；未修改Web/e2e，未操作4402或真实数据/密钥文件，无数据库schema变化，无云端模型调用。

## 行为与契约

- 新增translation_import任务及`POST /revisions/:id/translations/import`，读取字幕文件、精确平台轨或视频画面的中文层，不改英文原文。GET材料译文能力接口不访问平台。
- 按最大正时间交集映射，平局取较早句；同句cue按时间和原输入顺序连接。无时间、元数据和排除句跳过。输出分别报告填入、替换、覆盖策略保留、并发冲突、缺cue及未匹配cue。
- 导入冻结目标修订与译文版本。原文版本变化则不写；译文在采集期间被修改则逐句跳过并计冲突。保存与成功检查点同一事务，取消/租约检查在提交前执行，重试复用已提交结果。
- 原文获取任务支持附加translation步骤；原文已提交后附加步骤失败，原文仍在、任务needs_review且有中文说明。获取结果checkpoint避免续跑重复生成原文。
- 新修订默认按时间继承user/subtitle译文，边界或原文变化需复核；model仅在原文相同时保留。keepTranslations=false退出继承，旧修订行始终保留。合并含人工译文时继续按user保护；原先待复核状态不会被继承意外清除。
- 来源origin可记录字幕文件名、平台轨、画面OCR、模型名和手动编辑；旧行缺origin仍按source显示。自动保存修改嵌入译文时递增译文版本，避免独立导入使用失效快照。
- 完整请求、响应、来源联合类型、覆盖策略和前端刷新要求见[FE-55](FRONTEND_BACKEND_HANDOFF.md#fe-55-原文和译文独立获取第45轮后端完成)。

## 接入范围与边界

已有后台获取入口包括local_transcribe、align（含云端转写）、subtitle_ocr、process_text、local_import、url_import、source_import、ocr_import。source_refresh只刷新目录而不生成修订；transcribe_excerpt只生成预览，应用为修订时才可附加导入。

同步创建材料、粘贴修订、上传/补充字幕接口保留原来的短请求：先提交原文，并在同一事务排入独立译文任务，返回translationJobId。它们不为等待OCR而升级为长HTTP请求；与已有后台源任务的同任务附加步骤有所区别。独立译文任务失败可以重试，原文不回滚。

独立译文导入不增加revision.version，译文自身version递增，句子的translationNeedsReview设true。前端应刷新译文和复核状态，勿通过旧编辑器快照把新译文覆盖回去。新原文任务的译文快照是在新修订创建后、附加采集开始前取得；显式replace_all仍有权替换此前已经继承到新修订的人工译文。

平台轨需现有探测返回的原始identity，并会在下载时重新验证是否存在。仅支持共享解析器已支持的SRT/VTT/ASS，SSA不在本轮独立导入的输入范围。OCR采用按范围抽帧的16帧批次，默认不引入新的模型、识别参数或性能承诺。连续相同中文合并，空帧中断，不跨空帧粘连；中英文相差300ms的观测时间单独保留。

## 回归与证据

- 领域测试覆盖三种overwrite、最大交集/平局/多cue、模型原文变化丢弃、人工继承、旧修订保留、keepTranslations=false、待复核保留和来源优先级。
- 字幕夹具覆盖双语SRT（Yeah./对。）、纯中文VTT、双语ASS；平台下载用假命令/假fetch验证精确选择；OCR夹具覆盖中文滞后300ms、混行中文拆分和空帧中断。
- 真实HTTP注入→JobRunner→处理器注册表→SQLite集成测试验证导入结果、未匹配cue、原文及句子身份不变、来源、复核标记及成功检查点。此测试发现并修复任务内部快照字段被误传给严格来源校验器的问题。
- 模型翻译写入及手动改译用假provider验证model/user来源；不调用付费API。格式/类型、单测、Python、生产构建及浏览器结果记录在外置`~/claude-scratch/round45/`。

## 最终验证

收尾结果见本节完成后记录的`~/claude-scratch/round45/final-validation.json`，逐提交check的精确tree见`commit-verification.json`。构建和全量Playwright仅在隔离镜像运行，端口4319；根dist保持不动。

旧回归夹具中手工创建的provided修订没有时间，本轮为其补入真实对应区间，断言未改；无时间的句子按本轮规则不参与译文映射。OCR显式选较旧底稿的场景保留原有行为，改为复用统一时间映射而非旧的精确原文复制分支。

平台原生双语轨和显式transcriptUrl另外做了来源回归，分别记录caption_track和subtitle_file，避免把平台轨误显示为用户上传的caption.srt。最终浏览器运行前因此中止过一次旧版本验证（69项已通过，退出130），补丁后重新从头全量跑；不把中止的那轮当作成功记录。

### 本次实际收尾状态：等待e2e改动授权

| 检查                    | 结果                                                   |
| ----------------------- | ------------------------------------------------------ |
| 每笔代码提交check       | 7笔均通过，精确tree逐项核对                            |
| 全量Vitest              | 230个文件通过；1391项通过、2项既有跳过                 |
| Python                  | 69项通过                                               |
| 生产build               | 679bed5隔离worktree通过                                |
| 全量Playwright          | 168通过、2失败，12.1分钟，retries=0                    |
| 基线11a3221单独跑这两条 | 2通过，13.8秒                                          |
| 当前679bed5单独跑原测试 | 2通过，21.9秒；不代替全量全绿记录                      |
| 代码/构建边界           | 根与镜像SHA256相同，根dist未变，生产函数超过150行数量0 |

全量失败为material-stage-boundaries.spec.ts:67和subtitle-workflow.spec.ts:307。第一条的失败trace停在现有“确认完成校对”对话框，模拟的publish失败请求未发出；第二条等待保存toast，实际PATCH已200且保存时间正确。两条在基线和当前代码隔离运行都通过，确认存在时序敏感性，不能据单独通过把全量结果写成全绿，也不能据此断言本轮没有任何影响。

已准备只改上述两处测试的`~/claude-scratch/round45/e2e-autosave-compat.patch`：处理现有确认步骤；将瞬时toast等待改为落盘时间65,550ms的断言。根据Round45“ask before touching tests/e2e beyond fixtures”要求，已请求授权，尚未应用。尚未取得最终全量全绿，因此本轮验收未完成。无Web/e2e仓库改动、无4402部署。详细trace、失败截图、两份隔离对照日志均在round45目录。
