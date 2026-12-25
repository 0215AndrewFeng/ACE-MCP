import test from "node:test";
import assert from "node:assert/strict";

import { AppError } from "../common/errors.js";
import type { SearchQualityEvaluation } from "../common/types.js";
import { parseEvalConfig, runEval, summarizeEvaluations } from "./evalRunner.js";
import type { ProjectRoutingCaseInput } from "./projectRouter.js";

function evaluation(passed: number, total: number): SearchQualityEvaluation {
  return {
    cases: [
      {
        actualFiles: passed > 0 ? ["src/a.ts"] : ["src/b.ts"],
        expectedFiles: ["src/a.ts"],
        firstRelevantRank: passed > 0 ? 1 : undefined,
        mode: "auto",
        name: "case",
        passed: passed > 0,
        query: "refund",
        reasons: passed > 0 ? [] : ["Missing expected file: src/a.ts"],
        topFile: passed > 0 ? "src/a.ts" : "src/b.ts",
      },
    ],
    projectRootPath: "/tmp/project",
    summary: {
      failed: total - passed,
      meanReciprocalRank: passed > 0 ? 1 : 0,
      passRate: total === 0 ? 1 : passed / total,
      passed,
      top1Recall: passed > 0 ? 1 : 0,
      top5Recall: passed > 0 ? 1 : 0,
      total,
    },
  };
}

test("parseEvalConfig validates suites and applies defaults", () => {
  const parsed = parseEvalConfig(JSON.stringify({
    suites: [
      {
        cases: [{ expectedFiles: ["src/a.ts"], name: "case", query: "refund" }],
        projectRootPath: "/tmp/project",
      },
    ],
  }), "cases.json");

  assert.equal(parsed.minPassRate, 1);
  assert.equal(parsed.suites[0].cases[0].mode, "auto");
});

test("parseEvalConfig wraps invalid JSON and schema errors as AppError", () => {
  assert.throws(() => parseEvalConfig("{bad", "cases.json"), (error) => error instanceof AppError && error.code === "EVAL_FILE_INVALID");
  assert.throws(() => parseEvalConfig(JSON.stringify({ suites: [] }), "cases.json"), /failed validation/);
});

const route = { name: "route", query: "refund", expectedDecision: "single", expectedProjects: ["/tmp/project"] };

test("eval rejects missing assertions, ambiguous routing expectations and empty suites", () => {
  const parse = (value: unknown) => parseEvalConfig(JSON.stringify(value), "cases.json");
  assert.throws(() => parse({ suites: [{ projectRootPath: "/tmp/project", cases: [{ name: "nothing", query: "refund" }] }] }), /failed validation/);
  for (const invalid of [
    { ...route, expectedDecision: "abstain" },
    { ...route, expectedDecision: "multiple" },
    { ...route, expectedDecision: "multiple", expectedProjects: ["/tmp/a", "/tmp/a/"] },
    { ...route, expectedProjects: [] },
    { ...route, expectedProjects: ["relative"] },
    { ...route, expectedDecision: "invalid" },
  ]) {
    assert.throws(() => parse({ routing: { cases: [invalid] } }), /failed validation/);
  }
  assert.throws(() => parse({ routing: { cases: [] } }), /failed validation/);
});

test("routing failure cannot be masked by passing file cases or decision accuracy", async () => {
  const config = parseEvalConfig(JSON.stringify({
    minPassRate: 0.9,
    suites: [{ cases: [{ name: "case", query: "refund", expectedTopFile: "a.ts" }], projectRootPath: "/tmp/project" }],
    routing: { cases: [route] },
  }), "cases.json");
  const result = await runEval(config, {
    ensureFreshIndex: async () => ({ projectRootPath: "/tmp/project" }),
  } as never, { evaluateSearchQuality: async () => evaluation(100, 100) } as never, {
    async evaluate(cases: ProjectRoutingCaseInput[]) {
      return {
        cases: [{ ...cases[0], actualDecision: "single", actualProjects: ["/tmp/other"], candidateProjects: ["/tmp/other"], passed: false }],
        summary: { passed: 0, total: 1, passRate: 0, decisionAccuracy: 1, top1Accuracy: 0, recallAt3: 0, meanReciprocalRank: 0 },
      };
    },
  });
  assert.equal(result.passed, false);
  assert.match(result.report, /Routing: 0\/1/);
  assert.match(result.report, /\[FAIL\] route/);
  assert.match(result.report, /\/tmp\/other/);
  assert.match(result.report, /Overall: .*FAIL/);
});

test("routing-only evaluation supports abstention and its own minimum pass rate", async () => {
  const config = parseEvalConfig(JSON.stringify({
    routing: { minPassRate: 0.5, cases: [route, { ...route, name: "weak", expectedDecision: "abstain", expectedProjects: [] }] },
  }), "cases.json");
  await assert.rejects(runEval(config, {} as never, {} as never), /router/i);
  const result = await runEval(config, {} as never, {} as never, {
    async evaluate(cases) {
      return {
        cases: cases.map((input) => ({ ...input, actualDecision: "abstain", actualProjects: [], candidateProjects: [], passed: input.name === "weak" })),
        summary: { passed: 1, total: 2, passRate: 0.5, decisionAccuracy: 0.5, top1Accuracy: 0, recallAt3: 0, meanReciprocalRank: 0 },
      };
    },
  });
  assert.equal(result.passed, true);
  assert.equal(result.overallPassRate, 0.5);
  assert.match(result.report, /\[PASS\] weak/);
});

test("summarizeEvaluations reports overall pass rate and failure details", () => {
  const summary = summarizeEvaluations([evaluation(0, 1)], 1);

  assert.equal(summary.passed, false);
  assert.equal(summary.overallPassRate, 0);
  assert.match(summary.report, /\[FAIL\] case/);
  assert.match(summary.report, /Overall: 0\/1 passed/);
});

test("runEval indexes each suite before evaluating search quality", async () => {
  const calls: string[] = [];
  const result = await runEval({
    minPassRate: 1,
    suites: [{ cases: [{ name: "case", query: "refund" }], projectRootPath: "/tmp/project" }],
  }, {
    async ensureFreshIndex(projectRootPath: string) {
      calls.push(`index:${projectRootPath}`);
      return { projectRootPath };
    },
  } as never, {
    async evaluateSearchQuality(projectRootPath: string) {
      calls.push(`eval:${projectRootPath}`);
      return evaluation(1, 1);
    },
  } as never);

  assert.deepEqual(calls, ["index:/tmp/project", "eval:/tmp/project"]);
  assert.equal(result.passed, true);
});
