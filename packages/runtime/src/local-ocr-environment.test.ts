import { describe, expect, it } from 'vitest';
import {
  resolveLocalOcrCpuLayout,
  resolveLocalOcrFramePipelineCpuLayout,
} from './local-ocr-environment.js';

describe('local OCR CPU layout', () => {
  it('uses at most half the available logical CPUs and caps the default at eight', () => {
    expect(resolveLocalOcrCpuLayout(1, undefined)).toEqual({
      budget: 1,
      workers: 1,
      intraThreads: 1,
    });
    expect(resolveLocalOcrCpuLayout(8, undefined)).toEqual({
      budget: 4,
      workers: 4,
      intraThreads: 1,
    });
    expect(resolveLocalOcrCpuLayout(224, undefined)).toEqual({
      budget: 8,
      workers: 4,
      intraThreads: 2,
    });
  });

  it('bounds an explicit positive thread budget by the available CPUs', () => {
    expect(resolveLocalOcrCpuLayout(16, '16')).toEqual({
      budget: 16,
      workers: 4,
      intraThreads: 4,
    });
    expect(resolveLocalOcrCpuLayout(8, '16')).toEqual({
      budget: 8,
      workers: 4,
      intraThreads: 2,
    });
    expect(resolveLocalOcrCpuLayout(8, 'invalid')).toEqual({
      budget: 4,
      workers: 4,
      intraThreads: 1,
    });
    expect(resolveLocalOcrCpuLayout(8, '0')).toEqual({
      budget: 4,
      workers: 4,
      intraThreads: 1,
    });
    expect(resolveLocalOcrCpuLayout(8, '-1')).toEqual({
      budget: 4,
      workers: 4,
      intraThreads: 1,
    });
    expect(resolveLocalOcrCpuLayout(8, '  ')).toEqual({
      budget: 4,
      workers: 4,
      intraThreads: 1,
    });
    expect(resolveLocalOcrCpuLayout(8, '2.5')).toEqual({
      budget: 4,
      workers: 4,
      intraThreads: 1,
    });
  });

  it('can trade workers for intra-op threads without exceeding the configured budget', () => {
    expect(resolveLocalOcrCpuLayout(224, '8', '4')).toEqual({
      budget: 8,
      workers: 4,
      intraThreads: 2,
    });
    expect(resolveLocalOcrCpuLayout(224, '8', '8')).toEqual({
      budget: 8,
      workers: 8,
      intraThreads: 1,
    });
  });

  it('reserves decoder capacity while keeping the total pipeline within its budget', () => {
    expect(resolveLocalOcrFramePipelineCpuLayout(224, undefined, undefined)).toEqual({
      totalBudget: 8,
      decodeThreads: 2,
      ocrBudget: 6,
      workers: 3,
      intraThreads: 2,
    });
    expect(resolveLocalOcrFramePipelineCpuLayout(8, undefined, undefined)).toEqual({
      totalBudget: 4,
      decodeThreads: 1,
      ocrBudget: 3,
      workers: 3,
      intraThreads: 1,
    });
    expect(resolveLocalOcrFramePipelineCpuLayout(4, undefined, undefined)).toEqual({
      totalBudget: 2,
      decodeThreads: 1,
      ocrBudget: 1,
      workers: 1,
      intraThreads: 1,
    });
    expect(resolveLocalOcrFramePipelineCpuLayout(1, undefined, undefined)).toEqual({
      totalBudget: 1,
      decodeThreads: 0,
      ocrBudget: 1,
      workers: 1,
      intraThreads: 1,
    });
  });
});
