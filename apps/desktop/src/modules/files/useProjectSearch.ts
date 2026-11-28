import { useEffect, useRef, useState } from "react"
import type {
  ContentSearchOptions,
  ContentSearchResult,
  FileSearchOptions,
  FileSearchResult,
} from "@fs-explorer/core"
import { errText } from "@/lib/async"
import { ipc } from "@/lib/ipc"
import type { FileSearchMode } from "@/stores/file-navigation"

const SEARCH_DEBOUNCE_MS = 250
// 时间戳前缀避免 Vite HMR 重置模块后，从 1 开始的 ID 被后端当作过期请求。
let nextSearchRequestId = Date.now() * 1_000

export type ProjectSearchResult =
  | { mode: "files"; result: FileSearchResult }
  | { mode: "content"; result: ContentSearchResult }

interface SearchState {
  data: ProjectSearchResult | null
  error: string | null
  loading: boolean
}

/** 输入防抖 + 前端代际保护 + 后端 requestId 取消，避免快速输入时堆积目录扫描。 */
export function useProjectSearch(
  repo: string,
  mode: FileSearchMode,
  query: string,
  options: FileSearchOptions | ContentSearchOptions,
  revision: number,
) {
  const normalizedQuery = query.trim()
  const [state, setState] = useState<SearchState>({ data: null, error: null, loading: false })
  const generation = useRef(0)

  useEffect(() => {
    const currentGeneration = ++generation.current
    if (!normalizedQuery) {
      setState({ data: null, error: null, loading: false })
      return
    }

    setState({ data: null, error: null, loading: true })
    const timer = window.setTimeout(() => {
      const requestId = nextSearchRequestId++
      const request = mode === "files"
        ? ipc.searchProjectFiles(repo, normalizedQuery, requestId, options)
          .then((result): ProjectSearchResult => ({ mode, result }))
        : ipc.searchProjectContent(repo, normalizedQuery, requestId, options as ContentSearchOptions)
          .then((result): ProjectSearchResult => ({ mode, result }))

      request.then(
        (data) => {
          if (generation.current === currentGeneration) {
            setState({ data, error: null, loading: false })
          }
        },
        (error) => {
          if (generation.current === currentGeneration) {
            setState({ data: null, error: errText(error), loading: false })
          }
        },
      )
    }, SEARCH_DEBOUNCE_MS)

    return () => window.clearTimeout(timer)
  }, [repo, mode, normalizedQuery, options, revision])

  useEffect(() => () => { generation.current += 1 }, [])
  return state
}
