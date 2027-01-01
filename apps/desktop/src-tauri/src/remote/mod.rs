//! 远程访问只提供列目录、元数据和受限读取。SSH 通过 SFTP 读取。SMB 留待后续。
pub mod download;
mod http;
mod sftp;
use crate::{
    files::{FileContent, FileTreeNode, FileTreePage, TextPage},
    state::{AppState, Project, now_rfc3339},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use std::{
    io::{Read, Write},
    process::{Command, Stdio},
};
use tauri::{State, Webview};

type Result<T> = std::result::Result<T, String>;
fn err(e: impl ToString) -> String {
    e.to_string()
}
const MIB: u64 = 1024 * 1024;
const PAGE: u64 = 256 * 1024;

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Ssh,
    Webdav,
    S3,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    id: String,
    name: String,
    kind: Kind,
    endpoint: String,
    user: String,
    port: u16,
    region: String,
    // SSH 使用系统配置和 Agent。其他协议支持系统钥匙串或环境变量引用。
    secret_env: String,
    credential: String,
    auto_open_bytes: u64,
    allow_download: bool,
    #[serde(skip)]
    pool: std::sync::Arc<sftp::Pool>,
}
#[derive(Deserialize)]
struct Entry {
    name: String,
    dir: bool,
}

fn valid(path: &str) -> bool {
    path.is_empty()
        || path
            .split('/')
            .all(|s| !matches!(s, "" | "." | "..") && !s.contains(['\0', '\\']))
}
impl Connection {
    fn ssh_command(&self) -> Command {
        let mut cmd = Command::new("ssh");
        cmd.args([
            "-T",
            "-oBatchMode=yes",
            "-oStrictHostKeyChecking=yes",
            "-oClearAllForwardings=yes",
            "-oConnectTimeout=8",
            "-oServerAliveInterval=10",
            "-oServerAliveCountMax=2",
            "-p",
            &self.port.to_string(),
        ]);
        if !self.user.is_empty() {
            cmd.args(["-l", &self.user]);
        }
        cmd.args(["-s", "--", &self.endpoint, "sftp"]);
        cmd
    }
    fn prefix(&self) -> String {
        format!("remote://{}/", self.id)
    }
    fn validate(&self) -> Result<()> {
        if self.name.trim().is_empty()
            || self.endpoint.trim().is_empty()
            || self.auto_open_bytes > MIB
        {
            return Err("请检查连接名称、地址和流量上限".into());
        }
        if self.kind == Kind::Ssh {
            if self.port == 0
                || self.endpoint.starts_with('-')
                || self.endpoint.contains(['@', '/'])
                || self.endpoint.chars().any(char::is_whitespace)
            {
                return Err("请检查 SSH 主机地址和端口".into());
            }
        } else {
            let u = reqwest::Url::parse(&self.endpoint).map_err(err)?;
            if !matches!(u.scheme(), "https" | "http")
                || u.host().is_none()
                || u.query().is_some()
                || u.fragment().is_some()
                || !u.username().is_empty()
                || u.password().is_some()
            {
                return Err("请填写不含凭据和查询参数的 HTTP(S) 地址".into());
            }
            if self.kind == Kind::S3 && self.region.is_empty() {
                return Err("请输入 S3 区域".into());
            }
        }
        Ok(())
    }
    fn secret(&self) -> Result<String> {
        if !self.secret_env.is_empty() {
            return std::env::var(&self.secret_env).map_err(|_| "未找到凭据环境变量".into());
        }
        #[cfg(target_os = "macos")]
        if !self.credential.is_empty() {
            let data = security_framework::passwords::get_generic_password(
                "FS Explorer",
                &self.credential,
            )
            .map_err(err)?;
            return String::from_utf8(data).map_err(err);
        }
        Err("请提供凭据".into())
    }
}

use crate::windows::WindowSession;
use tokio_util::sync::CancellationToken;

#[tauri::command]
pub fn cancel_read(window: WindowSession, read_id: u32) {
    if let Some(token) = window.reads.lock().unwrap().remove(&read_id) {
        token.cancel();
    }
}

struct Preview(WindowSession, u32);
impl Drop for Preview {
    fn drop(&mut self) {
        self.0.reads.lock().unwrap().remove(&self.1);
    }
}

pub struct Reader {
    preview: Option<Preview>,
    cancel: CancellationToken,
    c: Connection,
    root: String,
}
impl Reader {
    fn new(c: Connection, root: String) -> Self {
        Self {
            c,
            root,
            preview: None,
            cancel: CancellationToken::new(),
        }
    }
    pub fn preview(mut self, window: WindowSession, id: Option<u32>) -> Self {
        if self.c.kind == Kind::Ssh
            && let Some(id) = id
        {
            window.reads.lock().unwrap().insert(id, self.cancel.clone());
            self.preview = Some(Preview(window, id));
        }
        self
    }
    fn key(&self, path: &str) -> Result<String> {
        if !valid(path) {
            return Err("无效的远程相对路径".into());
        }
        Ok([self.root.as_str(), path]
            .into_iter()
            .filter(|p| !p.is_empty())
            .collect::<Vec<_>>()
            .join("/"))
    }
    pub fn list(&self, path: &str, limit: usize) -> Result<FileTreePage> {
        let key = self.key(path)?;
        let limit = limit.clamp(1, 100_000);
        let mut rows: Vec<Entry> = if self.c.kind == Kind::Ssh {
            sftp::list(self, &key, limit)?
        } else {
            http::list(&self.c, &key, limit)?
        };
        rows.retain(|r| {
            !r.name.is_empty() && r.name != ".git" && !r.name.contains('/') && valid(&r.name)
        });
        rows.sort_by(|a, b| b.dir.cmp(&a.dir).then(a.name.cmp(&b.name)));
        let total = rows.len();
        let nodes = rows
            .into_iter()
            .take(limit)
            .map(|r| FileTreeNode {
                path: if path.is_empty() {
                    r.name.clone()
                } else {
                    format!("{path}/{}", r.name)
                },
                name: r.name,
                kind: if r.dir { "directory" } else { "file" }.into(),
            })
            .collect();
        Ok(FileTreePage { nodes, total })
    }
    fn size(&self, path: &str) -> Result<u64> {
        let key = self.key(path)?;
        if self.c.kind != Kind::Ssh {
            return http::size(&self.c, &key);
        }
        sftp::size(self, &key)
    }
    fn read(
        &self,
        path: &str,
        total: u64,
        start: u64,
        len: u64,
        out: &mut dyn Write,
    ) -> Result<()> {
        let key = self.key(path)?;
        if start > total || len > total - start {
            return Err("超出文件范围".into());
        }
        if self.c.kind == Kind::Ssh {
            sftp::read(self, &key, total, start, len, out, false)
        } else {
            http::read(&self.c, &key, total, start, len, out)
        }
    }
    pub fn file(&self, path: &str, confirmed: bool) -> Result<FileContent> {
        let size = self.size(path)?;
        let mut file = FileContent {
            path: path.into(),
            size,
            kind: "binary".into(),
            text: None,
            data: None,
            mime: None,
        };
        let media = crate::files::media_type(path);
        if matches!(media, Some(("video", _))) {
            return Ok(file);
        }
        if size > 10 * MIB {
            if media.is_none() {
                file.kind = "paged".into();
            }
        } else if size > self.c.auto_open_bytes && !confirmed {
            file.kind = "confirm".into();
        } else {
            let mut data = vec![];
            self.read(path, size, 0, size, &mut data)?;
            if let Some(("image", mime)) = media {
                file.kind = "image".into();
                file.mime = Some(mime.into());
                file.data = Some(STANDARD.encode(data));
            } else if !data.contains(&0)
                && let Ok(text) = String::from_utf8(data)
            {
                file.kind = "text".into();
                file.text = Some(text);
            }
        }
        Ok(file)
    }
    pub fn page(&self, path: &str, page: u64) -> Result<TextPage> {
        let size = self.size(path)?;
        let start = page.saturating_mul(PAGE);
        if start >= size {
            return Err("页码超出范围".into());
        }
        let mut data = vec![];
        self.read(path, size, start, (PAGE + 3).min(size - start), &mut data)?;
        if data.contains(&0) {
            return Err("二进制文件不支持文本分页".into());
        }
        Ok(TextPage {
            text: crate::files::decode_page(&data, page).ok_or("此页不是 UTF-8 文本")?,
            page_count: size.div_ceil(PAGE),
        })
    }
}

fn connection(state: &AppState, id: &str) -> Result<Connection> {
    state
        .connections
        .lock()
        .unwrap()
        .iter()
        .find(|c| c.id == id)
        .cloned()
        .ok_or("连接不存在".into())
}
pub fn reader(state: &AppState, repo: &str) -> Result<Option<Reader>> {
    let Some(addr) = repo.strip_prefix("remote://") else {
        return Ok(None);
    };
    let (id, root) = addr.split_once('/').ok_or("无效连接")?;
    if !state
        .projects
        .lock()
        .unwrap()
        .iter()
        .any(|p| p.path == repo)
    {
        return Err("项目已移除".into());
    }
    Ok(Some(Reader::new(connection(state, id)?, root.into())))
}
fn directory(c: Connection, path: String) -> Result<Reader> {
    let path = if c.kind == Kind::Ssh && path.as_bytes().get(1) == Some(&b':') {
        path.replace('\\', "/")
    } else {
        path
    };
    let root = path.trim_matches('/').to_string();
    if !valid(&root) || c.kind == Kind::S3 && root.is_empty() {
        return Err("请检查目录或 Bucket 路径".into());
    }
    Ok(Reader::new(c, root))
}

#[tauri::command]
pub async fn save_connection(
    view: Webview,
    state: State<'_, AppState>,
    mut config: Connection,
    password: String,
) -> Result<Connection> {
    config.validate()?;
    config.credential = String::new();
    if config.id.is_empty() {
        config.id = uuid::Uuid::new_v4().to_string();
    } else {
        let old = connection(&state, &config.id)?;
        if old.kind != config.kind {
            return Err("无法修改连接类型".into());
        }
        if old.endpoint == config.endpoint
            && old.user == config.user
            && config.secret_env.is_empty()
        {
            config.credential = old.credential;
        }
    }
    if config.kind != Kind::Ssh
        && !config.user.is_empty()
        && password.is_empty()
        && config.secret_env.is_empty()
        && config.credential.is_empty()
    {
        return Err("请输入凭据或指定凭据环境变量".into());
    }
    if !password.is_empty() {
        #[cfg(target_os = "macos")]
        {
            config.credential = uuid::Uuid::new_v4().to_string();
            security_framework::passwords::set_generic_password(
                "FS Explorer",
                &config.credential,
                password.as_bytes(),
            )
            .map_err(err)?;
            config.secret_env.clear();
        }
        #[cfg(not(target_os = "macos"))]
        return Err("请使用环境变量保存凭据".into());
    }
    let projects = state.projects.lock().unwrap();
    let mut connections = state.connections.lock().unwrap();
    let mut next = connections.clone();
    #[cfg(target_os = "macos")]
    let replaced = connections
        .iter()
        .find(|c| {
            c.id == config.id && c.credential != config.credential && !c.credential.is_empty()
        })
        .map(|c| c.credential.clone());
    if let Some(old) = next.iter_mut().find(|c| c.id == config.id) {
        *old = config.clone();
    } else {
        next.push(config.clone());
    }
    state.save_all(&projects, &next)?;
    *connections = next;
    drop(connections);
    drop(projects);
    #[cfg(target_os = "macos")]
    if let Some(id) = replaced {
        let _ = security_framework::passwords::delete_generic_password("FS Explorer", &id);
    }
    crate::commands::projects_changed(&view);
    Ok(config)
}
#[tauri::command]
pub async fn delete_connection(
    view: Webview,
    state: State<'_, AppState>,
    id: String,
) -> Result<()> {
    let mut projects = state.projects.lock().unwrap();
    let mut connections = state.connections.lock().unwrap();
    let old = connections
        .iter()
        .find(|c| c.id == id)
        .ok_or("连接不存在")?
        .clone();
    let mut next = connections.clone();
    next.retain(|c| c.id != id);
    let mut remaining = projects.clone();
    remaining.retain(|p| !p.path.starts_with(&old.prefix()));
    state.save_all(&remaining, &next)?;
    *projects = remaining;
    *connections = next;
    drop(connections);
    drop(projects);
    #[cfg(target_os = "macos")]
    if !old.credential.is_empty() {
        let _ =
            security_framework::passwords::delete_generic_password("FS Explorer", &old.credential);
    }
    crate::commands::projects_changed(&view);
    Ok(())
}
#[tauri::command]
pub async fn browse_connection(
    state: State<'_, AppState>,
    id: String,
    path: String,
    limit: usize,
) -> Result<FileTreePage> {
    let r = directory(connection(&state, &id)?, path)?;
    tauri::async_runtime::spawn_blocking(move || r.list("", limit))
        .await
        .map_err(err)?
}
#[tauri::command]
pub async fn add_remote_project(
    view: Webview,
    state: State<'_, AppState>,
    id: String,
    path: String,
) -> Result<Project> {
    let mut projects = state.projects.lock().unwrap();
    let r = directory(connection(&state, &id)?, path)?;
    let key = format!("{}{}", r.c.prefix(), r.root);
    if projects.iter().any(|p| p.path == key) {
        return Err("项目已存在".into());
    }
    let name = if r.root.is_empty() {
        r.c.name
    } else {
        r.root.rsplit('/').next().unwrap().into()
    };
    let p = Project {
        path: key,
        name,
        is_git_repo: false,
        added_at: now_rfc3339(),
    };
    let mut next = projects.clone();
    next.insert(0, p.clone());
    state.save(&next)?;
    *projects = next;
    crate::commands::projects_changed(&view);
    Ok(p)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires a Windows SSH alias and a trusted host key"]
    fn windows_ssh() {
        let host = std::env::var("FS_TEST_WINDOWS_HOST").unwrap();
        let r = Reader::new(
            Connection {
                id: "test".into(),
                name: "test".into(),
                endpoint: host,
                kind: Kind::Ssh,
                port: 22,
                user: String::new(),
                region: String::new(),
                secret_env: String::new(),
                credential: String::new(),
                auto_open_bytes: MIB,
                allow_download: false,
                pool: Default::default(),
            },
            String::new(),
        );
        assert!(
            r.list("", 200)
                .unwrap()
                .nodes
                .iter()
                .any(|n| n.name == "C:")
        );
        assert!(
            r.list("C:", 200)
                .unwrap()
                .nodes
                .iter()
                .any(|n| n.name == "Windows")
        );
        let path = "C:/Windows/System32/cmd.exe";
        let size = r.size(path).unwrap();
        let mut bytes = Vec::new();
        r.read(path, size, 0, 2, &mut bytes).unwrap();
        assert_eq!(bytes, b"MZ");
    }

    #[test]
    fn rejects_escaping_paths() {
        for path in ["../x", "a/../b", "x//y", "./a", "/etc", "a\\b"] {
            assert!(!valid(path));
        }
        assert!(valid("目录/a & b"));
    }

    #[test]
    fn same_root_independent_connections_survive_restart() {
        let tmp = tempfile::tempdir().unwrap();
        let paths = ["a", "b"].map(|id| format!("remote://{id}/work"));
        let connections: Vec<_> = ["a", "b"]
            .map(|id| Connection {
                id: id.into(),
                name: id.into(),
                kind: Kind::Ssh,
                endpoint: "server".into(),
                user: String::new(),
                port: 22,
                region: String::new(),
                credential: String::new(),
                secret_env: String::new(),
                allow_download: id == "b",
                pool: Default::default(),
                auto_open_bytes: if id == "a" { 0 } else { MIB },
            })
            .into();
        let projects = paths.clone().map(|path| Project {
            path,
            name: "work".into(),
            added_at: now_rfc3339(),
            is_git_repo: false,
        });
        AppState::init(tmp.path().into())
            .save_all(&projects, &connections)
            .unwrap();
        let state = AppState::init(tmp.path().into());
        assert_eq!(
            state
                .projects
                .lock()
                .unwrap()
                .iter()
                .map(|p| p.path.clone())
                .collect::<Vec<_>>(),
            paths
        );
        for (index, path) in paths.iter().enumerate() {
            let r = reader(&state, path).unwrap().unwrap();
            assert_eq!(r.root, "work");
            assert_eq!(r.c.allow_download, index == 1);
            assert_eq!(r.c.auto_open_bytes, index as u64 * MIB);
            assert!(crate::commands::require_local(path).is_err());
        }
    }

    #[test]
    #[ignore = "scripts/test-remote.py starts loopback fixtures"]
    fn loopback() {
        let configs: Vec<(Connection, String)> =
            serde_json::from_str(&std::env::var("FS_TEST_CONFIGS").unwrap()).unwrap();
        for (c, root) in configs {
            eprintln!("Testing {}", c.name);
            c.validate().unwrap();
            let r = Reader::new(c, root);
            let page = r.list("", 200).unwrap();
            if r.c.kind == Kind::Ssh {
                assert!(!page.nodes.iter().any(|n| n.name == "link"));
                sftp::exercise_pool(&r);
            }
            assert!(r.file("not-found", false).is_err());
            assert_eq!(r.file("confirm.txt", false).unwrap().kind, "confirm");
            assert_eq!(r.file("confirm.txt", true).unwrap().kind, "text");
            assert!(
                page.nodes
                    .iter()
                    .any(|n| n.name == "目录" && n.kind == "directory"),
                "{page:?}"
            );
            let path = "目录/a & b.md";
            assert_eq!(
                r.file(path, false).unwrap().text.as_deref(),
                Some("# Hello")
            );
            assert_eq!(r.file("x.png", false).unwrap().kind, "image");
            assert_eq!(r.file("huge.log", false).unwrap().kind, "paged");
            assert_eq!(r.page("huge.log", 4096).unwrap().text, "last page");
            let mut download = vec![];
            r.read(path, 7, 0, 7, &mut download).unwrap();
            assert_eq!(download, b"# Hello");
        }
    }
}
