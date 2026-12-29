use super::*;
use std::fs;

fn sample(month: &str) -> PaymentTable {
    let days = dates(month).unwrap();
    PaymentTable {
        month: month.into(),
        unit_name: "ТЕСТ & <підрозділ>".into(),
        people: CATEGORIES
            .into_iter()
            .enumerate()
            .map(|(i, (category, _))| TablePerson {
                id: format!("id-{i}"),
                full_name: format!("МАКЕТ Тестовий {i}"),
                rank: "тестове".into(),
                position: "=текст _x0041_\r\nдругий рядок".into(),
                unit_name: "Група Б".into(),
                category,
                discipline: ["", "", "АЛКО", "СЗЧ"][i].into(),
                included_in_report: i != 2,
                days: if i == 0 {
                    days.iter()
                        .zip(CHOICES)
                        .map(|(d, code)| (d.clone(), code.into()))
                        .chain([(days.last().unwrap().clone(), "БР30".into())])
                        .collect()
                } else {
                    BTreeMap::new()
                },
            })
            .collect(),
    }
}

fn write_sheet(path: &Path, sheet: &str) {
    xlsx::write_styled_workbook(path, SHEET, sheet, STYLES, THEME).unwrap();
}

#[test]
fn payments_read_xlsx_identifies_a_renamed_monthly_table_and_reports_corrupt_days() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("БЧС 01.11.2026.XLSX");
    let table = sample("2026-11");
    let xml = worksheet(&table).unwrap();
    write_sheet(&path, &xml);
    let result = crate::payments_import::read(&path).unwrap();
    assert_eq!(
        serde_json::to_value(result).unwrap(),
        serde_json::json!({"kind": "table", "table": table})
    );

    write_sheet(&path, &xml.replacen("БР30</t>", "БР300</t>", 1));
    let err = crate::payments_import::read(&path).unwrap_err();
    assert!(err.contains("I4"), "{err}");
    assert_eq!(err, read(&path).unwrap_err());
}

#[test]
fn payments_read_xlsx_rejects_unknown_sheets_temporary_files_and_bad_archives() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Виплати.xlsx");
    let xml = worksheet(&sample("2026-11")).unwrap();
    xlsx::write_styled_workbook(&path, "Інший аркуш", &xml, STYLES, THEME).unwrap();
    let err = crate::payments_import::read(&path).unwrap_err();
    assert!(err.contains("«Виплати»") && err.contains("«БЧС»"), "{err}");
    fs::write(&path, "unknown file").unwrap();
    assert!(crate::payments_import::read(&path).is_err());
    for name in ["~$Виплати.xlsx", "Виплати.xlsm"] {
        let path = dir.path().join(name);
        write_sheet(&path, &xml);
        assert!(crate::payments_import::read(&path).is_err());
    }
}

#[test]
fn preserves_editor_codes_metadata_and_blank_days_in_calendar_months() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Виплати.XLSX");
    for month in ["2026-02", "2028-02", "2026-09", "2026-12"] {
        export(sample(month), path.to_string_lossy().into_owned()).unwrap();
        assert_eq!(read(&path).unwrap(), sample(month));
        let mut book = ZipArchive::new(File::open(&path).unwrap()).unwrap();
        let xml = xlsx::read_text(&mut book, "xl/worksheets/sheet1.xml").unwrap();
        assert!(!xml.contains("<f>"));
        assert!(xml.contains("hidden=\"1\""));
        assert!(xml.contains("<dataValidations count=\"4\""));
        assert!(!xml.contains("taxId"));
    }
}

#[test]
fn uses_live_excel_values_with_numeric_cells_and_blank_cells() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Виплати.xlsx");
    let mut expected = sample("2026-12");
    let edited = worksheet(&expected)
        .unwrap()
        .replace(
            r#"<c r="H4" s="5" t="inlineStr"><is><t xml:space="preserve">БР</t></is></c>"#,
            r#"<c r="H4"><v>30</v></c>"#,
        )
        .replace(
            r#"<c r="I4" s="5" t="inlineStr"><is><t xml:space="preserve">БР30</t></is></c>"#,
            r#"<c r="I4" s="5"/>"#,
        )
        .replace("МАКЕТ Тестовий 0", "МАКЕТ &#1058;естовий");
    expected.people[0].full_name = "МАКЕТ Тестовий".into();
    expected.people[0]
        .days
        .insert("2026-12-01".into(), "30".into());
    expected.people[0].days.remove("2026-12-02");
    write_sheet(&path, &edited);
    assert_eq!(read(&path).unwrap(), expected);
}

#[test]
fn rejects_invalid_or_ambiguous_values_coordinates_and_formulas() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Виплати.xlsx");
    let xml = worksheet(&sample("2028-02")).unwrap();
    for (from, to) in [
        ("ТАБЛИЦЯ ВИПЛАТ", "Чужа форма"),
        ("2028-02", "2026-02"),
        ("id-0", "id-1"),
        ("id-0", ""),
        ("МАКЕТ Тестовий 0", " "),
        ("АЛКО</t>", "Інша</t>"),
        ("Основний склад", ""),
        ("Так</t>", "yes</t>"),
        ("БР30</t>", "БР300</t>"),
        ("ПІБ</t>", "Звання</t>"),
        ("r=\"H4\"", "r=\"I4\""),
        ("r=\"H4\"", "r=\"H5\""),
        ("r=\"H4\"", "r=\"XFD4\""),
        (
            "<c r=\"H4\"",
            "<c r=\"H4\"><f>1+1</f><v>30</v></c><c r=\"H4\"",
        ),
        (
            "<is><t xml:space=\"preserve\">БР</t></is>",
            "<f>1+1</f><v>30</v>",
        ),
        ("</worksheet>", ""),
    ] {
        let bad = xml.replacen(from, to, 1);
        assert_ne!(bad, xml, "test sample missing {from}");
        write_sheet(&path, &bad);
        assert!(read(&path).is_err(), "accepted invalid value {to}");
    }
}

#[test]
fn refuses_report_templates_other_sheets_and_non_spreadsheets() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Report.xlsx");
    for data in [
        super::super::DUTY_REPORT_TEMPLATE,
        super::super::TEN_K_REPORT_TEMPLATE,
        b"not xlsx",
    ] {
        fs::write(&path, data).unwrap();
        assert!(read(&path).is_err());
    }
    let xml = worksheet(&sample("2026-09")).unwrap();
    xlsx::write_styled_workbook(&path, "БЧС", &xml, STYLES, THEME).unwrap();
    assert!(read(&path).is_err());
    let other = dir.path().join("Виплати.xlsm");
    write_sheet(&other, &xml);
    assert!(read(&other).is_err());
}

#[test]
fn invalid_export_keeps_previous_file_and_rejects_extra_fields() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Виплати.xlsx");
    fs::write(&path, b"previous").unwrap();
    let mut table = sample("2028-02");
    table.people[0]
        .days
        .insert("2028-03-01".into(), "БР".into());
    assert!(export(table, path.to_string_lossy().into_owned()).is_err());
    assert_eq!(fs::read(&path).unwrap(), b"previous");
    let mut data = serde_json::to_value(sample("2028-02")).unwrap();
    data["people"][0]["taxId"] = serde_json::json!("не передавати");
    assert!(serde_json::from_value::<PaymentTable>(data).is_err());
}
