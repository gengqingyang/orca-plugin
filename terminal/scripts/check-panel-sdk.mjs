// Only validate disposable copies. Never install or load a probe.
import { spawnSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'

const cli = '/Applications/Orca.app/Contents/Resources/bin/orca'
await mkdir('.tmp', { recursive: true })
await mkdir('evidence', { recursive: true })
const dir = await mkdtemp('.tmp/manifest-')
const results = {}
try {
  await cp('plugin', dir, { recursive: true })
  const source = await readFile('plugin/orca-plugin.json', 'utf8')
  for (const [name, variant] of Object.entries({
    control: {}, omitted: { title: undefined }, empty: { title: '' }, whitespace: { title: ' ' },
    iconOnly: { iconOnly: true }, showTitle: { showTitle: false }, hideTitle: { hideTitle: true },
    activeBackground: { activeBackground: 'transparent' }, ariaLabel: { ariaLabel: '终端' }
  })) {
    const manifest = JSON.parse(source)
    Object.assign(manifest.contributes.panels[0], variant)
    await writeFile(dir + '/orca-plugin.json', JSON.stringify(manifest))
    const p = spawnSync(cli, ['plugin', 'validate', dir, '--json'], { encoding: 'utf8' })
    if (p.error) throw p.error
    const r = JSON.parse(p.stdout)
    if (!r.ok && r.error.code !== 'plugin_invalid') throw Error(r.error.code)
    results[name] = { valid: r.ok, exit: p.status, errors: r.error?.data?.errors ?? [] }
  }
  const output = JSON.stringify(results, null, 2)
  await writeFile('evidence/panel-sdk.json', output + '\n')
  console.log(output)
} finally {
  await rm(dir, { force: true, recursive: true })
}
