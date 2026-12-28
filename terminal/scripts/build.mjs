import { build } from 'esbuild'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'

await mkdir('plugin', { recursive: true })
const common = { bundle: true, legalComments: 'none', charset: 'utf8', logLevel: 'info' }
await build({ ...common, entryPoints: ['src/worker.ts'], outfile: 'plugin/worker.mjs',
  loader: { '.rb': 'text' }, platform: 'node', format: 'esm', target: 'node20' })
await build({ ...common, entryPoints: ['src/panel.ts'], outfile: 'plugin/panel.js',
  platform: 'browser', format: 'iife', target: 'chrome124', minify: true })
await build({ ...common, entryPoints: ['src/panel.css'], outfile: 'plugin/panel.css',
  target: 'chrome124', minify: true })
for (const file of ['orca-plugin.json', 'index.html']) await copyFile('src/' + file, 'plugin/' + file)
const licenses = []
for (const pkg of ['@xterm/xterm', '@xterm/addon-fit']) {
  licenses.push(pkg + '\n' + await readFile('node_modules/' + pkg + '/LICENSE', 'utf8'))
}
await writeFile('plugin/THIRD-PARTY.txt', licenses.join('\n'))
await copyFile('USAGE.md', 'plugin/README.md')
