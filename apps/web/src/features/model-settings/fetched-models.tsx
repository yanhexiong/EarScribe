import { Ban, Check, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FetchedModelCategory, FetchedModelReason, ModelRecord } from '@listening/contracts';
import type { ModelListResult } from '../../api/model-settings-api';
import { useCopy } from '../../i18n/context';
import { CAPABILITY_LABELS } from './model-catalog';
import { categoryCopy, ModelBadge, ModelProtocolBadge } from './model-badges';
import {
  matchesModelFilter,
  modelFilters,
  selectedCatalogModels,
  type ModelFilter,
} from './provider-model-selection';

const filterCopy = {
  recommended: ['推荐可用', 'Recommended'],
  text: categoryCopy.text,
  multimodal: categoryCopy.multimodal,
  asr: categoryCopy.asr,
  tts: categoryCopy.tts,
  unknown: categoryCopy.unknown,
  unsupported: ['暂不支持', 'Unsupported'],
} as const satisfies Record<ModelFilter, readonly [string, string]>;

const reasonCopy: Record<FetchedModelReason, readonly [string, string]> = {
  catalog_metadata: ['依据接口元数据', 'Catalog metadata'],
  model_id: ['依据模型名称', 'Model name'],
  needs_review: ['请核对协议与能力', 'Verify protocol and capabilities'],
  specialized_endpoint: ['请核对专用接口', 'Verify the dedicated endpoint'],
};

export function FetchedModels({
  result,
  existing,
  onAdd,
  onAddManual,
  onDismiss,
}: {
  result: ModelListResult;
  existing: ReadonlySet<string>;
  onAdd: (models: ModelRecord[]) => void;
  onAddManual: (model: ModelRecord) => void;
  onDismiss: () => void;
}) {
  const t = useCopy();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<ModelFilter>('recommended');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    search.current?.focus();
  }, []);

  if (!result.models.length)
    return (
      <div className="fetched-models is-empty" role="status">
        <span>{t(result.message ?? '服务商没有返回模型，请手动填写模型名称。')}</span>
        <button
          type="button"
          className="icon-button icon-button--small"
          aria-label={t('关闭')}
          onClick={onDismiss}
        >
          <X size={15} />
        </button>
      </div>
    );

  const counts = modelFilters.map(
    (key) => [key, result.models.filter((model) => matchesModelFilter(model, key)).length] as const,
  );
  const needle = query.trim().toLowerCase();
  const visible = result.models.filter(
    (model) =>
      matchesModelFilter(model, filter) &&
      (!needle || `${model.id} ${model.label ?? ''}`.toLowerCase().includes(needle)),
  );
  const selected = selectedCatalogModels(result.models, picked, existing);
  const excluded = new Map<FetchedModelCategory, number>();
  for (const model of result.models)
    if (!model.supported) excluded.set(model.category, (excluded.get(model.category) ?? 0) + 1);

  return (
    <section className="fetched-models" aria-label={t('拉取的模型', 'Fetched models')}>
      <div className="fetched-models__head">
        <div className="studio-field-action fetched-models__search">
          <input
            ref={search}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('搜索模型名称或 ID', 'Search by model name or ID')}
            aria-label={t('筛选模型', 'Filter models')}
          />
          {query ? (
            <button
              type="button"
              className="studio-field-action__button"
              aria-label={t('清空搜索', 'Clear search')}
              onClick={() => {
                setQuery('');
                search.current?.focus();
              }}
            >
              <X size={15} aria-hidden="true" />
            </button>
          ) : null}
        </div>
        <button
          type="button"
          className="button button--primary button--small"
          disabled={!selected.length}
          onClick={() => onAdd(selected)}
        >
          {selected.length
            ? t('添加 {0} 个', 'Add {0}', [selected.length])
            : t('添加所选模型', 'Add selected models')}
        </button>
        <button type="button" className="button button--quiet button--small" onClick={onDismiss}>
          {t('收起', 'Collapse')}
        </button>
      </div>
      <div
        className="fetched-models__filters"
        role="group"
        aria-label={t('按模型类型筛选', 'Filter by model type')}
      >
        {counts.map(([key, count]) => {
          const [zh, en] = filterCopy[key];
          return (
            <button
              className="button button--quiet button--small"
              key={key}
              type="button"
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {t(zh, en)} <span>{count}</span>
            </button>
          );
        })}
      </div>
      <ul className="fetched-models__list">
        {visible.map((model) => {
          const added = existing.has(model.id);
          const [zh, en] = model.reason ? reasonCopy[model.reason] : reasonCopy.needs_review;
          const Row = model.supported ? 'label' : 'div';
          return (
            <li key={model.id} className="fetched-model" data-category={model.category}>
              <Row
                className="fetched-model__row"
                data-unavailable={!model.supported || added || undefined}
              >
                {model.supported ? (
                  <input
                    type="checkbox"
                    aria-label={model.id}
                    checked={added || picked.has(model.id)}
                    disabled={added}
                    onChange={() =>
                      setPicked((current) => {
                        const next = new Set(current);
                        if (next.has(model.id)) next.delete(model.id);
                        else next.add(model.id);
                        return next;
                      })
                    }
                  />
                ) : null}
                <span className="fetched-model__details">
                  <span className="fetched-model__identity">
                    <strong>{model.label ?? model.id}</strong>
                    {model.label && model.label !== model.id ? <small>{model.id}</small> : null}
                  </span>
                  <span className="fetched-model__badges">
                    <ModelBadge category={model.category} />
                    {model.protocol ? <ModelProtocolBadge protocol={model.protocol} /> : null}
                    {model.capabilities.length ? (
                      <small>
                        {model.capabilities
                          .map((capability) => t(CAPABILITY_LABELS[capability]))
                          .join(t('、', ', '))}
                      </small>
                    ) : null}
                    {!model.supported ? (
                      <span className="fetched-model__status">
                        <Ban size={13} aria-hidden="true" />
                        {t('需手动指定协议', 'Manual protocol required')}
                      </span>
                    ) : null}
                    {added ? (
                      <span className="fetched-model__status">
                        <Check size={13} aria-hidden="true" />
                        {t('已添加', 'Added')}
                      </span>
                    ) : null}
                    <small className="fetched-model__reason">{t(zh, en)}</small>
                  </span>
                </span>
                {!model.supported && !added ? (
                  <button
                    type="button"
                    className="button button--outline button--small fetched-model__manual"
                    onClick={() =>
                      onAddManual({
                        id: model.id,
                        ...(model.label ? { label: model.label } : {}),
                        protocol: 'openai-chat',
                        capabilities: ['text'],
                      })
                    }
                  >
                    {t('手动添加', 'Add manually')}
                  </button>
                ) : null}
              </Row>
            </li>
          );
        })}
        {visible.length === 0 ? (
          <li className="fetched-models__none">{t('没有匹配的模型', 'No matching models')}</li>
        ) : null}
      </ul>
      <div className="fetched-models__notes">
        {filter !== 'unsupported' && excluded.size ? (
          <p>
            <Ban size={14} aria-hidden="true" />
            {t('暂不支持', 'Unsupported')}{' '}
            <span>
              {[...excluded]
                .map(([category, count]) => {
                  const [zh, en] = categoryCopy[category];
                  return `${t(zh, en)} ${count}`;
                })
                .join(' · ')}
            </span>
          </p>
        ) : null}
        {result.models.some((model) => model.inferred) ? (
          <p>
            {t(
              '模型类型与协议为自动识别建议，添加后可逐项调整。',
              'Types and protocols are suggestions. You can adjust each model after adding it.',
            )}
          </p>
        ) : null}
      </div>
    </section>
  );
}
