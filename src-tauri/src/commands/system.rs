use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::SystemInfo;
use crate::services::lan::LanService;
use crate::{show_main, AppState};
use tauri::{AppHandle, Manager, State};

#[tauri::command]
pub fn system_info(app: AppHandle, state: State<'_, AppState>) -> SystemInfo {
    SystemInfo {
        app_version: app.package_info().version.to_string(),
        os: std::env::consts::OS.to_owned(),
        arch: std::env::consts::ARCH.to_owned(),
        data_dir: state.data_dir.display().to_string(),
        settings_path: state.settings.path().display().to_string(),
        scan_supported: LanService::supported(),
        locale: crate::i18n::system_locale(),
    }
}

/// The language of the messages of the backend (`de`, `en`, `en-US` …; anything but English is
/// German).
#[tauri::command]
pub fn set_language(language: String) {
    crate::i18n::set_language(&language);
}

fn parse_hex_rgb(color: &str) -> Option<(u8, u8, u8)> {
    let hex = color.strip_prefix('#')?;
    if hex.len() != 6 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let part = |i: usize| u8::from_str_radix(&hex[i..i + 2], 16).ok();
    Some((part(0)?, part(2)?, part(4)?))
}

/// The native window frame in the colours of the scheme: its background and, with `dark`, a fixed
/// appearance. `dark: null` leaves the appearance to the system. The window starts hidden so a
/// light scheme does not flash dark; the first call shows it.
#[tauri::command]
pub fn set_window_chrome(app: AppHandle, color: String, dark: Option<bool>) -> AppResult<()> {
    let (r, g, b) = parse_hex_rgb(&color)
        .ok_or_else(|| AppError::new(ErrorCode::InvalidInput, "not a #rrggbb colour"))?;
    let Some(window) = app.get_webview_window("main") else {
        return Ok(());
    };
    let io = |e: tauri::Error| AppError::new(ErrorCode::Io, e.to_string());
    let theme = dark.map(|d| {
        if d {
            tauri::Theme::Dark
        } else {
            tauri::Theme::Light
        }
    });
    window.set_theme(theme).map_err(io)?;
    window
        .set_background_color(Some(tauri::window::Color(r, g, b, 255)))
        .map_err(io)?;
    show_main(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::parse_hex_rgb;

    #[test]
    fn only_six_hex_digits_are_a_colour() {
        assert_eq!(parse_hex_rgb("#14171c"), Some((0x14, 0x17, 0x1c)));
        assert_eq!(parse_hex_rgb("#FFF"), None);
        assert_eq!(parse_hex_rgb("14171c"), None);
        assert_eq!(parse_hex_rgb("#14171g"), None);
        assert_eq!(parse_hex_rgb("#ä4171"), None);
    }
}
