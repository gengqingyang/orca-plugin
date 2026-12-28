import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import type { Catalog, Link, Open, TerminalSize, View } from './protocol'
import palette from './iterm.json'

const el = (id: string) => document.getElementById(id)!
const tabs = el('tabs') as HTMLSelectElement
const surface = el('screen')
const terminalFont = () => getComputedStyle(surface).fontFamily
// This iTerm profile has one palette for both appearances. Chrome outside
// the terminal follows Orca, including the workspace and session controls.
el('pane').style.setProperty('--console', palette.background)
let generation = 0
let active: ConsoleView | undefined
let knownFocus: string | null | undefined
let currentCatalog: Catalog | undefined
let intersecting = false
let visible = false

function state(heading: string, reason = '', retry = false) {
  el('heading').textContent = heading
  el('reason').textContent = reason
  el('choices').replaceChildren()
  el('retry').hidden = !retry
  el('retry').textContent = '重新连接'
  el('state').hidden = false
  el('pane').hidden = true
}

function reset() {
  generation++
  active?.dispose()
  active = undefined
  surface.replaceChildren()
  return generation
}

function fail(error: unknown) {
  reset()
  const e = error as { code?: string; message?: string }
  const reason = e?.code === 'conflict' ? '工作区或连接已变化，请确认目标后重新连接。'
    : e?.code === 'rate_limited' ? 'Orca 请求过于频繁，请稍后重试。'
    : e?.code === 'timeout' ? '等待 Orca 响应超时。'
    : e?.message || '请检查工作区权限与本机运行环境。'
  state('终端连接中断', reason + ' 未确认的输入不会自动重发。', true)
}

function choose(c: Catalog) {
  state('选择本地工作区', (c.choices.length
    ? '当前没有可确认的本地工作区。选择后将在对应目录打开终端。'
    : '暂无可用工作区。请先在 Orca 中打开本地项目。') +
    (c.truncated ? ' Orca 仅返回了部分项目。' : ''), true)
  for (const w of c.choices) {
    const button = document.createElement('button')
    const name = document.createElement('span')
    const path = document.createElement('small')
    name.textContent = w.name
    path.textContent = w.path
    name.append(path)
    const folder = el('projectIcon').cloneNode(true) as SVGElement
    folder.removeAttribute('id')
    folder.removeAttribute('hidden')
    button.append(folder, name)
    button.title = w.path + ' · ' + w.id
    button.onclick = () => void open({ focus: c.focus, key: w.key, action: 'resume' })
    el('choices').append(button)
  }
}

async function sync() {
  const ticket = reset()
  currentCatalog = undefined
  state('正在连接工作区…')
  if (!visible) return
  try {
    const c = await orca.plugin.request('discover')
    if (ticket !== generation || !visible) return
    knownFocus = c.focus
    currentCatalog = c
    if (!c.auto) return choose(c)
    await open({ focus: c.focus, key: c.auto, action: 'resume' })
  } catch (e) { if (ticket === generation) fail(e) }
}

async function open(request: Open) {
  const ticket = reset()
  state('正在连接终端…')
  try {
    const view = await orca.plugin.request('attach', request)
    if (ticket !== generation) return
    el('state').hidden = true
    el('pane').hidden = false
    el('name').textContent = view.target.name
    el('name').title = view.target.name + ' · ' + view.target.id
    el('path').textContent = view.target.path
    el('dir').title = '工作区起始目录 · ' + view.target.path
    el('backButton').hidden = !view.manual
    el('projectIcon').toggleAttribute('hidden', view.manual)
    el('notice').hidden = el('confirm').hidden = el('ended').hidden = true
    tabs.replaceChildren(...view.tabs.map(t =>
      new Option('zsh ' + t.number + (t.exited ? ' · 已退出' : ''), t.id)))
    tabs.value = view.id
    active = new ConsoleView(request, view)
    active.start()
  } catch (e) { if (ticket === generation) fail(e) }
}

class ConsoleView {
  private readonly abort = new AbortController()
  private readonly fit = new FitAddon()
  private readonly observer = new ResizeObserver(() => this.resize())
  private readonly link: Link
  private readonly term = new Terminal({
    allowTransparency: false, cursorBlink: true, cursorStyle: 'block',
    cursorInactiveStyle: 'outline', scrollback: 5000, disableStdin: true,
    fontSize: 12, lineHeight: 1, logLevel: 'off',
    fontFamily: terminalFont(),
    theme: palette,
    linkHandler: { activate() {} }
  })
  private cursor = 0
  private pending = ''
  private size?: TerminalSize
  private sending?: Promise<void>
  private switching = false
  private live = false
  private confirming = false
  private ending = false

  constructor(readonly request: Open, readonly view: View) {
    this.link = { id: view.id, lease: view.lease }
  }

  start() {
    const t = this.term
    // The PTY controls glyphs, colors and the cursor, never navigation, page
    // title, clipboard, or the identity/path of the session shown above it.
    for (const code of [0, 1, 2, 8, 52]) t.parser.registerOscHandler(code, () => true)
    t.loadAddon(this.fit)
    t.open(surface)
    t.textarea?.setAttribute('aria-label', '终端输入')
    // Let xterm handle IME, bracketed paste, function keys, DECCKM, and
    // device-status queries from interactive applications. No replies during replay.
    t.onData(data => this.key(data))
    t.attachCustomKeyEventHandler(event => {
      if (event.metaKey && ['c', 'v'].includes(event.key.toLowerCase())) return false
      return true
    })
    this.observer.observe(surface)
    this.resize()
    if (!this.view.end && !this.view.tabs.find(x => x.id === this.view.id)?.exited) this.enable()
    void this.stream()
  }

  theme() {
    this.term.options.fontFamily = terminalFont()
    this.resize()
  }

  focus() {
    // Never activate the parent window or move focus out of a chat in a
    // sibling frame, even when a delayed attach or replay just completed.
    if (active !== this || !this.live || this.confirming || this.switching ||
        !visible || document.hidden || !document.hasFocus() ||
        !surface.clientWidth || !surface.clientHeight) return
    this.term.focus()
  }

  private resize() {
    if (active !== this || !surface.clientWidth || !surface.clientHeight) return
    this.fit.fit()
    this.size = { cols: this.term.cols, rows: this.term.rows }
    if (this.live) void this.flush()
  }

  private enable() {
    this.live = true
    this.term.options.disableStdin = this.confirming
    this.resize()
    this.focus()
  }

  private async stream() {
    try {
      while (active === this) {
        const packet = await orca.plugin.request('read', { ...this.link, cursor: this.cursor },
          { signal: this.abort.signal, timeoutMs: 15000 })
        if (active !== this) return
        this.cursor = packet.next
        if (packet.lost) {
          this.term.reset()
          el('notice').textContent = '输出量较大，部分较早内容已省略。'
          el('notice').hidden = false
        }
        if (packet.data) {
          const bytes = Uint8Array.from(atob(packet.data), ch => ch.charCodeAt(0))
          await new Promise<void>(resolve => this.term.write(bytes, resolve))
          if (active !== this) return
        }
        if (packet.exited) {
          this.ending = true
          this.live = false
          this.term.options.disableStdin = true
          el('exitStatus').textContent = packet.next === 0
            ? '启动失败，请检查 Ruby PTY 和 zsh。'
            : '已退出' + (packet.status === null ? '' : ' · ' + packet.status)
          tabs.selectedOptions[0].textContent = tabs.selectedOptions[0].textContent!.split(' · ')[0] + ' · 已退出'
          this.confirm(false)
          break
        }
        if (!this.live && this.cursor >= this.view.end) this.enable()
        // One bounded long poll at a time. Coalesce bursts without idle polling.
        if (this.live) await new Promise(resolve => setTimeout(resolve, 50))
      }
    } catch (e) { if (active === this) fail(e) }
  }

  private key(data: string) {
    if (!this.live || this.confirming || this.switching || active !== this) return
    if (this.pending.length + data.length > 128 * 1024) {
      el('notice').textContent = '输入过长，本次未发送，请分段粘贴。'
      el('notice').hidden = false
      return
    }
    this.pending += data
    void this.flush()
  }

  // No retries: an interrupted request may already have reached the shell.
  private flush() {
    if (!this.sending) this.sending = this.drain().finally(() => { this.sending = undefined })
    return this.sending
  }

  private async drain() {
    try {
      while (active === this && this.live && (this.size || this.pending)) {
        let cut = Math.min(16384, this.pending.length)
        if (/[\ud800-\udbff]/.test(this.pending.charAt(cut - 1))) cut--
        if (cut === 0 && !this.size) break
        const data = this.pending.slice(0, cut)
        this.pending = this.pending.slice(cut)
        const size = this.size
        this.size = undefined
        await orca.plugin.request('send', { ...this.link, data, ...(size ? { size } : {}) },
          { signal: this.abort.signal, timeoutMs: 6000 })
        if (data) await new Promise(resolve => setTimeout(resolve, 24))
      }
    } catch (e) { if (active === this && !this.ending) fail(e) }
  }

  // A deliberate tab switch drains buffered keys in their original session.
  // An external workspace change still aborts immediately, with no replay.
  async switchTab(request: Open) {
    if (this.switching) return
    this.switching = true
    this.term.options.disableStdin = true
    await this.flush()
    if (active === this) await open(request)
  }

  confirm(value: boolean) {
    this.confirming = value
    el('confirm').hidden = !value
    el('ended').hidden = value || !this.ending
    this.term.options.disableStdin = value || !this.live
    if (value) el('cancel').focus()
    else this.focus()
  }

  async close() {
    if (!this.confirming) return
    const ticket = reset()
    state('正在关闭终端…')
    try {
      await orca.plugin.request('close', this.link)
      if (ticket !== generation) return
      const { focus, key } = this.request
      if (this.view.tabs.length > 1) return void open({ focus, key, action: 'resume' })
      state('终端已关闭', '', true)
      el('retry').textContent = this.view.manual ? '选择工作区' : '新建终端'
    } catch (e) { if (ticket === generation) fail(e) }
  }

  dispose() {
    this.pending = ''
    this.abort.abort()
    this.observer.disconnect()
    this.term.dispose()
  }
}

function change(id?: string) {
  if (!active) return
  const { focus, key } = active.request
  void active.switchTab({ focus, key, action: id ? 'select' : 'new', ...(id ? { id } : {}) })
}

el('backButton').onclick = el('retry').onclick = () => {
  el('retry').textContent = '重新连接'
  void sync()
}
el('add').onclick = el('restart').onclick = () => change()
tabs.onchange = () => change(tabs.value)
el('close').onclick = () => active?.confirm(true)
el('cancel').onclick = () => active?.confirm(false)
el('stop').onclick = () => void active?.close()
// The browser may blur the textarea after mousedown on the padding around
// xterm. Restore focus on the completed click too. Leave native selection,
// dragging and scrollbar events alone, and never focus a different frame.
const shell = document.querySelector<HTMLElement>('.shell')!
for (const type of ['mousedown', 'click'] as const) {
  shell.addEventListener(type, event => {
    if (event.button === 0) active?.focus()
  })
}
window.addEventListener('focus', () => {
  if (document.activeElement === document.body) active?.focus()
})

orca.on('theme', () => active?.theme())
orca.on('workspace.changed', ({ context }) => {
  const id = context?.workspaceId || null
  if (id && id === knownFocus && currentCatalog?.auto) return
  knownFocus = id
  void sync()
})
orca.on('workspace.created', () => { if (!active) void sync() })
orca.on('workspace.removed', () => void sync())
function updateVisibility() {
  const next = intersecting && !document.hidden
  if (next === visible) return
  visible = next
  if (!visible) return
  if (active) {
    const before = active
    void orca.host.call('workspace.readContext').then(context => {
      if (active !== before) return
      if ((context?.workspaceId || null) !== knownFocus) void sync()
      else before.focus()
    }, () => { if (active === before) void sync() })
  } else void sync()
}
document.addEventListener('visibilitychange', updateVisibility)
new IntersectionObserver(([entry]) => {
  intersecting = entry.isIntersecting && entry.intersectionRect.width > 0 && entry.intersectionRect.height > 0
  updateVisibility()
}).observe(document.body)
