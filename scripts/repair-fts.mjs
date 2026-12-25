import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

const args = process.argv.slice(2);
if (args.length > 1 || (args.length && !["--apply", "--dry-run"].includes(args[0]))) {
  throw new Error("Usage: node scripts/repair-fts.mjs [--dry-run | --apply]");
}

const base = path.join(os.homedir(), ".ace-mcp");
const databasePath = path.join(base, "data", "index.db");

function inspect() {
  const db = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    return db.transaction(() => {
      const chunks = db.prepare("SELECT COUNT(*) FROM chunk").pluck().get();
      const report = { chunks };
      for (const table of ["chunk_fts", "chunk_semantic_fts"]) {
        const { total, covered } = db.prepare(`
          SELECT COUNT(*) AS total, COUNT(DISTINCT c.chunk_id) AS covered
          FROM ${table} t LEFT JOIN chunk c ON c.chunk_id = t.chunk_id
        `).get();
        report[table] = { total, excess: total - covered, missing: chunks - covered };
      }
      return report;
    })();
  } finally {
    db.close();
  }
}

const before = inspect();
console.log(JSON.stringify({ databasePath, before }));
if (args[0] === "--apply") {
  const { SQLiteStore } = await import("../dist/core/storage/sqliteStore.js");
  const { Logger } = await import("../dist/core/common/logger.js");
  const store = new SQLiteStore(databasePath, new Logger(path.join(base, "log", "ace-mcp.log"), "warn"));
  store.initialize();
  const removed = store.removeOrphanedFtsRows();
  const after = inspect();
  console.log(JSON.stringify({ removed, after }));
  if ([after.chunk_fts, after.chunk_semantic_fts].some(({ excess, missing }) => excess || missing)) {
    process.exitCode = 1;
  }
}
