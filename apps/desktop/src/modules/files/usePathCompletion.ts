import { useMemo } from "react"
import type { FileTreeNode, FileTreePage } from "@fs-explorer/core"
import { useAsync } from "@/lib/async"
import { ipc } from "@/lib/ipc"

// 目录读取本身就会遍历全部一级子项；使用足够大的上限，避免在前端过滤前丢掉匹配项。
const ALL_DIRECTORY_ENTRIES = 0xffff_ffff

export interface PathQuery {
  parent: string
  fragment: string
}

export function parsePathQuery(query: string): PathQuery {
  const path = query.slice(1)
  const slash = path.lastIndexOf("/")
  return {
    parent: slash === -1 ? "" : path.slice(0, slash),
    fragment: slash === -1 ? path : path.slice(slash + 1),
  }
}

export function formatPathQuery(parent: string, name: string, directory = false) {
  return `/${parent ? `${parent}/` : ""}${name}${directory ? "/" : ""}`
}

function normalized(value: string) {
  return value.toLocaleLowerCase()
}

export function filterPathCandidates(nodes: FileTreeNode[], fragment: string) {
  const prefix = normalized(fragment)
  return nodes.filter((node) => normalized(node.name).startsWith(prefix))
}

/** 多候选时先补全公共前缀，再次按 Tab 补全当前高亮项。 */
export function completePathQuery(
  query: string,
  candidates: FileTreeNode[],
  activeIndex: number,
): string | null {
  const active = candidates[activeIndex] ?? candidates[0]
  if (!active) return null

  const { parent, fragment } = parsePathQuery(query)
  if (candidates.length > 1) {
    let common = candidates[0]!.name
    for (const candidate of candidates.slice(1)) {
      const name = normalized(candidate.name)
      let length = 0
      while (
        length < common.length
        && length < name.length
        && normalized(common[length]!) === name[length]
      ) {
        length++
      }
      common = common.slice(0, length)
    }
    if (common.length > fragment.length) return formatPathQuery(parent, common)
  }

  return formatPathQuery(parent, active.name, active.kind === "directory")
}

/** 以 / 开头时只读取当前目录的一级子项；输入当前层前缀不会重复请求目录。 */
export function usePathCompletion(repo: string, revision: number, query: string, enabled: boolean) {
  const { parent, fragment } = useMemo(() => parsePathQuery(query), [query])
  const page = useAsync<FileTreePage | null>(
    () => enabled
      ? ipc.listProjectDirectory(repo, parent, ALL_DIRECTORY_ENTRIES)
      : Promise.resolve(null),
    [repo, parent, revision, enabled],
  )
  const candidates = useMemo(
    () => enabled && !page.loading && page.data ? filterPathCandidates(page.data.nodes, fragment) : [],
    [enabled, fragment, page.data, page.loading],
  )

  return {
    parent,
    candidates,
    loading: enabled && page.loading,
    error: enabled ? page.error : null,
  }
}
