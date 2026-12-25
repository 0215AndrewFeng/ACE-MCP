import type Database from "better-sqlite3";

import { buildStableId } from "../indexing/fileFingerprint.js";
import type { IndexEventPayload } from "./sqliteStoreTypes.js";

export const RETAINED_UNCHANGED_EVENTS = 100;
const HISTORY_BATCH_SIZE = 500;
const UNCHANGED_SUCCESS = `
  indexed_files = 0 AND changed_files = 0 AND deleted_files = 0 AND chunk_count = 0
  AND NOT EXISTS (SELECT 1 FROM index_event_failure f WHERE f.event_id = index_event.event_id)`;

/** Called inside the same transaction as project finalization and failure persistence. */
export function insertIndexEvent(db: Database.Database, projectId: string, event: IndexEventPayload): string {
  const unchanged = event.failedFiles.length === 0 && event.indexedFiles === 0 && event.changedFiles === 0
    && event.deletedFiles === 0 && event.chunkCount === 0;
  // ISO timestamps sort chronologically in the existing primary key. Only new
  // no-op events enter this range, so a live write never prunes legacy history.
  // Sort before hexadecimal IDs so failures and real changes win timestamp ties.
  const prefix = `-noop:${projectId}:`;
  const eventId = unchanged ? prefix + event.createdAt : buildStableId([
    projectId, event.createdAt, String(event.indexedFiles), String(event.scannedFiles), String(event.failedFiles.length),
  ]);
  db.prepare(`
    INSERT INTO index_event (
      event_id, project_id, indexed_files, changed_files, deleted_files, chunk_count, scanned_files, metadata_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ${unchanged ? "ON CONFLICT(event_id) DO UPDATE SET scanned_files = excluded.scanned_files, metadata_json = excluded.metadata_json" : ""}
  `).run(eventId, projectId, event.indexedFiles, event.changedFiles, event.deletedFiles, event.chunkCount,
    event.scannedFiles, JSON.stringify(event.metadata), event.createdAt);

  if (unchanged) {
    db.prepare(`
      DELETE FROM index_event WHERE project_id = ? AND event_id = (
        SELECT event_id FROM index_event WHERE event_id BETWEEN ? AND ?
        ORDER BY event_id DESC LIMIT 1 OFFSET ?
      ) AND ${UNCHANGED_SUCCESS}
    `).run(projectId, prefix, prefix + "\uffff", RETAINED_UNCHANGED_EVENTS);
  } else if (event.failedFiles.length) {
    const insertFailure = db.prepare(`
      INSERT INTO index_event_failure (failure_id, event_id, file_path, message) VALUES (?, ?, ?, ?)
    `);
    for (const failure of event.failedFiles) {
      insertFailure.run(buildStableId([eventId, failure.filePath, failure.message]), eventId, failure.filePath, failure.message);
    }
  }
  return eventId;
}

export function inspectIndexHistory(db: Database.Database) {
  const rows = db.prepare(`
    SELECT project_id, COUNT(*) AS total, COUNT(*) FILTER (WHERE ${UNCHANGED_SUCCESS}) AS unchanged
    FROM index_event NOT INDEXED GROUP BY project_id
  `).all() as { project_id: string; total: number; unchanged: number }[];
  return {
    total: rows.reduce((sum, row) => sum + row.total, 0),
    eligible: rows.reduce((sum, row) => sum + Math.max(0, row.unchanged - RETAINED_UNCHANGED_EVENTS), 0),
    projectIds: rows.filter((row) => row.unchanged > RETAINED_UNCHANGED_EVENTS).map((row) => row.project_id),
  };
}

/** Each statement rechecks eligibility and the retention boundary under the writer lock. */
export function pruneIndexHistoryBatch(db: Database.Database, projectId: string): number {
  return db.prepare(`
    DELETE FROM index_event WHERE rowid IN (
      SELECT rowid FROM index_event WHERE project_id = ? AND ${UNCHANGED_SUCCESS}
      ORDER BY created_at DESC, event_id DESC LIMIT ? OFFSET ?
    )
  `).run(projectId, HISTORY_BATCH_SIZE, RETAINED_UNCHANGED_EVENTS).changes;
}
