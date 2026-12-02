import { StudioSummary } from './studio-summary';
import { StudioPassword } from './studio-password';
import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CircleMinus,
  Clock3,
  Globe2,
  LoaderCircle,
  Save,
  X,
} from 'lucide-react';
import type {
  PublicNetworkProxyConfig,
  NetworkProxyTestResult,
  UpdateNetworkProxyConfig,
} from '@listening/contracts';
import { processingRequest } from '../api/processing';
import { useCopy } from '../i18n/context';
import './network-proxy-settings.css';

const statusLabels = {
  dirty: ['有更改待保存', 'Unsaved changes'],
  disabled: ['代理已关闭', 'Proxy disabled'],
  not_tested: ['尚未测试', 'Not tested yet'],
  success: ['连接测试成功', 'Connection test passed'],
  failed: ['连接测试失败', 'Connection test failed'],
} as const;

const statusIcons = {
  dirty: Save,
  disabled: CircleMinus,
  not_tested: Clock3,
  success: Check,
  failed: AlertTriangle,
};

const presets = [
  { name: 'Clash (7890)', url: 'http://127.0.0.1:7890' },
  { name: 'Clash Verge (7897)', url: 'http://127.0.0.1:7897' },
  { name: 'v2rayN HTTP (10809)', url: 'http://127.0.0.1:10809' },
  { name: 'SOCKS5 (10808)', url: 'socks5://127.0.0.1:10808' },
];

export function NetworkProxySettings() {
  const t = useCopy();
  const [saved, setSaved] = useState<PublicNetworkProxyConfig | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [bypassDomestic, setBypassDomestic] = useState(true);
  const [url, setUrl] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [clearCredentials, setClearCredentials] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);
  const [testElapsed, setTestElapsed] = useState(0);
  const [testStartedAt, setTestStartedAt] = useState<number | null>(null);
  const testController = useRef<AbortController | null>(null);
  function apply(config: PublicNetworkProxyConfig) {
    setSaved(config);
    setEnabled(config.enabled);
    setBypassDomestic(config.bypassDomestic !== false);
    setUrl(config.url);
    setUsername(config.username);
    setPassword('');
    setClearCredentials(false);
  }
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    void processingRequest<PublicNetworkProxyConfig>('/network-proxy', {
      signal: controller.signal,
    })
      .then((config) => {
        if (!controller.signal.aborted) apply(config);
      })
      .catch((reason) => {
        if (!controller.signal.aborted)
          setError(reason instanceof Error ? reason.message : '无法读取代理设置');
      });
    return () => controller.abort();
  }, [reload]);

  useEffect(
    () => () => {
      testController.current?.abort();
      testController.current = null;
    },
    [],
  );

  useEffect(() => {
    if (busy !== 'test' || testStartedAt === null) return;
    const updateElapsed = () => setTestElapsed(Math.floor((Date.now() - testStartedAt) / 1000));
    updateElapsed();
    const timer = window.setInterval(updateElapsed, 1000);
    return () => window.clearInterval(timer);
  }, [busy, testStartedAt]);
  const dirty = Boolean(
    saved &&
    (saved.enabled !== enabled ||
      (saved.bypassDomestic !== false) !== bypassDomestic ||
      saved.url !== url.trim() ||
      saved.username !== username ||
      password ||
      clearCredentials),
  );
  const status = dirty ? 'dirty' : (saved?.status ?? 'disabled');
  const [statusZh, statusEn] = statusLabels[status];
  const StatusIcon = statusIcons[status];
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!saved) return;
    setBusy('save');
    setError('');
    setNotice('');
    try {
      const patch: UpdateNetworkProxyConfig = {
        expectedVersion: saved.version,
        enabled,
        bypassDomestic,
        url: url.trim(),
        ...(clearCredentials
          ? { clearCredentials: true }
          : { username: username.trim(), ...(password ? { password } : {}) }),
      };
      apply(
        await processingRequest<PublicNetworkProxyConfig>('/network-proxy', {
          method: 'PUT',
          body: JSON.stringify(patch),
        }),
      );
      setNotice(
        enabled
          ? '代理配置已保存，下次使用这些下载功能时生效。'
          : '应用代理已关闭，扩展下载仍可使用系统代理。',
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存代理失败');
    } finally {
      setBusy('');
    }
  }
  async function test() {
    testController.current?.abort();
    const controller = new AbortController();
    testController.current = controller;
    setBusy('test');
    setTestStartedAt(Date.now());
    setTestElapsed(0);
    setError('');
    setNotice('');
    try {
      const result = await processingRequest<NetworkProxyTestResult>('/network-proxy/test', {
        method: 'POST',
        body: '{}',
        signal: controller.signal,
      });
      if (!controller.signal.aborted)
        setSaved((current) => (current ? { ...current, ...result } : current));
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(reason instanceof Error ? reason.message : '代理测试失败');
    } finally {
      if (testController.current === controller) {
        testController.current = null;
        setBusy('');
        setTestStartedAt(null);
        setTestElapsed(0);
      }
    }
  }

  function cancelTest() {
    testController.current?.abort();
    testController.current = null;
    setBusy('');
    setTestStartedAt(null);
    setTestElapsed(0);
    setNotice('代理测试已取消。');
  }
  return (
    <section
      className="settings-section network-proxy-settings"
      id="network"
      tabIndex={-1}
      aria-labelledby="network-proxy-title"
    >
      <div className="settings-section-heading">
        <div>
          <h2 id="network-proxy-title" aria-label={t('下载代理')}>
            {t('网络与代理', 'Network and proxy')}
          </h2>
          <p>
            {t(
              '用于抓取视频信息、下载 YouTube 字幕与音轨，以及下载扩展组件和本地模型。',
              'Used to fetch video information, download YouTube subtitles and audio, and download extensions and local models.',
            )}
          </p>
        </div>
        <Globe2 size={20} />
      </div>
      {error ? (
        <div role="alert" className="notice notice--error">
          {t(error)}
          <button
            type="button"
            className="text-link"
            onClick={() => setReload((value) => value + 1)}
          >
            {t('重新读取')}
          </button>
        </div>
      ) : null}
      {notice ? (
        <p role="status" className="notice notice--success">
          <Check size={15} />
          {notice === '应用代理已关闭，扩展下载仍可使用系统代理。'
            ? t(notice, 'App proxy disabled. Extension downloads can still use the system proxy.')
            : t(notice)}
        </p>
      ) : null}
      {!saved ? (
        !error ? (
          <p role="status">{t('正在读取代理设置…')}</p>
        ) : null
      ) : (
        <form onSubmit={(event) => void save(event)}>
          <label className="network-proxy-settings__toggle">
            <input
              type="checkbox"
              checked={enabled}
              disabled={Boolean(busy)}
              onChange={(event) => setEnabled(event.target.checked)}
            />
            <span>{t('启用视频下载代理')}</span>
          </label>
          <label className="network-proxy-settings__toggle">
            <input
              type="checkbox"
              checked={bypassDomestic}
              disabled={Boolean(busy)}
              onChange={(event) => setBypassDomestic(event.target.checked)}
            />
            <span>{t('国内组件镜像优先直连', 'Prefer direct connections to China mirrors')}</span>
          </label>
          <div className="network-proxy-settings__fields">
            <label className="field-label network-proxy-settings__endpoint">
              {t('代理地址')}
              <input
                aria-label={t('代理地址', 'Proxy address')}
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                placeholder="socks5://127.0.0.1:7890"
                autoComplete="off"
                spellCheck={false}
                disabled={Boolean(busy)}
                required={enabled}
              />
              <small>
                {t(
                  '填写代理服务器的地址和端口。',
                  'Enter the address and port of your proxy server.',
                )}
              </small>
            </label>
            <div
              className="network-proxy-settings__presets"
              role="group"
              aria-label={t('本机代理预设', 'Local proxy presets')}
            >
              {presets.map((preset) => (
                <button
                  key={preset.url}
                  type="button"
                  className="button button--quiet button--small"
                  aria-pressed={enabled && url.trim() === preset.url}
                  disabled={Boolean(busy)}
                  onClick={() => {
                    setUrl(preset.url);
                    setEnabled(true);
                  }}
                >
                  {enabled && url.trim() === preset.url ? (
                    <Check size={14} aria-hidden="true" />
                  ) : null}
                  {preset.name}
                </button>
              ))}
            </div>
            <label className="field-label">
              {t('代理用户名（可选）')}
              <input
                value={username}
                onChange={(event) => {
                  setUsername(event.target.value);
                  setClearCredentials(false);
                }}
                disabled={Boolean(busy)}
                autoComplete="off"
              />
            </label>
            <div className="field-label">
              <label htmlFor="network-proxy-password">{t('代理密码（可选）')}</label>
              <StudioPassword
                id="network-proxy-password"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  setClearCredentials(false);
                }}
                placeholder={
                  saved.authConfigured && !clearCredentials
                    ? t('已保存；留空保留原密码', 'Saved. Leave blank to keep the password.')
                    : t('无需认证时留空', 'Leave blank if authentication is optional')
                }
                disabled={Boolean(busy)}
              />
            </div>
          </div>
          {saved.authConfigured ? (
            <label className="network-proxy-settings__toggle">
              <input
                type="checkbox"
                checked={clearCredentials}
                onChange={(event) => {
                  setClearCredentials(event.target.checked);
                  if (event.target.checked) {
                    setUsername('');
                    setPassword('');
                  }
                }}
                disabled={Boolean(busy)}
              />
              <span>{t('保存时清除已存代理账号和密码')}</span>
            </label>
          ) : null}
          <div className="network-proxy-settings__actions">
            <button
              className="button button--primary"
              type="submit"
              disabled={Boolean(busy) || !dirty}
            >
              {busy === 'save' ? <LoaderCircle size={16} className="spin" /> : <Save size={16} />}
              {t('保存代理')}
            </button>
            <button
              className="button button--outline"
              type="button"
              disabled={Boolean(busy) || dirty || !saved.enabled}
              onClick={() => void test()}
            >
              {busy === 'test' ? <LoaderCircle size={16} className="spin" /> : <Globe2 size={16} />}
              {t('测试 YouTube 连接')}
            </button>
            {busy === 'test' ? (
              <button className="button button--quiet" type="button" onClick={cancelTest}>
                <X size={16} />
                {t('取消测试')}
              </button>
            ) : null}
            {dirty ? <small>{t('保存后测试当前配置')}</small> : null}
          </div>
          {busy === 'test' ? (
            <p className="network-proxy-settings__wait" role="status">
              {t('正在测试连接，已等待 {0} 秒。', 'Testing the connection · {0}s elapsed.', [
                testElapsed,
              ])}
            </p>
          ) : null}
          <div className={'network-proxy-settings__status is-' + status} role="status">
            <strong>
              <StatusIcon size={15} aria-hidden="true" />
              {t(statusZh, statusEn)}
            </strong>
            {!dirty && saved.diagnostic ? <span>{t(saved.diagnostic)}</span> : null}
          </div>
          <details className="network-proxy-settings__help">
            <StudioSummary>{t('代理说明', 'About the download proxy')}</StudioSummary>
            <p>
              {t(
                '支持 HTTP、HTTPS、SOCKS5 和 SOCKS5H。保存后可点击「测试 YouTube 连接」验证网络是否连通；具体视频能否下载还取决于来源。代理认证信息仅保存在本机。模型 API 继续使用各自配置的服务地址。',
                'Supports HTTP, HTTPS, SOCKS5, and SOCKS5H. After saving, use “Test YouTube connection” to check connectivity. Download availability depends on the source. Proxy credentials stay on this device. Model APIs use their configured service URLs.',
              )}
            </p>
          </details>
        </form>
      )}
    </section>
  );
}
