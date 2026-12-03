import {
  ArrowRight,
  CheckCircle2,
  Download,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { useContext, useEffect, useState } from 'react';
import { releaseAsset, releasePage, type UpdatePreferences } from '@listening/contracts';
import { useLanguage } from '../i18n/context';
import { UpdatesContext } from '../lib/use-app-updates';
import { PreviewDialog } from './preview-dialog';
import { ReleaseNotes } from './release-notes';
import { StudioOption, StudioSelect } from './studio-select';

function Switch({
  label,
  on,
  change,
  disabled,
}: {
  label: string;
  on: boolean;
  change: () => void;
  disabled: boolean;
}) {
  return (
    <div className="update-setting">
      <span>{label}</span>
      <button
        className="update-switch"
        role="switch"
        aria-label={label}
        aria-checked={on}
        onClick={change}
        disabled={disabled}
      >
        <i />
      </button>
    </div>
  );
}
const mb = (value: number) => (value / 1_000_000).toFixed(1);
export function AppUpdatesPanel() {
  const model = useContext(UpdatesContext)!;
  const { status: s, run, fault, working } = model;
  const { locale, t } = useLanguage(),
    [open, setOpen] = useState(false),
    [manualMirror, setManualMirror] = useState(false),
    [mirror, setMirror] = useState('');
  const [approved, setApproved] = useState<string | null>(null);
  useEffect(() => {
    if (s?.phase === 'error' || s?.phase === 'available') setApproved(null);
    if (approved && s?.phase === 'verified' && approved === s.candidate?.tag) {
      setApproved(null);
      void run('install', approved);
    }
  }, [approved, s?.phase, s?.candidate?.tag, run]);
  if (!s)
    return (
      <section className="settings-section">
        <h2>{t('关于与版本更新', 'About & Updates')}</h2>
        <button className="button" onClick={() => void run('status')}>
          {t('重新加载', 'Reload')}
        </button>
      </section>
    );
  const p = s.preferences,
    c = s.candidate,
    a = c?.asset;
  const busy = working || ['downloading', 'verifying', 'installing'].includes(s.phase);
  const pref = (v: Partial<UpdatePreferences>) => run('preferences', undefined, v);
  const channel = c?.channel === 'preview' ? t('预发布', 'Preview') : t('稳定版', 'Stable');
  const verified = ['verified', 'installing', 'ready'].includes(s.phase);
  const active = s.phase === 'downloading' || s.phase === 'verifying';
  const distribution =
    s.mode === 'web'
      ? t('自托管 Web 版', 'Self-hosted Web')
      : s.mode === 'windows-nsis'
        ? t('Windows 安装版', 'Windows installed')
        : t('本地便携调试版', 'Local portable debug build');
  const date = (v: string | number) =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(v));
  const error = fault || s.error;
  const errorText =
    error === 'integrity'
      ? t('文件校验失败，更新已停止。', 'Integrity check failed. Update stopped.')
      : error === 'busy'
        ? t(
            '任务或保存正在进行，请稍后重试。',
            'A job or save is active. Try again when it finishes.',
          )
        : error === 'rate-limit'
          ? t('请求过于频繁，请稍后重试。', 'Rate limit reached. Try again later.')
          : error
            ? t(
                '更新请求失败，请检查网络或设置后重试。',
                'Update request failed. Check your connection or settings and retry.',
              )
            : null;
  const check = async () => {
    const next = await run('check');
    if (next?.candidate) setOpen(true);
  };
  const progress = a ? Math.min(100, (100 * s.downloaded) / a.sizeBytes) : 0;
  return (
    <section id="updates" tabIndex={-1} className="settings-section updates-panel">
      <header className="settings-section-heading">
        <h2>{t('关于与版本更新', 'About & Updates')}</h2>
      </header>
      <div className="update-product">
        <img src="/icon-192.png" alt="" width="56" height="56" />
        <div>
          <h3>{t('听写间', 'EarScribe')}</h3>
          <span>
            {distribution} · v{s.version}
          </span>
        </div>
      </div>
      <div className="update-card">
        <div className="update-row">
          <div>
            <strong>
              {c
                ? t('发现新版本', 'Update available')
                : s.lastCheck && !error
                  ? t('已是最新版本', 'Up to date')
                  : t('版本检查', 'Version check')}
            </strong>
            <small>
              {s.lastCheck
                ? t('上次检查 {0}', 'Last checked {0}', [date(s.lastCheck)])
                : t('尚未检查', 'No checks yet')}
            </small>
          </div>
          <button className="button" disabled={busy} onClick={() => void check()}>
            <RefreshCw size={16} />
            {t('检查更新', 'Check for updates')}
          </button>
        </div>
        {c && (
          <button className="update-candidate" onClick={() => setOpen(true)}>
            <span>
              v{c.version} · {channel}
            </span>
            <span>
              {t('查看更新说明', 'View release notes')} <ArrowRight size={15} />
            </span>
          </button>
        )}
        {errorText && !open && <p role="alert">{errorText}</p>}
      </div>
      <div className="update-card">
        <Switch
          label={t('启动时自动检查', 'Auto-check on launch')}
          on={p.autoCheck}
          disabled={busy}
          change={() => void pref({ autoCheck: !p.autoCheck })}
        />
        <Switch
          label={t('包含预发布版本', 'Include prereleases')}
          on={p.includePrerelease}
          disabled={busy}
          change={() => void pref({ includePrerelease: !p.includePrerelease })}
        />
        {s.mode === 'windows-nsis' && (
          <div className="update-setting">
            <span>{t('下载镜像', 'Download mirror')}</span>
            <StudioSelect
              aria-label={t('下载镜像', 'Download mirror')}
              value={manualMirror || p.downloadMirror ? 'custom' : 'official'}
              disabled={busy}
              onValueChange={(v) => {
                setManualMirror(v === 'custom');
                setMirror(p.downloadMirror ?? '');
                if (v === 'official') void pref({ downloadMirror: null });
              }}
            >
              <StudioOption value="official">GitHub</StudioOption>
              <StudioOption value="custom">
                {t('自定义 HTTPS 镜像', 'Custom HTTPS mirror')}
              </StudioOption>
            </StudioSelect>
          </div>
        )}
        {s.mode === 'windows-nsis' && (manualMirror || p.downloadMirror) && (
          <div className="update-mirror">
            <label>
              {t('镜像地址', 'Mirror origin')}
              <input
                value={manualMirror ? mirror : (p.downloadMirror ?? '')}
                onChange={(e) => {
                  setManualMirror(true);
                  setMirror(e.target.value);
                }}
                placeholder="https://mirror.example.org"
              />
            </label>
            <button
              className="button"
              disabled={busy}
              onClick={() => void pref({ downloadMirror: mirror.trim() })}
            >
              {t('保存', 'Save')}
            </button>
          </div>
        )}
        {p.skippedVersion && (
          <div className="update-setting">
            <span>{t('已跳过 v{0}', 'Skipped v{0}', [p.skippedVersion])}</span>
            <button
              className="button button--quiet"
              onClick={() => void pref({ skippedVersion: null })}
            >
              {t('重置', 'Reset')}
            </button>
          </div>
        )}
      </div>
      {open && c && (
        <PreviewDialog
          title={t('版本更新', 'Version update')}
          className="update-dialog"
          onClose={() => setOpen(false)}
          actions={
            <>
              <button
                className="button button--quiet"
                disabled={busy}
                onClick={async () => {
                  await pref({ skippedVersion: c.version });
                  setOpen(false);
                }}
              >
                {t('跳过此版本', 'Skip this version')}
              </button>
              <button
                className="button button--quiet"
                disabled={busy}
                onClick={async () => {
                  await pref({ snoozedUntil: Date.now() + 86400000 });
                  setOpen(false);
                }}
              >
                {t('稍后提醒', 'Remind me later')}
              </button>
              {s.mode === 'windows-nsis' && a ? (
                <button
                  className="button button--primary"
                  disabled={busy}
                  onClick={async () => {
                    if (verified) {
                      await run('install', c.tag);
                      return;
                    }
                    const next = await run('download', c.tag);
                    if (next) setApproved(c.tag);
                  }}
                >
                  <Download size={16} />
                  {t('立即更新', 'Update now')}
                </button>
              ) : s.mode === 'web' && a ? (
                <a
                  className="button button--primary"
                  href={releaseAsset(c.tag, a.name)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t('下载 Web 部署包', 'Download Web archive')}
                </a>
              ) : (
                <a
                  className="button button--primary"
                  href={releasePage(c.tag)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t('查看发布页', 'Open release page')}
                </a>
              )}
            </>
          }
        >
          <div className="update-version">
            <span>v{s.version}</span>
            <ArrowRight />
            <strong>v{c.version}</strong>
            <small>{channel}</small>
          </div>
          <div className="update-meta">
            <time dateTime={c.publishedAt}>{date(c.publishedAt)}</time>
            {a && <span>{mb(a.sizeBytes)} MB</span>}
            <a href={releasePage(c.tag)} target="_blank" rel="noreferrer">
              {t('查看 GitHub 发布页', 'View on GitHub')} <ExternalLink size={13} />
            </a>
          </div>
          <ReleaseNotes markdown={c.notesMarkdown} />
          {a && (
            <div className="update-digest">
              <ShieldCheck size={18} />
              <div>
                <strong>
                  {verified
                    ? t('SHA-256 已验证', 'SHA-256 verified')
                    : s.phase === 'verifying'
                      ? t('正在验证 SHA-256', 'Verifying SHA-256')
                      : t('预期 SHA-256', 'Expected SHA-256')}
                </strong>
                <code>{a.sha256}</code>
              </div>
            </div>
          )}
          {active && (
            <div className="update-transfer">
              <div>
                <strong>
                  {t('正在下载', 'Downloading')} · {Math.floor(progress)}%
                </strong>
                <button
                  className="button button--quiet"
                  onClick={() => {
                    setApproved(null);
                    void run('cancel');
                  }}
                >
                  {t('取消', 'Cancel')}
                </button>
              </div>
              <div
                role="progressbar"
                aria-label={t('下载进度', 'Download progress')}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.floor(progress)}
              >
                <i style={{ width: progress + '%' }} />
              </div>
              <small>
                {mb(s.downloaded)} / {mb(a?.sizeBytes ?? 0)} MB · {mb(s.bytesPerSecond)} MB/s
              </small>
            </div>
          )}
          {verified && (
            <p className="update-confirm">
              <CheckCircle2 size={17} />
              {t('安装包校验通过', 'Installer verified')}
            </p>
          )}
          {s.mode === 'web' && (
            <p>
              {t(
                '备份数据后停止服务，将部署包解压至新目录。保留数据和扩展目录设置，使用 Node.js 24 运行以下命令。',
                'Back up your data and stop the service. Extract to a new directory, preserve the data and extension settings, then run these commands with Node.js 24.',
              )}
              <code className="update-command">
                corepack pnpm install --frozen-lockfile
                <br />
                corepack pnpm start
              </code>
            </p>
          )}
          {errorText && (
            <p role="alert" className="notice notice--error">
              {errorText}
            </p>
          )}
        </PreviewDialog>
      )}
    </section>
  );
}
