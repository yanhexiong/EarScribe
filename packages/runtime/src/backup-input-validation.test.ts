import { describe, expect, it } from 'vitest';
import { parseBackupManifestText, parseBackupRecordJson } from './backup-input-validation.js';

describe('backup input validation', () => {
  it('reports malformed manifest and record JSON as input validation errors', () => {
    expect(() => parseBackupManifestText('{')).toThrow('备份清单不是有效的 JSON 文件');
    expect(() => parseBackupRecordJson('{', 'media', 'media-one')).toThrow(
      '备份记录 media/media-one 的 JSON 格式无效',
    );
  });

  it('checks required state arrays before callers inspect references', () => {
    const manifest = {
      schemaVersion: 1,
      createdAt: '2026-10-30T00:00:00.000Z',
      snapshot: {
        schemaVersion: 1,
        state: { schemaVersion: 1, learners: [], translations: [] },
        records: [],
      },
      assets: [],
    };

    expect(() => parseBackupManifestText(JSON.stringify(manifest))).toThrow(
      '备份清单的数据结构不完整或格式无效',
    );
  });
});
