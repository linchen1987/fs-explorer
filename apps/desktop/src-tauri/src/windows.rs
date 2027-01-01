use crate::{preview::PreviewState, search::SearchState, state::AppState, terminal::TerminalState};
use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};
use tauri::{
    AppHandle, Manager, State, WebviewWindowBuilder,
    ipc::{CommandArg, CommandItem, InvokeError},
};

/// 只共享项目列表。每个 WebView 独立持有搜索、网页预览和终端会话。
#[derive(Clone, Default)]
pub struct WindowSession {
    pub reads: Arc<Mutex<HashMap<u32, tokio_util::sync::CancellationToken>>>,
    pub downloads: Arc<Mutex<std::collections::HashSet<u32>>>,
    pub initial_path: Option<String>,
    pub search: Arc<SearchState>,
    pub preview: Arc<PreviewState>,
    pub terminal: Arc<TerminalState>,
}

#[derive(Default)]
pub struct WindowSessions(Mutex<HashMap<String, WindowSession>>);

impl WindowSessions {
    pub fn register(&self, label: &str, initial_path: Option<String>) {
        self.0.lock().unwrap().insert(
            label.into(),
            WindowSession {
                initial_path,
                ..Default::default()
            },
        );
    }

    pub fn remove(&self, label: &str) {
        let session = self.0.lock().unwrap().remove(label);
        if let Some(window) = &session {
            for (_, token) in window.reads.lock().unwrap().drain() {
                token.cancel();
            }
            window.downloads.lock().unwrap().clear();
        }
        // 释放 PTY 时可能需要等待子进程退出，不能占用注册表锁。
        drop(session);
    }

    fn get(&self, label: &str) -> Option<WindowSession> {
        self.0.lock().unwrap().get(label).cloned()
    }
}

// 使用实际发起 IPC 的 WebView，前端不能传入其他窗口的标识。
impl<'de, R: tauri::Runtime> CommandArg<'de, R> for WindowSession {
    fn from_command(command: CommandItem<'de, R>) -> Result<Self, InvokeError> {
        let view = command.message.webview_ref();
        view.state::<WindowSessions>()
            .get(view.label())
            .ok_or_else(|| "窗口已关闭".into())
    }
}

#[tauri::command]
pub async fn open_project_window<R: tauri::Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    sessions: State<'_, WindowSessions>,
    path: String,
) -> Result<(), String> {
    static NEXT_WINDOW: AtomicU64 = AtomicU64::new(1);
    let name = state
        .projects
        .lock()
        .unwrap()
        .iter()
        .find(|project| project.path == path)
        .map(|project| project.name.clone())
        .ok_or("项目不存在")?;
    let mut config = app
        .config()
        .app
        .windows
        .iter()
        .find(|config| config.label == "main")
        .ok_or("缺少主窗口配置")?
        .clone();
    config.label = format!("project-{}", NEXT_WINDOW.fetch_add(1, Ordering::Relaxed));
    config.title = format!("{name} — FS Explorer");
    config.visible = true;
    config.center = false;
    let builder = WebviewWindowBuilder::from_config(&app, &config).map_err(|e| e.to_string())?;
    // 页面可能在 build 返回前发起初始化请求。
    sessions.register(&config.label, Some(path));
    if let Err(error) = builder.build() {
        sessions.remove(&config.label);
        return Err(error.to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::search::SearchKind;

    #[test]
    fn open_project_ipc_creates_an_independent_window_for_the_requested_path() {
        use serde_json::{Value, json};
        use tauri::test::{INVOKE_KEY, get_ipc_response, mock_builder};
        let dir = tempfile::tempdir().unwrap();
        let path = "/repos/第二个 #2";
        let projects = AppState::init(dir.path().into());
        projects
            .projects
            .lock()
            .unwrap()
            .push(crate::state::Project {
                path: path.into(),
                name: "第二个".into(),
                added_at: String::new(),
                is_git_repo: false,
            });
        let sessions = WindowSessions::default();
        sessions.register("main", None);
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        context.config_mut().app.windows =
            serde_json::from_value(config["app"]["windows"].clone()).unwrap();
        let app = mock_builder()
            .manage(projects)
            .manage(sessions)
            .invoke_handler(tauri::generate_handler![
                open_project_window,
                crate::commands::list_projects
            ])
            .build(context)
            .unwrap();
        let main = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let invoke =
            |window: &tauri::WebviewWindow<tauri::test::MockRuntime>, cmd: &str, body: Value| {
                get_ipc_response(
                    window,
                    tauri::webview::InvokeRequest {
                        cmd: cmd.into(),
                        callback: tauri::ipc::CallbackFn(0),
                        error: tauri::ipc::CallbackFn(1),
                        url: if cfg!(any(windows, target_os = "android")) {
                            "http://tauri.localhost"
                        } else {
                            "tauri://localhost"
                        }
                        .parse()
                        .unwrap(),
                        body: tauri::ipc::InvokeBody::Json(body),
                        headers: Default::default(),
                        invoke_key: INVOKE_KEY.into(),
                    },
                )
                .map(|body| body.deserialize::<Value>().unwrap())
            };
        assert!(invoke(&main, "open_project_window", json!({"path":"missing"})).is_err());
        assert_eq!(app.webview_windows().len(), 1);
        invoke(&main, "open_project_window", json!({"path":path})).unwrap();
        let windows = app.webview_windows();
        assert_eq!(windows.len(), 2);
        let other = windows
            .values()
            .find(|w| w.label().starts_with("project-"))
            .unwrap();
        let first_list = invoke(&main, "list_projects", json!({})).unwrap();
        let second_list = invoke(other, "list_projects", json!({})).unwrap();
        assert_eq!(first_list["initialPath"], Value::Null);
        assert_eq!(second_list["initialPath"], path);
        assert_eq!(first_list["projects"], second_list["projects"]);
    }

    #[test]
    fn sessions_isolate_windows_and_release_the_closed_window() {
        let sessions = WindowSessions::default();
        sessions.register("main", None);
        sessions.register("project-1", Some("/repos/另一个 #1".into()));
        let main = sessions.get("main").unwrap();
        let other = sessions.get("project-1").unwrap();
        assert_eq!(main.initial_path, None);
        assert_eq!(other.initial_path.as_deref(), Some("/repos/另一个 #1"));
        let current = main.search.begin("repo", SearchKind::Files, 10);
        let second = other.search.begin("repo", SearchKind::Files, 1);
        assert!(!current.is_cancelled() && !second.is_cancelled());
        assert!(!Arc::ptr_eq(&main.preview, &other.preview));
        assert!(!Arc::ptr_eq(&main.terminal, &other.terminal));
        let terminal = Arc::downgrade(&other.terminal);
        drop(other);
        sessions.remove("project-1");
        assert!(sessions.get("project-1").is_none());
        assert!(terminal.upgrade().is_none());
        assert!(second.is_cancelled());
        assert!(sessions.get("main").is_some());
        assert!(!current.is_cancelled());
    }
}
