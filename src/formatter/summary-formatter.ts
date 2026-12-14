/**
 * @file Formats breaking change findings as a Markdown summary for the GitHub
 * Actions job summary.
 */

import { warning } from '@actions/core';

const MAX_ACTIONS_SUMMARY_LENGTH = 1_048_576;

const collator = new Intl.Collator('en');

/** The characters that Markdown or HTML would interpret. */
const MARKDOWN = /[\\`*_[\]<>&|]/gu;

/** What breakdance puts between a namespace and the name inside it. */
const SEPARATOR = /^(?:::|\.|\\|#)/u;

/** The part of a change code that the label leaves out. */
const DECLARATION = /^declaration\./u;

/** What joins the words of a change code. */
const WORD_BREAK = /[.-]/gu;

interface ResultFormatter<TOptions> {
  format(findings: Finding[], options: TOptions): string;
}

/** The parts of one finding, as breakdance's `json` reporter prints it, that are used here. */
export interface Finding {
  /** Whether the change fails the check. */
  severity: 'breaking' | 'review';
  /** The change code, such as `parameter.made-required`. */
  change: string;
  /** The modifier that was added or removed, such as `final`. */
  modifier: string | null;
  /** The namespace of the symbol, such as a Java package or Python module. */
  namespace: string | null;
  /** The qualified name of the changed symbol. */
  symbol: string;
  /** The file that declares the symbol, if known. */
  file: string | null;
  /** The line in the file, if known. */
  line: number | null;
  /** What happened and what it breaks, as a sentence. */
  message: string;
}

/** The options that control the links in the summary. */
export interface SummaryOptions {
  /** The web address of the repository. */
  repoUrl: string;
  /** The commit that the file links point at. */
  sha: string;
}

/**
 * Orders findings by file, then line, then symbol.
 * @param a - The first finding.
 * @param b - The second finding.
 * @returns A negative number when the first comes first.
 * @example
 * const ordered = findings.toSorted(byPosition);
 */
function byPosition(a: Finding, b: Finding): number {
  const file = collator.compare(a.file ?? '', b.file ?? '');
  const line = (a.line ?? 0) - (b.line ?? 0);
  return file || line || collator.compare(a.symbol, b.symbol);
}

/**
 * Formats breaking change findings as a Markdown summary.
 */
export class SummaryFormatter implements ResultFormatter<SummaryOptions> {
  /**
   * Formats the findings as Markdown, cut to the size GitHub accepts.
   * @param findings - The findings of the check.
   * @param options - The repository and commit used for links.
   * @returns The Markdown summary.
   * @example
   * const markdown = new SummaryFormatter().format(findings, { repoUrl, sha });
   */
  public format(findings: Finding[], options: SummaryOptions): string {
    const breaking = findings.filter((f) => f.severity === 'breaking');
    const review = findings.filter((f) => f.severity === 'review');
    const blocks: string[][] = [
      ...(breaking.length === 0
        ? [['## No breaking changes']]
        : this.renderNamespaces(breaking, options)),
      ...(review.length === 0
        ? []
        : [
            ['## To review (the check passes)'],
            ...this.renderNamespaces(review, options),
          ]),
    ];
    return this.trim(
      blocks.flatMap((block, index) => (index === 0 ? block : ['', ...block])),
    );
  }

  /** A heading and a table for each namespace, in name order, one block each. */
  private renderNamespaces(
    findings: Finding[],
    options: SummaryOptions,
  ): string[][] {
    const namespaces = [
      ...new Set(findings.map((f) => f.namespace ?? '')),
    ].toSorted(collator.compare);
    return namespaces.map((namespace) => [
      ...(namespace === '' ? [] : [`### Package ${this.code(namespace)}`, '']),
      '| Change | What happens |',
      '| :-- | :-- |',
      ...findings
        .filter((f) => (f.namespace ?? '') === namespace)
        .toSorted(byPosition)
        .map(
          (finding) =>
            `| ${this.label(finding)}: ${this.link(finding, options)} | ${this.escape(finding.message)} |`,
        ),
    ]);
  }

  /**
   * The change code in words: `parameter.made-required` is "Parameter made
   * required", `declaration.removed` is "Removed".
   */
  private label({ change, modifier }: Finding): string {
    if (modifier !== null && change === 'modifier.added') {
      return `Now ${this.escape(modifier)}`;
    }
    if (modifier !== null && change === 'modifier.removed') {
      return `No longer ${this.escape(modifier)}`;
    }
    const words = change.replace(DECLARATION, '').replaceAll(WORD_BREAK, ' ');
    return this.escape(words.charAt(0).toUpperCase() + words.slice(1));
  }

  /**
   * The symbol as code, without the namespace its heading shows, linked to the
   * line that declares it.
   */
  private link(
    { file, line, symbol, namespace }: Finding,
    { repoUrl, sha }: SummaryOptions,
  ): string {
    const inside =
      namespace !== null && symbol.startsWith(namespace)
        ? symbol.slice(namespace.length)
        : '';
    const name = this.code(
      SEPARATOR.test(inside) ? inside.replace(SEPARATOR, '') : symbol,
    );
    if (file === null) {
      return name;
    }
    const anchor = line === null ? '' : `#L${line}`;
    return `[${name}](${repoUrl}/blob/${sha}/${encodeURI(file)}${anchor})`;
  }

  /** A code span. A pipe would end the table cell, so it is escaped. */
  private code(text: string): string {
    const cell = text.replaceAll('|', String.raw`\|`);
    return cell.includes('`') ? `\`\` ${cell} \`\`` : `\`${cell}\``;
  }

  private escape(text: string): string {
    return text.replaceAll(MARKDOWN, String.raw`\$&`);
  }

  /** Drops whole lines from the end until the summary fits. */
  private trim(lines: string[]): string {
    const report = lines.join('\n');
    if (Buffer.byteLength(report, 'utf8') <= MAX_ACTIONS_SUMMARY_LENGTH) {
      return report;
    }
    warning(
      `Summary exceeded limit of ${MAX_ACTIONS_SUMMARY_LENGTH} bytes and will be trimmed`,
    );
    const notice = `**Report exceeded GitHub limit of ${MAX_ACTIONS_SUMMARY_LENGTH} bytes and has been trimmed**`;
    const budget = MAX_ACTIONS_SUMMARY_LENGTH - Buffer.byteLength(notice) - 2;
    const sizes = lines.reduce<number[]>(
      (totals, line) => [
        ...totals,
        (totals.at(-1) ?? 0) + Buffer.byteLength(line, 'utf8') + 1,
      ],
      [],
    );
    return [
      ...lines.slice(
        0,
        sizes.findIndex((size) => size > budget),
      ),
      '',
      notice,
    ].join('\n');
  }
}
