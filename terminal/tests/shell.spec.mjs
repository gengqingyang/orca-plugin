import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, terminal } from './host.mjs'
import { setTimeout as pause } from 'node:timers/promises'
import { mkdir, symlink, stat } from 'node:fs/promises'
import { join } from 'node:path'

const ready = /\x1b\[\?2004h/

test('macOS PTY • real zsh, cwd, cd, environment, UTF-8, ANSI, resize and interrupt', async t => {
  const h = await fixture(t)
  const A = terminal(h, await h.attach())
  await A.until(ready)
  await A.send('echo $ZSH_VERSION; /bin/zsh --version; pwd; stty size; tty\r', { cols: 72, rows: 31 })
  const start = await A.until(ready)
  assert.match(start, /zsh 5\.\d/)
  assert.ok(start.includes(h.a + '\r\n'))
  assert.match(start, /31 72\r\n\/dev\/ttys?\w+/)
  t.diagnostic(start.match(/zsh 5\..+/)[0] + ' • pwd=' + h.a + ' • PTY 31×72')
  await A.send("cd 子目录; foo=独立; print -P '%F{blue}真彩%f'\r")
  assert.match(await A.until(ready), /\x1b\[34m真彩/)
  await A.send('pwd; echo "$foo"; [[ $HISTFILE == "$HOME/test-history" ]] && print history-active\r')
  const cwd = await A.until(ready)
  assert.ok(cwd.includes(h.a + '/子目录\r\n独立\r\nhistory-active\r\n'))
  t.diagnostic('cd persisted across commands • ' + h.a + '/子目录')
  await A.send('for i in 1 2 3; do echo running-$i; sleep .1; done; sleep 60\r')
  await A.until(/running-1\r\n/)
  await A.until(/running-3\r\n/)
  await A.send('\x03')
  await A.until(ready, 2000)
  await A.send('echo $((61+12))\r')
  assert.match(await A.until(ready), /\r\n73\r\n/)
  t.diagnostic('Control+C interrupted sleep 60 and returned to the same prompt.')
})

test('real zsh login chain, custom dot directory, alias, prompt, PATH and history in isolation', async t => {
  const h = await fixture(t, true)
  const a = terminal(h, await h.attach())
  assert.ok((await a.until(ready)).includes('❯'))
  await a.send('[[ $boot_stage == complete && -z $ORCA_TEST_INTERNAL && $HISTSIZE == 250 && $SAVEHIST == 200 ]] && loginprobe\r')
  assert.ok((await a.until(ready)).includes('\r\nalias-loaded\r\n'))
  await a.send('exit\r')
  for (let i = 0; i < 60; i++) {
    if ((await stat(join(h.home, 'test-history')).catch(() => null))?.size) return
    await pause(25)
  }
  assert.fail('zsh did not save history to the isolated file')
})

test('two same-name workspaces, tabs, lease fencing, manual selection and replay', async t => {
  const h = await fixture(t)
  const A = terminal(h, await h.attach())
  await A.until(ready)
  await A.send('cd 子目录; foo=first\r')
  await A.until(ready)
  const waiting = h.request('read', { id: A.id, lease: A.lease, cursor: 0 }, 'other-panel')
  await assert.rejects(waiting, { code: 'conflict' })
  h.focus = 'B'
  await assert.rejects(A.send('echo crossed\r'), { code: 'conflict' })
  const B = terminal(h, await h.attach())
  assert.notEqual(B.id, A.id)
  await B.until(ready)
  await B.send('pwd; echo "B=$foo"\r')
  const b = await B.until(ready)
  assert.ok(b.includes(h.b + '\r\nB=\r\n'))
  assert.ok(!b.includes('first'))
  h.focus = 'A'
  const same = terminal(h, await h.attach())
  assert.equal(same.id, A.id)
  await assert.rejects(A.send('bad'), { code: 'conflict' })
  await same.until(ready)
  await same.send('pwd; echo "A=$foo"\r')
  const a = await same.until(ready)
  assert.ok(a.includes(h.a + '/子目录\r\nA=first\r\n'))
  const extra = terminal(h, await h.attach('new'))
  assert.notEqual(extra.id, A.id)
  await extra.until(ready)
  await assert.rejects(h.attach('select', B.id), { code: 'conflict' })
  assert.equal((await h.attach('select', A.id)).id, A.id)
  h.focus = null
  const c = await h.request('discover')
  assert.equal(c.auto, null)
  assert.deepEqual(c.choices.map(w => w.id), ['A', 'B'])
  await assert.rejects(h.request('attach', { focus: null, key: '/tmp', action: 'new' }), { code: 'conflict' })
  const manual = await h.request('attach', { focus: null, key: c.choices[1].key, action: 'resume' })
  assert.equal(manual.id, B.id)
  assert.equal(manual.manual, true)
  await h.request('close', { id: manual.id, lease: manual.lease })
  await assert.rejects(terminal(h, manual).send('stale'), { code: 'conflict' })
  assert.deepEqual([...new Set(h.calls)].sort(), ['project.list', 'workspace.list', 'workspace.readContext'])
})

test('remote, ambiguous, removed and bot contexts fail closed', async t => {
  const h = await fixture(t)
  for (const id of [null, 'unknown', 'H', 'bot:home', 'R', 'R2', 'R3', 'R4', 'D']) {
    h.focus = id
    const c = await h.request('discover')
    assert.equal(c.auto, null)
    assert.deepEqual(c.choices.map(w => w.id), ['A', 'B'])
  }
  h.focus = 'A'
  const c = await h.request('discover')
  await assert.rejects(h.request('attach', { focus: 'A', key: c.choices[1].key, action: 'new' }), { code: 'conflict' })
  h.rows[0].path = h.b
  await assert.rejects(h.request('attach', { focus: 'A', key: c.auto, action: 'resume' }), { code: 'conflict' })
})

test('idle reads are invalidated by switch and the ring reports overflow', async t => {
  const h = await fixture(t)
  const first = await h.attach()
  const a = terminal(h, first)
  await a.until(ready)
  const current = await h.attach()
  const late = h.request('read', { id: current.id, lease: current.lease, cursor: current.end })
  await h.request('discover')
  const next = await h.attach()
  await terminal(h, next).send('head -c 1300000 /dev/zero; echo DONE\r')
  await assert.rejects(late, { code: 'conflict' })
  for (let i = 0; i < 50; i++) {
    const packet = await h.request('read', { id: next.id, lease: next.lease, cursor: 0 })
    if (packet.lost) {
      assert.ok(packet.data.length <= 131072)
      return
    }
    await pause(20)
  }
  assert.fail('Expected bounded output replay')
})

test('a remount invalidates the old panel and a host change blocks submission', async t => {
  const h = await fixture(t)
  const old = await h.attach()
  const same = await h.request('attach', { focus: 'A', key: old.target.key, action: 'resume' }, 'replacement')
  assert.equal(same.id, old.id)
  await assert.rejects(terminal(h, old).send('\r'), { code: 'conflict' })
  h.rows[0].hostId = 'ssh:elsewhere'
  await assert.rejects(h.request('send', { id: same.id, lease: same.lease, data: '\r' }, 'replacement'), { code: 'conflict' })
})

test('no fallback cwd, including a symlink to a private bot directory', async t => {
  const h = await fixture(t)
  h.rows[0].path = join(h.root, 'missing')
  await assert.rejects(h.attach(), { code: 'action_failed' })
  const privateDir = join(h.root, '.orca', 'bots', 'private')
  await mkdir(privateDir, { recursive: true })
  await symlink(privateDir, h.rows[0].path)
  await assert.rejects(h.attach(), { code: 'action_failed' })
})

test('closing a dedicated PTY ends its foreground process', async t => {
  const h = await fixture(t)
  const a = terminal(h, await h.attach())
  await a.until(ready)
  await a.send('echo SELF=$$; exec /bin/sleep 60\r')
  const pid = Number((await a.until(/SELF=\d+\r\n/)).match(/SELF=(\d+)\r\n/)[1])
  process.kill(pid, 0)
  await h.request('close', { id: a.id, lease: a.lease })
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
})
