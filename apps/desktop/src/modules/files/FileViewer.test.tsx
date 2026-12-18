import type { ComponentProps } from "react"
import { renderToString } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { FileViewer } from "./FileViewer"

const file: NonNullable<ComponentProps<typeof FileViewer>["file"]> = {
  path: "README.md",
  size: 8,
  kind: "text",
  text: "# Title\n",
  data: null,
  mime: null,
}

function renderViewer(overrides: Partial<ComponentProps<typeof FileViewer>> = {}) {
  return renderToString(
    <FileViewer
      repo="/repo"
      selectedPath="README.md"
      conflicted={false}
      file={file}
      loading={false}
      error={null}
      text="# Title\n"
      dirty={false}
      saving={false}
      mode="preview"
      onModeChange={() => {}}
      onChange={() => {}}
      onOpenFile={() => {}}
      canGoBack={false}
      canGoForward={false}
      onBack={() => {}}
      onForward={() => {}}
      {...overrides}
    />,
  )
}

describe("FileViewer editing model", () => {
  it("Markdown 保留预览和代码页签，不显示保存/编辑/取消按钮", () => {
    const html = renderViewer()
    expect(html).toContain("代码")
    expect(html).toContain("预览")
    expect(html).not.toContain("自动换行")
    expect(html).not.toContain("正在加载编辑器")
    expect(html).not.toContain("保存</button>")
    expect(html).not.toContain("编辑</button>")
    expect(html).not.toContain("取消</button>")
  })

  it("大文件模式下的 Markdown 默认不折行，仍可手动开启", () => {
    const html = renderViewer({ file: { ...file, size: 20 * 1024 * 1024 + 1 }, mode: "code" })
    expect(html).toContain('aria-label="自动换行"')
    expect(html).toContain('aria-pressed="false"')
  })

  it("普通文本直接提供编辑器，不显示保存按钮", () => {
    const sourceFile = { ...file, path: "main.ts", text: "const value = 1\n" }
    const html = renderViewer({
      file: sourceFile,
      selectedPath: "main.ts",
      text: sourceFile.text,
      mode: "code",
    })
    expect(html).toContain("正在加载编辑器")
    expect(html).not.toContain("保存</button>")
    expect(html).not.toContain("编辑</button>")
    expect(html).not.toContain("取消</button>")
  })

  it("HTML 默认显示代码页签，同时支持预览页签", () => {
    const sourceFile = { ...file, path: "index.html", text: "<h1>Hello</h1>\n" }
    const html = renderViewer({
      file: sourceFile,
      selectedPath: "index.html",
      text: sourceFile.text,
      mode: "code",
    })
    expect(html).toContain("代码")
    expect(html).toContain("预览")
    expect(html).toContain("正在加载编辑器")
  })

  it("5 MiB 报告可直接编辑，超过 20 MiB 提示大文件模式", () => {
    const report = { ...file, path: "report.html", size: 5_605_480 }
    const html = renderViewer({ file: report, selectedPath: report.path, mode: "code" })
    expect(html).toContain("正在加载编辑器")
    expect(html).toContain("预览")
    expect(html).not.toContain("大文件模式")
    const large = renderViewer({ file: { ...report, size: 20 * 1024 * 1024 + 1 }, mode: "code" })
    expect(large).toContain("大文件模式")
    expect(large).toContain("正在加载编辑器")
  })

  it("未确认前不加载大文件编辑器", () => {
    const report = { ...file, path: "report.txt", kind: "confirm" as const, size: 60 * 1024 * 1024, text: null }
    const html = renderViewer({ file: report, selectedPath: report.path, text: "", mode: "code", onConfirm: () => {} })
    expect(html).toContain("确认打开")
    expect(html).not.toContain("正在加载编辑器")
  })
})
