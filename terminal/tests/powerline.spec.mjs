import assert from 'node:assert/strict'
import test from 'node:test'
import { appendFile, mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { fixture } from './host.mjs'

// Only this fixture sets a prompt. The shipped terminal never rewrites PTY
// bytes or sends an initialization command to zsh.
const right = '\ue0b0'
const prompt = '%K{black}%F{white} dev@local %K{blue}%F{black}' + right +
  '%F{black} %1~ %k%F{blue}' + right + '%f '
// For an optional before/after comparison, put a previously built 1.1.0
// project copy in .tmp/plugin-110. The installed plugin is never accessed.
const base = process.env.WORKSPACE_ZSH_COMPARE_110 === '1'

async function inspectSeparator(page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('DOM.enable')
  await cdp.send('CSS.enable')
  await cdp.send('DOM.getDocument')
  const { result } = await cdp.send('Runtime.evaluate', {
    expression: "Array.from(document.querySelectorAll('.xterm-rows span')).find(s=>s.textContent.trim()==='\\ue0b0')"
  })
  assert.ok(result.objectId)
  const { nodeId } = await cdp.send('DOM.requestNode', { objectId: result.objectId })
  const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
  await cdp.detach()
  return fonts
}

test('real login zsh • Powerline prompt, CJK columns and cursor focus', {timeout: 30000}, async t => {
  const h = await fixture(t)
  await mkdir('evidence', {recursive:true})
  await appendFile(join(h.home, '.zshrc'), "PROMPT='" + prompt + "'\n" +
    "separators() { print -P '%F{blue}\ue0b0  \ue0b1  \ue0b2  \ue0b3%f  中文  ABC' }\n")
  const browser = await chromium.launchPersistentContext(join(h.root, 'glyph-test'), {
    executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    env: { HOME: h.home, TMPDIR: h.root, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
    headless: true, viewport: { width: 511, height: 218 }, deviceScaleFactor: 2,
    args: ['--no-first-run','--disable-background-networking','--disable-sync']
  })
  try {
    const page = browser.pages()[0]
    page.setDefaultTimeout(5000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => route.request().url().startsWith('file:') ? route.continue() : route.abort())
    await page.exposeFunction('request', (name, data) => h.request(name, data))
    await page.addInitScript(() => {
      window.orca = {
        plugin: { request: window.request },
        on(name, handle) { if (name === 'theme') window.changeTheme = handle },
        host: { call: () => Promise.resolve({ workspaceId:'A' }) }
      }
      document.addEventListener('DOMContentLoaded', () => document.documentElement.classList.add('dark'))
    })
    await page.goto(pathToFileURL(resolve(base ? '.tmp/plugin-110/index.html' : 'plugin/index.html')).href)
    const ready = () => page.waitForFunction(() =>
      document.activeElement?.classList.contains('xterm-helper-textarea') &&
      document.querySelector('.xterm-rows')?.innerText.includes('\ue0b0'))
    await ready()
    const line = async value => { await page.keyboard.type(value); await page.keyboard.press('Enter') }
    const see = text => page.waitForFunction(s => document.querySelector('.xterm-rows')?.innerText.includes(s), text)
    await line('separators')
    await see('\ue0b3')
    await line('cd 子目录')
    await see('子目录')
    await page.evaluate(() => document.fonts.ready)
    const fonts = await inspectSeparator(page)
    const shot = name => page.screenshot({ path: 'evidence/powerline-' + name + '.png', animations:'disabled' })
    await shot(base ? 'before' : 'after')
    const prefix = base ? 'before' : 'after'
    const rows = page.locator('.xterm-rows')
    const metrics = await rows.evaluate(el => {
      const sample = (target, index = 0) => {
        const n = Array.from(el.querySelectorAll('span')).map(e=>e.firstChild).find(n=>n?.textContent.includes(target))
        const r = document.createRange()
        const start = n.textContent.indexOf(target) + index
        r.setStart(n, start)
        r.setEnd(n, start+1)
        return r.getBoundingClientRect().width
      }
      // Width alone cannot distinguish a missing-glyph box from a triangle.
      // Measure the four outlines independently in the resolved CSS font.
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 96
      const ctx = canvas.getContext('2d', {willReadFrequently:true})
      ctx.font = '56px ' + getComputedStyle(el).fontFamily
      const outlines = ['\ue0b0','\ue0b1','\ue0b2','\ue0b3'].map(glyph => {
        ctx.clearRect(0,0,96,96)
        ctx.fillText(glyph,12,68)
        const data = ctx.getImageData(0,0,96,96).data
        let area = 0, moment = 0
        for (let i = 3; i < data.length; i += 4) {
          area += data[i]
          moment += (Math.floor(i / 4) % 96 - 12) * data[i]
        }
        return { area: Math.round(area/255), centerX: Number((moment/area).toFixed(2)) }
      })
      return {
        font: getComputedStyle(el).fontFamily, rowHeight: el.firstElementChild.getBoundingClientRect().height,
        latin: sample('dev'), separator: sample('\ue0b0'), cjk: sample('中'), outlines
      }
    })
    await writeFile('evidence/powerline-' + prefix + '.json', JSON.stringify({fonts,metrics},null,2) + '\n')
    t.diagnostic(JSON.stringify({fonts,metrics}))
    if (base) return
    const [solidRight, thinRight, solidLeft, thinLeft] = metrics.outlines
    assert.ok(solidRight.area > thinRight.area * 1.5 && solidLeft.area > thinLeft.area * 1.5)
    assert.ok(solidRight.centerX + 5 < solidLeft.centerX)
    assert.ok(Math.abs(metrics.latin - metrics.separator) < 0.4)
    assert.ok(Math.abs(2 * metrics.latin - metrics.cjk) < 0.4)
    const cursor = page.locator('.xterm-cursor')
    const x = async () => (await cursor.boundingBox()).x
    const initial = await x()
    await page.keyboard.insertText('中A文')
    await see('中A文')
    assert.ok(Math.abs((await x()) - initial - 5*metrics.latin) < 0.5)
    await page.keyboard.press('Control+u')
    await page.waitForFunction(() => !document.querySelector('.xterm-rows').innerText.includes('中A文'))
    await page.locator('#tabs').focus()
    await page.locator('.xterm-cursor-outline').waitFor()
    await shot('inactive')
    await page.locator('#screen').click({position:{x:380,y:140}})
    await ready()
    // Verify a new theme does not replace the resolved terminal face with
    // the host's default and reintroduce tofu.
    await page.evaluate(() => {
      document.documentElement.classList.remove('dark')
      document.documentElement.style.setProperty('--orca-font-mono', 'Menlo, monospace')
      window.changeTheme({colorScheme:'light'})
    })
    await page.waitForFunction(() => document.querySelector('.xterm-rows').innerText.includes('\ue0b0'))
    assert.deepEqual(await inspectSeparator(page), fonts)
    await line('echo $((357+100))')
    await see('457')
    assert.deepEqual(errors,[])
  } finally {
    await browser.close()
  }
})
