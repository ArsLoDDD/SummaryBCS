//! Reopen the same source at export and verify every changed span against
//! the reviewed copy before touching any Office package.
mod edits;
mod legacy;
mod media;
mod names;
#[cfg(test)]
use edits::Span;
use edits::{patch_runs, Change, Edits};
use names::CopyTitle;
use sha2::{Digest, Sha256};
mod excel;
mod text;
mod word;

use crate::{archive_io, native_work::FILES};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

const TOO_LARGE: &str = "Забагато тексту або клітинок. Зменште файл чи розділіть пакет.";
const WRITE_ERROR: &str =
    "Не вдалося створити копії. Перевірте права доступу та місце у вибраній папці.";
const LIMIT_BYTES: usize = 16 * 1024 * 1024;
const LIMIT_CELLS: usize = 500_000;

#[derive(Debug, Serialize)]
pub(crate) struct Content {
    pub sheets: Vec<Vec<Vec<String>>>,
    pub warnings: Vec<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Word,
    Act,
    Pbd,
    Br,
    Journal,
    Table,
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
struct Source {
    path: PathBuf,
    digest: String,
    format: String,
    #[serde(default, rename = "docMode", skip_serializing_if = "Option::is_none")]
    doc_mode: Option<legacy::Mode>,
}

#[derive(Serialize)]
pub(crate) struct Input {
    #[serde(rename = "copyTitle")]
    copy_title: CopyTitle,
    source: Source,
    kind: Kind,
    #[serde(flatten)]
    content: Content,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edited {
    source: Source,
    #[serde(default, rename = "textOnlyAccepted")]
    text_only_accepted: bool,
    edits: Vec<Change>,
    kind: Kind,
    sheets: Vec<Vec<Vec<String>>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Export {
    directory: String,
    reviewed: bool,
    reveal: bool,
    files: Vec<Edited>,
}

#[derive(Serialize)]
pub(crate) struct Saved {
    directory: String,
    names: Vec<String>,
    count: usize,
    opened: bool,
}

fn validate(sheets: &[Vec<Vec<String>>], table: bool) -> Result<(usize, usize), String> {
    if sheets.is_empty() || sheets.len() > 65 || (!table && sheets.len() != 1) {
        return Err(TOO_LARGE.into());
    }
    let mut cells = 0;
    let mut size = 0;
    let mut visible = false;
    for sheet in sheets {
        if sheet.len() > 50_000 {
            return Err(TOO_LARGE.into());
        }
        for row in sheet {
            if row.len() > 1024 {
                return Err(TOO_LARGE.into());
            }
            cells += row.len().max(1);
            for value in row {
                size += value.len();
                if size > LIMIT_BYTES || cells > LIMIT_CELLS {
                    return Err(TOO_LARGE.into());
                }
                if value.chars().any(|c| {
                    (c.is_control() && !matches!(c, '\t' | '\n' | '\r'))
                        || matches!(c, '\u{fffe}' | '\u{ffff}')
                }) {
                    return Err(
                        "Знайдено недопустимі символи. Перезбережіть документ у Word або Excel."
                            .into(),
                    );
                }
                visible |= !value.trim().is_empty();
            }
        }
    }
    if !visible {
        return Err(
            "У документі немає доступного тексту. Скановані сторінки не розпізнаються.".into(),
        );
    }
    Ok((size, cells))
}

fn read(path: &Path) -> Result<Input, String> {
    load(path, None).map(|(input, _)| input)
}

const CHANGED: &str = "Оригінал змінився після перегляду. Додайте його ще раз і перевірте копію.";
fn load(path: &Path, expected: Option<&Source>) -> Result<(Input, Vec<u8>), String> {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if path
        .file_name()
        .is_none_or(|name| name.to_string_lossy().starts_with("~$"))
    {
        return Err("Виберіть збережений документ замість тимчасового файлу Office.".into());
    }
    let limit = match ext.as_str() {
        "doc" | "docx" => crate::manual_document::MAX_TEMPLATE_BYTES,
        "xlsx" => crate::xlsx::MAX_ARCHIVE_BYTES as usize,
        "txt" | "csv" | "tsv" => LIMIT_BYTES,
        "xls" => return Err("Збережіть стару таблицю XLS у форматі XLSX.".into()),
        _ => return Err("Підтримуються DOC, DOCX, XLSX, CSV, TSV і TXT.".into()),
    };
    let bytes = archive_io::read(path, limit)
        .ok()
        .flatten()
        .ok_or_else(|| {
            format!(
                "Не вдалося відкрити документ. Перевірте доступ до файлу й розмір до {} МБ.",
                limit / 1024 / 1024
            )
        })?;
    let table = matches!(ext.as_str(), "xlsx" | "csv" | "tsv");
    let mut source = Source {
        path: path.to_path_buf(),
        digest: format!("{:x}", Sha256::digest(&bytes)),
        format: if matches!(ext.as_str(), "doc" | "docx") {
            "docx".to_string()
        } else {
            ext
        },
        doc_mode: None,
    };
    if expected.is_some_and(|item| item.path != source.path || item.digest != source.digest) {
        return Err(CHANGED.into());
    }
    let binary = source.format == "docx" && bytes.starts_with(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1");
    let (content, bytes) = if binary {
        let (content, converted, mode) =
            legacy::open(&bytes, expected.and_then(|item| item.doc_mode))?;
        source.doc_mode = Some(mode);
        if mode == legacy::Mode::Text {
            source.format = "txt".into();
        }
        (content, converted)
    } else {
        let content = match source.format.as_str() {
            "docx" if bytes.starts_with(b"{\\rtf") => return Err("Файл має вміст RTF. Збережіть копію у Word як DOCX, не змінюючи розширення вручну.".into()),
            "docx" => word::read(&bytes)?,
            "xlsx" => excel::read(&bytes)?,
            ext => text::read(&bytes, ext)?,
        };
        (content, bytes)
    };
    if expected.is_some_and(|item| item != &source) {
        return Err(CHANGED.into());
    }
    validate(&content.sheets, table)?;
    let kind = if table {
        Kind::Table
    } else {
        let top: String = content
            .sheets
            .iter()
            .flatten()
            .flatten()
            .flat_map(|cell| cell.chars().chain([' ']))
            .take(2200)
            .collect();
        let title = top
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_uppercase();
        // An act cites its source report. The latter's title is not the
        // title of this document, and "7." and "8." can be row numbers.
        let report = title.find("ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ");
        let before_report = &title[..report.unwrap_or(title.len())];
        if ["АКТ ПУСКІВ", "АКТ ПУСКУ", "АКТ ЗАПУСКІВ", "АКТ ЗАПУСКУ"]
            .iter()
            .any(|name| before_report.contains(name))
        {
            Kind::Act
        } else if report.is_some() {
            Kind::Pbd
        } else if title.contains("ЖУРНАЛ БОЙОВИХ ДІЙ")
            || title.contains("ЖУРНАЛ ВЕДЕННЯ БОЙОВИХ ДІЙ")
        {
            Kind::Journal
        } else if title.contains("БОЙОВЕ РОЗПОРЯДЖЕННЯ") {
            Kind::Br
        } else {
            Kind::Word
        }
    };
    Ok((
        Input {
            copy_title: CopyTitle::from_source(path, kind),
            source,
            kind,
            content,
        },
        bytes,
    ))
}

fn render_copy(file: &Edited) -> Result<Vec<u8>, String> {
    let (input, bytes) = load(&file.source.path, Some(&file.source))?;
    if input.kind != file.kind {
        return Err(CHANGED.into());
    }
    let original = &input.content.sheets;
    let edits = edits::verify(
        original,
        &file.sheets,
        &file.edits,
        matches!(file.source.format.as_str(), "docx" | "txt"),
    )?;
    match file.source.format.as_str() {
        "docx" => word::render_copy(&bytes, original, &file.sheets, &edits),
        "xlsx" => excel::render_copy(&bytes, original, &file.sheets, &edits),
        ext => text::render_copy(&bytes, ext, &file.sheets[0]),
    }
}

// Persist only completed files, and never replace an original or a prior
// export. A collision may also come from another simultaneous export.
fn publish(
    folder: &Path,
    mut temp: tempfile::NamedTempFile,
    file: &Edited,
    index: usize,
) -> Result<String, String> {
    let stem = CopyTitle::from_source(&file.source.path, file.kind).stem(index);
    for n in 1..=9999 {
        let suffix = if n == 1 {
            String::new()
        } else {
            format!(" ({n})")
        };
        let name = format!("{stem}{suffix}.{}", file.source.format);
        match temp.persist_noclobber(folder.join(&name)) {
            Ok(_) => return Ok(name),
            Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => {
                temp = error.file
            }
            Err(_) => return Err(WRITE_ERROR.into()),
        }
    }
    Err(WRITE_ERROR.into())
}

fn export(request: Export) -> Result<Saved, String> {
    if !request.reviewed || request.files.is_empty() || request.files.len() > 100 {
        return Err(
            "Перегляньте кожну копію перед збереженням. За раз можна обробити до 100 документів."
                .into(),
        );
    }
    let mut total = 0;
    let mut cells = 0;
    for file in &request.files {
        if file.text_only_accepted != (file.source.doc_mode == Some(legacy::Mode::Text)) {
            return Err("Додайте DOCX з оформленням або окремо підтвердьте збереження лише тексту DOC у TXT.".into());
        }
        let (size, count) = validate(&file.sheets, file.kind == Kind::Table)?;
        total += size;
        cells += count;
        if total > 64 * 1024 * 1024 || cells > 2_000_000 {
            return Err(TOO_LARGE.into());
        }
    }
    let folder = Path::new(&request.directory);
    if !folder.is_absolute() || !fs::symlink_metadata(folder).is_ok_and(|m| m.is_dir()) {
        return Err("Виберіть доступну локальну папку для копій.".into());
    }
    // Fully verify the batch before exposing the first final name.
    let mut staged = Vec::with_capacity(request.files.len());
    for (index, file) in request.files.iter().enumerate() {
        let data = render_copy(file).map_err(|error| format!("Файл {}. {error}", index + 1))?;
        let mut temp = tempfile::NamedTempFile::new_in(folder).map_err(|_| WRITE_ERROR)?;
        temp.write_all(&data)
            .and_then(|_| temp.as_file().sync_all())
            .map_err(|_| WRITE_ERROR)?;
        staged.push(temp);
    }
    let mut names = Vec::with_capacity(staged.len());
    for (index, (temp, file)) in staged.into_iter().zip(&request.files).enumerate() {
        match publish(folder, temp, file, index + 1) {
            Ok(name) => names.push(name),
            Err(error) => {
                for name in names {
                    let _ = fs::remove_file(folder.join(name));
                }
                return Err(error);
            }
        }
    }
    let opened = request.reveal && crate::editor_archive::open(folder).is_ok();
    Ok(Saved {
        directory: request.directory,
        count: names.len(),
        names,
        opened,
    })
}

#[tauri::command]
pub(crate) async fn anon_read(path: String) -> Result<Input, String> {
    FILES.run(move || read(Path::new(&path))).await
}
#[tauri::command]
pub(crate) async fn anon_export(request: Export) -> Result<Saved, String> {
    FILES.run(move || export(request)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(path: &Path, replacement: &str) -> Edited {
        let Input {
            source,
            kind,
            content,
            ..
        } = read(path).unwrap();
        let mut sheets = content.sheets;
        let cell = &mut sheets[0][0][0];
        let end = cell.encode_utf16().count();
        *cell = replacement.to_string();
        Edited {
            source,
            text_only_accepted: false,
            kind,
            sheets,
            edits: vec![Change {
                s: 0,
                r: 0,
                c: 0,
                start: 0,
                end,
                text: replacement.into(),
            }],
        }
    }
    fn files(folder: &Path, reviewed: bool) -> Export {
        let a = folder.join("source.txt");
        let b = folder.join("source.csv");
        fs::write(&a, "Прізвище\r\n2. Вступ\r\n").unwrap();
        fs::write(&b, "\"23421 23211\";Інша клітинка\r\n").unwrap();
        Export {
            directory: folder.to_string_lossy().to_string(),
            reviewed,
            reveal: false,
            files: vec![entry(&a, "ТЕСТЕНКО-001"), entry(&b, "00000 00000")],
        }
    }
    #[test]
    fn launch_act_and_report_do_not_confuse_each_others_titles() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("22.12.2026.txt");
        let act = "АКТ ПУСКІВ № 001/ДСК";
        let report = "Підсумкове бойове донесення № 002/ДСК";
        fs::write(&path, format!("{act}\nПідстава — {report}")).unwrap();
        let input = read(&path).unwrap();
        assert_eq!(input.kind, Kind::Act);
        assert_eq!(input.copy_title.stem(1), "Акт_пусків_ТЕСТ_001_22.12.2026");
        fs::write(&path, format!("{report}\nДодаток — {act}")).unwrap();
        assert_eq!(read(&path).unwrap().kind, Kind::Pbd);
    }

    #[test]
    fn binary_pbd_opens_passively_and_never_silently_loses_formatting() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("report.DOC");
        let bytes = crate::pbd_summary_import::legacy::test_document(0x200, |word, _| {
            let count = u32::from_le_bytes(word[76..80].try_into().unwrap()) as usize;
            let at = 1024 + (count - 7) * 2;
            for (i, c) in "\x13DDEAUTO\x15".encode_utf16().enumerate() {
                word[at + i * 2..at + i * 2 + 2].copy_from_slice(&c.to_le_bytes());
            }
        });
        fs::write(&path, &bytes).unwrap();
        let input = read(&path).unwrap();
        assert_eq!(input.kind, Kind::Pbd);
        assert_eq!(input.source.doc_mode, Some(legacy::Mode::Text));
        assert_eq!(input.source.format, "txt");
        assert!(input.content.warnings[0].contains("DDEAUTO"));
        assert_eq!(
            input.content.sheets[0][0][0],
            "3.3. – ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ"
        );
        let request = |accepted| {
            let mut file = entry(&path, "Тест");
            file.text_only_accepted = accepted;
            Export {
                directory: dir.path().to_string_lossy().into_owned(),
                reviewed: true,
                reveal: false,
                files: vec![file],
            }
        };
        assert!(export(request(false)).is_err());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        let saved = export(request(true)).unwrap();
        let text =
            fs::read_to_string(Path::new(&saved.directory).join("ПБД_ТЕСТ_001.txt")).unwrap();
        assert_eq!(text, "\u{feff}Тест\r\nІ Ї Є Ґ ’\r\n");
        assert_eq!(fs::read(&path).unwrap(), bytes);
        let stale = request(true);
        fs::write(&path, b"changed").unwrap();
        assert!(export(stale).err().unwrap().ends_with(CHANGED));
    }

    #[test]
    fn encrypted_or_damaged_doc_never_falls_back_to_raw_text() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("report.doc");
        let encrypted = crate::pbd_summary_import::legacy::test_document(0x100, |_, _| {});
        fs::write(&path, &encrypted).unwrap();
        assert!(read(&path).err().unwrap().contains("зашифрований"));
        fs::write(&path, &encrypted[..100]).unwrap();
        assert!(read(&path).is_err());
    }

    #[test]
    fn export_uses_selected_folder_and_preserves_existing_files_and_sources() {
        let dir = tempfile::tempdir().unwrap();
        assert!(export(files(dir.path(), false)).is_err());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
        let first = export(files(dir.path(), true)).unwrap();
        fs::write(
            dir.path().join("Документ_ТЕСТ_001.txt"),
            "Не перезаписувати",
        )
        .unwrap();
        let second = export(files(dir.path(), true)).unwrap();
        let output = dir.path();
        assert_eq!(Path::new(&first.directory), output);
        assert_eq!(first.directory, second.directory);
        assert_eq!(
            first.names,
            ["Документ_ТЕСТ_001.txt", "Таблиця_ТЕСТ_002.csv"]
        );
        assert_eq!(
            second.names,
            ["Документ_ТЕСТ_001 (2).txt", "Таблиця_ТЕСТ_002 (2).csv"]
        );
        assert_eq!(fs::read_dir(output).unwrap().count(), 6);
        assert!(fs::read_dir(output)
            .unwrap()
            .all(|e| e.unwrap().path().is_file()));
        assert_eq!(
            fs::read_to_string(output.join("Документ_ТЕСТ_001.txt")).unwrap(),
            "Не перезаписувати"
        );
        assert_eq!(
            fs::read_to_string(output.join("Документ_ТЕСТ_001 (2).txt")).unwrap(),
            "ТЕСТЕНКО-001\r\n2. Вступ\r\n"
        );
        assert_eq!(
            fs::read_to_string(output.join("Таблиця_ТЕСТ_002.csv")).unwrap(),
            "\"00000 00000\";Інша клітинка\r\n"
        );
        assert_eq!(
            fs::read_to_string(dir.path().join("source.txt")).unwrap(),
            "Прізвище\r\n2. Вступ\r\n"
        );
    }

    #[test]
    fn stale_source_or_unreviewed_text_cannot_publish_any_part_of_batch() {
        let dir = tempfile::tempdir().unwrap();
        let mut request = files(dir.path(), true);
        request.files[1].sheets[0][0][1].push('!');
        assert!(export(request).is_err());
        let request = files(dir.path(), true);
        fs::write(dir.path().join("source.csv"), "new content").unwrap();
        assert!(export(request).err().unwrap().contains(CHANGED));
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
        for name in [
            "~$report.doc",
            "archive.xls",
            "hidden.xlsm",
            "test.exe",
            "copy.docx",
        ] {
            let path = dir.path().join(name);
            fs::write(&path, b"dummy").unwrap();
            assert!(read(&path).is_err());
        }
    }
}
