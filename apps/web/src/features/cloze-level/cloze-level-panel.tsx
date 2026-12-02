import { StudioSummary } from '../../components/studio-summary';
import { useCopy, useLanguage } from '../../i18n/context';
import { formatDate } from '../../lib/format';
import { ArrowDown, ArrowRight, ArrowUp } from 'lucide-react';
import type { ClozeLevelHistoryEntry } from '@listening/contracts';
import { levelStep, sessionAccuracy, useClozeLevel } from './use-cloze-level';
import './cloze-level.css';

const CHART_SESSIONS = 30;
const LIST_SESSIONS = 6;
const WIDTH = 240;
const HEIGHT = 84;
const PAD = 6;

/** The learner level over time: the difficulty steps are the progress record. */
export function ClozeLevelPanel() {
  const t = useCopy();
  const state = useClozeLevel();
  const view = state.status === 'ready' ? state.view : null;
  const history = view?.history ?? [];
  const latest = history.at(-1);
  return (
    <section className="level-panel" aria-labelledby="level-panel-title">
      <div className="level-panel__head">
        <h2 id="level-panel-title">{t('听写难度')}</h2>
        {view ? (
          <span className="level-panel__step">
            {view.step}
            <small>/10</small>
          </span>
        ) : null}
      </div>
      {state.status === 'loading' ? (
        <p className="level-panel__note">{t('正在读取练习记录…')}</p>
      ) : state.status === 'rebuilding' ? (
        <p className="level-panel__note">{t('正在整理练习记录，稍后显示难度变化。')}</p>
      ) : state.status === 'error' ? (
        <p className="level-panel__note">{t(state.message)}</p>
      ) : !history.length ? (
        <p className="level-panel__note">
          {t(
            '完成第一次听写后，这里会记录难度怎么随你的答对率变化。新的“听力难点”挖空会按这个难度出题。',
          )}
        </p>
      ) : (
        <>
          <LevelChart history={history.slice(-CHART_SESSIONS)} />
          <p className="level-panel__note">
            {t('最近 {0} 次听写', undefined, [view!.basis.sessions])}
            {latest ? t('，上次答对 {0}%', undefined, [sessionAccuracy(latest.miss)]) : ''}
            {t('。答对率高于 85% 加难，低于 75% 放缓。')}
          </p>
          <details className="level-panel__changes">
            <StudioSummary>{t('每次调整')}</StudioSummary>
            <ol>
              {history
                .slice(-LIST_SESSIONS)
                .reverse()
                .map((entry) => (
                  <LevelChange key={entry.sessionId} entry={entry} />
                ))}
            </ol>
          </details>
        </>
      )}
    </section>
  );
}

function LevelChart({ history }: { history: ClozeLevelHistoryEntry[] }) {
  const t = useCopy();
  const levels = [history[0]!.levelBefore, ...history.map((entry) => entry.levelAfter)];
  const x = (index: number) =>
    levels.length === 1 ? WIDTH / 2 : PAD + (index * (WIDTH - PAD * 2)) / (levels.length - 1);
  const y = (level: number) => HEIGHT - PAD - level * (HEIGHT - PAD * 2);
  // Steps, not slopes: the level holds between sessions and changes when one is completed.
  const path = levels
    .map((level, index) => (index === 0 ? `M${x(0)},${y(level)}` : `H${x(index)}V${y(level)}`))
    .join('');
  const first = levelStep(levels[0]!);
  const last = levelStep(levels.at(-1)!);
  return (
    <svg
      className="level-chart"
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      role="img"
      aria-label={t('最近 {0} 次听写，难度从 {1}/10 到 {2}/10', undefined, [
        history.length,
        first,
        last,
      ])}
    >
      {[0.05, 0.5, 0.95].map((level) => (
        <line
          key={level}
          className="level-chart__grid"
          x1={0}
          x2={WIDTH}
          y1={y(level)}
          y2={y(level)}
        />
      ))}
      <path className="level-chart__line" d={path} />
      {levels.slice(1).map((level, index) => (
        <circle
          key={index}
          className="level-chart__point"
          cx={x(index + 1)}
          cy={y(level)}
          r={2.4}
        />
      ))}
    </svg>
  );
}

function LevelChange({ entry }: { entry: ClozeLevelHistoryEntry }) {
  const { locale, t } = useLanguage();
  const before = levelStep(entry.levelBefore);
  const after = levelStep(entry.levelAfter);
  const direction =
    entry.levelAfter > entry.levelBefore
      ? 'up'
      : entry.levelAfter < entry.levelBefore
        ? 'down'
        : 'same';
  const Icon = direction === 'up' ? ArrowUp : direction === 'down' ? ArrowDown : ArrowRight;
  const label = direction === 'up' ? '加难' : direction === 'down' ? '放缓' : '不变';
  return (
    <li className={'level-change is-' + direction}>
      <span className="level-change__title">{entry.exerciseTitle}</span>
      <span className="level-change__meta">
        {formatDate(entry.completedAt, { month: locale === 'en' ? 'short' : 'numeric' }, locale)}
        {entry.blanks < 3
          ? t(' · 空太少，不计')
          : t(' · 答对 {0}%', undefined, [sessionAccuracy(entry.miss)])}
      </span>
      <span className="level-change__delta">
        <Icon size={13} aria-hidden="true" />
        {t(label)} {before === after ? t('仍 {0}', undefined, [after]) : before + '→' + after}/10
      </span>
    </li>
  );
}
