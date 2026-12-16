import { useEffect, useId, useRef, useState } from "react"
import { Check, Folder, LoaderCircle, X } from "lucide-react"
import type { FileTreeNode } from "@fs-explorer/core"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { FileTypeIcon } from "./FileTypeIcon"

export interface NameTarget {
  parent: string
  kind: FileTreeNode["kind"]
  original?: FileTreeNode
  saving?: boolean
  error?: string
}

interface PathNameInputProps {
  target: NameTarget
  depth: number
  onSubmit: (name: string) => void
  onCancel: () => void
}

function validateName(name: string) {
  if (!name.trim() || name === "." || name === "..") return "请输入有效的名称"
  if (name.includes("/") || name.includes("\\")) return "名称不能包含 / 或 \\"
  if (name.toLowerCase() === ".git") return "不能使用 .git 作为名称"
}

export function PathNameInput({ target, depth, onSubmit, onCancel }: PathNameInputProps) {
  const [name, setName] = useState(target.original?.name ?? "")
  const [error, setError] = useState<string>()
  const input = useRef<HTMLInputElement>(null)
  const errorId = useId()
  const directory = target.kind === "directory"
  const label = directory ? "目录名" : "文件名"
  const action = target.original ? "重命名" : "创建"

  useEffect(() => {
    if (target.error) setError(target.error)
    input.current?.focus()
    input.current?.scrollIntoView?.({ block: "nearest" })
  }, [target])

  useEffect(() => {
    if (!target.original) return
    const { name } = target.original
    const dot = name.lastIndexOf(".")
    input.current?.setSelectionRange(0, !directory && dot > 0 ? dot : name.length)
  }, [target.original, directory])

  function submit() {
    if (target.saving) return
    if (name === target.original?.name) return onCancel()
    const message = validateName(name)
    if (message) {
      setError(message)
      input.current?.focus()
      return
    }
    onSubmit(name)
  }

  return (
    <div
      className="bg-accent/50 py-1 pr-1"
      style={{ paddingLeft: `min(${8 + depth * 14}px, 30%)` }}
      onBlur={(event) => {
        if (!target.saving && !event.currentTarget.contains(event.relatedTarget)) onCancel()
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
        if (event.key === "Escape" && !target.saving) {
          event.preventDefault()
          event.stopPropagation()
          onCancel()
        }
      }}
      onContextMenu={(event) => event.stopPropagation()}
      onCopy={(event) => event.stopPropagation()}
    >
      <div className="flex items-center gap-0.5">
        <span className="mr-1.5 shrink-0 text-muted-foreground @max-[190px]/pane:hidden">
          {directory ? <Folder className="size-3.5" /> : <FileTypeIcon path={name} />}
        </span>
        <Input
          ref={input}
          className="h-7 flex-1 rounded-sm px-1.5 focus-visible:ring-1"
          aria-label={label}
          aria-invalid={!!error}
          aria-describedby={error ? errorId : undefined}
          placeholder={label}
          readOnly={target.saving}
          value={name}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => { setName(event.target.value); setError(undefined) }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
            event.preventDefault()
            if (!event.repeat) submit()
          }}
        />
        {target.saving ? <LoaderCircle className="mx-1.5 size-4 animate-spin" aria-label={`正在${action}`} /> : (
          <>
            <Button variant="ghost" size="icon-xs" title={`${action} (Enter)`} aria-label={action}
              onMouseDown={(event) => event.preventDefault()} onClick={submit}>
              <Check />
            </Button>
            <Button variant="ghost" size="icon-xs" title="取消 (Esc)" aria-label="取消"
              onMouseDown={(event) => event.preventDefault()} onClick={onCancel}>
              <X />
            </Button>
          </>
        )}
      </div>
      {error && <p id={errorId} role="alert" className="mt-1 break-all text-xs text-destructive">{error}</p>}
    </div>
  )
}
