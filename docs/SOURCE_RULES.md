# 通用网页解析与来源规则

课程发现与普通网页链接导入共用公开 HTML 解析能力，但使用两类不同规则。精选来源 profile 使用 `source-rules.json`，负责目录和课程页；用户维护的文章选择器规则保存在 `parser-rules.json`，供网页链接预览与导入使用。普通文章默认由 Mozilla Readability 提取，CSS 规则由 [Cheerio](https://cheerio.js.org/docs/intro/) 解析；这些工具只处理已经取得的响应 HTML，不执行页面脚本。

来源适配器负责下载、调用解析器和转换标准结果，不再包含 ELLLO 或 British Council 专用的 DOM 分支。Readability / jsdom / Cheerio 的官方文档见 [Mozilla Readability](https://github.com/mozilla/readability)、[jsdom](https://github.com/jsdom/jsdom) 和 [Cheerio CSS 选择器指南](https://cheerio.js.org/docs/basics/selecting/)；当前锁定 Readability 0.6.0、jsdom 30.1.1。

## 处理流程

```mermaid
flowchart LR
    A[课程目录或课程网页] --> B[通用网页解析器与 JSON 规则]
    B --> C[配套正文资源]
    B --> D[主音频资源]
    C --> E[通用文字解析器]
    D --> F[直接下载或公开媒体提取器]
    E --> G[音文对齐与人工校对]
    F --> G
```

三个解析步骤各有边界：网页解析器确定正文与主音频在哪里；文字解析器把 HTML / PDF / 字幕等转换为统一正文；音文对齐器使用时间证据定位。网页规则不会生成音频时间。

## 内置规则

- `packages/sources/rules/elllo.json`：兼容旧版 `#maintext` 和新版 `#transcript`，排除词汇讲解、测验、相关课程音频，支持官方嵌入的 SoundCloud 主录音。
- `packages/sources/rules/british_council_podcasts.json`：提取目录卡片、课程音频和配套 PDF。
- `packages/sources/src/web-rules.ts`：配置校验和版本结构。
- `packages/sources/src/web-page-parser.ts`：与网站无关的提取引擎。

内置文件用于发行默认值；生产运行时需要修改规则，应使用下面的覆盖文件，避免修改构建产物。

## 修改或增加网站

应用每次读取来源列表、刷新目录或导入材料时，重新读取数据目录内的 `source-rules.json`。Linux 默认路径是 `~/.local/share/listening/source-rules.json`。也可以用 `LISTENING_SOURCE_RULES=/绝对路径/source-rules.json` 指定文件。

文件结构如下，`profiles` 的每个条目都是完整规则；相同 `id` 覆盖内置规则，新 `id` 增加来源：

```json
{
  "schemaVersion": 1,
  "profiles": [
    {
      "schemaVersion": 1,
      "id": "my_listening_source",
      "revision": 1,
      "title": "我的听力来源",
      "description": "带正文和音频的课程",
      "baseUrl": "https://lessons.example.org",
      "allowedHosts": ["lessons.example.org"],
      "itemPathPattern": "^/lessons/[a-z0-9-]+$",
      "listings": { "catalog": "https://lessons.example.org/catalog" },
      "defaultListing": "catalog",
      "listing": {
        "linkSelector": ".lesson-card a[href]",
        "containerSelector": ".lesson-card",
        "title": [{ "selector": ".title" }],
        "summary": [{ "selector": ".description" }]
      },
      "lesson": {
        "title": [{ "selector": "h1" }],
        "audio": [
          {
            "selector": "audio source[src]",
            "attribute": "src",
            "kind": "direct",
            "pathPattern": "\\.mp3$"
          }
        ],
        "transcript": {
          "kind": "inline",
          "selectors": ["#transcript", ".lesson-text"],
          "excludeSelectors": [".quiz", ".advertisement"],
          "minCharacters": 20
        }
      }
    }
  ]
}
```

这是格式示例，`example.org` 不是实际素材来源。使用真实网站时替换地址、允许域名和选择器。更改 `revision` 记录规则修订，刷新“发现听力材料”页面即可看到新的来源；下一次任务使用新规则，无需重启或重新构建。

修改已有来源时，先复制对应内置 JSON 对象到 `profiles` 中，再修改需要的字段。覆盖单位是完整来源规则，不是字段级合并；非法 JSON、无效正则和缺失字段会明确报错，不会悄悄沿用旧规则。

## 规则能力

| 字段                                             | 含义                                                                       |
| ------------------------------------------------ | -------------------------------------------------------------------------- |
| `allowedHosts`、`itemPathPattern`                | 允许访问的来源域名与课程路径；重定向仍须通过访问校验                       |
| `listings`、`defaultListing`                     | 来源可用目录和默认目录                                                     |
| `listing.*`                                      | 目录链接、卡片范围、标题、简介和分页方式                                   |
| `lesson.title/summary/difficulty/metadata`       | 按顺序尝试字段规则，取首个非空结果                                         |
| 字段规则 `selector/attribute`                    | 读取节点文本或指定属性                                                     |
| 字段规则 `scope`                                 | 目录卡片、当前链接或当前页面 URL；URL 可配合 `match/capture` 提取系列信息  |
| 字段规则 `remove/before/replace/match/transform` | 去除非正文节点、在指定子节点前截取、文本替换、捕获与大小写转换             |
| `lesson.audio`                                   | 按优先顺序尝试主音频规则；允许排除祖先区域和路径，避免把词汇片段当作主录音 |
| 音频规则 `queryParameter`                        | 从播放器链接的查询参数中取出真正的公开资源地址                             |
| `transcript.kind: inline`                        | 按候选选择器查找有效原文区域，支持多个非嵌套根和排除节点                   |
| `transcript.kind: linked`                        | 根据链接文字和路径定位配套 TXT、SRT、VTT、HTML、PDF 或 EPUB                |

字段提取使用 CSS 与声明式变换，规则文件不执行脚本。没有有效主音频或正文时停止并给出原因，不会退回整页导航、测验或随便一段 MP3。换成另一种开源网页解析器时，保留 `WebPageParserPort` 与相同规则语义、契约样本即可。

## 嵌入音频

精选来源的公开 SoundCloud 播放器及独立视频链接导入都使用 [yt-dlp](https://github.com/yt-dlp/yt-dlp) 提取公开媒体。首次使用会在数据目录 `tools/yt-dlp/2026.08.19/` 下载固定的官方独立可执行文件，并验证官方 SHA-256 清单；后续复用。也可通过 `LISTENING_YT_DLP` 指定已安装的可执行文件。

工具只解析公开媒体，不读取用户浏览器 Cookies；返回直接 HTTPS 音频后，仍通过有域名、大小和网络地址检查的下载器保存。显式选择视频导入时，yt-dlp 可尝试提取受支持来源的音轨与所选语言字幕。其他嵌入播放器仍受 yt-dlp 当前支持范围与网站访问策略限制，网页正文提取引擎和文字解析器保持独立。

## 用户维护的文章 CSS 规则库

面向使用者的选择器查找步骤、字段说明、可导入 JSON 和 API 配置示例见 [解析与 API 指南](PARSER_AND_API_GUIDE.md)，也可在站内“解析规则库 → 网页解析与导入帮助”展开阅读。

发现页的“解析规则库”管理通用文章解析规则，运行时文件为数据目录中的 `parser-rules.json`。内置规则只能启用/停用、复制为自定义项或恢复默认；自定义规则支持新建、编辑和删除。更新带 `expectedVersion`，旧版本保存会返回冲突，要求重新载入后再改。

规则字段包括 id、版本、适用 hosts、正文选择器、可选标题选择器、排除选择器和可选音频元素选择器/属性。CSS 选择器作为数据保存，不支持用户脚本、任意插件执行或联网社区商城。规则通过 JSON schemaVersion 1 导入/导出；完整数据备份包含这份用户规则文件。它与上文供精选来源使用的 `source-rules.json` profile 不同，后者以及 yt-dlp 工具缓存需要单独保留。

网页正文预览走 `/api/v1/imports/preview`，导入任务走 `/api/v1/imports/url`。预览只解析网页正文、字数和候选音频，不会下载音频或视频；音频与视频链接直接提交导入任务。网页正文默认尝试 Readability，用户明确指定规则后使用 Cheerio CSS 选择器。提取为空、内容不足或规则不匹配时应修正规则或改用手动上传/粘贴。

## 视频链接和字幕边界

链接导入的 `video` 类型（或识别出的常见 YouTube / Bilibili 地址）使用固定版本 [yt-dlp 2026.08.19](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.08.19) 获取支持来源的音轨，使用 [FFmpeg](https://www.ffmpeg.org/documentation.html) 转成统一音频，并尝试获取所选语言的人工或自动 VTT/SRT 字幕。只在实际发现并下载字幕后将其作为正文；没有可用字幕时材料只有音频，需要后续转写或手动补充文字。

YouTube 与 Bilibili 分别实现 `VideoSourceParser`，平台域名、提取参数和媒体访问策略独立。用户输入的页面地址仍使用 HTTPS 默认端口；Bilibili 返回的 `bilivideo.cn` / `bilivideo.com` 媒体 CDN 可使用 HTTPS 8082 端口。这是该适配器的限定规则，不放宽普通网页或其他域名的端口限制。下载和重定向仍校验公网地址。

平台支持、访问限制、地域策略、字幕语言和本机网络都会影响结果。yt-dlp 不保证任何链接均可下载；本流程不读取浏览器 Cookies，也不会把失败解释为已取得字幕。网络访问被阻止或不稳定时，使用错误状态或本地文件导入，不把一次真实来源成功扩展为对所有站点的保证。

首次安装工具需要访问 GitHub。安装或提取失败会保留为可重试任务，不会改用词汇片段，也不会将无音频结果发布为练习。

## 验证与诊断

任务状态、历史和 OCR 检查点保存在当前本地数据目录，可在该目录下重启 worker 后续跑。完整备份不包含任务队列、任务检查点或待处理上传文件；恢复备份不能续传这些文件或恢复远端任务轮询。已生成材料的文字、引用媒体和来源证据进入备份。

公开 DNS 校验在本机 DNS 返回代理合成地址时使用 DoH 解析，并把 HTTPS 连接固定到已校验的公网地址。单个解析请求失败或合法的无记录响应不会覆盖另一个成功结果；若全部请求失败或没有可信公网地址，任务保留明确错误，可在网络恢复后重新开始。

```bash
pnpm source:inspect elllo https://www.elllo.org/english/Mixer126/T150-Badhabit.htm
pnpm exec vitest run packages/sources packages/materials packages/runtime/src/external-audio.test.ts
pnpm test:sources
```

`source:inspect` 只读取页面、应用规则并解析正文，打印命中的规则版本、正文选择器、音频类型、段落数量和警告；不创建材料或下载音频。`test:sources` 在临时目录运行真实后台导入，覆盖新版 ELLLO 150、旧版 ELLLO 96 和 British Council，结束后清理临时素材，不使用模型密钥。独立文章预览使用 Readability 默认路径，CSS 规则命中时使用 Cheerio 路径；视频抓取由单独的 URL 导入任务执行。

固定测试还包括一个与这两个网站完全不同的合成网站：只提供 JSON 规则即可发现和解析课程；页面改名后，仅更新选择器就能恢复。这用于约束解析器的通用性。

当前引擎处理服务器响应 HTML 中已有的内容。jsdom 只提供 DOM，不会执行网页代码；需要登录、客户端 JavaScript 渲染后才出现的正文，或来源没有可获取主音频时，仍需其他授权来源或媒体适配器。“通用”不等于任意网站都能无需配置和校对地导入。
