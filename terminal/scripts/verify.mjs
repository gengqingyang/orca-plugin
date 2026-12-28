import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, copyFile, cp, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const cli = '/Applications/Orca.app/Contents/Resources/bin/orca'
await mkdir('.tmp', { recursive: true })
await mkdir('evidence', { recursive: true })
const run = await mkdtemp(resolve('.tmp/verify-'))
try {
  for (const verb of ['validate', 'inspect', 'check', 'test']) {
    let dir = 'plugin'
    if (verb === 'test') {
      dir = run + '/copy'
      await cp('plugin', dir, { recursive: true })
      await copyFile('tests/worker.test.mjs', dir + '/worker.test.mjs')
      await copyFile('tests/login.mjs', dir + '/login.mjs')
    }
    const proc = spawnSync(cli, ['plugin', verb, dir, '--json'], {
      encoding: 'utf8', env: { ...process.env, TMPDIR: run }, timeout: 45000
    })
    if (proc.stderr) process.stderr.write(proc.stderr)
    if (proc.error) throw proc.error
    console.log(proc.stdout)
    const report = JSON.parse(proc.stdout)
    if (!report.ok || proc.status !== 0) throw new Error(report.error?.code || 'CLI failed')
    if (verb === 'inspect') {
      const { plugin } = report.result
      assert.equal(plugin.pluginKey, 'local.workspace-zsh')
      assert.equal(plugin.grants.execution, 'trusted-worker')
      assert.deepEqual(plugin.grants.capabilities.map(c => c.kind), ['workspace:read'])
      assert.deepEqual(plugin.grants.contributions, [{ kind: 'panels', name: '终端' }])
    }
    await writeFile('evidence/' + verb + '.json', proc.stdout)
  }
} finally {
  await rm(run, { recursive: true, force: true })
}
