# 第29轮验收：全站设计变量与单元听写走查

执行跨2026-10-31至2026-11-01。

基线：`17ca529`（包含Claude的`6e3b288`设计更新）。本轮通读且未修改`docs/DESIGN_SYSTEM.md`。三名luna_worker分别负责CSS与检查、页面走查、练习流程；主管负责审查、整合和最终验证。源码只涉及Web、设计检查及文档，不改后端性能、存储或识别模型。

## 改动与逐页结果

每页1440×900视口的改前截图由独立`before-mirror`构建基线代码生成，不用改后代码冒充改前。改后与1024/390抽查的路径、尺寸、异常见scratch下截图manifest。

| 页面            | 问题 → 改法                                                                                       | 状态                                       |
| --------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| 今日            | 字号与状态层级可辨；1062px自然文档流不是编辑器双滚动                                              | 无本页改动；继承全局变量统一               |
| 我的书架        | 卡片说明、进度与按钮可读，无截断                                                                  | 无需额外修改                               |
| 每日计划        | 空计划提示及主操作明确                                                                            | 无需额外修改                               |
| 材料库          | 四条LTT材料标题可辨、状态有文字                                                                   | 无需额外修改                               |
| 发现材料        | 标签和表单层级正常                                                                                | 无需额外修改                               |
| 错词归纳        | 已有错误文字、删除线及正确答案，不只用颜色                                                        | 保留既有行为                               |
| 复习队列        | 提交入口、播放与状态清楚                                                                          | 保留既有行为                               |
| 处理任务        | 21条真实留存任务使整页较长，但没有第二条内滚；失败有文字和图标                                    | 保留列表文档流；长历史折叠不是本轮新增需求 |
| 设置            | 可见“API Key”混用英文 → 统一“API 密钥”，不改apiKey字段                                            | 已修，独立页面提交                         |
| 导入            | 多段表单需要自然滚动，主操作可辨，无第二条滚动条                                                  | 无需额外修改                               |
| 单元听写/复盘   | 材料22px、输入16px、复盘18px不遵守15px内容字号 → 统一--text-material；复盘增加答对/答错文字和图标 | 已修，真实流程与模拟e2e验证                |
| 挖空编辑        | 高度1132px、主编辑器在第二屏；面板内API设置与顶栏重复 → 桌面一屏、内部滚动，删除重复入口          | 已修，独立页面提交                         |
| 总览            | 1054px为普通详情文档流，内容和阶段入口正常                                                        | 无需额外修改                               |
| 全局侧栏/时间轴 | 英文全大写副标题无信息；插件仍用10px和硬色值 → 删除副标题，插件从设计变量读取12px及波形语义色     | 已修                                       |

未发现问题的页面不为凑提交修改文案。只有真实修正的页面各自提交；全局palette与检查器分别作为基础提交。

## 设计变量与检查

`pnpm check`新增设计变量边界：扫描apps/web/src的CSS，只有顶层`:root`的声明可写固定值；禁止font-size中的固定px（含calc/clamp、小数/大小写/important）、十六进制颜色（含渐变和非root自定义属性）、不在4/6/10/999px中的圆角（含四角longhand和shorthand）。CSS变量、CSS-wide重置可用。注释、字符串、URL片段不误报；Unicode/转义、嵌套规则、变量名带数字与fallback均有回归。

颜色按用途归并到既有变量，而不是每个旧rgba单独造一个名字。新增17个语义变量集中在styles.css的root，原有基础palette保持，目的包括active border、focus、shadow、overlay、sidebar和媒体遮罩/波形。颜色之外的fixed rgba也已归并；Canvas不能直接读取CSS var时，通过getComputedStyle取得计算值，HTML区域使用变量。

设计规则补充提议（本轮不直接改规范）：拼接面板的直角重置仍有必要，建议明确允许`initial`或`--radius-reset`（0），与三档视觉圆角区分。检查器不放宽裸0，现有直角改用显式重置变量，避免为了过检查把直角改成圆角。浮层/字幕遮罩、波形、focus和shadow等语义变量建议补入规范表；其定义已集中并写明用途。

## 真实练习与限制

数据为`~/claude-scratch/ltt-test`只读DatabaseSync通过VACUUM INTO复制到round29/data，再复制media/documents；不读或复制secrets。改前使用C·本地LTT节选真实音频新建session：实际播放位置前进0.22s，键盘填写it's/corex、提交、显示错误分析、完成单元，无pageerror。该既有练习只有一句，不能冒称验收了下一句；改后另建使用同一真实音频的两句练习补验。

改后使用同一C音频建立两句独立练习：Alt+P后实际位置0.221s；Enter转到第二句并获得焦点，音频到1.759s；错答的“答错”文字、图标与原答删除线可见；Alt+R重听第二句到1.868s；Enter完成复盘，pageErrors=[]。材料/输入均15px。两句初次953px的高度来自多余标题/句卡留白，桌面收紧后实测document=1440×900，主提交按钮可见。最终真实操作记录放在round29/practice-after.json；e2e使用模拟API和合成媒体，不调用云服务。短夹具播放检查改为先监听playing事件再启动，不依赖2秒音频播完后的轮询窗口。

## 截图与验证证据

全部位于`~/claude-scratch/round29/`，不提交测试数据或媒体：

- `shots/before/`、`shots/after/`：今日、书架、每日计划、材料库、发现、错词、复习、任务、设置、导入、挖空、总览各一张1440×900视口图。
- `shots/practice-*-1440x900.png`：听写和复盘前后视口图。
- after截图脚本另对今日、材料库、设置在1024/390抽查；manifest记录横向宽度与pageerror。
- `delivery-checks.json`记录最终提交的check、全量Vitest、Python unittest；`final-validation.json`记录同一最终提交的隔离构建及完整Playwright。只有所有exitCode为0且commit等于交付HEAD才交付；如首次完整失败，保存证据、修复后再在新提交全量运行。
- `final-source-and-dist-verification.json`记录镜像/根源码逐文件SHA256、根dist及apps/web/dist的SHA256和mtime。构建只在scratch镜像完成。

4402及listening-4402/fe-claude worktree均未动。临时4405在截图完成后停止，4319由完整浏览器测试自动退出。不读取真实secrets，不写真实个人数据目录，不调用云ASR/LLM/OCR。

## 部署与下一步

部署最终验证JSON对应提交，在独立部署worktree构建后重启server/worker即可；无schema或Python依赖变化。下一轮候选只记录大问题，不扩大本轮范围；第22轮存储冷路径、OCR/ASR模型均未处理。

## 过程纠正与待定项

- 首次候选3deb13b的完整Playwright为143通过/1失败（8.9分钟、retries=0），证据保留round29/first-full。唯一失败为旧cloze-method-tabs测试仍在工作区内点击已按要求删除的API入口。改为断言工作区入口为0、使用全局顶栏入口；保留popup/返回后手动编辑、自动参数和快捷键全部断言。修复后在新最终提交重建并重跑完整套，不能把定向通过算作最终全绿。

- 初版checker遗漏MJS的TypeScript声明、练习e2e误用不存在的audio ARIA role，均在隔离构建中发现并修正；补准确.d.mts签名、用实际audio元素定位。checker一项诊断断言失败后补齐property/value提示，没有删除断言。
- 定向挖空用例曾把动作按钮误当作选词组的子节点，修正为真实同级DOM定位；练习短音频检查使用先监听playing再播放，避免轮询时音频已结束。均保留首次失败说明，不靠重试放过。
- 真实流程脚本一次因复盘音频选择器错误中断，修复后重走；副本中保留额外的独立测试会话，原已发布练习/修订未改。
- d352004消息误记新变量16个，主管最终逐个对比基线核验为17个（含侧栏圆点），准确清单见round29/token-audit.json。
- 大单元仍按原产品设计整页排列句子，因此需滚动；播放器与提交条保持sticky。是否改成只显示当前句需要下一轮设计，不在本轮偷偷改变学习流程。两句短单元已在900px完成全流程。
- 每页没有问题时不制造改动；普通列表页自然文档流不判为编辑器溢出。未发现需本轮遗留的阻断问题。

## 提交清单

- `887353e` style(web): remove the redundant English sidebar subtitle
- `7ae7c6e` style(web): use consistent Chinese API credential labels in settings
- `d352004` style(web): consolidate remaining colors and waveform typography into tokens
- `196b12c` fix(web): keep cloze authoring in one desktop viewport
- `2dddc46` fix(web): make dictation material and grading feedback readable
- `857f64d` test(web): enforce design tokens in the standard check command

最终验收/状态提交以final-validation.json的commit为准，最终全部检查对应同一HEAD。
