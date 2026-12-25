import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";

import { z } from "zod";

import { AppError } from "../common/errors.js";
import type { SearchQualityCaseInput, SearchQualityEvaluation } from "../common/types.js";
import type { IndexCoordinator } from "../indexing/indexCoordinator.js";
import { normalizeAbsolutePath } from "../project/pathNormalizer.js";
import type { ProjectRouter, ProjectRoutingEvaluation } from "./projectRouter.js";
import type { SearchService } from "./searchService.js";

const SEARCH_FILTER_LANGUAGES = ["java", "javascript", "dotnet", "python", "markdown"] as const;
const SEARCH_MODES = ["auto", "lexical", "symbol", "semantic", "hybrid"] as const;

const evalCaseSchema = z.object({
  excludePathPrefix: z.string().min(1).optional(),
  expectedFiles: z.array(z.string().trim().min(1)).optional(),
  expectedTopFile: z.string().trim().min(1).optional(),
  languages: z.array(z.enum(SEARCH_FILTER_LANGUAGES)).min(1).optional(),
  mode: z.enum(SEARCH_MODES).default("auto"),
  name: z.string().min(1),
  pathContains: z.string().min(1).optional(),
  pathPrefix: z.string().min(1).optional(),
  query: z.string().trim().min(1),
  topK: z.number().int().min(1).max(50).optional(),
}).refine((item) => Boolean(item.expectedTopFile || item.expectedFiles?.length), "Provide expectedFiles or expectedTopFile");

const routingCaseSchema = z.object({
  expectedDecision: z.enum(["single", "multiple", "abstain"]),
  expectedProjects: z.array(z.string().trim().refine(isAbsolute, "Expected an absolute path").transform(normalizeAbsolutePath)).max(3),
  name: z.string().trim().min(1),
  query: z.string().trim().min(1),
}).refine(({ expectedDecision, expectedProjects }) => {
  const count = new Set(expectedProjects).size;
  return count === expectedProjects.length && (
    expectedDecision === "abstain" ? count === 0 : expectedDecision === "single" ? count === 1 : count >= 2
  );
}, "Provide a distinct project set matching expectedDecision");

const minPassRateSchema = z.number().min(0).max(1).default(1);
const routingSchema = z.object({
  cases: z.array(routingCaseSchema).min(1),
  minPassRate: minPassRateSchema,
}).strict();

const evalFileSchema = z.object({
  minPassRate: minPassRateSchema,
  routing: routingSchema.optional(),
  suites: z.array(
    z.object({
      cases: z.array(evalCaseSchema).min(1),
      projectRootPath: z.string().min(1),
    }),
  ).default([]),
}).strict().refine((file) => file.suites.length > 0 || file.routing, "At least one file or routing case is required");

export interface EvalSuite {
  cases: SearchQualityCaseInput[];
  projectRootPath: string;
}

export interface EvalConfig {
  minPassRate: number;
  routing?: z.infer<typeof routingSchema>;
  suites: EvalSuite[];
}

export function parseEvalConfig(raw: string, sourcePath: string): EvalConfig {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (error) {
    throw new AppError("EVAL_FILE_INVALID", `Eval case file is not valid JSON: ${sourcePath} (${(error as Error).message})`, { statusCode: 400 });
  }

  const parsed = evalFileSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
    throw new AppError("EVAL_FILE_INVALID", `Eval case file failed validation: ${sourcePath} (${issues})`, { statusCode: 400 });
  }

  return parsed.data;
}

export async function loadEvalConfig(filePath: string): Promise<EvalConfig> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf-8");
  } catch (error) {
    throw new AppError("EVAL_FILE_NOT_FOUND", `Cannot read eval case file: ${filePath} (${(error as Error).message})`, { statusCode: 404 });
  }
  return parseEvalConfig(raw, filePath);
}

export interface EvalRunResult {
  evaluations: SearchQualityEvaluation[];
  routing?: ProjectRoutingEvaluation;
  overallPassRate: number;
  passed: boolean;
  report: string;
}

export function summarizeEvaluations(
  evaluations: SearchQualityEvaluation[],
  minPassRate: number,
  routing?: ProjectRoutingEvaluation,
  minRoutingPassRate = 1,
): EvalRunResult {
  const lines: string[] = [];
  let totalCases = 0;
  let totalPassed = 0;

  for (const evaluation of evaluations) {
    lines.push(`Project: ${evaluation.projectRootPath}`);
    for (const caseResult of evaluation.cases) {
      const status = caseResult.passed ? "PASS" : "FAIL";
      const rank = caseResult.firstRelevantRank !== undefined ? ` rank=${caseResult.firstRelevantRank}` : "";
      lines.push(`  [${status}] ${caseResult.name} (mode=${caseResult.mode}${rank})`);
      if (!caseResult.passed) {
        for (const reason of caseResult.reasons) {
          lines.push(`         - ${reason}`);
        }
        lines.push(`         - top files: ${caseResult.actualFiles.slice(0, 5).join(", ") || "(none)"}`);
      }
    }
    const { summary } = evaluation;
    lines.push(
      `  Summary: ${summary.passed}/${summary.total} passed`
      + ` | passRate=${summary.passRate.toFixed(2)}`
      + ` | top1=${summary.top1Recall.toFixed(2)}`
      + ` | top5=${summary.top5Recall.toFixed(2)}`
      + ` | MRR=${summary.meanReciprocalRank.toFixed(2)}`,
    );
    lines.push("");
    totalCases += summary.total;
    totalPassed += summary.passed;
  }

  const filesPassed = totalCases === 0 || totalPassed / totalCases >= minPassRate;
  if (totalCases > 0) {
    lines.push(`Files: ${totalPassed}/${totalCases} passed (required>=${minPassRate}) → ${filesPassed ? "PASS" : "FAIL"}`);
  }
  if (routing) {
    for (const item of routing.cases) {
      lines.push(`  [${item.passed ? "PASS" : "FAIL"}] ${item.name} (decision=${item.actualDecision})`);
      if (!item.passed) {
        lines.push(`         - expected: ${item.expectedDecision} ${JSON.stringify(item.expectedProjects)}`);
        lines.push(`         - actual: ${item.actualDecision} ${JSON.stringify(item.actualProjects)}`);
        lines.push(`         - candidates: ${JSON.stringify(item.candidateProjects)}`);
      }
    }
    const stats = routing.summary;
    lines.push(`Routing: ${stats.passed}/${stats.total} passed (passRate=${stats.passRate.toFixed(2)}, required>=${minRoutingPassRate})`
      + ` | decision=${stats.decisionAccuracy} | top1=${stats.top1Accuracy} | recall@3=${stats.recallAt3} | MRR=${stats.meanReciprocalRank}`);
    totalCases += stats.total;
    totalPassed += stats.passed;
  }
  const overallPassRate = totalCases ? totalPassed / totalCases : 0;
  const passed = totalCases > 0 && filesPassed && (!routing || routing.summary.passRate >= minRoutingPassRate);
  lines.push(`Overall: ${totalPassed}/${totalCases} passed (passRate=${overallPassRate.toFixed(2)}) → ${passed ? "PASS" : "FAIL"}`);

  return { evaluations, routing, overallPassRate, passed, report: lines.join("\n") };
}

export async function runEval(
  config: EvalConfig,
  indexCoordinator: IndexCoordinator,
  searchService: SearchService,
  projectRouter?: Pick<ProjectRouter, "evaluate">,
): Promise<EvalRunResult> {
  if (config.routing && !projectRouter) {
    throw new AppError("EVAL_ROUTER_REQUIRED", "Project router required for routing cases");
  }
  const evaluations: SearchQualityEvaluation[] = [];
  for (const suite of config.suites) {
    const indexResult = await indexCoordinator.ensureFreshIndex(suite.projectRootPath);
    const evaluation = await searchService.evaluateSearchQuality(indexResult.projectRootPath, suite.cases);
    evaluations.push(evaluation);
  }
  const routing = config.routing ? await projectRouter!.evaluate(config.routing.cases) : undefined;
  return summarizeEvaluations(evaluations, config.minPassRate, routing, config.routing?.minPassRate);
}
