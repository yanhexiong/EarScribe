import { Check, Download, Plus, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type {
  ModelFeatureAssignment,
  ModelFeatureKey,
  ModelSettingsView,
  PublicModelProviderRecord,
} from '@listening/contracts';
import type { DocumentParserSaveInput, ModelSettingsApi } from '../../api/model-settings-api';
import { ErrorState, LoadingState } from '../../components/feedback';
import { DocumentParserCard } from './document-parser-card';
import { FeatureAssignments } from './feature-assignments';
import { describeModelSettingsError } from './model-settings-errors';
import { ProviderDialog } from './provider-dialog';
import { ProviderList } from './provider-list';
import { ProviderGuide } from './provider-guide';
import { useCopy } from '../../i18n/context';
import { confirmAction } from '../../platform/confirm';
import './model-settings.css';

type DialogState =
  { mode: 'closed' } | { mode: 'new' } | { mode: 'edit'; provider: PublicModelProviderRecord };

export function ModelSettingsPanel({ api }: { api: ModelSettingsApi }) {
  const t = useCopy();
  const importFile = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<ModelSettingsView | null>(null);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [savingFeature, setSavingFeature] = useState<ModelFeatureKey | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [savingParser, setSavingParser] = useState(false);
  const [dialog, setDialog] = useState<DialogState>({ mode: 'closed' });

  async function manage(id: string, action: () => Promise<ModelSettingsView>, result: string) {
    setDeletingId(id);
    setNotice('');
    setError('');
    try {
      setView(await action());
      report(result);
    } catch (reason) {
      setError(describeModelSettingsError(reason, '服务商操作失败。', t));
    } finally {
      setDeletingId(null);
    }
  }

  async function exportProviders() {
    try {
      const template = await api.exportModelProviders();
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(template, null, 2)], { type: 'application/json' }),
      );
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'listening-providers.json';
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (reason) {
      setError(describeModelSettingsError(reason, '无法导出服务商配置。', t));
    }
  }

  function mergeProviders(file: File) {
    void manage(
      'import',
      async () => {
        if (file.size > 1024 ** 2)
          throw new Error(
            t('服务商模板不能超过 1 MiB。', 'Provider templates must be no larger than 1 MiB.'),
          );
        return api.importModelProviders(JSON.parse(await file.text()));
      },
      '已导入服务商配置及功能分配。',
    );
  }

  async function load(signal?: AbortSignal) {
    setLoadError('');
    try {
      const next = await api.getModelSettings(signal);
      if (!signal?.aborted) setView(next);
    } catch (reason) {
      if (!signal?.aborted)
        setLoadError(reason instanceof Error ? reason.message : '模型设置暂时无法读取');
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, []);

  function report(message: string) {
    setError('');
    setNotice(message);
  }

  async function assign(feature: ModelFeatureKey, value: ModelFeatureAssignment) {
    if (!view) return;
    setSavingFeature(feature);
    setNotice('');
    setError('');
    try {
      setView(await api.saveFeatureModels({ ...view.features, [feature]: value }));
      report('功能分配已保存。');
    } catch (reason) {
      setError(describeModelSettingsError(reason, '功能分配保存失败', t));
    } finally {
      setSavingFeature(null);
    }
  }

  async function remove(provider: PublicModelProviderRecord) {
    if (
      !(await confirmAction(
        t('删除服务商“{0}”？它保存的密钥也会一起删除。', 'Delete “{0}” and its saved API key?', [
          provider.name,
        ]),
      ))
    )
      return;
    setDeletingId(provider.id);
    setNotice('');
    setError('');
    try {
      setView(await api.deleteModelProvider(provider.id));
      report('已删除服务商“' + provider.name + '”。');
    } catch (reason) {
      setError(describeModelSettingsError(reason, '删除服务商失败', t));
    } finally {
      setDeletingId(null);
    }
  }

  async function saveParser(input: DocumentParserSaveInput): Promise<boolean> {
    setSavingParser(true);
    setNotice('');
    setError('');
    try {
      setView(await api.saveDocumentParser(input));
      report(input.clearApiKey ? '已清除 MinerU 密钥。' : '文档解析服务已保存。');
      return true;
    } catch (reason) {
      setError(describeModelSettingsError(reason, '文档解析服务保存失败', t));
      return false;
    } finally {
      setSavingParser(false);
    }
  }

  if (loadError) return <ErrorState message={t(loadError)} onRetry={() => void load()} />;
  if (!view) return <LoadingState label={t('正在读取模型设置')} />;

  return (
    <div className="model-settings">
      {error ? (
        <div className="notice notice--error" role="alert">
          {t(error)}
        </div>
      ) : notice ? (
        <div className="notice notice--success" role="status">
          <Check size={15} />
          {t(notice)}
        </div>
      ) : null}

      <section
        className="model-settings__block model-routing"
        aria-labelledby="feature-models-title"
      >
        <div className="model-settings__block-head">
          <h3 id="feature-models-title">{t('功能模型路由', 'Models by feature')}</h3>
          <p>{t('每个功能用哪个模型。改动立即保存。')}</p>
        </div>
        <FeatureAssignments
          view={view}
          saving={savingFeature}
          disabled={Boolean(deletingId || savingParser)}
          onChange={(feature, value) => void assign(feature, value)}
        />
      </section>

      <section className="model-settings__block" aria-labelledby="model-providers-title">
        <div className="model-settings__block-head">
          <h3 id="model-providers-title">{t('模型服务商', 'Model providers')}</h3>
          <div className="provider-toolbar">
            <button
              type="button"
              className="button button--quiet button--small"
              onClick={() => importFile.current?.click()}
              disabled={Boolean(deletingId || savingFeature || savingParser)}
              data-tooltip={t(
                '导入会合并服务商，并应用模板中的功能分配。',
                'Import merges providers and applies the template assignments.',
              )}
            >
              <Upload size={15} />
              {t('导入配置', 'Import profiles')}
            </button>
            <input
              type="file"
              accept="application/json,.json"
              ref={importFile}
              hidden
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file) mergeProviders(file);
              }}
            />
            <button
              type="button"
              className="button button--quiet button--small"
              onClick={() => void exportProviders()}
              data-tooltip={t('配置模板不含 API 密钥。', 'Templates omit API keys.')}
            >
              <Download size={15} />
              {t('导出配置', 'Export profiles')}
            </button>
            <button
              type="button"
              className="button button--primary button--small"
              onClick={() => setDialog({ mode: 'new' })}
              disabled={Boolean(deletingId || savingFeature || savingParser)}
            >
              <Plus size={15} /> {t('添加服务商', 'Add provider')}
            </button>
          </div>
        </div>
        <ProviderList
          view={view}
          busy={Boolean(deletingId || savingFeature || savingParser)}
          onApply={(provider) =>
            void manage(provider.id, () => api.activateModelProvider(provider.id), '已应用服务商。')
          }
          onClone={(provider) =>
            void manage(
              provider.id,
              () =>
                api.createModelProvider({
                  name: t('{0} 副本', 'Copy of {0}', [provider.name]).slice(0, 200),
                  protocol: provider.protocol,
                  baseURL: provider.baseURL,
                  models: provider.models,
                  ...(provider.structuredOutput
                    ? { structuredOutput: provider.structuredOutput }
                    : {}),
                }),
              '已克隆服务商，请为副本配置密钥。',
            )
          }
          onTest={(provider, model, signal) => api.testProviderModel(provider.id, model, signal)}
          onEdit={(provider) => setDialog({ mode: 'edit', provider })}
          onDelete={(provider) => void remove(provider)}
        />
        <ProviderGuide />
      </section>
      <DocumentParserCard
        parser={view.documentParser}
        saving={savingParser}
        disabled={Boolean(savingFeature || deletingId)}
        onSave={saveParser}
      />

      {dialog.mode !== 'closed' ? (
        <ProviderDialog
          key={dialog.mode === 'edit' ? dialog.provider.id : 'new'}
          api={api}
          {...(dialog.mode === 'edit' ? { provider: dialog.provider } : {})}
          onSaved={(next) => {
            setView(next);
            report('服务商已保存。');
          }}
          onClose={() => setDialog({ mode: 'closed' })}
        />
      ) : null}
    </div>
  );
}
