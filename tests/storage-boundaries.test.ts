import { expect, it } from 'vitest';
import { forbiddenSnapshotReferences } from '../scripts/storage-boundaries.js';

it.each([
  'store.readFullSnapshot()',
  'store.runFullSnapshot(state => state)',
  'store["readFullSnapshot"]()',
  'const snapshot = store.readFullSnapshot.bind(store)',
  'const { readFullSnapshot: snapshot } = store',
  'store.exportData()',
  'store.replaceData(snapshot)',
  'loadFullSnapshot(query)',
  'import { loadFullSnapshot as rows } from \"./state-repository.js\"; rows(query)',
])('rejects archive access from an interactive module: %s', (source) => {
  expect(forbiddenSnapshotReferences(source, 'apps/server/src/new-route.ts')).toHaveLength(1);
});
it('allows explicit aggregate reads, archive modules and test fixtures', () => {
  expect(
    forbiddenSnapshotReferences(
      "store.read({aggregate:'session',id})",
      'apps/server/src/new-route.ts',
    ),
  ).toEqual([]);
  expect(
    forbiddenSnapshotReferences('store.exportData()', 'packages/runtime/src/backup.ts'),
  ).toEqual([]);
  expect(
    forbiddenSnapshotReferences('store.readFullSnapshot()', 'packages/storage/src/index.ts'),
  ).toEqual([]);
  expect(
    forbiddenSnapshotReferences('store.runFullSnapshot(seed)', 'packages/domain/test/fixture.ts'),
  ).toEqual([]);
});
