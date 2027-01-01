use super::*;
use serde_json::json;
use std::io::Read;

fn department_fixture(path: &Path, unit: &str, label: &str) {
    department_fixture_with_strength(path, unit, label, 20);
}

fn department_fixture_with_strength(path: &Path, unit: &str, label: &str, strength: i64) {
    let blocks = json!([
        {"id":"m","kind":"companyManagement","name":"Управління роти","slots":1},
        {"id":"c","kind":"crew","name":"ЕКІПАЖ","slots":1,"status":"Працюючий","uavType":"ФПВ","crewActual":7},
        {"id":"d","kind":"department","name":label,"slots":1},
        {"id":"a","kind":"attached","name":"Прикомандировані","slots":1}
    ]);
    let people=[("m","М"),("c","Е"),("d","Д"),("a","П")].map(|(id,tag)|json!({"blockId":id,"fullName":format!("ТЕСТ-{unit}-{tag} Іван"),"rank":"солдат","location":"ПУ","duties":tag}));
    let request=serde_json::from_value(json!({"unitName":unit,"reportDate":"08.10.2026","structureType":"company","authorizedStrength":strength,"blocks":blocks,"people":people,"outputPath":path.to_string_lossy()})).unwrap();
    crate::generator::export_filled(request).unwrap();
}

fn part(path: &Path, name: &str) -> String {
    let mut archive = ZipArchive::new(File::open(path).unwrap()).unwrap();
    let mut text = String::new();
    archive
        .by_name(name)
        .unwrap()
        .read_to_string(&mut text)
        .unwrap();
    text
}

fn rewrite(path: &Path, target: &str, edit: impl FnOnce(String) -> String) {
    let mut archive = ZipArchive::new(File::open(path).unwrap()).unwrap();
    let mut entries = Vec::new();
    for i in 0..archive.len() {
        let mut item = archive.by_index(i).unwrap();
        let mut bytes = Vec::new();
        item.read_to_end(&mut bytes).unwrap();
        entries.push((item.name().to_string(), bytes));
    }
    drop(archive);
    let mut edit = Some(edit);
    let mut writer = ZipWriter::new(File::create(path).unwrap());
    for (name, mut bytes) in entries {
        if name == target {
            bytes = edit.take().unwrap()(String::from_utf8(bytes).unwrap()).into_bytes();
        }
        writer
            .start_file(
                name,
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated),
            )
            .unwrap();
        writer.write_all(&bytes).unwrap();
    }
    writer.finish().unwrap();
}

fn remove_cell(xml: &mut String, coordinate: &str) {
    let marker = format!("<c r=\"{coordinate}\"");
    if let Some(start) = xml.find(&marker) {
        let end = start + xml[start..].find("</c>").unwrap() + 4;
        xml.replace_range(start..end, "");
    }
}

fn total(xml: &str, label: &str) -> i64 {
    let marker = format!(">{}</t>", esc(label));
    let rest = &xml[xml.rfind(&marker).unwrap() + marker.len()..];
    let rest = &rest[rest.find("<v>").unwrap() + 3..];
    rest[..rest.find("</v>").unwrap()].parse().unwrap()
}

#[test]
fn crew_strip_survives_merged_rows_layouts_and_history_independently_of_bro() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("unit.xlsx");
    let output = dir.path().join("summary.xlsx");
    let request = json!({
        "unitName":"ТЕСТ", "reportDate":"08.10.2026", "structureType":"company",
        "authorizedStrength":3, "outputPath":source,
        "blocks":[
            {"id":"c","kind":"crew","name":"ЕКІПАЖ","slots":2,"crewStrip":"115 обр ТрО",
             "positionName":"ПОЗИЦІЯ","bro":"БРО-1","status":"Працюючий","uavType":"ФПВ","crewActual":2},
            {"id":"d","kind":"companyManagement","name":"Управління роти","slots":1}
        ],
        "people":[
            {"blockId":"c","fullName":"ТЕСТ-А Іван","rank":"солдат","location":"ПУ"},
            {"blockId":"c","fullName":"ТЕСТ-Б Іван","rank":"солдат","location":"ПУ"},
            {"blockId":"d","fullName":"ТЕСТ-В Іван","rank":"солдат","location":"ПУ"}
        ]
    });
    crate::generator::export_filled(serde_json::from_value(request).unwrap()).unwrap();
    let unit = parse_file(&source).unwrap();
    for continuous in [false, true] {
        export_workbook_with_heading(
            &output,
            std::slice::from_ref(&unit),
            continuous,
            Some("ТЕСТ"),
        )
        .unwrap();
        let xml = part(&output, "xl/worksheets/sheet1.xml");
        assert!(xml.contains(&text_cell(1, 4, "Смуга", 3)));
        assert!(xml.contains(r#"<mergeCell ref="B7:B8"/>"#));
        assert!(xml.contains(r#"<mergeCell ref="K7:K8"/>"#));
        assert_eq!(xml.matches(">115 обр ТрО</t>").count(), 1);
        let snapshot =
            snapshot_comparison_paths(vec![output.to_string_lossy().into_owned()]).unwrap();
        let saved = serde_json::to_string(&snapshot).unwrap();
        let restored: BcsComparisonSnapshot = serde_json::from_str(&saved).unwrap();
        let rows = &restored.units[0].rows;
        assert_eq!(rows.len(), 3);
        for row in &rows[..2] {
            assert_eq!(row.crew_strip, "115 обр ТрО");
            assert_eq!(row.battle_order, "БРО-1");
            assert_eq!(row.position_name, "ПОЗИЦІЯ");
        }
        assert!(rows[2].crew_strip.is_empty());
        // The earlier workbook has a distinct file hash and no crew_strip field.
        let old = saved
            .replace(restored.units[0].id.as_str(), "legacy-summary")
            .replace(r#""crew_strip":"115 обр ТрО","#, "")
            .replace("08.10.2026", "07.10.2026");
        let legacy: BcsComparisonSnapshot = serde_json::from_str(&old).unwrap();
        assert!(legacy.units[0].rows[0].crew_strip.is_empty());
        let changes = compare_comparison_snapshots(&legacy, &restored).unwrap();
        assert_eq!(changes.personnel_changes.len(), 2);
        assert_eq!(changes.structure_changes.len(), 1);
        assert!(changes.structure_changes[0].contains("Смуга"));
        assert_eq!(serde_json::to_string(&legacy).unwrap(), old);
    }
    rewrite(&source, "xl/worksheets/sheet1.xml", |xml| {
        xml.replace("115 обр ТрО", "БРО-1")
    });
    assert!(parse_file(&source).unwrap_err().contains("смуга"));
}

#[test]
fn legacy_summary_without_strip_preserves_position_personnel_source_and_footer() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("legacy.xlsx");
    department_fixture(&file, "ТЕСТ", "Відділення");
    let mut headers = schema().unwrap().headers;
    headers.remove(1);
    let mut header = headers
        .iter()
        .enumerate()
        .map(|(i, h)| text_cell(i, 4, h, 3))
        .collect::<String>();
    header.push_str(&text_cell(19, 4, "__BCS_KIND_V1", 0));
    header.push_str(&text_cell(20, 4, "__BCS_SOURCE_UNIT_V1", 0));
    let body = [
        (0, "Екіпаж"),
        (1, "ПОЗИЦІЯ"),
        (2, "115 обр ТрО"),
        (4, "ЕКІПАЖ"),
        (12, "ТЕСТ Іван"),
        (15, "Текст"),
        (19, "crew"),
        (20, "ТЕСТ"),
    ]
    .into_iter()
    .map(|(i, text)| text_cell(i, 6, text, 0))
    .collect::<String>();
    rewrite(&file, "xl/worksheets/sheet1.xml", |_| {
        format!(
            r#"<worksheet><sheetData><row r="1">{}</row><row r="4">{header}</row><row r="6">{body}</row><row r="9">{}{}{}</row><row r="10">{}{}</row></sheetData></worksheet>"#,
            text_cell(0, 1, "ЗВЕДЕНИЙ БЧС\nстаном на 08:00 год 08.10.2026 року", 2),
            text_cell(5, 9, "ЗВЕДЕНИЙ БЧС:", 5),
            text_cell(8, 9, "БЧС по функціоналу:", 5),
            text_cell(11, 9, "Де знаходиться", 5),
            text_cell(5, 10, "По штату", 3),
            number_cell(6, 10, 20, 3),
        )
    });
    let parsed = parse_file(&file).unwrap();
    assert_eq!(parsed.authorized_strength, 20);
    assert_eq!(parsed.rows.len(), 1);
    let row = &parsed.rows[0];
    assert!(row.crew_strip.is_empty());
    assert_eq!(row.position_name, "ПОЗИЦІЯ");
    assert_eq!(row.battle_order, "115 ОБР ТРО");
    assert_eq!(row.full_name, "ТЕСТ Іван");
    assert_eq!(row.notes, "Текст");
    assert_eq!(row.source_unit, "ТЕСТ");
}

#[test]
fn explicit_kind_survives_unit_export_summary_export_and_reimport_with_reserved_names() {
    let dir = tempfile::tempdir().unwrap();
    for (index, label) in [
        "Прикомандировані",
        "Оперативне підпорядкування",
        "Тимчасово прибулі",
        "Тимчасові з ТВО",
        "Екіпаж",
        "Управління роти",
    ]
    .iter()
    .enumerate()
    {
        let file = dir.path().join(format!("unit-{index}.xlsx"));
        department_fixture(&file, "ТЕСТ", label);
        let unit = parse_file(&file).unwrap();
        let department = unit.rows.iter().find(|row| row.duties == "Д").unwrap();
        assert_eq!(department.kind, "department");
        assert!(!department.is_external);
        assert!(!row_is_crew(department));
        let summary = dir.path().join(format!("summary-{index}.xlsx"));
        export_workbook(&summary, &[unit]).unwrap();
        let xml = part(&summary, "xl/worksheets/sheet1.xml");
        assert_eq!(total(&xml, "По списку"), 3);
        assert_eq!(total(&xml, "Екіпажів (ос-загально)"), 1);
        let imported = parse_file(&summary).unwrap();
        let department = imported.rows.iter().find(|row| row.duties == "Д").unwrap();
        assert_eq!(department.kind, "department");
        assert!(!department.is_external);
        assert_eq!(imported.unit_authorized.get("тест"), Some(&20));
    }
}

#[test]
fn consolidation_rejects_a_ready_summary_even_if_the_overlap_is_not_its_first_unit() {
    let dir = tempfile::tempdir().unwrap();
    let a = dir.path().join("a.xlsx");
    let b = dir.path().join("b.xlsx");
    department_fixture(&a, "А", "Відділення А");
    department_fixture(&b, "Б", "Відділення Б");
    let summary = dir.path().join("summary.xlsx");
    export_workbook(
        &summary,
        &[parse_file(&a).unwrap(), parse_file(&b).unwrap()],
    )
    .unwrap();
    let error = preview_files(&[summary, b]).unwrap_err();
    assert!(error.contains("готовий зведений") || error.contains("готові зведення"));
}

#[test]
fn summary_authorized_counts_are_recovered_only_from_consistent_direct_analytics_values() {
    let dir = tempfile::tempdir().unwrap();
    let a = dir.path().join("a.xlsx");
    let b = dir.path().join("b.xlsx");
    department_fixture(&a, "А", "Відділення А");
    department_fixture(&b, "Б", "Відділення Б");
    let summary = dir.path().join("summary.xlsx");
    export_workbook(
        &summary,
        &[parse_file(&a).unwrap(), parse_file(&b).unwrap()],
    )
    .unwrap();
    let imported = parse_file(&summary).unwrap();
    assert_eq!(
        imported.unit_authorized,
        BTreeMap::from([("а".into(), 20), ("б".into(), 20)])
    );
    rewrite(&summary, "xl/worksheets/sheet2.xml", |xml| {
        xml.replacen(
            "<c r=\"B6\" s=\"180\"><v>20</v>",
            "<c r=\"B6\" s=\"180\"><v>21</v>",
            1,
        )
    });
    assert!(parse_file(&summary).unwrap().unit_authorized.is_empty());
}

fn staffing_request(dir: &Path, output: &Path) -> serde_json::Value {
    let paths = [dir.join("a.xlsx"), dir.join("b.xlsx")];
    department_fixture(&paths[0], "А", "Відділення А");
    department_fixture(&paths[1], "Б", "Відділення Б");
    let preview = preview_files(&paths).unwrap();
    json!({
        "paths": paths,
        "unitOrder": preview.units.iter().map(|unit| &unit.id).collect::<Vec<_>>(),
        "outputPath": output,
        "battalionName": "ТЕСТОВИЙ БАТАЛЬЙОН"
    })
}

fn replace_fixture_name(xml: &mut String, row: usize, name: &str) {
    let start = xml.find(&format!("<c r=\"N{row}\"")).unwrap();
    let end = start + xml[start..].find("</c>").unwrap() + 4;
    xml.replace_range(start..end, &text_cell(13, row, name, 0));
}

#[test]
fn visible_column_n_has_title_case_given_names_in_both_summary_layouts() {
    let dir = tempfile::tempdir().unwrap();
    let output = dir.path().join("summary.xlsx");
    let mut request = staffing_request(dir.path(), &output);
    let source = dir.path().join("a.xlsx");
    rewrite(&source, "xl/worksheets/sheet1.xml", |mut xml| {
        replace_fixture_name(&mut xml, 7, "пЕтРенКО-Коваль  АННА‑МАРІЯ ЛУК’ЯНІВНА");
        replace_fixture_name(&mut xml, 8, "дЕм'ЯНЕНКО о.п.");
        xml
    });
    let preview = preview_files(&[source.clone(), dir.path().join("b.xlsx")]).unwrap();
    request["unitOrder"] = json!(preview
        .units
        .iter()
        .map(|unit| &unit.id)
        .collect::<Vec<_>>());
    let original = fs::read(&source).unwrap();
    let imported =
        crate::editor_import::import_bcs_editor(source.to_string_lossy().into_owned()).unwrap();
    let draft = serde_json::to_value(imported).unwrap();
    let has_name = |name: &str| {
        draft["peopleBySlot"]
            .as_object()
            .unwrap()
            .values()
            .any(|p| p["fullName"] == name)
    };
    for continuous in [false, true] {
        request["continuous"] = json!(continuous);
        request["battalionName"] = json!("Підрозділ");
        export_request(serde_json::from_value(request.clone()).unwrap()).unwrap();
        let mut archive = ZipArchive::new(File::open(&output).unwrap()).unwrap();
        let rows = xlsx::read_bcs_sheet(&mut archive).unwrap();
        for expected in ["ПЕТРЕНКО-КОВАЛЬ Анна‑Марія Лук’янівна", "ДЕМ'ЯНЕНКО О.П."]
        {
            assert!(has_name(expected));
            assert_eq!(
                rows.iter()
                    .filter(|r| cell(r, 13).value == expected)
                    .count(),
                1,
                "{expected}"
            );
        }
    }
    assert_eq!(fs::read(source).unwrap(), original);
}

#[test]
fn summary_detects_duplicate_names_on_preview_and_export_without_altering_history() {
    let dir = tempfile::tempdir().unwrap();
    let output = dir.path().join("summary.xlsx");
    let mut request = staffing_request(dir.path(), &output);
    let paths = [dir.path().join("a.xlsx"), dir.path().join("b.xlsx")];
    for (file, row, name) in [
        (&paths[0], 7, "ТЕСТ-ІМ’Я Іван"),
        (&paths[1], 9, "тест‑ім'я\u{a0}  іван"),
    ] {
        rewrite(file, "xl/worksheets/sheet1.xml", |mut xml| {
            // The row number in the error must account for physical gaps.
            if row == 9 {
                for column in b'A'..=b'Q' {
                    remove_cell(&mut xml, &format!("{}8", column as char));
                }
            }
            replace_fixture_name(&mut xml, row, name);
            xml
        });
    }
    let error = preview_files(&paths).unwrap_err();
    assert!(error.contains("Однакове ПІБ"), "{error}");
    assert!(error.contains("«А», рядок №7"), "{error}");
    assert!(error.contains("«Б», рядок №9"), "{error}");
    assert!(!error.contains("ІМ’Я"));

    let history = snapshot_comparison_paths(
        paths
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect(),
    )
    .unwrap();
    assert_eq!(
        comparison_snapshot_info(&history).unwrap().personnel_count,
        7
    );
    assert!(!serde_json::to_string(&history)
        .unwrap()
        .contains("source_row"));
    request["unitOrder"] = json!(history
        .units
        .iter()
        .map(|unit| &unit.id)
        .collect::<Vec<_>>());
    fs::write(&output, b"existing workbook").unwrap();
    for continuous in [true, false] {
        request["continuous"] = json!(continuous);
        assert_eq!(
            export_request(serde_json::from_value(request.clone()).unwrap()).unwrap_err(),
            error
        );
        assert_eq!(fs::read(&output).unwrap(), b"existing workbook");
    }
}

#[test]
fn summary_ignores_vacancies_but_detects_repeated_names_inside_one_source() {
    let dir = tempfile::tempdir().unwrap();
    let paths = [dir.path().join("a.xlsx"), dir.path().join("b.xlsx")];
    for (path, unit) in paths.iter().zip(["А", "Б"]) {
        department_fixture(path, unit, "Відділення");
        rewrite(path, "xl/worksheets/sheet1.xml", |mut xml| {
            remove_cell(&mut xml, "N8");
            xml
        });
    }
    assert_eq!(preview_files(&paths).unwrap().total_personnel, 6);
    rewrite(&paths[0], "xl/worksheets/sheet1.xml", |mut xml| {
        for row in [7, 9] {
            replace_fixture_name(&mut xml, row, "ТЕСТ Іван");
        }
        xml
    });
    let error = preview_files(&paths).unwrap_err();
    assert!(error.contains("«А», рядок №7 та «А», рядок №9"), "{error}");
}

#[test]
fn summary_staffing_override_preserves_individual_counts_and_comparison_history() {
    let dir = tempfile::tempdir().unwrap();
    let output = dir.path().join("summary.xlsx");
    let request = staffing_request(dir.path(), &output);
    let expected = BTreeMap::from([("а".into(), 20), ("б".into(), 20)]);
    let read_snapshot =
        || snapshot_comparison_paths(vec![output.to_string_lossy().into_owned()]).unwrap();
    for continuous in [false, true] {
        let mut request = request.clone();
        request["continuous"] = json!(continuous);
        export_request(serde_json::from_value(request.clone()).unwrap()).unwrap();
        let before = read_snapshot();
        assert_eq!(before.units[0].authorized_strength, 40);
        assert_eq!(before.units[0].unit_authorized, expected);

        request["authorizedStrength"] = json!(47);
        export_request(serde_json::from_value(request).unwrap()).unwrap();
        let sheet = part(&output, "xl/worksheets/sheet1.xml");
        assert_eq!(total(&sheet, "По штату"), 47);
        assert_eq!(total(&sheet, "По списку"), 6);
        {
            let mut archive = ZipArchive::new(File::open(&output).unwrap()).unwrap();
            let rows = xlsx::read_sheet(&mut archive, "Аналітика").unwrap();
            let summary = rows.iter().find(|row| row.number == 3).unwrap();
            for (index, value) in [(1, "47"), (3, "40")] {
                assert_eq!(cell(summary, index).value, value);
                assert!(!cell(summary, index).has_formula);
            }
        }
        // Re-open the exported document as the following day's saved comparison.
        rewrite(&output, "xl/worksheets/sheet1.xml", |xml| {
            xml.replacen("08.10.2026", "09.10.2026", 1)
        });
        let encoded = serde_json::to_vec(&read_snapshot()).unwrap();
        let after: BcsComparisonSnapshot = serde_json::from_slice(&encoded).unwrap();
        assert_eq!(comparison_snapshot_info(&after).unwrap().unit_count, 2);
        assert_eq!(after.units[0].unit_authorized, expected);
        let report = compare_comparison_snapshots(&before, &after).unwrap();
        let metric = report
            .headline
            .iter()
            .find(|row| row.label == "По штату")
            .unwrap();
        assert_eq!((metric.before, metric.after, metric.delta), (40, 47, 7));
        assert!(report.unit_changes.is_empty());

        let mut inconsistent = after.clone();
        inconsistent.units[0].unit_authorized.insert("а".into(), 21);
        assert!(comparison_snapshot_info(&inconsistent).is_err());
        rewrite(&output, "xl/worksheets/sheet2.xml", |xml| {
            xml.replacen(&number_cell(1, 6, 20, 180), &number_cell(1, 6, 21, 180), 1)
        });
        let corrupted = parse_file(&output).unwrap();
        assert_eq!(corrupted.authorized_strength, 47);
        assert!(corrupted.unit_authorized.is_empty());
    }
}

#[test]
fn summary_nonpositive_staffing_override_never_replaces_the_output() {
    let dir = tempfile::tempdir().unwrap();
    let output = dir.path().join("summary.xlsx");
    let mut request = staffing_request(dir.path(), &output);
    fs::write(&output, b"existing workbook").unwrap();
    for invalid in [0, -1] {
        request["authorizedStrength"] = json!(invalid);
        if let Ok(parsed) = serde_json::from_value(request.clone()) {
            assert!(export_request(parsed).is_err());
        }
        assert_eq!(fs::read(&output).unwrap(), b"existing workbook");
    }
}

#[test]
fn an_internal_blank_service_row_does_not_hide_people_after_it() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("blank-row.xlsx");
    let request:crate::generator::FilledBcsRequest=serde_json::from_value(json!({"unitName":"ТЕСТ","reportDate":"08.10.2026","structureType":"company","authorizedStrength":1,"blocks":[{"id":"c","kind":"crew","name":"ЕКІПАЖ","slots":3,"status":"Працюючий","uavType":"ФПВ","crewActual":3},{"id":"m","kind":"companyManagement","name":"Управління роти","slots":1}],"people":[{"blockId":"c","fullName":"ТЕСТ-ПЕРШИЙ Іван","rank":"солдат","location":"ПУ"},{"blockId":"c","fullName":"ТЕСТ-ПОРОЖНІЙ Іван","rank":"солдат","location":"ПУ"},{"blockId":"c","fullName":"ТЕСТ-ОСТАННІЙ Іван","rank":"солдат","location":"ПУ"},{"blockId":"m","fullName":"ТЕСТ-УПРАВЛІННЯ Іван","rank":"солдат","location":"ПУ"}],"outputPath":file.to_string_lossy()})).unwrap();
    crate::generator::export_filled(request).unwrap();
    rewrite(&file, "xl/worksheets/sheet1.xml", |mut xml| {
        for column in b'A'..=b'Q' {
            remove_cell(&mut xml, &format!("{}8", column as char));
        }
        xml
    });
    let parsed = parse_file(&file).unwrap();
    let names = parsed
        .rows
        .iter()
        .map(|row| row.full_name.as_str())
        .collect::<Vec<_>>();
    assert_eq!(names.len(), 3);
    assert!(names.contains(&"ТЕСТ-ОСТАННІЙ Іван"));
    assert!(names.contains(&"ТЕСТ-УПРАВЛІННЯ Іван"));
}

#[test]
fn declared_kind_metadata_is_validated_instead_of_silently_reclassified() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("kind.xlsx");
    department_fixture(&file, "ТЕСТ", "Відділення");
    rewrite(&file, "xl/worksheets/sheet1.xml", |xml| {
        xml.replacen(">crew</t>", ">not-a-known-kind</t>", 1)
    });
    let error = parse_file(&file).unwrap_err();
    assert!(error.contains("невідомий тип підрозділу"));
}

#[test]
fn semantic_helpers_are_never_used_as_a_substitute_for_actual_personnel_data() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("untrusted-helpers.xlsx");
    let mut source = serde_json::json!({"unitName":"ТЕСТ","reportDate":"08.10.2026","structureType":"company","authorizedStrength":1,"blocks":[{"id":"m","kind":"companyManagement","name":"Управління роти","slots":1},{"id":"t","kind":"temporary","name":"Тимчасово прибулі","slots":1}],"people":[{"blockId":"m","fullName":"ТЕСТ-М Іван","rank":"солдат","location":"ПУ"},{"blockId":"t","fullName":"ТЕСТ-Т Іван","rank":"солдат","location":"ПУ","position":"Відповідальний за діловодство"}],"outputPath":file.to_string_lossy()});
    crate::generator::export_filled(
        serde_json::from_value::<crate::generator::FilledBcsRequest>(source.take()).unwrap(),
    )
    .unwrap();
    rewrite(&file, "xl/worksheets/sheet1.xml", |xml| {
        let start = xml.find("<c r=\"V8\"").unwrap();
        let end = start + xml[start..].find("</c>").unwrap() + 4;
        let mut result = xml;
        result.replace_range(start..end, "<c r=\"V8\"><v>1</v></c>");
        result
    });
    let unit = parse_file(&file).unwrap();
    assert_eq!(
        unit.rows
            .iter()
            .filter(|row| is_temporary_acting(row))
            .count(),
        0
    );
    let summary = dir.path().join("summary.xlsx");
    export_workbook(&summary, &[unit]).unwrap();
    assert_eq!(
        total(&part(&summary, "xl/worksheets/sheet1.xml"), "По списку"),
        1
    );
}

#[test]
fn footer_titles_in_personnel_fields_do_not_truncate_unit_or_summary_data() {
    let dir = tempfile::tempdir().unwrap();
    let a = dir.path().join("footer-text-a.xlsx");
    let b = dir.path().join("footer-text-b.xlsx");
    for (unit, path, with_titles) in [("А", &a, true), ("Б", &b, false)] {
        let people = (0..5).map(|index| json!({
            "blockId": if index < 2 { "management" } else { "crew" },
            "fullName": format!("ТЕСТ-{unit}-{index} Іван"),
            "rank": "солдат", "location": "ПУ",
            "duties": if with_titles && index == 3 { "БЧС по функціоналу:" } else { "Оператор" },
            "note": if with_titles && index == 3 { "Де знаходиться" } else { "" }
        })).collect::<Vec<_>>();
        let request = serde_json::from_value(json!({
            "unitName": unit, "reportDate": "08.10.2026", "structureType": "company",
            "authorizedStrength": 5,
            "blocks": [
                {"id":"management","kind":"companyManagement","name":"Управління роти","slots":2},
                {"id":"crew","kind":"crew","name":"ЕКІПАЖ","slots":3,"status":"Працюючий","uavType":"ФПВ","crewActual":3}
            ],
            "people": people, "outputPath": path.to_string_lossy()
        })).unwrap();
        crate::generator::export_filled(request).unwrap();
    }
    for legacy in [false, true] {
        if legacy {
            rewrite(&a, "xl/worksheets/sheet1.xml", |mut xml| {
                remove_cell(&mut xml, "U4");
                xml
            });
        }
        let unit = parse_file(&a).unwrap();
        assert_eq!(
            unit.rows
                .iter()
                .filter(|row| !row.full_name.is_empty())
                .count(),
            5
        );
        assert!(unit
            .rows
            .iter()
            .any(|row| row.duties == "БЧС по функціоналу:" && row.notes == "Де знаходиться"));
        assert_eq!(
            preview_files(&[a.clone(), b.clone()])
                .unwrap()
                .total_personnel,
            10
        );
        let summary = dir
            .path()
            .join(format!("footer-text-summary-{legacy}.xlsx"));
        export_workbook(&summary, &[unit, parse_file(&b).unwrap()]).unwrap();
        assert_eq!(
            total(&part(&summary, "xl/worksheets/sheet1.xml"), "По списку"),
            10
        );
        assert_eq!(
            parse_file(&summary)
                .unwrap()
                .rows
                .iter()
                .filter(|row| !row.full_name.is_empty())
                .count(),
            10
        );
    }
}

#[test]
fn authorized_strength_is_read_from_the_footer_not_a_crew_name_or_personnel_position() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("authorized-label.xlsx");
    let peer = dir.path().join("peer.xlsx");
    let request=serde_json::from_value(json!({"unitName":"ТЕСТ ШТАТУ","reportDate":"08.10.2026","structureType":"company","authorizedStrength":78,"blocks":[{"id":"crew","kind":"crew","name":"По штату","slots":2,"status":"Працюючий","uavType":"ФПВ","crewActual":3},{"id":"management","kind":"companyManagement","name":"Управління роти","slots":1}],"people":[{"blockId":"crew","fullName":"ТЕСТ-1 Іван","rank":"солдат","location":"ПУ","position":"По штату"},{"blockId":"crew","fullName":"ТЕСТ-2 Іван","rank":"солдат","location":"ПУ"},{"blockId":"management","fullName":"ТЕСТ-3 Іван","rank":"солдат","location":"ПУ"}],"outputPath":source.to_string_lossy()})).unwrap();
    crate::generator::export_filled(request).unwrap();
    department_fixture(&peer, "ІНШИЙ", "Відділення");
    for legacy in [false, true] {
        if legacy {
            rewrite(&source, "xl/worksheets/sheet1.xml", |mut xml| {
                remove_cell(&mut xml, "U4");
                xml
            });
        }
        let unit = parse_file(&source).unwrap();
        assert_eq!(unit.authorized_strength, 78, "legacy={legacy}");
        let summary = dir.path().join(format!("summary-authorized-{legacy}.xlsx"));
        export_workbook(&summary, &[unit, parse_file(&peer).unwrap()]).unwrap();
        assert_eq!(
            total(&part(&summary, "xl/worksheets/sheet1.xml"), "По штату"),
            98
        );
        assert_eq!(parse_file(&summary).unwrap().authorized_strength, 98);
    }
}

fn battalion_fixture(path: &Path) {
    let blocks = json!([
        {"id":"m","kind":"independent","name":"Медпункт","slots":1,"battalionUnit":"medical","battalionStrength":0},
        {"id":"s1","kind":"independent","name":"Канцелярія","slots":2,"battalionUnit":"staff","battalionStrength":9},
        {"id":"c","kind":"companyManagement","name":"Управління роти","slots":1,"battalionUnit":"company3","battalionStrength":7},
        {"id":"s2","kind":"department","name":"Відділ обліку","slots":1,"battalionUnit":"staff","battalionStrength":9}
    ]);
    let mut people: Vec<_> = ["m", "s1", "c", "s2"].iter().map(|id| json!({
        "blockId": id, "fullName": format!("ТЕСТ-{id} Особа"), "rank": "солдат", "location": "ПУ"
    })).collect();
    people.push(json!({"blockId":"s1"}));
    let request = serde_json::from_value(json!({
        "unitName":"ТЕСТ", "reportDate":"08.10.2026", "structureType":"battalion",
        "authorizedStrength":750, "blocks":blocks, "people":people, "outputPath":path
    }))
    .unwrap();
    crate::generator::export_filled(request).unwrap();
}

#[test]
fn battalion_splits_combines_and_preserves_custom_order_and_staffing_in_both_layouts() {
    let dir = tempfile::tempdir().unwrap();
    let battalion = dir.path().join("main.xlsx");
    let company1 = dir.path().join("one.xlsx");
    let company2 = dir.path().join("two.xlsx");
    battalion_fixture(&battalion);
    department_fixture_with_strength(&company1, "1 РУБАК", "Відділ 1", 115);
    department_fixture_with_strength(&company2, "2 РУБАК", "Відділ 2", 105);

    let single = preview_files(std::slice::from_ref(&battalion)).unwrap();
    assert_eq!(single.battalion_strength, Some(750));
    assert_eq!((single.total_rows, single.total_personnel), (5, 4));
    assert_eq!(
        single
            .units
            .iter()
            .map(|u| (
                u.battalion_unit.as_deref().unwrap(),
                u.row_count,
                u.authorized_strength
            ))
            .collect::<Vec<_>>(),
        [("staff", 3, 9), ("company3", 1, 7), ("medical", 1, 0)]
    );
    let ordinary = preview_files(&[company2.clone(), company1.clone()]).unwrap();
    assert_eq!(ordinary.battalion_strength, None);
    assert_eq!(ordinary.units[0].unit_name, "2 РУБАК");
    assert!(ordinary.units.iter().all(|u| u.battalion_unit.is_none()));

    let paths = vec![company2, battalion.clone(), company1];
    let mixed = preview_files(&paths).unwrap();
    assert_eq!(mixed.battalion_strength, Some(750));
    assert_eq!((mixed.total_rows, mixed.total_personnel), (13, 12));
    assert_eq!(
        mixed
            .units
            .iter()
            .map(|u| u.unit_name.as_str())
            .collect::<Vec<_>>(),
        ["Штаб", "1 РУБАК", "2 РУБАК", "3 РУБАК", "Медпункт"]
    );
    assert_eq!(
        mixed
            .units
            .iter()
            .filter(|u| Path::new(&u.path) == battalion)
            .map(|u| &u.id)
            .collect::<Vec<_>>(),
        single.units.iter().map(|u| &u.id).collect::<Vec<_>>()
    );
    let comparison = snapshot_comparison_paths(
        paths
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect(),
    )
    .unwrap();
    let comparison: BcsComparisonSnapshot =
        serde_json::from_slice(&serde_json::to_vec(&comparison).unwrap()).unwrap();
    assert_eq!(comparison_snapshot_info(&comparison).unwrap().unit_count, 5);
    let summary = snapshot(&comparison.units, &schema().unwrap().locations).unwrap();
    assert_eq!(summary.authorized, 750);
    assert_eq!(summary.units["медпункт"].authorized, None);
    assert_eq!(summary.units["1 рубак"].authorized, Some(115));
    let ids = mixed.units.iter().rev().map(|u| &u.id).collect::<Vec<_>>();
    for continuous in [false, true] {
        let out = dir.path().join(format!("result-{continuous}.xlsx"));
        export_request(serde_json::from_value(json!({
            "paths":paths, "unitOrder":ids, "outputPath":out, "continuous":continuous, "battalionName":"ТЕСТ", "authorizedStrength":999
        })).unwrap()).unwrap();
        let combined = parse_file(&out).unwrap();
        assert!(combined.is_summary);
        let order: Vec<_> = if continuous {
            let mut names = combined
                .rows
                .iter()
                .map(|r| r.source_unit.as_str())
                .collect::<Vec<_>>();
            names.dedup();
            names
        } else {
            std::iter::once(combined.unit_name.as_str())
                .chain(
                    combined
                        .rows
                        .iter()
                        .filter(|row| is_unit_heading(row))
                        .map(|r| r.section.as_str()),
                )
                .collect()
        };
        assert_eq!(order, ["Медпункт", "3 РУБАК", "2 РУБАК", "1 РУБАК", "Штаб"]);
        assert_eq!(
            combined
                .rows
                .iter()
                .filter(|r| r.section == "Канцелярія")
                .count(),
            2
        );
        let staff = &combined.rows[combined.rows.len() - 3..];
        assert_eq!(
            staff.iter().map(|r| r.section.as_str()).collect::<Vec<_>>(),
            ["Канцелярія", "Канцелярія", "Відділ обліку"]
        );
        let mut archive = ZipArchive::new(File::open(&out).unwrap()).unwrap();
        let analytics = xlsx::read_sheet(&mut archive, "Аналітика").unwrap();
        let totals_row = analytics.iter().find(|r| r.number == 3).unwrap();
        assert_eq!(cell(totals_row, 1).value, "750");
        assert!(cell(totals_row, 3).value.is_empty());
        let medical = analytics.iter().find(|r| r.number == 6).unwrap();
        assert_eq!(cell(medical, 0).value, "Медпункт");
        assert_eq!(cell(medical, 2).value, "1");
        assert_eq!(cell(medical, 3).value, "1");
        for index in [1, 4, 5] {
            assert!(cell(medical, index).value.is_empty());
        }
        assert_eq!(combined.unit_authorized.len(), 5);
        assert_eq!(combined.unit_authorized["1 рубак"], 115);
        assert_eq!(combined.unit_authorized["2 рубак"], 105);
        assert_eq!(combined.unit_authorized["штаб"], 9);
        assert_eq!(combined.unit_authorized["медпункт"], 0);
        let totals = snapshot(&[combined], &schema().unwrap().locations).unwrap();
        assert_eq!((totals.authorized, totals.total_personnel), (750, 12));
        assert_eq!(totals.units["медпункт"].authorized, None);
        assert_eq!(totals.units["штаб"].authorized, Some(9));
    }
}

#[test]
fn battalion_rejects_overlap_and_damaged_metadata() {
    let dir = tempfile::tempdir().unwrap();
    let battalion = dir.path().join("main.xlsx");
    let third = dir.path().join("third.xlsx");
    battalion_fixture(&battalion);
    department_fixture(&third, "3 РУБАК", "Відділ 3");
    assert!(preview_files(std::slice::from_ref(&third))
        .unwrap_err()
        .contains("батальйонний"));
    let error = preview_files(&[third, battalion.clone()]).unwrap_err();
    assert!(
        error.contains("вимкніть") && error.contains("main.xlsx") && error.contains("third.xlsx")
    );
    assert!(preview_files(&[battalion.clone(), battalion.clone()])
        .unwrap_err()
        .contains("дублює"));

    let other = dir.path().join("other.xlsx");
    department_fixture(&other, "2 РУБАК", "Відділ 2");
    for (path, row) in [(&other, 7), (&battalion, 8)] {
        rewrite(path, "xl/worksheets/sheet1.xml", |mut xml| {
            replace_fixture_name(&mut xml, row, "ОСОБА Повтор");
            xml
        });
    }
    let collision = preview_files(&[battalion.clone(), other]).unwrap_err();
    assert!(
        collision.contains("Однакове ПІБ")
            && collision.contains("Штаб")
            && collision.contains("2 РУБАК")
    );

    for cell in ["Y4", "Y7", "Z7", "AA7", "R8", "Y8", "Z8", "AA8"] {
        let damaged = dir.path().join(format!("missing-{cell}.xlsx"));
        fs::copy(&battalion, &damaged).unwrap();
        rewrite(&damaged, "xl/worksheets/sheet1.xml", |mut xml| {
            remove_cell(&mut xml, cell);
            xml
        });
        assert!(preview_files(&[damaged]).is_err(), "missing {cell}");
    }

    for (old, new, expected) in [
        (
            text_cell(24, 13, "medical", 0),
            text_cell(24, 13, "isv", 0),
            "не збігаються",
        ),
        (
            number_cell(25, 8, 9, 0),
            number_cell(25, 8, 8, 0),
            "іншу штатну чисельність",
        ),
        (
            text_cell(24, 12, "company3", 0),
            text_cell(24, 12, "staff", 0),
            "не збігаються",
        ),
    ] {
        let damaged = dir.path().join("changed.xlsx");
        fs::copy(&battalion, &damaged).unwrap();
        rewrite(&damaged, "xl/worksheets/sheet1.xml", |xml| {
            xml.replacen(&old, &new, 1)
        });
        let error = preview_files(&[damaged]).unwrap_err();
        assert!(error.contains(expected), "{error}");
    }
}

#[test]
fn battalion_previous_company_labels_reopen_and_use_current_names_in_mixed_batches() {
    let dir = tempfile::tempdir().unwrap();
    let main = dir.path().join("main.xlsx");
    let first = dir.path().join("first.xlsx");
    let second = dir.path().join("second.xlsx");
    battalion_fixture(&main);
    department_fixture(&first, "1 рота", "Відділ 1");
    department_fixture(&second, "2 рота", "Відділ 2");
    rewrite(&main, "xl/worksheets/sheet1.xml", |xml| {
        assert!(xml.contains(&text_cell(0, 11, "3 РУБАК", 6)));
        xml.replace("3 РУБАК", "3 рота")
    });
    crate::editor_import::import_bcs_editor(main.to_string_lossy().into_owned()).unwrap();
    let preview = preview_files(&[second, main.clone(), first]).unwrap();
    assert_eq!(preview.battalion_strength, Some(750));
    assert_eq!(
        preview
            .units
            .iter()
            .map(|u| u.unit_name.as_str())
            .collect::<Vec<_>>(),
        ["Штаб", "1 РУБАК", "2 РУБАК", "3 РУБАК", "Медпункт"]
    );
    rewrite(&main, "xl/worksheets/sheet1.xml", |xml| {
        xml.replace("3 рота", "2 рота")
    });
    assert!(preview_files(&[main]).is_err());
}

#[test]
fn legacy_battalion_keeps_embedded_names_and_additive_staffing() {
    let dir = tempfile::tempdir().unwrap();
    let legacy = dir.path().join("legacy.xlsx");
    let first = dir.path().join("first.xlsx");
    battalion_fixture(&legacy);
    department_fixture(&first, "1 РУБАК", "Відділ 1");
    rewrite(&legacy, "xl/worksheets/sheet1.xml", |mut xml| {
        for row in [7, 11, 13] {
            let start = xml.find(&format!("<row r=\"{row}\"")).unwrap();
            let end = start + xml[start..].find("</row>").unwrap() + 6;
            xml.replace_range(start..end, "");
            xml = xml.replace(&format!("<mergeCell ref=\"A{row}:Q{row}\"/>"), "");
        }
        for (row, heading) in [
            (8, "Штаб\nКанцелярія"),
            (10, "Штаб\nВідділ обліку"),
            (12, "3 рота\nУправління роти"),
        ] {
            let start = xml.find(&format!("<c r=\"A{row}\"")).unwrap();
            let end = start + xml[start..].find("</c>").unwrap() + 4;
            xml.replace_range(start..end, &text_cell(0, row, heading, 0));
        }
        xml.replace("<v>750</v>", "<v>16</v>")
    });
    let paths = [legacy.clone(), first];
    let preview = preview_files(&paths).unwrap();
    assert_eq!(preview.battalion_strength, None);
    assert_eq!(preview.total_personnel, 8);
    let units = parse_collection(&paths).unwrap();
    assert_eq!(sum_authorized_strength(&units).unwrap(), 36);
    assert_eq!(units[0].rows[0].section, "Канцелярія");
    rewrite(&legacy, "xl/worksheets/sheet1.xml", |xml| {
        xml.replace("<v>16</v>", "<v>17</v>")
    });
    assert!(preview_files(&paths).unwrap_err().contains("сума штатів"));
}

#[test]
fn battalion_conflicting_totals_and_out_of_range_totals_are_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("main.xlsx");
    battalion_fixture(&path);
    let mut units = parse_file(&path).unwrap().into_units().unwrap();
    units[0].battalion_strength = Some(751);
    assert!(sum_authorized_strength(&units).is_err());
    for value in [0, 20001] {
        battalion_fixture(&path);
        rewrite(&path, "xl/worksheets/sheet1.xml", |xml| {
            xml.replace("<v>750</v>", &format!("<v>{value}</v>"))
        });
        assert!(parse_file(&path).is_err());
    }
}

#[test]
fn housing_merges_companies_and_reads_current_attendance_without_changing_other_sheets() {
    const MAIN: &str = "xl/worksheets/sheet1.xml";
    let dir = tempfile::tempdir().unwrap();
    let mut paths = Vec::new();
    for (index, name) in ["Береза", "  БЕРЕЗА  "].iter().enumerate() {
        let path = dir.path().join(format!("unit{index}.xlsx"));
        let request = json!({
            "unitName":format!("Рота {}",index+1),"reportDate":"29.12.2026",
            "structureType":"company","authorizedStrength":2,"outputPath":path,
            "blocks":[{"id":"m","kind":"companyManagement","name":"Управління роти","slots":2}],
            "housingLocations":[name,"Порожня"],
            "people":[
                {"blockId":"m","rank":"солдат","fullName":format!("ПЕРШИЙ-{index} Тестовий"),"location":"ПУ","housingLocation":name},
                {"blockId":"m","rank":"солдат","fullName":format!("ДРУГИЙ-{index} Тестовий"),"location":"На позиції","housingLocation":name}
            ]
        });
        crate::generator::export_filled(serde_json::from_value(request).unwrap()).unwrap();
        assert!(!part(&path, MAIN).to_uppercase().contains("БЕРЕЗА"));
        assert!(part(&path, MAIN).contains("солдат"));
        let locations = part(&path, "xl/worksheets/sheet2.xml");
        assert!(!locations.contains("Звання") && !locations.contains("солдат"));
        let imported =
            crate::editor_import::import_bcs_editor(path.to_string_lossy().into()).unwrap();
        let restored = serde_json::to_value(imported).unwrap();
        assert_eq!(restored["housingLocations"][1], "Порожня");
        assert_eq!(
            restored["peopleBySlot"]
                .as_object()
                .unwrap()
                .values()
                .filter(|p| p["housingLocation"].is_string())
                .count(),
            2
        );
        paths.push(path);
    }
    // Change one daily status only on the main sheet after exporting the roster.
    rewrite(&paths[0], MAIN, |xml| {
        xml.replacen(">ПУ</t>", ">ВІДП</t>", 1)
    });
    let mut units = parse_collection(&paths).unwrap();
    let output = dir.path().join("summary.xlsx");
    export_workbook(&output, &units).unwrap();
    let mut archive = ZipArchive::new(File::open(&output).unwrap()).unwrap();
    let (names, links) = crate::bcs_locations::read_from_archive(&mut archive)
        .unwrap()
        .unwrap();
    assert_eq!(names, ["Береза", "Порожня"]);
    assert_eq!(links.len(), 4);
    let rows = xlsx::read_sheet(&mut archive, "Локації").unwrap();
    assert_eq!(cell(&rows[0], 6).value, "4");
    assert_eq!(cell(&rows[0], 8).value, "1");
    let locations = part(&output, "xl/worksheets/sheet3.xml");
    assert!(locations.contains("Відпустка"));
    assert!(!locations.contains("Звання") && !locations.contains("солдат"));
    for unit in &mut units {
        unit.housing = None;
    }
    let legacy = dir.path().join("legacy.xlsx");
    export_workbook(&legacy, &units).unwrap();
    for target in [MAIN, "xl/worksheets/sheet2.xml"] {
        assert_eq!(part(&output, target), part(&legacy, target));
    }
    assert!(!part(&legacy, "xl/workbook.xml").contains("Локації"));
}

#[test]
fn summary_housing_moves_clears_and_assigns_people_without_changing_status_or_inputs() {
    let dir = tempfile::tempdir().unwrap();
    let paths = [dir.path().join("a.xlsx"), dir.path().join("b.xlsx")];
    for (i, path) in paths.iter().enumerate() {
        let mut request = json!({
            "unitName":format!("Рота {i}"), "reportDate":"01.01.2027",
            "structureType":"company", "authorizedStrength":3, "outputPath":path,
            "blocks":[{"id":"m","kind":"companyManagement","name":"Управління роти","slots":3}],
            "people":[
                {"blockId":"m","rank":"солдат","fullName":format!("ПЕРШИЙ-{i} Тестовий"),"location":"ПУ"},
                {"blockId":"m","rank":"солдат","fullName":format!("ДРУГИЙ-{i} Тестовий"),"location":"ВІДП"},
                {"blockId":"m","rank":"солдат","fullName":format!("ТРЕТІЙ-{i} Тестовий"),"location":"ПУ"}
            ]
        });
        if i == 0 {
            request["housingLocations"] = json!(["Береза", "Клен"]);
            for person in request["people"].as_array_mut().unwrap() {
                person["housingLocation"] = json!("Береза");
            }
        }
        crate::generator::export_filled(serde_json::from_value(request).unwrap()).unwrap();
    }
    let source = paths.each_ref().map(|p| fs::read(p).unwrap());
    let preview = serde_json::to_value(preview_files(&paths).unwrap()).unwrap();
    let units = &preview["units"];
    let a = &units[0]["housing"];
    let b = &units[1]["housing"];
    assert_eq!(a["locations"], json!(["Береза", "Клен"]));
    assert_eq!(a["people"][0]["housingLocation"], "Береза");
    assert_eq!(b["locations"], json!([]));
    assert_eq!(b["people"].as_array().unwrap().len(), 3);
    assert_eq!(
        b["people"][1],
        json!({
            "id":"ДРУГИЙ-1 ТЕСТОВИЙ", "fullName":"ДРУГИЙ-1 Тестовий",
            "status":"ВІДП", "housingLocation":""
        })
    );

    let change = |u: usize, i: usize, target: &str| {
        json!({
            "unitId":units[u]["id"], "personId":units[u]["housing"]["people"][i]["id"],
            "housingLocation":target
        })
    };
    let export = |path: &Path, changes: serde_json::Value| {
        export_request(
            serde_json::from_value(json!({
                "paths":paths, "unitOrder":[units[1]["id"], units[0]["id"]],
                "outputPath":path, "housing":{"locations":["Сосна"], "changes":changes}
            }))
            .unwrap(),
        )
    };
    let output = dir.path().join("summary.xlsx");
    for invalid in [
        json!([change(0, 0, "Ясен")]),
        json!([change(0, 0, "Клен"), change(0, 0, "")]),
        json!([{"unitId":units[0]["id"],"personId":b["people"][0]["id"],"housingLocation":""}]),
        json!([change(1, 0, "\n")]),
    ] {
        assert!(export(&output, invalid).is_err());
        assert!(!output.exists());
    }
    let unedited = dir.path().join("original.xlsx");
    export(&unedited, json!([])).unwrap();
    export(
        &output,
        json!([
            change(0, 0, "Клен"),
            change(0, 1, ""),
            change(1, 0, "БЕРЕЗА"),
            change(1, 1, "Сосна")
        ]),
    )
    .unwrap();
    assert_eq!(source, paths.each_ref().map(|p| fs::read(p).unwrap()));
    for target in ["xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"] {
        assert_eq!(part(&output, target), part(&unedited, target));
    }
    let mut archive = ZipArchive::new(File::open(&output).unwrap()).unwrap();
    let (names, links) = crate::bcs_locations::read_from_archive(&mut archive)
        .unwrap()
        .unwrap();
    assert_eq!(names, ["Береза", "Клен", "Сосна"]);
    assert_eq!(links.len(), 4);
    assert_eq!(links["ПЕРШИЙ-0 ТЕСТОВИЙ"], "Клен");
    assert_eq!(links["ТРЕТІЙ-0 ТЕСТОВИЙ"], "Береза");
    assert_eq!(links["ПЕРШИЙ-1 ТЕСТОВИЙ"], "Береза");
    assert_eq!(links["ДРУГИЙ-1 ТЕСТОВИЙ"], "Сосна");
    let rows = xlsx::read_sheet(&mut archive, "Локації").unwrap();
    assert_eq!(cell(&rows[0], 6).value, "4");
    assert_eq!(cell(&rows[0], 8).value, "3");
    assert!(part(&output, "xl/worksheets/sheet3.xml").contains("Відпустка"));
}

#[test]
fn summary_housing_can_add_a_first_location_to_legacy_workbooks() {
    let dir = tempfile::tempdir().unwrap();
    let paths = [dir.path().join("a.xlsx"), dir.path().join("b.xlsx")];
    department_fixture(&paths[0], "А", "Відділення А");
    department_fixture(&paths[1], "Б", "Відділення Б");
    let units = parse_collection(&paths).unwrap();
    assert!(units.iter().all(|unit| unit.housing.is_none()));
    let id = assignment_key(&units[1].rows[0].full_name);
    let output = dir.path().join("summary.xlsx");
    export_request(
        serde_json::from_value(json!({
            "paths":paths, "unitOrder":[units[0].id,units[1].id], "outputPath":output,
            "continuous":true, "battalionName":"Тест",
            "housing":{"locations":["Клен"],"changes":[
                {"unitId":units[1].id,"personId":id,"housingLocation":"Клен"}
            ]}
        }))
        .unwrap(),
    )
    .unwrap();
    let mut archive = ZipArchive::new(File::open(&output).unwrap()).unwrap();
    let (names, links) = crate::bcs_locations::read_from_archive(&mut archive)
        .unwrap()
        .unwrap();
    assert_eq!(names, ["Клен"]);
    assert_eq!(links, HashMap::from([(id, "Клен".into())]));
}

#[test]
fn summary_counts_only_unmarked_people_but_keeps_their_entire_block_and_other_metadata() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("source.xlsx");
    let output = dir.path().join("summary.xlsx");
    let request = json!({
        "unitName":"Рота А", "reportDate":"01.01.2027", "structureType":"company",
        "authorizedStrength":6, "outputPath":source,
        "blocks":[
            {"id":"m","kind":"companyManagement","name":"Управління роти","slots":1},
            {"id":"c","kind":"crew","name":"Тест","status":"Працюючий","readiness":"Не БГ",
                "uavType":"ФПВ","slots":2,"crewActual":1}
        ],
        "people":[
            {"blockId":"m","fullName":"ПРИКЛАД Іван","rank":"капітан","location":"ВІДП","excludeFromCounts":true},
            {"blockId":"c","fullName":"ТЕСТ Петро","rank":"солдат","location":"ПУ",
                "attachedFrom":"Рота Б","note":"Підміна","excludeFromCounts":true},
            {"blockId":"c","fullName":"МАКЕТ Юрій","rank":"солдат","location":"ПУ"}
        ]
    });
    crate::generator::export_filled(serde_json::from_value(request).unwrap()).unwrap();
    let unit = parse_file(&source).unwrap();
    let ranks = RankBreakdown::from_rows(&unit.rows);
    assert_eq!(
        (
            ranks.all.total(),
            ranks.listed.total(),
            ranks.present.total()
        ),
        (1, 1, 1)
    );
    for continuous in [false, true] {
        export_workbook_with_heading(
            &output,
            std::slice::from_ref(&unit),
            continuous,
            Some("ТЕСТ"),
        )
        .unwrap();
        let xml = part(&output, "xl/worksheets/sheet1.xml");
        assert!(xml.contains(r#"max="39" width="0" hidden="1""#));
        assert!(xml.contains(&text_cell(38, 4, EXCLUDE_FROM_COUNTS_MARKER, 0)));
        for (label, expected) in [
            ("По штату", 6),
            ("По списку", 1),
            ("В наявності", 1),
            ("Загалом", 1),
            ("Екіпажів (ос-загально)", 1),
            ("Екіпажів (загально)", 1),
            ("Прикомандировані", 0),
            ("Відпустка", 0),
        ] {
            assert_eq!(total(&xml, label), expected, "{label}");
        }
        let parsed = parse_file(&output).unwrap();
        let records: Vec<_> = parsed
            .rows
            .iter()
            .filter(|r| !r.full_name.is_empty())
            .collect();
        assert_eq!(records.len(), 3);
        let record = |name: &str| *records.iter().find(|r| r.full_name == name).unwrap();
        let crew_member = record("ТЕСТ Петро");
        assert_eq!(crew_member.readiness, "Не БГ");
        assert_eq!(crew_member.attached_from, "Рота Б");
        assert!(crew_member.notes.contains("Підміна"));
        assert!(crew_member.exclude_from_counts && record("ПРИКЛАД Іван").exclude_from_counts);
        assert!(!record("МАКЕТ Юрій").exclude_from_counts);
    }
}

fn settings_fixture(path: &Path) {
    let request = json!({
        "unitName":"Рота А", "reportDate":"08.10.2026", "structureType":"company",
        "authorizedStrength":5, "outputPath":path, "housingLocations":["Клен"],
        "blocks":[
            {"id":"m","kind":"companyManagement","name":"Управління роти","slots":1},
            {"id":"c","kind":"crew","name":"Тест","status":"Працюючий","readiness":"БГ",
             "uavType":"ФПВ","slots":2,"crewActual":1}
        ],
        "people":[
            {"blockId":"m","fullName":"ПРИКЛАД Назар","rank":"капітан","location":"ПУ","excludeFromCounts":true},
            {"blockId":"c","fullName":"МАКЕТ Марія","rank":"солдат","location":"ПУ","housingLocation":"Клен"},
            {"blockId":"c","fullName":"ЗРАЗОК Павло","rank":"солдат","location":"ПУ","housingLocation":"Клен",
             "attachedFrom":"Рота В","excludeFromCounts":true}
        ]
    });
    crate::generator::export_filled(serde_json::from_value(request).unwrap()).unwrap();
}

#[test]
fn settings_recover_lost_am_in_both_readers_and_reordered_summary_layouts() {
    let dir = tempfile::tempdir().unwrap();
    let paths = [dir.path().join("a.xlsx"), dir.path().join("b.xlsx")];
    settings_fixture(&paths[0]);
    department_fixture(&paths[1], "Рота Б", "Відділення");
    assert!(!part(&paths[1], "xl/workbook.xml").contains("_BCS_SETTINGS"));
    let remove_am = |path: &Path, sheet: usize| {
        let workbook = part(path, "xl/workbook.xml");
        assert!(workbook.contains(&format!(
            r#"<sheet name="_BCS_SETTINGS" sheetId="{sheet}" state="veryHidden""#
        )));
        let xml = part(path, &format!("xl/worksheets/sheet{sheet}.xml"));
        assert!(xml.contains(r#""version":1,"excludeFromCounts":["#));
        assert!(!xml.contains("ПРИКЛАД") && !xml.contains("ЗРАЗОК"));
        rewrite(path, "xl/worksheets/sheet1.xml", |mut xml| {
            for row in 4..=20 {
                remove_cell(&mut xml, &format!("AM{row}"));
            }
            xml
        });
        let editor =
            crate::editor_import::import_bcs_editor(path.to_string_lossy().into()).unwrap();
        let editor = serde_json::to_value(editor).unwrap();
        let cards = editor["peopleBySlot"].as_object().unwrap();
        let excluded = cards
            .values()
            .filter(|p| p["excludeFromCounts"] == true)
            .map(|p| p["fullName"].as_str().unwrap())
            .collect::<BTreeSet<_>>();
        assert_eq!(excluded, BTreeSet::from(["ПРИКЛАД Назар", "ЗРАЗОК Павло"]));
        let parsed = parse_file(path).unwrap();
        let member = parsed
            .rows
            .iter()
            .find(|r| r.full_name == "ЗРАЗОК Павло")
            .unwrap();
        assert!(member.exclude_from_counts);
        assert_eq!(member.attached_from, "Рота В");
        assert_eq!(member.readiness, "БГ");
        let mut archive = ZipArchive::new(File::open(path).unwrap()).unwrap();
        let (_, locations) = crate::bcs_locations::read_from_archive(&mut archive)
            .unwrap()
            .unwrap();
        assert_eq!(locations.len(), 1);
        assert_eq!(locations[&assignment_key("МАКЕТ Марія")], "Клен");
    };
    remove_am(&paths[0], 3);
    let preview = preview_files(&paths).unwrap();
    assert_eq!(preview.total_personnel, 5);
    assert_eq!(preview.units[0].excluded_count, 2);
    assert_eq!(preview.units[1].excluded_count, 0);
    for continuous in [false, true] {
        let output = dir.path().join("summary.xlsx");
        export_request(
            serde_json::from_value(json!({
                "paths":paths, "unitOrder":[preview.units[1].id,preview.units[0].id],
                "outputPath":output,"continuous":continuous,"battalionName":"Тест"
            }))
            .unwrap(),
        )
        .unwrap();
        let xml = part(&output, "xl/worksheets/sheet1.xml");
        assert_eq!(total(&xml, "Загалом"), 5);
        assert_eq!(total(&xml, "Прикомандировані"), 1);
        remove_am(&output, 4);
    }
}

#[test]
fn settings_reject_misattributed_or_conflicting_flags_and_keep_legacy_workbooks() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("a.xlsx");
    let sheet = "xl/worksheets/sheet1.xml";
    settings_fixture(&path);
    rewrite(&path, "xl/workbook.xml", |s| {
        s.replace("_BCS_SETTINGS", "Інше")
    });
    let excluded = || {
        parse_file(&path)
            .unwrap()
            .rows
            .iter()
            .filter(|r| r.exclude_from_counts)
            .count()
    };
    assert_eq!(excluded(), 2);
    settings_fixture(&path);
    rewrite(&path, sheet, |mut xml| {
        assert!(xml.contains(&text_cell(38, 9, "1", 0)));
        remove_cell(&mut xml, "AM9");
        xml
    });
    assert_eq!(excluded(), 2);
    rewrite(&path, sheet, |s| s.replace("ПРИКЛАД Назар", "ІНШИЙ Назар"));
    assert!(parse_file(&path)
        .unwrap_err()
        .contains("Погоджені виключення"));
    settings_fixture(&path);
    rewrite(&path, sheet, |s| {
        s.replace(&text_cell(38, 9, "1", 0), &text_cell(38, 9, "0", 0))
    });
    assert!(parse_file(&path)
        .unwrap_err()
        .contains("Погоджені виключення"));
    settings_fixture(&path);
    rewrite(&path, "xl/worksheets/sheet3.xml", |s| {
        s.replace("<is>", "<f>1</f><is>")
    });
    assert!(parse_file(&path)
        .unwrap_err()
        .contains("Пошкоджено службові"));
}
