import { randomUUID } from 'node:crypto'
import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import type { OrcaWorkerApi, PanelRequestContext } from 'orca/worker'
import { catalog, eligiblePath, focusId } from './targets'
import { Shell } from './shell'
import type { Catalog, Link, Open, Target } from './protocol'

type Binding = {
  lease: string
  focus: string | null
  shell: Shell
  checked: number
}
const sessions = new Map<string, Shell>()
const recent = new Map<string, string>()
const bindings = new Map<string, Binding>()
const pending = new Map<string, symbol>()

function refuse(reason: string, code = 'conflict'): never {
  throw Object.assign(new Error(reason), { code })
}
function caller({ panel, signal }: PanelRequestContext) {
  if (panel.surface !== 'panel' || panel.contributionId !== 'terminal' || signal.aborted) {
    refuse('请求已失效。', 'cancelled')
  }
  return panel.id
}
function linked(ctx: PanelRequestContext, req: Link) {
  const binding = bindings.get(caller(ctx))
  if (!binding || !req || binding.lease !== req.lease || binding.shell.id !== req.id ||
      !sessions.has(req.id)) refuse('终端连接已变化，请重新连接。')
  return binding
}

function directoryOf(target: Target): string {
  try {
    const dir = realpathSync.native(target.path)
    if (eligiblePath(dir) && statSync(dir).isDirectory()) return dir
  } catch { /* Never fall back to the worker's own cwd. */ }
  refuse('工作区目录不存在、不可访问或属于保留目录。', 'action_failed')
}

function match(c: Catalog, req: Pick<Open, 'focus' | 'key'>) {
  const target = c.choices.find(w => w.key === req.key)
  if (!target || c.focus !== req.focus || (c.auto && c.auto !== req.key)) {
    refuse('工作区已变更，请重新选择。')
  }
  return target
}

function start(target: Target, dir: string, tabs: Shell[]) {
  if (sessions.size >= 16) refuse('最多保留 16 个终端，请先关闭不再使用的终端。', 'action_failed')
  try {
    if (process.platform !== 'darwin') throw new Error()
    accessSync('/usr/bin/ruby', constants.X_OK)
    accessSync('/bin/zsh', constants.X_OK)
  } catch { refuse('需要本机 macOS、/usr/bin/ruby 和 /bin/zsh。', 'unavailable') }
  const shell = new Shell(target, Math.max(0, ...tabs.map(t => t.number)) + 1, dir)
  sessions.set(shell.id, shell)
  tabs.push(shell)
  return shell
}

export default function activate(orca: OrcaWorkerApi) {
  const readFocus = () => orca.host.call('workspace.readContext')
  async function discover(): Promise<Catalog> {
    const [workspaces, projects] = await Promise.all([
      orca.host.call('workspace.list'), orca.host.call('project.list')
    ])
    return catalog(await readFocus(), workspaces, projects)
  }

  // A request may finish after an unrelated workspace or tab has taken the
  // panel. Invalidate immediately, then recheck identity after every await.
  async function refresh(ctx: PanelRequestContext) {
    const panel = caller(ctx)
    const ticket = Symbol()
    bindings.delete(panel)
    pending.set(panel, ticket)
    try {
      const result = await discover()
      if (pending.get(caller(ctx)) !== ticket) refuse('已切换面板。', 'cancelled')
      return result
    } finally {
      if (pending.get(panel) === ticket) pending.delete(panel)
    }
  }

  async function verify(ctx: PanelRequestContext, req: Link, full: boolean) {
    const b = linked(ctx, req)
    if (full || Date.now() - b.checked >= 5000) {
      const target = match(await discover(), { focus: b.focus, key: b.shell.target.key })
      if (directoryOf(target) !== b.shell.directory) refuse('工作区路径已更改。')
      b.checked = Date.now()
    } else if (focusId(await readFocus()) !== b.focus) {
      refuse('工作区已切换。')
    }
    return linked(ctx, req)
  }

  orca.panels.handle('discover', (_, ctx) => refresh(ctx))
  orca.panels.handle('attach', async (req, ctx) => {
    if (!req || !['resume', 'new', 'select'].includes(req.action)) refuse('无效操作。', 'invalid_params')
    const c = await refresh(ctx)
    const target = match(c, req)
    const directory = directoryOf(target)
    const tabs = [...sessions.values()].filter(s => s.target.key === target.key && s.directory === directory)
    let shell = tabs.find(t => t.id === (req.action === 'select' ? req.id : recent.get(target.key)))
    if (req.action === 'select' && !shell) refuse('找不到对应终端。')
    if (req.action === 'resume' && !shell) shell = tabs.at(-1)
    if (!shell || req.action === 'new') shell = start(target, directory, tabs)
    recent.set(target.key, shell.id)
    const lease = randomUUID()
    // A remounted page gets a different panel id. An older instance must not
    // continue to own the same PTY or be able to resize it.
    for (const [id, b] of bindings) if (b.shell === shell) bindings.delete(id)
    bindings.set(caller(ctx), { shell, lease, focus: c.focus, checked: Date.now() })
    return {
      id: shell.id, lease, target, manual: !c.auto, end: shell.history.end,
      tabs: tabs.map(t => ({ id: t.id, number: t.number, exited: t.exited }))
    }
  })
  orca.panels.handle('read', async (req, ctx) => {
    const { shell } = linked(ctx, req)
    if (!Number.isSafeInteger(req.cursor) || req.cursor < 0 || req.cursor > shell.history.end) {
      refuse('无效的输出位置。', 'invalid_params')
    }
    const chunk = await shell.read(req.cursor, ctx.signal)
    if (Date.now() - linked(ctx, req).checked >= 5000) await verify(ctx, req, true)
    linked(ctx, req)
    return chunk
  })
  orca.panels.handle('send', async (req, ctx) => {
    const { data, size } = req
    if (typeof data !== 'string' || data.length > 16384 ||
        (size && (!Number.isInteger(size.rows) || !Number.isInteger(size.cols) ||
          size.rows < 1 || size.rows > 500 || size.cols < 2 || size.cols > 1000))) {
      refuse('终端输入或尺寸无效。', 'invalid_params')
    }
    // Recheck the directory and host before command submission as well as on
    // the periodic check. Ordinary key bursts still require a fresh focus id.
    const { shell } = await verify(ctx, req, /[\r\n\x04]/.test(data))
    linked(ctx, req)
    shell.send(data, size)
    return { accepted: true as const }
  })
  orca.panels.handle('close', async (req, ctx) => {
    const { shell } = await verify(ctx, req, true)
    linked(ctx, req)
    sessions.delete(shell.id)
    if (recent.get(shell.target.key) === shell.id) recent.delete(shell.target.key)
    for (const [panel, b] of bindings) if (b.shell === shell) bindings.delete(panel)
    await shell.close()
    return { closed: true as const }
  })
}

export async function deactivate() {
  bindings.clear()
  pending.clear()
  recent.clear()
  const all = [...sessions.values()]
  sessions.clear()
  await Promise.all(all.map(t => t.close()))
}
