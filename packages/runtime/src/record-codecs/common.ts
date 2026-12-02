import type { RecordDecodeContext } from '@listening/storage';

export function object(value: unknown, context: RecordDecodeContext, path: string) {
  if (isRecord(value)) return value;
  return invalid(context, path, '必须是对象');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function string(value: unknown, context: RecordDecodeContext, path: string): string {
  if (typeof value === 'string') return value;
  return invalid(context, path, '必须是文字');
}

export function nonemptyString(value: unknown, context: RecordDecodeContext, path: string): string {
  const result = string(value, context, path);
  if (result.length > 0) return result;
  return invalid(context, path, '不能为空');
}

export function nullableString(
  value: unknown,
  context: RecordDecodeContext,
  path: string,
): string | null {
  return value === null ? null : string(value, context, path);
}

export function optionalString(
  source: Record<string, unknown>,
  key: string,
  context: RecordDecodeContext,
): string | undefined {
  return source[key] === undefined ? undefined : string(source[key], context, key);
}

export function finiteNumber(value: unknown, context: RecordDecodeContext, path: string): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return invalid(context, path, '必须是有限数字');
}

export function nonnegativeInteger(
  value: unknown,
  context: RecordDecodeContext,
  path: string,
): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  return invalid(context, path, '必须是非负整数');
}

export function positiveInteger(
  value: unknown,
  context: RecordDecodeContext,
  path: string,
): number {
  const result = nonnegativeInteger(value, context, path);
  if (result > 0) return result;
  return invalid(context, path, '必须是正整数');
}

export function boolean(value: unknown, context: RecordDecodeContext, path: string): boolean {
  if (typeof value === 'boolean') return value;
  return invalid(context, path, '必须是布尔值');
}

export function timestamp(value: unknown, context: RecordDecodeContext, path: string): string {
  const result = string(value, context, path);
  if (Number.isFinite(Date.parse(result))) return result;
  return invalid(context, path, '必须是有效时间');
}

export function nullableNumber(
  value: unknown,
  context: RecordDecodeContext,
  path: string,
): number | null {
  return value === null ? null : finiteNumber(value, context, path);
}

export function stringArray(value: unknown, context: RecordDecodeContext, path: string): string[] {
  if (!Array.isArray(value)) return invalid(context, path, '必须是数组');
  return value.map((entry, index) => string(entry, context, `${path}[${index}]`));
}

export function rows<T>(
  value: unknown,
  context: RecordDecodeContext,
  path: string,
  decode: (value: unknown, context: RecordDecodeContext, path: string) => T,
): T[] {
  if (!Array.isArray(value)) return invalid(context, path, '必须是数组');
  return value.map((entry, index) => decode(entry, context, `${path}[${index}]`));
}

export function oneOf<const Values extends readonly string[]>(
  value: unknown,
  values: Values,
  context: RecordDecodeContext,
  path: string,
): Values[number] {
  const result = values.find((candidate) => candidate === value);
  if (result !== undefined) return result;
  return invalid(context, path, '取值无效');
}

export function oneOfNumber<const Values extends readonly number[]>(
  value: unknown,
  values: Values,
  context: RecordDecodeContext,
  path: string,
): Values[number] {
  const result = values.find((candidate) => candidate === value);
  if (result !== undefined) return result;
  return invalid(context, path, '取值无效');
}

export function invalid(context: RecordDecodeContext, path: string, message: string): never {
  throw new Error(`${context.collection}/${context.id} ${context.path}.${path} ${message}`);
}
