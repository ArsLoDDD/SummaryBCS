use crate::{bcs, crew_register, draft};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ReportKind {
    Bcs,
    CrewRegister,
}

impl ReportKind {
    fn storage(self) -> &'static str {
        match self {
            Self::Bcs => "history-bcs",
            Self::CrewRegister => "history-crew-register",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", content = "document", rename_all = "kebab-case")]
enum Snapshot {
    Bcs(bcs::BcsComparisonSnapshot),
    CrewRegister(crew_register::CrewDocument),
}

#[derive(Debug, Serialize, Deserialize)]
struct SavedReport {
    version: u8,
    snapshot: Snapshot,
}

#[derive(Debug, Serialize)]
pub struct BaselineInfo {
    date: String,
    label: String,
}

impl Snapshot {
    fn kind(&self) -> ReportKind {
        match self {
            Self::Bcs(_) => ReportKind::Bcs,
            Self::CrewRegister(_) => ReportKind::CrewRegister,
        }
    }

    fn info(&self) -> Result<BaselineInfo, String> {
        match self {
            Self::Bcs(snapshot) => {
                let info = bcs::comparison_snapshot_info(snapshot)?;
                Ok(BaselineInfo {
                    date: info.date,
                    label: format!(
                        "{} підрозділів · {} осіб",
                        info.unit_count, info.personnel_count
                    ),
                })
            }
            Self::CrewRegister(document) => {
                crew_register::validate_document(document)?;
                Ok(BaselineInfo {
                    date: document.report_date.clone(),
                    label: format!("{} · {} записів", document.unit_name, document.rows.len()),
                })
            }
        }
    }
}

fn capture(kind: ReportKind, paths: Vec<String>) -> Result<Snapshot, String> {
    if paths.is_empty() {
        return Err("Додайте файл або кілька файлів звіту.".into());
    }
    let snapshot = match kind {
        ReportKind::Bcs => Snapshot::Bcs(bcs::snapshot_comparison_paths(paths)?),
        ReportKind::CrewRegister => {
            Snapshot::CrewRegister(crew_register::preview_documents(paths)?)
        }
    };
    snapshot.info()?;
    Ok(snapshot)
}

fn decode(kind: ReportKind, payload: &str) -> Result<Snapshot, String> {
    let saved: SavedReport = serde_json::from_str(payload).map_err(|_| {
        "Збережена попередня версія пошкоджена. Оберіть обидва файли заново.".to_string()
    })?;
    if saved.version != 1 || saved.snapshot.kind() != kind {
        return Err("Формат попередньої версії не підтримується для цієї таблиці.".into());
    }
    saved.snapshot.info()?;
    Ok(saved.snapshot)
}

fn encode(snapshot: Snapshot) -> Result<String, String> {
    serde_json::to_string(&SavedReport {
        version: 1,
        snapshot,
    })
    .map_err(|_| "Не вдалося підготувати попередню версію до збереження.".into())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryRequest {
    kind: ReportKind,
    #[serde(default)]
    before_paths: Vec<String>,
    after_paths: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct HistoryComparison {
    result: serde_json::Value,
    baseline: BaselineInfo,
}

fn compare_with_store(
    request: HistoryRequest,
    load: impl Fn(ReportKind) -> Result<Option<String>, String>,
    save: impl Fn(ReportKind, String) -> Result<(), String>,
) -> Result<HistoryComparison, String> {
    let current = capture(request.kind, request.after_paths)?;
    let previous = if request.before_paths.is_empty() {
        let payload = load(request.kind)?.ok_or_else(|| {
            "Попередній звіт ще не збережено. Оберіть файли за обидві дати або збережіть перший звіт як попередній.".to_string()
        })?;
        decode(request.kind, &payload)?
    } else {
        capture(request.kind, request.before_paths)?
    };
    let result = match (&previous, &current) {
        (Snapshot::Bcs(before), Snapshot::Bcs(after)) => {
            serde_json::to_value(bcs::compare_comparison_snapshots(before, after)?)
        }
        (Snapshot::CrewRegister(before), Snapshot::CrewRegister(after)) => {
            serde_json::to_value(crew_register::compare_documents(before, after)?)
        }
        _ => return Err("Оберіть звіти одного типу.".into()),
    }
    .map_err(|_| "Не вдалося підготувати результат порівняння.".to_string())?;
    let baseline = current.info()?;
    // Commit the newer immutable snapshot only after the comparison succeeds.
    save(request.kind, encode(current)?)?;
    Ok(HistoryComparison { result, baseline })
}

pub fn compare(
    app: tauri::AppHandle,
    request: HistoryRequest,
) -> Result<HistoryComparison, String> {
    compare_with_store(
        request,
        |kind| draft::load(app.clone(), kind.storage().into()),
        |kind, payload| draft::save(app.clone(), kind.storage().into(), payload),
    )
}

pub fn info(app: tauri::AppHandle, kind: ReportKind) -> Result<Option<BaselineInfo>, String> {
    draft::load(app, kind.storage().into())?
        .map(|payload| decode(kind, &payload)?.info())
        .transpose()
}

pub fn set_baseline(
    app: tauri::AppHandle,
    kind: ReportKind,
    paths: Vec<String>,
) -> Result<BaselineInfo, String> {
    let snapshot = capture(kind, paths)?;
    let info = snapshot.info()?;
    draft::save(app, kind.storage().into(), encode(snapshot)?)?;
    Ok(info)
}

#[cfg(test)]
#[path = "report_history_tests.rs"]
mod tests;
