import {
  AlertCircle,
  CalendarDays,
  BookMarked,
  BookOpen,
  BookOpenCheck,
  Copy,
  HardDrive,
  Home,
  Library,
  ListMusic,
  LoaderCircle,
  Menu,
  Minus,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Radio,
  Settings2,
  Sparkles,
  Square,
  ChevronRight,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState, type MouseEvent } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import type { TaskSummary } from '@listening/contracts';
import { refreshShortcuts, useWindowShortcuts } from '../lib/shortcut-settings';
import { useApi } from '../api/context';
import { taskApi } from '../api/task-api';
import { BrandMark } from './brand-mark';
import { LanguageToggle } from '../i18n/language-toggle';
import { QuickPalette } from '../theme/palette-picker';
import { useCopy } from '../i18n/context';
import { usePlatform } from '../platform/context';
import { desktopWindow } from '../platform/desktop';
import type { PlatformStorage } from '../platform/storage';
import type { ShellOutlet } from './shell-outlet';
import './app-shell.css';

const studyItems = [
  { to: '/', label: '今日', icon: Home, end: true },
  { to: '/collections', label: '我的合集', icon: BookMarked },
  { to: '/plan', label: '每日计划', icon: CalendarDays },
  { to: '/reviews', label: '复习队列', icon: BookOpenCheck },
  { to: '/errors', label: '错词归纳', icon: Sparkles },
];

const materialItems = [
  { to: '/materials', label: '材料库', icon: Library },
  { to: '/discover?tab=sources', label: '发现来源', english: 'Discover sources', icon: Radio },
];

const utilityItems = [
  { to: '/jobs', label: '处理任务', icon: ListMusic },
  { to: '/settings', label: '设置', icon: Settings2 },
];

const mobileNavItems = [
  { to: '/', label: '今日', icon: Home, end: true },
  { to: '/collections', label: '合集', icon: BookMarked },
  { to: '/materials', label: '材料', icon: BookOpen },
  { to: '/errors', label: '错词', icon: Sparkles },
  { to: '/reviews', label: '复习', icon: BookOpenCheck },
];

const railStorageKey = 'listening.sidebar.rail';
const failedTasksKey = 'listening.jobs.seen-failures';
const noWindowDrag = 'button, a, input, textarea, summary, [role="dialog"], [data-no-drag]';

function readSeenFailures(storage: PlatformStorage): Set<string> {
  try {
    const value: unknown = JSON.parse(storage.get(failedTasksKey) ?? '[]');
    if (Array.isArray(value)) return new Set(value.filter((item) => typeof item === 'string'));
  } catch {
    // Treat an unreadable preference as an empty history.
  }
  return new Set();
}

const badgeCount = (count: number) => (count > 99 ? '99+' : String(count));

function readRailPreference(storage: PlatformStorage): boolean | null {
  const value = storage.get(railStorageKey);
  return value === null ? null : value === '1';
}

// The transcript and cloze editors need the width more than the navigation labels.
const isEditorRoute = (pathname: string) => /^\/materials\/[^/]+\/edit/.test(pathname);

const pageTitles: Record<string, string> = {
  '/': '今日',
  '/collections': '我的合集',
  '/import-rules': '导入规则库',
  '/plan': '每日计划',
  '/materials': '材料库',
  '/materials/import': '导入材料',
  '/discover': '发现听力材料',
  '/errors': '错词归纳',
  '/reviews': '复习队列',
  '/jobs': '处理任务',
  '/settings': '设置',
};

import { useAppUpdates, UpdatesContext } from '../lib/use-app-updates';
import './app-updates.css';
export function AppShell() {
  const updates = useAppUpdates();
  const t = useCopy();
  const api = useApi();
  const platform = usePlatform();
  const { storage } = platform;
  const [menuOpen, setMenuOpen] = useState(false);
  const [dueCount, setDueCount] = useState<number | null>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const { pathname } = location;
  const [crumb, setCrumb] = useState<{ pathname: string; title: string }>();
  const [jobCounts, setJobCounts] = useState({ active: 0, unread: 0 });
  const [railPreference, setRailPreference] = useState(() => readRailPreference(storage));
  const [windowControls] = useState(desktopWindow);
  const [maximized, setMaximized] = useState(false);
  const rail = railPreference ?? isEditorRoute(pathname);
  function toggleRail() {
    storage.set(railStorageKey, rail ? '0' : '1');
    setRailPreference(!rail);
  }

  useEffect(() => {
    if (!windowControls) return;
    let active = true;
    const syncMaximized = () => {
      void windowControls
        .isMaximized()
        .then((value) => {
          if (active) setMaximized(value);
        })
        .catch(() => undefined);
    };
    syncMaximized();
    window.addEventListener('resize', syncMaximized);
    return () => {
      active = false;
      window.removeEventListener('resize', syncMaximized);
    };
  }, [windowControls]);

  function toggleMaximize() {
    void windowControls
      ?.toggleMaximize()
      .then(setMaximized)
      .catch(() => undefined);
  }

  function onWindowMouseDown(event: MouseEvent<HTMLElement>) {
    if (
      !windowControls ||
      event.button !== 0 ||
      !(event.target instanceof Element) ||
      event.target.closest(noWindowDrag)
    ) {
      return;
    }
    event.preventDefault();
    // Native dragging can capture mouseup before the WebView emits dblclick.
    if (event.detail === 2) toggleMaximize();
    else if (event.detail <= 1) void windowControls.startDragging().catch(() => undefined);
  }

  const summarizeJobs = useCallback(
    (tasks: TaskSummary[], viewed: boolean) => {
      let active = 0;
      const failures: string[] = [];
      for (const task of tasks) {
        if (task.status === 'queued' || task.status === 'running') active++;
        if (task.status === 'failed')
          failures.push(`${task.id}:${task.runAttempt}:${task.updatedAt}`);
      }
      const seen = readSeenFailures(storage);
      const next = viewed ? failures : failures.filter((failure) => seen.has(failure));
      if (seen.size !== next.length || next.some((failure) => !seen.has(failure))) {
        storage.set(failedTasksKey, JSON.stringify(next));
      }
      setJobCounts({ active, unread: failures.length - next.length });
    },
    [storage],
  );
  const viewJobs = useCallback(
    (tasks: TaskSummary[]) => summarizeJobs(tasks, true),
    [summarizeJobs],
  );

  useEffect(() => {
    if (pathname === '/jobs') return; // The task page publishes its own list on each refresh.
    const controller = new AbortController();
    let reading = false;
    const refresh = async () => {
      if (reading || document.hidden) return;
      reading = true;
      try {
        const tasks = await taskApi.list(controller.signal);
        if (!controller.signal.aborted) summarizeJobs(tasks, false);
      } catch {
        // Keep the last known badges while the service is unavailable.
      } finally {
        reading = false;
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 6000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [pathname, summarizeJobs]);

  useEffect(() => {
    let active = true;
    api
      .getStats()
      .then((stats) => {
        if (active) setDueCount(stats.dueReviewCount);
      })
      .catch(() => {
        if (active) setDueCount(null);
      });
    return () => {
      active = false;
    };
  }, [api, pathname]);
  const dueLabel = dueCount ? badgeCount(dueCount) : null;
  useWindowShortcuts({
    'global.models': () => platform.openSettings('models'),
    'global.jobs': () => void navigate('/jobs'),
    'global.help': () => platform.openSettings('shortcuts'),
  });
  useEffect(() => {
    const refresh = () => void refreshShortcuts().catch(() => undefined);
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);
  const parentPath = pathname.startsWith('/materials/')
    ? '/materials'
    : pathname.startsWith('/collections/') || pathname.startsWith('/bookshelf/')
      ? '/collections'
      : pathname.startsWith('/sessions/')
        ? '/'
        : null;
  const title =
    crumb?.pathname === pathname
      ? crumb.title
      : t(
          pageTitles[pathname] ??
            (parentPath === '/'
              ? '单元听写'
              : parentPath === '/collections'
                ? '合集目录'
                : '材料制作'),
        );
  const outlet: ShellOutlet = { setCrumb, viewJobs };

  return (
    <div className={'app-frame' + (rail ? ' app-frame--rail' : '')}>
      {menuOpen ? (
        <button
          className="mobile-scrim"
          aria-label={t('关闭导航')}
          onClick={() => setMenuOpen(false)}
        />
      ) : null}
      <aside className={'sidebar' + (menuOpen ? ' sidebar--open' : '')}>
        <div className="brand-lockup" onMouseDown={windowControls ? onWindowMouseDown : undefined}>
          <div className="brand-mark" aria-hidden="true">
            <BrandMark className="brand-mark__image" width={34} height={34} />
          </div>
          <div>
            <div className="brand-name">{t('听写间')}</div>
          </div>
          <button
            className="sidebar-rail-toggle icon-button"
            onClick={toggleRail}
            aria-label={rail ? t('展开导航') : t('收起导航')}
            data-tooltip={rail ? t('展开导航') : t('收起导航')}
          >
            {rail ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
          </button>
          <button
            className="sidebar-close icon-button"
            onClick={() => setMenuOpen(false)}
            aria-label={t('关闭导航')}
          >
            <X size={18} />
          </button>
        </div>

        <NavLink
          to="/materials/import"
          className="sidebar-create"
          onClick={() => setMenuOpen(false)}
          data-tooltip={rail ? t('添加材料', 'Add material') : undefined}
        >
          <Plus size={17} />
          <span>{t('添加材料', 'Add material')}</span>
        </NavLink>

        <div className="nav-caption">{t('日常学习', 'Study')}</div>
        <nav className="side-nav" aria-label={t('学习导航')}>
          {studyItems.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              data-tooltip={rail ? t(label) : undefined}
              className={({ isActive }) => 'nav-link' + (isActive ? ' nav-link--active' : '')}
              onClick={() => setMenuOpen(false)}
            >
              <Icon size={18} strokeWidth={1.8} />
              <span>{t(label)}</span>
              {to === '/reviews' && dueLabel ? (
                <span
                  className="nav-count"
                  aria-label={t('{0} 项到期', '{0} due', [dueCount ?? 0])}
                >
                  {dueLabel}
                </span>
              ) : null}
            </NavLink>
          ))}
        </nav>

        <div className="nav-caption">{t('材料中心', 'Materials')}</div>
        <nav className="side-nav" aria-label={t('材料中心导航', 'Materials navigation')}>
          {materialItems.map(({ to, label, english, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              data-tooltip={rail ? t(label, english) : undefined}
              className={({ isActive }) =>
                'nav-link' +
                (isActive && pathname !== '/materials/import' ? ' nav-link--active' : '')
              }
              onClick={() => setMenuOpen(false)}
            >
              <Icon size={18} strokeWidth={1.8} aria-hidden="true" />
              <span>{t(label, english)}</span>
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-spacer" />
        <div className="nav-caption">{t('系统', 'System')}</div>
        <nav className="side-nav" aria-label={t('工作台导航')}>
          {utilityItems.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              aria-label={
                to === '/settings' && updates.badge
                  ? t('设置，有新版本', 'Settings, update available')
                  : t(label)
              }
              aria-describedby={
                to === '/jobs' && (jobCounts.active || jobCounts.unread)
                  ? 'sidebar-job-status'
                  : undefined
              }
              data-tooltip={rail ? t(label) : undefined}
              className={({ isActive }) => 'nav-link' + (isActive ? ' nav-link--active' : '')}
              onClick={() => setMenuOpen(false)}
            >
              <Icon size={18} strokeWidth={1.8} />
              <span>{t(label)}</span>
              {to === '/settings' && updates.badge ? (
                <i className="update-dot" aria-hidden="true" />
              ) : null}
              {to === '/jobs' && (jobCounts.active > 0 || jobCounts.unread > 0) ? (
                <span
                  className="nav-count nav-count--jobs"
                  id="sidebar-job-status"
                  aria-live="polite"
                >
                  {jobCounts.active ? (
                    <small
                      className="nav-job-active"
                      data-tooltip={t('{0} 项进行中', '{0} active', [jobCounts.active])}
                      aria-label={t('{0} 项进行中', '{0} active', [jobCounts.active])}
                    >
                      <LoaderCircle size={12} aria-hidden="true" />
                      {badgeCount(jobCounts.active)}
                    </small>
                  ) : null}
                  {jobCounts.unread ? (
                    <small
                      className="nav-job-failed"
                      data-tooltip={t('{0} 项未读失败', '{0} unread failures', [jobCounts.unread])}
                      aria-label={t('{0} 项未读失败', '{0} unread failures', [jobCounts.unread])}
                    >
                      <AlertCircle size={12} aria-hidden="true" />
                      {badgeCount(jobCounts.unread)}
                      <b>{t('失败', 'Failed')}</b>
                    </small>
                  ) : null}
                </span>
              ) : null}
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-footer">
          <span className="sidebar-footer__icon" aria-hidden="true">
            <HardDrive size={16} />
          </span>
          <div>
            <div className="local-status">{t('个人本机空间', 'Local workspace')}</div>
            <div className="storage-note">
              {t('数据仅保存在此设备', 'Data stays on this device')}
            </div>
          </div>
        </div>
      </aside>

      <div className="app-main">
        <header
          className={'topbar' + (windowControls ? ' topbar--desktop' : '')}
          onMouseDown={windowControls ? onWindowMouseDown : undefined}
        >
          <button
            className="mobile-menu icon-button"
            onClick={() => setMenuOpen(true)}
            aria-label={t('打开导航')}
          >
            <Menu size={20} />
          </button>
          <div className="breadcrumb" data-root-page={!parentPath || undefined}>
            <span className="topbar-brand">{t('听写间')}</span>
            {parentPath ? (
              <>
                <Link className="breadcrumb__parent" to={parentPath}>
                  {t(parentPath === '/' ? '今日' : pageTitles[parentPath])}
                </Link>
                <ChevronRight className="breadcrumb__separator" size={14} aria-hidden="true" />
              </>
            ) : null}
            <strong className="breadcrumb__title" aria-current="page" data-tooltip={title}>
              {title}
            </strong>
          </div>
          <div className="topbar-actions">
            <NavLink
              to="/reviews"
              className="due-indicator"
              aria-label={
                dueLabel ? t('复习，{0} 项到期', 'Review, {0} due', [dueCount ?? 0]) : t('复习')
              }
            >
              <BookOpenCheck size={16} />
              <span>{t('复习')}</span>
              {dueLabel ? <span className="due-indicator__count">{dueLabel}</span> : null}
            </NavLink>
            <LanguageToggle />
            <QuickPalette key={location.key} />
            {windowControls && (
              <div className="window-controls" data-no-drag>
                <button
                  type="button"
                  className="window-control"
                  aria-label={t('最小化窗口', 'Minimize window')}
                  onClick={() => void windowControls.minimize().catch(() => undefined)}
                >
                  <Minus size={16} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="window-control"
                  aria-label={
                    maximized ? t('还原窗口', 'Restore window') : t('最大化窗口', 'Maximize window')
                  }
                  onClick={toggleMaximize}
                >
                  {maximized ? (
                    <Copy size={13} aria-hidden="true" />
                  ) : (
                    <Square size={13} aria-hidden="true" />
                  )}
                </button>
                <button
                  type="button"
                  className="window-control window-control--close"
                  aria-label={t('关闭窗口', 'Close window')}
                  onClick={() => void windowControls.close().catch(() => undefined)}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
            )}
          </div>
        </header>
        <main className="page-content">
          <UpdatesContext.Provider value={updates}>
            <Outlet context={outlet} />
          </UpdatesContext.Provider>
        </main>
      </div>
      <nav className="mobile-bottom-nav" aria-label={t('常用页面')}>
        {mobileNavItems.map(({ to, label, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) =>
              'mobile-bottom-nav__link' + (isActive ? ' mobile-bottom-nav__link--active' : '')
            }
            aria-label={
              to === '/reviews' && dueLabel
                ? t('复习，{0} 项到期', 'Review, {0} due', [dueCount ?? 0])
                : t(label)
            }
          >
            <span className="mobile-bottom-nav__icon">
              <Icon size={19} strokeWidth={1.9} />
              {to === '/reviews' && dueLabel ? (
                <span className="mobile-bottom-nav__count" aria-hidden="true">
                  {dueLabel}
                </span>
              ) : null}
            </span>
            <span>{t(label)}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
