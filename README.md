# Aegis: a self-hosted Claude Agent SDK agent on the Managed Agents primitives

A real, deployed agent that demonstrates the canonical Claude Managed Agents
primitives end to end, running on a **self-hosted Claude-Agent-SDK-pattern**
harness backed by **OpenRouter** inference.

The scenario: an **incident-triage agent** for a fictional payments SaaS. A
coordinator agent receives an incident, delegates investigation to a sub-agent,
the sub-agent inspects logs/config/metrics and recalls a prior incident from a
memory store, the coordinator pauses for human approval before publishing a
customer-visible status update, writes a postmortem, and a rubric grader checks
the postmortem and sends it back for one revision before accepting it.

> **What this is and isn't.** OpenRouter is **inference only**. It does not host
> Anthropic's Managed Agents runtime (vaults/dreams/outcomes live only on
> `api.anthropic.com`). So this is **not** the hosted harness. It is a faithful,
> self-hosted re-implementation of that harness's contract: the same primitives,
> the same session event taxonomy, the same `requires_action → user.tool_confirmation`
> round-trip, so the production target (the hosted harness) is a swap of the
> execution layer, not a rewrite of the design.

## Run it live (or replay)

```bash
npm install --legacy-peer-deps
npm run dev          # http://localhost:3000  (serves a real, labelled REPLAY run)
```

Replay mode needs no API key: the agent loop, tools, MCP server (auth +
rate-limit), memory store, vault boundary and the rubric grader **all execute for
real**. Only the model's tokens are recorded. The grade is genuinely live: the
first postmortem draft fails the rubric, the revision passes.

To enable **live Claude inference via OpenRouter**, set the key (it is read from
the environment at request time and is never hardcoded, logged, or committed):

```bash
# Vercel:    Project → Settings → Environment Variables → OPENROUTER_API_KEY
# or CLI:    vercel env add OPENROUTER_API_KEY
# local:     export OPENROUTER_API_KEY=sk-or-...
```

Then the **LIVE** toggle in the top bar lights up and "Run triage" performs real
agent turns through `anthropic/claude-sonnet-4.6` (coordinator) and
`anthropic/claude-haiku-4.5` (delegate / grader).

Headless end-to-end probe (with the dev server running):

```bash
npm run agent:run    # starts a run, auto-approves requires_action, runs a dream pass
```

## The primitives, and where each one lives

| Primitive (Managed Agents) | In this repo |
| --- | --- |
| Coordinator + delegate (multiagent) | `lib/harness/agents.ts`, `runDelegate()` in `lib/harness/query.ts` (sub-agent thread) |
| Persistent **memory store** at `/mnt/memory/` | `lib/harness/memory.ts`, seeded in `lib/scenario/filesystem.ts` (prior-session postmortems) |
| Built-in **agent toolset** (`agent_toolset_20260401`: read/grep/glob/write) | `lib/harness/tools/builtin.ts` |
| **Custom tool** | `query_metrics` in `lib/harness/query.ts` + `lib/scenario/metrics.ts` |
| **Custom MCP server** (auth + rate-limit + observability) | `lib/harness/tools/mcpServer.ts` (`tools/list` + `tools/call`, bearer auth, token-bucket, structured logs) |
| **Session event stream** | the full taxonomy in `lib/harness/types.ts`, streamed as SSE by `app/api/agent/route.ts`, consumed in `app/page.tsx` |
| **`requires_action` → `user.tool_confirmation`** | the gate on `statuspage.post_status_update` in `query.ts`; the modal + resume in `app/page.tsx` |
| **Outcome + rubric grader** | `lib/harness/grader.ts` + the grade loop in `query.ts` |
| **Vault** credential boundary | `lib/harness/vault.ts` (token sealed server-side, injected at MCP egress) |
| **Dreaming** (research preview, `dreaming-2026-04-21`) | `lib/harness/dream.ts` (memory consolidation: read store + sessions → new store) |

## Fidelity to the real surface

The harness mirrors the **Claude Agent SDK** shape (`query()`, `tool()`,
`createSdkMcpServer()`, the `canUseTool`/`permissionMode` gate, the `agents`
sub-agent option) and the **Managed Agents** event model verbatim:
`session.status_running` / `session.status_idle` (with
`stop_reason.type: "requires_action"`), `agent.tool_use` /
`agent.mcp_tool_use` (with `evaluated_permission: "ask"`),
`agent.custom_tool_use` → `user.custom_tool_result`,
`span.model_request_*`, `session.thread_created`,
`span.outcome_evaluation_*`, and the `managed-agents-2026-04-01` /
`dreaming-2026-04-21` beta surfaces. Model ids and the OpenRouter request shape
(OpenAI-compatible `/chat/completions`, `tool_calls`, `finish_reason`) were
verified against the live docs.

## Honest "what's real vs recorded"

- **Real in every mode:** the agent control flow; coordinator→delegate threading;
  all tool execution (read/grep/glob/write over the container FS); the MCP server
  and its auth/rate-limit/observability; the memory store reads and writes; the
  vault egress boundary; and the rubric grader (it inspects the artifact the agent
  actually wrote: the first-draft-fails-then-revises loop is a live grade).
- **Recorded in replay (the default landing run):** only the model's text and
  tool-call decisions, so the URL is never a dead auth wall. Set
  `OPENROUTER_API_KEY` and switch to **LIVE** for genuine inference.
- **Architecture-noted (not run here):** the hosted vault OAuth flow and the
  hosted dreaming pipeline are reproduced as faithful local analogs; on the hosted
  harness they are managed infrastructure.

## Stack

Next.js (App Router) · TypeScript · Tailwind · deployed on Vercel. The agent
route is a streaming Node function (`maxDuration` raised for the agent loop).
No secrets in the repo; `OPENROUTER_API_KEY` is supplied via the environment.
