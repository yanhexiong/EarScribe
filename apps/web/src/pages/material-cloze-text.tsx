import { countWords } from '@listening/contracts';
import { BlankWordSlots } from '../components/BlankWordSlots';
import type { EditableTranscriptBlank as LocalBlank } from '../features/transcript-workspace/review-workspace-types';
import { useCopy } from '../i18n/context';
import './material-cloze-text.css';
export function ClozePreview({
  text,
  blanks,
  showAnswers = false,
}: {
  text: string;
  blanks: LocalBlank[];
  showAnswers?: boolean;
}) {
  const t = useCopy();
  let cursor = 0;
  const parts: React.ReactNode[] = [];
  for (const blank of [...blanks].sort((a, b) => a.startOffset - b.startOffset)) {
    parts.push(text.slice(cursor, blank.startOffset));
    parts.push(
      <BlankWordSlots
        key={blank.startOffset}
        wordCount={Math.max(1, countWords(blank.answer))}
        className={'blank-word-slots--preview' + (showAnswers ? ' blank-word-slots--answers' : '')}
        accessibleLabel={
          showAnswers
            ? t('挖空：{0}', undefined, [blank.answer])
            : t('挖空位置，共 {0} 个词', undefined, [Math.max(1, countWords(blank.answer))])
        }
      >
        {showAnswers ? <strong className="cloze-preview__answer">{blank.answer}</strong> : null}
      </BlankWordSlots>,
    );
    cursor = blank.endOffset;
  }
  parts.push(text.slice(cursor));
  return <>{parts}</>;
}
