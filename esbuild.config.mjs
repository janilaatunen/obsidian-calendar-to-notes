import esbuild from 'esbuild';
import { rmSync } from 'node:fs';
import { builtinModules } from 'node:module';

const production = process.argv[2] === 'production';
const outdir = 'dist';

rmSync(outdir, { recursive: true, force: true });

// dist/ gets everything a vault needs: the bundle, and the manifest and styles copied as they are
const context = await esbuild.context({
	entryPoints: ['main.ts', 'manifest.json', 'styles.css'],
	loader: { '.json': 'copy', '.css': 'copy' },
	outdir,
	bundle: true,
	external: ['obsidian', 'electron', '@codemirror/*', '@lezer/*', ...builtinModules, 'node:*'],
	format: 'cjs',
	target: 'es2021',
	logLevel: 'info',
	sourcemap: production ? false : 'inline',
});

if (production) {
	await context.rebuild();
	await context.dispose();
} else {
	await context.watch();
}
