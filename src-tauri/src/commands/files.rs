use crate::error::{AppError, AppResult, ErrorCode};
use std::io::Read;
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

/// The largest text the frontend may have written to a file (exports, reports).
pub const MAX_EXPORT_BYTES: usize = 64 * 1024 * 1024;

/// A file name proposal without path parts or odd characters.
fn safe_name(name: &str, fallback: &str) -> String {
    let name: String = name
        .chars()
        .filter(|c| c.is_alphanumeric() || matches!(c, '.' | '-' | '_' | ' '))
        .take(120)
        .collect();
    let name = name.trim_start_matches('.').trim().to_owned();
    if name.is_empty() {
        fallback.to_owned()
    } else {
        name
    }
}

/// Asks where to save (native dialog) and writes `content` there. `None` when cancelled. The path
/// comes from the dialog only, never from the frontend.
pub async fn save_with_dialog(
    app: &AppHandle,
    default_name: &str,
    content: String,
) -> AppResult<Option<String>> {
    save_bytes_with_dialog(app, default_name, content.into_bytes()).await
}

pub async fn save_bytes_with_dialog(
    app: &AppHandle,
    default_name: &str,
    content: Vec<u8>,
) -> AppResult<Option<String>> {
    if content.len() > MAX_EXPORT_BYTES {
        return Err(AppError::invalid("die Datei ist zu groß"));
    }
    let Some(path) = pick_save_path(app, default_name).await? else {
        return Ok(None);
    };
    let written = path.clone();
    tauri::async_runtime::spawn_blocking(move || std::fs::write(&written, content))
        .await
        .map_err(|e| AppError::new(ErrorCode::Io, e.to_string()))?
        .map_err(|e| AppError::from_io(&e, &path))?;
    Ok(Some(path.display().to_string()))
}

/// Asks where to save (native dialog). `None` when cancelled.
pub async fn pick_save_path(
    app: &AppHandle,
    default_name: &str,
) -> AppResult<Option<std::path::PathBuf>> {
    let name = safe_name(default_name, "export.txt");
    let app = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Speichern unter")
            .set_file_name(&name)
            .blocking_save_file()
    })
    .await
    .map_err(|e| AppError::new(ErrorCode::Io, e.to_string()))?;
    let Some(picked) = picked else {
        return Ok(None);
    };
    picked
        .into_path()
        .map(Some)
        .map_err(|e| AppError::invalid(e.to_string()))
}

/// Asks for a file (native dialog) and reads it as text, at most `max` bytes.
pub async fn open_text_with_dialog(
    app: &AppHandle,
    title: &str,
    filters: &[(&str, &[&str])],
    max: u64,
) -> AppResult<Option<String>> {
    let Some(path) = pick_file(app, title, filters).await? else {
        return Ok(None);
    };
    tauri::async_runtime::spawn_blocking(move || {
        let file = std::fs::File::open(&path).map_err(|e| AppError::from_io(&e, &path))?;
        let mut bytes = Vec::new();
        file.take(max + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| AppError::from_io(&e, &path))?;
        if bytes.len() as u64 > max {
            return Err(AppError::invalid("die Datei ist zu groß").with_path(&path));
        }
        Ok(Some(String::from_utf8_lossy(&bytes).into_owned()))
    })
    .await
    .map_err(|e| AppError::new(ErrorCode::Io, e.to_string()))?
}

/// The native "open file" dialog; `None` when cancelled.
pub async fn pick_file(
    app: &AppHandle,
    title: &str,
    filters: &[(&str, &[&str])],
) -> AppResult<Option<std::path::PathBuf>> {
    let mut dialog = app.dialog().file().set_title(title);
    for (name, extensions) in filters {
        dialog = dialog.add_filter(*name, extensions);
    }
    let picked = tauri::async_runtime::spawn_blocking(move || dialog.blocking_pick_file())
        .await
        .map_err(|e| AppError::new(ErrorCode::Io, e.to_string()))?;
    match picked {
        Some(p) => p
            .into_path()
            .map(Some)
            .map_err(|e| AppError::invalid(e.to_string())),
        None => Ok(None),
    }
}

/// Asks where to save `content` (native dialog) and writes it there. `null` when cancelled.
#[tauri::command]
pub async fn file_save_text(
    app: AppHandle,
    default_name: String,
    content: String,
) -> AppResult<Option<String>> {
    save_with_dialog(&app, &default_name, content).await
}

#[cfg(test)]
mod tests {
    use super::safe_name;

    #[test]
    fn a_proposed_name_has_no_path() {
        assert_eq!(safe_name("../../etc/passwd", "x"), "etcpasswd");
        assert_eq!(safe_name("Scan 1.csv", "x"), "Scan 1.csv");
        assert_eq!(safe_name("", "export.txt"), "export.txt");
        assert_eq!(safe_name("...", "x"), "x");
    }
}
