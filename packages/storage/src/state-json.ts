export type JsonObject = Record<string, unknown>;

const optionalTopLevelKeys = new Set(['library', 'translations']);
const entityArrays = new Set([
  'learners',
  'materials',
  'materialRevisions',
  'segments',
  'exercises',
  'exerciseVersions',
  'blanks',
  'sessions',
  'sessionDrafts',
  'attempts',
  'attemptCorrections',
  'learningItems',
  'errorObservations',
  'errorAnalyses',
  'reviewCards',
  'reviewAttempts',
  'reviewEvents',
  'idempotencyReceipts',
  'translations',
]);
const libraryEntityArrays = new Set(['library.shelves', 'library.entries', 'library.plans']);

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseJson(text: string, label: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'JSON 语法错误';
    throw new Error(`${label}不是有效的 JSON：${reason}`);
  }
}

export function stringifyJson(value: unknown, label: string): string {
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch (error) {
    const reason = error instanceof Error ? error.message : '无法序列化';
    throw new Error(`${label}无法保存：${reason}`);
  }
  if (json === undefined) throw new Error(`${label}不是可保存的 JSON 值`);
  return json;
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (!isJsonObject(value)) return JSON.stringify(value);
  return `{${Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    .join(',')}}`;
}

export function isStateData<State>(value: unknown, template: State): value is State {
  if (!isJsonObject(value) || !isJsonObject(template)) return false;
  if (Object.values(value).some((item) => item !== undefined && !isJsonValue(item))) return false;
  return matchesStateTemplate(value, template, true);
}

/** Validates a tree returned by JSON.parse without allocating an Object.values array per object. */
export function isParsedStateData<State>(value: unknown, template: State): value is State {
  if (!isJsonObject(value) || !isJsonObject(template) || !finiteNumbers(value)) return false;
  return matchesStateTemplate(value, template, true);
}

/** Checks a snapshot envelope after the storage decoder has checked every row payload. */
export function isDecodedStateData<State>(value: unknown, template: State): value is State {
  if (!isJsonObject(value) || !isJsonObject(template) || !finiteNumbers(value)) return false;
  return matchesStateTemplate(value, template, false);
}

function matchesStateTemplate(
  value: JsonObject,
  template: JsonObject,
  validateEntityPayloads: boolean,
): boolean {
  for (const key of Object.keys(template)) {
    if (!(key in value) || value[key] === undefined) {
      if (optionalTopLevelKeys.has(key)) continue;
      return false;
    }
    const expected = template[key];
    const actual = value[key];
    if (Array.isArray(expected)) {
      if (!Array.isArray(actual)) return false;
      if (
        validateEntityPayloads &&
        entityArrays.has(key) &&
        !actual.every((item) => isEntityPayload(key, item))
      )
        return false;
    } else if (expected !== null && typeof expected === 'object') {
      if (!isJsonObject(actual)) return false;
    } else if (typeof actual !== typeof expected) {
      return false;
    }
  }
  const expectedLibrary = template.library;
  if (isJsonObject(expectedLibrary)) {
    const actualLibrary = value.library;
    if (!isJsonObject(actualLibrary)) return false;
    for (const entity of libraryEntityArrays) {
      const child = entity.slice('library.'.length);
      if (!(child in expectedLibrary)) continue;
      const expectedRows = expectedLibrary[child];
      const actualRows = actualLibrary[child];
      if (!Array.isArray(expectedRows) || !Array.isArray(actualRows)) return false;
      if (validateEntityPayloads && !actualRows.every((row) => isLibraryEntity(entity, row)))
        return false;
    }
  }
  return true;
}

function finiteNumbers(value: unknown): boolean {
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || value === null) return true;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++)
      if (!finiteNumbers(value[index])) return false;
    return true;
  }
  if (!isJsonObject(value)) return true;
  for (const key in value)
    if (Object.hasOwn(value, key) && !finiteNumbers(value[key])) return false;
  return true;
}

function isJsonValue(value: unknown): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  return (
    isJsonObject(value) &&
    Object.values(value).every((item) => item === undefined || isJsonValue(item))
  );
}

export function isEntityPayload(entity: string, value: unknown): boolean {
  if (!isJsonObject(value)) return false;
  if (entity === 'translations')
    return (
      hasStrings(value, ['revisionId', 'segmentId', 'text', 'source', 'updatedAt']) &&
      (value.origin === undefined || isTranslationOrigin(value.origin))
    );
  if (libraryEntityArrays.has(entity)) return isLibraryEntity(entity, value);
  switch (entity) {
    case 'learners':
      return typeof value.id === 'string';
    case 'materials':
      return hasStrings(value, ['id', 'learnerId']);
    case 'materialRevisions':
      return (
        hasStrings(value, ['id', 'materialId', 'transcriptKind', 'status']) &&
        (value.translationCarryover === undefined ||
          isTranslationCarryover(value.translationCarryover))
      );
    case 'segments':
      return (
        hasStrings(value, ['id', 'revisionId', 'text', 'alignmentStatus', 'createdAt']) &&
        typeof value.ordinal === 'number' &&
        Number.isInteger(value.ordinal) &&
        (value.translationNeedsReview === undefined ||
          typeof value.translationNeedsReview === 'boolean')
      );
    case 'exercises':
      return hasStrings(value, ['id', 'learnerId', 'materialId']);
    case 'exerciseVersions':
      return (
        hasStrings(value, ['id', 'exerciseId', 'materialRevisionId']) &&
        isStringArray(value.segmentIds) &&
        isStringArray(value.blankIds)
      );
    case 'blanks':
      return (
        hasStrings(value, ['id', 'exerciseVersionId', 'segmentId', 'answer']) &&
        (value.selection === undefined || isClozeSelection(value.selection))
      );
    case 'sessions':
      return hasStrings(value, ['id', 'learnerId', 'exerciseVersionId', 'status']);
    case 'sessionDrafts':
      return (
        hasStrings(value, ['id', 'sessionId']) &&
        isJsonObject(value.answersByBlank) &&
        (value.skippedBlankIds === undefined || isStringArray(value.skippedBlankIds))
      );
    case 'attempts':
      return (
        hasStrings(value, ['id', 'learnerId', 'sessionId', 'exerciseVersionId', 'segmentId']) &&
        Array.isArray(value.outcomes) &&
        value.outcomes.every(
          (outcome) => isJsonObject(outcome) && hasStrings(outcome, ['blankId', 'answer']),
        )
      );
    case 'attemptCorrections':
      return hasStrings(value, ['id', 'attemptId', 'submissionId']);
    case 'learningItems':
      return hasStrings(value, ['id', 'learnerId', 'exerciseVersionId', 'segmentId', 'blankId']);
    case 'errorObservations':
      return (
        hasStrings(value, ['id', 'learnerId', 'learningItemId', 'blankId']) &&
        isJsonObject(value.context) &&
        hasStrings(value.context, ['materialId', 'materialRevisionId', 'segmentId'])
      );
    case 'errorAnalyses':
      return hasStrings(value, ['id', 'observationId']);
    case 'reviewCards':
      return hasStrings(value, ['id', 'learnerId', 'learningItemId']);
    case 'reviewAttempts':
      return hasStrings(value, ['id', 'learnerId', 'cardId', 'submissionId']);
    case 'reviewEvents':
      return hasStrings(value, ['id', 'reviewAttemptId', 'cardId', 'submissionId']);
    case 'idempotencyReceipts':
      return hasStrings(value, [
        'id',
        'operation',
        'submissionId',
        'canonicalRequest',
        'resultType',
        'resultId',
      ]);
    default:
      return typeof value.id === 'string';
  }
}

function hasStrings(value: JsonObject, keys: string[]): boolean {
  return keys.every((key) => typeof value[key] === 'string');
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isClozeSelection(value: unknown): boolean {
  if (
    !isJsonObject(value) ||
    typeof value.model !== 'string' ||
    value.model.length === 0 ||
    value.model.length > 100 ||
    typeof value.pMiss !== 'number' ||
    !Number.isFinite(value.pMiss) ||
    value.pMiss < 0 ||
    value.pMiss > 1 ||
    !Array.isArray(value.reasons) ||
    value.reasons.length > 3 ||
    !value.reasons.every((reason) => typeof reason === 'string' && reason.length <= 100) ||
    !isJsonObject(value.features)
  )
    return false;
  return Object.values(value.features).every(
    (feature) =>
      typeof feature === 'number' && Number.isFinite(feature) && feature >= 0 && feature <= 1,
  );
}

function isLibraryEntity(entity: string, value: JsonObject): boolean {
  if (entity === 'library.shelves') return hasStrings(value, ['id', 'learnerId']);
  if (entity === 'library.entries') return hasStrings(value, ['id', 'shelfId', 'kind']);
  if (entity === 'library.plans')
    return (
      typeof value.id === 'string' && Array.isArray(value.tasks) && value.tasks.every(isJsonObject)
    );
  return false;
}

function isTranslationOrigin(value: unknown): boolean {
  if (!isJsonObject(value)) return false;
  switch (value.kind) {
    case 'user':
    case 'ocr':
      return true;
    case 'subtitle_file':
      return typeof value.fileName === 'string' && value.fileName.length > 0;
    case 'caption_track':
      return typeof value.trackLanguage === 'string' && value.trackLanguage.length > 0;
    case 'model':
      return typeof value.model === 'string' && value.model.length > 0;
    default:
      return false;
  }
}

function isTranslationCarryover(value: unknown): boolean {
  return (
    isJsonObject(value) &&
    [value.carriedCount, value.droppedCount].every(
      (count) => typeof count === 'number' && Number.isSafeInteger(count) && count >= 0,
    )
  );
}
