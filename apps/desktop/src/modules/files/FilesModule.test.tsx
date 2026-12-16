/** @vitest-environment happy-dom */
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { ipc } from "@/lib/ipc"
import { useFileNavigationStore } from "@/stores/file-navigation"
import type { EditorDraft } from "./CodeEditor"
import { FilesModule } from "./FilesModule"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

vi.mock("@/lib/ipc", () => ({ ipc: { readProjectFile: vi.fn(), saveProjectFile: vi.fn() } }))
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {} }),
}))
vi.mock("@/stores/projects", () => ({
  useProjectStatus: () => ({ reload: vi.fn() }),
  useProjectsStore: { setState: vi.fn() },
}))
vi.mock("@/components/layout/SidebarSplit", () => ({
  SidebarSplit: ({ children }: { children: ReactNode }) => children,
  RestoreSidebar: () => null,
}))
vi.mock("./FileTree", () => ({ FileTree: () => null }))

let edit: (draft: EditorDraft) => void
vi.mock("./CodeEditor", () => ({
  CodeEditor: ({ onChange }: { onChange: typeof edit }) => {
    edit = onChange
    return <div>编辑器</div>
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
