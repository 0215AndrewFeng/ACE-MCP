import test from "node:test";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";

import type { Settings } from "../core/common/types.js";
import { InMemoryEmbeddingProvider } from "../core/search/embedding.js";
import { createTestProjectEnvironment } from "../test/helpers.js";
import { LongTaskTracker } from "../core/tasks/longTaskTracker.js";
import { startWebApp } from "./app.js";

function blockFor(ms: number): void {
  const startedAt = Date.now();
  while (Date.now() - startedAt < ms) {
    // Deliberately simulate a synchronous SQLite read blocked behind a writer.
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function assertTaskStatus(port: number, taskId: string, expectedStatus: string): Promise<void> {
  const deadline = Date.now() + 1_000;
  let lastStatus = "";
  while (Date.now() < deadline) {
    const response = await fetch(`http://127.0.0.1:${port}/api/tasks/${encodeURIComponent(taskId)}`);
    const body = await response.json();
    lastStatus = body.task?.status ?? "";
    if (lastStatus === expectedStatus) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`task ${taskId} status was ${lastStatus}, expected ${expectedStatus}`);
}

test("startWebApp serves health and validation responses", async () => {
  const env = await createTestProjectEnvironment({
    "package.json": "{\"type\":\"module\"}",
    "src/index.ts": "export const value = 1;\n",
  });
  const app = await startWebApp(0, {
    embeddingProvider: env.embeddingProvider,
    indexCoordinator: env.indexCoordinator,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: env.searchService,
    settings: env.settings,
    store: env.store,
    summaryGenerator: {} as never,
  });

  try {
    const health = await fetch(`http://127.0.0.1:${app.port}/health`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).status, "ok");

    const invalid = await fetch(`http://127.0.0.1:${app.port}/api/search-context`, {
      body: JSON.stringify({ projectRootPath: env.projectRootPath }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).code, "VALIDATION_ERROR");
  } finally {
    await app.close();
    await env.cleanup();
  }
});

test("project resolve API validates the query and returns router decisions without indexing", async () => {
  const env = await createTestProjectEnvironment({});
  const resolution = {
    candidates: [
      {
        confidence: 0.88,
        evidence: [{ filePath: "src/FlowSwitcher.ts", matchedTerms: ["flowswitcher"], source: "symbol" }],
        matchedTerms: ["flowswitcher"],
        projectRootPath: "/work/change-service",
        score: 1.3,
      },
    ],
    decision: "single" as const,
    durationMs: 7,
    query: "FlowSwitcher",
    selectedProjectRootPaths: ["/work/change-service"],
  };
  const app = await startWebApp(0, {
    embeddingProvider: env.embeddingProvider,
    indexCoordinator: {
      ensureFreshIndex: () => {
        throw new Error("project resolution must not index every project");
      },
      getInFlightIndexInfo: () => [],
      isWatching: () => false,
    } as never,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    projectRouter: {
      resolve: async (query: string, options: { topK: number }) => {
        assert.equal(query, "FlowSwitcher");
        assert.equal(options.topK, 2);
        return resolution;
      },
    } as never,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: env.searchService,
    settings: env.settings,
    store: env.store,
    summaryGenerator: {} as never,
  });

  try {
    const invalid = await fetch(`http://127.0.0.1:${app.port}/api/projects/resolve`, {
      body: JSON.stringify({ query: "   " }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).code, "VALIDATION_ERROR");

    const response = await fetch(`http://127.0.0.1:${app.port}/api/projects/resolve`, {
      body: JSON.stringify({ query: "FlowSwitcher", topK: 2 }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.deepEqual(body.data, resolution);
    assert.deepEqual(body.request, { query: "FlowSwitcher", topK: 2 });
    assert.equal(body.stats.routing.candidateCount, 1);
  } finally {
    await app.close();
    await env.cleanup();
  }
});

test("health and config expose automatic index update state", async () => {
  const env = await createTestProjectEnvironment({
    "src/index.ts": "export const value = 1;\n",
  });
  env.indexCoordinator.startWatching(env.projectRootPath);
  const app = await startWebApp(0, {
    embeddingProvider: env.embeddingProvider,
    indexCoordinator: env.indexCoordinator,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: env.searchService,
    settings: env.settings,
    store: env.store,
    summaryGenerator: {} as never,
  });

  try {
    const [healthResponse, configResponse] = await Promise.all([
      fetch(`http://127.0.0.1:${app.port}/health`),
      fetch(`http://127.0.0.1:${app.port}/api/config`),
    ]);
    const health = await healthResponse.json();
    const config = await configResponse.json();

    assert.equal(health.watching, true);
    assert.equal(health.maintenanceLease.state, "idle");
    assert.match(health.maintenanceLease.ownerId, /^\d+:/);
    assert.equal(health.maintenanceLease.observedOwnerId, null);
    assert.equal(health.maintenanceLease.expiresAt, null);
    assert.deepEqual(health.indexScheduler, {
      active: 0,
      concurrency: 1,
      oldestQueueMs: 0,
      pending: 0,
      pendingAutomatic: 0,
      pendingExplicit: 0,
    });
    assert.deepEqual(health.maintenanceQueue, {
      skippedUnchanged: 0,
      active: false,
      coalescedRequests: 0,
      completed: 0,
      currentProjectRootPath: null,
      elapsedMs: 0,
      pending: 0,
      reason: null,
      startedAt: null,
      total: 0,
    });
    assert.deepEqual(health.watchHealth, {
      active: 1,
      circuitOpen: false,
      expected: 1,
      exhausted: 0,
      periodicOnly: 0,
      retrying: 0,
      status: "healthy",
    });
    assert.deepEqual(health.searchWorker, {
      activeRequests: 0,
      liveWorkers: 0,
      pendingRequests: 0,
      queueMs: {
        currentMax: 0,
        last: 0,
        max: 0,
        samples: 0,
        total: 0,
      },
    });
    assert.equal(health.watchers.length, 1);
    assert.equal(health.watchers[0].projectRootPath, env.projectRootPath);
    assert.equal(config.autoWatch, false);
    assert.equal(config.indexConcurrency, 1);
    assert.equal(config.watchDebounceMs, 2000);
    assert.equal(config.watchMaxWaitMs, 10_000);
    assert.equal(config.watchReconcileSeconds, 600);
  } finally {
    env.indexCoordinator.stopWatching();
    await app.close();
    await env.cleanup();
  }
});

test("watch API stops one project without stopping another", async () => {
  const env = await createTestProjectEnvironment({
    "src/index.ts": "export const value = 1;\n",
  });
  const secondProject = path.join(env.tempDir, "second-project");
  await mkdir(secondProject);
  const app = await startWebApp(0, {
    embeddingProvider: env.embeddingProvider,
    indexCoordinator: env.indexCoordinator,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: env.searchService,
    settings: env.settings,
    store: env.store,
    summaryGenerator: {} as never,
  });

  try {
    for (const projectRootPath of [env.projectRootPath, secondProject]) {
      const response = await fetch(`http://127.0.0.1:${app.port}/api/watch/start`, {
        body: JSON.stringify({ projectRootPath }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      });
      assert.equal(response.status, 200);
    }

    const stopResponse = await fetch(`http://127.0.0.1:${app.port}/api/watch/stop`, {
      body: JSON.stringify({ projectRootPath: env.projectRootPath }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    assert.equal(stopResponse.status, 200);

    const statusResponse = await fetch(`http://127.0.0.1:${app.port}/api/watch`);
    const status = await statusResponse.json();
    assert.equal(status.watching, true);
    assert.deepEqual(
      status.watchers.map((watcher: { projectRootPath: string }) => watcher.projectRootPath),
      [secondProject],
    );
  } finally {
    env.indexCoordinator.stopWatching();
    await app.close();
    await env.cleanup();
  }
});

test("health does not wait for per-project SQLite stats", async () => {
  const app = await startWebApp(0, {
    embeddingProvider: {} as never,
    indexCoordinator: {
      getInFlightIndexInfo: () => [
        {
          current: 8,
          dedupedRequests: 3,
          elapsedMs: 12_000,
          lastProgressAt: "2026-06-24T00:00:12.000Z",
          origin: "automatic",
          phase: "parse",
          phaseElapsedMs: 250,
          projectRootPath: "/repo",
          queueMs: 15,
          queuedRequests: 1,
          status: "running",
          total: 20,
        },
      ],
      isWatching: () => true,
    } as never,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: {} as never,
    settings: {
      enableVectorSearch: true,
      vectorIndexingMode: "lazy",
    } as Settings,
    store: {
      getProjectStats: () => {
        blockFor(250);
        return null;
      },
      listProjects: () => [
        {
          languages: [],
          lastIndexAt: "2026-06-24T00:00:00.000Z",
          lastScanAt: "2026-06-24T00:00:00.000Z",
          projectRootPath: "/repo",
          status: "ready",
        },
      ],
    } as never,
    summaryGenerator: {} as never,
  });

  try {
    const startedAt = Date.now();
    const health = await fetch(`http://127.0.0.1:${app.port}/health`);
    const elapsedMs = Date.now() - startedAt;
    const body = await health.json();

    assert.equal(health.status, 200);
    assert.equal(body.status, "ok");
    assert.equal(body.projects.total, 1);
    assert.equal(body.projects.ready, 1);
    assert.equal(body.indexing[0].dedupedRequests, 3);
    assert.equal(body.indexing[0].phase, "parse");
    assert.equal(body.indexing[0].phaseElapsedMs, 250);
    assert.equal(body.indexing[0].current, 8);
    assert.equal(body.indexing[0].total, 20);
    assert.equal(body.indexing[0].lastProgressAt, "2026-06-24T00:00:12.000Z");
    assert.equal(body.indexing[0].origin, "automatic");
    assert.equal(body.indexing[0].queueMs, 15);
    assert.equal(body.indexing[0].queuedRequests, 1);
    assert.equal(body.indexing[0].status, "running");
    assert.ok(elapsedMs < 100, `health took ${elapsedMs}ms`);
  } finally {
    await app.close();
  }
});

test("health exposes active summary long tasks", async () => {
  const tracker = new LongTaskTracker();
  tracker.start("summary", "/repo");
  const app = await startWebApp(0, {
    embeddingProvider: {} as never,
    indexCoordinator: {
      getInFlightIndexInfo: () => [],
      isWatching: () => false,
    } as never,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    longTaskTracker: tracker,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: {} as never,
    settings: {
      enableVectorSearch: true,
      vectorIndexingMode: "lazy",
    } as Settings,
    store: {
      listProjects: () => [],
    } as never,
    summaryGenerator: {} as never,
  });

  try {
    const response = await fetch(`http://127.0.0.1:${app.port}/health`);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.tasks.length, 1);
    assert.equal(body.tasks[0].type, "summary");
    assert.equal(body.tasks[0].projectRootPath, "/repo");
    assert.equal(body.tasks[0].status, "running");
    assert.equal(typeof body.tasks[0].elapsedMs, "number");
  } finally {
    await app.close();
  }
});

test("health reports runtime data health for missing registered project paths", async () => {
  const app = await startWebApp(0, {
    embeddingProvider: {} as never,
    indexCoordinator: {
      getInFlightIndexInfo: () => [],
      isWatching: () => false,
    } as never,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: {} as never,
    settings: {
      enableVectorSearch: true,
      vectorIndexingMode: "lazy",
    } as Settings,
    store: {
      listProjects: () => [
        {
          languages: ["javascript"],
          lastIndexAt: "2026-07-03T00:00:00.000Z",
          lastScanAt: "2026-07-03T00:00:00.000Z",
          projectRootPath: "/path/that/does/not/exist",
          status: "ready",
        },
      ],
    } as never,
    summaryGenerator: {} as never,
  });

  try {
    const response = await fetch(`http://127.0.0.1:${app.port}/health`);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.status, "ok");
    assert.equal(body.dataHealth.status, "repairable");
    assert.equal(body.dataHealth.checks[0].code, "PROJECT_PATH_MISSING");
    assert.equal(body.dataHealth.checks[0].projectRootPath, "/path/that/does/not/exist");
    assert.equal(body.dataHealth.suggestions[0].code, "CHECK_PROJECT_PATH");
  } finally {
    await app.close();
  }
});

test("delete project API removes registered project and clears search cache", async () => {
  const removed: string[] = [];
  const cleared: string[] = [];
  const stopped: string[] = [];
  const app = await startWebApp(0, {
    embeddingProvider: {} as never,
    indexCoordinator: {
      getInFlightIndexInfo: () => [],
      isWatching: () => false,
      refreshAutomaticProjectOwnership: async () => {},
      withProjectIndexPaused: async (projectRootPath: string, operation: () => unknown) => {
        stopped.push(projectRootPath);
        return operation();
      },
    } as never,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: {
      clearSearchCache: (projectId: string) => {
        cleared.push(projectId);
      },
    } as never,
    settings: {
      enableVectorSearch: true,
      vectorIndexingMode: "lazy",
    } as Settings,
    store: {
      deleteProject: (projectRootPath: string) => {
        removed.push(projectRootPath);
        return {
          deleted: true,
          fileCount: 2,
          projectId: "project-1",
          projectRootPath,
        };
      },
      getProjectByRoot: (projectRootPath: string) => ({
        index_version: 3,
        languages: "[]",
        last_index_at: null,
        last_scan_at: null,
        project_id: "project-1",
        project_root_path: projectRootPath,
        project_type: "unknown",
        status: "ready",
      }),
      listProjects: () => [],
    } as never,
    summaryGenerator: {} as never,
  });

  try {
    const response = await fetch(
      `http://127.0.0.1:${app.port}/api/projects?projectRootPath=${encodeURIComponent("/repo")}`,
      { method: "DELETE" },
    );
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.data.deleted, true);
    assert.equal(body.data.fileCount, 2);
    assert.equal(body.data.projectId, "project-1");
    assert.deepEqual(removed, ["/repo"]);
    assert.deepEqual(cleared, ["project-1"]);
    assert.deepEqual(stopped, ["/repo"]);
  } finally {
    await app.close();
  }
});

test("delete project API waits for automatic ownership refresh", async () => {
  const refreshStarted = deferred<void>();
  const releaseRefresh = deferred<void>();
  const app = await startWebApp(0, {
    embeddingProvider: {} as never,
    indexCoordinator: {
      getInFlightIndexInfo: () => [],
      isWatching: () => false,
      refreshAutomaticProjectOwnership: async () => {
        refreshStarted.resolve();
        await releaseRefresh.promise;
      },
      withProjectIndexPaused: async (_projectRootPath: string, operation: () => unknown) => operation(),
    } as never,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: { clearSearchCache() {} } as never,
    settings: {
      enableVectorSearch: true,
      vectorIndexingMode: "lazy",
    } as Settings,
    store: {
      deleteProject: (projectRootPath: string) => ({
        deleted: true,
        fileCount: 1,
        projectId: "project-1",
        projectRootPath,
      }),
      getProjectByRoot: (projectRootPath: string) => ({
        project_id: "project-1",
        project_root_path: projectRootPath,
      }),
      listProjects: () => [],
    } as never,
    summaryGenerator: {} as never,
  });

  try {
    let deletionSettled = false;
    const deletion = fetch(
      `http://127.0.0.1:${app.port}/api/projects?projectRootPath=${encodeURIComponent("/repo")}`,
      { method: "DELETE" },
    ).finally(() => {
      deletionSettled = true;
    });

    const refreshObserved = await Promise.race([
      refreshStarted.promise.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 100)),
    ]);
    assert.equal(refreshObserved, true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(deletionSettled, false);

    releaseRefresh.resolve();
    const response = await deletion;
    assert.equal(response.status, 200);
  } finally {
    releaseRefresh.resolve();
    await app.close();
  }
});

test("delete project API reports success when ownership refresh fails after deletion", async () => {
  const warnings: string[] = [];
  const app = await startWebApp(0, {
    embeddingProvider: {} as never,
    indexCoordinator: {
      getInFlightIndexInfo: () => [],
      isWatching: () => false,
      refreshAutomaticProjectOwnership: async () => {
        throw new Error("refresh unavailable");
      },
      withProjectIndexPaused: async (_projectRootPath: string, operation: () => unknown) => operation(),
    } as never,
    llmClient: {} as never,
    logger: {
      debug() {},
      error() {},
      info() {},
      warn(message: string) {
        warnings.push(message);
      },
    } as never,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: { clearSearchCache() {} } as never,
    settings: {
      enableVectorSearch: true,
      vectorIndexingMode: "lazy",
    } as Settings,
    store: {
      deleteProject: (projectRootPath: string) => ({
        deleted: true,
        fileCount: 1,
        projectId: "project-1",
        projectRootPath,
      }),
      getProjectByRoot: (projectRootPath: string) => ({
        project_id: "project-1",
        project_root_path: projectRootPath,
      }),
      listProjects: () => [],
    } as never,
    summaryGenerator: {} as never,
  });

  try {
    const response = await fetch(
      `http://127.0.0.1:${app.port}/api/projects?projectRootPath=${encodeURIComponent("/repo")}`,
      { method: "DELETE" },
    );
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.data.deleted, true);
    assert.ok(warnings.includes("automatic project refresh failed after deletion"));
  } finally {
    await app.close();
  }
});

test("delete project API is idempotent for unknown projects", async () => {
  const cleared: string[] = [];
  const stopped: string[] = [];
  const app = await startWebApp(0, {
    embeddingProvider: {} as never,
    indexCoordinator: {
      getInFlightIndexInfo: () => [],
      isWatching: () => false,
      withProjectIndexPaused: async (projectRootPath: string, operation: () => unknown) => {
        stopped.push(projectRootPath);
        return operation();
      },
    } as never,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: {
      clearSearchCache: (projectId: string) => {
        cleared.push(projectId);
      },
    } as never,
    settings: {
      enableVectorSearch: true,
      vectorIndexingMode: "lazy",
    } as Settings,
    store: {
      deleteProject: (projectRootPath: string) => ({
        deleted: false,
        fileCount: 0,
        projectRootPath,
      }),
      getProjectByRoot: () => undefined,
      listProjects: () => [],
    } as never,
    summaryGenerator: {} as never,
  });

  try {
    const response = await fetch(`http://127.0.0.1:${app.port}/api/projects`, {
      body: JSON.stringify({ projectRootPath: "/missing" }),
      headers: { "Content-Type": "application/json" },
      method: "DELETE",
    });
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.data.deleted, false);
    assert.equal(body.notes[0], "Project has not been indexed yet.");
    assert.deepEqual(cleared, []);
    assert.deepEqual(stopped, ["/missing"]);
  } finally {
    await app.close();
  }
});

test("delete project waits for active indexing before removing data", async () => {
  const embeddingStarted = deferred<void>();
  const releaseEmbedding = deferred<void>();

  class PausedEmbeddingProvider extends InMemoryEmbeddingProvider {
    public override async embedBatch(texts: string[]): Promise<number[][]> {
      embeddingStarted.resolve();
      await releaseEmbedding.promise;
      return super.embedBatch(texts);
    }
  }

  const provider = new PausedEmbeddingProvider();
  const env = await createTestProjectEnvironment(
    { "source.ts": "export const value = 1;" },
    provider,
  );
  env.settings.autoWatch = true;
  env.settings.vectorIndexingMode = "eager";
  const app = await startWebApp(0, {
    embeddingProvider: env.embeddingProvider,
    indexCoordinator: env.indexCoordinator,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: env.searchService,
    settings: env.settings,
    store: env.store,
    summaryGenerator: {} as never,
  });
  let indexing: Promise<unknown> | undefined;

  try {
    indexing = env.indexCoordinator.indexProject(env.projectRootPath, "incremental");
    await embeddingStarted.promise;

    let deletionSettled = false;
    const deletion = fetch(
      `http://127.0.0.1:${app.port}/api/projects?projectRootPath=${encodeURIComponent(env.projectRootPath)}`,
      { method: "DELETE" },
    ).finally(() => {
      deletionSettled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(deletionSettled, false);

    releaseEmbedding.resolve();
    await indexing;
    const response = await deletion;

    assert.equal(response.status, 200);
    assert.equal(env.store.getProjectByRoot(env.projectRootPath), undefined);
    assert.equal(env.indexCoordinator.isWatching(env.projectRootPath), false);
  } finally {
    releaseEmbedding.resolve();
    await Promise.allSettled(indexing ? [indexing] : []);
    env.indexCoordinator.stopAutomaticUpdates?.();
    await app.close();
    await env.cleanup();
  }
});

test("health degrades data health when project listing fails", async () => {
  const app = await startWebApp(0, {
    embeddingProvider: {} as never,
    indexCoordinator: {
      getInFlightIndexInfo: () => [],
      isWatching: () => false,
    } as never,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: {} as never,
    settings: {
      enableVectorSearch: true,
      vectorIndexingMode: "lazy",
    } as Settings,
    store: {
      listProjects: () => {
        throw new Error("database is locked");
      },
    } as never,
    summaryGenerator: {} as never,
  });

  try {
    const response = await fetch(`http://127.0.0.1:${app.port}/health`);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.status, "ok");
    assert.equal(body.projects.total, 0);
    assert.equal(body.dataHealth.status, "degraded");
    assert.equal(body.dataHealth.checks[0].code, "PROJECT_LIST_UNAVAILABLE");
    assert.match(body.dataHealth.checks[0].message, /database is locked/);
    assert.equal(body.dataHealth.suggestions[0].code, "RUN_DOCTOR");
  } finally {
    await app.close();
  }
});

test("project profile validates project root path", async () => {
  const app = await startWebApp(0, {
    embeddingProvider: { getModelName: () => "test-vector-model" } as never,
    indexCoordinator: {
      getInFlightIndexInfo: () => [],
      isWatching: () => false,
    } as never,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: {} as never,
    settings: {
      enableVectorSearch: true,
      vectorIndexingMode: "lazy",
    } as Settings,
    store: {
      listProjects: () => [],
    } as never,
    summaryGenerator: { loadSummary: async () => null } as never,
  });

  try {
    const response = await fetch(`http://127.0.0.1:${app.port}/api/project-profile`);
    const body = await response.json();

    assert.equal(response.status, 400);
    assert.equal(body.code, "VALIDATION_ERROR");
    assert.equal(body.error, "projectRootPath is required");
  } finally {
    await app.close();
  }
});

test("project profile reports full-index recommendation for unknown projects", async () => {
  const app = await startWebApp(0, {
    embeddingProvider: { getModelName: () => "test-vector-model" } as never,
    indexCoordinator: {
      getInFlightIndexInfo: () => [],
      isWatching: () => false,
    } as never,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: {} as never,
    settings: {
      enableVectorSearch: true,
      vectorIndexingMode: "lazy",
    } as Settings,
    store: {
      getProjectByRoot: () => undefined,
      getProjectStats: () => null,
      listProjects: () => [],
    } as never,
    summaryGenerator: { loadSummary: async () => null } as never,
  });

  try {
    const response = await fetch(`http://127.0.0.1:${app.port}/api/project-profile?projectRootPath=${encodeURIComponent("/repo")}`);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.data.indexed, false);
    assert.equal(body.data.counts.fileCount, 0);
    assert.equal(body.data.summary.found, false);
    assert.equal(body.data.vector.enabled, true);
    assert.equal(body.data.vector.modelName, "test-vector-model");
    assert.equal(body.data.diagnostics.status, "not_indexed");
    assert.deepEqual(
      body.data.diagnostics.suggestions.map((suggestion: { code: string }) => suggestion.code),
      ["RUN_FULL_INDEX"],
    );
    assert.deepEqual(body.notes, ["Project has not been indexed yet."]);
  } finally {
    await app.close();
  }
});

test("project profile reports repairable data health when indexed project stats fail", async () => {
  const app = await startWebApp(0, {
    embeddingProvider: { getModelName: () => "test-vector-model" } as never,
    indexCoordinator: {
      getInFlightIndexInfo: () => [],
      isWatching: () => false,
    } as never,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: {} as never,
    settings: {
      enableVectorSearch: true,
      vectorIndexingMode: "lazy",
    } as Settings,
    store: {
      getProjectByRoot: () => ({
        index_version: 1,
        languages: "[\"javascript\"]",
        last_index_at: "2026-07-03T00:00:00.000Z",
        last_scan_at: "2026-07-03T00:00:00.000Z",
        project_id: "project-1",
        project_root_path: "/repo",
        project_type: "mixed",
        status: "ready",
      }),
      getProjectStats: () => {
        throw new Error("stats table missing");
      },
      listProjects: () => [],
    } as never,
    summaryGenerator: { loadSummary: async () => null } as never,
  });

  try {
    const response = await fetch(`http://127.0.0.1:${app.port}/api/project-profile?projectRootPath=${encodeURIComponent("/repo")}`);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.data.indexed, true);
    assert.equal(body.data.projectId, "project-1");
    assert.equal(body.data.diagnostics.status, "needs_repair");
    assert.equal(body.data.dataHealth.status, "repairable");
    assert.equal(body.data.dataHealth.checks[0].code, "PROJECT_STATS_UNAVAILABLE");
    assert.match(body.data.dataHealth.checks[0].message, /stats table missing/);
    assert.equal(body.data.dataHealth.suggestions[0].code, "RUN_FULL_INDEX");
    assert.match(body.notes.join("\n"), /Project stats are temporarily unavailable/);
  } finally {
    await app.close();
  }
});

test("project profile returns indexed search readiness diagnostics", async () => {
  const env = await createTestProjectEnvironment({
    "package.json": "{\"type\":\"module\"}",
    "src/order.ts": "export class OrderService {\n  refund(orderId: string) { return orderId; }\n}\n",
  });
  await env.indexCoordinator.indexProject(env.projectRootPath, "full");
  const summaryGeneratedAt = "2026-07-02T10:00:00.000Z";
  const app = await startWebApp(0, {
    embeddingProvider: env.embeddingProvider,
    indexCoordinator: env.indexCoordinator,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: env.searchService,
    settings: env.settings,
    store: env.store,
    summaryGenerator: {
      loadSummary: async () => ({
        architecture: "Indexed test project",
        generatedAt: summaryGeneratedAt,
        modules: [
          {
            description: "Order module",
            fileCount: 1,
            keySymbols: ["OrderService"],
            path: "src",
          },
        ],
        projectRootPath: env.projectRootPath,
        relationships: [],
        tokensUsed: { completion: 3, prompt: 5 },
        version: 1,
      }),
    } as never,
  });

  try {
    const response = await fetch(`http://127.0.0.1:${app.port}/api/project-profile?projectRootPath=${encodeURIComponent(env.projectRootPath)}`);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.data.indexed, true);
    assert.equal(body.data.projectRootPath, env.projectRootPath);
    assert.equal(typeof body.data.projectId, "string");
    assert.ok(body.data.counts.fileCount >= 1);
    assert.ok(body.data.counts.chunkCount >= 1);
    assert.ok(body.data.counts.symbolCount >= 1);
    assert.ok(body.data.languages.some((item: { fileCount: number; language: string }) => item.fileCount >= 1 && item.language.length > 0));
    assert.equal(body.data.summary.found, true);
    assert.equal(body.data.summary.generatedAt, summaryGeneratedAt);
    assert.equal(body.data.summary.moduleCount, 1);
    assert.equal(body.data.vector.enabled, true);
    assert.equal(body.data.vector.mode, "lazy");
    assert.equal(body.data.vector.modelName, env.embeddingProvider.getModelName());
    assert.equal(typeof body.data.vector.hasIndex, "boolean");
    assert.ok(body.data.vector.coverage.totalChunkCount >= body.data.vector.coverage.indexedChunkCount);
    assert.equal(body.data.diagnostics.suggestions.some((suggestion: { code: string }) => suggestion.code === "GENERATE_SUMMARY"), false);
    assert.match(body.data.diagnostics.status, /healthy|needs_attention/);
    assert.equal(body.stats.project.fileCount, body.data.counts.fileCount);
    assert.equal(body.stats.vector.modelName, env.embeddingProvider.getModelName());
  } finally {
    await app.close();
    await env.cleanup();
  }
});

test("task list filters by type status and project root", async () => {
  const tracker = new LongTaskTracker();
  const summaryTaskId = tracker.start("summary", "/repo-a");
  tracker.finish(summaryTaskId, { moduleCount: 2 });
  const indexTaskId = tracker.start("index", "/repo-b");
  const failedTask = tracker.run("index", "/repo-a", async () => {
    throw new Error("index failed");
  });
  const app = await startWebApp(0, {
    embeddingProvider: {} as never,
    indexCoordinator: {
      getInFlightIndexInfo: () => [],
      isWatching: () => false,
    } as never,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    longTaskTracker: tracker,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: {} as never,
    settings: {
      enableVectorSearch: true,
      vectorIndexingMode: "lazy",
    } as Settings,
    store: {
      listProjects: () => [],
    } as never,
    summaryGenerator: {} as never,
  });

  try {
    await assertTaskStatus(app.port, failedTask.taskId, "failed");
    const byType = await fetch(`http://127.0.0.1:${app.port}/api/tasks?type=summary`);
    const byTypeBody = await byType.json();
    assert.equal(byTypeBody.tasks.length, 1);
    assert.equal(byTypeBody.tasks[0].taskId, summaryTaskId);
    assert.equal(byTypeBody.filters.type, "summary");

    const byProject = await fetch(`http://127.0.0.1:${app.port}/api/tasks?projectRootPath=${encodeURIComponent("/repo-b")}`);
    const byProjectBody = await byProject.json();
    assert.equal(byProjectBody.tasks.length, 1);
    assert.equal(byProjectBody.tasks[0].taskId, indexTaskId);

    const byStatus = await fetch(`http://127.0.0.1:${app.port}/api/tasks?status=succeeded`);
    const byStatusBody = await byStatus.json();
    assert.deepEqual(byStatusBody.tasks.map((task: { taskId: string }) => task.taskId), [summaryTaskId]);

    const failed = await fetch(`http://127.0.0.1:${app.port}/api/tasks?status=failed&type=index`);
    const failedBody = await failed.json();
    assert.deepEqual(failedBody.tasks.map((task: { taskId: string }) => task.taskId), [failedTask.taskId]);

    const detail = await fetch(`http://127.0.0.1:${app.port}/api/tasks/${encodeURIComponent(summaryTaskId)}`);
    const detailBody = await detail.json();
    assert.equal(detailBody.task.result.moduleCount, 2);
  } finally {
    await app.close();
  }
});

test("summary generation starts a background task and exposes the result", async () => {
  let releaseSummary: ((value: unknown) => void) | undefined;
  let receivedSummaryOptions: unknown;
  const tracker = new LongTaskTracker();
  const app = await startWebApp(0, {
    embeddingProvider: {} as never,
    indexCoordinator: {
      ensureFreshIndex: async (projectRootPath: string) => ({
        projectId: "project-1",
        projectRootPath,
      }),
      getInFlightIndexInfo: () => [],
      isWatching: () => false,
    } as never,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    longTaskTracker: tracker,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: {} as never,
    settings: {
      enableVectorSearch: true,
      vectorIndexingMode: "lazy",
    } as Settings,
    store: {
      listProjects: () => [],
    } as never,
    summaryGenerator: {
      generateProjectSummary: async (_projectRootPath: string, _projectId: string, options: unknown) => {
        receivedSummaryOptions = options;
        await new Promise((resolve) => {
          releaseSummary = resolve;
        });
        return {
          durationMs: 42,
          filesWritten: ["project-summary.json"],
          moduleCount: 2,
          outputDir: "/repo/.ace-mcp/summaries",
          tokensUsed: { completion: 3, prompt: 5, total: 8 },
        };
      },
    } as never,
  });

  try {
    const startedAt = Date.now();
    const response = await fetch(`http://127.0.0.1:${app.port}/api/summary/generate`, {
      body: JSON.stringify({ force: true, projectRootPath: "/repo" }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    const body = await response.json();
    const elapsedMs = Date.now() - startedAt;

    assert.equal(response.status, 202);
    assert.equal(body.data.status, "running");
    assert.equal(body.request.force, true);
    assert.match(body.data.taskId, /^summary-/);
    assert.ok(elapsedMs < 100, `summary request took ${elapsedMs}ms`);

    releaseSummary?.(undefined);
    await assertTaskStatus(app.port, body.data.taskId, "succeeded");

    const taskResponse = await fetch(`http://127.0.0.1:${app.port}/api/tasks/${encodeURIComponent(body.data.taskId)}`);
    const taskBody = await taskResponse.json();

    assert.equal(taskResponse.status, 200);
    assert.equal(taskBody.task.status, "succeeded");
    assert.equal(taskBody.task.result.moduleCount, 2);
    assert.equal(taskBody.task.result.tokensUsed.total, 8);
    assert.deepEqual(receivedSummaryOptions, { force: true });
  } finally {
    releaseSummary?.(undefined);
    await app.close();
  }
});

test("summary background task retains failure state", async () => {
  const tracker = new LongTaskTracker();
  const app = await startWebApp(0, {
    embeddingProvider: {} as never,
    indexCoordinator: {
      ensureFreshIndex: async (projectRootPath: string) => ({
        projectId: "project-1",
        projectRootPath,
      }),
      getInFlightIndexInfo: () => [],
      isWatching: () => false,
    } as never,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    longTaskTracker: tracker,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: {} as never,
    settings: {
      enableVectorSearch: true,
      vectorIndexingMode: "lazy",
    } as Settings,
    store: {
      listProjects: () => [],
    } as never,
    summaryGenerator: {
      generateProjectSummary: async () => {
        throw new Error("summary failed");
      },
    } as never,
  });

  try {
    const response = await fetch(`http://127.0.0.1:${app.port}/api/summary/generate`, {
      body: JSON.stringify({ projectRootPath: "/repo" }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    const body = await response.json();

    assert.equal(response.status, 202);
    await assertTaskStatus(app.port, body.data.taskId, "failed");

    const taskResponse = await fetch(`http://127.0.0.1:${app.port}/api/tasks/${encodeURIComponent(body.data.taskId)}`);
    const taskBody = await taskResponse.json();

    assert.equal(taskBody.task.status, "failed");
    assert.equal(taskBody.task.error.message, "summary failed");
  } finally {
    await app.close();
  }
});

test("forced summary generation does not reuse an active incremental summary task", async () => {
  const releases: Array<() => void> = [];
  const receivedOptions: unknown[] = [];
  const tracker = new LongTaskTracker();
  const app = await startWebApp(0, {
    embeddingProvider: {} as never,
    indexCoordinator: {
      ensureFreshIndex: async (projectRootPath: string) => ({ projectId: "project-1", projectRootPath }),
      getInFlightIndexInfo: () => [],
      isWatching: () => false,
    } as never,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    longTaskTracker: tracker,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: {} as never,
    settings: { enableVectorSearch: true, vectorIndexingMode: "lazy" } as Settings,
    store: { listProjects: () => [] } as never,
    summaryGenerator: {
      generateProjectSummary: async (_root: string, _id: string, options: unknown) => {
        receivedOptions.push(options);
        await new Promise<void>((resolve) => releases.push(resolve));
        return {
          durationMs: 1,
          filesWritten: [],
          moduleCount: 1,
          outputDir: "/repo/.ace-mcp/summaries",
          tokensUsed: { completion: 0, prompt: 0 },
        };
      },
    } as never,
  });

  try {
    const incrementalResponse = await fetch(`http://127.0.0.1:${app.port}/api/summary/generate`, {
      body: JSON.stringify({ projectRootPath: "/repo" }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    const forcedResponse = await fetch(`http://127.0.0.1:${app.port}/api/summary/generate`, {
      body: JSON.stringify({ force: true, projectRootPath: "/repo" }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    const incrementalBody = await incrementalResponse.json();
    const forcedBody = await forcedResponse.json();

    assert.equal(incrementalBody.data.reused, false);
    assert.equal(forcedBody.data.reused, false);
    assert.notEqual(incrementalBody.data.taskId, forcedBody.data.taskId);
    assert.deepEqual(receivedOptions, [{ force: false }, { force: true }]);
  } finally {
    for (const release of releases) release();
    await app.close();
  }
});

test("summary generation rejects missing project root without starting a task", async () => {
  const tracker = new LongTaskTracker();
  const app = await startWebApp(0, {
    embeddingProvider: {} as never,
    indexCoordinator: {
      ensureFreshIndex: async () => {
        throw new Error("should not index without projectRootPath");
      },
      getInFlightIndexInfo: () => [],
      isWatching: () => false,
    } as never,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    longTaskTracker: tracker,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: {} as never,
    settings: {
      enableVectorSearch: true,
      vectorIndexingMode: "lazy",
    } as Settings,
    store: {
      listProjects: () => [],
    } as never,
    summaryGenerator: {} as never,
  });

  try {
    const response = await fetch(`http://127.0.0.1:${app.port}/api/summary/generate`, {
      body: JSON.stringify({}),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    const body = await response.json();

    assert.equal(response.status, 400);
    assert.equal(body.code, "INVALID_PROJECT_ROOT");
    assert.deepEqual(tracker.list(), []);
  } finally {
    await app.close();
  }
});

test("index project starts a background task and exposes the result", async () => {
  let releaseIndex: ((value: unknown) => void) | undefined;
  const tracker = new LongTaskTracker();
  const app = await startWebApp(0, {
    embeddingProvider: {} as never,
    indexCoordinator: {
      getInFlightIndexInfo: () => [],
      indexProject: async (projectRootPath: string, mode: string) => {
        await new Promise((resolve) => {
          releaseIndex = resolve;
        });
        return {
          changedFiles: 3,
          chunkCount: 5,
          deletedFiles: 0,
          failedFileCount: 0,
          failedFiles: [],
          indexedFiles: 2,
          project: { languages: ["typescript"], markers: [], projectType: "node", rootPath: projectRootPath },
          projectId: "project-1",
          projectRootPath,
          scannedFiles: 2,
          timings: { collectMs: 1, detectMs: 1, indexMs: 1, totalMs: 3, vectorMs: 0 },
          vectorIndex: { enabled: true, hydratedChunkCount: 0, mode },
        };
      },
      isWatching: () => false,
    } as never,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    longTaskTracker: tracker,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: {} as never,
    settings: {
      enableVectorSearch: true,
      vectorIndexingMode: "lazy",
    } as Settings,
    store: {
      listProjects: () => [],
    } as never,
    summaryGenerator: {} as never,
  });

  try {
    const startedAt = Date.now();
    const response = await fetch(`http://127.0.0.1:${app.port}/api/index-project`, {
      body: JSON.stringify({ mode: "full", projectRootPath: "/repo" }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    const body = await response.json();
    const elapsedMs = Date.now() - startedAt;

    assert.equal(response.status, 202);
    assert.equal(body.data.status, "running");
    assert.match(body.data.taskId, /^index-/);
    assert.ok(elapsedMs < 100, `index request took ${elapsedMs}ms`);

    releaseIndex?.(undefined);
    await assertTaskStatus(app.port, body.data.taskId, "succeeded");

    const taskResponse = await fetch(`http://127.0.0.1:${app.port}/api/tasks/${encodeURIComponent(body.data.taskId)}`);
    const taskBody = await taskResponse.json();

    assert.equal(taskResponse.status, 200);
    assert.equal(taskBody.task.status, "succeeded");
    assert.equal(taskBody.task.result.indexedFiles, 2);
    assert.equal(taskBody.task.result.chunkCount, 5);
    assert.equal(taskBody.task.result.mode, "full");
  } finally {
    releaseIndex?.(undefined);
    await app.close();
  }
});

test("duplicate active index submissions reuse the same task", async () => {
  let releaseIndex: ((value: unknown) => void) | undefined;
  let indexCalls = 0;
  const tracker = new LongTaskTracker();
  const app = await startWebApp(0, {
    embeddingProvider: {} as never,
    indexCoordinator: {
      getInFlightIndexInfo: () => [],
      indexProject: async (projectRootPath: string, mode: string) => {
        indexCalls += 1;
        await new Promise((resolve) => {
          releaseIndex = resolve;
        });
        return {
          changedFiles: 1,
          chunkCount: 1,
          deletedFiles: 0,
          failedFileCount: 0,
          failedFiles: [],
          indexedFiles: 1,
          project: { languages: [], markers: [], projectType: "unknown", rootPath: projectRootPath },
          projectId: "project-1",
          projectRootPath,
          scannedFiles: 1,
          timings: { collectMs: 0, detectMs: 0, indexMs: 0, totalMs: 0, vectorMs: 0 },
          vectorIndex: { enabled: true, hydratedChunkCount: 0, mode },
        };
      },
      isWatching: () => false,
    } as never,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    longTaskTracker: tracker,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: {} as never,
    settings: {
      enableVectorSearch: true,
      vectorIndexingMode: "lazy",
    } as Settings,
    store: {
      listProjects: () => [],
    } as never,
    summaryGenerator: {} as never,
  });

  try {
    const first = await fetch(`http://127.0.0.1:${app.port}/api/index-project`, {
      body: JSON.stringify({ mode: "full", projectRootPath: "/repo" }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    const firstBody = await first.json();
    const second = await fetch(`http://127.0.0.1:${app.port}/api/index-project`, {
      body: JSON.stringify({ mode: "full", projectRootPath: "/repo" }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    const secondBody = await second.json();

    assert.equal(first.status, 202);
    assert.equal(second.status, 202);
    assert.equal(secondBody.data.taskId, firstBody.data.taskId);
    assert.equal(secondBody.data.reused, true);
    assert.equal(indexCalls, 1);
  } finally {
    releaseIndex?.(undefined);
    await app.close();
  }
});

test("task cancel marks active task canceled and completed tasks reject cancel", async () => {
  let releaseIndex: ((value: unknown) => void) | undefined;
  const tracker = new LongTaskTracker();
  const app = await startWebApp(0, {
    embeddingProvider: {} as never,
    indexCoordinator: {
      getInFlightIndexInfo: () => [],
      indexProject: async (projectRootPath: string, mode: string) => {
        await new Promise((resolve) => {
          releaseIndex = resolve;
        });
        return {
          changedFiles: 1,
          chunkCount: 1,
          deletedFiles: 0,
          failedFileCount: 0,
          failedFiles: [],
          indexedFiles: 1,
          project: { languages: [], markers: [], projectType: "unknown", rootPath: projectRootPath },
          projectId: "project-1",
          projectRootPath,
          scannedFiles: 1,
          timings: { collectMs: 0, detectMs: 0, indexMs: 0, totalMs: 0, vectorMs: 0 },
          vectorIndex: { enabled: true, hydratedChunkCount: 0, mode },
        };
      },
      isWatching: () => false,
    } as never,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    longTaskTracker: tracker,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: {} as never,
    settings: {
      enableVectorSearch: true,
      vectorIndexingMode: "lazy",
    } as Settings,
    store: {
      listProjects: () => [],
    } as never,
    summaryGenerator: {} as never,
  });

  try {
    const response = await fetch(`http://127.0.0.1:${app.port}/api/index-project`, {
      body: JSON.stringify({ mode: "full", projectRootPath: "/repo" }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    const body = await response.json();
    const cancel = await fetch(`http://127.0.0.1:${app.port}/api/tasks/${encodeURIComponent(body.data.taskId)}/cancel`, {
      method: "POST",
    });
    const cancelBody = await cancel.json();

    assert.equal(cancel.status, 200);
    assert.equal(cancelBody.task.status, "canceled");

    releaseIndex?.(undefined);
    await assertTaskStatus(app.port, body.data.taskId, "canceled");

    const secondCancel = await fetch(`http://127.0.0.1:${app.port}/api/tasks/${encodeURIComponent(body.data.taskId)}/cancel`, {
      method: "POST",
    });
    const secondCancelBody = await secondCancel.json();
    assert.equal(secondCancel.status, 409);
    assert.equal(secondCancelBody.code, "TASK_NOT_CANCELABLE");
  } finally {
    releaseIndex?.(undefined);
    await app.close();
  }
});

test("index background task retains failure state", async () => {
  const tracker = new LongTaskTracker();
  const app = await startWebApp(0, {
    embeddingProvider: {} as never,
    indexCoordinator: {
      getInFlightIndexInfo: () => [],
      indexProject: async () => {
        throw new Error("index failed");
      },
      isWatching: () => false,
    } as never,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    longTaskTracker: tracker,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: {} as never,
    settings: {
      enableVectorSearch: true,
      vectorIndexingMode: "lazy",
    } as Settings,
    store: {
      listProjects: () => [],
    } as never,
    summaryGenerator: {} as never,
  });

  try {
    const response = await fetch(`http://127.0.0.1:${app.port}/api/index-project`, {
      body: JSON.stringify({ mode: "incremental", projectRootPath: "/repo" }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    const body = await response.json();

    assert.equal(response.status, 202);
    await assertTaskStatus(app.port, body.data.taskId, "failed");

    const taskResponse = await fetch(`http://127.0.0.1:${app.port}/api/tasks/${encodeURIComponent(body.data.taskId)}`);
    const taskBody = await taskResponse.json();

    assert.equal(taskBody.task.status, "failed");
    assert.equal(taskBody.task.error.message, "index failed");
  } finally {
    await app.close();
  }
});

test("full index rejects registered parent directory unless confirmed", async () => {
  const tracker = new LongTaskTracker();
  const app = await startWebApp(0, {
    embeddingProvider: {} as never,
    indexCoordinator: {
      getInFlightIndexInfo: () => [],
      indexProject: async (projectRootPath: string, mode: string) => ({
        changedFiles: 0,
        chunkCount: 0,
        deletedFiles: 0,
        failedFileCount: 0,
        failedFiles: [],
        indexedFiles: 0,
        project: { languages: [], markers: [], projectType: "unknown", rootPath: projectRootPath },
        projectId: "project",
        projectRootPath,
        scannedFiles: 0,
        timings: { collectMs: 0, detectMs: 0, indexMs: 0, totalMs: 0, vectorMs: 0 },
        vectorIndex: { enabled: true, hydratedChunkCount: 0, mode },
      }),
      isWatching: () => false,
    } as never,
    llmClient: {} as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    longTaskTracker: tracker,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: {} as never,
    settings: {
      enableVectorSearch: true,
      vectorIndexingMode: "lazy",
    } as Settings,
    store: {
      listProjects: () => [
        {
          languages: [],
          lastIndexAt: null,
          lastScanAt: null,
          projectRootPath: "/work/code/service-a",
          status: "ready",
        },
        {
          languages: [],
          lastIndexAt: null,
          lastScanAt: null,
          projectRootPath: "/work/code/service-b",
          status: "ready",
        },
      ],
    } as never,
    summaryGenerator: {} as never,
  });

  try {
    const blocked = await fetch(`http://127.0.0.1:${app.port}/api/index-project`, {
      body: JSON.stringify({ mode: "full", projectRootPath: "/work/code" }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    const blockedBody = await blocked.json();

    assert.equal(blocked.status, 409);
    assert.equal(blockedBody.code, "PARENT_DIRECTORY_REQUIRES_CONFIRMATION");
    assert.deepEqual(blockedBody.childProjects, ["/work/code/service-a", "/work/code/service-b"]);
    assert.deepEqual(tracker.list(), []);

    const confirmed = await fetch(`http://127.0.0.1:${app.port}/api/index-project`, {
      body: JSON.stringify({ confirmParentDirectory: true, mode: "full", projectRootPath: "/work/code" }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });

    assert.equal(confirmed.status, 202);
    const confirmedBody = await confirmed.json();
    assert.match(confirmedBody.data.taskId, /^index-/);
  } finally {
    await app.close();
  }
});

test("QA response includes effective request parameters", async () => {
  const env = await createTestProjectEnvironment({
    "package.json": "{\"type\":\"module\"}",
    "src/refund.ts": "export function refundOrder() { return 'ok'; }\n",
  });
  const app = await startWebApp(0, {
    embeddingProvider: env.embeddingProvider,
    indexCoordinator: env.indexCoordinator,
    llmClient: {
      complete: async () => ({
        content: "Refund flow answer",
        usage: { promptTokens: 11, completionTokens: 3 },
      }),
      getModelName: () => "test-model",
      isConfigured: () => true,
    } as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
    runtime: {
      nodeVersion: process.version,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "test",
      webPort: 0,
    },
    searchService: env.searchService,
    settings: env.settings,
    store: env.store,
    summaryGenerator: { loadSummary: async () => null } as never,
  });

  try {
    const response = await fetch(`http://127.0.0.1:${app.port}/api/qa/ask`, {
      body: JSON.stringify({
        contextMode: "full-file",
        maxContextTokens: 999999,
        maxSources: 999,
        maxTokens: 1234,
        projectRootPath: env.projectRootPath,
        question: "refund",
        retries: 999,
        timeoutSeconds: 999,
      }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.answer, "Refund flow answer");
    assert.deepEqual(body.request, {
      callChainDepth: 1,
      contextMode: "full-file",
      includeSummary: true,
      maxContextTokens: 200000,
      maxSources: 100,
      maxTokens: 1234,
      retries: 5,
      timeoutSeconds: 600,
    });
  } finally {
    await app.close();
    await env.cleanup();
  }
});
