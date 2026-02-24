#!/usr/bin/env node
import { parseCliArgs, runFull } from './eval-lib.mjs';

const options = parseCliArgs();

try {
  await runFull(options);
} catch (error) {
  console.error(`[eval:full] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
