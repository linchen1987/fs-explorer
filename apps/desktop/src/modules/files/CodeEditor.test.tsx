/** @vitest-environment happy-dom */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { CodeEditor } from "./CodeEditor"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const mocks = vi.hoisted(() => {
  const model = {
    getValue: vi.fn(() => "first\nsecond match\n"),
    setValue: vi.fn(),
    dispose: vi.fn(),
    getLineCount: vi.fn(() => 2),
    getLineMaxColumn: vi.fn(() => 80),
  }
  const editor = {
    getModel: vi.fn(() => model),
    onDidChangeModelContent: vi.fn(() => ({ dispose: vi.fn() })),
    updateOptions: vi.fn(),
    setSelection: vi.fn(),
    revealRangeInCenter: vi.fn(),
    focus: vi.fn(),
    dispose: vi.fn(),
  }
  return { model, editor, create: vi.fn(() => editor), setTheme: vi.fn() }
})

vi.mock("./monaco", () => ({
  monaco: { editor: { create: mocks.create, setTheme: mocks.setTheme } },
  languageForPath: () => "typescript",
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
})
