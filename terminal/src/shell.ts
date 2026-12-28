import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { userInfo } from 'node:os'
import { isAbsolute } from 'node:path'
import type { Packet, TerminalSize, Target } from './protocol'
import program from './pty.rb'

const CAPACITY = 1024 * 1024
const CHUNK = 96 * 1024

// Pass through the host's normal login environment, but not Orca/agent
// credentials, injected Node or Ruby options, or a parent shell's prompt.
function loginEnvironment(cwd: string): NodeJS.ProcessEnv {
  const { username, homedir } = userInfo()
  const parent = process.env
  const env: NodeJS.ProcessEnv = {
    HOME: parent.HOME && isAbsolute(parent.HOME) ? parent.HOME : homedir,
    USER: username, LOGNAME: username, PWD: cwd, SHELL: '/bin/zsh',
    TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'Orca',
    LANG: parent.LANG || 'en_US.UTF-8'
  }
  for (const key of ['PATH', 'TZ', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', 'LC_NUMERIC',
    'LC_TIME', 'LC_COLLATE', 'LC_MONETARY']) {
    if (parent[key]) env[key] = parent[key]
  }
  // Never resolve a relative startup directory against an untrusted workspace.
  for (const key of ['ZDOTDIR', 'TMPDIR', 'SSH_AUTH_SOCK']) {
    const value = parent[key]
    if (value && isAbsolute(value)) env[key] = value
  }
  return env
}

// Sequence numbers count PTY bytes, not characters. xterm keeps its streaming
// UTF-8 decoder between chunks. No shell bytes are written to persistent storage.
class History {
  private ring = Buffer.alloc(CAPACITY)
  end = 0

  append(bytes: Buffer) {
    this.end += bytes.length
    const src = bytes.subarray(Math.max(0, bytes.length - CAPACITY))
    const at = (this.end - src.length) % CAPACITY
    const first = src.copy(this.ring, at)
    if (first < src.length) src.copy(this.ring, 0, first)
  }

  take(cursor: number) {
    const from = Math.max(cursor, this.end - CAPACITY)
    const next = Math.min(from + CHUNK, this.end)
    const data = Buffer.alloc(next - from)
    const first = this.ring.copy(data, 0, from % CAPACITY)
    if (first < data.length) this.ring.copy(data, first, 0)
    return { next, data: data.toString('base64'), lost: from !== cursor }
  }

  clear() { this.ring.fill(0) }
}

export class Shell {
  readonly id = randomUUID()
  readonly history = new History()
  readonly stopped: Promise<void>
  readonly child
  private listeners = new Set<() => void>()
  exited = false
  status: number | null = null

  constructor(readonly target: Target, readonly number: number, readonly directory: string) {
    this.child = spawn('/usr/bin/ruby', ['--disable-gems', '-W0', '-e', program], {
      cwd: directory, shell: false, stdio: ['pipe', 'pipe', 'ignore'],
      env: loginEnvironment(directory)
    })
    this.child.stdout.on('data', (data: Buffer) => {
      this.history.append(data)
      this.notify()
    })
    this.child.stdin.on('error', () => this.child.stdin.destroy())
    this.child.on('error', () => this.notify())
    this.stopped = new Promise(resolve => {
      this.child.once('close', status => {
        this.status = status
        this.exited = true
        this.notify()
        resolve()
      })
    })
  }

  private notify() {
    for (const done of this.listeners) done()
  }

  async read(cursor: number, signal: AbortSignal): Promise<Packet> {
    if (!this.exited && cursor === this.history.end && !signal.aborted) {
      await new Promise<void>(resolve => {
        const done = () => {
          this.listeners.delete(done)
          signal.removeEventListener('abort', done)
          clearTimeout(timer)
          resolve()
        }
        const timer = setTimeout(done, 7000)
        this.listeners.add(done)
        signal.addEventListener('abort', done, { once: true })
      })
    }
    const chunk = this.history.take(cursor)
    return { ...chunk, exited: this.exited && chunk.next === this.history.end, status: this.status }
  }

  send(data: string, size?: TerminalSize) {
    const pipe = this.child.stdin
    if (this.exited || !pipe.writable || pipe.writableLength > 256 * 1024) {
      throw new Error('终端已退出或输入队列已满。')
    }
    let frame = size ? 'S' + size.rows + ' ' + size.cols + '\n' : ''
    if (data) frame += 'I' + Buffer.from(data).toString('base64') + '\n'
    pipe.write(frame)
  }

  async close() {
    this.child.stdin.end()
    const guard = setTimeout(() => this.child.kill('SIGKILL'), 1200)
    await this.stopped
    clearTimeout(guard)
    this.history.clear()
  }
}
