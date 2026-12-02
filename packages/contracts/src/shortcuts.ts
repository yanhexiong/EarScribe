export const shortcutScopes = [
  'global',
  'transcript',
  'cloze',
  'dictation',
  'review',
  'audio',
] as const;
export type ShortcutScope = (typeof shortcutScopes)[number];

// Defaults may have aliases. A custom assignment replaces that action's complete default set.
export const shortcutCatalog = {
  'global.models': ['global', 'API 设置', 'API settings', ['Ctrl+Comma', 'Meta+Comma']],
  'global.jobs': ['global', '打开处理任务', 'Open processing tasks', []],
  'global.help': ['global', '打开快捷键设置', 'Open keyboard shortcuts', []],
  'transcript.playToggle': ['transcript', '播放 / 暂停', 'Play / pause', ['Space']],
  'transcript.prev': [
    'transcript',
    '上一句',
    'Previous sentence',
    ['ArrowUp', 'Ctrl+ArrowUp', 'Meta+ArrowUp'],
  ],
  'transcript.next': [
    'transcript',
    '下一句',
    'Next sentence',
    ['ArrowDown', 'Ctrl+ArrowDown', 'Meta+ArrowDown'],
  ],
  'transcript.save': ['transcript', '保存草稿', 'Save draft', ['Ctrl+KeyS', 'Meta+KeyS']],
  'transcript.complete': ['transcript', '确认文稿并继续', 'Confirm transcript and continue', []],
  'transcript.confirm': ['transcript', '确认当前句', 'Confirm sentence', ['Enter']],
  'transcript.split': ['transcript', '拆分当前句', 'Split sentence', ['KeyS', 'Shift+KeyS']],
  'transcript.merge': [
    'transcript',
    '与下一句合并',
    'Merge with next sentence',
    ['KeyM', 'Shift+KeyM'],
  ],
  'transcript.search': ['transcript', '查找句子', 'Find sentence', ['Ctrl+KeyF', 'Meta+KeyF']],
  'transcript.undo': ['transcript', '撤销编辑', 'Undo edit', ['Ctrl+KeyZ', 'Meta+KeyZ']],
  'transcript.redo': [
    'transcript',
    '重做编辑',
    'Redo edit',
    ['Ctrl+Shift+KeyZ', 'Shift+Meta+KeyZ', 'Ctrl+KeyY', 'Meta+KeyY'],
  ],
  'transcript.markStart': ['transcript', '标记起点', 'Mark start', ['BracketLeft']],
  'transcript.markEnd': ['transcript', '标记终点', 'Mark end', ['BracketRight']],
  'transcript.help': [
    'transcript',
    '打开校对快捷键帮助',
    'Show proofreading shortcuts',
    ['Shift+Slash'],
  ],
  'transcript.replay': ['transcript', '重听当前句', 'Replay sentence', ['KeyR', 'Shift+KeyR']],
  'transcript.audition': ['transcript', '试听波形当前句', 'Audition waveform sentence', ['F5']],
  'transcript.loop': ['transcript', '切换循环播放', 'Toggle loop playback', ['KeyL', 'Shift+KeyL']],
  'transcript.delete': ['transcript', '删除句子', 'Delete sentence', ['Delete', 'Backspace']],
  'transcript.translation': [
    'transcript',
    '切换视频原文与译文字幕',
    'Toggle video captions and translation',
    [],
  ],
  'cloze.prev': ['cloze', '上一句', 'Previous sentence', ['Alt+ArrowUp']],
  'cloze.next': ['cloze', '下一句', 'Next sentence', ['Alt+ArrowDown']],
  'cloze.manual': ['cloze', '打开手动挖空', 'Open manual cloze', []],
  'cloze.automatic': ['cloze', '打开自动挖空', 'Open automatic cloze', []],
  'cloze.replay': ['cloze', '试听当前句', 'Audition current sentence', []],
  'cloze.playToggle': ['cloze', '播放 / 暂停', 'Play / pause', []],
  'cloze.save': ['cloze', '保存挖空草稿', 'Save cloze draft', []],
  'dictation.playToggle': ['dictation', '播放 / 暂停', 'Play / pause', ['Alt+KeyP']],
  'dictation.replay': ['dictation', '重听当前句', 'Replay sentence', ['Alt+KeyR']],
  'dictation.rewind': ['dictation', '后退 3 秒', 'Rewind 3 seconds', ['Alt+KeyJ']],
  'dictation.forward': ['dictation', '前进 3 秒', 'Forward 3 seconds', ['Alt+KeyL']],
  'dictation.nextSentence': ['dictation', '跳到下一句并播放', 'Play next sentence', ['Alt+KeyN']],
  'dictation.toggleSlow': ['dictation', '切换慢速／正常速度', 'Toggle slow / normal rate', []],
  'dictation.slower': ['dictation', '降低播放速度', 'Decrease playback rate', []],
  'dictation.faster': ['dictation', '提高播放速度', 'Increase playback rate', []],
  'dictation.prevBlank': ['dictation', '上一个空格', 'Previous blank', []],
  'dictation.nextBlank': ['dictation', '下一个空格', 'Next blank', []],
  'dictation.submit': ['dictation', '提交本单元', 'Submit unit', []],
  'dictation.skip': ['dictation', '跳过当前空格', 'Skip current blank', []],
  'review.playToggle': ['review', '播放 / 暂停', 'Play / pause', ['Alt+KeyP']],
  'review.replay': ['review', '重听当前句', 'Replay sentence', ['Alt+KeyR']],
  'review.again': ['review', '评分：忘记', 'Rate again', ['Digit1']],
  'review.hard': ['review', '评分：困难', 'Rate hard', ['Digit2']],
  'review.good': ['review', '评分：记住', 'Rate good', ['Digit3']],
  'review.easy': ['review', '评分：轻松', 'Rate easy', ['Digit4']],
  'audio.playToggle': ['audio', '播放 / 暂停波形', 'Play / pause waveform', ['Space']],
  'audio.markStart': ['audio', '标记波形起点', 'Mark waveform start', ['BracketLeft']],
  'audio.markEnd': ['audio', '标记波形终点', 'Mark waveform end', ['BracketRight']],
  'audio.cutNext': ['audio', '切到下一句', 'Cut to next sentence', ['KeyT', 'Shift+KeyT']],
  'audio.audition': ['audio', '试听波形当前句', 'Audition waveform sentence', ['F5']],
} as const satisfies Record<string, readonly [ShortcutScope, string, string, readonly string[]]>;

export type ShortcutAction = keyof typeof shortcutCatalog;
export type ShortcutOverrides = Partial<Record<ShortcutAction, string | null>>;

export const shortcutActions = Object.keys(shortcutCatalog) as ShortcutAction[];

const modifiers = ['Ctrl', 'Alt', 'Shift', 'Meta'] as const;
type Modifier = (typeof modifiers)[number];
const supportedCode =
  /^(?:Key[A-Z]|Digit[0-9]|F(?:[1-9]|1[0-2])|Arrow(?:Up|Down|Left|Right)|Space|Enter|Tab|Backspace|Delete|Home|End|PageUp|PageDown|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash)$/;

export function parseShortcut(value: string): { code: string; modifiers: Modifier[] } | null {
  const parts = value.split('+');
  const code = parts.pop();
  if (!code || !supportedCode.test(code)) return null;
  const active = modifiers.filter((modifier) => parts.includes(modifier));
  if (active.length !== parts.length) return null;
  return { code, modifiers: active };
}

export function serializeShortcut(binding: NonNullable<ReturnType<typeof parseShortcut>>) {
  return [
    ...modifiers.filter((modifier) => binding.modifiers.includes(modifier)),
    binding.code,
  ].join('+');
}

export function scopeAllowsShortcut(scope: ShortcutScope, value: string) {
  const binding = parseShortcut(value);
  if (!binding) return false;
  const commandModified = binding.modifiers.some((modifier) => modifier !== 'Shift');
  if (scope === 'global' && !commandModified) return false;
  if (binding.code === 'Tab' && commandModified) return false;
  if (scope === 'transcript' && !commandModified && ['KeyJ', 'KeyK'].includes(binding.code))
    return false;
  // Keep system and native navigation keys available.
  if (binding.modifiers.includes('Alt') && ['F4', 'ArrowLeft', 'ArrowRight'].includes(binding.code))
    return false;
  if (binding.modifiers.includes('Ctrl') && binding.modifiers.includes('Alt')) return false;
  return !(
    (binding.modifiers.includes('Ctrl') || binding.modifiers.includes('Meta')) &&
    ['KeyC', 'KeyV', 'KeyX', 'KeyA', 'KeyW', 'KeyT', 'KeyN', 'KeyQ', 'KeyR', 'KeyL'].includes(
      binding.code,
    )
  );
}

export function actionAllowsShortcut(action: ShortcutAction, value: string) {
  const binding = parseShortcut(value);
  if (
    binding?.code === 'Tab' &&
    !['dictation.prevBlank', 'dictation.nextBlank', 'dictation.skip'].includes(action)
  )
    return false;
  return scopeAllowsShortcut(shortcutCatalog[action][0], value);
}

export function effectiveShortcuts(
  action: ShortcutAction,
  overrides: ShortcutOverrides,
): readonly string[] {
  const override = overrides[action];
  return override === undefined ? shortcutCatalog[action][3] : override === null ? [] : [override];
}

export function shortcutScopesOverlap(a: ShortcutScope, b: ShortcutScope) {
  return a === b || a === 'global' || b === 'global';
}

export function findShortcutConflicts(
  action: ShortcutAction,
  bindings: readonly string[],
  overrides: ShortcutOverrides,
) {
  return shortcutActions.filter(
    (candidate) =>
      candidate !== action &&
      shortcutScopesOverlap(shortcutCatalog[action][0], shortcutCatalog[candidate][0]) &&
      effectiveShortcuts(candidate, overrides).some((binding) => bindings.includes(binding)),
  );
}

export function decodeShortcutOverrides(value: unknown): ShortcutOverrides | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const result: ShortcutOverrides = {};
  for (const [key, binding] of Object.entries(value)) {
    if (!Object.hasOwn(shortcutCatalog, key)) return null;
    const action = key as ShortcutAction;
    if (binding === null) result[action] = null;
    else {
      if (typeof binding !== 'string' || !actionAllowsShortcut(action, binding)) return null;
      result[action] = serializeShortcut(parseShortcut(binding)!);
    }
  }
  return shortcutActions.some(
    (action) => findShortcutConflicts(action, effectiveShortcuts(action, result), result).length,
  )
    ? null
    : result;
}
