import { homedir } from 'node:os'
import { isAbsolute, normalize } from 'node:path'
import type { HostMethods } from 'orca/host'
import type { Catalog, Target } from './protocol'

type Rows = HostMethods['workspace.list']['result']
type Projects = HostMethods['project.list']['result']
type Focus = HostMethods['workspace.readContext']['result']

const unsafeText = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u
const reservedId = /^(?:(?:local|folder|worktree):)*(?:bot(?:s|[-_]?home)?|main[-_]?chat)(?:[:/.-]|$)/i

export function eligiblePath(path: string): boolean {
  if (!isAbsolute(path) || unsafeText.test(path) || path.startsWith('//')) return false
  const p = normalize(path).replace(/\/$/, '')
  if (!p || p === homedir() || path.split('/').includes('..')) return false
  // Reject internal Orca data and bot-home roots, including aliases after realpath.
  return !/(?:^|\/)(?:\.orca(?:-dev)?|(?:Library\/Application Support|\.config|\.local\/share)\/orca(?:-dev)?)\/(?:.*\/)?(?:bots?|bot[-_]?(?:homes?|workspaces?))(?:\/|$)/i.test(p)
    && !/(?:^|\/)(?:\.?orca[-_]bots?|\.?orca[-_]bot[-_]homes?|\.?bot[-_]homes?)(?:\/|$)/i.test(p)
}

export function focusId(context: Focus): string | null {
  return context?.workspaceId || null
}

export function catalog(context: Focus, rows: Rows, projects: Projects): Catalog {
  const focus = focusId(context)
  const choices: Target[] = []
  const ids = new Set<string>()
  const duplicate = new Set<string>()
  for (const { id } of rows.workspaces) {
    if (ids.has(id)) duplicate.add(id)
    ids.add(id)
  }
  for (const w of rows.workspaces) {
    if (!w.id || reservedId.test(w.id) || duplicate.has(w.id) || !eligiblePath(w.path)) continue
    if (w.kind !== 'folder' && w.kind !== 'worktree') continue
    if (w.hostId !== 'local' && w.hostId !== null) continue
    const matches = w.projectId ? projects.projects.filter(p => p.id === w.projectId) : []
    if (w.projectId) {
      const p = matches[0]
      if (matches.length !== 1 || !p || p.hostId !== 'local' || p.hidden ||
          reservedId.test(p.id) || !eligiblePath(p.path)) continue
    }
    // A null host is only resolved by an unambiguous local project, never by disk presence.
    if (w.hostId === null && !matches.length) continue
    const name = [matches[0]?.name || w.project, w.name]
      .filter((s, i, all) => s && !unsafeText.test(s) && all.indexOf(s) === i).join(' · ')
    choices.push({
      id: w.id, name: name || w.path, path: w.path,
      key: JSON.stringify([w.id, w.kind, w.hostId, w.projectId ?? null, w.path])
    })
  }
  const auto = choices.find(w => w.id === focus)?.key ?? null
  return { choices, auto, focus, truncated: rows.truncated || projects.truncated }
}
