import {
  ArrowRight,
  AudioLines,
  BookOpenCheck,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  FileAudio2,
  FileCheck2,
  FilePenLine,
  Headphones,
  Library,
  ListChecks,
  Play,
  Plus,
  Radio,
  Sparkles,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type {
  DailyPlanView,
  DerivedRebuildProgress,
  MaterialListItem,
  StudyStats,
} from '@listening/contracts';
import { useApi } from '../api/context';
import { derivedRebuildProgress, isDerivedRebuilding } from '../api/http-api';
import type { SessionSummary } from '../api/types';
import { DerivedRebuildNotice, ErrorState, LoadingState } from '../components/feedback';
import { PageHeading } from '../components/page-heading';
import { browserCalendarDate, StudyCalendarTrigger } from '../components/study-calendar';
import { ClozeLevelPanel } from '../features/cloze-level/cloze-level-panel';
import { useLanguage } from '../i18n/context';
import { formatDate, formatDuration, formatRelative, formatSourceName } from '../lib/format';
import { useDerivedRebuildRefresh } from '../lib/use-derived-rebuild-refresh';
import './dashboard.css';

export function DashboardPage() {
  const { t } = useLanguage();
  const api = useApi();
  const [stats, setStats] = useState<StudyStats | null>(null);
  const [materials, setMaterials] = useState<MaterialListItem[] | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [plan, setPlan] = useState<DailyPlanView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [rebuildMessage, setRebuildMessage] = useState<string | null>(null);
  const [rebuildProgress, setRebuildProgress] = useState<DerivedRebuildProgress>();

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [statsResult, materialsResult, sessionsResult, nextPlan] = await Promise.allSettled([
        api.getStats(),
        api.listMaterials(),
        api.listSessions(),
        api.getTodayPlan(),
      ]);
      const results = [statsResult, materialsResult, sessionsResult];
      const rebuild = results.find(
        (result) => result.status === 'rejected' && isDerivedRebuilding(result.reason),
      );
      if (rebuild?.status === 'rejected' && isDerivedRebuilding(rebuild.reason)) {
        setStats(null);
        setRebuildMessage(rebuild.reason.message);
        setRebuildProgress(derivedRebuildProgress(rebuild.reason));
      } else {
        setRebuildMessage(null);
        setRebuildProgress(undefined);
        if (statsResult.status === 'fulfilled') setStats(statsResult.value);
      }
      if (materialsResult.status === 'fulfilled') setMaterials(materialsResult.value);
      if (sessionsResult.status === 'fulfilled') setSessions(sessionsResult.value);
      setPlan(nextPlan.status === 'fulfilled' ? nextPlan.value : null);

      const failure = results.find(
        (result) => result.status === 'rejected' && !isDerivedRebuilding(result.reason),
      );
      if (failure?.status === 'rejected') {
        setError(
          failure.reason instanceof Error ? failure.reason.message : '工作台数据暂时无法读取',
        );
      }
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);
  useDerivedRebuildRefresh(load, rebuildMessage !== null, loading);

  const activeSession = sessions
    .filter((entry) => entry.session.status === 'in_progress')
    .sort((left, right) =>
      (right.updatedAt ?? right.session.startedAt).localeCompare(
        left.updatedAt ?? left.session.startedAt,
      ),
    )[0];
  const latest = [...(materials ?? [])]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 4);
  const today = new Date();
  const newLibrary = materials?.length === 0 && !activeSession;

  return (
    <div className="page-stack dashboard-page">
      <PageHeading title={t('今日')} actions={<StudyCalendarTrigger />} />
      {rebuildMessage ? (
        <DerivedRebuildNotice message={rebuildMessage} progress={rebuildProgress} />
      ) : null}
      {error ? <ErrorState message={t(error)} onRetry={() => void load()} /> : null}
      <div className="dashboard-main">
        <div className="dashboard-primary">
          {newLibrary ? (
            <FirstDictation />
          ) : materials || activeSession ? (
            <>
              <PracticeFocus session={activeSession} dueCount={stats?.dueReviewCount} plan={plan} />
              {latest.length ? <RecentMaterials materials={latest} /> : null}
            </>
          ) : loading ? (
            <LoadingState label={t('正在整理今天的学习数据')} />
          ) : null}
        </div>
        <DashboardAside stats={stats} sessions={sessions} today={today} />
      </div>
    </div>
  );
}

function FirstDictation() {
  const { t } = useLanguage();
  const steps = [
    t('添加音频或视频，也可以挑选精选来源。', 'Add audio or video, or choose a curated source.'),
    t('校对文稿，选词生成挖空练习。', 'Review the transcript and choose words for the blanks.'),
    t(
      '连续听写并订正，错词会自动排入复习。',
      'Finish the dictation and correct mistakes to add them to review.',
    ),
  ];
  return (
    <section className="dashboard-onboarding" aria-labelledby="first-dictation-title">
      <span className="dashboard-onboarding__icon" aria-hidden="true">
        <Headphones size={26} />
      </span>
      <h2 id="first-dictation-title">{t('开始你的第一次听写', 'Start your first dictation')}</h2>
      <ol>
        {steps.map((step, index) => (
          <li key={step}>
            <span aria-hidden="true">{index + 1}</span>
            {step}
          </li>
        ))}
      </ol>
      <div className="dashboard-onboarding__actions">
        <Link className="button button--primary" to="/materials/import">
          <Plus size={17} aria-hidden="true" />
          {t('添加第一份材料')}
        </Link>
        <Link className="button button--outline" to="/discover?tab=sources">
          <Radio size={16} aria-hidden="true" />
          {t('浏览精选来源')}
        </Link>
      </div>
    </section>
  );
}

function PracticeFocus({
  session,
  dueCount,
  plan,
}: {
  session?: SessionSummary;
  dueCount?: number;
  plan: DailyPlanView | null;
}) {
  const { t } = useLanguage();
  return (
    <section className="dashboard-focus" aria-labelledby="practice-focus-title">
      <h2 id="practice-focus-title">{t('今日练习焦点', 'Practice today')}</h2>
      {session ? (
        <Link
          className="dashboard-session"
          to={'/sessions/' + encodeURIComponent(session.session.id)}
        >
          <span className="dashboard-session__icon" aria-hidden="true">
            <AudioLines size={27} />
          </span>
          <span className="dashboard-session__copy">
            <small>{t('进行中的听写')}</small>
            <strong>{session.materialTitle || t('未命名材料')}</strong>
            <span>
              {t('已完成 {0} / {1} 个片段', undefined, [
                session.completedSegments,
                session.totalSegments,
              ])}
            </span>
            {session.totalSegments > 0 ? (
              <progress
                value={session.completedSegments}
                max={session.totalSegments}
                aria-label={t('听写进度', 'Dictation progress')}
              />
            ) : null}
          </span>
          <span className="dashboard-session__action button button--primary button--small">
            <Play size={15} aria-hidden="true" />
            {t('继续听写', 'Resume dictation')}
          </span>
        </Link>
      ) : (
        <Link className="dashboard-session dashboard-session--idle" to="/materials">
          <span className="dashboard-session__icon" aria-hidden="true">
            <Headphones size={24} />
          </span>
          <span className="dashboard-session__copy">
            <strong>{t('从材料库开始一次听写', 'Start a dictation from your library')}</strong>
          </span>
          <ArrowRight size={18} aria-hidden="true" />
        </Link>
      )}
      <div className="dashboard-shortcuts">
        <Link to="/plan">
          <CalendarDays size={18} aria-hidden="true" />
          <span>
            <strong>
              {plan ? t('查看今日计划', 'View today’s plan') : t('查看每日计划', 'View daily plan')}
            </strong>
            <small>
              {plan
                ? t('已完成 {0} / {1} 项', '{0} of {1} completed', [
                    plan.completedCount,
                    plan.tasks.length,
                  ])
                : t(
                    '查看按每日时长安排的听写与复习',
                    'See dictation and reviews scheduled for your daily time budget',
                  )}
            </small>
          </span>
          <ArrowRight size={15} aria-hidden="true" />
        </Link>
        <Link to="/reviews">
          <BookOpenCheck size={18} aria-hidden="true" />
          <span>
            <strong>{dueCount ? t('开始复习') : t('查看队列')}</strong>
            {dueCount !== undefined ? (
              <small>{t('{0} 项到期', '{0} due', [dueCount])}</small>
            ) : null}
          </span>
          <ArrowRight size={15} aria-hidden="true" />
        </Link>
      </div>
    </section>
  );
}

function RecentMaterials({ materials }: { materials: MaterialListItem[] }) {
  const { locale, t } = useLanguage();
  return (
    <section aria-labelledby="dashboard-recent-title">
      <div className="section-heading">
        <h2 id="dashboard-recent-title">
          {t('最近材料与制作进度', 'Recent materials and progress')}
        </h2>
        <Link className="text-link" to="/materials">
          {t('查看材料库')} <ArrowRight size={15} aria-hidden="true" />
        </Link>
      </div>
      <div className="dashboard-recent">
        {materials.map((material) => {
          const stage = material.workflow?.stage ?? 'transcript';
          const ready = stage === 'overview' && material.workflow?.hasReadyExercise;
          const copy = ready
            ? t('可直接听写', 'Ready for dictation')
            : stage === 'transcript'
              ? t('文稿待校对', 'Review transcript')
              : stage === 'cloze'
                ? t('待生成挖空', 'Create blanks')
                : t('待检查与发布', 'Review and publish');
          const StatusIcon = ready
            ? CheckCircle2
            : stage === 'transcript'
              ? FilePenLine
              : stage === 'cloze'
                ? ListChecks
                : ClipboardCheck;
          const path = '/materials/' + encodeURIComponent(material.id);
          const to = stage === 'overview' ? path : path + '/edit?step=' + stage;
          return (
            <Link to={to} className="dashboard-recent__row" key={material.id}>
              <span className="dashboard-recent__icon" aria-hidden="true">
                <FileAudio2 size={19} />
              </span>
              <span className="dashboard-recent__title">
                <strong>{material.title}</strong>
                <small>
                  {material.series || formatSourceName(material.source, locale)} ·{' '}
                  {formatRelative(material.updatedAt, locale)}
                  {material.durationMs ? ' · ' + formatDuration(material.durationMs) : ''}
                </small>
              </span>
              <span className="dashboard-recent__status" data-ready={ready || undefined}>
                <StatusIcon size={14} aria-hidden="true" />
                {copy}
              </span>
              <ArrowRight className="dashboard-recent__arrow" size={16} aria-hidden="true" />
            </Link>
          );
        })}
      </div>
    </section>
  );
}

function DashboardAside({
  stats,
  sessions,
  today,
}: {
  stats: StudyStats | null;
  sessions: SessionSummary[];
  today: Date;
}) {
  const { locale, t } = useLanguage();
  const activity = new Map<string, number>();
  for (const { session } of sessions) {
    if (session.status !== 'completed' || !session.completedAt) continue;
    const day = browserCalendarDate(new Date(session.completedAt));
    activity.set(day, (activity.get(day) ?? 0) + 1);
  }
  const week = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(today);
    date.setDate(date.getDate() - (6 - index));
    return { date, sessions: activity.get(browserCalendarDate(date)) ?? 0 };
  });
  const busiestDay = Math.max(1, ...week.map((day) => day.sessions));
  const accuracy = stats?.submittedBlankCount
    ? Math.round((stats.correctBlankCount / stats.submittedBlankCount) * 100)
    : null;
  const metrics = stats
    ? [
        { name: t('待复习'), value: stats.dueReviewCount, icon: BookOpenCheck },
        { name: t('累计错空'), value: stats.wrongBlankCount, icon: Headphones },
        { name: t('独立答对'), value: stats.independentSuccessCount, icon: FileCheck2 },
        { name: t('提交空格'), value: stats.submittedBlankCount, icon: Library },
      ]
    : [];
  return (
    <aside className="dashboard-aside">
      {stats ? (
        <section className="dashboard-stats" aria-labelledby="study-summary-title">
          <div className="dashboard-stats__heading">
            <h2 id="study-summary-title">{t('学习概况', 'Study overview')}</h2>
            {accuracy !== null ? (
              <small>{t('首次提交正确率 {0}%', undefined, [accuracy])}</small>
            ) : null}
          </div>
          <dl className="stats-strip">
            {metrics.map(({ name, value, icon: Icon }) => (
              <div className="stat-block" key={name}>
                <dt>
                  <Icon size={15} aria-hidden="true" />
                  {name}
                </dt>
                <dd>{new Intl.NumberFormat(locale).format(value)}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
      <ClozeLevelPanel />
      <section className="dashboard-week" aria-labelledby="study-history-title">
        <div className="dashboard-stats__heading">
          <h2 id="study-history-title">{t('学习记录')}</h2>
          <small>{t('最近 7 天')}</small>
        </div>
        <ol className="dashboard-week__bars" aria-label={t('最近七天提交的听写数量')}>
          {week.map((day) => {
            const count = t('{0} 次', '{0} sessions', [day.sessions]);
            const label = formatDate(day.date.toISOString(), undefined, locale) + ' · ' + count;
            const date = browserCalendarDate(day.date);
            return (
              <li key={date} aria-label={label} data-tooltip={label}>
                <span className="dashboard-week__count" aria-hidden="true">
                  {day.sessions}
                </span>
                <span className="dashboard-week__track" aria-hidden="true">
                  <span style={{ height: (day.sessions / busiestDay) * 100 + '%' }} />
                </span>
                <time
                  dateTime={date}
                  aria-current={date === browserCalendarDate(today) ? 'date' : undefined}
                >
                  {new Intl.DateTimeFormat(locale, { weekday: 'narrow' }).format(day.date)}
                </time>
              </li>
            );
          })}
        </ol>
      </section>
      {stats?.wrongBlankCount ? (
        <Link className="text-link dashboard-mistakes" to="/errors">
          <Sparkles size={16} aria-hidden="true" />
          {t('回看反复出错的地方')}
          <ArrowRight size={15} aria-hidden="true" />
        </Link>
      ) : null}
    </aside>
  );
}
