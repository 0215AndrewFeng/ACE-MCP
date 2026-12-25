import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";

import { inspectIndexHistory, pruneIndexHistoryBatch, RETAINED_UNCHANGED_EVENTS } from "../dist/core/storage/indexHistory.js";

const args = process.argv.slice(2);
if (args.length > 1 || (args.length && !["--apply", "--dry-run"].includes(args[0]))) {
  throw new Error("Usage: node scripts/prune-index-history.mjs [--dry-run | --apply]");
}

const apply = args[0] === "--apply";
const databasePath = path.join(os.homedir(), ".ace-mcp", "data", "index.db");
const db = new Database(databasePath, { readonly: !apply, fileMustExist: true });
try {
  const { eligible, projectIds, total } = inspectIndexHistory(db);
  console.log(JSON.stringify({
    databasePath, dryRun: !apply, retainPerProject: RETAINED_UNCHANGED_EVENTS,
    total, eligible, affectedProjects: projectIds.length,
  }));
  if (apply) {
    let removed = 0;
    for (const projectId of projectIds) {
      for (;;) {
        const changes = pruneIndexHistoryBatch(db, projectId);
        if (!changes) break;
        removed += changes;
        await delay(10);
      }
    }
    const after = inspectIndexHistory(db);
    console.log(JSON.stringify({ removed, total: after.total, eligible: after.eligible }));
    if (after.eligible) process.exitCode = 1;
  }
} finally {
  db.close();
}
