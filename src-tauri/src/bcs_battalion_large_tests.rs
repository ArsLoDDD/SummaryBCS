//! End-to-end arithmetic checks. The expected figures are fixed, independently
//! counted from the synthetic schedule below, not computed by the XLSX reader,
//! the generator, the comparison engine or the summary under test.
use super::*;
use serde_json::json;

// ID, displayed name, listed, present. Companies at offsets 3 and 4 arrive separately.
const UNITS: [(&str, &str, i64, i64); 12] = [
    ("management", "Управління батальйону", 175, 57),
    ("staff", "Штаб", 178, 55),
    ("control", "Пункт управління", 181, 61),
    ("company1", "1 РУБАК", 192, 60),
    ("company2", "2 РУБАК", 195, 62),
    ("company3", "3 РУБАК", 189, 62),
    ("guard", "Взвод охорони", 192, 61),
    ("isv", "ІСВ", 195, 61),
    ("vz", "ВЗ", 198, 65),
    ("vtz", "ВТЗ", 201, 65),
    ("vmz", "ВМЗ", 204, 65),
    ("medical", "Медпункт", 207, 66),
];
const LOCATIONS: [&str; 12] = [
    "ПУ",
    "ШТАБ",
    "УПР",
    "ЗАБ",
    "ВІДП",
    "ЛІК",
    "ВЛК",
    "НАВЧ",
    "ВІДР",
    "Відкомандировані",
    "СЗЧ",
    "ПТЗ Новостав",
];
const ALL_LOCATIONS: [i64; 12] = [206, 204, 208, 209, 203, 206, 209, 205, 205, 208, 205, 209];
const PARENT_UNITS: [usize; 10] = [0, 1, 2, 5, 6, 7, 8, 9, 10, 11];

fn write_roster(path: &Path, unit_indices: &[usize], strength: i64, names: &mut [Vec<String>]) {
    let battalion = unit_indices.len() > 1;
    let mut blocks = Vec::new();
    let mut people = Vec::new();
    for &unit in unit_indices {
        let first = if battalion {
            "independent"
        } else {
            "companyManagement"
        };
        // A deliberate manual order: independent before department. In an
        // ordinary company the mandatory management block remains first.
        let sections = [
            (first, 80 + unit),
            ("department", 95 + 2 * unit),
            ("attached", 8),
            ("operationalSubordination", 4),
            ("temporary", 7),
            ("temporaryActing", 4),
        ];
        for (index, (kind, slots)) in sections.into_iter().enumerate() {
            let id = format!("u{unit}-b{index}");
            let mut block = json!({"id":id, "kind":kind, "slots":slots, "name":format!("Група {unit}-{index}")});
            if battalion {
                block["battalionUnit"] = json!(UNITS[unit].0);
                block["battalionStrength"] = json!(0);
            }
            blocks.push(block);
            for slot in 0..slots {
                // 97 vacancies, some at the very end of a merged group.
                if battalion && slot % 23 == 7 {
                    people.push(json!({"blockId":id}));
                    continue;
                }
                // Deliberately descending to catch unwanted sorting on save.
                let name = format!("ОСОБА-{unit}-{index}-{:03}", slots - slot);
                let location = LOCATIONS[(unit * 3 + index * 7 + slot) % LOCATIONS.len()];
                let position = match (index, slot % 2) {
                    (4, 0) => "ТВО посади",
                    (4, _) => "ТВОЇ",
                    _ => "Посада",
                };
                let rank = match (slot + 3 * unit + 7 * index) % 17 {
                    0..=7 => "ст. сол.",
                    8..=12 => "головний майстер-сержант",
                    13..=15 => "капітан медичної служби",
                    _ => "невідомо",
                };
                people.push(json!({"blockId":id, "fullName":name, "rank":rank, "location":location, "position":position}));
                names[unit].push(name);
            }
        }
    }
    crate::generator::export_filled(
        serde_json::from_value(json!({
            "unitName": if battalion { "Зразок" } else { UNITS[unit_indices[0]].1 },
            "structureType": if battalion { "battalion" } else { "company" },
            "reportDate":"14.12.2026", "authorizedStrength":strength,
            "outputPath":path, "blocks":blocks, "people":people,
        }))
        .unwrap(),
    )
    .unwrap();
}

fn numeric(rows: &[SheetRow], column: usize, label: &str) -> i64 {
    let mut matching = rows.iter().filter(|row| cell(row, column).value == label);
    let row = matching.next().unwrap_or_else(|| panic!("missing {label}"));
    assert!(matching.next().is_none(), "duplicate {label}");
    cell(row, column + 1)
        .value
        .parse()
        .unwrap_or_else(|_| panic!("no value for {label}"))
}

fn verify_main(rows: &[SheetRow], column: usize, totals: [i64; 13], locations: [i64; 12]) {
    let labels = [
        "По штату",
        "По списку",
        "В наявності",
        "Відпустка",
        "Шпиталь",
        "Відрядження",
        "Відкомандировані",
        "Прикомандировані",
        "Оперативне підпорядкування",
        "ПТЗ Новостав",
        "СЗЧ",
        "Тимчасово прибулі",
        "Тимчасово прибулі з ТВО",
    ];
    for (label, expected) in labels.into_iter().zip(totals) {
        assert_eq!(numeric(rows, column, label), expected, "{label}");
    }
    // The location table includes external personnel, the absence counts above do not.
    for (label, expected) in LOCATIONS.into_iter().zip(locations) {
        assert_eq!(numeric(rows, 12, label), expected, "{label}");
    }
    assert_eq!(numeric(rows, 12, "Не вказано / інше"), 0);
    assert_eq!(numeric(rows, 12, "Загалом"), locations.iter().sum::<i64>());
}

fn verify_analytics(rows: &[SheetRow], order: &[usize]) {
    assert_eq!(numeric(rows, 0, "Загальний штат"), 2840);
    let start = rows
        .iter()
        .position(|row| cell(row, 1).value == "Особовий склад за званнями")
        .unwrap()
        + 2;
    for (i, expected) in [
        [1164, 726, 439, 148, 2477],
        [1084, 679, 407, 137, 2307],
        [348, 221, 121, 50, 740],
    ]
    .iter()
    .enumerate()
    {
        let row = &rows[start + i];
        for (column, count) in expected.iter().enumerate() {
            assert_eq!(cell(row, column + 2).value, count.to_string());
        }
    }
    for (offset, &unit) in order.iter().enumerate() {
        let row = rows.iter().find(|row| row.number == offset + 6).unwrap();
        let (_, name, listed, present) = UNITS[unit];
        let first = start + 3 * (offset + 1);
        assert_eq!(cell(&rows[first], 0).value, name);
        for (scope, count) in [(1, listed), (2, present)] {
            let by_rank = &rows[first + scope];
            assert_eq!(cell(by_rank, 6).value, count.to_string());
            assert_eq!(
                (2..6)
                    .map(|i| cell(by_rank, i).value.parse::<i64>().unwrap())
                    .sum::<i64>(),
                count
            );
        }
        assert_eq!(cell(row, 0).value, name);
        assert_eq!(cell(row, 2).value, listed.to_string());
        assert_eq!(cell(row, 3).value, present.to_string());
        let percent = cell(row, 6).value.parse::<f64>().unwrap();
        assert!((percent - 100.0 * present as f64 / listed as f64).abs() <= 0.051);
        if let Some(staff) = match unit {
            3 => Some(234),
            4 => Some(241),
            _ => None,
        } {
            assert_eq!(cell(row, 1).value, staff.to_string());
            assert_eq!(cell(row, 5).value, (staff - listed).to_string());
        }
    }
    for (label, count) in LOCATIONS.into_iter().zip(ALL_LOCATIONS) {
        assert_eq!(numeric(rows, 17, label), count);
    }
    for (label, count) in [
        ("Відпустка", 182),
        ("Лікування", 182),
        ("ВЛК", 187),
        ("Навчання", 184),
        ("Відрядження", 181),
        ("Відкомандировані", 186),
        ("СЗЧ", 184),
        ("ПТЗ Новостав", 185),
    ] {
        assert_eq!(numeric(rows, 8, label), count);
    }
}

#[test]
fn large_battalion_2477_people_97_vacancies_12_units_one_authoritative_strength() {
    let dir = tempfile::tempdir().unwrap();
    let battalion = dir.path().join("battalion.xlsx");
    let one = dir.path().join("one.xlsx");
    let two = dir.path().join("two.xlsx");
    let mut names = vec![Vec::new(); UNITS.len()];
    write_roster(&battalion, &PARENT_UNITS, 2840, &mut names);
    write_roster(&one, &[3], 234, &mut names);
    write_roster(&two, &[4], 241, &mut names);
    let mut archive = ZipArchive::new(File::open(&battalion).unwrap()).unwrap();
    let rows = xlsx::read_bcs_sheet(&mut archive).unwrap();
    verify_main(
        &rows,
        5,
        [
            2840, 1920, 618, 151, 307, 302, 155, 70, 40, 154, 153, 110, 80,
        ],
        [172, 170, 174, 176, 168, 171, 173, 169, 170, 172, 171, 174],
    );
    let banners = rows
        .iter()
        .filter(|row| cell(row, 26).value == crate::bcs_rules::BATTALION_HEADING_MARKER)
        .map(|row| cell(row, 0).value.as_str())
        .collect::<Vec<_>>();
    assert_eq!(banners, PARENT_UNITS.map(|i| UNITS[i].1));
    let reopened =
        crate::editor_import::import_bcs_editor(battalion.to_string_lossy().into_owned()).unwrap();
    let data = serde_json::to_value(reopened).unwrap();
    assert_eq!(data["authorizedStrength"], 2840);
    assert_eq!(data["battalionTotal"], true);
    assert_eq!(data["blocks"].as_array().unwrap().len(), 60);
    let slots = data["peopleBySlot"].as_object().unwrap();
    assert_eq!(slots.len(), 2157);
    assert_eq!(slots.values().filter(|p| p["fullName"] != "").count(), 2060);

    let paths = vec![two, battalion, one];
    let preview = preview_files(&paths).unwrap();
    assert_eq!(preview.battalion_strength, Some(2840));
    assert_eq!(preview.battalion_name.as_deref(), Some("Зразок"));
    for (unit, (_, _, listed, present)) in preview.units.iter().zip(UNITS) {
        assert_eq!(unit.ranks.all.total() as usize, unit.personnel_count);
        assert_eq!(unit.ranks.listed.total(), listed);
        assert_eq!(unit.ranks.present.total(), present);
    }
    assert_eq!((preview.total_rows, preview.total_personnel), (2574, 2477));
    assert_eq!(
        preview
            .units
            .iter()
            .map(|u| u.unit_name.as_str())
            .collect::<Vec<_>>(),
        UNITS.map(|u| u.1)
    );

    // Reorder both external files and subunits from the same physical file.
    let order: [usize; 12] = [4, 11, 2, 3, 0, 6, 5, 7, 9, 8, 1, 10];
    let ids = order.map(|i| &preview.units[i].id);
    for (continuous, manual) in [(false, None), (true, Some(12345))] {
        let path = dir.path().join(format!("summary-{continuous}.xlsx"));
        export_request(
            serde_json::from_value(json!({
                "paths":paths,"unitOrder":ids,"outputPath":path,"continuous":continuous,
                "battalionName":"Зразок","authorizedStrength":manual,
            }))
            .unwrap(),
        )
        .unwrap();
        let mut archive = ZipArchive::new(File::open(&path).unwrap()).unwrap();
        let rows = xlsx::read_bcs_sheet(&mut archive).unwrap();
        // 2,211 regular + 96 acting. 1,471 regular absences. Never 2840+234+241.
        verify_main(
            &rows,
            6,
            [
                2840, 2307, 740, 182, 369, 365, 186, 86, 48, 185, 184, 132, 96,
            ],
            ALL_LOCATIONS,
        );
        let headings = rows
            .iter()
            .filter(|row| cell(row, 20).value == "unitHeader")
            .map(|row| cell(row, 0).value.as_str())
            .collect::<Vec<_>>();
        assert_eq!(
            rows.iter()
                .filter(|row| cell(row, 20).value == "summaryHeader")
                .count(),
            usize::from(continuous)
        );
        if continuous {
            assert!(headings.is_empty());
        } else {
            assert_eq!(headings, order.map(|i| UNITS[i].1));
        }
        verify_analytics(
            &xlsx::read_sheet(&mut archive, "Аналітика").unwrap(),
            &order,
        );
        let editor =
            crate::editor_import::import_bcs_editor(path.to_string_lossy().into_owned()).unwrap();
        let data = serde_json::to_value(editor).unwrap();
        assert_eq!(data["unitName"], "Зразок");
        assert_eq!(data["reportDate"], "2026-12-14");
        assert_eq!(data["structureType"], "battalion");
        assert_eq!(data["battalionTotal"], true);
        assert_eq!(data["authorizedStrength"], 2840);
        let sources = data["summaryUnits"].as_array().unwrap();
        assert_eq!(sources.len(), order.len());
        let blocks = data["blocks"].as_array().unwrap();
        assert_eq!(blocks.len(), 72);
        let slots = data["peopleBySlot"].as_object().unwrap();
        assert_eq!(slots.len(), 2574);
        assert_eq!(slots.values().filter(|p| p["fullName"] != "").count(), 2477);
        let mut all_ids = BTreeSet::new();
        for (source, unit) in sources.iter().zip(order) {
            let (parent, name, _, _) = UNITS[unit];
            assert_eq!(source["name"], name);
            assert_eq!(source["battalionUnit"], parent);
            let ids = source["blockIds"].as_array().unwrap();
            assert_eq!(ids.len(), 6);
            let mut people = Vec::new();
            for id in ids {
                assert!(all_ids.insert(id.as_str().unwrap()));
                let block = blocks.iter().find(|block| block["id"] == *id).unwrap();
                assert_eq!(block["battalionUnit"], parent);
                let expected = match unit {
                    3 => 234,
                    4 => 241,
                    _ => 0,
                };
                assert_eq!(block["battalionStrength"], expected);
                for slot in 0..block["slots"].as_u64().unwrap() {
                    let person = &slots[&format!("{}:{slot}", id.as_str().unwrap())];
                    assert_eq!(person["blockId"], *id);
                    if person["fullName"] != "" {
                        people.push(person["fullName"].as_str().unwrap());
                    }
                }
            }
            assert_eq!(people, names[unit]);
        }
        let parsed = parse_file(&path).unwrap();
        let actual = parsed
            .rows
            .iter()
            .map(|row| row.full_name.as_str())
            .filter(|name| !name.is_empty());
        assert!(
            actual.eq(order
                .iter()
                .flat_map(|&i| names[i].iter().map(String::as_str))),
            "lost, repeated or shuffled record"
        );
        let totals = snapshot(&[parsed], &schema().unwrap().locations).unwrap();
        assert_eq!(
            (
                totals.authorized,
                totals.listed,
                totals.present,
                totals.total_personnel
            ),
            (2840, 2307, 740, 2477)
        );
    }
}
