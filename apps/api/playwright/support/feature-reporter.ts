import type { FullResult, Reporter, TestCase } from '@playwright/test/reporter';
import { mkdirSync, writeFileSync } from 'fs';

interface Row {
  passed: number;
  failed: number;
  skipped: number;
}

/**
 * Writes reports/playwright/features.md: passed / failed / skipped by feature. The feature is the start of the test's
 * name ("LOGIN-02 ..." belongs to LOGIN).
 */
export default class FeatureReporter implements Reporter {
  private readonly tests = new Set<TestCase>();

  onTestEnd(test: TestCase) {
    this.tests.add(test); // once per test, also when it was retried
  }

  onEnd(result: FullResult) {
    const rows = new Map<string, Row>();
    const failures: string[] = [];
    for (const test of this.tests) {
      const feature = /^([A-Z]+)-\d+/.exec(test.title)?.[1] ?? 'OTHER';
      const row = rows.get(feature) ?? { passed: 0, failed: 0, skipped: 0 };
      rows.set(feature, row);
      const outcome = test.outcome();
      if (outcome === 'skipped') row.skipped++;
      else if (outcome === 'unexpected') {
        row.failed++;
        failures.push(`- ${test.title}`);
      } else row.passed++;
    }
    const total = [...rows.values()].reduce((sum, r) => ({ passed: sum.passed + r.passed, failed: sum.failed + r.failed, skipped: sum.skipped + r.skipped }), { passed: 0, failed: 0, skipped: 0 });
    const line = (name: string, r: Row) => `| ${name} | ${r.passed} | ${r.failed} | ${r.skipped} |`;
    const lines = [
      '# Test report by feature',
      '',
      `Run: ${result.startTime.toISOString()}`,
      '',
      '| Feature | Passed | Failed | Skipped |',
      '| --- | --- | --- | --- |',
      ...[...rows].sort(([a], [b]) => a.localeCompare(b)).map(([name, r]) => line(name, r)),
      line('**Total**', total),
      ...(failures.length ? ['', '## Failed', '', ...failures] : []),
    ];
    mkdirSync('reports/playwright', { recursive: true });
    writeFileSync('reports/playwright/features.md', `${lines.join('\n')}\n`);
  }
}
