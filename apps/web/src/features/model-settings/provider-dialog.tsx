import { StudioSelect, StudioOption } from '../../components/studio-select';
import { Check, DownloadCloud, LoaderCircle, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  effectiveModelProtocol,
  modelProtocolIssue,
  protocolCapabilities,
  supportsChatStructuredOutput,
  type ModelProviderProtocol,
  type ModelRecord,
  type ModelSettingsView,
  type ModelStructuredOutput,
  type PublicModelProviderRecord,
} from '@listening/contracts';
import type {
  ModelListResult,
  ModelSettingsApi,
  ModelTestResult,
  ProviderSaveInput,
} from '../../api/model-settings-api';
import { RecognitionDialogShell } from '../transcript-workspace/recognition-dialog-shell';
import {
  PROTOCOLS,
  STRUCTURED_OUTPUT_OPTIONS,
  protocolChoices,
  requestEndpoint,
} from './model-catalog';
import type { ConnectionTestState } from './connection-test-line';
import { describeModelSettingsError } from './model-settings-errors';
import { ProviderGuide } from './provider-guide';
import { PROVIDER_PRESETS, type ProviderPreset } from '../../api/model-provider-presets';
import { useCopy } from '../../i18n/context';
import { confirmAction } from '../../platform/confirm';
import { FetchedModels } from './fetched-models';
import { ProviderModelEditor } from './provider-model-editor';
import { modelAtProtocol } from './provider-model-selection';
import { CredentialField } from './credential-field';

type ModelDraft = ModelRecord & { key: string };

interface ProviderDraft {
  name: string;
  protocol: ModelProviderProtocol;
  baseURL: string;
  structuredOutput: ModelStructuredOutput;
  models: ModelDraft[];
}

let modelKeySeed = 0;
const modelKey = () => 'model-' + ++modelKeySeed;

function draftFrom(provider: PublicModelProviderRecord | undefined): ProviderDraft {
  return {
    name: provider?.name ?? '',
    protocol: provider?.protocol ?? 'openai-chat',
    baseURL: provider?.baseURL ?? '',
    structuredOutput: provider?.structuredOutput ?? 'json_schema',
    models: (provider?.models ?? []).map((model) => ({ ...model, key: modelKey() })),
  };
}

function modelsOf(draft: ProviderDraft): ModelRecord[] {
  return draft.models.map(({ id, label, protocol, structuredOutput, capabilities, voice }) => ({
    id: id.trim(),
    ...(label ? { label } : {}),
    ...(protocol ? { protocol } : {}),
    ...(structuredOutput ? { structuredOutput } : {}),
    ...(voice?.trim() ? { voice: voice.trim() } : {}),
    capabilities,
  }));
}

function comparable(draft: ProviderDraft): string {
  return JSON.stringify({
    name: draft.name.trim(),
    protocol: draft.protocol,
    baseURL: draft.baseURL.trim(),
    structuredOutput: supportsChatStructuredOutput(draft) ? draft.structuredOutput : null,
    models: modelsOf(draft),
  });
}

function validate(
  draft: ProviderDraft,
  savedModels: ModelRecord[],
  savedProtocol: ModelProviderProtocol,
): string | null {
  if (!draft.name.trim()) return '请填写服务商名称。';
  if (!requestEndpoint(draft.protocol, draft.baseURL))
    return '服务地址需要以 http:// 或 https:// 开头。';
  const ids = draft.models.map((model) => model.id.trim());
  if (ids.some((id) => !id)) return '有模型还没填写名称。';
  if (new Set(ids).size !== ids.length) return '同一个模型添加了两次。';
  for (const model of draft.models) {
    const old = savedModels.find((item) => item.id === model.id.trim());
    const unchanged =
      old &&
      old.protocol === model.protocol &&
      old.structuredOutput === model.structuredOutput &&
      old.voice === model.voice?.trim() &&
      effectiveModelProtocol(draft, model) ===
        effectiveModelProtocol({ protocol: savedProtocol }, old) &&
      old.capabilities.length === model.capabilities.length &&
      old.capabilities.every((capability) => model.capabilities.includes(capability));
    if (unchanged) continue;
    if (modelProtocolIssue(draft, model)) return '请检查模型能力和传输协议。';
    if (model.capabilities.length === 0)
      return '每个模型至少勾选一种能力，否则任何功能都选不到它。';
  }
  return null;
}

export function ProviderDialog({
  api,
  provider,
  onSaved,
  onClose,
}: {
  api: ModelSettingsApi;
  provider?: PublicModelProviderRecord;
  onSaved: (view: ModelSettingsView) => void;
  onClose: () => void;
}) {
  const t = useCopy();
  const [providerId, setProviderId] = useState(provider?.id ?? null);
  const [keyConfigured, setKeyConfigured] = useState(provider?.keyConfigured ?? false);
  const [draft, setDraft] = useState(() => draftFrom(provider));
  const [baseline, setBaseline] = useState(() => comparable(draftFrom(provider)));
  const savedProvider = useRef(provider);
  const [apiKey, setApiKey] = useState('');
  const [lastSavedKey, setLastSavedKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const saving = useRef(false);
  const [busy, setBusy] = useState<'' | 'save' | 'fetch'>('');
  const [error, setError] = useState('');
  const [fetched, setFetched] = useState<ModelListResult | null>(null);
  const [tests, setTests] = useState<Record<string, ConnectionTestState>>({});
  const fetchController = useRef<AbortController | null>(null);
  const testControllers = useRef(new Map<string, AbortController>());

  useEffect(
    () => () => {
      fetchController.current?.abort();
      for (const controller of testControllers.current.values()) controller.abort();
      testControllers.current.clear();
    },
    [],
  );

  const candidateKey = apiKey.trim();
  const keyChanged = candidateKey !== '' && candidateKey !== lastSavedKey;
  const dirty = comparable(draft) !== baseline || keyChanged || clearKey;
  const endpoint = requestEndpoint(draft.protocol, draft.baseURL);
  const testing = Object.values(tests).some((test) => test.state === 'running');

  function update(patch: Partial<ProviderDraft>) {
    if (saving.current) return;
    setDraft((current) => ({ ...current, ...patch }));
    setError('');
  }

  function invalidateConnection() {
    fetchController.current?.abort();
    setFetched(null);
    for (const controller of testControllers.current.values()) controller.abort();
    testControllers.current.clear();
    setTests({});
    setError('');
  }

  function invalidateModelTest(key: string) {
    testControllers.current.get(key)?.abort();
    testControllers.current.delete(key);
    setTests((current) => {
      const { [key]: _test, ...others } = current;
      return others;
    });
  }

  async function applyPreset(preset: ProviderPreset) {
    if (
      keyChanged &&
      !(await confirmAction(
        t(
          '更换预设会清空已输入的密钥。继续？',
          'Changing presets clears the key you entered. Continue?',
        ),
      ))
    )
      return;
    if (saving.current) return;
    invalidateConnection();
    setApiKey('');
    setClearKey(false);
    update({
      name: preset.name,
      protocol: preset.protocol,
      baseURL: preset.baseURL,
      structuredOutput: preset.structuredOutput ?? 'json_schema',
      models: preset.models.map((model) => ({ ...model, key: modelKey() })),
    });
  }

  function changeProtocol(next: ModelProviderProtocol) {
    if (draft.protocol === next) return;
    invalidateConnection();
    update({
      protocol: next,
      models: draft.models.map((model) => ({
        ...model,
        protocol: effectiveModelProtocol(draft, model),
      })),
    });
  }

  function updateModel(key: string, patch: Partial<ModelRecord>) {
    invalidateModelTest(key);
    update({
      models: draft.models.map((model) => (model.key === key ? { ...model, ...patch } : model)),
    });
  }

  function addModels(records: ModelRecord[]) {
    update({
      models: [...draft.models, ...records.map((record) => ({ ...record, key: modelKey() }))],
    });
  }

  function addModel(protocol?: ModelProviderProtocol) {
    const [capability] = protocolCapabilities(protocol ?? draft.protocol);
    addModels([{ id: '', ...(protocol ? { protocol } : {}), capabilities: [capability!] }]);
  }

  /** Saves pending edits and returns the provider id, or null when saving failed. */
  async function persist(): Promise<string | null> {
    if (saving.current) return null;
    const problem = validate(
      draft,
      savedProvider.current?.models ?? [],
      savedProvider.current?.protocol ?? draft.protocol,
    );
    if (problem) {
      setError(problem);
      return null;
    }
    if (providerId && !dirty) return providerId;
    const input: ProviderSaveInput = {
      name: draft.name.trim(),
      protocol: draft.protocol,
      baseURL: draft.baseURL.trim(),
      models: modelsOf(draft),
      ...(supportsChatStructuredOutput(draft) ? { structuredOutput: draft.structuredOutput } : {}),
      ...(clearKey ? { clearApiKey: true } : keyChanged ? { apiKey: candidateKey } : {}),
    };
    saving.current = true;
    setBusy('save');
    setError('');
    try {
      let id = providerId;
      let view: ModelSettingsView;
      if (id) view = await api.updateModelProvider(id, input);
      else {
        const before = await api.getModelSettings();
        view = await api.createModelProvider(input);
        const known = new Set(before.providers.map((item) => item.id));
        const newProviders = view.providers.filter((item) => !known.has(item.id));
        const added =
          newProviders.length === 1
            ? newProviders
            : newProviders.filter(
                (item) => item.name === input.name && item.baseURL === input.baseURL,
              );
        id = added.length === 1 ? added[0]!.id : null;
      }
      const saved = view.providers.find((item) => item.id === id);
      if (!id || !saved) throw new Error('保存后没有找到这个服务商，请刷新页面。');
      savedProvider.current = saved;
      setProviderId(id);
      setKeyConfigured(saved.keyConfigured);
      setBaseline(comparable(draft));
      if (clearKey) {
        setApiKey('');
        setLastSavedKey('');
      } else if (keyChanged) {
        setLastSavedKey(candidateKey);
      }
      setClearKey(false);
      onSaved(view);
      return id;
    } catch (reason) {
      setError(describeModelSettingsError(reason, '服务商保存失败', t));
      return null;
    } finally {
      saving.current = false;
      setBusy('');
    }
  }

  async function save() {
    if (await persist()) onClose();
  }

  async function fetchModels() {
    if (clearKey) return;
    const id = await persist();
    if (!id) return;
    fetchController.current?.abort();
    setFetched(null);
    const controller = new AbortController();
    fetchController.current = controller;
    setBusy('fetch');
    try {
      const result = await api.fetchProviderModels(id, controller.signal);
      if (!controller.signal.aborted) setFetched(result);
    } catch (reason) {
      if (!controller.signal.aborted)
        setFetched({
          models: [],
          message: describeModelSettingsError(reason, '拉取模型列表失败', t),
        });
    } finally {
      if (fetchController.current === controller) {
        fetchController.current = null;
        setBusy('');
      }
    }
  }

  async function testModel(model: ModelDraft) {
    if (clearKey) return;
    const id = await persist();
    if (!id) return;
    const controller = new AbortController();
    testControllers.current.set(model.key, controller);
    setTests((current) => ({ ...current, [model.key]: { state: 'running', controller } }));
    let result: ModelTestResult;
    try {
      result = await api.testProviderModel(id, model.id.trim(), controller.signal);
    } catch (reason) {
      result = {
        ok: false,
        durationMs: 0,
        message: controller.signal.aborted
          ? '测试已取消。'
          : describeModelSettingsError(reason, '测试请求失败', t),
      };
    }
    if (testControllers.current.get(model.key) !== controller) return;
    testControllers.current.delete(model.key);
    if (controller.signal.aborted) result = { ok: false, durationMs: 0, message: '测试已取消。' };
    setTests((current) => ({ ...current, [model.key]: { state: 'done', result } }));
  }

  async function close() {
    if (saving.current) return;
    if (dirty && !(await confirmAction(t('放弃还没保存的修改？', 'Discard unsaved changes?'))))
      return;
    if (!saving.current) onClose();
  }

  const title = provider ? t('编辑服务商', 'Edit provider') : t('添加服务商', 'Add provider');
  const needsSaveFirst = !providerId || dirty;

  return (
    <RecognitionDialogShell
      title={title}
      className="model-provider-dialog"
      onClose={close}
      footer={
        <>
          <span className="provider-dialog__state" aria-live="polite">
            {error ? (
              <span className="provider-dialog__error">{t(error)}</span>
            ) : dirty ? (
              t('有未保存的修改')
            ) : providerId ? (
              <>
                <Check size={14} aria-hidden="true" />
                {t('已保存')}
              </>
            ) : null}
          </span>
          <button
            type="button"
            className="button button--quiet"
            onClick={close}
            disabled={busy === 'save'}
          >
            {dirty ? t('取消') : t('关闭')}
          </button>
          <button
            type="button"
            className="button button--primary"
            onClick={() => void save()}
            disabled={busy !== '' || (!dirty && providerId !== null)}
          >
            {busy === 'save' ? <LoaderCircle size={16} className="spin" /> : <Check size={16} />}
            {t('保存')}
          </button>
        </>
      }
    >
      <fieldset className="provider-dialog" disabled={busy === 'save'}>
        {!providerId ? (
          <div
            className="provider-presets"
            role="group"
            aria-label={t('服务商预设', 'Provider presets')}
          >
            <strong>{t('快速预设', 'Presets')}</strong>
            <div className="provider-presets__choices">
              {PROVIDER_PRESETS.map((preset) => (
                <button
                  className="button button--outline button--small"
                  disabled={busy !== ''}
                  type="button"
                  key={preset.id}
                  onClick={() => applyPreset(preset)}
                >
                  {t(preset.name)}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <div className="provider-dialog__fields provider-dialog__fields--identity">
          <label className="field-label">
            {t('服务商名称', 'Provider name')}
            <input
              value={draft.name}
              onChange={(event) => update({ name: event.target.value })}
              placeholder={t('例如：DeepSeek、我的网关')}
              maxLength={200}
            />
          </label>
          <div className="provider-dialog__field-stack">
            <label className="field-label">
              {t('服务地址 (Base URL)', 'Service address (Base URL)')}
              <input
                value={draft.baseURL}
                onChange={(event) => {
                  invalidateConnection();
                  update({ baseURL: event.target.value });
                }}
                placeholder={
                  draft.protocol === 'anthropic-messages'
                    ? 'https://api.anthropic.com'
                    : 'https://api.example.com/v1'
                }
                inputMode="url"
                spellCheck={false}
              />
            </label>
            <p className="provider-dialog__endpoint">
              {endpoint ? (
                <>
                  {t('请求发往')} <code>{endpoint}</code>
                </>
              ) : (
                t('支持 Base URL 或完整的请求地址。', 'Enter a base URL or a full endpoint URL.')
              )}
            </p>
          </div>
        </div>

        <div
          className="provider-dialog__fields provider-dialog__fields--credentials"
          data-chat-output={supportsChatStructuredOutput(draft) || undefined}
        >
          <CredentialField
            configured={keyConfigured}
            value={apiKey}
            clearPending={clearKey}
            disabled={busy === 'save'}
            onChange={(value) => {
              invalidateConnection();
              setApiKey(value);
            }}
            onClear={() => {
              invalidateConnection();
              setClearKey(true);
            }}
            onUndoClear={() => {
              invalidateConnection();
              setClearKey(false);
            }}
          />
          <label className="field-label">
            {t('新建模型默认协议', 'Default protocol for new models')}
            <StudioSelect
              value={draft.protocol}
              onValueChange={(selectedValue) =>
                changeProtocol(selectedValue as ModelProviderProtocol)
              }
              data-tooltip={t(
                '用于新建模型与拉取模型列表。',
                'Used for new models and catalog discovery.',
              )}
            >
              {PROTOCOLS.map(({ id, name }) => (
                <StudioOption key={id} value={id}>
                  {name}
                </StudioOption>
              ))}
            </StudioSelect>
          </label>
          {supportsChatStructuredOutput(draft) ? (
            <label className="field-label">
              {t('默认结构化输出', 'Default structured output')}
              <StudioSelect
                value={draft.structuredOutput}
                data-tooltip={t(
                  STRUCTURED_OUTPUT_OPTIONS.find((option) => option.id === draft.structuredOutput)
                    ?.hint ?? '',
                )}
                onValueChange={(selectedValue) => {
                  invalidateConnection();
                  update({ structuredOutput: selectedValue as ModelStructuredOutput });
                }}
              >
                {STRUCTURED_OUTPUT_OPTIONS.map((option) => (
                  <StudioOption key={option.id} value={option.id}>
                    {t(option.name)}
                  </StudioOption>
                ))}
              </StudioSelect>
            </label>
          ) : null}
        </div>

        <section className="provider-models" aria-labelledby="provider-models-title">
          <div className="provider-models__head">
            <h3 id="provider-models-title">{t('模型')}</h3>
            <div className="provider-models__actions">
              <button
                type="button"
                className="button button--quiet button--small"
                onClick={() => void fetchModels()}
                disabled={busy !== '' || clearKey}
              >
                {busy === 'fetch' ? (
                  <LoaderCircle size={15} className="spin" />
                ) : (
                  <DownloadCloud size={15} />
                )}
                {needsSaveFirst ? t('保存并拉取模型列表') : t('拉取模型列表')}
              </button>
              <button
                type="button"
                className="button button--quiet button--small"
                onClick={() => addModel()}
              >
                <Plus size={15} />
                {t('添加模型', 'Add model')}
              </button>
              <StudioSelect
                className="provider-models__add-type"
                value=""
                aria-label={t('按协议添加模型', 'Add model by protocol')}
                onValueChange={(selectedValue) => addModel(selectedValue as ModelProviderProtocol)}
              >
                <StudioOption value="" disabled>
                  {t('按协议添加', 'Add by protocol')}
                </StudioOption>
                {PROTOCOLS.map(({ id }) => {
                  const [zh, en] = protocolChoices[id];
                  return (
                    <StudioOption key={id} value={id}>
                      {t(zh, en)}
                    </StudioOption>
                  );
                })}
              </StudioSelect>
            </div>
          </div>

          {fetched ? (
            <FetchedModels
              result={fetched}
              existing={new Set(draft.models.map((model) => model.id.trim()))}
              onAdd={(records) => {
                addModels(records);
                setFetched(null);
              }}
              onAddManual={(model) => addModels([model])}
              onDismiss={() => setFetched(null)}
            />
          ) : null}

          {draft.models.length === 0 && !fetched ? (
            <p className="provider-models__empty">
              {t('还没有模型。拉取服务商的模型列表，或者手动填写模型名称。')}
            </p>
          ) : draft.models.length ? (
            <>
              <div className="provider-models__columns" aria-hidden="true">
                <span>{t('模型 ID', 'Model ID')}</span>
                <span>{t('协议', 'Protocol')}</span>
                <span>{t('能力', 'Capabilities')}</span>
                <span>{t('请求路径', 'Request path')}</span>
              </div>
              <ul className="provider-models__list">
                {draft.models.map((model) => (
                  <ProviderModelEditor
                    key={model.key}
                    provider={draft}
                    model={model}
                    test={tests[model.key]}
                    needsSave={needsSaveFirst}
                    busy={busy !== '' || testing || clearKey}
                    onEdit={(patch) => updateModel(model.key, patch)}
                    onProtocol={(next) =>
                      updateModel(
                        model.key,
                        modelAtProtocol(model, effectiveModelProtocol(draft, model), next),
                      )
                    }
                    onTest={() => void testModel(model)}
                    onRemove={() => {
                      invalidateModelTest(model.key);
                      update({ models: draft.models.filter((item) => item.key !== model.key) });
                    }}
                  />
                ))}
              </ul>
            </>
          ) : null}
          <p className="provider-dialog__hint">
            {t(
              '画面字幕识别需要图片能力。语音转写使用 Audio Transcriptions，语音合成使用 Audio Speech。',
              'Subtitle vision requires image capability. Use Audio Transcriptions for recognition and Audio Speech for synthesis.',
            )}
          </p>
        </section>
        <ProviderGuide />
      </fieldset>
    </RecognitionDialogShell>
  );
}
