import { build } from 'esbuild';
import path from 'node:path';

const directory = process.argv[2];
if (!directory) throw new Error('缺少发行包暂存目录');
// 将 Express 等纯 JS 依赖并入服务入口，发行包不携带 npm 或 Vue 编译工具。
await build({
  entryPoints: ['server/index.js'],
  outfile: path.join(directory, 'server/index.js'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
  logLevel: 'warning',
});
