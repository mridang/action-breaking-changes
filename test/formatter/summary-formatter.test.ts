/**
 * @file Tests the Markdown breaking change summary formatter.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, test } from '@jest/globals';

import { readFindings } from '../../src/breakdance.js';
import { SummaryFormatter } from '../../src/formatter/summary-formatter.js';
import type { Finding } from '../../src/formatter/summary-formatter.js';

const HEADINGS = /^### .*$/gmu;
const DOUBLE_BLANK = /\n\n\n/u;
const REVIEW_AFTER_HEADLINE =
  /No breaking changes\n\n## To review \(the check passes\)\n\n### Package `p`/u;
const OPTIONS = { repoUrl: 'https://example.com/repo', sha: 'abc123' };

/**
 * Builds a finding.
 * @param overrides - The fields to replace.
 * @returns The finding.
 * @example
 * const removed = finding();
 */
function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    severity: 'breaking',
    change: 'declaration.removed',
    modifier: null,
    namespace: 'p',
    symbol: 'p.f',
    file: 'src/client.ts',
    line: 12,
    message: 'The function f was removed. Code that uses it fails.',
    ...overrides,
  };
}

/**
 * Formats findings with the test options.
 * @param findings - The findings to format.
 * @returns The Markdown summary.
 * @example
 * const markdown = format([finding()]);
 */
function format(findings: Finding[]): string {
  return new SummaryFormatter().format(findings, OPTIONS);
}

describe('breaking change summary formatter', () => {
  test('renders the summary from the fixture', async () => {
    const findings = await readFindings(
      path.join(process.cwd(), 'test', '__fixtures__'),
    );

    const summary = format(findings);

    const outputDir = path.join(process.cwd(), 'test', '__outputs__');
    await mkdir(outputDir, { recursive: true });
    await writeFile(path.join(outputDir, 'summary-formatter.md'), summary);
    expect(summary).toMatchSnapshot();
  });

  test('puts each namespace under its own heading, in name order', () => {
    const report = format([
      finding({ namespace: 'b', symbol: 'b.f' }),
      finding({ namespace: 'a', symbol: 'a.f' }),
    ]);

    expect(report.match(HEADINGS)).toEqual([
      '### Package `a`',
      '### Package `b`',
    ]);
  });

  test('leaves out the heading when there is no namespace', () => {
    expect(format([finding({ namespace: null })])).not.toContain('###');
  });

  test('leaves no two blank lines in a row', () => {
    const report = format([
      finding({ namespace: 'a', symbol: 'a.f' }),
      finding({ namespace: 'b', symbol: 'b.f' }),
      finding({ severity: 'review', namespace: 'a', symbol: 'a.g' }),
      finding({ severity: 'review', namespace: 'b', symbol: 'b.g' }),
    ]);

    expect(report).not.toMatch(DOUBLE_BLANK);
  });

  test('puts no line break inside the first cell', () => {
    expect(format([finding()])).not.toContain('<br>');
  });

  test.each([
    ['p', 'p.Client.f', '`Client.f`'],
    ['demo.lib', 'demo.lib.Client#peek()', '`Client#peek()`'],
    ['acme', 'acme::REGION', '`REGION`'],
    [String.raw`Acme\Http`, String.raw`Acme\Http\Client`, '`Client`'],
    [null, 'p.f', '`p.f`'],
  ])('shortens a symbol in %s', (namespace, symbol, expected) => {
    expect(format([finding({ namespace, symbol, file: null })])).toContain(
      `: ${expected} |`,
    );
  });

  test.each([
    ['declaration.removed', null, 'Removed'],
    ['parameter.made-required', null, 'Parameter made required'],
    ['return.type-changed', null, 'Return type changed'],
    ['modifier.added', 'final', 'Now final'],
    ['modifier.removed', 'static', 'No longer static'],
  ])('labels %s', (change, modifier, label) => {
    expect(format([finding({ change, modifier })])).toContain(`| ${label}: `);
  });

  test('links the symbol to its line', () => {
    expect(format([finding()])).toContain(
      '[`f`](https://example.com/repo/blob/abc123/src/client.ts#L12)',
    );
  });

  test('links to the file when there is no line', () => {
    expect(format([finding({ line: null })])).toContain('src/client.ts) |');
  });

  test('says there are no breaking changes', () => {
    expect(format([])).toBe('## No breaking changes');
  });

  test('keeps changes to review apart from breaking changes', () => {
    expect(format([finding({ severity: 'review' })])).toMatch(
      REVIEW_AFTER_HEADLINE,
    );
  });

  test('escapes Markdown in the sentence', () => {
    expect(
      format([finding({ message: 'now returns list<T> | None' })]),
    ).toContain(String.raw`list\<T\> \| None`);
  });

  test('trims a summary that is over the GitHub limit', () => {
    const report = format(Array.from({ length: 10_000 }, () => finding()));

    expect(Buffer.byteLength(report)).toBeLessThanOrEqual(1_048_576);
    expect(report).toContain('has been trimmed');
  });
});
