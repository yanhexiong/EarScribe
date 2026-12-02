import {
  ArrowRight,
  ArrowUpRight,
  Blocks,
  Compass,
  HardDrive,
  SlidersHorizontal,
  Sparkles,
  type LucideIcon,
} from 'lucide-react';
import type { ComponentView, ModelSettingsView, ServiceSettings } from '@listening/contracts';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../api/context';
import { useCopy, useLanguage } from '../i18n/context';
import { LanguageToggle } from '../i18n/language-toggle';
import { formatBytes } from '../lib/progress-units';
import { confirmAction } from '../platform/confirm';
import { useTheme } from '../theme/context';
import { PaletteSettings } from '../theme/palette-picker';
import { palettes } from '../theme/palettes';
import { useDesktopStorage } from './desktop-storage-settings';
import { PreferenceSettings } from './preference-settings';
import './setup-wizard-settings.css';

type StorageState = ReturnType<typeof useDesktopStorage>;

const plugins = [
  { id: 'ffmpeg', name: '媒体处理工具（FFmpeg / FFprobe）' },
  { id: 'local-runtime', name: '本地语音与字幕推理环境' },
] as const;

const pluginStatus = { system: '系统已有', managed: '已安装', missing: '未安装' } as const;
const steps = ['语言与调色盘', '学习偏好', '可选本地插件', 'AI 服务与完成'] as const;

export function SetupWizardSettings({ desktop }: { desktop: boolean }) {
  const storage = useDesktopStorage(desktop);
  return (
    <section className="setup-wizard" id="wizard" aria-labelledby="wizard-title" tabIndex={-1}>
      {storage.bridge ? <DesktopWizard storage={storage} /> : <WebWizard />}
    </section>
  );
}

function DesktopWizard({ storage }: { storage: StorageState }) {
  const t = useCopy();
  const { bridge, current } = storage;
  const [launching, setLaunching] = useState(false);
  const [failed, setFailed] = useState(false);

  async function launch() {
    if (!bridge || !current || current.dataLocked || launching) return;
    if (!(await confirmAction(t('现在重新打开初始化向导？本地服务和进行中的任务会先停止。'))))
      return;
    setLaunching(true);
    setFailed(false);
    try {
      await bridge.reopenSetup();
    } catch {
      setLaunching(false);
      setFailed(true);
    }
  }

  return (
    <>
      <div className="settings-section setup-wizard__hero">
        <span className="setup-wizard__hero-icon" aria-hidden="true">
          <Compass size={26} />
        </span>
        <div>
          <h2 id="wizard-title">{t('首次使用设置向导')}</h2>
          <p>
            {t(
              '重新选择学习数据与扩展的存放位置，决定是否安装 FFmpeg 或本地语音与字幕推理环境，并设置初始偏好。现有学习数据会保留在原文件夹。',
            )}
          </p>
          <button
            className="button button--primary"
            type="button"
            disabled={!current || current.dataLocked || launching}
            aria-describedby={current?.dataLocked ? 'wizard-storage-locked' : undefined}
            onClick={() => void launch()}
          >
            {launching ? t('正在打开向导…') : t('启动设置向导')}
            <ArrowRight size={16} aria-hidden="true" />
          </button>
          {current?.dataLocked ? (
            <p id="wizard-storage-locked" className="setup-wizard__feedback">
              {t('当前数据目录由启动环境变量指定，无法在应用内重新运行初始化向导。')}
            </p>
          ) : null}
          {failed ? (
            <p className="notice notice--error setup-wizard__feedback" role="alert">
              {t('无法打开设置向导，请重试。')}
            </p>
          ) : null}
        </div>
      </div>
      <div className="setup-wizard__overview">
        <WizardCard
          icon={HardDrive}
          title={t('数据与扩展存储位置')}
          to="/settings#storage"
          action={t('调整存储目录')}
        >
          <StorageLocations storage={storage} />
        </WizardCard>
        <WizardCard
          icon={Blocks}
          title={t('可选本地插件')}
          to="/settings#components"
          action={t('管理本地扩展')}
        >
          <PluginStatus />
        </WizardCard>
        <WizardCard
          icon={SlidersHorizontal}
          title={t('界面与学习偏好')}
          to="/settings#preferences"
          action={t('修改偏好与外观')}
        >
          <StudyPreferenceStatus />
        </WizardCard>
        <WizardCard
          icon={Sparkles}
          title={t('AI 与文档解析服务')}
          to="/settings#models"
          action={t('配置模型服务')}
        >
          <ModelServiceStatus />
        </WizardCard>
      </div>
    </>
  );
}

function WizardCard({
  icon: Icon,
  title,
  to,
  action,
  children,
}: {
  icon: LucideIcon;
  title: string;
  to: string;
  action: string;
  children: ReactNode;
}) {
  return (
    <section className="settings-section setup-wizard__card">
      <h3>
        <Icon size={18} aria-hidden="true" />
        {title}
      </h3>
      {children}
      <Link className="text-link setup-wizard__link" to={to}>
        {action}
        <ArrowUpRight size={15} aria-hidden="true" />
      </Link>
    </section>
  );
}

function StatusPill({ ready, children }: { ready?: boolean; children: ReactNode }) {
  return (
    <span className="setup-wizard__status" data-ready={ready || undefined}>
      {children}
    </span>
  );
}

function StorageLocations({ storage: { current, usage, error } }: { storage: StorageState }) {
  const t = useCopy();
  if (!current) return <p role="status">{t(error ? '存储位置无法读取' : '正在读取…')}</p>;

  const locations = [
    { label: '学习数据文件夹', path: current.dataDir, bytes: usage?.dataBytes },
    { label: '扩展与模型文件夹', path: current.extensionsDir, bytes: usage?.extensionsBytes },
  ];
  return (
    <>
      <div>
        <StatusPill ready>{t('存储目录已设置')}</StatusPill>
      </div>
      <dl className="setup-wizard__facts setup-wizard__locations">
        {locations.map(({ label, path, bytes }) => (
          <div key={label}>
            <dt>
              {t(label)}
              {usage ? (
                <small>
                  {bytes == null
                    ? t('磁盘占用未知')
                    : t('已占用 {0}', undefined, [formatBytes(bytes)])}
                </small>
              ) : null}
            </dt>
            <dd>
              <code>{path}</code>
            </dd>
          </div>
        ))}
      </dl>
    </>
  );
}

function PluginStatus() {
  const api = useApi();
  const t = useCopy();
  const [components, setComponents] = useState<ComponentView[] | null>();
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    async function refresh() {
      try {
        const next = (await api.getComponents(true)).filter((component) =>
          plugins.some(({ id }) => id === component.id),
        );
        if (!active) return;
        setComponents(next);
        if (next.some(({ jobId }) => jobId)) timer = window.setTimeout(refresh, 2_000);
      } catch {
        if (active) setComponents(null);
      }
    }
    void refresh();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [api]);

  if (components === undefined) return <p role="status">{t('正在检测本机组件…')}</p>;

  return (
    <dl className="setup-wizard__facts">
      {plugins.map(({ id, name }) => {
        const component = components?.find((item) => item.id === id);
        const status = component?.jobId
          ? '正在安装…'
          : component
            ? pluginStatus[component.source]
            : '暂不可用';
        return (
          <div key={id}>
            <dt>{t(name)}</dt>
            <dd>
              <StatusPill
                ready={component && (component.jobId !== null || component.source !== 'missing')}
              >
                {t(status)}
              </StatusPill>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function StudyPreferenceStatus() {
  const api = useApi();
  const { locale, t } = useLanguage();
  const { palette } = useTheme();
  const [preferences, setPreferences] = useState<ServiceSettings['preferences'] | null>();
  useEffect(() => {
    let live = true;
    void api.getSettings().then(
      (settings) => {
        if (live) setPreferences(settings.preferences);
      },
      () => {
        if (live) setPreferences(null);
      },
    );
    return () => {
      live = false;
    };
  }, [api]);

  const paletteName = palettes.find(({ id }) => id === palette)?.name;
  const facts = [
    [t('界面语言'), locale === 'en' ? 'English' : t('简体中文')],
    [t('界面调色盘'), paletteName ? t(paletteName) : t('暂不可用')],
  ];
  if (preferences) {
    const rate = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });
    const ratio = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 });
    facts.push(
      [t('默认播放速度'), `${rate.format(preferences.playbackRate)}×`],
      [t('默认挖空比例'), ratio.format(preferences.defaultClozeRatio)],
      [t('每批复习数量'), t('{0} 张', undefined, [preferences.reviewBatchSize])],
    );
  }
  return (
    <>
      <dl className="setup-wizard__facts">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {!preferences ? (
        <p role="status">{t(preferences === null ? '设置暂时无法读取' : '正在读取学习偏好…')}</p>
      ) : null}
    </>
  );
}

function ModelServiceStatus() {
  const api = useApi();
  const t = useCopy();
  const [models, setModels] = useState<ModelSettingsView | null>();
  useEffect(() => {
    const controller = new AbortController();
    void api.getModelSettings(controller.signal).then(
      (settings) => {
        if (!controller.signal.aborted) setModels(settings);
      },
      () => {
        if (!controller.signal.aborted) setModels(null);
      },
    );
    return () => controller.abort();
  }, [api]);

  if (!models)
    return <p role="status">{t(models === null ? '模型设置暂时无法读取' : '正在读取模型设置')}</p>;

  const services = [
    {
      label: 'AI 模型服务',
      configured: Object.values(models.resolvedFeatures).some(({ available }) => available),
    },
    { label: '文档解析服务（MinerU）', configured: models.documentParser.configured },
  ];
  return (
    <dl className="setup-wizard__facts">
      {services.map(({ label, configured }) => (
        <div key={label}>
          <dt>{t(label)}</dt>
          <dd>
            <StatusPill ready={configured}>{t(configured ? '已配置' : '未配置')}</StatusPill>
          </dd>
        </div>
      ))}
    </dl>
  );
}

function WebWizard() {
  const t = useCopy();
  const [step, setStep] = useState(0);
  const [finished, setFinished] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusStep = useRef(false);
  const finalStep = step === steps.length - 1;
  useEffect(() => {
    if (focusStep.current) heading.current?.focus();
    focusStep.current = false;
  }, [step, finished]);

  function move(next: number, done = false) {
    focusStep.current = true;
    setStep(next);
    setFinished(done);
  }

  return (
    <div className="settings-section setup-wizard__web">
      <header>
        <h2 id="wizard-title">{t('首次使用设置向导')}</h2>
        <p>
          {t('如需选择学习数据和扩展的 Windows 文件夹，请使用 Windows 桌面版（EarScribe.exe）。')}
        </p>
      </header>
      <ol className="setup-wizard__steps" aria-label={t('向导步骤')}>
        {steps.map((label, index) => (
          <li key={label} aria-current={index === step ? 'step' : undefined}>
            <span className="setup-wizard__step-number">{index + 1}</span>
            <span>{t(label)}</span>
          </li>
        ))}
      </ol>
      <div className="setup-wizard__step">
        <h3 ref={heading} tabIndex={-1}>
          {t(finished ? '设置向导已完成' : steps[step])}
        </h3>
        {finished ? null : (
          <>
            {step === 0 ? (
              <>
                <div className="setup-wizard__language">
                  <strong>{t('界面语言')}</strong>
                  <LanguageToggle />
                </div>
                <PaletteSettings />
              </>
            ) : null}
            {step === 1 ? <PreferenceSettings studyOnly /> : null}
            {step === 2 ? (
              <>
                <PluginStatus />
                <Link className="text-link setup-wizard__link" to="/settings#components">
                  {t('管理本地扩展')}
                </Link>
              </>
            ) : null}
            {step === 3 ? (
              <>
                <ModelServiceStatus />
                <Link className="text-link setup-wizard__link" to="/settings#models">
                  {t('配置模型服务')}
                </Link>
              </>
            ) : null}
          </>
        )}
      </div>
      <div className="setup-wizard__actions">
        {finished ? (
          <button className="button button--outline" type="button" onClick={() => move(0)}>
            {t('重新开始向导')}
          </button>
        ) : (
          <>
            <button
              className="button button--outline"
              type="button"
              disabled={step === 0}
              onClick={() => move(step - 1)}
            >
              {t('上一步')}
            </button>
            <button
              className="button button--primary"
              type="button"
              onClick={() => (finalStep ? move(step, true) : move(step + 1))}
            >
              {t(finalStep ? '完成向导' : '下一步')}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
