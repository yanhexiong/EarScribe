import { isDeepStrictEqual } from 'node:util';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { DomainError } from '@listening/domain';
import type { ParserRule, ParserRuleBundle, ParserRuleInfo } from '@listening/contracts';
export type { ParserRule, ParserRuleBundle, ParserRuleInfo } from '@listening/contracts';

const MAX_RULE_FILE_BYTES = 1024 * 1024;
const parserRuleId = z.string().regex(/^[a-z][a-z0-9_-]{0,79}$/u);
const host = z
  .string()
  .min(1)
  .max(255)
  .regex(/^(?:\*\.)?[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/iu)
  .refine((value) => {
    try {
      new URL(`https://${value.startsWith('*.') ? value.slice(2) : value}`);
      return true;
    } catch {
      return false;
    }
  }, 'Expected a hostname or *.hostname pattern');
const selector = z.string().min(1).max(2000);

export const ParserRuleSchema = z
  .object({
    id: parserRuleId,
    name: z.string().min(1).max(200),
    description: z.string().max(2000),
    version: z.number().int().positive().max(1_000_000),
    hosts: z.array(host).max(50),
    contentSelector: selector,
    titleSelector: selector.optional(),
    excludeSelectors: z.array(selector).max(100),
    audioSelector: selector.optional(),
    audioAttribute: z.enum(['src', 'href']).optional(),
  })
  .strict();

export const ParserRuleBundleSchema = z
  .object({
    schemaVersion: z.literal(1),
    rules: z.array(ParserRuleSchema).max(500),
  })
  .strict()
  .refine((bundle) => new Set(bundle.rules.map((rule) => rule.id)).size === bundle.rules.length, {
    message: 'Duplicate parser rule IDs are not allowed',
  });

interface ParserRuleFile {
  schemaVersion: 1;
  rules: ParserRule[];
  enabled: Record<string, boolean>;
}

export const ParserRuleFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    rules: z.array(ParserRuleSchema).max(500),
    enabled: z.record(parserRuleId, z.boolean()),
  })
  .strict()
  .refine((file) => new Set(file.rules.map((rule) => rule.id)).size === file.rules.length, {
    message: 'Duplicate parser rule IDs are not allowed',
  });

export class ParserRuleConflictError extends Error {
  readonly code = 'conflict';

  constructor(
    readonly ruleId: string,
    readonly currentVersion: number,
    message = `Parser rule ${ruleId} has changed; reload it before saving.`,
  ) {
    super(message);
    this.name = 'ParserRuleConflictError';
  }
}

export const builtinParserRules: readonly ParserRule[] = [
  {
    id: 'elllo-transcript',
    name: 'ELLLO 正文',
    description: '提取 ELLLO 课程正文，并跳过词汇练习、导航和相关内容。',
    version: 1,
    hosts: ['elllo.org', 'www.elllo.org'],
    contentSelector: '#transcript, .transcript, #maintext, .maintext',
    titleSelector: 'h1, .titletop, title',
    excludeSelectors: [
      '.notes_box',
      '.vocab-challenge',
      '.sidequiz',
      '#view2',
      '#view3',
      '.relatedvideo',
      '.navcenter',
      'nav',
      'footer',
      'aside',
    ],
    audioSelector: 'audio[src], audio source[src]',
    audioAttribute: 'src',
  },
  {
    id: 'article-template',
    name: '通用文章',
    description: '手动指定网站正文，排除导航、页脚和侧栏。',
    version: 1,
    hosts: [],
    contentSelector: 'article',
    titleSelector: 'h1',
    excludeSelectors: ['nav', 'footer', 'aside', '[aria-hidden="true"]'],
  },
  {
    id: 'manual-selector',
    name: '手选正文区域',
    description: '手动输入CSS正文选择器，适合没有通用文章结构的网站。',
    version: 1,
    hosts: [],
    contentSelector: 'main',
    excludeSelectors: ['nav', 'footer', 'aside'],
  },
];

const builtinsById = new Map(builtinParserRules.map((rule) => [rule.id, rule]));

export function readParserRules(dataDir: string): ParserRuleInfo[] {
  const file = readFile(dataDir);
  return [
    ...builtinParserRules.map((rule) => ({
      rule: structuredClone(rule),
      origin: 'builtin' as const,
      enabled: file.enabled[rule.id] ?? true,
    })),
    ...file.rules.map((rule) => ({
      rule: structuredClone(rule),
      origin: 'custom' as const,
      enabled: file.enabled[rule.id] ?? true,
    })),
  ];
}

export function saveParserRule(
  dataDir: string,
  input: ParserRule,
  expectedVersion?: number,
): ParserRuleInfo {
  const rule = ParserRuleSchema.parse(input);
  if (builtinsById.has(rule.id))
    throw new DomainError('validation_error', '内置规则不能直接编辑，请复制为自定义规则后修改。');
  const file = readFile(dataDir);
  const currentIndex = file.rules.findIndex((candidate) => candidate.id === rule.id);
  let nextRule = rule;
  if (currentIndex >= 0) {
    const current = file.rules[currentIndex]!;
    const expected = expectedVersion ?? rule.version;
    if (expected !== current.version) throw new ParserRuleConflictError(rule.id, current.version);
    if (current.version >= 1_000_000)
      throw new DomainError('validation_error', 'Parser rule version limit reached.');
    nextRule = { ...rule, version: current.version + 1 };
    file.rules[currentIndex] = nextRule;
  } else {
    if (expectedVersion !== undefined && expectedVersion !== 0)
      throw new ParserRuleConflictError(rule.id, 0);
    if (file.rules.length >= 500)
      throw new DomainError('validation_error', 'Parser rule limit reached.');
    nextRule = { ...rule, version: 1 };
    file.rules.push(nextRule);
  }
  file.enabled[nextRule.id] ??= true;
  writeFile(dataDir, file);
  return { rule: structuredClone(nextRule), origin: 'custom', enabled: file.enabled[nextRule.id]! };
}

export function setParserRuleEnabled(
  dataDir: string,
  id: string,
  enabled: boolean,
): ParserRuleInfo {
  parserRuleId.parse(id);
  if (typeof enabled !== 'boolean')
    throw new DomainError('validation_error', 'Rule enabled state must be boolean.');
  const file = readFile(dataDir);
  const builtin = builtinsById.get(id);
  const custom = file.rules.find((rule) => rule.id === id);
  const rule = builtin ?? custom;
  if (!rule) throw new DomainError('not_found', `解析规则 ${id} 不存在。`);
  file.enabled[id] = enabled;
  writeFile(dataDir, file);
  return {
    rule: structuredClone(rule),
    origin: builtin ? 'builtin' : 'custom',
    enabled,
  };
}

export function removeParserRule(dataDir: string, id: string): void {
  parserRuleId.parse(id);
  const file = readFile(dataDir);
  if (builtinsById.has(id)) {
    delete file.enabled[id];
  } else {
    const index = file.rules.findIndex((rule) => rule.id === id);
    if (index < 0) return;
    file.rules.splice(index, 1);
    delete file.enabled[id];
  }
  writeFile(dataDir, file);
}

export function importParserRules(dataDir: string, input: ParserRuleBundle): ParserRuleInfo[] {
  const bundle = parseBoundedBundle(input);
  const file = readFile(dataDir);
  const builtinConflicts: ParserRuleConflictError[] = [];
  const additions: ParserRule[] = [];
  for (const incoming of bundle.rules) {
    const builtin = builtinsById.get(incoming.id);
    if (builtin) {
      if (!isDeepStrictEqual(incoming, builtin))
        builtinConflicts.push(new ParserRuleConflictError(incoming.id, builtin.version));
      continue;
    }
    const current = file.rules.find((rule) => rule.id === incoming.id);
    if (!current) {
      additions.push(incoming);
      continue;
    }
    if (!isDeepStrictEqual(current, incoming))
      throw new ParserRuleConflictError(incoming.id, current.version);
  }
  if (builtinConflicts.length) throw builtinConflicts[0];
  if (file.rules.length + additions.length > 500)
    throw new DomainError('validation_error', 'Parser rule limit reached.');
  for (const rule of additions) {
    file.rules.push(rule);
    file.enabled[rule.id] = true;
  }
  if (additions.length) writeFile(dataDir, file);
  return readParserRules(dataDir).filter((info) =>
    bundle.rules.some((rule) => rule.id === info.rule.id),
  );
}

export function exportParserRules(dataDir: string): ParserRuleBundle {
  return {
    schemaVersion: 1,
    rules: readFile(dataDir).rules.map((rule) => structuredClone(rule)),
  };
}

export function parserRuleMatchesHost(rule: ParserRule, hostname: string): boolean {
  const candidate = hostname.toLowerCase().replace(/\.$/u, '');
  if (!rule.hosts.length) return false;
  return rule.hosts.some((pattern) => {
    const wildcard = pattern.startsWith('*.');
    const allowed = (wildcard ? pattern.slice(2) : pattern).toLowerCase().replace(/\.$/u, '');
    return candidate === allowed || (wildcard && candidate.endsWith(`.${allowed}`));
  });
}

function parseBoundedBundle(input: ParserRuleBundle): ParserRuleBundle {
  let serialized: string;
  try {
    serialized = JSON.stringify(input);
  } catch (error) {
    throw new DomainError('validation_error', '解析规则必须能序列化为 JSON。');
  }
  if (Buffer.byteLength(serialized, 'utf8') > MAX_RULE_FILE_BYTES)
    throw new DomainError('validation_error', 'Parser rule bundle exceeds 1 MB.');
  return ParserRuleBundleSchema.parse(JSON.parse(serialized));
}

function readParserRulesFile(dataDir: string): ParserRuleFile {
  try {
    const serialized = readFileSync(join(dataDir, 'parser-rules.json'), 'utf8');
    if (Buffer.byteLength(serialized, 'utf8') > MAX_RULE_FILE_BYTES)
      throw new Error('Rule file exceeds 1 MB.');
    return ParserRuleFileSchema.parse(JSON.parse(serialized));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { schemaVersion: 1, rules: [], enabled: {} };
    throw new Error(
      'Parser rule file is invalid: ' + (error instanceof Error ? error.message : 'unknown error'),
      {
        cause: error,
      },
    );
  }
}

function readFile(dataDir: string): ParserRuleFile {
  return readParserRulesFile(dataDir);
}

function writeFile(dataDir: string, file: ParserRuleFile): void {
  const parsed = ParserRuleFileSchema.parse(file);
  const serialized = JSON.stringify(parsed, null, 2);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_RULE_FILE_BYTES)
    throw new DomainError('validation_error', 'Parser rule file exceeds 1 MB.');
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const destination = join(dataDir, 'parser-rules.json');
  const temporary = join(dataDir, `.parser-rules.${process.pid}.tmp`);
  try {
    writeFileSync(temporary, serialized, { mode: 0o600 });
    renameSync(temporary, destination);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {}
    throw error;
  }
}
