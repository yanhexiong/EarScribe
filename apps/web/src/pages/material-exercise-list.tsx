import { useCopy } from '../i18n/context';
import type { ExerciseVersion } from '@listening/contracts';
import { Plus, Sparkles } from 'lucide-react';
import { EmptyState } from '../components/feedback';
import { type MaterialWorkflowStage } from '../components/material-workflow-navigation';
import { StatusTag, modeName } from './material-status';
import './materials-processing.css';

import type { MaterialRevision } from '@listening/contracts';
import type { Dispatch, SetStateAction } from 'react';
import type { SetURLSearchParams } from 'react-router-dom';

export function MaterialExerciseList({
  availableVersions,
  selectedVersion,
  revision,
  showAllVersions,
  setShowAllVersions,
  navigateStage,
  setReviewExerciseId,
  setPublicationNotice,
  setSearchParams,
}: {
  availableVersions: Array<{ version: ExerciseVersion }>;
  selectedVersion: ExerciseVersion | undefined;
  revision: MaterialRevision | null;
  showAllVersions: boolean;
  setShowAllVersions: Dispatch<SetStateAction<boolean>>;
  navigateStage: (stage: MaterialWorkflowStage) => void;
  setReviewExerciseId: Dispatch<SetStateAction<string | null>>;
  setPublicationNotice: Dispatch<SetStateAction<string>>;
  setSearchParams: SetURLSearchParams;
}) {
  const t = useCopy();
  return (
    <section className="material-overview-exercises" aria-labelledby="material-overview-title">
      <div className="section-heading">
        <div>
          <h2 id="material-overview-title">{t('练习预览与问题定位')}</h2>
        </div>
        <button
          className="button button--quiet button--small"
          type="button"
          onClick={() => navigateStage('cloze')}
        >
          <Plus size={15} />
          {t('制作或修改挖空')}
        </button>
      </div>
      {availableVersions.length ? (
        <div className="material-overview-exercise-list">
          {(showAllVersions
            ? availableVersions
            : availableVersions.filter(({ version }) => version.id === selectedVersion?.id)
          ).map(({ version }) => (
            <article className="material-overview-exercise" key={version.id}>
              <header className="material-overview-exercise__header">
                <div>
                  <strong>{version.title || t('未命名练习')}</strong>
                  <small>
                    {t('{0} · {1} 句 · {2} 空 · v{3}', undefined, [
                      t(modeName(version.mode)),
                      version.segmentIds.length,
                      version.blankIds.length,
                      version.versionNumber,
                    ])}
                  </small>
                </div>
                <StatusTag status={version.status} />
                <button
                  className="button button--outline button--small"
                  type="button"
                  onClick={() => setReviewExerciseId(version.id)}
                >
                  {t('预览与微调')}
                </button>
                {version.id !== selectedVersion?.id ? (
                  <button
                    className="button button--quiet button--small"
                    type="button"
                    onClick={() => {
                      setPublicationNotice('');
                      setSearchParams(
                        { step: 'overview', exercise: version.id },
                        { replace: true },
                      );
                    }}
                  >
                    {t('选择此方案')}
                  </button>
                ) : (
                  <span className="tag">{t('当前方案')}</span>
                )}
              </header>
              {version.materialRevisionId !== revision?.id ? (
                <p className="material-overview-exercise__version-note">
                  {t('此方案使用较早的文稿版本，预览和生成均使用它对应的原文。')}
                </p>
              ) : null}
            </article>
          ))}
          {availableVersions.length > 1 ? (
            <button
              type="button"
              className="button button--quiet button--small"
              aria-expanded={showAllVersions}
              onClick={() => setShowAllVersions((value) => !value)}
            >
              {showAllVersions
                ? t('收起其他方案')
                : t('查看其他方案（{0}）', undefined, [availableVersions.length - 1])}
            </button>
          ) : null}
        </div>
      ) : (
        <EmptyState
          icon={Sparkles}
          title={t('还没有听写练习')}
          description={t('先完成挖空，再回到总览生成可学习材料。')}
          action={
            <button className="button button--primary" onClick={() => navigateStage('cloze')}>
              {t('进入挖空阶段')}
            </button>
          }
        />
      )}
    </section>
  );
}
