import assert from "node:assert/strict";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { request } from "node:http";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { Logger } from "../core/common/logger.js";
import { LlmClient } from "../core/llm/llmClient.js";
import { ProjectRouter } from "../core/search/projectRouter.js";
import { SummaryGenerator } from "../core/summary/summaryGenerator.js";
import { createMcpServer } from "../server/mcpServer.js";
import { createTestProjectEnvironment } from "../test/helpers.js";
import { startWebApp } from "./app.js";

const clientInfo = { name: "shared-mcp-test", version: "1" };

async function fixture(t: test.TestContext) {
  const env = await createTestProjectEnvironment({ "main.ts": "export function alphaNeedle() {}" });
  t.after(env.cleanup);
  const logger = new Logger(env.settings.logFilePath, "error");
  const llmClient = new LlmClient("", "", "");
  const dependencies = {
    ...env, logger, llmClient,
    projectRouter: new ProjectRouter(env.store, env.searchService),
    summaryGenerator: new SummaryGenerator(env.store, llmClient, logger),
    runtime: { nodeVersion: process.version, pid: process.pid, startedAt: new Date().toISOString(), version: "test", webPort: 0 },
  };
  const app = await startWebApp(0, dependencies);
  t.after(app.close);
  const url = new URL("http://127.0.0.1:" + app.port + "/mcp");
  const tokenPath = path.join(env.settings.dataDir, "mcp.token");
  const token = (await readFile(tokenPath, "utf8")).trim();
  assert.match(token, /^[a-f0-9]{64}$/);
  if (process.platform !== "win32") assert.equal((await stat(tokenPath)).mode & 0o077, 0);
  const headers = { Authorization: "Bearer " + token };
  async function connect() {
    const client = new Client(clientInfo);
    t.after(() => client.close());
    const transport = new StreamableHTTPClientTransport(url, { requestInit: { headers } });
    await client.connect(transport);
    assert.equal(transport.sessionId, undefined);
    return client;
  }
  return { app, connect, dependencies, headers, url };
}

test("shared MCP protects the loopback endpoint and preserves the complete tool catalog", async (t) => {
  const { connect, dependencies, headers, url } = await fixture(t);
  assert.equal((await fetch(url, { method: "POST" })).status, 401);
  assert.equal((await fetch(url, { headers: { Authorization: "Bearer invalid" } })).status, 401);
  assert.equal((await fetch(url, { headers: { ...headers, Origin: "https://untrusted.example" } })).status, 403);
  const hostStatus = await new Promise<number | undefined>((resolve, reject) => {
    request(url, { headers: { ...headers, Host: "untrusted.example" } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on("error", reject).end();
  });
  assert.equal(hostStatus, 403);
  const malformed = { method: "POST", body: "{", headers: { "Content-Type": "application/json" } };
  assert.equal((await fetch(url, malformed)).status, 401);
  const invalid = await fetch(url, { ...malformed, headers: { ...headers, ...malformed.headers } });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error.code, -32700);
  for (const method of ["GET", "DELETE"]) {
    assert.equal((await fetch(url, { method, headers })).status, 405);
  }
  const client = await connect();
  const server = createMcpServer(dependencies);
  const direct = new Client(clientInfo);
  const [left, right] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await direct.close(); await server.close(); });
  await server.connect(right);
  await direct.connect(left);
  const catalog = await client.listTools();
  assert.equal(catalog.tools.length, 17);
  assert.deepEqual(catalog.tools, JSON.parse(JSON.stringify((await direct.listTools()).tools)));
  const reply = await client.callTool({ name: "cache_stats", arguments: {} });
  assert.ok(reply.structuredContent);
  await assert.rejects(client.callTool({ name: "project_stats", arguments: { projectRootPath: "." } }), /absolute/i);
  assert.ok((await client.callTool({ name: "cache_stats", arguments: {} })).structuredContent);
});

test("independent HTTP clients share the index and isolate requests with matching JSON-RPC ids", async (t) => {
  const { connect, dependencies } = await fixture(t);
  const second = path.join(dependencies.tempDir, "other");
  await mkdir(second);
  await writeFile(path.join(second, "main.ts"), "export function betaNeedle() {}");
  const clients = await Promise.all([connect(), connect()]);
  const roots = [dependencies.projectRootPath, second];
  const replies = await Promise.all(clients.map((client, i) => client.callTool({
    name: "search_context",
    arguments: { projectRootPath: roots[i], mode: "lexical", query: i ? "betaNeedle" : "alphaNeedle" },
  })));
  for (const [i, reply] of replies.entries()) {
    assert.ok(!reply.isError, JSON.stringify(reply.content));
    const { data } = reply.structuredContent as { data: { projectRootPath: string; results: unknown[] } };
    assert.equal(data.projectRootPath, roots[i]);
    assert.ok(data.results.length > 0);
    assert.ok(dependencies.store.getProjectStats(roots[i]));
  }
  await clients[0].close();
  const result = await clients[1].callTool({ name: "project_stats", arguments: { projectRootPath: roots[0] } });
  assert.equal((result.structuredContent as { data: { indexed: boolean } }).data.indexed, true);
});
