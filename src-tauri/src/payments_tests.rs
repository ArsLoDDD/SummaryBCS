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
        sections: Vec::new(),
        approvals: Vec::new(),
        petition: String::new(),
        ten_basis: String::new(),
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

fn summary_fixture() -> PaymentReport {
    let mut report = fixture();
    report.kind = PaymentReportKind::Summary;
    report.petition = "Прошу врахувати подані відомості.".into();
    report.approvals = (1..=5)
        .map(|i| PaymentApproval {
            text: format!("Текст {i}"),
            position: format!("Посада {i}"),
            rank: format!("Звання {i}"),
            full_name: format!("Назва{i} Ім’я"),
        })
        .collect();
    let days = &mut report.people[0].days;
    days.insert("2026-11-04".into(), "30".into());
    days.insert("2026-11-08".into(), "30".into());
    let sanction = &mut report.people[1];
    sanction.discipline = "Догана & № 7 від 19.11.2026".into();
    sanction.days = [11, 12, 13, 16]
        .into_iter()
        .map(|d| (format!("2026-11-{d}"), "ПУСТО".into()))
        .collect();
    report
}

#[test]
fn summary_uses_effective_periods_and_independent_dated_sanctions() {
    let original = summary_fixture();
    let json = serde_json::to_value(&original).unwrap();
    assert_eq!(json["kind"], "summary");
    let report: PaymentReport = serde_json::from_value(json).unwrap();
    let bytes = render_report(report).unwrap();
    let sheet = sheet(&bytes);
    for (reference, text) in [
        ("D1", "А0000"),
        ("A5", "I. Доповідаю"),
        ("A5", &original.parameters.unit_full_name_genitive),
        ("A5", "Умовний район 1, Умовний район 2"),
        ("C8", "ОСОБА_main"),
        ("D8", "0012345678"),
        ("D8", "t=\"inlineStr\""),
        ("E8", "01.11.2026"),
        ("F8", "02.11.2026"),
        ("C9", "ОСОБА_temporary"),
        ("A10", "ІІ. Доповідаю"),
        ("A10", "листопада 2026 року"),
        ("A13", ">1<"),
        ("E13", "03.11.2026\n08.11.2026"),
        ("F13", "05.11.2026\n08.11.2026"),
        ("A14", "10 000 грн"),
        ("E17", "06.11.2026"),
        ("C18", "ОСОБА_attached"),
        ("A19", "Підстава:\n1. Бойове розпорядження"),
        ("A19", "2. Друга підстава\n3. Третя підстава"),
        ("A19", &original.petition),
        ("A20", "Разом з тим повідомляю"),
        (
            "E22",
            "з 11.11.2026\nпо 13.11.2026\nз 16.11.2026\nпо 16.11.2026",
        ),
        ("F22", "Догана &amp; № 7 від 19.11.2026"),
        ("A24", "IІІ. Доповідаю"),
        ("C27", "ОСОБА_attached"),
        ("D27", "0012345678"),
        ("E27", "01.11.2026"),
        ("F27", "01.11.2026"),
        ("A28", "Текст після III один"),
        ("A29", "Текст після III два"),
        ("A30", "Текст після III три"),
        ("A32", "Командир роти"),
        ("A33", "капітан"),
        ("E33", "Іван ТЕСТЕНКО"),
        ("A35", "ПОГОДЖЕНО:"),
        ("A36", "Текст 1"),
        ("A38", "Посада 1"),
        ("A39", "Звання 1"),
        ("E39", "Ім’я НАЗВА1"),
        ("E47", "Ім’я НАЗВА2"),
        ("E54", "Ім’я НАЗВА3"),
        ("E61", "Ім’я НАЗВА4"),
        ("E69", "Ім’я НАЗВА5"),
    ] {
        assert!(
            cell(&sheet, reference).contains(text),
            "{reference} missing {text}"
        );
    }
    assert_eq!(sheet.matches("ОСОБА_discipline").count(), 1);
    assert_eq!(sheet.matches("ПОГОДЖЕНО:").count(), 1);
    for range in [
        "A1:F73", "A6:A7", "E11:F11", "A24:F24", "E33:F33", "E69:F69",
    ] {
        assert!(sheet.contains(&format!("ref=\"{range}\"")), "{range}");
    }
    assert!(xml(&bytes, "xl/workbook.xml").contains("$A$1:$F$73"));
    assert_eq!(
        part(&bytes, "xl/styles.xml"),
        part(DUTY_REPORT_TEMPLATE, "xl/styles.xml")
    );
    assert!(!sheet.contains("<rowBreaks"));
    assert!(!sheet.contains(" t=\"s\""));
    assert!(!sheet.contains("ОСОБА_excluded"));
    assert!(!sheet.contains("ОСОБА_operational"));
    assert!(!xml(&bytes, "xl/sharedStrings.xml").contains("<si>"));
    assert!(!xml(&bytes, "docProps/core.xml").contains("creator"));
}

#[test]
fn summary_main_form_inserts_37_and_53_lines_without_shifting_the_wrong_block() {
    let mut input = summary_fixture();
    input.sections = vec!["100".into(), "30".into(), "sanctions".into()];
    let mut rows: Vec<_> = (0..53)
        .map(|i| {
            let mut entry = person(&format!("test{i}"), PaymentPersonCategory::Regular);
            if i < 37 {
                for day in [1, 3, 5, 7] {
                    entry.days.insert(format!("2026-11-{day:02}"), "БР".into());
                }
            }
            entry.days.insert("2026-11-09".into(), "30".into());
            entry.days.insert("2026-11-10".into(), "БР30".into());
            entry
        })
        .collect();
    rows.push(input.people[1].clone());
    let mut subordinate = input.people[3].clone();
    subordinate.category = PaymentPersonCategory::Operational;
    rows.push(subordinate);
    input.people = rows;
    let bytes = render_report(input).unwrap();
    let output = sheet(&bytes);
    for (address, expected) in [
        ("A44", ">37<"),
        ("C44", "ОСОБА_test36"),
        ("A45", "ІІ. Доповідаю"),
        ("A48", ">1<"),
        ("A100", ">53<"),
        ("C100", "ОСОБА_test52"),
        ("E100", "09.11.2026"),
        ("F100", "10.11.2026"),
        ("A101", "Підстава:"),
        ("A102", "Разом з тим"),
        ("F104", "Догана"),
        ("A106", "IІІ. Доповідаю"),
        ("C109", "ОСОБА_attached"),
        ("F109", "01.11.2026"),
        ("A112", "Текст після III три"),
        ("E115", "Іван ТЕСТЕНКО"),
        ("A117", "ПОГОДЖЕНО:"),
        ("E151", "Ім’я НАЗВА5"),
    ] {
        assert!(
            cell(&output, address).contains(expected),
            "{address} missing {expected}"
        );
    }
    assert_eq!(output.matches("ОСОБА_attached").count(), 1);
    assert_eq!(cell(&output, "E44").matches("11.2026").count(), 4);
    assert!(!output.contains("10 000 грн"));
    assert!(xml(&bytes, "xl/workbook.xml").contains("$A$1:$F$155"));
}

#[test]
fn summary_long_signatures_have_space_without_widening_the_table() {
    for section in ["30", "10"] {
        let mut input = summary_fixture();
        input.sections = vec![section.into()];
        input.signer_position = "Начальник відділення ".repeat(7);
        input.signer_full_name = "ЗРАЗОК-ПЕРЕВІРОЧНИЙ Перевірка".into();
        input.approvals[0].full_name = input.signer_full_name.clone();
        let output = sheet(&render_report(input).unwrap());
        let rows = sheet_rows(&output, usize::MAX).unwrap();
        let mut names = 0;
        for (index, row) in rows {
            if row.contains("Перевірка ЗРАЗОК-ПЕРЕВІРОЧНИЙ") {
                assert!(output.contains(&format!("ref=\"D{index}:F{index}\"")));
                names += 1;
            }
            if row.contains("Начальник відділення") {
                assert_eq!(row.matches("Начальник відділення").count(), 7);
                assert_eq!(xml_attribute(&row, "ht"), Some("38"));
            }
        }
        assert_eq!(names, if section == "10" { 1 } else { 2 });
    }
}

#[test]
fn summary_empty_optional_parameters_do_not_render_fake_orders_or_dangling_punctuation() {
    let mut input = summary_fixture();
    input.parameters = DutyReportParameters {
        unit_full_name_genitive: "підрозділу".into(),
        combat_areas: vec!["".into(), "  ".into()],
        basis_second: "Єдина підстава".into(),
        ..Default::default()
    };
    input.petition = "Абзац\n".repeat(26);
    input.people.truncate(1);
    let output = sheet(&render_report(input).unwrap());
    assert!(!output.contains("а саме:"));
    assert!(!output.contains("Бойове розпорядження командира"));
    assert!(output.contains("1. Єдина підстава"));
    assert!(!output.contains("\n2. "));
    assert_eq!(output.matches("Абзац").count(), 26);
    assert!(!output.contains("06.09.2026"));
    assert!(!output.contains("{{"));
    assert!(!output.contains(">IІІ. Доповідаю"));
}

#[test]
fn summary_does_not_claim_absent_sanctions_or_other_empty_categories() {
    let mut report = summary_fixture();
    report.people = vec![report.people[2].clone()];
    let regular = sheet(&render_report(report.clone()).unwrap());
    assert!(regular.contains(">I. Доповідаю"));
    assert!(!regular.contains(">ІІ. Доповідаю"));
    assert!(!regular.contains(">IІІ. Доповідаю"));
    assert!(!regular.contains("Дисциплінарне стягнення"));
    assert!(!regular.contains("були застосовані"));
    assert!(!regular.contains("10 000 грн"));
    assert!(!regular.contains(&report.petition));
    assert!(regular.contains(&report.parameters.section_three_third));
    report.people[0].category = PaymentPersonCategory::Attached;
    let external = sheet(&render_report(report.clone()).unwrap());
    assert!(external.contains(">IІІ. Доповідаю"));
    assert!(!external.contains(">I. Доповідаю"));
    assert!(external.contains(&report.parameters.section_three_third));
    report.people[0]
        .days
        .insert("2026-11-05".into(), "30".into());
    let external = sheet(&render_report(report.clone()).unwrap());
    assert!(external.contains(">ІІ. Доповідаю"));
    assert!(external.contains(&report.petition));
    assert_eq!(external.matches("ОСОБА_temporary").count(), 2);
    report.sections = vec!["sanctions".into()];
    assert!(render_report(report).is_err());
}

#[test]
fn summary_all_nonempty_section_selections_only_include_their_own_rows() {
    let keys = ["100", "30", "10", "sanctions"];
    let titles = [
        ">I. Доповідаю",
        ">ІІ. Доповідаю",
        "10 000 грн",
        "Разом з тим повідомляю",
    ];
    for mask in 1..16 {
        let selected = |i: usize| mask & (1 << i) != 0;
        let mut report = summary_fixture();
        report.ten_basis = "Окрема підстава для десяти".into();
        report.sections = (0..4)
            .rev()
            .filter(|&i| selected(i))
            .map(|i| keys[i].into())
            .collect();
        let bytes = render_report(report).unwrap();
        let sheet = sheet(&bytes);
        let mut previous = 0;
        for (i, title) in titles.iter().enumerate() {
            let pos = sheet.find(title);
            assert_eq!(pos.is_some(), selected(i), "mask {mask}, {title}");
            if let Some(pos) = pos {
                assert!(pos > previous);
                previous = pos;
            }
        }
        assert_eq!(sheet.contains("Окрема підстава для десяти"), selected(2));
        assert_eq!(sheet.contains("Третя підстава"), selected(1));
        assert_eq!(sheet.contains("ОСОБА_temporary"), selected(0));
        assert_eq!(sheet.contains(">IІІ. Доповідаю"), selected(0));
        assert_eq!(sheet.contains("Текст після III"), selected(0));
        assert_eq!(sheet.contains("ОСОБА_discipline"), selected(3));
        assert_eq!(sheet.contains("Догана"), selected(3));
        assert_eq!(
            sheet.matches("ОСОБА_main").count(),
            (0..3).filter(|&i| selected(i)).count()
        );
        let last = sheet_rows(&sheet, usize::MAX).unwrap().last().unwrap().0;
        let sign = last - if mask == 4 { 4 } else { 40 };
        assert!(cell(&sheet, &format!("E{sign}")).contains("Іван ТЕСТЕНКО"));
        if mask == 4 {
            assert!(cell(&sheet, "A3").contains("РАПОРТ"));
            assert!(cell(&sheet, "C9").contains("ОСОБА_main"));
            assert_eq!(
                part(&bytes, "xl/styles.xml"),
                part(TEN_K_REPORT_TEMPLATE, "xl/styles.xml")
            );
        }
        assert!(xml(&bytes, "xl/workbook.xml").contains(&format!("$A$1:$F${last}")));
    }
}

#[test]
fn summary_large_export_keeps_contiguous_rows_and_well_formed_xml() {
    let mut report = summary_fixture();
    let main = &report.people[0];
    report.people = (0..300)
        .map(|i| PaymentPerson {
            id: i.to_string(),
            full_name: format!("ОСОБА_{i} <&>"),
            ..main.clone()
        })
        .collect();
    let bytes = render_report(report).unwrap();
    let output = sheet(&bytes);
    let rows = sheet_rows(&output, usize::MAX).unwrap();
    assert_eq!(rows.len(), 958);
    for (i, (n, _)) in rows.iter().take(rows.len() - 1).enumerate() {
        assert_eq!(*n, i + 1);
    }
    assert_eq!(output.matches("ОСОБА_299 &lt;&amp;&gt;").count(), 3);
    assert!(cell(&output, "E920").contains("Іван ТЕСТЕНКО"));
    assert!(xml(&bytes, "xl/workbook.xml").contains("$A$1:$F$960"));
    let archive = ZipArchive::new(Cursor::new(&bytes)).unwrap();
    for path in archive.file_names().filter(|name| name.ends_with(".xml")) {
        let text = xml(&bytes, path);
        let mut reader = quick_xml::Reader::from_str(&text);
        while reader.read_event().unwrap() != quick_xml::events::Event::Eof {}
    }
}

#[test]
fn summary_keeps_payment_days_outside_explicit_sanctions_and_preserves_editor_rules() {
    for sections in [vec!["missing".into()], vec!["30".into(), "30".into()]] {
        let mut report = summary_fixture();
        report.sections = sections;
        assert!(render_report(report).is_err());
    }
    let mut report = summary_fixture();
    report.people[1]
        .days
        .insert("2026-11-16".into(), "БР".into());
    let partial = sheet(&render_report(report.clone()).unwrap());
    assert_eq!(partial.matches("ОСОБА_discipline").count(), 2);
    assert!(cell(&partial, "E9").contains("16.11.2026"));
    assert!(cell(&partial, "E23").contains("по 13.11.2026"));
    assert!(!cell(&partial, "E23").contains("16.11.2026"));
    report.people[1].days.retain(|_, code| code == "БР");
    assert!(render_report(report).is_err());
    let mut editor = fixture();
    for kind in [PaymentReportKind::Duty, PaymentReportKind::TenK] {
        editor.kind = kind;
        let legacy_json = serde_json::to_value(&editor).unwrap();
        assert!(legacy_json.get("sections").is_none());
        let legacy = serde_json::from_value(legacy_json).unwrap();
        let before = render_report(legacy).unwrap();
        render_report(summary_fixture()).unwrap();
        let after = render_report(editor.clone()).unwrap();
        for name in [
            "xl/worksheets/sheet1.xml",
            "xl/sharedStrings.xml",
            "xl/workbook.xml",
        ] {
            assert_eq!(part(&before, name), part(&after, name));
        }
    }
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
