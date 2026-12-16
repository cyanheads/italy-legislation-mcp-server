/**
 * @fileoverview Shared CPU-time scaling assertion for linear-time parser tests.
 * @module tests/helpers/linear-time
 */
import { expect } from 'vitest';

function elapsedUs(run: () => void, calls: number): number {
  const before = process.threadCpuUsage();
  for (let i = 0; i < calls; i++) run();
  const elapsed = process.threadCpuUsage(before);
  return elapsed.user + elapsed.system;
}

/** Least thread-CPU time of one call, batched so a call of a few microseconds stays above the timer's resolution. */
function cpuUs(run: () => void, trials = 5): number {
  let calls = 1;
  while (elapsedUs(run, calls) < 500 && calls < 4_096) calls *= 2;
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < trials; i++) best = Math.min(best, elapsedUs(run, calls) / calls);
  return best;
}

/** Verify paired 5k -> 320k (64x) and 160k -> 320k (2x) thread-CPU scaling bounds. */
export function assertLinearTime(
  run: (input: string) => void,
  shapes: ReadonlyArray<readonly [name: string, build: (n: number) => string]>,
): void {
  for (const [name, build] of shapes) {
    const small = build(5_000);
    const mid = build(160_000);
    const large = build(320_000);
    const tSmall = cpuUs(() => run(small));
    const tMid = cpuUs(() => run(mid));
    const tLarge = cpuUs(() => run(large));
    // Growth below a microsecond a call is timer noise, not work.
    expect(tLarge / Math.max(tSmall, 1), name).toBeLessThan(256);
    expect(tLarge / Math.max(tMid, 1), name).toBeLessThan(6);
    expect(tLarge, name).toBeLessThan(2_000_000);
  }
}
