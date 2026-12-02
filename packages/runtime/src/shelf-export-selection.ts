import type { ShelfEntryView, ShelfExportOptions } from '@listening/contracts';
import { DomainError } from '@listening/domain';
import type { BookshelfDetail } from '@listening/contracts';
import type { ShelfExportSelection } from './shelf-export-types.js';

export function selectShelfExportEntries(
  shelf: BookshelfDetail,
  options: ShelfExportOptions,
): ShelfExportSelection {
  const byId = new Map(shelf.entries.map((entry) => [entry.id, entry]));
  const selected = options.entryIds.map((id) => {
    const entry = byId.get(id);
    if (!entry || entry.kind !== 'unit')
      throw new DomainError('validation_error', '请选择本合集中的单元', { entityId: id });
    return { entry, path: ancestors(entry, byId) };
  });
  const catalogOrder = new Map(shelf.entries.map((entry, index) => [entry.id, index]));
  selected.sort(
    (left, right) => catalogOrder.get(left.entry.id)! - catalogOrder.get(right.entry.id)!,
  );
  const paths = selected.map(({ path }) => path);
  let common = 0;
  while (
    paths.length &&
    paths.every((path) => path[common] && path[common]!.id === paths[0]![common]?.id)
  )
    common++;
  const allUnits = shelf.entries.filter((entry) => entry.kind === 'unit');
  const wholeShelf = selected.length === allUnits.length;
  const explicitRoot = options.rootEntryId ? byId.get(options.rootEntryId) : null;
  if (
    options.rootEntryId &&
    (!explicitRoot ||
      explicitRoot.kind !== 'section' ||
      paths.some((path) => !path.some((section) => section.id === explicitRoot.id)))
  )
    throw new DomainError('validation_error', '导出根目录不包含全部所选单元');
  const rootDepth = explicitRoot
    ? paths[0]!.findIndex((section) => section.id === explicitRoot.id)
    : options.rootEntryId === null || wholeShelf
      ? 0
      : Math.max(0, common - 1);
  return { selected, byId, rootDepth };
}

function ancestors(
  entry: ShelfEntryView,
  byId: ReadonlyMap<string, ShelfEntryView>,
): ShelfEntryView[] {
  const path: ShelfEntryView[] = [];
  let parentId = entry.parentId;
  while (parentId) {
    const parent = byId.get(parentId)!;
    path.unshift(parent);
    parentId = parent.parentId;
  }
  return path;
}
