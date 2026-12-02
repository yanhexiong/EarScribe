import type { StateQuery, StateScope } from '@listening/contracts';
import { isJsonObject } from './state-json.js';
import type { LoadedState, SqlQuery } from './state-codec.js';
import { StateSelectionBuilder } from './state-selection.js';
import { loadHistoryQuery } from './query-scope-history.js';
import { loadLibraryQuery } from './query-scope-library.js';
import { loadDueReviewsQuery } from './query-scope-history.js';
import { loadStatisticsQuery } from './query-scope-statistics.js';
import { loadMaterialDeletionQuery } from './query-scope-deletion.js';
import { selectOperationQuery } from './query-scope-operations.js';

/** Loads an indexed aggregate/query projection. The caller owns the SQLite transaction. */
export function loadQueryState<State>(
  template: State,
  scope: Exclude<StateQuery, StateScope>,
  query: SqlQuery,
): LoadedState<State> {
  const metadata = query('SELECT json, arrays_json FROM state_meta WHERE id=1').get();
  if (
    !isJsonObject(metadata) ||
    typeof metadata.json !== 'string' ||
    typeof metadata.arrays_json !== 'string'
  )
    throw new Error('数据库缺少有效的应用状态元数据');

  const selection = new StateSelectionBuilder(metadata.json, metadata.arrays_json, query);
  let rootFound = true;
  switch (scope.aggregate) {
    case 'history':
      loadHistoryQuery(selection, scope, query);
      break;
    case 'dueReviews':
      loadDueReviewsQuery(selection, scope);
      break;
    case 'statistics':
      loadStatisticsQuery(selection, scope);
      break;
    case 'materialDeletion':
      rootFound = loadMaterialDeletionQuery(selection, scope);
      break;
    case 'library':
      loadLibraryQuery(selection, scope);
      break;
    default:
      rootFound = selectOperationQuery(selection, scope);
      break;
  }
  return selection.finish(template, rootFound);
}
