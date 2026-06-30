/**
 * Session event taxonomy.
 *
 * These event `type` strings are deliberately 1:1 with the Claude Managed Agents
 * session event model (platform.claude.com/docs/en/managed-agents/events-and-streaming):
 *   session.status_running / session.status_idle (with stop_reason.type "requires_action")
 *   agent.message / agent.tool_use / agent.tool_result
 *   agent.mcp_tool_use / agent.mcp_tool_result
 *   agent.custom_tool_use / agent.custom_tool_result
 *   span.model_request_start / span.model_request_end (carries model_usage)
 *   session.thread_created / agent.thread_message_sent / agent.thread_message_received
 *   span.outcome_evaluation_start / span.outcome_evaluation_end
 *
 * A few UI-affordance events (prefixed memory.* / vault.* / dream.* / primitive.* /
 * run.*) are emitted alongside so the console panels can render live. They are
 * clearly additive and labelled as such in the UI.
 *
 * This is a self-hosted re-implementation of that event surface running on
 * OpenRouter inference -- NOT the hosted api.anthropic.com runtime. The hosted
 * harness owns vaults/dreams/outcomes as managed infrastructure; here those are
 * reproduced faithfully in application code so the contract is identical.
 */

export type ThreadId = "main" | "investigator";

export type StopReason =
  | { type: "requires_action"; event_ids: string[] }
  | { type: "end_turn" }
  | { type: "retries_exhausted" };

export type EvaluatedPermission = "allow" | "ask";

export interface ModelUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
}

export interface MemoryFile {
  path: string; // e.g. /mnt/memory/incidents/INC-3911.md
  bytes: number;
  summary: string;
  origin: "prior-session" | "this-session" | "dream";
  content: string;
}

export interface RubricCriterion {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface PendingAction {
  tool_use_id: string;
  server: string; // mcp server name
  tool: string; // tool name
  input: Record<string, unknown>;
  rationale: string;
}

export type AgentEvent =
  | { type: "session.status_running"; id: string; ts: number; session_id: string }
  | {
      type: "session.status_idle";
      id: string;
      ts: number;
      stop_reason: StopReason;
      pending_action?: PendingAction;
    }
  | { type: "agent.message"; id: string; ts: number; thread: ThreadId; agent_name: string; text: string }
  | { type: "agent.thinking"; id: string; ts: number; thread: ThreadId; agent_name: string; text: string }
  | {
      type: "agent.tool_use";
      id: string;
      ts: number;
      thread: ThreadId;
      tool: string;
      input: Record<string, unknown>;
      tool_use_id: string;
      evaluated_permission: EvaluatedPermission;
    }
  | { type: "agent.tool_result"; id: string; ts: number; thread: ThreadId; tool_use_id: string; output: string; is_error: boolean }
  | {
      type: "agent.mcp_tool_use";
      id: string;
      ts: number;
      thread: ThreadId;
      server: string;
      tool: string;
      input: Record<string, unknown>;
      tool_use_id: string;
      evaluated_permission: EvaluatedPermission;
    }
  | { type: "agent.mcp_tool_result"; id: string; ts: number; thread: ThreadId; tool_use_id: string; output: string; is_error: boolean }
  | {
      type: "agent.custom_tool_use";
      id: string;
      ts: number;
      thread: ThreadId;
      tool: string;
      input: Record<string, unknown>;
      tool_use_id: string;
    }
  | { type: "agent.custom_tool_result"; id: string; ts: number; thread: ThreadId; tool_use_id: string; output: string }
  | { type: "span.model_request_start"; id: string; ts: number; thread: ThreadId; model: string }
  | { type: "span.model_request_end"; id: string; ts: number; thread: ThreadId; model: string; model_usage: ModelUsage; source: "openrouter" | "replay" }
  | { type: "session.thread_created"; id: string; ts: number; thread: ThreadId; agent_name: string; parent_thread: ThreadId }
  | { type: "session.thread_status_idle"; id: string; ts: number; thread: ThreadId; agent_name: string }
  | { type: "agent.thread_message_sent"; id: string; ts: number; from_thread: ThreadId; to_thread: ThreadId; text: string }
  | { type: "agent.thread_message_received"; id: string; ts: number; from_thread: ThreadId; to_thread: ThreadId; text: string }
  | { type: "span.outcome_evaluation_start"; id: string; ts: number; outcome_id: string; iteration: number; description: string }
  | {
      type: "span.outcome_evaluation_end";
      id: string;
      ts: number;
      outcome_id: string;
      iteration: number;
      result: "satisfied" | "needs_revision" | "max_iterations_reached" | "failed";
      criteria: RubricCriterion[];
      explanation: string;
    }
  // ---- additive console-affordance events ----
  | { type: "primitive.fired"; id: string; ts: number; primitive: PrimitiveKey; note: string }
  | { type: "memory.updated"; id: string; ts: number; store: string; files: MemoryFile[] }
  | { type: "vault.access"; id: string; ts: number; credential: string; server: string; sealed: true; note: string }
  | { type: "mcp.log"; id: string; ts: number; server: string; line: McpLogLine }
  | { type: "user.tool_confirmation"; id: string; ts: number; tool_use_id: string; result: "allow" | "deny"; note: string }
  | { type: "dream.start"; id: string; ts: number; input_store: string; sessions: number }
  | { type: "dream.end"; id: string; ts: number; output_store: string; merged: number; deduped: number; insight: string; files: MemoryFile[] }
  | { type: "run.complete"; id: string; ts: number; status: "paused" | "done"; resume_token?: string; summary?: string };

export interface McpLogLine {
  ts: number;
  tool: string;
  status: "ok" | "rate_limited" | "unauthorized" | "error";
  latency_ms: number;
  auth: "bearer:sealed" | "missing";
  note: string;
}

export type PrimitiveKey =
  | "coordinator"
  | "delegate"
  | "memory"
  | "builtin_tools"
  | "custom_tool"
  | "mcp_server"
  | "session_events"
  | "requires_action"
  | "outcome_grader"
  | "vault"
  | "dream";

export type Emit = (e: AgentEvent) => void;

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;
export type AgentEventInput = DistributiveOmit<AgentEvent, "id" | "ts">;

let _seq = 0;
export function evt(e: AgentEventInput): AgentEvent {
  _seq += 1;
  return { ...(e as object), id: `sevt_${Date.now().toString(36)}${_seq.toString(36)}`, ts: Date.now() } as AgentEvent;
}

// ---- provider contract ----
export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ToolSpec {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface CompletionResult {
  text: string;
  reasoning?: string;
  tool_calls: ToolCall[];
  finish_reason: "tool_calls" | "stop" | "length" | "content_filter" | "error";
  usage: ModelUsage;
  source: "openrouter" | "replay";
}

export interface InferenceProvider {
  readonly source: "openrouter" | "replay";
  complete(req: { model: string; messages: ChatMessage[]; tools: ToolSpec[]; thread: ThreadId }): Promise<CompletionResult>;
}
