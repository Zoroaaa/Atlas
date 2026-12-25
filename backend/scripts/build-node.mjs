/**
 * 使用 esbuild 打包 Node 运行时入口（dist/server.mjs）。
 *
 * 说明：CJS 依赖（如 @aws-sdk）被打进 ESM 产物后会使用内部 require 兜底，
 * 因此通过 banner 注入 createRequire，保证 Node 原生内置模块可被动态 require。
 */
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

await build({
  absWorkingDir: backendDir,
  entryPoints: ['src/node/server.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  tsconfig: 'tsconfig.json',
  outfile: 'dist/server.mjs',
  banner: {
    js: "import { createRequire as __nodeCreateRequire } from 'node:module'; const require = __nodeCreateRequire(import.meta.url);",
  },
  logLevel: 'info',
});
