import { StudioSummary } from '../components/studio-summary';
import { StudioPassword } from '../components/studio-password';
import { useCopy } from '../i18n/context';
import { useEffect, useState } from 'react';
import type { CompanionConnectionInfo } from '@listening/contracts';
import { defaultTransport } from '../api/connection';
import { usePlatform } from './context';
import './server-connection-settings.css';

export function ServerConnectionSettings() {
  const t = useCopy();
  const platform = usePlatform();
  const connection = platform.serverConnection;
  const [baseUrl, setBaseUrl] = useState(connection.current?.baseUrl ?? '');
  const [token, setToken] = useState(connection.current?.token ?? '');
  const [info, setInfo] = useState<CompanionConnectionInfo>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void defaultTransport
      .request<CompanionConnectionInfo>('/connection', { signal: controller.signal })
      .then(setInfo)
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  async function test() {
    setBusy(true);
    setNotice('');
    setError('');
    try {
      await connection.test({ baseUrl, token });
      setNotice('连接成功，配对令牌有效。');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法测试连接。');
    } finally {
      setBusy(false);
    }
  }

  function save() {
    setError('');
    try {
      connection.save({ baseUrl, token });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法保存连接。');
    }
  }

  return (
    <section
      className="settings-section server-connection"
      id="connection"
      aria-labelledby="connection-title"
      tabIndex={-1}
    >
      <h2 id="connection-title">{t('服务连接与多端接入')}</h2>
      {info ? (
        <p className="muted">
          {info.mode === 'paired' ? t('服务已开启多端接入') : t('服务仅限本机访问')}
          {info.addresses.length ? ` · ${info.addresses.join(t('、', ', '))}` : ''}
        </p>
      ) : null}
      <p className="muted">
        {t(
          '在桌面端开启多端接入后，将服务地址和配对令牌填入此处。令牌保存在当前浏览器或应用内。跨设备连接请使用 HTTPS。',
        )}
      </p>
      <details>
        <StudioSummary>{t('如何在桌面端开启多端接入')}</StudioSummary>
        <p>
          {t(
            '请在桌面端生成随机配对令牌并设置服务监听地址，然后重新启动服务。若使用 HTTPS 代理，在桌面端把它的主机名加入允许列表。设置方法见《跨平台架构与构建》。',
          )}
        </p>
      </details>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <div className="server-connection__fields">
          <label>
            {t('服务地址')}
            <input
              type="url"
              value={baseUrl}
              placeholder="https://listening.example.net"
              required
              onChange={(event) => setBaseUrl(event.target.value)}
              autoComplete="off"
            />
          </label>
          <div className="server-connection__token">
            <label htmlFor="server-pairing-token">{t('配对令牌')}</label>
            <StudioPassword
              id="server-pairing-token"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              required
              autoComplete="off"
            />
          </div>
        </div>
        <div className="server-connection__actions">
          <button
            className="button button--outline"
            type="button"
            disabled={busy || !baseUrl || !token}
            onClick={() => void test()}
          >
            {busy ? t('正在测试…') : t('测试连接')}
          </button>
          <button className="button button--primary" type="submit" disabled={busy}>
            {t('保存服务连接')}
          </button>
          {connection.current ? (
            <button
              className="button button--quiet"
              type="button"
              onClick={() => connection.save(null)}
            >
              {t('清除已保存连接')}
            </button>
          ) : null}
        </div>
      </form>
      {connection.current ? (
        <p className="muted">
          {t('已保存远程服务地址 {0}', undefined, [connection.current.baseUrl])}
        </p>
      ) : null}
      {notice ? (
        <p className="notice" role="status">
          {t(notice)}
        </p>
      ) : null}
      {error ? (
        <p className="inline-error" role="alert">
          {t(error)}
        </p>
      ) : null}
    </section>
  );
}
