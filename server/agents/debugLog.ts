// Appends every raw model response to a JSONL file for debugging.

import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DebugSink } from './agent';

export function jsonlDebugSink(path: string): DebugSink {
  mkdirSync(dirname(path), { recursive: true });
  return (entry) => {
    try {
      appendFileSync(path, `${JSON.stringify(entry)}\n`);
    } catch {
      // Debug logging must never break the game.
    }
  };
}
