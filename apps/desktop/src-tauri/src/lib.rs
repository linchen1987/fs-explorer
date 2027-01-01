mod clipboard;
mod commands;
mod files;
mod git;
mod preview;
mod search;
mod state;
mod terminal;
mod windows;

use state::AppState;
use tauri::Manager;
use windows::WindowSessions;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_filter(|label| label == "main")
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // 支持通过 FS_EXPLORER_CONFIG_DIR 覆盖配置目录（保留旧变量兼容便携化配置）。
            let config_override = std::env::var("FS_EXPLORER_CONFIG_DIR")
                .ok()
                .filter(|dir| !dir.is_empty())
                .or_else(|| {
                    std::env::var("GIT_GUI_CONFIG_DIR")
                        .ok()
                        .filter(|dir| !dir.is_empty())
                });
            let (config_dir, legacy_config_dir) = match config_override {
                Some(dir) => (std::path::PathBuf::from(dir), None),
                None => {
                    let dir = app.path().app_config_dir()?;
                    let legacy = dir.parent().map(|parent| parent.join("com.gitgui.desktop"));
                    (dir, legacy)
                }
            };
            app.manage(AppState::init_with_legacy(config_dir, legacy_config_dir));
            let sessions = WindowSessions::default();
            sessions.register("main", None);
            app.manage(sessions);
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                window.state::<WindowSessions>().remove(window.label());
            }
        })
        .invoke_handler(tauri::generate_handler![
            windows::open_project_window,
            commands::git_version,
            commands::restart_app,
            commands::list_projects,
            commands::add_project,
            commands::remove_project,
            commands::rename_project,
            commands::reorder_projects,
            commands::list_project_directory,
            commands::search_project_files,
            commands::search_project_content,
            commands::get_project_path_size,
            commands::get_project_path_mtime,
            preview::html_preview,
            commands::read_project_file,
            commands::read_sqlite,
            commands::read_project_text_page,
            commands::save_project_file,
            commands::create_project_path,
            commands::rename_project_path,
            commands::open_in_file_manager,
            commands::delete_project_path,
            commands::copy_files_to_clipboard,
            commands::get_worktree_status,
            commands::list_branches,
            commands::compare_refs,
            commands::list_commits,
            commands::get_commit_changes,
            commands::diff_commit_file,
            commands::diff_refs_file,
            commands::diff_worktree_file,
            commands::diff_untracked_file,
            commands::stage_paths,
            commands::unstage_paths,
            commands::open_terminal,
            commands::write_terminal,
            commands::change_terminal_directory,
            commands::resize_terminal,
            commands::close_terminal,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
