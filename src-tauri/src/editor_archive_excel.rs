//! Save the same XLSX as manual export, always at the archive's staging path.
use crate::{crew_register::validate_date, flight_plan, generator};
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::{fs, path::Path};

fn staged_request<T: DeserializeOwned>(
    path: &Path,
    report_date: &str,
    mut request: Value,
) -> Result<T, String> {
    let body = request.as_object_mut().ok_or("Некоректні дані XLSX.")?;
    if body.get("reportDate").and_then(Value::as_str) != Some(report_date) {
        return Err("Дата XLSX не збігається з датою архіву.".into());
    }
    let output = path.to_str().ok_or("Некоректний шлях архіву XLSX.")?;
    body.insert("outputPath".into(), Value::String(output.to_owned()));
    serde_json::from_value(request).map_err(|_| "Некоректні поля архівного XLSX.".into())
}

pub(crate) fn write_bcs(
    path: &Path,
    date: &str,
    request: Value,
    heading: String,
) -> Result<(), String> {
    validate_date(date)?;
    let stamp = format!("{}.{}.{}", &date[8..], &date[5..7], &date[..4]);
    let request = staged_request(path, &stamp, request)?;
    generator::export_filled_with_heading(request, heading).map(|_| ())
}

pub(crate) fn write_plan(path: &Path, date: &str, request: Value) -> Result<(), String> {
    validate_date(date)?;
    flight_plan::export(staged_request(path, date, request)?).map(|_| ())
}

fn archive_date(file: &Path) -> Option<String> {
    if !file.extension()?.to_str()?.eq_ignore_ascii_case("xlsx") {
        return None;
    }
    let stem = file.file_stem()?.to_str()?;
    if stem.starts_with('.') || stem.starts_with("~$") {
        return None;
    }
    let stamp = stem.get(stem.len().checked_sub(10)?..)?;
    if !stamp.is_ascii() || stamp.as_bytes()[2] != b'.' || stamp.as_bytes()[5] != b'.' {
        return None;
    }
    let date = format!("{}-{}-{}", &stamp[6..], &stamp[3..5], &stamp[..2]);
    validate_date(&date).ok()?;
    Some(date)
}

const READ_ERROR: &str = "Не вдалося переглянути папку БЧС. Перевірте доступ до архіву.";

/// Startup fallback only. Ignore filesystem modification times, external links
/// and Excel lock files. Never descend beyond a single month directory.
pub(crate) fn latest_bcs(
    root: &Path,
) -> Result<Option<crate::editor_import::ImportedEditorWorkspace>, String> {
    let base = root.join("БЧС");
    for dir in [root, &base] {
        match fs::symlink_metadata(dir) {
            Ok(meta) if meta.is_dir() => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            _ => return Err(READ_ERROR.into()),
        }
    }
    let mut files = Vec::new();
    for folder in fs::read_dir(base).map_err(|_| READ_ERROR)? {
        let folder = folder.map_err(|_| READ_ERROR)?;
        if !folder.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let name = folder.file_name().to_string_lossy().to_lowercase();
        let indexed = crate::editor_archive::indexed_bcs_names(&folder.path());
        for file in fs::read_dir(folder.path()).map_err(|_| READ_ERROR)? {
            let file = file.map_err(|_| READ_ERROR)?;
            if !file.file_type().is_ok_and(|kind| kind.is_file()) {
                continue;
            }
            let path = file.path();
            let Some(date) = archive_date(&path) else {
                continue;
            };
            let month = crate::editor_archive::month_name(&date).to_lowercase();
            if name != month && Some(name.as_str()) != month.split_whitespace().next() {
                continue;
            }
            let standard = path
                .file_name()
                .is_some_and(|value| value.to_string_lossy().starts_with("БЧС "));
            let current = indexed.get(&date).is_some_and(|tracked| {
                path.file_name().and_then(|s| s.to_str()) == Some(tracked.as_str())
            });
            files.push((date, name == month, current, standard, path));
        }
    }
    if files.is_empty() {
        return Ok(None);
    }
    files.sort_unstable();
    for (date, _, _, _, path) in files.into_iter().rev() {
        let Some(path) = path.to_str() else {
            continue;
        };
        if let Ok(data) = crate::editor_import::import_bcs_editor(path.into()) {
            // A consolidated workbook needs interactive confirmation of the
            // source-to-unit mapping before it can become an editor draft.
            if !data.is_summary() && data.report_date == date {
                return Ok(Some(data));
            }
        }
    }
    Err(
        "Не вдалося відновити БЧС. Перевірте файли та відповідність дат у назвах і таблицях."
            .into(),
    )
}

#[cfg(test)]
pub(crate) fn sample_bcs() -> Value {
    let schema: Value =
        serde_json::from_str(include_str!("../../src/shared/bcs-schema.json")).unwrap();
    serde_json::json!({
        "unitName": "ABC", "reportDate": "03.12.2026", "structureType": "company",
        "authorizedStrength": 1,
        "blocks": [{"id": "a", "kind": "companyManagement", "name": "A", "slots": 1}],
        "people": [{"blockId": "a", "rank": "XX", "fullName": "ABC DEF GHI", "location": schema["locations"][0]}]
    })
}

#[cfg(test)]
pub(crate) fn sample_plan() -> Value {
    let mut cells = vec!["ABC"; 14];
    cells[12] = "00:00";
    cells[13] = "01:00";
    serde_json::json!({
        "unitName": "ABC", "reportDate": "2026-12-03",
        "rows": [{"crewId":"a", "cells":cells}]
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const DATE: &str = "2026-12-03";

    #[test]
    fn bcs_workbook_reopens_with_the_archive_date_and_no_client_path() {
        let dir = tempfile::tempdir().unwrap();
        let output = dir.path().join("БЧС 03.12.2026.xlsx");
        let other = dir.path().join("other.xlsx");
        let mut request = sample_bcs();
        request["outputPath"] = json!(other);
        write_bcs(&output, DATE, request, "TEST".into()).unwrap();
        assert!(!other.exists());
        let data =
            crate::editor_import::import_bcs_editor(output.to_str().unwrap().into()).unwrap();
        let data = serde_json::to_value(data).unwrap();
        assert_eq!(data["reportDate"], DATE);
        assert_eq!(data["peopleBySlot"].as_object().unwrap().len(), 1);
    }

    #[test]
    fn plan_workbook_reopens_with_the_archive_date_and_no_client_path() {
        let dir = tempfile::tempdir().unwrap();
        let output = dir.path().join("Файл.xlsx");
        let other = dir.path().join("other.xlsx");
        let mut request = sample_plan();
        request["outputPath"] = json!(other);
        write_plan(&output, DATE, request).unwrap();
        assert!(!other.exists());
        let data = flight_plan::import_document(output.to_str().unwrap().into()).unwrap();
        assert_eq!(data.report_date, DATE);
        assert_eq!(data.rows.len(), 1);
        assert_eq!(data.rows[0].cells[1], "ABC");
    }

    #[test]
    fn startup_recovers_latest_valid_report_by_document_date() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert!(latest_bcs(root).unwrap().is_none());
        let legacy = root.join("БЧС/Грудень");
        let january = root.join("БЧС/Січень 2027");
        fs::create_dir_all(&legacy).unwrap();
        fs::create_dir_all(&january).unwrap();
        let old = legacy.join("ABC 03.12.2026.XLSX");
        fs::write(legacy.join("~$ABC 04.12.2026.xlsx"), b"locked").unwrap();
        fs::write(legacy.join(".archive 05.12.2026.xlsx"), b"temporary").unwrap();
        assert!(latest_bcs(root).unwrap().is_none());
        write_bcs(&old, DATE, sample_bcs(), "TEST".into()).unwrap();
        fs::copy(&old, january.join("БЧС 02.01.2027.xlsx")).unwrap();
        fs::write(january.join("БЧС 03.01.2027.xlsx"), b"bad zip").unwrap();
        assert_eq!(latest_bcs(root).unwrap().unwrap().report_date, DATE);
        fs::remove_file(old).unwrap();
        assert!(latest_bcs(root).is_err());
        let mut next = sample_bcs();
        next["reportDate"] = json!("01.01.2027");
        write_bcs(
            &january.join("БЧС 01.01.2027.xlsx"),
            "2027-01-01",
            next,
            "TEST".into(),
        )
        .unwrap();
        write_bcs(
            &legacy.join("БЧС 03.12.2026.xlsx"),
            DATE,
            sample_bcs(),
            "TEST".into(),
        )
        .unwrap();
        assert_eq!(latest_bcs(root).unwrap().unwrap().report_date, "2027-01-01");
    }

    #[cfg(unix)]
    #[test]
    fn startup_does_not_follow_symlinks_or_read_nested_papers() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let legacy = root.join("БЧС/Грудень");
        let nested = legacy.join("папка");
        fs::create_dir_all(&nested).unwrap();
        let name = "БЧС 03.12.2026.xlsx";
        write_bcs(&nested.join(name), DATE, sample_bcs(), "TEST".into()).unwrap();
        symlink(&nested, root.join("БЧС/Грудень 2026")).unwrap();
        symlink(nested.join(name), legacy.join(name)).unwrap();
        assert!(latest_bcs(root).unwrap().is_none());
    }

    #[test]
    fn mismatched_or_impossible_dates_do_not_create_files() {
        let dir = tempfile::tempdir().unwrap();
        let output = dir.path().join("test.xlsx");
        for date in ["2026-12-04", "2026-02-29", ""] {
            assert!(write_bcs(
                &output,
                date,
                json!({"reportDate":"03.12.2026"}),
                String::new()
            )
            .is_err());
            assert!(write_plan(&output, date, json!({"reportDate": DATE})).is_err());
        }
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }
}
