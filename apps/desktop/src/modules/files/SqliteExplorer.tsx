import { useEffect, useMemo, useState } from "react"
import { Database, RefreshCw } from "lucide-react"
import { ipc } from "@/lib/ipc"
import { errText } from "@/lib/async"
import { CenterHint } from "@/components/CenterHint"
import { Button } from "@/components/ui/button"

export function isSqlitePath(path: string) {
  return /\.(sqlite|sqlite3|db)$/i.test(path)
}

export function SqliteExplorer({ repo, path }: { repo: string; path: string }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof ipc.readSqlite>> | null>(null)
  const [table, setTable] = useState<string | undefined>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  async function load(nextTable = table) {
    setLoading(true)
    setError(null)
    try {
      const result = await ipc.readSqlite(repo, path, nextTable)
      setData(result)
      if (!nextTable && result.tables[0]) setTable(result.tables[0].name)
    } catch (reason) {
      setError(errText(reason))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load(undefined) }, [repo, path])
  useEffect(() => {
    if (table && data && data.table !== table) void load(table)
  }, [table])

  const columns = useMemo(() => data?.columns.length ? data.columns : Object.keys(data?.rows[0] ?? {}), [data])
  if (loading && !data) return <CenterHint icon={Database} title="正在读取 SQLite" desc="正在加载表结构…" />
  if (error && !data) return <CenterHint icon={Database} title="无法打开 SQLite 文件" desc={error} />
  if (!data) return null
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b bg-card/20 px-4 py-2">
        <Database className="size-4 text-muted-foreground" />
        <span className="text-sm font-medium">SQLite Explorer</span>
        <select
          aria-label="选择数据表"
          className="h-8 min-w-40 rounded-md border bg-background px-2 text-sm"
          value={table ?? ""}
          onChange={(event) => setTable(event.target.value || undefined)}
        >
          {data.tables.length === 0 && <option value="">没有用户表</option>}
          {data.tables.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
        </select>
        <Button variant="ghost" size="icon-sm" title="刷新" aria-label="刷新" onClick={() => void load(table)} disabled={loading}><RefreshCw className={loading ? "animate-spin" : ""} /></Button>
        <span className="ml-auto text-xs text-muted-foreground">{data.total} 行（最多显示 200 行）</span>
      </div>
      {error && <div className="border-b px-4 py-2 text-sm text-destructive">{error}</div>}
      {data.tables.length === 0 ? <CenterHint icon={Database} title="没有用户表" desc="此数据库中没有可浏览的表。" /> : (
        <div className="min-h-0 flex-1 overflow-auto">
          <table className="w-full min-w-max border-collapse text-sm">
            <thead className="sticky top-0 z-10 bg-muted/95"><tr>{columns.map((column) => <th key={column} className="border-b px-3 py-2 text-left font-medium">{column}</th>)}</tr></thead>
            <tbody>{data.rows.map((row, index) => <tr key={index} className="odd:bg-muted/20">{columns.map((column) => <td key={column} className="max-w-96 border-b px-3 py-2 align-top whitespace-pre-wrap break-words">{formatValue(row[column])}</td>)}</tr>)}</tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function formatValue(value: unknown) {
  if (value === null || value === undefined) return <span className="text-muted-foreground italic">NULL</span>
  if (typeof value === "object") return JSON.stringify(value)
  return String(value)
}
