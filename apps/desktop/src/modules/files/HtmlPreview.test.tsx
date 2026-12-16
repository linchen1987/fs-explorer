/** @vitest-environment happy-dom */
// @vitest-environment-options {"settings":{"handleDisabledFileLoadingAsSuccess":true}}
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ipc } from "@/lib/ipc"
import { FileContentView } from "./FileContentView"
import { isPreviewToggleShortcut, prepareHtmlPreview, toggleMessage } from "./html-preview"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

vi.mock("@/lib/ipc", () => ({ ipc: { readProjectFile: vi.fn(), readProjectTextPage: vi.fn(), htmlPreview: vi.fn() } }))
vi.mock("./CodeEditor", () => ({ CodeEditor: () => <div>编辑器</div> }))

const file = {
  path: "dist/index.html", kind: "text" as const, size: 5,
  text: "已保存", data: null, mime: null,
}
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.resetAllMocks()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

describe("HTML 静态预览", () => {
  beforeEach(() => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux")
  })

  it("大 HTML 的静态预览使用文件原文，仍过滤脚本", async () => {
    const report = {
      ...file, size: 5_605_480,
      text: "<h1>报告</h1><script>runReport()</script>",
    }
    await act(async () => root.render(
      <FileContentView repo="/repo" file={report} text={report.text} mode="preview" />,
    ))
    const source = container.querySelector("iframe")!.getAttribute("srcdoc")
    expect(source).toContain("<h1>报告</h1>")
    expect(source).not.toContain("runReport")
    expect(container.textContent).not.toContain("编辑器")
  })

  it("沙箱禁止直接访问窗口时仍可预览草稿，仅响应当前 iframe 的快捷键消息", async () => {
    const onToggleMode = vi.fn()
    const sender = new Proxy({} as Window, {
      get(_target, name) {
        if (name === "addEventListener" || name === "removeEventListener") {
          throw new DOMException("Sandbox access violation", "SecurityError")
        }
      },
    })
    vi.spyOn(HTMLIFrameElement.prototype, "contentWindow", "get").mockReturnValue(sender)
    const render = (mode: "code" | "preview") => act(async () => root.render(
      <FileContentView
        repo="/repo" file={file} text="<h1>草稿</h1>" mode={mode} onToggleMode={onToggleMode}
      />,
    ))
    await render("code")
    await render("preview")
    const frame = container.querySelector("iframe")!
    expect(frame.title).toBe("HTML 预览")
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts")
    expect(frame.getAttribute("srcdoc")).toContain("<h1>草稿</h1>")
    function send(source: Window, data: string) {
      window.dispatchEvent(new MessageEvent("message", { source, data }))
    }
    send(window, toggleMessage)
    send(sender, "unrelated")
    expect(onToggleMode).not.toHaveBeenCalled()
    send(sender, toggleMessage)
    expect(onToggleMode).toHaveBeenCalledTimes(1)
    await render("code")
    expect(container.textContent).toContain("编辑器")
    expect(container.querySelector("iframe")).toBeNull()
    send(sender, toggleMessage)
    expect(onToggleMode).toHaveBeenCalledTimes(1)
  })

  it("从构建目录读取样式和图片，忽略缺失资源、远程资源与页面脚本", async () => {
    const read = vi.mocked(ipc.readProjectFile)
    read.mockResolvedValueOnce({ ...file, text: "body{color:red}" })
      .mockResolvedValueOnce({ ...file, kind: "image", text: null, data: "AA==", mime: "image/webp" })
      .mockRejectedValueOnce(new Error("not found"))
    const html = await prepareHtmlPreview("/repo", file.path, `
      <link rel="stylesheet" href="/_astro/app.css">
      <script src="/app.js"></script><script>window.example = 1</script>
      <meta http-equiv="refresh" content="0;url=/">
      <h1>首页</h1>
      <img src="./assets/a.webp?v=1" srcset="/other.webp 2x">
      <img src="/assets/a.webp"><img src="missing.png">
      <img src="https://example.org/img.png"><img src="../../outside.png">
    `, new AbortController().signal)
    expect(read.mock.calls).toEqual([
      ["/repo", "dist/_astro/app.css"],
      ["/repo", "dist/assets/a.webp"],
      ["/repo", "dist/missing.png"],
    ])
    expect(html).toContain("data:text/css")
    expect(html.match(/data:image\/webp;base64,AA==/g)).toHaveLength(2)
    expect(html).toContain("<h1>首页</h1>")
    expect(html).not.toMatch(/srcset|example|app\.js|refresh/)
    const doc = new DOMParser().parseFromString(html, "text/html")
    const scripts = doc.querySelectorAll("script")
    expect(scripts).toHaveLength(1)
    expect(scripts[0].textContent).toContain(toggleMessage)
    const nonce = scripts[0].getAttribute("nonce")
    expect(nonce).toBeTruthy()
    expect(doc.head.firstElementChild?.getAttribute("content")).toContain(`script-src 'nonce-${nonce}'`)
  })

  it("识别 ⌘/Ctrl+Shift+V，保留普通粘贴", () => {
    expect(isPreviewToggleShortcut(new KeyboardEvent("keydown", { key: "V", metaKey: true, shiftKey: true }))).toBe(true)
    expect(isPreviewToggleShortcut(new KeyboardEvent("keydown", { key: "v", ctrlKey: true, shiftKey: true }))).toBe(true)
    expect(isPreviewToggleShortcut(new KeyboardEvent("keydown", { key: "v", metaKey: true }))).toBe(false)
  })
})

describe("macOS 独立 HTML 预览", () => {
  const preview = vi.mocked(ipc.htmlPreview)
  const onToggleMode = vi.fn()

  beforeEach(() => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel")
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 60, 600, 400))
    preview.mockResolvedValue()
  })

  function render(mode: "code" | "preview", text = "草稿", path = file.path) {
    return act(async () => root.render(
      <FileContentView repo="/repo" file={{ ...file, path }} text={text} mode={mode} onToggleMode={onToggleMode} />,
    ))
  }

  it("大 HTML 只在点击预览后从磁盘打开，不传空草稿或加载编辑器", async () => {
    const report = {
      ...file, kind: "confirm" as const, path: ".tmp/artifacts/report.html", size: 60 * 1024 * 1024, text: null,
    }
    const show = (mode: "code" | "preview") => root.render(
      <FileContentView repo="/repo" file={report} text="" mode={mode} onToggleMode={() => show("preview")} />,
    )
    await act(async () => show("code"))
    expect(preview).not.toHaveBeenCalled()
    expect(container.textContent).toContain("大文件模式")
    expect(container.textContent).not.toContain("编辑器")
    await act(async () => container.querySelector("button")!.click())
    expect(preview).toHaveBeenCalledWith(expect.any(String), {
      action: "open", repo: "/repo", path: report.path, text: null,
    })
    expect(container.textContent).not.toContain("编辑器")
    await act(async () => show("code"))
    expect(container.textContent).not.toContain("编辑器")
    expect(preview.mock.calls.some(([, req]) => req.action === "update")).toBe(false)
  })

  it("可编辑报告在磁盘内容和未保存的草稿之间切换", async () => {
    const report = { ...file, size: 5_605_480 }
    const show = (dirty: boolean) => act(async () => root.render(
      <FileContentView repo="/repo" file={report} dirty={dirty} text={dirty ? "修改" : "原文"} mode="preview" />,
    ))
    await show(false)
    const id = preview.mock.calls[0][0]
    expect(preview).toHaveBeenCalledWith(id, { action: "open", repo: "/repo", path: report.path, text: null })
    await show(true)
    expect(preview).toHaveBeenCalledWith(id, { action: "update", text: "修改" })
    await show(false)
    expect(preview).toHaveBeenCalledWith(id, { action: "update", text: null })
  })

  it("超过 100 MiB 可按页查看源码，网页预览仍直接读取磁盘", async () => {
    const report = { ...file, kind: "paged" as const, size: 101 * 1024 * 1024, text: null }
    const read = vi.mocked(ipc.readProjectTextPage)
    read.mockResolvedValueOnce({ text: "第一页", pageCount: 404 })
      .mockResolvedValueOnce({ text: "第二页", pageCount: 404 })
    const show = (mode: "code" | "preview") => act(async () => root.render(
      <FileContentView repo="/repo" file={report} text="" mode={mode} />,
    ))
    await show("code")
    expect(container.textContent).toContain("第一页")
    expect(read).toHaveBeenCalledWith("/repo", report.path, 0)
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="下一页"]')!.click())
    expect(container.textContent).toContain("第二页")
    expect(read).toHaveBeenCalledWith("/repo", report.path, 1)
    expect(container.textContent).not.toContain("编辑器")
    await show("preview")
    expect(preview).toHaveBeenCalledWith(expect.any(String), {
      action: "open", repo: "/repo", path: report.path, text: null,
    })
  })

  it("按需启动，切回代码仅隐藏，重新预览时更新草稿，换文件结束会话", async () => {
    await render("code")
    expect(preview).not.toHaveBeenCalled()
    await render("preview")
    expect(container.querySelector("iframe")).toBeNull()
    const id = preview.mock.calls[0][0]
    expect(preview).toHaveBeenCalledWith(id, { action: "open", repo: "/repo", path: file.path, text: "草稿" })
    expect(preview).toHaveBeenCalledWith(id, {
      action: "layout", bounds: { x: 40, y: 60, width: 600, height: 400, viewport: window.innerWidth },
    })
    await render("code", "新草稿")
    expect(preview).toHaveBeenLastCalledWith(id, { action: "layout", bounds: null })
    await render("preview", "新草稿")
    expect(preview).toHaveBeenCalledWith(id, { action: "update", text: "新草稿" })
    expect(preview.mock.calls.filter(([, req]) => req.action === "open")).toHaveLength(1)
    expect(preview).not.toHaveBeenCalledWith(id, { action: "close" })
    await render("code", "其他", "other.html")
    expect(preview).toHaveBeenCalledWith(id, { action: "close" })
  })

  it("只接收当前会话的导航和按键，支持主动结束", async () => {
    await render("preview")
    const id = preview.mock.calls[0][0]
    function notify(session: string, action: string) {
      act(() => {
        window.dispatchEvent(new CustomEvent("fs-explorer:preview", {
          detail: { id: session, action, local: true, location: "/docs/", back: true, forward: false },
        }))
      })
    }
    notify("old", "code")
    expect(onToggleMode).not.toHaveBeenCalled()
    notify(id, "ready")
    expect(container.textContent).toContain("dist/docs/")
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="网页后退"]')!.click())
    expect(preview).toHaveBeenLastCalledWith(id, { action: "back" })
    notify(id, "code")
    expect(onToggleMode).toHaveBeenCalledOnce()
    onToggleMode.mockImplementation(() => { void root.render(<div />) })
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="结束预览"]')!.click())
    expect(preview).toHaveBeenCalledWith(id, { action: "close" })
  })

  it("打开失败时可用刷新重试", async () => {
    preview.mockRejectedValueOnce(new Error("项目已关闭"))
    await render("preview")
    expect(container.textContent).toContain("项目已关闭")
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="刷新网页"]')!.click())
    expect(preview.mock.calls.filter(([, req]) => req.action === "open")).toHaveLength(2)
    expect(container.textContent).not.toContain("项目已关闭")
  })
})
