# 第46轮：在挖空旁试听本句

基线7870bbe；本轮用户明确授权Codex修改本功能的Web代码。无新依赖、无API/数据库契约变化，无云端调用，不操作4402，不在根目录构建。

## 实现

- 挖空预览的每句头部，在原文序号和“调整挖空”之间加入“听本句”；手动编辑器WordClozePicker下方的预览也使用相同按钮，随当前句导航变化。左侧原播放器功能保留。
- `sentenceClip`只组合既有`playbackRange`和`carriedPlaybackRange`：当前时间仍属于保存时的范围才使用原padding，拖动后退回句子时间，不补造边距。无完整时间返回null。
- 两处视图共用`useClipPlayer`，各自使用隐藏audio，seek材料原媒体URL，不生成切片文件。rAF检查结束边界，timeupdate/ended提供回退；跨hook协调器和document捕获play事件保证互斥。迟到的play Promise不会重启旧句或暂停新句，切句、隐藏、卸载会清理监听和帧循环。
- 播放状态同时改变Play/Square图标、听本句/停止文字、aria-pressed和按钮样式；时间使用formatReviewTime及等宽数字。失败只显示一行中文alert。无媒体不显示新按钮或缺时间标签；有媒体但无完整时间显示虚线标签，提示回阶段一对齐。
- 预览标题增加不持久化的显示/隐藏答案。答案通过BlankWordSlots.children加粗显示，词数下划线不变；隐藏时维持原有无答案显示和计数。显示答案时槽宽随文字展开，普通单词不拆行；仅超出容器的极长内容允许换行。使用设计变量。

## Range验证

先运行已有服务端Range回归，通过。再在隔离测试数据和127.0.0.1:4405上发真实HTTP请求`Range: bytes=8000-9000`：

- HTTP206，Accept-Ranges为bytes；Content-Range为`bytes 8000-9000/128044`；
- Content-Length及响应体均1001字节，逐字节与原文件对应区域一致。

证据：`~/claude-scratch/round46/range-check.json`。既有路由已满足seek，不改服务器；新e2e也对真实可播放WAV验证206和中段长度。

## 测试方法与设计边界

辅助函数和真实React hook用jsdom、假媒体及可控rAF测试padding、过期padding、半定位、结束边界、切换和停止后的迟到Promise、跨hook互斥、其他媒体启动、播放失败、延后挂载和卸载。共享按钮另测无媒体、缺时间和非颜色状态提示。

新增cloze-sentence-clips.spec.ts使用importReadyMaterial的真实8秒WAV、三句文本及规则生成，不修改任何既有测试。覆盖范围显示、自然结束时paused且currentTime不超过end+150ms、换句互斥、左侧完整播放停止clip、答案开关、Alt+↓和390宽无横向溢出。

请求中的“通过API清除句子时间后仍在挖空预览看到缺时间标签”与现有阶段门禁冲突：ready/练习引用修订不可直接修改，未定位草稿不能进入第二阶段。本轮不放宽此门禁。该e2e改为用公开API在新草稿清时间，并断言仍锁在第一阶段；标签本身及无媒体隐藏在组件测试验证。这是唯一验收方法偏差。

要求截图：`~/claude-scratch/round46/preview.jpg`，1440×900视口、JPEG quality70，答案展开且第二句播放中。最终结果与逐提交check证据放在同目录final-validation.json和commit-verification.json。

## 本轮自查与修正

- 首轮浏览器夹具把三句文本用空格连接，现有文本解析按段落生成片段，实际只生成一个片段；新增测试因此失败。已将本轮新夹具改成三个段落，并加强清时间测试的三句前提和API结果断言。既有测试未修改。
- 截图自查发现显示答案后固定槽宽把children、crossed等普通单词拆成两行。已修正展开宽度，并在新e2e中验证单词只有一个行内片段，答案显示时390宽仍无横向溢出。
- 隐藏audio预加载已经失败时，首次点击需要重新load，而不能等不会再到来的metadata事件。已补重试和重复失败后的恢复回归。

## 文件与提交边界

- `lib/sentence-clip.ts`与`lib/use-clip-player.ts`分别负责范围计算与播放生命周期；对应单测使用假媒体/rAF。
- `components/sentence-clip-button.tsx/css`共用按钮、缺时间标签和错误样式，并补按钮测试；`material-cloze-preview.tsx`与`material-cloze-editor.tsx`只接入状态和控件。
- `material-cloze-text.tsx/css`通过既有BlankWordSlots渲染答案；`materials.tsx`仅增加传入媒体URL的一行。新增e2e全部在本轮新spec中；既有spec、API、数据库、依赖均不改。
- 每笔代码提交在精确暂存tree的隔离副本里运行check，并核对tree与提交一致。核对记录：`~/claude-scratch/round46/commit-verification.json`。

## 第46轮原始验证（46b修复前）

- 每笔check：6笔代码提交均通过精确tree的`pnpm -s check`，四项边界检查全过。文档提交另行核对相同流程。
- 最终功能代码`c9a188d`全量单测：`Test Files 236 passed (236)`，`Tests 1422 passed | 2 skipped (1424)`，24.63s。Python未运行，本轮没有Python改动且本轮Done清单未要求。
- 修改过的13个代码/测试文件Prettier检查通过，`git diff --check`通过。
- 隔离worktree的`pnpm -s build`退出0；根目录不构建。源码SHA256与根目录一致，根dist与轮次开始时的全部文件哈希一致。
- 新增浏览器spec最终单独运行：6/6通过；既有cloze-generation-preview.spec.ts四项在首轮定向运行和全量中均通过，断言未改。
- 全量Playwright（4319、1 worker、retries=0）：**186 passed / 2 failed，11.5m，未达到最终全量全绿要求**。新增6项均通过。
- 失败spec单独复跑：2 passed / 2 failed，22.0s；基线7870bbe单独构建后运行相同spec同样2失败。不是以单跑通过掩盖全量失败。

| 既有失败                                 | 原因与证据                                                                                          | 本轮处置                                               |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| round19-ocr-evidence.spec.ts:157         | 要求展开OCR详情前读取0次；7870bbe的AcquiredTranslationDetails在任务完成后自动useTaskDetail，实际1次 | 保留原断言及业务代码，已请求额外授权或由Claude处理基线 |
| round23-transcript-workspace.spec.ts:100 | dialog.locator('details')同时命中FE-55新增的译文区和原高级设置，strict mode violation               | 不改既有测试；单行定位补丁仅备在scratch供审查          |

三次运行的日志、截图和trace：`round46/playwright-full.log`、`playwright-existing-alone.log`、`playwright-baseline-existing.log`及`failures-full-1/`、`failures-existing-alone/`、`baseline-validation/test-results/`。ASR定位提案为`round46/existing-asr-selector-proposal.patch`，未应用。

以上为0f56174交付时的历史状态。第46b轮获授权后的修复与最终结果见下节。第46轮本身未部署4402，无新增API、契约、依赖、schema或部署步骤。

## 第46b轮：摘要回归、视觉修整与hook收尾

从0f56174开始；用户授权修改两条FE-55既有e2e和ASR高级设置的单行选择器，其他既有测试不动。原round19-ocr-evidence.spec.ts逐字未改，包括展开前`expect(taskDetailReads).toBe(0)`。用户已接受保留缺时间句子的阶段门禁及组件测试验收方式。

### 横幅不再读取任务详情

- 契约白名单新增8个非负整数计数及translationImportError（写入最多500字符），完整字段和示例见FE-55。storage编码/解码及runtime摘要解码覆盖新字段；新字段的负数/非标量/非整数丢弃，其他既有字段校验不变。
- summarizeAcquiredTranslationOutput从嵌套translationCarryover/translationImport推导顶层字段，只在job-executor完成source job输出时运行。local_transcribe是本地ASR，align的transcribe路径是云端ASR，subtitle_ocr是画面OCR；其他source job也走相同出口。OCR的subtitleOutput检查点保持原始输出，恢复后仍经过同一最终出口，不另写一套投影。
- 失败只投影错误及有效继承数量，清掉先前投影的导入计数，避免续跑残留零或旧成功结果；保留原有嵌套对象供导入对话框/任务详情按需读取。测试覆盖成功、失败、重复投影、检查点恢复及本地/云端/OCR来源。
- AcquiredTranslationDetails删除useTaskDetail，只读TaskSummary.outputSummary.fields。旧任务缺字段就不显示额外结果、不补读详情。readAcquiredTranslation/acquiredTranslationSummary同步改成标量计数；未匹配字幕仍显示数量并提示去“导入译文”查看。
- 两条授权FE-55 e2e保留原可见文字断言，改用平坦字段并增加完整详情读取次数为0；OCR例另验证未匹配字幕数量。ASR旧测试只把details定位改为details.speech-step__advanced。

### UI与3d根因

- 句子编号与试听按钮放进同一左侧组，调整挖空留在右侧；空闲状态使用outline。范围12px、400字重，低于主动作文字层级，继续使用设计变量。
- 原截图抓到了颜色过渡中间态：全局.button的background/color过渡为160ms。实测正常播放时disabled=false、opacity=1；点击后的文字rgb(61,103,91)、背景rgb(233,238,237)，过渡完成后变为白字rgb(255,255,255)、背景rgb(39,86,73)，对比度8.3546:1。不是该次量测中disabled导致的洗白。e2e通过getAnimations等待颜色过渡结束后断言enabled及对比度>=4.5，再截图。
- busy或stageChangeBusy可因重新生成/阶段操作变为true，既有按钮禁用逻辑仍会生效；播放本身不设置busy。全局disabled透明度是0.55，但本次正常播放测得始终1。未改全局按钮色板或禁用规则。
- 390截图还需等待既有侧栏200ms收起过渡，避免截到半个侧栏。只调整本轮新e2e的截图等待，不改侧栏代码。
- 截图重拍至round46/preview.jpg（1440×900、答案显示、稳定播放态、JPEG70）和round46/preview-390.jpg（390×844、JPEG70），检查横向溢出。

### hook简化与必要例外

use-clip-player.ts由251降至213行（含新增说明注释）。删除七字段stopClipSession对象和useClipDocumentCoordination机械提取；元数据监听移除只在active.cleanup中处理；hook和编辑器均不再在渲染期写stop ref，编辑器effects直接使用稳定stop。

保留activeClipStops是经过失败回归验证的例外：A、B两个hook都等metadata，B后发；尚未播放的元素没有可依赖的同步pause事件。只靠原生play事件时，A的迟到metadata会重新play并取消B。只在隔离测试副本删除集合，新增回归明确失败（A.play被调用1次），恢复后11项hook测试通过；另补media URL改变时停止的测试。红/绿证据在round46b/hook-without-set-red.log及hook-unit.log。集合处理尚未产生play事件的请求，document捕获监听处理页面上其他媒体的真实play事件，不能用后者代替前者。

### 第46b轮最终验证

最终功能代码4e18e18，在隔离worktree `~/claude-scratch/round46b/validation-final`构建、测试，4319端口、1 worker、retries=0。原round19-ocr-evidence.spec.ts SHA256与0f56174逐字一致。

| 检查               | 原文摘要 / 结果                                                                        |
| ------------------ | -------------------------------------------------------------------------------------- |
| 每笔提交check      | 所有提交均在精确暂存tree运行pnpm -s check后提交，四项边界检查通过                      |
| 全量单元测试       | Test Files 236 passed (236)；Tests 1440 passed &#124; 2 skipped (1442)，24.90s，退出0  |
| 隔离构建           | pnpm -s build退出0，Vite与server/worker打包成功                                        |
| 定向浏览器回归     | 10 passed (42.1s)，含原OCR/ASR失败与两条FE-55零详情读取；最终截图用例另1 passed (9.7s) |
| 最终全量Playwright | **188 passed (11.7m)，退出码0**                                                        |
| 全量JSON统计       | expected=188，unexpected=0，skipped=0，flaky=0；重试0                                  |
| 格式               | 22个改动代码/测试文件Prettier检查通过；文档仅格式化修改路径，git diff --check通过      |
| 一致性             | 根目录与隔离目录源码SHA256相同，根dist全部文件哈希与轮次开始一致                       |

两处第46轮全量阻断均已修复，本轮没有修改或降低原OCR按需读取断言。新增试听6项、既有挖空预览4项和完整188项均在最终功能代码上通过。没有新的云端调用、数据库schema、依赖或迁移。Python未运行，本轮未修改Python且Done清单未要求。

机器记录与日志：`~/claude-scratch/round46b/final-validation.json`、`commit-verification.json`、`playwright-full.json`、`playwright-full.log`、`unit-final-commit.log`、`build-final.log`。原46轮失败记录保留，不用后续成功覆盖历史。

部署候选为本轮最后的文档提交（代码与4e18e18一致）。无需额外迁移或环境安装；由Claude审查后按常规部署，Codex未操作4402。无待处理的功能问题；唯一保留项是已获接受的阶段门禁验收方式和有失败回归证明的pending-metadata协调集合。
