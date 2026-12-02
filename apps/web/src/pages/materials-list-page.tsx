import type { MaterialListItem } from '@listening/contracts';
import { ArrowRight, FileAudio2, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../api/context';
import { EmptyState, ErrorState, LoadingState } from '../components/feedback';
import { MaterialDeleteButton } from '../components/material-delete-button';
import { PageHeading } from '../components/page-heading';
import { formatDate, formatDuration, formatSourceName } from '../lib/format';
import { useLanguage } from '../i18n/context';
import './materials-processing.css';

export function MaterialsPage() {
  const { locale, t } = useLanguage();
  const api = useApi();
  const [materials, setMaterials] = useState<MaterialListItem[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [removed, setRemoved] = useState(false);

  async function load() {
    setLoading(true);
    setError('');
    try {
      setMaterials(await api.listMaterials(query));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '材料暂时无法加载');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 180);
    return () => window.clearTimeout(timer);
  }, [query]);

  return (
    <div className="page-stack">
      <PageHeading
        title={t('材料库')}
        description={t('管理音频、原文与已经准备好的听写练习。')}
        actions={
          <Link className="button button--primary" to="/materials/import">
            <Plus size={17} />
            {t('导入材料')}
          </Link>
        }
      />
      <div className="library-toolbar">
        <div className="search-field">
          <span className="search-symbol">⌕</span>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('搜索材料标题、系列或来源')}
            aria-label={t('搜索材料')}
          />
        </div>
        <div className="filter-caption">
          {t('{0} 份材料', 'Materials · {0}', [materials.length])}
        </div>
      </div>
      {removed ? (
        <div className="notice notice--success" role="status">
          {t(
            '材料已从材料库删除，已有学习记录保留。',
            'Material removed. Its study history is still available.',
          )}
        </div>
      ) : null}
      {error ? <ErrorState message={t(error)} onRetry={() => void load()} /> : null}
      {loading ? <LoadingState label={t('正在读取材料库')} /> : null}
      {!loading && !materials.length ? (
        <EmptyState
          icon={FileAudio2}
          title={query ? t('没有匹配的材料') : t('材料库还没有内容')}
          description={
            query
              ? t('换一个标题或来源关键词试试。')
              : t('导入音频和对应文字，或从精选来源开始收集。')
          }
          action={
            <div className="empty-actions">
              {query ? (
                <button
                  type="button"
                  className="button button--primary"
                  onClick={() => setQuery('')}
                >
                  {t('清除搜索')}
                  <ArrowRight size={16} />
                </button>
              ) : (
                <Link className="button button--primary" to="/materials/import">
                  {t('导入材料')}
                  <ArrowRight size={16} />
                </Link>
              )}
              <Link className="button button--quiet" to="/discover?tab=sources">
                {t('发现来源')}
              </Link>
            </div>
          }
        />
      ) : null}
      {!loading && materials.length ? (
        <div className="material-table-wrap">
          <div className="material-table-head">
            <span>{t('材料')}</span>
            <span>{t('来源')}</span>
            <span>{t('时长')}</span>
            <span>{t('更新时间')}</span>
            <span>{t('状态')}</span>
            <span />
          </div>
          <div className="material-table">
            {materials.map((material) => {
              const workflow = (material as MaterialListItem).workflow ?? {
                stage: 'transcript' as const,
                revisionStatus: null,
                exerciseVersionCount: 0,
                hasAudio: Boolean(material.mediaId),
                unalignedSegmentCount: 0,
              };
              const stageLabel =
                workflow.stage === 'overview'
                  ? t('3 总览检查', '3 Review overview')
                  : workflow.stage === 'cloze'
                    ? t('2 待制作挖空', '2 Prepare blanks')
                    : t('1 文稿待校对', '1 Review transcript');
              const stageHint = workflow.unalignedSegmentCount
                ? t('{0} 段待定位', '{0} to align', [workflow.unalignedSegmentCount])
                : !workflow.hasAudio
                  ? t('尚无音频', 'No audio yet')
                  : workflow.revisionStatus === 'ready'
                    ? t('原文已校对', 'Transcript reviewed')
                    : workflow.revisionStatus
                      ? t('原文待校对', 'Transcript needs review')
                      : t('待导入文稿', 'Needs a transcript');
              return (
                <div className="material-list-entry" key={material.id}>
                  <Link className="material-row" to={'/materials/' + material.id}>
                    <span className="material-cell-title">
                      <span className="material-thumb">
                        <FileAudio2 size={18} />
                      </span>
                      <span>
                        <strong>{material.title}</strong>
                        <small>
                          {material.series ||
                            material.chapter ||
                            material.narrator ||
                            t('单篇材料')}
                        </small>
                      </span>
                    </span>
                    <span className="material-cell-muted">
                      {formatSourceName(material.source, locale)}
                    </span>
                    <span className="material-cell-muted">
                      {formatDuration(material.durationMs)}
                    </span>
                    <span className="material-cell-muted">
                      {formatDate(material.updatedAt, undefined, locale)}
                    </span>
                    <span className="material-workflow-status">
                      <strong>{stageLabel}</strong>
                      <small>{stageHint}</small>
                    </span>
                    <ArrowRight className="material-row-arrow" size={16} />
                  </Link>
                  <MaterialDeleteButton
                    materialId={material.id}
                    title={material.title}
                    compact
                    onDeleted={() => {
                      setMaterials((current) =>
                        current.filter((entry) => entry.id !== material.id),
                      );
                      setRemoved(true);
                    }}
                  />
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
