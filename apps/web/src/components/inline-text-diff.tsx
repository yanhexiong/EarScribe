import { useCopy } from '../i18n/context';
import { diffWords } from 'diff';
import './inline-text-diff.css';

export function InlineTextDiff({ before, after }: { before: string; after: string }) {
  const t = useCopy();
  return (
    <p className="inline-text-diff" aria-label={t('候选文字差异')}>
      {diffWords(before, after).map((part, index) =>
        part.removed ? (
          <del key={index}>{part.value}</del>
        ) : part.added ? (
          <ins key={index}>{part.value}</ins>
        ) : (
          <span key={index}>{part.value}</span>
        ),
      )}
    </p>
  );
}
