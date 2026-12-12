mod archive_io;
mod bcs;
mod bcs_rules;
mod crew_register;
mod draft;
mod editor_archive;
mod editor_archive_excel;
mod editor_import;
mod flight_plan;
mod generator;
mod journal;
mod journal_archive;
mod manual_document;
mod manual_text_cells;
mod payments;
mod pbd;
mod report_history;
mod strips;
mod xlsx;

use bcs::{ComparisonRequest, ComparisonResult, ExportRequest, ImportPreview};
use generator::{FilledBcsRequest, TemplateRequest};
use std::path::PathBuf;
use tauri::Manager;

#[tauri::command]
fn import_bcs_files(paths: Vec<String>) -> Result<ImportPreview, String> {
    let paths = paths.into_iter().map(PathBuf::from).collect::<Vec<_>>();
    bcs::preview_files(&paths)
}

#[tauri::command]
fn export_summary(request: ExportRequest) -> Result<String, String> {
    bcs::export_request(request)
}

#[tauri::command]
fn compare_bcs_files(request: ComparisonRequest) -> Result<ComparisonResult, String> {
    bcs::compare_request(request)
}

#[tauri::command]
fn export_flight_plan(request: flight_plan::FlightPlanRequest) -> Result<String, String> {
    flight_plan::export(request)
}

#[tauri::command]
async fn journal_render_day(sheet: journal::JournalSheet) -> Result<Vec<u8>, String> {
    tauri::async_runtime::spawn_blocking(move || journal::render(&sheet))
        .await
        .map_err(|_| "Не вдалося створити перегляд ЖБД.".to_string())?
}

async fn archive_task<T: Send + 'static>(
    run: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(run)
        .await
        .map_err(|_| "Не вдалося завершити роботу з архівом.".to_string())?
}

#[tauri::command]
async fn editor_archive_init(
    app: tauri::AppHandle,
    date: String,
) -> Result<editor_archive::Location, String> {
    archive_task(move || {
        let location = editor_archive::location(&app)?;
        editor_archive::initialize(&location.path, &date)?;
        Ok(location)
    })
    .await
}
#[tauri::command]
async fn editor_archive_open(app: tauri::AppHandle) -> Result<(), String> {
    archive_task(move || editor_archive::open(&editor_archive::location(&app)?.path)).await
}
#[tauri::command]
async fn editor_settings_read(app: tauri::AppHandle) -> Result<Option<String>, String> {
    archive_task(move || editor_archive::read_settings(&editor_archive::location(&app)?.path)).await
}
#[tauri::command]
async fn editor_settings_write(app: tauri::AppHandle, payload: String) -> Result<(), String> {
    archive_task(move || {
        editor_archive::write_settings(&editor_archive::location(&app)?.path, &payload)
    })
    .await
}
#[tauri::command]
async fn editor_archive_latest_bcs(
    app: tauri::AppHandle,
) -> Result<Option<editor_import::ImportedEditorWorkspace>, String> {
    archive_task(move || editor_archive_excel::latest_bcs(&editor_archive::location(&app)?.path))
        .await
}
#[tauri::command]
async fn editor_archive_write(
    app: tauri::AppHandle,
    item: editor_archive::Document,
) -> Result<(), String> {
    archive_task(move || editor_archive::archive(&editor_archive::location(&app)?.path, item)).await
}
#[tauri::command]
async fn journal_save_as(sheet: journal::JournalSheet, output_path: String) -> Result<(), String> {
    archive_task(move || {
        editor_archive::save_journal_as(std::path::Path::new(&output_path), &sheet)
    })
    .await
}

#[tauri::command]
fn pbd_render_document(document: pbd::PbdDocument) -> Result<Vec<u8>, String> {
    pbd::render_document(document)
}

#[tauri::command]
fn pbd_export_document(document: pbd::PbdDocument, output_path: String) -> Result<String, String> {
    pbd::export_document(document, output_path)
}

#[tauri::command]
async fn manual_document_import(
    path: String,
) -> Result<manual_document::ImportedManualDocument, String> {
    tauri::async_runtime::spawn_blocking(move || manual_document::import_document(path))
        .await
        .map_err(|_| "Не вдалося завершити читання Word-шаблону.".to_string())?
}

#[tauri::command]
async fn manual_document_builtin(
    template_id: String,
    previous: Option<Vec<u8>>,
) -> Result<Option<manual_document::ImportedManualDocument>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if previous
            .as_deref()
            .is_some_and(|bytes| !manual_document::is_outdated_builtin_form(bytes))
        {
            return Ok(None);
        }
        manual_document::builtin_document(template_id).map(Some)
    })
    .await
    .map_err(|_| "Не вдалося відкрити вбудований Word-шаблон.".to_string())?
}

#[tauri::command]
async fn manual_document_text_cells(
    path: String,
) -> Result<manual_text_cells::ImportedTextCells, String> {
    tauri::async_runtime::spawn_blocking(move || manual_text_cells::import_text_cells(path))
        .await
        .map_err(|_| "Не вдалося завершити читання текстових клітинок XLSX.".to_string())?
}

#[tauri::command]
async fn manual_document_default_text_cells(
    app: tauri::AppHandle,
) -> Result<Option<manual_text_cells::ImportedTextCells>, String> {
    let Ok(downloads) = app.path().download_dir() else {
        return Ok(None);
    };
    tauri::async_runtime::spawn_blocking(move || {
        manual_text_cells::import_default_text_cells(&downloads)
    })
    .await
    .map_err(|_| "Не вдалося завершити читання початкового Excel.".to_string())?
}

#[tauri::command]
async fn manual_document_render(
    template: Vec<u8>,
    edits: Vec<manual_document::ManualParagraphEdit>,
) -> Result<Vec<u8>, String> {
    tauri::async_runtime::spawn_blocking(move || manual_document::render_document(template, edits))
        .await
        .map_err(|_| "Не вдалося завершити перегляд Word-документа.".to_string())?
}

#[tauri::command]
async fn manual_document_export(
    template: Vec<u8>,
    edits: Vec<manual_document::ManualParagraphEdit>,
    output_path: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        manual_document::export_document(template, edits, output_path)
    })
    .await
    .map_err(|_| "Не вдалося завершити збереження Word-документа.".to_string())?
}

#[tauri::command]
async fn payments_export_report(
    report: payments::PaymentReport,
    output_path: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || payments::export_report(report, output_path))
        .await
        .map_err(|_| "Не вдалося завершити формування рапорту виплат.".to_string())?
}

#[tauri::command]
fn flight_import_document(path: String) -> Result<flight_plan::FlightPlanDocument, String> {
    flight_plan::import_document(path)
}

#[tauri::command]
fn flight_preview_documents(paths: Vec<String>) -> Result<flight_plan::FlightPlanPreview, String> {
    flight_plan::preview_documents(paths)
}

#[tauri::command]
fn flight_merge_documents(request: flight_plan::FlightPlanMergeRequest) -> Result<String, String> {
    flight_plan::merge_documents(request)
}

#[tauri::command]
fn crew_import_document(path: String) -> Result<crew_register::CrewDocument, String> {
    crew_register::import_document(path)
}

#[tauri::command]
fn crew_preview_documents(paths: Vec<String>) -> Result<crew_register::CrewDocument, String> {
    crew_register::preview_documents(paths)
}

#[tauri::command]
fn crew_export_document(request: crew_register::CrewExportRequest) -> Result<String, String> {
    crew_register::export_document(request)
}

#[tauri::command]
fn crew_export_backup_document(
    request: crew_register::CrewExportRequest,
) -> Result<String, String> {
    crew_register::export_backup_document(request)
}

#[tauri::command]
fn crew_merge_documents(request: crew_register::CrewMergeRequest) -> Result<String, String> {
    crew_register::merge_documents(request)
}

#[tauri::command]
fn compare_saved_report(
    app: tauri::AppHandle,
    request: report_history::HistoryRequest,
) -> Result<report_history::HistoryComparison, String> {
    report_history::compare(app, request)
}

#[tauri::command]
fn report_baseline_info(
    app: tauri::AppHandle,
    kind: report_history::ReportKind,
) -> Result<Option<report_history::BaselineInfo>, String> {
    report_history::info(app, kind)
}

#[tauri::command]
fn set_report_baseline(
    app: tauri::AppHandle,
    kind: report_history::ReportKind,
    paths: Vec<String>,
) -> Result<report_history::BaselineInfo, String> {
    report_history::set_baseline(app, kind, paths)
}

#[tauri::command]
fn export_bcs_template(
    request: TemplateRequest,
    battalion_heading: Option<String>,
) -> Result<String, String> {
    match battalion_heading {
        Some(heading) => generator::export_template_with_heading(request, heading),
        None => generator::export_template(request),
    }
}

#[tauri::command]
fn export_filled_bcs(
    request: FilledBcsRequest,
    battalion_heading: Option<String>,
) -> Result<String, String> {
    match battalion_heading {
        Some(heading) => generator::export_filled_with_heading(request, heading),
        None => generator::export_filled(request),
    }
}

#[tauri::command]
fn import_bcs_editor(path: String) -> Result<editor_import::ImportedEditorWorkspace, String> {
    editor_import::import_bcs_editor(path)
}

#[tauri::command]
fn export_strips_workbook(request: strips::StripsExportRequest) -> Result<String, String> {
    strips::export_strips(request)
}

#[tauri::command]
fn import_strips_registry(path: String) -> Result<strips::ImportedStripsRegistry, String> {
    strips::import_strips_registry(path)
}

#[tauri::command]
fn save_workspace_draft(
    app: tauri::AppHandle,
    variant: String,
    payload: String,
) -> Result<(), String> {
    draft::save(app, variant, payload)
}

#[tauri::command]
fn load_workspace_draft(app: tauri::AppHandle, variant: String) -> Result<Option<String>, String> {
    draft::load(app, variant)
}

#[tauri::command]
fn backup_workspace_draft(
    app: tauri::AppHandle,
    variant: String,
) -> Result<Option<String>, String> {
    draft::backup(app, variant)
}

#[tauri::command]
async fn editor_data_export_bundle(
    app: tauri::AppHandle,
    created_at: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || draft::transfer::export_bundle(app, created_at))
        .await
        .map_err(|_| "Не вдалося завершити підготовку JSON-пакета.".to_string())?
}

#[tauri::command]
async fn editor_data_read_file(app: tauri::AppHandle, path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || draft::transfer::read_file(app, path))
        .await
        .map_err(|_| "Не вдалося завершити читання JSON-файла.".to_string())?
}

#[tauri::command]
async fn editor_data_write_file(
    app: tauri::AppHandle,
    path: String,
    payload: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || draft::transfer::write_file(app, path, payload))
        .await
        .map_err(|_| "Не вдалося завершити запис JSON-файла.".to_string())?
}

#[tauri::command]
async fn editor_data_import_bundle(
    app: tauri::AppHandle,
    payload: String,
) -> Result<draft::transfer::EditorImportResult, String> {
    tauri::async_runtime::spawn_blocking(move || draft::transfer::import_bundle(app, payload))
        .await
        .map_err(|_| "Не вдалося завершити імпорт даних редактора.".to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            import_bcs_files,
            export_summary,
            export_flight_plan,
            journal_render_day,
            editor_archive_init,
            editor_archive_open,
            editor_settings_read,
            editor_settings_write,
            editor_archive_latest_bcs,
            editor_archive_write,
            journal_save_as,
            pbd_render_document,
            pbd_export_document,
            manual_document_import,
            manual_document_builtin,
            manual_document_text_cells,
            manual_document_default_text_cells,
            manual_document_render,
            manual_document_export,
            payments_export_report,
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
                // Cmd+Q and the native Quit menu must follow the same close
                // request as the title-bar button, so the editor can flush.
                // Once that window is destroyed, there is no main window and
                // the next exit request is allowed through normally.
                if let Some(window) = app.get_webview_window("main") {
                    api.prevent_exit();
                    if let Err(error) = window.close() {
                        eprintln!("Could not request a safe window close: {error}");
                    }
                }
            }
        });
}
