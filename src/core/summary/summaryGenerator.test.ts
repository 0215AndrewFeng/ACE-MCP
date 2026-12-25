import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";

import { createTestProjectEnvironment } from "../../test/helpers.js";
import type { LlmCompletionOptions } from "../llm/llmClient.js";
import { SummaryGenerator } from "./summaryGenerator.js";

async function setupSummary(t: TestContext) {
  const env = await createTestProjectEnvironment({
    "app/main.ts": "export const main = true;",
    "legacy/invoice.ts": "export const invoice = true;",
  });
  t.after(env.cleanup);
  const { projectId } = await env.indexCoordinator.indexProject(env.projectRootPath, "full");
  const calls: string[] = [];
  const failures = new Set<string>();
  const generator = new SummaryGenerator(env.store, {
    isConfigured: () => true,
    complete: async (options: LlmCompletionOptions) => {
      const prompt = options.messages.at(-1)?.content ?? "";
      const target = prompt.match(/^Module: (.+)$/m)?.[1] ?? "architecture";
      calls.push(target);
      if (failures.has(target)) throw new Error("Transient error");
      return {
        content: target === "architecture" ? (prompt.includes("**legacy**") ? "Invoice settlement." : "Current app.") : target,
        usage: { completionTokens: 2, promptTokens: 3 },
      };
    },
  } as never, { debug() {}, info() {}, warn() {} } as never);
  return {
    calls,
    failures,
    generate: () => generator.generateProjectSummary(env.projectRootPath, projectId),
    load: () => generator.loadSummary(env.projectRootPath),
    dropLegacy: () => env.store.deleteFiles(projectId, ["legacy/invoice.ts"]),
  };
}

test("SummaryGenerator retries only the failed module and its architecture on the next regular refresh", async (t) => {
  const { failures, calls, generate, load } = await setupSummary(t);
  failures.add("legacy");
  await generate();
  failures.clear();
  calls.length = 0;

  const result = await generate();
  assert.deepEqual(calls, ["legacy", "architecture"]);
  assert.equal(result.cachedModules, 1);
  assert.equal(result.regeneratedModules, 1);
  assert.equal((await load())?.modules.find((mod) => mod.path === "legacy")?.description, "legacy");
  calls.length = 0;
  await generate();
  assert.deepEqual(calls, []);
});

test("SummaryGenerator retries a failed architecture alone and refreshes it when a module disappears", async (t) => {
  const { failures, calls, generate, load, dropLegacy } = await setupSummary(t);
  failures.add("architecture");
  await generate();
  failures.clear();
  calls.length = 0;
  await generate();
  assert.deepEqual(calls, ["architecture"]);
  assert.equal((await load())?.architecture, "Invoice settlement.");

  dropLegacy();
  calls.length = 0;
  await generate();
  assert.deepEqual(calls, ["architecture"]);
  assert.equal((await load())?.architecture, "Current app.");
  assert.deepEqual((await load())?.modules.map((mod) => mod.path), ["app"]);
  calls.length = 0;
  await generate();
  assert.deepEqual(calls, []);
});

test("SummaryGenerator ignores legacy failures and blank cached text even with matching hashes", async (t) => {
  const { calls, generate, load } = await setupSummary(t);
  const { outputDir } = await generate();
  const cached = await load();
  assert.ok(cached);
  cached.modules[0].description = "(summary generation failed)";
  cached.modules[1].description = "   ";
  await writeFile(path.join(outputDir, "project-summary.json"), JSON.stringify(cached));
  calls.length = 0;
  await generate();
  assert.deepEqual(calls, ["app", "legacy", "architecture"]);
});

test("SummaryGenerator reuses unchanged modules unless forced and records key symbols", async () => {
  const env = await createTestProjectEnvironment({
    "src/refund.ts": "export class RefundService {\n  refundOrder(): boolean { return true; }\n}\n",
  });
  const prompts: string[] = [];
  const llmClient = {
    isConfigured: () => true,
    complete: async (options: LlmCompletionOptions) => {
      prompts.push(options.messages.at(-1)?.content ?? "");
      return {
        content: prompts.length % 2 === 0 ? "Project architecture." : "Refund module.",
        usage: { completionTokens: 2, promptTokens: 3 },
      };
    },
  };
  const generator = new SummaryGenerator(
    env.store,
    llmClient as never,
    { debug() {}, info() {}, warn() {} } as never,
  );

  try {
    const indexResult = await env.indexCoordinator.indexProject(env.projectRootPath, "full");
    const first = await generator.generateProjectSummary(env.projectRootPath, indexResult.projectId);
    const firstCallCount = prompts.length;
    const firstSummary = await generator.loadSummary(env.projectRootPath);

    assert.equal(first.regeneratedModules, 1);
    assert.equal(first.cachedModules, 0);
    assert.ok(firstSummary?.modules[0]?.keySymbols.includes("RefundService"));
    assert.match(prompts[0] ?? "", /Key symbols \([1-9][0-9]*\):/);

    const cached = await generator.generateProjectSummary(env.projectRootPath, indexResult.projectId);
    assert.equal(cached.regeneratedModules, 0);
    assert.equal(cached.cachedModules, 1);
    assert.equal(prompts.length, firstCallCount);

    const forced = await generator.generateProjectSummary(env.projectRootPath, indexResult.projectId, { force: true });
    assert.equal(forced.regeneratedModules, 1);
    assert.equal(forced.cachedModules, 0);
    assert.equal(forced.forced, true);
    assert.equal(prompts.length, firstCallCount + 2);
  } finally {
    await env.cleanup();
  }
});
