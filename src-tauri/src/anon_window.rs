use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub(crate) const LABEL: &str = "anonymizer";
const OPEN_ERROR: &str = "Не вдалося відкрити вікно знеособлення документів.";

// Always use a bundled page and an independent private webview. Reopening the
// tool must retain the current in-memory review, even when it is minimized.
#[tauri::command]
pub(crate) async fn open_anonymizer(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    if app.config().identifier != "ua.summarybcs.desktop" || window.label() != "main" {
        return Err(OPEN_ERROR.into());
    }
    if let Some(tool) = app.get_webview_window(LABEL) {
        if tool.is_minimized().map_err(|_| OPEN_ERROR)? {
            tool.unminimize().map_err(|_| OPEN_ERROR)?;
        }
        tool.show().map_err(|_| OPEN_ERROR)?;
        return tool.set_focus().map_err(|_| OPEN_ERROR.into());
    }
    WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("index.html".into()))
        .title("Знеособлення документів")
        .inner_size(1280.0, 860.0)
        .min_inner_size(940.0, 680.0)
        .maximized(true)
        .incognito(true)
        .focused(true)
        .build()
        .map(|_| ())
        .map_err(|_| OPEN_ERROR.into())
}
