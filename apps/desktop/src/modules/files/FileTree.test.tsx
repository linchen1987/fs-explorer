/** @vitest-environment happy-dom */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { FileTree } from "./FileTree"
import { exactMtime, formatMtime } from "./file-mtime"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const mocks = vi.hoisted(() => ({
  listProjectDirectory: vi.fn(),
  searchProjectFiles: vi.fn(),
  getProjectPathSize: vi.fn(),
  getProjectPathMtime: vi.fn(),
  createProjectPath: vi.fn(),
  deleteProjectPath: vi.fn(),
  openInFileManager: vi.fn(),
  copyFilesToClipboard: vi.fn(),
  confirm: vi.fn(),
  onSelect: vi.fn(),
  onOpenMatch: vi.fn(),
  onRename: vi.fn(),
  onPathCreated: vi.fn(),
  onPathDeleted: vi.fn(),
}))

vi.mock("@/lib/ipc", () => ({
  ipc: {
    listProjectDirectory: mocks.listProjectDirectory,
    searchProjectFiles: mocks.searchProjectFiles,
    getProjectPathSize: mocks.getProjectPathSize,
    getProjectPathMtime: mocks.getProjectPathMtime,
    createProjectPath: mocks.createProjectPath,
    deleteProjectPath: mocks.deleteProjectPath,
    openInFileManager: mocks.openInFileManager,
    copyFilesToClipboard: mocks.copyFilesToClipboard,
  },
}))

vi.mock("@tauri-apps/plugin-dialog", () => ({
  confirm: mocks.confirm,
}))

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

let container: HTMLDivElement
let root: Root

function row(path: string) {
  const button = container.querySelector<HTMLButtonElement>(`button[title="${path}"]`)
  if (!button) throw new Error(`找不到文件行: ${path}`)
  return button
}

function menuItem(label: string) {
  const item = Array.from(document.body.querySelectorAll<HTMLElement>("[role='menuitem']"))
    .find((candidate) => candidate.textContent?.includes(label))
  if (!item) throw new Error(`找不到菜单项: ${label}`)
  return item
}

async function openContextMenu(path: string) {
  await act(async () => {
    row(path).dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
    }))
  })
}

async function click(target: Element) {
  await act(async () => {
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))
  })
}

beforeEach(async () => {
  vi.clearAllMocks()
  mocks.listProjectDirectory.mockImplementation((_repo: string, parent: string) => Promise.resolve(
    parent === "src"
      ? {
          nodes: [
            { name: "nested", path: "src/nested", kind: "directory" },
            { name: "main.ts", path: "src/main.ts", kind: "file" },
          ],
          total: 2,
        }
      : {
          nodes: [
            { name: "src", path: "src", kind: "directory" },
            { name: "README.md", path: "README.md", kind: "file" },
          ],
          total: 2,
        },
  ))
  mocks.searchProjectFiles.mockResolvedValue({ paths: [], total: 0 })
  mocks.createProjectPath.mockResolvedValue(undefined)
  mocks.deleteProjectPath.mockResolvedValue(undefined)
  mocks.copyFilesToClipboard.mockResolvedValue(undefined)
  mocks.confirm.mockResolvedValue(true)

  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  await renderTree(null)
})

async function renderTree(selectedPath: string | null, treeRequestId?: number) {
  await act(async () => root.render(
    <FileTree
      repo="/repo"
      revision={0}
      active
      selectedPath={selectedPath}
      treeRequestId={treeRequestId}
      conflictedPaths={new Set()}
      onSelect={mocks.onSelect}
      onOpenMatch={mocks.onOpenMatch}
      onRename={mocks.onRename}
      onPathCreated={mocks.onPathCreated}
      onPathDeleted={mocks.onPathDeleted}
    />,
  ))
}

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  document.body.querySelectorAll("[data-slot='context-menu-content']").forEach((node) => node.remove())
})

describe("FileTree 层级对齐", () => {
  it("同层目录和文件使用相同缩进及单个前导图标", () => {
    const directoryRow = row("src")
    const fileRow = row("README.md")

    expect(directoryRow.style.paddingLeft).toBe(fileRow.style.paddingLeft)
    expect(directoryRow.querySelectorAll("svg")).toHaveLength(1)
    expect(fileRow.querySelectorAll("svg")).toHaveLength(1)
    expect(directoryRow.querySelector(".lucide-chevron-right")).not.toBeNull()
    expect(directoryRow.querySelector(".lucide-folder, .lucide-folder-open")).toBeNull()
  })
})

describe("FileTree 按需大小统计", () => {
  it("从文件右键菜单计算并显示大小，打开目录时不自动统计", async () => {
    expect(mocks.getProjectPathSize).not.toHaveBeenCalled()
    mocks.getProjectPathSize.mockResolvedValue({
      path: "README.md",
      kind: "file",
      size: 1536,
      children: null,
    })

    await openContextMenu("README.md")
    await click(menuItem("查看大小"))

    expect(mocks.getProjectPathSize).toHaveBeenCalledWith("/repo", "README.md")
    expect(row("README.md").textContent).toContain("1.5 KB")

    await click(row("src"))
    expect(mocks.listProjectDirectory).toHaveBeenCalledWith("/repo", "src", 200, undefined)
    expect(mocks.getProjectPathSize).toHaveBeenCalledTimes(1)
  })

  it("查看目录大小会同时展开并展示一级子项", async () => {
    mocks.getProjectPathSize.mockResolvedValue({
      path: "src",
      kind: "directory",
      size: 4096,
      children: [
        { path: "src/nested", kind: "directory", size: 3072 },
        { path: "src/main.ts", kind: "file", size: 1024 },
      ],
    })

    await openContextMenu("src")
    await click(menuItem("查看大小"))

    expect(mocks.getProjectPathSize).toHaveBeenCalledWith("/repo", "src")
    expect(row("src").textContent).toContain("4.0 KB")
    expect(row("src/nested").textContent).toContain("3.0 KB")
    expect(row("src/main.ts").textContent).toContain("1.0 KB")
  })

  it("项目入口一次显示项目总大小和一级子项大小", async () => {
    mocks.getProjectPathSize.mockResolvedValue({
      path: "",
      kind: "directory",
      size: 2 * 1024 ** 3,
      children: [
        { path: "src", kind: "directory", size: 1024 ** 3 },
        { path: "README.md", kind: "file", size: 1024 ** 3 },
      ],
    })
    const trigger = container.querySelector("button[aria-label='查看项目及一级子项大小']")!

    await click(trigger)

    expect(mocks.getProjectPathSize).toHaveBeenCalledWith("/repo", "")
    expect(container.textContent).toContain("2.0 GB")
    expect(row("src").textContent).toContain("1.0 GB")
    expect(row("README.md").textContent).toContain("1.0 GB")
  })

  it("目录可以复制到系统剪贴板，并提供目录删除操作", async () => {
    await openContextMenu("src")
    expect(document.body.textContent).toContain("复制目录")
    expect(document.body.textContent).toContain("删除目录")
    expect(document.body.textContent).not.toContain("删除文件")
    await click(menuItem("复制目录"))

    expect(mocks.copyFilesToClipboard).toHaveBeenCalledWith("/repo", ["src"])
  })

  it("文件经确认后删除，并通知父组件清理查看状态", async () => {
    await openContextMenu("README.md")
    await click(menuItem("删除文件"))

    expect(mocks.confirm).toHaveBeenCalledWith(
      expect.stringContaining("README.md"),
      expect.objectContaining({ kind: "warning", okLabel: "永久删除" }),
    )
    expect(mocks.deleteProjectPath).toHaveBeenCalledWith("/repo", "README.md")
    expect(mocks.onPathDeleted).toHaveBeenCalledWith("README.md", "file")
  })

  it("目录经明确提示全部内容后递归删除，并通知父组件", async () => {
    await openContextMenu("src")
    await click(menuItem("删除目录"))

    expect(mocks.confirm).toHaveBeenCalledWith(
      expect.stringContaining("全部内容"),
      expect.objectContaining({ title: "删除目录？", kind: "warning", okLabel: "永久删除" }),
    )
    expect(mocks.deleteProjectPath).toHaveBeenCalledWith("/repo", "src")
    expect(mocks.onPathDeleted).toHaveBeenCalledWith("src", "directory")
  })

  it("取消确认不会删除文件", async () => {
    mocks.confirm.mockResolvedValue(false)
    await openContextMenu("README.md")
    await click(menuItem("删除文件"))

    expect(mocks.deleteProjectPath).not.toHaveBeenCalled()
    expect(mocks.onPathDeleted).not.toHaveBeenCalled()
  })
})

describe("FileTree 按需修改时间", () => {
  const mtime = Math.floor(new Date(2026, 11, 3, 22, 59, 10).getTime() / 1000)

  it("从文件右键菜单查看修改时间，不触发大小统计", async () => {
    expect(mocks.getProjectPathMtime).not.toHaveBeenCalled()
    mocks.getProjectPathMtime.mockResolvedValue({ path: "README.md", mtime })

    await openContextMenu("README.md")
    await click(menuItem("查看修改时间"))

    expect(mocks.getProjectPathMtime).toHaveBeenCalledWith("/repo", "README.md")
    expect(mocks.getProjectPathSize).not.toHaveBeenCalled()
    expect(row("README.md").textContent).toContain(formatMtime(mtime))
    const label = container.querySelector(`span[title="修改时间：${exactMtime(mtime)}"]`)
    expect(label).not.toBeNull()
  })

  it("目录只读取自身修改时间，不展开也不统计子项", async () => {
    mocks.getProjectPathMtime.mockResolvedValue({ path: "src", mtime })

    await openContextMenu("src")
    await click(menuItem("查看修改时间"))

    expect(mocks.getProjectPathMtime).toHaveBeenCalledWith("/repo", "src")
    expect(mocks.listProjectDirectory).not.toHaveBeenCalledWith("/repo", "src", 200, undefined)
    expect(mocks.getProjectPathSize).not.toHaveBeenCalled()
    expect(row("src").textContent).toContain(formatMtime(mtime))
  })

  it("已显示修改时间后可再次刷新，且与大小同时展示", async () => {
    mocks.getProjectPathMtime.mockResolvedValue({ path: "README.md", mtime })
    mocks.getProjectPathSize.mockResolvedValue({
      path: "README.md",
      kind: "file",
      size: 1536,
      children: null,
    })

    await openContextMenu("README.md")
    await click(menuItem("查看修改时间"))
    await openContextMenu("README.md")
    expect(menuItem("刷新修改时间")).toBeDefined()
    await click(menuItem("查看大小"))

    expect(row("README.md").textContent).toContain(formatMtime(mtime))
    expect(row("README.md").textContent).toContain("1.5 KB")
  })
})

function control(label: string) {
  return container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
}

function nameField() {
  return container.querySelector<HTMLInputElement>("input[aria-label='文件名'], input[aria-label='目录名']")!
}

async function typeName(name: string) {
  const input = nameField()
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
  await act(async () => {
    setter.call(input, name)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

async function press(key: string, isComposing = false) {
  await act(async () => {
    nameField().dispatchEvent(new KeyboardEvent("keydown", { key, isComposing, bubbles: true, cancelable: true }))
  })
}

describe("FileTree 新建文件和目录", () => {
  it("从工具栏回到文件树，在根目录创建文件并显示新项", async () => {
    await click(container.querySelectorAll("button[aria-pressed]")[1])
    await click(control("新建文件"))
    expect(document.activeElement).toBe(nameField())
    await typeName("笔记.md")
    await press("Enter", true)
    expect(mocks.createProjectPath).not.toHaveBeenCalled()
    mocks.listProjectDirectory.mockResolvedValueOnce({
      total: 1, nodes: [{ name: "笔记.md", path: "笔记.md", kind: "file" }],
    })
    await press("Enter")
    expect(mocks.createProjectPath).toHaveBeenCalledWith("/repo", "", "笔记.md", "file")
    expect(mocks.onPathCreated).toHaveBeenCalledWith("笔记.md", "file")
    expect(mocks.listProjectDirectory).toHaveBeenLastCalledWith("/repo", "", 200, "笔记.md")
    expect(row("笔记.md")).toBeDefined()
    expect(nameField()).toBeNull()
  })

  it("右键折叠目录后自动展开，在子目录中创建并聚焦新目录", async () => {
    await openContextMenu("src")
    expect(document.querySelectorAll("[role=menu]")).toHaveLength(1)
    await click(menuItem("新建目录"))
    // Radix 在卸载菜单的下一个任务中释放焦点。
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(row("src").getAttribute("aria-expanded")).toBe("true")
    expect(document.activeElement).toBe(nameField())
    await typeName("assets")
    mocks.listProjectDirectory.mockResolvedValueOnce({
      total: 1, nodes: [{ name: "assets", path: "src/assets", kind: "directory" }],
    })
    await click(control("创建"))
    expect(mocks.createProjectPath).toHaveBeenCalledWith("/repo", "src", "assets", "directory")
    expect(mocks.onPathCreated).toHaveBeenCalledWith("src/assets", "directory")
    expect(document.activeElement).toBe(row("src/assets"))
    expect(mocks.onSelect).not.toHaveBeenCalled()
  })

  it("非法名称就地提示，重名保留输入并允许改名重试", async () => {
    await click(control("新建文件"))
    for (const name of [" ", "..", ".GiT", "../outside", "a\\b"]) {
      await typeName(name)
      await press("Enter")
      expect(nameField().getAttribute("aria-invalid")).toBe("true")
    }
    expect(mocks.createProjectPath).not.toHaveBeenCalled()
    mocks.createProjectPath.mockRejectedValueOnce("已存在同名文件")
    await typeName("README.md")
    await press("Enter")
    expect(container.querySelector("[role=alert]")?.textContent).toContain("已存在同名文件")
    expect(nameField().value).toBe("README.md")
    expect(mocks.onPathCreated).not.toHaveBeenCalled()
    await typeName("README2.md")
    await press("Enter")
    expect(mocks.onPathCreated).toHaveBeenCalledWith("README2.md", "file")
  })

  it("创建进行中不重复提交，完成后只通知一次", async () => {
    let finish!: () => void
    mocks.createProjectPath.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve }))
    await click(control("新建目录"))
    await typeName("docs")
    await press("Enter")
    expect(nameField().readOnly).toBe(true)
    await press("Enter")
    expect(mocks.createProjectPath).toHaveBeenCalledOnce()
    await act(async () => finish())
    expect(mocks.onPathCreated).toHaveBeenCalledExactlyOnceWith("docs", "directory")
    expect(nameField()).toBeNull()
  })

  it("Esc 或失焦取消创建", async () => {
    await click(control("新建目录"))
    await typeName("docs")
    await press("Escape")
    expect(nameField()).toBeNull()
    await click(control("新建文件"))
    await act(async () => row("src").focus())
    expect(nameField()).toBeNull()
    expect(mocks.createProjectPath).not.toHaveBeenCalled()
  })
})

describe("重命名及系统文件管理器", () => {
  async function renameFromMenu(path: string) {
    await openContextMenu(path)
    await click(menuItem("重命名"))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  }

  it("右键重命名仅选中文件主名，不切换编辑器，失败时允许重试", async () => {
    await renameFromMenu("README.md")
    expect(mocks.onSelect).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(nameField())
    expect(nameField().value).toBe("README.md")
    expect(nameField().selectionStart).toBe(0)
    expect(nameField().selectionEnd).toBe(6)
    mocks.onRename.mockRejectedValueOnce("已存在同名项").mockResolvedValueOnce("新名称.md")
    await typeName("src")
    await press("Enter")
    expect(container.querySelector("[role=alert]")?.textContent).toContain("已存在同名项")
    expect(nameField().value).toBe("src")
    await typeName("新名称.md")
    await press("Enter")
    expect(mocks.onRename).toHaveBeenLastCalledWith("README.md", "新名称.md")
    expect(mocks.listProjectDirectory).toHaveBeenLastCalledWith("/repo", "", 200, "新名称.md")
    expect(mocks.createProjectPath).not.toHaveBeenCalled()
  })

  it("目录改名后保留展开状态并按新路径加载子项", async () => {
    await click(row("src"))
    await renameFromMenu("src")
    expect(nameField().selectionEnd).toBe(3)
    expect(row("src/main.ts")).toBeDefined()
    mocks.onRename.mockResolvedValueOnce("lib")
    mocks.listProjectDirectory.mockResolvedValueOnce({
      nodes: [{ name: "lib", path: "lib", kind: "directory" }], total: 1,
    })
    await typeName("lib")
    await press("Enter")
    expect(mocks.onRename).toHaveBeenCalledWith("src", "lib")
    expect(row("lib").getAttribute("aria-expanded")).toBe("true")
    expect(mocks.listProjectDirectory).toHaveBeenCalledWith("/repo", "lib", 200, undefined)
  })

  it("F2 进入改名，Esc 和未改名的回车不触发磁盘操作", async () => {
    for (const key of ["Escape", "Enter"]) {
      await act(async () => {
        row("README.md").dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true }))
      })
      expect(nameField().value).toBe("README.md")
      await press(key)
      expect(nameField()).toBeNull()
    }
    expect(mocks.onRename).not.toHaveBeenCalled()
  })

  it.each([
    ["MacIntel", "在 Finder 中显示", "在 Finder 中打开"],
    ["Win32", "在文件资源管理器中显示", "在文件资源管理器中打开"],
  ])("%s 的文件、目录与空白处菜单传递正确目标，不切换当前文件", async (system, reveal, open) => {
    const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue(system)
    try {
      await click(row("src"))
      await openContextMenu("src/main.ts")
      await click(menuItem(reveal))
      expect(mocks.openInFileManager).toHaveBeenCalledWith("/repo", "src/main.ts")
      await openContextMenu("src")
      await click(menuItem(open))
      expect(mocks.openInFileManager).toHaveBeenCalledWith("/repo", "src")
      await act(async () => {
        row("src").parentElement!.dispatchEvent(new MouseEvent("contextmenu", {
          bubbles: true, cancelable: true, button: 2,
        }))
      })
      await click(menuItem(open))
      expect(mocks.openInFileManager).toHaveBeenLastCalledWith("/repo", "")
      expect(mocks.onSelect).not.toHaveBeenCalled()
    } finally {
      platform.mockRestore()
    }
  })
})

it("远程树按需展开，隐藏搜索和变更操作，F2 无效", async () => {
  vi.clearAllMocks()
  await act(async () => root.render(
    <FileTree repo="remote://server/data" revision={0} active selectedPath={null}
      conflictedPaths={new Set()} onSelect={mocks.onSelect} onOpenMatch={mocks.onOpenMatch}
      onRename={mocks.onRename} onPathCreated={mocks.onPathCreated} onPathDeleted={mocks.onPathDeleted} />,
  ))
  expect(mocks.listProjectDirectory).toHaveBeenCalledTimes(1)
  expect(container.querySelector("input, [aria-label='新建文件']")).toBeNull()
  await click(row("src"))
  expect(mocks.listProjectDirectory).toHaveBeenCalledTimes(2)
  await act(async () => { row("README.md").dispatchEvent(new KeyboardEvent("keydown", {key:"F2", bubbles:true})) })
  expect(container.querySelector("input")).toBeNull()
  await openContextMenu("README.md")
  expect(menuItem("下载到本机")).toBeDefined()
  expect(document.body.textContent).not.toContain("删除文件")
  expect(mocks.searchProjectFiles).not.toHaveBeenCalled()
  expect(mocks.getProjectPathSize).not.toHaveBeenCalled()
})

it("从其他模块打开文件时展开目录并滚动到文件，重复打开也能重新定位", async () => {
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView")
  try {
    await renderTree("src/main.ts", 1)
    expect(row("src/main.ts").getAttribute("aria-current")).toBe("page")
    expect(scroll.mock.contexts).toContain(row("src/main.ts"))
    await click(row("src"))
    await renderTree("src/main.ts", 1)
    expect(row("src").getAttribute("aria-expanded")).toBe("false")
    scroll.mockClear()
    await renderTree("src/main.ts", 2)
    expect(scroll.mock.contexts).toContain(row("src/main.ts"))
  } finally {
    scroll.mockRestore()
  }
})

it("逐层请求分页外的目录和文件，定位时不聚焦父目录", async () => {
  const path = "lib/deep/file.ts"
  mocks.listProjectDirectory.mockImplementation(async (_repo, _parent, _limit, reveal) => ({
    nodes: reveal ? [{ name: reveal.split("/").pop(), path: reveal, kind: reveal === path ? "file" : "directory" }] : [],
    total: 300,
  }))
  const input = container.querySelector("input")!
  input.focus()
  await renderTree(path, 1)
  expect(row(path).getAttribute("aria-current")).toBe("page")
  expect(document.activeElement).toBe(input)
})

it("跨模块打开文件时退出搜索并显示当前文件", async () => {
  const input = container.querySelector("input")!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "readme")
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
  expect(container.querySelector('button[title="src"]')).toBeNull()
  await renderTree("src/main.ts", 1)
  expect(input.value).toBe("")
  expect(row("src/main.ts").getAttribute("aria-current")).toBe("page")
})
