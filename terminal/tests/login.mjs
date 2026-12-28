import { mkdir, writeFile } from 'node:fs/promises'
import { join, isAbsolute } from 'node:path'

// These are entirely synthetic startup files, never copied from the user.
// Set HOME and ZDOTDIR before mounting any worker. Never source the user's files.
export async function isolatedLogin(root, customDotDir = false) {
  if (!isAbsolute(root)) throw Error('Expected an isolated absolute path')
  const home = join(root, 'home')
  const dotdir = customDotDir ? join(root, 'login dotfiles') : home
  const bin = join(home, 'parent-bin')
  for (const path of [home, dotdir, bin, join(home, 'rc-bin')]) await mkdir(path, { recursive: true })
  const files = {
    '.zshenv': 'typeset boot_stage=env\n',
    '.zprofile': '[[ $boot_stage == env ]] && boot_stage=profile\n',
    '.zshrc': [
      '[[ $boot_stage == profile ]] && boot_stage=interactive',
      'path=("$HOME/rc-bin" $path)',
      'alias loginprobe="print -r -- alias-loaded"',
      'PROMPT="%F{blue}%1~%f %F{green}❯%f "',
      'HISTFILE="$HOME/test-history"',
      'HISTSIZE=250',
      'SAVEHIST=200',
      'unsetopt sharehistory',
      'bindkey -e',
      ''
    ].join('\n'),
    '.zlogin': [
      'if [[ -o login && -o interactive && $boot_stage == interactive && $PATH == *"$HOME/parent-bin"* && $path[1] == "$HOME/rc-bin" ]]; then',
      '  typeset boot_stage=complete',
      'fi',
      ''
    ].join('\n')
  }
  for (const [name, body] of Object.entries(files)) await writeFile(join(dotdir, name), body, { mode: 0o600 })
  const env = {
    HOME: home, ZDOTDIR: dotdir, PATH: bin + ':/usr/bin:/bin:/usr/sbin:/sbin',
    LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', TMPDIR: root,
    ORCA_TEST_INTERNAL: 'fixture-only'
  }
  const saved = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]))
  Object.assign(process.env, env)
  if (process.env.HOME !== home || process.env.ZDOTDIR !== dotdir) throw Error('Isolation failed')
  return {
    home,
    restore() {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  }
}
