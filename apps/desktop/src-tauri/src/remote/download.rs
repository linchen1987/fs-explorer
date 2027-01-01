use super::*;
use crate::windows::WindowSession;
use std::time::{Duration, Instant};
use tauri::ipc::Channel;

#[tauri::command]
pub fn cancel_download(window: WindowSession, id: u32) {
    window.downloads.lock().unwrap().remove(&id);
}

struct Transfer<'a> {
    out: &'a mut tempfile::NamedTempFile,
    progress: Channel<(u64, u64)>,
    window: WindowSession,
    bytes: u64,
    size: u64,
    last: Instant,
}
impl Transfer<'_> {
    fn active(&self) -> bool {
        self.window
            .downloads
            .lock()
            .unwrap()
            .contains(&self.progress.id())
    }
}
impl Write for Transfer<'_> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if !self.active() {
            return Err(std::io::Error::other("下载已取消"));
        }
        let n = self.out.write(buf)?;
        self.bytes += n as u64;
        if self.last.elapsed() >= Duration::from_millis(250) {
            self.progress
                .send((self.bytes, self.size))
                .map_err(std::io::Error::other)?;
            self.last = Instant::now();
        }
        Ok(n)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.out.flush()
    }
}
impl Drop for Transfer<'_> {
    fn drop(&mut self) {
        self.window
            .downloads
            .lock()
            .unwrap()
            .remove(&self.progress.id());
    }
}
#[tauri::command]
pub async fn download_remote(
    view: Webview,
    window: WindowSession,
    progress: Channel<(u64, u64)>,
    state: State<'_, AppState>,
    repo: String,
    path: String,
) -> Result<bool> {
    use tauri_plugin_dialog::DialogExt;
    let r = reader(&state, &repo)?.ok_or("无效远程项目")?;
    if !r.c.allow_download {
        return Err("此连接已关闭下载".into());
    }
    r.key(&path)?;
    let dialog = view
        .dialog()
        .file()
        .set_file_name(path.rsplit('/').next().unwrap());
    tauri::async_runtime::spawn_blocking(move || {
        let Some(dest) = dialog.blocking_save_file() else {
            return Ok(false);
        };
        let dest = dest.into_path().map_err(err)?;
        let size = r.size(&path)?;
        let mut tmp =
            tempfile::NamedTempFile::new_in(dest.parent().ok_or("无效目录")?).map_err(err)?;
        window.downloads.lock().unwrap().insert(progress.id());
        let mut transfer = Transfer {
            out: &mut tmp,
            window,
            progress,
            size,
            bytes: 0,
            last: Instant::now(),
        };
        transfer.progress.send((0, size)).map_err(err)?;
        let result = if r.c.kind == Kind::Ssh {
            sftp::read(&r, &r.key(&path)?, size, 0, size, &mut transfer, true)
        } else {
            r.read(&path, size, 0, size, &mut transfer)
        };
        if !transfer.active() {
            return Ok(false);
        }
        result?;
        drop(transfer);
        tmp.persist(dest).map_err(err)?;
        Ok(true)
    })
    .await
    .map_err(err)?
}
