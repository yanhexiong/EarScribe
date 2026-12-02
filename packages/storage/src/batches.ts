/** Keep SQLite parameter lists bounded without copying the whole set of batches. */
export function* batches<T>(values: readonly T[], size: number): Generator<T[]> {
  for (let offset = 0; offset < values.length; offset += size)
    yield values.slice(offset, offset + size);
}
