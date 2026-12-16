import { useState } from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { CenterHint } from "@/components/CenterHint"
import { Button } from "@/components/ui/button"
import { useAsync } from "@/lib/async"
import { useRefreshListener } from "@/lib/events"
import { ipc } from "@/lib/ipc"

export function PagedText({ repo, path }: { repo: string; path: string }) {
  const [page, setPage] = useState(0)
  const { data, error, loading, reload } = useAsync(
    () => ipc.readProjectTextPage(repo, path, page),
    [repo, path, page],
  )
  useRefreshListener(reload)

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3 text-xs text-muted-foreground">
        <span className="mr-auto">超过 100 MiB · 分页只读</span>
        <Button size="icon-sm" variant="ghost" aria-label="上一页" disabled={loading || !page} onClick={() => setPage(page - 1)}>
          <ChevronLeft />
        </Button>
        <form className="flex items-center gap-1 tabular-nums" onSubmit={(event) => {
          event.preventDefault()
          const target = Number(new FormData(event.currentTarget).get("page"))
          if (data && Number.isInteger(target) && target >= 1 && target <= data.pageCount) setPage(target - 1)
        }}>
          <input key={page} name="page" aria-label="跳转到页码" type="number" min={1} max={data?.pageCount}
            defaultValue={page + 1} disabled={loading} className="w-20 rounded border bg-background px-2 py-1 text-right" />
          / {data?.pageCount ?? "…"}
        </form>
        <Button size="icon-sm" variant="ghost" aria-label="下一页" disabled={loading || !data || page + 1 >= data.pageCount} onClick={() => setPage(page + 1)}>
          <ChevronRight />
        </Button>
      </div>
      {error ? <CenterHint title="无法读取此页" desc={error} /> : loading || !data
        ? <CenterHint title="正在加载此页…" />
        : <pre key={page} className="min-h-0 flex-1 overflow-auto p-4 font-mono text-[13px] leading-[22px] break-all whitespace-pre-wrap select-text">{data.text}</pre>}
    </div>
  )
}
