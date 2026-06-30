/**
 * Dream-style memory consolidation -- the self-hosted analog of the Managed
 * Agents research-preview "dreaming" feature (dreaming-2026-04-21):
 *   "A dream reads an existing memory store alongside past session transcripts,
 *    then produces a NEW, reorganized memory store: duplicates merged, stale or
 *    contradicted entries replaced, and new insights surfaced. The input store
 *    is never modified."
 *
 * Faithful to that contract: the input store is read-only; this returns a NEW
 * file set. It merges the INC-3911 / INC-3911b duplicate, rebuilds the INDEX,
 * and surfaces a cross-incident insight. Deterministic so the demo is
 * reproducible. Honestly labelled in the console as a self-hosted dream pass,
 * not the hosted runtime.
 */

import type { MemoryFile } from "./types";
import { MEMORY_MOUNT } from "../scenario/filesystem";

export interface DreamResult {
  files: MemoryFile[];
  merged: number;
  deduped: number;
  insight: string;
}

export function dreamConsolidate(input: MemoryFile[]): DreamResult {
  // Group by normalized incident id (strip trailing duplicate suffixes like "b").
  const byId = new Map<string, MemoryFile[]>();
  for (const f of input) {
    if (f.path.endsWith("/INDEX.md")) continue;
    const m = f.path.match(/INC-(\d+)/);
    const id = m ? `INC-${m[1]}` : f.path;
    const arr = byId.get(id) ?? [];
    arr.push(f);
    byId.set(id, arr);
  }

  let deduped = 0;
  let merged = 0;
  const out: MemoryFile[] = [];
  for (const [id, group] of byId) {
    if (group.length > 1) {
      deduped += group.length - 1;
      merged += 1;
      // Keep the richest (longest) entry; drop the duplicates.
      const primary = [...group].sort((a, b) => b.content.length - a.content.length)[0];
      out.push({
        path: `${MEMORY_MOUNT}/${id}.md`,
        origin: "dream",
        summary: `consolidated ${group.length} entries for ${id}`,
        content: primary.content.trim() + `\n\n<!-- dream: merged ${group.length - 1} duplicate entr${group.length - 1 === 1 ? "y" : "ies"} -->\n`,
        bytes: 0,
      });
    } else {
      out.push({ ...group[0], origin: "dream" });
    }
  }

  // Cross-incident insight: how many distinct incidents are pool exhaustion?
  const poolIncidents = out.filter((f) => /pool\s+exhaustion|connection pool|saturat/i.test(f.content));
  const insight =
    poolIncidents.length >= 2
      ? `${poolIncidents.length} of ${out.length} incidents are ledger_db pool exhaustion. Standing rule: keep pool max >= 50 in us-east-1 and alert on sustained saturation > 85%.`
      : `Consolidated ${out.length} postmortems; no recurring class detected.`;

  // Rebuild the index + an INSIGHTS note.
  const index: MemoryFile = {
    path: `${MEMORY_MOUNT}/INDEX.md`,
    origin: "dream",
    summary: "rebuilt index after consolidation",
    content: `# Incident postmortems index (dream-consolidated)\n` + out.map((f) => `- ${f.path.split("/").pop()} -- ${f.summary}`).join("\n") + "\n",
    bytes: 0,
  };
  const insightsFile: MemoryFile = {
    path: `${MEMORY_MOUNT}/INSIGHTS.md`,
    origin: "dream",
    summary: "cross-incident insight surfaced by the dream pass",
    content: `# Surfaced insight\n${insight}\n`,
    bytes: 0,
  };

  const files = [index, insightsFile, ...out].map((f) => ({ ...f, bytes: Buffer.byteLength(f.content) }));
  return { files, merged, deduped, insight };
}
