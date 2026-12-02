import type { TranslationAcquisitionOptions } from '@listening/contracts';

/** What the speech dialog hands to cloud or local transcription. */
export type SpeechInput = TranslationAcquisitionOptions & {
  language: 'en' | 'zh' | 'auto';
  chunkSeconds: number;
  startMs: number;
  endMs: number;
  splitOnCommas: boolean;
  maxSentenceWords: number;
};

/** The translation fields of a source task request, without keys the user did not set. */
export function translationFields({
  keepTranslations,
  translation,
}: TranslationAcquisitionOptions): TranslationAcquisitionOptions {
  return {
    ...(keepTranslations === undefined ? {} : { keepTranslations }),
    ...(translation ? { translation } : {}),
  };
}
