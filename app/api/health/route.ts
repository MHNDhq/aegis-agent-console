export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const liveAvailable = !!process.env.OPENROUTER_API_KEY;
  return Response.json({
    ok: true,
    liveAvailable,
    defaultMode: liveAvailable ? "live" : "replay",
    coordinatorModel: process.env.OPENROUTER_COORDINATOR_MODEL || "anthropic/claude-opus-4.8",
    delegateModel: process.env.OPENROUTER_DELEGATE_MODEL || "anthropic/claude-opus-4.8",
    note: liveAvailable
      ? "OPENROUTER_API_KEY detected; live Claude inference via OpenRouter is enabled."
      : "No OPENROUTER_API_KEY set; serving a real, labelled cached run (replay). Set the key to enable live inference.",
  });
}
