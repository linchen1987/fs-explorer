/** @vitest-environment happy-dom */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Project } from "@fs-explorer/core"
import { TooltipProvider } from "@/components/ui/tooltip"
import { useFileNavigationStore } from "@/stores/file-navigation"
import { MainArea } from "./MainArea"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const project: Project = {
  path: "/repo",
  name: "repo",
  addedAt: "2026-01-01T00:00:00Z",
  isGitRepo: true,
}

vi.mock("@/stores/projects", () => ({
  useProjectsStore: (selector: (state: unknown) => unknown) => selector({
    projects: [project],
    selectedPath: project.path,
    statuses: {},
    refreshStatus: vi.fn(),
  }),
  useSelectedProject: () => project,
}))

vi.mock("@/modules/registry", () => ({
  MODULES: [
    { id: "worktree", title: "工作区", icon: () => null, component: () => <div>工作区模块</div>, requiresGit: true },
    { id: "files", title: "文件", icon: () => null, component: () => <div>文件模块</div>, requiresGit: false },
  ],
}))

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }))

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  useFileNavigationStore.setState({ searchRequest: null })
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(<TooltipProvider><MainArea /></TooltipProvider>))
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

async function shortcut(key: string, shiftKey = false) {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", {
      key,
      metaKey: true,
      shiftKey,
      bubbles: true,
      cancelable: true,
    }))
  })
}

describe("MainArea 文件搜索快捷键", () => {
  it.each([
    ["p", false, "files"],
    ["F", true, "content"],
  ])("全局搜索快捷键 key=%s shift=%s", async (key, shift, mode) => {
    await shortcut(key, shift)
    expect(useFileNavigationStore.getState().searchRequest).toMatchObject({ repo: "/repo", mode })
    const filesTab = Array.from(container.querySelectorAll<HTMLButtonElement>("[data-slot='tabs-trigger']"))
      .find((tab) => tab.textContent === "文件")!
    expect(filesTab.dataset.state).toBe("active")
  })
})
