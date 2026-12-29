import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { json, type Express, type Request } from "express";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { createMcpServer } from "../../server/mcpServer.js";
import type { ToolRegistryDependencies } from "../../server/toolRegistry.js";

async function loadToken(dataDir: string): Promise<string> {
  const file = path.join(dataDir, "mcp.token");
  try {
    await writeFile(file, randomBytes(32).toString("hex") + "\n", { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const token = (await readFile(file, "utf8")).trim();
  if (!/^[a-f0-9]{64}$/.test(token) || (process.platform !== "win32" && ((await stat(file)).mode & 0o077))) {
    throw new Error("Invalid MCP token or permissions, expected a private 0600 file at " + file);
  }
  return token;
}

function validOrigin(req: Request): boolean {
  const { host, origin } = req.headers;
  const port = req.socket.localPort;
  return (host === "127.0.0.1:" + port || host === "localhost:" + port)
    && (origin === undefined || origin === "http://" + host);
}

export async function registerMcpRoutes(app: Express, dependencies: ToolRegistryDependencies): Promise<void> {
  const expected = Buffer.from("Bearer " + await loadToken(dependencies.settings.dataDir));
  const parseJson = json({ limit: "1mb" });
  app.all("/mcp", (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (!validOrigin(req)) {
      res.sendStatus(403);
      return;
    }
    const authorization = Buffer.from(req.headers.authorization ?? "");
    if (authorization.length !== expected.length || !timingSafeEqual(authorization, expected)) {
      res.setHeader("WWW-Authenticate", "Bearer");
      res.sendStatus(401);
      return;
    }
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      res.sendStatus(405);
      return;
    }
    if (!req.is("application/json")) {
      res.sendStatus(415);
      return;
    }
    parseJson(req, res, (error) => {
      if (error) {
        res.status(error.status === 413 ? 413 : 400).json({
          jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON body" },
        });
        return;
      }
      next();
    });
  });

  app.post("/mcp", async (req, res) => {
    const message = req.body;
    if (Array.isArray(message)) {
      res.status(400).json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Batch requests are unsupported" } });
      return;
    }
    // The daemon's cwd is unrelated to the requesting workspace.
    const root = message?.params?.arguments?.projectRootPath;
    if (message?.method === "tools/call" && typeof root === "string" && !path.isAbsolute(root)) {
      res.json({ jsonrpc: "2.0", id: message.id ?? null, error: { code: -32602, message: "projectRootPath must be absolute" } });
      return;
    }

    // The SDK binds one transport to one server. Only the underlying services are shared.
    const server = createMcpServer(dependencies);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    const timeout = setTimeout(() => res.destroy(), 300_000);
    timeout.unref();
    res.once("close", () => {
      clearTimeout(timeout);
      void server.close().catch(() => dependencies.logger.warn("MCP request cleanup failed"));
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, message);
    } catch {
      dependencies.logger.error("MCP HTTP request failed");
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "Internal error" } });
      } else {
        res.end();
      }
    }
  });
}
