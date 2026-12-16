use super::*;
use serde_json::json;
use std::io::Read;
use tempfile::tempdir;
const DATE: &str = "2026-12-03";

fn read_docx(file: &Path) -> String {
    let mut zip = zip::ZipArchive::new(fs::File::open(file).unwrap()).unwrap();
    let mut xml = String::new();
    zip.by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut xml)
        .unwrap();
    xml
}
fn br(id: &str, title: &str) -> Document {
    let builtin =
        serde_json::to_value(manual_document::builtin_document("form".into()).unwrap()).unwrap();
    Document::Br {
        date: DATE.into(),
        id: id.into(),
        title: title.into(),
        template: serde_json::from_value(builtin["bytes"].clone()).unwrap(),
        edits: vec![],
    }
}
fn daily(date: &str, text: &str) -> journal::JournalSheet {
    let h: Vec<serde_json::Value> =
        serde_json::from_str(include_str!("../../src/journalHeadings.json")).unwrap();
    let mut fields = h
        .iter()
        .map(|x| (x["id"].as_str().unwrap(), ""))
        .collect::<BTreeMap<_, _>>();
    fields.insert("5", text);
    serde_json::from_value(json!({"date":date,"time":"23:59","title":"ABC","signer":"","position":"","rank":"","note":"","fields":fields})).unwrap()
}
fn pbd(text: &str) -> Document {
    serde_json::from_value(json!({"kind":"pbd","date":DATE,"document":{"values":{"report_date":"03.12.2026","report_number":text}}})).unwrap()
}

#[test]
fn automatic_archive_reopens_real_files_of_every_kind_and_rolls_to_new_month() {
    let tmp = tempdir().unwrap();
    let location = choose(&tmp.path().join("Editor.exe"), None).unwrap();
    let root = &location.path;
    assert_eq!(root, &tmp.path().join(ROOT));
    assert!(!location.fallback);
    initialize(root, DATE).unwrap();
    initialize(root, DATE).unwrap();
    for kind in SECTIONS {
        assert!(root.join(kind).join("Грудень 2026").is_dir());
    }
    assert!(root.join("БР/Грудень 2026/03.12.2026").is_dir());
    for label in ["FRST001", "LAST002"] {
        let mut bcs = excel::sample_bcs();
        bcs["unitName"] = json!(label);
        let mut plan = excel::sample_plan();
        plan["rows"][0]["cells"][1] = json!(label);
        archive(
            root,
            Document::Bcs {
                date: DATE.into(),
                request: bcs,
                heading: "ABC".into(),
            },
        )
        .unwrap();
        archive(
            root,
            Document::Plan {
                date: DATE.into(),
                request: plan,
            },
        )
        .unwrap();
        archive(root, pbd(label)).unwrap();
        archive(
            root,
            Document::Journal {
                sheet: daily(DATE, label),
            },
        )
        .unwrap();
        archive(root, br("a", "Тест")).unwrap();
    }
    archive(root, br("b", "Тест")).unwrap();
    archive(root, br("b", "Змінено")).unwrap();
    let brdir = root.join("БР/Грудень 2026/03.12.2026");
    assert!(read_docx(&brdir.join("БР Тест.docx")).contains("<w:body>"));
    assert!(read_docx(&brdir.join("БР Змінено.docx")).contains("<w:body>"));
    assert_eq!(
        fs::read_dir(brdir)
            .unwrap()
            .flatten()
            .filter(|e| e.path().extension().is_some_and(|x| x == "docx"))
            .count(),
        2
    );
    let bcs = excel::latest_bcs(root).unwrap().unwrap();
    assert_eq!(serde_json::to_value(bcs).unwrap()["unitName"], "LAST002");
    let plan = crate::flight_plan::import_document(
        root.join("План польотів/Грудень 2026/План польотів 03.12.2026.xlsx")
            .to_string_lossy()
            .into(),
    )
    .unwrap();
    assert_eq!(plan.rows[0].cells[1], "LAST002");
    for name in [
        "ПБД/Грудень 2026/ПБД 03.12.2026.docx",
        "ЖБД/Грудень 2026/ЖБД 03.12.2026.docx",
        "ЖБД/ЖБД Грудень 2026.docx",
    ] {
        let xml = read_docx(&root.join(name));
        assert!(xml.contains("LAST002"), "{name}");
        assert!(!xml.contains("FRST001"));
    }
    let before = fs::read(root.join("ЖБД/ЖБД Грудень 2026.docx")).unwrap();
    for reserved in [
        "ЖБД/ЖБД Грудень 2026.docx",
        "ЖБД/Грудень 2026/ЖБД 03.12.2026.docx",
    ] {
        assert!(save_journal_as(&root.join(reserved), &daily(DATE, "OTHER")).is_err());
    }
    save_journal_as(&tmp.path().join("Копія.docx"), &daily(DATE, "OTHER")).unwrap();
    assert!(read_docx(&tmp.path().join("Копія.docx")).contains("OTHER"));
    initialize(root, "2027-01-01").unwrap();
    archive(
        root,
        Document::Journal {
            sheet: daily("2027-01-01", "YEAR"),
        },
    )
    .unwrap();
    assert!(read_docx(&root.join("ЖБД/ЖБД Січень 2027.docx")).contains("YEAR"));
    assert_eq!(
        before,
        fs::read(root.join("ЖБД/ЖБД Грудень 2026.docx")).unwrap()
    );
    assert!(root.join("БР/Січень 2027/01.01.2027").is_dir());
}

#[test]
fn plan_for_tomorrow_uses_its_own_month_and_keeps_the_previous_file() {
    let tmp = tempdir().unwrap();
    let root = choose(&tmp.path().join("Editor.exe"), None).unwrap().path;
    initialize(&root, "2026-12-31").unwrap();
    let plans = [
        ("2026-12-31", "Грудень 2026/План польотів 31.12.2026.xlsx"),
        ("2027-01-01", "Січень 2027/План польотів 01.01.2027.xlsx"),
    ];
    for (date, _) in plans {
        let mut request = excel::sample_plan();
        request["reportDate"] = json!(date);
        archive(
            &root,
            Document::Plan {
                date: date.into(),
                request,
            },
        )
        .unwrap();
    }
    for (date, name) in plans {
        let path = root.join("План польотів").join(name);
        let plan = crate::flight_plan::import_document(path.to_str().unwrap().into()).unwrap();
        assert_eq!(plan.report_date, date);
    }
}

#[test]
fn side_by_side_bundle_paths_and_restricted_install() {
    let tmp = tempdir().unwrap();
    let app = tmp.path().join("Editor.app/Contents/MacOS/Editor");
    assert_eq!(executable_folder(&app).unwrap(), tmp.path());
    let docs = tmp.path().join("Documents");
    fs::create_dir(&docs).unwrap();
    let fallback = choose(&tmp.path().join("unavailable/app.exe"), Some(&docs)).unwrap();
    assert!(fallback.fallback);
    assert_eq!(fallback.path, docs.join(ROOT));
    assert!(initialize(tmp.path(), "2026-02-29").is_err());
    assert!(initialize(tmp.path(), "../2026-01").is_err());
    assert!(!br_name("../../title: xyz  .docx").contains('/'));
}
#[test]
fn settings_round_trip_damaged_file_and_external_changes() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    assert_eq!(read_settings(root).unwrap(), None);
    for value in [r#"{"unitName":"ABC"}"#, r#"{"unitName":"BCD","new":true}"#] {
        write_settings(root, value).unwrap();
        assert_eq!(read_settings(root).unwrap().unwrap(), value);
    }
    fs::write(root.join(SETTINGS), b"broken").unwrap();
    assert!(read_settings(root).is_err());
    assert!(write_settings(root, "{}").is_err());
    assert_eq!(fs::read(root.join(SETTINGS)).unwrap(), b"broken");
    archive(root, pbd("ABC")).unwrap();
    let file = root.join("ПБД/Грудень 2026/ПБД 03.12.2026.docx");
    fs::write(&file, b"external").unwrap();
    assert!(archive(root, pbd("XYZ")).is_err());
    assert_eq!(fs::read(&file).unwrap(), b"external");
    assert!(!file.parent().unwrap().join(".editor-pending").exists());
}

#[cfg(unix)]
#[test]
fn archive_rejects_replaced_month_symlink() {
    let tmp = tempdir().unwrap();
    let other = tempdir().unwrap();
    fs::create_dir(tmp.path().join("ПБД")).unwrap();
    std::os::unix::fs::symlink(other.path(), tmp.path().join("ПБД/Грудень 2026")).unwrap();
    assert!(archive(tmp.path(), pbd("ABC")).is_err());
    assert_eq!(fs::read_dir(other.path()).unwrap().count(), 0);
}

#[test]
fn bcs_name_uses_the_short_unit_and_an_intact_portable_date() {
    assert_eq!(
        bcs_name("  1   РУБАК  ", DATE),
        "БЧС 1 РУБАК 03.12.2026.xlsx"
    );
    assert_eq!(
        bcs_name(" Назва/А:*?    Б\nВ... ", DATE),
        "БЧС Назва-А- Б-В 03.12.2026.xlsx"
    );
    assert_eq!(bcs_name("... ", DATE), "БЧС Підрозділ 03.12.2026.xlsx");
    let part = "І".repeat(106);
    let name = bcs_name(&format!("{part}📝{}", "Ш".repeat(250)), DATE);
    assert_eq!(name, format!("БЧС {part} 03.12.2026.xlsx"));
    assert!(name.len() < 256);
}

fn bcs(unit: &str, date: &str) -> Document {
    let mut request = excel::sample_bcs();
    request["unitName"] = json!(unit);
    request["reportDate"] = json!(stamp(date));
    Document::Bcs {
        date: date.into(),
        request,
        heading: "Штаб".into(),
    }
}

#[test]
fn bcs_daily_update_renames_only_the_managed_workbook_after_a_successful_write() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    let dir = folder(root, "БЧС", DATE).unwrap();
    let legacy = "БЧС 03.12.2026.xlsx";
    store_file(&dir, DATE, legacy, |s| {
        s.xlsx(|path| excel::write_bcs(path, DATE, excel::sample_bcs(), String::new()))
    })
    .unwrap();
    let baseline = fs::read(dir.join(legacy)).unwrap();
    let mut bad = bcs("1 РУБАК", DATE);
    if let Document::Bcs { request, .. } = &mut bad {
        request["reportDate"] = json!("04.12.2026");
    }
    assert!(archive(root, bad).is_err());
    assert_eq!(fs::read(dir.join(legacy)).unwrap(), baseline);
    let target = dir.join("БЧС 1 РУБАК 03.12.2026.xlsx");
    assert!(!target.exists());
    archive(root, bcs("1 РУБАК", DATE)).unwrap();
    assert!(!dir.join(legacy).exists());
    assert!(target.is_file());
    archive(root, bcs("1 РУБАК", DATE)).unwrap();
    archive(root, bcs("1 РУБАК", "2026-12-04")).unwrap();
    archive(root, bcs("2 РУБАК", DATE)).unwrap();
    assert!(!target.exists());
    assert!(dir.join("БЧС 2 РУБАК 03.12.2026.xlsx").is_file());
    assert!(dir.join("БЧС 1 РУБАК 04.12.2026.xlsx").is_file());
    assert_eq!(
        excel::latest_bcs(root).unwrap().unwrap().report_date,
        "2026-12-04"
    );
}

#[test]
fn renamed_bcs_preserves_external_edits_and_prioritizes_the_index_on_recovery() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    let dir = folder(root, "БЧС", DATE).unwrap();
    archive(root, bcs("Я", DATE)).unwrap();
    let old = dir.join("БЧС Я 03.12.2026.xlsx");
    excel::write_bcs(&old, DATE, excel::sample_bcs(), "Edited".into()).unwrap();
    let external = fs::read(&old).unwrap();
    archive(root, bcs("1 РУБАК", DATE)).unwrap();
    assert_eq!(fs::read(&old).unwrap(), external);
    let recovered = excel::latest_bcs(root).unwrap().unwrap();
    assert_eq!(
        serde_json::to_value(recovered).unwrap()["unitName"],
        "1 РУБАК"
    );
    assert!(archive(root, bcs("Я", DATE)).is_err());
    assert_eq!(fs::read(&old).unwrap(), external);
    assert!(dir.join("БЧС 1 РУБАК 03.12.2026.xlsx").is_file());
}
