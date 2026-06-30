/**
 * Backing data for the `query_metrics` custom tool.
 *
 * Deterministic, seeded series so the demo is reproducible and the grader's
 * "cites a specific metric" check is meaningful: the payments-gateway p99 spikes
 * to 4,210ms with the ledger_db connection pool pinned at 20/20 (saturated),
 * which matches the logs and config in the virtual filesystem.
 */

export interface MetricSnapshot {
  service: string;
  window: string;
  p50_ms: number;
  p95_ms: number;
  p99_ms: number;
  error_rate_pct: number;
  active_connections: string; // "used/max"
  saturation_pct: number;
  note: string;
}

const DATA: Record<string, MetricSnapshot> = {
  "payments-gateway": {
    service: "payments-gateway",
    window: "last_15m",
    p50_ms: 240,
    p95_ms: 1980,
    p99_ms: 4210,
    error_rate_pct: 6.2,
    active_connections: "20/20",
    saturation_pct: 100,
    note: "ledger_db pool saturated; acquire timeouts driving 503s on /v1/charges",
  },
  "ledger-db": {
    service: "ledger-db",
    window: "last_15m",
    p50_ms: 9,
    p95_ms: 22,
    p99_ms: 41,
    error_rate_pct: 0.0,
    active_connections: "20/20",
    saturation_pct: 100,
    note: "DB healthy per-query; all 20 gateway pool slots in use, wait queue building",
  },
  "fraud-svc": {
    service: "fraud-svc",
    window: "last_15m",
    p50_ms: 60,
    p95_ms: 140,
    p99_ms: 210,
    error_rate_pct: 0.1,
    active_connections: "12/40",
    saturation_pct: 30,
    note: "nominal",
  },
};

export function queryMetrics(service: string, _window?: string): MetricSnapshot {
  const key = service.trim().toLowerCase().replace(/_/g, "-");
  const hit = DATA[key];
  if (hit) return hit;
  // Unknown service -> honest empty snapshot rather than fabricated numbers.
  return {
    service,
    window: _window || "last_15m",
    p50_ms: 0,
    p95_ms: 0,
    p99_ms: 0,
    error_rate_pct: 0,
    active_connections: "0/0",
    saturation_pct: 0,
    note: `no metrics series for "${service}" (known: payments-gateway, ledger-db, fraud-svc)`,
  };
}
