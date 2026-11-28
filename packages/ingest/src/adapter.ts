// The contract every vendor adapter meets. To support a new agent, add a folder next to claude-code/ and
// codex/ that exports an Adapter, and list it in ADAPTERS (ingest.ts). Nothing else in the app changes.
import type { ParsedLog } from './events.ts';

export interface RawRecord {
  line: number; // 1-based line in the file
  rec: any; // the parsed JSON object, untyped: only the adapter knows its shape
}

export interface Adapter {
  /** Stable id, recorded on the session (Session.adapter). */
  id: string;
  /** Bump when the adapter's output changes, so cached results can be invalidated. */
  version: number;
  label: string;
  /** How strongly the first few hundred records look like this format; 0 means not at all. */
  score(records: RawRecord[]): number;
  /** Records → normalized events. Must skip and count what it can't read (health.unknownTypes), never throw. */
  parse(records: RawRecord[]): ParsedLog;
}
