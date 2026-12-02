import { StudioSummary } from '../../components/studio-summary';
import { useLanguage } from '../../i18n/context';
import { getProviderGuideUrl } from '../../api/model-settings-api';

export function ProviderGuide() {
  const { t, locale } = useLanguage();
  return (
    <details className="settings-guide">
      <StudioSummary>{t('接入指南', 'Connection guide')}</StudioSummary>
      <ol>
        <li>
          {t(
            '选择预设或填写服务地址与密钥。同一服务商可包含各自使用 Chat Completions、Responses 或语音转写协议的模型。',
            'Choose a preset or enter a service URL and key. Models within one account can use different protocols, such as Chat Completions, Responses, and audio transcription.',
          )}
        </li>
        <li>
          {t(
            '拉取模型后核对每项的协议与能力，再逐项测试。语音合成、向量嵌入、重排及生图或视频列在「暂不支持」中。',
            'Fetch models, review their protocols and capabilities, then test them individually. Speech synthesis, embeddings, rerankers, and image or video generation appear under Unsupported.',
          )}
        </li>
        <li>
          {t(
            '一键应用会更新匹配的默认文字、字幕视觉或语音模型。翻译、挖空和摘要也可单独分配。',
            'Quick apply sets matching default text, subtitle vision, or speech models. Translation, cloze, and summaries can be assigned separately.',
          )}
        </li>
      </ol>
      <a href={getProviderGuideUrl(locale)} target="_blank" rel="noreferrer">
        {t('打开完整接入指南', 'Open the full integration guide')}
      </a>
    </details>
  );
}
