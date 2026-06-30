/**
 * The session container's virtual filesystem.
 *
 * In the hosted Managed Agents runtime, the agent's built-in toolset
 * (agent_toolset_20260401: read/grep/glob/write/...) operates on a per-session
 * container, and an attached memory store is FUSE-mounted at
 * /mnt/memory/<store-name>/. This module reproduces that surface: an in-memory
 * file tree the built-in tools read/grep/glob/write against, with the memory
 * store mounted at /mnt/memory/incidents/.
 *
 * The memory store is SEEDED with prior-session postmortems so the
 * read-across-sessions path is genuinely exercised: the investigator recalls
 * INC-3911 (a prior pool-exhaustion incident) to inform this diagnosis.
 */

import type { MemoryFile } from "../harness/types";

export const MEMORY_STORE = "incidents";
export const MEMORY_MOUNT = `/mnt/memory/${MEMORY_STORE}`;

export interface SeedFile {
  path: string;
  content: string;
}

// ---- workspace (logs + config the investigator reads/greps) ----
export const WORKSPACE_FILES: SeedFile[] = [
  {
    path: "/workspace/northwind/config/gateway.yaml",
    content: `service: payments-gateway
region: us-east-1
upstream:
  ledger_db:
    host: ledger.internal
    # CHANGE 2026-06-28T13:50Z (deploy a41f9c): lowered for a cost test
    connection_pool:
      max: 20        # was: 50
      min: 5
      acquire_timeout_ms: 800
  fraud_svc:
    host: fraud.internal
    connection_pool: { max: 40, min: 10 }
timeouts:
  request_ms: 5000
`,
  },
  {
    path: "/workspace/northwind/logs/gateway-2026-06-28.log",
    content: [
      "2026-06-28T14:02:11Z INFO  pool[ledger_db] acquired=18 idle=2 wait_q=0",
      "2026-06-28T14:06:44Z WARN  pool[ledger_db] acquired=20 idle=0 wait_q=14 acquire_wait_ms=742",
      "2026-06-28T14:07:02Z ERROR pool[ledger_db] acquire timeout after 800ms (wait_q=31)",
      "2026-06-28T14:07:02Z ERROR handler /v1/charges 503 upstream_pool_exhausted dur_ms=4210",
      "2026-06-28T14:07:05Z ERROR pool[ledger_db] acquire timeout after 800ms (wait_q=37)",
      "2026-06-28T14:08:13Z WARN  pool[ledger_db] saturation=100% for 92s",
      "2026-06-28T14:09:01Z INFO  fraud_svc pool ok acquired=12 idle=28",
    ].join("\n"),
  },
  {
    path: "/workspace/northwind/alerts/INC-4042.json",
    content: JSON.stringify(
      {
        id: "INC-4042",
        opened: "2026-06-28T14:07:30Z",
        service: "payments-gateway",
        symptom: "Elevated 5xx on /v1/charges; checkout failing for ~6% of attempts",
        severity_guess: "sev2",
        pager: "on-call-payments",
      },
      null,
      2,
    ),
  },
];

// ---- memory store seed (prior-session postmortems) ----
function mf(name: string, summary: string, content: string, origin: MemoryFile["origin"] = "prior-session"): MemoryFile {
  return { path: `${MEMORY_MOUNT}/${name}`, origin, summary, content, bytes: Buffer.byteLength(content) };
}

const SEED: MemoryFile[] = [
  mf(
    "INDEX.md",
    "Index of incident postmortems",
    `# Incident postmortems index
- INC-3911 (2026-05-02) ledger_db connection pool exhaustion -> p99 spike
- INC-3911b (2026-05-02) dup: pool exhaustion (same incident, re-filed)
- INC-2204 (2026-03-18) expired TLS cert on fraud.internal
`,
  ),
  mf(
    "INC-3911.md",
    "Prior pool-exhaustion incident; recommended a saturation alert + min pool floor",
    `# INC-3911 postmortem (2026-05-02)
Root cause: ledger_db connection pool saturated under peak load after an
autoscaling change reduced effective pool headroom. p99 reached 3,800ms.
Fix: raised pool max back to 50; added a saturation>85% alert.
Recommendation: never run ledger_db pool max below 50 in us-east-1; alert on
sustained saturation. Owner: payments-platform.
`,
  ),
  mf(
    "INC-3911b.md",
    "Duplicate of INC-3911 (re-filed); a dream pass should merge this away",
    `# INC-3911b (2026-05-02)
Duplicate entry. Same pool exhaustion event as INC-3911, re-filed by a second
responder. Kept here on purpose to show what a dream consolidation removes.
`,
  ),
  mf(
    "INC-2204.md",
    "Unrelated: expired TLS cert on fraud.internal",
    `# INC-2204 postmortem (2026-03-18)
Root cause: expired TLS certificate on fraud.internal. Unrelated to pooling.
Fix: rotated cert; added a 21-day expiry alert.
`,
  ),
];

/** Fresh deep copy of the seed (safe to mutate / serialize across the resume boundary). */
export function freshMemorySeed(): MemoryFile[] {
  return SEED.map((f) => ({ ...f }));
}
