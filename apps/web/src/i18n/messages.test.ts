import { describe, expect, it } from 'vitest';
import { english } from './english';
import { defaultLocaleFromSystem, resolveLocale, translate } from './messages';

describe('defaultLocaleFromSystem', () => {
  it.each(['zh', 'zh-CN', 'zh-TW', 'zh-HK', 'zh-SG', 'zh-Hans', ' ZH_hant '])(
    'uses Simplified Chinese for %s',
    (language) => expect(defaultLocaleFromSystem(language)).toBe('zh-CN'),
  );

  it.each(['en', 'en-US', 'ja-JP', 'de-DE', 'fr-FR', 'ko-KR', 'zhish'])(
    'uses English for %s',
    (language) => {
      expect(defaultLocaleFromSystem(language)).toBe('en');
    },
  );

  it('uses the first non-empty preference', () => {
    expect(defaultLocaleFromSystem(['', '  ', 'ja-JP', 'zh-CN'])).toBe('en');
    expect(defaultLocaleFromSystem(['zh-TW', 'en-US'])).toBe('zh-CN');
  });

  it('falls back to Simplified Chinese when system language information is missing', () => {
    for (const empty of [undefined, null, '', '  ', [], ['', '  ']]) {
      expect(defaultLocaleFromSystem(empty)).toBe('zh-CN');
    }
  });
});

it('prefers the desktop locale over the saved locale, then uses the system language', () => {
  expect(resolveLocale()).toBe('zh-CN');
  expect(resolveLocale('zh-CN', 'en', 'zh-CN')).toBe('en');
  expect(resolveLocale('en', 'zh-CN', 'en-US')).toBe('zh-CN');
  expect(resolveLocale('zh-CN', 'de', 'en-US')).toBe('zh-CN');
  expect(resolveLocale('en', null, 'zh-TW')).toBe('en');
  expect(resolveLocale('de', null, ['ja-JP', 'zh-CN'])).toBe('en');
  expect(resolveLocale(null, undefined, 'zh-Hans')).toBe('zh-CN');
});

it('translates known interface copy and interpolates values in either language', () => {
  expect(translate('zh-CN', '把英语听进日常')).toBe('把英语听进日常');
  expect(translate('en', '把英语听进日常')).toBe('Bring English into your day');
  expect(translate('en', '复习，{0} 项到期', undefined, [8])).toBe('Review, 8 due');
  expect(translate('zh-CN', '复习，{0} 项到期', undefined, [8])).toBe('复习，8 项到期');
  expect(translate('en', 'Learner’s original transcript')).toBe('Learner’s original transcript');
});

it('keeps English dictionary punctuation ASCII', () => {
  const cjkPunctuation = /[\u3001-\u3002\uFF01-\uFF1F【】「」]/u;
  expect(Object.values(english).filter((value) => cjkPunctuation.test(value))).toEqual([]);
});

it.each([
  ['云端语音合成', 'Cloud text-to-speech'],
  ['音色 (Voice)', 'Voice'],
  ['语音转写 · Audio', 'Audio Transcriptions'],
  ['语音合成 · Speech', 'Audio Speech (TTS)'],
  ['AI 语音合成音频', 'Generate AI audio'],
  ['TTS 朗读原句', 'Read original sentence aloud'],
  ['手动添加', 'Add manually'],
  ['常规与学习偏好', 'General and study preferences'],
  ['默认文稿处理与静音规则', 'Transcript and silence defaults'],
  ['调整计划偏好', 'Adjust plan preferences'],
  ['编辑信息', 'Edit details'],
  ['编辑文稿', 'Edit transcript'],
  ['更换模型', 'Change model'],
  ['每批数量', 'Cards per batch'],
])('provides both locale strings for %s', (zh, en) => {
  expect(translate('zh-CN', zh)).toBe(zh);
  expect(translate('en', zh)).toBe(en);
});

it('interpolates the active model and daily study goal without translating model IDs', () => {
  expect(translate('en', '当前模型：{0}', undefined, ['CosyVoice2-0.5B'])).toBe(
    'Current model: CosyVoice2-0.5B',
  );
  expect(translate('en', '每日目标 {0} 分钟', undefined, [35])).toBe('Daily goal 35 min');
});

it('translates known messages that already contain values', () => {
  expect(translate('en', '请求失败（503）')).toBe('Request failed (503)');
  expect(translate('en', '与备用对齐相差 500 毫秒')).toBe('Fallback alignment differs by 500 ms');
  expect(translate('en', '未在词典中的译文')).toBe('未在词典中的译文');
});
