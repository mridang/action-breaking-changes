/**
 * @file Formats breaking change findings as a Markdown summary for the GitHub
 * Actions job summary.
 */

import { warning } from '@actions/core';

const MAX_ACTIONS_SUMMARY_LENGTH = 1_048_576;

const collator = new Intl.Collator('en');

/** How many characters of a commit sha a label shows. */
const SHORT_SHA_LENGTH = 7;

/** The characters that `encodeURI` keeps but that would cut a Markdown link short. */
const LINK_BREAKING = /[#?()]/gu;

/** The characters that Markdown or HTML would interpret. */
const MARKDOWN = /[\\`*_[\]<>&|]/gu;

/** What breakdance puts between a namespace and the name inside it. */
const SEPARATOR = /^(?:::|\.|\\|#)/u;

/** The part of a change code that the label leaves out. */
const DECLARATION = /^declaration\./u;

/** What joins the words of a change code. */
const WORD_BREAK = /[.-]/gu;

/** The change code of a removed supertype, which collapses when repeated. */
const PARENT_REMOVED = 'parent.removed';

/** The most linked names a collapsed row shows before "and N more". */
const SHOWN_PARENTS = 3;

/** The characters that separate the parts of a qualified type name. */
const QUALIFIER = /[./:\\#]/u;

/** The end of the name of a Go source file that is not a test. */
const GO_FILE = /(?<!_test)\.go$/u;

/** A Go module's major version path segment, such as `v2`. */
const GO_MAJOR_VERSION = /^v\d+$/u;

/** The most characters of a before or after value that a row shows. */
const MAX_VALUE_LENGTH = 120;

interface ResultFormatter<TOptions> {
  format(findings: Finding[], options: TOptions): string;
}

/** How closely a finding's file and line locate its symbol. */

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
  /** The value before the change, such as the removed parent type. */
  before?: string | null;
  /** The value after the change, such as the new return type. */
  after?: string | null;
  /** The file that declares the symbol, if known. */
  file: string | null;
  /** The line in the file, if known. */
  line: number | null;
  /**
   * Which snapshot the file and line belong to: the head commit, or the base
   * commit for a removed symbol. Null when there is no file.
   */
  side?: 'head' | 'base' | null;
  /**
   * How closely the file and line locate the symbol: the symbol itself, the
   * type that encloses it, or only its file. Older breakdance releases leave
   * it out, as does a finding with no file.
   */
  precision?: string | null;
  /** What happened and what it breaks, as a sentence. */
  message: string;
}

/** The options that control the links in the summary. */
export interface SummaryOptions {
  /** The web address of the repository. */
  repoUrl: string;
  /** The commit that the file links point at. */
  sha: string;
  /**
   * The files in the repository at `sha`. A file that is not in the set is
   * linked as its deepest folder in the set. When omitted, every file is
   * linked.
   */
  files?: ReadonlySet<string>;
  /** The commit that links for removed symbols point at. */
  baseSha: string;
  /**
   * The files in the repository at `baseSha`. A removed symbol's file that is
   * not in the set is linked as its deepest folder in the set. When omitted,
   * every file is linked.
   */
  baseFiles?: ReadonlySet<string>;
  /**
   * The language that was compared. For `go`, a finding with no file is linked
   * to the folder of its package.
   */
  language?: string;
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
  /** The folders of each file list, built once per list. */
  private readonly folders = new WeakMap<
    ReadonlySet<string>,
    ReadonlySet<string>
  >();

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
      ...this.rows(
        findings.filter((f) => (f.namespace ?? '') === namespace),
        options,
      ),
    ]);
  }

  /**
   * One table row per finding, except that the removed supertypes of one
   * parent collapse into one row when there are more than three of them.
   */
  private rows(findings: Finding[], options: SummaryOptions): string[] {
    const sorted = findings.toSorted(byPosition);
    return sorted.flatMap((finding) => {
      const group = this.removalsOfSameParent(finding, sorted);
      if (group.length <= SHOWN_PARENTS) {
        return [this.row(finding, options)];
      }
      return group[0] === finding ? [this.collapsedRow(group, options)] : [];
    });
  }

  /**
   * The removed supertypes that share the parent of a `parent.removed` finding,
   * in table order. Any other finding has no group.
   */
  private removalsOfSameParent(finding: Finding, sorted: Finding[]): Finding[] {
    if (finding.change !== PARENT_REMOVED || !finding.before) {
      return [];
    }
    return sorted.filter(
      (other) =>
        other.change === PARENT_REMOVED && other.before === finding.before,
    );
  }

  /** One row for a single finding. */
  private row(finding: Finding, options: SummaryOptions): string {
    return `| ${this.label(finding)}: ${this.link(finding, options)} | ${this.escape(this.shorten(finding))} |`;
  }

  /**
   * The message with a long before or after value cut to a fixed length and an
   * ellipsis, so a type that TypeScript infers does not fill the row.
   */
  private shorten({ message, before, after }: Finding): string {
    return [before, after].reduce<string>((text, value) => {
      const letters = Array.from(value ?? '');
      return letters.length > MAX_VALUE_LENGTH
        ? text.replaceAll(
            value ?? '',
            () => `${letters.slice(0, MAX_VALUE_LENGTH).join('')}…`,
          )
        : text;
    }, message);
  }

  /** One row for the removed supertypes of one parent, the first three linked. */
  private collapsedRow(group: Finding[], options: SummaryOptions): string {
    const shown = group
      .slice(0, SHOWN_PARENTS)
      .map((finding) => this.link(finding, options));
    const more = group.length - SHOWN_PARENTS;
    const parent = group[0].before ?? '';
    const short = parent.split(QUALIFIER).at(-1) || parent;
    return `| ${this.label(group[0])}: ${shown.join(', ')} and ${more} more | ${group.length} types no longer extend or implement ${this.code(short)}. Code that uses them that way fails. |`;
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
   * The symbol as code, without the namespace its heading shows, with a link
   * to where it is declared. A link that is less exact than the declaration
   * itself says what it points at.
   */
  private link(
    { change, file, line, symbol, namespace, side, precision }: Finding,
    options: SummaryOptions,
  ): string {
    // breakdance 1.8.13 and older give no side to a finding with no file.
    const onBase =
      side === 'base' ||
      (file === null && !side && change === 'declaration.removed');
    const sha = onBase ? options.baseSha : options.sha;
    const files = onBase ? options.baseFiles : options.files;
    const inside =
      namespace !== null && symbol.startsWith(namespace)
        ? symbol.slice(namespace.length)
        : '';
    const name = this.code(
      SEPARATOR.test(inside) ? inside.replace(SEPARATOR, '') : symbol,
    );
    const tree = `${options.repoUrl}/tree/${sha}`;
    if (file === null) {
      const folder = this.packageFolder(namespace, files, options);
      if (folder === undefined) {
        return `${name} [in the repository at ${this.code(sha.slice(0, SHORT_SHA_LENGTH))}](${tree})`;
      }
      return folder === ''
        ? `${name} [in the root folder at ${this.code(sha.slice(0, SHORT_SHA_LENGTH))}](${tree})`
        : `${name} [in folder ${this.code(folder)}](${tree}/${this.path(folder)})`;
    }
    if (files !== undefined && !files.has(file)) {
      const folder = this.deepestFolder(file, files);
      return folder === undefined
        ? `${name} [in the repository at ${this.code(sha.slice(0, SHORT_SHA_LENGTH))}](${tree})`
        : `${name} [in folder ${this.code(folder)}](${tree}/${this.path(folder)})`;
    }
    const url = `${options.repoUrl}/blob/${sha}/${this.path(file)}`;
    if (precision === 'file' || line === null) {
      return `[${name}](${url})`;
    }
    return precision === 'enclosing'
      ? `${name} [in ${this.code([file, line].join(':'))}](${url}#L${line})`
      : `[${name}](${url}#L${line})`;
  }

  /**
   * The folder of a Go package: the longest end of its import path that is a
   * folder with Go files in the repository, or `''` for the package at the root
   * of this repository's module. Only file names are looked at.
   */
  private packageFolder(
    namespace: string | null,
    files: ReadonlySet<string> | undefined,
    { language, repoUrl }: SummaryOptions,
  ): string | undefined {
    if (language !== 'go' || namespace === null || files === undefined) {
      return undefined;
    }
    const folders = new Set(
      [...files].flatMap((file) =>
        GO_FILE.test(file) ? [file.split('/').slice(0, -1).join('/')] : [],
      ),
    );
    const segments = namespace.split('/');
    const found = segments
      .map((_segment, index) => segments.slice(index).join('/'))
      .find((candidate) => folders.has(candidate));
    if (found !== undefined) {
      return found;
    }
    const { host, pathname } = new URL(repoUrl);
    const module = `${host}${pathname}`.toLowerCase();
    const rest = namespace.slice(module.length + 1);
    const isRoot =
      namespace.toLowerCase() === module ||
      (namespace.toLowerCase().startsWith(`${module}/`) &&
        GO_MAJOR_VERSION.test(rest));
    return isRoot && folders.has('') ? '' : undefined;
  }

  /** The deepest folder above the file that holds a file of the list, if any. */
  private deepestFolder(
    file: string,
    files: ReadonlySet<string>,
  ): string | undefined {
    const folders = this.folders.get(files) ?? this.foldersOf(files);
    this.folders.set(files, folders);
    return this.ancestors(file).findLast((folder) => folders.has(folder));
  }

  /** Every folder that holds a file of the list, at any depth. */
  private foldersOf(files: ReadonlySet<string>): ReadonlySet<string> {
    return new Set([...files].flatMap((file) => this.ancestors(file)));
  }

  /** The folders above a path, outermost first. */
  private ancestors(file: string): string[] {
    const parts = file.split('/').slice(0, -1);
    return parts.map((_part, index) => parts.slice(0, index + 1).join('/'));
  }

  /** A repository path as it is written in a link. */
  private path(value: string): string {
    return encodeURI(value).replaceAll(
      LINK_BREAKING,
      (character) =>
        `%${(character.codePointAt(0) ?? 0).toString(16).toUpperCase()}`,
    );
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
