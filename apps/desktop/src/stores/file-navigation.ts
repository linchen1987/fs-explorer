import { create } from "zustand"

interface OpenFileRequest {
  id: number
  repo: string
  path: string
}

export type FileSearchMode = "files" | "content"

interface OpenSearchRequest {
  id: number
  repo: string
  mode: FileSearchMode
}

interface FileNavigationState {
  request: OpenFileRequest | null
  searchRequest: OpenSearchRequest | null
  openFile: (repo: string, path: string) => void
  openSearch: (repo: string, mode: FileSearchMode) => void
  consume: (id: number) => void
  consumeSearch: (id: number) => void
}

let nextRequestId = 1

/** 跨模块请求打开文件；文件模块消费请求，避免切回页签时重复跳转。 */
export const useFileNavigationStore = create<FileNavigationState>((set) => ({
  request: null,
  searchRequest: null,
  openFile: (repo, path) => {
    set({ request: { id: nextRequestId++, repo, path } })
  },
  openSearch: (repo, mode) => {
    set({ searchRequest: { id: nextRequestId++, repo, mode } })
  },
  consume: (id) => {
    set((state) => state.request?.id === id ? { request: null } : state)
  },
  consumeSearch: (id) => {
    set((state) => state.searchRequest?.id === id ? { searchRequest: null } : state)
  },
}))
