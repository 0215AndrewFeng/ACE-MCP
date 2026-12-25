import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

import { createTestProjectEnvironment } from "../../test/helpers.js";
import { Logger } from "../common/logger.js";
import { inspectIndexHistory, pruneIndexHistoryBatch } from "./indexHistory.js";
import { SQLiteStore } from "./sqliteStore.js";

function assertFtsCoverage(db: Database.Database, count: number): void {
  for (const table of ["chunk", "chunk_fts_rows", "chunk_fts", "chunk_semantic_fts"]) {
    assert.equal(db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get(), count, table);
  }
  const matched = db.prepare(`
    SELECT COUNT(*) FROM chunk c
    JOIN chunk_fts_rows r ON r.chunk_id = c.chunk_id
    JOIN chunk_fts l ON l.rowid = r.lexical_rowid AND l.chunk_id = c.chunk_id
    JOIN chunk_semantic_fts s ON s.rowid = r.semantic_rowid AND s.chunk_id = c.chunk_id
  `).pluck().get();
  assert.equal(matched, count);
}

test("SQLiteStore constructor applies connection pragmas used by search worker connections", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "ace-mcp-sqlite-pragmas-"));
  const databasePath = path.join(tempDir, "index.db");

  try {
    const logger = new Logger(path.join(tempDir, "ace-mcp.log"), "error");
    const store = new SQLiteStore(databasePath, logger);
    const db = (store as unknown as { db: Database.Database }).db;
    const busyTimeout = db.pragma("busy_timeout", { simple: true }) as number;
    assert.equal(busyTimeout, 30000);
  } finally {
    await rm(tempDir, { force: true, recursive: true });
  }
});

test("SQLiteStore records indexed files, chunks, symbols, and latest index metadata", async () => {
  const env = await createTestProjectEnvironment({
    "package.json": "{\"type\":\"module\"}",
    "src/refund.ts": "export class RefundService {\n  refundOrder() { return true; }\n}\n",
  });

  try {
    const indexResult = await env.indexCoordinator.indexProject(env.projectRootPath, "full");
    const stats = env.store.getProjectStats(env.projectRootPath);

    assert.equal(indexResult.indexedFiles, 1);
    assert.equal(stats?.fileCount, 1);
    assert.equal(stats?.chunkCount, 1);
    assert.equal(stats?.symbolCount, 2);
    assert.equal(stats?.latestIndexEvent?.indexedFiles, 1);
  } finally {
    await env.cleanup();
  }
});

test("SQLiteStore lists indexed definitions in stable path order with path filters", async () => {
  const env = await createTestProjectEnvironment({
    "src/alpha.ts": "export class AlphaService {\n  run(): boolean { return true; }\n}\n",
    "test/beta.ts": "export function betaHelper(): number { return 2; }\n",
  });

  try {
    const indexResult = await env.indexCoordinator.indexProject(env.projectRootPath, "full");

    const allDefinitions = env.store.listDefinitions(indexResult.projectId, 20);
    const sourceDefinitions = env.store.listDefinitions(indexResult.projectId, 20, { pathPrefix: "SRC/" });

    assert.ok(allDefinitions.length >= 3);
    assert.deepEqual(
      allDefinitions.map((definition) => `${definition.filePath}:${definition.line}`),
      [...allDefinitions]
        .sort((left, right) => left.filePath.localeCompare(right.filePath) || left.line - right.line)
        .map((definition) => `${definition.filePath}:${definition.line}`),
    );
    assert.ok(sourceDefinitions.length >= 2);
    assert.equal(sourceDefinitions.every((definition) => definition.filePath.startsWith("src/")), true);
    assert.ok(sourceDefinitions.some((definition) => definition.name === "AlphaService"));
    assert.equal(sourceDefinitions.some((definition) => definition.name === "betaHelper"), false);
  } finally {
    await env.cleanup();
  }
});

test("SQLiteStore prepares project state with its existing file snapshot", async () => {
  const env = await createTestProjectEnvironment({
    "src/index.ts": "export const value = 1;\n",
  });

  try {
    const indexed = await env.indexCoordinator.indexProject(env.projectRootPath, "full");
    const prepared = (env.store as SQLiteStore & {
      prepareProjectIndex: typeof env.store.prepareProjectIndex;
    }).prepareProjectIndex(indexed.projectId, indexed.project, new Date().toISOString());

    assert.deepEqual(prepared.existingFiles.map((file) => file.relativePath), ["src/index.ts"]);
    assert.equal(env.store.getProjectByRoot(env.projectRootPath)?.status, "indexing");
  } finally {
    await env.cleanup();
  }
});

test("SQLiteStore rolls back project preparation when the file snapshot fails", async () => {
  const env = await createTestProjectEnvironment({
    "src/index.ts": "export const value = 1;\n",
  });

  try {
    const indexed = await env.indexCoordinator.indexProject(env.projectRootPath, "full");
    env.store.listProjectFiles = () => {
      throw new Error("snapshot failed");
    };

    assert.throws(
      () => (env.store as SQLiteStore & {
        prepareProjectIndex: typeof env.store.prepareProjectIndex;
      }).prepareProjectIndex(indexed.projectId, indexed.project, new Date().toISOString()),
      /snapshot failed/,
    );
    assert.equal(env.store.getProjectByRoot(env.projectRootPath)?.status, "ready");
  } finally {
    await env.cleanup();
  }
});

test("SQLiteStore atomically persists failed project state with its index event", async () => {
  const env = await createTestProjectEnvironment({});
  const projectId = "atomic-failure-project";
  const timestamp = "2026-07-23T02:00:00.000Z";
  const project = {
    languages: ["javascript" as const],
    markers: ["package.json"],
    projectType: "single-language" as const,
    rootPath: path.join(env.tempDir, "atomic-project"),
  };
  const now = Date.now();
  const payload = {
    bumpIndexVersion: true,
    event: {
      changedFiles: 1,
      chunkCount: 0,
      createdAt: timestamp,
      deletedFiles: 0,
      failedFiles: [{ filePath: "src/broken.ts", message: "parse failed" }],
      indexedFiles: 0,
      metadata: {
        vectorIndex: { enabled: false, hydratedChunkCount: 0, mode: "lazy" as const },
      },
      scannedFiles: 1,
    },
    status: "error" as const,
    timestamp,
    timing: {
      baseTimings: { collectMs: 1, detectMs: 1, indexMs: 2, totalMs: 3, vectorMs: 0, writeMs: 0 },
      finalizeStartedAtMs: now,
      finalizeWriteStartedAtMs: now,
      indexStartedAtMs: now - 2,
      totalStartedAtMs: now - 3,
    },
  };

  try {
    env.store.upsertProject(projectId, project, "indexing", timestamp);
    const result = env.store.finalizeProjectIndex(projectId, payload);

    assert.equal(env.store.getProjectByRoot(project.rootPath)?.status, "error");
    assert.equal(env.store.getLatestIndexEvent(projectId)?.failedFileCount, 1);
    assert.deepEqual(env.store.getLatestIndexEvent(projectId)?.timings, result.timings);

    env.store.upsertProject(projectId, project, "indexing", timestamp);
    assert.throws(() => env.store.finalizeProjectIndex(projectId, payload));
    assert.equal(env.store.getProjectByRoot(project.rootPath)?.status, "indexing");
    assert.equal(env.store.getLatestIndexEvent(projectId)?.failedFileCount, 1);
  } finally {
    await env.cleanup();
  }
});

test("new no-op successes are bounded per project and same-millisecond retries are idempotent", async () => {
  const env = await createTestProjectEnvironment({ "src/a.ts": "export const a = 1;" });
  try {
    const { projectId } = await env.indexCoordinator.indexProject(env.projectRootPath, "full");
    const db = (env.store as unknown as { db: Database.Database }).db;
    const timings = { collectMs: 1, detectMs: 1, indexMs: 1, totalMs: 1, vectorMs: 0 };
    const event = {
      changedFiles: 0, chunkCount: 0, deletedFiles: 0, failedFiles: [], indexedFiles: 0,
      createdAt: "2030-01-01T00:00:00.000Z", scannedFiles: 1,
      metadata: { timings, vectorIndex: { enabled: false, hydratedChunkCount: 0, mode: "lazy" as const } },
    };
    env.store.recordIndexEvent(projectId, event);
    env.store.recordIndexEvent(projectId, { ...event, scannedFiles: 2 });
    env.store.recordIndexEvent(projectId, { ...event, scannedFiles: 2 });
    assert.equal(env.store.getLatestIndexEvent(projectId)?.scannedFiles, 2);
    for (let i = 1; i <= 105; i++) {
      event.createdAt = new Date(Date.UTC(2030, 0, 1, 0, 0, i)).toISOString();
      if (i % 2) {
        env.store.recordIndexEvent(projectId, event);
      } else {
        const now = Date.now();
        env.store.finalizeProjectIndex(projectId, {
          bumpIndexVersion: false, event, status: "ready", timestamp: event.createdAt,
          timing: { baseTimings: timings, finalizeStartedAtMs: now, finalizeWriteStartedAtMs: now, indexStartedAtMs: now, totalStartedAtMs: now },
        });
      }
    }
    assert.equal(db.prepare("SELECT COUNT(*) FROM index_event WHERE changed_files = 0").pluck().get(), 100);
    assert.equal(db.prepare("SELECT COUNT(*) FROM index_event WHERE changed_files > 0").pluck().get(), 1);
    assert.equal(env.store.getLatestSuccessfulIndexResult(env.projectRootPath)?.createdAt, event.createdAt);
    env.store.recordIndexEvent(projectId, { ...event, failedFiles: [{ filePath: "src/a.ts", message: "parse error" }] });
    assert.equal(env.store.latestIndexEventHasFailures(projectId), true, "a same-ms no-op cannot hide a failure");
    assert.equal(env.store.getLatestSuccessfulIndexResult(env.projectRootPath)?.createdAt, event.createdAt);
  } finally {
    await env.cleanup();
  }
});

test("index history preview and batch cleanup preserve failures, real edits, and per-project freshness", async () => {
  const env = await createTestProjectEnvironment({ "src/a.ts": "export const a = 1;" });
  try {
    const { projectId, project } = await env.indexCoordinator.indexProject(env.projectRootPath, "full");
    const db = (env.store as unknown as { db: Database.Database }).db;
    env.store.upsertProject("second", { ...project, rootPath: path.join(env.tempDir, "second") }, "ready", new Date().toISOString());
    db.prepare(`
      WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<1200)
      INSERT INTO index_event (event_id, project_id, indexed_files, changed_files, deleted_files, chunk_count, scanned_files, created_at)
      SELECT printf('old-%04d', n), ?, 0, 0, n=2, 0, 2, '2030-01-01T00:00:00.000Z' FROM seq
    `).run(projectId);
    db.exec(`
      INSERT INTO index_event_failure VALUES ('f1', 'old-0001', 'test', 'error'), ('f2', 'old-1200', 'test', 'error');
      INSERT INTO index_event (event_id, project_id, indexed_files, changed_files, deleted_files, chunk_count, scanned_files, created_at)
        VALUES ('other', 'second', 0, 0, 0, 0, 1, '2020-01-01T00:00:00.000Z');
    `);
    const before = inspectIndexHistory(db);
    assert.equal(before.eligible, 1097);
    assert.equal(before.total, 1202);
    assert.equal(pruneIndexHistoryBatch(db, projectId), 500);
    assert.equal(pruneIndexHistoryBatch(db, projectId), 500);
    assert.equal(pruneIndexHistoryBatch(db, projectId), 97);
    assert.equal(pruneIndexHistoryBatch(db, projectId), 0);
    assert.equal(pruneIndexHistoryBatch(db, "second"), 0);
    assert.equal(inspectIndexHistory(db).eligible, 0);
    assert.equal(db.prepare("SELECT COUNT(*) FROM index_event_failure").pluck().get(), 2);
    assert.equal(db.prepare("SELECT COUNT(*) FROM index_event WHERE deleted_files + changed_files > 0").pluck().get(), 2);
    assert.equal(env.store.latestIndexEventHasFailures(projectId), true);
    assert.equal(env.store.getLatestSuccessfulIndexResult(env.projectRootPath)?.createdAt, "2030-01-01T00:00:00.000Z");
    assert.equal(db.prepare("SELECT COUNT(*) FROM index_event WHERE event_id IN ('other','old-1199','old-1100')").pluck().get(), 3);
  } finally {
    await env.cleanup();
  }
});

test("SQLiteStore.deleteFiles cascades file-owned rows and leaves project stats consistent", async () => {
  const env = await createTestProjectEnvironment({
    "package.json": "{\"type\":\"module\"}",
    "src/refund.ts": "export class RefundService {\n  refundOrder() { return true; }\n}\n",
  });

  try {
    const indexResult = await env.indexCoordinator.indexProject(env.projectRootPath, "full");
    env.store.deleteFiles(indexResult.projectId, ["src/refund.ts"]);
    const stats = env.store.getProjectStats(env.projectRootPath);

    assert.equal(stats?.fileCount, 0);
    assert.equal(stats?.chunkCount, 0);
    assert.equal(stats?.symbolCount, 0);
    assert.deepEqual(env.store.listProjectFiles(indexResult.projectId), []);
    assertFtsCoverage((env.store as unknown as { db: Database.Database }).db, 0);
  } finally {
    await env.cleanup();
  }
});

test("SQLiteStore replaces a multi-chunk file by FTS rowid without scanning either FTS table", async () => {
  const env = await createTestProjectEnvironment({});
  const projectId = "bounded-fts-delete-project";
  const fileId = "bounded-fts-delete-file";
  const indexedAt = "2026-08-14T00:00:00.000Z";
  const indexedFile = {
    encoding: "utf8",
    fileId,
    language: "javascript" as const,
    lineCount: 3,
    mtimeMs: 1,
    relativePath: "src/index.ts",
    sha256: "first",
    size: 30,
  };
  const chunks = [1, 2, 3].map((line) => ({
    chunkId: `bounded-fts-delete-chunk-${line}`,
    content: `export const value${line} = ${line};`,
    endLine: line,
    fileId,
    startLine: line,
    symbolNames: [`value${line}`],
  }));

  try {
    env.store.upsertProject(projectId, {
      languages: ["javascript"],
      markers: ["package.json"],
      projectType: "single-language",
      rootPath: path.join(env.tempDir, "bounded-fts-delete-project"),
    }, "indexing", indexedAt);
    env.store.writeFileIndexBatch(
      projectId,
      [{ chunks, imports: [], indexedFile, symbols: [], usages: [] }],
      indexedAt,
    );

    const db = (env.store as unknown as { db: Database.Database }).db;
    const oldRows = db.prepare("SELECT * FROM chunk_fts_rows ORDER BY chunk_id").all();
    assert.equal(oldRows.length, 3);
    const deletes: string[] = [];
    const originalPrepare = db.prepare.bind(db);
    db.prepare = ((source: string) => {
      if (/DELETE FROM chunk(?:_semantic)?_fts\b/iu.test(source)) deletes.push(source);
      return originalPrepare(source);
    }) as typeof db.prepare;

    env.store.writeFileIndexBatch(
      projectId,
      [{
        chunks,
        imports: [],
        indexedFile: { ...indexedFile, mtimeMs: 2, sha256: "second" },
        symbols: [],
        usages: [],
      }],
      "2026-08-14T00:01:00.000Z",
    );

    assert.deepEqual(deletes, [], "replacements must not scan FTS by chunk_id");
    assertFtsCoverage(db, 3);
    const trigger = db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND tbl_name='chunk_fts_rows'").pluck().get();
    assert.match(String(trigger), /DELETE FROM chunk_fts WHERE rowid\s*=/i);
    assert.match(String(trigger), /DELETE FROM chunk_semantic_fts WHERE rowid\s*=/i);
  } finally {
    await env.cleanup();
  }
});

test("SQLiteStore.deleteProject removes registration and cascades indexed rows", async () => {
  const env = await createTestProjectEnvironment({
    "package.json": "{\"type\":\"module\"}",
    "src/a.ts": "export const alpha = 1;\n",
    "src/b.ts": "export const beta = 2;\n",
  });

  try {
    const indexResult = await env.indexCoordinator.indexProject(env.projectRootPath, "full");
    const result = env.store.deleteProject(env.projectRootPath);

    assert.equal(result.deleted, true);
    assert.equal(result.fileCount, 2);
    assert.equal(result.projectId, indexResult.projectId);
    assert.equal(env.store.getProjectByRoot(env.projectRootPath), undefined);
    assert.equal(env.store.getProjectStats(env.projectRootPath), null);
    assert.equal(env.store.listProjects().some((project) => project.projectRootPath === env.projectRootPath), false);
    assert.deepEqual(env.store.listProjectFiles(indexResult.projectId), []);
    const db = (env.store as unknown as { db: Database.Database }).db;
    assert.equal(db.prepare("SELECT COUNT(*) FROM chunk_fts").pluck().get(), 0);
    assert.equal(db.prepare("SELECT COUNT(*) FROM chunk_semantic_fts").pluck().get(), 0);
    assertFtsCoverage(db, 0);
  } finally {
    await env.cleanup();
  }
});

test("legacy migration keeps independent FTS rowids and repair is bounded, idempotent and project-safe", async () => {
  const env = await createTestProjectEnvironment({ "src/a.ts": "export const alpha = 1;" });
  try {
    const { projectId } = await env.indexCoordinator.indexProject(env.projectRootPath, "full");
    const db = (env.store as unknown as { db: Database.Database }).db;
    db.exec(`
      DROP TABLE IF EXISTS chunk_fts_rows;
      UPDATE chunk_semantic_fts SET rowid = 445 WHERE rowid = 1;
      INSERT INTO chunk_fts(chunk_id, content) VALUES ('gone', 'orphan'), ('gone2', 'orphan');
      INSERT INTO chunk_semantic_fts(chunk_id, semantic_text) VALUES ('gone', 'orphan');
    `);
    env.store.initialize();
    env.store.initialize();
    assert.deepEqual(db.prepare("SELECT lexical_rowid, semantic_rowid FROM chunk_fts_rows").get(),
      { lexical_rowid: 1, semantic_rowid: 445 });
    assert.deepEqual(env.store.removeOrphanedFtsRows(1), { lexical: 2, semantic: 1 });
    assert.deepEqual(env.store.removeOrphanedFtsRows(1), { lexical: 0, semantic: 0 });
    assertFtsCoverage(db, 1);
    db.exec("DELETE FROM chunk_semantic_fts WHERE rowid = 445");
    env.store.ensureSemanticIndex(projectId);
    env.store.ensureSemanticIndex(projectId);
    assertFtsCoverage(db, 1);
    env.store.deleteProject(env.projectRootPath);
    assertFtsCoverage(db, 0);
  } finally {
    await env.cleanup();
  }
});

test("FTS cleanup removes superseded rows with reused chunk IDs and protects pending legacy inserts", async () => {
  const env = await createTestProjectEnvironment({ "src/a.ts": "export const alpha = 1;" });
  try {
    const { projectId } = await env.indexCoordinator.indexProject(env.projectRootPath, "full");
    const db = (env.store as unknown as { db: Database.Database }).db;
    db.exec(`
      DROP TABLE chunk_fts_rows;
      INSERT INTO chunk_fts(rowid, chunk_id, content) SELECT -1, chunk_id, 'obsolete' FROM chunk;
      INSERT INTO chunk_semantic_fts(rowid, chunk_id, semantic_text) SELECT -2, chunk_id, 'obsolete' FROM chunk;
    `);
    env.store.initialize();
    db.exec(`
      INSERT INTO chunk SELECT 'legacy', file_id, 2, 2, 'legacy', '[]' FROM chunk;
      INSERT INTO chunk_fts(chunk_id,content) VALUES ('legacy','legacy');
      INSERT INTO chunk_semantic_fts(chunk_id,semantic_text) VALUES ('legacy','legacy');
    `);
    assert.deepEqual(env.store.removeOrphanedFtsRows(1), { lexical: 1, semantic: 1 });
    env.store.ensureSemanticIndex(projectId);
    assertFtsCoverage(db, 2);
    assert.equal(db.prepare("SELECT count(*) FROM chunk_fts WHERE chunk_fts MATCH 'obsolete'").pluck().get(), 0);
    env.store.deleteProject(env.projectRootPath);
    assertFtsCoverage(db, 0);
  } finally {
    await env.cleanup();
  }
});

test("single file replacement rolls back both FTS indexes and leaves other projects intact", async () => {
  const env = await createTestProjectEnvironment({ "src/a.ts": "export const alpha = 1;" });
  try {
    const { projectId } = await env.indexCoordinator.indexProject(env.projectRootPath, "full");
    const db = (env.store as unknown as { db: Database.Database }).db;
    const file = env.store.listProjectFiles(projectId)[0];
    const chunk = { chunkId: "new", fileId: file.fileId, startLine: 1, endLine: 1, content: "new", symbolNames: [] };
    assert.throws(() => env.store.writeFileIndex(projectId, file, [chunk, chunk], [], [], [], new Date().toISOString()));
    assertFtsCoverage(db, 1);
    assert.equal(db.prepare("SELECT count(*) FROM chunk_fts WHERE chunk_fts MATCH 'alpha'").pluck().get(), 1);
    env.store.writeFileIndex(projectId, file, [chunk], [], [], [], new Date().toISOString());
    assertFtsCoverage(db, 1);
    const second = path.join(env.tempDir, "other");
    await mkdir(second);
    await writeFile(path.join(second, "keep.ts"), "export const keep = 1;");
    await env.indexCoordinator.indexProject(second, "full");
    assertFtsCoverage(db, 2);
    env.store.deleteProject(env.projectRootPath);
    assertFtsCoverage(db, 1);
    assert.equal(db.prepare("SELECT count(*) FROM chunk_fts WHERE chunk_fts MATCH 'keep'").pluck().get(), 1);
  } finally {
    await env.cleanup();
  }
});

test("incremental symbol graph looks up unchanged exports by project and skips unrelated imports", async () => {
  const env = await createTestProjectEnvironment({
    "src/usage.ts": "import { client } from './provider'; export function send() { return client.send(); }",
    "src/provider.ts": "export class ClientImpl { send() {} }\nexport const client = new ClientImpl();",
    "src/Demo.java": "import java.util.List; class Demo { List<String> names; }",
  });
  try {
    const { projectId } = await env.indexCoordinator.indexProject(env.projectRootPath, "full");
    const db = (env.store as unknown as { db: Database.Database }).db;
    const fileId = (name: string) => db.prepare("SELECT file_id FROM file WHERE relative_path = ?").pluck().get(name) as string;
    const consumer = fileId("src/usage.ts");
    const unrelated = fileId("src/Demo.java");
    assert.ok(consumer && unrelated);
    db.prepare("UPDATE import_alias SET resolved_symbol_id = NULL WHERE file_id = ?").run(consumer);
    const queries: string[] = [];
    const prepare = db.prepare.bind(db);
    db.prepare = ((sql: string) => {
      if (sql.includes("instr(su.candidate_names")) queries.push(sql);
      return prepare(sql);
    }) as typeof db.prepare;

    env.store.resolveSymbolGraph(projectId, new Set([consumer]));
    assert.equal(db.prepare(`
      SELECT s.name FROM import_alias a JOIN symbol s ON s.symbol_id = a.resolved_symbol_id
      WHERE a.file_id = ? AND a.alias = 'client'
    `).pluck().get(consumer), "ClientImpl");
    assert.equal(queries.length, 1);
    const plan = prepare("EXPLAIN QUERY PLAN " + queries[0]).all(projectId, "__ace_js_export_type__:") as { detail: string }[];
    assert.match(plan.map((row) => row.detail).join(" "), /SEARCH f .*project_id=.*SEARCH su .*idx_symbol_usage_file_id/);
    env.store.resolveSymbolGraph(projectId, new Set([unrelated]));
    assert.equal(queries.length, 1, "Java-only edits should not read JS exported types");
  } finally {
    await env.cleanup();
  }
});

test("symbol graph writes check ownership inside each bounded transaction and stop on lease loss", async () => {
  const env = await createTestProjectEnvironment({ "src/a.ts": "export function alpha() {}" });
  try {
    const { projectId } = await env.indexCoordinator.indexProject(env.projectRootPath, "full");
    const db = (env.store as unknown as { db: Database.Database }).db;
    db.exec(`
      DELETE FROM symbol_usage;
      WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM seq WHERE n < 5001)
      INSERT INTO symbol_usage(usage_id, file_id, raw_name, candidate_names, usage_kind, line)
        SELECT 'u' || n, file_id, 'alpha', '[]', 'usage', n FROM seq, file;
    `);
    const resolved = () => db.prepare("SELECT COUNT(*) FROM symbol_usage WHERE resolved_symbol_id IS NOT NULL").pluck().get() as number;
    const snapshots: number[] = [];
    env.store.getActiveIndexMaintenanceLease = () => {
      assert.ok(db.inTransaction);
      snapshots.push(resolved());
      return { ownerId: snapshots.length === 1 ? "one" : "two", expiresAtMs: Date.now() + 60_000 };
    };
    assert.throws(() => env.store.resolveSymbolGraph(projectId, undefined, "one"), /INDEX_MAINTENANCE_LEASE_LOST/);
    assert.equal(snapshots.length, 2);
    assert.ok(snapshots[1] > 0 && snapshots[1] < 5001);
    assert.equal(resolved(), snapshots[1]);
    env.store.resolveSymbolGraph(projectId);
    assert.equal(resolved(), 5001);
  } finally {
    await env.cleanup();
  }
});

test("SQLiteStore coordinates an expiring index maintenance lease across connections", async () => {
  const env = await createTestProjectEnvironment({
    "src/index.ts": "export const value = 1;\n",
  });
  const secondStore = new SQLiteStore(env.settings.databasePath, {
    debug() {},
    info() {},
    warn() {},
  } as never);
  secondStore.initialize();
  const nowMs = Date.now();

  try {
    assert.equal(env.store.tryAcquireIndexMaintenanceLease("web-a", nowMs + 60_000, nowMs), true);
    assert.deepEqual(secondStore.getActiveIndexMaintenanceLease(nowMs + 1), {
      expiresAtMs: nowMs + 60_000,
      ownerId: "web-a",
    });
    assert.equal(secondStore.tryAcquireIndexMaintenanceLease("web-b", nowMs + 90_000, nowMs + 1), false);

    assert.equal(secondStore.tryAcquireIndexMaintenanceLease("web-b", nowMs + 120_000, nowMs + 60_001), true);
    assert.equal(env.store.releaseIndexMaintenanceLease("web-a"), false);
    assert.equal(env.store.renewIndexMaintenanceLease("web-a", nowMs + 180_000), false);
    assert.equal(secondStore.releaseIndexMaintenanceLease("web-b"), true);
    assert.equal(env.store.getActiveIndexMaintenanceLease(nowMs + 60_002), null);
  } finally {
    await env.cleanup();
  }
});

test("SQLiteStore project routing excludes roots before applying one total result limit", async () => {
  const env = await createTestProjectEnvironment({
    "src/SharedThing.ts": "export class SharedThing { routeKeyword(): void {} }\n",
  });
  const secondProject = path.join(env.tempDir, "second-project");

  try {
    await mkdir(path.join(secondProject, "src"), { recursive: true });
    await writeFile(
      path.join(secondProject, "src/SharedThing.ts"),
      "export class SharedThing { routeKeyword(): void {} }\n",
      "utf8",
    );
    await env.indexCoordinator.indexProject(env.projectRootPath, "full");
    await env.indexCoordinator.indexProject(secondProject, "full");

    const db = (env.store as unknown as { db: Database.Database }).db;
    const prepare = db.prepare.bind(db);
    let routeSql = "";
    db.prepare = ((sql: string) => {
      if (sql.includes("project_ranked_routes")) routeSql = sql;
      return prepare(sql);
    }) as typeof db.prepare;
    const allMatches = env.store.searchProjectRoutes(
      "sharedthing* OR routekeyword*",
      ["SharedThing"],
      4,
      [],
      ["sharedthing", "routekeyword"],
    );
    const plan = prepare("EXPLAIN QUERY PLAN " + routeSql).all("sharedthing* OR routekeyword*", 20, 2, "sharedthing* OR routekeyword*") as { detail: string }[];
    assert.doesNotMatch(plan.map((row) => row.detail).join(" "), /chunk_fts VIRTUAL TABLE INDEX \d+:=M/, "no MATCH restart per candidate");
    const lexical = allMatches.filter((match) => match.source === "lexical");
    assert.equal(lexical.length, 2);
    assert.ok(lexical.every((match) => match.matchedTerms?.includes("routekeyword")));
    const matches = env.store.searchProjectRoutes(
      "sharedthing* OR routekeyword*",
      ["SharedThing"],
      3,
      [env.projectRootPath],
    );

    assert.equal(allMatches.filter((match) => match.source === "symbol").every((match) => match.rank === 1), true);
    assert.ok(matches.length > 0);
    assert.ok(matches.length <= 3);
    assert.equal(matches.every((match) => match.projectRootPath === secondProject), true);
  } finally {
    await env.cleanup();
  }
});
