import { describe, expect, it } from 'vitest';
import { clozeReadinessIssues, clozeStageIssues } from './cloze-readiness.js';

const material = { mediaId: 'audio', durationMs: 5000 };

it('requires explicit transcript confirmation even when imported timings are complete', () => {
  const cues = [
    {
      id: 'cue',
      text: 'Hello.',
      timeStartMs: 0,
      timeEndMs: 1000,
      alignmentStatus: 'manual',
      excludedFromExercises: false,
    },
  ];
  expect(clozeReadinessIssues(material, cues)).toEqual([]);
  expect(clozeStageIssues(material, { status: 'needs_review' }, cues)).toHaveLength(1);
  expect(clozeStageIssues(material, { status: 'draft' }, cues)).toHaveLength(1);
  expect(clozeStageIssues(material, { status: 'ready' }, cues)).toEqual([]);
  expect(
    clozeStageIssues(material, { status: 'ready' }, [{ ...cues[0]!, timeEndMs: null }]).length,
  ).toBeGreaterThan(0);
});

describe('clozeReadinessIssues', () => {
  it('allows ordered cues separated by silence', () => {
    expect(
      clozeReadinessIssues(material, [
        {
          id: 'first',
          text: 'First sentence.',
          timeStartMs: 0,
          timeEndMs: 1000,
          alignmentStatus: 'aligned',
          excludedFromExercises: false,
        },
        {
          id: 'second',
          text: 'Second sentence.',
          timeStartMs: 1400,
          timeEndMs: 2500,
          alignmentStatus: 'manual',
          excludedFromExercises: false,
        },
      ]),
    ).toEqual([]);
  });

  it('requires audio, non-empty body text, confirmed timing, and in-bounds ranges', () => {
    const issues = clozeReadinessIssues({ mediaId: null, durationMs: 5000 }, [
      {
        id: 'empty',
        text: '  ',
        timeStartMs: null,
        timeEndMs: 100,
        alignmentStatus: 'needs_review',
        excludedFromExercises: false,
      },
      {
        id: 'outside',
        text: 'Outside audio.',
        timeStartMs: 0,
        timeEndMs: 6000,
        alignmentStatus: 'unmatched',
        excludedFromExercises: false,
      },
    ]);

    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ segmentId: null, message: '请先添加有效音频并确认音频时长。' }),
        expect.objectContaining({ segmentId: 'empty', message: '正文片段不能为空。' }),
        expect.objectContaining({
          segmentId: 'empty',
          message: '正文片段必须有完整、有效且位于音频范围内的时间定位。',
        }),
        expect.objectContaining({ segmentId: 'empty', message: '正文片段的音文定位尚未确认。' }),
        expect.objectContaining({
          segmentId: 'outside',
          message: '正文片段必须有完整、有效且位于音频范围内的时间定位。',
        }),
        expect.objectContaining({ segmentId: 'outside', message: '正文片段的音文定位尚未确认。' }),
      ]),
    );
  });

  it('rejects overlapping or out-of-order cue ranges', () => {
    const issues = clozeReadinessIssues(material, [
      {
        id: 'first',
        text: 'First.',
        timeStartMs: 1000,
        timeEndMs: 2000,
        alignmentStatus: 'manual',
        excludedFromExercises: false,
      },
      {
        id: 'second',
        text: 'Second.',
        timeStartMs: 1500,
        timeEndMs: 2500,
        alignmentStatus: 'aligned',
        excludedFromExercises: false,
      },
      {
        id: 'third',
        text: 'Third.',
        timeStartMs: 500,
        timeEndMs: 900,
        alignmentStatus: 'manual',
        excludedFromExercises: false,
      },
    ]);

    expect(issues.filter((issue) => issue.message.includes('按原文顺序'))).toEqual([
      {
        segmentId: 'second',
        message: '正文片段的音频定位必须按原文顺序排列且互不重叠。',
      },
      {
        segmentId: 'third',
        message: '正文片段的音频定位必须按原文顺序排列且互不重叠。',
      },
    ]);
  });

  it('ignores excluded and metadata segments and requires at least one body segment', () => {
    expect(
      clozeReadinessIssues(material, [
        {
          id: 'metadata',
          text: 'Chapter title',
          timeStartMs: null,
          timeEndMs: null,
          alignmentStatus: 'unmatched',
          excludedFromExercises: false,
          metadata: { key: 'heading' },
        },
        {
          id: 'excluded',
          text: 'Supplementary note',
          timeStartMs: null,
          timeEndMs: null,
          alignmentStatus: 'unmatched',
          excludedFromExercises: true,
        },
      ]),
    ).toEqual([{ segmentId: null, message: '没有可用于挖空的正文片段。' }]);
  });
});
