/** @vitest-environment happy-dom */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Project } from "@fs-explorer/core"
import { TooltipProvider } from "@/components/ui/tooltip"
import { useFileNavigationStore } from "@/stores/file-navigation"
import { useLayoutStore } from "@/stores/layout"
import { useSettingsStore } from "@/stores/settings"
import { useTerminalStore } from "@/stores/terminal"
import { MainArea } from "./MainArea"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const project: Project = {
  path: "/repo",
  name: "repo",
  addedAt: "2026-01-01T00:00:00Z",
  isGitRepo: true,
}

const select = vi.fn()
const openProjectWindow = vi.fn()
vi.mock("./open-project-window", () => ({ openProjectWindow: (path: string) => openProjectWindow(path) }))
const second = { ...project, name: "another", path: "/another" }

const previousPaths: string[] = []

vi.mock("@/stores/projects", () => ({
  useProjectsStore: (selector: (state: unknown) => unknown) => selector({
    projects: [project, second],
    select,
    previousPaths,
    selectedPath: project.path,
    statuses: {},
    refreshStatus: vi.fn(),
  }),
  useSelectedProject: () => project,
}))

vi.mock("@/modules/registry", () => ({
  MODULES: [
    { id: "worktree", title: "工作区", icon: () => null, component: ({ active }: { active: boolean }) => <div data-active={active}>工作区模块</div>, requiresGit: true },
    { id: "files", title: "文件", icon: () => null, component: () => <div>文件模块</div>, requiresGit: false },
  ],
}))

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }))

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  select.mockReset()
  useTerminalStore.getState().reset()
  useLayoutStore.setState({
    mounted: { projects: true, files: true, worktree: true },
    preferences: useLayoutStore.getInitialState().preferences,
  })
  useFileNavigationStore.setState({ searchRequest: null })
  useSettingsStore.setState({ isOpen: false, section: "general" })
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(<TooltipProvider><MainArea /></TooltipProvider>))
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

async function shortcut(key: string, shiftKey = false, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key,
    metaKey: true,
    shiftKey,
    ...options,
    bubbles: true,
    cancelable: true,
  })
  await act(async () => { window.dispatchEvent(event) })
  return event
}

describe("MainArea 终端快捷键", () => {
  it.each([
    { metaKey: true, ctrlKey: false },
    { metaKey: false, ctrlKey: true },
  ])("放行反引号组合键，保留 J 切换终端（%o）", async (modifiers) => {
    const event = await shortcut("`", false, { ...modifiers, code: "Backquote" })
    expect(event.defaultPrevented).toBe(false)
    expect(useTerminalStore.getState().session).toBeNull()

    await shortcut("j", false, modifiers)
    expect(useTerminalStore.getState().visible).toBe(true)
    await shortcut("j", false, modifiers)
    expect(useTerminalStore.getState().visible).toBe(false)
  })
})

describe("MainArea 文件搜索快捷键", () => {
  it.each([
    ["p", false, "files"],
    ["F", true, "content"],
  ])("全局搜索快捷键 key=%s shift=%s", async (key, shift, mode) => {
    act(() => useLayoutStore.getState().update("files", { collapsed: true }))
    await shortcut(key, shift)
    expect(useLayoutStore.getState().preferences.files.collapsed).toBe(false)
    expect(useFileNavigationStore.getState().searchRequest).toMatchObject({ repo: "/repo", mode })
    const filesTab = Array.from(container.querySelectorAll<HTMLButtonElement>("[data-slot='tabs-trigger']"))
      .find((tab) => tab.textContent === "文件")!
    expect(filesTab.dataset.state).toBe("active")
  })
})

describe("MainArea 设置快捷键", () => {
  it("⌘, 打开设置且保留工作区，Esc 返回", async () => {
    const worktree = () => container.querySelector<HTMLElement>("[data-active]")
    expect(worktree()?.dataset.active).toBe("true")

    await shortcut(",")

    expect(useSettingsStore.getState().isOpen).toBe(true)
    expect(container.querySelector("[data-testid='settings-page']")).not.toBeNull()
    expect(worktree()?.dataset.active).toBe("false")

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }))
    })

    expect(useSettingsStore.getState().isOpen).toBe(false)
    expect(container.querySelector("[data-testid='settings-page']")).toBeNull()
    expect(worktree()?.dataset.active).toBe("true")
  })

  it("设置打开时仍可通过搜索快捷键返回文件模块", async () => {
    await shortcut(",")
    await shortcut("F", true)

    expect(useSettingsStore.getState().isOpen).toBe(false)
    expect(useFileNavigationStore.getState().searchRequest).toMatchObject({ repo: "/repo", mode: "content" })
  })
})

describe("MainArea 布局与导航快捷键", () => {
  it("按模块独立收放，切换不卸载原模块，兼容 Option 改写的按键", async () => {
    const preferences = () => useLayoutStore.getState().preferences
    act(() => useLayoutStore.getState().update("worktree", { width: 174, collapsed: false }))
    await shortcut("∫", false, { altKey: true, code: "KeyB" })
    expect(preferences().worktree).toEqual({ width: 174, collapsed: true })
    await shortcut("2", false, { metaKey: false, ctrlKey: true })
    expect(container.querySelector("[data-active]")?.getAttribute("data-active")).toBe("false")
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("文件")
    const filesOpen = preferences().files.collapsed
    await shortcut("b", false, { ctrlKey: true, metaKey: false, altKey: true })
    expect(preferences().files.collapsed).toBe(!filesOpen)
    await shortcut("1")
    await shortcut("b", false, { altKey: true })
    expect(preferences().worktree).toEqual({ width: 174, collapsed: false })
    const previous = preferences().projects.collapsed
    await shortcut("b")
    expect(preferences().projects.collapsed).toBe(!previous)
    expect(preferences().worktree.collapsed).toBe(false)
  })

  it("按项目顺序切换，忽略越界、长按和输入法组合事件", async () => {
    await shortcut("9", false, { altKey: true })
    await shortcut("2", false, { altKey: true, repeat: true })
    await shortcut("2", false, { altKey: true, isComposing: true })
    expect(select).not.toHaveBeenCalled()
    await shortcut("™", false, { altKey: true, code: "Digit2" })
    expect(select).toHaveBeenCalledExactlyOnceWith(second.path)
  })

  it("默认高亮上一个项目，回车直接切回", async () => {
    previousPaths.push(second.path)
    try {
      await shortcut("P", true)
      const input = document.querySelector('[role="dialog"] input')!
      expect(document.querySelector("[data-project-path]")?.getAttribute("data-project-path")).toBe(second.path)
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
      })
      expect(select).toHaveBeenCalledExactlyOnceWith(second.path)
    } finally {
      previousPaths.length = 0
    }
  })

  it("项目搜索中按 Shift + Enter 在新窗口打开高亮项目", async () => {
    await shortcut("P", true)
    const input = document.querySelector('[role="dialog"] input')!
    for (const key of ["ArrowDown", "Enter"]) {
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent("keydown", {
          key, shiftKey: key === "Enter", bubbles: true, cancelable: true,
        }))
      })
    }
    expect(openProjectWindow).toHaveBeenCalledExactlyOnceWith(second.path)
    expect(select).not.toHaveBeenCalled()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it("快速切换器打开时不触发背景项目快捷键，可用方向键和回车选择", async () => {
    await shortcut("P", true)
    const dialog = document.querySelector('[role="dialog"]')
    const input = dialog?.querySelector("input")
    expect(input).toBeTruthy()
    await shortcut("2", false, { altKey: true })
    expect(select).not.toHaveBeenCalled()
    for (const key of ["ArrowDown", "Enter"]) {
      await act(async () => {
        input!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))
      })
    }
    expect(select).toHaveBeenCalledExactlyOnceWith(second.path)
  })
})
