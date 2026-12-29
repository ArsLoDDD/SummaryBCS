//! The Summary file picker and drag-and-drop share one XLSX reader.
use crate::{editor_import, manual_text_cells, payments::table, xlsx};
use serde::Serialize;
use std::path::Path;

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Workbook {
    Table {
        table: table::PaymentTable,
    },
    Bcs {
        workspace: editor_import::ImportedEditorWorkspace,
    },
}

pub(crate) fn read(path: &Path) -> Result<Workbook, String> {
    // Inspect only the workbook index, then parse the same open archive.
    // A broken payment sheet must retain its own cell-level diagnostics.
    let mut archive = table::open_xlsx(path)?;
    xlsx::validate_archive(&mut archive)?;
    let names = manual_text_cells::sheet_names(&mut archive)?;
    let has = |key: &str| names.iter().any(|name| name == key);
    match (has(table::SHEET), has("БЧС")) {
        (true, false) => table::read_archive(archive).map(|table| Workbook::Table { table }),
        (false, true) => editor_import::read_bcs_archive(archive).map(|workspace| Workbook::Bcs { workspace }),
        (true, true) => Err("У файлі є аркуші «Виплати» і «БЧС». Додайте таблицю виплат і БЧС окремими файлами.".into()),
        (false, false) => Err("У файлі немає аркуша «Виплати» або «БЧС». Виберіть місячну таблицю виплат або зведений БЧС.".into()),
    }
}
