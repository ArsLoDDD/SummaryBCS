use super::*;
use serde_json::json;

const CREATED: &str = "2026-12-09T10:00:00.123Z";
fn value(label: &str, variant: &str) -> serde_json::Value {
    json!({"version":1,"label":format!("{label}-{variant}"),"unicode":"УМОВНІ ДАНІ 001"})
}
fn package(label: &str) -> String {
    serde_json::to_string(&PortableBundle {
        format: FORMAT.into(),
        version: 1,
        created_at: CREATED.into(),
        app_version: "0.1.11".into(),
        workspaces: VARIANTS
            .iter()
            .map(|variant| ((*variant).into(), Some(value(label, variant))))
            .collect(),
    })
    .unwrap()
}
fn seed(directory: &Path, label: &str) {
    for variant in VARIANTS {
        save_to_directory(directory, variant, &value(label, variant).to_string()).unwrap();
    }
}
fn raw_drafts(directory: &Path) -> Vec<Option<Vec<u8>>> {
    VARIANTS
        .iter()
        .map(|variant| read_optional(&draft_path(directory, variant), MAX_STORED_SIZE).unwrap())
        .collect()
}
fn no_pending(directory: &Path) {
    assert!(!directory.join(JOURNAL_NAME).exists());
    assert!(!fs::read_dir(directory).unwrap().any(|entry| entry
        .unwrap()
        .path()
        .extension()
        .is_some_and(|value| value == "stage")));
}
fn interrupted_import(directory: &Path, payload: &str, count: usize) -> ImportJournal {
    let payloads = parse_bundle(payload).unwrap();
    let _lock = DRAFT_ACCESS.lock().unwrap();
    let _profile = profile_lock(directory).unwrap();
    let journal = prepare_import(directory, &payloads).unwrap();
    write_private(
        &directory.join(JOURNAL_NAME),
        &serde_json::to_vec(&journal).unwrap(),
    )
    .unwrap();
    sync_directory(directory).unwrap();
    for variant in VARIANTS.iter().take(count) {
        publish_entry(directory, &journal, variant, payloads[*variant].is_some()).unwrap();
    }
    journal
}

#[test]
fn export_import_all_four_sections_uses_destination_key_and_keeps_exact_original_backups() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    seed(source.path(), "SOURCE");
    seed(target.path(), "DESTINATION");
    let before = raw_drafts(target.path());
    let key = fs::read(target.path().join(".bcs-draft.key")).unwrap();
    let payload = export_from_directory(source.path(), CREATED.into()).unwrap();
    let exported: serde_json::Value = serde_json::from_str(&payload).unwrap();
    assert_eq!(exported["format"], FORMAT);
    assert_eq!(exported["createdAt"], CREATED);
    assert_eq!(exported["workspaces"].as_object().unwrap().len(), 4);
    assert!(!payload.contains(".bcs-draft.key"));
    let imported = import_to_directory(target.path(), &payload, |_| Ok(())).unwrap();
    assert_eq!(imported.backup_paths.len(), 4);
    for (index, variant) in VARIANTS.iter().enumerate() {
        let actual: serde_json::Value = serde_json::from_str(
            &load_from_directory(target.path(), variant)
                .unwrap()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(actual, value("SOURCE", variant));
        let backup = imported
            .backup_paths
            .iter()
            .find(|path| {
                Path::new(path)
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with(&format!("workspace-{variant}-import-"))
            })
            .unwrap();
        assert_eq!(
            fs::read(backup).unwrap(),
            before[index].as_ref().unwrap().as_slice()
        );
    }
    assert_eq!(fs::read(target.path().join(".bcs-draft.key")).unwrap(), key);
    assert_ne!(fs::read(source.path().join(".bcs-draft.key")).unwrap(), key);
    no_pending(target.path());
}

#[test]
fn explicit_null_removes_only_its_target_variants_after_backing_up_and_keeps_unrelated_drafts() {
    let directory = tempfile::tempdir().unwrap();
    seed(directory.path(), "OLD");
    save_to_directory(directory.path(), "template", "{\"untouched\":true}").unwrap();
    let unrelated = fs::read(draft_path(directory.path(), "template")).unwrap();
    let mut payload: serde_json::Value = serde_json::from_str(&package("NEW")).unwrap();
    for variant in VARIANTS.iter().skip(1) {
        payload["workspaces"][variant] = serde_json::Value::Null;
    }
    let result = import_to_directory(directory.path(), &payload.to_string(), |_| Ok(())).unwrap();
    assert_eq!(result.backup_paths.len(), 4);
    for variant in VARIANTS.iter().skip(1) {
        assert_eq!(
            load_from_directory(directory.path(), variant).unwrap(),
            None
        );
    }
    assert_eq!(
        fs::read(draft_path(directory.path(), "template")).unwrap(),
        unrelated
    );
    no_pending(directory.path());
}

#[test]
fn caught_mid_publish_failure_restores_existing_bytes_and_original_absence() {
    let directory = tempfile::tempdir().unwrap();
    seed(directory.path(), "OLD");
    fs::remove_file(draft_path(directory.path(), "payments-editor")).unwrap();
    let before = raw_drafts(directory.path());
    let mut payload: serde_json::Value = serde_json::from_str(&package("NEW")).unwrap();
    payload["workspaces"]["pbd-editor"] = serde_json::Value::Null;
    let error = import_to_directory(directory.path(), &payload.to_string(), |index| {
        if index == 3 {
            Err("Injected disk failure".into())
        } else {
            Ok(())
        }
    })
    .unwrap_err();
    assert!(error.contains("повністю відновлено"));
    assert_eq!(raw_drafts(directory.path()), before);
    no_pending(directory.path());
}

#[test]
fn next_load_recovers_a_crash_between_publish_and_null_removal() {
    let directory = tempfile::tempdir().unwrap();
    seed(directory.path(), "OLD");
    fs::remove_file(draft_path(directory.path(), "payments-editor")).unwrap();
    let before = raw_drafts(directory.path());
    let mut payload: serde_json::Value = serde_json::from_str(&package("NEW")).unwrap();
    payload["workspaces"]["pbd-editor"] = serde_json::Value::Null;
    interrupted_import(directory.path(), &payload.to_string(), 3);
    assert_ne!(raw_drafts(directory.path()), before);
    assert!(load_from_directory(directory.path(), "editor")
        .unwrap()
        .unwrap()
        .contains("OLD-editor"));
    assert_eq!(raw_drafts(directory.path()), before);
    no_pending(directory.path());
}

#[test]
fn profile_lock_blocks_a_second_handle_and_active_journal_recovery_until_release() {
    let directory = tempfile::tempdir().unwrap();
    seed(directory.path(), "OLD");
    let original = raw_drafts(directory.path());
    interrupted_import(directory.path(), &package("NEW"), 2);
    let profile = profile_lock(directory.path()).unwrap();
    assert!(profile_lock(directory.path())
        .unwrap_err()
        .contains("іншою копією"));
    let active = raw_drafts(directory.path());
    assert!(load_from_directory(directory.path(), "editor")
        .unwrap_err()
        .contains("іншою копією"));
    assert!(save_to_directory(directory.path(), "editor", "{}").is_err());
    assert!(backup_to_directory(directory.path(), "editor").is_err());
    assert!(export_from_directory(directory.path(), CREATED.into()).is_err());
    assert!(import_to_directory(directory.path(), &package("OTHER"), |_| Ok(())).is_err());
    assert_eq!(raw_drafts(directory.path()), active);
    assert!(directory.path().join(JOURNAL_NAME).exists());
    drop(profile);
    assert!(load_from_directory(directory.path(), "editor")
        .unwrap()
        .unwrap()
        .contains("OLD-editor"));
    assert_eq!(raw_drafts(directory.path()), original);
    no_pending(directory.path());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(directory.path().join(PROFILE_LOCK_FILE))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
    }
}

#[cfg(unix)]
#[test]
fn profile_lock_rejects_a_redirected_lock_file_without_touching_the_target() {
    let directory = tempfile::tempdir().unwrap();
    let target = directory.path().join("original");
    fs::write(&target, b"must remain intact").unwrap();
    std::os::unix::fs::symlink(&target, directory.path().join(PROFILE_LOCK_FILE)).unwrap();
    assert!(profile_lock(directory.path()).is_err());
    assert_eq!(fs::read(target).unwrap(), b"must remain intact");
}

#[test]
fn next_save_recovers_all_sections_before_applying_the_new_save() {
    let directory = tempfile::tempdir().unwrap();
    seed(directory.path(), "OLD");
    let before = raw_drafts(directory.path());
    interrupted_import(directory.path(), &package("NEW"), 2);
    save_to_directory(
        directory.path(),
        "editor",
        "{\"version\":1,\"afterRecovery\":true}",
    )
    .unwrap();
    assert!(load_from_directory(directory.path(), "editor")
        .unwrap()
        .unwrap()
        .contains("afterRecovery"));
    assert_eq!(&raw_drafts(directory.path())[1..], &before[1..]);
    no_pending(directory.path());
}

#[test]
fn recovery_can_be_repeated_after_a_second_interruption_and_backups_remain_intact() {
    let directory = tempfile::tempdir().unwrap();
    seed(directory.path(), "OLD");
    let before = raw_drafts(directory.path());
    let journal = interrupted_import(directory.path(), &package("NEW"), 4);
    write_private(
        &draft_path(directory.path(), "editor"),
        before[0].as_ref().unwrap(),
    )
    .unwrap();
    assert!(load_from_directory(directory.path(), "payments-editor")
        .unwrap()
        .unwrap()
        .contains("OLD-payments-editor"));
    assert_eq!(raw_drafts(directory.path()), before);
    for variant in VARIANTS {
        assert!(backup_path(directory.path(), &journal.transaction, variant).exists());
    }
    no_pending(directory.path());
}

#[test]
fn corrupted_recovery_backup_blocks_every_write_without_partially_restoring_destinations() {
    let directory = tempfile::tempdir().unwrap();
    seed(directory.path(), "OLD");
    let journal = interrupted_import(directory.path(), &package("NEW"), 2);
    fs::write(
        backup_path(directory.path(), &journal.transaction, "payments-editor"),
        b"corrupted",
    )
    .unwrap();
    let before = raw_drafts(directory.path());
    assert!(load_from_directory(directory.path(), "editor")
        .unwrap_err()
        .contains("копія"));
    assert!(save_to_directory(directory.path(), "editor", "{}").is_err());
    assert_eq!(raw_drafts(directory.path()), before);
    assert!(directory.path().join(JOURNAL_NAME).exists());
}

#[test]
fn invalid_or_oversized_bundle_rejects_before_backup_or_mutation() {
    let directory = tempfile::tempdir().unwrap();
    seed(directory.path(), "OLD");
    let before = raw_drafts(directory.path());
    let source: serde_json::Value = serde_json::from_str(&package("NEW")).unwrap();
    let mut invalid = Vec::new();
    for (field, value) in [
        ("format", json!("wrong")),
        ("version", json!(2)),
        ("createdAt", json!("2026-02-30T10:00:00.000Z")),
        ("appVersion", json!("")),
    ] {
        let mut payload = source.clone();
        payload[field] = value;
        invalid.push(payload);
    }
    let mut missing = source.clone();
    missing["workspaces"]
        .as_object_mut()
        .unwrap()
        .remove("payments-editor");
    invalid.push(missing);
    let mut extra = source.clone();
    extra["workspaces"]["unknown"] = json!({});
    invalid.push(extra);
    let mut absent = source.clone();
    absent["workspaces"]["editor"] = serde_json::Value::Null;
    invalid.push(absent);
    let mut scalar = source.clone();
    scalar["workspaces"]["pbd-editor"] = json!(12);
    invalid.push(scalar);
    let mut large = source.clone();
    large["workspaces"]["editor"]["large"] = json!("x".repeat(MAX_DRAFT_SIZE));
    invalid.push(large);
    for payload in invalid {
        assert!(import_to_directory(directory.path(), &payload.to_string(), |_| Ok(())).is_err());
    }
    assert_eq!(raw_drafts(directory.path()), before);
    assert!(!fs::read_dir(directory.path()).unwrap().any(|entry| entry
        .unwrap()
        .path()
        .extension()
        .is_some_and(|extension| extension == "bcsbackup")));
}

#[test]
fn export_reports_corrupt_sections_instead_of_turning_them_into_null() {
    let directory = tempfile::tempdir().unwrap();
    seed(directory.path(), "OLD");
    fs::write(
        draft_path(directory.path(), "pbd-editor"),
        b"corrupted data",
    )
    .unwrap();
    let before = raw_drafts(directory.path());
    assert!(export_from_directory(directory.path(), CREATED.into()).is_err());
    assert_eq!(raw_drafts(directory.path()), before);
}

#[test]
fn exported_absence_is_null_and_an_editor_workspace_is_required() {
    let directory = tempfile::tempdir().unwrap();
    assert!(export_from_directory(directory.path(), CREATED.into()).is_err());
    save_to_directory(directory.path(), "editor", "{\"version\":1}").unwrap();
    let exported: serde_json::Value =
        serde_json::from_str(&export_from_directory(directory.path(), CREATED.into()).unwrap())
            .unwrap();
    assert!(exported["workspaces"]["pbd-editor"].is_null());
    assert!(exported["workspaces"]["payments-editor"].is_null());
    assert!(exported["workspaces"]["crew-register-editor"].is_null());
}

#[test]
fn canonical_timestamps_validate_leap_days_and_boundaries() {
    for timestamp in [
        CREATED,
        "2024-02-29T23:59:59.999Z",
        "2000-01-01T00:00:00.000Z",
    ] {
        assert!(canonical_timestamp(timestamp));
    }
    for timestamp in [
        "2026-02-29T00:00:00.000Z",
        "2026-00-01T00:00:00.000Z",
        "2026-12-09T24:00:00.000Z",
        "2026-12-09T00:60:00.000Z",
        "2026-12-09",
        "2026-12-09T00:00:00+03:00",
    ] {
        assert!(!canonical_timestamp(timestamp));
    }
}

#[test]
fn portable_paths_reject_app_data_resources_wrong_extensions_and_missing_parents() {
    let directory = tempfile::tempdir().unwrap();
    let protected = directory.path().join("private");
    fs::create_dir(&protected).unwrap();
    let roots = [protected.clone()];
    let allowed = directory.path().join("Збір даних.JSON");
    assert_eq!(
        portable_path(&allowed.to_string_lossy(), &roots).unwrap(),
        fs::canonicalize(directory.path())
            .unwrap()
            .join("Збір даних.JSON")
    );
    for path in [
        protected.join("secret.json"),
        directory.path().join("wrong.xlsx"),
        directory.path().join("missing").join("out.json"),
        directory.path().join("private").join("..").join("out.json"),
    ] {
        assert!(portable_path(&path.to_string_lossy(), &roots).is_err());
    }
    assert!(portable_path("relative.json", &roots).is_err());
    let folder = directory.path().join("folder.json");
    fs::create_dir(&folder).unwrap();
    assert!(portable_path(&folder.to_string_lossy(), &roots).is_err());
}

#[test]
fn bounded_reader_rejects_oversized_files_before_allocating_their_contents() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("large.json");
    File::create(&path)
        .unwrap()
        .set_len((MAX_PACKAGE_BYTES + 1) as u64)
        .unwrap();
    assert!(read_optional(&path, MAX_PACKAGE_BYTES).is_err());
}

#[cfg(unix)]
#[test]
fn portable_symlinks_and_symlinked_workspace_originals_are_never_followed() {
    let directory = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let secret = outside.path().join("secret.json");
    fs::write(&secret, b"private").unwrap();
    let link = directory.path().join("alias.json");
    std::os::unix::fs::symlink(&secret, &link).unwrap();
    assert!(portable_path(&link.to_string_lossy(), &[]).is_err());
    assert!(read_optional(&link, 1024).is_err());
    std::os::unix::fs::symlink(&secret, draft_path(directory.path(), "editor")).unwrap();
    assert!(export_from_directory(directory.path(), CREATED.into())
        .unwrap_err()
        .contains("посилання"));
    assert!(import_to_directory(directory.path(), &package("NEW"), |_| Ok(())).is_err());
    assert_eq!(fs::read(secret).unwrap(), b"private");
}
