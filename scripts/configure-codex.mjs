#!/usr/bin/env node

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { isDeepStrictEqual } from "node:util";
import TOML from "@iarna/toml";

const SECTION_NAME = "sandbox_workspace_write";

function usage() {
  console.log(`Usage: ace-mcp-configure-codex [options]

Configure Codex for stdio SQLite access (default) or the shared local MCP service.

Options:
  --http             Switch ace-mcp to the running Web service using its private token
  --port <number>    Local HTTP port (default: 8787)
  --config <path>    Codex config file (default: $CODEX_HOME/config.toml or ~/.codex/config.toml)
  --data-dir <path>  ace-mcp data root (default: ~/.ace-mcp)
  -h, --help         Show this help`);
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--http") {
      options.http = true;
      continue;
    }
    if (arg === "--port") {
      const port = Number(argv[++index]);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid --port");
      options.port = port;
      continue;
    }
    if (arg === "-h" || arg === "--help") {
      options.help = true;
      continue;
    }
    if (arg === "--config" || arg === "--data-dir") {
      const value = argv[index + 1];
      if (!value) throw new Error(`${arg} requires a path`);
      options[arg === "--config" ? "configPath" : "dataDir"] = path.resolve(value);
      index += 1;
      continue;
    }
    throw new Error(`unknown option: ${arg}`);
  }
  if (options.port && !options.http) throw new Error("--port requires --http");
  return options;
}

function parseConfig(text, configPath) {
  if (!text.trim()) return {};
  try {
    return TOML.parse(text);
  } catch (error) {
    throw new Error(`Cannot update invalid TOML at ${configPath}: ${error.message}`);
  }
}

function formatRoots(roots) {
  return `[${roots.map((root) => JSON.stringify(root)).join(", ")}]`;
}

function findArrayEnd(text, start, limit) {
  let quote = null;
  let escaped = false;
  let depth = 0;
  for (let index = start; index < limit; index += 1) {
    const char = text[index];
    if (quote) {
      if (quote === '"' && escaped) {
        escaped = false;
      } else if (quote === '"' && char === "\\") {
        escaped = true;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "[") {
      depth += 1;
    } else if (char === "]") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  throw new Error("Cannot locate the end of the TOML array");
}

function mergeWritableRoot(text, roots) {
  const sectionPattern = /^\s*\[sandbox_workspace_write\]\s*(?:#.*)?$/m;
  const sectionMatch = sectionPattern.exec(text);
  const assignment = `writable_roots = ${formatRoots(roots)}`;

  if (!sectionMatch) {
    const prefix = text.length === 0 ? "" : text.endsWith("\n") ? "\n" : "\n\n";
    return `${text}${prefix}[${SECTION_NAME}]\n${assignment}\n`;
  }

  const sectionBodyStart = sectionMatch.index + sectionMatch[0].length;
  const nextSectionMatch = /^\s*\[[^\n]+\]\s*(?:#.*)?$/m.exec(text.slice(sectionBodyStart));
  const sectionEnd = nextSectionMatch ? sectionBodyStart + nextSectionMatch.index : text.length;
  const sectionBody = text.slice(sectionBodyStart, sectionEnd);
  const rootMatch = /^([ \t]*)writable_roots[ \t]*=/m.exec(sectionBody);

  if (!rootMatch) {
    const insertion = `${sectionBody.endsWith("\n") || sectionBody.length === 0 ? "" : "\n"}${assignment}\n`;
    return `${text.slice(0, sectionEnd)}${insertion}${text.slice(sectionEnd)}`;
  }

  const assignmentStart = sectionBodyStart + rootMatch.index;
  const equalsOffset = rootMatch[0].lastIndexOf("=");
  const valueSearchStart = assignmentStart + equalsOffset + 1;
  const arrayStart = text.indexOf("[", valueSearchStart);
  if (arrayStart < 0 || arrayStart >= sectionEnd) {
    throw new Error("sandbox_workspace_write.writable_roots must be a TOML array");
  }
  const arrayEnd = findArrayEnd(text, arrayStart, sectionEnd);
  const replacement = `${rootMatch[1]}${assignment}`;
  return `${text.slice(0, assignmentStart)}${replacement}${text.slice(arrayEnd)}`;
}

function samePath(left, right) {
  return left === right || path.resolve(left) === path.resolve(right);
}

function mergeHttpServer(text, config, dataDir, port) {
  const token = readFileSync(path.join(dataDir, "data/mcp.token"), "utf8").trim();
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error("Invalid local MCP token");
  const url = "http://127.0.0.1:" + port + "/mcp";
  const current = config.mcp_servers?.["ace-mcp"] ?? {};
  if (current.env || current.env_vars || current.cwd || current.bearer_token_env_var || current.env_http_headers
      || current.http_headers_helper || Object.keys(current.http_headers ?? {}).some(key => key !== "Authorization")) {
    throw new Error("Custom ace-mcp transport settings require manual migration");
  }
  const expected = { ...current, url, http_headers: { Authorization: "Bearer " + token } };
  delete expected.command;
  delete expected.args;
  if (isDeepStrictEqual(current, expected)) return text;

  // Edit only the transport assignments. Re-parsing below protects unrelated TOML and tool policies.
  const section = /^[ \t]*\[mcp_servers\.(?:ace-mcp|"ace-mcp"|'ace-mcp')\][ \t]*(?:#.*)?$/m.exec(text);
  const start = section ? section.index + section[0].length : text.length;
  const next = /^[ \t]*\[[\w"']/m.exec(text.slice(start));
  const end = next ? start + next.index : text.length;
  let body = text.slice(start, end);
  const args = /^[ \t]*args[ \t]*=[ \t]*\[/m.exec(body);
  if (args) {
    const after = findArrayEnd(body, args.index + args[0].length - 1, body.length);
    body = body.slice(0, args.index) + body.slice(after).replace(/^[ \t]*\r?\n/, "");
  }
  body = body.replace(/^[ \t]*(?:command|url|http_headers)[ \t]*=.*(?:\r?\n|$)/gm, "");
  const header = section ? "" : "\n[mcp_servers.ace-mcp]";
  const assignments = '\nurl = "' + url + '"\nhttp_headers = { Authorization = "Bearer ' + token + '" }\n';
  const result = text.slice(0, start) + header + assignments + body.replace(/^\r?\n/, "") + text.slice(end);
  config.mcp_servers ??= {};
  config.mcp_servers["ace-mcp"] = expected;
  let updated;
  try {
    updated = TOML.parse(result);
  } catch {
    throw new Error("Cannot safely update ace-mcp transport in this TOML layout");
  }
  if (!isDeepStrictEqual(config, updated)) throw new Error("Refusing changes outside the ace-mcp transport");
  return result;
}

export function configureCodex({ configPath, dataDir, http, port = 8787 }) {
  const existingText = existsSync(configPath) ? readFileSync(configPath, "utf8") : "";
  const config = parseConfig(existingText, configPath);
  const currentRoots = config[SECTION_NAME]?.writable_roots ?? [];
  if (!Array.isArray(currentRoots) || currentRoots.some((root) => typeof root !== "string")) {
    throw new Error(`${SECTION_NAME}.writable_roots must be an array of paths`);
  }
  const nextText = http ? mergeHttpServer(existingText, config, dataDir, port)
    : currentRoots.some((root) => samePath(root, dataDir)) ? existingText
    : mergeWritableRoot(existingText, [...currentRoots, dataDir]);
  if (nextText === existingText) {
    if (http) chmodSync(configPath, 0o600);
    return { changed: false, configPath, dataDir };
  }
  parseConfig(nextText, configPath);

  const configDir = path.dirname(configPath);
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const tempPath = path.join(configDir, `.config.toml.ace-mcp-${process.pid}-${Date.now()}`);
  const mode = !http && existsSync(configPath) ? statSync(configPath).mode & 0o777 : 0o600;
  if (http && existingText) {
    const backup = configPath + ".bak-ace-mcp-" + Date.now();
    writeFileSync(backup, existingText, { mode: 0o600, flag: "wx" });
    console.log("[ace-mcp] Backup: " + backup);
  }
  try {
    writeFileSync(tempPath, nextText, { mode });
    renameSync(tempPath, configPath);
    chmodSync(configPath, mode);
  } finally {
    if (existsSync(tempPath)) unlinkSync(tempPath);
  }
  return { changed: true, configPath, dataDir };
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    usage();
    return;
  }
  const codexHome = process.env.CODEX_HOME
    ? path.resolve(process.env.CODEX_HOME)
    : path.join(os.homedir(), ".codex");
  const configPath = options.configPath ?? path.join(codexHome, "config.toml");
  const dataDir = options.dataDir ?? path.join(os.homedir(), ".ace-mcp");
  const result = configureCodex({ configPath, dataDir: path.resolve(dataDir), http: options.http, port: options.port });
  if (options.http) {
    console.log("[ace-mcp] Shared HTTP configured at http://127.0.0.1:" + (options.port ?? 8787) + "/mcp");
    return;
  }
  if (result.changed) {
    console.log(`[ace-mcp] Added ${result.dataDir} to sandbox_workspace_write.writable_roots in ${result.configPath}.`);
    console.log("[ace-mcp] Restart Codex so new MCP processes receive the updated sandbox permissions.");
  } else {
    console.log(`[ace-mcp] Codex writable root already configured: ${result.dataDir}`);
  }
}

try {
  main();
} catch (error) {
  console.error(`[ace-mcp] ERROR: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
