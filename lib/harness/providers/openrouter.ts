/**
 * OpenRouter inference provider (the LIVE path).
 *
 * OpenRouter normalizes every model to the OpenAI Chat Completions schema, so we
 * POST {model, messages, tools, tool_choice} to /api/v1/chat/completions with a
 * Bearer key and read back choices[0].message.tool_calls + finish_reason.
 *
 * The key is read from process.env.OPENROUTER_API_KEY at request time. It is
 * NEVER hardcoded, logged, or returned to the client. If absent, this provider
 * is never constructed (the route falls back to replay).
 */

import type { ChatMessage, CompletionResult, InferenceProvider, ThreadId, ToolSpec } from "../types";

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";

export class OpenRouterProvider implements InferenceProvider {
  readonly source = "openrouter" as const;
  constructor(private apiKey: string, private referer: string) {}

  async complete(req: { model: string; messages: ChatMessage[]; tools: ToolSpec[]; thread: ThreadId }): Promise<CompletionResult> {
    const body = {
      model: req.model,
      messages: req.messages,
      tools: req.tools.length ? req.tools : undefined,
      tool_choice: req.tools.length ? "auto" : undefined,
      // Opus 4.8 extended reasoning via OpenRouter's unified reasoning param.
      reasoning: { enabled: true },
    };
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": this.referer,
        "X-Title": "Aegis Agent Console",
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`OpenRouter ${res.status}: ${detail.slice(0, 400)}`);
    }
    const json = (await res.json()) as OpenRouterResponse;
    const choice = json.choices?.[0];
    const msg = choice?.message;
    const usage = json.usage || { prompt_tokens: 0, completion_tokens: 0 };
    return {
      text: typeof msg?.content === "string" ? msg.content : "",
      reasoning: typeof msg?.reasoning === "string" ? msg.reasoning : undefined,
      tool_calls: (msg?.tool_calls ?? []).map((t) => ({ id: t.id, type: "function", function: { name: t.function.name, arguments: t.function.arguments } })),
      finish_reason: normalizeFinish(choice?.finish_reason),
      usage: {
        input_tokens: usage.prompt_tokens ?? 0,
        output_tokens: usage.completion_tokens ?? 0,
        cache_read_input_tokens: usage.prompt_tokens_details?.cached_tokens ?? 0,
      },
      source: "openrouter",
    };
  }
}

function normalizeFinish(f?: string): CompletionResult["finish_reason"] {
  if (f === "tool_calls" || f === "stop" || f === "length" || f === "content_filter" || f === "error") return f;
  return "stop";
}

interface OpenRouterResponse {
  choices?: Array<{
    finish_reason?: string;
    message?: { content?: string | null; reasoning?: string | null; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> };
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
}
