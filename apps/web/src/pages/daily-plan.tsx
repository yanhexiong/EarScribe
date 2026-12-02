import {
  ArrowRight,
  BookOpen,
  CalendarDays,
  Check,
  CircleAlert,
  Clock3,
  Headphones,
  Play,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type {
  BookshelfSummary,
  DailyPlanSettings,
  DailyPlanTaskView,
  DailyPlanView,
  UpdateDailyPlanSettingsInput,
} from '@listening/contracts';
import { useApi } from '../api/context';
import { EmptyState, ErrorState, LoadingState } from '../components/feedback';
import { PageHeading } from '../components/page-heading';
import { useCopy, useLanguage } from '../i18n/context';
import { WorkloadTrigger } from '../components/workload-settings';
import { StudyCalendarTrigger } from '../components/study-calendar';
import './library.css';

function taskState(task: DailyPlanTaskView) {
  if (task.status === 'completed') return { label: '已完成', className: 'complete' };
  if (task.status === 'in_progress') return { label: '进行中', className: 'active' };
  if (task.status === 'unavailable') return { label: '暂不可用', className: 'unavailable' };
  return { label: '待开始', className: 'pending' };
}

function PlanTask({
  task,
  onStart,
  busy,
}: {
  task: DailyPlanTaskView;
  onStart: (task: DailyPlanTaskView) => void;
  busy: boolean;
}) {
  const t = useCopy();
  const state = taskState(task);
  const review = task.kind === 'review';
  return (
    <article
      className={'library-plan-task library-plan-task--' + state.className}
      data-testid="plan-task"
      data-task-id={task.id}
      data-status={task.status}
    >
      <span className={'library-task-icon' + (review ? ' library-task-icon--review' : '')}>
        {review ? <BookOpen size={18} /> : <Headphones size={18} />}
      </span>
      <div className="library-task-main">
        <div className="library-task-titleline">
          <strong>
            {review && task.title.startsWith('复习：')
              ? t('复习：{0}', 'Review: {0}', [task.title.slice('复习：'.length)])
              : task.title}
          </strong>
          <span className={'library-task-state library-task-state--' + state.className}>
            {t(state.label)}
          </span>
        </div>
        <div className="library-task-meta">
          <span>{review ? t('复习') : t('听写')}</span>
          <span>
            <Clock3 size={13} />
            {t('约 {0} 分钟', 'About {0} min', [task.estimatedMinutes])}
          </span>
        </div>
      </div>
      <div className="library-task-action">
        {review &&
        task.reviewCardId &&
        task.status !== 'completed' &&
        task.status !== 'unavailable' ? (
          <Link
            className="button button--outline button--small"
            to={'/reviews?cards=' + encodeURIComponent(task.reviewCardId)}
          >
            {t('开始复习')}
            <ArrowRight size={14} />
          </Link>
        ) : null}
        {!review && task.status !== 'unavailable' && task.status !== 'completed' ? (
          <button
            className="button button--tinted button--small"
            disabled={busy}
            onClick={() => onStart(task)}
          >
            <Play size={14} />
            {busy ? t('正在打开…') : task.status === 'in_progress' ? t('继续听写') : t('开始听写')}
          </button>
        ) : null}
        {!review && task.status === 'unavailable' ? (
          <span className="library-task-unavailable">
            <CircleAlert size={14} />
            {t('暂无可用练习')}
          </span>
        ) : null}
      </div>
    </article>
  );
}

export function DailyPlanPage() {
  const api = useApi();
  const { t } = useLanguage();
  const navigate = useNavigate();
  const [settings, setSettings] = useState<DailyPlanSettings | null>(null);
  const [shelves, setShelves] = useState<BookshelfSummary[]>([]);
  const [plan, setPlan] = useState<DailyPlanView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busyKey, setBusyKey] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [nextSettings, nextShelves, nextPlan] = await Promise.all([
        api.getPlanSettings(),
        api.listShelves(),
        api.getTodayPlan(),
      ]);
      setSettings(nextSettings);
      setShelves(nextShelves);
      setPlan(nextPlan);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '今日计划暂时无法加载');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let active = true;
    function refresh() {
      void Promise.all([api.getPlanSettings(), api.getTodayPlan()]).then(
        ([nextSettings, nextPlan]) => {
          if (!active) return;
          setSettings((current) =>
            current && current.version > nextSettings.version ? current : nextSettings,
          );
          setPlan((current) =>
            current?.date === nextPlan.date && current.version > nextPlan.version
              ? current
              : nextPlan,
          );
        },
        () => undefined,
      );
    }
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
    };
  }, [api]);

  async function saveWorkload(input: UpdateDailyPlanSettingsInput) {
    const updated = await api.updatePlanSettings(input);
    setSettings(updated);
    setError('');
    try {
      setPlan(await api.getTodayPlan());
      setNotice(t('今日计划已更新。', 'Today’s plan updated.'));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '今日计划暂时无法加载');
    }
    return updated;
  }

  async function reschedule() {
    if (!plan) return;
    setBusyKey('regenerate');
    setError('');
    setNotice('');
    try {
      setPlan(await api.generateTodayPlan({ regenerate: true, expectedVersion: plan.version }));
      setNotice(
        t(
          '今日计划已重新安排，已开始和已完成的进度已保留。',
          'Today’s plan was rescheduled and your progress was kept.',
        ),
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '今日计划生成失败');
    } finally {
      setBusyKey('');
    }
  }

  async function startTask(task: DailyPlanTaskView) {
    if (task.sessionId && task.status === 'in_progress') {
      navigate('/sessions/' + task.sessionId);
      return;
    }
    if (!task.exerciseVersionId || task.status === 'unavailable') return;
    setBusyKey('task-' + task.id);
    setError('');
    try {
      const session = await api.startPlanTask(task.id);
      navigate('/sessions/' + session.session.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '听写暂时无法开始');
    } finally {
      setBusyKey('');
    }
  }

  return (
    <div className="page-stack library-page library-plan-page">
      <PageHeading
        title={t('每日计划')}
        description={t('按今天可用的练习和复习安排一段稳定的听力时间。')}
      />
      {error ? <ErrorState message={t(error)} onRetry={() => void load()} /> : null}
      {notice ? (
        <div className="library-notice" role="status">
          <Check size={16} />
          {notice}
        </div>
      ) : null}
      {loading ? <LoadingState label={t('正在整理今日计划')} /> : null}
      {!loading && settings ? (
        <>
          <section className="library-plan-section">
            <div className="library-plan-heading">
              <div>
                <h2>{t('今天')}</h2>
                {plan ? (
                  <div className="library-plan-date-row">
                    <StudyCalendarTrigger date={plan.date} />
                    <p>
                      {t(
                        '{0} / {1} 项完成 · 预计 {2} 分钟 · 目标 {3} 分钟',
                        '{0} / {1} complete · {2} min estimated · {3} min goal',
                        [
                          plan.completedCount,
                          plan.tasks.length,
                          plan.estimatedMinutes,
                          plan.targetMinutes,
                        ],
                      )}
                    </p>
                  </div>
                ) : null}
              </div>
              <div className="library-plan-header-actions">
                <WorkloadTrigger
                  settings={settings}
                  shelves={shelves}
                  onSave={saveWorkload}
                  disabled={Boolean(busyKey)}
                />
                {plan ? (
                  <button
                    type="button"
                    className="button button--quiet"
                    disabled={Boolean(busyKey)}
                    onClick={() => void reschedule()}
                  >
                    {t('重新安排', 'Reschedule')}
                  </button>
                ) : null}
              </div>
            </div>
            {plan && plan.estimatedMinutes > plan.targetMinutes ? (
              <div className="library-budget-note" role="status">
                <CircleAlert size={16} />
                <span>
                  {t(
                    '今日预计 {0} 分钟，超过 {1} 分钟的目标。可在学习量中调整任务数量或时间目标。',
                    'Today’s estimated {0} min exceeds your {1} min goal. Adjust the task counts or time goal under workload.',
                    [plan.estimatedMinutes, plan.targetMinutes],
                  )}
                </span>
              </div>
            ) : null}
            {plan?.tasks.length ? (
              <div className="library-plan-tasks">
                {plan.tasks.map((task) => (
                  <PlanTask
                    key={task.id}
                    task={task}
                    busy={busyKey === 'task-' + task.id}
                    onStart={(item) => void startTask(item)}
                  />
                ))}
              </div>
            ) : null}
            {plan && !plan.tasks.length ? (
              <EmptyState
                icon={CalendarDays}
                title={t('今天没有待安排的任务')}
                description={t(
                  '可在调整学习量中修改任务数量和合集范围。',
                  'Adjust your workload to change task counts and collections.',
                )}
              />
            ) : null}
          </section>
        </>
      ) : null}
    </div>
  );
}
