// @ts-check
import * as esbuild from 'esbuild';
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');
const tests = process.argv.includes('--tests');
const integration = process.argv.includes('--integration');

/** Prints errors in a format the `$esbuild-watch` problem matcher understands. */
/** @type {import('esbuild').Plugin} */
const problemMatcherPlugin = {
  name: 'problem-matcher',
  setup(build) {
    build.onStart(() => console.log('[watch] build started'));
    build.onEnd((result) => {
      for (const { text, location } of result.errors) {
        console.error(`✘ [ERROR] ${text}`);
        if (location) {
          console.error(`    ${location.file}:${location.line}:${location.column}:`);
        }
      }
      console.log('[watch] build finished');
    });
  },
};

/** @param {string} dir @returns {string[]} */
function findTests(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return findTests(full);
    return entry.name.endsWith('.test.ts') ? [full] : [];
  });
}

/** @type {import('esbuild').BuildOptions} */
const options = integration
  ? {
      entryPoints: ['test/integration/index.ts', 'test/integration/catalog.ts', 'test/integration/hosts.ts'],
      outdir: 'out/integration',
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node20',
      sourcemap: 'inline',
      external: ['vscode'],
      logLevel: 'warning',
    }
  : tests
    ? {
        entryPoints: findTests('test'),
        outdir: 'out/test',
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node20',
        sourcemap: 'inline',
        external: ['vscode'],
        logLevel: 'warning',
      }
    : {
        entryPoints: ['src/extension.ts'],
        outfile: 'dist/extension.js',
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node20',
        minify: production,
        sourcemap: !production,
        sourcesContent: false,
        external: ['vscode'],
        logLevel: 'silent',
        plugins: watch ? [problemMatcherPlugin] : [],
      };

/** Webview apps run in the browser sandbox of the webview, not in Node. */
/** @type {import('esbuild').BuildOptions} */
const webviewOptions = {
  entryPoints: {
    studio: 'src/webview/studio/main.ts',
    home: 'src/webview/home/main.ts',
    preview: 'src/webview/preview/main.ts',
    settings: 'src/webview/settings/main.ts',
  },
  outdir: 'dist/webview',
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  minify: production,
  sourcemap: !production,
  sourcesContent: false,
  logLevel: 'silent',
  plugins: watch ? [problemMatcherPlugin] : [],
};

/** The codicon font is served to webviews from dist/ (node_modules is not packaged). */
function copyCodicons() {
  mkdirSync('dist/codicons', { recursive: true });
  for (const file of ['codicon.css', 'codicon.ttf']) {
    copyFileSync(join('node_modules', '@vscode', 'codicons', 'dist', file), join('dist', 'codicons', file));
  }
}

const builds = tests || integration ? [options] : [options, webviewOptions];
if (!tests && !integration) {
  copyCodicons();
}

if (watch) {
  for (const build of builds) {
    const ctx = await esbuild.context(build);
    await ctx.watch();
  }
} else {
  await Promise.all(builds.map((build) => esbuild.build(build)));
}
