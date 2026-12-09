use super::*;

#[test]
fn multiple_aircraft_and_serials_keep_their_text_and_expand_the_excel_row() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("many-aircraft.xlsx");
    let aircraft = "ПУПКА AIR (ніч): 2EA59613; 2EA59612; 2EA61537; 2EA61536; 2EA61871.\nПУПКА AIR (день): 2EA57918; 2EA57923; 2EA57922; 2EA57910.";
    let mut request = plan(&path, "ТЕСТОВА РОТА", "A", "2026-12-08");
    request.rows[0].cells[2] = aircraft.into();
    export(request).unwrap();
    let document = import_document(path.to_string_lossy().into_owned()).unwrap();
    assert_eq!(document.rows[0].cells[2], aircraft);
    assert_eq!(document.rows[0].cells.len(), 14);
    assert_eq!(document.rows[0].cells[12], "06:00");
    assert_eq!(document.rows[0].cells[13], "18:00");
    let mut archive = ZipArchive::new(File::open(&path).unwrap()).unwrap();
    let mut xml = String::new();
    archive
        .by_name("xl/worksheets/sheet1.xml")
        .unwrap()
        .read_to_string(&mut xml)
        .unwrap();
    let height = xml
        .split("<row r=\"3\" ht=\"")
        .nth(1)
        .unwrap()
        .split('"')
        .next()
        .unwrap()
        .parse::<usize>()
        .unwrap();
    assert!(
        height >= 140,
        "wrapped aircraft text must not be clipped: {height}"
    );
    assert_eq!(wrapped_line_count(&"x".repeat(44), 22), 2);
    assert_eq!(wrapped_line_count("короткий\nтекст", 22), 2);
}

#[test]
fn excel_time_seconds_do_not_shift_the_displayed_minute_or_date() {
    assert_eq!(source_time("0.9998263888888889").unwrap(), "23:59");
    assert_eq!(source_time("0.2083333333333333").unwrap(), "05:00");
    assert_eq!(source_time("0.2503472222222222").unwrap(), "06:00");
    assert_eq!(source_time("1").unwrap(), "00:00");
    assert_eq!(source_time("5:00").unwrap(), "05:00");
    assert!(source_time("25:00").is_err());
    assert!(source_time("-0.25").is_err());
}

#[test]
fn a_battalion_summary_cannot_be_combined_with_one_of_its_source_companies() {
    let directory = tempfile::tempdir().unwrap();
    let source = directory.path().join("source.xlsx");
    let merged = directory.path().join("merged.xlsx");
    write_plan(&source, "1 ТЕСТОВА РОТА", "A", "2026-12-08");
    let mut request = merge_request(&[&source], &merged, FlightPlanMergeMode::Battalion);
    request.battalion_name = "ТЕСТОВИЙ БАТАЛЬЙОН".into();
    merge_documents(request).unwrap();
    let error = preview_documents(vec![
        merged.to_string_lossy().into_owned(),
        source.to_string_lossy().into_owned(),
    ])
    .unwrap_err();
    assert!(error.contains("повторюється рядок екіпажу"));
}

#[test]
fn aggregate_text_limit_is_checked_across_files_not_just_individually() {
    let directory = tempfile::tempdir().unwrap();
    let mut paths = Vec::new();
    for index in 0..5 {
        let path = directory.path().join(format!("unit-{index}.xlsx"));
        let mut request = plan(
            &path,
            &format!("ТЕСТ РОТА {index}"),
            &index.to_string(),
            "2026-12-08",
        );
        let mut rows = Vec::new();
        for row in 0..70 {
            let mut item = request.rows[0].clone();
            item.crew_id = format!("crew-{index}-{row}");
            item.cells[3] = format!("ТЕСТ ЕКІПАЖ {index}-{row}");
            item.cells[7] = "x".repeat(30_000);
            rows.push(item);
        }
        request.rows = rows;
        export(request).unwrap();
        paths.push(path.to_string_lossy().into_owned());
    }
    assert!(preview_documents(paths).unwrap_err().contains("8 МБ"));
}
use std::io::Cursor;

fn plan(path: &Path, unit: &str, mark: &str, date: &str) -> FlightPlanRequest {
    FlightPlanRequest {
        unit_name: unit.into(),
        report_date: date.into(),
        output_path: path.to_string_lossy().into_owned(),
        rows: (0..2).map(|index| FlightPlanRow {
            crew_id: format!("crew-{mark}-{index}"),
            cells: vec![
                "99".into(), unit.into(), format!("ТЕСТ БпАК {mark}-{index}"),
                format!("ТЕСТ ЕКІПАЖ {mark}-{index}\n(ТЕСТ ПОЗИЦІЯ)"),
                "ТЕСТ СМУГА".into(), "с-т ТЕСТОВИЙ І.П. (ТЕСТ)".into(),
                "солд. ПРИКЛАДОВИЙ П.І. (ПРИКЛАД)\nсолд. ТЕСТОВИЙ А.Б. (ТЕСТ2)".into(),
                "Згідно прогнозу UAV Forecast 20 С, вітер від 2 до 4 м/с, пориви від 5 до 7 м/с. Хмарність 10 % 2000 м. Вірогідність опадів 0 %".into(),
                "ТЕСТ ПУНКТ А, ТЕСТ ПУНКТ Б\n800-1100м".into(),
                "ТЕСТ РАЙОН А, ТЕСТ РАЙОН Б".into(),
                "Бойове чергування, розвідка противника та місцевості".into(),
                "БпЛА денні - 3 шт\nБпЛА нічні - 2 шт\nТЕСТ АВТО\nТЕСТ-0001".into(),
                "06:00".into(), "18:00".into(),
            ],
        }).collect(),
    }
}

fn write_plan(path: &Path, unit: &str, mark: &str, date: &str) {
    export(plan(path, unit, mark, date)).unwrap();
}

fn change_zip(path: &Path, name: &str, replace: Option<&str>) {
    let mut source = ZipArchive::new(Cursor::new(fs::read(path).unwrap())).unwrap();
    let mut target = ZipWriter::new(Cursor::new(Vec::new()));
    for index in 0..source.len() {
        let mut entry = source.by_index(index).unwrap();
        if entry.name() == name && replace.is_none() {
            continue;
        }
        target
            .start_file(entry.name(), SimpleFileOptions::default())
            .unwrap();
        if entry.name() == name {
            target.write_all(replace.unwrap().as_bytes()).unwrap();
        } else {
            let mut bytes = Vec::new();
            entry.read_to_end(&mut bytes).unwrap();
            target.write_all(&bytes).unwrap();
        }
    }
    fs::write(path, target.finish().unwrap().into_inner()).unwrap();
}

fn merge_request(
    paths: &[&Path],
    output: &Path,
    mode: FlightPlanMergeMode,
) -> FlightPlanMergeRequest {
    FlightPlanMergeRequest {
        paths: paths
            .iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect(),
        output_path: output.to_string_lossy().into_owned(),
        mode,
        battalion_name: String::new(),
        source_fingerprints: None,
    }
}

#[test]
fn full_plan_round_trip_keeps_all_fourteen_columns_and_metadata_after_rename() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("renamed_without_a_date.xlsx");
    let original = plan(&path, "1 ТЕСТОВА РОТА", "A", "2026-12-08");
    let expected = original.rows.clone();
    export(original).unwrap();
    let imported = import_document(path.to_string_lossy().into_owned()).unwrap();
    assert_eq!(imported.unit_name, "1 ТЕСТОВА РОТА");
    assert_eq!(imported.report_date, "2026-12-08");
    for (index, row) in imported.rows.iter().enumerate() {
        assert_eq!(row.cells.len(), 14);
        assert_eq!(row.cells[0], (index + 1).to_string());
        assert_eq!(row.cells[1..], expected[index].cells[1..]);
    }
    // Explicit, read-only manual QA. Source values never enter checked-in fixtures or logs.
    if let Ok(reference_path) = std::env::var("SUMMARY_FLIGHT_REFERENCE_PATH") {
        let Ok(reference) = import_document(reference_path) else {
            panic!("The explicitly supplied reference did not import.");
        };
        assert!(crate::crew_register::validate_date(&reference.report_date).is_ok());
        assert!(!reference.rows.is_empty());
        for (index, row) in reference.rows.iter().enumerate() {
            assert_eq!(row.cells.len(), 14);
            assert!(row.cells[0] == (index + 1).to_string());
            assert!(time_value(&row.cells[12]).is_ok());
            assert!(time_value(&row.cells[13]).is_ok());
        }
    }
    if let Ok(qa_path) = std::env::var("SUMMARY_FLIGHT_QA_PATH") {
        let qa_path = PathBuf::from(qa_path);
        crate::crew_register::validate_path(&qa_path).unwrap();
        fs::copy(&path, qa_path).unwrap();
    }
}

#[test]
fn old_plan_uses_filename_only_for_date_and_column_b_for_unit() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("ІНША_НАЗВА_08.12.2026_План.xlsx");
    write_plan(&path, "РБАК", "OLD", "2026-12-08");
    change_zip(&path, "docProps/custom.xml", None);
    let document = import_document(path.to_string_lossy().into_owned()).unwrap();
    assert_eq!(document.unit_name, "РБАК");
    assert_eq!(document.rows[0].cells[1], "РБАК");
    assert_eq!(document.report_date, "2026-12-08");
    let no_date = directory.path().join("без_дати.xlsx");
    fs::copy(&path, &no_date).unwrap();
    assert!(import_document(no_date.to_string_lossy().into_owned())
        .unwrap_err()
        .contains("визначити дату"));
}

#[test]
fn company_and_battalion_exports_change_only_numbering_and_requested_unit_column() {
    let directory = tempfile::tempdir().unwrap();
    let a = directory.path().join("A.xlsx");
    let b = directory.path().join("B.xlsx");
    write_plan(&a, "1 ТЕСТОВА РОТА", "A", "2026-12-08");
    write_plan(&b, "2 ТЕСТОВА РОТА", "B", "2026-12-08");
    let paths = [&a as &Path, &b];
    let preview = preview_documents(
        paths
            .iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect(),
    )
    .unwrap();
    assert_eq!(preview.units.len(), 2);
    let original = preview
        .units
        .iter()
        .flat_map(|unit| unit.rows.iter())
        .collect::<Vec<_>>();
    let companies = directory.path().join("companies.xlsx");
    let mut request = merge_request(&paths, &companies, FlightPlanMergeMode::Companies);
    request.source_fingerprints = Some(preview.units.iter().map(|unit| unit.id.clone()).collect());
    merge_documents(request).unwrap();
    let document = import_document(companies.to_string_lossy().into_owned()).unwrap();
    assert_eq!(document.rows.len(), 4);
    for (index, row) in document.rows.iter().enumerate() {
        assert_eq!(row.cells[0], (index + 1).to_string());
        assert_eq!(row.cells[1..], original[index].cells[1..]);
    }
    let battalion = directory.path().join("battalion.xlsx");
    let mut request = merge_request(&paths, &battalion, FlightPlanMergeMode::Battalion);
    request.battalion_name = "ТЕСТОВИЙ БАТАЛЬЙОН".into();
    merge_documents(request).unwrap();
    let document = import_document(battalion.to_string_lossy().into_owned()).unwrap();
    for (index, row) in document.rows.iter().enumerate() {
        assert_eq!(row.cells[0], (index + 1).to_string());
        assert_eq!(
            row.cells[1],
            format!("ТЕСТОВИЙ БАТАЛЬЙОН ({})", original[index].cells[1])
        );
        assert_eq!(row.cells[2..], original[index].cells[2..]);
    }
}

#[test]
fn continuous_plan_shows_battalion_and_each_original_company_even_from_a_grouped_plan() {
    let directory = tempfile::tempdir().unwrap();
    let a = directory.path().join("misleading-company-name-A.xlsx");
    let b = directory.path().join("misleading-company-name-B.xlsx");
    write_plan(&a, "4 рубпак", "A", "2026-12-08");
    write_plan(&b, "5 РУБпАК", "B", "2026-12-08");
    let grouped = directory.path().join("grouped.xlsx");
    merge_documents(merge_request(
        &[&a, &b],
        &grouped,
        FlightPlanMergeMode::Companies,
    ))
    .unwrap();
    let original = import_document(grouped.to_string_lossy().into_owned()).unwrap();
    let before = fs::read(&grouped).unwrap();
    let output = directory.path().join("battalion.xlsx");
    let mut request = merge_request(&[&grouped], &output, FlightPlanMergeMode::Battalion);
    request.battalion_name = "  10 бБпАК  ".into();
    merge_documents(request).unwrap();
    let document = import_document(output.to_string_lossy().into_owned()).unwrap();
    assert_eq!(document.unit_name, "10 бБпАК");
    assert_eq!(document.report_date, "2026-12-08");
    assert_eq!(document.rows.len(), 4);
    for (row, source) in document.rows.iter().zip(&original.rows) {
        assert_eq!(row.cells[1], format!("10 бБпАК ({})", source.cells[1]));
        assert_eq!(row.cells[2..], source.cells[2..]);
        assert!(!row.cells[1].contains("misleading-company-name"));
        assert!(!row.cells[1].contains("Зведення планів польотів"));
    }
    assert_eq!(document.rows[0].cells[1], "10 бБпАК (4 рубпак)");
    assert_eq!(document.rows[2].cells[1], "10 бБпАК (5 РУБпАК)");
    assert_eq!(fs::read(&grouped).unwrap(), before);
}

#[test]
fn duplicates_and_different_dates_are_rejected_without_touching_output() {
    let directory = tempfile::tempdir().unwrap();
    let a = directory.path().join("A.xlsx");
    let b = directory.path().join("B.xlsx");
    let copied = directory.path().join("copied.xlsx");
    write_plan(&a, "1 ТЕСТОВА РОТА", "A", "2026-12-08");
    fs::copy(&a, &copied).unwrap();
    assert!(preview_documents(vec![
        a.to_string_lossy().into_owned(),
        copied.to_string_lossy().into_owned()
    ])
    .unwrap_err()
    .contains("уже додано"));
    write_plan(&b, "1 ТЕСТОВА РОТА", "B", "2026-12-08");
    assert!(preview_documents(vec![
        a.to_string_lossy().into_owned(),
        b.to_string_lossy().into_owned()
    ])
    .unwrap_err()
    .contains("назва файла не підміняє"));
    write_plan(&b, "2 ТЕСТОВА РОТА", "B", "2026-12-09");
    let output = directory.path().join("existing.xlsx");
    fs::write(&output, b"original").unwrap();
    assert!(merge_documents(merge_request(
        &[&a, &b],
        &output,
        FlightPlanMergeMode::Companies
    ))
    .unwrap_err()
    .contains("різні дати"));
    assert_eq!(fs::read(output).unwrap(), b"original");
}

#[test]
fn changed_sources_missing_battalion_name_and_input_overwrite_are_rejected() {
    let directory = tempfile::tempdir().unwrap();
    let a = directory.path().join("A.xlsx");
    write_plan(&a, "ТЕСТОВА РОТА", "A", "2026-12-08");
    let preview = preview_documents(vec![a.to_string_lossy().into_owned()]).unwrap();
    let output = directory.path().join("existing.xlsx");
    fs::write(&output, b"original").unwrap();
    let mut request = merge_request(&[&a], &output, FlightPlanMergeMode::Companies);
    request.source_fingerprints = Some(vec![preview.units[0].id.clone()]);
    write_plan(&a, "ТЕСТОВА РОТА", "CHANGED", "2026-12-08");
    assert!(merge_documents(request).unwrap_err().contains("змінилися"));
    assert_eq!(fs::read(&output).unwrap(), b"original");
    assert!(merge_documents(merge_request(
        &[&a],
        &output,
        FlightPlanMergeMode::Battalion
    ))
    .unwrap_err()
    .contains("назву батальйону"));
    let original = fs::read(&a).unwrap();
    assert!(
        merge_documents(merge_request(&[&a], &a, FlightPlanMergeMode::Companies))
            .unwrap_err()
            .contains("вхідний")
    );
    assert_eq!(fs::read(a).unwrap(), original);
}

#[test]
fn malformed_formula_and_far_column_inputs_are_rejected_before_allocation() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("A.xlsx");
    write_plan(&path, "ТЕСТОВА РОТА", "A", "2026-12-08");
    let mut archive = ZipArchive::new(Cursor::new(fs::read(&path).unwrap())).unwrap();
    let mut sheet = String::new();
    archive
        .by_name("xl/worksheets/sheet1.xml")
        .unwrap()
        .read_to_string(&mut sheet)
        .unwrap();
    let formula = sheet.replace(
        r#"<c r="M3" s="8" t="n"><v>"#,
        r#"<c r="M3" s="8" t="n"><f>1/4</f><v>"#,
    );
    change_zip(&path, "xl/worksheets/sheet1.xml", Some(&formula));
    assert!(import_document(path.to_string_lossy().into_owned())
        .unwrap_err()
        .contains("формулу"));
    let far = sheet.replace(r#"r="M3""#, r#"r="ZZZZZZZZ3""#);
    change_zip(&path, "xl/worksheets/sheet1.xml", Some(&far));
    assert!(import_document(path.to_string_lossy().into_owned())
        .unwrap_err()
        .contains("колонок"));
}
