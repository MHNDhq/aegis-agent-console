/**
 * Agent definitions: the coordinator and its delegate (investigator) sub-agent,
 * mirroring a Managed Agents multiagent coordinator (multiagent.agents roster)
 * and the Claude Agent SDK's `agents` subagent option.
 *
 * Tool specs are OpenAI/OpenRouter function-calling shape (OpenRouter normalizes
 * to the OpenAI Chat API). MCP tools are namespaced `statuspage__<tool>` so the
 * harness can route them to the in-process MCP server; built-in tools are
 * read/grep/glob/write; custom tools are query_metrics and delegate.
 */

import type { ToolSpec, ThreadId } from "./types";

export interface AgentDef {
  name: string;
  thread: ThreadId;
  model: string;
  system: string;
  tools: ToolSpec[];
}

const COORD_MODEL = process.env.OPENROUTER_COORDINATOR_MODEL || "anthropic/claude-opus-4.8";
const DELEGATE_MODEL = process.env.OPENROUTER_DELEGATE_MODEL || "anthropic/claude-opus-4.8";

const fn = (name: string, description: string, parameters: Record<string, unknown>): ToolSpec => ({
  type: "function",
  function: { name, description, parameters },
});

export const COORDINATOR: AgentDef = {
  name: "triage-coordinator",
  thread: "main",
  model: COORD_MODEL,
  system: `You are the incident triage COORDINATOR for Northwind Payments (a payments SaaS).
A new incident INC-4042 has opened: elevated 5xx on /v1/charges, ~6% of checkouts failing.

You have a delegate (the "investigator") and a public status page.

Run this sequence, one step at a time:
1. delegate the investigation to the investigator (call "delegate" with a clear task).
2. When you have findings with a concrete root cause, publish ONE public status-page
   update via "statuspage__post_status_update" with severity "identified". This is
   customer-visible and will require human approval before it is sent.
3. Write the postmortem to /mnt/memory/incidents/INC-4042.md with the "write" tool.
   It MUST: state the root cause; cite a specific observed metric (e.g. p99 ms,
   pool used/max, or error %); reference any relevant prior postmortem; propose a
   mitigation; and stay at or under 120 words.
4. If a grader returns revision feedback, rewrite the file to satisfy it, then stop.

Be terse. Take exactly one action per turn.`,
  tools: [
    fn("delegate", "Delegate an investigation task to the investigator sub-agent. Returns the investigator's findings.", {
      type: "object",
      properties: { task: { type: "string", description: "what to investigate" } },
      required: ["task"],
      additionalProperties: false,
    }),
    fn("statuspage__post_status_update", "Publish a SENSITIVE, customer-visible status-page update. Requires human approval.", {
      type: "object",
      properties: {
        severity: { type: "string", enum: ["investigating", "identified", "monitoring", "resolved"] },
        message: { type: "string", description: "public-facing status text" },
      },
      required: ["severity", "message"],
      additionalProperties: false,
    }),
    fn("write", "Write a file. Only /mnt/memory/* is writable (the persistent memory store).", {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
        summary: { type: "string", description: "one-line summary for the memory index" },
      },
      required: ["path", "content"],
      additionalProperties: false,
    }),
    fn("read", "Read a file from /workspace or the memory mount /mnt/memory.", {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
      additionalProperties: false,
    }),
  ],
};

export const INVESTIGATOR: AgentDef = {
  name: "investigator",
  thread: "investigator",
  model: DELEGATE_MODEL,
  system: `You are the INVESTIGATOR sub-agent for Northwind Payments.
Find the root cause of incident INC-4042 (elevated 5xx on /v1/charges).

Tools: read / grep / glob over /workspace and the memory mount /mnt/memory/incidents,
plus query_metrics and statuspage__get_incidents. You may request several tools in
one turn.

Do this:
- Inspect the gateway config and recent logs under /workspace/northwind.
- Pull metrics for "payments-gateway" (and "ledger-db" if useful).
- CHECK MEMORY: glob /mnt/memory/incidents and read any prior postmortem that looks
  like the same failure class.
Then return a concise findings summary (no tools): the root cause, the single most
telling metric value, and the id of any relevant prior postmortem.`,
  tools: [
    fn("read", "Read a file.", { type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false }),
    fn("grep", "Regex search across files (optional path_glob to scope).", {
      type: "object",
      properties: { pattern: { type: "string" }, path_glob: { type: "string" } },
      required: ["pattern"],
      additionalProperties: false,
    }),
    fn("glob", "List files matching a glob.", { type: "object", properties: { pattern: { type: "string" } }, required: ["pattern"], additionalProperties: false }),
    fn("query_metrics", "Get latency/error/pool metrics for a service.", {
      type: "object",
      properties: { service: { type: "string" }, window: { type: "string" } },
      required: ["service"],
      additionalProperties: false,
    }),
    fn("statuspage__get_incidents", "List recent public incidents (read-only).", {
      type: "object",
      properties: { limit: { type: "integer" } },
      additionalProperties: false,
    }),
  ],
};

/** Tool name -> kind, for routing + event typing. */
export function toolKind(name: string): "builtin" | "custom" | "mcp" | "delegate" {
  if (name === "delegate") return "delegate";
  if (name.startsWith("statuspage__")) return "mcp";
  if (name === "query_metrics") return "custom";
  if (["read", "grep", "glob", "write"].includes(name)) return "builtin";
  return "custom";
}
