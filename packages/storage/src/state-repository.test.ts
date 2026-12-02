import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStore } from './index.js';
import { StateRepository } from './state-repository.js';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
function filename() {
  const directory = mkdtempSync(join(tmpdir(), 'listening-scoped-rows-'));
  directories.push(directory);
  return join(directory, 'listening.sqlite');
}
function initial() {
  return {
    stateVersion: 0,
    library: {
      enabled: true,
      shelves: [{ id: 'shelf-a', learnerId: 'local' }],
      entries: [{ id: 'entry-a', shelfId: 'shelf-a', kind: 'material' }],
      plans: [{ id: 'plan-a', tasks: [] }],
    },
    materials: ['a', 'b'].map((id) => ({ id, learnerId: 'local' })),
    materialRevisions: ['a', 'b'].map((id) => ({
      id: 'r-' + id,
      materialId: id,
      transcriptKind: 'provided',
      status: 'draft',
    })),
    segments: ['a', 'b'].map((id) => ({
      id: 's-' + id,
      revisionId: 'r-' + id,
      ordinal: 0,
      text: id,
      alignmentStatus: 'needs_review',
      createdAt: '2026-10-29T00:00:00.000Z',
    })),
    translations: ['a', 'b'].map((id) => ({
      revisionId: 'r-' + id,
      segmentId: 's-' + id,
      text: id,
      source: 'user',
      version: 1,
      updatedAt: '2026-10-29T00:00:00.000Z',
    })),
  };
}

describe('normalized scoped row persistence', () => {
  it('updates only the selected sentence and metadata, leaving another aggregate byte-for-byte unchanged', () => {
    const store = new SqliteStore(filename(), initial);
    try {
      const other = store.db
        .prepare("SELECT * FROM state_rows WHERE material_id='b' ORDER BY entity,id")
        .all();
      const before = store.db.prepare('SELECT total_changes() AS count').get();
      store.run(
        (state) => {
          state.segments[0].text = 'changed';
          state.stateVersion++;
        },
        { aggregate: 'material', id: 'a' },
      );
      const after = store.db.prepare('SELECT total_changes() AS count').get();
      expect(Number(after?.count) - Number(before?.count)).toBe(2);
      expect(
        store.db.prepare("SELECT * FROM state_rows WHERE material_id='b' ORDER BY entity,id").all(),
      ).toEqual(other);
      expect(store.readFullSnapshot().segments.map((row) => row.text)).toEqual(['changed', 'b']);
    } finally {
      store.close();
    }
  });

  it('rolls back when a new scoped entity ID collides with an unloaded row', () => {
    const store = new SqliteStore(filename(), initial);
    try {
      const before = store.readFullSnapshot();
      expect(() =>
        store.run(
          (state) => {
            state.segments = [{ ...state.segments[0], id: 's-b', text: 'must not overwrite b' }];
            state.stateVersion++;
          },
          { aggregate: 'material', id: 'a' },
        ),
      ).toThrow();
      expect(store.readFullSnapshot()).toEqual(before);
    } finally {
      store.close();
    }
  });

  it('never decodes an unrelated material payload to read or edit a sentence', () => {
    const store = new SqliteStore(filename(), initial);
    try {
      store.db
        .prepare("UPDATE state_rows SET json='not-json' WHERE entity='segments' AND id='s-b'")
        .run();
      expect(store.read({ aggregate: 'material', id: 'a' }).segments.map((row) => row.id)).toEqual([
        's-a',
      ]);
      store.run(
        (state) => {
          state.segments[0].text = 'still editable';
        },
        { aggregate: 'revision', id: 'r-a' },
      );
      expect(store.read({ aggregate: 'material', id: 'a' }).segments[0].text).toBe(
        'still editable',
      );
      expect(
        store.db.prepare("SELECT json FROM state_rows WHERE entity='segments' AND id='s-b'").get()
          ?.json,
      ).toBe('not-json');
      expect(() => store.readFullSnapshot()).toThrow(/JSON/u);
    } finally {
      store.close();
    }
  });

  it('restores a compact full snapshot with sorted, validated entity rows', () => {
    const store = new SqliteStore(filename(), initial);
    try {
      const repository = new StateRepository(initial(), (sql) => store.db.prepare(sql));
      expect(repository.loadFullSnapshot()).toEqual(store.readFullSnapshot());
    } finally {
      store.close();
    }
  });

  it('persists the optional pending translation marker on a segment row', () => {
    const state = initial();
    Object.assign(state.segments[0]!, { translationNeedsReview: true });
    const store = new SqliteStore(filename(), () => state);
    try {
      expect(Reflect.get(store.readFullSnapshot().segments[0]!, 'translationNeedsReview')).toBe(
        true,
      );
    } finally {
      store.close();
    }
  });

  it('orders a full snapshot by persisted position and permits gaps after deletions', () => {
    const store = new SqliteStore(filename(), initial);
    try {
      const repository = new StateRepository(initial(), (sql) => store.db.prepare(sql));
      store.db
        .prepare("UPDATE state_rows SET position=4 WHERE entity='materials' AND id='b'")
        .run();
      expect(repository.loadFullSnapshot().materials.map((material) => material.id)).toEqual([
        'a',
        'b',
      ]);
    } finally {
      store.close();
    }
  });

  it('rejects malformed JSON, row IDs and positions while reading a full snapshot', () => {
    const cases = [
      {
        sql: "UPDATE state_rows SET json='not-json' WHERE entity='segments' AND id='s-a'",
        expected: /state\.segments\/s-a/u,
      },
      {
        sql: "UPDATE state_rows SET id='tampered' WHERE entity='materials' AND id='a'",
        expected: /实体主键不匹配/u,
      },
      {
        sql: "UPDATE state_rows SET position=-1 WHERE entity='segments' AND id='s-a'",
        expected: /顺序无效/u,
      },
      {
        sql: "UPDATE state_rows SET position=0 WHERE entity='segments' AND id='s-b'",
        expected: /顺序无效/u,
      },
      {
        sql: "UPDATE state_rows SET entity='orphan' WHERE entity='materials' AND id='a'",
        expected: /未登记的实体/u,
      },
    ];

    for (const scenario of cases) {
      const store = new SqliteStore(filename(), initial);
      try {
        const repository = new StateRepository(initial(), (sql) => store.db.prepare(sql));
        store.db.prepare(scenario.sql).run();
        expect(() => repository.loadFullSnapshot()).toThrow(scenario.expected);
      } finally {
        store.close();
      }
    }
  });

  it('rejects finite JSON syntax that overflows to Infinity when parsed', () => {
    const store = new SqliteStore(filename(), initial);
    try {
      store.db
        .prepare('UPDATE state_rows SET json=? WHERE entity=? AND id=?')
        .run('{"id":"a","learnerId":"local","score":1e400}', 'materials', 'a');
      expect(() => store.readFullSnapshot()).toThrow(/格式与当前版本不兼容/u);
    } finally {
      store.close();
    }
  });

  it('checks optional translations and bookshelf payloads even when omitted from the template', () => {
    for (const scenario of [
      {
        sql: "UPDATE state_rows SET json=json_remove(json,'$.text') WHERE entity='translations' AND revision_id='r-a'",
      },
      {
        sql: "UPDATE state_rows SET json=json_remove(json,'$.learnerId') WHERE entity='library.shelves' AND id='shelf-a'",
      },
    ]) {
      const store = new SqliteStore(filename(), initial);
      try {
        const repository = new StateRepository({}, (sql) => store.db.prepare(sql));
        store.db.prepare(scenario.sql).run();
        expect(() => repository.loadFullSnapshot()).toThrow(/实体格式无效/u);
      } finally {
        store.close();
      }
    }
  });

  it('cannot hide unloaded rows by removing the global array directory in a partial transaction', () => {
    const store = new SqliteStore(filename(), initial);
    try {
      const before = store.readFullSnapshot();
      expect(() =>
        store.run(
          (state) => {
            Reflect.deleteProperty(state, 'translations');
          },
          { aggregate: 'material', id: 'a' },
        ),
      ).toThrow();
      expect(store.readFullSnapshot()).toEqual(before);
    } finally {
      store.close();
    }
  });

  it('serializes real concurrent process writers without losing updates', async () => {
    const path = filename();
    const store = new SqliteStore(path, () => ({ count: 0 }));
    try {
      const snapshot = new StateRepository({ count: 0 }, (sql) => store.db.prepare(sql));
      const module = pathToFileURL(join(process.cwd(), 'packages/storage/src/index.ts')).href;
      const script = `import {SqliteStore} from ${JSON.stringify(module)}; const s=new SqliteStore(process.argv[1],()=>({count:0}));try {for(let i=0;i<20;i++)s.runFullSnapshot(v=>{v.count++});}finally{s.close()}`;
      const run = promisify(execFile);
      await Promise.all(
        [0, 1].map(() =>
          run(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, path], {
            cwd: process.cwd(),
          }),
        ),
      );
      expect(store.readFullSnapshot().count).toBe(40);
      expect(snapshot.loadFullSnapshot().count).toBe(40);
    } finally {
      store.close();
    }
  }, 15000);
});
