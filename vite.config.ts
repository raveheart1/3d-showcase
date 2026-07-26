/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = fileURLToPath(new URL('.', import.meta.url));

/**
 * GLSL plugin: imports `.glsl` files as strings and expands
 * `#include <name>` directives against /src/shaders/lib/<name>.glsl.
 * Relative includes `#include "./x.glsl"` resolve against the including file.
 * Include guards are the author's job; cycles throw at build time.
 */
function glslPlugin(): Plugin {
  const libRoot = resolve(projectRoot, 'src/shaders/lib');

  function expand(source: string, fromFile: string, stack: string[]): string {
    return source.replace(
      /^[ \t]*#include[ \t]+[<"]([^>"]+)[>"][ \t]*$/gm,
      (_m, spec: string) => {
        let file: string;
        if (spec.startsWith('.')) {
          file = resolve(dirname(fromFile), spec);
        } else {
          file = resolve(libRoot, spec.endsWith('.glsl') ? spec : `${spec}.glsl`);
        }
        if (stack.includes(file)) {
          throw new Error(`GLSL include cycle: ${[...stack, file].join(' -> ')}`);
        }
        const text = readFileSync(file, 'utf8');
        return expand(text, file, [...stack, file]);
      },
    );
  }

  return {
    name: 'glsl-include',
    enforce: 'pre',
    transform(_code, id) {
      const clean = id.split('?')[0] ?? '';
      if (!clean.endsWith('.glsl')) return null;
      const source = readFileSync(clean, 'utf8');
      const expanded = expand(source, clean, [clean]);
      return {
        code: `export default ${JSON.stringify(expanded)};`,
        map: null,
      };
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [glslPlugin()],
  worker: { format: 'es' },
  server: {
    watch: {
      // agent worktrees + their dists are not part of the dev session
      ignored: ['**/.worktrees/**', '**/dist/**', '**/node_modules/**'],
    },
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
  },
  test: {
    exclude: ['node_modules/**', '.worktrees/**', 'dist/**'],
    // the greedy-mesher coverage test grinds a 32³ chunk twice; parallel
    // workers can push it past the 5s default on a loaded machine
    testTimeout: 20000,
  },
});
