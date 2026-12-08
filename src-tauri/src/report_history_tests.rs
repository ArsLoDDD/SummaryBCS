use super::*;
use std::{cell::RefCell, collections::HashMap, path::Path};

fn document(date: &str, commander: &str) -> crew_register::CrewDocument {
    serde_json::from_value(serde_json::json!({
        "version": 1, "reportDate": date, "unitName": "Тестовий підрозділ",
        "rows": [{ "id": "crew-1", "unit": "Тестовий підрозділ", "aircraft": "Борт 001",
            "crew": "Екіпаж А", "commander": commander, "members": "ТЕСТОВИЙ Іван" }]
    }))
    .unwrap()
}

fn exported(directory: &Path, date: &str, commander: &str) -> String {
    let path = directory.join(format!("crew-{date}.xlsx"));
    crew_register::export_document(
        serde_json::from_value(serde_json::json!({
            "document": document(date, commander), "outputPath": path.to_string_lossy()
        }))
        .unwrap(),
    )
    .unwrap()
}

#[test]
fn last_compared_content_survives_deleted_sources_and_only_updates_after_success() {
    let directory = tempfile::tempdir().unwrap();
    let older = exported(directory.path(), "2026-12-08", "Командир А");
    let newer = exported(directory.path(), "2026-12-09", "Командир Б");
    let latest = exported(directory.path(), "2026-12-10", "Командир В");
    let store = RefCell::new(HashMap::<ReportKind, String>::new());
    let run = |before: Vec<String>, after: Vec<String>| {
        compare_with_store(
            HistoryRequest {
                kind: ReportKind::CrewRegister,
                before_paths: before,
                after_paths: after,
            },
            |kind| Ok(store.borrow().get(&kind).cloned()),
            |kind, payload| {
                store.borrow_mut().insert(kind, payload);
                Ok(())
            },
        )
    };
    assert!(run(vec![], vec![newer.clone()])
        .unwrap_err()
        .contains("ще не збережено"));
    assert!(store.borrow().is_empty());
    let first = run(vec![older.clone()], vec![newer.clone()]).unwrap();
    assert_eq!(first.result["changed"].as_array().unwrap().len(), 1);
    assert_eq!(first.baseline.date, "2026-12-09");
    std::fs::remove_file(older).unwrap();
    std::fs::remove_file(newer).unwrap();
    let second = run(vec![], vec![latest.clone()]).unwrap();
    assert_eq!(second.result["beforeDate"], "2026-12-09");
    assert_eq!(second.result["afterDate"], "2026-12-10");
    let preserved = store.borrow().clone();
    assert!(run(
        vec![],
        vec![directory
            .path()
            .join("missing.xlsx")
            .to_string_lossy()
            .into_owned()]
    )
    .is_err());
    assert_eq!(*store.borrow(), preserved);
    let payload = store
        .borrow()
        .get(&ReportKind::CrewRegister)
        .unwrap()
        .clone();
    assert!(decode(ReportKind::Bcs, &payload).is_err());
    assert_eq!(
        decode(ReportKind::CrewRegister, &payload)
            .unwrap()
            .info()
            .unwrap()
            .date,
        "2026-12-10"
    );
}

#[test]
fn corrupt_or_unknown_history_is_not_silently_accepted() {
    for raw in ["{}", "null", "{broken", "{\"version\":99,\"snapshot\":{}}"] {
        assert!(decode(ReportKind::CrewRegister, raw).is_err());
    }
    let saved = encode(Snapshot::CrewRegister(document("2026-12-08", "Командир А"))).unwrap();
    let mut corrupted: serde_json::Value = serde_json::from_str(&saved).unwrap();
    corrupted["version"] = serde_json::json!(2);
    assert!(decode(ReportKind::CrewRegister, &corrupted.to_string()).is_err());
    corrupted["version"] = serde_json::json!(1);
    corrupted["snapshot"]["document"]["reportDate"] = serde_json::json!("2026-02-30");
    assert!(decode(ReportKind::CrewRegister, &corrupted.to_string()).is_err());
}

#[test]
fn failed_persistence_does_not_report_a_successful_comparison() {
    let directory = tempfile::tempdir().unwrap();
    let before = exported(directory.path(), "2026-12-08", "Командир А");
    let after = exported(directory.path(), "2026-12-09", "Командир Б");
    let error = compare_with_store(
        HistoryRequest {
            kind: ReportKind::CrewRegister,
            before_paths: vec![before],
            after_paths: vec![after],
        },
        |_| Ok(None),
        |_, _| Err("Disk unavailable".into()),
    )
    .unwrap_err();
    assert_eq!(error, "Disk unavailable");
}
