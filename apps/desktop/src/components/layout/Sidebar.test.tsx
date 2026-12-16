/** @vitest-environment happy-dom */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import type { Project } from "@fs-explorer/core"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TooltipProvider } from "@/components/ui/tooltip"
import { useProjectsStore } from "@/stores/projects"
import { useSettingsStore } from "@/stores/settings"
import { Sidebar } from "./Sidebar"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const mocks = vi.hoisted(() => ({
  getWorktreeStatus: vi.fn(),
  renameProject: vi.fn(),
  reorderProjects: vi.fn(),
  restartApp: vi.fn(),
  openProjectWindow: vi.fn(),
}))

vi.mock("@/lib/ipc", () => ({
  ipc: {
    getWorktreeStatus: mocks.getWorktreeStatus,
    renameProject: mocks.renameProject,
    reorderProjects: mocks.reorderProjects,
    restartApp: mocks.restartApp,
    openProjectWindow: mocks.openProjectWindow,
  },
}))

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }))
vi.mock("@/components/mode-toggle", () => ({ ModeToggle: () => null }))

function project(name: string): Project {
  return {
    path: `/repos/${name}`,
    name,
    addedAt: "2026-01-01T00:00:00Z",
    isGitRepo: true,
  }
}

const projects = [project("first"), project("second"), project("third")]
let container: HTMLDivElement
let root: Root | undefined

function rect(top: number, height = 56): DOMRect {
  return {
    x: 0,
    y: top,
    top,
    left: 0,
    right: 240,
    bottom: top + height,
    width: 240,
    height,
    toJSON: () => ({}),
  } as DOMRect
}

function item(path: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(`[data-project-path="${path}"]`)
  expect(element, `缺少项目节点：${path}`).not.toBeNull()
  return element!
}

async function key(target: HTMLElement, code: string) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", {
      key: code === "Space" ? " " : code,
      code,
      bubbles: true,
      cancelable: true,
    }))
  })
}

async function pointer(target: HTMLElement, type: string, clientY: number) {
  await act(async () => {
    target.dispatchEvent(new PointerEvent(type, {
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      button: 0,
      clientX: 20,
      clientY,
      bubbles: true,
      cancelable: true,
    }))
  })
}

async function click(target: HTMLElement) {
  await act(async () => {
    target.dispatchEvent(new MouseEvent("click", {
      button: 0,
      bubbles: true,
      cancelable: true,
    }))
  })
}

beforeEach(async () => {
  vi.clearAllMocks()
  mocks.reorderProjects.mockResolvedValue(undefined)
  useProjectsStore.setState({
    projects,
    selectedPath: projects[0].path,
    dirtyFile: null,
    pendingSelection: null,
    statuses: {},
    statusLoading: {},
    gitVersion: "git version 2.51.0",
    gitVersionError: null,
    gitVersionLoading: false,
  })
  useSettingsStore.setState({ isOpen: false, section: "general" })

  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const path = this.getAttribute("data-project-path")
    const index = projects.findIndex((project) => project.path === path)
    return index >= 0 ? rect(index * 60) : rect(0, 600)
  })

  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root!.render(
    <TooltipProvider>
      <Sidebar />
    </TooltipProvider>,
  ))
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  container.remove()
  vi.restoreAllMocks()
})

it("仅从项目列表右键菜单刷新所有项目状态，保留当前选择", async () => {
  mocks.getWorktreeStatus.mockResolvedValue({ entries: [] })
  expect(container.textContent).not.toContain("刷新所有项目状态")
  await act(async () => {
    item(projects[1].path).dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, button: 2,
    }))
  })
  const refresh = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
    .find((item) => item.textContent?.includes("刷新所有项目状态"))
  expect(refresh?.textContent?.trim()).toBe("刷新所有项目状态")
  await click(refresh!)
  expect(mocks.getWorktreeStatus.mock.calls).toEqual(projects.map(({ path }) => [path]))
  expect(useProjectsStore.getState().selectedPath).toBe(projects[0].path)
})

describe("Sidebar 底部操作", () => {
  it("底部不再展示 Git 版本，点击设置按钮打开设置", async () => {
    expect(container.textContent).not.toContain("git version 2.51.0")
    const settingsButton = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent === "设置")
    expect(settingsButton, "缺少设置按钮").toBeDefined()

    await click(settingsButton!)

    expect(useSettingsStore.getState().isOpen).toBe(true)
    expect(settingsButton!.getAttribute("aria-pressed")).toBe("true")
  })

  it("底部保留重启按钮并调用应用重启", async () => {
    const restartButton = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.trim() === "重启")
    expect(restartButton, "缺少重启按钮").toBeDefined()

    await click(restartButton!)

    expect(mocks.restartApp).toHaveBeenCalledOnce()
  })
})

describe("Sidebar 项目排序", () => {
  it("支持用鼠标拖拽项目并保存新顺序", async () => {
    const first = item(projects[0].path)

    await pointer(first, "pointerdown", 20)
    await pointer(first, "pointermove", 30)
    await pointer(first, "pointermove", 85)
    await pointer(first, "pointerup", 85)
    // dnd-kit 在拖动结束后继续拦截 document 的 click 50ms，避免影响后续项目菜单测试。
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 55)) })

    expect(mocks.reorderProjects).toHaveBeenCalledWith([
      projects[1].path,
      projects[0].path,
      projects[2].path,
    ])
    expect(useProjectsStore.getState().projects.map((project) => project.name))
      .toEqual(["second", "first", "third"])
  })

  it("支持用键盘移动项目并保存新顺序", async () => {
    const first = item(projects[0].path)
    act(() => first.focus())

    await key(first, "Space")
    // KeyboardSensor 在开始拖拽后的下一个任务中注册移动与结束监听。
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    await key(first, "ArrowDown")
    await key(first, "Space")

    expect(mocks.reorderProjects).toHaveBeenCalledWith([
      projects[1].path,
      projects[0].path,
      projects[2].path,
    ])
    expect(useProjectsStore.getState().projects.map((project) => project.name))
      .toEqual(["second", "first", "third"])
  })
})

describe("Sidebar 项目重命名", () => {
  it("从项目菜单修改显示名并保存", async () => {
    mocks.renameProject.mockImplementation(async (_path: string, name: string) => ({
      ...projects[0],
      name,
    }))
    const trigger = item(projects[0].path).querySelector("button")!

    await pointer(trigger, "pointerdown", 20)
    await pointer(trigger, "pointerup", 20)
    const renameItem = Array.from(document.body.querySelectorAll<HTMLElement>(
      '[data-slot="dropdown-menu-item"]',
    )).find((element) => element.textContent?.includes("重命名"))
    expect(renameItem, "缺少重命名菜单项").toBeDefined()
    await click(renameItem!)

    const input = document.body.querySelector<HTMLInputElement>("#project-name")
    expect(input, "缺少项目名称输入框").not.toBeNull()
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
    await act(async () => {
      setValue.call(input, "  客户端前端  ")
      input!.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => {
      input!.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    })

    expect(mocks.renameProject).toHaveBeenCalledWith(projects[0].path, "客户端前端")
    expect(useProjectsStore.getState().projects.map((project) => project.name))
      .toEqual(["客户端前端", "second", "third"])
    expect(useProjectsStore.getState().selectedPath).toBe(projects[0].path)
  })
})

describe("Sidebar 项目切换", () => {
  it.each(["右键菜单", "项目菜单", "metaKey", "ctrlKey"])("%s 在新窗口打开指定项目并保留草稿", async (action) => {
    act(() => useProjectsStore.setState({ dirtyFile: "draft.ts" }))
    const target = item(projects[1].path)
    if (action === "metaKey" || action === "ctrlKey") {
      await act(async () => {
        target.dispatchEvent(new MouseEvent("click", { bubbles: true, [action]: true }))
      })
    } else {
      if (action === "项目菜单") {
        const trigger = target.querySelector("button")!
        await pointer(trigger, "pointerdown", 85)
        await pointer(trigger, "pointerup", 85)
      } else {
        await act(async () => {
          target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }))
        })
      }
      const open = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
        .find((item) => item.textContent?.includes("在新窗口打开"))
      expect(open).toBeDefined()
      await click(open!)
    }
    expect(mocks.openProjectWindow).toHaveBeenCalledExactlyOnceWith(projects[1].path)
    expect(useProjectsStore.getState()).toMatchObject({
      selectedPath: projects[0].path, pendingSelection: null, dirtyFile: "draft.ts",
    })
  })

  it("单行显示项目名，保留改动标识且不展示分支", () => {
    const path = projects[0].path
    act(() => useProjectsStore.setState({
      statuses: {
        [path]: {
          ok: {
            branch: "feature/long-branch",
            headSha: null, detached: false, upstream: null, ahead: null, behind: null,
            entries: [{
              path: "app.ts", oldPath: null, indexStatus: ".", worktreeStatus: "M",
              untracked: false, conflicted: false,
            }],
          },
        },
      },
    }))
    expect(item(path).textContent).toContain("first")
    expect(item(path).textContent).not.toContain("feature/long-branch")
    expect(item(path).querySelector('[title="有未提交改动"]')).not.toBeNull()
  })

  it("未保存时允许取消切换，确认后才打开新项目", async () => {
    act(() => useProjectsStore.setState({ dirtyFile: "draft.ts" }))
    const state = useProjectsStore.getState
    await click(item(projects[1].path))
    expect(state().selectedPath).toBe(projects[0].path)
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("draft.ts")
    await click(document.querySelector('[role="alertdialog"] button')!)
    expect(state().pendingSelection).toBeNull()
    expect(state().selectedPath).toBe(projects[0].path)
    await click(item(projects[1].path))
    const confirm = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button'))
      .find((button) => button.textContent === "放弃并切换")
    await click(confirm!)
    expect(state().selectedPath).toBe(projects[1].path)
    expect(state().pendingSelection).toBeNull()
  })
})
