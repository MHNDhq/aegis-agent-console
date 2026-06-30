"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentEvent, MemoryFile, McpLogLine, PendingAction, PrimitiveKey, RubricCriterion } from "@/lib/harness/types";

// ----------------------------------------------------------------------------
// static descriptors
// ----------------------------------------------------------------------------
const PRIMITIVES: { key: PrimitiveKey; label: string }[] = [
  { key: "coordinator", label: "Coordinator agent" },
  { key: "delegate", label: "Delegate sub-agent" },
  { key: "memory", label: "Memory store /mnt/memory" },
  { key: "builtin_tools", label: "Built-in toolset (agent_toolset)" },
  { key: "custom_tool", label: "Custom tool" },
  { key: "mcp_server", label: "Custom MCP server" },
  { key: "session_events", label: "Session event stream" },
  { key: "requires_action", label: "requires_action → tool_confirmation" },
  { key: "outcome_grader", label: "Outcome + rubric grader" },
  { key: "vault", label: "Vault credential boundary" },
  { key: "dream", label: "Dream memory consolidation" },
];

const RUBRIC0: RubricCriterion[] = [
  { id: "root_cause", label: "States a concrete root cause", passed: false, detail: "" },
  { id: "cites_metric", label: "Cites a specific observed metric", passed: false, detail: "" },
  { id: "references_prior", label: "References the relevant prior postmortem", passed: false, detail: "" },
  { id: "proposes_mitigation", label: "Proposes a concrete mitigation", passed: false, detail: "" },
  { id: "concise", label: "Concise (≤ 120 words)", passed: false, detail: "" },
];

type EventColor = "fog" | "fog2" | "mute" | "faint" | "clay" | "gold" | "teal" | "blue" | "orchid" | "violet" | "green" | "red";
const COLOR: Record<EventColor, string> = {
  fog: "var(--color-fog)",
  fog2: "var(--color-fog2)",
  mute: "var(--color-mute)",
  faint: "var(--color-faint)",
  clay: "var(--color-clay)",
  gold: "var(--color-gold)",
  teal: "var(--color-teal)",
  blue: "var(--color-blue)",
  orchid: "var(--color-orchid)",
  violet: "var(--color-violet)",
  green: "var(--color-green)",
  red: "var(--color-red)",
};

interface Line {
  id: string;
  color: EventColor;
  type: string;
  text: string;
  thread?: "main" | "investigator";
}

function shortArgs(input: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(input)) {
    const s = typeof v === "string" ? v : JSON.stringify(v);
    parts.push(`${k}=${s.length > 46 ? s.slice(0, 46) + "…" : s}`);
  }
  return parts.join(", ");
}
function firstLine(s: string, n = 96): string {
  const l = (s || "").split("\n").find((x) => x.trim().length) ?? "";
  return l.length > n ? l.slice(0, n) + "…" : l;
}

function describe(e: AgentEvent): Line | null {
  const base = { id: e.id };
  switch (e.type) {
    case "session.status_running":
      return { ...base, color: "violet", type: "session.status_running", text: `session ${e.session_id} running` };
    case "session.status_idle":
      return {
        ...base,
        color: e.stop_reason.type === "requires_action" ? "clay" : "violet",
        type: "session.status_idle",
        text: `stop_reason = ${e.stop_reason.type}${e.stop_reason.type === "requires_action" ? " · awaiting user.tool_confirmation" : ""}`,
      };
    case "session.thread_created":
      return { ...base, color: "violet", type: "session.thread_created", text: `+ thread "${e.agent_name}" (parent: ${e.parent_thread})`, thread: e.thread };
    case "session.thread_status_idle":
      return { ...base, color: "violet", type: "session.thread_status_idle", text: `thread ${e.agent_name} idle`, thread: e.thread };
    case "agent.message":
      return { ...base, color: "fog", type: "agent.message", text: firstLine(e.text, 150), thread: e.thread };
    case "agent.thinking":
      return { ...base, color: "mute", type: "agent.thinking", text: firstLine(e.text), thread: e.thread };
    case "agent.tool_use":
      return { ...base, color: "teal", type: "agent.tool_use", text: `${e.tool}(${shortArgs(e.input)})`, thread: e.thread };
    case "agent.tool_result":
      return { ...base, color: e.is_error ? "red" : "faint", type: "agent.tool_result", text: `→ ${firstLine(e.output)}`, thread: e.thread };
    case "agent.custom_tool_use":
      return { ...base, color: "blue", type: "agent.custom_tool_use", text: `${e.tool}(${shortArgs(e.input)})`, thread: e.thread };
    case "agent.custom_tool_result":
      return { ...base, color: "faint", type: "agent.custom_tool_result", text: `→ ${firstLine(e.output)}`, thread: e.thread };
    case "agent.mcp_tool_use":
      return {
        ...base,
        color: e.evaluated_permission === "ask" ? "clay" : "orchid",
        type: "agent.mcp_tool_use",
        text: `${e.server}.${e.tool}(${shortArgs(e.input)})${e.evaluated_permission === "ask" ? "  ⟢ permission: ask" : ""}`,
        thread: e.thread,
      };
    case "agent.mcp_tool_result":
      return { ...base, color: e.is_error ? "red" : "faint", type: "agent.mcp_tool_result", text: `→ ${firstLine(e.output)}`, thread: e.thread };
    case "span.model_request_start":
      return { ...base, color: "faint", type: "span.model_request_start", text: `${e.model}`, thread: e.thread };
    case "span.model_request_end":
      return { ...base, color: "faint", type: "span.model_request_end", text: `${e.model} · ${e.model_usage.input_tokens}/${e.model_usage.output_tokens} tok · ${e.source}`, thread: e.thread };
    case "agent.thread_message_sent":
      return { ...base, color: "violet", type: "agent.thread_message_sent", text: `${e.from_thread} → ${e.to_thread}: ${firstLine(e.text, 80)}` };
    case "agent.thread_message_received":
      return { ...base, color: "violet", type: "agent.thread_message_received", text: `${e.from_thread} → ${e.to_thread}: ${firstLine(e.text, 80)}` };
    case "span.outcome_evaluation_start":
      return { ...base, color: "violet", type: "span.outcome_evaluation_start", text: `define_outcome · grade iteration ${e.iteration}` };
    case "span.outcome_evaluation_end":
      return {
        ...base,
        color: e.result === "satisfied" ? "green" : e.result === "needs_revision" ? "gold" : "red",
        type: "span.outcome_evaluation_end",
        text: `iteration ${e.iteration} → ${e.result} · ${e.explanation}`,
      };
    case "vault.access":
      return { ...base, color: "gold", type: "vault.access", text: `${e.credential} · sealed at egress` };
    case "mcp.log": {
      const c: EventColor = e.line.status === "ok" ? "green" : e.line.status === "rate_limited" ? "gold" : "red";
      return { ...base, color: c, type: "mcp.log", text: `[${e.server}] ${e.line.tool} ${e.line.status} · ${e.line.latency_ms}ms · auth=${e.line.auth}` };
    }
    case "memory.updated":
      return { ...base, color: "faint", type: "memory.updated", text: `store "${e.store}" · ${e.files.length} files` };
    case "user.tool_confirmation":
      return { ...base, color: "clay", type: "user.tool_confirmation", text: `result = ${e.result} · ${e.note}` };
    case "dream.start":
      return { ...base, color: "violet", type: "dream.start", text: `reading store "${e.input_store}" + ${e.sessions} session transcript(s)` };
    case "dream.end":
      return { ...base, color: "violet", type: "dream.end", text: `merged ${e.merged}, deduped ${e.deduped} · ${e.insight}` };
    case "run.complete":
      return { ...base, color: e.status === "paused" ? "clay" : "green", type: "run.complete", text: `${e.status}${e.summary ? " · " + e.summary : ""}` };
    case "primitive.fired":
      return null; // shown in the checklist, kept out of the stream to reduce noise
    default:
      return null;
  }
}

// ----------------------------------------------------------------------------
// SSE-over-POST reader
// ----------------------------------------------------------------------------
async function streamPost(body: unknown, onEvent: (e: AgentEvent) => void): Promise<void> {
  const res = await fetch("/api/agent", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.body) throw new Error("no response body");
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const dataLine = chunk.split("\n").find((l) => l.startsWith("data:"));
      if (!dataLine) continue;
      try {
        onEvent(JSON.parse(dataLine.slice(5).trim()) as AgentEvent);
      } catch {
        /* ignore keepalives / partials */
      }
    }
  }
}

// ----------------------------------------------------------------------------
// component
// ----------------------------------------------------------------------------
export default function Console() {
  const [liveAvailable, setLiveAvailable] = useState(false);
  const [mode, setMode] = useState<"replay" | "live">("replay");
  const [models, setModels] = useState<{ coord: string; delegate: string }>({ coord: "anthropic/claude-opus-4.8", delegate: "anthropic/claude-opus-4.8" });
  const [healthNote, setHealthNote] = useState<string>("");

  const [lines, setLines] = useState<Line[]>([]);
  const [status, setStatus] = useState<"idle" | "running" | "paused" | "done">("idle");
  const [sessionId, setSessionId] = useState<string>("no session");
  const [fired, setFired] = useState<Set<PrimitiveKey>>(new Set());
  const [activeThread, setActiveThread] = useState<"main" | "investigator" | null>(null);

  const [memory, setMemory] = useState<MemoryFile[]>([]);
  const [mcpLogs, setMcpLogs] = useState<McpLogLine[]>([]);
  const [rubric, setRubric] = useState<RubricCriterion[]>(RUBRIC0);
  const [outcome, setOutcome] = useState<{ iteration: number; result: string } | null>(null);
  const [dream, setDream] = useState<{ merged: number; deduped: number; insight: string } | null>(null);

  const [pending, setPending] = useState<PendingAction | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [stuck, setStuck] = useState(true);
  const resumeToken = useRef<string | null>(null);
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json())
      .then((h) => {
        setLiveAvailable(!!h.liveAvailable);
        setMode(h.liveAvailable ? "live" : "replay");
        setModels({ coord: h.coordinatorModel, delegate: h.delegateModel });
        setHealthNote(h.note || "");
      })
      .catch(() => setHealthNote("health check unavailable; defaulting to cached run"));
  }, []);

  // Follow the stream ONLY when the user is already at the bottom; never yank them down
  // mid-scroll. `stuck` flips false the moment they scroll up, true when they return.
  useEffect(() => {
    if (stuck && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [lines, stuck]);

  const onLogScroll = () => {
    const el = logRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 56;
    setStuck((s) => (s !== near ? near : s));
  };
  const jumpToLatest = () => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    setStuck(true);
  };

  const onEvent = useCallback((e: AgentEvent) => {
    // panel + state side-effects
    switch (e.type) {
      case "session.status_running":
        setSessionId(e.session_id);
        setStatus("running");
        break;
      case "primitive.fired":
        setFired((p) => new Set(p).add(e.primitive));
        break;
      case "memory.updated":
        setMemory(e.files);
        break;
      case "mcp.log":
        setMcpLogs((p) => [...p, e.line]);
        break;
      case "span.outcome_evaluation_end":
        setRubric(e.criteria);
        setOutcome({ iteration: e.iteration, result: e.result });
        break;
      case "session.thread_created":
        setActiveThread("investigator");
        break;
      case "session.thread_status_idle":
        setActiveThread("main");
        break;
      case "span.model_request_start":
        setActiveThread(e.thread);
        break;
      case "session.status_idle":
        if (e.stop_reason.type === "requires_action" && e.pending_action) {
          setPending(e.pending_action);
          setStatus("paused");
        }
        break;
      case "dream.end":
        setDream({ merged: e.merged, deduped: e.deduped, insight: e.insight });
        setMemory(e.files);
        break;
      case "run.complete":
        if (e.status === "paused") {
          resumeToken.current = e.resume_token ?? null;
          setStatus("paused");
        } else {
          setStatus((s) => (s === "paused" ? s : "done"));
        }
        break;
    }
    const line = describe(e);
    if (line) setLines((p) => [...p, line]);
  }, []);

  const resetState = () => {
    setLines([]);
    setStatus("idle");
    setSessionId("no session");
    setFired(new Set());
    setActiveThread(null);
    setMemory([]);
    setMcpLogs([]);
    setRubric(RUBRIC0);
    setOutcome(null);
    setDream(null);
    setPending(null);
    setReviewOpen(false);
    setStuck(true);
    resumeToken.current = null;
  };

  const run = async () => {
    resetState();
    setStatus("running");
    try {
      await streamPost({ action: "run", mode }, onEvent);
    } catch (err) {
      onEvent({ type: "run.complete", id: "e", ts: Date.now(), status: "done", summary: `client error: ${(err as Error).message}` });
    }
    setStatus((s) => (s === "paused" ? "paused" : "done"));
  };

  const decide = async (confirmation: "allow" | "deny") => {
    const token = resumeToken.current;
    setPending(null);
    setReviewOpen(false);
    if (!token) return;
    setStatus("running");
    try {
      await streamPost({ action: "resume", mode, resume: token, confirmation }, onEvent);
    } catch (err) {
      onEvent({ type: "run.complete", id: "e2", ts: Date.now(), status: "done", summary: `client error: ${(err as Error).message}` });
    }
    setStatus((s) => (s === "paused" ? "paused" : "done"));
  };

  const runDream = async () => {
    setStatus("running");
    try {
      await streamPost({ action: "dream", memory }, onEvent);
    } catch {
      /* ignore */
    }
    setStatus("done");
  };

  const busy = status === "running";

  return (
    <div className="min-h-screen lg:h-screen flex flex-col lg:overflow-hidden">
      <TopBar
        liveAvailable={liveAvailable}
        models={models}
        sessionId={sessionId}
        status={status}
        onRun={run}
        onReset={resetState}
        busy={busy}
        reviewPending={!!pending && !reviewOpen}
        onReview={() => setReviewOpen(true)}
      />

      <main className="flex-1 lg:min-h-0 grid grid-cols-1 lg:grid-cols-[268px_minmax(0,1fr)_356px] gap-3 px-3 pb-3">
        {/* LEFT: topology + primitives */}
        <aside className="flex flex-col gap-3 min-h-0 lg:overflow-y-auto scroll-thin">
          <Topology active={activeThread} models={models} />
          <PrimitivesPanel fired={fired} />
          <HonestNote mode={mode} note={healthNote} />
        </aside>

        {/* CENTER: event stream */}
        <section className="panel rounded-lg min-h-0 flex flex-col overflow-hidden relative">
          <div className="flex items-center justify-between px-4 py-2.5 border-b hair">
            <div className="flex items-center gap-2">
              <span className="status-dot" style={{ background: busy ? COLOR.clay : status === "paused" ? COLOR.gold : COLOR.faint }} />
              <h2 className="text-[13px] font-semibold tracking-wide">SESSION EVENT STREAM</h2>
              <span className="chip">{lines.length} events</span>
            </div>
            <span className="chip font-mono">SSE · /api/agent</span>
          </div>
          <div ref={logRef} id="event-log" onScroll={onLogScroll} className="flex-1 overflow-y-auto scroll-thin px-3 py-2 font-mono text-[12.5px] leading-[1.5]" style={{ minHeight: 360 }}>
            {lines.length === 0 && <EmptyState />}
            {lines.map((l, i) => (
              <EventRow key={l.id + i} line={l} />
            ))}
          </div>
          {!stuck && lines.length > 0 && (
            <button
              onClick={jumpToLatest}
              className="absolute bottom-3 right-4 z-10 text-[11.5px] font-mono px-2.5 py-1 rounded-full"
              style={{ background: COLOR.clay, color: "#1a120d", boxShadow: "0 6px 20px -6px rgba(217,119,87,0.6)" }}
              title="Resume following the live stream"
            >
              ↓ latest
            </button>
          )}
        </section>

        {/* RIGHT: context panels */}
        <aside className="flex flex-col gap-3 min-h-0 lg:overflow-y-auto scroll-thin">
          <MemoryPanel files={memory} />
          <ToolSurfacePanel fired={fired} logs={mcpLogs} />
          <OutcomePanel rubric={rubric} outcome={outcome} />
          <DreamPanel dream={dream} canRun={status === "done" && memory.length > 0 && !dream} onRun={runDream} />
        </aside>
      </main>

      {pending && reviewOpen && <ConfirmModal pending={pending} onAllow={() => decide("allow")} onDeny={() => decide("deny")} onHide={() => setReviewOpen(false)} />}
    </div>
  );
}

// ----------------------------------------------------------------------------
// sub-components
// ----------------------------------------------------------------------------
function TopBar(props: {
  liveAvailable: boolean;
  models: { coord: string; delegate: string };
  sessionId: string;
  status: string;
  onRun: () => void;
  onReset: () => void;
  busy: boolean;
  reviewPending: boolean;
  onReview: () => void;
}) {
  const { liveAvailable, models, sessionId, status, onRun, onReset, busy, reviewPending, onReview } = props;
  const statusColor = status === "running" ? COLOR.clay : status === "paused" ? COLOR.gold : status === "done" ? COLOR.green : COLOR.faint;
  return (
    <header className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 border-b hair" style={{ background: "linear-gradient(180deg, var(--color-ink2), var(--color-ink))" }}>
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2">
          <Logo />
          <div className="leading-tight">
            <div className="text-[15px] font-bold tracking-[0.14em]">AEGIS</div>
            <div className="text-[10.5px] text-[var(--color-mute)] -mt-0.5">self-hosted Claude Agent SDK · Managed Agents primitives</div>
          </div>
        </div>
        <div className="hidden md:flex items-center gap-1.5 pl-3 ml-1 border-l hair">
          <span className="chip" title="model">▲ {models.coord.replace("anthropic/", "")}</span>
          {models.delegate !== models.coord && <span className="chip" title="delegate model">▲ {models.delegate.replace("anthropic/", "")}</span>}
          <span className="chip" title="extended reasoning enabled" style={{ color: COLOR.violet, borderColor: `${COLOR.violet}66` }}>✦ reasoning</span>
        </div>
      </div>

      <div className="flex items-center gap-2.5">
        <span
          className="chip"
          title={liveAvailable ? "Live Claude inference via OpenRouter" : "Set OPENROUTER_API_KEY to enable live inference"}
          style={{ color: liveAvailable ? COLOR.green : COLOR.faint, borderColor: liveAvailable ? `${COLOR.green}66` : "var(--color-hair2)" }}
        >
          <span className="status-dot mr-1.5 align-middle" style={{ background: liveAvailable ? COLOR.green : COLOR.faint }} />
          {liveAvailable ? "LIVE" : "replay"}
        </span>
        <span className="chip font-mono hidden sm:inline" title="session id">{sessionId}</span>
        <span className="chip" style={{ borderColor: statusColor, color: statusColor }}>
          <span className="status-dot mr-1.5 align-middle" style={{ background: statusColor }} />
          {status}
        </span>
        {reviewPending && (
          <button
            onClick={onReview}
            className="text-[13px] font-semibold px-3 py-1.5 rounded-md"
            style={{ background: COLOR.gold, color: "#1a120d", boxShadow: `0 0 0 3px ${COLOR.gold}33` }}
            title="The session is paused on requires_action. Click to review and approve when you're ready."
          >
            ⏸ Review action
          </button>
        )}
        <button
          onClick={onRun}
          disabled={busy}
          className="text-[13px] font-semibold px-3.5 py-1.5 rounded-md transition disabled:opacity-50"
          style={{ background: COLOR.clay, color: "#1a120d" }}
        >
          {busy ? "running…" : "▶ Run triage"}
        </button>
        <button onClick={onReset} disabled={busy} className="text-[13px] px-2.5 py-1.5 rounded-md border hair text-[var(--color-fog2)] disabled:opacity-50">
          Reset
        </button>
      </div>
    </header>
  );
}

function Logo() {
  return (
    <svg width="26" height="26" viewBox="0 0 28 28" fill="none" aria-hidden>
      <path d="M14 2l10 5v7c0 6.1-4.2 10.3-10 12C8.2 24.3 4 20.1 4 14V7l10-5z" stroke="var(--color-clay)" strokeWidth="1.6" fill="rgba(217,119,87,0.08)" />
      <circle cx="14" cy="13" r="3.1" fill="var(--color-clay)" />
      <path d="M14 16.2v4.4M9.4 11.2l-2.1-1.2M18.6 11.2l2.1-1.2" stroke="var(--color-clay)" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function Topology({ active, models }: { active: "main" | "investigator" | null; models: { coord: string; delegate: string } }) {
  return (
    <div className="panel rounded-lg p-3.5">
      <PanelTitle>AGENT TOPOLOGY</PanelTitle>
      <div className="mt-3 flex flex-col gap-2">
        <AgentNode name="triage-coordinator" role="coordinator · main thread" model={models.coord} on={active === "main"} color="clay" />
        <div className="pl-4 flex items-center gap-2 text-[var(--color-faint)] text-[11px] font-mono">
          <span style={{ color: COLOR.faint }}>└─ delegate ▸</span>
        </div>
        <div className="pl-4">
          <AgentNode name="investigator" role="delegate · sub-agent thread" model={models.delegate} on={active === "investigator"} color="blue" />
        </div>
      </div>
    </div>
  );
}

function AgentNode({ name, role, model, on, color }: { name: string; role: string; model: string; on: boolean; color: "clay" | "blue" }) {
  return (
    <div className="rounded-md border p-2.5 transition" style={{ borderColor: on ? COLOR[color] : "var(--color-hair)", background: on ? "rgba(217,119,87,0.05)" : "transparent", boxShadow: on ? `0 0 0 1px ${COLOR[color]}40` : "none" }}>
      <div className="flex items-center gap-2">
        <span className={"status-dot " + (on ? "pulse" : "")} style={{ background: on ? COLOR[color] : COLOR.faint }} />
        <span className="font-mono text-[12.5px] font-semibold">{name}</span>
      </div>
      <div className="text-[10.5px] text-[var(--color-mute)] mt-1 pl-4">{role}</div>
      <div className="text-[10.5px] text-[var(--color-faint)] font-mono pl-4">{model.replace("anthropic/", "")}</div>
    </div>
  );
}

function PrimitivesPanel({ fired }: { fired: Set<PrimitiveKey> }) {
  return (
    <div className="panel rounded-lg p-3.5">
      <div className="flex items-center justify-between">
        <PanelTitle>PRIMITIVES EXERCISED</PanelTitle>
        <span className="chip" style={{ color: COLOR.clay, borderColor: "var(--color-clay-dim)" }}>
          {fired.size}/{PRIMITIVES.length}
        </span>
      </div>
      <ul className="mt-3 flex flex-col gap-1.5">
        {PRIMITIVES.map((p) => {
          const on = fired.has(p.key);
          return (
            <li key={p.key} className="flex items-start gap-2 text-[12px]">
              <span className={"mt-0.5 " + (on ? "tick-in" : "")} style={{ color: on ? COLOR.green : COLOR.faint, width: 14, display: "inline-block" }}>
                {on ? "✓" : "○"}
              </span>
              <span style={{ color: on ? COLOR.fog : COLOR.mute }}>{p.label}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function HonestNote({ mode, note }: { mode: "replay" | "live"; note: string }) {
  return (
    <div className="rounded-lg p-3 tex-grid" style={{ border: "1px dashed var(--color-hair2)" }}>
      <div className="text-[10.5px] uppercase tracking-wider text-[var(--color-gold)] font-semibold mb-1">{mode === "live" ? "Live mode" : "Cached run · honest label"}</div>
      <p className="text-[11px] leading-snug text-[var(--color-mute)]">
        {mode === "live"
          ? "Live Claude inference via OpenRouter. Tools, MCP, memory, vault and grader all execute server-side."
          : "Model tokens are recorded; the agent loop, tools, MCP server (auth + rate-limit), memory store, vault boundary and the rubric grader all execute for real. The grade is live: the first postmortem draft genuinely fails, the revision passes."}
      </p>
      {note && <p className="text-[10px] text-[var(--color-faint)] mt-1.5 font-mono leading-snug">{note}</p>}
    </div>
  );
}

function EventRow({ line }: { line: Line }) {
  return (
    <div className="ev-row flex items-start gap-2 py-[3px]">
      {line.thread && (
        <span className="shrink-0 mt-[1px] text-[9.5px] font-mono px-1 rounded" style={{ color: line.thread === "main" ? COLOR.clay : COLOR.blue, border: `1px solid ${line.thread === "main" ? COLOR.clay : COLOR.blue}40` }}>
          {line.thread === "main" ? "MAIN" : "INV"}
        </span>
      )}
      {!line.thread && <span className="shrink-0 w-[34px]" />}
      <span className="shrink-0 truncate" style={{ color: COLOR[line.color], width: 240 }} title={line.type}>
        {line.type}
      </span>
      <span className="flex-1 min-w-0 break-words" style={{ color: line.color === "fog" ? COLOR.fog : COLOR.fog2 }}>
        {line.text}
      </span>
    </div>
  );
}

function EmptyState() {
  return (
    <div className="h-full flex flex-col items-center justify-center text-center py-12 px-6">
      <div className="text-[var(--color-faint)] text-[13px] max-w-sm leading-relaxed">
        Press <span style={{ color: COLOR.clay }}>▶ Run triage</span> to start a session. The agent triages a live incident (INC-4042) end to end: it delegates to a sub-agent, reads the memory store, calls a custom MCP server, pauses for your approval on the customer-visible status update, and grades its own postmortem against a rubric.
      </div>
    </div>
  );
}

function MemoryPanel({ files }: { files: MemoryFile[] }) {
  return (
    <div className="panel rounded-lg p-3.5">
      <div className="flex items-center justify-between">
        <PanelTitle>MEMORY STORE</PanelTitle>
        <span className="chip font-mono">/mnt/memory/incidents</span>
      </div>
      <div className="mt-2.5 flex flex-col gap-1.5">
        {files.length === 0 && <Muted>store not yet mounted</Muted>}
        {files.map((f) => {
          const oc = f.origin === "this-session" ? COLOR.clay : f.origin === "dream" ? COLOR.violet : COLOR.mute;
          return (
            <div key={f.path} className="rounded-md border hair p-2" style={{ background: f.origin === "this-session" ? "rgba(217,119,87,0.05)" : "transparent" }}>
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11.5px] truncate" style={{ color: COLOR.fog }}>{f.path.split("/").pop()}</span>
                <span className="text-[9.5px] font-mono px-1 rounded shrink-0" style={{ color: oc, border: `1px solid ${oc}55` }}>{f.origin}</span>
              </div>
              <div className="text-[10.5px] text-[var(--color-mute)] leading-snug mt-0.5">{f.summary}</div>
              <div className="text-[9.5px] text-[var(--color-faint)] font-mono mt-0.5">{f.bytes} bytes</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ToolSurfacePanel({ fired, logs }: { fired: Set<PrimitiveKey>; logs: McpLogLine[] }) {
  return (
    <div className="panel rounded-lg p-3.5">
      <PanelTitle>TOOL SURFACE</PanelTitle>

      <SubLabel color="teal">built-in toolset · agent_toolset_20260401</SubLabel>
      <div className="flex flex-wrap gap-1.5 mt-1.5">
        {["read", "grep", "glob", "write"].map((t) => (
          <ToolChip key={t} label={t} on={fired.has("builtin_tools")} color="teal" />
        ))}
      </div>

      <SubLabel color="blue">custom tool</SubLabel>
      <div className="flex flex-wrap gap-1.5 mt-1.5">
        <ToolChip label="query_metrics" on={fired.has("custom_tool")} color="blue" />
        <ToolChip label="delegate" on={fired.has("delegate")} color="blue" />
      </div>

      <SubLabel color="orchid">custom MCP server · statuspage v1.2.0</SubLabel>
      <div className="flex flex-wrap gap-1.5 mt-1.5">
        <ToolChip label="get_incidents" on={fired.has("mcp_server")} color="orchid" />
        <ToolChip label="post_status_update" on={fired.has("mcp_server")} color="orchid" />
      </div>
      <div className="flex flex-wrap gap-1.5 mt-2 text-[10px]">
        <span className="chip" style={{ color: COLOR.gold, borderColor: `${COLOR.gold}55` }}>auth: bearer (vault-sealed)</span>
        <span className="chip">rate-limit: token-bucket 3</span>
        <span className="chip">observability: on</span>
      </div>

      <SubLabel color="gold">vault boundary</SubLabel>
      <div className="mt-1.5 text-[10.5px] font-mono" style={{ color: fired.has("vault") ? COLOR.gold : COLOR.faint }}>
        {fired.has("vault") ? "✓ vault:statuspage#mcp_oauth · injected at egress, never in model context" : "○ vault:statuspage#mcp_oauth (sealed, server-side)"}
      </div>

      <SubLabel color="orchid">MCP server log</SubLabel>
      <div className="mt-1.5 rounded-md border hair p-2 font-mono text-[10.5px] leading-relaxed max-h-36 overflow-y-auto scroll-thin" style={{ background: "var(--color-ink)" }}>
        {logs.length === 0 && <Muted>no calls yet</Muted>}
        {logs.map((l, i) => {
          const c = l.status === "ok" ? COLOR.green : l.status === "rate_limited" ? COLOR.gold : COLOR.red;
          return (
            <div key={i}>
              <span style={{ color: c }}>{l.status.padEnd(12)}</span>
              <span style={{ color: COLOR.fog2 }}>{l.tool}</span>
              <span style={{ color: COLOR.faint }}> · {l.latency_ms}ms · {l.auth}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function OutcomePanel({ rubric, outcome }: { rubric: RubricCriterion[]; outcome: { iteration: number; result: string } | null }) {
  const rc = outcome?.result;
  const badge = rc === "satisfied" ? COLOR.green : rc === "needs_revision" ? COLOR.gold : rc ? COLOR.red : COLOR.faint;
  return (
    <div className="panel rounded-lg p-3.5">
      <div className="flex items-center justify-between">
        <PanelTitle>OUTCOME · GRADER</PanelTitle>
        {outcome && (
          <span className="chip" style={{ color: badge, borderColor: `${badge}66` }}>
            iter {outcome.iteration} · {outcome.result}
          </span>
        )}
      </div>
      <div className="text-[10.5px] text-[var(--color-mute)] mt-1.5 font-mono">define_outcome → grade INC-4042 postmortem</div>
      <ul className="mt-2.5 flex flex-col gap-1.5">
        {rubric.map((c) => (
          <li key={c.id} className="flex items-start gap-2 text-[11.5px]">
            <span className={c.passed ? "tick-in" : ""} style={{ color: c.passed ? COLOR.green : COLOR.faint, width: 13, display: "inline-block" }}>
              {c.passed ? "✓" : "○"}
            </span>
            <span style={{ color: c.passed ? COLOR.fog : COLOR.mute }}>{c.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function DreamPanel({ dream, canRun, onRun }: { dream: { merged: number; deduped: number; insight: string } | null; canRun: boolean; onRun: () => void }) {
  return (
    <div className="panel rounded-lg p-3.5">
      <div className="flex items-center justify-between">
        <PanelTitle>DREAM · CONSOLIDATION</PanelTitle>
        <span className="chip font-mono">dreaming-2026-04-21</span>
      </div>
      {!dream && (
        <>
          <p className="text-[10.5px] text-[var(--color-mute)] leading-snug mt-1.5">
            Reflect over the memory store + this session to merge duplicates and surface a cross-incident insight. Self-hosted analog of the Managed Agents research-preview.
          </p>
          <button
            onClick={onRun}
            disabled={!canRun}
            className="mt-2.5 w-full text-[12px] font-semibold py-1.5 rounded-md transition disabled:opacity-40"
            style={{ background: canRun ? "var(--color-violet)" : "transparent", color: canRun ? "#15121d" : COLOR.faint, border: canRun ? "none" : "1px solid var(--color-hair)" }}
          >
            {canRun ? "✦ Run dream consolidation" : "available after a completed run"}
          </button>
        </>
      )}
      {dream && (
        <div className="mt-2">
          <div className="flex gap-1.5">
            <span className="chip" style={{ color: COLOR.violet, borderColor: `${COLOR.violet}66` }}>merged {dream.merged}</span>
            <span className="chip" style={{ color: COLOR.violet, borderColor: `${COLOR.violet}66` }}>deduped {dream.deduped}</span>
          </div>
          <div className="mt-2 rounded-md border p-2 text-[11px] leading-snug" style={{ borderColor: `${COLOR.violet}44`, background: "rgba(154,140,255,0.05)", color: COLOR.fog2 }}>
            <span className="text-[var(--color-violet)] font-semibold">insight ▸ </span>
            {dream.insight}
          </div>
        </div>
      )}
    </div>
  );
}

function ConfirmModal({ pending, onAllow, onDeny, onHide }: { pending: PendingAction; onAllow: () => void; onDeny: () => void; onHide: () => void }) {
  const argStr = JSON.stringify(pending.input, null, 2);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onHide(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onHide]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: "rgba(10,8,6,0.72)", backdropFilter: "blur(3px)" }} onClick={onHide}>
      <div className="modal-in glow-clay rounded-xl max-w-lg w-full panel" style={{ borderColor: "var(--color-clay)" }} onClick={(e) => e.stopPropagation()}>
        <div className="px-5 py-3 border-b hair flex items-center gap-2">
          <span className="status-dot pulse" style={{ background: COLOR.clay }} />
          <h3 className="text-[14px] font-bold tracking-wide flex-1" style={{ color: COLOR.clay }}>
            requires_action · human in the loop
          </h3>
          <button onClick={onHide} title="Hide (session stays paused; reopen from the top bar)" className="text-[16px] leading-none px-1 text-[var(--color-mute)] hover:text-[var(--color-fog)]">
            ✕
          </button>
        </div>
        <div className="px-5 py-4">
          <p className="text-[12.5px] text-[var(--color-fog2)] leading-relaxed">
            The coordinator paused the session (<span className="font-mono" style={{ color: COLOR.clay }}>session.status_idle · stop_reason=requires_action</span>) before a sensitive, customer-visible MCP call:
          </p>
          <pre className="mt-2.5 rounded-md border hair p-3 font-mono text-[11.5px] scroll-thin" style={{ background: "var(--color-ink)", color: COLOR.orchid, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
{pending.server}.{pending.tool}({argStr})
          </pre>
          {pending.rationale && <p className="text-[11px] text-[var(--color-mute)] mt-2 leading-snug"><span style={{ color: COLOR.fog2 }}>coordinator:</span> {pending.rationale}</p>}
          <p className="text-[11.5px] text-[var(--color-fog2)] mt-3">Approving sends this event back into the session:</p>
          <pre className="mt-1.5 rounded-md border hair p-2.5 font-mono text-[11px] overflow-x-auto" style={{ background: "var(--color-ink)", color: COLOR.clay, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
{`user.tool_confirmation { tool_use_id: "${pending.tool_use_id}", result: "allow" }`}
          </pre>
        </div>
        <div className="px-5 py-3 border-t hair flex items-center justify-between gap-2.5">
          <button onClick={onHide} className="text-[12.5px] px-3 py-1.5 rounded-md text-[var(--color-mute)] hover:text-[var(--color-fog2)]" title="Esc">
            Hide for now
          </button>
          <div className="flex items-center gap-2.5">
            <button onClick={onDeny} className="text-[13px] px-3.5 py-1.5 rounded-md border" style={{ borderColor: `${COLOR.red}66`, color: COLOR.red }}>
              Deny
            </button>
            <button onClick={onAllow} className="text-[13px] font-semibold px-4 py-1.5 rounded-md" style={{ background: COLOR.clay, color: "#1a120d" }}>
              Approve &amp; send update
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function PanelTitle({ children }: { children: React.ReactNode }) {
  return <h2 className="text-[12px] font-semibold tracking-[0.12em] text-[var(--color-fog2)]">{children}</h2>;
}
function SubLabel({ children, color }: { children: React.ReactNode; color: EventColor }) {
  return (
    <div className="mt-3 text-[10px] uppercase tracking-wider font-semibold" style={{ color: COLOR[color] }}>
      {children}
    </div>
  );
}
function ToolChip({ label, on, color }: { label: string; on: boolean; color: EventColor }) {
  return (
    <span className="font-mono text-[11px] px-2 py-0.5 rounded transition" style={{ border: `1px solid ${on ? COLOR[color] : "var(--color-hair)"}`, color: on ? COLOR[color] : COLOR.faint, background: on ? `${COLOR[color]}12` : "transparent" }}>
      {on ? "● " : "○ "}
      {label}
    </span>
  );
}
function Muted({ children }: { children: React.ReactNode }) {
  return <span className="text-[10.5px] text-[var(--color-faint)] font-mono">{children}</span>;
}
