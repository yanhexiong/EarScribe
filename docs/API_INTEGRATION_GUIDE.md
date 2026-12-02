# API 接入教程

适用于听写间的多服务商与按功能分配设置。先添加服务商并确认模型能力，再一键应用或按功能选择。服务商的不同模型可能支持不同接口，请以其模型目录为准。

[打开模型设置](/settings#models) · [查看任务](/jobs) · [下载本教程 Markdown](/api/v1/help/providers.md)

## 1. 先确定你要用哪个 API

| 想做什么                                    | 设置中的位置                   | 应用实际使用的接口                      | 必须具备的能力                                       |
| ------------------------------------------- | ------------------------------ | --------------------------------------- | ---------------------------------------------------- |
| AI 挖空、句子翻译、学习总结                 | 按功能分配，可沿用默认文字模型 | Chat Completions、Responses 或 Messages | 文字输入与可校验的结构化输出                         |
| 从视频画面识别英文字幕                      | 画面字幕识别                   | Chat Completions、Responses 或 Messages | 视觉模型、多张 JPEG 图像与结构化输出                 |
| 听音频生成英文文字                          | 云端语音转写                   | `POST /audio/transcriptions`            | multipart 文件、转写 JSON，词时间戳可选              |
| 从扫描 PDF、图片、Word、PowerPoint 提取文稿 | 文档解析 · MinerU              | MinerU v4                               | 异步任务、文件签名上传或公开 URL、状态轮询、ZIP 结果 |

每家服务商可保存多个模型。先勾选模型实际支持的「文字」「图片」或「语音」。服务商卡片上的「一键应用」会选用该服务商匹配的默认文字、画面字幕或云端语音模型。翻译、挖空与总结的独立分配会保留，也可继续沿用默认文字模型。按功能分配支持独立选择，允许沿用默认的功能还可以选择「不使用」。

以下功能不需要购买模型 API：规则挖空、键盘听写与判分、词典拼写候选、网页规则解析、已有字幕导入、视频下载、手动时间校对。自动判分和日常复习不会顺带调用大模型。FFmpeg 取帧、音视频处理和可选的本地声学对齐属于独立本地工具。

## 2. 支持哪些 provider

「添加服务商」提供 OpenAI、Claude、Gemini、DeepSeek、阿里云百炼、硅基流动、OpenRouter、Ollama、自定义网关和语音服务预设。一个服务商保存同一账户的 Base URL 和 API 密钥。默认协议用于拉取模型目录和新建模型，每个模型可以单独调整传输协议、能力和 Chat Completions 的结构化输出方式。Ollama 等本机回环 Chat Completions 模型允许留空密钥。

| Provider / 服务类型                | 地址示例                                                                                     | 接入范围与标准                                                                                                                                                                                                        |
| ---------------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenAI API                         | `https://api.openai.com/v1`                                                                  | 按模型支持情况选择 Chat Completions、Responses 或 Audio Transcriptions。 [官方 Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)                  |
| Anthropic Claude                   | `https://api.anthropic.com`                                                                  | 选择 Messages，应用使用 `/v1/messages`。                                                                                                                                                                              |
| Google Gemini 的 OpenAI 兼容入口   | `https://generativelanguage.googleapis.com/v1beta/openai`                                    | 条件接入文字/视觉。使用兼容入口，不填原生 `generateContent` 地址；所选模型需满足本教程的响应格式与多图要求。[官方兼容指南](https://ai.google.dev/gemini-api/docs/openai)                                              |
| 阿里云百炼 / DashScope 兼容入口    | 复制对应地域控制台的 OpenAI-compatible base URL                                              | 条件接入文字/视觉；纯文字模型不能识别图片，视觉模型也需核对结构化输出能力。地域地址、密钥与模型权限必须匹配。[官方兼容指南](https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope) |
| DeepSeek API                       | `https://api.deepseek.com`                                                                   | Chat Completions，可使用 JSON 模式。视觉需核对具体模型的图片支持。 [JSON 文档](https://api-docs.deepseek.com/guides/json_mode/)                                                                                       |
| 硅基流动、OpenRouter、本机 Ollama  | `https://api.siliconflow.cn/v1`、`https://openrouter.ai/api/v1`、`http://127.0.0.1:11434/v1` | 选择 Chat Completions，用模型目录或本机已拉取的模型核对 ID 与能力。                                                                                                                                                   |
| 第三方网关、聚合服务、自建推理服务 | 例如 `https://gateway.example.com/v1`                                                        | 满足本文请求/响应标准即可配置。需透传图片、结构化输出字段或转写文件；只有普通聊天兼容声明不够。此示例域名不能实际调用。                                                                                               |
| OpenAI-compatible ASR 服务         | 服务商提供的转写 base URL                                                                    | 须提供 multipart `/audio/transcriptions`，不能用聊天音频、WebSocket 或实时语音接口代替。独立 `/models` 仅影响设置页连接测试。                                                                                         |
| MinerU 云端 v4                     | `https://mineru.net/api/v4`                                                                  | 内置文档解析适配器，支持 `vlm` 与 `pipeline`；不是字幕视觉 API，也不是 ASR。[官方文档](https://mineru.net/doc/docs/index_en/)                                                                                         |
| 自建 MinerU                        | 部署方提供的 API 根地址                                                                      | 只有完整实现云端 v4 的任务、签名上传、轮询及结果协议才可直接接入；仅提供本地 `/file_parse` 一类接口的服务不能只换地址使用。                                                                                           |

同一个硅基流动账户可以用 Chat Completions 请求文字模型 `deepseek-ai/DeepSeek-V3` 和多模态模型 `Qwen/Qwen2.5-VL-72B-Instruct`，用 Audio Transcriptions 请求语音模型 `FunAudioLLM/SenseVoiceSmall`。OpenAI 的同一条配置也可混用 Chat Completions、Responses 与 Audio Transcriptions。百炼等使用统一网关的服务商可按实际兼容端点设置。若模型需要不同的 Base URL 或密钥，请单独添加服务商记录。 [硅基流动模型目录](https://siliconflow.readme.io/reference/retrieve-a-list-of-models) [OpenAI 语音转写](https://developers.openai.com/api/docs/guides/speech-to-text)

配置后可以从卡片测试连接、克隆编辑或删除。克隆会复制模型的协议和能力，使用新渠道时请填写它自己的密钥。

## 3. 从零配置：地址、模型、密钥

1. 在服务商控制台创建 API Key，并确认目标模型已经开通。网页登录凭据、网页会员订阅、浏览器 Cookie 不能直接当作 API Key。
2. 打开「设置 → 模型服务 → 添加服务商」，选择预设或对应协议。MinerU 使用同页的「文档解析」卡片。
3. 填写服务地址。文字/语音可以填 base URL，也可以填该功能的完整 endpoint；MinerU 填 v4 根地址。
4. 拉取模型列表或手动填写模型 ID。「推荐可用」列出已识别的文本、多模态与语音转写，建议以目录元数据为先，缺少元数据时参考模型名。「待确认」中的模型需要设置能力。「暂不支持」列出 TTS 语音合成、向量嵌入、重排和图像或视频生成，目录界面会禁用这些选项。
5. API Key 只填密钥本身，**不要加 `Bearer ` 前缀**，应用会添加认证头。
6. 在模型行核对传输协议、能力和实际请求路径，点击「保存并测试」。MinerU 可测试表单中尚未保存的地址和 Token。
7. 回到服务商卡片选择「一键应用」，或展开「功能分配」选择模型。先用小任务核对实际结果。

### 地址填写示例

| 配置               | 可以填写                                          | 应用实际请求                                        |
| ------------------ | ------------------------------------------------- | --------------------------------------------------- |
| 文字/字幕 base URL | `https://api.example.com/v1`                      | `https://api.example.com/v1/chat/completions`       |
| 文字/字幕完整地址  | `https://api.example.com/v1/chat/completions`     | 同一地址，不重复追加                                |
| 语音 base URL      | `https://api.example.com/v1`                      | `https://api.example.com/v1/audio/transcriptions`   |
| 语音完整地址       | `https://api.example.com/v1/audio/transcriptions` | 同一地址，不重复追加                                |
| 带网关前缀         | `https://gateway.example.com/team-a/v1`           | 保留 `/team-a/v1`，再追加对应 operation             |
| MinerU             | `https://mineru.net/api/v4`                       | 追加 `/extract/task`、`/file-urls/batch` 等不同操作 |

Chat Completions、Responses 和转写使用服务商提供的版本前缀。Messages 适配器会在缺少时补 `/v1`。地址必须是 HTTP(S)，不能包含帐号密码、查询参数或片段。

选择与地址对应的协议。服务商网页和控制台不是 API 地址。MinerU 填 v4 根地址，省略 `/extract/task`。

**SSH 使用者：** 请求由运行听写间后端/worker 的服务器发出。服务地址中的 `127.0.0.1` 指那台服务器；浏览器通过 VS Code 转发打开页面，不代表服务器能访问你个人电脑上的模型服务。

## 4. 文字模型：AI 挖空、文稿建议与翻译

在服务商卡片点击「测试连接」，或在编辑弹窗选择单个文字模型测试。测试发送一次简短的结构化生成，要求返回 `{"ok":true}`，可能产生服务商调用费用。

Chat Completions 模型可沿用服务商的结构化输出默认值，也可单独选择严格 `json_schema`、`json_object` 或提示词模式。应用会校验返回结构。Responses 和 Messages 使用各自的结构化输出协议。旧版 v2 配置与 v1 导出中缺少模型协议时，继续沿用服务商默认协议。导出的新版模板会带上各模型的覆盖值，密钥由每台设备单独配置。

服务需接受 `system` / `user` 消息；返回 HTTP JSON，最终结果在 `choices[0].message.content` 中，内容是一个 JSON 字符串。应用也能拼接含 `text` 的内容数组。拒绝输出、空内容、截断输出或 Markdown 代码块包裹的非纯 JSON 会报错。返回 `reasoning_content` 而没有最终 `content` 不算成功。

下面是接入方可复现的文字测试请求结构。`MODEL_ID` 为占位符；请求头为 `Authorization: Bearer <API_KEY>` 和 `Content-Type: application/json`：

```json
{
  "model": "MODEL_ID",
  "messages": [
    { "role": "system", "content": "Return the JSON object {\"ok\":true}." },
    { "role": "user", "content": "Test structured JSON output." }
  ],
  "response_format": {
    "type": "json_schema",
    "json_schema": {
      "name": "provider_test",
      "strict": true,
      "schema": {
        "type": "object",
        "properties": { "ok": { "type": "boolean" } },
        "required": ["ok"],
        "additionalProperties": false
      }
    }
  }
}
```

最小可读取响应：

```json
{
  "choices": [{ "finish_reason": "stop", "message": { "content": "{\"ok\":true}" } }]
}
```

文字任务默认单次请求超时 60 秒，响应上限 2 MiB。这些是适配器默认值，不是设置页可调整项，也不是整个后台任务的时长上限。批量翻译可产生多个请求。文字测试成功仅验证该次结构化请求，不保证图片输入或所有复杂任务都成功。

## 5. 视觉 API：识别视频里的英文字幕

在「功能分配 → 画面字幕识别」选择支持图片的模型。可以单独分配，或者沿用支持图片的默认文字模型。流程读取裁剪后的字幕图像，一次最多 8 张。以下是 Chat Completions 请求示例。

1. 在材料第一阶段准备视频画面，框选完整英文字幕行。不要裁掉字母底部，尽量排除网页正文、衣服文字和水印。
2. 点击试识别，查看裁剪图与英文结果。若需要中文字幕作译文，选区需同时包含中文字幕。
3. 确认后启动整段识别，去“处理任务”查看取帧、识别、合并、拼写检查及保存进度。
4. 生成结果进入待校对文稿。核对漏词、误识别和时间，再确认进入挖空阶段。

请求中的用户内容形状如下，`BASE64_JPEG` 是占位符，实际由应用生成：

```json
{
  "model": "VISION_MODEL_ID",
  "messages": [
    {
      "role": "system",
      "content": "Read visible English subtitles verbatim. Return JSON frames indexed from 0, including empty frames."
    },
    {
      "role": "user",
      "content": [
        {
          "type": "text",
          "text": "Return {\"frames\":[{\"index\":0,\"englishLines\":[\"Exact subtitle\"],\"chineseLines\":[],\"backgroundLines\":[]}]}."
        },
        {
          "type": "image_url",
          "image_url": { "url": "data:image/jpeg;base64,BASE64_JPEG", "detail": "high" }
        }
      ]
    }
  ],
  "response_format": { "type": "json_object" }
}
```

`choices[0].message.content` 内的 JSON 示例：

```json
{
  "frames": [
    {
      "index": 0,
      "englishLines": ["But, now that's no longer profitable,"],
      "chineseLines": [],
      "backgroundLines": []
    },
    { "index": 1, "englishLines": [], "chineseLines": [], "backgroundLines": [] }
  ]
}
```

上面响应展示两张输入图时的格式。每张输入图都必须有唯一编号，编号从 0 开始；每帧都须返回 `englishLines`、`chineseLines`、`backgroundLines` 三个字符串数组，没有对应内容时填空数组；背景数组被丢弃，中文单独作译文。应用根据编号恢复对应关系，重复、遗漏或越界编号会报错，避免文字套到错误时间。模型输出不自动拆词，词典仅提供可疑拼写候选；没有真实 OCR 概率时 `confidence=null`。

单批请求超时 120 秒；完全相同的裁剪图复用结果，画面不同则仍需识别。取样频率 2/4/8 帧每秒会影响请求图像量和字幕切换定位精度。以 10 分钟视频、每秒 2 帧为例，最多采样 1200 帧、约 150 批；实际批次中的图片数受精确去重影响，不能把视频秒数直接当作 API 计费量。

停止任务会取消当前本地请求并阻止后续写入，不保证提供商已停止计算或计费。API 失败不会回退本地 OCR。若不想运行本地音频对齐，选择“直接使用字幕出现与消失时间”；该时间是画面显示时间，仍需试听确认。

## 6. ASR API：从声音生成英文文稿

添加「语音转写」协议服务商，再分配给「云端语音转写」。测试连接发送一秒静音 WAV，直接验证转写接口。拉取模型列表是独立操作，可在服务商无模型目录时手动填写模型 ID。

实际转写发送 multipart/form-data，字段包括 `file`、`model`、按任务提供的 `language` 和 `prompt`。应用传英文语言提示时为 `en`。不要手动把文件改为普通 JSON，也不要自己覆盖 multipart 的 boundary。

当前自动时间戳策略按**精确模型名**判断：

| 模型配置                             | 实际请求                                                         | 意义                                                          |
| ------------------------------------ | ---------------------------------------------------------------- | ------------------------------------------------------------- |
| `whisper-1`                          | `response_format=verbose_json`，`timestamp_granularities[]=word` | 请求词时间戳                                                  |
| 其他模型 ID，包括自定义 Whisper 别名 | `response_format=json`                                           | 不主动请求词时间戳，但仍会读取响应已有的 `words` / `segments` |

不要为了触发时间戳强行把不叫 `whisper-1` 的模型改名。当前设置页不暴露 `timestampMode`；若自建服务需强制词时间戳，需适配器开发或由网关规范化响应。

可读取的响应示例，`start` / `end` 单位为**秒**，应用内部转成毫秒：

```json
{
  "text": "We need more storage.",
  "words": [
    { "word": "We", "start": 0.12, "end": 0.35 },
    { "word": "need", "start": 0.36, "end": 0.68 }
  ],
  "segments": [{ "text": "We need more storage.", "start": 0.12, "end": 1.8 }]
}
```

`words`、`segments` 可以省略；没有有效时间戳时只能获得文字，后续需对齐或人工定位。单次上传上限 25 MiB、请求超时 180 秒、响应上限 4 MiB；长音频由任务分块处理，不等于允许向单次转写 endpoint 发送任意大文件。供应商可能有更小限制。OpenAI 官方转写格式和模型差异见[语音转文字指南](https://developers.openai.com/api/docs/guides/speech-to-text)。

## 7. MinerU：扫描文档与 VLM 解析

登录 [MinerU](https://mineru.net) 后申请 API Token。在「文档解析 · MinerU」点击「填入官方地址」，填入原始 Token，省略 `Bearer ` 前缀。自建服务须完整兼容 v4 异步任务与上传，仅有 `/file_parse` 接口的部署需要适配。随后选择默认解析方式。

- `vlm`：视觉语言模型文档解析。
- `pipeline`：OCR / Pipeline 方式。

这两种方式都可提取文字，VLM 不是“关闭 OCR”。单次任务可选择默认方式、OCR 或 VLM；分别映射 `auto`、`ocr → pipeline`、`vlm → vlm`。

在“发现材料 → 文档解析”上传文件或提供公开文档 URL，二选一。应用目前接受 PDF、PNG、JPG、JPEG、WEBP、DOCX、PPTX，单文件最大 50 MiB；**本应用限制可能比 MinerU 官方平台更窄**，不能照搬官网支持的所有后缀和最大文件大小。英文文档选择英语 `en`。

协议流程：

| 来源     | 提交与查询                                                                                        |
| -------- | ------------------------------------------------------------------------------------------------- |
| 公开 URL | `POST /extract/task` → `GET /extract/task/{task_id}`                                              |
| 本地文件 | `POST /file-urls/batch` → 按返回 URL 执行原始文件 `PUT` → `GET /extract-results/batch/{batch_id}` |
| 完成     | 读取 `full_zip_url`，下载 ZIP，提取 `full.md` 并转换为文稿                                        |

任务请求使用 Bearer Token，`model_version` 为实际模式，`is_ocr=true`；上传文件的 `is_ocr` 放在文件条目中。查询响应使用 MinerU 的 `code/data` 结构，不是 Chat Completions 的 `choices`。签名上传和结果下载不附带 MinerU Bearer Token。

「测试连接」使用当前地址和 Token 检查服务，不上传文档。实际任务可用小文件确认解析结果。默认整次操作超时 10 分钟、轮询间隔 2 秒、轮询上限 400 次。任务引用保存在当前数据目录。 [MinerU 官方 v4 文档](https://mineru.net/doc/docs/index_en/)

## 8. 未支持的协议和容易混淆的功能

| 接口或能力                                          | 当前状态                                 |
| --------------------------------------------------- | ---------------------------------------- |
| OpenAI Chat Completions `/chat/completions`         | 已实现文字及图片输入                     |
| OpenAI Audio Transcriptions `/audio/transcriptions` | 已实现文件转写                           |
| OpenAI Responses `/responses`                       | 已实现文字及图片输入                     |
| 旧式 Text Completions `/completions`                | 未实现                                   |
| Anthropic Messages `/v1/messages`                   | 已实现文字及图片输入                     |
| Gemini 原生 `generateContent`                       | 未实现；使用其 OpenAI 兼容入口或转换网关 |
| Realtime、WebSocket、流式 SSE 生成                  | 当前适配器未实现；需要普通完整 JSON 响应 |
| 语音合成 TTS、向量 embeddings、图片生成             | 未接入本应用功能                         |
| 自定义认证头、查询串 API Key、任意请求参数          | 设置页未提供；当前采用 Bearer Token      |
| 自动切换供应商、故障后自动运行本地 OCR              | 未实现                                   |

网关可以在服务端完成协议转换，但对听写间暴露的最终接口必须满足本教程，包括图片、multipart、结构化输出和返回字段。不同模型的能力由网关和上游共同决定。

## 9. 如何判断测试真的通过

| 操作               | 已验证的内容                                 | 仍需检查                                 |
| ------------------ | -------------------------------------------- | ---------------------------------------- |
| 保存配置           | 字段被保存；“已配置”主要看模型和密钥是否非空 | 网络、权限、模型能力                     |
| 文字「测试连接」   | 一次结构化生成与 JSON 解析                   | 视觉、复杂结构和实际任务效果             |
| 语音「测试连接」   | 一秒静音 WAV 的转写请求                      | 实际音频准确率和词时间戳                 |
| MinerU「测试连接」 | 当前服务地址和凭据                           | 实际文档布局与解析结果                   |
| 字幕“试识别”       | 所选截图的视觉调用与帧结构解析               | 英文准确率、漏词、完整视频中的切换和时间 |
| 提交文档解析       | 文档任务已创建；任务完成后才有解析结果       | 页码、段落、阅读顺序、缺失文字           |

所有生成文稿都需人工校对；任务完成不等于材料已经发布。批量任务进度、报错、停止和重试在“处理任务”查看。改变提供商、模型或参数后，应重新确认采用的是新结果。

## 10. 常见错误与处理

| 现象                                        | 检查与处理                                                                       |
| ------------------------------------------- | -------------------------------------------------------------------------------- |
| 401 / 403                                   | 密钥是否来自正确服务/地域；是否加了多余 Bearer；模型权限是否开通                 |
| 404                                         | 是否漏了服务所需的 `/v1`，或填入聊天网页、错误完整 endpoint；检查网关前缀        |
| 400，提到 `response_format` / `json_schema` | 对 Chat Completions 尝试切换到 JSON 模式，仍需返回符合任务结构的内容             |
| 400，提到图片或 `image_url`                 | 换支持视觉、data URL 和多图输入的模型；检查网关是否丢弃图片字段                  |
| 429                                         | 配额或限流；检查额度，降低任务量/采样频率，稍后显式重试                          |
| 5xx / 网络超时                              | 从运行后端的机器检查 API 网络与服务状态；保存完整错误状态再重试                  |
| 测试生成成功，字幕失败                      | 文字测试没有发图片，必须单独试识别                                               |
| 语音测试成功，但没有时间戳                  | 检查模型 ID 与实际响应的词或段时间                                               |
| 模型返回了 JSON，却提示格式错误             | 不仅要合法 JSON，还要符合当前任务 schema；检查空输出、截断、代码围栏与视觉帧编号 |
| 字幕单词粘连或漏掉字母                      | 先看截图是否裁断、清晰，再换视觉模型；原文保留，候选不自动改写                   |
| MinerU 显示等待上传或轮询超时               | 看任务错误及保存的远端引用；未知上传结果不会自动重新上传，先检查远端状态         |
| 代理测试成功，但模型 API 仍失败             | “下载代理”用于视频相关下载，不会自动代理模型 API；需单独确认服务器到提供商的网络 |

单次 provider 请求没有统一的自动重试机制。“处理任务”的显式重新开始可能重新请求尚未保存结果的批次，服务商可能再次计费；不要把所有失败都解释为完全没有远端调用。

## 11. 配置存储、网络与接入开发

密钥保存在运行服务机器的数据目录 `secrets.json`。从服务商面板可导出 JSON 模板，包含名称、协议、地址、模型与功能分配。导入会合并服务商、转换功能分配的引用。完全相同的本机服务商保留原密钥，新导入的服务商需重新输入密钥。学习备份和模板均排除密钥。设置页面密钥留空保留原值，可显式清除。

浏览器访问的 `/api/v1` 是听写间业务 API，不是通用模型代理。外部模型请求由后端/worker 发出。下载代理的 HTTP(S)/SOCKS5 配置用于视频相关下载，不是模型 API 的统一代理开关。

供接入开发使用的本机接口：

| 方法与路径                                        | 用途                                                        |
| ------------------------------------------------- | ----------------------------------------------------------- |
| `GET /api/v1/settings/models`                     | 读取公开服务商、功能分配与解析状态                          |
| `POST /api/v1/settings/providers`                 | 创建服务商                                                  |
| `POST /api/v1/settings/providers/:id/test`        | 测试指定文字、视觉或语音模型                                |
| `POST /api/v1/settings/providers/:id/activate`    | 一键应用匹配的模型                                          |
| `PUT /api/v1/settings/features`                   | 保存按功能分配                                              |
| `GET` / `POST /api/v1/settings/provider-template` | 导出或合并无密钥模板                                        |
| `POST /api/v1/settings/document-parser/test`      | 测试 MinerU                                                 |
| `POST /api/v1/materials/:id/subtitle-ocr/preview` | 裁剪截图视觉预览；输入包含 `region/lineFilter/timestampsMs` |
| `POST /api/v1/materials/:id/subtitle-ocr`         | 创建字幕识别后台任务                                        |
| `GET /api/v1/help/providers`                      | 本教程 HTML 页面                                            |
| `GET /api/v1/help/providers.md`                   | 本教程 Markdown 源文档                                      |

设置请求示例仅演示结构，不是可用凭据：

```json
{
  "name": "My gateway",
  "protocol": "openai-chat",
  "baseURL": "https://api.example.com/v1",
  "structuredOutput": "json_object",
  "apiKey": "YOUR_API_KEY",
  "models": [{ "id": "YOUR_TEXT_MODEL", "capabilities": ["text"] }]
}
```

更换技术栈时应保留 `TextProvider.generateStructured`、`SpeechProvider.transcribe`、`DocumentOcrPort.extract`、`SubtitleOcrEngine` 的业务语义；外部接口转换在适配器中完成。通用请求解析位于 `packages/providers`，字幕视觉编排位于 `packages/runtime/src/api-subtitle-ocr.ts`。先用模拟响应覆盖格式、错误、取消和时间单位，再按授权进行真实服务验收。

本文的项目行为已对照当前源码；供应商链接用于核对公开接口。项目自动化测试使用模拟 provider 与合成媒体，没有据此宣称所有厂商或模型已完成真实调用、准确率与费用验收。

## 12. 自行运行真实字幕 API 验收

未经明确授权，不读取个人配置或调用付费服务。下面脚本默认只打印计划，不读密钥；加入 `--yes` 后才读取应用配置中的 text 服务并发送图片。它不打印密钥。默认参考为 BV1ceYR65ERT 的 14 帧（11 帧有英文、113 参考词、3 帧无字幕），其他视频须提供对应的 `--references`。

```bash
# 只看图片数和请求量，不读配置、不调用 API
pnpm exec tsx scripts/audit-subtitle-ocr-api.ts --video /path/to/BV1ceYR65ERT.mp4

# 用户明确同意：读取当前应用的 text 配置，发送 14 张截图、14 次请求
pnpm exec tsx scripts/audit-subtitle-ocr-api.ts --video /path/to/BV1ceYR65ERT.mp4 --yes

# 离线协议演练，输出标记 MOCK_NOT_ACCURACY，不能当作模型准确率
pnpm exec tsx scripts/audit-subtitle-ocr-api.ts --video /path/to/BV1ceYR65ERT.mp4 --mock
```

可用 `--data-dir` 指向自定义应用数据目录，`--output` 选择新的报告目录；已有 `plan.json` 的目录会拒绝覆盖，以保留历史调用账本。源媒体、配置副本和临时材料放在独立临时目录中；配置副本与材料在结束或报错后删除，脚本不修改个人数据库。参考 JSON 格式为 `[{"second":10,"reference":"Exact English subtitle"}]`，无字幕参考写空字符串。

报告输出完整匹配、WER、无字幕帧误报、逐帧调用耗时、提取耗时和图片/请求数量。默认逐帧单独调用便于测量；`--batch-size 8` 可测生产批量协议（连续 4 fps 时间点使用生产批量取帧），批量报告中的单帧时间是批次耗时摊销值，和生产最多 8 图一批的延迟不可直接比较；mock 的满分没有准确率意义。实际图像区域为 top=0.86,bottom=1,left=0.04,right=0.96。

`calls.json` 在每次发送前计数，因此 HTTP 失败、超时及取消中的请求也计入；只记录图片数、时间、HTTP 状态，不保存认证头、图片正文或服务错误正文。mock 不产生真实调用，账本为 0。重复比较请为每轮指定不同 `--output`。

完整生产流程的验收另有入口（视频与音轨必须来自同一素材）：

```bash
# 不加 --yes 只显示上限；4 fps，每批至多 8 图，默认串行
pnpm exec tsx scripts/audit-subtitle-ocr-full.ts \
  --video /path/to/VIDEO.mp4 --audio /path/to/AUDIO.m4a \
  --output test-results/my-full-audit
# 核对调用量后，在相同命令后加 --yes 执行
```

实验性的 `--concurrency 2` 允许两批并发；本次并发全片尝试未成功完成，生产默认保持串行，不将该选项描述为已可靠加速。

完整脚本使用真实任务队列、视觉 API、字幕译文存储与本地声学对齐，输出 `report.json`、`calls.json`、`frames.json`、`revision.json`、`alignment.json`。默认只调度一次任务，但每批对可重试网络/HTTP 错误最多重试 4 次（初次共 5 次），2/4/8/16 秒退避加抖动，并遵守 Retry-After；帧结构/编号错误重试一次，认证或配置错误立即失败。耗尽批内预算后不会再叠加整任务重试；`--retry-transient` 保留为任务调度兼容选项。调用前的 `recognition-plan.json` 显示关键帧数和基础请求上限，`plan.json` 是包含重试的保守上限，`calls.json` 记录实际发送和重试事件。失败、取消中的请求也可能计费。`recognizeMs` 是所有请求时间之和，`recognitionWallMs` 是并发请求区间的并集；两者不能互换。取帧阶段扣除识别后的剩余时间包含缓存与检查点写入，不声称是纯取帧耗时。

时间截断和起止误差必须使用独立试听标注评价。脚本不会把模型时间、字幕时间或 `needs_review` 数量当作真实截断数量。

可选离线引擎已保留：preview/task 的 `engine` 接受 `api`（默认）、`local_english`、`local_bilingual`。英文离线使用 EN PP-OCRv5；双语模式额外用中文 PP-OCRv4 识别中文行，英文不采用中文识别器的输出。前端选择控件待 FE-11 接入，离线模式须先运行 `bash scripts/setup-subtitle-ocr.sh`。

### 可选离线 CUDA 加速

API 模式不需要本地 GPU。若部署者明确使用离线引擎，可运行 `LISTENING_OCR_DEVICE=cuda bash scripts/setup-subtitle-ocr.sh`，安装到独立 `~/.cache/listening/rapidocr-cuda` 环境；启动服务时也设置 `LISTENING_OCR_DEVICE=cuda`。自定义 Python 环境通过 `LISTENING_OCR_PYTHON` 指定。CPU 默认环境保持独立。GPU 适配器会检查模型的实际 CUDA provider，失败直接报错，不标为“已 GPU 加速”。

本机 RTX 4090 上，对同一 590.557 秒公开样例按 4 fps 完整测试，英文识别 522.906→203.060 秒，取帧/识别/合并总墙钟 580.213→260.043 秒；2363 帧文字与 CPU 完全一致。这是该机器单次对照，不是 API 延迟或任意客户端的性能承诺，详细条件见仓库 `docs/ACCEPTANCE_20261017.md`。

2026-10-18：API 任务先做本地字幕变化检测，再识别关键帧；原 4 fps 时间点仍全部保留。`--all-frames` 可在验收脚本禁用变化检测进行对照，会增加图片量。检测计数不代表识别成功。最新真实失败和质量边界见 [第二轮验收报告](ACCEPTANCE_20261018.md)。
