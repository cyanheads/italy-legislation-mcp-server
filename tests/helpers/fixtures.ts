/**
 * @fileoverview Read verbatim live upstream fixtures stored under tests/fixtures/.
 * @module tests/helpers/fixtures
 */
import { readFileSync } from 'node:fs';

/** Load a UTF-8 fixture file by name from tests/fixtures/. */
export function readFixture(name: string): string {
  return readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
}
