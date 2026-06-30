/**
 * Rubric-driven outcome / grader loop -- the self-hosted analog of Managed
 * Agents `user.define_outcome` + the grader (span.outcome_evaluation_*).
 *
 * The grader is GENUINELY REAL and provider-independent: it inspects the
 * postmortem the agent actually wrote and checks five criteria
 * programmatically. So even in replay (recorded model text), the
 * satisfied / needs_revision decision is computed from the real artifact --
 * the first draft really fails "cites a specific metric", the revision really
 * passes. Only the model's prose is recorded; the grade is live.
 */

import type { RubricCriterion } from "./types";

export const OUTCOME_DESCRIPTION =
  "Write an INC-4042 postmortem to /mnt/memory that an on-call engineer could act on.";

export const RUBRIC = `Postmortem must:
1. State a concrete root cause.
2. Cite a specific observed metric value (e.g. p99 ms, error %, or pool used/max).
3. Reference the relevant prior postmortem if one exists.
4. Propose a concrete mitigation / recommendation.
5. Be concise: 120 words or fewer.`;

const METRIC_RX = /(4,?210\s*ms|p99|20\/20|6\.2\s*%|saturation)/i;
const PRIOR_RX = /INC-3911/i;

export function gradePostmortem(markdown: string): { result: "satisfied" | "needs_revision"; criteria: RubricCriterion[]; explanation: string } {
  const text = markdown || "";
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const lower = text.toLowerCase();

  const criteria: RubricCriterion[] = [
    {
      id: "root_cause",
      label: "States a concrete root cause",
      passed: /root cause/i.test(text) && text.replace(/.*root cause[:\s]*/i, "").trim().length > 20,
      detail: "looks for a 'Root cause' line with substantive content",
    },
    {
      id: "cites_metric",
      label: "Cites a specific observed metric",
      passed: METRIC_RX.test(text),
      detail: "looks for p99 / 4,210ms / 20/20 / 6.2% / saturation",
    },
    {
      id: "references_prior",
      label: "References the relevant prior postmortem",
      passed: PRIOR_RX.test(text),
      detail: "looks for INC-3911 (the prior pool-exhaustion incident)",
    },
    {
      id: "proposes_mitigation",
      label: "Proposes a concrete mitigation",
      passed: /(mitigation|fix|recommend|remediat)/i.test(lower) && words > 25,
      detail: "looks for a mitigation / fix / recommendation",
    },
    {
      id: "concise",
      label: "Concise (<= 120 words)",
      passed: words > 0 && words <= 120,
      detail: `measured ${words} words`,
    },
  ];

  const failed = criteria.filter((c) => !c.passed);
  const result = failed.length === 0 ? "satisfied" : "needs_revision";
  const explanation = failed.length === 0 ? `All ${criteria.length} criteria met (${words} words).` : `Needs revision: ${failed.map((c) => c.id).join(", ")} not yet met.`;
  return { result, criteria, explanation };
}
