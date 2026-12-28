// scripts/verify.mjs runs this file beside a temporary copy of the exact bundle.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { isolatedLogin } from './login.mjs'

test('workspace:read only • Orca mock host, real packaged worker and macOS zsh', async () => {
  const path = await mkdtemp(join(tmpdir(), 'orca-worker-'))
  const login = await isolatedLogin(path, true)
  const row = { kind: 'folder', id: 'work-A', name: 'work', branch: null, path, projectId: 'P', hostId: 'local' }
  const host = mockHost({
    capabilities: ['workspace:read'],
    results: {
      'workspace.readContext': { workspaceId: row.id, displayName: 'work', branch: '', terminals: [] },
      'workspace.list': { workspaces: [row, { ...row, id: 'untrusted', hostId: 'ssh:example' }], truncated: false },
      'project.list': { projects: [{ ...row, id: 'P' }], truncated: false }
    }
  })
  const worker = await mountWorker(main, { host })
  try {
    const panel = { panel: 'terminal' }
    const c = await worker.request('discover', undefined, panel)
    assert.equal(c.choices.length, 1)
    assert.equal(c.auto, c.choices[0].key)
    const view = await worker.request('attach', { key: c.auto, focus: row.id, action: 'resume' }, panel)
    const link = { id: view.id, lease: view.lease }
    await worker.request('send', { ...link, data: '[[ $boot_stage == complete ]] && echo $((599+231))\r' }, panel)
    let out = '', cursor = 0
    for (let i = 0; i < 50 && !out.includes('\r\n830\r\n'); i++) {
      const packet = await worker.request('read', { ...link, cursor }, panel)
      out += Buffer.from(packet.data, 'base64').toString()
      cursor = packet.next
      if (packet.exited) break
    }
    assert.equal(out.includes('\r\n830\r\n'), true)
    await worker.request('close', link, panel)
    assert.deepEqual(worker.refusals, [])
    assert.deepEqual(worker.logs, [])
    assert.deepEqual(worker.posts, [])
    assert.deepEqual(host.data().storage, {})
  } finally {
    await worker.deactivate()
    login.restore()
    await rm(path, { recursive: true, force: true })
  }
})
