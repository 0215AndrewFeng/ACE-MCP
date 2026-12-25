import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_PROJECT_ROUTE_IDENTIFIERS,
  MAX_PROJECT_ROUTE_TERMS,
  MAX_QUERY_LENGTH,
} from "../common/types.js";
import { AppError } from "../common/errors.js";
import {
  type SQLiteSearchWorkerClient,
  SQLiteSearchWorkerOverloadError,
  SQLiteSearchWorkerQueueTimeoutError,
} from "../storage/sqliteSearchWorkerClient.js";
import type { SQLiteSearchCandidateGroups } from "../storage/sqliteSearchWorkerProtocol.js";
import { createTestProjectEnvironment } from "../../test/helpers.js";
import { registerSearchContextTool } from "../../server/tools/searchContext.js";
import { registerSearchRoutes } from "../../web/routes/searchRoutes.js";

async function createSearchFixture() {
  const env = await createTestProjectEnvironment({
    "src/refund.ts": "// before\n// before\nexport class RefundService {}\n// after\n// after\n",
  });
  const index = await env.indexCoordinator.indexProject(env.projectRootPath, "full");
  const worker = (env.searchService as unknown as { sqliteSearchWorker: SQLiteSearchWorkerClient }).sqliteSearchWorker;
  const candidates = (): SQLiteSearchCandidateGroups => {
    const empty = { durationMs: 0, results: [] };
    return {
      identifierBoost: empty, path: empty, semanticFts: empty, symbol: empty, unicodeSubstring: empty,
      lexical: {
        durationMs: 1,
        results: [{
          endLine: 3, filePath: "src/refund.ts", language: "javascript", reason: "lexical", score: 1,
          snippet: "export class RefundService {}", snippetIncluded: true, startLine: 3,
        }],
      },
    };
  };
  worker.searchCandidates = async () => candidates();
  return { ...env, index, worker, candidates };
}

test("full search caches context widths separately in both orders and concurrently", async (t) => {
  const env = await createSearchFixture();
  t.after(env.cleanup);
  const service = env.searchService;
  const search = (width: number) => service.search(env.projectRootPath, "RefundService", "lexical", 5, width);
  const check = async (width: number) => {
    const { results: [result] } = await search(width);
    assert.deepEqual([result.startLine, result.endLine], [3 - width, 3 + width]);
    assert.equal(result.snippet.split("\n").length, 1 + 2 * width);
  };
  await check(0);
  await check(2);
  service.clearSearchCache();
  await check(2);
  await check(0);
  service.clearSearchCache();
  await Promise.all([check(0), check(2)]);
  assert.equal(service.getCacheStats().totalEntries, 2);
  await check(0);
  await check(2);
  service.clearSearchCache(env.index.projectId);
  assert.equal(service.getCacheStats().totalEntries, 0);
});

test("symbol search with no context returns the reported lines even in the middle of an indexed chunk", async (t) => {
  const source = ["// package header", "", "// invoice", "export class InvoiceRule {}", "// footer", ""];
  const env = await createTestProjectEnvironment({ "src/invoice.ts": source.join("\n") });
  t.after(env.cleanup);
  await env.indexCoordinator.indexProject(env.projectRootPath, "full");
  for (const width of [0, 2, 0]) {
    const { results: [result] } = await env.searchService.search(env.projectRootPath, "InvoiceRule", "symbol", 5, width);
    assert.equal(result.startLine, 4 - width);
    assert.equal(result.snippet, source.slice(result.startLine - 1, result.endLine).join("\n"));
  }
});

test("expired cache entries are not double-counted on replacement and disappear from diagnostics", async (t) => {
  const env = await createSearchFixture();
  t.after(env.cleanup);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const search = () => env.searchService.search(env.projectRootPath, "RefundService", "lexical", 5);
  await search();
  now += env.settings.searchCacheTtlMs;
  assert.ok(!(await search()).notes.includes("Cache hit"));
  assert.equal(env.searchService.getCacheStats().totalEntries, 1);
  now += env.settings.searchCacheTtlMs;
  assert.equal(env.searchService.getCacheStats().totalEntries, 0);
  assert.equal(env.searchService.getCacheStats().projectCount, 0);
});

test("clearing a project detaches pending searches so old results cannot replace new ones", async (t) => {
  const env = await createSearchFixture();
  t.after(env.cleanup);
  const search = () => env.searchService.search(env.projectRootPath, "RefundService", "lexical", 5);
  let finish!: (value: SQLiteSearchCandidateGroups) => void;
  env.worker.searchCandidates = () => new Promise((resolve) => { finish = resolve; });
  const old = search();
  env.searchService.clearSearchCache(env.index.projectId);
  env.worker.searchCandidates = async () => env.candidates();
  const current = search();
  const stale = env.candidates();
  stale.lexical.results = [];
  finish(stale);
  assert.equal((await old).results.length, 0);
  assert.equal((await current).results.length, 1);
  const cached = await search();
  assert.ok(cached.notes.includes("Cache hit"));
  assert.equal(cached.results.length, 1);
});

test("candidate request and strategy failures do not poison subsequent successful searches", async (t) => {
  const env = await createSearchFixture();
  t.after(env.cleanup);
  const search = () => env.searchService.search(env.projectRootPath, "RefundService 退款", "lexical", 5);
  env.worker.searchCandidates = async () => { throw new Error("temporary worker failure"); };
  assert.equal((await search()).results.length, 0);
  assert.equal(env.searchService.getCacheStats().totalEntries, 0);
  for (const phase of ["lexical", "identifierBoost"] as const) {
    env.worker.searchCandidates = async () => ({
      ...env.candidates(), [phase]: { error: "transient", durationMs: 1, results: [] },
    });
    await search();
    assert.equal(env.searchService.getCacheStats().totalEntries, 0);
  }
  env.worker.searchCandidates = async () => env.candidates();
  assert.equal((await search()).results.length, 1);
  assert.ok((await search()).notes.includes("Cache hit"));
});

test("only vector-enabled hybrid or semantic queries read vector coverage, once per miss", async (t) => {
  const env = await createSearchFixture();
  t.after(env.cleanup);
  const coverage = t.mock.method(env.store, "getVectorCoverage");
  const existence = t.mock.method(env.store, "hasVectorIndex");
  for (const mode of ["auto", "lexical", "symbol"] as const) {
    await env.searchService.search(env.projectRootPath, "RefundService", mode, 5);
  }
  env.settings.enableVectorSearch = false;
  await env.searchService.search(env.projectRootPath, "RefundService", "hybrid", 5);
  assert.equal(coverage.mock.callCount(), 0);
  assert.equal(existence.mock.callCount(), 0);
  env.settings.enableVectorSearch = true;
  const response = await env.searchService.search(env.projectRootPath, "RefundService", "semantic", 5);
  assert.equal(response.diagnostics.vectorIndex.skippedNoVectors, true);
  assert.equal(coverage.mock.callCount(), 1);
  assert.equal(existence.mock.callCount(), 0);
});

test("MCP and Web search read project statistics only once, including structured clauses", async (t) => {
  const env = await createSearchFixture();
  t.after(env.cleanup);
  const stats = t.mock.method(env.store, "getProjectStats");
  const dependencies = { ...env, indexCoordinator: { ensureFreshIndex: async () => env.index } } as never;
  type Payload = { stats: { project: { fileCount: number; indexedFileCount: number } } };
  let invoke!: (input: unknown) => Promise<{ structuredContent: Payload }>;
  registerSearchContextTool({
    registerTool(_name: string, _definition: unknown, handler: typeof invoke) { invoke = handler; },
  } as never, dependencies);
  let post!: (request: { body: unknown }, response: { json(data: Payload): void }) => Promise<void>;
  registerSearchRoutes({
    post(path: string, handler: typeof post) { if (path === "/api/search-context") post = handler; },
  } as never, dependencies);
  env.worker.listProjectFiles = async () => env.store.listProjectFiles(env.index.projectId);
  for (const query of ["RefundService", "content:refund AND content:service"]) {
    const body = { query, projectRootPath: env.projectRootPath, mode: "lexical", resultMode: "metadata", topK: 5 };
    for (const channel of ["mcp", "web"]) {
      env.searchService.clearSearchCache();
      for (let i = 0; i < 2; i++) {
        let result!: Payload;
        if (channel === "mcp") result = (await invoke(body)).structuredContent;
        else await post({ body }, { json(data) { result = data; } });
        assert.equal(result.stats.project.fileCount, 1);
        assert.equal(result.stats.project.indexedFileCount, env.index.indexedFiles);
        assert.equal(stats.mock.callCount(), 1);
        stats.mock.resetCalls();
      }
    }
  }
});

test("SearchService combines SQLite candidate strategies into one worker request", async () => {
  const env = await createTestProjectEnvironment({
    "package.json": "{\"type\":\"module\"}",
    "src/refund.ts": "export class RefundService { refundOrder() { return '退款'; } }\n",
  });

  try {
    await env.indexCoordinator.indexProject(env.projectRootPath, "full");
    const worker = (env.searchService as unknown as {
      sqliteSearchWorker: Record<string, (...args: unknown[]) => Promise<unknown>>;
    }).sqliteSearchWorker;
    let combinedCalls = 0;
    worker.searchCandidates = async () => {
      combinedCalls += 1;
      return {
        identifierBoost: { durationMs: 0, results: [] },
        lexical: {
          durationMs: 1,
          results: [{
            endLine: 1,
            filePath: "src/refund.ts",
            language: "javascript",
            reason: "lexical",
            score: 1,
            snippet: "export class RefundService {}",
            snippetIncluded: true,
            startLine: 1,
          }],
        },
        path: { durationMs: 0, results: [] },
        semanticFts: { durationMs: 0, results: [] },
        symbol: { durationMs: 0, results: [] },
        unicodeSubstring: { durationMs: 0, results: [] },
      };
    };
    for (const method of [
      "searchByText",
      "searchBySemantic",
      "searchByTextSubstrings",
      "searchBySymbols",
      "searchByPath",
    ]) {
      worker[method] = async () => {
        throw new Error(`${method} must not be called separately`);
      };
    }

    const response = await env.searchService.search(
      env.projectRootPath,
      "RefundService 退款",
      "hybrid",
      5,
      0,
      undefined,
      "metadata",
    );

    assert.equal(combinedCalls, 1);
    assert.equal(response.results[0]?.filePath, "src/refund.ts");
    assert.ok(response.results[0]?.explanation?.matchedSources.includes("lexical"));
    assert.ok(response.diagnostics.executedStrategies.some((phase) => phase.name === "lexical"));
  } finally {
    await env.cleanup();
  }
});

test("identical cold SearchService queries reuse the same in-flight response", async () => {
  const env = await createTestProjectEnvironment({
    "package.json": "{\"type\":\"module\"}",
    "src/refund.ts": "export class RefundService {}\n",
  });

  try {
    await env.indexCoordinator.indexProject(env.projectRootPath, "full");
    const worker = (env.searchService as unknown as {
      sqliteSearchWorker: {
        searchCandidates: (...args: unknown[]) => Promise<unknown>;
      };
    }).sqliteSearchWorker;
    let combinedCalls = 0;
    let release: (() => void) | undefined;
    worker.searchCandidates = async () => {
      combinedCalls += 1;
      await new Promise<void>((resolve) => { release = resolve; });
      const empty = { durationMs: 0, results: [] };
      return {
        identifierBoost: empty,
        lexical: empty,
        path: empty,
        semanticFts: empty,
        symbol: empty,
        unicodeSubstring: empty,
      };
    };

    const first = env.searchService.search(env.projectRootPath, "RefundService", "lexical", 5, 0, undefined, "metadata");
    const second = env.searchService.search(env.projectRootPath, "RefundService", "lexical", 5, 0, undefined, "metadata");
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(combinedCalls, 1);
    release?.();
    assert.deepEqual(await first, await second);
  } finally {
    await env.cleanup();
  }
});

for (const failure of [
  {
    code: "SEARCH_OVERLOADED",
    create: () => new SQLiteSearchWorkerOverloadError("SQLite search worker queue is full"),
  },
  {
    code: "SEARCH_TIMEOUT",
    create: () => new SQLiteSearchWorkerQueueTimeoutError("SQLite search worker request deadline exceeded"),
  },
]) {
  test(`SearchService exposes ${failure.code} as retryable 503 without caching it`, async () => {
    const env = await createTestProjectEnvironment({
      "package.json": "{\"type\":\"module\"}",
      "src/refund.ts": "export class RefundService {}\n",
    });

    try {
      await env.indexCoordinator.indexProject(env.projectRootPath, "full");
      const worker = (env.searchService as unknown as {
        sqliteSearchWorker: { searchCandidates: () => Promise<never> };
      }).sqliteSearchWorker;
      let calls = 0;
      worker.searchCandidates = async () => {
        calls += 1;
        throw failure.create();
      };

      for (let attempt = 0; attempt < 2; attempt++) {
        await assert.rejects(
          env.searchService.search(env.projectRootPath, "RefundService", "lexical", 5, 0, undefined, "metadata"),
          (error: Error) => error instanceof AppError &&
            error.code === failure.code &&
            error.statusCode === 503 &&
            error.retryable,
        );
      }
      assert.equal(calls, 2, "retryable capacity failure was cached or reused after rejection");
      assert.equal(env.searchService.getCacheStats().totalEntries, 0);
    } finally {
      await env.cleanup();
    }
  });

  test(`structured SearchService clauses expose ${failure.code} as retryable 503`, async () => {
    const env = await createTestProjectEnvironment({
      "package.json": "{\"type\":\"module\"}",
      "src/refund.ts": "export class RefundService {}\n",
    });

    try {
      await env.indexCoordinator.indexProject(env.projectRootPath, "full");
      const worker = (env.searchService as unknown as {
        sqliteSearchWorker: { searchByTextSubstrings: () => Promise<never> };
      }).sqliteSearchWorker;
      let calls = 0;
      worker.searchByTextSubstrings = async () => {
        calls += 1;
        throw failure.create();
      };

      for (let attempt = 0; attempt < 2; attempt++) {
        await assert.rejects(
          env.searchService.search(
            env.projectRootPath,
            'content:"RefundService"',
            "lexical",
            5,
            0,
            undefined,
            "metadata",
          ),
          (error: Error) => error instanceof AppError &&
            error.code === failure.code &&
            error.statusCode === 503 &&
            error.retryable,
        );
      }
      assert.equal(calls, 2);
      assert.equal(env.searchService.getCacheStats().totalEntries, 0);
    } finally {
      await env.cleanup();
    }
  });

  test(`nested structured SearchService clauses preserve ${failure.code}`, async () => {
    const env = await createTestProjectEnvironment({
      "package.json": "{\"type\":\"module\"}",
      "src/refund.ts": "export class RefundService {}\n",
    });

    try {
      await env.indexCoordinator.indexProject(env.projectRootPath, "full");
      const worker = (env.searchService as unknown as {
        sqliteSearchWorker: { searchCandidates: () => Promise<never> };
      }).sqliteSearchWorker;
      worker.searchCandidates = async () => {
        throw failure.create();
      };

      await assert.rejects(
        env.searchService.search(
          env.projectRootPath,
          "symbol:RefundService",
          "symbol",
          5,
          0,
          undefined,
          "metadata",
        ),
        (error: Error) => error instanceof AppError &&
          error.code === failure.code &&
          error.statusCode === 503 &&
          error.retryable,
      );
    } finally {
      await env.cleanup();
    }
  });

  test(`project routing exposes ${failure.code} as retryable 503`, async () => {
    const env = await createTestProjectEnvironment({});
    try {
      const worker = (env.searchService as unknown as {
        sqliteSearchWorker: { searchProjectRoutes: () => Promise<never> };
      }).sqliteSearchWorker;
      worker.searchProjectRoutes = async () => {
        throw failure.create();
      };

      await assert.rejects(
        env.searchService.searchProjectRouteMatches("RefundService", 10),
        (error: Error) => error instanceof AppError &&
          error.code === failure.code &&
          error.statusCode === 503 &&
          error.retryable,
      );
    } finally {
      await env.cleanup();
    }
  });
}

test("SearchService does not submit SQLite candidates after its search budget is exhausted", async () => {
  const env = await createTestProjectEnvironment({
    "package.json": "{\"type\":\"module\"}",
    "src/refund.ts": "export class RefundService {}\n",
  });

  try {
    await env.indexCoordinator.indexProject(env.projectRootPath, "full");
    const worker = (env.searchService as unknown as {
      sqliteSearchWorker: { searchCandidates: () => Promise<never> };
    }).sqliteSearchWorker;
    let calls = 0;
    worker.searchCandidates = async () => {
      calls += 1;
      throw new Error("candidate work must not be submitted");
    };
    const searchPlainQuery = (env.searchService as unknown as {
      searchPlainQuery: (...args: unknown[]) => Promise<unknown>;
    }).searchPlainQuery.bind(env.searchService);

    await searchPlainQuery(
      env.projectRootPath,
      "RefundService",
      "lexical",
      5,
      0,
      undefined,
      "metadata",
      { ftsMs: 0, symbolMs: 0, totalMs: 0, vectorMs: 0 },
    );
    assert.equal(calls, 0);
    assert.equal(env.searchService.getCacheStats().totalEntries, 0);
  } finally {
    await env.cleanup();
  }
});

test("SearchService.search yields the event loop while SQLite search work is pending", async () => {
  const env = await createTestProjectEnvironment({
    "package.json": "{\"type\":\"module\"}",
    "src/refund.ts": [
      "export class RefundService {",
      "  refundOrder() {",
      "    return 'refund';",
      "  }",
      "}",
      "",
    ].join("\n"),
  });

  try {
    await env.indexCoordinator.indexProject(env.projectRootPath, "full");

    let timerFired = false;
    const timerPromise = new Promise<void>((resolve) => {
      setTimeout(() => {
        timerFired = true;
        resolve();
      }, 0);
    });

    const response = await env.searchService.search(
      env.projectRootPath,
      "RefundService",
      "lexical",
      5,
      0,
      undefined,
      "metadata",
    );
    const timerFiredBeforeSearchResolved = timerFired;
    await timerPromise;

    assert.ok(response.results.length > 0);
    assert.equal(
      timerFiredBeforeSearchResolved,
      true,
      "SQLite search resolved before a 0ms timer could run, which means search work still occupied the main event-loop turn",
    );
  } finally {
    await env.cleanup();
  }
});

test("structured SearchService queries yield the event loop while SQLite work is pending", async () => {
  const env = await createTestProjectEnvironment({
    "package.json": "{\"type\":\"module\"}",
    "src/refund.ts": "export class RefundService {}\n",
  });

  try {
    await env.indexCoordinator.indexProject(env.projectRootPath, "full");
    let timerFired = false;
    const timerPromise = new Promise<void>((resolve) => {
      setTimeout(() => {
        timerFired = true;
        resolve();
      }, 0);
    });
    const response = await env.searchService.search(
      env.projectRootPath,
      'content:"RefundService"',
      "lexical",
      5,
      0,
      undefined,
      "metadata",
    );
    const timerFiredBeforeSearchResolved = timerFired;
    await timerPromise;

    assert.ok(response.results.length > 0);
    assert.equal(timerFiredBeforeSearchResolved, true);
  } finally {
    await env.cleanup();
  }
});

test("SearchService bounds project routing payloads before worker IPC", async () => {
  const env = await createTestProjectEnvironment({});
  let captured: {
    exactSymbols: string[];
    ftsQuery: string | null;
    routeTerms: string[] | undefined;
  } | undefined;

  try {
    const worker = (env.searchService as unknown as {
      sqliteSearchWorker: {
        searchProjectRoutes: (
          ftsQuery: string | null,
          exactSymbols: string[],
          limit: number,
          excludedProjectRootPaths: string[],
          routeTerms?: string[],
        ) => Promise<[]>;
      };
    }).sqliteSearchWorker;
    worker.searchProjectRoutes = async (ftsQuery, exactSymbols, _limit, _excluded, routeTerms) => {
      captured = { exactSymbols, ftsQuery, routeTerms };
      return [];
    };
    const query = Array.from(
      { length: 100 },
      (_, index) => `LongIdentifier_${index}_${"x".repeat(80)}`,
    ).join(" ");

    await env.searchService.searchProjectRouteMatches(query, 50);

    assert.ok(captured);
    assert.ok((captured.ftsQuery?.length ?? 0) <= MAX_QUERY_LENGTH);
    assert.ok(captured.exactSymbols.length <= MAX_PROJECT_ROUTE_IDENTIFIERS);
    assert.ok((captured.routeTerms?.length ?? Number.POSITIVE_INFINITY) <= MAX_PROJECT_ROUTE_TERMS);
  } finally {
    await env.cleanup();
  }
});
