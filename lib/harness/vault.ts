/**
 * Vault-style credential boundary.
 *
 * In Managed Agents, a vault stores credentials that Anthropic injects into the
 * outbound request AT EGRESS -- code running in the sandbox (including anything
 * the model writes) never sees the secret, even under prompt injection.
 *
 * This is the self-hosted analog of that boundary: the statuspage MCP bearer
 * token lives server-side only (env or a demo default) and is handed to the MCP
 * transport at call time. It is never placed in the model's system prompt,
 * messages, or tool inputs, and is never returned to the browser. The console
 * shows a `vault.access` event with the credential SEALED (handle only) so the
 * boundary is legible without leaking anything.
 */

export interface SealedCredential {
  handle: string; // safe to display: e.g. "vault:statuspage#mcp_oauth"
  serverUrl: string;
  // The real token is closed over here; callers get it only via `useToken`.
  useToken<T>(fn: (bearer: string) => T): T;
}

export function openStatuspageCredential(): SealedCredential {
  // Server-side only. Defaults to a demo token so replay/local runs work; in a
  // real deployment this would be a per-end-user OAuth token from the vault.
  const token = process.env.STATUSPAGE_MCP_TOKEN || "demo_sealed_token_do_not_log";
  return {
    handle: "vault:statuspage#mcp_oauth",
    serverUrl: "https://statuspage.northwind.internal/mcp",
    useToken<T>(fn: (bearer: string) => T): T {
      return fn(token);
    },
  };
}

/** A display-safe fingerprint so the UI can prove a token exists without showing it. */
export function fingerprint(cred: SealedCredential): string {
  return cred.useToken((t) => {
    let h = 0;
    for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0;
    return `sha-ish:${(h >>> 0).toString(16).padStart(8, "0")}`;
  });
}
