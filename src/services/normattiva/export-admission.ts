/**
 * @fileoverview Admission policy for the bounded export continuation registry.
 * @module services/normattiva/export-admission
 */

interface Candidate {
  active: boolean;
  state: { phase: string };
  validating: number;
}

/** Choose a reclaimable record from jobs in creation order when capacity is exhausted. */
export function reclaimableExportJob<T extends Candidate>(jobs: Iterable<T>): T | undefined {
  let oldestIdle: T | undefined;
  for (const job of jobs) {
    if (job.active || job.validating > 0) continue;
    oldestIdle ??= job;
    if (job.state.phase === 'ready' || job.state.phase === 'failed') return job;
  }
  return oldestIdle;
}
