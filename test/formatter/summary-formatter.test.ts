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
const OPTIONS = {
  repoUrl: 'https://example.com/repo',
  sha: 'abc123',
  baseSha: 'def456',
};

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
      `: ${expected} [in the repository at`,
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

  test('collapses more than three removed supertypes of one parent into one row', () => {
    const report = format(
      ['A', 'B', 'C', 'D'].map((name) =>
        finding({
          change: 'parent.removed',
          symbol: `p.${name}`,
          before: 'p.Base',
          message: 'x',
        }),
      ),
    );

    expect(report.match(/^\| Parent removed/gmu)).toHaveLength(1);
    expect(report).toContain(
      '| Parent removed: [`A`](https://example.com/repo/blob/abc123/src/client.ts#L12), [`B`](https://example.com/repo/blob/abc123/src/client.ts#L12), [`C`](https://example.com/repo/blob/abc123/src/client.ts#L12) and 1 more |',
    );
    expect(report).toContain(
      '| 4 types no longer extend or implement `Base`. Code that uses them that way fails. |',
    );
  });

  test('keeps three removed supertypes of one parent as three rows', () => {
    const report = format(
      ['A', 'B', 'C'].map((name) =>
        finding({
          change: 'parent.removed',
          symbol: `p.${name}`,
          before: 'Base',
        }),
      ),
    );

    expect(report).not.toContain('types no longer extend');
    expect(report.match(/^\| Parent removed: /gmu)).toHaveLength(3);
  });

  test('does not collapse removed supertypes of different parents', () => {
    const report = format(
      ['A', 'B', 'C', 'D'].map((name, index) =>
        finding({
          change: 'parent.removed',
          symbol: `p.${name}`,
          before: index < 2 ? 'Base' : 'Other',
        }),
      ),
    );

    expect(report).not.toContain('types no longer extend');
  });

  test('names the parent by its short name when it is qualified', () => {
    const report = format(
      ['A', 'B', 'C', 'D'].map((name) =>
        finding({
          change: 'parent.removed',
          symbol: `p.${name}`,
          before: String.raw`Acme\Http\Base`,
        }),
      ),
    );

    expect(report).toContain('implement `Base`. Code');
  });

  test('links a symbol whose file is in the repository', () => {
    const report = new SummaryFormatter().format([finding()], {
      ...OPTIONS,
      files: new Set(['src/client.ts']),
    });

    expect(report).toContain(
      '[`f`](https://example.com/repo/blob/abc123/src/client.ts#L12)',
    );
  });
});

describe('SummaryFormatter links every row', () => {
  const head = new Set(['src/client.ts', 'src/acme/real.ts']);
  const base = new Set(['lib/old/kept.ts']);
  const blob = 'https://example.com/repo/blob';
  const tree = 'https://example.com/repo/tree';

  test.each<[string, Partial<Finding>, string]>([
    [
      'no file on a removal with no side',
      { file: null, line: null, side: null },
      `\`f\` [in the repository at \`def456\`](${tree}/def456)`,
    ],
    [
      'no file on the base side',
      { file: null, line: null, side: 'base' },
      `\`f\` [in the repository at \`def456\`](${tree}/def456)`,
    ],
    [
      'file without line',
      { line: null },
      `[\`f\`](${blob}/abc123/src/client.ts)`,
    ],
    [
      'head side',
      { side: 'head' },
      `[\`f\`](${blob}/abc123/src/client.ts#L12)`,
    ],
    [
      'base side',
      { side: 'base', file: 'lib/old/kept.ts' },
      `[\`f\`](${blob}/def456/lib/old/kept.ts#L12)`,
    ],
    [
      'file not in the head list',
      { file: 'src/acme/gen/out.ts' },
      `\`f\` [in folder \`src/acme\`](${tree}/abc123/src/acme)`,
    ],
    [
      'file not in the base list',
      { side: 'base', file: 'lib/gone.ts' },
      `\`f\` [in folder \`lib\`](${tree}/def456/lib)`,
    ],
    [
      'file only in the list of the other side',
      { side: 'base', file: 'src/client.ts' },
      `\`f\` [in the repository at \`def456\`](${tree}/def456)`,
    ],
    [
      'file not in the list and no known folder',
      { file: 'out.ts' },
      `\`f\` [in the repository at \`abc123\`](${tree}/abc123)`,
    ],
    [
      'exact',
      { precision: 'exact' },
      `[\`f\`](${blob}/abc123/src/client.ts#L12)`,
    ],
    [
      'enclosing',
      { precision: 'enclosing' },
      `\`f\` [in \`src/client.ts:12\`](${blob}/abc123/src/client.ts#L12)`,
    ],
    [
      'enclosing without line',
      { precision: 'enclosing', line: null },
      `[\`f\`](${blob}/abc123/src/client.ts)`,
    ],
    [
      'file precision',
      { precision: 'file' },
      `[\`f\`](${blob}/abc123/src/client.ts)`,
    ],
    [
      'exact with a file not in the list',
      { precision: 'exact', file: 'src/gone.ts' },
      `\`f\` [in folder \`src\`](${tree}/abc123/src)`,
    ],
  ])('%s', (_case, overrides, cell) => {
    const report = new SummaryFormatter().format([finding(overrides)], {
      ...OPTIONS,
      files: head,
      baseFiles: base,
    });

    expect(report).toContain(`| Removed: ${cell} | `);
  });

  test('links each name of a collapsed row', () => {
    const report = format(
      ['A', 'B', 'C', 'D'].map((name) =>
        finding({
          change: 'parent.removed',
          symbol: `p.${name}`,
          before: 'p.Base',
          file: null,
          line: null,
        }),
      ),
    );

    expect(report.split(`](${tree}/abc123)`)).toHaveLength(4);
  });

  test('encodes the characters that would cut a link short', () => {
    expect(format([finding({ file: 'src/a#b(c).ts' })])).toContain(
      `(${blob}/abc123/src/a%23b%28c%29.ts#L12)`,
    );
  });
});

describe('SummaryFormatter links to the base commit', () => {
  test('links a removed symbol to the base commit', () => {
    const report = new SummaryFormatter().format([finding({ side: 'base' })], {
      ...OPTIONS,
      baseSha: 'def456',
    });

    expect(report).toContain(
      '[`f`](https://example.com/repo/blob/def456/src/client.ts#L12)',
    );
  });

  test('links a head side symbol to the head commit', () => {
    const report = new SummaryFormatter().format([finding({ side: 'head' })], {
      ...OPTIONS,
      baseSha: 'def456',
    });

    expect(report).toContain('/blob/abc123/src/client.ts#L12');
  });

  test('checks a removed symbol against the base files, not the head files', () => {
    const report = new SummaryFormatter().format([finding({ side: 'base' })], {
      ...OPTIONS,
      baseSha: 'def456',
      files: new Set<string>(),
      baseFiles: new Set(['src/client.ts']),
    });

    expect(report).toContain('/blob/def456/src/client.ts#L12');
  });

  test('links the collapsed removed supertypes to the base commit', () => {
    const report = new SummaryFormatter().format(
      ['a', 'b', 'c', 'd'].map((name) =>
        finding({
          change: 'parent.removed',
          symbol: `p.${name}`,
          before: 'p.Base',
          side: 'base',
        }),
      ),
      { ...OPTIONS, baseSha: 'def456' },
    );

    expect(report).toContain('/blob/def456/src/client.ts#L12');
    expect(report).not.toContain('/blob/abc123/');
  });

  test('cuts a long before and after value to a fixed length', () => {
    const before = 'x'.repeat(500);
    const after = 'y'.repeat(500);

    const summary = format([
      finding({
        change: 'return-type.changed',
        before,
        after,
        message: `The method f now returns ${after}, not ${before}. Code that expects ${before} fails.`,
      }),
    ]);

    expect(summary).toContain(
      `now returns ${'y'.repeat(120)}…, not ${'x'.repeat(120)}…. Code that expects`,
    );
    expect(summary).not.toContain('x'.repeat(121));
  });

  test('keeps a short before and after value whole', () => {
    const summary = format([
      finding({
        before: 'string',
        after: 'number',
        message: 'The function f now returns number, not string.',
      }),
    ]);

    expect(summary).toContain('now returns number, not string.');
  });
});

describe('SummaryFormatter links findings with no file', () => {
  const options = {
    repoUrl: 'https://github.com/acme/demo',
    sha: 'headsha0000',
    baseSha: 'basesha0000',
    language: 'go',
    files: new Set(['go.mod', 'main.go', 'rules/a.go', 'rules/b.go', 'docs/x']),
    baseFiles: new Set(['go.mod', 'main.go', 'old/a.go', 'only/a_test.go']),
  };
  const tree = 'https://github.com/acme/demo/tree';

  test.each([
    [
      'a changed constant in its package folder at head',
      'value.changed',
      'github.com/acme/demo/rules',
      `[in folder \`rules\`](${tree}/headsha0000/rules)`,
    ],
    [
      'a removed constant in its package folder at base',
      'declaration.removed',
      'github.com/acme/demo/old',
      `[in folder \`old\`](${tree}/basesha0000/old)`,
    ],
    [
      'a package under a major version',
      'value.changed',
      'github.com/acme/demo/v2/rules',
      `[in folder \`rules\`](${tree}/headsha0000/rules)`,
    ],
    [
      'the root package',
      'value.changed',
      'github.com/acme/demo',
      `[in the root folder at \`headsha\`](${tree}/headsha0000)`,
    ],
    [
      'the root package of a major version',
      'value.changed',
      'github.com/acme/demo/v2',
      `[in the root folder at \`headsha\`](${tree}/headsha0000)`,
    ],
    [
      'a package that the file list does not hold',
      'value.changed',
      'github.com/acme/demo/missing',
      `[in the repository at \`headsha\`](${tree}/headsha0000)`,
    ],
    [
      'a folder that holds only Go tests',
      'declaration.removed',
      'github.com/acme/demo/only',
      `[in the repository at \`basesha\`](${tree}/basesha0000)`,
    ],
  ])('links %s', (_name, change, namespace, expected) => {
    const report = new SummaryFormatter().format(
      [finding({ change, namespace, file: null, line: null, side: null })],
      options,
    );

    expect(report).toContain(expected);
  });

  test.each([
    ['removed with no side', 'declaration.removed', null, 'basesha0000'],
    ['removed on the base side', 'declaration.removed', 'base', 'basesha0000'],
    ['removed on the head side', 'declaration.removed', 'head', 'headsha0000'],
    ['changed with no side', 'value.changed', null, 'headsha0000'],
    ['changed on the base side', 'value.changed', 'base', 'basesha0000'],
  ] as const)('links a finding %s at %s', (_name, change, side, sha) => {
    const report = new SummaryFormatter().format(
      [finding({ change, side, file: null, line: null, namespace: null })],
      options,
    );

    expect(report).toContain(`(${tree}/${sha})`);
  });

  test('does not look for a package folder in another language', () => {
    const report = new SummaryFormatter().format(
      [finding({ namespace: 'rules', file: null, line: null })],
      { ...options, language: 'python' },
    );

    expect(report).toContain('in the repository at');
  });
});

describe('SummaryFormatter links a Go constant of a package with several files', () => {
  test.each(['IDPrefix', 'TypeStyle'])(
    'links %s to its package folder',
    (name) => {
      const namespace = 'github.com/mridang/vacuum-plugin-extra/rules';
      const report = new SummaryFormatter().format(
        [
          finding({
            change: 'value.changed',
            namespace,
            symbol: `${namespace}.${name}`,
            file: null,
            line: null,
          }),
        ],
        {
          repoUrl: 'https://github.com/mridang/vacuum-plugin-extra',
          sha: 'headsha',
          baseSha: 'basesha',
          language: 'go',
          files: new Set(['main.go', 'rules/rule.go', 'rules/spec.go']),
        },
      );

      expect(report).toContain(
        '[in folder `rules`](https://github.com/mridang/vacuum-plugin-extra/tree/headsha/rules)',
      );
    },
  );
});
