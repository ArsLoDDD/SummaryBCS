mod anon_window;
mod anonymizer;
mod archive_io;
mod bcs;
mod bcs_locations;
mod bcs_rules;
mod bcs_settings;
mod close_fallback;
mod crew_bcs;
mod crew_register;
mod draft;
mod editor_archive;
mod editor_archive_excel;
mod editor_import;
mod flight_plan;
mod generator;
mod journal;
mod journal_archive;
mod launch_act;
mod manual_document;
mod manual_text_cells;
mod native_work;
mod payments;
mod payments_import;
mod pbd;
mod pbd_summary_docx;
mod pbd_summary_import;
mod report_history;
mod strips;
mod xlsx;

use bcs::{ComparisonRequest, ComparisonResult, ExportRequest, ImportPreview};
use generator::{FilledBcsRequest, TemplateRequest};
use native_work::{ARCHIVE, DRAFT, FILES, PREVIEW};
use std::path::PathBuf;
use tauri::Manager;

#[tauri::command]
async fn import_bcs_files(paths: Vec<String>) -> Result<ImportPreview, String> {
    FILES
        .run(move || {
            let paths = paths.into_iter().map(PathBuf::from).collect::<Vec<_>>();
            bcs::preview_files(&paths)
        })
        .await
}

#[tauri::command]
async fn export_summary(request: ExportRequest) -> Result<String, String> {
    FILES.run(move || bcs::export_request(request)).await
}

#[tauri::command]
async fn compare_bcs_files(request: ComparisonRequest) -> Result<ComparisonResult, String> {
    FILES.run(move || bcs::compare_request(request)).await
}

#[tauri::command]
async fn import_crew_bcs(path: String) -> Result<crew_bcs::import::Workbook, String> {
    FILES
        .run(move || crew_bcs::import::read(std::path::Path::new(&path)))
        .await
}

#[tauri::command]
async fn export_crew_bcs(request: crew_bcs::CrewBcsRequest) -> Result<String, String> {
    FILES.run(move || crew_bcs::export(request)).await
}

#[tauri::command]
async fn export_flight_plan(request: flight_plan::FlightPlanRequest) -> Result<String, String> {
    FILES.run(move || flight_plan::export(request)).await
}

#[tauri::command]
async fn journal_render_day(sheet: journal::JournalSheet) -> Result<Vec<u8>, String> {
    PREVIEW.run(move || journal::render(&sheet)).await
}

#[tauri::command]
async fn editor_archive_init(
    app: tauri::AppHandle,
    date: String,
) -> Result<editor_archive::Location, String> {
    ARCHIVE
        .run(move || {
            let location = editor_archive::location(&app)?;
            editor_archive::initialize(&location.path, &date)?;
            Ok(location)
        })
        .await
}
#[tauri::command]
async fn editor_archive_open(app: tauri::AppHandle) -> Result<(), String> {
    FILES
        .run(move || editor_archive::open(&editor_archive::location(&app)?.path))
        .await
}
#[tauri::command]
async fn editor_settings_read(app: tauri::AppHandle) -> Result<Option<String>, String> {
    ARCHIVE
        .run(move || editor_archive::read_settings(&editor_archive::location(&app)?.path))
        .await
}
#[tauri::command]
async fn editor_settings_write(app: tauri::AppHandle, payload: String) -> Result<(), String> {
    ARCHIVE
        .run(move || {
            editor_archive::write_settings(&editor_archive::location(&app)?.path, &payload)
        })
        .await
}
#[tauri::command]
async fn editor_archive_latest_bcs(
    app: tauri::AppHandle,
) -> Result<Option<editor_import::ImportedEditorWorkspace>, String> {
    ARCHIVE
        .run(move || editor_archive_excel::latest_bcs(&editor_archive::location(&app)?.path))
        .await
}
#[tauri::command]
async fn editor_archive_write(
    app: tauri::AppHandle,
    item: editor_archive::Document,
) -> Result<(), String> {
    ARCHIVE
        .run(move || editor_archive::archive(&editor_archive::location(&app)?.path, item))
        .await
}
#[tauri::command]
async fn journal_save_as(sheet: journal::JournalSheet, output_path: String) -> Result<(), String> {
    ARCHIVE
        .run(move || editor_archive::save_journal_as(std::path::Path::new(&output_path), &sheet))
        .await
}

#[tauri::command]
async fn pbd_summary_import(path: String) -> Result<pbd_summary_import::ImportedDocx, String> {
    FILES.run(move || pbd_summary_import::read(path)).await
}

#[tauri::command]
async fn export_launch_act(
    path: String,
    document: launch_act::LaunchActDocument,
) -> Result<(), String> {
    FILES
        .run(move || launch_act::export_launch_act(path, document))
        .await
}

#[tauri::command]
async fn pbd_summary_render(document: pbd_summary_docx::SummaryDoc) -> Result<Vec<u8>, String> {
    PREVIEW
        .run(move || pbd_summary_docx::render(document))
        .await
}

#[tauri::command]
async fn pbd_summary_export(
    document: pbd_summary_docx::SummaryDoc,
    output_path: String,
    source_paths: Vec<String>,
) -> Result<String, String> {
    FILES
        .run(move || pbd_summary_docx::export(document, output_path, source_paths))
        .await
}

#[tauri::command]
async fn pbd_render_document(document: pbd::PbdDocument) -> Result<Vec<u8>, String> {
    PREVIEW.run(move || pbd::render_document(document)).await
}

#[tauri::command]
async fn pbd_export_document(
    document: pbd::PbdDocument,
    output_path: String,
) -> Result<String, String> {
    FILES
        .run(move || pbd::export_document(document, output_path))
        .await
}

#[tauri::command]
async fn manual_document_import(
    path: String,
) -> Result<manual_document::ImportedManualDocument, String> {
    FILES
        .run(move || manual_document::import_document(path))
        .await
}

#[tauri::command]
async fn manual_document_builtin(
    template_id: String,
    previous: Option<Vec<u8>>,
) -> Result<Option<manual_document::ImportedManualDocument>, String> {
    FILES
        .run(move || {
            if previous
                .as_deref()
                .is_some_and(|bytes| !manual_document::is_outdated_builtin_form(bytes))
            {
                return Ok(None);
            }
            manual_document::builtin_document(template_id).map(Some)
        })
        .await
}

#[tauri::command]
async fn manual_document_text_cells(
    path: String,
) -> Result<manual_text_cells::ImportedTextCells, String> {
    FILES
        .run(move || manual_text_cells::import_text_cells(path))
        .await
}

#[tauri::command]
async fn manual_document_default_text_cells(
    app: tauri::AppHandle,
) -> Result<Option<manual_text_cells::ImportedTextCells>, String> {
    let Ok(downloads) = app.path().download_dir() else {
        return Ok(None);
    };
    FILES
        .run(move || manual_text_cells::import_default_text_cells(&downloads))
        .await
}

#[tauri::command]
async fn manual_document_render(
    template: Vec<u8>,
    edits: Vec<manual_document::ManualParagraphEdit>,
) -> Result<Vec<u8>, String> {
    PREVIEW
        .run(move || manual_document::render_document(template, edits))
        .await
}

#[tauri::command]
async fn manual_document_export(
    template: Vec<u8>,
    edits: Vec<manual_document::ManualParagraphEdit>,
    output_path: String,
) -> Result<String, String> {
    FILES
        .run(move || manual_document::export_document(template, edits, output_path))
        .await
}

#[tauri::command]
async fn payments_export_table(
    table: payments::table::PaymentTable,
    output_path: String,
) -> Result<String, String> {
    FILES
        .run(move || payments::table::export(table, output_path))
        .await
}

#[tauri::command]
async fn payments_import_table(path: String) -> Result<payments::table::PaymentTable, String> {
    FILES
        .run(move || payments::table::read(std::path::Path::new(&path)))
        .await
}

#[tauri::command]
async fn payments_read_summary(app: tauri::AppHandle, path: String) -> Result<String, String> {
    FILES
        .run(move || draft::transfer::read_pay_summary(app, path))
        .await
}

#[tauri::command]
async fn payments_write_summary(
    app: tauri::AppHandle,
    path: String,
    payload: String,
) -> Result<String, String> {
    FILES
        .run(move || draft::transfer::write_pay_summary(app, path, payload))
        .await
}

#[tauri::command]
async fn payments_read_xlsx(path: String) -> Result<payments_import::Workbook, String> {
    FILES
        .run(move || payments_import::read(std::path::Path::new(&path)))
        .await
}

#[tauri::command]
async fn payments_export_report(
    report: payments::PaymentReport,
    output_path: String,
) -> Result<String, String> {
    FILES
        .run(move || payments::export_report(report, output_path))
        .await
}

#[tauri::command]
async fn flight_import_document(path: String) -> Result<flight_plan::FlightPlanDocument, String> {
    FILES.run(move || flight_plan::import_document(path)).await
}

#[tauri::command]
async fn flight_preview_documents(
    paths: Vec<String>,
) -> Result<flight_plan::FlightPlanPreview, String> {
    FILES
        .run(move || flight_plan::preview_documents(paths))
        .await
}

#[tauri::command]
async fn flight_merge_documents(
    request: flight_plan::FlightPlanMergeRequest,
) -> Result<String, String> {
    FILES
        .run(move || flight_plan::merge_documents(request))
        .await
}

#[tauri::command]
async fn crew_import_document(path: String) -> Result<crew_register::CrewDocument, String> {
    FILES
        .run(move || crew_register::import_document(path))
        .await
}

#[tauri::command]
async fn crew_preview_documents(paths: Vec<String>) -> Result<crew_register::CrewDocument, String> {
    FILES
        .run(move || crew_register::preview_documents(paths))
        .await
}

#[tauri::command]
async fn crew_export_document(request: crew_register::CrewExportRequest) -> Result<String, String> {
    FILES
        .run(move || crew_register::export_document(request))
        .await
}

#[tauri::command]
async fn crew_export_backup_document(
    request: crew_register::CrewExportRequest,
) -> Result<String, String> {
    FILES
        .run(move || crew_register::export_backup_document(request))
        .await
}

#[tauri::command]
async fn crew_merge_documents(request: crew_register::CrewMergeRequest) -> Result<String, String> {
    FILES
        .run(move || crew_register::merge_documents(request))
        .await
}

#[tauri::command]
async fn compare_saved_report(
    app: tauri::AppHandle,
    request: report_history::HistoryRequest,
) -> Result<report_history::HistoryComparison, String> {
    FILES
        .run(move || report_history::compare(app, request))
        .await
}

#[tauri::command]
async fn report_baseline_info(
    app: tauri::AppHandle,
    kind: report_history::ReportKind,
) -> Result<Option<report_history::BaselineInfo>, String> {
    FILES.run(move || report_history::info(app, kind)).await
}

#[tauri::command]
async fn set_report_baseline(
    app: tauri::AppHandle,
    kind: report_history::ReportKind,
    paths: Vec<String>,
) -> Result<report_history::BaselineInfo, String> {
    FILES
        .run(move || report_history::set_baseline(app, kind, paths))
        .await
}

#[tauri::command]
async fn export_bcs_template(
    request: TemplateRequest,
    battalion_heading: Option<String>,
) -> Result<String, String> {
    FILES
        .run(move || match battalion_heading {
            Some(heading) => generator::export_template_with_heading(request, heading),
            None => generator::export_template(request),
        })
        .await
}

#[tauri::command]
async fn export_filled_bcs(
    request: FilledBcsRequest,
    battalion_heading: Option<String>,
) -> Result<String, String> {
    FILES
        .run(move || match battalion_heading {
            Some(heading) => generator::export_filled_with_heading(request, heading),
            None => generator::export_filled(request),
        })
        .await
}

#[tauri::command]
async fn import_bcs_editor(path: String) -> Result<editor_import::ImportedEditorWorkspace, String> {
    FILES
        .run(move || editor_import::import_bcs_editor(path))
        .await
}

#[tauri::command]
async fn export_strips_workbook(request: strips::StripsExportRequest) -> Result<String, String> {
    FILES.run(move || strips::export_strips(request)).await
}

#[tauri::command]
async fn import_strips_registry(path: String) -> Result<strips::ImportedStripsRegistry, String> {
    FILES
        .run(move || strips::import_strips_registry(path))
        .await
}

#[tauri::command]
async fn save_workspace_draft(
    app: tauri::AppHandle,
    variant: String,
    payload: String,
) -> Result<(), String> {
    DRAFT.run(move || draft::save(app, variant, payload)).await
}

#[tauri::command]
async fn load_workspace_draft(
    app: tauri::AppHandle,
    variant: String,
) -> Result<Option<String>, String> {
    DRAFT.run(move || draft::load(app, variant)).await
}

#[tauri::command]
async fn backup_workspace_draft(
    app: tauri::AppHandle,
    variant: String,
) -> Result<Option<String>, String> {
    DRAFT.run(move || draft::backup(app, variant)).await
}

#[tauri::command]
async fn editor_data_export_bundle(
    app: tauri::AppHandle,
    created_at: String,
) -> Result<String, String> {
    DRAFT
        .run(move || draft::transfer::export_bundle(app, created_at))
        .await
}

#[tauri::command]
async fn editor_data_read_file(app: tauri::AppHandle, path: String) -> Result<String, String> {
    FILES
        .run(move || draft::transfer::read_file(app, path))
        .await
}

#[tauri::command]
async fn editor_data_write_file(
    app: tauri::AppHandle,
    path: String,
    payload: String,
) -> Result<String, String> {
    FILES
        .run(move || draft::transfer::write_file(app, path, payload))
        .await
}

#[tauri::command]
async fn editor_data_import_bundle(
    app: tauri::AppHandle,
    payload: String,
) -> Result<draft::transfer::EditorImportResult, String> {
    DRAFT
        .run(move || draft::transfer::import_bundle(app, payload))
        .await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(close_fallback::CloseWatch::default())
        .on_window_event(close_fallback::observe)
        .invoke_handler(tauri::generate_handler![
            close_fallback::acknowledge_window_close,
            anon_window::open_anonymizer,
            anonymizer::anon_read,
            anonymizer::anon_export,
            import_bcs_files,
            export_summary,
            import_crew_bcs,
            export_crew_bcs,
            export_flight_plan,
            journal_render_day,
            editor_archive_init,
            editor_archive_open,
            editor_settings_read,
            editor_settings_write,
            editor_archive_latest_bcs,
            editor_archive_write,
            journal_save_as,
            pbd_summary_import,
            export_launch_act,
            pbd_summary_render,
            pbd_summary_export,
            pbd_render_document,
            pbd_export_document,
            manual_document_import,
            manual_document_builtin,
            manual_document_text_cells,
            manual_document_default_text_cells,
            manual_document_render,
            manual_document_export,
            payments_export_report,
            payments_export_table,
            payments_import_table,
            payments_read_xlsx,
            payments_read_summary,
            payments_write_summary,
            flight_import_document,
            flight_preview_documents,
            flight_merge_documents,
            compare_bcs_files,
            crew_import_document,
            crew_preview_documents,
            crew_export_document,
            crew_export_backup_document,
            crew_merge_documents,
            compare_saved_report,
            report_baseline_info,
            set_report_baseline,
            export_bcs_template,
            export_filled_bcs,
            import_bcs_editor,
            export_strips_workbook,
            import_strips_registry,
            save_workspace_draft,
            load_workspace_draft,
            backup_workspace_draft,
            editor_data_export_bundle,
            editor_data_read_file,
            editor_data_write_file,
            editor_data_import_bundle
        ])
        .build(tauri::generate_context!())
        .expect("error while building SummaryBCS")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                // Cmd+Q must let each open window flush its own work. The last
                // destroyed window leaves no webview and allows the final exit.
                let windows = app.webview_windows();
                if !windows.is_empty() {
                    api.prevent_exit();
                    for window in windows.into_values() {
                        if let Err(error) = window.close() {
                            eprintln!("Could not request a safe window close: {error}");
                        }
                    }
                }
            }
        });
}
