import {
  effectiveShortcuts,
  findShortcutConflicts,
  actionAllowsShortcut,
  shortcutActions,
  shortcutCatalog,
  type ShortcutAction,
  type ShortcutOverrides,
  type ShortcutScope,
} from '@listening/contracts';
import { RotateCcw, Unlink } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useCopy } from '../i18n/context';
import { refreshShortcuts, saveShortcuts, useShortcutOverrides } from '../lib/shortcut-settings';
import { actionShortcuts, shortcutFromKey, shortcutLabel, shortcutName } from '../lib/shortcuts';
import './shortcut-settings.css';

const scopeNames = {
  global: ['全局', 'Global'],
  transcript: ['原文校对', 'Transcript proofreading'],
  cloze: ['挖空', 'Cloze'],
  dictation: ['听写', 'Dictation'],
  review: ['复习', 'Review'],
  audio: ['音频工作台', 'Audio workspace'],
} as const satisfies Record<ShortcutScope, readonly [string, string]>;

const scopeOrder = ['transcript', 'dictation', 'cloze', 'audio', 'review', 'global'] as const;

const descriptions: Partial<Record<ShortcutAction, readonly [string, string]>> = {
  'global.models': ['打开模型与服务设置。', 'Open model and service settings.'],
  'global.jobs': ['查看任务进度与失败记录。', 'See task progress and failures.'],
  'global.help': ['查看和修改按键绑定。', 'View and edit key bindings.'],
  'transcript.save': [
    '保存当前修订，留在校对阶段。',
    'Save the current revision and stay in proofreading.',
  ],
  'transcript.complete': ['确认整份文稿后进入挖空。', 'Finish proofreading and open cloze.'],
  'transcript.confirm': ['标为已确认，移到下一句。', 'Mark the sentence confirmed and advance.'],
  'transcript.split': ['按播放头位置拆分当前句。', 'Split the current sentence at the playhead.'],
  'transcript.search': ['打开句子搜索框。', 'Focus the sentence search field.'],
  'transcript.markStart': ['将播放头位置设为句子起点。', 'Set the sentence start to the playhead.'],
  'transcript.markEnd': ['将播放头位置设为句子终点。', 'Set the sentence end to the playhead.'],
  'transcript.delete': [
    '删除本句或选中的多句，可以撤销。',
    'Delete the current or selected sentences. You can undo.',
  ],
  'transcript.translation': [
    '在视频预览中显示或隐藏双语字幕。',
    'Show or hide bilingual captions in the video preview.',
  ],
  'cloze.manual': ['切换到手动选词标签。', 'Switch to the manual word selection tab.'],
  'cloze.automatic': ['切换到自动挖空标签。', 'Switch to the automatic cloze tab.'],
  'cloze.save': ['保存手动挖空并打开预览。', 'Save manual blanks and open the preview.'],
  'dictation.replay': [
    '从当前输入空格所在的句子开头重听。',
    'Replay from the start of the sentence containing the active blank.',
  ],
  'dictation.toggleSlow': ['在 0.8× 和 1× 间来回切换。', 'Switch between 0.8× and 1× playback.'],
  'dictation.slower': ['切换到相邻的较慢档位。', 'Switch to the next slower rate.'],
  'dictation.faster': ['切换到相邻的较快档位。', 'Switch to the next faster rate.'],
  'dictation.submit': [
    '如有未填空格，先请求确认。',
    'Ask for confirmation if any blanks are unanswered.',
  ],
  'dictation.skip': [
    '移到下一空，保留已输入的内容。',
    'Move to the next blank and keep any text already entered.',
  ],
  'review.again': ['按“忘记”评分并继续。', 'Rate Again and continue.'],
  'review.hard': ['按“困难”评分并继续。', 'Rate Hard and continue.'],
  'review.good': ['按“记住”评分并继续。', 'Rate Good and continue.'],
  'review.easy': ['按“轻松”评分并继续。', 'Rate Easy and continue.'],
  'audio.cutNext': [
    '以播放头为当前句终点，移到下一句。',
    'End the sentence at the playhead and advance.',
  ],
  'audio.audition': [
    '播放波形中当前句的时间区间。',
    'Play the current sentence range in the waveform.',
  ],
};

type Confirmation =
  | {
      kind: 'replace';
      action: ShortcutAction;
      binding: string | null | undefined;
      conflicts: ShortcutAction[];
    }
  | { kind: 'reset' };

export function ShortcutSettings() {
  const t = useCopy();
  const overrides = useShortcutOverrides();
  const [recording, setRecording] = useState<ShortcutAction | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [message, setMessage] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const recorder = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const actionButtons = useRef(new Map<ShortcutAction, HTMLButtonElement>());
  const resetButton = useRef<HTMLButtonElement>(null);

  function reload() {
    setLoadFailed(false);
    return refreshShortcuts()
      .then(() => setLoaded(true))
      .catch(() => setLoadFailed(true));
  }

  useEffect(() => {
    void reload();
  }, []);

  useEffect(() => {
    if (recording && !confirmation) recorder.current?.focus();
  }, [recording, confirmation]);

  useEffect(() => {
    if (confirmation && !dialog.current?.open) dialog.current?.showModal();
    else if (!confirmation && dialog.current?.open) dialog.current.close();
  }, [confirmation]);

  async function persist(next: ShortcutOverrides, action?: ShortcutAction) {
    setSaving(true);
    setMessage('');
    try {
      await saveShortcuts(next);
      setRecording(null);
      setConfirmation(null);
    } catch {
      setMessage(t('保存快捷键失败，请重试。', 'Could not save keyboard shortcuts. Try again.'));
    } finally {
      setSaving(false);
      if (action) requestAnimationFrame(() => actionButtons.current.get(action)?.focus());
      else requestAnimationFrame(() => resetButton.current?.focus());
    }
  }

  function assign(action: ShortcutAction, binding: string | null | undefined, replace = false) {
    const next = { ...overrides };
    if (binding === undefined) delete next[action];
    else next[action] = binding;
    const conflicts = findShortcutConflicts(action, effectiveShortcuts(action, next), next);
    if (conflicts.length && !replace) {
      setConfirmation({ kind: 'replace', action, binding, conflicts });
      return;
    }
    for (const conflict of conflicts) next[conflict] = null;
    void persist(next, action);
  }

  function cancelRecord(action: ShortcutAction) {
    setRecording(null);
    setMessage('');
    requestAnimationFrame(() => actionButtons.current.get(action)?.focus());
  }

  function capture(event: KeyboardEvent<HTMLDivElement>, action: ShortcutAction) {
    event.preventDefault();
    event.stopPropagation();
    if (
      saving ||
      event.repeat ||
      event.nativeEvent.isComposing ||
      event.getModifierState('AltGraph')
    )
      return;
    if (event.key === 'Escape') {
      cancelRecord(action);
      return;
    }
    if (['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return;
    if (
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      !event.metaKey &&
      (event.key === 'Backspace' || event.key === 'Delete')
    ) {
      if (effectiveShortcuts(action, overrides).length) assign(action, null);
      return;
    }
    const binding = shortcutFromKey(event);
    if (!binding || !actionAllowsShortcut(action, binding)) {
      setMessage(
        t(
          '此按键组合不可用，请尝试其他组合。',
          'This key combination is unavailable. Try another.',
        ),
      );
      return;
    }
    setMessage('');
    assign(action, binding);
  }

  function closeConfirmation() {
    if (saving || !confirmation) return;
    setConfirmation(null);
    if (confirmation.kind === 'reset') requestAnimationFrame(() => resetButton.current?.focus());
    else cancelRecord(confirmation.action);
  }

  const conflictDetails =
    confirmation?.kind === 'replace'
      ? t(
          '此按键已分配给 {0}。替换后会解除原绑定。',
          'This key is assigned to {0}. Replacing it will unbind those actions.',
          [
            confirmation.conflicts
              .map((action) => {
                const [zh, en] = scopeNames[shortcutCatalog[action][0]];
                return t('{0} · {1}', '{0} · {1}', [t(zh, en), shortcutName(action, t)]);
              })
              .join(t('、', ', ')),
          ],
        )
      : '';

  const dialogTitle =
    confirmation?.kind === 'reset'
      ? t('重置所有快捷键', 'Reset all shortcuts')
      : t('快捷键冲突', 'Shortcut conflict');

  return (
    <section
      id="shortcuts"
      className="settings-section shortcut-settings"
      aria-labelledby="shortcuts-title"
      tabIndex={-1}
    >
      <div className="settings-section-heading">
        <h2 id="shortcuts-title">{t('键盘快捷键', 'Keyboard shortcuts')}</h2>
        <button
          ref={resetButton}
          type="button"
          className="button button--outline button--small"
          disabled={!loaded || saving}
          onClick={() => {
            setRecording(null);
            setMessage('');
            setConfirmation({ kind: 'reset' });
          }}
        >
          {t('重置所有快捷键', 'Reset all shortcuts')}
        </button>
      </div>
      {loadFailed ? (
        <div className="notice notice--error" role="alert">
          {t('无法读取快捷键设置。', 'Could not load keyboard shortcuts.')}
          <button
            className="button button--quiet button--small"
            type="button"
            onClick={() => void reload()}
          >
            {t('重试', 'Retry')}
          </button>
        </div>
      ) : null}
      {message ? (
        <p className="notice notice--error" role="alert">
          {message}
        </p>
      ) : null}
      <div className="shortcut-settings__groups">
        {scopeOrder.map((scope) => (
          <section
            key={scope}
            className="shortcut-settings__group"
            aria-labelledby={'shortcut-scope-' + scope}
          >
            <h3 id={'shortcut-scope-' + scope}>{t(scopeNames[scope][0], scopeNames[scope][1])}</h3>
            <ul>
              {shortcutActions
                .filter((action) => shortcutCatalog[action][0] === scope)
                .map((action) => {
                  const name = shortcutName(action, t);
                  const description = descriptions[action];
                  const bindings = actionShortcuts(action, overrides);
                  const active = recording === action;
                  return (
                    <li key={action} data-shortcut-action={action}>
                      <div className="shortcut-settings__copy">
                        <span
                          id={'shortcut-action-name-' + action}
                          className="shortcut-settings__name"
                        >
                          {name}
                        </span>
                        {description ? (
                          <span className="shortcut-settings__description">
                            {t(description[0], description[1])}
                          </span>
                        ) : null}
                      </div>
                      <div className="shortcut-settings__actions">
                        {active ? (
                          <>
                            <div
                              ref={recorder}
                              role="textbox"
                              aria-label={t('录制 {0} 的快捷键', 'Recording shortcut for {0}', [
                                name,
                              ])}
                              aria-describedby="shortcut-recording-instructions"
                              className="shortcut-settings__recorder"
                              data-shortcut-capture
                              tabIndex={0}
                              onKeyDown={(event) => {
                                if (
                                  event.key === 'Tab' &&
                                  (event.shiftKey || !actionAllowsShortcut(action, 'Tab'))
                                )
                                  return;
                                capture(event, action);
                              }}
                            >
                              {t('按下快捷键', 'Press a shortcut')}
                            </div>
                            <button
                              className="button button--quiet button--small"
                              type="button"
                              onClick={() => cancelRecord(action)}
                            >
                              {t('取消录制', 'Cancel recording')}
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              ref={(element) => {
                                if (element) actionButtons.current.set(action, element);
                                else actionButtons.current.delete(action);
                              }}
                              type="button"
                              className="button button--outline button--small shortcut-settings__binding"
                              aria-label={t('录制快捷键', 'Record shortcut')}
                              aria-describedby={
                                'shortcut-action-name-' + action + ' shortcut-current-' + action
                              }
                              data-tooltip={t('录制快捷键', 'Record shortcut')}
                              disabled={!loaded || saving}
                              onClick={() => {
                                setMessage('');
                                setRecording(action);
                              }}
                            >
                              <span id={'shortcut-current-' + action}>
                                {bindings ? <kbd>{bindings}</kbd> : t('未绑定', 'Unbound')}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="icon-button shortcut-settings__icon"
                              aria-label={t('恢复默认', 'Restore default')}
                              aria-describedby={'shortcut-action-name-' + action}
                              data-tooltip={t('恢复默认', 'Restore default')}
                              disabled={!loaded || saving || !Object.hasOwn(overrides, action)}
                              onClick={() => assign(action, undefined)}
                            >
                              <RotateCcw size={15} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className="icon-button shortcut-settings__icon"
                              aria-label={t('解除绑定', 'Unbind')}
                              aria-describedby={'shortcut-action-name-' + action}
                              data-tooltip={t('解除绑定', 'Unbind')}
                              disabled={!loaded || saving || !bindings}
                              onClick={() => assign(action, null)}
                            >
                              <Unlink size={15} aria-hidden="true" />
                            </button>
                          </>
                        )}
                      </div>
                      {active ? (
                        <p id="shortcut-recording-instructions">
                          {t(
                            '按 Esc 取消，按 Backspace 或 Delete 解除绑定。',
                            'Press Esc to cancel, or Backspace or Delete to unbind.',
                          )}
                        </p>
                      ) : null}
                      {confirmation?.kind === 'replace' && confirmation.action === action ? (
                        <p className="shortcut-settings__conflict" role="alert">
                          {conflictDetails}
                        </p>
                      ) : null}
                    </li>
                  );
                })}
            </ul>
          </section>
        ))}
      </div>
      <dialog
        ref={dialog}
        className="shortcut-settings__dialog"
        aria-labelledby="shortcut-dialog-title"
        aria-describedby="shortcut-dialog-description"
        onCancel={(event) => {
          event.preventDefault();
          closeConfirmation();
        }}
      >
        <h2 id="shortcut-dialog-title">{dialogTitle}</h2>
        <p id="shortcut-dialog-description">
          {confirmation?.kind === 'replace'
            ? (confirmation.binding ? shortcutLabel(confirmation.binding) + ' · ' : '') +
              conflictDetails
            : t(
                '所有操作都会恢复为默认快捷键。',
                'All actions will return to their default shortcuts.',
              )}
        </p>
        {message ? <p role="alert">{message}</p> : null}
        <div className="shortcut-settings__dialog-actions">
          <button
            className="button button--quiet"
            type="button"
            disabled={saving}
            onClick={closeConfirmation}
            autoFocus
          >
            {t('取消', 'Cancel')}
          </button>
          <button
            className="button button--primary"
            type="button"
            disabled={saving}
            onClick={() => {
              if (confirmation?.kind === 'replace')
                assign(confirmation.action, confirmation.binding, true);
              else void persist({});
            }}
          >
            {confirmation?.kind === 'replace' ? t('替换', 'Replace') : t('重置', 'Reset')}
          </button>
        </div>
      </dialog>
    </section>
  );
}
