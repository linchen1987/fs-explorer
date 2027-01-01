//! 暴露给前端的 Tauri commands（薄封装，逻辑都在 files/git/state/terminal 模块中）。

use crate::search::{SearchKind, SearchOptions};
use crate::state::{AppState, Project, now_rfc3339};
use crate::windows::WindowSession;
use std::collections::HashSet;
use tauri::{AppHandle, Emitter, Manager, State, Webview};
use tauri_plugin_window_state::{AppHandleExt, StateFlags};

pub(crate) fn require_local(repo: &str) -> Result<(), String> {
    if !std::path::Path::new(repo).is_absolute() {
        return Err("此操作仅适用于本机项目".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn git_version() -> Result<String, String> {
    crate::git::git_version()
}

/// 保存窗口状态后重启当前应用；调用成功后当前进程会退出，不会返回前端。
#[tauri::command]
pub async fn restart_app(app: AppHandle) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    if app.webview_windows().len() > 1
        && !app
            .dialog()
            .message("重启将关闭所有窗口和终端，所有未保存的修改都会丢失。")
            .title("重启 FS Explorer？")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(
                "重启".into(),
                "取消".into(),
            ))
            .blocking_show()
    {
        return;
    }
    if let Err(error) = app.save_window_state(StateFlags::all()) {
        eprintln!("[fs-explorer] 重启前保存窗口状态失败: {error}");
    }
    app.restart()
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectList {
    connections: Vec<crate::remote::Connection>,
    projects: Vec<Project>,
    initial_path: Option<String>,
}

#[tauri::command]
pub async fn list_projects(
    state: State<'_, AppState>,
    window: WindowSession,
) -> Result<ProjectList, String> {
    Ok(ProjectList {
        projects: state.projects.lock().unwrap().clone(),
        connections: state.connections.lock().unwrap().clone(),
        initial_path: window.initial_path,
    })
}

// 通知其他窗口重新读取，避免并发写入时较早发出的快照覆盖新列表。
pub(crate) fn projects_changed(view: &Webview) {
    if let Err(error) = view.emit("projects-changed", view.label()) {
        eprintln!("[fs-explorer] 通知项目列表变更失败: {error}");
    }
}

/// 保留用户选择的目录。只有工作树根目录才启用仓库级操作。
fn resolve_project_location(path: &str) -> Result<(String, bool), String> {
    if !std::path::Path::new(path).is_dir() {
        return Err(format!("目录不存在: {path}"));
    }
    let selected = std::fs::canonicalize(path).map_err(|e| format!("无法读取目录 {path}: {e}"))?;
    let is_git_repo = crate::git::run_git(Some(path), &["rev-parse", "--show-toplevel"])
        .ok()
        .and_then(|root| std::fs::canonicalize(root.trim_end_matches(['\r', '\n'])).ok())
        .is_some_and(|root| root == selected);
    Ok((selected.to_string_lossy().into_owned(), is_git_repo))
}

/// 添加本地目录；Git 相关功能是否可用由项目的 `isGitRepo` 属性决定。
#[tauri::command]
pub async fn add_project(
    view: Webview,
    state: State<'_, AppState>,
    path: String,
) -> Result<Project, String> {
    let project = add_project_to_state(state.inner(), &path)?;
    projects_changed(&view);
    Ok(project)
}

fn add_project_to_state(state: &AppState, path: &str) -> Result<Project, String> {
    let (project_path, is_git_repo) = resolve_project_location(path)?;
    let name = std::path::Path::new(&project_path)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| project_path.clone());

    let mut projects = state.projects.lock().unwrap();
    if let Some(existing) = projects.iter().find(|p| p.path == project_path) {
        return Err(format!("项目已存在: {}", existing.name));
    }
    let project = Project {
        path: project_path,
        name,
        added_at: now_rfc3339(),
        is_git_repo,
    };
    // 新项置于最前，其余项目保留用户拖拽后的顺序。
    let mut next = projects.clone();
    next.insert(0, project.clone());
    state.save(&next)?;
    *projects = next;
    Ok(project)
}

/// 修改显示名并保留项目路径、顺序及其他元数据。
fn rename_project_list(
    projects: &[Project],
    path: &str,
    name: &str,
) -> Result<(Vec<Project>, Project), String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("项目名称不能为空".into());
    }
    if name.chars().count() > 80 {
        return Err("项目名称不能超过 80 个字符".into());
    }

    let mut next = projects.to_vec();
    let index = next
        .iter()
        .position(|project| project.path == path)
        .ok_or_else(|| "项目不存在".to_string())?;
    next[index].name = name.into();
    let renamed = next[index].clone();
    Ok((next, renamed))
}

#[tauri::command]
pub async fn rename_project(
    view: Webview,
    state: State<'_, AppState>,
    path: String,
    name: String,
) -> Result<Project, String> {
    let mut projects = state.projects.lock().unwrap();
    let (next, renamed) = rename_project_list(&projects, &path, &name)?;
    state.save(&next)?;
    *projects = next;
    drop(projects);
    projects_changed(&view);
    Ok(renamed)
}

/// 按前端提交的完整路径列表重排，拒绝遗漏、重复或未知项目。
fn reorder_project_list(projects: &[Project], paths: &[String]) -> Result<Vec<Project>, String> {
    let invalid = || "项目排序数据与当前列表不一致，请刷新后重试".to_string();
    if paths.len() != projects.len() {
        return Err(invalid());
    }

    let mut seen = HashSet::with_capacity(paths.len());
    let mut ordered = Vec::with_capacity(paths.len());
    for path in paths {
        if !seen.insert(path) {
            return Err(invalid());
        }
        let project = projects
            .iter()
            .find(|p| &p.path == path)
            .ok_or_else(invalid)?;
        ordered.push(project.clone());
    }
    Ok(ordered)
}

#[tauri::command]
pub async fn reorder_projects(
    view: Webview,
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<(), String> {
    let mut projects = state.projects.lock().unwrap();
    let ordered = reorder_project_list(&projects, &paths)?;
    state.save(&ordered)?;
    *projects = ordered;
    drop(projects);
    projects_changed(&view);
    Ok(())
}

#[tauri::command]
pub async fn remove_project(
    view: Webview,
    state: State<'_, AppState>,
    path: String,
) -> Result<(), String> {
    let mut projects = state.projects.lock().unwrap();
    let mut next = projects.clone();
    next.retain(|p| p.path != path);
    if next.len() == projects.len() {
        return Err("项目不存在".to_string());
    }
    state.save(&next)?;
    *projects = next;
    drop(projects);
    projects_changed(&view);
    Ok(())
}

#[tauri::command]
pub async fn list_project_directory(
    state: State<'_, AppState>,
    repo: String,
    parent: String,
    limit: usize,
    reveal: Option<String>,
) -> Result<crate::files::FileTreePage, String> {
    if let Some(remote) = crate::remote::reader(&state, &repo)? {
        return tauri::async_runtime::spawn_blocking(move || remote.list(&parent, limit))
            .await
            .map_err(|e| e.to_string())?;
    }
    tauri::async_runtime::spawn_blocking(move || {
        crate::files::list_directory(&repo, &parent, limit, reveal.as_deref())
    })
    .await
    .map_err(|e| format!("读取项目目录任务失败: {e}"))?
}

#[tauri::command]
pub async fn search_project_files(
    window: WindowSession,
    repo: String,
    query: String,
    request_id: u64,
    options: Option<SearchOptions>,
) -> Result<crate::files::FileSearchResult, String> {
    require_local(&repo)?;
    let token = window.search.begin(&repo, SearchKind::Files, request_id);
    drop(window);
    tauri::async_runtime::spawn_blocking(move || {
        crate::search::search_files(&repo, &query, &options.unwrap_or_default(), &token)
    })
    .await
    .map_err(|e| format!("搜索项目文件任务失败: {e}"))?
}

#[tauri::command]
pub async fn search_project_content(
    window: WindowSession,
    repo: String,
    query: String,
    request_id: u64,
    options: Option<SearchOptions>,
) -> Result<crate::search::ContentSearchResult, String> {
    require_local(&repo)?;
    let token = window.search.begin(&repo, SearchKind::Content, request_id);
    drop(window);
    tauri::async_runtime::spawn_blocking(move || {
        crate::search::search_content(&repo, &query, &options.unwrap_or_default(), &token)
    })
    .await
    .map_err(|e| format!("搜索项目内容任务失败: {e}"))?
}

#[tauri::command]
pub async fn get_project_path_size(
    repo: String,
    path: String,
) -> Result<crate::files::PathSize, String> {
    require_local(&repo)?;
    tauri::async_runtime::spawn_blocking(move || crate::files::path_size(&repo, &path))
        .await
        .map_err(|e| format!("统计项目路径大小任务失败: {e}"))?
}

#[tauri::command]
pub async fn get_project_path_mtime(
    repo: String,
    path: String,
) -> Result<crate::files::PathMtime, String> {
    require_local(&repo)?;
    tauri::async_runtime::spawn_blocking(move || crate::files::path_mtime(&repo, &path))
        .await
        .map_err(|e| format!("读取项目路径修改时间任务失败: {e}"))?
}

#[tauri::command]
pub async fn read_project_file(
    window: WindowSession,
    read_id: Option<u32>,
    state: State<'_, AppState>,
    repo: String,
    path: String,
    confirmed: Option<bool>,
) -> Result<crate::files::FileContent, String> {
    if let Some(remote) = crate::remote::reader(&state, &repo)? {
        let remote = remote.preview(window, read_id);
        return tauri::async_runtime::spawn_blocking(move || {
            remote.file(&path, confirmed.unwrap_or(false))
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    tauri::async_runtime::spawn_blocking(move || {
        if confirmed.unwrap_or(false) {
            crate::files::read_confirmed_file(&repo, &path)
        } else {
            crate::files::read_file(&repo, &path)
        }
    })
    .await
    .map_err(|e| format!("读取文件任务失败: {e}"))?
}

#[tauri::command]
pub async fn read_sqlite(
    repo: String,
    path: String,
    table: Option<String>,
) -> Result<crate::files::SqliteTableData, String> {
    require_local(&repo)?;
    tauri::async_runtime::spawn_blocking(move || {
        crate::files::read_sqlite(&repo, &path, table.as_deref())
    })
    .await
    .map_err(|e| format!("读取 SQLite 任务失败: {e}"))?
}

#[tauri::command]
pub async fn read_project_text_page(
    window: WindowSession,
    read_id: Option<u32>,
    state: State<'_, AppState>,
    repo: String,
    path: String,
    page: u64,
) -> Result<crate::files::TextPage, String> {
    if let Some(remote) = crate::remote::reader(&state, &repo)? {
        let remote = remote.preview(window, read_id);
        return tauri::async_runtime::spawn_blocking(move || remote.page(&path, page))
            .await
            .map_err(|e| e.to_string())?;
    }
    tauri::async_runtime::spawn_blocking(move || crate::files::read_text_page(&repo, &path, page))
        .await
        .map_err(|e| format!("读取分页任务失败: {e}"))?
}

#[tauri::command]
pub async fn save_project_file(
    repo: String,
    path: String,
    content: String,
) -> Result<usize, String> {
    require_local(&repo)?;
    tauri::async_runtime::spawn_blocking(move || {
        crate::files::save_file(&repo, &path, &content)?;
        Ok(content.len())
    })
    .await
    .map_err(|e| format!("保存文件任务失败: {e}"))?
}

#[tauri::command]
pub async fn create_project_path(
    repo: String,
    parent: String,
    name: String,
    kind: crate::files::CreateKind,
) -> Result<(), String> {
    require_local(&repo)?;
    tauri::async_runtime::spawn_blocking(move || {
        crate::files::create_path(&repo, &parent, &name, kind)
    })
    .await
    .map_err(|e| format!("新建项目路径任务失败: {e}"))?
}

#[tauri::command]
pub async fn rename_project_path(repo: String, path: String, name: String) -> Result<(), String> {
    require_local(&repo)?;
    tauri::async_runtime::spawn_blocking(move || crate::files::rename_path(&repo, &path, &name))
        .await
        .map_err(|e| format!("重命名任务失败: {e}"))?
}

#[tauri::command]
pub async fn open_in_file_manager(repo: String, path: String) -> Result<(), String> {
    require_local(&repo)?;
    tauri::async_runtime::spawn_blocking(move || crate::files::open_in_file_manager(&repo, &path))
        .await
        .map_err(|e| format!("打开文件管理器任务失败: {e}"))?
}

#[tauri::command]
pub async fn delete_project_path(repo: String, path: String) -> Result<(), String> {
    require_local(&repo)?;
    tauri::async_runtime::spawn_blocking(move || crate::files::delete_path(&repo, &path))
        .await
        .map_err(|e| format!("删除项目路径任务失败: {e}"))?
}

/// 将仓库内若干文件或目录以「文件本体」形式写入系统剪贴板。
#[tauri::command]
pub async fn copy_files_to_clipboard(repo: String, paths: Vec<String>) -> Result<(), String> {
    require_local(&repo)?;
    tauri::async_runtime::spawn_blocking(move || {
        let paths: Vec<std::path::PathBuf> = paths
            .iter()
            .map(|path| crate::files::resolve_copy_target(&repo, path))
            .collect::<Result<_, _>>()?;
        crate::clipboard::copy_files_to_clipboard(&paths)
    })
    .await
    .map_err(|e| format!("复制文件或目录任务失败: {e}"))?
}

#[tauri::command]
pub async fn get_worktree_status(
    repo: String,
) -> Result<crate::git::status::WorktreeStatus, String> {
    require_local(&repo)?;
    tauri::async_runtime::spawn_blocking(move || crate::git::status::status(&repo))
        .await
        .map_err(|e| format!("读取工作区状态任务失败: {e}"))?
}

#[tauri::command]
pub async fn list_branches(repo: String) -> Result<crate::git::refs::BranchList, String> {
    require_local(&repo)?;
    crate::git::refs::list_branches(&repo)
}

#[tauri::command]
pub async fn compare_refs(
    repo: String,
    base: String,
    head: String,
) -> Result<crate::git::diff::CompareResult, String> {
    require_local(&repo)?;
    crate::git::diff::compare_refs(&repo, &base, &head)
}

#[tauri::command]
pub async fn list_commits(
    repo: String,
    revision: Option<String>,
    skip: usize,
    limit: usize,
) -> Result<crate::git::history::HistoryPage, String> {
    require_local(&repo)?;
    crate::git::history::list_commits(&repo, revision.as_deref(), skip, limit)
}

#[tauri::command]
pub async fn get_commit_changes(
    repo: String,
    sha: String,
) -> Result<crate::git::history::CommitChanges, String> {
    require_local(&repo)?;
    crate::git::history::get_commit_changes(&repo, &sha)
}

#[tauri::command]
pub async fn diff_commit_file(
    repo: String,
    sha: String,
    path: String,
    old_path: Option<String>,
) -> Result<String, String> {
    require_local(&repo)?;
    crate::git::history::diff_commit_file(&repo, &sha, &path, old_path.as_deref())
}

#[tauri::command]
pub async fn diff_refs_file(
    repo: String,
    base: String,
    head: String,
    path: String,
    old_path: Option<String>,
) -> Result<String, String> {
    require_local(&repo)?;
    crate::git::diff::diff_refs_file(&repo, &base, &head, &path, old_path.as_deref())
}

#[tauri::command]
pub async fn diff_worktree_file(
    repo: String,
    path: String,
    staged: bool,
    old_path: Option<String>,
) -> Result<String, String> {
    require_local(&repo)?;
    crate::git::diff::diff_worktree_file(&repo, &path, staged, old_path.as_deref())
}

#[tauri::command]
pub async fn diff_untracked_file(repo: String, path: String) -> Result<String, String> {
    require_local(&repo)?;
    crate::git::diff::diff_untracked_file(&repo, &path)
}

#[tauri::command]
pub async fn stage_paths(repo: String, paths: Vec<String>) -> Result<(), String> {
    require_local(&repo)?;
    crate::git::diff::stage_paths(&repo, &paths)
}

#[tauri::command]
pub async fn unstage_paths(repo: String, paths: Vec<String>) -> Result<(), String> {
    require_local(&repo)?;
    crate::git::diff::unstage_paths(&repo, &paths)
}

#[tauri::command]
pub fn open_terminal(
    view: Webview,
    window: WindowSession,
    repo: String,
    cols: u16,
    rows: u16,
) -> Result<String, String> {
    require_local(&repo)?;
    crate::terminal::open(view, &window.terminal, repo, cols, rows)
}

#[tauri::command]
pub fn write_terminal(window: WindowSession, id: String, data: String) -> Result<(), String> {
    crate::terminal::write(&window.terminal, &id, &data)
}

#[tauri::command]
pub fn change_terminal_directory(
    window: WindowSession,
    id: String,
    path: String,
) -> Result<(), String> {
    require_local(&path)?;
    crate::terminal::change_directory(&window.terminal, &id, &path)
}

#[tauri::command]
pub fn resize_terminal(
    window: WindowSession,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    crate::terminal::resize(&window.terminal, &id, cols, rows)
}

#[tauri::command]
pub fn close_terminal(view: Webview, window: WindowSession, id: String) {
    crate::terminal::close(&view, &window.terminal, &id);
}

#[cfg(test)]
mod tests {
    use super::{Project, rename_project_list, reorder_project_list, resolve_project_location};

    fn project(path: &str) -> Project {
        Project {
            path: path.into(),
            name: path.rsplit('/').next().unwrap().into(),
            added_at: "2026-01-01T00:00:00Z".into(),
            is_git_repo: true,
        }
    }

    #[test]
    fn reorders_projects_by_the_complete_path_list() {
        let projects = vec![
            project("/repos/first"),
            project("/repos/second"),
            project("/repos/third"),
        ];
        let paths = vec![
            "/repos/third".into(),
            "/repos/first".into(),
            "/repos/second".into(),
        ];

        let ordered = reorder_project_list(&projects, &paths).unwrap();

        let names = ordered.iter().map(|p| p.name.as_str()).collect::<Vec<_>>();
        assert_eq!(names, ["third", "first", "second"]);
    }

    #[test]
    fn rejects_incomplete_duplicate_and_unknown_reorder_paths() {
        let projects = vec![project("/repos/first"), project("/repos/second")];
        let invalid_paths = [
            vec!["/repos/first".into()],
            vec!["/repos/first".into(), "/repos/first".into()],
            vec!["/repos/first".into(), "/repos/unknown".into()],
        ];

        for paths in invalid_paths {
            assert!(reorder_project_list(&projects, &paths).is_err());
        }
    }

    #[test]
    fn renames_only_the_target_project_and_preserves_order() {
        let projects = vec![project("/work/service"), project("/personal/service")];

        let (next, renamed) =
            rename_project_list(&projects, "/personal/service", "  个人后端服务  ").unwrap();

        assert_eq!(renamed.name, "个人后端服务");
        assert_eq!(renamed.path, "/personal/service");
        assert_eq!(next[0].name, "service");
        assert_eq!(next[1].name, "个人后端服务");
        assert_eq!(next[0].path, "/work/service");
        assert_eq!(next[1].path, "/personal/service");
    }

    #[test]
    fn rejects_empty_long_and_unknown_project_renames() {
        let projects = vec![project("/repos/first")];
        assert!(rename_project_list(&projects, "/repos/first", "   ").is_err());
        assert!(rename_project_list(&projects, "/repos/first", &"名".repeat(81)).is_err());
        assert!(rename_project_list(&projects, "/repos/unknown", "新名称").is_err());
    }

    #[test]
    fn accepts_a_non_git_directory() {
        let dir = tempfile::tempdir().unwrap();
        let expected = dir.path().canonicalize().unwrap();

        let (path, is_git_repo) = resolve_project_location(dir.path().to_str().unwrap()).unwrap();

        assert_eq!(path, expected.to_string_lossy());
        assert!(!is_git_repo);
    }

    #[test]
    fn adds_git_root_and_subdirectory_as_distinct_projects() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        crate::git::run_git(Some(root.to_str().unwrap()), &["init", "--quiet"]).unwrap();
        let nested = root.join("nested");
        std::fs::create_dir(&nested).unwrap();
        let config = tempfile::tempdir().unwrap();
        let state = super::AppState::init(config.path().to_owned());

        let parent = super::add_project_to_state(&state, root.to_str().unwrap()).unwrap();
        let child = super::add_project_to_state(&state, nested.to_str().unwrap()).unwrap();

        assert!(parent.is_git_repo);
        assert_eq!(parent.path, root.canonicalize().unwrap().to_string_lossy());
        assert!(!child.is_git_repo);
        assert_eq!(child.path, nested.canonicalize().unwrap().to_string_lossy());
        assert_eq!(child.name, "nested");
        assert!(super::add_project_to_state(&state, &child.path).is_err());

        let restored = super::AppState::init(config.path().to_owned());
        let projects = restored.projects.lock().unwrap();
        assert_eq!(projects.len(), 2);
        assert_eq!(projects[0].path, child.path);
        assert_eq!(projects[1].path, parent.path);
    }
}
