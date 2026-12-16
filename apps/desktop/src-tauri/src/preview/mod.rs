#[cfg(target_os = "macos")]
mod server;

#[derive(serde::Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum Action {
    Open {
        repo: String,
        path: String,
        text: Option<String>,
    },
    Layout {
        bounds: Option<Bounds>,
    },
    Update {
        text: Option<String>,
    },
    Close,
    Home,
    Reload,
    Back,
    Forward,
}

#[derive(serde::Deserialize, serde::Serialize)]
pub struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    viewport: f64,
}

#[cfg(target_os = "macos")]
struct Session {
    id: String,
    server: server::Server,
}

#[derive(Default)]
pub struct PreviewState {
    #[cfg(target_os = "macos")]
    session: tauri::async_runtime::Mutex<Option<Session>>,
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn html_preview(
    webview: tauri::Webview,
    state: tauri::State<'_, PreviewState>,
    app: tauri::State<'_, crate::state::AppState>,
    id: String,
    request: Action,
) -> Result<(), String> {
    use serde_json::json;
    if webview.label() != "main" {
        return Err("预览仅供主窗口使用".into());
    }
    let mut session = state.session.lock().await;
    let current = session.as_ref().filter(|s| s.id == id);
    let args = match request {
        Action::Open { repo, path, text } => {
            if !app.projects.lock().unwrap().iter().any(|p| p.path == repo) {
                return Err("项目已关闭".into());
            }
            let server = server::Server::start(&repo, &path, text).await?;
            let args =
                json!({"action":"open", "id":id, "url":server.url, "password":server.password});
            *session = Some(Session { id, server });
            args
        }
        _ if current.is_none() => return Ok(()),
        Action::Layout { bounds } => json!({"action":"layout","id":id,"bounds":bounds}),
        Action::Update { text } => {
            current.unwrap().server.update(text);
            json!({"action":"home","id":id})
        }
        Action::Close => {
            *session = None;
            json!({"action":"close","id":id})
        }
        Action::Home => json!({"action":"home","id":id}),
        Action::Reload => json!({"action":"reload","id":id}),
        Action::Back => json!({"action":"back","id":id}),
        Action::Forward => json!({"action":"forward","id":id}),
    };
    let message = std::ffi::CString::new(args.to_string()).map_err(|e| e.to_string())?;
    webview
        .with_webview(move |view| {
            unsafe extern "C" {
                fn fs_preview(host: *mut std::ffi::c_void, message: *const std::ffi::c_char);
            }
            // SAFETY: Tauri supplies a live WKWebView on the main thread. The native
            // function copies the JSON before returning and never retains this pointer.
            unsafe { fs_preview(view.inner(), message.as_ptr()) }
        })
        .map_err(|e| e.to_string())
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub async fn html_preview() -> Result<(), String> {
    Err("当前平台暂不支持独立网页预览".into())
}
