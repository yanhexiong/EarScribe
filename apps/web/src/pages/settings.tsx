import {
  Blocks,
  ChevronRight,
  Compass,
  HardDrive,
  Keyboard,
  Network,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useApi } from '../api/context';
import { BackupSettings } from '../components/backup-settings';
import { DesktopStorageSettings, useDesktopStorage } from '../components/desktop-storage-settings';
import { NetworkProxySettings } from '../components/network-proxy-settings';
import { PageHeading } from '../components/page-heading';
import { PreferenceSettings } from '../components/preference-settings';
import { RuntimeComponentsPanel } from '../components/runtime-components-panel';
import { ProviderProtocolHelp } from '../components/parser-help';
import { ShortcutSettings } from '../components/shortcut-settings';
import { SetupWizardSettings } from '../components/setup-wizard-settings';
import { ModelSettingsPanel } from '../features/model-settings/model-settings-panel';
import { useLocalSpeechState } from '../features/transcript-workspace/local-speech-models';
import { useCopy } from '../i18n/context';
import { usePlatform } from '../platform/context';
import { desktopSettings } from '../platform/desktop';
import { ServerConnectionSettings } from '../platform/server-connection-settings';
import './settings.css';

import { AppUpdatesPanel } from '../components/app-updates';
const categories = [
  { id: 'wizard', zh: '设置向导', en: 'Setup wizard', icon: Compass },
  {
    id: 'preferences',
    zh: '常规与学习偏好',
    en: 'General and study preferences',
    icon: SlidersHorizontal,
  },
  { id: 'shortcuts', zh: '键盘快捷键', en: 'Keyboard shortcuts', icon: Keyboard },
  { id: 'models', zh: 'AI 与文档服务', en: 'AI and document services', icon: Sparkles },
  { id: 'components', zh: '本地扩展与模型', en: 'Extensions and local models', icon: Blocks },
  { id: 'network', zh: '网络与代理', en: 'Network and proxy', icon: Network },
  { id: 'storage', zh: '存储与数据备份', en: 'Storage and backups', icon: HardDrive },
  { id: 'updates', zh: '关于与版本更新', en: 'About & Updates', icon: ShieldCheck },
  { id: 'connection', zh: '多端接入', en: 'Server connection', icon: Server },
] as const;

const aliases = new Map([
  ['setup', 'wizard'],
  ['setup-wizard', 'wizard'],
  ['onboarding', 'wizard'],
  ['mineru', 'models'],
  ['model-settings', 'models'],
  ['text-processing', 'preferences'],
  ['appearance', 'preferences'],
  ['local-speech', 'components'],
  ['backups', 'storage'],
  ['backup-restore', 'storage'],
]);

function focusSection(id: string, behavior: ScrollBehavior = 'auto') {
  const section = document.getElementById(id);
  section?.scrollIntoView({ block: 'start', behavior });
  section?.focus({ preventScroll: true });
}

export function SettingsPage() {
  const api = useApi();
  const t = useCopy();
  const desktop = usePlatform().kind === 'windows' || Boolean(desktopSettings());
  const { hash, key } = useLocation();
  const nav = useRef<HTMLElement>(null);
  const anchor = hash.slice(1);
  const visible = categories.filter((category) => !desktop || category.id !== 'connection');
  const active =
    visible.find((category) => category.id === (aliases.get(anchor) ?? anchor))?.id ??
    'preferences';

  useEffect(() => {
    const selected = nav.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (selected && matchMedia('(width < 900px)').matches) {
      selected.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    if (anchor === 'mineru' || active === 'storage') return;
    if (anchor === 'text-processing')
      focusSection(
        anchor,
        matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      );
    else if (anchor) focusSection(anchor === 'appearance' ? anchor : active);
    else window.scrollTo({ top: 0 });
  }, [active, anchor, key]);

  return (
    <div className="page-stack settings-page">
      <PageHeading
        title={t('设置', 'Settings')}
        actions={
          <Link to="/import-rules" className="button button--quiet button--small">
            <SlidersHorizontal size={16} aria-hidden="true" />
            {t('导入规则库', 'Import Rule Library')}
          </Link>
        }
      />
      <div className="settings-center">
        <nav
          className="settings-section-nav"
          aria-label={t('设置分区', 'Settings categories')}
          ref={nav}
        >
          {visible.map(({ id, zh, en, icon: Icon }) => (
            <Link
              key={id}
              to={{ hash: '#' + id }}
              aria-current={id === active ? 'page' : undefined}
            >
              <Icon size={17} aria-hidden="true" />
              <span>{t(zh, en)}</span>
              <ChevronRight
                className="settings-section-nav__chevron"
                size={15}
                aria-hidden="true"
              />
            </Link>
          ))}
        </nav>
        <div className="settings-body">
          {active === 'updates' ? <AppUpdatesPanel /> : null}
          {active === 'wizard' ? <SetupWizardSettings desktop={desktop} /> : null}
          {active === 'preferences' ? <PreferenceSettings /> : null}
          {active === 'shortcuts' ? <ShortcutSettings /> : null}
          {active === 'models' ? (
            <section
              className="settings-models"
              id="models"
              aria-labelledby="settings-models-title"
              tabIndex={-1}
            >
              <div className="settings-section-heading">
                <h2 id="settings-models-title">{t('AI 与文档服务', 'AI and document services')}</h2>
                <span className="security-stamp">
                  <ShieldCheck size={15} aria-hidden="true" />
                  {t('本机密钥')}
                </span>
              </div>
              <ModelSettingsPanel api={api} />
              <ProviderProtocolHelp />
            </section>
          ) : null}
          {active === 'components' ? <ExtensionsSettings desktop={desktop} /> : null}
          {active === 'network' ? <NetworkProxySettings /> : null}
          {active === 'storage' ? <StorageSettings desktop={desktop} /> : null}
          {active === 'connection' ? <ServerConnectionSettings /> : null}
        </div>
      </div>
    </div>
  );
}

function ExtensionsSettings({ desktop }: { desktop: boolean }) {
  const t = useCopy();
  const { current, usage, bridge, error } = useDesktopStorage(desktop);
  const localSpeech = useLocalSpeechState();
  return (
    <section
      className="settings-section settings-local-speech"
      id="components"
      aria-labelledby="components-title"
      tabIndex={-1}
    >
      <div className="settings-section-heading">
        <h2 id="components-title">{t('本地扩展与模型', 'Extensions and local models')}</h2>
      </div>
      {error ? (
        <p className="notice notice--error" role="alert">
          {t(error)}
        </p>
      ) : null}
      <RuntimeComponentsPanel
        localSpeech={localSpeech}
        storage={current}
        extensionsBytes={usage?.extensionsBytes}
        openStorage={bridge ? () => bridge.open('extensions') : undefined}
      />
    </section>
  );
}

function StorageSettings({ desktop }: { desktop: boolean }) {
  const state = useDesktopStorage(desktop);
  const { hash, key } = useLocation();
  const ready = !state.bridge || Boolean(state.current || state.error);
  useEffect(() => {
    if (!ready) return;
    focusSection(hash === '#backups' || hash === '#backup-restore' ? 'backup-restore' : 'storage');
  }, [hash, key, ready]);
  return (
    <div className="settings-storage" id="storage" tabIndex={-1}>
      <DesktopStorageSettings state={state}>
        <BackupSettings />
      </DesktopStorageSettings>
    </div>
  );
}
