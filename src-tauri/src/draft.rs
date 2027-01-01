use aes_gcm::{
    aead::{AeadInPlace, KeyInit},
    Aes256Gcm, Key, Nonce, Tag,
};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

const MAGIC: &[u8] = b"BCSDRAFT1";
const KEY_LENGTH: usize = 32;
const NONCE_LENGTH: usize = 12;
const MAX_DRAFT_SIZE: usize = 20 * 1024 * 1024;
const AUTHENTICATION_TAG_LENGTH: usize = 16;
const MAX_STORED_SIZE: usize =
    MAGIC.len() + NONCE_LENGTH + MAX_DRAFT_SIZE + AUTHENTICATION_TAG_LENGTH;
static DRAFT_ACCESS: Mutex<()> = Mutex::new(());
const PROFILE_LOCK_FILE: &str = ".bcs-workspace.lock";

#[path = "draft_transfer.rs"]
pub(crate) mod transfer;
#[path = "draft_json.rs"]
mod validation;

fn safe_variant(variant: &str) -> Result<&str, String> {
    match variant {
        "template"
        | "editor"
        | "strips"
        | "strips-registry"
        | "crew-register-editor"
        | "pbd-editor"
        | "payments-editor"
        | "br-editor"
        | "br-text-catalog"
        | "pbd-summary"
        | "launch-acts"
        | "payments-summary"
        | "summary-settings"
        | "summary-locations"
        | "history-bcs"
        | "history-crew-register" => Ok(variant),
        _ => Err("Невідомий тип чернетки.".into()),
    }
}

fn app_data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|_| "Не вдалося визначити системну папку програми.".to_string())?;
    fs::create_dir_all(&directory)
        .map_err(|_| "Не вдалося створити системну папку програми.".to_string())?;
    Ok(directory)
}

#[cfg(unix)]
fn private_options() -> OpenOptions {
    use std::os::unix::fs::OpenOptionsExt;
    let mut options = OpenOptions::new();
    options.write(true).create_new(true).mode(0o600);
    options
}

// Refuse special files before opening them. Reading a pipe in the profile could
// otherwise stall all draft saves, while following a link could change other data.
fn regular_file_size(path: &Path) -> Result<Option<u64>, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() => Ok(Some(meta.len())),
        Ok(_) => Err(
            "Замість локального файла даних виявлено каталог або посилання. Дані не змінено."
                .into(),
        ),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("Не вдалося перевірити локальний файл даних.".into()),
    }
}

#[cfg(not(unix))]
fn private_options() -> OpenOptions {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    options
}

/// Never remove this file: a second inode would permit two simultaneous locks.
/// The OS releases the lock when the handle closes, including after a crash.
fn profile_lock(directory: &Path) -> Result<File, String> {
    fs::create_dir_all(directory)
        .map_err(|_| "Не вдалося відкрити папку збережених даних.".to_string())?;
    let path = directory.join(PROFILE_LOCK_FILE);
    let file = match private_options().open(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            let metadata = fs::symlink_metadata(&path)
                .map_err(|_| "Не вдалося перевірити блокування даних.".to_string())?;
            if metadata.file_type().is_symlink() || !metadata.is_file() {
                return Err("Некоректний файл блокування даних. Початкові дані не змінено.".into());
            }
            OpenOptions::new()
                .read(true)
                .write(true)
                .open(&path)
                .map_err(|_| "Не вдалося відкрити блокування даних.".to_string())?
        }
        Err(_) => return Err("Не вдалося підготувати блокування даних.".into()),
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|_| "Не вдалося захистити файл блокування даних.".to_string())?;
    }
    file.try_lock().map_err(|_| {
        "Дані відкриті іншою копією програми; завершіть операцію та повторіть спробу.".to_string()
    })?;
    Ok(file)
}

fn write_private(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut suffix = [0u8; 8];
    getrandom::getrandom(&mut suffix)
        .map_err(|_| "Не вдалося підготувати збереження чернетки.".to_string())?;
    let suffix = u64::from_le_bytes(suffix);
    let filename = path
        .file_name()
        .ok_or_else(|| "Неправильний шлях чернетки.".to_string())?
        .to_string_lossy();
    let temporary = path.with_file_name(format!(".{filename}.{suffix:016x}.tmp"));
    let mut file = private_options()
        .open(&temporary)
        .map_err(|_| "Не вдалося записати захищену чернетку.".to_string())?;
    let result = (|| {
        file.write_all(bytes)
            .and_then(|_| file.sync_all())
            .map_err(|_| "Не вдалося записати захищену чернетку.".to_string())?;
        drop(file);
        fs::rename(&temporary, path)
            .map_err(|_| "Не вдалося оновити захищену чернетку.".to_string())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

fn load_key(directory: &Path) -> Result<[u8; KEY_LENGTH], String> {
    let path = directory.join(".bcs-draft.key");
    if regular_file_size(&path)? != Some(KEY_LENGTH as u64) {
        return Err("Ключ чернетки відсутній або пошкоджений. Дані не змінено.".into());
    }
    let mut bytes = Vec::new();
    File::open(&path)
        .and_then(|file| file.take((KEY_LENGTH + 1) as u64).read_to_end(&mut bytes))
        .map_err(|_| "Не вдалося прочитати ключ чернетки. Існуючі дані не змінено.".to_string())?;
    let key = bytes
        .try_into()
        .map_err(|_| "Ключ чернетки пошкоджений.".to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600))
            .map_err(|_| "Не вдалося захистити ключ чернетки.".to_string())?;
    }
    Ok(key)
}

fn load_or_create_key(directory: &Path) -> Result<[u8; KEY_LENGTH], String> {
    let path = directory.join(".bcs-draft.key");
    if regular_file_size(&path)?.is_some() {
        return load_key(directory);
    }

    // Never replace a missing key while any encrypted workspace still exists.
    // Doing so would make a recoverable draft inaccessible and permit overwriting it.
    for entry in fs::read_dir(directory)
        .map_err(|_| "Не вдалося перевірити збережені чернетки.".to_string())?
    {
        let entry = entry.map_err(|_| "Не вдалося перевірити збережені чернетки.".to_string())?;
        if entry
            .path()
            .extension()
            .is_some_and(|extension| extension == "bcsdata" || extension == "bcsbackup")
        {
            return Err("Ключ чернетки відсутній. Існуючі дані не змінено.".into());
        }
    }

    let mut key = [0u8; KEY_LENGTH];
    getrandom::getrandom(&mut key)
        .map_err(|_| "Не вдалося створити ключ шифрування.".to_string())?;
    write_private(&path, &key)?;
    transfer::sync_directory(directory)?;
    Ok(key)
}

fn draft_path(directory: &Path, variant: &str) -> PathBuf {
    directory.join(format!("workspace-{variant}.bcsdata"))
}

pub fn save(app: tauri::AppHandle, variant: String, payload: String) -> Result<(), String> {
    let directory = app_data_dir(&app)?;
    save_to_directory(&directory, &variant, &payload)
}

fn save_to_directory(directory: &Path, variant: &str, payload: &str) -> Result<(), String> {
    let variant = safe_variant(variant)?;
    let _access = DRAFT_ACCESS
        .lock()
        .map_err(|_| "Збереження чернетки тимчасово недоступне.".to_string())?;
    fs::create_dir_all(directory)
        .map_err(|_| "Не вдалося створити системну папку програми.".to_string())?;
    let _profile = profile_lock(directory)?;
    transfer::recover_pending_unlocked(directory)?;
    let path = draft_path(directory, variant);
    if let Some(size) = regular_file_size(&path)? {
        check_stored_size(size)?;
    }
    let stored = encode_payload_unlocked(directory, variant, payload)?;
    write_private(&path, &stored)?;
    // A successful save acknowledges both the flushed file and its new name.
    transfer::sync_directory(directory)
}

fn encode_payload_unlocked(
    directory: &Path,
    variant: &str,
    payload: &str,
) -> Result<Vec<u8>, String> {
    if payload.len() > MAX_DRAFT_SIZE {
        return Err("Чернетка завелика для автоматичного збереження.".into());
    }
    validation::validate(payload).map_err(|_| "Чернетка має неправильний формат.".to_string())?;

    let key_bytes = load_or_create_key(directory)?;
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key_bytes));
    let mut nonce_bytes = [0u8; NONCE_LENGTH];
    getrandom::getrandom(&mut nonce_bytes)
        .map_err(|_| "Не вдалося створити шифр чернетки.".to_string())?;
    // Keep the BCSDRAFT1 layout while avoiding a second full ciphertext buffer.
    let offset = MAGIC.len() + NONCE_LENGTH;
    let mut stored = Vec::with_capacity(offset + payload.len() + AUTHENTICATION_TAG_LENGTH);
    stored.extend_from_slice(MAGIC);
    stored.extend_from_slice(&nonce_bytes);
    stored.extend_from_slice(payload.as_bytes());
    let tag = cipher
        .encrypt_in_place_detached(
            Nonce::from_slice(&nonce_bytes),
            variant.as_bytes(),
            &mut stored[offset..],
        )
        .map_err(|_| "Не вдалося зашифрувати чернетку.".to_string())?;
    stored.extend_from_slice(&tag);
    Ok(stored)
}

pub fn load(app: tauri::AppHandle, variant: String) -> Result<Option<String>, String> {
    let directory = app_data_dir(&app)?;
    load_from_directory(&directory, &variant)
}

pub fn backup(app: tauri::AppHandle, variant: String) -> Result<Option<String>, String> {
    let directory = app_data_dir(&app)?;
    backup_to_directory(&directory, &variant)
}

fn backup_to_directory(directory: &Path, variant: &str) -> Result<Option<String>, String> {
    let variant = safe_variant(variant)?;
    let _access = DRAFT_ACCESS
        .lock()
        .map_err(|_| "Резервне копіювання чернетки тимчасово недоступне.".to_string())?;
    let _profile = profile_lock(directory)?;
    transfer::recover_pending_unlocked(directory)?;
    backup_to_directory_unlocked(directory, variant)
}

fn backup_to_directory_unlocked(directory: &Path, variant: &str) -> Result<Option<String>, String> {
    let original_path = draft_path(directory, variant);
    if regular_file_size(&original_path)?.is_none() {
        return Ok(None);
    }
    let mut stored = Vec::new();
    File::open(&original_path)
        .and_then(|file| {
            file.take((MAX_STORED_SIZE + 1) as u64)
                .read_to_end(&mut stored)
        })
        .map_err(|_| "Не вдалося прочитати чернетку для резервного копіювання.".to_string())?;
    if stored.len() > MAX_STORED_SIZE {
        return Err("Збережена чернетка завелика для резервного копіювання.".into());
    }
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "Не вдалося визначити час резервного копіювання.".to_string())?
        .as_millis();
    let mut suffix = [0u8; 8];
    getrandom::getrandom(&mut suffix)
        .map_err(|_| "Не вдалося підготувати резервну копію чернетки.".to_string())?;
    let suffix = u64::from_le_bytes(suffix);
    let backup_path = directory.join(format!(
        "workspace-{variant}-{timestamp}-{suffix:016x}.bcsbackup"
    ));
    write_private(&backup_path, &stored)?;
    transfer::sync_directory(directory)?;
    Ok(Some(backup_path.to_string_lossy().into_owned()))
}

fn load_from_directory(directory: &Path, variant: &str) -> Result<Option<String>, String> {
    let variant = safe_variant(variant)?;
    let _access = DRAFT_ACCESS
        .lock()
        .map_err(|_| "Читання чернетки тимчасово недоступне.".to_string())?;
    let _profile = profile_lock(directory)?;
    transfer::recover_pending_unlocked(directory)?;
    load_from_directory_unlocked(directory, variant)
}

fn check_stored_size(size: u64) -> Result<(), String> {
    let overhead = MAGIC.len() + NONCE_LENGTH + AUTHENTICATION_TAG_LENGTH;
    if size <= overhead as u64 || size > MAX_STORED_SIZE as u64 {
        return Err("Захищена чернетка пошкоджена. Дані не змінено.".into());
    }
    Ok(())
}

fn load_from_directory_unlocked(directory: &Path, variant: &str) -> Result<Option<String>, String> {
    let path = draft_path(directory, variant);
    let Some(size) = regular_file_size(&path)? else {
        return Ok(None);
    };
    check_stored_size(size)?;
    let read_error = "Не вдалося прочитати захищену чернетку.";
    let file = File::open(&path).map_err(|_| read_error)?;
    let mut stored = Vec::with_capacity(size as usize + 1);
    file.take(size + 1)
        .read_to_end(&mut stored)
        .map_err(|_| read_error)?;
    if stored.len() != size as usize || !stored.starts_with(MAGIC) {
        return Err("Захищена чернетка пошкоджена.".into());
    }

    let key_bytes = load_key(directory)?;
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key_bytes));
    let offset = MAGIC.len() + NONCE_LENGTH;
    let end = stored.len() - AUTHENTICATION_TAG_LENGTH;
    let (body, tag) = stored.split_at_mut(end);
    let (header, ciphertext) = body.split_at_mut(offset);
    cipher
        .decrypt_in_place_detached(
            Nonce::from_slice(&header[MAGIC.len()..]),
            variant.as_bytes(),
            ciphertext,
            Tag::from_slice(tag),
        )
        .map_err(|_| "Не вдалося розшифрувати чернетку.".to_string())?;
    stored.copy_within(offset..end, 0);
    stored.truncate(end - offset);
    let payload =
        String::from_utf8(stored).map_err(|_| "Захищена чернетка пошкоджена.".to_string())?;
    validation::validate(&payload)
        .map_err(|_| "Захищена чернетка має неправильний формат.".to_string())?;
    Ok(Some(payload))
}

#[cfg(test)]
mod tests {
    use super::*;
    use aes_gcm::aead::{Aead, Payload};
    use serde_json::json;

    fn data_file_count(directory: &Path) -> usize {
        fs::read_dir(directory)
            .unwrap()
            .filter(|entry| entry.as_ref().unwrap().file_name() != PROFILE_LOCK_FILE)
            .count()
    }

    #[test]
    fn abrupt_exit_keeps_the_last_complete_encrypted_revision() {
        const CHILD: &str = "SUMMARY_BCS_TEST_INTERRUPTED_SAVE";
        const LAST: &str = r#"{"revision":2,"text":"Збережено"}"#;
        if std::env::var_os(CHILD).is_some() {
            let path = Path::new("isolated-draft");
            fs::create_dir(path).unwrap();
            save_to_directory(path, "editor", r#"{"revision":1}"#).unwrap();
            save_to_directory(path, "editor", LAST).unwrap();
            let _lock = profile_lock(path).unwrap();
            let next = encode_payload_unlocked(path, "editor", r#"{"revision":3}"#).unwrap();
            let mut temp = private_options()
                .open(path.join(".workspace-editor.bcsdata.0000000000000000.tmp"))
                .unwrap();
            temp.write_all(&next[..next.len() / 2]).unwrap();
            temp.sync_all().unwrap();
            // No cleanup or destructors, and the OS must release the profile lock.
            std::process::exit(77);
        }
        let directory = tempfile::tempdir().unwrap();
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "draft::tests::abrupt_exit_keeps_the_last_complete_encrypted_revision",
            ])
            .current_dir(directory.path())
            .env(CHILD, "1")
            .status()
            .unwrap();
        assert_eq!(status.code(), Some(77));
        let path = directory.path().join("isolated-draft");
        assert_eq!(
            load_from_directory(&path, "editor").unwrap().as_deref(),
            Some(LAST)
        );
        save_to_directory(&path, "editor", r#"{"revision":4}"#).unwrap();
        assert_eq!(
            load_from_directory(&path, "editor").unwrap().as_deref(),
            Some(r#"{"revision":4}"#)
        );
    }

    #[test]
    fn truncated_file_is_not_replaced_by_a_new_snapshot() {
        let directory = tempfile::tempdir().unwrap();
        save_to_directory(directory.path(), "editor", "{}").unwrap();
        let file = draft_path(directory.path(), "editor");
        fs::write(&file, MAGIC).unwrap();
        assert!(load_from_directory(directory.path(), "editor").is_err());
        assert!(save_to_directory(directory.path(), "editor", "{}").is_err());
        assert_eq!(fs::read(file).unwrap(), MAGIC);
    }

    #[cfg(unix)]
    #[test]
    fn redirected_data_and_key_are_not_followed_or_replaced() {
        use std::os::unix::fs::symlink;
        let directory = tempfile::tempdir().unwrap();
        let file = draft_path(directory.path(), "editor");
        let absent = directory.path().join("missing");
        symlink(&absent, &file).unwrap();
        assert!(load_from_directory(directory.path(), "editor").is_err());
        assert!(save_to_directory(directory.path(), "editor", "{}").is_err());
        assert!(file.is_symlink());
        fs::remove_file(file).unwrap();
        let key = directory.path().join(".bcs-draft.key");
        symlink(&absent, &key).unwrap();
        assert!(save_to_directory(directory.path(), "editor", "{}").is_err());
        assert!(key.is_symlink());
        assert!(!absent.exists());
    }

    #[test]
    fn disk_round_trip_preserves_complete_editor_data_after_reload() {
        let directory = tempfile::tempdir().unwrap();
        let payload = json!({
            "version": 2,
            "unitName": "1 РУБАК",
            "reportDate": "2026-10-08",
            "authorizedCount": 78,
            "blocks": [{
                "id": "crew-1", "kind": "crew", "title": "СОКІЛ",
                "positionId": "position-1", "officialCount": 1, "actualCount": 3,
                "people": [{"id": "person-1", "rank": "солдат", "name": "ТЕСТЕНКО Іван Петрович", "location": "ПУ"}]
            }],
            "positions": [
                {"id": "position-1", "name": "ПОЗИЦІЯ СОКІЛ", "bro": "БРО 1", "sector": "ПІВНІЧ"},
                {"id": "position-unused", "name": "РЕЗЕРВ", "bro": "БРО 2", "sector": "ПІВДЕНЬ"}
            ]
        });
        let serialized = serde_json::to_string(&payload).unwrap();
        save_to_directory(directory.path(), "editor", &serialized).unwrap();
        let stored = fs::read(draft_path(directory.path(), "editor")).unwrap();
        assert!(stored.starts_with(MAGIC));
        assert!(!stored
            .windows("ТЕСТЕНКО".len())
            .any(|bytes| bytes == "ТЕСТЕНКО".as_bytes()));
        // The reader reconstructs everything from disk; no application state is shared.
        let reloaded = load_from_directory(directory.path(), "editor")
            .unwrap()
            .unwrap();
        assert_eq!(reloaded, serialized);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&reloaded).unwrap(),
            payload
        );
    }

    #[test]
    fn replacing_existing_draft_keeps_latest_payload_and_same_key() {
        let directory = tempfile::tempdir().unwrap();
        save_to_directory(
            directory.path(),
            "editor",
            r#"{"revision":1,"old":"value"}"#,
        )
        .unwrap();
        let key_path = directory.path().join(".bcs-draft.key");
        let original_key = fs::read(&key_path).unwrap();
        let newest = r#"{"revision":2,"positions":[{"id":"unused"}],"blocks":[]}"#;
        save_to_directory(directory.path(), "editor", newest).unwrap();
        assert_eq!(fs::read(&key_path).unwrap(), original_key);
        assert_eq!(
            load_from_directory(directory.path(), "editor")
                .unwrap()
                .as_deref(),
            Some(newest)
        );
        assert_eq!(data_file_count(directory.path()), 2);
    }

    #[test]
    fn concurrent_saves_are_complete_and_final_save_wins() {
        let directory = tempfile::tempdir().unwrap();
        std::thread::scope(|scope| {
            for revision in 0..12 {
                let path = directory.path();
                scope.spawn(move || {
                    let payload =
                        json!({"revision": revision, "people": ["ТЕСТЕНКО Іван"]}).to_string();
                    save_to_directory(path, "editor", &payload).unwrap();
                    let loaded = load_from_directory(path, "editor").unwrap().unwrap();
                    let loaded: serde_json::Value = serde_json::from_str(&loaded).unwrap();
                    assert!(loaded["revision"].as_u64().unwrap() < 12);
                    assert_eq!(loaded["people"], json!(["ТЕСТЕНКО Іван"]));
                });
            }
        });
        let final_payload = r#"{"revision":12,"complete":true}"#;
        save_to_directory(directory.path(), "editor", final_payload).unwrap();
        assert_eq!(
            load_from_directory(directory.path(), "editor")
                .unwrap()
                .as_deref(),
            Some(final_payload)
        );
        assert_eq!(data_file_count(directory.path()), 2);
    }

    #[test]
    fn variants_keep_independent_encrypted_workspaces() {
        let directory = tempfile::tempdir().unwrap();
        let variants = [
            "editor",
            "template",
            "strips",
            "strips-registry",
            "crew-register-editor",
            "pbd-editor",
            "payments-editor",
            "br-editor",
            "pbd-summary",
            "launch-acts",
            "payments-summary",
            "summary-settings",
            "summary-locations",
            "history-bcs",
            "history-crew-register",
        ];
        for variant in variants {
            let payload = json!({"variant": variant}).to_string();
            save_to_directory(directory.path(), variant, &payload).unwrap();
        }
        for variant in variants {
            let payload = load_from_directory(directory.path(), variant)
                .unwrap()
                .unwrap();
            assert_eq!(
                serde_json::from_str::<serde_json::Value>(&payload).unwrap(),
                json!({"variant": variant})
            );
        }
    }

    #[test]
    fn adding_crew_documents_and_history_keeps_existing_editor_bytes_and_key() {
        let directory = tempfile::tempdir().unwrap();
        save_to_directory(
            directory.path(),
            "editor",
            r#"{"version":1,"unitName":"Тестова рота"}"#,
        )
        .unwrap();
        let original = fs::read(draft_path(directory.path(), "editor")).unwrap();
        let key = fs::read(directory.path().join(".bcs-draft.key")).unwrap();
        let payload = serde_json::json!({"version":1,"reportDate":"2026-12-08","unitName":"Тестовий підрозділ","rows":[{"id":"a","unit":"Тестовий підрозділ","aircraft":"Борт 001","crew":"Тестовий екіпаж","commander":"ПРИКЛАД Іван","members":"ПРИКЛАД Іван\nТЕСТОВИЙ Петро"}]}).to_string();
        for variant in [
            "crew-register-editor",
            "pbd-editor",
            "payments-editor",
            "history-bcs",
            "history-crew-register",
        ] {
            save_to_directory(directory.path(), variant, &payload).unwrap();
            assert_eq!(
                load_from_directory(directory.path(), variant)
                    .unwrap()
                    .unwrap(),
                payload
            );
            assert!(!fs::read(draft_path(directory.path(), variant))
                .unwrap()
                .windows("ПРИКЛАД".len())
                .any(|bytes| bytes == "ПРИКЛАД".as_bytes()));
        }
        assert_eq!(
            fs::read(draft_path(directory.path(), "editor")).unwrap(),
            original
        );
        assert_eq!(
            fs::read(directory.path().join(".bcs-draft.key")).unwrap(),
            key
        );
        fs::copy(
            draft_path(directory.path(), "history-bcs"),
            draft_path(directory.path(), "history-crew-register"),
        )
        .unwrap();
        assert!(load_from_directory(directory.path(), "history-crew-register").is_err());
    }

    #[test]
    fn missing_key_never_creates_new_key_or_overwrites_existing_draft() {
        let directory = tempfile::tempdir().unwrap();
        save_to_directory(directory.path(), "editor", r#"{"original":true}"#).unwrap();
        let path = draft_path(directory.path(), "editor");
        let original = fs::read(&path).unwrap();
        let key_path = directory.path().join(".bcs-draft.key");
        fs::remove_file(&key_path).unwrap();
        assert!(load_from_directory(directory.path(), "editor").is_err());
        assert!(save_to_directory(directory.path(), "editor", r#"{"replacement":true}"#).is_err());
        assert!(save_to_directory(directory.path(), "strips", r#"{"other":true}"#).is_err());
        assert!(!key_path.exists());
        assert_eq!(fs::read(&path).unwrap(), original);
    }

    #[test]
    fn empty_workspace_load_does_not_create_a_key_or_draft() {
        let directory = tempfile::tempdir().unwrap();
        assert_eq!(
            load_from_directory(directory.path(), "editor").unwrap(),
            None
        );
        assert_eq!(data_file_count(directory.path()), 0);
    }

    #[test]
    fn backup_keeps_original_encrypted_bytes_and_survives_replacement() {
        let directory = tempfile::tempdir().unwrap();
        let payload = r#"{"original":true,"unitName":"ТЕСТОВИЙ ПІДРОЗДІЛ"}"#;
        save_to_directory(directory.path(), "editor", payload).unwrap();
        let original_path = draft_path(directory.path(), "editor");
        let original = fs::read(&original_path).unwrap();
        let backup_path = backup_to_directory(directory.path(), "editor")
            .unwrap()
            .unwrap();
        let backup_path = PathBuf::from(backup_path);
        assert_eq!(backup_path.extension().unwrap(), "bcsbackup");
        assert_eq!(fs::read(&backup_path).unwrap(), original);
        assert_eq!(fs::read(&original_path).unwrap(), original);
        save_to_directory(directory.path(), "editor", r#"{"replacement":true}"#).unwrap();
        assert_eq!(fs::read(&backup_path).unwrap(), original);
        let another_backup = backup_to_directory(directory.path(), "editor")
            .unwrap()
            .unwrap();
        assert_ne!(PathBuf::from(another_backup), backup_path);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&backup_path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
    }

    #[test]
    fn backup_of_empty_workspace_creates_no_draft_or_key() {
        let directory = tempfile::tempdir().unwrap();
        assert_eq!(
            backup_to_directory(directory.path(), "editor").unwrap(),
            None
        );
        assert_eq!(data_file_count(directory.path()), 0);
    }

    #[test]
    fn oversized_stored_file_is_rejected_without_modifying_it() {
        let directory = tempfile::tempdir().unwrap();
        let path = draft_path(directory.path(), "editor");
        let file = File::create(&path).unwrap();
        file.set_len((MAX_STORED_SIZE + 1) as u64).unwrap();
        assert!(load_from_directory(directory.path(), "editor").is_err());
        assert_eq!(
            fs::metadata(&path).unwrap().len(),
            (MAX_STORED_SIZE + 1) as u64
        );
        assert!(!directory.path().join(".bcs-draft.key").exists());
    }

    #[test]
    fn invalid_payload_and_failed_rename_preserve_previous_data() {
        let directory = tempfile::tempdir().unwrap();
        let payload = r#"{"original":true}"#;
        save_to_directory(directory.path(), "editor", payload).unwrap();
        let original = fs::read(draft_path(directory.path(), "editor")).unwrap();
        assert!(save_to_directory(directory.path(), "editor", "not JSON").is_err());
        assert_eq!(
            fs::read(draft_path(directory.path(), "editor")).unwrap(),
            original
        );
        let blocked_target = draft_path(directory.path(), "strips");
        fs::create_dir(&blocked_target).unwrap();
        assert!(save_to_directory(directory.path(), "strips", payload).is_err());
        assert!(blocked_target.is_dir());
        assert_eq!(data_file_count(directory.path()), 3);
        assert_eq!(
            load_from_directory(directory.path(), "editor")
                .unwrap()
                .as_deref(),
            Some(payload)
        );
    }

    #[test]
    fn corrupted_draft_is_reported_without_modifying_disk() {
        let directory = tempfile::tempdir().unwrap();
        save_to_directory(directory.path(), "editor", r#"{"original":true}"#).unwrap();
        let path = draft_path(directory.path(), "editor");
        let mut stored = fs::read(&path).unwrap();
        let last = stored.len() - 1;
        stored[last] ^= 1;
        fs::write(&path, &stored).unwrap();
        assert!(load_from_directory(directory.path(), "editor").is_err());
        assert_eq!(fs::read(&path).unwrap(), stored);
    }

    #[test]
    fn existing_bcsdraft1_format_remains_readable() {
        let directory = tempfile::tempdir().unwrap();
        let key = [7u8; KEY_LENGTH];
        let nonce = [3u8; NONCE_LENGTH];
        let payload = r#"{"unitName":"СТАРА ЧЕРНЕТКА","blocks":[]}"#;
        let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key));
        let ciphertext = cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: payload.as_bytes(),
                    aad: b"editor",
                },
            )
            .unwrap();
        let stored = [MAGIC, &nonce, &ciphertext].concat();
        fs::write(directory.path().join(".bcs-draft.key"), key).unwrap();
        fs::write(draft_path(directory.path(), "editor"), stored).unwrap();
        assert_eq!(
            load_from_directory(directory.path(), "editor")
                .unwrap()
                .as_deref(),
            Some(payload)
        );
        save_to_directory(directory.path(), "editor", payload).unwrap();
        assert_eq!(
            load_from_directory(directory.path(), "editor")
                .unwrap()
                .as_deref(),
            Some(payload)
        );
    }

    #[cfg(unix)]
    #[test]
    fn key_and_draft_are_owner_read_write_only() {
        use std::os::unix::fs::PermissionsExt;
        let directory = tempfile::tempdir().unwrap();
        save_to_directory(directory.path(), "editor", "{}").unwrap();
        let key_path = directory.path().join(".bcs-draft.key");
        for path in [&key_path, &draft_path(directory.path(), "editor")] {
            assert_eq!(
                fs::metadata(path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        fs::set_permissions(&key_path, fs::Permissions::from_mode(0o644)).unwrap();
        load_from_directory(directory.path(), "editor").unwrap();
        assert_eq!(
            fs::metadata(key_path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    #[test]
    fn imported_editor_json_survives_actual_encrypted_disk_round_trip() {
        let Some(input_path) = std::env::var_os("BCSEDITOR_DRAFT_VERIFY_INPUT") else {
            return;
        };
        let payload = fs::read_to_string(input_path).unwrap();
        let directory = tempfile::tempdir().unwrap();
        save_to_directory(directory.path(), "editor", &payload).unwrap();
        let restored = load_from_directory(directory.path(), "editor")
            .unwrap()
            .unwrap();
        assert_eq!(restored, payload);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&restored).unwrap(),
            serde_json::from_str::<serde_json::Value>(&payload).unwrap()
        );
    }

    #[test]
    fn aes_round_trip_does_not_leave_plaintext() {
        let key_bytes = [7u8; KEY_LENGTH];
        let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key_bytes));
        let nonce_bytes = [3u8; NONCE_LENGTH];
        let plaintext = r#"{"unitName":"ТЕСТОВИЙ ПІДРОЗДІЛ"}"#.as_bytes();
        let encrypted = cipher
            .encrypt(
                Nonce::from_slice(&nonce_bytes),
                Payload {
                    msg: plaintext,
                    aad: b"editor",
                },
            )
            .unwrap();
        assert!(!encrypted
            .windows("ТЕСТОВИЙ ПІДРОЗДІЛ".len())
            .any(|value| value == "ТЕСТОВИЙ ПІДРОЗДІЛ".as_bytes()));
        let decrypted = cipher
            .decrypt(
                Nonce::from_slice(&nonce_bytes),
                Payload {
                    msg: &encrypted,
                    aad: b"editor",
                },
            )
            .unwrap();
        assert_eq!(decrypted, plaintext);
    }
}
