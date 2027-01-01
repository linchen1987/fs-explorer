import { createContext } from "react"

export const ActiveConnection = createContext<Connection | undefined>(undefined)

export interface Connection {
  id: string
  name: string
  kind: "ssh" | "webdav" | "s3"
  endpoint: string
  port: number
  user: string
  region: string
  secretEnv: string
  credential: string
  autoOpenBytes: number
  allowDownload: boolean
}

export function isRemote(repo: string | null | undefined) {
  return !!repo?.startsWith("remote://")
}

export function connectionFor(repo: string, connections: Connection[] = []) {
  return connections.find((c) => repo.startsWith(`remote://${c.id}/`))
}

export function locationLabel(repo: string, connections: Connection[] = []) {
  const c = connectionFor(repo, connections)
  if (!c) return repo
  return `${c.name} · ${c.kind.toUpperCase()}  /${repo.split("/").slice(3).join("/")}`
}
