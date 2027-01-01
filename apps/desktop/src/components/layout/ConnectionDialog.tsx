import { useState } from "react"
import { ArrowUp, Folder, FolderOpen, Pencil, Plus, Server, Trash2 } from "lucide-react"
import { confirm } from "@tauri-apps/plugin-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { ipc } from "@/lib/ipc"
import { errText } from "@/lib/async"
import { connectionFor, type Connection } from "@/lib/remote"
import { useProjectsStore } from "@/stores/projects"
import { useSettingsStore } from "@/stores/settings"
import type { FileTreePage } from "@fs-explorer/core"

const defaults: Connection = {
  id: "",
  name: "",
  kind: "ssh",
  endpoint: "",
  user: "",
  port: 22,
  region: "us-east-1",
  secretEnv: "",
  credential: "",
  allowDownload: true,
  autoOpenBytes: 1024 * 1024,
}

export function ConnectionSettings() {
  const [target, setTarget] = useState<Connection | null>(null)
  return (
    <>
      <h2 className="text-xl font-semibold">连接</h2>
      <p className="mt-2 mb-5 text-sm text-muted-foreground">
        远程项目只读。点击连接名称可测试访问或添加目录。
      </p>
      <Connections onSelect={setTarget} />
      {target && <ConnectionDialog initial={target} close={() => setTarget(null)} />}
    </>
  )
}

function Connections({
  onSelect,
  onEdit,
}: {
  onSelect: (c: Connection) => void
  onEdit?: (c: Connection) => void
}) {
  const connections = useProjectsStore((s) => s.connections)
  return (
    <div className="space-y-1">
      {connections?.map((c) => (
        <div key={c.id} className="flex items-center gap-1">
          <Button variant="ghost" className="min-w-0 flex-1 justify-start" onClick={() => onSelect(c)}>
            <Server />
            <span className="truncate">{c.name}</span>
            <span className="ml-auto text-xs text-muted-foreground">{c.kind.toUpperCase()}</span>
          </Button>
          {onEdit && (
            <Button size="icon-sm" variant="ghost" title="编辑连接" onClick={() => onEdit(c)}>
              <Pencil />
            </Button>
          )}
        </div>
      ))}
      <Button
        className="w-full justify-start"
        variant="outline"
        onClick={() => (onEdit ?? onSelect)(defaults)}
      >
        <Plus />
        新建连接
      </Button>
    </div>
  )
}

export function ConnectionDialog({
  close,
  onLocal,
  initial,
}: {
  close: () => void
  onLocal?: () => void
  initial?: Connection
}) {
  const [step, setStep] = useState(initial ? (initial.id ? "browse" : "edit") : "list")
  const [c, set] = useState(initial ?? defaults)
  const [password, setPassword] = useState("")
  const [path, setPath] = useState(initial?.kind === "s3" ? "" : "/")
  const [listing, setListing] = useState<FileTreePage | null>(null)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const store = useProjectsStore.getState
  const ssh = c.kind === "ssh"
  const s3 = c.kind === "s3"

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError("")
    try {
      await action()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  function open(config: Connection, next: string) {
    set(config)
    setPath(config.kind === "s3" ? "" : "/")
    setListing(null)
    setError("")
    setPassword("")
    setStep(next)
  }

  function browse(dir: string, limit = 200) {
    setPath(dir)
    setListing(null)
    void run(async () => setListing(await ipc.browseConnection(c.id, dir, limit)))
  }

  async function save() {
    const saved = await ipc.saveConnection(c, password)
    await store().syncProjects()
    open(saved, "browse")
  }

  async function remove() {
    const names = store()
      .projects.filter((p) => connectionFor(p.path, [c]))
      .map((p) => p.name)
    if (
      !(await confirm(
        `移除连接「${c.name}」及关联项目（${names.length}）？远程文件会保留。\n${names.join("\n")}`,
        { kind: "warning" }
      ))
    )
      return
    await ipc.deleteConnection(c.id)
    await store().syncProjects()
    open(defaults, "list")
  }

  async function add() {
    const p = await ipc.addRemoteProject(c.id, path)
    await store().syncProjects()
    store().select(p.path)
    useSettingsStore.getState().closeSettings()
    close()
  }

  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <DialogContent className="max-h-[88vh] overflow-y-auto">
        <DialogTitle>
          {step === "list" ? "添加项目" : step === "edit" ? (c.id ? "编辑连接" : "新建连接") : c.name}
        </DialogTitle>
        <DialogDescription>远程目录以只读方式打开，按需获取文件。</DialogDescription>
        <fieldset disabled={busy} className="min-w-0 space-y-3 disabled:opacity-70">
          {step === "list" && (
            <>
              {onLocal && (
                <Button
                  variant="secondary"
                  className="w-full justify-start"
                  onClick={() => {
                    close()
                    onLocal()
                  }}
                >
                  <FolderOpen />
                  本机目录
                </Button>
              )}
              <Connections onSelect={(v) => open(v, "browse")} onEdit={(v) => open(v, "edit")} />
            </>
          )}
          {step === "edit" && (
            <form
              className="space-y-3 text-sm"
              onSubmit={(e) => {
                e.preventDefault()
                void run(save)
              }}
            >
              {!c.id && (
                <div className="flex gap-2">
                  {(["ssh", "webdav", "s3"] as const).map((kind) => (
                    <Button
                      key={kind}
                      type="button"
                      className="flex-1"
                      variant={kind === c.kind ? "secondary" : "outline"}
                      onClick={() => open({ ...defaults, kind, name: c.name }, "edit")}
                    >
                      {kind.toUpperCase()}
                    </Button>
                  ))}
                </div>
              )}
              <label className="block">
                名称
                <Input required value={c.name} onChange={(e) => set({ ...c, name: e.target.value })} />
              </label>
              <label className="block">
                {ssh ? "主机或 SSH 别名" : s3 ? "Endpoint（路径式寻址）" : "WebDAV 根地址"}
                <Input
                  required
                  placeholder={ssh ? "server.example.com" : "https://…"}
                  value={c.endpoint}
                  onChange={(e) => set({ ...c, endpoint: e.target.value.trim() })}
                />
              </label>
              {!ssh && c.endpoint.startsWith("http://") && (
                <p className="text-xs text-destructive">HTTP 不加密传输内容，建议使用 HTTPS。</p>
              )}
              <div className="flex gap-3">
                <label className="flex-1">
                  {s3 ? "Access Key ID" : "用户名"}
                  <Input value={c.user} onChange={(e) => set({ ...c, user: e.target.value })} />
                </label>
                {ssh && (
                  <label className="w-24">
                    端口
                    <Input
                      type="number"
                      required
                      min={1}
                      max={65535}
                      value={c.port}
                      onChange={(e) => set({ ...c, port: Number(e.target.value) })}
                    />
                  </label>
                )}
                {s3 && (
                  <label className="w-36">
                    区域
                    <Input
                      required
                      value={c.region}
                      onChange={(e) => set({ ...c, region: e.target.value })}
                    />
                  </label>
                )}
              </div>
              {ssh ? (
                <p className="text-xs text-muted-foreground">
                  使用本机 OpenSSH 密钥或 Agent。请先在终端确认主机指纹。远端需启用 SFTP。Windows 可从 / 选择盘符。
                </p>
              ) : (
                c.user && (
                  <>
                    {/Mac/.test(navigator.platform) && (
                      <label className="block">
                        {s3 ? "Secret Access Key" : "密码"} · 钥匙串
                        <Input
                          type="password"
                          autoComplete="new-password"
                          value={password}
                          placeholder={c.credential ? "地址和用户名不变时留空保留" : ""}
                          onChange={(e) => setPassword(e.target.value)}
                        />
                      </label>
                    )}
                    <label className="block">
                      或读取凭据环境变量
                      <Input
                        disabled={!!password}
                        value={c.secretEnv}
                        onChange={(e) => set({ ...c, secretEnv: e.target.value })}
                        placeholder="填写变量名，不要填写密钥"
                      />
                    </label>
                  </>
                )
              )}
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={!c.autoOpenBytes}
                  onChange={(e) =>
                    set({ ...c, autoOpenBytes: e.target.checked ? 0 : defaults.autoOpenBytes })
                  }
                />
                小文件也要确认后加载
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={c.allowDownload}
                  onChange={e => set({ ...c, allowDownload: e.target.checked })} />
                允许下载到本机
              </label>
              <div className="flex gap-2">
                {c.id && (
                  <Button type="button" variant="ghost" onClick={() => void run(remove)}>
                    <Trash2 />
                    移除连接
                  </Button>
                )}
                <Button type="submit" className="ml-auto">
                  保存并选择目录
                </Button>
              </div>
            </form>
          )}
          {step === "browse" && (
            <>
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault()
                  browse(ssh ? path.replaceAll("\\", "/") : path)
                }}
              >
                <Button
                  variant="outline"
                  size="icon"
                  type="button"
                  title="上一级"
                  disabled={path === "/" || (s3 && !path.includes("/"))}
                  onClick={() => browse(path.replace(/\/?[^/]+\/?$/, "") || "/")}
                >
                  <ArrowUp />
                </Button>
                <Input
                  required
                  aria-label="远程路径"
                  placeholder={s3 ? "bucket/path" : "/"}
                  value={path}
                  onChange={(e) => {
                    setPath(e.target.value)
                    setListing(null)
                  }}
                />
                <Button type="submit" variant="secondary">
                  测试并浏览
                </Button>
              </form>
              {ssh && <p className="text-xs text-muted-foreground">Windows 输入 / 查看盘符，或输入 C:/Users 等目录。</p>}
              {listing && (
                <div className="max-h-56 overflow-auto rounded-lg border p-1">
                  {listing.nodes
                    .filter((n) => n.kind === "directory")
                    .map((n) => (
                      <Button
                        variant="ghost"
                        className="w-full justify-start"
                        key={n.path}
                        onClick={() => browse(path.replace(/\/+$/, "") + "/" + n.name)}
                      >
                        <Folder />
                        {n.name}
                      </Button>
                    ))}
                  <p className="p-2 text-xs text-muted-foreground">连接成功 · 可选择当前目录</p>
                  {listing.total > listing.nodes.length && (
                    <Button variant="ghost" onClick={() => browse(path, listing.nodes.length + 200)}>
                      显示更多
                    </Button>
                  )}
                </div>
              )}
              <div className="flex justify-between">
                <Button variant="ghost" onClick={() => open(c, "edit")}>
                  <Pencil />
                  编辑连接
                </Button>
                <Button disabled={!listing} onClick={() => void run(add)}>
                  添加当前目录
                </Button>
              </div>
            </>
          )}
          {step !== "list" && (
            <Button variant="link" className="px-0" onClick={() => open(defaults, "list")}>
              返回连接列表
            </Button>
          )}
        </fieldset>
        {busy && <p className="text-sm text-muted-foreground">正在处理…</p>}
        {error && (
          <p role="alert" className="whitespace-pre-wrap break-words text-sm text-destructive">
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  )
}
