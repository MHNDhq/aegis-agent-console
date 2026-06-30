import { runAgent, runDream } from "@/lib/harness/query";
import type { AgentEvent, MemoryFile } from "@/lib/harness/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

interface Body {
  action?: "run" | "resume" | "dream";
  mode?: "replay" | "live";
  resume?: string;
  confirmation?: "allow" | "deny";
  memory?: MemoryFile[];
}

export async function POST(req: Request): Promise<Response> {
  let body: Body = {};
  try {
    body = (await req.json()) as Body;
  } catch {
    body = {};
  }

  const action = body.action ?? "run";
  const liveAvailable = !!process.env.OPENROUTER_API_KEY;
  // Replay unless the caller explicitly asks for live AND the key is present.
  const mode: "replay" | "live" = body.mode === "live" && liveAvailable ? "live" : "replay";
  const referer = (() => {
    try {
      return new URL(req.url).origin;
    } catch {
      return "https://localhost";
    }
  })();

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (e: AgentEvent) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
        } catch {
          /* stream closed */
        }
      };
      // open the stream immediately so the client renders without buffering
      controller.enqueue(encoder.encode(`: open ${mode}\n\n`));
      try {
        if (action === "dream") {
          await runDream(body.memory ?? [], emit);
        } else {
          await runAgent({ mode, referer, resume: body.resume, confirmation: body.confirmation }, emit);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        emit({ type: "agent.message", id: "err", ts: Date.now(), thread: "main", agent_name: "system", text: `Run error: ${message}` });
        emit({ type: "run.complete", id: "errdone", ts: Date.now(), status: "done", summary: `error: ${message}` });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
