import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  builtInSourceProfiles,
  createSourceRegistry,
  SourceRuleFileSchema,
  type WebSourceProfile,
} from '@listening/sources';

/** Reloaded per request/job, so local rule changes need no application rebuild. */
export function readSourceProfiles(dataDir: string): WebSourceProfile[] {
  const filename = process.env.LISTENING_SOURCE_RULES ?? join(dataDir, 'source-rules.json');
  const profiles = new Map(builtInSourceProfiles.map((profile) => [profile.id, profile]));
  if (!existsSync(filename)) {
    if (process.env.LISTENING_SOURCE_RULES) throw new Error('来源规则文件不存在：' + filename);
    return [...profiles.values()];
  }
  try {
    const content = readFileSync(filename, 'utf8');
    if (Buffer.byteLength(content) > 1024 * 1024) throw new Error('规则文件超过 1 MB');
    const rules = SourceRuleFileSchema.parse(JSON.parse(content));
    for (const profile of rules.profiles) profiles.set(profile.id, profile);
    return [...profiles.values()];
  } catch (error) {
    throw new Error(
      '来源规则文件无效：' +
        filename +
        '；' +
        (error instanceof Error ? error.message : '无法解析'),
    );
  }
}
export function configuredSourceRegistry(dataDir: string) {
  return createSourceRegistry({ profiles: readSourceProfiles(dataDir) });
}
