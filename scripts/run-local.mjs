#!/usr/bin/env node
/**
 * Headless probe of the agent route. Run the dev server first (`npm run dev`),
 * then `npm run agent:run`. It starts a triage run, auto-approves the
 * requires_action status-update, prints every session event, then runs a dream
 * pass -- a full end-to-end exercise of the functional core from the terminal.
 *
 *   BASE=http://localhost:3000 MODE=replay npm run agent:run
 */

const BASE = process.env.BASE || "http://localhost:3000";
const MODE = process.env.MODE || "replay";

const C = { reset: "\x1b[0m", dim: "\x1b[2m", clay: "\x1b[38;5;173m", green: "\x1b[38;5;108m", gold: "\x1b[38;5;179m", violet: "\x1b[38;5;141m", blue: "\x1b[38;5;75m" };
const colorFor = (t) =>
  t.startsWith("run.") || t.includes("outcome") ? C.green : t.includes("requires") || t.includes("confirmation") || t.includes("mcp") ? C.clay : t.startsWith("session") || t.includes("thread") ? C.violet : t.startsWith("agent.custom") ? C.blue : C.dim;

let resumeToken = null;
let lastMemory = [];
let pendingId = null;

async function stream(body, onEvent) {
  const res = await fetch(`${BASE}/api/agent`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const dl = chunk.split("\n").find((l) => l.startsWith("data:"));
      if (dl) {
        try {
          onEvent(JSON.parse(dl.slice(5).trim()));
        } catch {}
      }
    }
  }
}

function summarize(e) {
  if (e.type === "agent.message") return e.text.split("\n")[0].slice(0, 90);
  if (e.type === "agent.tool_use" || e.type === "agent.custom_tool_use") return `${e.tool}(${Object.keys(e.input).join(",")})`;
  if (e.type === "agent.mcp_tool_use") return `${e.server}.${e.tool} [perm=${e.evaluated_permission}]`;
  if (e.type === "span.outcome_evaluation_end") return `iter ${e.iteration} → ${e.result}`;
  if (e.type === "vault.access") return e.credential;
  if (e.type === "mcp.log") return `${e.line.tool} ${e.line.status} ${e.line.latency_ms}ms auth=${e.line.auth}`;
  if (e.type === "memory.updated") return `${e.files.length} files`;
  if (e.type === "session.status_idle") return e.stop_reason.type;
  if (e.type === "run.complete") return e.status + (e.summary ? " · " + e.summary : "");
  if (e.type === "dream.end") return `merged ${e.merged} deduped ${e.deduped}`;
  return "";
}

function onEvent(e) {
  if (e.type === "memory.updated") lastMemory = e.files;
  if (e.type === "session.status_idle" && e.stop_reason?.type === "requires_action") pendingId = e.pending_action?.tool_use_id;
  if (e.type === "run.complete" && e.status === "paused") resumeToken = e.resume_token;
  if (e.type === "primitive.fired") return;
  const c = colorFor(e.type);
  console.log(`${c}${e.type.padEnd(30)}${C.reset} ${C.dim}${summarize(e)}${C.reset}`);
}

(async () => {
  console.log(`\n▶ triage run (mode=${MODE}) against ${BASE}\n`);
  await stream({ action: "run", mode: MODE }, onEvent);

  if (resumeToken) {
    console.log(`\n${C.clay}⟢ auto-approving requires_action (tool_use_id=${pendingId})${C.reset}\n`);
    await stream({ action: "resume", mode: MODE, resume: resumeToken, confirmation: "allow" }, onEvent);
  }

  console.log(`\n✦ dream consolidation\n`);
  await stream({ action: "dream", memory: lastMemory }, onEvent);

  console.log(`\n${C.green}done. memory store now has ${lastMemory.length} files.${C.reset}\n`);
})().catch((e) => {
  console.error("probe failed:", e.message);
  process.exit(1);
});
