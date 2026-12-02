# 网页解析、文件导入与服务接口指南

本指南对应当前发现页、解析规则库、材料导入页和设置页的实际能力。网页文章规则只描述 CSS 选择器，不执行站点脚本；链接和文件提交后会建立本地处理任务，任务状态在“处理任务”页查看。

## 目录

- [网页解析与 CSS 选择器](#网页解析与-css-选择器)
- [创建规则与导入 JSON](#创建规则与导入-json)
- [规则匹配和来源 profile](#规则匹配和来源-profile)
- [链接和本地文件格式](#链接和本地文件格式)
- [Bilibili 视频字幕和文件导入](#bilibili-视频字幕和文件导入)
- [开头清洗与本次材料处理选项](#开头清洗与本次材料处理选项)
- [音频长静音和旁白](#音频长静音和旁白)
- [模型、ASR 和文档解析接口](#模型asr-和文档解析接口)
- [视频下载代理](#视频下载代理)
- [本机 API 与密钥](#本机-api-与密钥)

## 网页解析与 CSS 选择器

普通网页默认使用 [Mozilla Readability](https://github.com/mozilla/readability) 提取标题和正文；遇到站点布局特殊、Readability 把侧栏也当正文或没有识别音频时，可创建 CSS 解析规则。规则选择器由 [Cheerio](https://cheerio.js.org/docs/intro/) 在已下载的 HTML 上运行。

查找选择器的步骤：

1. 在浏览器打开目标文章，按 F12，或右键页面元素并选择“检查”。
2. 打开开发者工具的元素拾取器，点击正文中的一段文字。沿 DOM 向上查找包住整篇正文、但没有包住导航和侧栏的容器。
3. 查看该容器的标签、`id` 和 `class`。例如 `<article class="story">` 可写为 `article.story`；`id="article-body"` 可写为 `#article-body`；`class="article-body"` 可写为 `.article-body`。
4. 用标题元素单独指定标题，例如 `h1` 或 `.episode-title`。
5. 给分享栏、推荐内容、广告等指定排除选择器，例如 `.share-toolbar`、`.related-stories` 和 `.ad-banner`。排除选择器只从选中的正文根节点中移除匹配后代。
6. 检查音频元素。`<audio src="...">` 或 `<source src="...">` 使用 `src`；下载链接 `<a href="...">` 使用 `href`。
7. 回到发现页的“链接导入”，选择规则并先预览。检查标题、正文是否完整、导航是否消失、音频候选是否正确，再提交导入。

CSS 选择器应尽量简短、稳定。优先使用语义化 `article`、`main`、`h1`、明确的 id 或固定 class；避免带很多 `nth-child()` 的长路径和看起来会随机变化的 class。页面如果只在运行 JavaScript、登录或通过脚本加载后才提供正文，当前解析器不会执行脚本，CSS 规则无法补出尚未出现在服务器响应中的内容。

## 创建规则与导入 JSON

在“发现听力材料 → 解析规则库”中可以新建自定义规则。字段含义：

| 字段                  | 作用                                                                 |
| --------------------- | -------------------------------------------------------------------- |
| `id`                  | 唯一规则标识。以小写字母开头，最多 80 个小写字母、数字、`-` 或 `_`。 |
| `name`、`description` | 规则名称和用途说明。                                                 |
| `version`             | 正整数。编辑现有规则时系统自动递增；新规则从 1 开始。                |
| `hosts`               | 适用主机名，例如 `learn.example.com`；支持 `*.example.com`。         |
| `contentSelector`     | 必填，正文容器选择器。                                               |
| `titleSelector`       | 可选，标题选择器。未填时使用通用解析结果或页面标题。                 |
| `excludeSelectors`    | 必填数组，可为空；列出正文内需要移除的后代元素。                     |
| `audioSelector`       | 可选，音频元素或下载链接选择器。                                     |
| `audioAttribute`      | 可选，读取链接的 `src` 或 `href` 属性。                              |

规则导出文件是一个 JSON bundle，顶层 `schemaVersion` 必须为 `1`，包含 `rules` 数组。下面是可导入的示例；将域名和选择器改成实际网页值：

```json
{
  "schemaVersion": 1,
  "rules": [
    {
      "id": "example-listening-article",
      "name": "Example listening article",
      "description": "Extract the article body and its embedded player.",
      "version": 1,
      "hosts": ["learn.example.com", "*.learn.example.com"],
      "contentSelector": "article .article-body",
      "titleSelector": "h1.article-title",
      "excludeSelectors": [".share-toolbar", ".recommendations", ".advertisement"],
      "audioSelector": "audio source[src], audio[src]",
      "audioAttribute": "src"
    }
  ]
}
```

`example.com` 是保留示例域名，不代表真实课程来源；示例没有 API Key。`*.example.com` 匹配 `example.com` 根域名和其子域名。规则库最多接受 500 条规则，导入 bundle 不超过 1 MB；重复 id 或与现有不同内容的同 id 规则会报冲突。

内置规则可以启用、停用、复制为自定义规则或恢复默认；不能直接修改。启用规则会按主机范围自动匹配。更具体的主机范围优先；相同匹配度时自定义规则优先于内置规则。用户在导入页手动指定规则时会使用指定项，但该项必须启用。可通过“导出 JSON / 导入 JSON”在本机之间转移规则；这是本地规则库，不是公开插件市场，规则文件不接受脚本或可执行代码。

## 规则匹配和来源 profile

文章 CSS 规则和精选课程 `source profile` 是两套配置：

| 文章 CSS 规则                                      | 精选来源 profile                                                   |
| -------------------------------------------------- | ------------------------------------------------------------------ |
| 用于普通网页链接导入。                             | 用于发现页的课程目录和课程详情。                                   |
| 指定主机、正文、标题、排除项和音频元素。           | 还定义目录列表、课程卡片、课程路径、元数据、主音频和配套文字/PDF。 |
| 由本机“解析规则库”管理，存入 `parser-rules.json`。 | 由高级 `source-rules.json` 维护。                                  |

只需解析一篇文章时使用 CSS 规则。希望把一个网站变成可刷新的课程目录，并定义如何从目录发现课程、如何找到字幕/音频时，才需要新增或修改来源 profile。更多来源 profile 字段见 [SOURCE_RULES.md](./SOURCE_RULES.md)。

## 链接和本地文件格式

网页正文、直接媒体和 OCR 文档链接都需要公开 HTTPS、默认端口地址，不应在 URL 中放账号或密码。链接导入可选择自动、网页、音频或视频；YouTube 与 Bilibili 有独立的主机适配器，使用开源 [yt-dlp](https://github.com/yt-dlp/yt-dlp) 获取音频及可用字幕。字幕是否存在由视频来源和所选语言决定。普通网页预览不会下载音频；网页音频候选需要在预览中选择。

### Bilibili 视频字幕和文件导入

发现页的视频导入区有“检查视频字幕”。这一步只读取平台视频元数据，不下载音轨，并列出语言、平台原始轨道键、人工/自动类型、格式和是否可用；状态会区分“发现字幕”“登录后可用”“没有字幕”“没有所选语言”和“字幕获取/解析失败”。Bilibili 的自动英语字幕可能以 `ai-en` 或地区变体出现在 yt-dlp `subtitles` 桶；系统将 `ai-` 前缀及 `_` 语言分隔符归一化后匹配，优先人工字幕，人工轨道无法读取时再尝试自动轨道。弹幕轨道不当字幕处理，也不会把中文字幕回退成英语。

如果服务端读取 Bilibili 字幕要求登录，当前不会借用浏览器 Cookie。可在浏览器中使用平台现有 CC 字幕和字幕下载能力，再用沉浸式翻译的本地字幕文件功能处理文件。沉浸式翻译官方说明要求先启用 Bilibili 自带字幕；没有内置字幕时，视频双语字幕功能不可用。官方文件翻译说明支持 `.srt`、`.ass` 等文件，并可导出双语字幕。其公开文档描述的是浏览器字幕翻译和本地文件导入/导出；本应用没有沉浸式翻译服务端字幕提取 API 集成，也不读取扩展的站点权限。[Bilibili 字幕 FAQ](https://immersivetranslate.com/zh-Hans/docs/faq/)、[字幕文件翻译说明](https://immersivetranslate.com/docs/features/subtitles/)

本应用材料详情的“补充原文／导入字幕”接受 SRT、VTT、TXT 或粘贴原文。它在原材料下建立一个新的待校对文字版本，不复制或替换音频，并保留字幕时间戳。优先导入英文原文；若拿到双语字幕，先移除或校对译文行，避免译文与英文行被拼成错误的听写正文。没有可用字幕时仍可保留音频，再单独转写或补充文字。

本地“上传材料”支持的格式和限制：

| 类型     | 格式                                | 大小上限 |
| -------- | ----------------------------------- | -------: |
| 音频     | MP3、M4A、WAV、OGG、FLAC、AAC、OPUS |   256 MB |
| 视频     | MP4、WEBM、MOV、MKV、AVI            |   256 MB |
| 字幕     | SRT、VTT                            |    50 MB |
| 文字文件 | TXT、HTML、HTM、PDF、EPUB           |    50 MB |

SRT/VTT 会保留原字幕的时间戳信息；音频与视频上传后由 FFmpeg 规范化为应用内音频。PDF/EPUB 文字层由通用文字解析器提取；扫描 PDF 或图片需走文档 OCR。OCR 上传支持 PDF、PNG、JPG、JPEG、WEBP、DOCX、PPTX，最大 50 MB，也可给出公开文档链接。

材料详情允许向同一音频材料附加字幕文件。`POST /api/v1/materials/:id/transcript` 接收 SRT/VTT/TXT 文件或粘贴文本，以及可选的 `expectedRevisionId`；接口创建待校对的新修订，旧修订和媒体资源保持不变。

## 开头清洗与本次材料处理选项

解析规则库同时管理网页正文提取规则和开头文字清洗规则。开头清洗用于从解析结果中提取节目固定开场白、说话人标题或文档头部元数据；它与网页 CSS 解析规则（`parser-rules.json`）及精选来源 profile（`source-rules.json`）相互独立，不会改变网页正文选择器。规则列表优先展示，编写说明可折叠查看。

配置以数据库 `textProcessing/config` 保存，包含配置版本和最多 100 条文字清洗规则。

长句阈值与句子切分选项在材料编辑器“文字稿转听力素材”区域为当前材料设定。默认先按完整句子切分，超过默认 **25 词**的长句才按逗号选择边界；数字中的逗号不作为分界，没有逗号的长句不按词数强行截断。设置作用于本次对齐或文字处理任务，随任务运行记录保存，输出原文修订绑定该策略；后续复习使用相同策略。更改另一个材料或新的任务参数不会重写旧修订。

音频静音检测参数也在该材料编辑器提交对齐/分析前设置，随本次 `analyze_audio` 任务保存：

| 字段            | 默认值 | 范围 / 含义                                                                          |
| --------------- | -----: | ------------------------------------------------------------------------------------ |
| `enabled`       | `true` | 本次对齐/分析是否执行长静音分析                                                      |
| `minSilenceMs`  | `3000` | 1–60 秒；短于此值不生成静音候选                                                      |
| `noiseDb`       |  `-40` | -80 至 -10 dB，传给 FFmpeg `silencedetect`                                           |
| `paddingMs`     |  `200` | 0–1000 ms；从检测静音两端内缩，以保留相邻语音，必须满足 `2 × padding < minSilenceMs` |
| `defaultAction` | `skip` | 检测出的区间默认在学习/复习连续播放中自动跳过；可设为 `keep`                         |

文字清洗规则每条有唯一 ID、名称、启用状态、作用范围、匹配类型和元数据字段名。匹配类型只支持：

| 类型             | 行为                                                 |
| ---------------- | ---------------------------------------------------- |
| `prefix`         | 在文档或片段开头匹配指定字面前缀。                   |
| `leading_lines`  | 消费开头 1–10 行，可选要求第一行以指定文字开头。     |
| `speaker_header` | 将符合 `Name / Country` 形式的单行标题登记为元数据。 |

规则不接受任意正则表达式或脚本。元数据段保留在完整原文和字符偏移中，供校对和溯源使用，但不加入听写练习、挖空或相关统计。

导入时先解析、清洗并保留字幕原有片段时间。对齐后按完整句子及长句阈值重新分组；新拆分边界需要真实词级时间，完整合并可保留可信的原片段首尾范围。材料编辑器的“按规则清洗与切分”也能合并旧规则产生的逗号碎片，创建新的待校对版本，不调用文字模型或 ASR，不更改历史练习和答卷。元数据、排除片段、明确段落边界不会被合并；已有短语挖空不因新分界被拆开。

编辑器句子默认折叠，点击“展开”修改原文和时间；用上一句／下一句或 Alt+↑／Alt+↓ 切换，播放会跟随已有可靠时间。音频轴默认显示 30 秒，可切换 15／30／60 秒或全长；短音频默认全长。手动挖空时逐词点选，默认所选词分别成空；连续词可点“合并为短语空”。重复词按点选的位置保存，草稿可在尚无音频时先保存，发布时才检查音频和时间。

材料页面优先展示原文与时间片段，并提供生成设置入口。尚无练习时默认展开；已有有效草稿或已发布练习后默认折叠，点击可以再次展开生成。刷新后以实际保存的练习状态为准，正在生成及失败任务会显示对应队列状态。

### 音频长静音和旁白

音频分析仅运行 FFmpeg `silencedetect`，默认识别 3 秒以上、低于 -40 dB 的低音量区间。对音轨分析结果添加可调前后保护边界；内部区间向内收缩，开头/结尾静音保留媒体的 0/duration 边界。太短而没有安全剩余范围的候选会忽略。静音候选只保存在 `audioRegions` 播放策略中，媒体字节、原文、字幕和对齐时间都不重写。没有文字或对齐失败不等于静音；系统不自动识别开场白/旁白，需在材料详情人工标记 `旁白` 与 `不自动播放`。连续单元与复习播放可按策略跳过，用户点播明确句段、编辑器试听或“完整原音频”会听到完整原录音。旁白若不应挖空，需另行把对应文字片段排除于练习。

加工任务显示步骤、说明和状态。静音扫描使用 FFmpeg 实际解码的音频秒数；ASR 显示真实分块完成数。声学对齐仅呈现算法实际回报的阶段，不把阶段耗时换算成百分比；无测量回调时不显示假进度。

本机 API：

| 请求                                           | 作用                                                                                      |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `GET /api/v1/text-processing`                  | 读取开头清洗规则配置。                                                                    |
| `PUT /api/v1/text-processing`                  | 保存 `expectedVersion` 与 `rules`；版本递增，旧版本提交返回 409。                         |
| `POST /api/v1/text-processing/preview`         | 传入 `text` 和可选清洗 `config`，返回正文、元数据与 warnings，不保存临时配置。            |
| `GET /api/v1/materials/:id/processing-options` | 读取当前材料的处理选项；可用 `?revision=` 指定该材料的版本。                              |
| `POST /api/v1/materials/:id/align`             | 音频文字对齐；`processingOptions` 可携带本次句子切分与音频检测参数。                      |
| `POST /api/v1/materials/:id/process`           | 清洗/重新切分；`processingOptions` 可携带本次句子切分与音频检测参数。                     |
| `POST /api/v1/materials/:id/analyze-audio`     | 新建或复用长静音检测后台任务；可传完整 `processingOptions`，其中 `audio` 为本次检测参数。 |
| `GET /api/v1/media/:id/regions`                | 读取按媒体 ID 保存的区间报告、设置与版本。                                                |
| `PUT /api/v1/media/:id/regions`                | 传 `expectedVersion` 与编辑后的区间；区间需位于原媒体时长内，过期版本返回 409。           |

网页解析规则解决“从 HTML 哪个区域取正文”；开头清洗规则解决“哪些文字应登记为元数据”；`MaterialProcessingOptions` 解决“当前材料如何切分与检测静音”。材料任务 API 会验证并快照本次选项；provider 密钥仍只在设置页配置，任务运行与历史在“处理任务”查看。

## 模型、ASR 和文档解析接口

完整接入步骤、provider 兼容表和请求/响应标准见 [API 接入教程](API_INTEGRATION_GUIDE.md)，运行应用时可直接打开 [站内教程](/api/v1/help/providers)。画面英文字幕已经改用文字配置中的视觉 API：`image_url` + `json_object`；普通文字任务则要求严格 `json_schema`，两者不能混为一谈。

设置页将文字、语音转写和文档解析分开配置。文字与语音服务地址可以填写带所需版本前缀的 base URL，也可以填写该功能的完整 endpoint；MinerU 只填写 v4 根地址。模型名须是服务商实际提供的模型标识，API Key 使用该服务自己的密钥。以下只展示占位值：

| 服务     | 推荐地址形式                 | 应用实际请求                                                                                                                           |
| -------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 文字模型 | `https://api.example.com/v1` | OpenAI-compatible `POST /chat/completions`，使用 system/user `messages` 和结构化 JSON 响应。                                           |
| 语音转写 | `https://api.example.com/v1` | multipart `POST /audio/transcriptions`，上传音频、模型名、语言和响应格式；需要时请求单词时间戳。                                       |
| 文档解析 | `https://mineru.net/api/v4`  | MinerU v4 的文档任务协议。链接走 `POST /extract/task` 并轮询任务；文件走 `POST /file-urls/batch`、PUT 到签名上传地址，再轮询批次结果。 |

占位配置示例：

```text
文字服务地址： https://api.example.com/v1
文字模型标识： example-text-model
文字 API Key： YOUR_TEXT_API_KEY

语音服务地址： https://api.example.com/v1
语音模型标识： example-asr-model
语音 API Key： YOUR_SPEECH_API_KEY

MinerU 文档解析地址： https://mineru.net/api/v4
MinerU 模型标识： vlm 或 pipeline
MinerU API Key： YOUR_MINERU_API_KEY
```

这些示例域名、模型名和密钥均不能直接调用服务。换成服务商提供的地址、实际模型名和密钥。不要把密钥写进规则 JSON、材料文件或分享文档；本机服务保存密钥，读取设置时不会返回明文。

文字与语音服务只实现 OpenAI-compatible 的 Chat Completions 和 Audio Transcriptions 协议：

- 未实现旧式 `POST /v1/completions`。
- 未实现 OpenAI Responses API `POST /v1/responses`。
- 未实现 Anthropic `POST /v1/messages`。请求体里使用 `messages` 数组并不等同于 Anthropic Messages API。
- 文字服务需要接受 Chat Completions 的请求字段，并返回可读取的 `choices[0].message.content` 结构化 JSON。
- ASR 需要接受 multipart 文件字段和 `model` 等表单项，并返回本机解析器支持的 transcription JSON。中转服务须转换到此格式；设置成仅支持其他协议的中转不会自动适配。

`resolveProviderEndpoint()` 会原样保留 base URL 的路径前缀并追加需要的 operation path。例如 `https://api.example.com/v1` 生成 `/v1/chat/completions` 或 `/v1/audio/transcriptions`；相应功能也可填写完整 endpoint `/v1/chat/completions` 或 `/v1/audio/transcriptions`。它只检查路径是否以当前所需 endpoint 结尾，不会把 `/responses`、`/messages` 或 `/completions` 转换成支持的接口。连接测试请求 `/models`；若 base URL 末尾是受支持的完整 operation endpoint，会先移除该 operation 后再请求模型目录。

文字“测试生成”会实际发送一条简短生成请求。语音“测试连接”只读取 `/models`，不会验证真实转写或时间戳能力。MinerU 面板没有独立连接测试；提交文档解析会向 MinerU 创建真实文档任务。首次配置后可从一份小文档验证完整 OCR 流程。

文档任务中的 `parseMode` 可选择 `auto`、`ocr`、`vlm`。`auto`（含未填写的旧任务）沿用设置页默认；`ocr` 对应 MinerU 的 `model_version: pipeline`，`vlm` 对应 `model_version: vlm`。两者都会识别文字，`is_ocr` 不是 VLM 和 Pipeline 的切换开关。任务保存实际模式及远端引用，修改方式后重新开始会清空旧检查点，避免把旧结果当作新模型输出。

## 视频下载代理

在“设置 → 下载代理”启用并填写地址，例如 `http://127.0.0.1:7890`、`https://proxy.example.com:8443` 或 `socks5://127.0.0.1:1080`；也接受 `socks5h://`。地址只含协议、主机与端口，账号和密码填在独立字段。保存后再点击“测试 YouTube 连接”；测试固定的 YouTube HTTPS 地址，成功不保证每个视频有字幕或下载权限。

此配置用于 yt-dlp 元信息/字幕探测、工具下载，以及视频实际音轨和字幕下载；不改变模型服务地址或系统全局代理。公开 API 不返回代理密码；密码留空保留已存值，勾选清除认证才删除账号密码。配置保存在本机数据目录 `network.json`，不进入完整备份。修改代理后，已经运行的任务可停止并重新开始以使用新设置。

| 本机接口                          | 用途                                                              |
| --------------------------------- | ----------------------------------------------------------------- |
| `GET /api/v1/network-proxy`       | 读取脱敏配置、版本和最近连接状态。                                |
| `PUT /api/v1/network-proxy`       | 以 `expectedVersion` 保存启停、地址及可选认证；版本冲突返回 409。 |
| `POST /api/v1/network-proxy/test` | 测试已经保存的配置，返回成功、失败或禁用状态及诊断。              |

## 本机 API 与密钥

浏览器中的 `/api/v1` 是 listening 应用自身的本机业务 API，提供规则、上传、任务、材料、设置等接口。它不是通用 LLM proxy，也不会把 OpenAI、Anthropic 或其他厂商 API 协议统一转发。后台 worker 根据设置页填写的 provider 地址直接请求对应模型服务。

使用 API 中转时，应确认中转端能接收并返回本指南列出的协议。只支持 Responses、Anthropic Messages 或其他专有格式的服务，需要先由中转端改写为本机当前实现支持的 Chat Completions、Audio Transcriptions，或单独实现相应的 OCR provider 适配器。
