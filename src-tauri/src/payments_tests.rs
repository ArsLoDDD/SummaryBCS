use super::*;

fn person(id: &str, category: PaymentPersonCategory) -> PaymentPerson {
    PaymentPerson {
        id: id.into(),
        full_name: format!("ОСОБА_{id} Ім'я По батькові"),
        rank: "солдат".into(),
        position: "оператор".into(),
        tax_id: "0012345678".into(),
        category,
        included_in_report: true,
        days: BTreeMap::new(),
        discipline: String::new(),
    }
}

fn fixture() -> PaymentReport {
    let mut main = person("main", PaymentPersonCategory::Regular);
    for (day, status) in [
        (1, "БР"),
        (2, "БР"),
        (3, "БР30"),
        (4, "БР"),
        (5, "30"),
        (6, "30Б"),
        (7, "ПУСТО"),
    ] {
        main.days.insert(format!("2026-11-{day:02}"), status.into());
    }
    let mut discipline = person("discipline", PaymentPersonCategory::Regular);
    discipline.discipline = "АЛКО".into();
    discipline.days.insert("2026-11-01".into(), "БР".into());
    let mut temporary = person("temporary", PaymentPersonCategory::Temporary);
    temporary.days.insert("2026-11-02".into(), "БР".into());
    let mut attached = person("attached", PaymentPersonCategory::Attached);
    attached.days.insert("2026-11-01".into(), "БР".into());
    attached.days.insert("2026-11-06".into(), "30Б".into());
    let operational = person("operational", PaymentPersonCategory::Operational);
    let mut excluded = person("excluded", PaymentPersonCategory::Regular);
    excluded.days.insert("2026-11-01".into(), "БР".into());
    excluded.included_in_report = false;
    PaymentReport {
        month: "2026-11".into(),
        kind: PaymentReportKind::Duty,
        unit_short_name: "1 РУБпАК".into(),
        military_unit: "А0000".into(),
        signer_position: "Командир роти".into(),
        signer_rank: "капітан".into(),
        signer_full_name: "Тестенко Іван Іванович".into(),
        parameters: DutyReportParameters {
            unit_full_name_genitive: "першої роти безпілотних авіаційних комплексів".into(),
            corps_unit_code: "А1111".into(),
            combat_areas: vec!["Умовний район 1".into(), "Умовний район 2".into()],
            corps_order_reference: "№ 1 від 01.11.2026".into(),
            unit_order_reference: "№ 2 від 01.11.2026".into(),
            basis_second: "Друга підстава".into(),
            basis_third: "Третя підстава".into(),
            section_three_first: "Текст після III один".into(),
            section_three_second: "Текст після III два".into(),
            section_three_third: "Текст після III три".into(),
        },
        people: vec![main, discipline, temporary, attached, operational, excluded],
    }
}

fn part(bytes: &[u8], name: &str) -> Vec<u8> {
    let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
    let mut bytes = Vec::new();
    archive
        .by_name(name)
        .unwrap()
        .read_to_end(&mut bytes)
        .unwrap();
    bytes
}

fn xml(bytes: &[u8], name: &str) -> String {
    String::from_utf8(part(bytes, name)).unwrap()
}
fn sheet(bytes: &[u8]) -> String {
    xml(bytes, "xl/worksheets/sheet1.xml")
}
fn cell(sheet: &str, reference: &str) -> String {
    let marker = format!("<c r=\"{reference}\"");
    let start = sheet
        .find(&marker)
        .unwrap_or_else(|| panic!("missing {reference}"));
    let end = sheet[start..]
        .find("</c>")
        .map(|offset| start + offset + 4)
        .unwrap_or_else(|| start + sheet[start..].find("/>").unwrap() + 2);
    sheet[start..end].to_string()
}

#[test]
fn manual_categories_match_original_period_codes_and_blank_is_not_payment() {
    let report = fixture();
    let main = person_month(&report.people[0], &report.month).unwrap();
    assert_eq!(
        periods_for(&main, "100"),
        vec![
            (
                ReportDate::parse("2026-11-01").unwrap(),
                ReportDate::parse("2026-11-02").unwrap()
            ),
            (
                ReportDate::parse("2026-11-04").unwrap(),
                ReportDate::parse("2026-11-04").unwrap()
            )
        ]
    );
    assert_eq!(periods_for(&main, "30").len(), 2);
    assert_eq!(periods_for(&main, "30У").len(), 1);
    assert_eq!(
        main.statuses
            .get(&ReportDate::parse("2026-11-07").unwrap())
            .unwrap()
            .report_code,
        ""
    );
    let mut contiguous = main.clone();
    contiguous.statuses.insert(
        ReportDate::parse("2026-11-04").unwrap(),
        DailyReportValue {
            report_code: "30".into(),
        },
    );
    assert_eq!(
        periods_for(&contiguous, "30").len(),
        1,
        "yellow and white thirty share the original report code"
    );
}

#[test]
fn duty_report_matches_original_tables_external_placement_and_parameter_rows() {
    let bytes = render_report(fixture()).unwrap();
    let sheet = sheet(&bytes);
    assert!(cell(&sheet, "C8").contains("ОСОБА_main"));
    assert!(cell(&sheet, "E8").contains("01.11.2026\n04.11.2026"));
    assert!(cell(&sheet, "F8").contains("02.11.2026\n04.11.2026"));
    assert!(cell(&sheet, "D8").contains("0012345678"));
    assert!(cell(&sheet, "C9").contains("ОСОБА_temporary"));
    assert!(cell(&sheet, "C13").contains("ОСОБА_main"));
    assert!(cell(&sheet, "C17").contains("ОСОБА_discipline"));
    for reference in ["E17", "F17"] {
        assert!(!cell(&sheet, reference).contains("2026"));
    }
    assert!(cell(&sheet, "C22").contains("ОСОБА_attached"));
    assert!(cell(&sheet, "C23").contains("ОСОБА_operational"));
    for reference in ["D22", "E22", "F22"] {
        assert!(
            !cell(&sheet, reference).contains("2026")
                && !cell(&sheet, reference).contains("0012345678")
        );
    }
    assert_eq!(sheet.matches("ОСОБА_attached").count(), 1);
    assert!(!sheet.contains("ОСОБА_excluded"));
    assert!(sheet.contains("листопада 2026"));
    assert!(sheet.contains("Умовний район 1, Умовний район 2"));
    for text in [
        "Друга підстава",
        "Третя підстава",
        "Текст після III один",
        "Текст після III два",
        "Текст після III три",
    ] {
        assert!(sheet.contains(text));
    }
    let workbook = xml(&bytes, "xl/workbook.xml");
    assert!(workbook.contains("Листопад 2026"));
    assert!(workbook.contains("$A$1:$F$69"));
    assert!(sheet.contains("ref=\"A1:F69\""));
    assert!(!sheet.contains("1048576"));
    assert!(!sheet.contains("XFD"));
}

#[test]
fn ten_k_includes_selected_external_ten_days_and_keeps_discipline_periods_blank() {
    let mut input = fixture();
    input.kind = PaymentReportKind::TenK;
    let bytes = render_report(input).unwrap();
    let sheet = sheet(&bytes);
    assert!(cell(&sheet, "C9").contains("ОСОБА_main"));
    assert!(cell(&sheet, "E9").contains("06.11.2026"));
    assert!(cell(&sheet, "C10").contains("ОСОБА_attached"));
    assert!(cell(&sheet, "C14").contains("ОСОБА_discipline"));
    assert!(!cell(&sheet, "E14").contains("2026"));
    assert!(!cell(&sheet, "F14").contains("2026"));
    assert!(!sheet.contains("ОСОБА_operational"));
    assert!(!sheet.contains("ОСОБА_excluded"));
    assert!(sheet.contains("ref=\"A1:F22\""));
}

#[test]
fn monthly_discipline_suppresses_all_pay_categories_in_both_reports_without_mutating_input() {
    let original = fixture();
    let snapshot = serde_json::to_value(&original).unwrap();
    let disciplinary = person_month(&original.people[1], &original.month).unwrap();
    assert_eq!(disciplinary.statuses.len(), 30);
    assert!(periods_for(&disciplinary, "100").is_empty());
    assert!(periods_for(&disciplinary, "30").is_empty());
    assert_eq!(periods_for(&disciplinary, "Д").len(), 1);
    render_report(original.clone()).unwrap();
    assert_eq!(serde_json::to_value(&original).unwrap(), snapshot);
}

#[test]
fn empty_reports_keep_all_template_blocks_and_unchanged_style_header_footer_parts() {
    for kind in [PaymentReportKind::Duty, PaymentReportKind::TenK] {
        let mut report = fixture();
        report.kind = kind;
        report.people.clear();
        let bytes = render_report(report).unwrap();
        let template = if kind == PaymentReportKind::Duty {
            DUTY_REPORT_TEMPLATE
        } else {
            TEN_K_REPORT_TEMPLATE
        };
        let original_sheet = template_text(template, "xl/worksheets/sheet1.xml").unwrap();
        let output_sheet = sheet(&bytes);
        assert_eq!(
            sheet_rows(&output_sheet, usize::MAX).unwrap().len(),
            sheet_rows(
                &original_sheet,
                if kind == PaymentReportKind::Duty {
                    64
                } else {
                    19
                }
            )
            .unwrap()
            .len()
        );
        assert_eq!(
            part(&bytes, "xl/styles.xml"),
            part(template, "xl/styles.xml")
        );
        let marker = "<headerFooter";
        if let Some(start) = original_sheet.find(marker) {
            let end = start
                + original_sheet[start..].find("</headerFooter>").unwrap()
                + "</headerFooter>".len();
            assert!(output_sheet.contains(&original_sheet[start..end]));
        }
        let mut source = ZipArchive::new(Cursor::new(template)).unwrap();
        let mut output = ZipArchive::new(Cursor::new(&bytes)).unwrap();
        assert_eq!(source.len(), output.len());
        for index in 0..source.len() {
            let name = source.by_index(index).unwrap().name().to_string();
            assert!(output.by_name(&name).is_ok());
            if !matches!(
                name.as_str(),
                "xl/worksheets/sheet1.xml" | "xl/workbook.xml" | "xl/sharedStrings.xml"
            ) {
                assert_eq!(
                    part(template, &name),
                    part(&bytes, &name),
                    "preserved part {name}"
                );
            }
        }
        let shared = xml(&bytes, "xl/sharedStrings.xml");
        assert!(shared.contains("А0000"));
        assert!(shared.contains("Іван ТЕСТЕНКО"));
        assert!(!shared.contains("{{номер військової частини}}"));
    }
}

#[test]
fn user_content_is_literal_text_not_xml_formula_or_another_template_marker() {
    let mut report = fixture();
    report.people[0].full_name = "=HYPERLINK(\"x\") <tag> & {{номер військової частини}}".into();
    report.signer_position = "{{основний підписант повне звання}} & <script>".into();
    let bytes = render_report(report).unwrap();
    let sheet = sheet(&bytes);
    assert!(
        sheet.contains("=HYPERLINK(&quot;x&quot;) &lt;tag&gt; &amp; {{номер військової частини}}")
    );
    assert!(!sheet.contains("<f>"));
    assert!(!sheet.contains("<tag>"));
    let shared = xml(&bytes, "xl/sharedStrings.xml");
    assert!(shared.contains("{{основний підписант повне звання}} &amp; &lt;script&gt;"));
}

#[test]
fn calendar_boundaries_and_malformed_input_are_rejected_without_panicking() {
    for value in [
        "2025-02-29",
        "2026-04-31",
        "2026-13-01",
        "0000-01-01",
        "2026-00-01",
        "2026-01-00",
        "2026-1-01",
        "999-01-01",
        "тест--01",
    ] {
        assert!(ReportDate::parse(value).is_err(), "{value}");
    }
    assert!(ReportDate::parse("2024-02-29").is_ok());
    assert!(ReportDate::parse("2000-02-29").is_ok());
    assert!(ReportDate::parse("1900-02-29").is_err());
    for month in ["2026-00", "2026-13", "2026-1", "тест---", "2026-02junk"] {
        assert!(validate_month(month).is_err());
    }
    let mut report = fixture();
    report.people[0]
        .days
        .insert("2026-12-01".into(), "БР".into());
    assert!(render_report(report).is_err());
    let mut report = fixture();
    report.people[0]
        .days
        .insert("2026-11-08".into(), "100".into());
    assert!(render_report(report).is_err());
    let mut report = fixture();
    report.people[0].discipline = "unknown".into();
    assert!(render_report(report).is_err());
    let mut report = fixture();
    report.people.push(report.people[0].clone());
    assert!(render_report(report).is_err());
    let mut report = fixture();
    report.parameters.basis_second = "\0".into();
    assert!(render_report(report).is_err());
    let mut report = fixture();
    report.people[0].full_name = "x".repeat(32768);
    assert!(render_report(report).is_err());
    let mut json = serde_json::to_value(fixture()).unwrap();
    json["unexpected"] = true.into();
    assert!(serde_json::from_value::<PaymentReport>(json).is_err());
}

#[test]
fn exports_atomically_with_private_permissions_and_preserves_existing_output_on_error() {
    let directory = tempfile::tempdir().unwrap();
    let output = directory
        .path()
        .join("Рапорт ДВ 1 РУБпАК Листопад 2026.xlsx");
    let path = output.to_string_lossy().into_owned();
    export_report(fixture(), path.clone()).unwrap();
    let original = fs::read(&output).unwrap();
    assert!(original.starts_with(b"PK"));
    let mut invalid = fixture();
    invalid.month = "bad".into();
    assert!(export_report(invalid, path).is_err());
    assert_eq!(fs::read(&output).unwrap(), original);
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(&output).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
}

#[test]
fn refuses_source_templates_and_wrong_extensions_without_modifying_any_source() {
    let directory = tempfile::tempdir().unwrap();
    for (index, template) in [DUTY_REPORT_TEMPLATE, TEN_K_REPORT_TEMPLATE]
        .into_iter()
        .enumerate()
    {
        let output = directory.path().join(format!("template{index}.xlsx"));
        fs::write(&output, template).unwrap();
        assert!(export_report(fixture(), output.to_string_lossy().into_owned()).is_err());
        assert_eq!(fs::read(output).unwrap(), template);
    }
    assert!(export_report(
        fixture(),
        directory
            .path()
            .join("report.docx")
            .to_string_lossy()
            .into_owned()
    )
    .is_err());
    assert!(export_report(fixture(), directory.path().to_string_lossy().into_owned()).is_err());
}

#[test]
#[cfg(unix)]
fn refuses_symlink_output() {
    let directory = tempfile::tempdir().unwrap();
    let target = directory.path().join("target.xlsx");
    let link = directory.path().join("link.xlsx");
    fs::write(&target, b"original").unwrap();
    std::os::unix::fs::symlink(&target, &link).unwrap();
    assert!(export_report(fixture(), link.to_string_lossy().into_owned()).is_err());
    assert_eq!(fs::read(target).unwrap(), b"original");
}
