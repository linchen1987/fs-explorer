import { isRemote, type Connection } from "@/lib/remote"
import { useCallback, useEffect } from "react"
import type { Project, WorktreeStatus } from "@fs-explorer/core"
import { create } from "zustand"
import { errText } from "@/lib/async"
import { ipc } from "@/lib/ipc"

export type StatusResult =
  | { ok: WorktreeStatus }
  | { err: string }

interface ProjectsState {
  connections: Connection[]
  projects: Project[]
  /** 当前窗口选中的项目 */
  selectedPath: string | null
  /** 本窗口最近离开的项目，最近的在前。 */
  previousPaths: string[]
  /** 其他窗口移除正在编辑的项目时，保留本窗口的编辑器直到主动切换。 */
  detachedProject: Project | null
  dirtyFile: string | null
  pendingSelection: string | null
  /** 各项目的状态（侧栏角标用），path -> 结果 */
  statuses: Record<string, StatusResult>
  statusLoading: Record<string, boolean>
  gitVersion: string | null
  gitVersionError: string | null
  gitVersionLoading: boolean
  initialized: boolean

  init: () => Promise<void>
  syncProjects: (removedHere?: string) => Promise<void>
  refreshGitVersion: () => Promise<void>
  add: (path: string) => Promise<Project>
  remove: (path: string) => Promise<void>
  rename: (path: string, name: string) => Promise<Project>
  reorder: (projects: Project[]) => Promise<void>
  select: (path: string, discardDraft?: boolean) => void
  refreshStatuses: () => Promise<void>
  refreshStatus: (path: string) => Promise<void>
}

/** 同一项目的并发刷新共享一个 Git 请求。 */
const statusRequests = new Map<string, Promise<void>>()
/** 较旧的保存失败时，不覆盖用户随后完成的新排序。 */
let reorderRevision = 0
let listRevision = 0

export const useProjectsStore = create<ProjectsState>((set, get) => ({
  projects: [],
  connections: [],
  selectedPath: null,
  previousPaths: [],
  detachedProject: null,
  dirtyFile: null,
  pendingSelection: null,
  statuses: {},
  statusLoading: {},
  gitVersion: null,
  gitVersionError: null,
  gitVersionLoading: false,
  initialized: false,

  init: async () => {
    try {
      await get().syncProjects()
    } catch (e) {
      set({ initialized: true })
      throw e
    }
    await get().refreshGitVersion()
  },

  syncProjects: async (removedHere) => {
    const revision = ++listRevision
    const { projects, initialPath, connections } = await ipc.listProjects()
    if (revision !== listRevision) return

    const state = get()
    const paths = new Set(projects.map((p) => p.path))
    const selected = state.initialized ? state.selectedPath : initialPath
    const detachedProject = selected && !paths.has(selected) && state.dirtyFile && removedHere !== selected
      ? state.projects.find((p) => p.path === selected) ?? state.detachedProject
      : null
    const selectedPath = selected && (paths.has(selected) || detachedProject)
      ? selected
      : projects.find(p => !isRemote(p.path))?.path ?? null
    const pendingSelection = state.pendingSelection && paths.has(state.pendingSelection)
      ? state.pendingSelection : null
    const keep = ([path]: [string, unknown]) => paths.has(path) || path === selectedPath
    ++reorderRevision
    set({
      initialized: true, projects, connections, selectedPath, pendingSelection, detachedProject,
      previousPaths: state.previousPaths.filter((path) => paths.has(path) && path !== selectedPath),
      statuses: Object.fromEntries(Object.entries(state.statuses).filter(keep)),
      statusLoading: Object.fromEntries(Object.entries(state.statusLoading).filter(keep)),
    })
    const previous = new Set(state.projects.map((p) => p.path))
    for (const project of projects) {
      if (!previous.has(project.path)) void get().refreshStatus(project.path)
    }
  },

  refreshGitVersion: async () => {
    set({ gitVersionLoading: true })
    try {
      const version = await ipc.gitVersion()
      set({ gitVersion: version, gitVersionError: null })
    } catch (e) {
      set({ gitVersion: null, gitVersionError: errText(e) })
    } finally {
      set({ gitVersionLoading: false })
    }
  },

  add: async (path) => {
    const project = await ipc.addProject(path)
    await get().syncProjects()
    get().select(project.path)
    return project
  },

  remove: async (path) => {
    await ipc.removeProject(path)
    await get().syncProjects(path)
  },

  rename: async (path, name) => {
    const renamed = await ipc.renameProject(path, name)
    set((state) => ({
      projects: state.projects.map((project) =>
        project.path === path ? renamed : project,
      ),
    }))
    return renamed
  },

  reorder: async (nextProjects) => {
    const previousProjects = get().projects
    const revision = ++reorderRevision
    set({ projects: nextProjects })
    try {
      await ipc.reorderProjects(nextProjects.map((p) => p.path))
    } catch (e) {
      if (revision === reorderRevision) set({ projects: previousProjects })
      throw e
    }
  },

  select: (path, discardDraft = false) => {
    const { selectedPath, dirtyFile } = get()
    if (selectedPath !== path && dirtyFile && !discardDraft) {
      set({ pendingSelection: path })
      return
    }
    const { previousPaths, detachedProject } = get()
    const history = previousPaths.filter((previous) => previous !== path)
    if (selectedPath && selectedPath !== path && !detachedProject) history.unshift(selectedPath)
    set({ selectedPath: path, previousPaths: history, pendingSelection: null, detachedProject: null })
    get().refreshStatus(path)
  },

  refreshStatuses: async () => {
    const { projects } = get()
    await Promise.allSettled(projects.map((p) => get().refreshStatus(p.path)))
  },

  refreshStatus: (path) => {
    const project = get().projects.find((p) => p.path === path)
    if (project && !project.isGitRepo) return Promise.resolve()

    const existing = statusRequests.get(path)
    if (existing) return existing

    const request = (async () => {
      set((s) => ({ statusLoading: { ...s.statusLoading, [path]: true } }))
      try {
        const status = await ipc.getWorktreeStatus(path)
        set((s) => ({ statuses: { ...s.statuses, [path]: { ok: status } } }))
      } catch (e) {
        set((s) => ({ statuses: { ...s.statuses, [path]: { err: errText(e) } } }))
      } finally {
        set((s) => ({ statusLoading: { ...s.statusLoading, [path]: false } }))
        statusRequests.delete(path)
      }
    })()
    statusRequests.set(path, request)
    return request
  },
}))

/** 当前选中的项目 */
export function useSelectedProject(): Project | null {
  return useProjectsStore((s) =>
    s.projects.find((p) => p.path === s.selectedPath) ?? s.detachedProject,
  )
}

/** 侧栏与各模块共享同一项目的状态，避免重复执行 Git status。 */
export function useProjectStatus(path: string) {
  const result = useProjectsStore((s) => s.statuses[path])
  const loading = useProjectsStore((s) => s.statusLoading[path] ?? false)
  const isGitRepo = useProjectsStore((s) =>
    s.projects.find((p) => p.path === path)?.isGitRepo ?? true,
  )
  const refresh = useProjectsStore((s) => s.refreshStatus)

  useEffect(() => {
    if (isGitRepo && !result && !loading) void refresh(path)
  }, [path, result, loading, isGitRepo, refresh])

  const reload = useCallback(() => {
    void refresh(path)
  }, [path, refresh])

  return {
    data: result && "ok" in result ? result.ok : null,
    error: result && "err" in result ? result.err : null,
    loading: isGitRepo && (loading || !result),
    reload,
  }
}
