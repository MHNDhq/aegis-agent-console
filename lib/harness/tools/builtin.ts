/**
 * The built-in agent toolset -- read / grep / glob / write -- mirroring the
 * Managed Agents agent_toolset_20260401 file operations. Operates over the
 * session container: a read-only /workspace seed plus the read/write memory
 * store mounted at /mnt/memory/incidents/.
 *
 * Writes to /mnt/memory/* route to the MemoryStore (the persistence primitive);
 * other writes are rejected (the workspace seed is read-only in this demo, as
 * input mounts are in the hosted runtime).
 */

import { WORKSPACE_FILES } from "../../scenario/filesystem";
import type { MemoryStore } from "../memory";

export class ContainerFs {
  constructor(private memory: MemoryStore) {}

  private allFiles(): { path: string; content: string }[] {
    return [...WORKSPACE_FILES.map((f) => ({ path: f.path, content: f.content })), ...this.memory.list().map((f) => ({ path: f.path, content: f.content }))];
  }

  read(path: string): { ok: boolean; output: string } {
    const f = this.allFiles().find((x) => x.path === path);
    if (!f) return { ok: false, output: `read: no such file: ${path}` };
    return { ok: true, output: f.content };
  }

  glob(pattern: string): { ok: boolean; output: string } {
    const rx = globToRegExp(pattern);
    const hits = this.allFiles()
      .map((f) => f.path)
      .filter((p) => rx.test(p))
      .sort();
    return { ok: true, output: hits.length ? hits.join("\n") : `glob: no matches for ${pattern}` };
  }

  grep(pattern: string, pathGlob?: string): { ok: boolean; output: string } {
    let rx: RegExp;
    try {
      rx = new RegExp(pattern, "i");
    } catch {
      return { ok: false, output: `grep: invalid pattern: ${pattern}` };
    }
    const scope = pathGlob ? globToRegExp(pathGlob) : null;
    const lines: string[] = [];
    for (const f of this.allFiles()) {
      if (scope && !scope.test(f.path)) continue;
      f.content.split("\n").forEach((line, i) => {
        if (rx.test(line)) lines.push(`${f.path}:${i + 1}: ${line.trim()}`);
      });
    }
    return { ok: true, output: lines.length ? lines.join("\n") : `grep: no matches for /${pattern}/` };
  }

  write(path: string, content: string, summary: string): { ok: boolean; output: string } {
    if (!path.startsWith("/mnt/memory/")) {
      return { ok: false, output: `write: refused (workspace is read-only): ${path}` };
    }
    const f = this.memory.write(path, content, summary);
    return { ok: true, output: `wrote ${f.bytes} bytes to ${path}` };
  }
}

function globToRegExp(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "::DOUBLESTAR::")
    .replace(/\*/g, "[^/]*")
    .replace(/::DOUBLESTAR::/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "i");
}
