#!/usr/bin/env node
import { parseCliArgs, runStandalone } from './eval-lib.mjs';

const options = parseCliArgs();

try {
  await runStandalone('capture', options);
} catch (error) {
  console.error(`[eval:capture] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
