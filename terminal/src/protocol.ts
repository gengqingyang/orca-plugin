export type Target = {
  id: string
  key: string
  name: string
  path: string
}

export type Catalog = {
  focus: string | null
  auto: string | null
  choices: Target[]
  truncated: boolean
}

export type Open = {
  focus: string | null
  key: string
  action: 'resume' | 'new' | 'select'
  id?: string
}

export type Link = { id: string; lease: string }
export type TerminalSize = { cols: number; rows: number }
export type View = Link & {
  target: Target
  manual: boolean
  tabs: { id: string; number: number; exited: boolean }[]
  end: number
}
export type Packet = {
  data: string
  next: number
  lost: boolean
  exited: boolean
  status: number | null
}

declare module 'orca' {
  interface PluginRequests {
    discover: { output: Catalog }
    attach: { input: Open; output: View }
    read: { input: Link & { cursor: number }; output: Packet }
    send: { input: Link & { data: string; size?: TerminalSize }; output: { accepted: true } }
    close: { input: Link; output: { closed: true } }
  }
}
