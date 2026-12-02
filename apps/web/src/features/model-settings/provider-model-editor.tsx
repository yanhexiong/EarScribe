import { StudioSelect, StudioOption, StudioSuggestions } from '../../components/studio-select';
import { AlertTriangle, Mic, Settings2, Trash2, Volume2, X } from 'lucide-react';
import { useId, useState } from 'react';
import {
  effectiveModelProtocol,
  protocolCapabilities,
  type ModelProviderProtocol,
  type ModelRecord,
  type ModelStructuredOutput,
} from '@listening/contracts';
import { useCopy } from '../../i18n/context';
import { ConnectionTestLine, type ConnectionTestState } from './connection-test-line';
import {
  CAPABILITY_LABELS,
  PROTOCOLS,
  protocolChoices,
  requestEndpoint,
  STRUCTURED_OUTPUT_OPTIONS,
} from './model-catalog';

const editorProtocolChoices = {
  ...protocolChoices,
  'openai-audio': ['语音转写 · Audio', 'Audio Transcriptions'],
  'openai-speech': ['语音合成 · Speech', 'Audio Speech (TTS)'],
} as const;

export function ProviderModelEditor({
  model,
  provider,
  test,
  needsSave,
  busy,
  onEdit,
  onProtocol,
  onTest,
  onRemove,
}: {
  model: ModelRecord;
  provider: { protocol: ModelProviderProtocol; baseURL: string };
  test?: ConnectionTestState;
  needsSave: boolean;
  busy: boolean;
  onEdit(patch: Partial<ModelRecord>): void;
  onProtocol(protocol: ModelProviderProtocol): void;
  onTest(): void;
  onRemove(): void;
}) {
  const t = useCopy();
  const protocol = effectiveModelProtocol(provider, model);
  const allowed = protocolCapabilities(protocol);
  const endpoint = requestEndpoint(protocol, provider.baseURL);
  const path = endpoint ? new URL(endpoint).pathname : null;
  const name = model.id || t('未命名', 'Unnamed');
  const [showOutput, setShowOutput] = useState(false);
  const outputId = useId();
  const chat = protocol === 'openai-chat';
  const audioCapability =
    protocol === 'openai-speech' ? 'tts' : protocol === 'openai-audio' ? 'speech' : null;
  const AudioIcon = audioCapability === 'tts' ? Volume2 : Mic;
  const voices =
    /siliconflow/iu.test(provider.baseURL) || /cosyvoice/iu.test(model.id)
      ? ['alex', 'anna', 'bella', 'benjamin', 'claire', 'diana'].map(
          (voice) => `${model.id.trim()}:${voice}`,
        )
      : ['alloy', 'ash', 'coral', 'nova', 'sage'];

  return (
    <li className="provider-model">
      <div className="provider-model__row">
        <input
          className="provider-model__id"
          value={model.id}
          onChange={(event) => onEdit({ id: event.target.value })}
          placeholder={t('例如 deepseek-chat', 'For example, deepseek-chat')}
          aria-label={t('模型名称', 'Model name')}
          spellCheck={false}
          maxLength={200}
        />
        <StudioSelect
          className="provider-model__protocol"
          aria-label={t('模型传输协议', 'Model transport protocol')}
          value={protocol}
          onValueChange={(selectedValue) => {
            setShowOutput(false);
            onProtocol(selectedValue as ModelProviderProtocol);
          }}
        >
          {PROTOCOLS.map((option) => {
            const [zh, en] = editorProtocolChoices[option.id];
            return (
              <StudioOption key={option.id} value={option.id}>
                {t(zh, en)}
              </StudioOption>
            );
          })}
        </StudioSelect>
        <div
          className="provider-model__caps"
          role="group"
          aria-label={t('模型能力', 'Model capabilities')}
        >
          {audioCapability ? (
            model.capabilities.includes(audioCapability) ? (
              <span className="capability-check capability-check--fixed">
                <AudioIcon size={14} aria-hidden="true" />
                {t(CAPABILITY_LABELS[audioCapability])}
              </span>
            ) : (
              <button
                type="button"
                className="button button--outline button--small"
                onClick={() => onEdit({ capabilities: [audioCapability] })}
              >
                <AlertTriangle size={14} aria-hidden="true" />
                {audioCapability === 'tts'
                  ? t('启用语音合成', 'Enable text-to-speech')
                  : t('启用语音', 'Enable speech')}
              </button>
            )
          ) : (
            allowed.map((capability) => (
              <label className="capability-check" key={capability}>
                <input
                  type="checkbox"
                  checked={model.capabilities.includes(capability)}
                  onChange={(event) =>
                    onEdit({
                      capabilities: allowed.filter((item) =>
                        item === capability
                          ? event.target.checked
                          : model.capabilities.includes(item),
                      ),
                    })
                  }
                />
                {t(CAPABILITY_LABELS[capability])}
              </label>
            ))
          )}
        </div>
        <code className="provider-model__endpoint" data-tooltip={endpoint ?? undefined}>
          {path || '—'}
        </code>
        <div className="provider-model__actions">
          {test?.state === 'running' ? (
            <button
              type="button"
              className="button button--quiet button--small"
              onClick={() => test.controller.abort()}
            >
              <X size={14} aria-hidden="true" />
              {t('取消测试', 'Cancel test')}
            </button>
          ) : (
            <button
              type="button"
              className="button button--outline button--small"
              onClick={onTest}
              disabled={busy || !model.id.trim()}
            >
              {needsSave ? t('保存并测试', 'Save and test') : t('测试', 'Test')}
            </button>
          )}
          {chat ? (
            <button
              type="button"
              className="icon-button icon-button--small provider-model__output-toggle"
              aria-label={t('覆盖结构化输出', 'Override structured output')}
              data-tooltip={t('覆盖结构化输出', 'Override structured output')}
              aria-expanded={showOutput}
              aria-controls={outputId}
              data-overridden={Boolean(model.structuredOutput) || undefined}
              onClick={() => setShowOutput((open) => !open)}
            >
              <Settings2 size={15} aria-hidden="true" />
            </button>
          ) : null}
          <button
            type="button"
            className="icon-button icon-button--small"
            aria-label={t('移除模型 {0}', 'Remove model {0}', [name])}
            data-tooltip={t('移除模型 {0}', 'Remove model {0}', [name])}
            onClick={onRemove}
          >
            <Trash2 size={15} />
          </button>
        </div>
      </div>
      {protocol === 'openai-speech' ? (
        <label className="provider-model__output provider-model__voice">
          <span>{t('音色 (Voice)', 'Voice')}</span>
          <StudioSuggestions
            suggestions={voices}
            value={model.voice ?? ''}
            placeholder={t('服务商默认音色', 'Provider default voice')}
            maxLength={200}
            spellCheck={false}
            onValueChange={(value) => onEdit({ voice: value || undefined })}
          />
        </label>
      ) : null}
      {chat ? (
        <div id={outputId} hidden={!showOutput}>
          <label className="provider-model__output">
            <span>{t('结构化输出', 'Structured output')}</span>
            <StudioSelect
              aria-label={t('模型结构化输出', 'Model structured output')}
              value={model.structuredOutput ?? ''}
              onValueChange={(selectedValue) =>
                onEdit({
                  structuredOutput: (selectedValue || undefined) as
                    ModelStructuredOutput | undefined,
                })
              }
            >
              <StudioOption value="">{t('跟随服务商默认', 'Use provider default')}</StudioOption>
              {STRUCTURED_OUTPUT_OPTIONS.map((option) => (
                <StudioOption key={option.id} value={option.id}>
                  {t(option.name)}
                </StudioOption>
              ))}
            </StudioSelect>
          </label>
        </div>
      ) : null}
      {test ? (
        <ConnectionTestLine test={test} timeoutSeconds={55} className="provider-model__test" />
      ) : null}
    </li>
  );
}
