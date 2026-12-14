//! Local editor archive. Only the explicit "Save as" command accepts an output path.
use crate::{
    archive_io::{create_private_dir, read, Change, Stage, WRITE_ERROR},
    crew_register::validate_date,
    editor_archive_excel as excel, journal, manual_document, pbd,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::OnceLock,
};
use tauri::Manager;

const ROOT: &str = "Редактор Підрозділу";
const SETTINGS: &str = "Налаштування.json";
const SETTINGS_LIMIT: usize = 2 * 1024 * 1024;
const SECTIONS: [&str; 5] = ["БЧС", "План польотів", "БР", "ПБД", "ЖБД"];
const MONTHS: [&str; 12] = [
    "Січень",
    "Лютий",
    "Березень",
    "Квітень",
    "Травень",
    "Червень",
    "Липень",
    "Серпень",
    "Вересень",
    "Жовтень",
    "Листопад",
    "Грудень",
];
const ACCESS: &str =
    "Не вдалося відкрити архів «Редактор Підрозділу». Перевірте права запису в папці програми.";
const EXTERNAL:&str="Файл архіву створено або змінено поза редактором. Файл залишено без змін. Збережіть зовнішню версію в іншій папці.";
const INDEX: &str = ".editor-files.json";

#[derive(Clone, Serialize)]
pub(crate) struct Location {
    pub(crate) path: PathBuf,
    fallback: bool,
}

pub(crate) fn ensure_dir(path: &Path) -> Result<(), String> {
    match create_private_dir(path) {
        Ok(()) => Ok(()),
        Err(e)
            if e.kind() == ErrorKind::AlreadyExists
                && fs::symlink_metadata(path).is_ok_and(|m| m.is_dir()) =>
        {
            Ok(())
        }
        _ => Err(ACCESS.into()),
    }
}

// Callers validate ISO dates before using any component for a path.
pub(crate) fn month_name(date: &str) -> String {
    let month = date[5..7].parse::<usize>().expect("validated month");
    format!("{} {}", MONTHS[month - 1], &date[..4])
}
fn stamp(date: &str) -> String {
    format!("{}.{}.{}", &date[8..], &date[5..7], &date[..4])
}

fn executable_folder(exe: &Path) -> Result<&Path, String> {
    let parent = exe.parent().ok_or(ACCESS)?;
    if parent.ends_with("Contents/MacOS") {
        if let Some(bundle) = parent
            .parent()
            .and_then(Path::parent)
            .filter(|p| p.extension().is_some_and(|v| v == "app"))
        {
            return bundle.parent().ok_or_else(|| ACCESS.into());
        }
    }
    Ok(parent)
}

fn choose(exe: &Path, documents: Option<&Path>) -> Result<Location, String> {
    let path = executable_folder(exe)?.join(ROOT);
    // Never switch away from an existing archive on a transient permission error.
    let existing = path.try_exists().map_err(|_| ACCESS)?;
    if ensure_dir(&path).is_ok() {
        return Ok(Location {
            path,
            fallback: false,
        });
    }
    if existing {
        return Err(ACCESS.into());
    }
    let path = documents.ok_or(ACCESS)?.join(ROOT);
    ensure_dir(&path)?;
    Ok(Location {
        path,
        fallback: true,
    })
}

pub(crate) fn location(app: &tauri::AppHandle) -> Result<Location, String> {
    static CHOSEN: OnceLock<Location> = OnceLock::new();
    if let Some(dir) = CHOSEN.get() {
        ensure_dir(&dir.path)?;
        return Ok(dir.clone());
    }
    let path = std::env::current_exe().map_err(|_| ACCESS)?;
    let dir = choose(&path, app.path().document_dir().ok().as_deref())?;
    Ok(CHOSEN.get_or_init(|| dir).clone())
}

fn folder(root: &Path, kind: &str, date: &str) -> Result<PathBuf, String> {
    validate_date(date)?;
    let base = root.join(kind);
    ensure_dir(&base)?;
    let mut path = base.join(month_name(date));
    ensure_dir(&path)?;
    if kind == "БР" {
        path = path.join(stamp(date));
        ensure_dir(&path)?;
    }
    Ok(path)
}

pub(crate) fn initialize(root: &Path, date: &str) -> Result<(), String> {
    for kind in SECTIONS {
        folder(root, kind, date)?;
    }
    Ok(())
}

pub(crate) fn open(root: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    let app = "explorer.exe";
    #[cfg(target_os = "macos")]
    let app = "/usr/bin/open";
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let app = "xdg-open";
    let mut command = std::process::Command::new(app);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let result = command
        .arg(root)
        .status()
        .map_err(|_| "Не вдалося відкрити папку архіву.")?;
    if cfg!(windows) || result.success() {
        Ok(())
    } else {
        Err("Не вдалося відкрити папку архіву.".into())
    }
}

fn valid_settings(bytes: &[u8]) -> Result<&str, String> {
    let err = "Файл Налаштування.json пошкоджено. Попередній файл не змінено.";
    if bytes.len() > SETTINGS_LIMIT {
        return Err(err.into());
    }
    let text = std::str::from_utf8(bytes)
        .map_err(|_| err)?
        .trim_start_matches('\u{feff}');
    let value: serde_json::Value = serde_json::from_str(text).map_err(|_| err)?;
    if !value.is_object() {
        return Err(err.into());
    }
    Ok(text)
}

pub(crate) fn read_settings(root: &Path) -> Result<Option<String>, String> {
    read(&root.join(SETTINGS), SETTINGS_LIMIT)?
        .map(|bytes| valid_settings(&bytes).map(str::to_owned))
        .transpose()
}

pub(crate) fn write_settings(root: &Path, payload: &str) -> Result<(), String> {
    valid_settings(payload.as_bytes())?;
    let mut stage = Stage::acquire(root)?;
    let target = root.join(SETTINGS);
    let previous = read(&target, SETTINGS_LIMIT)?;
    if let Some(old) = &previous {
        valid_settings(old)?;
    }
    stage.commit(&[Change {
        target,
        before: previous.as_deref(),
        after: payload.as_bytes(),
    }])
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Document {
    Bcs {
        date: String,
        request: serde_json::Value,
        heading: String,
    },
    Plan {
        date: String,
        request: serde_json::Value,
    },
    Br {
        date: String,
        id: String,
        title: String,
        template: Vec<u8>,
        edits: Vec<manual_document::ManualParagraphEdit>,
    },
    Pbd {
        date: String,
        document: pbd::PbdDocument,
    },
    Journal {
        sheet: journal::JournalSheet,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Stored {
    name: String,
    hash: String,
}
type Files = BTreeMap<String, Stored>;
fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// The short unit name is display text, never a path. Keep this in step
/// with the editor's Save As suggestion, including its UTF-8 byte budget.
fn bcs_name(unit: &str, date: &str) -> String {
    let mut part = String::new();
    let mut invalid = false;
    for c in unit.chars() {
        let forbidden = c.is_control() || "<>:\"/\\|?*".contains(c);
        let next = if forbidden {
            if invalid {
                continue;
            }
            '-'
        } else if c.is_whitespace() || c == '\u{feff}' {
            if part.is_empty() || part.ends_with(' ') {
                invalid = false;
                continue;
            }
            ' '
        } else {
            c
        };
        invalid = forbidden;
        if part.len() + next.len_utf8() > 215 {
            break;
        }
        part.push(next);
    }
    let part = part.trim_end_matches([' ', '.']);
    let unit = if part.is_empty() {
        "Підрозділ"
    } else {
        part
    };
    format!("БЧС {unit} {}.xlsx", stamp(date))
}

/// A managed daily file can coexist with a user's own copy. This index is
/// only a preference for already enumerated files, never a path to open.
pub(crate) fn indexed_bcs_names(dir: &Path) -> BTreeMap<String, String> {
    read(&dir.join(INDEX), 2 * 1024 * 1024)
        .ok()
        .flatten()
        .and_then(|bytes| serde_json::from_slice::<Files>(&bytes).ok())
        .unwrap_or_default()
        .into_iter()
        .map(|(date, stored)| (date, stored.name))
        .collect()
}

fn br_name(title: &str) -> String {
    let mut name = String::new();
    for c in title.trim().trim_end_matches(".docx").chars() {
        if name.len() + c.len_utf8() > 145 {
            break;
        }
        if c.is_control() || "<>:\"/\\|?*".contains(c) {
            name.push(' ');
        } else {
            name.push(c);
        }
    }
    let title = name
        .trim_matches([' ', '.'])
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if title.starts_with("БР ") {
        title
    } else if title.is_empty() {
        "БР".into()
    } else {
        format!("БР {title}")
    }
}

// One record per date, or per stable draft ID for BR. Human-readable names
// are not IDs: two documents with identical titles must remain independent.
fn store_file(
    dir: &Path,
    key: &str,
    name: &str,
    make: impl FnOnce(&mut Stage) -> Result<Vec<u8>, String>,
) -> Result<(), String> {
    let mut stage = Stage::acquire(dir)?;
    let index = dir.join(INDEX);
    let raw = read(&index, 2 * 1024 * 1024)?;
    let mut files: Files = match raw.as_deref() {
        Some(bytes) => serde_json::from_slice(bytes).map_err(|_| EXTERNAL)?,
        None => BTreeMap::new(),
    };
    let previous = files.get(key);
    let mut name = name.to_owned();
    if key.starts_with("br-") {
        let prefix = name.trim_end_matches(".docx").to_owned();
        let mut n = 1;
        while files
            .iter()
            .any(|(other, v)| other != key && v.name.to_lowercase() == name.to_lowercase())
            || (previous.is_none_or(|v| v.name != name)
                && dir.join(&name).try_exists().map_err(|_| ACCESS)?)
        {
            n += 1;
            if n > 1000 {
                return Err(EXTERNAL.into());
            }
            name = format!("{prefix} ({n}).docx");
        }
    }
    let target = dir.join(&name);
    let prior = read(&target, 64 * 1024 * 1024)?;
    // Only retire the indexed previous title for this document. Prior BCS
    // versions used just the date, without the unit. Never glob by suffix.
    let bcs_suffix =
        (name.starts_with("БЧС ") && name.ends_with(".xlsx") && validate_date(key).is_ok())
            .then(|| format!(" {}.xlsx", stamp(key)));
    let mut old = previous
        .filter(|v| {
            let managed_br =
                key.starts_with("br-") && v.name.starts_with("БР") && v.name.ends_with(".docx");
            let managed_bcs = bcs_suffix
                .as_ref()
                .is_some_and(|suffix| v.name.starts_with("БЧС ") && v.name.ends_with(suffix));
            (managed_br || managed_bcs)
                && v.name != name
                && !v.name.contains(['/', '\\', ':'])
                && !files.iter().any(|(k, x)| k != key && x.name == v.name)
        })
        .map(|v| (dir.join(&v.name), v.hash.clone()));
    if let Some(b) = prior.as_deref() {
        // A case-only edit on macOS or Windows can address the same file.
        // It must never be removed as an obsolete title after publication.
        let same_file = bcs_suffix.is_some()
            && old.as_ref().is_some_and(|(path, _)| {
                fs::symlink_metadata(path).is_ok_and(|m| m.is_file())
                    && path
                        .canonicalize()
                        .is_ok_and(|p| target.canonicalize().is_ok_and(|t| p == t))
            });
        if previous.is_none_or(|v| (v.name != name && !same_file) || v.hash != digest(b)) {
            return Err(EXTERNAL.into());
        }
        old = None;
    }
    let bytes = make(&mut stage)?;
    if bytes.is_empty() || bytes.len() > 64 * 1024 * 1024 {
        return Err(WRITE_ERROR.into());
    }
    files.insert(
        key.to_owned(),
        Stored {
            name,
            hash: digest(&bytes),
        },
    );
    let encoded = serde_json::to_vec(&files).map_err(|_| WRITE_ERROR)?;
    if encoded.len() > 2 * 1024 * 1024 {
        return Err(WRITE_ERROR.into());
    }
    stage.commit(&[
        Change {
            target,
            before: prior.as_deref(),
            after: &bytes,
        },
        Change {
            target: index,
            before: raw.as_deref(),
            after: &encoded,
        },
    ])?;
    if let Some((path, hash)) = old {
        if read(&path, 64 * 1024 * 1024)?.is_some_and(|b| digest(&b) == hash) {
            fs::remove_file(path)
                .map_err(|_| "Нову копію записано, попередня назва лишилася на диску.")?;
        }
    }
    Ok(())
}

pub(crate) fn archive(root: &Path, item: Document) -> Result<(), String> {
    match item {
        Document::Bcs {
            date,
            request,
            heading,
        } => {
            let dir = folder(root, "БЧС", &date)?;
            let unit = request
                .get("unitName")
                .and_then(serde_json::Value::as_str)
                .ok_or("Укажіть коротку назву підрозділу для БЧС.")?;
            let name = bcs_name(unit, &date);
            store_file(&dir, &date, &name, |s| {
                s.xlsx(|path| excel::write_bcs(path, &date, request, heading))
            })
        }
        Document::Plan { date, request } => {
            let dir = folder(root, "План польотів", &date)?;
            store_file(
                &dir,
                &date,
                &format!("План польотів {}.xlsx", stamp(&date)),
                |s| s.xlsx(|path| excel::write_plan(path, &date, request)),
            )
        }
        Document::Br {
            date,
            id,
            title,
            template,
            edits,
        } => {
            let dir = folder(root, "БР", &date)?;
            if id.trim().is_empty() || id.len() > 128 {
                return Err("Некоректний ідентифікатор БР.".into());
            }
            store_file(
                &dir,
                &format!("br-{}", digest(id.as_bytes())),
                &format!("{}.docx", br_name(&title)),
                |_| manual_document::render_document(template, edits),
            )
        }
        Document::Pbd { date, document } => {
            let dir = folder(root, "ПБД", &date)?;
            if document.values.get("report_date") != Some(&stamp(&date)) {
                return Err("Дата ПБД не збігається з датою архіву.".into());
            }
            store_file(
                &dir,
                &date,
                &format!("ПБД {}.docx", stamp(&date)),
                |_| pbd::render_document(document),
            )
        }
        Document::Journal { sheet } => journal::export_monthly(root, &sheet),
    }
}

pub(crate) fn save_journal_as(path: &Path, sheet: &journal::JournalSheet) -> Result<(), String> {
    if !path.is_absolute()
        || !path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("docx"))
    {
        return Err("Оберіть файл Word із розширенням .docx.".into());
    }
    let dir = path.parent().ok_or(ACCESS)?;
    let name = path
        .file_name()
        .ok_or(ACCESS)?
        .to_string_lossy()
        .to_lowercase();
    let is_book = dir
        .file_name()
        .is_some_and(|s| s.to_string_lossy().to_lowercase() == "жбд")
        && name.starts_with("жбд ")
        && MONTHS
            .iter()
            .any(|month| name.starts_with(&format!("жбд {} ", month.to_lowercase())));
    let is_daily = dir.join(".zhbd-index.json").exists()
        || dir
            .parent()
            .and_then(Path::file_name)
            .is_some_and(|s| s.to_string_lossy().to_lowercase() == "жбд");
    if is_book
        || (is_daily && name.starts_with("жбд ") && name.chars().count() == 19)
        || (dir.join(INDEX).exists() && path.exists())
    {
        return Err(
            "Цей документ уже оновлюється автоматично. Укажіть іншу назву або папку для копії."
                .into(),
        );
    }
    let bytes = journal::render(sheet)?;
    let mut stage = Stage::acquire(dir)?;
    let previous = read(path, 64 * 1024 * 1024)?;
    stage.commit(&[Change {
        target: path.to_owned(),
        before: previous.as_deref(),
        after: &bytes,
    }])
}

#[cfg(test)]
#[path = "editor_archive_tests.rs"]
mod tests;
