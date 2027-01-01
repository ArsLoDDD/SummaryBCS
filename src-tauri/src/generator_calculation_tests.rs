use super::*;
use serde_json::{json, Value};
use std::{fs::File, io::Read, path::Path};
use zip::ZipArchive;

fn block(id: &str, kind: &str, name: &str, slots: usize) -> Value {
    json!({"id":id,"kind":kind,"name":name,"slots":slots,"crewActual":7,
        "status":"Працюючий","uavType":"ФПВ"})
}

fn person(id: &str, name: &str, position: &str) -> Value {
    json!({"blockId":id,"fullName":name,"rank":"солдат","location":"ПУ","position":position})
}

fn request(path: &Path, blocks: Vec<Value>, people: Vec<Value>) -> FilledBcsRequest {
    serde_json::from_value(json!({"unitName":"АУДИТ", "reportDate":"08.10.2026",
        "structureType":"company","authorizedStrength":1,"blocks":blocks,"people":people,
        "outputPath":path.to_string_lossy()}))
    .unwrap()
}

fn xml(path: &Path) -> String {
    let mut result = String::new();
    ZipArchive::new(File::open(path).unwrap())
        .unwrap()
        .by_name("xl/worksheets/sheet1.xml")
        .unwrap()
        .read_to_string(&mut result)
        .unwrap();
    result
}

fn total(xml: &str, label: &str) -> i64 {
    let marker = format!(">{}</t>", esc(label));
    let rest = &xml[xml.rfind(&marker).unwrap() + marker.len()..];
    let rest = &rest[rest.find("<v>").unwrap() + 3..];
    rest[..rest.find("</v>").unwrap()].parse().unwrap()
}

#[test]
fn semantic_category_does_not_depend_on_a_department_name() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("identity.xlsx");
    export_filled(request(
        &path,
        vec![
            block("m", "companyManagement", "Управління роти", 1),
            block("d", "department", "Прикомандировані", 1),
            block("a", "attached", "Прикомандировані", 1),
        ],
        vec![
            person("m", "ТЕСТ-М Іван", ""),
            person("d", "ТЕСТ-Д Іван", ""),
            person("a", "ТЕСТ-А Іван", ""),
        ],
    ))
    .unwrap();
    let sheet = xml(&path);
    assert_eq!(total(&sheet, "По списку"), 2);
    assert_eq!(total(&sheet, "Прикомандировані"), 1);
    assert!(sheet.contains("__BCS_KIND_V1"));
    assert!(sheet.contains("$U$7:$U$9,&quot;attached&quot;"));
    assert!(sheet.contains(
        "<c r=\"U8\" s=\"0\" t=\"inlineStr\"><is><t xml:space=\"preserve\">department</t>"
    ));
    assert!(!sheet.contains("$R$7:$R$9,&quot;&lt;&gt;Прикомандировані&quot;"));
}

#[test]
fn duplicate_names_use_one_unicode_normalized_key_before_export_and_in_formulas() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("names.xlsx");
    let names = [
        "ТЕСТОВИЙ Іван",
        "  тестовий  Іван  ",
        "ТЕСТОВИЙ\u{a0}Іван",
        "\u{feff}ТЕСТОВИЙ\u{85}Іван",
    ];
    let mut blocks = vec![block("m", "companyManagement", "Управління роти", 1)];
    let mut people = vec![person("m", "УПРАВЛІННЯ Іван", "")];
    for (index, name) in names.iter().enumerate() {
        let id = format!("crew-{index}");
        blocks.push(block(&id, "crew", &id, 1));
        people.push(person(&id, name, ""));
    }
    // A user can still type duplicates in Excel after export. Exercise the
    // underlying cached totals and live formulas separately from the guard.
    let raw = request(&path, blocks, people);
    let prepared = prepare(
        raw.unit_name,
        raw.report_date,
        raw.structure_type,
        raw.authorized_strength,
        raw.blocks,
        raw.people,
        false,
        raw.output_path,
    )
    .unwrap();
    let sheet = build_bcs_sheet(&prepared, &schema().unwrap()).unwrap();
    assert_eq!(total(&sheet, "Екіпажів (ос-загально)"), 1);
    assert_eq!(total(&sheet, "Екіпажів (загально)"), 4);
    assert!(sheet.contains("$X$7:$X7"));
    assert!(sheet.contains("<f t=\"shared\" si=\"3\" ref=\"X7:X11\">TRIM("));
    assert!(sheet.contains("SUBSTITUTE(SUBSTITUTE(SUBSTITUTE($X7,&quot;~&quot;,&quot;~~&quot;),&quot;*&quot;,&quot;~*&quot;),&quot;?&quot;,&quot;~?&quot;)"));
}

#[test]
fn legacy_records_without_a_unit_require_explicit_reassignment() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("unresolved.xlsx");
    let data = json!({
        "unitName": "АУДИТ", "reportDate": "08.10.2026", "structureType": "company",
        "authorizedStrength": 1, "outputPath": path.to_string_lossy(),
        "blocks": [block("m", "companyManagement", "Управління роти", 1),
                   block("legacy", "unassigned", "Не розподілені", 1)],
        "people": [{"blockId":"m"}, person("legacy", "Особа Один", "")]
    });
    let error = export_filled(serde_json::from_value(data).unwrap()).unwrap_err();
    assert!(error.contains("Виберіть підрозділ"), "{error}");
    assert!(!path.exists());
}

#[test]
fn duplicate_assignment_is_rejected_before_manual_or_archive_export() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("protected.xlsx");
    std::fs::write(&path, b"previous export").unwrap();
    for (target, expected) in [("c", "блок №2, рядок №1"), ("m", "блок №1, рядок №3")]
    {
        for variant in [
            " ДЕМ'ЯНЕНКО\u{a0}АННА-МАРІЯ ",
            "демʼяненко  Анна‑Марія",
            "Дем’яненко\u{feff}\u{85}Анна–Марія",
        ] {
            let data = json!({
                "unitName": "АУДИТ", "reportDate": "08.10.2026", "structureType": "company",
                "authorizedStrength": 3, "outputPath": path.to_string_lossy(),
                "blocks": [
                    block("m", "companyManagement", "Управління роти", if target == "m" {3} else {2}),
                    block("c", "crew", "Група", 1)
                ],
                "people": [
                    {"blockId":"m"},
                    person("m", "Дем’яненко Анна-Марія", ""),
                    person(target, variant, "Інша посада")
                ]
            });
            for result in [
                export_filled(serde_json::from_value(data.clone()).unwrap()).map(|_| ()),
                crate::editor_archive_excel::write_bcs(&path, "2026-10-08", data, String::new()),
            ] {
                let error = result.unwrap_err();
                assert!(error.contains("блок №1, рядок №2"), "{error}");
                assert!(error.contains(expected), "{error}");
                assert!(!error.contains("ДЕМ"));
                assert_eq!(std::fs::read(&path).unwrap(), b"previous export");
            }
        }
    }
}

#[test]
fn vacant_slot_between_people_survives_archive_round_trip() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("vacancy.xlsx");
    let data = json!({
        "unitName": "АУДИТ", "reportDate": "08.10.2026", "structureType": "company",
        "authorizedStrength": 3,
        "blocks": [block("m", "companyManagement", "Управління роти", 3)],
        "people": [
            person("m", "ТЕСТ Іван", ""),
            {"blockId":"m","position":" \u{feff}", "note":"\u{a0}", "phone":"\u{85}"},
            person("m", "ТЕСТ Петро", "")
        ]
    });
    crate::editor_archive_excel::write_bcs(&path, "2026-10-08", data, String::new()).unwrap();
    let sheet = xml(&path);
    assert_eq!(total(&sheet, "По списку"), 2);
    assert_eq!(total(&sheet, "Загалом"), 2);
    let restored = crate::editor_import::import_bcs_editor(path.to_string_lossy().into()).unwrap();
    let restored = serde_json::to_value(restored).unwrap();
    assert_eq!(
        restored["peopleBySlot"]["imported-row-7:0"]["fullName"],
        "ТЕСТ Іван"
    );
    assert_eq!(restored["peopleBySlot"]["imported-row-7:1"]["fullName"], "");
    assert_eq!(
        restored["peopleBySlot"]["imported-row-7:2"]["fullName"],
        "ТЕСТ Петро"
    );
    assert_eq!(restored["warnings"], json!([]));
}

#[test]
fn a_record_with_one_optional_field_is_not_a_vacancy() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("partial.xlsx");
    for field in [
        "position",
        "duties",
        "note",
        "callsign",
        "phone",
        "attachedFrom",
        "excludeFromCounts",
    ] {
        let mut input = json!({"blockId": "m"});
        input[field] = if field == "excludeFromCounts" {
            json!(true)
        } else {
            json!("123")
        };
        let error = export_filled(request(
            &path,
            vec![block("m", "companyManagement", "Управління роти", 2)],
            vec![json!({"blockId":"m"}), input],
        ))
        .unwrap_err();
        assert!(error.contains("блок №1, рядок №2"), "{error}");
        assert!(error.contains("Звання"), "{error}");
        assert!(!path.exists());
    }
}

#[test]
fn acting_assignment_is_a_standalone_token_and_excel_keeps_it_dynamic() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("acting.xlsx");
    export_filled(request(
        &path,
        vec![
            block("m", "companyManagement", "Управління роти", 1),
            block("t", "temporary", "Тимчасово прибулі", 4),
            block("a", "temporaryActing", "Тимчасові з ТВО", 1),
        ],
        vec![
            person("m", "УПРАВЛІННЯ Іван", ""),
            person("t", "ТЕСТ-1 Іван", "Відповідальний за діловодство"),
            person("t", "ТЕСТ-2 Іван", "Виконавець робіт (будівництво)"),
            person("t", "ТЕСТ-3 Іван", "(ТВО): оператора"),
            person("t", "ТЕСТ-4 Іван", "Водій — ТВО"),
            person("a", "ТЕСТ-5 Іван", ""),
        ],
    ))
    .unwrap();
    let sheet = xml(&path);
    assert_eq!(total(&sheet, "По списку"), 4);
    assert_eq!(total(&sheet, "Тимчасово прибулі з ТВО"), 3);
    assert_eq!(total(&sheet, "Тимчасово прибулі"), 5);
    assert!(sheet.contains("<c r=\"V8\" s=\"0\"><f t=\"shared\" si=\"1\"/>"));
    assert!(sheet.contains("<c r=\"W8\" s=\"0\" t=\"str\"><f t=\"shared\" si=\"2\"/>"));
    assert!(sheet.contains("<f t=\"shared\" si=\"1\" ref=\"V7:V12\">IF($U7=&quot;temporaryActing&quot;,1,IF($U7=&quot;temporary&quot;,IF(ISNUMBER(SEARCH("));
    assert!(sheet.contains("CHAR(11)"));
    assert!(sheet.contains("CHAR(12)"));
    assert!(!sheet.contains("_xlfn."));
    assert!(sheet.contains(",&quot;\u{a0}&quot;,&quot; &quot;)"));
    assert!(sheet.contains("CHAR(34)"));
    assert!(sheet.contains("CHAR(92)"));
    assert!(!sheet.contains("UNICHAR(11)"));
    assert!(!sheet.contains("UNICHAR(12)"));
}

#[test]
fn free_section_names_are_literal_excel_criteria() {
    assert_eq!(literal_criterion("Відділення А?*~"), "=Відділення А~?~*~~");
    assert_eq!(literal_criterion("<>Інші"), "=<>Інші");
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("wildcards.xlsx");
    export_filled(request(
        &path,
        vec![
            block("m", "companyManagement", "Управління роти", 1),
            block("d", "department", "Відділення А?", 1),
            block("e", "department", "Відділення А1", 1),
        ],
        vec![
            person("m", "ТЕСТ-1 Іван", ""),
            person("d", "ТЕСТ-2 Іван", ""),
            person("e", "ТЕСТ-3 Іван", ""),
        ],
    ))
    .unwrap();
    let sheet = xml(&path);
    assert_eq!(total(&sheet, "Відділення А?"), 1);
    assert!(sheet.contains("&quot;=Відділення А~?&quot;"));
}

#[test]
fn unicode_blank_minimum_fields_cannot_bypass_filled_export_validation() {
    let dir = tempfile::tempdir().unwrap();
    for field in ["rank", "fullName", "location"] {
        for blank in ["\u{feff}", "\u{85}", "\u{a0}", " \u{feff}\t"] {
            let mut p = person("m", "ТЕСТ Іван", "");
            p[field] = json!(blank);
            let path = dir.path().join("blank.xlsx");
            let result = export_filled(request(
                &path,
                vec![block("m", "companyManagement", "Управління роти", 1)],
                vec![p],
            ));
            assert!(result.is_err(), "{field} must not accept invisible text");
            assert!(!path.exists());
        }
    }
}

#[test]
fn dynamic_helper_formulas_stay_within_excels_nesting_limit() {
    let (spaces, acting) = temporary_acting_formulas(7, BcsColumns(false));
    let name = format!(
        r#"IF(TRIM($AM7)="1","",TRIM(IFERROR({},UPPER($N7))))"#,
        whitespace_formula("$N7")
    );
    for formula in [spaces, acting, name] {
        let mut quoted = false;
        let mut depth = 0;
        let mut maximum = 0;
        for character in formula.chars() {
            if character == '"' {
                quoted = !quoted;
            }
            if quoted {
                continue;
            }
            if character == '(' {
                depth += 1;
                maximum = maximum.max(depth);
            } else if character == ')' {
                depth -= 1;
            }
        }
        assert_eq!(depth, 0);
        assert!(maximum <= 64, "helper uses {maximum} levels");
    }
}

#[test]
fn blank_template_counts_only_canonical_names_with_at_least_one_character() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("empty.xlsx");
    export_template(serde_json::from_value(serde_json::json!({"unitName":"ТЕСТ","reportDate":"08.10.2026","structureType":"company","authorizedStrength":2,"blocks":[block("m","companyManagement","Управління роти",1),block("c","crew","ЕКІПАЖ",2)],"outputPath":path.to_string_lossy()})).unwrap()).unwrap();
    let sheet = xml(&path);
    assert_eq!(total(&sheet, "По списку"), 0);
    assert_eq!(total(&sheet, "Загалом"), 0);
    assert!(!sheet.contains(EXCLUDE_FROM_COUNTS_MARKER));
    assert!(!sheet.contains("$AM"));
    assert!(sheet.contains("COUNTIFS($AB$7:$AB$9,1"));
    assert!(sheet.contains("SUM($AB$7:$AB$9)"));
    assert!(!sheet.contains("$X$7:$X$9,&quot;&lt;&gt;&quot;"));
    for (column, id) in [('S', 0), ('V', 1), ('W', 2), ('X', 3)] {
        assert!(sheet.contains(&format!(
            "<f t=\"shared\" si=\"{id}\" ref=\"{column}7:{column}9\">"
        )));
        assert!(sheet.contains(&format!("<f t=\"shared\" si=\"{id}\"/>")));
    }
    assert!(sheet.contains("<c r=\"A8\" s=\"171\"/>"));
}

#[test]
fn five_thousand_temporary_personnel_export_and_reopen_without_exceeding_safe_limits() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("large.xlsx");
    let mut blocks = vec![block("m", "companyManagement", "Управління роти", 1)];
    let mut people = vec![person("m", "УПРАВЛІННЯ Іван", "")];
    for i in 0..3 {
        let id = format!("temporary-{i}");
        let size = if i == 2 { 1000 } else { 2000 };
        blocks.push(block(&id, "temporary", "Тимчасово прибулі", size));
        for j in 0..size {
            people.push(person(&id, &format!("ТЕСТ-{i}-{j} Іван"), "Оператор (ТВО)"));
        }
    }
    export_filled(request(&path, blocks, people)).unwrap();
    let mut archive = ZipArchive::new(File::open(&path).unwrap()).unwrap();
    xlsx::validate_archive(&mut archive).unwrap();
    let rows = xlsx::read_bcs_sheet(&mut archive).unwrap();
    assert_eq!(
        rows.iter()
            .filter(|row| row.number >= 7
                && row.cells.get(20).is_some_and(|c| c.value == "temporary")
                && row.cells.get(13).is_some_and(|c| !c.value.is_empty()))
            .count(),
        5000
    );
    assert_eq!(total(&xml(&path), "По списку"), 5001);
}

#[test]
fn oversized_output_fails_before_touching_an_existing_destination() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("existing.xlsx");
    std::fs::write(&path, b"unchanged original").unwrap();
    let sheet = " ".repeat(20 * 1024 * 1024 + 1);
    let error = xlsx::write_bcs_workbook(&path, &sheet, "", " ").unwrap_err();
    assert!(error.contains("20 МБ"));
    assert_eq!(std::fs::read(&path).unwrap(), b"unchanged original");
}

fn battalion_block(
    id: &str,
    kind: &str,
    name: &str,
    unit: &str,
    strength: u32,
    slots: usize,
) -> Value {
    let mut value = block(id, kind, name, slots);
    value["battalionUnit"] = json!(unit);
    value["battalionStrength"] = json!(strength);
    value
}

fn battalion_request(
    path: &Path,
    blocks: Vec<Value>,
    people: Vec<Value>,
    strength: u32,
) -> FilledBcsRequest {
    serde_json::from_value(json!({
        "unitName":"Батальйон", "reportDate":"08.10.2026", "structureType":"battalion",
        "authorizedStrength":strength, "blocks":blocks, "people":people, "outputPath":path.to_string_lossy()
    })).unwrap()
}

#[test]
fn battalion_preserves_child_identity_and_parent_order_without_multiplying_staffing() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("groups.xlsx");
    let blocks = vec![
        battalion_block(
            "c2",
            "companyManagement",
            "Управління роти",
            "company2",
            9,
            1,
        ),
        battalion_block("s1", "independent", "Штаб", "staff", 3, 1),
        battalion_block("c1a", "department", "Група А", "company1", 8, 2),
        battalion_block(
            "c1",
            "companyManagement",
            "Управління роти",
            "company1",
            8,
            1,
        ),
        battalion_block(
            "m",
            "independent",
            "Управління батальйону",
            "management",
            1,
            1,
        ),
    ];
    let people = vec![
        person("c2", "Особа П’ята", ""),
        person("c1a", "Особа Четверта", ""),
        json!({"blockId":"c1a"}),
        person("c1", "Особа Третя", ""),
        person("s1", "Особа Друга", ""),
        person("m", "Особа Перша", ""),
    ];
    export_filled(battalion_request(&path, blocks, people, 80)).unwrap();
    let mut archive = ZipArchive::new(File::open(&path).unwrap()).unwrap();
    let rows = xlsx::read_bcs_sheet(&mut archive).unwrap();
    let at = |number: usize, col: usize| {
        let row = rows.iter().find(|row| row.number == number).unwrap();
        assert!(!row.cells[col].has_formula);
        row.cells[col].value.as_str()
    };
    for (offset, marker) in BATTALION_HEADERS.iter().enumerate() {
        assert_eq!(at(4, offset + 24), *marker);
    }
    let sheet = xml(&path);
    assert_eq!(at(6, 0), "Батальйон");
    assert_eq!(sheet.matches(BATTALION_HEADING_MARKER).count(), 5); // R1 plus four bands
    assert!(sheet.contains(r#"<pane ySplit="6" topLeftCell="A7""#));
    for (number, id, strength, label) in [
        (7, "management", 1, "Управління батальйону"),
        (9, "staff", 3, "Штаб"),
        (11, "company1", 8, "1 РУБАК"),
        (15, "company2", 9, "2 РУБАК"),
    ] {
        let row = rows.iter().find(|item| item.number == number).unwrap();
        assert_eq!(row.cells[0].style, Some(6));
        assert!(sheet.contains(&text_cell(16, number, "", 6)));
        assert_eq!(at(number, 0), label);
        assert_eq!(at(number, 26), BATTALION_HEADING_MARKER);
        assert_eq!(
            crate::bcs_rules::battalion_heading(row).unwrap(),
            Some((id.into(), strength))
        );
        assert!(sheet.contains(&format!(r#"<mergeCell ref="A{number}:Q{number}"/>"#)));
    }
    assert_eq!(at(8, 0), "Управління батальйону");
    assert_eq!(at(10, 0), "Штаб");
    // A department intentionally precedes management as arranged in the editor.
    assert_eq!(at(12, 0), "Група А");
    assert_eq!(at(13, 0), "");
    assert_eq!(at(14, 0), "Управління роти");
    assert_eq!(at(16, 0), "Управління роти");
    assert!(sheet.contains(r#"<mergeCell ref="A12:A13"/>"#));
    assert!(sheet.contains(r#"sqref="M8:M8 M10:M10 M12:M14 M16:M16""#));
    assert!(sheet.contains(r#"sqref="P8:P8 P10:P10 P12:P14 P16:P16""#));
    assert!(sheet.contains(r#"sqref="A8:Q8 A10:Q10 A12:Q14 A16:Q16""#));
    assert!(sheet.contains(r#"<f t="shared" si="11" ref="X12:X14">TRIM("#));
    assert!(sheet.contains(r#"<c r="X14" s="0" t="str"><f t="shared" si="11"/>"#));
    assert!(sheet.contains("SUM($AB$7:$AB$16)"));
    for (row, id, strength) in [
        (8, "management", "1"),
        (10, "staff", "3"),
        (12, "company1", "8"),
        (13, "company1", "8"),
        (14, "company1", "8"),
        (16, "company2", "9"),
    ] {
        assert_eq!(at(row, 24), id);
        assert_eq!(at(row, 25), strength);
        let data = rows.iter().find(|item| item.number == row).unwrap();
        assert_eq!(
            crate::bcs_rules::battalion_row(data).unwrap(),
            (id.into(), strength.parse().unwrap(), at(row, 26).into())
        );
    }
    for number in [12, 13] {
        assert_eq!(at(number, 17), "Група А");
        assert_eq!(at(number, 26), "Група А");
    }
    // Totals for independent company files are already included in the
    // global headcount. Legacy child subtotals must not overwrite it.
    assert_eq!(total(&sheet, "По штату"), 80);
    assert_eq!(total(&sheet, "По списку"), 5);
    assert!(!sheet.contains("company3"));
}

#[test]
fn battalion_rejects_unreliable_group_metadata_and_duplicate_assignments_before_writing() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("existing.xlsx");
    std::fs::write(&path, b"before").unwrap();
    let a = battalion_block("a", "custom", "Інші", "staff", 7, 1);
    let b = battalion_block("b", "department", "Група", "staff", 7, 1);
    let other = battalion_block("b", "department", "Група", "medical", 5, 1);
    let people = vec![
        person("a", "Особа Перша", ""),
        person("b", "Особа Друга", ""),
    ];
    let rejected = |second: Value, entries: Vec<Value>, strength, message: &str| {
        let error = export_filled(battalion_request(
            &path,
            vec![a.clone(), second],
            entries,
            strength,
        ))
        .unwrap_err();
        assert!(error.contains(message), "{error}");
        assert_eq!(std::fs::read(&path).unwrap(), b"before");
    };
    for (field, bad, message) in [
        ("battalionUnit", json!("absent"), "основний підрозділ"),
        ("battalionUnit", Value::Null, "основний підрозділ"),
        ("battalionStrength", json!(8), "Різна чисельність"),
        ("name", json!(BATTALION_HEADING_MARKER), "зарезервовано"),
        ("battalionStrength", json!(20_001), "чисельність за штатом"),
        ("name", json!("Група\nА"), "в один рядок"),
        ("kind", json!("custom"), "лише один раз"),
    ] {
        let mut invalid = b.clone();
        invalid[field] = bad;
        rejected(invalid, people.clone(), 7, message);
    }
    rejected(b, people.clone(), 0, "Чисельність за штатом");
    rejected(
        other.clone(),
        vec![people[0].clone(), json!({"blockId":"b"})],
        12,
        "немає людей",
    );
    rejected(
        other,
        vec![people[0].clone(), person("b", "ОСОБА  ПЕРША", "")],
        12,
        "Однакове ПІБ",
    );
}

#[test]
fn battalion_accepts_missing_legacy_subtotals_but_requires_a_global_staffing_figure() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("strength.xlsx");
    let people = vec![person("a", "Особа Перша", "")];
    let mut unit = battalion_block("a", "independent", "Медпункт", "medical", 0, 1);
    unit.as_object_mut().unwrap().remove("battalionStrength");
    for invalid in [0, 20_001] {
        assert!(export_filled(battalion_request(
            &path,
            vec![unit.clone()],
            people.clone(),
            invalid
        ))
        .is_err());
        assert!(!path.exists());
    }
    export_filled(battalion_request(&path, vec![unit], people.clone(), 200)).unwrap();
    let sheet = xml(&path);
    assert_eq!(total(&sheet, "По штату"), 200);
    assert!(sheet.contains(&number_cell(25, 7, 0, 0)));
    assert!(sheet.contains(&number_cell(25, 8, 0, 0)));
    let mut company = request(
        &path,
        vec![block("a", "companyManagement", "Управління роти", 1)],
        people,
    );
    company.authorized_strength = 0;
    assert!(export_filled(company.clone()).is_err());
    company.authorized_strength = 1;
    export_filled(company).unwrap();
    let sheet = xml(&path);
    for marker in BATTALION_HEADERS {
        assert!(!sheet.contains(marker));
    }
}

#[test]
fn full_battalion_export_keeps_every_child_and_person_in_editor_order_across_all_headings() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("full-battalion.xlsx");
    let units = [
        "management",
        "staff",
        "control",
        "company1",
        "company2",
        "company3",
        "guard",
        "isv",
        "vz",
        "vtz",
        "vmz",
        "medical",
    ];
    let mut blocks = Vec::new();
    let mut people = Vec::new();
    // Order across parents is canonical. Within each parent and block keep
    // the input order even when its types and names would sort differently.
    for unit in units.iter().rev() {
        for (label, kind) in [("Б", "independent"), ("А", "department")] {
            let id = format!("{unit}-{label}");
            blocks.push(battalion_block(
                &id,
                kind,
                &format!("Група {label}"),
                unit,
                0,
                50,
            ));
            for index in (1..=50).rev() {
                people.push(person(&id, &format!("ЗАПИС-{id}-{index}"), "Облік"));
            }
        }
    }
    export_filled(battalion_request(&path, blocks, people, 1700)).unwrap();
    let mut archive = ZipArchive::new(File::open(&path).unwrap()).unwrap();
    xlsx::validate_archive(&mut archive).unwrap();
    let rows = xlsx::read_bcs_sheet(&mut archive).unwrap();
    let mut body = rows.iter().filter(|row| row.number >= 7);
    for unit in units {
        let heading = body.next().unwrap();
        assert_eq!(
            crate::bcs_rules::battalion_heading(heading).unwrap(),
            Some((unit.into(), 0))
        );
        for label in ["Б", "А"] {
            for index in (1..=50).rev() {
                let row = body.next().unwrap();
                assert_eq!(row.cells[24].value, unit);
                assert_eq!(row.cells[26].value, format!("Група {label}"));
                assert_eq!(
                    row.cells[13].value,
                    format!("ЗАПИС-{unit}-{label}-{index}").to_uppercase()
                );
            }
        }
    }
    let sheet = xml(&path);
    assert_eq!(total(&sheet, "По штату"), 1700);
    assert_eq!(total(&sheet, "По списку"), 1200);
    assert_eq!(total(&sheet, "Загалом"), 1200);
    assert_eq!(total(&sheet, "Група Б"), 600);
    assert_eq!(sheet.matches(BATTALION_HEADING_MARKER).count(), 13); // R1 and 12 bands
}

#[test]
fn attached_crew_members_keep_crew_slots_and_separate_personnel_counts() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("attachments.xlsx");
    for ready in [false, true] {
        let mut crew = block("c", "crew", "Екіпаж", 3);
        if ready {
            crew["readiness"] = json!("БГ");
        }
        let mut member = person("c", "ТЕСТ-А Іван", "");
        member["attachedFrom"] = json!("  Рота А  ");
        member["note"] = json!("Перша примітка");
        let mut absent = person("c", "ТЕСТ-Б Петро", "");
        absent["attachedFrom"] = json!("Рота Б");
        absent["location"] = json!("ЛІК");
        let mut attached = person("a", "ТЕСТ-В Юрій", "");
        attached["attachedFrom"] = json!("Рота В");
        export_filled(request(
            &path,
            vec![
                block("m", "companyManagement", "Управління роти", 1),
                crew,
                block("a", "attached", "Прикомандировані", 1),
            ],
            vec![
                person("m", "ТЕСТ-М Іван", ""),
                person("c", "ТЕСТ-С Іван", ""),
                member,
                absent,
                attached,
            ],
        ))
        .unwrap();
        let sheet = xml(&path);
        assert_eq!(total(&sheet, "По списку"), 2);
        assert_eq!(total(&sheet, "В наявності"), 2);
        assert_eq!(total(&sheet, "Шпиталь"), 0);
        assert_eq!(total(&sheet, "Прикомандировані"), 3);
        assert_eq!(total(&sheet, "Екіпажів (ос-загально)"), 3);
        assert_eq!(total(&sheet, "Загалом"), 5);
        assert_eq!(total(&sheet, "ЛІК"), 1);
        assert!(sheet.contains(r#"max="38" width="0" hidden="1""#));
        assert!(sheet.contains("$AL$7:$AL$11,&quot;?*&quot;"));
        assert!(sheet.contains("$AL$7:$AL$11,&quot;&quot;"));
        assert!(sheet.contains(&text_cell(37, 4, "__BCS_ATTACHED_FROM_V1", 0)));
        assert!(sheet.contains(&text_cell(37, 8, "Рота А", 0)));
        assert!(sheet.contains(&text_cell(37, 11, "Рота В", 0)));
        assert!(sheet.contains(&text_cell(20 + usize::from(ready), 8, "crew", 0)));
        assert!(sheet.contains(&text_cell(
            16 + usize::from(ready),
            8,
            "Перша примітка\nПрикомандирований з Рота А",
            171,
        )));
        assert_eq!(sheet.matches("Прикомандирований з Рота А").count(), 1);
        assert_eq!(sheet.matches("ТЕСТ-А Іван").count(), 1);
    }
}

#[test]
fn attachment_notes_allow_a_full_manual_comment_and_reject_invalid_origins() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("origins.xlsx");
    let blocks = vec![
        block("m", "companyManagement", "Управління роти", 1),
        block("c", "crew", "Екіпаж", 1),
    ];
    let mut member = person("c", "ТЕСТ-А Іван", "");
    let note = "Т".repeat(250);
    let origin = "В".repeat(250);
    member["note"] = json!(note);
    member["attachedFrom"] = json!(origin);
    export_filled(request(
        &path,
        blocks.clone(),
        vec![json!({"blockId":"m"}), member.clone()],
    ))
    .unwrap();
    let sheet = xml(&path);
    assert!(sheet.contains(&format!("{note}\nПрикомандирований з {origin}")));
    assert!(sheet.contains(r#"<row r="7" ht="348" customHeight="1">"#));
    for invalid in ["А\nБ".to_string(), "А".repeat(251)] {
        member["attachedFrom"] = json!(invalid);
        let err = export_filled(request(
            &path,
            blocks.clone(),
            vec![json!({"blockId":"m"}), member.clone()],
        ))
        .unwrap_err();
        assert!(err.contains("Звідки прикомандировано"), "{err}");
        assert_eq!(xml(&path), sheet);
    }
}

#[test]
fn excluded_people_keep_their_cards_but_not_cached_or_dynamic_personnel_totals() {
    let dir = tempfile::tempdir().unwrap();
    for ready in [false, true] {
        let path = dir.path().join(format!("counts-{ready}.xlsx"));
        let mut crew = block("c", "crew", "Склад", 2);
        if ready {
            crew["readiness"] = json!("БГ");
        }
        let mut people = vec![
            person("c", "ПРИКЛАД Іван", ""),
            person("c", "ПРИКЛАД Ольга", ""),
            person("m", "ТЕСТ Петро", ""),
            person("m", "ТЕСТ Марія", ""),
            person("t", "МАКЕТ Іван", "ТВО водія"),
        ];
        for (i, card) in people.iter_mut().enumerate() {
            card["excludeFromCounts"] = json!(i != 1);
            card["housingLocation"] = json!("Дім");
        }
        people[0]["attachedFrom"] = json!("Рота А");
        people[2]["location"] = json!("ВІДП");
        let mut input = request(
            &path,
            vec![
                crew,
                block("m", "companyManagement", "Управління роти", 2),
                block("t", "temporary", "Тимчасово прибулі", 1),
            ],
            people,
        );
        input.authorized_strength = 9;
        export_filled(input).unwrap();
        let sheet = xml(&path);
        for (label, expected) in [
            ("По штату", 9),
            ("По списку", 1),
            ("В наявності", 1),
            ("Відпустка", 0),
            ("Прикомандировані", 0),
            ("Тимчасово прибулі", 0),
            ("Тимчасово прибулі з ТВО", 0),
            ("Екіпажів (ос-загально)", 1),
            ("Екіпажів (загально)", 1),
            ("Управління роти", 0),
            ("ВІДП", 0),
            ("ПУ", 1),
            ("Загалом", 1),
        ] {
            assert_eq!(total(&sheet, label), expected, "{label}");
        }
        assert!(sheet.contains(r#"max="39" width="0" hidden="1""#));
        assert!(sheet.contains(&text_cell(38, 4, EXCLUDE_FROM_COUNTS_MARKER, 0)));
        assert!(sheet.contains(&text_cell(38, 7, "1", 0)));
        assert!(!sheet.contains(r#"r="AM8""#));
        assert!(sheet.contains(&text_cell(37, 7, "Рота А", 0)));
        let key = if ready { "Y" } else { "X" };
        assert!(sheet.contains(&format!(
            r#"ref="{key}7:{key}11">IF(TRIM($AM7)=&quot;1&quot;,&quot;&quot;,TRIM("#
        )));
        let counted = if ready { "AC" } else { "AB" };
        assert!(sheet.contains(&format!("COUNTIFS(${counted}$7:${counted}$11,1")));
        assert!(sheet.contains(&format!("SUM(${counted}$7:${counted}$11)")));
        let mut archive = ZipArchive::new(File::open(&path).unwrap()).unwrap();
        let rows = xlsx::read_bcs_sheet(&mut archive).unwrap();
        let first = rows.iter().find(|row| row.number == 7).unwrap();
        let layout = BcsColumns(ready);
        assert_eq!(first.cells[layout.out(13)].value, "ПРИКЛАД Іван");
        assert_eq!(first.cells[layout.out(18)].value, "0");
        assert_eq!(first.cells[layout.out(23)].value, "");
        let (_, residents) = crate::bcs_locations::read_from_archive(&mut archive)
            .unwrap()
            .unwrap();
        assert_eq!(
            residents,
            HashMap::from([(assignment_key("ПРИКЛАД Ольга"), "Дім".into())])
        );
        let restored =
            serde_json::to_value(crate::editor_import::read_bcs_archive(archive).unwrap()).unwrap();
        let cards = restored["peopleBySlot"].as_object().unwrap();
        assert_eq!(cards.len(), 5);
        for card in cards.values() {
            assert_eq!(
                card["excludeFromCounts"].as_bool().unwrap_or(false),
                card["fullName"] != "ПРИКЛАД Ольга"
            );
        }
    }
}

#[test]
fn excluded_only_battalion_sections_keep_their_rows_and_staffing() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("no-headcount.xlsx");
    let mut first = person("m", "ТЕСТ Іван", "");
    first["excludeFromCounts"] = json!(true);
    let mut second = person("s", "ТЕСТ Петро", "");
    second["excludeFromCounts"] = json!(true);
    export_filled(battalion_request(
        &path,
        vec![
            battalion_block(
                "m",
                "independent",
                "Управління батальйону",
                "management",
                5,
                1,
            ),
            battalion_block("s", "independent", "Штаб", "staff", 4, 1),
        ],
        vec![first, second],
        9,
    ))
    .unwrap();
    let sheet = xml(&path);
    assert_eq!(total(&sheet, "По штату"), 9);
    assert_eq!(total(&sheet, "По списку"), 0);
    assert_eq!(total(&sheet, "Загалом"), 0);
    assert!(sheet.contains("IF(TRIM($AM8)=&quot;1&quot;,&quot;&quot;,TRIM("));
    assert!(sheet.contains("IF(TRIM($AM10)=&quot;1&quot;,&quot;&quot;,TRIM("));
    assert!(sheet.contains("ТЕСТ Іван") && sheet.contains("ТЕСТ Петро"));
}

#[test]
fn one_excluded_row_does_not_zero_other_people_after_export() {
    let dir = tempfile::tempdir().unwrap();
    let output = std::env::var_os("BCS_HEADCOUNT_FIXTURES")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| dir.path().to_owned());
    for ready in [false, true] {
        for skip in [None, Some(0), Some(1), Some(4)] {
            let path = output.join(format!(
                "counts-{}-{}.xlsx",
                if ready { "bg" } else { "std" },
                skip.unwrap_or(9)
            ));
            let mut crew = block("c", "crew", "Макет", 2);
            if ready {
                crew["readiness"] = json!("БГ");
            }
            let mut people = vec![
                person("c", "ПРИКЛАД Іван", ""),
                person("c", "ПРИКЛАД Марія", ""),
                person("m", "МАКЕТ Олег", ""),
                person("m", "ТЕСТ Олена", ""),
                person("t", "МАКЕТ Катерина", "ТВО водія"),
            ];
            people[3]["location"] = json!("ВІДП");
            if let Some(index) = skip {
                people[index]["excludeFromCounts"] = json!(true);
            }
            let mut input = request(
                &path,
                vec![
                    crew,
                    block("m", "companyManagement", "Управління роти", 2),
                    block("t", "temporary", "Тимчасово прибулі", 1),
                ],
                people,
            );
            input.authorized_strength = 9;
            export_filled(input).unwrap();
            let sheet = xml(&path);
            assert!(!sheet.contains("_xlfn."));
            let layout = BcsColumns(ready);
            let key = column(layout.out(23));
            for i in 0..5 {
                let row = 7 + i;
                assert!(sheet.contains(&formula_cell(
                    layout.out(COUNTED_COLUMN),
                    row,
                    &format!("IF(LEN(${key}{row})>0,1,0)"),
                    i64::from(skip != Some(i)),
                    0,
                )));
            }
            let in_crew = i64::from(matches!(skip, Some(0 | 1)));
            for (label, expected) in [
                ("По штату", 9),
                ("По списку", 5 - i64::from(skip.is_some())),
                ("В наявності", 3 - in_crew),
                ("Відпустка", 1),
                ("Екіпажів (ос-загально)", 2 - in_crew),
                ("Загалом", 5 - i64::from(skip.is_some())),
            ] {
                assert_eq!(total(&sheet, label), expected, "{label}, {path:?}");
            }
        }
    }
}
