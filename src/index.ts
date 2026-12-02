#!/usr/bin/env node
/**
 * @fileoverview italy-legislation-mcp-server MCP server entry point.
 * @module index
 */

import { createApp } from '@cyanheads/mcp-ts-core';

await createApp({
  name: 'italy-legislation-mcp-server',
  title: 'italy-legislation-mcp-server',
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
});
