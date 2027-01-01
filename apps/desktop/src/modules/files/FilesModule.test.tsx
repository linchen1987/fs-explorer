/** @vitest-environment happy-dom */
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { ipc } from "@/lib/ipc"
import { useFileNavigationStore } from "@/stores/file-navigation"
import type { EditorDraft } from "./CodeEditor"
import { FilesModule } from "./FilesModule"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

vi.mock("@/lib/ipc", () => ({ ipc: { readProjectFile: vi.fn(), saveProjectFile: vi.fn(), renameProjectPath: vi.fn() } }))
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {} }),
}))
vi.mock("@/stores/projects", () => ({
  useProjectStatus: () => ({ reload: vi.fn() }),
  useProjectsStore: { setState: vi.fn() },
}))
vi.mock("@/components/layout/SidebarSplit", () => ({
  SidebarSplit: ({ sidebar, children }: { sidebar: ReactNode; children: ReactNode }) => <>{sidebar}{children}</>,
  RestoreSidebar: () => null,
}))
let rename: (path: string, name: string) => Promise<string>
let created: (path: string, kind: "file" | "directory") => void
vi.mock("./FileTree", () => ({
  FileTree: ({ onPathCreated, onRename }: { onPathCreated: typeof created; onRename: typeof rename }) => {
    rename = onRename
    created = onPathCreated
    return null
  },
}))

let edit: (draft: EditorDraft) => void
vi.mock("./CodeEditor", () => ({
  CodeEditor: ({ onChange, wordWrap }: { onChange: typeof edit; wordWrap: boolean }) => {
    edit = onChange
    return <div data-wrap={wordWrap}>编辑器</div>
  },
}))

const project = { path: "/repo", name: "test", addedAt: "", isGitRepo: false }
const file = { path: "report.html", size: 5_605_480, kind: "text" as const, text: "原文", data: null, mime: null }
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.resetAllMocks()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  useFileNavigationStore.getState().openFile(project.path, file.path)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

it("Markdown 默认自动换行，工具栏与快捷键同步切换且只影响当前文件", async () => {
  vi.mocked(ipc.readProjectFile).mockImplementation(async (_repo, path) => ({ ...file, path }))
  await act(async () => root.render(<FilesModule project={project} active />))
  const button = () => container.querySelector<HTMLButtonElement>("button[aria-label='自动换行']")!
  expect(button().getAttribute("aria-pressed")).toBe("false")
  await act(async () => created("notes.MD", "file"))
  const editor = container.querySelector("[data-wrap]")!
  expect(editor.getAttribute("data-wrap")).toBe("true")
  act(() => button().click())
  expect(editor.getAttribute("data-wrap")).toBe("false")
  const shortcut = (options: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, altKey: true, code: "KeyZ", key: "Ω", ...options })
    act(() => { editor.dispatchEvent(event) })
    return event.defaultPrevented
  }
  expect(shortcut({ ctrlKey: true })).toBe(false)
  expect(shortcut({ isComposing: true })).toBe(false)
  expect(shortcut({ repeat: true })).toBe(true)
  expect(button().getAttribute("aria-pressed")).toBe("false")
  expect(shortcut({})).toBe(true)
  expect(button().getAttribute("aria-pressed")).toBe("true")
  expect(editor.getAttribute("data-wrap")).toBe("true")
  expect(container.textContent).not.toContain("未保存")
  await act(async () => created("main.ts", "file"))
  expect(button().getAttribute("aria-pressed")).toBe("false")
})

it("保存期间的新输入保持未保存，撤销到已保存版本后标记消失", async () => {
  vi.mocked(ipc.readProjectFile).mockResolvedValue(file)
  let finish!: (size: number) => void
  vi.mocked(ipc.saveProjectFile).mockReturnValue(new Promise((resolve) => { finish = resolve }))
  await act(async () => root.render(<FilesModule project={project} active />))
  const read = vi.fn(() => "修改一")
  act(() => edit({ version: 2, read }))
  expect(read).not.toHaveBeenCalled()
  act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true })) })
  expect(ipc.saveProjectFile).toHaveBeenCalledWith(project.path, file.path, "修改一")
  act(() => edit({ version: 3, read: () => "修改二" }))
  await act(async () => finish(9))
  expect(container.textContent).toContain("未保存")
  act(() => edit({ version: 2, read }))
  expect(container.textContent).not.toContain("未保存")
  expect(ipc.readProjectFile).toHaveBeenCalledOnce()
})

it("确认前只接收文件信息，点击后才请求全文", async () => {
  const big = { ...file, size: 60 * 1024 * 1024 }
  const read = vi.mocked(ipc.readProjectFile)
    .mockResolvedValueOnce({ ...big, text: null, kind: "confirm" })
    .mockResolvedValueOnce(big)
  await act(async () => root.render(<FilesModule project={project} active />))
  expect(read).toHaveBeenCalledWith(project.path, file.path, false)
  expect(container.textContent).not.toContain("编辑器")
  const confirm = [...container.querySelectorAll("button")].find((button) => button.textContent === "确认打开")
  await act(async () => confirm!.click())
  expect(read).toHaveBeenLastCalledWith(project.path, file.path, true)
  expect(container.textContent).toContain("编辑器")
})

it("新建目录不打断编辑，新建 Markdown 文件先保护草稿，确认后直接进入源码编辑", async () => {
  const read = vi.mocked(ipc.readProjectFile)
    .mockResolvedValueOnce(file)
    .mockResolvedValueOnce({ ...file, path: "docs/new.md", size: 0, text: "" })
  await act(async () => root.render(<FilesModule project={project} active />))
  act(() => edit({ version: 2, read: () => "草稿" }))
  await act(async () => created("docs", "directory"))
  expect(container.textContent).toContain("未保存")
  expect(document.querySelector("[role=alertdialog]")).toBeNull()
  await act(async () => created("docs/new.md", "file"))
  expect(read).toHaveBeenCalledOnce()
  const dialog = document.querySelector("[role=alertdialog]")!
  expect(dialog.textContent).toContain("放弃未保存的修改")
  const discard = [...dialog.querySelectorAll("button")].find((button) => button.textContent === "放弃修改")
  await act(async () => discard!.click())
  expect(read).toHaveBeenLastCalledWith(project.path, "docs/new.md", false)
  expect(container.textContent).toContain("编辑器")
  expect(container.querySelector("[role=tab][aria-selected=true]")?.textContent).toBe("代码")
})

it("文件及父目录改名后保留未保存草稿并保存到新路径，历史记录也跟随新路径", async () => {
  const read = vi.mocked(ipc.readProjectFile).mockImplementation(async (_repo, path) => ({ ...file, path }))
  vi.mocked(ipc.saveProjectFile).mockResolvedValue(6)
  vi.mocked(ipc.renameProjectPath).mockResolvedValue(undefined)
  await act(async () => root.render(<FilesModule project={project} active />))
  await act(async () => useFileNavigationStore.getState().openFile(project.path, "src/first.ts"))
  await act(async () => useFileNavigationStore.getState().openFile(project.path, "src/second.ts"))
  const draft = vi.fn(() => "草稿")
  act(() => edit({ version: 3, read: draft }))
  await act(async () => { await rename("src/second.ts", "new.js") })
  await act(async () => { await rename("src", "lib") })
  expect(ipc.renameProjectPath).toHaveBeenCalledWith("/repo", "src/second.ts", "new.js")
  expect(container.textContent).toContain("lib/new.js")
  expect(container.textContent).toContain("未保存")
  expect(read).toHaveBeenCalledTimes(3)
  expect(draft).not.toHaveBeenCalled()
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true })) })
  expect(ipc.saveProjectFile).toHaveBeenCalledWith("/repo", "lib/new.js", "草稿")
  await act(async () => container.querySelector<HTMLButtonElement>("button[aria-label='后退']")!.click())
  expect(read).toHaveBeenLastCalledWith("/repo", "lib/first.ts", false)
})

it("改名失败时保留原路径和草稿", async () => {
  vi.mocked(ipc.readProjectFile).mockResolvedValue(file)
  vi.mocked(ipc.renameProjectPath).mockRejectedValueOnce(new Error("已存在"))
  await act(async () => root.render(<FilesModule project={project} active />))
  act(() => edit({ version: 2, read: () => "修改" }))
  await act(async () => { await expect(rename(file.path, "new.html")).rejects.toThrow("已存在") })
  expect(container.textContent).toContain(file.path)
  expect(container.textContent).toContain("未保存")
})

it("切换远程文件会取消旧预览，再次打开时重新请求", async () => {
  const remote = { ...project, path: "remote://ssh/sample" }
  const read = vi.mocked(ipc.readProjectFile).mockImplementation(() => new Promise(() => {}))
  const open = (path: string) => useFileNavigationStore.getState().openFile(remote.path, path)
  open("first.txt")
  await act(async () => root.render(<FilesModule project={remote} active />))
  const first = read.mock.calls[0][3]
  expect(first?.aborted).toBe(false)
  await act(async () => { open("next.txt") })
  expect(first?.aborted).toBe(true)
  await act(async () => { open("first.txt") })
  expect(read.mock.calls.map(call => call[1])).toEqual(["first.txt", "next.txt", "first.txt"])
  expect(read.mock.calls[2][3]?.aborted).toBe(false)
})
