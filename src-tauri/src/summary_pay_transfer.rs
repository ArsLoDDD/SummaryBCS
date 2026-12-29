//! One month's payroll grid. This transfer never loads or restores workspace data.
use super::{
    portable_path, protected_roots, read_optional, validation, write_private, PathBuf,
    MAX_DRAFT_SIZE,
};
use serde::{de::IgnoredAny, Deserialize};

const FORMAT: &str = "summary-bcs-payments";
const INVALID: &str = "Оберіть місячну таблицю виплат JSON, експортовану зі Зведення БЧС.";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope<'a> {
    format: &'a str,
    version: u8,
    month: &'a str,
    people: Vec<IgnoredAny>,
}

fn validate(payload: &str) -> Result<(), String> {
    if payload.len() > MAX_DRAFT_SIZE {
        return Err("Файл виплат перевищує 20 МіБ.".into());
    }
    // Check nested JSON (including Unicode and depth) without allocating a
    // second copy of the entire grid. The app checks each row before merging.
    if !payload.trim_start().starts_with('{') || validation::validate(payload).is_err() {
        return Err(INVALID.into());
    }
    let data: Envelope<'_> = serde_json::from_str(payload).map_err(|_| INVALID)?;
    if data.format != FORMAT || !matches!(data.version, 1 | 2) {
        return Err(INVALID.into());
    }
    if data.month.len() != 7
        || crate::crew_register::validate_date(&format!("{}-01", data.month)).is_err()
    {
        return Err("Некоректний місяць у таблиці виплат.".into());
    }
    if !(1..=20_000).contains(&data.people.len()) {
        return Err("Таблиця виплат має містити від 1 до 20 000 осіб.".into());
    }
    Ok(())
}

fn read(path: &str, protected: &[PathBuf]) -> Result<String, String> {
    let path = portable_path(path, protected)?;
    let bytes = read_optional(&path, MAX_DRAFT_SIZE)?.ok_or("Файл виплат не знайдено.")?;
    let payload = String::from_utf8(bytes).map_err(|_| INVALID)?;
    validate(&payload)?;
    Ok(payload)
}

fn write(path: &str, payload: &str, protected: &[PathBuf]) -> Result<String, String> {
    validate(payload)?;
    let output = portable_path(path, protected)?;
    if let Some(bytes) = read_optional(&output, MAX_DRAFT_SIZE)? {
        if !std::str::from_utf8(&bytes).is_ok_and(|previous| validate(previous).is_ok()) {
            return Err("За цим шляхом уже є інший файл JSON. Виберіть іншу назву.".into());
        }
    }
    write_private(&output, payload.as_bytes())?;
    Ok(output.to_string_lossy().into_owned())
}

pub(crate) fn read_pay_summary(app: tauri::AppHandle, path: String) -> Result<String, String> {
    read(&path, &protected_roots(&app)?)
}

pub(crate) fn write_pay_summary(
    app: tauri::AppHandle,
    path: String,
    payload: String,
) -> Result<String, String> {
    write(&path, &payload, &protected_roots(&app)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const SAMPLE: &str = r#"{"format":"summary-bcs-payments","version":1,"month":"2026-12","people":[{"fullName":"Макет","days":{"2026-12-01":"ЛІК"}}]}"#;

    #[test]
    fn round_trip_and_replace_only_monthly_tables() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Виплати.JSON");
        let file = path.to_string_lossy();
        assert!(read(&file, &[]).is_err());
        write(&file, SAMPLE, &[]).unwrap();
        assert_eq!(read(&file, &[]).unwrap(), SAMPLE);
        let revised = SAMPLE
            .replace("ЛІК", "ВІДП")
            .replace("version\":1", "version\":2");
        write(&file, &revised, &[]).unwrap();
        assert!(write(&file, "{}", &[]).is_err());
        assert_eq!(read(&file, &[]).unwrap(), revised);
        let backup = br#"{"format":"summary-bcs-editor-data","version":1}"#;
        fs::write(&path, backup).unwrap();
        assert!(read(&file, &[]).is_err());
        assert!(write(&file, SAMPLE, &[]).is_err());
        assert_eq!(fs::read(&path).unwrap(), backup);
    }

    #[test]
    fn validates_version_month_size_and_number_of_people() {
        for month in ["2000-01", "2200-12"] {
            validate(&SAMPLE.replace("2026-12", month)).unwrap();
        }
        for month in [
            "1999-12", "2201-01", "2026-00", "2026-13", "2026-1", "2026/12",
        ] {
            assert!(validate(&SAMPLE.replace("2026-12", month)).is_err());
        }
        assert!(validate(&SAMPLE.replace("version\":1", "version\":2")).is_ok());
        assert!(validate(&SAMPLE.replace("version\":1", "version\":3")).is_err());
        assert!(validate(&SAMPLE.replace("Макет", r"\uDEAD")).is_err());
        assert!(validate(&" ".repeat(MAX_DRAFT_SIZE + 1)).is_err());
        for count in [0, 1, 20_000, 20_001] {
            let table = serde_json::json!({
                "format":FORMAT, "version":1, "month":"2024-02",
                "people":vec![serde_json::json!({}); count]
            });
            assert_eq!(
                validate(&table.to_string()).is_ok(),
                (1..=20_000).contains(&count)
            );
        }
    }

    #[test]
    fn rejects_private_locations_and_large_or_invalid_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("table.json");
        let file = path.to_string_lossy();
        let protected = [dir.path().to_owned()];
        fs::write(&path, SAMPLE).unwrap();
        assert!(read(&file, &protected).is_err());
        assert!(write(&file, SAMPLE, &protected).is_err());
        fs::write(&path, [0xff]).unwrap();
        assert!(read(&file, &[]).is_err());
        fs::File::create(&path)
            .unwrap()
            .set_len((MAX_DRAFT_SIZE + 1) as u64)
            .unwrap();
        assert!(read(&file, &[]).is_err());
        assert!(write(&file, SAMPLE, &[]).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinks_in_both_directions() {
        let dir = tempfile::tempdir().unwrap();
        let original = dir.path().join("original.json");
        let link = dir.path().join("link.json");
        fs::write(&original, SAMPLE).unwrap();
        std::os::unix::fs::symlink(&original, &link).unwrap();
        let path = link.to_string_lossy();
        assert!(read(&path, &[]).is_err());
        assert!(write(&path, SAMPLE, &[]).is_err());
        assert!(link.is_symlink());
        assert_eq!(fs::read_to_string(original).unwrap(), SAMPLE);
    }
}
