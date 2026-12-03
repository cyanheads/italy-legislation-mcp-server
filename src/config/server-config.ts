/** @fileoverview Startup configuration for Italian legislation tools. */

import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';

const serverConfigSchema = z.object({
  clampLimits: z.stringbool().default(true),
});

let config: z.output<typeof serverConfigSchema> | undefined;

/** Validate once per process so the advertised and enforced limits agree. */
export function getServerConfig() {
  config ??= parseEnvConfig(serverConfigSchema, { clampLimits: 'ITALYLAW_CLAMP_LIMITS' });
  return config;
}
