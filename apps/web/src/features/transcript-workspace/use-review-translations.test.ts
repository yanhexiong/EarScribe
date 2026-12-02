// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TaskRecord } from '@listening/contracts';
import {
  ProposedApiError,
  translationApi,
  type RevisionTranslations,
  type SegmentTranslation,
} from '../../api/proposed';
import { useReviewTranslations } from './use-review-translations';

const task = vi.hoisted(() => ({ status: 'running' }));
vi.mock('./use-task', () => ({
  useTask: () => ({
    task: { id: 'translation-job', status: task.status },
    error: '',
    cancel: vi.fn(),
  }),
}));

let root: Root;
let container: HTMLDivElement;
let state: ReturnType<typeof useReviewTranslations>;
function Probe({ revision }: { revision: string }) {
  state = useReviewTranslations(revision);
  return null;
}
function stored(text = '服务端译文', version = 1): SegmentTranslation {
  return {
    segmentId: 'segment-a',
    text,
    version,
    source: 'user',
    updatedAt: '2026-10-31T00:00:00Z',
  };
}
function view(revisionId: string, text = '服务端译文'): RevisionTranslations {
  return {
    revisionId,
    language: 'zh-CN',
    items: [stored(text)],
    model: { configured: true, name: 'mock' },
  };
}
async function render(revision = 'revision-a') {
  await act(async () => {
    root.render(createElement(Probe, { revision }));
  });
}
beforeEach(() => {
  task.status = 'running';
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  vi.spyOn(translationApi, 'list').mockImplementation(async (id) => view(id));
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

it('preserves an edited translation when a completed task reloads server rows', async () => {
  await render();
  await act(async () => state.change('segment-a', '我的未保存译文'));
  task.status = 'succeeded';
  await render();
  expect(state.data?.items[0]?.text).toBe('服务端译文');
  expect(state.drafts['segment-a']).toBe('我的未保存译文');
  expect(state.getDirtyDrafts()).toEqual({ 'segment-a': '我的未保存译文' });
});
it('keeps drafts edited while a translation task request is in flight', async () => {
  const generatedTask: TaskRecord = {
    id: 'translation-job',
    type: 'translate_segments',
    status: 'queued',
    stage: '排队中',
    input: {},
    createdAt: '2026-10-31T00:00:00Z',
    updatedAt: '2026-10-31T00:00:00Z',
    attempts: 0,
    checkpoints: {},
    runAttempt: 0,
    inputVersion: 1,
    history: [],
    events: [],
  };
  let resolveGenerate!: (task: TaskRecord) => void;
  vi.spyOn(translationApi, 'generate').mockImplementation(
    () => new Promise((resolve) => (resolveGenerate = resolve)),
  );
  await render();

  let generation!: Promise<void>;
  await act(async () => {
    generation = state.generateMissing(['segment-a']);
    await Promise.resolve();
  });
  await act(async () => state.change('segment-b', '生成期间编辑的译文'));
  await act(async () => {
    resolveGenerate(generatedTask);
    await generation;
  });

  expect(state.drafts['segment-b']).toBe('生成期间编辑的译文');
  expect(state.getDirtyDrafts()).toEqual({ 'segment-b': '生成期间编辑的译文' });
});
it('ignores an old save response after switching revision', async () => {
  let resolveSave!: (value: SegmentTranslation) => void;
  vi.spyOn(translationApi, 'save').mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveSave = resolve;
      }),
  );
  await render();
  await act(async () => state.change('segment-a', '旧版本的未保存译文'));
  let request!: Promise<boolean>;
  await act(async () => {
    request = state.save('segment-a');
  });
  await render('revision-b');
  await act(async () => {
    resolveSave(stored('旧版本的未保存译文', 2));
    await request;
  });
  expect(state.data?.revisionId).toBe('revision-b');
  expect(state.drafts['segment-a']).toBe('服务端译文');
  expect(state.getDirtyDrafts()).toEqual({});
});
it('keeps the local draft on conflict and retries against the refreshed version', async () => {
  vi.mocked(translationApi.list).mockImplementation(async (id) => ({
    ...view(id),
    items: [stored('另一窗口的新译文', 2)],
  }));
  const save = vi
    .spyOn(translationApi, 'save')
    .mockRejectedValueOnce(new ProposedApiError('译文已修改', 409))
    .mockResolvedValueOnce(stored('保留我的编辑', 3));
  await render();
  await act(async () => state.change('segment-a', '保留我的编辑'));
  await act(async () => {
    expect(await state.save('segment-a')).toBe(false);
  });
  expect(state.getDirtyDrafts()).toEqual({ 'segment-a': '保留我的编辑' });
  expect(state.rowStates['segment-a']?.message).toContain('你的编辑仍保留');
  await act(async () => {
    expect(await state.save('segment-a')).toBe(true);
  });
  expect(save).toHaveBeenLastCalledWith('revision-a', 'segment-a', '保留我的编辑', 2);
  expect(state.getDirtyDrafts()).toEqual({});
});
it('clears all dirty bookkeeping after changing back to the saved translation', async () => {
  const save = vi.spyOn(translationApi, 'save');
  await render();
  await act(async () => state.change('segment-a', '暂时改稿'));
  await act(async () => state.change('segment-a', '服务端译文'));
  await act(async () => {
    expect(await state.save('segment-a')).toBe(true);
  });
  expect(save).not.toHaveBeenCalled();
  expect(state.getDirtyDrafts()).toEqual({});
  expect(state.dirtyDrafts).toEqual({});
});
