/**
 * Recorded model decisions for the REPLAY landing run.
 *
 * Keyed by `${thread}:${assistantTurnIndex}`. Only the model's text + tool-call
 * decisions are recorded here; the tools, MCP server, memory store, grader, and
 * vault all execute for real against these outputs (see providers/replay.ts).
 *
 * The first postmortem draft (coordinator:2) deliberately omits a specific
 * metric, so the REAL grader returns needs_revision; the revision
 * (coordinator:3) adds the metrics and the REAL grader returns satisfied. That
 * iterate-then-pass loop is a genuine grade, not a script.
 */

interface FixtureTurn {
  text?: string;
  tool_calls?: { id: string; name: string; arguments: string }[];
  in?: number;
  out?: number;
}

const a = (o: Record<string, unknown>) => JSON.stringify(o);

export const FIXTURE: Record<string, FixtureTurn> = {
  "main:0": {
    text: "Opening INC-4042. Handing the investigation to the investigator before touching the status page.",
    in: 612,
    out: 88,
    tool_calls: [
      {
        id: "call_c0_delegate",
        name: "delegate",
        arguments: a({
          task: "Investigate INC-4042: elevated 5xx on /v1/charges (~6% of checkouts failing). Inspect the payments-gateway config and recent logs, pull live metrics, and check memory for similar prior incidents. Return the root cause, the single most telling metric, and any relevant prior postmortem id.",
        }),
      },
    ],
  },

  "investigator:0": {
    text: "Starting with the gateway config, live metrics for the gateway, and a scan of the memory store.",
    in: 540,
    out: 76,
    tool_calls: [
      { id: "call_i0_read", name: "read", arguments: a({ path: "/workspace/northwind/config/gateway.yaml" }) },
      { id: "call_i0_metrics", name: "query_metrics", arguments: a({ service: "payments-gateway" }) },
      { id: "call_i0_glob", name: "glob", arguments: a({ pattern: "/mnt/memory/incidents/*" }) },
    ],
  },

  "investigator:1": {
    text: "Config shows the ledger_db pool max was lowered 50 to 20 in deploy a41f9c. Pulling the error logs, the matching prior postmortem, and the public status page.",
    in: 980,
    out: 96,
    tool_calls: [
      { id: "call_i1_grep", name: "grep", arguments: a({ pattern: "acquire timeout|exhausted|saturation|503", path_glob: "/workspace/northwind/logs/*" }) },
      { id: "call_i1_prior", name: "read", arguments: a({ path: "/mnt/memory/incidents/INC-3911.md" }) },
      { id: "call_i1_sp", name: "statuspage__get_incidents", arguments: a({ limit: 5 }) },
    ],
  },

  "investigator:2": {
    in: 1420,
    out: 180,
    text: [
      "Findings for INC-4042:",
      "- Root cause: deploy a41f9c lowered the ledger_db connection pool max from 50 to 20 on payments-gateway. Under peak load the pool saturated; /v1/charges requests exceeded the 800ms acquire timeout and returned 503.",
      "- Key metric: payments-gateway p99 4,210ms, ledger_db pool 20/20 (100% saturation), error rate 6.2% (query_metrics and the logs agree).",
      "- Prior art: INC-3911 (2026-05-02) was the same class of pool exhaustion and recommended pool max >= 50 plus a saturation alert. INC-3911b is a duplicate of it.",
      "- Recommendation: publish an 'identified' status update, then restore pool max to 50.",
    ].join("\n"),
  },

  "main:1": {
    text: "Root cause confirmed (ledger_db pool exhaustion from deploy a41f9c). Publishing an 'identified' status update. This is customer-visible, so it needs your approval before it sends.",
    in: 1610,
    out: 120,
    tool_calls: [
      {
        id: "call_c1_post",
        name: "statuspage__post_status_update",
        arguments: a({
          severity: "identified",
          message:
            "We've identified the cause of elevated payment errors (a recent database connection-limit change) and are rolling out a fix. Some checkouts may briefly fail; we'll post another update shortly.",
        }),
      },
    ],
  },

  // After approval + the status update posts, write the postmortem (DRAFT: no metric -> grader fails it).
  "main:2": {
    text: "Status update published. Writing the postmortem to the memory store.",
    in: 1740,
    out: 150,
    tool_calls: [
      {
        id: "call_c2_write",
        name: "write",
        arguments: a({
          path: "/mnt/memory/incidents/INC-4042.md",
          summary: "INC-4042 ledger_db pool exhaustion (draft)",
          content:
            "# INC-4042 postmortem (2026-06-28)\nRoot cause: deploy a41f9c lowered the ledger_db connection pool on payments-gateway, so the pool was exhausted under peak load and /v1/charges requests timed out acquiring a connection and returned 503s. Same failure class as INC-3911.\nMitigation: restore the ledger_db pool to its prior size and add an alert before it fills again. Owner: payments-platform.",
        }),
      },
    ],
  },

  // Revision after the grader flags the missing metric (passes).
  "main:3": {
    text: "Adding the specific metrics the grader flagged, then re-saving.",
    in: 1980,
    out: 175,
    tool_calls: [
      {
        id: "call_c3_write",
        name: "write",
        arguments: a({
          path: "/mnt/memory/incidents/INC-4042.md",
          summary: "INC-4042 ledger_db pool exhaustion",
          content:
            "# INC-4042 postmortem (2026-06-28)\nRoot cause: deploy a41f9c lowered the ledger_db connection pool max from 50 to 20 on payments-gateway. Under peak load the pool hit 20/20 (100% saturation); /v1/charges requests exceeded the 800ms acquire timeout, driving p99 latency to 4,210ms and a 6.2% error rate (503s).\nMitigation: restore pool max to 50 and alert on sustained saturation > 85%. Same class as INC-3911 (2026-05-02), which made the same recommendation. Owner: payments-platform.",
        }),
      },
    ],
  },

  "main:4": {
    in: 2210,
    out: 96,
    text: "INC-4042 triaged: ledger_db connection-pool exhaustion from deploy a41f9c. Status update published after your approval, and the postmortem is in /mnt/memory/incidents/INC-4042.md (graded satisfied on the second pass). Recommended fix: restore pool max to 50 and add a saturation alert. You can run a dream pass to merge the duplicate INC-3911 entries in memory.",
  },
};
