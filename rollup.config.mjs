/**
 * @file Rollup build configuration that bundles the action into a single
 * CommonJS file, inlining the package metadata its dependencies require.
 */
import path from 'node:path';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import resolve from '@rollup/plugin-node-resolve';
import commonjs from '@rollup/plugin-commonjs';
import json from '@rollup/plugin-json';
import typescript from '@rollup/plugin-typescript';

const NODE_BUILTINS = builtinModules.flatMap((name) => [name, `node:${name}`]);

/** Matches the node_modules directory in a module path. */
const NODE_MODULES_PATTERN = /node_modules/u;

/**
 * Replaces every match of a global regex using an async replacer.
 *
 * @param {string} code Source text to rewrite.
 * @param {RegExp} pattern Global pattern to match.
 * @param {(...args: string[]) => Promise<string>} replacer Async replacer.
 * @returns {Promise<string>} The rewritten text.
 */
async function replaceAllAsync(code, pattern, replacer) {
  const matches = [...code.matchAll(pattern)];
  const replacements = await Promise.all(
    matches.map((found) => replacer(...found)),
  );
  const segmentStart = (index) =>
    index === 0 ? 0 : matches[index - 1].index + matches[index - 1][0].length;
  const rewritten = matches.map(
    (found, index) =>
      code.slice(segmentStart(index), found.index) + replacements[index],
  );
  return rewritten.join('') + code.slice(segmentStart(matches.length));
}

/**
 * Rollup plugin that inlines the package.json files that dependencies require. It is a class so that the
 * plugin context Rollup passes as this to each hook is a legitimate use of this.
 */
class InlinePackageJsonPlugin {
  name = 'inline-json';

  async transform(code, id) {
    if (!id.includes('node_modules')) {
      return null;
    }

    const requirePattern =
      /require\((['"`])([-./\w]+?(?:package\.json|commitlint\.schema\.json))\1\)/gu;

    const rewrittenCode = await replaceAllAsync(
      code,
      requirePattern,
      async (match, _quote, requiredPath) => {
        try {
          const filePath = path.resolve(path.dirname(id), requiredPath);
          return await readFile(filePath, 'utf8');
        } catch (error) {
          this.warn(
            `Failed to inline '${requiredPath}' for ${id}: ${error.message}`,
          );
          return match;
        }
      },
    );

    return {
      code: rewrittenCode,
      map: null,
    };
  }
}

/**
 * Computes the sha256 checksum of a file's contents.
 *
 * @param {Buffer} contents The contents of the file.
 * @returns {string} The checksum in hexadecimal.
 */
function sha256(contents) {
  return createHash('sha256').update(contents).digest('hex');
}

/**
 * Places one pinned breakdance release binary in a folder. A binary that is already present with the pinned
 * checksum is kept.
 *
 * @param {string} version The breakdance release version.
 * @param {string} folder The folder that receives the binary.
 * @param {string} asset The name of the release asset.
 * @param {string} checksum The pinned sha256 of the asset.
 * @returns {Promise<void>} Resolves once the binary is in place.
 * @throws {Error} If the download fails or has any other checksum.
 */
async function placeBreakdance(version, folder, asset, checksum) {
  const file = path.join(folder, asset);
  const existing = await readFile(file).catch(() => null);
  if (existing !== null && sha256(existing) === checksum) {
    return;
  }
  const response = await fetch(
    `https://github.com/mridang/breakdance/releases/download/v${version}/${asset}`,
  );
  if (!response.ok) {
    throw new Error(`Downloading ${asset} failed with ${response.status}.`);
  }
  const contents = Buffer.from(await response.arrayBuffer());
  if (sha256(contents) !== checksum) {
    throw new Error(`The checksum of ${asset} does not match the pin.`);
  }
  await writeFile(file, contents, { mode: 0o755 });
}

/**
 * Builds the Rollup plugin that ships the pinned breakdance release binaries next to the bundle.
 *
 * @returns {import('rollup').Plugin} The plugin.
 */
const bundleBreakdance = () => ({
  name: 'bundle-breakdance',
  async writeBundle(options) {
    const release = JSON.parse(
      await readFile('src/breakdance-release.json', 'utf8'),
    );
    const folder = path.join(path.dirname(options.file), 'bin');
    await mkdir(folder, { recursive: true });
    await Promise.all(
      Object.entries(release.sha256).map(([asset, checksum]) =>
        placeBreakdance(release.version, folder, asset, checksum),
      ),
    );
  },
});

/**
 * Builds the Rollup configuration for the action bundle.
 * @param {object} [configOverrides] - Options merged into the plugin setup,
 * such as overrides for the TypeScript plugin.
 * @returns {object} The Rollup input and output configuration.
 * @example
 * ```js
 * import createRollupConfig from './rollup.config.mjs';
 * const config = createRollupConfig({ typescript: { declaration: false } });
 * ```
 */
const createRollupConfig = (configOverrides = {}) => ({
  input: 'src/main.ts',
  output: {
    file: 'dist/main.cjs',
    format: 'cjs',
    sourcemap: true,
    inlineDynamicImports: true,
    interop: (id) => {
      // For Node.js built-in modules (e.g., 'buffer', 'fs/promises'):
      // Return 'default' to ensure they are treated as pure CommonJS modules,
      // without extra '.default' wrappers, matching Node.js's native behavior.
      if (NODE_BUILTINS.includes(id)) {
        return 'default'; // CHANGED from `false` to `'default'`
      }
      // For all other modules (e.g., 'jwt-decode'), return 'esModule' to ensure
      // they get the `__esModule: true` flag, allowing `import Foo from 'foo'` to work.
      return 'esModule';
    },
  },
  onwarn(warning, warn) {
    switch (warning.code) {
      case 'CIRCULAR_DEPENDENCY':
      case 'THIS_IS_UNDEFINED': {
        return;
      }
      default: {
        warn(warning);
      }
    }
  },
  plugins: [
    json({
      preferConst: true,
      compact: true,
    }),
    new InlinePackageJsonPlugin(),
    bundleBreakdance(),
    resolve({
      exportConditions: ['node', 'default'],
      preferBuiltins: true,
    }),
    commonjs({
      include: NODE_MODULES_PATTERN,
      requireReturnsDefault: () => 'auto',
      ignore: NODE_BUILTINS,
    }),
    typescript({
      tsconfig: './tsconfig.json',
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      ...configOverrides.typescript,
    }),
  ],
  external: NODE_BUILTINS,
});

export default createRollupConfig;
