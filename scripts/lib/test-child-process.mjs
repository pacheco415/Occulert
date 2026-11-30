import { execFileSync } from 'node:child_process';
import { basename } from 'node:path';

export function runTestChild(args, options) {
  const configured = process.env.OCCULERT_TEST_CHILD_TIMEOUT_MS ?? '30000';
  const timeout = Number(configured);
  if (!/^\d+$/.test(configured) || !Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2147483647)
    throw new Error('OCCULERT_TEST_CHILD_TIMEOUT_MS must be an integer from 1 to 2147483647');
  try {
    return execFileSync(process.execPath, args, { ...options, timeout });
  } catch (error) {
    if (error.code === 'ETIMEDOUT') {
      const step = args.map(arg => basename(arg)).join(' ');
      error.message = `Release test step "${step}" timed out after ${timeout} ms. ${error.message}`;
    }
    throw error;
  }
}
