import { StudioSummary } from '../../components/studio-summary';
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  Copy,
  KeyRound,
  Pencil,
  PlugZap,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ModelSettingsView, PublicModelProviderRecord } from '@listening/contracts';
import {
  acceptsKeylessChat,
  effectiveModelProtocol,
  modelSupportsCapability,
} from '@listening/contracts';
import { FEATURES } from './model-catalog';
import { useCopy } from '../../i18n/context';
import type { ModelTestResult } from '../../api/model-settings-api';
import { ConnectionTestLine, type ConnectionTestState } from './connection-test-line';
import { ModelBadge, savedModelCategory } from './model-badges';

export function ProviderList({
  view,
  busy,
  onEdit,
  onDelete,
  onApply,
  onClone,
  onTest,
}: {
  view: ModelSettingsView;
  busy: boolean;
  onEdit: (provider: PublicModelProviderRecord) => void;
  onDelete: (provider: PublicModelProviderRecord) => void;
  onApply: (provider: PublicModelProviderRecord) => void;
  onClone: (provider: PublicModelProviderRecord) => void;
  onTest: (
    provider: PublicModelProviderRecord,
    model: string,
    signal: AbortSignal,
  ) => Promise<ModelTestResult>;
}) {
  const t = useCopy();
  if (!view.providers.length)
    return (
      <p className="provider-list__empty">
        {t(
          '还没有服务商。添加服务商后即可一键应用或单独分配模型。',
          'No providers yet. Add one to apply it in one click or assign individual models.',
        )}
      </p>
    );
  return (
    <ul className="provider-list">
      {view.providers.map((provider) => (
        <ProviderRow
          key={provider.id}
          provider={provider}
          usedBy={usedBy(view, provider.id)}
          active={view.resolvedFeatures.defaultText.providerId === provider.id}
          defaultModel={
            view.resolvedFeatures.defaultText.providerId === provider.id
              ? view.resolvedFeatures.defaultText.model
              : null
          }
          busy={busy}
          onEdit={() => onEdit(provider)}
          onDelete={() => onDelete(provider)}
          onApply={() => onApply(provider)}
          onClone={() => onClone(provider)}
          onTest={(model, signal) => onTest(provider, model, signal)}
        />
      ))}
    </ul>
  );
}

function usedBy(view: ModelSettingsView, providerId: string): string[] {
  return FEATURES.filter(
    (feature) => view.resolvedFeatures[feature.key].providerId === providerId,
  ).map((feature) => feature.name);
}

function ProviderRow({
  provider,
  usedBy,
  busy,
  active,
  defaultModel,
  onEdit,
  onDelete,
  onApply,
  onClone,
  onTest,
}: {
  provider: PublicModelProviderRecord;
  usedBy: string[];
  busy: boolean;
  active: boolean;
  defaultModel: string | null;
  onEdit: () => void;
  onDelete: () => void;
  onApply: () => void;
  onClone: () => void;
  onTest: (model: string, signal: AbortSignal) => Promise<ModelTestResult>;
}) {
  const t = useCopy();
  const usableModels = provider.models.filter((item) =>
    item.capabilities.some((capability) => modelSupportsCapability(provider, item, capability)),
  );
  const keylessProtocol = (protocol: typeof provider.protocol) =>
    protocol === 'openai-chat' || protocol === 'openai-speech';
  const localModel = (item: (typeof usableModels)[number]) =>
    keylessProtocol(effectiveModelProtocol(provider, item));
  const canUseWithoutKey =
    acceptsKeylessChat(provider.baseURL) &&
    (provider.models.length
      ? provider.models.some(localModel)
      : keylessProtocol(provider.protocol));
  const model =
    (!provider.keyConfigured && canUseWithoutKey ? usableModels.find(localModel) : undefined) ??
    usableModels.find((item) => item.id === defaultModel) ??
    usableModels[0];
  const [test, setTest] = useState<ConnectionTestState>();
  const controller = useRef<AbortController | null>(null);
  const more = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    setTest(undefined);
    return () => {
      controller.current?.abort();
      controller.current = null;
    };
  }, [provider, model?.id]);

  function closeMore() {
    if (!more.current?.open) return;
    more.current.open = false;
    more.current.querySelector('summary')?.focus();
  }

  async function testConnection() {
    if (!model) return;
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    setTest({ state: 'running', controller: next });
    try {
      const result = await onTest(model.id, next.signal);
      if (controller.current !== next) return;
      setTest({
        state: 'done',
        result: next.signal.aborted
          ? { ok: false, durationMs: 0, message: '测试已取消。' }
          : result,
      });
    } catch {
      if (controller.current !== next) return;
      setTest({
        state: 'done',
        result: {
          ok: false,
          durationMs: 0,
          message: next.signal.aborted ? '测试已取消。' : '测试请求失败',
        },
      });
    } finally {
      if (controller.current === next) controller.current = null;
    }
  }
  return (
    <li className="provider-row" data-active={active || undefined}>
      <div className="provider-row__main">
        <div className="provider-row__title">
          <h4>{provider.name}</h4>
          <span
            className="provider-activation"
            data-used={usedBy.length > 0 || undefined}
            data-tooltip={
              usedBy.length ? usedBy.map((label) => t(label)).join(t('、', ', ')) : undefined
            }
          >
            {active || usedBy.length ? <CheckCircle2 size={13} /> : <Circle size={13} />}
            {active
              ? t('当前默认文本', 'Default text provider')
              : usedBy.length
                ? t('已用于 {0} 项功能', 'Used by {0} features', [usedBy.length])
                : t('备用', 'Standby')}
          </span>
          {provider.keyConfigured ? (
            <span className="key-state is-saved">
              <KeyRound size={13} />
              {t('密钥已保存', 'Key saved')}
            </span>
          ) : canUseWithoutKey ? (
            <span className="key-state">
              <CheckCircle2 size={13} />
              {provider.models.every(localModel)
                ? t('本机服务无需密钥', 'Local service · key optional')
                : t('本机 Chat 和 TTS 模型无需密钥', 'Local Chat and TTS models · key optional')}
            </span>
          ) : (
            <span className="key-state is-missing">
              <AlertTriangle size={13} />
              {t('未填密钥')}
            </span>
          )}
        </div>
        <p className="provider-row__url">{provider.baseURL}</p>
        {provider.models.length ? (
          <ul
            className="provider-row__models"
            aria-label={t('{0} 的模型', 'Models for {0}', [provider.name])}
          >
            {provider.models.map((model) => {
              const wireProtocol = effectiveModelProtocol(provider, model);
              return (
                <li key={model.id}>
                  <span className="provider-row__model-id" data-tooltip={model.id}>
                    {model.label || model.id}
                  </span>
                  <ModelBadge
                    category={savedModelCategory(wireProtocol, model)}
                    protocol={wireProtocol}
                  />
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="provider-row__note">{t('还没有添加模型。', 'No models added yet.')}</p>
        )}
        {test ? (
          <div className="provider-row__test">
            <ConnectionTestLine test={test} timeoutSeconds={55} className="provider-model__test" />
            {test.state === 'running' ? (
              <button
                type="button"
                className="button button--quiet button--small"
                onClick={() => test.controller.abort()}
              >
                <X size={14} />
                {t('取消测试')}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="provider-row__actions">
        <button
          type="button"
          className="button button--tinted button--small"
          aria-label={active ? t('当前使用 · 一键应用', 'In use · Quick apply') : undefined}
          data-tooltip={active ? t('重新应用这个服务商', 'Reapply this provider') : undefined}
          onClick={onApply}
          disabled={busy || !model}
        >
          {active ? (
            <CheckCircle2 size={14} aria-hidden="true" />
          ) : (
            <Zap size={14} aria-hidden="true" />
          )}
          {active ? t('当前使用', 'In use') : t('一键应用', 'Quick apply')}
        </button>
        <button
          type="button"
          className="button button--outline button--small"
          onClick={onEdit}
          disabled={busy}
        >
          <Pencil size={14} />
          {t('编辑', 'Edit')}
        </button>
        <details
          className="provider-row__more"
          ref={more}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget))
              event.currentTarget.open = false;
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && more.current?.open) {
              event.preventDefault();
              closeMore();
            }
          }}
        >
          <StudioSummary
            className="icon-button icon-button--small"
            aria-label={t('{0} 的更多操作', 'More actions for {0}', [provider.name])}
            data-tooltip={t('更多操作', 'More actions')}
          />
          <div className="provider-row__menu">
            <button
              type="button"
              className="button button--quiet button--small"
              disabled={!model || test?.state === 'running'}
              onClick={() => {
                closeMore();
                void testConnection();
              }}
            >
              <PlugZap size={15} />
              {t('测试默认模型', 'Test default model')}
            </button>
            <button
              type="button"
              className="button button--quiet button--small"
              disabled={busy}
              onClick={() => {
                closeMore();
                onClone();
              }}
            >
              <Copy size={15} />
              {t('克隆配置', 'Clone profile')}
            </button>
            <button
              type="button"
              className="button button--danger-quiet button--small"
              aria-label={t('删除服务商 {0}', 'Delete provider {0}', [provider.name])}
              disabled={busy}
              onClick={() => {
                closeMore();
                onDelete();
              }}
            >
              <Trash2 size={15} />
              {t('删除服务商', 'Delete provider')}
            </button>
          </div>
        </details>
      </div>
    </li>
  );
}
