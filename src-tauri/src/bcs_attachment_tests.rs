use super::*;
use serde_json::json;

const NAME: &str = "ПРИКЛАД-ТЕСТ Іван";
const SENT: &str = "Відкомандировані";
const ATTACHED: &str = "Прикомандировані";

// Both units assign housing. The combined list should use the host unit only.
fn company(dir: &Path, unit: &str, kind: &str, status: &str) -> PathBuf {
    company_with_exclusion(dir, unit, kind, status, false)
}

fn company_with_exclusion(
    dir: &Path,
    unit: &str,
    kind: &str,
    status: &str,
    exclude: bool,
) -> PathBuf {
    let path = dir.join(format!("{unit}.xlsx"));
    let block = match kind {
        "crew" => json!({
            "id":"b","kind":"crew","name":"Тест","status":"Працюючий",
            "uavType":"ФПВ","crewActual":1,"slots":1
        }),
        "attached" => json!({"id":"b","kind":kind,"name":ATTACHED,"slots":1}),
        "temporary" => json!({"id":"b","kind":kind,"name":"Тимчасово прибулі","slots":1}),
        _ => unreachable!(),
    };
    let mut request = json!({
        "unitName":unit, "reportDate":"01.01.2027", "structureType":"company",
        "authorizedStrength":2, "outputPath":path, "housingLocations":[unit],
        "blocks":[{"id":"a","kind":"companyManagement","name":"Управління роти","slots":1}, block],
        "people":[{"blockId":"a"}, {"blockId":"b","fullName":NAME,"rank":"солдат",
                 "location":status,"housingLocation":unit}]
    });
    if exclude {
        request["people"][1]["excludeFromCounts"] = json!(true);
    }
    crate::generator::export_filled(serde_json::from_value(request).unwrap()).unwrap();
    path
}

fn check_history(paths: &[PathBuf], location: &str, present: i64) {
    let files = paths
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    let parsed = snapshot_comparison_paths(files).unwrap();
    // Internal flags may need to be recomputed on load.
    let saved = serde_json::to_vec(&parsed).unwrap();
    let restored: BcsComparisonSnapshot = serde_json::from_slice(&saved).unwrap();
    let info = comparison_snapshot_info(&restored).unwrap();
    assert_eq!((info.unit_count, info.personnel_count), (2, 1));
    let stats = snapshot(&restored.units, &schema().unwrap().locations).unwrap();
    assert_eq!(stats.authorized, 4);
    assert_eq!((stats.listed, stats.present), (1, present));
    let sender = &stats.units["рота а"];
    let receiver = &stats.units["рота б"];
    assert_eq!((sender.listed, sender.present), (0, 0));
    assert_eq!((receiver.listed, receiver.present), (1, present));
    assert_eq!(stats.absences["Відрядження"], 0);
    assert_eq!(stats.absences[SENT], 1);
    assert_eq!(stats.absences[ATTACHED], 1);
    assert_eq!(stats.locations[location], 1);
    assert_eq!(stats.locations.values().sum::<i64>(), 1);
    assert_eq!(stats.crews["Особового складу в екіпажах"], 0);
    let records = &stats.people[&person_key(NAME)];
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].unit_name, "Рота Б");
}

fn check_export(path: &Path, present: i64) {
    let mut archive = ZipArchive::new(File::open(path).unwrap()).unwrap();
    let rows = xlsx::read_bcs_sheet(&mut archive).unwrap();
    let named = rows
        .iter()
        .filter(|row| cell(row, 13).value == NAME)
        .collect::<Vec<_>>();
    assert_eq!(named.len(), 2);
    let sent = named.iter().filter(|row| cell(row, 15).value == SENT);
    assert_eq!(sent.count(), 1);
    let total = |col, label: &str| {
        let row = rows
            .iter()
            .rev()
            .find(|row| cell(row, col).value == label)
            .unwrap();
        cell(row, col + 1).value.parse::<i64>().unwrap()
    };
    assert_eq!(total(6, "По списку"), 1);
    assert_eq!(total(6, "В наявності"), present);
    assert_eq!(total(6, "Відрядження"), 0);
    assert_eq!(total(6, SENT), 1);
    assert_eq!(total(6, ATTACHED), 1);
    assert_eq!(total(9, "Екіпажів (ос-загально)"), 0);
    assert_eq!(total(12, "Загалом"), 1);

    let analytics = xlsx::read_sheet(&mut archive, "Аналітика").unwrap();
    for (unit, listed, here) in [("Рота А", 0, 0), ("Рота Б", 1, present)] {
        let row = analytics.iter().find(|r| cell(r, 0).value == unit).unwrap();
        assert_eq!(cell(row, 2).value, listed.to_string());
        assert_eq!(cell(row, 3).value, here.to_string());
    }
    let (_, assignments) = crate::bcs_locations::read_from_archive(&mut archive)
        .unwrap()
        .unwrap();
    assert_eq!(assignments.len(), 1);
    assert_eq!(assignments[&assignment_key(NAME)], "Рота Б");
    let housing = xlsx::read_sheet(&mut archive, "Локації").unwrap();
    assert_eq!(cell(&housing[0], 6).value, "1");
    assert_eq!(cell(&housing[0], 8).value, present.to_string());
}

#[test]
fn attachment_keeps_two_rows_and_counts_only_the_receiving_unit_in_either_order() {
    let dir = tempfile::tempdir().unwrap();
    for status in ["ВІДР", SENT] {
        for (location, present) in [("ПУ", 1), ("ЛІК", 0)] {
            let mut paths = [
                company(dir.path(), "Рота А", "crew", status),
                company(dir.path(), "Рота Б", "attached", location),
            ];
            for continuous in [false, true] {
                let preview = preview_files(&paths).unwrap();
                assert_eq!(preview.total_personnel, 1);
                for unit in &preview.units {
                    let receiver = i64::from(unit.unit_name == "Рота Б");
                    assert_eq!(unit.personnel_count as i64, receiver);
                    assert_eq!(unit.ranks.all.total(), receiver);
                    assert_eq!(unit.ranks.listed.total(), receiver);
                    assert_eq!(unit.ranks.present.total(), receiver * present);
                }
                check_history(&paths, location, present);
                let output = dir.path().join("summary.xlsx");
                let collection = parse_collection(&paths).unwrap();
                let codes = schema().unwrap().locations;
                let analytics = analytics_data(&collection, &codes).unwrap();
                assert_eq!(analytics.locations, [(location.into(), 1)]);
                let reasons = analytics.absence_reasons;
                assert!(reasons.contains(&(SENT.into(), 1)));
                assert!(!reasons.iter().any(|(label, _)| label == "Відрядження"));
                let name = Some("ТЕСТ");
                export_workbook_with_heading(&output, &collection, continuous, name).unwrap();
                check_export(&output, present);
                check_history(&[output], location, present);
                paths.reverse();
            }
        }
    }
}

#[test]
fn attachment_exception_rejects_unrelated_statuses_roles_and_ambiguous_assignments() {
    let dir = tempfile::tempdir().unwrap();
    let receiver = company(dir.path(), "Рота Б", "attached", "ПУ");
    let third = company(dir.path(), "Рота В", "attached", "ПУ");
    let duplicate = |paths: &[PathBuf]| {
        let error = preview_files(paths).unwrap_err();
        assert!(error.contains("Однакове ПІБ"), "{error}");
        assert!(!error.contains(NAME));
    };
    for status in ["ПУ", "ЛІК", "ВІДП", "НАВЧ"] {
        let other = company(dir.path(), "Рота А", "crew", status);
        duplicate(&[other, receiver.clone()]);
    }
    let sender = company(dir.path(), "Рота А", "crew", "ВІДР");
    duplicate(&[sender.clone(), receiver.clone(), third.clone()]);
    duplicate(&[third, receiver.clone(), sender.clone()]);
    for (kind, status) in [("crew", "ПУ"), ("crew", SENT), ("temporary", "ПУ")] {
        duplicate(&[sender.clone(), company(dir.path(), "Рота В", kind, status)]);
    }
    duplicate(&[company(dir.path(), "Рота А", "attached", "ВІДР"), receiver]);
}

#[test]
fn readiness_stays_after_status_in_both_summary_layouts_with_transfers() {
    let dir = tempfile::tempdir().unwrap();
    let paths = [
        company(dir.path(), "Рота А", "crew", "ВІДР"),
        company(dir.path(), "Рота Б", "attached", "ПУ"),
    ];
    let mut units = parse_collection(&paths).unwrap();
    let crew = units[0].rows.iter_mut().find(|r| row_is_crew(r)).unwrap();
    crew.readiness = "Не БГ".into();
    for continuous in [false, true] {
        let path = dir.path().join("summary.xlsx");
        export_workbook_with_heading(&path, &units, continuous, Some("ТЕСТ")).unwrap();
        let mut archive = ZipArchive::new(File::open(&path).unwrap()).unwrap();
        let rows = xlsx::read_bcs_sheet(&mut archive).unwrap();
        let header = rows.iter().find(|row| row.number == 4).unwrap();
        assert_eq!(cell(header, 9).value, "БГ");
        assert_eq!(cell(header, 10).value, "Назва БпАК");
        let sent = rows.iter().find(|row| cell(row, 16).value == SENT).unwrap();
        assert_eq!(cell(sent, 9).value, "Не БГ");
        assert_eq!(cell(sent, 14).value, NAME);
        let parsed = parse_file(&path).unwrap();
        assert!(parsed.rows.iter().any(|row| row.readiness == "Не БГ"));
        check_history(&[path], "ПУ", 1);
    }
}

#[test]
fn crew_members_keep_individual_origins_and_count_once_after_consolidation() {
    let dir = tempfile::tempdir().unwrap();
    let sender = company(dir.path(), "Рота А", "crew", "ВІДР");
    let host = dir.path().join("host.xlsx");
    let output = dir.path().join("summary.xlsx");
    for readiness in [None, Some("БГ")] {
        let request = json!({
            "unitName": "Рота Б", "reportDate":"01.01.2027", "structureType":"company",
            "authorizedStrength":5, "outputPath":host,
            "blocks":[
                {"id":"m","kind":"companyManagement","name":"Управління роти","slots":1},
                {"id":"c","kind":"crew","name":"Тест","status":"Працюючий",
                 "uavType":"ФПВ","crewActual":3,"slots":3,"readiness":readiness},
                {"id":"a","kind":"attached","name":ATTACHED,"slots":1}
            ],
            "people":[
                {"blockId":"m"},
                {"blockId":"c","rank":"солдат","fullName":NAME,"location":"ПУ",
                 "attachedFrom":"Рота А","note":"Примітка"},
                {"blockId":"c","rank":"солдат","fullName":"ШТАТНИЙ Тест","location":"ПУ",
                 "note":"Прикомандирований з Рота А"},
                {"blockId":"c","rank":"солдат","fullName":"ІНШИЙ Тест","location":"ЛІК",
                 "attachedFrom":"Рота В"},
                {"blockId":"a","rank":"солдат","fullName":"ОКРЕМИЙ Тест","location":"ПУ",
                 "attachedFrom":"Рота Г"}
            ]
        });
        crate::generator::export_filled(serde_json::from_value(request).unwrap()).unwrap();
        let unpaired = parse_file(&host).unwrap();
        let ranks = RankBreakdown::from_rows(&unpaired.rows);
        assert_eq!(
            (
                ranks.all.total(),
                ranks.listed.total(),
                ranks.present.total()
            ),
            (4, 1, 1)
        );

        let mut files = [sender.clone(), host.clone()];
        for continuous in [false, true] {
            let units = parse_collection(&files).unwrap();
            export_workbook_with_heading(&output, &units, continuous, Some("ТЕСТ")).unwrap();

            let mut archive = ZipArchive::new(File::open(&output).unwrap()).unwrap();
            let mut rows = xlsx::read_bcs_sheet(&mut archive).unwrap();
            normalize_bcs_columns(&mut rows);
            let header = rows.iter().find(|row| row.number == 4).unwrap();
            assert_eq!(
                cell(header, ATTACHED_FROM_COLUMN).value,
                ATTACHED_FROM_MARKER
            );
            let receiver = rows
                .iter()
                .find(|row| cell(row, ATTACHED_FROM_COLUMN).value == "Рота А")
                .unwrap();
            assert_eq!(cell(receiver, KIND_COLUMN).value, "crew");
            assert_eq!(cell(receiver, 13).value, NAME);
            assert_eq!(
                cell(receiver, 16).value,
                "Примітка\nПрикомандирований з Рота А"
            );
            let count = |column, label: &str| {
                let row = rows
                    .iter()
                    .rev()
                    .find(|row| cell(row, column).value == label)
                    .unwrap();
                cell(row, column + 1).value.parse::<i64>().unwrap()
            };
            assert_eq!(count(6, "По списку"), 2);
            assert_eq!(count(6, "В наявності"), 2);
            assert_eq!(count(6, SENT), 1);
            assert_eq!(count(6, ATTACHED), 3);
            assert_eq!(count(9, "Екіпажів (ос-загально)"), 3);
            assert_eq!(count(12, "Загалом"), 4);

            let history =
                snapshot_comparison_paths(vec![output.to_string_lossy().into_owned()]).unwrap();
            let mut restored: BcsComparisonSnapshot =
                serde_json::from_slice(&serde_json::to_vec(&history).unwrap()).unwrap();
            assert_eq!(
                comparison_snapshot_info(&restored).unwrap().personnel_count,
                4
            );
            let stats = snapshot(&restored.units, &schema().unwrap().locations).unwrap();
            assert_eq!((stats.listed, stats.present), (2, 2));
            assert_eq!(stats.units["рота а"].listed, 0);
            assert_eq!(stats.units["рота б"].listed, 2);
            assert_eq!(stats.absences[ATTACHED], 3);
            assert_eq!(stats.crews["Особового складу в екіпажах"], 3);
            let records = &stats.people[&person_key(NAME)];
            assert_eq!(records.len(), 1);
            assert_eq!(records[0].kind, "crew");
            assert_eq!(records[0].unit_name, "Рота Б");
            assert_eq!(records[0].notes, "Примітка\nПрикомандирований з Рота А");
            let member = restored.units[0]
                .rows
                .iter_mut()
                .find(|row| row.attached_from == "Рота А")
                .unwrap();
            member.is_external = false;
            assert!(validate_comparison_snapshot(&restored).is_err());
            files.reverse();
        }
    }
}

#[test]
fn summary_row_wraps_the_origin_separately_from_the_manual_note() {
    let widths = schema().unwrap().widths;
    let mut row = BcsRow {
        attached_from: "П".repeat(240),
        ..BcsRow::default()
    };
    row.notes = attachment_note("Перший рядок\nДругий рядок", &row.attached_from);
    let manual_lines = 2;
    let origin_lines = row
        .notes
        .lines()
        .last()
        .unwrap()
        .chars()
        .count()
        .div_ceil(28);
    assert!(row_height(&row, &widths) >= (manual_lines + origin_lines) * 18);
    row.notes = attachment_note(&"Н".repeat(2000), &row.attached_from);
    assert_eq!(row_height(&row, &widths), 409);
}

#[test]
fn summary_housing_only_allows_editing_the_receiving_unit_of_a_transfer() {
    let dir = tempfile::tempdir().unwrap();
    let paths = [
        company(dir.path(), "Рота А", "crew", "ВІДР"),
        company(dir.path(), "Рота Б", "attached", "ЛІК"),
    ];
    let preview = serde_json::to_value(preview_files(&paths).unwrap()).unwrap();
    let units = &preview["units"];
    assert_eq!(units[0]["housing"]["people"], json!([]));
    assert_eq!(
        units[1]["housing"]["people"],
        json!([{
            "id":assignment_key(NAME), "fullName":NAME, "status":"ЛІК", "housingLocation":"Рота Б"
        }])
    );
    let path = dir.path().join("summary.xlsx");
    let export = |index: usize| {
        export_request(serde_json::from_value(json!({
        "paths":paths, "unitOrder":[units[1]["id"],units[0]["id"]], "outputPath":path,
        "housing":{"locations":["Клен"],"changes":[
            {"unitId":units[index]["id"],"personId":assignment_key(NAME),"housingLocation":"Клен"}
        ]}
    })).unwrap())
    };
    assert!(export(0).is_err());
    assert!(!path.exists());
    export(1).unwrap();
    let mut archive = ZipArchive::new(File::open(&path).unwrap()).unwrap();
    let (_, links) = crate::bcs_locations::read_from_archive(&mut archive)
        .unwrap()
        .unwrap();
    assert_eq!(
        links,
        HashMap::from([(assignment_key(NAME), "Клен".into())])
    );
    let rows = xlsx::read_sheet(&mut archive, "Локації").unwrap();
    assert_eq!(cell(&rows[0], 6).value, "1");
    assert_eq!(cell(&rows[0], 8).value, "0");
}

#[test]
fn exclusion_on_either_half_of_an_attachment_keeps_both_rows_and_counts_neither() {
    let dir = tempfile::tempdir().unwrap();
    for exclude_sender in [false, true] {
        let paths = [
            company_with_exclusion(dir.path(), "Рота А", "crew", "ВІДР", exclude_sender),
            company_with_exclusion(dir.path(), "Рота Б", "attached", "ПУ", !exclude_sender),
        ];
        let preview = preview_files(&paths).unwrap();
        assert_eq!(preview.total_personnel, 0);
        for unit in &preview.units {
            assert_eq!(unit.ranks.all.total(), 0);
            assert_eq!(unit.excluded_count, usize::from(unit.unit_name == "Рота Б"));
            assert_eq!(
                serde_json::to_value(unit).unwrap()["housing"]["people"],
                json!([])
            );
        }
        let units = parse_collection(&paths).unwrap();
        let analytics = analytics_data(&units, &schema().unwrap().locations).unwrap();
        assert!(analytics.absence_reasons.is_empty());
        assert!(analytics.locations.is_empty());
        assert_eq!(analytics.crew_types, [("ФПВ".into(), 1)]);
        let output = dir.path().join("summary.xlsx");
        for continuous in [true, false] {
            export_workbook_with_heading(&output, &units, continuous, Some("ТЕСТ")).unwrap();
            let parsed = parse_file(&output).unwrap();
            let names: Vec<_> = parsed.rows.iter().filter(|r| r.full_name == NAME).collect();
            assert_eq!(names.len(), 2);
            assert!(names.iter().all(|r| r.exclude_from_counts));
            let history =
                snapshot_comparison_paths(vec![output.to_string_lossy().into_owned()]).unwrap();
            let history = serde_json::from_slice::<BcsComparisonSnapshot>(
                &serde_json::to_vec(&history).unwrap(),
            )
            .unwrap();
            let info = comparison_snapshot_info(&history).unwrap();
            assert_eq!(info.personnel_count, 0);
            let stats = snapshot(&history.units, &schema().unwrap().locations).unwrap();
            assert_eq!((stats.authorized, stats.listed, stats.present), (4, 0, 0));
            assert_eq!(stats.absences[SENT], 0);
            assert_eq!(stats.absences[ATTACHED], 0);
            assert!(stats.locations.is_empty());
            assert_eq!(stats.crews["Особового складу в екіпажах"], 0);
            let mut archive = ZipArchive::new(File::open(&output).unwrap()).unwrap();
            let (_, links) = crate::bcs_locations::read_from_archive(&mut archive)
                .unwrap()
                .unwrap();
            assert!(links.is_empty());
        }
    }
}
