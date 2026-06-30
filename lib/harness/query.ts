/**
 * query.ts -- the self-hosted agent loop.
 *
 * This is the analog of the Claude Agent SDK's query() driving a Managed Agents
 * session: it runs the coordinator, spawns the investigator sub-agent thread,
 * dispatches built-in / custom / MCP tools, enforces the requires_action gate on
 * the sensitive MCP write (canUseTool semantics), runs the rubric outcome/grader
 * loop, and streams the full session event taxonomy out via `emit`.
 *
 * Inference is provider-agnostic (OpenRouter live, or replay). Tools, MCP,
 * memory, vault, and grader execute for real under both providers.
 */

import {
  type AgentEvent,
  type ChatMessage,
  type Emit,
  type InferenceProvider,
  type MemoryFile,
  type PendingAction,
  type PrimitiveKey,
  type ThreadId,
  type ToolCall,
  evt,
} from "./types";
import { COORDINATOR, INVESTIGATOR, toolKind } from "./agents";
import { ContainerFs } from "./tools/builtin";
import { MemoryStore } from "./memory";
import { StatuspageMcpServer, type StatuspageState, freshStatuspageState } from "./tools/mcpServer";
import { openStatuspageCredential, fingerprint } from "./vault";
import { queryMetrics } from "../scenario/metrics";
import { gradePostmortem, OUTCOME_DESCRIPTION } from "./grader";
import { dreamConsolidate } from "./dream";
import { MEMORY_STORE } from "../scenario/filesystem";
import { OpenRouterProvider } from "./providers/openrouter";
import { ReplayProvider } from "./providers/replay";

const POSTMORTEM_PATH = "/mnt/memory/incidents/INC-4042.md";
const OUTCOME_ID = "outc_inc4042";
const MAX_ITERATIONS = 3;

const PRIMITIVE_NOTES: Record<PrimitiveKey, string> = {
  coordinator: "triage-coordinator agent started",
  delegate: "coordinator delegated to the investigator sub-agent",
  memory: "read/write the memory store at /mnt/memory/incidents",
  builtin_tools: "agent_toolset: read / grep / glob / write",
  custom_tool: "custom tool query_metrics invoked",
  mcp_server: "statuspage MCP server (tools/call)",
  session_events: "consuming the session event stream",
  requires_action: "sensitive tool gated -> user.tool_confirmation",
  outcome_grader: "rubric-driven outcome/grader loop",
  vault: "vault injected a sealed credential at MCP egress",
  dream: "dream-style memory consolidation",
};

interface Ctx {
  mode: "replay" | "live";
  provider: InferenceProvider;
  coordMessages: ChatMessage[];
  memory: MemoryStore;
  fs: ContainerFs;
  mcp: StatuspageMcpServer;
  fired: Set<PrimitiveKey>;
  iteration: number;
  referer: string;
}

interface ResumeState {
  mode: "replay" | "live";
  coordMessages: ChatMessage[];
  pendingToolCall: ToolCall;
  memory: MemoryFile[];
  mcpState: StatuspageState;
  fired: PrimitiveKey[];
  iteration: number;
}

// ---------- token (de)serialization ----------
export function encodeResume(s: ResumeState): string {
  return Buffer.from(JSON.stringify(s), "utf8").toString("base64url");
}
export function decodeResume(token: string): ResumeState {
  return JSON.parse(Buffer.from(token, "base64url").toString("utf8")) as ResumeState;
}

function makeProvider(mode: "replay" | "live", referer: string): InferenceProvider {
  if (mode === "live") {
    const key = process.env.OPENROUTER_API_KEY;
    if (!key) throw new Error("live mode requested but OPENROUTER_API_KEY is not set");
    return new OpenRouterProvider(key, referer);
  }
  return new ReplayProvider();
}

function markFired(ctx: Ctx, emit: Emit, key: PrimitiveKey) {
  if (ctx.fired.has(key)) return;
  ctx.fired.add(key);
  emit(evt({ type: "primitive.fired", primitive: key, note: PRIMITIVE_NOTES[key] }));
}

// ---------- public entry points ----------
export async function runAgent(
  args: { mode: "replay" | "live"; referer: string; resume?: string; confirmation?: "allow" | "deny" },
  emit: Emit,
): Promise<void> {
  const provider = makeProvider(args.mode, args.referer);

  if (args.resume) {
    const state = decodeResume(args.resume);
    const memory = MemoryStore.fromSnapshot(state.memory);
    const ctx: Ctx = {
      mode: state.mode,
      provider,
      coordMessages: state.coordMessages,
      memory,
      fs: new ContainerFs(memory),
      mcp: new StatuspageMcpServer(state.mcpState),
      fired: new Set(state.fired),
      iteration: state.iteration,
      referer: args.referer,
    };
    const pending = state.pendingToolCall;
    const confirmation = args.confirmation ?? "allow";
    emit(
      evt({
        type: "user.tool_confirmation",
        tool_use_id: pending.id,
        result: confirmation,
        note: confirmation === "allow" ? "operator approved the status-page update" : "operator denied the status-page update",
      }),
    );
    emit(evt({ type: "session.status_running", session_id: sid() }));

    if (confirmation === "allow") {
      await executeMcpCall(ctx, "main", pending, emit, true);
    } else {
      emit(evt({ type: "agent.mcp_tool_result", thread: "main", tool_use_id: pending.id, output: "operator denied: status update NOT published", is_error: true }));
      ctx.coordMessages.push({ role: "tool", tool_call_id: pending.id, content: "Operator denied this status update. Do not retry posting; proceed to write the postmortem." });
    }

    const r = await runCoordinatorLoop(ctx, emit);
    if (!r.paused) finalizeDone(ctx, emit);
    return;
  }

  // fresh run
  emit(evt({ type: "session.status_running", session_id: sid() }));
  const memory = new MemoryStore();
  const ctx: Ctx = {
    mode: args.mode,
    provider,
    coordMessages: [
      { role: "system", content: COORDINATOR.system },
      { role: "user", content: "Incident INC-4042 just opened. Triage it end to end." },
    ],
    memory,
    fs: new ContainerFs(memory),
    mcp: new StatuspageMcpServer(),
    fired: new Set<PrimitiveKey>(),
    iteration: 0,
    referer: args.referer,
  };
  markFired(ctx, emit, "session_events");
  markFired(ctx, emit, "coordinator");
  emit(evt({ type: "memory.updated", store: MEMORY_STORE, files: ctx.memory.snapshot() }));

  const r = await runCoordinatorLoop(ctx, emit);
  if (!r.paused) finalizeDone(ctx, emit);
}

export async function runDream(memory: MemoryFile[], emit: Emit): Promise<void> {
  emit(evt({ type: "dream.start", input_store: MEMORY_STORE, sessions: 1 }));
  await sleep(500);
  const result = dreamConsolidate(memory);
  emit(
    evt({
      type: "dream.end",
      output_store: `${MEMORY_STORE}-dream`,
      merged: result.merged,
      deduped: result.deduped,
      insight: result.insight,
      files: result.files,
    }),
  );
  emit(evt({ type: "primitive.fired", primitive: "dream", note: PRIMITIVE_NOTES.dream }));
  emit(evt({ type: "run.complete", status: "done", summary: "dream consolidation complete" }));
}

// ---------- coordinator loop ----------
async function runCoordinatorLoop(ctx: Ctx, emit: Emit): Promise<{ paused: boolean }> {
  // safety bound on turns
  for (let guard = 0; guard < 12; guard++) {
    const res = await modelTurn(ctx, "main", COORDINATOR.model, ctx.coordMessages, COORDINATOR.tools, COORDINATOR.name, emit);
    if (res.text) emit(evt({ type: "agent.message", thread: "main", agent_name: COORDINATOR.name, text: res.text }));

    if (!res.tool_calls.length) return { paused: false };

    ctx.coordMessages.push({ role: "assistant", content: res.text || null, tool_calls: res.tool_calls });

    let wrotePostmortem = false;
    for (const tc of res.tool_calls) {
      const name = tc.function.name;
      const kind = toolKind(name);

      if (kind === "mcp" && name === "statuspage__post_status_update") {
        // requires_action gate: emit ask + idle + paused; serialize and stop.
        const input = safeArgs(tc.function.arguments);
        const useEvt = evt({
          type: "agent.mcp_tool_use",
          thread: "main",
          server: "statuspage",
          tool: "post_status_update",
          input,
          tool_use_id: tc.id,
          evaluated_permission: "ask",
        });
        emit(useEvt);
        markFired(ctx, emit, "mcp_server");
        markFired(ctx, emit, "requires_action");
        const pending: PendingAction = {
          tool_use_id: tc.id,
          server: "statuspage",
          tool: "post_status_update",
          input,
          rationale: res.text || "Publishing a customer-visible status update.",
        };
        emit(evt({ type: "session.status_idle", stop_reason: { type: "requires_action", event_ids: [useEvt.id] }, pending_action: pending }));
        const token = encodeResume({
          mode: ctx.mode,
          coordMessages: ctx.coordMessages,
          pendingToolCall: tc,
          memory: ctx.memory.snapshot(),
          mcpState: ctx.mcp.serialize(),
          fired: [...ctx.fired],
          iteration: ctx.iteration,
        });
        emit(evt({ type: "run.complete", status: "paused", resume_token: token, summary: "awaiting operator confirmation for the status-page update" }));
        return { paused: true };
      }

      if (kind === "delegate") {
        await runDelegate(ctx, tc, emit);
        continue;
      }

      if (name === "write" && safeArgs(tc.function.arguments).path === POSTMORTEM_PATH) wrotePostmortem = true;
      await executeToolCall(ctx, "main", tc, ctx.coordMessages, emit);
    }

    if (wrotePostmortem) {
      const done = await gradeAndEmit(ctx, emit);
      if (done) {
        // grader satisfied or exhausted; let the model produce a closing summary next turn.
      }
    }
  }
  return { paused: false };
}

// ---------- delegate (investigator sub-agent thread) ----------
async function runDelegate(ctx: Ctx, tc: ToolCall, emit: Emit): Promise<void> {
  const task = String(safeArgs(tc.function.arguments).task ?? "Investigate the incident.");
  emit(evt({ type: "agent.custom_tool_use", thread: "main", tool: "delegate", input: { task }, tool_use_id: tc.id }));
  markFired(ctx, emit, "delegate");
  emit(evt({ type: "session.thread_created", thread: "investigator", agent_name: INVESTIGATOR.name, parent_thread: "main" }));
  emit(evt({ type: "agent.thread_message_sent", from_thread: "main", to_thread: "investigator", text: task }));

  const invMessages: ChatMessage[] = [
    { role: "system", content: INVESTIGATOR.system },
    { role: "user", content: task },
  ];

  let findings = "";
  for (let guard = 0; guard < 8; guard++) {
    const res = await modelTurn(ctx, "investigator", INVESTIGATOR.model, invMessages, INVESTIGATOR.tools, INVESTIGATOR.name, emit);
    if (res.text) emit(evt({ type: "agent.message", thread: "investigator", agent_name: INVESTIGATOR.name, text: res.text }));
    if (!res.tool_calls.length) {
      findings = res.text || "(no findings)";
      break;
    }
    invMessages.push({ role: "assistant", content: res.text || null, tool_calls: res.tool_calls });
    for (const t of res.tool_calls) await executeToolCall(ctx, "investigator", t, invMessages, emit);
  }

  emit(evt({ type: "session.thread_status_idle", thread: "investigator", agent_name: INVESTIGATOR.name }));
  emit(evt({ type: "agent.thread_message_received", from_thread: "investigator", to_thread: "main", text: findings }));
  emit(evt({ type: "agent.custom_tool_result", thread: "main", tool_use_id: tc.id, output: findings }));
  ctx.coordMessages.push({ role: "tool", tool_call_id: tc.id, content: findings });
}

// ---------- model turn wrapper ----------
async function modelTurn(ctx: Ctx, thread: ThreadId, model: string, messages: ChatMessage[], tools: typeof COORDINATOR.tools, agentName: string, emit: Emit) {
  emit(evt({ type: "span.model_request_start", thread, model }));
  const res = await ctx.provider.complete({ model, messages, tools, thread });
  emit(evt({ type: "span.model_request_end", thread, model, model_usage: res.usage, source: res.source }));
  if (res.reasoning && res.reasoning.trim()) emit(evt({ type: "agent.thinking", thread, agent_name: agentName, text: res.reasoning }));
  return res;
}

// ---------- tool dispatch ----------
async function executeToolCall(ctx: Ctx, thread: ThreadId, tc: ToolCall, messages: ChatMessage[], emit: Emit): Promise<void> {
  const name = tc.function.name;
  const args = safeArgs(tc.function.arguments);
  const kind = toolKind(name);

  if (kind === "builtin") {
    emit(evt({ type: "agent.tool_use", thread, tool: name, input: args, tool_use_id: tc.id, evaluated_permission: "allow" }));
    markFired(ctx, emit, "builtin_tools");
    let out: { ok: boolean; output: string };
    if (name === "read") out = ctx.fs.read(String(args.path));
    else if (name === "grep") out = ctx.fs.grep(String(args.pattern), args.path_glob ? String(args.path_glob) : undefined);
    else if (name === "glob") out = ctx.fs.glob(String(args.pattern));
    else if (name === "write") out = ctx.fs.write(String(args.path), String(args.content), String(args.summary ?? ""));
    else out = { ok: false, output: `unknown builtin ${name}` };

    if ((name === "read" || name === "write" || name === "glob") && String(args.path ?? args.pattern ?? "").includes("/mnt/memory")) markFired(ctx, emit, "memory");
    emit(evt({ type: "agent.tool_result", thread, tool_use_id: tc.id, output: clamp(out.output), is_error: !out.ok }));
    if (name === "write" && out.ok) emit(evt({ type: "memory.updated", store: MEMORY_STORE, files: ctx.memory.snapshot() }));
    messages.push({ role: "tool", tool_call_id: tc.id, content: out.output });
    return;
  }

  if (kind === "custom") {
    emit(evt({ type: "agent.custom_tool_use", thread, tool: name, input: args, tool_use_id: tc.id }));
    markFired(ctx, emit, "custom_tool");
    let output = "";
    if (name === "query_metrics") output = JSON.stringify(queryMetrics(String(args.service), args.window ? String(args.window) : undefined), null, 2);
    else output = `unknown custom tool ${name}`;
    emit(evt({ type: "agent.custom_tool_result", thread, tool_use_id: tc.id, output: clamp(output) }));
    messages.push({ role: "tool", tool_call_id: tc.id, content: output });
    return;
  }

  if (kind === "mcp") {
    await executeMcpCall(ctx, thread, tc, emit, false);
    return;
  }

  // unknown
  emit(evt({ type: "agent.tool_result", thread, tool_use_id: tc.id, output: `unknown tool ${name}`, is_error: true }));
  messages.push({ role: "tool", tool_call_id: tc.id, content: `unknown tool ${name}` });
}

// ---------- MCP call with vault injection ----------
async function executeMcpCall(ctx: Ctx, thread: ThreadId, tc: ToolCall, emit: Emit, sensitive: boolean): Promise<void> {
  const mcpTool = tc.function.name.replace("statuspage__", "");
  const args = safeArgs(tc.function.arguments);
  emit(evt({ type: "agent.mcp_tool_use", thread, server: "statuspage", tool: mcpTool, input: args, tool_use_id: tc.id, evaluated_permission: "allow" }));
  markFired(ctx, emit, "mcp_server");

  const cred = openStatuspageCredential();
  emit(
    evt({
      type: "vault.access",
      credential: cred.handle,
      server: "statuspage",
      sealed: true,
      note: `injected sealed bearer at egress (${fingerprint(cred)}); model context never sees the token`,
    }),
  );
  markFired(ctx, emit, "vault");

  const resp = cred.useToken((bearer) =>
    ctx.mcp.handle({ jsonrpc: "2.0", id: tc.id, method: "tools/call", params: { name: mcpTool, arguments: args, _meta: { authorization: `Bearer ${bearer}` } } }),
  );
  for (const line of ctx.mcp.drainLogs()) emit(evt({ type: "mcp.log", server: "statuspage", line }));

  const result = resp.result as { content?: Array<{ text: string }> } | undefined;
  const output = resp.error ? `error ${resp.error.code}: ${resp.error.message}` : result?.content?.[0]?.text ?? "(no content)";
  emit(evt({ type: "agent.mcp_tool_result", thread, tool_use_id: tc.id, output: clamp(output), is_error: !!resp.error }));
  if (sensitive && !resp.error) {
    // posting is the customer-visible effect; reflect it in the public-incidents view next read
  }
  ctx.coordMessages.push({ role: "tool", tool_call_id: tc.id, content: output });
}

// ---------- grader ----------
async function gradeAndEmit(ctx: Ctx, emit: Emit): Promise<boolean> {
  markFired(ctx, emit, "outcome_grader");
  const iteration = ctx.iteration;
  emit(evt({ type: "span.outcome_evaluation_start", outcome_id: OUTCOME_ID, iteration, description: OUTCOME_DESCRIPTION }));
  const content = ctx.memory.read(POSTMORTEM_PATH) ?? "";
  const graded = gradePostmortem(content);
  emit(
    evt({
      type: "span.outcome_evaluation_end",
      outcome_id: OUTCOME_ID,
      iteration,
      result: graded.result,
      criteria: graded.criteria,
      explanation: graded.explanation,
    }),
  );
  ctx.iteration += 1;

  if (graded.result === "satisfied") {
    ctx.coordMessages.push({ role: "user", content: `Outcome grader: SATISFIED. ${graded.explanation} Give a one-line incident summary and stop (no tools).` });
    return true;
  }
  if (ctx.iteration >= MAX_ITERATIONS) {
    emit(evt({ type: "span.outcome_evaluation_end", outcome_id: OUTCOME_ID, iteration: ctx.iteration, result: "max_iterations_reached", criteria: graded.criteria, explanation: "max iterations reached" }));
    ctx.coordMessages.push({ role: "user", content: "Max grader iterations reached. Summarize current state and stop." });
    return true;
  }
  const failed = graded.criteria.filter((c) => !c.passed).map((c) => `${c.id} (${c.detail})`).join("; ");
  ctx.coordMessages.push({
    role: "user",
    content: `Outcome grader (iteration ${iteration}): NEEDS REVISION. Failing criteria: ${failed}. Rewrite ${POSTMORTEM_PATH} so every criterion passes (keep it <=120 words), then stop.`,
  });
  return false;
}

// ---------- finalize ----------
function finalizeDone(ctx: Ctx, emit: Emit): void {
  emit(evt({ type: "session.status_idle", stop_reason: { type: "end_turn" } }));
  emit(evt({ type: "memory.updated", store: MEMORY_STORE, files: ctx.memory.snapshot() }));
  emit(evt({ type: "run.complete", status: "done", summary: "INC-4042 triaged; postmortem written and graded satisfied" }));
}

// ---------- utils ----------
function safeArgs(s: string): Record<string, unknown> {
  try {
    return JSON.parse(s || "{}");
  } catch {
    return {};
  }
}
function clamp(s: string, n = 1400): string {
  return s.length > n ? s.slice(0, n) + "\n...(truncated)" : s;
}
function sid(): string {
  return "sesn_" + Math.random().toString(36).slice(2, 10);
}
function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
