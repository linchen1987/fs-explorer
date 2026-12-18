import { renderToString } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TooltipProvider } from "@/components/ui/tooltip"
import { DEFAULT_EXCLUDED_NAMES } from "@/modules/files/search-config"
import type { SettingsSection } from "@/stores/settings"
import { SettingsPage } from "./SettingsPage"

const mocks = vi.hoisted(() => ({
  section: "general" as SettingsSection,
  gitVersion: "git version 2.51.0" as string | null,
  gitVersionError: null as string | null,
  gitVersionLoading: false,
}))

vi.mock("@/stores/settings", () => ({
  useSettingsStore: (selector: (state: unknown) => unknown) => selector({
    section: mocks.section,
    setSection: vi.fn(),
    closeSettings: vi.fn(),
  }),
}))

vi.mock("@/stores/projects", () => ({
  useProjectsStore: (selector: (state: unknown) => unknown) => selector({
    gitVersion: mocks.gitVersion,
    gitVersionError: mocks.gitVersionError,
    gitVersionLoading: mocks.gitVersionLoading,
    refreshGitVersion: vi.fn(),
  }),
}))

function renderSection(section: SettingsSection) {
  mocks.section = section
  return renderToString(
    <TooltipProvider>
      <SettingsPage />
    </TooltipProvider>,
  ).replaceAll("<!-- -->", "")
}

beforeEach(() => {
  mocks.gitVersion = "git version 2.51.0"
  mocks.gitVersionError = null
  mocks.gitVersionLoading = false
})

afterEach(() => {
  mocks.section = "general"
})

describe("设置页", () => {
  it("展示全局搜索的默认排除和结果上限", () => {
    const html = renderSection("search")

    expect(html).toContain("全局搜索")
    expect(html).toContain(".gitignore")
    expect(html).toContain("最多 200 个结果")
    expect(html).toContain("最多 500 个匹配")
    for (const name of DEFAULT_EXCLUDED_NAMES) {
      expect(html).toContain(`>${name}</code>`)
    }
  })

  it("展示工作台与文件编辑快捷键", () => {
    const html = renderSection("shortcuts")

    for (const label of [
      "收起或展开项目栏",
      "收起或展开当前模块侧栏",
      "切换模块",
      "搜索并切换项目",
      "按列表顺序切换项目",
      "打开设置",
      "搜索文件名或路径",
      "全局搜索文件内容",
      "显示或隐藏终端",
      "保存当前文本文件",
      "切换代码与预览",
      "切换自动换行",
      "复制所选文件路径",
    ]) {
      expect(html).toContain(label)
    }
    expect(html).toContain("⌘")
    expect(html).toContain("Ctrl")
  })

  it("在关于页展示应用和 Git 版本", () => {
    const html = renderSection("about")

    expect(html).toContain("关于 FS Explorer")
    expect(html).toContain("0.1.0")
    expect(html).toContain("git version 2.51.0")
    expect(html).toContain('aria-label="重新检测 Git"')
    expect(html).not.toContain(">重新检测<")
    expect(html).not.toContain("重启应用")
  })
})
