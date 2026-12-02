import { describe, expect, it } from 'vitest';
import { carriedSelection } from '../../pages/material-exercise-persistence';
import { describeGenerationSettings, generationChoiceFrom } from './generation-options';

describe('generation settings', () => {
  it('restores the method an exercise was generated with', () => {
    expect(generationChoiceFrom({ useAI: true })).toEqual({ method: 'ai' });
    expect(generationChoiceFrom({ useAI: false, selector: 'evidence' })).toEqual({
      method: 'evidence',
    });
    expect(generationChoiceFrom({ useAI: false })).toEqual({ method: 'rules' });
    expect(generationChoiceFrom(undefined)).toEqual({ method: 'rules' });
  });

  it('names how a draft was made, including the level an automatic draft used', () => {
    expect(describeGenerationSettings({ source: 'manual_selection' })).toBe('手动挖空');
    expect(describeGenerationSettings({ useAI: false })).toBe('本地规则生成');
    expect(describeGenerationSettings({ useAI: true })).toBe('AI 生成');
    expect(
      describeGenerationSettings({
        useAI: false,
        selector: 'evidence',
        difficulty: 'auto',
        level: 0.38,
      }),
    ).toBe('按听力难点生成（难度 4/10）');
    expect(
      describeGenerationSettings({ useAI: false, selector: 'evidence', difficulty: 'easy' }),
    ).toBe('按听力难点生成（轻松）');
  });
});

describe('carriedSelection', () => {
  const selection = { model: 'm', pMiss: 0.2, reasons: ['读得很快'], features: {} };

  it('keeps evidence only for the same answer at the same position', () => {
    expect(carriedSelection({ answer: 'get', selection }, 'get')).toEqual({ selection });
    expect(carriedSelection({ answer: 'get', selection }, 'got')).toEqual({});
    expect(carriedSelection({ answer: 'get' }, 'get')).toEqual({});
    expect(carriedSelection(undefined, 'get')).toEqual({});
  });
});
