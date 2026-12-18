import { useEffect, useRef } from "react"
import type { ProjectFileContent } from "@fs-explorer/core"
import { useTheme } from "next-themes"
import type { FileRevealLocation } from "./file-location"
import { languageForPath, monaco, monacoTheme } from "./monaco"

/** 仅在预览或保存时取出全文。撤销时 Monaco 会恢复对应的版本号。 */
export interface EditorDraft {
  version: number
  read: () => string
}

interface CodeEditorProps {
  /** 仅重新从磁盘载入时变化，切换预览、保存和输入不替换此对象。 */
  source?: ProjectFileContent
  large?: boolean
  wordWrap?: boolean
  path: string
  value: string
  readOnly?: boolean
  revealLocation?: FileRevealLocation | null
  onChange?: (draft: EditorDraft) => void
}

/** VS Code 编辑器内核的薄 React 封装；实例只持有当前文件的 model。 */
export function CodeEditor({
  path,
  source,
  large = false,
  wordWrap = false,
  value,
  readOnly = false,
  revealLocation = null,
  onChange,
}: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const onChangeRef = useRef(onChange)
  const initialVersion = useRef(0)
  const applyingValueRef = useRef(false)
  const loadedValue = useRef<string | null>(value)
  const { resolvedTheme } = useTheme()
  const dark = resolvedTheme === "dark"
  const modelPath = source?.path ?? path
  onChangeRef.current = onChange

  useEffect(() => {
    if (!hostRef.current) return
    const editor = monaco.editor.create(hostRef.current, {
      value,
      language: large ? "plaintext" : languageForPath(path),
      largeFileOptimizations: true,
      folding: !large,
      links: !large,
      wordBasedSuggestions: large ? "off" : "currentDocument",
      wordWrap: wordWrap ? "on" : "off",
      theme: monacoTheme(dark),
      readOnly,
      domReadOnly: readOnly,
      readOnlyMessage: { value: "此视图仅用于查看文件内容" },
      ariaLabel: readOnly ? "文件内容" : "编辑文件",
      // WebKit 会在 IME 组合输入时自动滚动 textarea；使用短文本避免与 Monaco 相互拉扯。
      // https://github.com/microsoft/monaco-editor/issues/4796
      accessibilitySupport: "off",
      automaticLayout: true,
      fixedOverflowWidgets: true,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
      fontSize: 13,
      lineHeight: 22,
      padding: { top: 16, bottom: 16 },
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      minimap: { enabled: !large },
      bracketPairColorization: { enabled: !large },
      guides: { bracketPairs: large ? false : "active" },
    })
    editorRef.current = editor
    const model = editor.getModel()
    initialVersion.current = model?.getAlternativeVersionId() ?? 0
    loadedValue.current = value
    const changeSubscription = editor.onDidChangeModelContent(() => {
      if (!model || applyingValueRef.current) return
      loadedValue.current = null
      const version = model.getAlternativeVersionId()
      onChangeRef.current?.({
        version: version === initialVersion.current ? 0 : version,
        read: () => model.getValue(undefined, true),
      })
    })

    return () => {
      changeSubscription.dispose()
      if (editorRef.current === editor) editorRef.current = null
      editor.dispose()
      model?.dispose()
    }
    // 内容和显示选项由下方 Effect 增量同步，避免重建导致撤销栈丢失。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelPath, large])

  useEffect(() => {
    if (large) return
    const model = editorRef.current?.getModel()
    const language = languageForPath(path)
    if (model && model.getLanguageId() !== language) monaco.editor.setModelLanguage(model, language)
  }, [path, large])

  useEffect(() => {
    editorRef.current?.updateOptions({
      wordWrap: wordWrap ? "on" : "off",
      readOnly,
      domReadOnly: readOnly,
      ariaLabel: readOnly ? "文件内容" : "编辑文件",
    })
  }, [readOnly, wordWrap])

  useEffect(() => {
    monaco.editor.setTheme(monacoTheme(dark))
  }, [dark])

  useEffect(() => {
    const model = editorRef.current?.getModel()
    if (!model || loadedValue.current === value) return
    applyingValueRef.current = true
    try {
      model.setValue(value)
      loadedValue.current = value
      initialVersion.current = model.getAlternativeVersionId()
    } finally {
      applyingValueRef.current = false
    }
  }, [value, source])

  useEffect(() => {
    const editor = editorRef.current
    const model = editor?.getModel()
    if (!editor || !model || !revealLocation || revealLocation.path !== path) return
    const lineNumber = Math.max(1, Math.min(revealLocation.lineNumber, model.getLineCount()))
    const maxColumn = model.getLineMaxColumn(lineNumber)
    const column = Math.max(1, Math.min(revealLocation.column, maxColumn))
    const endColumn = Math.max(column, Math.min(revealLocation.endColumn, maxColumn))
    const range = {
      startLineNumber: lineNumber,
      startColumn: column,
      endLineNumber: lineNumber,
      endColumn,
    }
    editor.setSelection(range)
    editor.revealRangeInCenter(range)
    editor.focus()
  }, [path, revealLocation])

  return <div ref={hostRef} className="h-full min-h-0 overflow-hidden bg-background" />
}
