/** FR-29: the same exact message may not be sent twice inside this window. */
export const DEDUP_WINDOW_MS = 5 * 60_000;

/**
 * The dedup window, as Redis holds it. `claim` is one atomic operation: it either records
 * this message as sent or reports that an identical one already was. A retry of the same
 * job is not a duplicate, so the stored value is the job id.
 */
export abstract class DedupStore {
  /** True when the message may be sent: a new message, or the same job trying again. */
  abstract claim(key: string, jobId: string, ttlMs: number): Promise<boolean>;
  abstract close(): Promise<void>;
}
