use super::*;
use std::io::Read;

#[test]
fn summary_heading_setting_is_independent_of_company_names_layout_and_statistics() {
    let dir = tempfile::tempdir().unwrap();
    let units = [unit(2, "09.12.2026"), unit(1, "09.12.2026")];
    for continuous in [false, true] {
        let original = dir.path().join(format!("original-{continuous}.xlsx"));
        let configured = dir.path().join(format!("configured-{continuous}.xlsx"));
        export_workbook_with_heading(&original, &units, continuous, Some("УМОВНИЙ БАТАЛЬЙОН"))
            .unwrap();
        export_workbook_with_titles(
            &configured,
            &units,
            continuous,
            Some("УМОВНИЙ БАТАЛЬЙОН"),
            Some("УМОВНОГО ПОЛКУ"),
            None,
            None,
        )
        .unwrap();
        let sheet = xml(&configured, "xl/worksheets/sheet1.xml");
        assert!(sheet.contains("ЗВЕДЕНИЙ БЧС УМОВНИЙ БАТАЛЬЙОН"));
        assert!(sheet.contains("УМОВНОГО ПОЛКУ"));
        assert!(sheet.contains("БЧС УМОВНИЙ БАТАЛЬЙОН:"));
        assert_eq!(
            sheet.matches(">unitHeader</t>").count(),
            if continuous { 0 } else { 2 }
        );
        assert_eq!(&footer(&original)[1..], &footer(&configured)[1..]);
        let old = parse_file(&original).unwrap();
        let new = parse_file(&configured).unwrap();
        // The parser namespaces every group with the workbook's content hash.
        // A changed heading necessarily changes that hash. Normalize only this
        // prefix; keep each ordinal, grouping boundary and every business field.
        let relative_rows = |parsed: &ParsedBcs| {
            parsed
                .rows
                .iter()
                .cloned()
                .map(|mut row| {
                    let (prefix, ordinal) = row.group_key.split_once(':').unwrap();
                    assert_eq!(prefix, &parsed.id[..16]);
                    assert!(ordinal.parse::<usize>().is_ok_and(|number| number > 0));
                    row.group_key = format!("workbook:{ordinal}");
                    row
                })
                .collect::<Vec<_>>()
        };
        assert_eq!(
            serde_json::to_string(&relative_rows(&old)).unwrap(),
            serde_json::to_string(&relative_rows(&new)).unwrap()
        );
        assert_eq!(old.unit_name, new.unit_name);
    }
}

#[test]
fn summary_freezes_only_shared_headings_and_keeps_company_banners_scrollable() {
    let dir = tempfile::tempdir().unwrap();
    let paths = [1, 2]
        .into_iter()
        .map(|index| {
            let path = dir.path().join(format!("company-{index}.xlsx"));
            crate::generator::export_filled(serde_json::from_value(serde_json::json!({
                "unitName": format!("{index} ТЕСТОВА РОТА"), "reportDate": "08.12.2026", "structureType": "company",
                "authorizedStrength": 1,
                "blocks": [{"id":"m", "kind":"companyManagement", "name":"Управління роти", "slots":1}],
                "people": [{"blockId":"m", "fullName":format!("ПРИКЛАД{index} Іван Тестович"), "rank":"солдат", "location":"ПУ"}],
                "outputPath": path.to_string_lossy()
            })).unwrap()).unwrap();
            // A single-company editor document still has one permanent heading.
            assert!(xml(&path, "xl/worksheets/sheet1.xml")
                .contains("ySplit=\"6\" topLeftCell=\"A7\""));
            path
        })
        .collect::<Vec<_>>();
    let preview = preview_files(&paths).unwrap();
    let sources_before = paths
        .iter()
        .map(|path| fs::read(path).unwrap())
        .collect::<Vec<_>>();
    for (continuous, frozen_rows, first_scrolling_row) in [(false, 5, 6), (true, 6, 7)] {
        let output = dir.path().join(format!("summary-{continuous}.xlsx"));
        export_request(serde_json::from_value(serde_json::json!({
            "paths": paths, "unitOrder": preview.units.iter().map(|unit| &unit.id).collect::<Vec<_>>(),
            "outputPath": output, "continuous": continuous, "battalionName":"777 ТЕСТОВИЙ БАТАЛЬЙОН"
        })).unwrap()).unwrap();
        let sheet = xml(&output, "xl/worksheets/sheet1.xml");
        assert!(sheet.contains("ЗВЕДЕНИЙ БЧС 777 ТЕСТОВИЙ БАТАЛЬЙОН"));
        assert_eq!(sheet.matches("<pane ").count(), 1);
        assert!(sheet.contains(&format!(
            "ySplit=\"{frozen_rows}\" topLeftCell=\"A{first_scrolling_row}\""
        )));
        assert_eq!(
            sheet.matches(">unitHeader</t>").count(),
            if continuous { 0 } else { 2 }
        );
        let mut archive = ZipArchive::new(File::open(&output).unwrap()).unwrap();
        let rows = xlsx::read_bcs_sheet(&mut archive).unwrap();
        let heading = rows.iter().find(|row| row.number == 6).unwrap();
        assert_eq!(
            cell(heading, 0).value,
            if continuous {
                "777 ТЕСТОВИЙ БАТАЛЬЙОН"
            } else {
                "1 ТЕСТОВА РОТА"
            }
        );
        if !continuous {
            assert!(rows
                .iter()
                .any(|row| cell(row, 0).value == "2 ТЕСТОВА РОТА"));
            assert!(!sheet.contains("ySplit=\"6\""));
        }
        let totals = snapshot(
            &[parse_file(&output).unwrap()],
            &schema().unwrap().locations,
        )
        .unwrap();
        assert_eq!(
            (
                totals.authorized,
                totals.listed,
                totals.present,
                totals.total_personnel
            ),
            (2, 2, 2, 2)
        );
        assert_eq!(totals.units.len(), 2);
    }
    assert_eq!(
        paths
            .iter()
            .map(|path| fs::read(path).unwrap())
            .collect::<Vec<_>>(),
        sources_before
    );
}

#[test]
fn export_request_rejects_input_path_aliases_without_touching_source_files() {
    let dir = tempfile::tempdir().unwrap();
    let mut paths = Vec::new();
    for index in [1, 2] {
        let path = dir.path().join(format!("company-{index}.xlsx"));
        crate::generator::export_filled(serde_json::from_value(serde_json::json!({
            "unitName": format!("{index} ТЕСТОВА РОТА"), "reportDate": "08.10.2026", "structureType": "company",
            "authorizedStrength": index + 4,
            "blocks": [{"id":"m", "kind":"companyManagement", "name":"Управління роти", "slots":1}],
            "people": [{"blockId":"m", "fullName":format!("ТЕСТОВИЙ{index} Іван Прикладович"), "rank":"солдат", "location":"ПУ"}],
            "outputPath": path.to_string_lossy()
        })).unwrap()).unwrap();
        paths.push(path);
    }
    let preview = preview_files(&paths).unwrap();
    let before = paths
        .iter()
        .map(|path| fs::read(path).unwrap())
        .collect::<Vec<_>>();
    let make_request = |output: &Path| -> ExportRequest {
        serde_json::from_value(serde_json::json!({
            "paths": paths.iter().map(|path| path.to_string_lossy()).collect::<Vec<_>>(),
            "unitOrder": preview.units.iter().map(|unit| unit.id.clone()).collect::<Vec<_>>(),
            "outputPath": output.to_string_lossy(), "continuous": false
        }))
        .unwrap()
    };
    let nested = dir.path().join("nested");
    fs::create_dir(&nested).unwrap();
    let alias = nested.join("..").join("company-1.xlsx");
    assert!(export_request(make_request(&alias))
        .unwrap_err()
        .contains("вхідних"));
    assert_eq!(
        paths
            .iter()
            .map(|path| fs::read(path).unwrap())
            .collect::<Vec<_>>(),
        before
    );
    #[cfg(unix)]
    {
        let alias = dir.path().join("company-link.xlsx");
        std::os::unix::fs::symlink(&paths[0], &alias).unwrap();
        assert!(export_request(make_request(&alias))
            .unwrap_err()
            .contains("посилання"));
        assert_eq!(
            paths
                .iter()
                .map(|path| fs::read(path).unwrap())
                .collect::<Vec<_>>(),
            before
        );
    }
}

#[test]
fn named_continuous_battalion_heading_keeps_original_sources_analytics_and_totals() {
    let dir = tempfile::tempdir().unwrap();
    let old = dir.path().join("old.xlsx");
    let named = dir.path().join("named.xlsx");
    let units = [unit(2, "08.10.2026"), unit(1, "08.10.2026")];
    let original = serde_json::to_string(&units).unwrap();
    export_workbook_with_layout(&old, &units, true).unwrap();
    export_workbook_with_heading(&named, &units, true, Some("777 ТЕСТОВИЙ БАТАЛЬЙОН")).unwrap();
    assert_eq!(serde_json::to_string(&units).unwrap(), original);
    assert_eq!(
        xml(&old, "xl/worksheets/sheet2.xml"),
        xml(&named, "xl/worksheets/sheet2.xml")
    );
    assert_eq!(&footer(&old)[1..], &footer(&named)[1..]);
    let sheet = xml(&named, "xl/worksheets/sheet1.xml");
    assert!(sheet.contains("ЗВЕДЕНИЙ БЧС 777 ТЕСТОВИЙ БАТАЛЬЙОН"));
    assert!(sheet.contains("БЧС 777 ТЕСТОВИЙ БАТАЛЬЙОН:"));
    assert!(!sheet.contains(">unitHeader</t>"));
    assert!(sheet.contains("ySplit=\"6\" topLeftCell=\"A7\""));
    let mut archive = ZipArchive::new(File::open(&named).unwrap()).unwrap();
    let rows = xlsx::read_bcs_sheet(&mut archive).unwrap();
    let heading = rows.iter().find(|row| row.number == 6).unwrap();
    assert_eq!(cell(heading, 0).value, "777 ТЕСТОВИЙ БАТАЛЬЙОН");
    assert_eq!(cell(heading, 20).value, "summaryHeader");
    assert_eq!(cell(heading, 21).value, "2 РУБАК");
    let parsed = parse_file(&named).unwrap();
    assert!(parsed.is_summary);
    assert_eq!(parsed.rows.len(), 14);
    assert!(parsed.rows[..7]
        .iter()
        .all(|row| row.source_unit == "2 РУБАК"));
    assert!(parsed.rows[7..]
        .iter()
        .all(|row| row.source_unit == "1 РУБАК"));
    assert_eq!(
        parsed.unit_authorized,
        BTreeMap::from([("1 рубак".into(), 5), ("2 рубак".into(), 6)])
    );
    let snapshot = snapshot(&[parsed], &schema().unwrap().locations).unwrap();
    assert_eq!(snapshot.units.len(), 2);
    assert_eq!(snapshot.authorized, 11);
    assert_eq!(snapshot.total_personnel, 6);
}

#[test]
fn named_battalion_layout_does_not_create_history_moves_or_an_extra_unit() {
    let dir = tempfile::tempdir().unwrap();
    let before = dir.path().join("before.xlsx");
    let after = dir.path().join("after.xlsx");
    export_workbook(&before, &[unit(1, "08.10.2026"), unit(2, "08.10.2026")]).unwrap();
    export_workbook_with_heading(
        &after,
        &[unit(1, "09.10.2026"), unit(2, "09.10.2026")],
        true,
        Some("777 ТЕСТОВИЙ БАТАЛЬЙОН"),
    )
    .unwrap();
    let result = compare_request(ComparisonRequest {
        before_paths: vec![before.to_string_lossy().into_owned()],
        after_paths: vec![after.to_string_lossy().into_owned()],
    })
    .unwrap();
    assert!(!result.has_changes, "{result:?}");
    assert!(result.warnings.is_empty());
    assert_eq!((result.before_unit_count, result.after_unit_count), (2, 2));
    assert!(result.headline.iter().all(|row| row.delta == 0));
}

#[test]
fn continuous_export_request_requires_a_valid_battalion_name_without_touching_output() {
    let dir = tempfile::tempdir().unwrap();
    let output = dir.path().join("summary.xlsx");
    fs::write(&output, b"keep original").unwrap();
    for name in ["", "  ", "bad\u{0001}name"] {
        let request: ExportRequest = serde_json::from_value(serde_json::json!({
            "paths": [], "unitOrder": [], "outputPath": output.to_string_lossy(),
            "continuous": true, "battalionName": name
        }))
        .unwrap();
        assert!(export_request(request)
            .unwrap_err()
            .to_lowercase()
            .contains("батальйон"));
        assert_eq!(fs::read(&output).unwrap(), b"keep original");
    }
    let legacy: ExportRequest = serde_json::from_value(serde_json::json!({
        "paths": [], "unitOrder": [], "outputPath": output.to_string_lossy()
    }))
    .unwrap();
    assert!(!legacy.continuous);
    assert!(legacy.battalion_name.is_empty());
}

#[test]
fn named_battalion_export_request_round_trips_the_two_company_sources() {
    let dir = tempfile::tempdir().unwrap();
    let mut paths = Vec::new();
    for index in [1, 2] {
        let path = dir.path().join(format!("unit-{index}.xlsx"));
        let request = serde_json::from_value(serde_json::json!({
            "unitName": format!("{index} ТЕСТОВА РОТА"), "reportDate": "08.10.2026", "structureType": "company",
            "authorizedStrength": index + 4,
            "blocks": [{"id":"m", "kind":"companyManagement", "name":"Управління роти", "slots":1}],
            "people": [{"blockId":"m", "fullName":format!("ТЕСТОВИЙ{index} Іван Прикладович"), "rank":"солдат", "location":"ПУ"}],
            "outputPath": path.to_string_lossy()
        })).unwrap();
        crate::generator::export_filled(request).unwrap();
        paths.push(path);
    }
    let preview = preview_files(&paths).unwrap();
    let before = paths
        .iter()
        .map(|path| fs::read(path).unwrap())
        .collect::<Vec<_>>();
    let output = dir.path().join("battalion.xlsx");
    let request: ExportRequest = serde_json::from_value(serde_json::json!({
        "paths": paths.iter().map(|path| path.to_string_lossy()).collect::<Vec<_>>(),
        "unitOrder": preview.units.iter().map(|unit| unit.id.clone()).collect::<Vec<_>>(),
        "outputPath": output.to_string_lossy(), "continuous": true, "battalionName": " 777 ТЕСТОВИЙ БАТАЛЬЙОН "
    })).unwrap();
    export_request(request).unwrap();
    assert_eq!(
        paths
            .iter()
            .map(|path| fs::read(path).unwrap())
            .collect::<Vec<_>>(),
        before
    );
    let mut archive = ZipArchive::new(File::open(&output).unwrap()).unwrap();
    let rows = xlsx::read_bcs_sheet(&mut archive).unwrap();
    assert_eq!(
        cell(rows.iter().find(|row| row.number == 6).unwrap(), 0).value,
        "777 ТЕСТОВИЙ БАТАЛЬЙОН"
    );
    let parsed = parse_file(&output).unwrap();
    assert_eq!(parsed.authorized_strength, 11);
    assert_eq!(parsed.rows.len(), 2);
    let aggregate = snapshot(&[parsed], &schema().unwrap().locations).unwrap();
    assert_eq!(aggregate.units.len(), 2);
    assert_eq!(aggregate.total_personnel, 2);
}

fn row(id: usize, kind: &str, section: &str) -> BcsRow {
    BcsRow {
        kind: kind.into(),
        group_key: format!("group-{id}"),
        section: section.into(),
        rank: "солдат".into(),
        full_name: format!("ТЕСТ-{id:03} ІВАН"),
        personnel_position: "оператор".into(),
        location: "ПУ".into(),
        crew_official: "1".into(),
        is_external: kind_is_external(kind),
        is_temporary: matches!(kind, "temporary" | "temporaryActing"),
        ..BcsRow::default()
    }
}

fn unit(index: usize, date: &str) -> ParsedBcs {
    let crew = BcsRow {
        crew_name: "СПІЛЬНА НАЗВА".into(),
        crew_actual: "3".into(),
        crew_official: "2".into(),
        crew_status: "Працюючий".into(),
        uav_type: "ФПВ".into(),
        color_key: "crew-working".into(),
        ..row(index * 10, "crew", "Екіпаж")
    };
    let mut service_row = crew.clone();
    service_row.full_name.clear();
    service_row.rank.clear();
    service_row.personnel_position.clear();
    service_row.location.clear();
    let mut empty_crew = service_row.clone();
    empty_crew.group_key = format!("empty-{index}");
    empty_crew.crew_name = "РЕЗЕРВНИЙ".into();
    empty_crew.crew_actual = "0".into();
    empty_crew.crew_status = "Не активний".into();
    ParsedBcs {
        id: format!("unit-{index}"),
        path: PathBuf::from(format!("unit-{index}.xlsx")),
        file_name: format!("unit-{index}.xlsx"),
        unit_name: format!("{index} РУБАК"),
        date: date.into(),
        is_summary: false,
        authorized_strength: index as i64 + 4,
        unit_authorized: BTreeMap::new(),
        battalion_unit: None,
        source_battalion_name: None,
        battalion_strength: None,
        unit_authorized_sum: None,
        housing: None,
        rows: vec![
            crew,
            service_row,
            row(index * 10 + 1, "department", "Відділення"),
            row(index * 10 + 2, "attached", "Прикомандировані"),
            BcsRow {
                kind: "department".into(),
                group_key: format!("vacant-{index}"),
                section: "Вільне відділення".into(),
                ..BcsRow::default()
            },
            empty_crew.clone(),
            empty_crew,
        ],
    }
}

fn xml(path: &Path, part: &str) -> String {
    let mut archive = ZipArchive::new(File::open(path).unwrap()).unwrap();
    let mut text = String::new();
    archive
        .by_name(part)
        .unwrap()
        .read_to_string(&mut text)
        .unwrap();
    text
}

fn footer(path: &Path) -> Vec<Vec<String>> {
    let mut archive = ZipArchive::new(File::open(path).unwrap()).unwrap();
    let rows = xlsx::read_bcs_sheet(&mut archive).unwrap();
    let start = rows
        .iter()
        .position(|row| {
            cell(row, 9).value == "БЧС по функціоналу:" && cell(row, 12).value == "Де знаходиться"
        })
        .unwrap();
    rows[start..]
        .iter()
        .map(|row| {
            (0..17)
                .map(|index| cell(row, index).value.clone())
                .collect()
        })
        .collect()
}

#[test]
fn layout_defaults_to_divided_and_false_keeps_the_existing_ooxml() {
    let request: ExportRequest = serde_json::from_value(serde_json::json!({
        "paths": [], "unitOrder": [], "outputPath": "summary.xlsx"
    }))
    .unwrap();
    assert!(!request.continuous);
    let dir = tempfile::tempdir().unwrap();
    let old = dir.path().join("old.xlsx");
    let explicit = dir.path().join("false.xlsx");
    let units = [unit(1, "08.10.2026"), unit(2, "08.10.2026")];
    export_workbook(&old, &units).unwrap();
    export_workbook_with_layout(&explicit, &units, false).unwrap();
    for part in [
        "xl/worksheets/sheet1.xml",
        "xl/worksheets/sheet2.xml",
        "xl/styles.xml",
        "xl/workbook.xml",
    ] {
        assert_eq!(xml(&old, part), xml(&explicit, part));
    }
    let sheet = xml(&old, "xl/worksheets/sheet1.xml");
    assert_eq!(sheet.matches(">unitHeader</t>").count(), 2);
    assert!(!sheet.contains("__BCS_SOURCE_UNIT_V1"));
}

#[test]
fn continuous_layout_removes_only_banners_and_preserves_all_totals_rows_and_blocks() {
    let dir = tempfile::tempdir().unwrap();
    let divided = dir.path().join("divided.xlsx");
    let continuous = dir.path().join("continuous.xlsx");
    let units = [unit(2, "08.10.2026"), unit(1, "08.10.2026")];
    export_workbook(&divided, &units).unwrap();
    export_workbook_with_layout(&continuous, &units, true).unwrap();
    assert_eq!(footer(&divided), footer(&continuous));
    assert_eq!(
        xml(&divided, "xl/worksheets/sheet2.xml"),
        xml(&continuous, "xl/worksheets/sheet2.xml")
    );
    let sheet = xml(&continuous, "xl/worksheets/sheet1.xml");
    assert!(!sheet.contains(">unitHeader</t>"));
    assert!(!sheet.contains("ref=\"A6:Q6\""));
    assert!(sheet.contains("ySplit=\"5\" topLeftCell=\"A6\""));
    assert!(sheet.contains("<col min=\"22\" max=\"22\" width=\"0\" hidden=\"1\""));
    assert!(sheet.contains("<mergeCell ref=\"A6:A7\"/>"));
    assert!(sheet.contains("<mergeCell ref=\"A13:A14\"/>"));
    let parsed = parse_file(&continuous).unwrap();
    assert!(parsed.is_summary);
    assert_eq!(parsed.rows.len(), 14);
    assert!(parsed.rows[..7]
        .iter()
        .all(|row| row.source_unit == "2 РУБАК"));
    assert!(parsed.rows[7..]
        .iter()
        .all(|row| row.source_unit == "1 РУБАК"));
    assert_eq!(
        parsed
            .rows
            .iter()
            .filter(|row| row.full_name.is_empty())
            .count(),
        8
    );
    assert_eq!(
        parsed
            .rows
            .iter()
            .filter(|row| row.kind == "department")
            .count(),
        4
    );
    assert_eq!(
        parsed.unit_authorized,
        BTreeMap::from([("1 рубак".into(), 5), ("2 рубак".into(), 6)])
    );
    let aggregate = snapshot(&[parsed], &schema().unwrap().locations).unwrap();
    assert_eq!(aggregate.units.len(), 2);
    assert_eq!(aggregate.total_personnel, 6);
    assert_eq!(aggregate.authorized, 11);
    assert_eq!(
        aggregate.structures.values().map(Vec::len).sum::<usize>(),
        10
    );
}

#[test]
fn switching_layout_between_dates_does_not_create_unit_moves_or_structure_changes() {
    let dir = tempfile::tempdir().unwrap();
    for (before_continuous, after_continuous) in [(false, true), (true, false)] {
        let before = dir.path().join("before.xlsx");
        let after = dir.path().join("after.xlsx");
        export_workbook_with_layout(
            &before,
            &[unit(1, "08.10.2026"), unit(2, "08.10.2026")],
            before_continuous,
        )
        .unwrap();
        export_workbook_with_layout(
            &after,
            &[unit(1, "09.10.2026"), unit(2, "09.10.2026")],
            after_continuous,
        )
        .unwrap();
        let result = compare_request(ComparisonRequest {
            before_paths: vec![before.to_string_lossy().into_owned()],
            after_paths: vec![after.to_string_lossy().into_owned()],
        })
        .unwrap();
        assert!(!result.has_changes, "unexpected layout changes: {result:?}");
        assert!(result.warnings.is_empty());
        assert_eq!((result.before_unit_count, result.after_unit_count), (2, 2));
        assert!(result.headline.iter().all(|row| row.delta == 0));
    }
}

#[test]
fn persisted_comparison_snapshots_work_after_source_files_are_removed() {
    let dir = tempfile::tempdir().unwrap();
    let before = dir.path().join("before.xlsx");
    let after = dir.path().join("after.xlsx");
    let mut changed = unit(2, "09.10.2026");
    changed.rows[0].location = "ВІДП".into();
    export_workbook(&before, &[unit(1, "08.10.2026"), unit(2, "08.10.2026")]).unwrap();
    export_workbook_with_layout(&after, &[unit(1, "09.10.2026"), changed], true).unwrap();
    let before_paths = vec![before.to_string_lossy().into_owned()];
    let after_paths = vec![after.to_string_lossy().into_owned()];
    let expected = compare_request(ComparisonRequest {
        before_paths: before_paths.clone(),
        after_paths: after_paths.clone(),
    })
    .unwrap();
    let captured = snapshot_comparison_paths(before_paths).unwrap();
    let encoded = serde_json::to_string(&captured).unwrap();
    let restored: BcsComparisonSnapshot = serde_json::from_str(&encoded).unwrap();
    let current = snapshot_comparison_paths(after_paths).unwrap();
    let mut missing_provenance = current.clone();
    for row in &mut missing_provenance.units[0].rows {
        row.source_unit.clear();
    }
    assert!(comparison_snapshot_info(&missing_provenance).is_err());
    fs::remove_file(before).unwrap();
    fs::remove_file(after).unwrap();
    let info = comparison_snapshot_info(&restored).unwrap();
    assert_eq!(info.date, "08.10.2026");
    assert_eq!(info.unit_count, 2);
    assert_eq!(info.personnel_count, 6);
    let actual = compare_comparison_snapshots(&restored, &current).unwrap();
    assert_eq!(actual, expected);
    assert!(actual.has_changes);
    assert_eq!(actual.personnel_changes.len(), 1);
}

#[test]
fn continuous_summaries_remain_ineligible_for_merging_and_unit_history_still_works() {
    let dir = tempfile::tempdir().unwrap();
    let summary = dir.path().join("summary.xlsx");
    let own = dir.path().join("own.xlsx");
    export_workbook_with_layout(
        &summary,
        &[unit(1, "08.10.2026"), unit(2, "08.10.2026")],
        true,
    )
    .unwrap();
    let request = serde_json::from_value(serde_json::json!({
        "unitName": "3 РУБАК", "reportDate": "08.10.2026", "structureType": "company",
        "authorizedStrength": 10,
        "blocks": [{"id":"m", "kind":"companyManagement", "name":"Управління роти", "slots":1}],
        "people": [{"blockId":"m", "fullName":"ТЕСТОВИЙ Іван", "rank":"солдат", "location":"ПУ"}],
        "outputPath": own.to_string_lossy()
    }))
    .unwrap();
    crate::generator::export_filled(request).unwrap();
    let error = preview_files(&[summary, own.clone()]).unwrap_err();
    assert!(error.contains("лише окремі БЧС"));
    let captured = snapshot_comparison_paths(vec![own.to_string_lossy().into_owned()]).unwrap();
    let info = comparison_snapshot_info(&captured).unwrap();
    assert_eq!(info.unit_count, 1);
    assert_eq!(info.personnel_count, 1);
}

#[test]
fn invalid_restored_snapshots_are_rejected_before_info_or_comparison() {
    let valid = BcsComparisonSnapshot {
        version: 1,
        units: vec![unit(1, "08.10.2026")],
    };
    let mut variants = Vec::new();
    let mut bad = valid.clone();
    bad.version = 99;
    variants.push(bad);
    let mut bad = valid.clone();
    bad.units.clear();
    variants.push(bad);
    let mut bad = valid.clone();
    bad.units[0].date = "31.02.2026".into();
    variants.push(bad);
    let mut bad = valid.clone();
    bad.units.push(unit(2, "09.10.2026"));
    variants.push(bad);
    let mut bad = valid.clone();
    bad.units[0].rows.clear();
    variants.push(bad);
    let mut bad = valid.clone();
    bad.units[0].authorized_strength = -1;
    variants.push(bad);
    let mut bad = valid.clone();
    bad.units[0].rows[0].kind = "invalid".into();
    variants.push(bad);
    let mut bad = valid.clone();
    bad.units[0].rows[0].is_external = true;
    variants.push(bad);
    let mut bad = valid.clone();
    bad.units[0].rows[0].crew_actual = "-1".into();
    variants.push(bad);
    for bad in variants {
        let encoded = serde_json::to_string(&bad).unwrap();
        let restored: BcsComparisonSnapshot = serde_json::from_str(&encoded).unwrap();
        assert!(comparison_snapshot_info(&restored).is_err());
        assert!(compare_comparison_snapshots(&restored, &valid).is_err());
    }
    assert!(serde_json::from_str::<BcsComparisonSnapshot>("{\"units\":[]}").is_err());
}

#[test]
fn grouped_short_name_is_optional_trimmed_and_does_not_rename_companies() {
    let dir = tempfile::tempdir().unwrap();
    let units = [unit(1, "09.12.2026"), unit(2, "09.12.2026")];
    for (name, title) in [
        (" ", "ЗВЕДЕНИЙ БЧС"),
        ("  Назва & Ко  ", "ЗВЕДЕНИЙ БЧС Назва & Ко"),
    ] {
        let path = dir.path().join("grouped.xlsx");
        export_workbook_with_titles(
            &path,
            &units,
            false,
            Some(name),
            Some("Група"),
            Some(25),
            None,
        )
        .unwrap();
        let mut archive = ZipArchive::new(File::open(&path).unwrap()).unwrap();
        let rows = xlsx::read_bcs_sheet(&mut archive).unwrap();
        assert_eq!(
            cell(&rows[0], 0).value,
            format!("{title}\nГрупа\nстаном на 08:00 год 09.12.2026 року")
        );
        let headers: Vec<_> = rows
            .iter()
            .filter(|row| cell(row, 20).value == "unitHeader")
            .map(|row| cell(row, 0).value.as_str())
            .collect();
        assert_eq!(headers, ["1 РУБАК", "2 РУБАК"]);
        let parsed = parse_file(&path).unwrap();
        assert_eq!(parsed.authorized_strength, 25);
        assert_eq!(parsed.unit_authorized.len(), 2);
    }
}

#[test]
fn invalid_grouped_short_name_never_overwrites_the_workbook() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("out.xlsx");
    fs::write(&path, b"keep").unwrap();
    for name in ["НАЗВА\nПРОДОВЖЕННЯ".to_owned(), "А".repeat(251)] {
        let request = serde_json::from_value(serde_json::json!({
            "outputPath":path, "paths":[],"unitOrder":[],"continuous":false,"battalionName":name
        }))
        .unwrap();
        assert!(export_request(request)
            .unwrap_err()
            .to_lowercase()
            .contains("батальйону"));
        assert_eq!(fs::read(&path).unwrap(), b"keep");
    }
}
