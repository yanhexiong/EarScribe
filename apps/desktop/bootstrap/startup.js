import { bindStaticCopy, copy, copyFailure } from './copy.js';
import { accentColors } from './appearance-colors.mjs';
import { installStudioContextMenu } from './studio-context-menu.mjs';
import {
  amdArchitecture,
  profileLabels,
  recommendLocalHardware,
  verdictLabels,
} from './hardware-rules.mjs';

const get = (id) => document.getElementById(id);
const invoke = window.__TAURI__?.core?.invoke;
const windowMaximize = get('window-maximize');
const startup = get('startup');
const wizard = get('setup');
const form = get('setup-form');
const submit = get('submit-setup');
const skip = get('skip-setup');
const cancel = get('cancel-setup');
const media = get('install-media');
const installRuntime = get('install-local-runtime');
const message = get('setup-error');
const preferences = get('preferences');
const localizeMarkup = bindStaticCopy();
const noWindowDrag =
  'button, a, input, textarea, summary, [role="dialog"], [role="listbox"], [data-no-drag]';
const directories = [
  {
    kind: 'data',
    input: get('data-directory'),
    status: get('directory-status'),
    text: get('directory-status-text'),
    pick: get('pick-directory'),
    restore: get('restore-default'),
    defaultKey: 'default_directory',
    currentKey: 'current_directory',
    labels: {
      new: '将在此位置创建新的听写间数据空间。',
      existing: '检测到已有听写间学习数据。将载入并保留原有学习记录与设置。',
    },
  },
  {
    kind: 'extensions',
    input: get('extensions-directory'),
    status: get('extensions-status'),
    text: get('extensions-status-text'),
    pick: get('pick-extensions'),
    restore: get('restore-extensions'),
    defaultKey: 'default_extensions',
    currentKey: 'current_extensions',
    labels: {
      new: '新下载的扩展与模型将存放在这里。',
      existing: '检测到已有扩展组件，将继续使用。',
    },
  },
];
const pending = { kind: 'pending', message: '正在检查文件夹…' };
let locale = defaultLocaleFromSystem();
let maximized = false;
let defaults;
let inspection = 0;
let inspectTimer;
let refreshTimer;
let submitting = false;
let startupLabel = '正在启动本地服务…';
let actionError;
let languageSaving = false;
let hardware;
let hardwarePending = true;
let hardwarePath;
let hardwareRequest = 0;
let hardwareChoices = new Set();
let customizedHardwareChoices = false;

function applyAppearance(appearance) {
  if (!['pine', 'slate', 'sand', 'indigo', 'graphite', 'midnight'].includes(appearance?.palette))
    return;
  const root = document.documentElement;
  root.dataset.palette = appearance.palette;
  const accent = appearance.customAccent;
  if (!/^#[\da-f]{6}$/iu.test(accent ?? '')) return;

  const paper = getComputedStyle(root).getPropertyValue('--paper').trim();
  const { ink, tint, hover, onPrimary } = accentColors(
    accent,
    paper,
    appearance.palette === 'midnight',
  );
  root.toggleAttribute('data-custom-accent', true);
  root.style.setProperty('--forest', accent);
  root.style.setProperty('--forest-soft', hover);
  root.style.setProperty('--teal', ink);
  root.style.setProperty('--teal-soft', tint);
  root.style.setProperty(
    '--border-active',
    'color-mix(in srgb, var(--teal) 55%, var(--border-strong))',
  );
  root.style.setProperty('--focus-ring', 'color-mix(in srgb, var(--teal) 36%, transparent)');
  root.style.setProperty('--on-primary', onPrimary);
}

function wirePreferenceSelects() {
  let active;
  const margin = 8;
  const gap = 4;

  const position = () => {
    if (!active) return;
    const { trigger, menu } = active;
    const rect = trigger.getBoundingClientRect();
    const viewport = document.documentElement;
    if (!rect.height || rect.bottom <= 0 || rect.top >= viewport.clientHeight) {
      close();
      return;
    }
    const width = Math.min(Math.max(rect.width, 164), viewport.clientWidth - 2 * margin);
    const left = Math.max(margin, Math.min(rect.left, viewport.clientWidth - width - margin));
    menu.style.setProperty('--setup-select-width', `${width}px`);
    const above = rect.top - gap - margin;
    const below = viewport.clientHeight - rect.bottom - gap - margin;
    const height = menu.scrollHeight + menu.offsetHeight - menu.clientHeight;
    const opensAbove = height > below && above > below;
    const maxHeight = Math.max(0, Math.min(height, opensAbove ? above : below));
    const top = opensAbove ? rect.top - gap - maxHeight : rect.bottom + gap;
    menu.style.setProperty('--setup-select-left', `${left}px`);
    menu.style.setProperty('--setup-select-top', `${Math.max(margin, top)}px`);
    menu.style.setProperty('--setup-select-height', `${maxHeight}px`);
  };

  function close() {
    if (!active) return;
    const { trigger, menu, options, index } = active;
    active = undefined;
    options[index]?.removeAttribute('data-active');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.removeAttribute('aria-activedescendant');
    menu.hidePopover();
  }

  const highlight = (index, reveal = true) => {
    const { trigger, menu, options } = active;
    options[active.index]?.removeAttribute('data-active');
    const option = options[index];
    active.index = index;
    option.toggleAttribute('data-active', true);
    trigger.setAttribute('aria-activedescendant', option.id);
    if (!reveal) return;
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top < menu.scrollTop) menu.scrollTop = top;
    if (bottom > menu.scrollTop + menu.clientHeight) menu.scrollTop = bottom - menu.clientHeight;
  };

  const choose = () => {
    const { trigger, options, index } = active;
    const value = options[index].dataset.value;
    if (value !== trigger.value) {
      trigger.value = value;
      options.forEach((option) =>
        option.setAttribute('aria-selected', String(option.dataset.value === value)),
      );
      trigger.dispatchEvent(new Event('change', { bubbles: true }));
    }
    close();
  };

  document.addEventListener('pointerdown', (event) => {
    if (active && !active.trigger.contains(event.target) && !active.menu.contains(event.target))
      close();
  });
  window.addEventListener('resize', position);
  document.addEventListener('scroll', position);
  get('setup-options').addEventListener('toggle', () => {
    if (!get('setup-options').open) close();
  });

  return [...document.querySelectorAll('.setup-select__trigger')].map((trigger) => {
    const menu = get(trigger.getAttribute('aria-controls'));
    const options = [...menu.querySelectorAll('[role="option"]')];
    const label = trigger.querySelector('span');
    const selected = () => options.findIndex((option) => option.dataset.value === trigger.value);
    const updateLabel = () => {
      label.textContent = options[selected()].textContent.trim();
    };
    const open = () => {
      close();
      active = { trigger, menu, options, index: -1, query: '', typedAt: 0 };
      menu.showPopover();
      trigger.setAttribute('aria-expanded', 'true');
      position();
      if (active) highlight(selected());
    };
    trigger.addEventListener('click', () => (active?.trigger === trigger ? close() : open()));
    trigger.addEventListener('blur', close);
    menu.addEventListener('pointerdown', (event) => {
      if (event.target.closest('[role="option"]')) event.preventDefault();
    });
    for (const [index, option] of options.entries()) {
      option.addEventListener('pointermove', () => highlight(index, false));
      option.addEventListener('click', () => {
        highlight(index, false);
        choose();
      });
    }
    trigger.addEventListener('keydown', (event) => {
      const { key } = event;
      const navigation = ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key);
      const letter =
        key.length === 1 && key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey;
      if (active?.trigger !== trigger) {
        if (!navigation && !letter) return;
        event.preventDefault();
        open();
        if (!active || key === 'ArrowDown' || key === 'ArrowUp') return;
      }
      if (key === 'Tab') {
        close();
        return;
      }
      if (!navigation && !letter && !['Enter', ' ', 'Escape'].includes(key)) return;
      event.preventDefault();
      if (key === 'Escape') {
        event.stopPropagation();
        close();
      } else if (key === 'Enter' || key === ' ') {
        choose();
      } else if (navigation) {
        const last = options.length - 1;
        const index = active.index;
        const destination = {
          ArrowDown: Math.min(index + 1, last),
          ArrowUp: Math.max(index - 1, 0),
          Home: 0,
          End: last,
        };
        highlight(destination[key]);
      } else {
        const now = performance.now();
        const next = key.toLocaleLowerCase(locale);
        const prefix = now - active.typedAt > 600 ? '' : active.query;
        const repeated = prefix === next;
        active.query = repeated ? next : prefix + next;
        active.typedAt = now;
        const start = repeated || !prefix ? active.index + 1 : active.index;
        for (let step = 0; step < options.length; step += 1) {
          const index = (start + step) % options.length;
          if (
            options[index].textContent.trim().toLocaleLowerCase(locale).startsWith(active.query)
          ) {
            highlight(index);
            break;
          }
        }
      }
    });
    return updateLabel;
  });
}

const updatePreferenceSelects = wirePreferenceSelects();

function renderHardware() {
  const badge = get('hardware-verdict');
  const deviceList = get('hardware-devices');
  const recommendation = get('hardware-recommendation');
  const choices = get('hardware-profiles');
  choices.hidden = !hardware || !installRuntime.checked;
  if (!hardware) {
    badge.textContent = '';
    delete badge.dataset.verdict;
    deviceList.textContent = copy(hardwarePending ? '正在检测硬件…' : '硬件信息暂不可用。', locale);
    recommendation.textContent = '';
    return;
  }
  const state = hardware.overallVerdict;
  badge.dataset.verdict = state;
  badge.textContent =
    (state === 'not_recommended' || state === 'lightweight_only' ? 'ⓘ ' : '✓ ') +
    verdictLabels[state][locale];
  const name = (value) =>
    locale === 'en'
      ? value.replace(/[\p{Script=Han}\u3001-\u3002\uFF01-\uFF1F]+/gu, '').trim() || 'Device'
      : value;
  const units = (amount) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(amount) + ' GiB';
  const metrics = [
    name(hardware.cpu.name),
    units(hardware.ram.totalGiB) + (locale === 'en' ? ' RAM' : ' 内存'),
  ];
  if (hardware.disk.freeGiB !== null)
    metrics.push(units(hardware.disk.freeGiB) + (locale === 'en' ? ' disk free' : ' 磁盘可用'));
  for (const gpu of hardware.gpus.filter((entry) => entry.status === 'ready'))
    metrics.push(
      name(gpu.name) + (gpu.vramBytes ? ' (' + units(gpu.vramBytes / 1024 ** 3) + ')' : ''),
    );
  for (const npu of hardware.npus.filter((entry) => entry.status === 'ready'))
    metrics.push(name(npu.name) + ' (NPU)');
  deviceList.textContent = metrics.join(' · ');
  const recommended = hardware.profiles
    .filter((entry) => entry.recommended)
    .map(({ id }) => profileLabels[id][locale]);
  recommendation.textContent = [
    ...(recommended.length ? [copy('推荐环境', locale) + ' · ' + recommended.join(' / ')] : []),
    ...(hardware.recommendedModels.length
      ? [copy('推荐模型', locale) + ' · ' + hardware.recommendedModels.join(' / ')]
      : []),
    hardware.explanation[locale],
  ].join(' · ');
  const options = get('hardware-profile-options');
  if (!choices.hidden) {
    const selectedId = document.activeElement?.dataset.profile;
    options.replaceChildren(
      ...hardware.profiles
        .filter((profile) => profile.supported)
        .map(({ id }) => {
          const label = document.createElement('label');
          const input = document.createElement('input');
          input.type = 'checkbox';
          input.checked = hardwareChoices.has(id);
          input.dataset.profile = id;
          input.addEventListener('change', () => {
            customizedHardwareChoices = true;
            if (input.checked) hardwareChoices.add(id);
            else hardwareChoices.delete(id);
            updateSubmit();
          });
          label.append(input, document.createTextNode(' ' + profileLabels[id][locale]));
          return label;
        }),
    );
    if (selectedId)
      Array.from(options.querySelectorAll('input'))
        .find((input) => input.dataset.profile === selectedId)
        ?.focus();
  }
}

function updateSubmit() {
  submit.disabled =
    submitting ||
    directories.some((item) => !item.result || ['invalid', 'pending'].includes(item.result.kind)) ||
    Boolean(installRuntime.checked && (hardwarePending || (hardware && !hardwareChoices.size)));
}

async function detectHardware(path) {
  if (path === hardwarePath) return;
  hardwarePath = path;
  hardwarePending = true;
  const revision = ++hardwareRequest;
  try {
    const probe = await invoke('detect_desktop_hardware', { extensionsPath: path });
    if (revision !== hardwareRequest) return;
    if (!probe || !Array.isArray(probe.gpus) || !Array.isArray(probe.npus))
      throw new Error('Missing hardware inventory');
    const gpus = probe.gpus.map((gpu) => ({
      ...gpu,
      architecture: gpu.vendor === 'amd' ? amdArchitecture(gpu.name) : gpu.architecture,
    }));
    hardware = recommendLocalHardware({ ...probe, gpus });
    const supported = hardware.profiles.filter((profile) => profile.supported);
    if (!customizedHardwareChoices) {
      const recommended = supported.filter((entry) => entry.recommended);
      hardwareChoices = new Set(
        (recommended.length ? recommended : supported.filter(({ id }) => id === 'cpu')).map(
          ({ id }) => id,
        ),
      );
    } else {
      hardwareChoices = new Set(
        supported.filter(({ id }) => hardwareChoices.has(id)).map(({ id }) => id),
      );
    }
  } catch {
    if (revision === hardwareRequest) hardware = undefined;
  } finally {
    if (revision === hardwareRequest) {
      hardwarePending = false;
      updateSubmit();
      renderHardware();
    }
  }
}

installRuntime.addEventListener('change', () => {
  updateSubmit();
  renderHardware();
});

function defaultLocaleFromSystem() {
  const languages = navigator.languages?.length ? navigator.languages : [navigator.language];
  const tag = languages.map((language) => language.trim()).find(Boolean);
  return !tag || tag.split(/[-_]/, 1)[0].toLowerCase() === 'zh' ? 'zh-CN' : 'en';
}

function renderMaximize() {
  windowMaximize.dataset.maximized = String(maximized);
  windowMaximize.setAttribute('aria-label', copy(maximized ? '还原窗口' : '最大化窗口', locale));
}

function wireWindowControls() {
  if (!invoke) return;
  const run = (command) => invoke(command).catch(() => undefined);
  const update = (value) => {
    if (typeof value !== 'boolean') return;
    maximized = value;
    renderMaximize();
  };
  const sync = () => void run('window_is_maximized').then(update);
  const toggle = () => void run('window_toggle_maximize').then(update);
  get('window-controls').hidden = false;
  get('window-minimize').addEventListener('click', () => void run('window_minimize'));
  windowMaximize.addEventListener('click', toggle);
  get('window-close').addEventListener('click', () => void run('window_close'));
  get('window-chrome').addEventListener('mousedown', (event) => {
    if (
      event.button !== 0 ||
      !(event.target instanceof Element) ||
      event.target.closest(noWindowDrag)
    ) {
      return;
    }
    event.preventDefault();
    if (event.detail === 2) toggle();
    else if (event.detail <= 1) void run('window_start_dragging');
  });
  window.addEventListener('resize', sync);
  sync();
}

function selectedPreferences() {
  return {
    playbackRate: Number(get('playback-rate').value),
    defaultClozeRatio: Number(get('cloze-ratio').value),
    reviewBatchSize: Number(get('review-size').value),
    autoSave: get('auto-save').checked,
  };
}

function renderPreferencesSummary() {
  updatePreferenceSelects.forEach((update) => update());
  get('options-summary-title').textContent = copy(
    preferences.hidden ? '进入后打开' : '初始偏好与进入方式',
    locale,
  );
  const summary = get('preferences-summary');
  summary.hidden = preferences.hidden;
  if (preferences.hidden) return;
  const selected = selectedPreferences();
  const rate =
    new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 2 }).format(
      selected.playbackRate,
    ) + '×';
  const ratio = new Intl.NumberFormat(locale, { style: 'percent' }).format(
    selected.defaultClozeRatio,
  );
  summary.textContent = [
    rate,
    copy('挖空 {0}', locale).replace('{0}', ratio),
    copy('每批 {0} 项', locale).replace('{0}', String(selected.reviewBatchSize)),
    copy(selected.autoSave ? '自动保存草稿' : '草稿自动保存已关闭', locale),
  ].join(' · ');
}

function renderCopy() {
  localizeMarkup(locale);
  renderMaximize();
  document.documentElement.lang = locale;
  document.title = copy('听写间', locale);
  get('locale-zh').setAttribute('aria-pressed', String(locale === 'zh-CN'));
  get('locale-en').setAttribute('aria-pressed', String(locale === 'en'));
  submit.textContent = copy(
    defaults?.can_return_to_settings ? '应用设置并重新启动' : '完成初始化并启动听写间',
    locale,
  );
  renderPreferencesSummary();
  get('startup-message').textContent =
    startup.dataset.state === 'failed'
      ? copyFailure(startupLabel, locale)
      : copy(startupLabel, locale);
  get('media-note').textContent = copy(
    defaults?.system_media
      ? '已检测到系统 FFmpeg 和 FFprobe，可直接使用'
      : '可选 · 国内镜像优先 · 导入和转码音视频',
    locale,
  );
  for (const item of directories) {
    const result = item.result ?? pending;
    item.status.dataset.kind = result.kind;
    const label = item.labels[result.kind] ?? result.message;
    item.text.textContent =
      result.kind === 'invalid' ? copyFailure(label, locale) : copy(label, locale);
    if (result.kind === 'pending') item.input.removeAttribute('aria-invalid');
    else item.input.setAttribute('aria-invalid', String(result.kind === 'invalid'));
  }
  message.hidden = !actionError;
  if (actionError) message.textContent = copyFailure(actionError, locale);
  renderHardware();
}

function showStarting(label = '正在启动本地服务…') {
  startupLabel = label;
  startup.dataset.state = 'starting';
  startup.hidden = false;
  wizard.hidden = true;
  get('log-path').hidden = true;
  get('actions').hidden = true;
  renderCopy();
}

function showStartupError(label) {
  startupLabel = label;
  startup.dataset.state = 'failed';
  renderCopy();
}

function explain(error) {
  actionError = typeof error === 'string' ? error : '无法完成此操作，请重试。';
  renderCopy();
}

function changedDirectories(immediate = false) {
  const revision = ++inspection;
  const [data, extensions] = directories.map((item) => item.input.value.trim());
  clearTimeout(inspectTimer);
  submit.disabled = true;
  for (const item of directories) item.result = pending;
  renderCopy();
  const inspect = async () => {
    const results = await Promise.allSettled([
      invoke('inspect_data_directory', { path: data }),
      defaults.extensions_locked
        ? Promise.resolve({ kind: 'verified', message: '启动环境已指定扩展目录。' })
        : invoke('inspect_extension_directory', { path: extensions, data }),
    ]);
    if (revision !== inspection) return;
    for (const [index, result] of results.entries()) {
      directories[index].result =
        result.status === 'fulfilled'
          ? result.value
          : { kind: 'invalid', message: '无法检查所选文件夹。' };
    }
    preferences.hidden = directories[0].result.kind !== 'new';
    updateSubmit();
    if (directories[1].result.kind !== 'invalid') void detectHardware(extensions);
    renderCopy();
  };
  if (immediate) void inspect();
  else inspectTimer = setTimeout(inspect, 200);
}

function showSetup(result) {
  if (!defaults) {
    for (const item of directories) item.input.value = result[item.currentKey];
    actionError = result.notice;
  }
  defaults = result;
  cancel.hidden = !result.can_return_to_settings;
  skip.hidden = Boolean(result.can_return_to_settings);
  const extensions = directories[1];
  for (const control of [extensions.input, extensions.pick, extensions.restore]) {
    control.disabled = result.extensions_locked;
  }
  media.disabled = result.system_media;
  if (result.system_media) media.checked = false;
  startup.hidden = true;
  wizard.hidden = false;
  get('setup-title').focus();
  changedDirectories(true);
  if (hardwarePath === undefined) void detectHardware(extensions.input.value.trim());
}

async function refresh() {
  clearTimeout(refreshTimer);
  try {
    const result = await invoke('bootstrap_status');
    if (!languageSaving && (result.locale === 'zh-CN' || result.locale === 'en')) {
      locale = result.locale;
    }
    if (result.state === 'setup') {
      showSetup(result);
    } else if (result.state === 'failed') {
      showStartupError(result.message);
      const path = get('log-path');
      path.textContent = result.log_path;
      path.hidden = false;
      get('edit').hidden = !result.can_setup;
      get('actions').hidden = false;
      get('retry').focus();
    } else {
      if (result.state === 'restarting') startupLabel = '正在重启本地服务…';
      renderCopy();
      refreshTimer = setTimeout(refresh, 250);
    }
  } catch {
    showStartupError('无法读取本地服务的启动状态。');
  }
}

async function complete(useDefaults) {
  if (submitting || !defaults || (useDefaults && defaults.can_return_to_settings)) return;
  submitting = true;
  submit.disabled = true;
  skip.disabled = true;
  actionError = undefined;
  showStarting('正在初始化并启动本地服务…');
  try {
    await invoke('complete_setup', {
      selection: {
        dataDir: useDefaults ? defaults.default_directory : directories[0].input.value.trim(),
        extensionsDir:
          useDefaults && !defaults.extensions_locked
            ? defaults.default_extensions
            : directories[1].input.value.trim(),
        preferences: useDefaults
          ? { playbackRate: 1, defaultClozeRatio: 0.25, reviewBatchSize: 20, autoSave: true }
          : selectedPreferences(),
        media: !useDefaults && !media.disabled && media.checked,
        localRuntime: !useDefaults && installRuntime.checked,
        ...(!useDefaults && installRuntime.checked && hardware
          ? { runtimeProfiles: [...hardwareChoices] }
          : {}),
        destination: useDefaults ? 'home' : new FormData(form).get('destination'),
      },
    });
    await refresh();
  } catch (error) {
    showSetup(defaults);
    explain(error);
  } finally {
    submitting = false;
    skip.disabled = false;
  }
}

async function changeLanguage(next) {
  if (languageSaving) return;
  const previous = locale;
  locale = next;
  renderCopy();
  if (!invoke) return;
  languageSaving = true;
  try {
    await invoke('set_desktop_locale', { locale });
  } catch (error) {
    locale = previous;
    if (wizard.hidden) showStartupError(String(error));
    else explain(error);
  } finally {
    languageSaving = false;
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!submit.disabled) void complete(false);
});
preferences.addEventListener('change', renderPreferencesSummary);
skip.addEventListener('click', () => void complete(true));
cancel.addEventListener('click', async () => {
  if (submitting) return;
  submitting = true;
  showStarting('正在重启本地服务…');
  try {
    await invoke('cancel_desktop_setup');
    await refresh();
  } catch (error) {
    showSetup(defaults);
    explain(error);
  } finally {
    submitting = false;
  }
});
get('locale-zh').addEventListener('click', () => void changeLanguage('zh-CN'));
get('locale-en').addEventListener('click', () => void changeLanguage('en'));
for (const item of directories) {
  item.input.addEventListener('input', () => {
    actionError = undefined;
    changedDirectories();
  });
  item.restore.addEventListener('click', () => {
    item.input.value = defaults[item.defaultKey];
    actionError = undefined;
    changedDirectories(true);
  });
  item.pick.addEventListener('click', async () => {
    try {
      const path = await invoke('pick_data_directory', {
        path: item.input.value.trim(),
        kind: item.kind,
      });
      if (path) {
        item.input.value = path;
        actionError = undefined;
        changedDirectories(true);
      }
    } catch (error) {
      explain(error);
    }
  });
}
get('retry').addEventListener('click', async () => {
  showStarting();
  try {
    await invoke('retry_startup');
    await refresh();
  } catch {
    showStartupError('无法重试启动，请关闭窗口后重新打开听写间。');
    get('actions').hidden = false;
  }
});
get('edit').addEventListener('click', async () => {
  try {
    await invoke('return_to_setup');
    await refresh();
  } catch (error) {
    showStartupError(String(error));
  }
});
get('logs').addEventListener('click', async () => {
  try {
    await invoke('open_log_directory');
  } catch {
    showStartupError('无法打开日志目录。');
  }
});

renderCopy();
wireWindowControls();
installStudioContextMenu();
if (invoke) {
  void invoke('bootstrap_appearance').then(applyAppearance, () => {});
  void refresh();
} else showStartupError('无法读取本地服务的启动状态。');
