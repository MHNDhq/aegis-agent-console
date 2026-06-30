/**
 * Memory store -- the cross-session persistence primitive.
 *
 * Mounted at /mnt/memory/incidents/ (see scenario/filesystem.ts). Seeded with
 * prior-session postmortems so the read-across-sessions path is real: the agent
 * recalls INC-3911 to inform this diagnosis. The agent writes a new postmortem
 * this session via the built-in `write` tool.
 *
 * Persistence model:
 *   - prior-session entries are committed seed (genuine "earlier sessions")
 *   - this-session writes persist for the run and survive the requires_action
 *     pause via the serialized resume token
 *   - durable cross-process persistence is a one-line backend swap (attach
 *     Vercel Blob / a KV and implement load()/flush()); the store interface is
 *     already backend-shaped. The console labels each file's origin honestly.
 */

import type { MemoryFile } from "./types";
import { freshMemorySeed, MEMORY_MOUNT } from "../scenario/filesystem";

export class MemoryStore {
  private files: MemoryFile[];

  constructor(files?: MemoryFile[]) {
    this.files = files ?? freshMemorySeed();
  }

  static fromSnapshot(files: MemoryFile[]): MemoryStore {
    return new MemoryStore(files.map((f) => ({ ...f })));
  }

  get mount(): string {
    return MEMORY_MOUNT;
  }

  list(): MemoryFile[] {
    return this.files.map((f) => ({ ...f }));
  }

  read(path: string): string | null {
    const f = this.files.find((x) => x.path === path);
    return f ? f.content : null;
  }

  write(path: string, content: string, summary: string, origin: MemoryFile["origin"] = "this-session"): MemoryFile {
    const existing = this.files.find((x) => x.path === path);
    const bytes = Buffer.byteLength(content);
    if (existing) {
      existing.content = content;
      existing.bytes = bytes;
      existing.summary = summary;
      existing.origin = origin;
      return { ...existing };
    }
    const f: MemoryFile = { path, content, bytes, summary, origin };
    this.files.push(f);
    return { ...f };
  }

  /** Replace the whole store (used by a dream consolidation output). */
  replaceAll(files: MemoryFile[]): void {
    this.files = files.map((f) => ({ ...f }));
  }

  snapshot(): MemoryFile[] {
    return this.list();
  }
}
