import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { errText } from "@/lib/async"
import { ipc } from "@/lib/ipc"

/** 仅在用户主动操作时读取修改时间，并在项目或文件版本变化后丢弃旧结果。 */
export function useFileMtimes(repo: string, revision: number) {
  const [mtimes, setMtimes] = useState<ReadonlyMap<string, number>>(new Map())
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set())
  const generation = useRef(0)
  const requests = useRef(new Map<string, symbol>())

  useEffect(() => {
    generation.current += 1
    requests.current.clear()
    setMtimes(new Map())
    setPending(new Set())

    return () => {
      generation.current += 1
      requests.current.clear()
    }
  }, [repo, revision])

  const showMtime = useCallback(async (path: string) => {
    if (requests.current.has(path)) return

    const currentGeneration = generation.current
    const token = Symbol(path)
    requests.current.set(path, token)
    setPending((current) => new Set(current).add(path))

    try {
      const result = await ipc.getProjectPathMtime(repo, path)
      if (generation.current !== currentGeneration) return
      setMtimes((current) => new Map(current).set(result.path, result.mtime))
    } catch (error) {
      if (generation.current === currentGeneration) {
        toast.error("修改时间读取失败", {
          description: `${path || "项目根目录"}：${errText(error)}`,
        })
      }
    } finally {
      if (requests.current.get(path) === token) {
        requests.current.delete(path)
        if (generation.current === currentGeneration) {
          setPending((current) => {
            const next = new Set(current)
            next.delete(path)
            return next
          })
        }
      }
    }
  }, [repo])

  const isReadingMtime = useCallback((path: string) => pending.has(path), [pending])

  return { mtimes, showMtime, isReadingMtime }
}
