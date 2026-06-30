/**
 * `statuspage` -- a small CUSTOM MCP server, mirroring the shape of the Claude
 * Agent SDK's createSdkMcpServer({ name, version, tools }) in-process server and
 * the Managed Agents mcp_toolset contract.
 *
 * "Beyond toy" (the three things the posting asks for):
 *   - AUTH:    every tools/call requires a bearer token (injected from the vault
 *              at egress; the model never sees it). Missing/blank -> -32001.
 *   - RATE LIMIT: a token-bucket limiter (capacity 3, refill 1/2s). On empty
 *              bucket the write tool returns -32029 rate_limited.
 *   - OBSERVABILITY: every call emits a structured log line (tool, status,
 *              latency_ms, auth, note) surfaced in the console's MCP panel.
 *
 * It speaks the MCP method surface faithfully: `tools/list` and `tools/call`,
 * JSON-RPC 2.0 envelopes. State (posted updates) persists for the server's
 * lifetime so post_status_update has a real, observable effect.
 */

import type { McpLogLine } from "../types";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number | string;
  method: "tools/list" | "tools/call";
  params?: { name?: string; arguments?: Record<string, unknown>; _meta?: { authorization?: string } };
}

export interface McpToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string;
  result?: { tools?: unknown[] } | McpToolResult;
  error?: { code: number; message: string };
}

interface TokenBucket {
  tokens: number;
  capacity: number;
  refillMs: number;
  last: number;
}

export interface StatuspageState {
  posted: Array<{ at: number; severity: string; message: string }>;
  bucket: TokenBucket;
}

export function freshStatuspageState(): StatuspageState {
  return { posted: [], bucket: { tokens: 3, capacity: 3, refillMs: 2000, last: Date.now() } };
}

const TOOLS = [
  {
    name: "get_incidents",
    description: "List recent public incidents from the status page (read-only).",
    inputSchema: {
      type: "object",
      properties: { limit: { type: "integer", description: "max items", default: 5 } },
    },
  },
  {
    name: "post_status_update",
    description:
      "Publish a public status-page update. SENSITIVE, customer-visible, hard to reverse -- gate behind human confirmation.",
    inputSchema: {
      type: "object",
      properties: {
        severity: { type: "string", enum: ["investigating", "identified", "monitoring", "resolved"] },
        message: { type: "string", description: "public-facing status text" },
      },
      required: ["severity", "message"],
    },
  },
];

const RECENT_INCIDENTS = [
  { id: "SP-7781", at: "2026-05-02", title: "Elevated payment latency", state: "resolved" },
  { id: "SP-7780", at: "2026-03-18", title: "Fraud service degraded", state: "resolved" },
];

export class StatuspageMcpServer {
  readonly name = "statuspage";
  readonly version = "1.2.0";
  private state: StatuspageState;
  private logs: McpLogLine[] = [];

  constructor(state?: StatuspageState) {
    this.state = state ?? freshStatuspageState();
  }

  serialize(): StatuspageState {
    return this.state;
  }
  drainLogs(): McpLogLine[] {
    const l = this.logs;
    this.logs = [];
    return l;
  }

  listTools() {
    return TOOLS;
  }

  private refill() {
    const b = this.state.bucket;
    const now = Date.now();
    const gained = Math.floor((now - b.last) / b.refillMs);
    if (gained > 0) {
      b.tokens = Math.min(b.capacity, b.tokens + gained);
      b.last = now;
    }
  }

  handle(req: JsonRpcRequest): JsonRpcResponse {
    if (req.method === "tools/list") {
      return { jsonrpc: "2.0", id: req.id, result: { tools: TOOLS } };
    }
    // tools/call
    const started = Date.now();
    const name = req.params?.name ?? "";
    const args = req.params?.arguments ?? {};
    const auth = req.params?._meta?.authorization;

    const log = (status: McpLogLine["status"], note: string): void => {
      this.logs.push({
        ts: Date.now(),
        tool: name,
        status,
        latency_ms: Math.max(1, Date.now() - started),
        auth: auth ? "bearer:sealed" : "missing",
        note,
      });
    };

    // ---- AUTH gate ----
    if (!auth) {
      log("unauthorized", "missing bearer; vault did not inject a credential");
      return { jsonrpc: "2.0", id: req.id, error: { code: -32001, message: "unauthorized: bearer token required" } };
    }

    if (name === "get_incidents") {
      const limit = typeof args.limit === "number" ? args.limit : 5;
      const items = [...this.state.posted.map((p, i) => ({ id: `SP-LIVE-${i}`, at: new Date(p.at).toISOString().slice(0, 10), title: p.message.slice(0, 48), state: p.severity })), ...RECENT_INCIDENTS].slice(0, limit);
      log("ok", `returned ${items.length} incidents`);
      return { jsonrpc: "2.0", id: req.id, result: { content: [{ type: "text", text: JSON.stringify(items, null, 2) }] } };
    }

    if (name === "post_status_update") {
      // ---- RATE LIMIT gate (writes only) ----
      this.refill();
      if (this.state.bucket.tokens <= 0) {
        log("rate_limited", "token bucket empty (capacity 3, refill 1/2s)");
        return { jsonrpc: "2.0", id: req.id, error: { code: -32029, message: "rate_limited: retry after refill" } };
      }
      this.state.bucket.tokens -= 1;
      const severity = String(args.severity ?? "investigating");
      const message = String(args.message ?? "");
      this.state.posted.push({ at: Date.now(), severity, message });
      log("ok", `published "${severity}" update (${message.length} chars); bucket=${this.state.bucket.tokens}/${this.state.bucket.capacity}`);
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: { content: [{ type: "text", text: `Published status update [${severity}]: ${message}` }] },
      };
    }

    log("error", `unknown tool ${name}`);
    return { jsonrpc: "2.0", id: req.id, error: { code: -32601, message: `method not found: ${name}` } };
  }
}
