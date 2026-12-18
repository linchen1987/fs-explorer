/** @vitest-environment happy-dom */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { CodeEditor } from "./CodeEditor"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const mocks = vi.hoisted(() => {
  const model = {
    getLanguageId: vi.fn(() => "typescript"),
    getAlternativeVersionId: vi.fn(() => 1),
    getValue: vi.fn(() => "first\nsecond match\n"),
    setValue: vi.fn(),
    dispose: vi.fn(),
    getLineCount: vi.fn(() => 2),
    getLineMaxColumn: vi.fn(() => 80),
  }
  const editor = {
    getModel: vi.fn(() => model),
    onDidChangeModelContent: vi.fn((_listener: () => void) => ({ dispose: vi.fn() })),
    updateOptions: vi.fn(),
    setSelection: vi.fn(),
    revealRangeInCenter: vi.fn(),
    focus: vi.fn(),
    dispose: vi.fn(),
  }
  return { model, editor, setModelLanguage: vi.fn(), create: vi.fn(() => editor), setTheme: vi.fn() }
})

vi.mock("./monaco", () => ({
  monaco: { editor: { setModelLanguage: mocks.setModelLanguage, create: mocks.create, setTheme: mocks.setTheme } },
  languageForPath: (path: string) => path.endsWith(".js") ? "javascript" : "typescript",
  monacoTheme: () => "test-theme",
}))

vi.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: "light" }) }))

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  vi.clearAllMocks()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(
    <CodeEditor
      path="src/main.ts"
      value="first\nsecond match\n"
      revealLocation={{
        path: "src/main.ts",
        lineNumber: 2,
        column: 8,
        endColumn: 13,
        requestId: 1,
      }}
    />,
  ))
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe("CodeEditor 搜索结果定位", () => {
  it("选中匹配范围并在编辑器中居中显示", () => {
    const range = {
      startLineNumber: 2,
      startColumn: 8,
      endLineNumber: 2,
      endColumn: 13,
    }
    expect(mocks.editor.setSelection).toHaveBeenCalledWith(range)
    expect(mocks.editor.revealRangeInCenter).toHaveBeenCalledWith(range)
    expect(mocks.editor.focus).toHaveBeenCalled()
  })

  it("同一文件的新匹配请求会重新定位", async () => {
    await act(async () => root.render(
      <CodeEditor
        path="src/main.ts"
        value="first\nsecond match\n"
        revealLocation={{
          path: "src/main.ts",
          lineNumber: 1,
          column: 2,
          endColumn: 6,
          requestId: 2,
        }}
      />,
    ))
    expect(mocks.editor.setSelection).toHaveBeenLastCalledWith({
      startLineNumber: 1,
      startColumn: 2,
      endLineNumber: 1,
      endColumn: 6,
    })
  })

  it("大文件关闭高开销功能，输入和撤销不读取全文", async () => {
    const change = vi.fn()
    await act(async () => root.render(
      <CodeEditor path="big.json" value="原文" large onChange={change} />,
    ))
    expect(mocks.create).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
      language: "plaintext", minimap: { enabled: false }, folding: false, largeFileOptimizations: true,
    }))
    const notify = mocks.editor.onDidChangeModelContent.mock.calls.at(-1)![0]
    mocks.model.getAlternativeVersionId.mockReturnValueOnce(2)
    notify()
    expect(change.mock.calls[0][0].version).toBe(2)
    notify()
    expect(change.mock.calls[1][0].version).toBe(0)
    expect(mocks.model.getValue).not.toHaveBeenCalled()
    change.mock.calls[1][0].read()
    expect(mocks.model.getValue).toHaveBeenCalledOnce()
  })
})

it("切换自动换行只更新显示选项，保留编辑器和草稿", async () => {
  const change = vi.fn()
  const show = (wordWrap: boolean) => act(async () => root.render(
    <CodeEditor path="notes.md" value="原文" wordWrap={wordWrap} onChange={change} />,
  ))
  await show(true)
  expect(mocks.create).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ wordWrap: "on" }))
  expect(mocks.create).not.toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ wordWrapOverride1: "off" }))
  vi.clearAllMocks()
  await show(false)
  expect(mocks.editor.updateOptions).toHaveBeenLastCalledWith(expect.objectContaining({ wordWrap: "off" }))
  await show(true)
  expect(mocks.editor.updateOptions).toHaveBeenLastCalledWith(expect.objectContaining({ wordWrap: "on" }))
  expect(mocks.create).not.toHaveBeenCalled()
  expect(mocks.model.setValue).not.toHaveBeenCalled()
  expect(change).not.toHaveBeenCalled()
})

it("重命名只更新语言，不重建模型或覆盖正在编辑的文本", async () => {
  const source = { path: "src/main.ts", size: 3, kind: "text" as const, text: "abc", data: null, mime: null }
  await act(async () => root.render(<CodeEditor path={source.path} source={source} value="abc" />))
  const notify = mocks.editor.onDidChangeModelContent.mock.calls.at(-1)![0]
  notify()
  vi.clearAllMocks()
  await act(async () => root.render(<CodeEditor path="lib/index.js" source={source} value="abc" />))
  expect(mocks.setModelLanguage).toHaveBeenCalledWith(mocks.model, "javascript")
  expect(mocks.create).not.toHaveBeenCalled()
  expect(mocks.model.dispose).not.toHaveBeenCalled()
  expect(mocks.model.setValue).not.toHaveBeenCalled()
})
