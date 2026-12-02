-- Synthetic fixture emitted by the unchanged round21 schema-2 SqliteStore.
PRAGMA foreign_keys=ON;
CREATE TABLE record_payloads (
      collection TEXT NOT NULL,
      record_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('checkpoint', 'output', 'history')),
      payload_key TEXT NOT NULL,
      json TEXT NOT NULL,
      byte_length INTEGER NOT NULL,
      summary_json TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (collection, record_id, kind, payload_key),
      FOREIGN KEY (collection, record_id)
        REFERENCES records(collection, id) ON DELETE CASCADE
    );
CREATE TABLE records (
      collection TEXT NOT NULL,
      id TEXT NOT NULL,
      json TEXT NOT NULL,
      created_at TEXT,
      updated_at TEXT,
      status TEXT,
      next_run_at TEXT,
      lease_until TEXT,
      input_summary_json TEXT NOT NULL DEFAULT '{}',
      PRIMARY KEY (collection, id)
    );
CREATE TABLE state_meta (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      json TEXT NOT NULL,
      arrays_json TEXT NOT NULL
    );
CREATE TABLE state_rows (
      entity TEXT NOT NULL,
      id TEXT NOT NULL,
      position INTEGER NOT NULL,
      material_id TEXT,
      revision_id TEXT,
      exercise_id TEXT,
      exercise_version_id TEXT,
      segment_id TEXT,
      session_id TEXT,
      attempt_id TEXT,
      learning_item_id TEXT,
      observation_id TEXT,
      review_attempt_id TEXT,
      card_id TEXT,
      learner_id TEXT,
      shelf_id TEXT,
      parent_id TEXT,
      ordinal INTEGER,
      json TEXT NOT NULL,
      PRIMARY KEY (entity, id)
    );
CREATE TABLE state_snapshot_blocks (
    entity TEXT NOT NULL,
    bucket INTEGER NOT NULL CHECK (bucket >= 0),
    payloads_json TEXT NOT NULL,
    ids_json TEXT NOT NULL,
    positions_json TEXT NOT NULL,
    row_count INTEGER NOT NULL CHECK (row_count > 0),
    PRIMARY KEY (entity,bucket)
  ) WITHOUT ROWID;
CREATE TABLE state_snapshot_dirty_blocks (
    entity TEXT NOT NULL,
    bucket INTEGER NOT NULL CHECK (bucket >= -1),
    PRIMARY KEY (entity,bucket)
  ) WITHOUT ROWID;
CREATE TABLE state_snapshot_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    block_size INTEGER NOT NULL,
    format_version INTEGER NOT NULL
  );
CREATE INDEX record_payloads_kind
      ON record_payloads(collection, kind, record_id, payload_key);
CREATE INDEX records_collection_created
      ON records(collection, created_at DESC, id);
CREATE INDEX records_runnable_jobs
      ON records(collection, status, next_run_at, lease_until, created_at, id);
CREATE INDEX state_rows_analysis_latest
    ON state_rows(observation_id, json_extract(json,'$.version') DESC)
    WHERE entity='errorAnalyses';
CREATE INDEX state_rows_attempt
      ON state_rows(entity, attempt_id, position);
CREATE INDEX state_rows_attempt_learner_submitted
    ON state_rows(learner_id, json_extract(json,'$.submittedAt'))
    WHERE entity='attempts';
CREATE INDEX state_rows_card
      ON state_rows(entity, card_id, position);
CREATE INDEX state_rows_entity_position_id
    ON state_rows(entity,position,id);
CREATE INDEX state_rows_exercise
      ON state_rows(entity, exercise_id, position);
CREATE INDEX state_rows_exercise_version
      ON state_rows(entity, exercise_version_id, position);
CREATE INDEX state_rows_exercise_version_number
    ON state_rows(exercise_id, json_extract(json,'$.versionNumber') DESC, position DESC)
    WHERE entity='exerciseVersions';
CREATE INDEX state_rows_learner
      ON state_rows(entity, learner_id, position);
CREATE INDEX state_rows_learning_item
      ON state_rows(entity, learning_item_id, position);
CREATE INDEX state_rows_learning_item_context
    ON state_rows(learner_id, json_extract(json,'$.contextKey'))
    WHERE entity='learningItems';
CREATE INDEX state_rows_library_entry_revision
    ON state_rows(revision_id, exercise_version_id, shelf_id)
    WHERE entity='library.entries';
CREATE INDEX state_rows_library_entry_version
    ON state_rows(exercise_version_id, shelf_id)
    WHERE entity='library.entries';
CREATE INDEX state_rows_library_plan_learner_date
    ON state_rows(learner_id, json_extract(json,'$.date'))
    WHERE entity='library.plans';
CREATE INDEX state_rows_material
      ON state_rows(entity, material_id, position);
CREATE INDEX state_rows_material_source_item
    ON state_rows(learner_id, json_extract(json,'$.source'), json_extract(json,'$.sourceItemId'))
    WHERE entity='materials';
CREATE INDEX state_rows_observation
      ON state_rows(entity, observation_id, position);
CREATE INDEX state_rows_observation_learner_observed
    ON state_rows(learner_id, json_extract(json,'$.observedAt'))
    WHERE entity='errorObservations';
CREATE INDEX state_rows_receipt_operation_submission
    ON state_rows(json_extract(json,'$.operation'), json_extract(json,'$.submissionId'))
    WHERE entity='idempotencyReceipts';
CREATE INDEX state_rows_review_attempt_card_version
    ON state_rows(card_id, json_extract(json,'$.cardVersion'), position)
    WHERE entity='reviewAttempts';
CREATE INDEX state_rows_review_attempt_learner_observed
    ON state_rows(learner_id, json_extract(json,'$.isCorrect'), json_extract(json,'$.observedAt'))
    WHERE entity='reviewAttempts';
CREATE INDEX state_rows_review_due
    ON state_rows(learner_id, json_extract(json,'$.dueAt'), position)
    WHERE entity='reviewCards';
CREATE INDEX state_rows_revision
      ON state_rows(entity, revision_id, position);
CREATE INDEX state_rows_segment
      ON state_rows(entity, segment_id, position);
CREATE INDEX state_rows_session
      ON state_rows(entity, session_id, position);
CREATE INDEX state_rows_session_learner_position
    ON state_rows(learner_id, position DESC) WHERE entity='sessions';
CREATE INDEX state_rows_session_status_position
    ON state_rows(learner_id, json_extract(json,'$.status'), position DESC)
    WHERE entity='sessions';
CREATE INDEX state_rows_shelf
      ON state_rows(entity, shelf_id, position);
INSERT INTO "records"("collection","id","json","created_at","updated_at","status","next_run_at","lease_until","input_summary_json") VALUES('jobs','fixture-job','{"id":"fixture-job","type":"subtitle_ocr","status":"succeeded","stage":"完成","input":{"materialId":"fixture-material"},"createdAt":"2026-10-30T00:00:00.000Z","updatedAt":"2026-10-30T00:00:00.000Z","attempts":1,"runAttempt":1,"inputVersion":1,"events":[]}','2026-10-30T00:00:00.000Z','2026-10-30T00:00:00.000Z','succeeded',NULL,NULL,'{"materialId":"fixture-material"}');
INSERT INTO "record_payloads"("collection","record_id","kind","payload_key","json","byte_length","summary_json","position") VALUES('jobs','fixture-job','checkpoint','frames','["synthetic"]',13,'{"shape":"array","byteLength":13}',0);
INSERT INTO "record_payloads"("collection","record_id","kind","payload_key","json","byte_length","summary_json","position") VALUES('jobs','fixture-job','output','','{"text":"synthetic output"}',27,'{"shape":"object","byteLength":27}',0);
INSERT INTO "record_payloads"("collection","record_id","kind","payload_key","json","byte_length","summary_json","position") VALUES('jobs','fixture-job','history','','[]',2,'{"shape":"array","byteLength":2,"arrayLengths":{"items":0}}',0);
INSERT INTO "state_meta"("id","json","arrays_json") VALUES(1,'{"schemaVersion":1,"stateVersion":0,"library":{"settings":{}}}','["library.shelves","library.entries","library.plans","learners","materials","materialRevisions","segments","exercises","exerciseVersions","blanks","sessions","sessionDrafts","attempts","attemptCorrections","learningItems","errorObservations","errorAnalyses","reviewCards","reviewAttempts","reviewEvents","idempotencyReceipts"]');
INSERT INTO "state_rows"("entity","id","position","material_id","revision_id","exercise_id","exercise_version_id","segment_id","session_id","attempt_id","learning_item_id","observation_id","review_attempt_id","card_id","learner_id","shelf_id","parent_id","ordinal","json") VALUES('learners','local',0,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'{"id":"local","timeZone":"Asia/Shanghai","createdAt":"2026-10-30T00:00:00.000Z"}');
INSERT INTO "state_snapshot_blocks"("entity","bucket","payloads_json","ids_json","positions_json","row_count") VALUES('learners',0,'[{"id":"local","timeZone":"Asia/Shanghai","createdAt":"2026-10-30T00:00:00.000Z"}]','["local"]','[0]',1);
INSERT INTO "state_snapshot_meta"("id","block_size","format_version") VALUES(1,1024,2);
CREATE TRIGGER state_snapshot_rows_delete
  AFTER DELETE ON state_rows
  BEGIN
    INSERT INTO state_snapshot_dirty_blocks(entity,bucket)
    VALUES(OLD.entity,CASE WHEN typeof(OLD.position)='integer' AND OLD.position>=0 AND OLD.position<=9007199254740991
      THEN CAST(OLD.position/1024 AS INTEGER) ELSE -1 END)
    ON CONFLICT(entity,bucket) DO NOTHING;
  END;
CREATE TRIGGER state_snapshot_rows_insert
  AFTER INSERT ON state_rows
  BEGIN
    INSERT INTO state_snapshot_dirty_blocks(entity,bucket)
    VALUES(NEW.entity,CASE WHEN typeof(NEW.position)='integer' AND NEW.position>=0 AND NEW.position<=9007199254740991
      THEN CAST(NEW.position/1024 AS INTEGER) ELSE -1 END)
    ON CONFLICT(entity,bucket) DO NOTHING;
  END;
CREATE TRIGGER state_snapshot_rows_update
  AFTER UPDATE OF entity,id,position,json ON state_rows
  BEGIN
    INSERT INTO state_snapshot_dirty_blocks(entity,bucket)
    VALUES(OLD.entity,CASE WHEN typeof(OLD.position)='integer' AND OLD.position>=0 AND OLD.position<=9007199254740991
      THEN CAST(OLD.position/1024 AS INTEGER) ELSE -1 END)
    ON CONFLICT(entity,bucket) DO NOTHING;
    INSERT INTO state_snapshot_dirty_blocks(entity,bucket)
    VALUES(NEW.entity,CASE WHEN typeof(NEW.position)='integer' AND NEW.position>=0 AND NEW.position<=9007199254740991
      THEN CAST(NEW.position/1024 AS INTEGER) ELSE -1 END)
    ON CONFLICT(entity,bucket) DO NOTHING;
  END;
PRAGMA user_version=2;
