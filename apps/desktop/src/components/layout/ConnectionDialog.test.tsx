/** @vitest-environment happy-dom */
import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
import { ConnectionDialog } from "./ConnectionDialog"
import { useProjectsStore } from "@/stores/projects"
import { ipc } from "@/lib/ipc"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
vi.mock("@/lib/ipc", () => ({
  ipc: {
    browseConnection: vi.fn(),
    addRemoteProject: vi.fn(),
    listProjects: vi.fn(),
  },
}))

it("复用连接时仅按需浏览目录，并直接打开添加的项目", async () => {
  const connection = {
    id: "c",
    name: "资料",
    kind: "webdav" as const,
    endpoint: "https://example.org",
    port: 22,
    region: "",
    user: "",
    credential: "",
    secretEnv: "",
    allowDownload: true,
    autoOpenBytes: 0,
  }
  const project = { name: "notes", path: "remote://c/notes", isGitRepo: false, addedAt: "" }
  useProjectsStore.setState({ ...useProjectsStore.getInitialState(), connections: [connection] })
  vi.mocked(ipc.browseConnection)
    .mockResolvedValueOnce({
      nodes: [{ name: "notes", path: "notes", kind: "directory" }],
      total: 1,
    })
    .mockResolvedValueOnce({ nodes: [], total: 0 })
  vi.mocked(ipc.addRemoteProject).mockResolvedValue(project)
  vi.mocked(ipc.listProjects).mockResolvedValue({
    projects: [project],
    initialPath: null,
    connections: [connection],
  })
  const root = createRoot(document.createElement("div"))
  const close = vi.fn()
  const click = async (name: string) => {
    const button = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.includes(name))
    expect(button, name).toBeDefined()
    await act(async () => button!.click())
  }
  try {
    await act(async () => root.render(<ConnectionDialog close={close} />))
    await click("资料")
    expect(ipc.browseConnection).not.toHaveBeenCalled()
    await click("测试并浏览")
    await click("notes")
    expect(ipc.browseConnection).toHaveBeenLastCalledWith("c", "/notes", 200)
    await click("添加当前目录")
    expect(ipc.addRemoteProject).toHaveBeenCalledWith("c", "/notes")
    expect(useProjectsStore.getState().selectedPath).toBe(project.path)
    expect(close).toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
  }
})
