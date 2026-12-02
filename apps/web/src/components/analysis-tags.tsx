import type { ErrorFormTag, LearningCauseTag } from '@listening/contracts';
import { useCopy } from '../i18n/context';

export const formLabels: Array<{ tag: ErrorFormTag; label: string }> = [
  { tag: 'noun_plural_omission', label: '名词复数遗漏' },
  { tag: 'verb_inflection_difference', label: '动词词形差异' },
  { tag: 'other_inflection_difference', label: '其他词形差异' },
  { tag: 'spelling_difference_candidate', label: '拼写差异候选' },
  { tag: 'wrong_word', label: '写成其他词' },
  { tag: 'phrase_omission', label: '短语漏词' },
  { tag: 'phrase_partial_mismatch', label: '短语部分不符' },
  { tag: 'unanswered', label: '未作答' },
  { tag: 'undetermined', label: '形式待判断' },
];

export const formExplanations: Record<ErrorFormTag, string> = {
  noun_plural_omission: '结合句子语境，标准答案是名词复数，而原答对应单数形式。',
  verb_inflection_difference: '结合句子语境，原答与标准答案的动词形式不同。',
  other_inflection_difference: '原答与标准答案存在可关联的词形变化。',
  spelling_difference_candidate: '字母有少量增删或顺序差异，可能是拼写问题；请确认。',
  wrong_word: '原答与标准答案是不同的词。',
  phrase_omission: '与标准短语比较，原答缺少其中的词。',
  phrase_partial_mismatch: '原答与标准短语中的部分词不同。',
  unanswered: '这个空提交时没有填写，或被跳过；学习原因需要你确认。',
  undetermined: '目前的文字与语境证据不足以确定错误类型。',
};

export const causeLabels: Array<{ tag: LearningCauseTag; label: string }> = [
  { tag: 'unknown_word_or_sense', label: '不认识这个词或此处词义' },
  { tag: 'known_but_unheard', label: '认识，但没听出来' },
  { tag: 'spelling_not_mastered', label: '拼写还没掌握' },
  { tag: 'grammar_not_noticed_or_mastered', label: '没注意或没掌握词形' },
  { tag: 'typing_slip', label: '输入时手误' },
  { tag: 'uncertain', label: '暂不清楚' },
];

export function TagEditor<T extends string>({
  title,
  options,
  selected,
  onChange,
  disabled = false,
}: {
  title: string;
  options: Array<{ tag: T; label: string }>;
  selected: T[];
  onChange: (next: T[]) => void;
  disabled?: boolean;
}) {
  const t = useCopy();
  return (
    <fieldset className="tag-editor" disabled={disabled}>
      <legend>{title}</legend>
      {options.map((option) => (
        <label
          key={option.tag}
          className={'tag-choice' + (selected.includes(option.tag) ? ' is-selected' : '')}
        >
          <input
            type="checkbox"
            checked={selected.includes(option.tag)}
            onChange={(event) =>
              onChange(
                event.target.checked
                  ? [...selected, option.tag]
                  : selected.filter((value) => value !== option.tag),
              )
            }
          />
          <span>{t(option.label)}</span>
        </label>
      ))}
    </fieldset>
  );
}

export function labelName(label: string) {
  return (
    formLabels.find((item) => item.tag === label)?.label ||
    causeLabels.find((item) => item.tag === label)?.label ||
    label.replaceAll('_', ' ')
  );
}
