import type { Connection } from "./remote"
/**
 * Tauri IPC 的类型化封装。
 * 与 src-tauri/src/commands.rs 一一对应。
 */
import { invoke, type Channel } from "@tauri-apps/api/core"
import type {
  BranchList,
  CommitChanges,
  CompareResult,
  ContentSearchOptions,
  ContentSearchResult,
  FileSearchOptions,
  FileSearchResult,
  FileTreeNode,
  FileTreePage,
  HistoryPage,
  Project,
  ProjectFileContent,
  ProjectPathMtime,
  ProjectPathSize,
  WorktreeStatus,
} from "@fs-explorer/core"

const projectDirectoryRequests = new Map<string, Promise<FileTreePage>>()

/** React 开发模式的双重 Effect 与连续展开共享同一目录请求。 */
function listProjectDirectory(repo: string, parent: string, limit: number, reveal?: string): Promise<FileTreePage> {
  const key = JSON.stringify([repo, parent, limit, reveal])
  const existing = projectDirectoryRequests.get(key)
  if (existing) return existing
  const request = invoke<FileTreePage>("list_project_directory", { repo, parent, limit, reveal }).finally(() => {
    projectDirectoryRequests.delete(key)
  })
  projectDirectoryRequests.set(key, request)
  return request
}


export type PreviewRequest =
  | { action: "open"; repo: string; path: string; text: string | null }
  | { action: "update"; text: string | null }
  | { action: "layout"; bounds: { x: number; y: number; width: number; height: number; viewport: number } | null }
  | { action: "close" | "home" | "reload" | "back" | "forward" }

let nextRead = 0
async function preview<T>(command: string, args: Record<string, unknown>, signal?: AbortSignal) {
  if (!signal) return invoke<T>(command, args)
  const readId = ++nextRead
  const cancel = () => { void invoke("cancel_read", { readId }).catch(() => {}) }
  signal.addEventListener("abort", cancel, { once: true })
  try {
    return await invoke<T>(command, { ...args, readId })
  } finally {
    signal.removeEventListener("abort", cancel)
  }
}

export const ipc = {
  htmlPreview: (id: string, request: PreviewRequest) =>
    invoke<void>("html_preview", { id, request }),

  gitVersion: () => invoke<string>("git_version"),
  restartApp: () => invoke<void>("restart_app"),

  openTerminal: (repo: string, cols: number, rows: number) =>
    invoke<string>("open_terminal", { repo, cols, rows }),
  writeTerminal: (id: string, data: string) =>
    invoke<void>("write_terminal", { id, data }),
  changeTerminalDirectory: (id: string, path: string) =>
    invoke<void>("change_terminal_directory", { id, path }),
  resizeTerminal: (id: string, cols: number, rows: number) =>
    invoke<void>("resize_terminal", { id, cols, rows }),
  closeTerminal: (id: string) => invoke<void>("close_terminal", { id }),

  openProjectWindow: (path: string) => invoke<void>("open_project_window", { path }),
  saveConnection: (config: Connection, password: string) =>
    invoke<Connection>("save_connection", { config, password }),
  deleteConnection: (id: string) => invoke<void>("delete_connection", { id }),
  browseConnection: (id: string, path: string, limit: number) =>
    invoke<FileTreePage>("browse_connection", { id, path, limit }),
  addRemoteProject: (id: string, path: string) => invoke<Project>("add_remote_project", { id, path }),
  downloadRemote: (repo: string, path: string, progress: Channel<[number, number]>) =>
    invoke<boolean>("download_remote", { repo, path, progress }),
  cancelDownload: (id: number) => invoke<void>("cancel_download", { id }),
  listProjects: () => invoke<{ connections: Connection[]; projects: Project[]; initialPath: string | null }>("list_projects"),
  addProject: (path: string) => invoke<Project>("add_project", { path }),
  removeProject: (path: string) => invoke<void>("remove_project", { path }),
  renameProject: (path: string, name: string) =>
    invoke<Project>("rename_project", { path, name }),
  reorderProjects: (paths: string[]) => invoke<void>("reorder_projects", { paths }),

  listProjectDirectory,
  searchProjectFiles: (
    repo: string,
    query: string,
    requestId: number,
    options: FileSearchOptions,
  ) => invoke<FileSearchResult>("search_project_files", { repo, query, requestId, options }),
  searchProjectContent: (
    repo: string,
    query: string,
    requestId: number,
    options: ContentSearchOptions,
  ) => invoke<ContentSearchResult>("search_project_content", { repo, query, requestId, options }),
  getProjectPathSize: (repo: string, path: string) =>
    invoke<ProjectPathSize>("get_project_path_size", { repo, path }),
  getProjectPathMtime: (repo: string, path: string) =>
    invoke<ProjectPathMtime>("get_project_path_mtime", { repo, path }),
  readProjectFile: (repo: string, path: string, confirmed = false, signal?: AbortSignal) =>
    preview<ProjectFileContent>("read_project_file", { repo, path, confirmed }, signal),
  readSqlite: (repo: string, path: string, table?: string) =>
    invoke<{ tables: { name: string }[]; table: string | null; columns: string[]; rows: Record<string, unknown>[]; total: number }>("read_sqlite", { repo, path, table }),
  readProjectTextPage: (repo: string, path: string, page: number, signal?: AbortSignal) =>
    preview<{ text: string; pageCount: number }>("read_project_text_page", { repo, path, page }, signal),
  saveProjectFile: (repo: string, path: string, content: string) =>
    invoke<number>("save_project_file", { repo, path, content }),
  createProjectPath: (repo: string, parent: string, name: string, kind: FileTreeNode["kind"]) =>
    invoke<void>("create_project_path", { repo, parent, name, kind }),
  renameProjectPath: (repo: string, path: string, name: string) =>
    invoke<void>("rename_project_path", { repo, path, name }),
  openInFileManager: (repo: string, path: string) =>
    invoke<void>("open_in_file_manager", { repo, path }),
  deleteProjectPath: (repo: string, path: string) =>
    invoke<void>("delete_project_path", { repo, path }),
  copyFilesToClipboard: (repo: string, paths: string[]) =>
    invoke<void>("copy_files_to_clipboard", { repo, paths }),

  getWorktreeStatus: (repo: string) =>
    invoke<WorktreeStatus>("get_worktree_status", { repo }),
  listBranches: (repo: string) => invoke<BranchList>("list_branches", { repo }),

  compareRefs: (repo: string, base: string, head: string) =>
    invoke<CompareResult>("compare_refs", { repo, base, head }),

  /** revision=null 表示所有本地及远程跟踪分支 */
  listCommits: (
    repo: string,
    revision: string | null,
    skip: number,
    limit: number,
  ) => invoke<HistoryPage>("list_commits", { repo, revision, skip, limit }),
  getCommitChanges: (repo: string, sha: string) =>
    invoke<CommitChanges>("get_commit_changes", { repo, sha }),
  diffCommitFile: (
    repo: string,
    sha: string,
    path: string,
    oldPath: string | null,
  ) => invoke<string>("diff_commit_file", { repo, sha, path, oldPath }),

  diffRefsFile: (
    repo: string,
    base: string,
    head: string,
    path: string,
    oldPath: string | null,
  ) => invoke<string>("diff_refs_file", { repo, base, head, path, oldPath }),

  diffWorktreeFile: (
    repo: string,
    path: string,
    staged: boolean,
    oldPath: string | null,
  ) => invoke<string>("diff_worktree_file", { repo, path, staged, oldPath }),
  diffUntrackedFile: (repo: string, path: string) =>
    invoke<string>("diff_untracked_file", { repo, path }),

  stagePaths: (repo: string, paths: string[]) =>
    invoke<void>("stage_paths", { repo, paths }),
  unstagePaths: (repo: string, paths: string[]) =>
    invoke<void>("unstage_paths", { repo, paths }),
}
