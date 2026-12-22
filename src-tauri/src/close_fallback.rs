//! Observe close requests without taking over Tauri's normal JS save/close protocol.
//! The WebView acknowledges each request before it starts flushing. Only a second
//! unacknowledged close attempt can offer a native way out of a stalled WebView.
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{Manager, Window, WindowEvent};
use tauri_plugin_dialog::{
    DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
};

const RETRY_AFTER: Duration = Duration::from_secs(8);
const ACK_GRACE: Duration = Duration::from_secs(1);
const DISCARD: &str = "Закрити без збереження";

#[derive(Default)]
pub(crate) struct CloseWatch {
    main: Mutex<Attempts>,
    anonymizer: Mutex<Attempts>,
}

impl CloseWatch {
    fn attempts(&self, label: &str) -> &Mutex<Attempts> {
        if label == crate::anon_window::LABEL {
            &self.anonymizer
        } else {
            &self.main
        }
    }
}

#[derive(Default)]
struct Attempts {
    first: Option<Instant>,
    // One outstanding timer or dialog, identified by the first request in its group.
    checking: Option<Instant>,
}

impl Attempts {
    fn request(&mut self, now: Instant) -> Option<Instant> {
        // A new close can arrive after an ack but before the old dialog returns.
        // Remember its start, without scheduling a second dialog.
        let start = *self.first.get_or_insert(now);
        if self.checking.is_some() || now.saturating_duration_since(start) < RETRY_AFTER {
            return None;
        }
        self.checking = Some(start);
        self.checking
    }

    fn acknowledge(&mut self) {
        // A visible OS dialog may still invoke its callback after the WebView
        // recovers. Its eventual response must no longer be able to close.
        self.first = None;
    }

    fn still_waiting(&self, attempt: Instant) -> bool {
        self.first == Some(attempt) && self.checking == Some(attempt)
    }

    fn finish(&mut self, attempt: Instant, response: MessageDialogResult) -> bool {
        if self.checking != Some(attempt) {
            return false;
        }
        self.checking = None;
        if self.first != Some(attempt) {
            return false;
        }
        self.first = None;
        matches!(response, MessageDialogResult::Custom(choice) if choice == DISCARD)
    }
}

#[tauri::command]
pub(crate) fn acknowledge_window_close(window: Window) {
    if let Ok(mut attempts) = window.state::<CloseWatch>().attempts(window.label()).lock() {
        attempts.acknowledge();
    }
}

pub(crate) fn observe(window: &Window, event: &WindowEvent) {
    if !matches!(window.label(), "main" | crate::anon_window::LABEL) {
        return;
    }
    if matches!(event, WindowEvent::Destroyed) {
        acknowledge_window_close(window.clone());
        return;
    }
    if !matches!(event, WindowEvent::CloseRequested { .. }) {
        return;
    }
    let attempt = window
        .state::<CloseWatch>()
        .attempts(window.label())
        .lock()
        .ok()
        .and_then(|mut state| state.request(Instant::now()));
    if let Some(attempt) = attempt {
        let window = window.clone();
        tauri::async_runtime::spawn_blocking(move || {
            // Allow the new request to be acknowledged too. No waiting on the UI thread.
            std::thread::sleep(ACK_GRACE);
            let ui = window.clone();
            if window
                .run_on_main_thread(move || prompt(ui, attempt))
                .is_err()
            {
                finish(&window, attempt, MessageDialogResult::Cancel);
            }
        });
    }
}

fn prompt(window: Window, attempt: Instant) {
    let outstanding = window
        .state::<CloseWatch>()
        .attempts(window.label())
        .lock()
        .is_ok_and(|state| state.still_waiting(attempt));
    if !outstanding {
        finish(&window, attempt, MessageDialogResult::Cancel);
        return;
    }
    // Keep the default button and the OS dismissal/Escape action non-destructive.
    let dialog = window
        .dialog()
        .message("Програма не відповідає на спроби закрити вікно. Якщо закрити його зараз, останні незбережені зміни можуть втратитися.")
        .kind(MessageDialogKind::Warning)
        .title("Вікно не відповідає")
        .buttons(MessageDialogButtons::YesNoCancelCustom(
            "Зачекати".into(),
            DISCARD.into(),
            "Скасувати".into(),
        ));
    #[cfg(desktop)]
    let dialog = dialog.parent(&window);
    dialog.show_with_result(move |response| {
        let ui = window.clone();
        let _ = window.run_on_main_thread(move || finish(&ui, attempt, response));
    });
}

fn finish(window: &Window, attempt: Instant, response: MessageDialogResult) {
    let discard = window
        .state::<CloseWatch>()
        .attempts(window.label())
        .lock()
        .is_ok_and(|mut state| state.finish(attempt, response));
    if discard {
        if let Err(error) = window.destroy() {
            eprintln!("Could not close the unresponsive window: {error}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn discard() -> MessageDialogResult {
        MessageDialogResult::Custom(DISCARD.into())
    }

    #[test]
    fn one_window_cannot_acknowledge_the_other_window_close() {
        let watch = CloseWatch::default();
        let now = Instant::now();
        let main = watch.attempts("main");
        let tool = watch.attempts(crate::anon_window::LABEL);
        main.lock().unwrap().request(now);
        tool.lock().unwrap().request(now);
        tool.lock().unwrap().acknowledge();
        assert!(main.lock().unwrap().request(now + RETRY_AFTER).is_some());
        assert!(tool.lock().unwrap().request(now + RETRY_AFTER).is_none());
    }

    #[test]
    fn responsive_editor_never_opens_the_fallback_even_for_long_saves() {
        let mut attempts = Attempts::default();
        let now = Instant::now();
        assert!(attempts.request(now).is_none());
        attempts.acknowledge();
        assert!(attempts.request(now + RETRY_AFTER * 2).is_none());
        attempts.acknowledge();
        assert!(attempts.request(now + RETRY_AFTER * 4).is_none());
    }

    #[test]
    fn requires_a_late_repeat_and_never_stacks_prompts() {
        let mut attempts = Attempts::default();
        let now = Instant::now();
        assert!(attempts.request(now).is_none());
        assert!(attempts.request(now + Duration::from_secs(7)).is_none());
        let id = attempts.request(now + RETRY_AFTER).unwrap();
        assert!(attempts.still_waiting(id));
        assert!(attempts.request(now + RETRY_AFTER * 2).is_none());
        assert!(attempts.finish(id, discard()));
        assert!(!attempts.finish(id, discard()));
    }

    #[test]
    fn late_ack_or_stale_callback_cannot_discard_a_new_attempt() {
        let mut attempts = Attempts::default();
        let now = Instant::now();
        attempts.request(now);
        let first = attempts.request(now + RETRY_AFTER).unwrap();
        attempts.acknowledge();
        assert!(!attempts.still_waiting(first));
        assert!(!attempts.finish(first, discard()));
        attempts.request(now + RETRY_AFTER * 2);
        let next = attempts.request(now + RETRY_AFTER * 3).unwrap();
        assert!(!attempts.finish(first, discard()));
        assert!(attempts.still_waiting(next));
        attempts.acknowledge();
        assert!(!attempts.finish(next, discard()));
    }

    #[test]
    fn new_request_survives_a_pending_acknowledged_dialog() {
        let mut attempts = Attempts::default();
        let now = Instant::now();
        attempts.request(now);
        let old = attempts.request(now + RETRY_AFTER).unwrap();
        attempts.acknowledge();

        let fresh = now + RETRY_AFTER + Duration::from_millis(100);
        assert!(attempts.request(fresh).is_none());
        assert!(!attempts.finish(old, discard()));
        assert!(attempts.request(fresh + Duration::from_secs(7)).is_none());
        assert_eq!(attempts.request(fresh + RETRY_AFTER), Some(fresh));
        assert!(!attempts.finish(old, discard()));
        assert!(attempts.finish(fresh, discard()));
    }

    #[test]
    fn dismissals_default_and_unknown_buttons_always_keep_the_window() {
        for response in [
            MessageDialogResult::Yes,
            MessageDialogResult::No,
            MessageDialogResult::Ok,
            MessageDialogResult::Cancel,
            MessageDialogResult::Custom("Скасувати".into()),
            MessageDialogResult::Custom("Зачекати".into()),
        ] {
            let mut attempts = Attempts::default();
            let now = Instant::now();
            attempts.request(now);
            let id = attempts.request(now + RETRY_AFTER).unwrap();
            assert!(!attempts.finish(id, response));
            assert!(!attempts.still_waiting(id));
            assert!(attempts.request(now + RETRY_AFTER * 2).is_none());
        }
    }
}
