import type { Reporter } from 'vitest/node';

const errorSummaries = new Map([
  ['AssertionError', 'Assertion failed'],
  ['TypeError', 'Type error'],
  ['ReferenceError', 'Reference error'],
  ['RangeError', 'Range error'],
  ['SyntaxError', 'Syntax error'],
]);

export default class VerificationReporter implements Reporter {
  onTestRunEnd: NonNullable<Reporter['onTestRunEnd']> = (modules, _, reason) => {
    if (reason === 'passed') return;
    let passed = 0;
    let failed = 0;
    let firstFailure: { file: string; name: string; error: string } | undefined;
    for (const module of modules) {
      for (const test of module.children.allTests()) {
        const result = test.result();
        if (result.state === 'passed') passed += 1;
        if (result.state !== 'failed') continue;
        failed += 1;
        // Error messages, assertion operands and stack traces belong in the protected log only.
        firstFailure ??= {
          file: module.relativeModuleId.slice(0, 240),
          name: test.fullName.slice(0, 240),
          error: errorSummaries.get(result.errors[0]?.name ?? '') ?? 'Test failed',
        };
      }
    }
    console.log(`EMUCAT_WEB_VERIFY_RESULT ${JSON.stringify({ passed, failed, firstFailure })}`);
  };
}
