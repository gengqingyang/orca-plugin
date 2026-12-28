import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import activate, { deactivate } from '../plugin/worker.mjs'
import { isolatedLogin } from './login.mjs'

export async function fixture(t, customDotDir = false) {
  await mkdir('.tmp', { recursive: true })
  const root = await mkdtemp(resolve('.tmp', 'zsh test-'))
  const login = await isolatedLogin(root, customDotDir)
  const a = join(root, '甲', 'work')
  const b = join(root, '乙', 'work')
  for (const p of [a, b]) await mkdir(join(p, '子目录'), { recursive: true })
  const workspace = (id, path, hostId, projectId = id) => ({
    id, path, kind: 'folder', name: 'work', branch: null, projectId, hostId
  })
  const projects = [
    { id: 'p1', path: a, name: '甲项目', hostId: 'local', kind: 'folder' },
    { id: 'p2', path: b, name: '乙项目', hostId: 'local', kind: 'folder' },
    { id: 'p3', path: a, name: '远程', hostId: 'ssh:x', kind: 'git' }
  ]
  const rows = [
    workspace('A', a, 'local', 'p1'), workspace('B', b, null, 'p2'),
    workspace('R', a, 'ssh:x', 'p3'), workspace('R2', a, 'runtime:server', 'p1'),
    workspace('R3', a, null, 'p3'), workspace('R4', a, null, null),
    workspace('D', a, 'local', 'p1'), workspace('D', b, 'local', 'p2'),
    workspace('bot:home', a, 'local', 'p1'),
    workspace('H', join(root, '.orca', 'bots', 'home'), 'local', 'p1')
  ]
  const handlers = new Map()
  const calls = []
  const controller = new AbortController()
  const env = {
    a, b, root, home: login.home, calls, rows, projects, focus: 'A',
    context: () => env.focus === null ? null : ({
      workspaceId: env.focus, displayName: 'work', branch: '',
      terminals: [{ id: 'existing-user' }, { id: 'existing-agent' }]
    }),
    request(name, data, panel = 'panel-1', signal = controller.signal) {
      return handlers.get(name)(data, { panel: { id: panel, surface: 'panel', contributionId: 'terminal' }, signal })
    },
    async attach(action = 'resume', id) {
      const { focus, auto } = await env.request('discover')
      return env.request('attach', { key: auto, focus, action, id })
    }
  }
  activate({
    host: { async call(method) {
      calls.push(method)
      if (method === 'workspace.readContext') return env.context()
      if (method === 'workspace.list') return { workspaces: rows, truncated: false }
      if (method === 'project.list') return { projects, truncated: false }
      throw new Error('Unexpected API ' + method)
    } },
    panels: { handle(name, fn) { handlers.set(name, fn) } }
  })
  t.after(async () => {
    controller.abort()
    await deactivate()
    login.restore()
    await rm(root, { recursive: true, force: true })
  })
  return env
}

export function terminal(host, view) {
  const { id, lease } = view
  let cursor = 0
  let received = Buffer.alloc(0)
  return {
    id, lease,
    send: (data, size) => host.request('send', { id, lease, data, size }),
    async until(pattern, timeout = 4500) {
      const signal = AbortSignal.timeout(timeout)
      while (!signal.aborted) {
        const packet = await host.request('read', { id, lease, cursor }, undefined, signal)
        cursor = packet.next
        received = Buffer.concat([received, Buffer.from(packet.data, 'base64')])
        const text = received.toString()
        if (pattern.test(text)) { received = Buffer.alloc(0); return text }
        if (packet.exited) throw new Error('Early exit ' + packet.status)
      }
      throw new Error('Missing expected PTY marker')
    }
  }
}
