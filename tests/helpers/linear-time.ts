/**
 * @fileoverview Shared CPU-time scaling assertion for linear-time parser tests.
 * @module tests/helpers/linear-time
 */
import { expect } from 'vitest';

function cpuUs(run: () => void, trials = 5): number {
  run();
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < trials; i++) {
    const before = process.threadCpuUsage();
    run();
    const elapsed = process.threadCpuUsage(before);
    best = Math.min(best, elapsed.user + elapsed.system);
  }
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
    const tSmall = Math.max(
      cpuUs(() => run(small)),
      1,
    );
    const tMid = Math.max(
      cpuUs(() => run(mid)),
      1,
    );
    const tLarge = cpuUs(() => run(large));
    expect(tLarge / tSmall, name).toBeLessThan(256);
    expect(tLarge / tMid, name).toBeLessThan(6);
    expect(tLarge, name).toBeLessThan(2_000_000);
  }
}
