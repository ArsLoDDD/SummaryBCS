//! Each month has an independent set of dated files, index and lock.
//! The monthly book sits one level higher, alongside the month folders.
use crate::{
    archive_io::{read, Change, Stage, WRITE_ERROR},
    crew_register::validate_date,
    editor_archive::{ensure_dir, month_name},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::Path,
};

const INDEX: &str = ".zhbd-index.json";
const MAX_DAYS: usize = 31;
const MAX_DAY: usize = 8 * 1024 * 1024;
const MAX_TOTAL: usize = 64 * 1024 * 1024;
const MAX_INDEX: usize = 512 * 1024;
const CONFLICT: &str = "Файли ЖБД у папці місяця змінено, втрачено або створено поза програмою. Перевірте папку та відновіть оригінали. Попередні файли не перезаписано.";
const LIMIT: &str = "Перевищено розмір місячного архіву ЖБД.";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Index {
    version: u8,
    book: String,
    days: BTreeMap<String, String>,
}

fn day_name(date: &str) -> String {
    format!("ЖБД {}.{}.{}.docx", &date[8..], &date[5..7], &date[..4])
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn checked(
    path: &Path,
    expected: Option<&String>,
    limit: usize,
) -> Result<Option<Vec<u8>>, String> {
    let data = read(path, limit)?;
    if data.as_deref().map(digest).as_ref() != expected {
        return Err(CONFLICT.into());
    }
    Ok(data)
}

pub(crate) fn publish(
    root: &Path,
    date: &str,
    day_docx: &[u8],
    make_book: impl FnOnce(&[Vec<u8>]) -> Result<Vec<u8>, String>,
) -> Result<(), String> {
    validate_date(date)?;
    if day_docx.is_empty() || day_docx.len() > MAX_DAY {
        return Err("Некоректний або завеликий денний документ ЖБД.".into());
    }
    let monthly = month_name(date);
    let journal = root.join("ЖБД");
    let folder = journal.join(&monthly);
    ensure_dir(&journal)?;
    ensure_dir(&folder)?;
    let mut stage = Stage::acquire(&folder)?;
    let index_path = folder.join(INDEX);
    let day_path = folder.join(day_name(date));
    let book_path = journal.join(format!("ЖБД {monthly}.docx"));
    let raw = read(&index_path, MAX_INDEX)?;
    let mut index = match raw.as_deref() {
        Some(bytes) => {
            let index: Index = serde_json::from_slice(bytes).map_err(|_| CONFLICT)?;
            if index.version != 1
                || index.days.is_empty()
                || index.days.len() > MAX_DAYS
                || serde_json::to_vec(&index).map_err(|_| CONFLICT)? != bytes
            {
                return Err(CONFLICT.into());
            }
            index
        }
        None => Index {
            version: 1,
            book: String::new(),
            days: BTreeMap::new(),
        },
    };
    // Don't quietly omit earlier days in a folder with a lost or partial index.
    let mut names = HashSet::new();
    for key in index.days.keys() {
        validate_date(key)?;
        if key[..7] != date[..7] {
            return Err(CONFLICT.into());
        }
        names.insert(day_name(key));
    }
    for entry in fs::read_dir(&folder).map_err(|_| CONFLICT)? {
        let name = entry.map_err(|_| CONFLICT)?.file_name();
        let name = name.to_string_lossy();
        let Some(stamp) = name
            .strip_prefix("ЖБД ")
            .and_then(|s| s.strip_suffix(".docx"))
        else {
            continue;
        };
        if stamp.len() == 10
            && stamp.bytes().enumerate().all(|(i, ch)| match i {
                2 | 5 => ch == b'.',
                _ => ch.is_ascii_digit(),
            })
            && !names.contains(name.as_ref())
        {
            return Err(CONFLICT.into());
        }
    }
    // A lost book can be regenerated after all daily hashes have been checked.
    // An existing book, including an unrelated file of the same name, is protected.
    let old_book = read(&book_path, MAX_TOTAL)?;
    if let Some(bytes) = &old_book {
        if raw.is_none() || digest(bytes) != index.book {
            return Err(CONFLICT.into());
        }
    }
    let old_day = checked(&day_path, index.days.get(date), MAX_DAY)?;
    index.days.insert(date.to_owned(), digest(day_docx));
    if index.days.len() > MAX_DAYS {
        return Err(LIMIT.into());
    }
    let mut days = Vec::with_capacity(index.days.len());
    let mut total = 0;
    for (key, hash) in &index.days {
        let bytes = if key == date {
            day_docx.to_vec()
        } else {
            checked(&folder.join(day_name(key)), Some(hash), MAX_DAY)?.ok_or(CONFLICT)?
        };
        total += bytes.len();
        if total > MAX_TOTAL {
            return Err(LIMIT.into());
        }
        days.push(bytes);
    }
    // On startup the editor can see every historical report. If both the
    // day and the verified book are already current there is no ZIP work.
    if old_book.is_some() && old_day.as_deref() == Some(day_docx) {
        return Ok(());
    }
    let book = make_book(&days)?;
    drop(days);
    if book.is_empty() || book.len() > MAX_TOTAL {
        return Err(LIMIT.into());
    }
    for (key, hash) in &index.days {
        if key != date {
            checked(&folder.join(day_name(key)), Some(hash), MAX_DAY)?;
        }
    }
    index.book = digest(&book);
    let encoded = serde_json::to_vec(&index).map_err(|_| WRITE_ERROR)?;
    stage.commit(&[
        Change {
            target: day_path,
            before: old_day.as_deref(),
            after: day_docx,
        },
        Change {
            target: book_path,
            before: old_book.as_deref(),
            after: &book,
        },
        Change {
            target: index_path,
            before: raw.as_deref(),
            after: &encoded,
        },
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use tempfile::tempdir;

    const DATE: &str = "2026-01-01";
    const BOOK: &str = "ЖБД/ЖБД Січень 2026.docx";
    const MONTH: &str = "ЖБД/Січень 2026";

    fn day_path(root: &Path) -> PathBuf {
        root.join(MONTH).join(day_name(DATE))
    }

    fn save(dir: &Path, date: &str, text: &[u8]) -> Result<(), String> {
        publish(dir, date, text, |days| Ok(days.concat()))
    }

    #[test]
    fn sorts_within_month_and_replaces_exactly_one_day() {
        let temp = tempdir().unwrap();
        let dir = temp.path();
        save(dir, "2026-01-30", b"C").unwrap();
        save(dir, "2026-01-02", b"B").unwrap();
        save(dir, DATE, b"first draft").unwrap();
        for _ in 0..2 {
            save(dir, DATE, b"A").unwrap();
            assert_eq!(fs::read(dir.join(BOOK)).unwrap(), b"ABC");
            assert_eq!(fs::read(day_path(dir)).unwrap(), b"A");
            assert_eq!(fs::read_dir(dir.join(MONTH)).unwrap().count(), 4);
        }
    }

    #[test]
    fn refuses_to_replace_unrecognized_or_modified_files() {
        for file in [
            BOOK,
            "ЖБД/Січень 2026/.zhbd-index.json",
            "ЖБД/Січень 2026/ЖБД 01.01.2026.docx",
        ] {
            for existing in [true, false] {
                let temp = tempdir().unwrap();
                let dir = temp.path();
                if existing {
                    save(dir, DATE, b"original").unwrap();
                } else {
                    fs::create_dir_all(dir.join(MONTH)).unwrap();
                }
                fs::write(dir.join(file), b"external").unwrap();
                assert!(save(dir, DATE, b"update").is_err());
                assert_eq!(fs::read(dir.join(file)).unwrap(), b"external");
            }
        }
    }

    #[test]
    fn rejects_a_missing_or_edited_earlier_day() {
        let temp = tempdir().unwrap();
        let dir = temp.path();
        save(dir, DATE, b"original").unwrap();
        let old = day_path(dir);
        fs::remove_file(&old).unwrap();
        assert!(save(dir, "2026-01-02", b"new").is_err());
        fs::write(&old, b"changed").unwrap();
        assert!(save(dir, "2026-01-02", b"new").is_err());
        assert_eq!(fs::read(dir.join(BOOK)).unwrap(), b"original");
    }

    #[test]
    fn refuses_an_index_for_a_different_month_and_keeps_both_books() {
        let temp = tempdir().unwrap();
        let root = temp.path();
        save(root, DATE, b"january").unwrap();
        save(root, "2026-02-01", b"february").unwrap();
        fs::copy(
            root.join("ЖБД/Лютий 2026").join(INDEX),
            root.join(MONTH).join(INDEX),
        )
        .unwrap();
        assert!(save(root, "2026-01-02", b"new").is_err());
        assert_eq!(fs::read(root.join(BOOK)).unwrap(), b"january");
        assert_eq!(
            fs::read(root.join("ЖБД/ЖБД Лютий 2026.docx")).unwrap(),
            b"february"
        );
        assert!(!root.join(MONTH).join("ЖБД 02.01.2026.docx").exists());
    }

    #[test]
    fn concurrent_export_and_failed_render_leave_original_intact() {
        let temp = tempdir().unwrap();
        let dir = temp.path();
        save(dir, DATE, b"original").unwrap();
        let result = publish(dir, DATE, b"replacement", |_| {
            assert!(save(dir, DATE, b"concurrent").is_err());
            Err("render error".into())
        });
        assert_eq!(result.unwrap_err(), "render error");
        assert_eq!(fs::read(day_path(dir)).unwrap(), b"original");
        save(dir, DATE, b"retry").unwrap();
    }

    #[test]
    fn external_book_edit_during_render_survives_rollback() {
        let temp = tempdir().unwrap();
        let dir = temp.path();
        save(dir, DATE, b"original").unwrap();
        let result = publish(dir, DATE, b"replacement", |days| {
            fs::write(dir.join(BOOK), b"changed elsewhere").unwrap();
            Ok(days.concat())
        });
        assert!(result.is_err());
        assert_eq!(fs::read(dir.join(BOOK)).unwrap(), b"changed elsewhere");
        assert_eq!(fs::read(day_path(dir)).unwrap(), b"original");
    }

    #[test]
    fn failed_second_rename_restores_day_or_removes_only_its_new_copy() {
        for before in [None, Some(&b"original"[..])] {
            let temp = tempdir().unwrap();
            let dir = temp.path();
            let target = dir.join(day_name(DATE));
            if let Some(old) = before {
                fs::write(&target, old).unwrap();
            }
            let mut stage = Stage::acquire(dir).unwrap();
            let changes = [
                Change {
                    target: target.clone(),
                    before,
                    after: b"replacement",
                },
                Change {
                    target: dir.join("missing").join(BOOK),
                    before: None,
                    after: b"book",
                },
            ];
            assert!(stage.commit(&changes).is_err());
            assert!(!stage.retain);
            assert_eq!(read(&target, MAX_DAY).unwrap().as_deref(), before);
        }
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_even_when_contents_match() {
        let temp = tempdir().unwrap();
        let dir = temp.path();
        save(dir, DATE, b"original").unwrap();
        let original = dir.join("other.docx");
        fs::rename(dir.join(BOOK), &original).unwrap();
        std::os::unix::fs::symlink(&original, dir.join(BOOK)).unwrap();
        assert!(save(dir, DATE, b"update").is_err());
        assert_eq!(fs::read(&original).unwrap(), b"original");
        assert!(dir.join(BOOK).is_symlink());
    }
}
