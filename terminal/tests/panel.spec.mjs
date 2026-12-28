import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { setTimeout as pause } from 'node:timers/promises'
import { fixture } from './host.mjs'

test('isolated Chromium frame • packaged panel + worker + real /bin/zsh', { timeout: 65000 }, async t => {
  const h = await fixture(t)
  await mkdir('evidence', { recursive: true })
  await writeFile(join(h.a, 'unique-file.txt'), 'tab completion\n')
  // Expected colors come from the tracked palette. The assertions below
  // compare them with the actual colors rendered by the built panel.
  const colors = JSON.parse(await readFile('src/iterm.json', 'utf8'))
  assert.equal(Object.keys(colors).length, 22)
  const rgb = hex => 'rgb(' + hex.slice(1).match(/../g).map(x => parseInt(x, 16)).join(', ') + ')'
  h.focus = null
  const browser = await chromium.launchPersistentContext(join(h.root, 'chrome'), {
    executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    env: { HOME: h.home, TMPDIR: h.root, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
    headless: true, viewport: { width: 294, height: 500 },
    args: ['--no-first-run', '--disable-background-networking', '--disable-sync']
  })
  const errors = [], net = [], pending = new Map()
  let sendCount = 0, failOnce = false, delayRead = false, delayed = false
  let attachCount = 0, delayAttach = false
  try {
    const page = browser.pages()[0]
    page.setDefaultTimeout(4000)
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
    await page.route('**/*', route => {
      const url = route.request().url()
      if (url.startsWith('file:')) return route.continue()
      net.push(url)
      return route.abort()
    })
    await page.exposeFunction('bridge', async (name, data, token) => {
      const controller = new AbortController()
      pending.set(token, controller)
      try {
        if (name === 'send') sendCount++
        if (failOnce && name === 'discover') { failOnce = false; throw new Error('测试连接中断') }
        if (name === 'context') return h.context()
        const result = await h.request(name, data, undefined, controller.signal)
        if (name === 'attach') {
          attachCount++
          if (delayAttach) await pause(400)
        }
        if (name === 'read' && delayRead && result.data) {
          delayRead = false
          delayed = true
          await pause(500)
        }
        return result
      } finally { pending.delete(token) }
    })
    await page.exposeFunction('abortBridge', token => pending.get(token)?.abort())
    await page.addInitScript(() => {
      const events = {}
      window.orca = {
        on(name, fn) { events[name] = fn },
        plugin: { request(name, data, options) {
          const token = crypto.randomUUID()
          const abort = () => void window.abortBridge(token)
          options?.signal?.addEventListener('abort', abort, { once: true })
          return window.bridge(name, data, token).finally(() => options?.signal?.removeEventListener('abort', abort))
        } },
        host: { call: () => window.bridge('context', {}, crypto.randomUUID()) }
      }
      window.hostEvent = (name, value) => events[name](value)
    })
    await page.goto(pathToFileURL(resolve('plugin/index.html')).href)
    const text = () => page.locator('.xterm-rows').innerText()
    const see = s => page.waitForFunction(token => {
      const value = document.querySelector('.xterm-rows')?.innerText || ''
      return value.replace(/\s/g, '').includes(token.replace(/\s/g, ''))
    }, s)
    const focus = async id => {
      h.focus = id
      await page.evaluate(context => window.hostEvent('workspace.changed', { context }), h.context())
    }
    const ready = async () => {
      await page.waitForFunction(() => document.activeElement?.classList.contains('xterm-helper-textarea'))
      await see('❯')
    }
    const line = async str => {
      await page.keyboard.type(str)
      await page.keyboard.press('Enter')
    }
    const shot = name => page.screenshot({ path: 'evidence/' + name + '.png' })
    const checkBounds = async () => {
      const issues = await page.evaluate(() => {
        const elements = [...document.querySelectorAll('header,header button,#tabs,.shell,#dir,.xterm-screen')]
        return elements.filter(e => {
          const r = e.getBoundingClientRect()
          return r.width && (r.left < -1 || r.right > innerWidth+1 || r.bottom > innerHeight+1)
        }).map(e => e.id || e.className)
      })
      assert.deepEqual(issues, [])
      const box = await page.locator('.shell').boundingBox()
      assert.equal(box.x, 0)
      assert.equal(box.width, page.viewportSize().width)
      assert.equal(box.y + box.height, page.viewportSize().height)
      assert.equal(await page.locator('#keys,footer,#focus,#tab,#return,#interrupt').count(), 0)
      const style = await page.locator('.shell').evaluate(e => {
        const s = getComputedStyle(e)
        return [s.borderRadius, s.boxShadow, s.borderWidth, s.backgroundColor]
      })
      assert.deepEqual(style, ['0px', 'none', '0px', rgb(colors.background)])
      assert.equal(await page.locator('.xterm-rows').evaluate(e => getComputedStyle(e).color), rgb(colors.foreground))
    }
    await page.locator('#choices button').first().waitFor()
    assert.equal(await page.locator('#choices button').count(), 2)
    assert.equal(await page.locator('textarea').count(), 0)
    await page.keyboard.type('unused')
    assert.equal(sendCount, 0)
    await shot('chooser')
    await page.locator('#choices button').first().click()
    await ready()
    assert.equal(await page.locator('#path').textContent(), h.a)
    // No intervening click in the terminal after choosing a workspace.
    await line('echo $((711+34))')
    await see('745')
    await page.locator('#backButton').click()
    await page.locator('#choices button').first().waitFor()
    await focus('A')
    await ready()
    await line('echo $ZSH_VERSION')
    await see('5.9')
    await line('pwd')
    await see('甲/work')
    await page.keyboard.type('cat unique-')
    await page.keyboard.press('Tab')
    await see('unique-file.txt')
    await page.keyboard.press('Enter')
    await see('tab completion')
    // Drag real terminal cells. Supply an isolated clipboard for the copy
    // event so this test never overwrites the user's system clipboard.
    const row = page.locator('.xterm-rows > div').filter({ hasText: 'tab completion' })
    const area = await row.boundingBox()
    const cy = area.y + area.height / 2
    await page.mouse.move(area.x + 1, cy)
    await page.mouse.down()
    await page.mouse.move(area.x + 130, cy, { steps: 8 })
    await page.mouse.up()
    const copied = await page.evaluate(() => {
      const data = new DataTransfer()
      document.querySelector('.xterm').dispatchEvent(new ClipboardEvent('copy', {
        clipboardData: data, bubbles: true, cancelable: true
      }))
      return data.getData('text/plain')
    })
    assert.equal(copied.trim(), 'tab completion')
    await page.locator('.xterm-selection > div').first().waitFor()
    assert.equal(await page.locator('.xterm-selection > div').first().evaluate(e => getComputedStyle(e).backgroundColor), rgb(colors.selectionBackground))
    assert.equal(await row.locator('span').first().evaluate(e => getComputedStyle(e).color), rgb(colors.selectionForeground))
    await page.keyboard.press('ArrowUp')
    await see('work❯catunique-file.txt')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Control+c')
    await page.keyboard.type('echo ')
    const ime = await browser.newCDPSession(page)
    await ime.send('Input.imeSetComposition', { text: 'zhongwen', selectionStart: 8, selectionEnd: 8 })
    await ime.send('Input.insertText', { text: '中文输入' })
    await see('中文输入')
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.querySelector('.xterm-rows').innerText.split('中文输入').length >= 3)
    await page.evaluate(() => {
      const data = new DataTransfer()
      data.setData('text/plain', 'echo 粘贴$((21+14))')
      document.activeElement.dispatchEvent(new ClipboardEvent('paste', {
        clipboardData: data, bubbles: true, cancelable: true
      }))
    })
    await see('粘贴$((21+14))')
    await page.keyboard.press('Enter')
    await see('粘贴35')
    await page.keyboard.type('echo draft-one')
    await see('draft-one')
    await checkBounds()
    await shot('narrow-light')
    const first = await page.locator('#tabs').inputValue()
    await page.locator('#add').click()
    await ready()
    assert.equal(await page.locator('#tabs option').count(), 2)
    assert.ok(!(await text()).includes('draft-one'))
    await page.keyboard.type('echo draft-two')
    await see('draft-two')
    await page.locator('#tabs').selectOption(first)
    await ready()
    await see('draft-one')
    assert.ok(!(await text()).includes('draft-two'))
    await focus('B')
    await ready()
    assert.equal(await page.locator('#path').textContent(), h.b)
    assert.ok(!(await text()).includes('draft-one'))
    await line('echo $((321+333))')
    await see('654')
    await focus('A')
    await ready()
    await see('draft-one')
    await page.keyboard.press('Enter')
    await line('cd 子目录')
    await see('子目录❯')
    await line('echo $((104+203))')
    await see('307')
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.querySelector('.xterm-rows').innerText.split('307').length >= 3)
    await page.evaluate(() => { document.body.style.display = 'none' })
    await pause(80)
    await page.evaluate(() => { document.body.style.display = '' })
    await page.locator('#screen').click()
    await see('307')
    await page.reload()
    await ready()
    await see('307')
    assert.equal(await page.locator('#tabs').inputValue(), first)
    await line('sleep 30')
    await pause(140)
    await page.keyboard.press('Control+c')
    await line('echo $((702+56))')
    await see('758')
    await line("printf '\\033[32mOK\\033[0m\\n'")
    await see('OK')
    await page.setViewportSize({ width: 430, height: 610 })
    await page.evaluate(() => {
      document.documentElement.classList.add('dark')
      window.hostEvent('theme', { colorScheme: 'dark' })
    })
    await page.keyboard.press('Control+l')
    await line('pwd')
    await see('甲/work/子目录')
    await line('zsh --version')
    await see('darwin')
    await line('ls ..')
    await see('unique-file.txt')
    await line('loginprobe')
    await see('alias-loaded')
    await line('for n in {0..15}; do print -Pn "%F{$n}▇%f"; done; echo')
    await see('▇'.repeat(16))
    // Scope the check to the actual swatches. The echoed command can
    // contain an isolated glyph span of its own depending on font metrics.
    const swatches = await page.locator('.xterm-rows > div').filter({hasText: '▇'.repeat(16)})
      .locator('span').evaluateAll(spans => spans.filter(s => s.textContent === '▇').map(s => getComputedStyle(s).color))
    const normal = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']
    const ansi = [...normal, ...normal.map(key => 'bright' + key[0].toUpperCase() + key.slice(1))]
    assert.deepEqual(swatches, ansi.map(key => rgb(colors[key])))
    await page.waitForFunction(expected => {
      const cursor = document.querySelector('.xterm-cursor')
      if (!cursor) return false
      const s = getComputedStyle(cursor)
      return s.backgroundColor === expected[0] && s.color === expected[1]
    }, [rgb(colors.cursor), rgb(colors.cursorAccent)])
    await pause(150)
    await checkBounds()
    await shot('wide-dark')
    await line('/usr/bin/vim -Nu NONE -i NONE -n -N')
    await see('~')
    await page.keyboard.press('i')
    await page.keyboard.type('ab')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.type('X')
    await see('aXb')
    await shot('vim')
    await page.keyboard.press('Escape')
    await line(':wq terminal-check.txt')
    await see('子目录❯')
    assert.equal(await readFile(join(h.a, '子目录', 'terminal-check.txt'), 'utf8'), 'aXb\n')
    await line("echo '<img src=x onerror=alert(1)>'")
    await see('<imgsrc=x')
    assert.equal(await page.locator('img').count(), 0)
    await line('for i in {1..120}; do echo row-$i; done')
    await see('row-120')
    await page.mouse.move(120, 220)
    await page.mouse.wheel(0, -480)
    await page.waitForFunction(() => !document.querySelector('.xterm-rows').innerText.includes('row-120'))
    await page.locator('#screen').click()
    await page.keyboard.press('Control+l')
    await see('❯')
    delayRead = true
    await line('echo old-output')
    for (let i = 0; i < 30 && !delayed; i++) await pause(20)
    assert.ok(delayed)
    await focus('B')
    await ready()
    await pause(550)
    assert.ok(!(await text()).includes('old-output'))
    await see('654')
    await page.setViewportSize({ width: 220, height: 360 })
    await pause(150)
    await checkBounds()
    await shot('compact-dark')
    await page.locator('#close').click()
    await page.locator('#cancel').click()
    await ready()
    await line('exit 7')
    await page.locator('#ended').waitFor()
    assert.match(await page.locator('#exitStatus').innerText(), /7/)
    await page.locator('#restart').click()
    await ready()
    await page.locator('#close').click()
    await page.locator('#stop').click()
    await page.locator('#ended').waitFor()
    // Leave a live B session for the subsequent focus test.
    await page.locator('#restart').click()
    await ready()
    failOnce = true
    await focus('R')
    await page.locator('#retry').waitFor()
    assert.equal(await page.locator('textarea').count(), 0)
    await page.locator('#retry').click()
    await page.locator('#choices button').first().waitFor()
    assert.equal(await page.locator('#choices button').count(), 2)
    // A real, separately focused sibling control. Exercise a hidden panel,
    // delayed attach, explicit panel activation, and host workspace changes.
    const hostFile = join(h.root, 'focus.html')
    const initial = attachCount
    h.focus = 'A'
    await writeFile(hostFile, '<input id="chat" autofocus><iframe name="terminal" hidden width="320" height="450" src="' +
      pathToFileURL(resolve('plugin/index.html')).href + '"></iframe>')
    await page.setViewportSize({ width: 620, height: 520 })
    await page.goto(pathToFileURL(hostFile).href)
    const chat = page.locator('#chat')
    const panel = page.frame({ name: 'terminal' })
    await chat.click()
    await pause(100)
    assert.equal(attachCount, initial)
    await page.evaluate(() => { document.querySelector('iframe').hidden = false })
    await panel.locator('.xterm-rows').waitFor()
    await page.keyboard.type('chat')
    assert.equal(await chat.inputValue(), 'chat')
    await page.evaluate(() => document.querySelector('iframe').focus())
    const focused = () => panel.waitForFunction(() =>
      document.hasFocus() && document.activeElement?.classList.contains('xterm-helper-textarea'))
    await focused()
    await panel.locator('#screen').click()
    await focused()
    delayAttach = true
    await panel.locator('#add').click()
    await chat.click()
    await panel.locator('.xterm-rows').waitFor()
    await page.keyboard.type(' draft')
    assert.equal(await chat.inputValue(), 'chat draft')
    delayAttach = false
    h.focus = 'B'
    await panel.evaluate(context => window.hostEvent('workspace.changed', { context }), h.context())
    await panel.waitForFunction(path => document.querySelector('#path').textContent === path, h.b)
    await page.keyboard.type(' preserved')
    assert.equal(await chat.inputValue(), 'chat draft preserved')
    await panel.locator('#screen').click()
    await focused()
    await line('echo $((121+132))')
    await panel.waitForFunction(() => document.querySelector('.xterm-rows').innerText.includes('253'))
    const region = panel.locator('.shell')
    const { width, height } = await region.boundingBox()
    for (const [index, [area, x, y]] of [
      ['row', 60, 14], ['empty cells', 200, 130], ['top inset', 140, 2],
      ['left inset', 3, 80], ['bottom', 100, height - 2], ['right edge', width - 2, height - 4]
    ].entries()) {
      await chat.click()
      await region.click({ position: { x, y } })
      await line('echo $((6300+' + index + '))')
      await focused().catch(() => assert.fail('Terminal lost focus after click on ' + area))
      await panel.waitForFunction(value =>
        document.querySelector('.xterm-rows').innerText.includes(value), String(6300 + index))
      assert.equal(await chat.inputValue(), 'chat draft preserved')
    }
    t.diagnostic('Immediate keyboard input after manual selection and clicks on rows, blank cells, top/left insets, bottom and right edge.')
    t.diagnostic('Sibling chat kept focus through reveal, delayed new tab and workspace change. Explicit activation and click focused xterm.')
    assert.deepEqual(errors, [])
    assert.deepEqual(net, [])
    t.diagnostic('220/294/430 px, light/dark, 22 colors, manual choice, drafts, delivery fence, remount, IME, Tab, copy/paste events, Vim, scroll, interrupt, exit, retry, no remote requests')
  } finally {
    for (const c of pending.values()) c.abort()
    await browser.close()
  }
})
