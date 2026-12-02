export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | JsonObject;
export interface JsonObject {
  [key: string]: JsonValue;
}
export type JsonRecord = Record<string, unknown>;

export function isJsonRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isJsonValue(value: unknown): value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (!isJsonRecord(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  return Object.values(value).every(isJsonValue);
}

export function isJsonObject(value: unknown): value is JsonObject {
  return isJsonRecord(value) && isJsonValue(value);
}

export function requireRecord(value: unknown, label: string): JsonRecord {
  if (isJsonRecord(value)) return value;
  return fail(`${label}必须是对象`);
}

export function decodeJsonValue(value: unknown, label = '记录'): JsonValue {
  if (isJsonValue(value)) return value;
  return fail(`${label}不是有效的 JSON 值`);
}

export function requireJsonObject(value: unknown, label: string): JsonObject {
  if (isJsonObject(value)) return value;
  return fail(`${label}必须是 JSON 对象`);
}

export function requireArray(value: unknown, label: string): unknown[] {
  if (Array.isArray(value)) return value;
  return fail(`${label}必须是数组`);
}

export function requireNonemptyString(value: unknown, label: string): string {
  if (typeof value === 'string' && value.length > 0) return value;
  return fail(`${label}无效`);
}

export function nullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

export function requireNonnegativeInteger(value: unknown, label: string): number {
  if (isNonnegativeInteger(value)) return value;
  return fail(`${label}无效`);
}

export function isNonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isPositiveInteger(value: unknown): value is number {
  return isNonnegativeInteger(value) && value > 0;
}

export function requireTaskStatus(value: unknown): string {
  if (
    value === 'draft' ||
    value === 'queued' ||
    value === 'running' ||
    value === 'succeeded' ||
    value === 'failed' ||
    value === 'needs_review' ||
    value === 'cancelled'
  )
    return value;
  return fail('任务状态无效');
}

export function parseJson(json: string, label: string): unknown {
  try {
    const value: unknown = JSON.parse(json);
    return value;
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'JSON 语法错误';
    throw new Error(`${label}无效：${detail}`);
  }
}

export function parseJsonValue(json: string, label: string): JsonValue {
  return decodeJsonValue(parseJson(json, label), label);
}

export function stringifyJson(value: unknown, label: string): string {
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch (error) {
    const detail = error instanceof Error ? error.message : '无法序列化';
    throw new Error(`${label}无法保存：${detail}`);
  }
  if (json === undefined) return fail(`${label}不是可保存的 JSON 值`);
  return json;
}

export function fail(message: string): never {
  throw new Error(message);
}
