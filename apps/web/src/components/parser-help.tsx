import { StudioSummary } from './studio-summary';
import { useCopy } from '../i18n/context';
import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import type { ParserRuleBundle } from '@listening/contracts';
import './parser-help.css';

const exampleBundle: ParserRuleBundle = {
  schemaVersion: 1,
  rules: [
    {
      id: 'example-listening-article',
      name: 'Example listening article',
      description: 'Extract the article body and its embedded player.',
      version: 1,
      hosts: ['learn.example.com', '*.learn.example.com'],
      contentSelector: 'article .article-body',
      titleSelector: 'h1.article-title',
      excludeSelectors: ['.share-toolbar', '.recommendations', '.advertisement'],
      audioSelector: 'audio source[src], audio[src]',
      audioAttribute: 'src',
    },
  ],
};

const exampleJson = JSON.stringify(exampleBundle, null, 2);
const providerExamples = [
  {
    title: 'Chat Completions',
    value: `服务地址  https://api.example.com/v1\n请求发往  https://api.example.com/v1/chat/completions`,
  },
  {
    title: 'Responses',
    value: `服务地址  https://api.example.com/v1\n请求发往  https://api.example.com/v1/responses`,
  },
  {
    title: 'Messages',
    value: `服务地址  https://api.anthropic.com\n请求发往  https://api.anthropic.com/v1/messages`,
  },
  {
    title: '语音转写',
    value: `服务地址  https://api.example.com/v1\n请求发往  https://api.example.com/v1/audio/transcriptions`,
  },
  {
    title: 'MinerU 文档解析',
    value: `服务地址  https://mineru.net/api/v4\n解析方式  vlm 或 pipeline`,
  },
];

export function ParserHelp() {
  const t = useCopy();
  const [copyStatus, setCopyStatus] = useState('');

  async function copyExample() {
    try {
      await navigator.clipboard.writeText(exampleJson);
      setCopyStatus('JSON 示例已复制。');
    } catch {
      setCopyStatus('复制失败；可以手动选中代码块。');
    }
  }

  return (
    <section className="parser-help" aria-labelledby="parser-help-title">
      <details>
        <StudioSummary id="parser-help-title">{t('网页解析与导入帮助')}</StudioSummary>
        <div className="parser-help__body">
          <p className="parser-help__intro">
            {t(
              '普通文章默认由 Mozilla Readability 提取。网页结构不标准时，可以用 CSS 选择器规则指定正文、标题、排除内容和音频。',
            )}
          </p>

          <nav className="parser-help__toc" aria-label={t('解析器帮助目录')}>
            <a href="#parser-help-inspect">{t('查找选择器')}</a>
            <a href="#parser-help-json">{t('规则 JSON')}</a>
            <a href="#parser-help-use">{t('预览与选择规则')}</a>
            <a href="#parser-help-sources">{t('规则与文件类型')}</a>
            <a href="#provider-protocol-help-title">{t('API 配置与支持协议')}</a>
          </nav>

          <section className="parser-help__section" id="parser-help-inspect">
            <h3>{t('查找网页选择器')}</h3>
            <ol>
              <li>{t('在浏览器打开目标网页，按 F12 或右键选择“检查”。')}</li>
              <li>{t('在开发者工具中选择元素拾取器，再点文章正文或音频播放器。')}</li>
              <li>
                {t('查看被选中元素的标签、id 和 class。例如 ')}
                <code>&lt;article class="story"&gt;</code>
                {t('可写成 ')}
                <code>article.story</code>
                {t('；id 使用 ')}
                <code>#</code>
                {t('，class 使用 ')}
                <code>.</code>
                {t('。', '.')}
              </li>
              <li>
                {t(
                  '选稳定的正文容器和标题，避免使用会随每次发布变化的随机 class 或很长的层级路径。',
                )}
              </li>
              <li>
                {t('排除分享栏、推荐栏和广告，例如 ')}
                <code>.share-toolbar</code>
                {t('、', ', ')}
                <code>.recommendations</code>
                {t('、', ', ')}
                <code>.advertisement</code>
                {t('；每行填一个选择器。')}
              </li>
              <li>
                {t('音频可选 ')}
                <code>audio source[src], audio[src]</code>
                {t(' 并取 ')}
                <code>src</code>
                {t('；下载链接可用')}
                <code>.download-link</code>
                {t(' 并取 ')}
                <code>href</code>
                {t('。', '.')}
              </li>
            </ol>
            <p>
              {t(
                '解析器只读取服务器返回的 HTML，不会运行网页 JavaScript。正文若在页面脚本运行后才出现，需使用可公开访问的原文链接、字幕或本地文件。',
              )}
            </p>
          </section>

          <section className="parser-help__section" id="parser-help-json">
            <div className="parser-help__section-heading">
              <h3>{t('规则 JSON 示例')}</h3>
              <button
                className="button button--outline button--small"
                type="button"
                onClick={() => void copyExample()}
              >
                {copyStatus.startsWith('JSON') ? <Check size={14} /> : <Copy size={14} />}
                {t('复制 JSON')}
              </button>
            </div>
            <pre>
              <code>{exampleJson}</code>
            </pre>
            <dl className="parser-help__fields">
              <dt>id</dt>
              <dd>
                {t('规则唯一标识；以小写字母开头，最多 80 个小写字母、数字、短横线或下划线。')}
              </dd>
              <dt>name / description</dt>
              <dd>{t('规则名称与用途说明；两项都需要填写。')}</dd>
              <dt>version</dt>
              <dd>{t('正整数；新建从 1 开始，编辑时由应用递增。')}</dd>
              <dt>hosts</dt>
              <dd>
                {t('适用主机名数组；例如 learn.example.com，或 *.example.com 匹配根域及子域。')}
              </dd>
              <dt>contentSelector</dt>
              <dd>{t('必填 CSS 选择器，定位正文根节点，例如 article .article-body。')}</dd>
              <dt>titleSelector</dt>
              <dd>{t('可选 CSS 选择器，定位标题，例如 h1.article-title。')}</dd>
              <dt>excludeSelectors</dt>
              <dd>{t('必填数组，可为空；逐项填写正文根节点内要移除的后代选择器。')}</dd>
              <dt>audioSelector</dt>
              <dd>{t('可选 CSS 选择器，定位 audio/source 元素或下载链接。')}</dd>
              <dt>audioAttribute</dt>
              <dd>{t('可选属性名：src 用于媒体元素，href 用于下载链接。')}</dd>
            </dl>
            <p className="parser-help__status" aria-live="polite">
              {t(copyStatus)}
            </p>
            <p>
              {t('把 ')}
              <code>example.com</code>
              {t(
                ' 和选择器替换成真实网页的值。规则 id 以小写字母开头，只能包含小写字母、数字、短横线和下划线。',
              )}
              <code>*.example.com</code>
              {t(' 匹配主域名及其子域名。')}
            </p>
          </section>

          <section className="parser-help__section" id="parser-help-use">
            <h3>{t('创建、导入与预览')}</h3>
            <ul>
              <li>
                {t(
                  '内置规则可以启停、复制成自定义规则或恢复默认，不能直接编辑；自定义规则可以编辑和删除。',
                )}
              </li>
              <li>
                {t('启用并匹配主机名的自定义规则优先于同等匹配的内置规则；更具体的主机范围优先。')}
              </li>
              <li>
                {t(
                  '在“链接导入”选择规则并先预览正文、标题和音频候选，再选中正确音频并提交导入。视频预览只读取元信息，不下载媒体。',
                )}
              </li>
              <li>
                {t('解析失败时检查选择器和页面是否有静态 HTML；手动选中的规则也必须处于启用状态。')}
              </li>
              <li>
                {t(
                  '规则库可导出或导入 JSON，在本机数据目录维护；这不是在线插件商店，也不会执行规则脚本。',
                )}
              </li>
            </ul>
          </section>

          <section className="parser-help__section" id="parser-help-sources">
            <h3>{t('精选来源、链接和本地文件')}</h3>
            <p>
              {t(
                '解析规则用于普通文章的正文和嵌入音频。精选来源的课程目录、课程路径、配套字幕或 PDF 由高级来源 profile 维护；它与文章 CSS 规则是两套配置。普通导入链接需要公开 HTTPS 默认端口地址。',
              )}
            </p>
            <ul>
              <li>{t('音频文件：MP3、M4A、WAV、OGG、FLAC、AAC、OPUS，最大 256 MB。')}</li>
              <li>{t('视频文件：MP4、WEBM、MOV、MKV、AVI，最大 256 MB；导入时提取音轨。')}</li>
              <li>{t('字幕：SRT、VTT；文字文档：TXT、HTML、HTM、PDF、EPUB，最大 50 MB。')}</li>
              <li>
                {t(
                  '扫描 PDF、PNG、JPG、JPEG、WEBP、DOCX、PPTX 使用独立 MinerU 文档解析，最大 50 MB；提交任务时可选 OCR Pipeline 或 MinerU VLM。',
                )}
              </li>
              <li>
                {t(
                  'YouTube 和 Bilibili 链接使用 yt-dlp 平台解析器；是否有字幕取决于来源实际提供的语言。',
                )}
              </li>
            </ul>
          </section>
          <ProviderProtocolHelp />
        </div>
      </details>
    </section>
  );
}

export function ProviderProtocolHelp() {
  const t = useCopy();
  return (
    <section className="provider-protocol-help" aria-labelledby="provider-protocol-help-title">
      <details>
        <StudioSummary id="provider-protocol-help-title">{t('服务地址与接口格式')}</StudioSummary>
        <div className="parser-help__body">
          <p>
            {t('在“设置 → 模型服务”添加服务商时选择协议。下面是各协议实际请求的地址；')}
            <code>example.com</code>
            {t(' 是占位符。')}
          </p>
          <div className="provider-protocol-help__examples">
            {providerExamples.map((example) => (
              <div key={example.title}>
                <h3>{t(example.title)}</h3>
                <pre>
                  <code>{t(example.value)}</code>
                </pre>
              </div>
            ))}
          </div>
          <ul>
            <li>{t('服务地址可以填服务商文档里的 Base URL，也可以直接填完整的接口地址。')}</li>
            <li>
              {t('按服务商文档选协议。请求里有 ')}
              <code>messages</code>
              {t(' 数组，不代表兼容 Anthropic Messages；不支持旧式 ')}
              <code>/v1/completions</code>
              {t('。', '.')}
            </li>
            <li>
              {t(
                '模型旁的“测试”会真的发一次小请求：文字模型检查能否返回结构化 JSON，语音模型发送 1 秒静音。文档解析的提交会创建 MinerU 任务，不是连接测试。',
              )}
            </li>
            <li>
              {t(
                '文档解析使用 MinerU v4 独立任务协议：链接提交/查询任务，文件先请求批次和签名上传地址、上传文件后轮询结果；它不是 OpenAI OCR API。任务可选择 Pipeline（侧重 OCR 文字识别）或 VLM（同时识别文字并解析版面结构）；两种模式都会进行文字识别。',
              )}
            </li>
            <li>
              {t(
                '应用前端调用业务接口；设置里的服务地址是 worker 直接访问的模型/OCR 服务，二者不是同一个 API 网关。',
              )}
            </li>
          </ul>
          <p>
            {t(
              '使用 API 中转服务时，确认它对所选协议的请求和响应格式完全兼容；中转只转发部分字段时，结构化输出可能失败，可在 Chat Completions 服务商里把结构化输出改为 JSON 模式。',
            )}
          </p>
        </div>
      </details>
    </section>
  );
}
