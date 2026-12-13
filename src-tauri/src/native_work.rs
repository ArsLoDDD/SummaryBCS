//! Bound expensive native commands before scheduling them on Tauri's blocking pool.
//! A slow export or preview must not make local draft saves wait for that export.
use tauri::async_runtime::{spawn_blocking, Mutex};

pub(crate) struct Queue {
    active: Mutex<()>,
    failure: &'static str,
}

pub(crate) static DRAFT: Queue = Queue::new("Не вдалося завершити роботу з чернеткою.");
pub(crate) static ARCHIVE: Queue = Queue::new("Не вдалося завершити роботу з архівом.");
pub(crate) static PREVIEW: Queue = Queue::new("Не вдалося створити перегляд документа.");
pub(crate) static FILES: Queue = Queue::new("Не вдалося завершити роботу з файлом.");

impl Queue {
    const fn new(failure: &'static str) -> Self {
        Self {
            active: Mutex::const_new(()),
            failure,
        }
    }

    pub(crate) async fn run<T: Send + 'static>(
        &'static self,
        operation: impl FnOnce() -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let permit = self.active.lock().await;
        spawn_blocking(move || {
            // Retain the permit even if the webview drops the waiting future.
            let _permit = permit;
            operation()
        })
        .await
        .map_err(|_| self.failure.to_string())?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::mpsc, thread, time::Duration};
    use tauri::async_runtime::{block_on, spawn};

    #[test]
    fn slow_file_work_is_serialized_without_blocking_the_draft_writer() {
        let timeout = Duration::from_secs(5);
        let (ready_tx, ready_rx) = mpsc::channel();
        let (resume_tx, resume_rx) = mpsc::channel();
        let first = spawn(FILES.run(move || {
            assert!(FILES.active.try_lock().is_err());
            ready_tx.send(()).unwrap();
            resume_rx.recv_timeout(timeout).unwrap();
            Ok(())
        }));
        ready_rx.recv_timeout(timeout).unwrap();
        let (second_tx, second_rx) = mpsc::channel();
        let second = spawn(FILES.run(move || {
            second_tx.send(()).unwrap();
            Ok(())
        }));
        let caller = thread::current().id();
        let (draft_tx, draft_rx) = mpsc::channel();
        let draft = spawn(DRAFT.run(move || {
            assert_ne!(thread::current().id(), caller);
            draft_tx.send(()).unwrap();
            Ok(())
        }));
        draft_rx.recv_timeout(timeout).unwrap();
        assert!(second_rx.try_recv().is_err());
        resume_tx.send(()).unwrap();
        for job in [first, second, draft] {
            block_on(job).unwrap().unwrap();
        }
        second_rx.try_recv().unwrap();
    }

    #[test]
    fn failure_preserves_original_message_and_releases_queue() {
        static TEST: Queue = Queue::new("join failure");
        assert_eq!(
            block_on(TEST.run(|| Err::<(), _>("test error".to_owned()))),
            Err("test error".to_owned())
        );
        assert_eq!(block_on(TEST.run(|| Ok(42))), Ok(42));
    }
}
