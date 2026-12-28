// src/worker.ts
import { randomUUID as randomUUID2 } from "node:crypto";
import { accessSync, constants, realpathSync, statSync } from "node:fs";

// src/targets.ts
import { homedir } from "node:os";
import { isAbsolute, normalize } from "node:path";
var unsafeText = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u;
var reservedId = /^(?:(?:local|folder|worktree):)*(?:bot(?:s|[-_]?home)?|main[-_]?chat)(?:[:/.-]|$)/i;
function eligiblePath(path) {
  if (!isAbsolute(path) || unsafeText.test(path) || path.startsWith("//")) return false;
  const p = normalize(path).replace(/\/$/, "");
  if (!p || p === homedir() || path.split("/").includes("..")) return false;
  return !/(?:^|\/)(?:\.orca(?:-dev)?|(?:Library\/Application Support|\.config|\.local\/share)\/orca(?:-dev)?)\/(?:.*\/)?(?:bots?|bot[-_]?(?:homes?|workspaces?))(?:\/|$)/i.test(p) && !/(?:^|\/)(?:\.?orca[-_]bots?|\.?orca[-_]bot[-_]homes?|\.?bot[-_]homes?)(?:\/|$)/i.test(p);
}
function focusId(context) {
  return context?.workspaceId || null;
}
function catalog(context, rows, projects) {
  const focus = focusId(context);
  const choices = [];
  const ids = /* @__PURE__ */ new Set();
  const duplicate = /* @__PURE__ */ new Set();
  for (const { id } of rows.workspaces) {
    if (ids.has(id)) duplicate.add(id);
    ids.add(id);
  }
  for (const w of rows.workspaces) {
    if (!w.id || reservedId.test(w.id) || duplicate.has(w.id) || !eligiblePath(w.path)) continue;
    if (w.kind !== "folder" && w.kind !== "worktree") continue;
    if (w.hostId !== "local" && w.hostId !== null) continue;
    const matches = w.projectId ? projects.projects.filter((p) => p.id === w.projectId) : [];
    if (w.projectId) {
      const p = matches[0];
      if (matches.length !== 1 || !p || p.hostId !== "local" || p.hidden || reservedId.test(p.id) || !eligiblePath(p.path)) continue;
    }
    if (w.hostId === null && !matches.length) continue;
    const name = [matches[0]?.name || w.project, w.name].filter((s, i, all) => s && !unsafeText.test(s) && all.indexOf(s) === i).join(" · ");
    choices.push({
      id: w.id,
      name: name || w.path,
      path: w.path,
      key: JSON.stringify([w.id, w.kind, w.hostId, w.projectId ?? null, w.path])
    });
  }
  const auto = choices.find((w) => w.id === focus)?.key ?? null;
  return { choices, auto, focus, truncated: rows.truncated || projects.truncated };
}

// src/shell.ts
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { userInfo } from "node:os";
import { isAbsolute as isAbsolute2 } from "node:path";

// src/pty.rb
var pty_default = `# Static helper embedded in worker.mjs. Never interpolate input or workspace
# names into this program. The inherited cwd is set by Node's spawn.
require 'pty'
require 'io/console'

STDIN.binmode
STDOUT.binmode
STDOUT.sync = true
# Let zsh source its normal login and interactive startup files exactly once.
# No shell command or workspace path is injected into the terminal.
master, writer, shell = PTY.spawn('/bin/zsh', '-li')
master.binmode
writer.binmode
writer.sync = true
master.winsize = [24, 80]

# Do not block PTY output or stdin EOF detection behind a stopped reader.
frames = ''.b
pending = ''.b
begin
  loop do
    readable, writable = IO.select([STDIN, master], pending.empty? ? [] : [writer])
    if readable.include?(STDIN)
      frames << STDIN.readpartial(65536)
      while (offset = frames.index("\\n"))
        frame = frames.slice!(0, offset + 1).chomp
        case frame.getbyte(0)
        when 73 # I + base64, including raw control keys
          pending << frame[1..-1].unpack1('m0')
          raise IOError if pending.bytesize > 1048576
        when 83 # S + rows + space + columns
          master.winsize = frame[1..-1].split.map(&:to_i)
        end
      end
    end
    if writable.include?(writer)
      count = writer.write_nonblock(pending, exception: false)
      pending.slice!(0, count) if count.is_a?(Integer)
    end
    STDOUT.write(master.readpartial(32768)) if readable.include?(master)
  end
rescue IOError, Errno::EIO, Errno::EPIPE, Interrupt
ensure
  master.close
  writer.close
  begin
    25.times do
      break if Process.waitpid(shell, Process::WNOHANG)
      sleep 0.02
    end
    unless $?
      Process.kill('KILL', shell)
      Process.waitpid(shell)
    end
  rescue Errno::ESRCH, Errno::ECHILD
  end
end
exit($? && $?.exitstatus || 1)
`;

// src/shell.ts
var CAPACITY = 1024 * 1024;
var CHUNK = 96 * 1024;
function loginEnvironment(cwd) {
  const { username, homedir: homedir2 } = userInfo();
  const parent = process.env;
  const env = {
    HOME: parent.HOME && isAbsolute2(parent.HOME) ? parent.HOME : homedir2,
    USER: username,
    LOGNAME: username,
    PWD: cwd,
    SHELL: "/bin/zsh",
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    TERM_PROGRAM: "Orca",
    LANG: parent.LANG || "en_US.UTF-8"
  };
  for (const key of [
    "PATH",
    "TZ",
    "LC_ALL",
    "LC_CTYPE",
    "LC_MESSAGES",
    "LC_NUMERIC",
    "LC_TIME",
    "LC_COLLATE",
    "LC_MONETARY"
  ]) {
    if (parent[key]) env[key] = parent[key];
  }
  for (const key of ["ZDOTDIR", "TMPDIR", "SSH_AUTH_SOCK"]) {
    const value = parent[key];
    if (value && isAbsolute2(value)) env[key] = value;
  }
  return env;
}
var History = class {
  ring = Buffer.alloc(CAPACITY);
  end = 0;
  append(bytes) {
    this.end += bytes.length;
    const src = bytes.subarray(Math.max(0, bytes.length - CAPACITY));
    const at = (this.end - src.length) % CAPACITY;
    const first = src.copy(this.ring, at);
    if (first < src.length) src.copy(this.ring, 0, first);
  }
  take(cursor) {
    const from = Math.max(cursor, this.end - CAPACITY);
    const next = Math.min(from + CHUNK, this.end);
    const data = Buffer.alloc(next - from);
    const first = this.ring.copy(data, 0, from % CAPACITY);
    if (first < data.length) this.ring.copy(data, first, 0);
    return { next, data: data.toString("base64"), lost: from !== cursor };
  }
  clear() {
    this.ring.fill(0);
  }
};
var Shell = class {
  constructor(target, number, directory) {
    this.target = target;
    this.number = number;
    this.directory = directory;
    this.child = spawn("/usr/bin/ruby", ["--disable-gems", "-W0", "-e", pty_default], {
      cwd: directory,
      shell: false,
      stdio: ["pipe", "pipe", "ignore"],
      env: loginEnvironment(directory)
    });
    this.child.stdout.on("data", (data) => {
      this.history.append(data);
      this.notify();
    });
    this.child.stdin.on("error", () => this.child.stdin.destroy());
    this.child.on("error", () => this.notify());
    this.stopped = new Promise((resolve) => {
      this.child.once("close", (status) => {
        this.status = status;
        this.exited = true;
        this.notify();
        resolve();
      });
    });
  }
  id = randomUUID();
  history = new History();
  stopped;
  child;
  listeners = /* @__PURE__ */ new Set();
  exited = false;
  status = null;
  notify() {
    for (const done of this.listeners) done();
  }
  async read(cursor, signal) {
    if (!this.exited && cursor === this.history.end && !signal.aborted) {
      await new Promise((resolve) => {
        const done = () => {
          this.listeners.delete(done);
          signal.removeEventListener("abort", done);
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(done, 7e3);
        this.listeners.add(done);
        signal.addEventListener("abort", done, { once: true });
      });
    }
    const chunk = this.history.take(cursor);
    return { ...chunk, exited: this.exited && chunk.next === this.history.end, status: this.status };
  }
  send(data, size) {
    const pipe = this.child.stdin;
    if (this.exited || !pipe.writable || pipe.writableLength > 256 * 1024) {
      throw new Error("终端已退出或输入队列已满。");
    }
    let frame = size ? "S" + size.rows + " " + size.cols + "\n" : "";
    if (data) frame += "I" + Buffer.from(data).toString("base64") + "\n";
    pipe.write(frame);
  }
  async close() {
    this.child.stdin.end();
    const guard = setTimeout(() => this.child.kill("SIGKILL"), 1200);
    await this.stopped;
    clearTimeout(guard);
    this.history.clear();
  }
};

// src/worker.ts
var sessions = /* @__PURE__ */ new Map();
var recent = /* @__PURE__ */ new Map();
var bindings = /* @__PURE__ */ new Map();
var pending = /* @__PURE__ */ new Map();
function refuse(reason, code = "conflict") {
  throw Object.assign(new Error(reason), { code });
}
function caller({ panel, signal }) {
  if (panel.surface !== "panel" || panel.contributionId !== "terminal" || signal.aborted) {
    refuse("请求已失效。", "cancelled");
  }
  return panel.id;
}
function linked(ctx, req) {
  const binding = bindings.get(caller(ctx));
  if (!binding || !req || binding.lease !== req.lease || binding.shell.id !== req.id || !sessions.has(req.id)) refuse("终端连接已变化，请重新连接。");
  return binding;
}
function directoryOf(target) {
  try {
    const dir = realpathSync.native(target.path);
    if (eligiblePath(dir) && statSync(dir).isDirectory()) return dir;
  } catch {
  }
  refuse("工作区目录不存在、不可访问或属于保留目录。", "action_failed");
}
function match(c, req) {
  const target = c.choices.find((w) => w.key === req.key);
  if (!target || c.focus !== req.focus || c.auto && c.auto !== req.key) {
    refuse("工作区已变更，请重新选择。");
  }
  return target;
}
function start(target, dir, tabs) {
  if (sessions.size >= 16) refuse("最多保留 16 个终端，请先关闭不再使用的终端。", "action_failed");
  try {
    if (process.platform !== "darwin") throw new Error();
    accessSync("/usr/bin/ruby", constants.X_OK);
    accessSync("/bin/zsh", constants.X_OK);
  } catch {
    refuse("需要本机 macOS、/usr/bin/ruby 和 /bin/zsh。", "unavailable");
  }
  const shell = new Shell(target, Math.max(0, ...tabs.map((t) => t.number)) + 1, dir);
  sessions.set(shell.id, shell);
  tabs.push(shell);
  return shell;
}
function activate(orca) {
  const readFocus = () => orca.host.call("workspace.readContext");
  async function discover() {
    const [workspaces, projects] = await Promise.all([
      orca.host.call("workspace.list"),
      orca.host.call("project.list")
    ]);
    return catalog(await readFocus(), workspaces, projects);
  }
  async function refresh(ctx) {
    const panel = caller(ctx);
    const ticket = /* @__PURE__ */ Symbol();
    bindings.delete(panel);
    pending.set(panel, ticket);
    try {
      const result = await discover();
      if (pending.get(caller(ctx)) !== ticket) refuse("已切换面板。", "cancelled");
      return result;
    } finally {
      if (pending.get(panel) === ticket) pending.delete(panel);
    }
  }
  async function verify(ctx, req, full) {
    const b = linked(ctx, req);
    if (full || Date.now() - b.checked >= 5e3) {
      const target = match(await discover(), { focus: b.focus, key: b.shell.target.key });
      if (directoryOf(target) !== b.shell.directory) refuse("工作区路径已更改。");
      b.checked = Date.now();
    } else if (focusId(await readFocus()) !== b.focus) {
      refuse("工作区已切换。");
    }
    return linked(ctx, req);
  }
  orca.panels.handle("discover", (_, ctx) => refresh(ctx));
  orca.panels.handle("attach", async (req, ctx) => {
    if (!req || !["resume", "new", "select"].includes(req.action)) refuse("无效操作。", "invalid_params");
    const c = await refresh(ctx);
    const target = match(c, req);
    const directory = directoryOf(target);
    const tabs = [...sessions.values()].filter((s) => s.target.key === target.key && s.directory === directory);
    let shell = tabs.find((t) => t.id === (req.action === "select" ? req.id : recent.get(target.key)));
    if (req.action === "select" && !shell) refuse("找不到对应终端。");
    if (req.action === "resume" && !shell) shell = tabs.at(-1);
    if (!shell || req.action === "new") shell = start(target, directory, tabs);
    recent.set(target.key, shell.id);
    const lease = randomUUID2();
    for (const [id, b] of bindings) if (b.shell === shell) bindings.delete(id);
    bindings.set(caller(ctx), { shell, lease, focus: c.focus, checked: Date.now() });
    return {
      id: shell.id,
      lease,
      target,
      manual: !c.auto,
      end: shell.history.end,
      tabs: tabs.map((t) => ({ id: t.id, number: t.number, exited: t.exited }))
    };
  });
  orca.panels.handle("read", async (req, ctx) => {
    const { shell } = linked(ctx, req);
    if (!Number.isSafeInteger(req.cursor) || req.cursor < 0 || req.cursor > shell.history.end) {
      refuse("无效的输出位置。", "invalid_params");
    }
    const chunk = await shell.read(req.cursor, ctx.signal);
    if (Date.now() - linked(ctx, req).checked >= 5e3) await verify(ctx, req, true);
    linked(ctx, req);
    return chunk;
  });
  orca.panels.handle("send", async (req, ctx) => {
    const { data, size } = req;
    if (typeof data !== "string" || data.length > 16384 || size && (!Number.isInteger(size.rows) || !Number.isInteger(size.cols) || size.rows < 1 || size.rows > 500 || size.cols < 2 || size.cols > 1e3)) {
      refuse("终端输入或尺寸无效。", "invalid_params");
    }
    const { shell } = await verify(ctx, req, /[\r\n\x04]/.test(data));
    linked(ctx, req);
    shell.send(data, size);
    return { accepted: true };
  });
  orca.panels.handle("close", async (req, ctx) => {
    const { shell } = await verify(ctx, req, true);
    linked(ctx, req);
    sessions.delete(shell.id);
    if (recent.get(shell.target.key) === shell.id) recent.delete(shell.target.key);
    for (const [panel, b] of bindings) if (b.shell === shell) bindings.delete(panel);
    await shell.close();
    return { closed: true };
  });
}
async function deactivate() {
  bindings.clear();
  pending.clear();
  recent.clear();
  const all = [...sessions.values()];
  sessions.clear();
  await Promise.all(all.map((t) => t.close()));
}
export {
  deactivate,
  activate as default
};
