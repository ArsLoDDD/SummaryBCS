//! Portable editor packages. The local encryption key never leaves app data.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};

#[path = "summary_pay_transfer.rs"]
mod pay_summary;
pub(crate) use pay_summary::{read_pay_summary, write_pay_summary};

const FORMAT: &str = "summary-bcs-editor-data";
const LEGACY_VARIANTS: [&str; 4] = [
    "editor",
    "pbd-editor",
    "payments-editor",
    "crew-register-editor",
];
const VARIANTS: [&str; 5] = [
    "editor",
    "pbd-editor",
    "payments-editor",
    "crew-register-editor",
    "br-editor",
];
const MAX_PACKAGE_BYTES: usize = 104 * 1024 * 1024;
const JOURNAL_NAME: &str = ".editor-import.pending.json";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PortableBundle {
    format: String,
    version: u32,
    created_at: String,
    app_version: String,
    workspaces: BTreeMap<String, Option<serde_json::Value>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EditorImportResult {
    pub backup_paths: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ImportJournal {
    version: u32,
    transaction: String,
    originals: Vec<JournalOriginal>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct JournalOriginal {
    variant: String,
    existed: bool,
    digest: Option<String>,
}

fn canonical_timestamp(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 24
        || [4, 7].iter().any(|at| bytes[*at] != b'-')
        || bytes[10] != b'T'
        || bytes[13] != b':'
        || bytes[16] != b':'
        || bytes[19] != b'.'
        || bytes[23] != b'Z'
        || bytes
            .iter()
            .enumerate()
            .any(|(at, value)| ![4, 7, 10, 13, 16, 19, 23].contains(&at) && !value.is_ascii_digit())
    {
        return false;
    }
    let number = |from, to| {
        value
            .get(from..to)
            .and_then(|part| part.parse::<u32>().ok())
            .unwrap_or(u32::MAX)
    };
    let year = number(0, 4);
    let month = number(5, 7);
    let day = number(8, 10);
    let leap = year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    let days = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    (1..=12).contains(&month)
        && day > 0
        && day <= days[(month - 1) as usize]
        && number(11, 13) < 24
        && number(14, 16) < 60
        && number(17, 19) < 60
}

/// Version-1 packages and interrupted transactions from older releases had
/// exactly four sections. The only compatible extension is the optional BR
/// workspace; unrelated or missing required sections must still reject.
fn supported_editor_sections(variants: &HashSet<&str>) -> bool {
    LEGACY_VARIANTS
        .iter()
        .all(|variant| variants.contains(variant))
        && variants.iter().all(|variant| VARIANTS.contains(variant))
}

/// Optional manual text only. Match brSectionThree.ts before an import can
/// replace encrypted drafts, including JavaScript's UTF-16 length convention.
fn validate_br_section_three(value: Option<&serde_json::Value>) -> Result<(), String> {
    let failure = || "Некоректні блоки або пункти розділу 3. Дані не змінено.".to_string();
    let Some(value) = value else {
        return Ok(());
    };
    let blocks = value.as_array().ok_or_else(failure)?;
    if blocks.len() > 30 {
        return Err(failure());
    }
    let mut ids = HashSet::new();
    let valid_entry = |raw: &serde_json::Value, ids: &mut HashSet<String>| {
        let Some(entry) = raw.as_object() else {
            return false;
        };
        let Some(id) = entry.get("id").and_then(serde_json::Value::as_str) else {
            return false;
        };
        let Some(text) = entry.get("text").and_then(serde_json::Value::as_str) else {
            return false;
        };
        !id.is_empty()
            && id.len() <= 128
            && id
                .bytes()
                .all(|value| value.is_ascii_alphanumeric() || value == b'_' || value == b'-')
            && text.encode_utf16().count() <= 4000
            && text.chars().all(|value| {
                matches!(value, '\t' | '\n' | '\r')
                    || value >= ' ' && value != '\u{fffe}' && value != '\u{ffff}'
            })
            && ids.insert(id.to_owned())
    };
    for block in blocks {
        let items = block
            .get("items")
            .and_then(serde_json::Value::as_array)
            .ok_or_else(failure)?;
        if items.len() > 30
            || !valid_entry(block, &mut ids)
            || !items.iter().all(|item| valid_entry(item, &mut ids))
        {
            return Err(failure());
        }
    }
    Ok(())
}

/// A portable BR package owns its template bytes. Check the real document,
/// not merely its cached text or ZIP signature, before any backup or mutation.
fn validate_br_sources(value: &serde_json::Value) -> Result<(), String> {
    let failure =
        || "Розділ БР має пошкоджений формат або шаблон Word. Дані не змінено.".to_string();
    if value.get("version").and_then(serde_json::Value::as_u64) != Some(1) {
        return Err(failure());
    }
    let documents = value
        .get("documents")
        .and_then(serde_json::Value::as_array)
        .ok_or_else(failure)?;
    if documents.len() > 100 {
        return Err(failure());
    }
    for document in documents {
        validate_br_section_three(document.get("sectionThreeBlocks"))?;
        let template = document
            .get("template")
            .and_then(serde_json::Value::as_object)
            .ok_or_else(failure)?;
        let encoded = template
            .get("contentBase64")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(failure)?;
        const MAX_TEMPLATE_BYTES: usize = 4 * 1024 * 1024;
        if encoded.len() < 8 || encoded.len() > MAX_TEMPLATE_BYTES.div_ceil(3) * 4 {
            return Err(failure());
        }
        let bytes = STANDARD.decode(encoded).map_err(|_| failure())?;
        if bytes.len() > MAX_TEMPLATE_BYTES || STANDARD.encode(&bytes) != encoded {
            return Err(failure());
        }
        crate::manual_document::validate_stored_template(
            &bytes,
            template.get("paragraphs").ok_or_else(failure)?,
        )?;
    }
    Ok(())
}

fn parse_bundle(payload: &str) -> Result<BTreeMap<String, Option<String>>, String> {
    if payload.len() > MAX_PACKAGE_BYTES {
        return Err("JSON-пакет перевищує безпечний ліміт 104 МБ.".into());
    }
    let mut bundle: PortableBundle = serde_json::from_str(payload).map_err(|_| {
        "Файл має неправильний або непідтримуваний формат пакета даних.".to_string()
    })?;
    if bundle.format != FORMAT
        || bundle.version != 1
        || !canonical_timestamp(&bundle.created_at)
        || bundle.app_version.is_empty()
        || bundle.app_version.len() > 40
        || bundle.app_version.chars().any(char::is_control)
        || !supported_editor_sections(&bundle.workspaces.keys().map(String::as_str).collect())
        || !bundle
            .workspaces
            .get("editor")
            .is_some_and(|value| value.as_ref().is_some_and(serde_json::Value::is_object))
    {
        return Err(
            "Пакет даних має невідому версію, неповний склад або неправильні реквізити.".into(),
        );
    }
    // A legacy full-replacement package predates BR. Its absent section is
    // deliberately null, not a silently retained workspace from another data set.
    bundle.workspaces.entry("br-editor".into()).or_insert(None);
    let mut total = 0usize;
    bundle.workspaces.into_iter().map(|(variant, value)| {
        let payload = value.map(|value| {
            if !value.is_object() { return Err("Розділ пакета має містити об’єкт JSON або null.".to_string()); }
            let serialized = serde_json::to_string(&value).map_err(|_| "Не вдалося прочитати розділ пакета.".to_string())?;
            total = total.checked_add(serialized.len()).ok_or("Пакет даних завеликий.")?;
            if serialized.len() > MAX_DRAFT_SIZE || total > MAX_DRAFT_SIZE * VARIANTS.len() {
                return Err("Розділ пакета перевищує 20 МБ або загальний обсяг даних перевищує 100 МБ.".into());
            }
            if variant == "br-editor" { validate_br_sources(&value)?; }
            Ok(serialized)
        }).transpose()?;
        Ok((variant, payload))
    }).collect()
}

fn read_optional(path: &Path, maximum: usize) -> Result<Option<Vec<u8>>, String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => {
            return Err(
                "Замість звичайного файла виявлено посилання або каталог. Дані не змінено.".into(),
            )
        }
        Ok(metadata) if metadata.len() > maximum as u64 => {
            return Err("Файл перевищує безпечний ліміт розміру.".into())
        }
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("Не вдалося перевірити файл даних.".into()),
    }
    let mut bytes = Vec::new();
    File::open(path)
        .and_then(|file| file.take((maximum + 1) as u64).read_to_end(&mut bytes))
        .map_err(|_| "Не вдалося прочитати файл даних.".to_string())?;
    if bytes.len() > maximum {
        return Err("Файл перевищує безпечний ліміт розміру.".into());
    }
    Ok(Some(bytes))
}

#[cfg(unix)]
pub(super) fn sync_directory(directory: &Path) -> Result<(), String> {
    File::open(directory)
        .and_then(|file| file.sync_all())
        .map_err(|_| "Не вдалося зафіксувати зміни каталогу на диску.".into())
}
#[cfg(not(unix))]
pub(super) fn sync_directory(_directory: &Path) -> Result<(), String> {
    Ok(())
}

fn stage_path(directory: &Path, transaction: &str, variant: &str) -> PathBuf {
    directory.join(format!(".editor-import-{transaction}-{variant}.stage"))
}
fn backup_path(directory: &Path, transaction: &str, variant: &str) -> PathBuf {
    directory.join(format!(
        "workspace-{variant}-import-{transaction}.bcsbackup"
    ))
}
fn create_private(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = private_options()
        .open(path)
        .map_err(|_| "Не вдалося підготувати файл імпорту або резервну копію.".to_string())?;
    let result = file.write_all(bytes).and_then(|_| file.sync_all());
    drop(file);
    if result.is_err() {
        let _ = fs::remove_file(path);
    }
    result.map_err(|_| "Не вдалося записати файл імпорту на диск.".into())
}
fn remove_optional(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("Не вдалося оновити файл під час імпорту або відновлення.".into()),
    }
}
fn cleanup_stages(directory: &Path, journal: &ImportJournal) {
    for entry in &journal.originals {
        let _ = remove_optional(&stage_path(directory, &journal.transaction, &entry.variant));
    }
}

/// Must be called with DRAFT_ACCESS and the profile lock held. Recovery is idempotent: if
/// interrupted again, the durable journal and untouched backups remain usable.
pub(super) fn recover_pending_unlocked(directory: &Path) -> Result<(), String> {
    let journal_path = directory.join(JOURNAL_NAME);
    let Some(bytes) = read_optional(&journal_path, 16 * 1024)? else {
        return Ok(());
    };
    let journal: ImportJournal = serde_json::from_slice(&bytes)
        .map_err(|_| "Журнал незавершеного імпорту пошкоджений. Резервні копії збережено; роботу з даними зупинено.".to_string())?;
    let variants: HashSet<_> = journal
        .originals
        .iter()
        .map(|entry| entry.variant.as_str())
        .collect();
    if journal.version != 1
        || journal.transaction.len() != 32
        || !journal
            .transaction
            .bytes()
            .all(|value| value.is_ascii_hexdigit())
        || journal.originals.len() != variants.len()
        || !supported_editor_sections(&variants)
        || journal.originals.iter().any(|entry| {
            entry.existed != entry.digest.is_some()
                || entry.digest.as_ref().is_some_and(|digest| {
                    digest.len() != 64 || !digest.bytes().all(|value| value.is_ascii_hexdigit())
                })
        })
    {
        return Err(
            "Неправильний журнал відновлення. Початкові дані та резервні копії не змінено.".into(),
        );
    }
    // Validate every original before changing even the first destination.
    let originals = journal
        .originals
        .iter()
        .map(|entry| {
            if !entry.existed {
                return Ok((entry.variant.as_str(), None));
            }
            let bytes = read_optional(
                &backup_path(directory, &journal.transaction, &entry.variant),
                MAX_STORED_SIZE,
            )?
            .ok_or("Відсутня резервна копія незавершеного імпорту. Дані не змінено.")?;
            if Some(format!("{:x}", Sha256::digest(&bytes))) != entry.digest {
                return Err(
                    "Резервна копія незавершеного імпорту пошкоджена. Дані не змінено.".into(),
                );
            }
            Ok((entry.variant.as_str(), Some(bytes)))
        })
        .collect::<Result<Vec<_>, String>>()?;
    for (variant, bytes) in originals {
        if let Some(bytes) = bytes {
            write_private(&draft_path(directory, variant), &bytes)?;
        } else {
            remove_optional(&draft_path(directory, variant))?;
        }
    }
    sync_directory(directory)?;
    remove_optional(&journal_path)?;
    let _ = sync_directory(directory);
    cleanup_stages(directory, &journal);
    Ok(())
}

fn prepare_import(
    directory: &Path,
    payloads: &BTreeMap<String, Option<String>>,
) -> Result<ImportJournal, String> {
    let originals = VARIANTS
        .iter()
        .map(|variant| read_optional(&draft_path(directory, variant), MAX_STORED_SIZE))
        .collect::<Result<Vec<_>, _>>()?;
    // Resolve/create the local key before making backups. A missing existing
    // key is never silently replaced, including when old encrypted files exist.
    load_or_create_key(directory)?;
    let mut random = [0u8; 16];
    getrandom::getrandom(&mut random).map_err(|_| "Не вдалося підготувати імпорт.".to_string())?;
    let transaction = random
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    let mut created = Vec::new();
    let result = (|| {
        let mut entries = Vec::new();
        for (variant, original) in VARIANTS.iter().zip(originals.iter()) {
            if let Some(bytes) = original {
                let path = backup_path(directory, &transaction, variant);
                create_private(&path, bytes)?;
                created.push(path);
            }
            if let Some(payload) = &payloads[*variant] {
                let bytes = encode_payload_unlocked(directory, variant, payload)?;
                let path = stage_path(directory, &transaction, variant);
                create_private(&path, &bytes)?;
                created.push(path);
            }
            entries.push(JournalOriginal {
                variant: (*variant).into(),
                existed: original.is_some(),
                digest: original
                    .as_ref()
                    .map(|bytes| format!("{:x}", Sha256::digest(bytes))),
            });
        }
        Ok(ImportJournal {
            version: 1,
            transaction,
            originals: entries,
        })
    })();
    if result.is_err() {
        for path in created {
            let _ = remove_optional(&path);
        }
    }
    result
}

fn publish_entry(
    directory: &Path,
    journal: &ImportJournal,
    variant: &str,
    has_payload: bool,
) -> Result<(), String> {
    if has_payload {
        fs::rename(
            stage_path(directory, &journal.transaction, variant),
            draft_path(directory, variant),
        )
        .map_err(|_| "Не вдалося замінити розділ даних. Перевірте доступ до папки програми.".into())
    } else {
        remove_optional(&draft_path(directory, variant))
    }
}

fn import_to_directory<F>(
    directory: &Path,
    payload: &str,
    mut before_publish: F,
) -> Result<EditorImportResult, String>
where
    F: FnMut(usize) -> Result<(), String>,
{
    let payloads = parse_bundle(payload)?;
    let _access = DRAFT_ACCESS
        .lock()
        .map_err(|_| "Імпорт даних тимчасово недоступний.".to_string())?;
    fs::create_dir_all(directory).map_err(|_| "Не вдалося відкрити папку програми.".to_string())?;
    let _profile = profile_lock(directory)?;
    recover_pending_unlocked(directory)?;
    let journal = prepare_import(directory, &payloads)?;
    let journal_path = directory.join(JOURNAL_NAME);
    let bytes = serde_json::to_vec(&journal)
        .map_err(|_| "Не вдалося створити журнал імпорту.".to_string())?;
    if let Err(error) = write_private(&journal_path, &bytes) {
        cleanup_stages(directory, &journal);
        for entry in &journal.originals {
            if entry.existed {
                let _ = remove_optional(&backup_path(
                    directory,
                    &journal.transaction,
                    &entry.variant,
                ));
            }
        }
        return Err(error);
    }
    let operation = (|| {
        sync_directory(directory)?;
        for (index, variant) in VARIANTS.iter().enumerate() {
            before_publish(index)?;
            publish_entry(directory, &journal, variant, payloads[*variant].is_some())?;
        }
        sync_directory(directory)?;
        remove_optional(&journal_path)
    })();
    if let Err(error) = operation {
        return match recover_pending_unlocked(directory) {
            Ok(()) => Err(format!("{error} Попередні дані повністю відновлено.")),
            Err(recovery) => Err(format!("{error} Автоматичне відновлення ще не завершено: {recovery} Резервні копії збережено.")),
        };
    }
    let _ = sync_directory(directory);
    cleanup_stages(directory, &journal);
    Ok(EditorImportResult {
        backup_paths: journal
            .originals
            .iter()
            .filter(|entry| entry.existed)
            .map(|entry| {
                backup_path(directory, &journal.transaction, &entry.variant)
                    .to_string_lossy()
                    .into_owned()
            })
            .collect(),
    })
}

fn export_from_directory(directory: &Path, created_at: String) -> Result<String, String> {
    if !canonical_timestamp(&created_at) {
        return Err("Вкажіть коректний час створення JSON-пакета.".into());
    }
    let _access = DRAFT_ACCESS
        .lock()
        .map_err(|_| "Експорт даних тимчасово недоступний.".to_string())?;
    let _profile = profile_lock(directory)?;
    recover_pending_unlocked(directory)?;
    let workspaces = VARIANTS
        .iter()
        .map(|variant| {
            // Never follow a redirected workspace while constructing a portable package.
            read_optional(&draft_path(directory, variant), MAX_STORED_SIZE)?;
            let payload = load_from_directory_unlocked(directory, variant)?;
            let value = payload
                .map(|payload| {
                    serde_json::from_str::<serde_json::Value>(&payload)
                        .map_err(|_| "Збережений розділ даних пошкоджений.".to_string())
                })
                .transpose()?;
            Ok(((*variant).to_owned(), value))
        })
        .collect::<Result<BTreeMap<_, _>, String>>()?;
    let bundle = PortableBundle {
        format: FORMAT.into(),
        version: 1,
        created_at,
        app_version: env!("CARGO_PKG_VERSION").into(),
        workspaces,
    };
    let payload = serde_json::to_string(&bundle)
        .map_err(|_| "Не вдалося підготувати JSON-пакет.".to_string())?;
    parse_bundle(&payload)?;
    Ok(payload)
}

fn protected_roots(app: &tauri::AppHandle) -> Result<Vec<PathBuf>, String> {
    let directory = app_data_dir(app)?;
    let resources = app
        .path()
        .resource_dir()
        .map_err(|_| "Не вдалося перевірити папку ресурсів програми.".to_string())?;
    Ok(vec![directory, resources])
}
fn portable_path(path: &str, protected: &[PathBuf]) -> Result<PathBuf, String> {
    let path = Path::new(path);
    if !path.is_absolute()
        || !path
            .extension()
            .is_some_and(|extension| extension.to_string_lossy().eq_ignore_ascii_case("json"))
        || path
            .components()
            .any(|component| matches!(component, std::path::Component::ParentDir))
    {
        return Err("Оберіть повний шлях до файла з розширенням .json.".into());
    }
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .ok_or("Не вказано папку JSON-файла.")?;
    let parent =
        fs::canonicalize(parent).map_err(|_| "Папку JSON-файла не знайдено.".to_string())?;
    if !parent.is_dir()
        || protected
            .iter()
            .filter_map(|root| fs::canonicalize(root).ok())
            .any(|root| parent.starts_with(root))
    {
        return Err("Оберіть файл поза службовими папками та ресурсами програми.".into());
    }
    let output = parent.join(path.file_name().ok_or("Неправильне ім’я JSON-файла.")?);
    match fs::symlink_metadata(&output) {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => {
            return Err("Посилання або каталог не можна використати як JSON-файл.".into())
        }
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("Не вдалося перевірити JSON-файл.".into()),
    }
    Ok(output)
}

pub(crate) fn export_bundle(app: tauri::AppHandle, created_at: String) -> Result<String, String> {
    export_from_directory(&app_data_dir(&app)?, created_at)
}
pub(crate) fn read_file(app: tauri::AppHandle, path: String) -> Result<String, String> {
    let path = portable_path(&path, &protected_roots(&app)?)?;
    let bytes = read_optional(&path, MAX_PACKAGE_BYTES)?.ok_or("JSON-файл не знайдено.")?;
    String::from_utf8(bytes).map_err(|_| "JSON-файл має бути у кодуванні UTF-8.".into())
}
pub(crate) fn write_file(
    app: tauri::AppHandle,
    path: String,
    payload: String,
) -> Result<String, String> {
    parse_bundle(&payload)?;
    let output = portable_path(&path, &protected_roots(&app)?)?;
    write_private(&output, payload.as_bytes())?;
    Ok(output.to_string_lossy().into_owned())
}
pub(crate) fn import_bundle(
    app: tauri::AppHandle,
    payload: String,
) -> Result<EditorImportResult, String> {
    import_to_directory(&app_data_dir(&app)?, &payload, |_| Ok(()))
}

#[cfg(test)]
#[path = "draft_transfer_tests.rs"]
mod tests;
