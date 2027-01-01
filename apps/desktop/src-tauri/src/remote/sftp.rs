//! System OpenSSH owns authentication and transport. No remote shell is needed.
use super::*;
use futures_util::{StreamExt, stream};
use russh_sftp::{
    client::{RawSftpSession as Client, error::Error},
    protocol::{FileAttributes, OpenFlags, StatusCode},
};
use std::{cell::Cell, sync::Arc, time::Duration};
use tokio::{io::AsyncReadExt, process::Child, sync::Mutex, time::timeout};

#[derive(Default)]
pub(super) struct Pool {
    browse: Slot,
    download: Slot,
}
type Slot = Arc<Mutex<Option<Session>>>;
struct Session {
    client: Client,
    child: Child,
    idle: Option<tokio::task::JoinHandle<()>>,
}
impl Drop for Session {
    fn drop(&mut self) {
        if let Some(timer) = self.idle.take() {
            timer.abort();
        }
    }
}

fn diagnostic(stderr: &[u8], cause: Error) -> String {
    let raw = String::from_utf8_lossy(stderr);
    let detail = raw
        .lines()
        .filter(|s| !s.starts_with("** "))
        .collect::<Vec<_>>()
        .join("\n");
    let hint = if detail.contains("subsystem request failed") {
        "SSH 已连接，服务器拒绝了 SFTP 请求，请检查 SFTP 子系统配置和账号权限"
    } else if detail.contains("Host key verification failed")
        || detail.contains("IDENTIFICATION HAS CHANGED")
    {
        "SSH 主机指纹验证失败，请在终端核对主机指纹"
    } else if detail.contains("Permission denied") {
        "SSH 认证失败，请检查用户名、密钥和 Agent"
    } else if detail.contains("No route to host") || detail.contains("Network is unreachable") {
        "无法到达主机，请检查主机是否在线、路由和局域网访问权限"
    } else if detail.contains("Connection refused") {
        "SSH 连接被拒绝，请检查端口和 SSH 服务"
    } else if detail.contains("timed out") || matches!(cause, Error::Timeout) {
        "SSH 或 SFTP 握手超时"
    } else {
        "无法建立 SFTP 会话，请检查 SSH 连接及远端 SFTP 服务"
    };
    if detail.trim().is_empty() {
        format!("{hint}（{cause}）")
    } else {
        format!("{hint}\n{detail}")
    }
}

async fn connect(c: &Connection) -> Result<Session> {
    let mut child = tokio::process::Command::from(c.ssh_command())
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("无法启动本机 OpenSSH（{e}）"))?;
    let mut stderr = child.stderr.take().unwrap();
    let diagnostics = tokio::spawn(async move {
        let mut bytes = vec![];
        let _ = (&mut stderr).take(8192).read_to_end(&mut bytes).await;
        let _ = tokio::io::copy(&mut stderr, &mut tokio::io::sink()).await;
        bytes
    });
    let client = Client::new(tokio::io::join(
        child.stdout.take().unwrap(),
        child.stdin.take().unwrap(),
    ));
    match client.init().await {
        Ok(v) if v.version == 3 => Ok(Session {
            client,
            child,
            idle: None,
        }),
        Ok(v) => Err(format!("不支持服务器返回的 SFTP 版本 {}", v.version)),
        Err(e) => {
            let _ = child.start_kill();
            let bytes = timeout(Duration::from_secs(1), diagnostics)
                .await
                .ok()
                .and_then(|r| r.ok())
                .unwrap_or_default();
            Err(diagnostic(&bytes, e))
        }
    }
}

fn message(e: Error) -> String {
    match e {
        Error::Status(s) => match s.status_code {
            StatusCode::NoSuchFile => "远程文件或目录不存在".into(),
            StatusCode::PermissionDenied => "没有权限访问该远程路径".into(),
            StatusCode::Eof => "远程文件传输不完整".into(),
            _ => format!("SFTP 请求失败（{}）", s.status_code),
        },
        Error::Timeout => "SFTP 请求超时，请检查网络后重试".into(),
        Error::Limited(s) => s,
        _ => format!("SFTP 连接中断或响应异常（{e}）"),
    }
}

// Called only from blocking reader jobs. Serialize each lane independently.
fn run<T>(
    reader: &Reader,
    download: bool,
    started: &Cell<bool>,
    mut op: impl AsyncFnMut(&Client) -> std::result::Result<T, Error>,
) -> Result<T> {
    let c = &reader.c;
    let job = async {
        let slot = if download {
            &c.pool.download
        } else {
            &c.pool.browse
        };
        let mut guard = timeout(Duration::from_secs(15), slot.lock())
            .await
            .map_err(|_| "SSH 连接繁忙，请稍后重试")?;
        let mut retry = true;
        loop {
            if guard
                .as_mut()
                .is_some_and(|s| !matches!(s.child.try_wait(), Ok(None)))
            {
                guard.take();
            }
            let mut session = match guard.take() {
                Some(mut s) => {
                    if let Some(timer) = s.idle.take() {
                        timer.abort();
                    }
                    s
                }
                _ => connect(c).await?,
            };
            let result = if download {
                op(&session.client).await
            } else {
                timeout(Duration::from_secs(45), op(&session.client))
                    .await
                    .unwrap_or(Err(Error::Timeout))
            };
            match &result {
                Ok(_) | Err(Error::Status(_) | Error::Limited(_)) => {
                    let weak = Arc::downgrade(slot);
                    session.idle = Some(tokio::spawn(async move {
                        tokio::time::sleep(Duration::from_secs(120)).await;
                        if let Some(slot) = weak.upgrade()
                            && let Ok(mut guard) = slot.try_lock()
                        {
                            guard.take();
                        }
                    }));
                    *guard = Some(session);
                }
                Err(Error::IO(_) | Error::UnexpectedBehavior(_)) if retry && !started.get() => {
                    retry = false;
                    continue;
                }
                _ => {}
            }
            return result.map_err(message);
        }
    };
    tauri::async_runtime::block_on(async {
        tokio::select! {
            biased;
            _ = reader.cancel.cancelled() => Err("已取消预览".into()),
            result = job => result,
        }
    })
}

fn drive(part: &str) -> bool {
    part.len() == 2 && part.as_bytes()[0].is_ascii_alphabetic() && part.ends_with(':')
}

// LSTAT every component, including manually entered paths and the project root.
async fn check(
    client: &Client,
    key: &str,
    dir: bool,
) -> std::result::Result<(String, Option<u64>), Error> {
    if key.is_empty() && dir {
        return Ok(("/".into(), None));
    }
    if !valid(key) || key.is_empty() {
        return Err(Error::Limited("无效的 SSH 路径".into()));
    }
    let mut path = String::new();
    let mut parts = key.split('/').peekable();
    let mut size = None;
    while let Some(part) = parts.next() {
        let is_drive = path.is_empty() && drive(part);
        if !is_drive && part.contains(':') {
            return Err(Error::Limited("无效的 SSH 路径".into()));
        }
        path.push('/');
        path.push_str(part);
        let directory = dir || parts.peek().is_some();
        let attrs = client
            .lstat(if is_drive {
                format!("{path}/")
            } else {
                path.clone()
            })
            .await?
            .attrs;
        size = attrs.size;
        if !(if directory {
            attrs.is_dir()
        } else {
            attrs.is_regular()
        }) {
            return Err(Error::Limited("路径包含链接、特殊文件或类型不匹配".into()));
        }
    }
    if drive(key) {
        path.push('/');
    }
    Ok((path, size))
}

pub(super) fn size(reader: &Reader, key: &str) -> Result<u64> {
    run(reader, false, &Cell::new(false), async |client| {
        check(client, key, false)
            .await?
            .1
            .ok_or_else(|| Error::Limited("无法获取远程文件大小".into()))
    })
}

pub(super) fn list(reader: &Reader, key: &str, limit: usize) -> Result<Vec<Entry>> {
    run(reader, false, &Cell::new(false), async |client| {
        let (path, _) = check(client, key, true).await?;
        let handle = client.opendir(path).await?.handle;
        let result = async {
            let mut rows = Vec::new();
            let mut bytes = 0;
            while rows.len() <= limit {
                let batch = match client.readdir(&handle).await {
                    Ok(batch) => batch.files,
                    Err(Error::Status(s)) if s.status_code == StatusCode::Eof => break,
                    Err(e) => return Err(e),
                };
                if batch.is_empty() {
                    break;
                }
                for item in batch {
                    let Ok(name) = item.filename.into_string() else {
                        continue;
                    };
                    bytes += name.len() + 1;
                    if bytes > 16 * 1024 * 1024 {
                        return Err(Error::Limited("远程目录过大".into()));
                    }
                    if (item.attrs.is_dir() || item.attrs.is_regular())
                        && !name.is_empty()
                        && valid(&name)
                        && !name.contains('/')
                        && name != ".git"
                        && (!name.contains(':') || key.is_empty() && drive(&name))
                    {
                        rows.push(Entry {
                            name,
                            dir: item.attrs.is_dir(),
                        });
                        if rows.len() > limit {
                            break;
                        }
                    }
                }
            }
            Ok(rows)
        }
        .await;
        client.close(handle).await?;
        result
    })
}

pub(super) fn read(
    reader: &Reader,
    key: &str,
    total: u64,
    start: u64,
    len: u64,
    out: &mut dyn Write,
    download: bool,
) -> Result<()> {
    let started = Cell::new(false);
    run(reader, download, &started, async |client| {
        let (path, _) = check(client, key, false).await?;
        let handle = client
            .open(path, OpenFlags::READ, FileAttributes::empty())
            .await?
            .handle;
        let result = async {
            if client.fstat(&handle).await?.attrs.size != Some(total) {
                return Err(Error::Limited("远程文件大小已变化，请刷新".into()));
            }
            // Keep at most four requests in flight, strictly inside the requested range.
            const CHUNK: usize = 32768;
            let end = start + len;
            let blocks = stream::iter((start..end).step_by(CHUNK))
                .map(|offset| {
                    let handle = &handle;
                    async move {
                        let size = (end - offset).min(CHUNK as u64) as usize;
                        let mut buf = Vec::with_capacity(size);
                        while buf.len() < size {
                            let remaining = size - buf.len();
                            let reply = client
                                .read(handle, offset + buf.len() as u64, remaining as u32)
                                .await?;
                            if reply.data.is_empty() || reply.data.len() > remaining {
                                return Err(Error::UnexpectedPacket);
                            }
                            buf.extend_from_slice(&reply.data);
                        }
                        Ok(buf)
                    }
                })
                .buffered(4);
            tokio::pin!(blocks);
            while let Some(block) = blocks.next().await {
                let data = block?;
                started.set(true);
                out.write_all(&data)
                    .map_err(|e| Error::Limited(e.to_string()))?;
            }
            Ok(())
        }
        .await;
        client.close(handle).await?;
        result
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ssh_errors_distinguish_network_login_and_subsystem() {
        for (line, hint) in [
            ("No route to host", "局域网"),
            ("Permission denied (publickey)", "认证失败"),
            ("Host key verification failed", "指纹"),
            ("subsystem request failed on channel 0", "SFTP 子系统"),
        ] {
            let raw = format!("** WARNING: key exchange\r\n{line}");
            let msg = diagnostic(raw.as_bytes(), Error::UnexpectedPacket);
            assert!(msg.contains(hint) && !msg.contains("WARNING"));
        }
    }

    #[test]
    fn cancelled_read_does_not_start_ssh() {
        let c: Connection = serde_json::from_value(serde_json::json!({
            "kind":"ssh", "endpoint":"invalid", "id":"test","name":"test","port":22,
            "user":"","region":"","secretEnv":"","credential":"","allowDownload":false,"autoOpenBytes":0
        })).unwrap();
        let window = WindowSession::default();
        let reader = Reader::new(c, String::new()).preview(window.clone(), Some(7));
        cancel_read(window, 7);
        assert_eq!(reader.size("example").unwrap_err(), "已取消预览");
    }
}

#[cfg(test)]
pub(super) fn exercise_pool(reader: &Reader) {
    let pool = &reader.c.pool;
    let pid = || {
        pool.browse
            .blocking_lock()
            .as_ref()
            .unwrap()
            .child
            .id()
            .unwrap()
    };
    let first = pid();
    assert_eq!(reader.size("目录/a & b.md").unwrap(), 7);
    assert_eq!(first, pid());
    let mut buf = Vec::new();
    read(
        reader,
        &reader.key("目录/a & b.md").unwrap(),
        7,
        2,
        3,
        &mut buf,
        true,
    )
    .unwrap();
    assert_eq!(buf, b"Hel");
    assert_ne!(
        pool.download.blocking_lock().as_ref().unwrap().child.id(),
        Some(first)
    );
    pool.browse
        .blocking_lock()
        .as_mut()
        .unwrap()
        .child
        .start_kill()
        .unwrap();
    assert_eq!(reader.size("目录/a & b.md").unwrap(), 7);
    assert_ne!(first, pid());
    assert!(reader.size("link/a & b.md").is_err());
    assert!(reader.list("link", 1).is_err());
    assert!(reader.read("目录/a & b.md", 8, 0, 7, &mut buf).is_err());
    assert_eq!(buf, b"Hel");
}
