# 第十九轮验收：常驻 LTT 测试项目（2026-10-23）

## 结论与范围

本轮完成本地双语 OCR 的整片运行、保留真实错误原稿、校对副本及学习记录，构建常驻隔离项目供用户亲自查看。真实文字网关仍不可用；没有把离线结果说成视觉 API 已恢复，也没有把自动稿当作逐字无误的成稿。主要网页段落混入已修，贴字、粘连和重复等本地识别误差仍需要校对。

用户授权 Codex 修改必要的 Web 前后端、最多两次复查个人文字模型。三名 `luna_worker` 分别负责前端/工作台与浏览器操作、来源诊断/字幕清洗、学习/书架/导出/恢复；主代理负责设计、分工交接、源码审查、全文及图片复核、整合提交与最终验证。没有涉及 Windows、push 或个人数据写入。

自动化浏览器操作、视觉核图和数值范围检查不等于人耳逐句听辨、WER 或毫秒级边界验收。A 的 ready 是对保留功能测试稿的显式确认；所有自动原稿和错误证据另存，不能将这些测试记录当人工听辨真值。

## 常驻项目与启停

- 地址：<http://127.0.0.1:4402>，只绑定 `127.0.0.1`。
- 数据、脚本、报告、截图：`~/claude-scratch/ltt-test/`；日志 `app.log`、启动器 PID `app.pid`；本目录的 `README.md` 提供具体页面入口。
- 启动：`bash ~/claude-scratch/ltt-test/scripts/start.sh`。
- 停止：`bash ~/claude-scratch/ltt-test/scripts/stop.sh`。
- 重启：`bash ~/claude-scratch/ltt-test/scripts/restart.sh`。
- 改源码后先 `cd ~/listening && source ~/.nvm/nvm.sh && pnpm build`，再重启。启动脚本加载 nvm，以 `nohup setsid node scripts/start.mjs` 运行构建，设置 `LISTENING_DATA_DIR` 和 `LISTENING_PORT=4402`，等待健康检查；停止脚本核对 PID 命令/工作目录再结束该进程组。关闭终端后继续运行。
- 原4400启动器/server/worker已停止，`~/claude-scratch/ltt-1021/`未删。4317/5173未占用；全量 Playwright 使用4319；4404仅做独立恢复，验证后停止。
- 个人 `~/.local/share/listening` 未运行数据库操作、迁移或测试，未写入。仅复制 secrets.json 到新测试目录（0600）完成授权复查；隔离副本 speech/MinerU 密钥为空。密钥未写入文档、日志或提交。

| 材料/记录        | 具体入口                                                                                                                        | 实际内容与状态                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| A 主片           | `/materials/material_80dbd01a-c157-4dfa-a2e3-b0aca15f2d91`                                                                      | B站 BV1dwnM6iEHk；音频545.280秒、画面545.011秒；校对副本105个参与句均有译文，整片练习105句/218空已发布  |
| A 最终自动稿     | `/materials/material_80dbd01a-c157-4dfa-a2e3-b0aca15f2d91/edit?revision=material_revision_8d9d1b60-35dc-4e19-a95e-d51ffa61a618` | 113句/113字幕译文，保持needs_review，贴字/粘连/短重复可实际查看                                         |
| A 初始严重污染稿 | `/materials/material_80dbd01a-c157-4dfa-a2e3-b0aca15f2d91/edit?revision=material_revision_6b493b87-035b-4894-be62-5b9efd697d2b` | 258句的原始结果保留；未覆盖为“已修”                                                                     |
| A 校对副本       | `/materials/material_80dbd01a-c157-4dfa-a2e3-b0aca15f2d91/edit?revision=material_revision_16ac4950-8b22-47e0-901e-3de307f80d1e` | 113原文段，8重复/非字幕段排除，105参与，35个人工译文；通过实际UI确认/发布                               |
| B 原片尝试       | `/jobs?task=b581e211-7432-491a-b470-c84d2f4458d7`                                                                               | YouTube官方LTT GdQ5bClEgHg；登录验证限制，保留初次失败及唯一一次显式重试                                |
| B 替代片         | `/materials/material_0265dec0-7e33-4a34-92ee-310c9d586abd/edit`                                                                 | B站 BV1ceYR65ERT，“垃圾佬的超绝性价比 - 华擎AMD BC-250单板机”；音轨及画面成功，文稿待制作               |
| C 本地导入       | `/materials/material_c42fbed1-4b47-4bb9-ab46-c45a0bd3c488`                                                                      | A的28.5–39.25秒真实MP4节选+对应4句SRT；素材10.75秒、导入音频10.776秒；两空练习已完成听写/订正/错题/复习 |
| D 静音操作       | `/materials/material_fff70ca6-5818-4301-93be-0153c1f9d5dc/edit`                                                                 | C音轨人工插4秒静音，WAV+SRT，14.832秒；检出1.95–5.55秒，手调保存2.00–5.50秒skip，未发布                 |
| 书架             | `/bookshelf/shelf_1a74c8c1-9384-4834-a717-7dc1f9660191`                                                                         | “LTT C · 2026-10-23”，目录“视频片段”，保留A/C制作结果与导出                                             |
| C完整听写        | `/sessions/session_67775d39-b75e-44d6-9d4e-720fad02ea8b`                                                                        | it's首次填zzit's判错，core判对；订正、独立复习正确与首次提交分别保存                                    |

## 真实 API 与完整本地识别的测量

| 步骤                  | 请求/采样                           | 实测耗时                     | 结果和原始报告                                                                                                                            |
| --------------------- | ----------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 纯文字健康请求        | 1次/0图                             | 20.590秒                     | HTTP522；`reports/gateway-health.json`                                                                                                    |
| 设置页“测试生成”      | 1次/0图                             | 23.553秒                     | 应用HTTP502/provider_unavailable，上游522；中文说明、等待秒数、取消可见；`library-provider-proxy-check.json`                              |
| 真实视觉API六帧/整段  | 0次/0图                             | 未运行                       | 纯文字两次均522，按要求停止，不追加付费图片请求                                                                                           |
| 本地环境预检          | 旧隔离目录6张实际裁片及英文模型对照 | 双语6张3.865秒               | RapidOCR3.4.1、ORT1.23.2、Python3.13.15，仅CPU provider；不是新4402预览；`local-ocr-crop-sample.json`                                     |
| 4402真实六帧预览      | local_bilingual，6帧                | 4.111秒                      | 5帧有英文，395.133秒一帧仅中文；`local-ocr-preview.json`                                                                                  |
| 首次整片CPU OCR       | 4fps、2181个取样点                  | 30分33秒                     | job d08a2437-3038-4dd5-b494-ba1274d7aa6e；227 cues/258句/258译文，发现严重背景污染                                                        |
| 首版清洗+声学对齐重放 | 复用上述原始帧                      | 约88秒                       | job d64c2d1f-020e-4087-83f4-19345c0aa3f3，revision 0f084953…；全文复核发现仍有食谱/iCloud等污染，未发布                                   |
| 最终清洗+声学对齐重放 | 273原始batch/2181帧                 | 端到端约83秒，声学推理约71秒 | job 1fe0bd45-50c2-428a-b38a-84b220bd5c9e；174 cues/113句/113译文，25低置信、17重点试听，所有113句仍待确认；`local-ocr-final-quality.json` |

用户文字模型网关本轮合计 **2次纯文字请求、0张图片**。未调用真实ASR、MinerU或AI翻译。源站元数据/下载、截图提取和本地推理不算用户模型调用；没有根据失败请求推算账单。

六帧全宽、top=.72/bottom=1，取样31.792/122.627/213.463/304.298/395.133/485.968秒。395.133秒的英文漏读由394.750/395.750/396.000秒邻帧补回，不能把这一次预览漏帧叫整句缺失。

**83秒是复用既有真实OCR帧后的后处理/对齐耗时，不能当作整片OCR速度。** 两次重放只seed `ocr-frames-*`和来源说明，不复制旧清洗、规范化、合并、去重、subtitleOutput或修订；同一事务提交新job及273批原始帧，由正式worker执行。没有通过生产接口增加验收专用字段。当前清洗源码与worker source map精确匹配（SHA256 `631144774164fae4c09e27b34d258cc9b78a2d953e2b0c9ac9e6ff6519970114`）。

本机有RTX4090，但这套OCR环境没有CUDA provider，本轮使用CPU，没有宣称GPU运行或把旧CUDA成绩当当前速度。

## 根因、代码修复与校对边界

1. **后端已有本地引擎，Web没有入口。** 现在对话框选择api/local_english/local_bilingual，预览和整段发送相同engine，切换取消旧预览；本地缺环境给服务端安装命令，不自动回退付费API（FE-37）。
2. **背景字号与字幕接近。** 原0.7×主字幕27px门槛会放过19–23px网页字；背景又污染水平轴学习。现在从可靠双语配对学习上下关系，在至少20个取样且位置稳定时再学二维中心/字号分布；中文漏检帧使用稳定位置，缺可靠布局仍保留旧路径。支持反向英中、短口播Why?/No.、相邻碎片、无bounds/无中文等负例；不加视频字符串黑名单（FE-38）。
3. **相对中文规则单独使用仍不够。** 主代理实际读123句中间结果，发现食谱、EU价格、iCloud说明仍混入，拒绝发布。进一步加入稳定绝对布局后，整段网页正文已排除；113句的自动结果仍有短贴字、CTA、FAQ编号及重复，明确保留在R19-04。
4. **译文面板在制作中不可达。** 原面板只在总览，未完成制作却会被导回校对。现在校对页复用既有译文API，绑定已保存revision，切换修订重置，未保存原文先保存（FE-39）。
5. **来源诊断与表单。** yt-dlp显式使用运行中的Node，错误分类为中文并将脱敏原stderr仅保留内部cause；YouTube依旧要求登录验证。HTML language pattern修复/v语法；材料库清空搜索直接重置query。

A自动稿未被手工覆盖。先通过公开authoring API精确复制成独立校对副本，再由真实UI完成：13处英文修正、5处时间范围合并、8处重复/非字幕排除、35处中文人工修正。保留113原文段，105个参与段有中英文、有效范围、相邻0重叠；主代理逐字段比较计划与读回，确认未有计划外改动。保存原文会使13条已改文本的旧字幕译文失效，脚本按新ID补译文，未假装旧译文仍然适用。

修正包括非口播“Shot on iPhone 4S”、食谱CTA、EU背景碎片、420秒“pair two speakers…”、FAQ编号及三次重复、`cantalso`和`to to.monitor`等；删除/合并依据真实画面与原始时段，不补写没有可靠英文字幕的口播。原始自动稿仍保留这些问题供用户观察。`a-curation-plan.json`、`a-post-curation-*`、`a-review-manifest.json`、`shots/manual-review-evidence/`可核查；确认用于本轮功能测试，不是人耳边界或逐字准确率声明。

审计脚本初版曾按checkpoint key字典序拼帧，导致离线dry统计失真。主代理读实际生产修订发现不一致后排除该证据，修成按atMs排序；最终dry与实际worker均为174 cues/113句。报告保留错误记录，未用旧“关键词0命中”替代全文检查。

## 实际功能走查

所有持久测试数据在4402，浏览器脚本在隔离目录scripts，报告及请求/状态读回在reports，1440/390截图在shots。模型相关e2e使用page.route，不访问真实API。

| 功能                | 实际动作和结果                                                                                                                                                  | 证据/限制                                                                                                      |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 发现与链接导入      | A预览27.828秒、音轨导入35.151秒、自动video_fetch44.328秒；导入HTTP202、可离页、有步骤/任务链接                                                                  | main-import.json、main-import-*截图                                                                            |
| 第二来源            | YouTube预览13.394秒后回退/导入失败；仅真实UI重试1次，queued→running→failed约10.3秒，当前中文登录提示；B站替代预览5.554秒，导入及画面成功（video_fetch34.144秒） | ui-youtube-retry.json、second-fallback-import.json；无可用HTTP/SOCKS代理，Mihomo控制端口不是代理，未改全局配置 |
| 本地导入            | C MP4+SRT、D WAV+SRT，经真实local_import；C在长OCR期间由一次独立JobRunner执行已排队本地导入，处理约1.225秒                                                      | 上传到入库的墙钟含排队，未伪装为生产并行池；local-import.json、silence-import.json                             |
| 文档OCR             | 真实入口显示MinerU未配置和设置引导                                                                                                                              | 没有上传文档、没有调用MinerU，不能标成文档识别通过                                                             |
| 解析规则            | UI创建example.com body/h1自定义规则，经真实来源预览HTTP200、selector-rule及ruleId一致，约7.5秒                                                                  | 规则codex-round19-local-html-20261023停用保留；无造假预览结果                                                  |
| 材料库/长材料       | 搜索/空结果/清除恢复；初始258句暖缓存425ms可操作，1440/390无溢出或控制台错误                                                                                    | main-material-library-before/after、main-long-material；不是完整性能基准                                       |
| 对齐/时间轴         | C修改100ms、撤销、重做、保存；真实本地CTC3.34秒完成4/4句40词；之后按原SRT手工恢复四句范围                                                                       | ui-c-timeline-preview、ui-c-align、ui-c-transcript-confirmation；不是精确试听真值                              |
| AI转写              | speech未配置，入口禁用且有中文设置提示                                                                                                                          | 未调用真实ASR                                                                                                  |
| 逐句翻译            | C发布前存4条手工译文；A保留字幕译文并手工修35条，按revision读回                                                                                                 | source=user/subtitle可区分；AI翻译因522未跑                                                                    |
| 长静音              | C检测0区间；D -40dB/≥3000ms/padding200，检出[1950,5550]ms，手调[2000,5500]ms、version2/origin=user/skip，刷新一致                                               | ui-d-silence-review/edit/reuse；人工插入静音明确命名，未冒充原片                                               |
| 清洗规则            | C本地文字预览4→3句，只预览未保存；A几何清洗及原始证据对照                                                                                                       | 不将预览称为持久化成功                                                                                         |
| 挖空与发布          | C手动it's/core两空；A先core/HomeView两空演示，再做整片本地规则练习                                                                                              | A最终105句/218空ready，练习session已创建但未提交；生成与播放证据见下节                                         |
| 听写/错误分析       | C播放、输入、提交，zzit's错/core对，session completed；提交前不显示答案                                                                                         | library-c-workflow；完整真实学习闭环                                                                           |
| 订正                | UI将错空订正为it's，新增AttemptCorrection，原答案zzit's、wrongBlankCount=1及错误原始答案不变                                                                    | library-c-correction-check.json；订正、首次判分分别保留                                                        |
| 错题/复习/今日/计划 | 错题收藏，按learningItem关联复习卡，独立答it's完成复习，计划任务完成                                                                                            | review_card_2844ffad-ed25-4d10-9bfb-c9f5a3b073a8；原C记录保留                                                  |
| 书架/讲义           | A/C单元与不同拆分、译文、答案配置实际导出                                                                                                                       | 见下节，不把计划预览当文件导出                                                                                 |
| 任务                | OCR离页恢复、备份入队/取消/离页恢复、失败/重试；完成进度无假百分比                                                                                              | library-backup-task-check、ui-youtube-retry；保留失败历史                                                      |
| 模型/代理设置       | 脱敏配置状态；文字测试1次502/上游522、等待秒数/取消；关闭代理时禁用外部测试，本地测试返回disabled                                                               | 没有声称代理连接成功；proxy-availability.json说明无可配置端点                                                  |
| 备份恢复            | 真实备份任务约2.59秒；独立空4404 UI validate574ms、apply526ms，恢复后核对完整状态/哈希/Range                                                                    | 仅恢复临时快照，未对4402应用恢复；详见下节                                                                     |

浏览器初期本地语言pattern报错已经修复并入清单，修后复核无该错误。C与A脚本曾有选择器不匹配、保存后句ID重建导致的中断，均保存记录、定位后仅续跑未成功阶段，没有把它们写成产品故障或重复发布。D/规则/YouTube脚本已保留可复用版本；默认只读或带已有任务保护，不能盲目重复执行一次性写入脚本。

## 书架、全片练习与实际讲义

A整片练习为 `exercise_version_9e453742-95d4-4104-9e5a-3b9888557a07`，通过真实UI选择本地规则、目标比例10%，关闭AI与转写。初次自动生成104个参与句、217空；手工为短句Why?补一空后，最终为105句、218空。生成器记录的比例由12.741%变为12.800%；UI按220个隐藏词/1710个词统计约12.865%，两者分词口径不同。目标比例受逐句取整影响，不是精确10%；初次generationSettings.stats仍是217，不能拿它替代当前实际218空。

书架A条目 `shelf_entry_7bbce4dc-5b32-4b8c-833e-65de5120a3f5` 已切换为完整练习，标题“A · 全片本地规则105句”；先前两空演示也保留。A的session `session_02361ec5-97d7-43e5-ac4e-a4f4a0c5ce33` 为in_progress，105句/218空、0attempt，不把打开练习称为完成听写。实测播放时钟前进约0.99秒，音频Range206，1440/390/320无横向溢出；暖缓存创建session约96ms、渲染265ms。每日计划改为60分钟后，A约55分钟、C练习及复习各约1分钟，合计57分钟；C已完成记录保留。见 `library-a-full-plan-session-complete.json`、`library-a-playback-confirmation.json`。

A+C两套练习共106句、220空，实际创建并下载两种长讲义，归档位于 `reports/library-exports/`：

| 导出                                 | 配置                                                                           | 耗时与文件                                                                                              | 实际内容核验                                                                                                      |
| ------------------------------------ | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 80674707-3752-45ec-a936-36ed3a4dd803 | 按一级目录拆分、无中文、DOCX附录答案；重复2遍、停顿4秒、速度1，包含原音频      | 45.843秒；ZIP 24,218,873字节；SHA256 `44728b8dec29224c598f546536b9cd9375197303177a66f0a0386f555bfc2c9f` | 106个题目段落、220个空、220个唯一答案；没有106条译文；原MP3 504.320秒，处理后1431.902秒                           |
| 17c01537-ef33-42fb-b4b5-c1cdee8ff149 | 按5分钟源音频时长拆分、不跨目录；PDF中英交错、缺词挖空、单独答案；音频配置同上 | 48.297秒；ZIP 24,636,616字节；SHA256 `60874e8b542394f346f4774cad530e7c896d39ba5d6c878a160c48da82c50227` | 讲义13页/220空，答案16页/220个唯一答案，106条译文全部存在；两单元源音频249.287/255.060秒，处理后686.184/745.744秒 |

时长拆分的5分钟预算按照既有FE-02/18合同计算源音频，不包含重复和停顿；处理后超过5分钟符合该合同，不伪装为处理后的5分钟上限。DOCX用ZIP/XML、PDF用pdftotext核验实际下载文件；未调用MinerU。见 `library-a-c-export-check.json`、`library-a-c-export-content-audit.json`。

真实长导出暴露R19-13：整体任务成功，但audio/document仍running、package完成。已在12bb357修复顺序阶段收尾，补无/有翻译两条runner集成回归及mock浏览器用例。旧任务与截图保留；最终构建重启后真实C导出 `866fc3ef-6115-454a-9d01-181f8d57555f`（job `2f37a84f-1eee-4966-973b-3245cd8091dd`）约0.4秒完成、ZIP146,667字节，三个步骤均completed；报告 `library-c-export-progress-afterfix-recovered.json`，截图 `library-c-export-progress-afterfix-task.png`。

## 备份/恢复实测范围

归档 `restore-check/source-backup.zip` 为18,541,440字节，SHA256 `334e203542d31ae220765a31ceba5b0ca6319caa44855db5d7dd07d7bb4a9c62`。它标记 `interim-pre-A-repair`，生成于A最终校对及C订正之前，不是最终项目快照。

空4404恢复前API计数全0，校验valid=true（4材料/1attempt/4媒体），apply restored=true，目标自动创建安全快照。恢复后完整AppState与manifest一致：4材料/5修订/393段/384译文、1session/1attempt/1error、1复习卡/attempt/event、1计划、1书架/2目录项；当时corrections=0。4个媒体ID及文件SHA256全部一致，4个HTTP Range均206。报告 `library-restore-check.json`，截图 `library-restore-*`，4404已停止；4402记录没有被替换。

额外只读范围核对确认：备份按既有FE-01与技术设计排除videoSources/video-cache、jobs及exports。恢复后A/B画面为downloadable，本地C为upload_required，但C音频Range206、练习ready。`library-restore-scope.json`及对应截图保留。R19-12明确列出该设计限制；不能说视频画面、任务和导出文件也恢复成功。视频缓存仍保留在4402项目中。

最终项目另外通过设置页创建并下载 `reports/library-exports/final-project-backup.zip`，18,687,273字节，SHA256 `6975d0f940f71a410fbcfe7bf16308ccf1f51596c22a11ace6f91adb54327f13`。核对包含A的ready练习105句/218空与未提交session、C的完成/订正/复习、唯一错误及4个媒体资产；未恢复它，未覆盖前述interim归档。报告 `library-final-project-backup-recovered.json`。生成备份与恢复验证是两次独立事实，不把“下载最终备份”说成“最终备份已恢复”。

常驻实例已用最终构建重启。末次只读核验：健康ok/database ready，无queued/running任务；A105句/218空、session零attempt；C原答案与错空数保留，1条订正；错误总数1；自动原稿8d9d1b60…逐字段未变且仍needs_review。4400/4404连接拒绝，4402存活，secrets模式0600；app.log无异常堆栈匹配，变更及提交未匹配隔离配置中的私密凭据。见 `reports/final-state-check.json` / `project-manifest.json`。报告结束后不停止4402。

## 全量验证、失败定位与提交

最终生产代码及e2e通过以下命令：

```text
pnpm -s check
Domain dependency boundary: OK

pnpm -s test
Test Files  86 passed (86)
Tests       666 passed | 2 skipped (668)
Duration    15.70s

pnpm build && pnpm exec playwright test
109 passed (5.0m)
```

两项skip是既有文档工具/本地图像环境的可选集成测试，实际执行666项；真实本地OCR/对齐另有上述实测。构建成功，Vite仍提示单JS chunk超过500kB，属于现有分包警告，未因警告扩大本轮改造。

首轮全量107通过/1失败：bookshelf-unit在reload后立即isVisible，GET尚未渲染时错误地走“重新安排”，最终trace里实际存在“生成今日计划”。修复为等待实际互斥操作按钮，并以page.route延迟本地GET500ms覆盖加载窗口；没有加重试/扩大timeout。定向1通过（15.0秒），随后重新构建并全量108通过。之后真实长导出发现R19-13，加入顺序阶段收尾及两条runner集成测试、一个mock浏览器用例，再次完整构建后109通过；不是在同一故障条件下靠重跑通过。首轮trace/snapshot在 `reports/e2e-first-failure/`、日志 `e2e-first-full.log`；最终在 `final-build-e2e.log`。timeline-navigator四项在两轮均通过，继续沿用第18轮原子读取，未改产品时间轴逻辑。

| 提交    | 内容                                                        |
| ------- | ----------------------------------------------------------- |
| f1ee4a6 | 规范化round13验收JSON三个过期临时路径，其他对象数据一致     |
| 7b7dfa7 | yt-dlp显式Node运行时及中文来源/工具诊断                     |
| 4639fb9 | Web本地字幕引擎选择与安装提示（FE-37）                      |
| 805e480 | 本地导入语言pattern兼容Unicode sets                         |
| c5b7eb7 | 校对阶段句子译文入口、保存门控与修订隔离（FE-39）           |
| 13cac5c | 清除材料库空搜索状态                                        |
| e0f0927 | 中文来源失败/离页恢复/显式重试的mock浏览器回归              |
| 3d2bf7b | 双语字幕几何/稳定二维布局清洗、原始证据与回归（FE-38）      |
| 3ce39db | 每日计划e2e异步加载竞态修复及确定延迟验证                   |
| 12bb357 | 讲义导出顺序阶段全部收尾，有/无翻译runner回归及真实任务复验 |

仅格式化变更文件、显式stage自己的路径；未删除历史提交、未stash/reset/clean/push。Round13 fixture保留理由、完整问题表及仍未解决项见 [第十九轮问题清单](ISSUES_ROUND19_20261023.md)。原稿、外部失败现场、临时恢复样本与截图都保留供用户检查。
