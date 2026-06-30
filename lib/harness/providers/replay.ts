/**
 * Replay inference provider (the cached landing run).
 *
 * Returns recorded model decisions (text + tool_calls) from a fixture, keyed by
 * `${thread}:${assistantTurnIndex}` where the turn index is recomputed from the
 * message history -- so replay survives the requires_action pause/resume with no
 * extra cursor to serialize.
 *
 * IMPORTANT honesty note: only the MODEL'S tokens are recorded. Everything else
 * in the loop runs for real against this provider's output -- the tools execute,
 * the MCP server enforces auth/rate-limit, the memory store is read/written, and
 * the grader genuinely scores the artifact (so the first-draft-fails ->
 * revise-passes loop is a real grade, not a scripted one).
 */

import type { ChatMessage, CompletionResult, InferenceProvider, ThreadId, ToolSpec } from "../types";
import { FIXTURE } from "../../scenario/fixtures";

export class ReplayProvider implements InferenceProvider {
  readonly source = "replay" as const;

  async complete(req: { model: string; messages: ChatMessage[]; tools: ToolSpec[]; thread: ThreadId }): Promise<CompletionResult> {
    const turn = req.messages.filter((m) => m.role === "assistant").length;
    const key = `${req.thread}:${turn}`;
    const rec = FIXTURE[key];
    // Small deterministic delay so the console streams legibly rather than dumping.
    await new Promise((r) => setTimeout(r, 380));
    if (!rec) {
      return { text: "(replay: no further recorded turns)", tool_calls: [], finish_reason: "stop", usage: usage(), source: "replay" };
    }
    return {
      text: rec.text ?? "",
      tool_calls: (rec.tool_calls ?? []).map((t) => ({ id: t.id, type: "function" as const, function: { name: t.name, arguments: t.arguments } })),
      finish_reason: (rec.tool_calls && rec.tool_calls.length ? "tool_calls" : "stop"),
      usage: usage(rec.in, rec.out),
      source: "replay",
    };
  }
}

function usage(input = 0, output = 0) {
  return { input_tokens: input, output_tokens: output, cache_read_input_tokens: 0 };
}
