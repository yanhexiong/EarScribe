# 第37轮：按功能选择模型与证据挖空修正

基线 `504bd84`。本轮只改后端、共享契约、纯函数和文档；没有修改 Web、数据库 schema（仍为6）、503协议或 OCR/ASR 模型。没有读取真实 secrets、调用云端服务、写入用户真实数据目录或操作4402及他方worktree。构建与浏览器全量验证只在scratch隔离worktree进行。

## P1：配置、协议与调用点

- `packages/contracts/src/model-settings.ts` 定义 v2 服务商、模型能力、功能分配、公开设置 DTO。运行时分成连接类型、配置解析/功能解析、文件持久化三个模块；新文件均不超过600行。
- v1读取只转换内存，保留文字/语音各自的地址、模型、密钥和独立协议；文字五个功能仍指向旧文字模型，MinerU仍独立。空模型转换为未分配，保留旧连接，兼容旧设置页。损坏文件读取不覆盖原件，保存拒绝覆盖不可安全解析的文件。
- 只在新接口明确保存时写v2。写前将v1原始字节备份到`secrets.v1.json`，0600、已存在不覆盖；新配置通过独占临时文件、fsync、rename原子发布，失败清理临时文件并保留原配置。旧`PATCH /settings`在v1上仍写v1，在v2上保留其他服务商及分配，仅兼容一轮。
- 回归检查读取、解析、构造文字/语音provider前后的文件字节、mtime、inode及目录项；没有产生备份或临时文件。首次保存、已有备份不覆盖、备份路径失败、rename故障、部分旧字段、重复读取、空模型和跨服务商密钥回显均有测试。没有对真实secrets执行验证。
- 三种文字协议都实现`TextProvider`，支持结构化输出和图片，并用本地zod按请求schema校验。Chat可选`json_schema`、`json_object`、`prompt`；Responses用`text.format`；Messages强制工具调用。超时、取消、重试标记、retry-after和请求id使用相同ProviderError语义。所有测试使用本地假HTTP服务/注入fetch。
- `resolveFeatureModel(dir, feature)`是模型解析入口。翻译和导出翻译使用`translation`，AI挖空用`cloze`，总结用`summary`，视觉OCR用`subtitleVision`，云转写用`speech`；可用性检查使用同一分配解析逻辑。只有MinerU和旧设置兼容投影仍使用旧槽位读取。本地识别不要求云端密钥，也不回退付费服务。
- 断点身份包含`protocol + baseURL + model`的哈希；旧键未命中时重新执行，不拒绝旧任务。测试端口仍保留可注入provider，便于不打云端验证实际功能分流。
- API响应不返回密钥。公开设置、旧槽位和可用性状态对所有已配置密钥交叉脱敏；provider不回传上游错误正文，返回数据/请求id也防止密钥回显。测试扫描设置端点成功、冲突、校验失败、连接失败等响应。

两项需前端明确的行为：`null`表示继承默认文字模型，继承模型没有vision时该功能显示不可用，不假称支持；显式分配能力不匹配会400。旧视觉OCR曾单独强制`json_object`，现在遵守所选服务商的结构化输出模式；旧迁移默认严格JSON，旧网关不支持时需在服务商设置中改成JSON模式或仅提示词。

## 接口与交接

所有路径在`/api/v1`下，成功响应沿用`{ data: ... }`封装。详细交接见`FRONTEND_BACKEND_HANDOFF.md`的FE-49。

| 方法与路径                                  | 请求与结果                                                                                                                                                 |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /settings/models`                      | 返回`ModelSettingsView`：providers无apiKey，包含keyConfigured；features保存分配，resolvedFeatures含available/inherited/实际模型/reason；documentParser独立 |
| `POST /settings/providers`                  | 添加服务商，id由服务端生成；返回完整公开设置                                                                                                               |
| `PATCH /settings/providers/:id`             | 部分更新；省略apiKey保留，空串或clearApiKey清除；移除被引用模型409，列出功能                                                                               |
| `DELETE /settings/providers/:id`            | 被直接或继承引用时409；否则删除并返回公开设置                                                                                                              |
| `POST /settings/providers/:id/models/fetch` | 返回候选models，不自动保存；默认能力text，vision/speech由用户勾选；失败200加中文手填提示                                                                   |
| `POST /settings/providers/:id/test`         | `{ model }`；返回`{ ok, durationMs, message }`。文字最小结构化请求；音频为内置1秒静音。可取消，不回显上游原文                                              |
| `PUT /settings/features`                    | `{ features: { defaultText, translation, cloze, summary, subtitleVision, speech } }`整体替换；显式能力/协议不匹配400                                       |
| `PUT /settings/document-parser`             | `{ baseURL, model, apiKey? , clearApiKey? }`保存独立文档解析服务                                                                                           |
| 旧`GET/PATCH /settings`                     | providers保留一轮，新增`providersDeprecated: true`提示迁移；旧连接测试端点保留                                                                             |

以下仅是假密钥示例：

```json
{
  "name": "示例网关",
  "protocol": "openai-chat",
  "baseURL": "https://gateway.example/v1",
  "apiKey": "sk-fake-example-only",
  "structuredOutput": "json_object",
  "models": [{ "id": "example-text", "capabilities": ["text", "vision"] }]
}
```

创建响应的`data.providers`元素：

```json
{
  "id": "provider_服务端生成的UUID",
  "name": "示例网关",
  "protocol": "openai-chat",
  "baseURL": "https://gateway.example/v1",
  "structuredOutput": "json_object",
  "keyConfigured": true,
  "models": [{ "id": "example-text", "capabilities": ["text", "vision"] }]
}
```

功能保存示例：

```json
{
  "features": {
    "defaultText": { "providerId": "provider_服务端生成的UUID", "model": "example-text" },
    "translation": null,
    "cloze": null,
    "summary": null,
    "subtitleVision": null,
    "speech": null
  }
}
```

## 协议依据

2026-11-01核对官方滚动文档，OpenAI没有固定的请求协议版本号；Messages固定发送`anthropic-version: 2026-10-21`，依据当日官方版本文档。没有调用真实服务商验证可用性。

- Chat请求：[API参考](https://developers.openai.com/api/reference/resources/chat)；[结构化输出与JSON模式](https://developers.openai.com/api/docs/guides/structured-outputs)。
- Responses：[创建响应](https://developers.openai.com/api/reference/resources/responses/methods/create)；[图片输入](https://developers.openai.com/api/docs/guides/images-vision?api-mode=responses)。
- Messages：[API参考](https://platform.claude.com/docs/en/api/messages)、[严格工具调用](https://platform.claude.com/docs/en/build-with-claude/structured-outputs)、[版本](https://platform.claude.com/docs/en/api/versioning)。
- Audio沿用已有OpenAI兼容multipart转写适配器；新测试端点发送1秒内置WAV，不下载外部音频。

## P2：时间证据、分位数与补位

`needs_review`不再等于时间不可信。当前修订有效cue中的`aligned`/`needs_review`词，只要时间存在、时长30–2000ms、与相邻有效时间不倒序，就可以参与A组。`unmatched`、无时间和过期对齐不参与；低于0.5置信度的词不参与时间类特征，仍可参与有权重上限的“发音含糊”。缺失置信度不填假值，只有合法时间时仅使用时间证据。

置信度下限是根据同一批样本低尾作出的工程筛选，不是对齐正确率校准。分布只统计有置信度且词时长合理的词，经验分位数取排序后`floor((N-1)*q)`，原始结果在`round37/confidence-distribution.json`：

| 材料      | 词数 |      低于0.5 |   P10 |   P25 |  中位 |
| --------- | ---: | -----------: | ----: | ----: | ----: |
| A完整视频 | 1761 | 244（13.9%） | .0872 | .9079 | .9746 |
| B独立视频 | 1553 |  118（7.6%） | .6910 | .9293 | .9758 |
| C本地节选 |   39 |   6（15.4%） | .2499 | .9119 | .9719 |

默认使用本材料候选pMiss的15–45、40–70、65–95百分位，按区间中心挑选，区间不够再取最近候选。`selection.model`记为`cloze-selection-v1-quantile-v1`；绝对概率区间分支保留待校准后使用。三档共用适中词频特征窗口，避免切档时同时改变候选的分数标尺。只有至少一个特征有正向贡献的候选进入证据选择；不足时由旧规则候选补足，标记“规则补位”、features为空，并继续遵守总量/相邻/每句/重复词约束。

使用第36轮完全相同的三份文稿、当前有效对齐、历史参考时间与20%比例，不调用识别模型重算。对照是直接调用两个纯函数，非默认任务替换；第三份是A的节选，并非第三条独立视频。

| 材料 | 旧/新空数 | 交集/旧组 | Jaccard | 轻松/适中/挑战平均pMiss |  补位 |
| ---- | --------: | --------: | ------: | ----------------------- | ----: |
| A    | 337 / 342 |    35.91% |  21.68% | .2155 / .2371 / .2468   | 0/342 |
| B    | 311 / 318 |    34.41% |  20.50% | .2157 / .2384 / .2521   | 0/318 |
| C    |     8 / 8 |    25.00% |  14.29% | .2039 / .2384 / .2692   |   0/8 |

适中档668个空全部有理由，补位0%。理由可重叠：读得很快633、发音含糊384、语速快225、词尾易丢144、常用词137、词形126、弱读105、较少见67、连读36、同音词33、否定15、易混词5、你以前错过4。三档均值递增，最大与最小相差A .0312、B .0364、C .0653；仍是未校准工程分数，不代表真实错答概率或新方法更好。

`~/claude-scratch/round37/cloze-offline-report.md`逐空并排列出；原始JSON和复现脚本同目录。盲测仍用种子`360202611`，每份每种方法5题，共30题：`blind-test/sheet.json`不含答案/来源，`key.json`单独保存。核验30题时间均有效，和第36轮种子相同；用户尚未盲测。

## 验证与部署

逐提交检查/完整单测及最终提交的check、完整单测、Python、隔离build/全量无重试Playwright，分别记录在外置`round37/commit-verification.json`、`root-final-checks.json`、`final-validation.json`。只有记录中的commit与最终交付SHA一致、所有退出码为0且根目录与隔离源码SHA256一致，才视为完成验证；失败记录保留，修复后对最终提交重跑全量。

部署不涉及数据库schema升级，也不需要安装新的Python依赖。部署后读取旧secrets不会写回；第一次通过新设置接口保存才生成0600旧配置备份并写v2。旧程序不理解v2，回退代码前需要用户自行将保留的v1原始备份恢复成secrets.json。前端仍需实现FE-49设置与分配界面、展示分位数模式和规则补位理由；本轮没有改动UI。
