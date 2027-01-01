/// The same person must have the same key before export and after XLSX import.
/// BOM is treated as whitespace too, matching pasted text in the editor.
pub(crate) fn person_key(value: &str) -> String {
    name_parts(value)
        .collect::<Vec<_>>()
        .join(" ")
        .to_uppercase()
}

fn name_parts(value: &str) -> impl Iterator<Item = &str> {
    value
        .split(|c: char| c.is_whitespace() || c == '\u{feff}')
        .filter(|part| !part.is_empty())
}

fn capitalize_name_part(value: &str) -> String {
    let mut result = String::with_capacity(value.len());
    let mut capitalize_next = true;
    for character in value.chars() {
        if character.is_alphabetic() {
            if capitalize_next {
                result.extend(character.to_uppercase());
            } else {
                result.extend(character.to_lowercase());
            }
            capitalize_next = false;
        } else {
            result.push(character);
            capitalize_next = matches!(
                character,
                '-' | '‐' | '‑' | '‒' | '–' | '—' | '―' | '−' | '.'
            );
        }
    }
    result
}

/// Surname-first roster display. Comparison and deduplication use person_key.
pub(crate) fn format_full_name(value: &str) -> String {
    name_parts(value)
        .enumerate()
        .map(|(index, part)| {
            if index == 0 {
                part.to_uppercase()
            } else {
                capitalize_name_part(part)
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// For current roster validation only. Keep stored names and history unchanged.
pub(crate) fn assignment_key(full_name: &str) -> String {
    person_key(full_name)
        .replace(['’', '‘', 'ʼ', '`', '´'], "'")
        .replace(['‐', '‑', '‒', '–', '—', '―', '−'], "-")
}

/// Shared with the editor and with Excel's dynamically recalculated helper.
pub(crate) fn tvo_delimiters() -> &'static str {
    static DELIMITERS: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    DELIMITERS.get_or_init(|| {
        let rules: serde_json::Value =
            serde_json::from_str(include_str!("../../src/shared/bcs-rules.json"))
                .expect("built-in BCS calculation rules must be valid JSON");
        rules["tvoDelimiters"]
            .as_str()
            .expect("built-in delimiters must be text")
            .to_string()
    })
}

/// ТВО must be separated by whitespace or punctuation, not embedded in a word.
pub(crate) fn is_tvo_position(value: &str) -> bool {
    value
        .split(|character: char| tvo_delimiters().contains(character))
        .any(|part| part.to_uppercase() == "ТВО")
}

// AL follows both layouts, including files where readiness moves from AK to J.
pub(crate) const ATTACHED_FROM_COLUMN: usize = 37;
pub(crate) const ATTACHED_FROM_MARKER: &str = "__BCS_ATTACHED_FROM_V1";

// AM is outside the visible layout and the БГ/attachment helpers. Never
// infer an exclusion from a person's name, status, note or an unmarked cell.
pub(crate) const EXCLUDE_FROM_COUNTS_COLUMN: usize = 38;
pub(crate) const EXCLUDE_FROM_COUNTS_MARKER: &str = "__BCS_EXCLUDE_FROM_COUNTS_V1";

pub(crate) fn read_exclude_from_counts(
    header: &crate::xlsx::SheetRow,
    row: &crate::xlsx::SheetRow,
) -> Result<bool, String> {
    let Some(marker) = header
        .cells
        .get(EXCLUDE_FROM_COUNTS_COLUMN)
        .filter(|cell| cell.value.trim() == EXCLUDE_FROM_COUNTS_MARKER)
    else {
        return Ok(false);
    };
    if marker.has_formula {
        return Err("Пошкоджено заголовок ознаки обліку чисельності БЧС.".into());
    }
    let Some(cell) = row.cells.get(EXCLUDE_FROM_COUNTS_COLUMN) else {
        return Ok(false);
    };
    match (cell.has_formula, cell.value.trim()) {
        (false, "" | "0") => Ok(false),
        (false, "1")
            if row
                .cells
                .get(13)
                .is_some_and(|c| !assignment_key(&c.value).is_empty()) =>
        {
            Ok(true)
        }
        _ => Err(format!(
            "Рядок {}. Перевірте ПІБ та ознаку обліку чисельності БЧС.",
            row.number
        )),
    }
}

pub(crate) fn is_valid_attached_from(value: &str) -> bool {
    value.encode_utf16().count() <= 250
        && !value.chars().any(|ch| {
            ch.is_control() || matches!(ch, '\u{2028}' | '\u{2029}' | '\u{fffe}' | '\u{ffff}')
        })
}

pub(crate) fn read_attachment_origin(
    header: &crate::xlsx::SheetRow,
    row: &crate::xlsx::SheetRow,
) -> Result<String, String> {
    let Some(marker) = header
        .cells
        .get(ATTACHED_FROM_COLUMN)
        .filter(|cell| cell.value.trim() == ATTACHED_FROM_MARKER)
    else {
        return Ok(String::new());
    };
    if marker.has_formula {
        return Err("Пошкоджено заголовок штатного підрозділу прикомандированих.".into());
    }
    let Some(cell) = row.cells.get(ATTACHED_FROM_COLUMN) else {
        return Ok(String::new());
    };
    if cell.has_formula || !is_valid_attached_from(&cell.value) {
        return Err(format!("Рядок {}. Штатний підрозділ прикомандированого має бути звичайним текстом в один рядок до 250 символів.",row.number));
    }
    Ok(cell.value.trim().to_owned())
}

// Only structured metadata determines a person's category. Never parse
// a free-text comment as an instruction to change personnel accounting.
pub(crate) fn personnel_kind<'a>(kind: &'a str, origin: &str) -> &'a str {
    if kind == "crew" && !origin.trim().is_empty() {
        "attached"
    } else {
        kind
    }
}

pub(crate) fn manual_note(note: &str, origin: &str) -> String {
    if origin.trim().is_empty() {
        return note.to_owned();
    }
    let label = format!("Прикомандирований з {}", origin.trim());
    if note == label {
        return String::new();
    }
    note.strip_suffix(&label)
        .and_then(|before| {
            before
                .strip_suffix("\r\n")
                .or_else(|| before.strip_suffix('\n'))
        })
        .unwrap_or(note)
        .to_owned()
}

pub(crate) fn attachment_note(note: &str, origin: &str) -> String {
    if origin.trim().is_empty() {
        return note.to_owned();
    }
    let label = format!("Прикомандирований з {}", origin.trim());
    let manual = manual_note(note, origin);
    if manual.trim().is_empty() {
        label
    } else {
        format!("{manual}\n{label}")
    }
}

/// For a valid cross-unit pair return whether the first record is the sender.
pub(crate) fn attachment_pair(
    first_kind: &str,
    first_location: &str,
    second_kind: &str,
    second_location: &str,
) -> Option<bool> {
    let sending = |kind: &str, location: &str| {
        validated_kind(kind).is_some()
            && !matches!(
                kind,
                "attached" | "operationalSubordination" | "temporary" | "temporaryActing"
            )
            && matches!(
                location.trim().to_uppercase().as_str(),
                "ВІДР" | "ВІДРЯДЖЕННЯ" | "ВІДКОМАНДИРОВАНІ"
            )
    };
    match (first_kind, second_kind) {
        (k, "attached") if sending(k, first_location) => Some(true),
        ("attached", k) if sending(k, second_location) => Some(false),
        _ => None,
    }
}

pub(crate) fn validated_kind(value: &str) -> Option<&'static str> {
    match value {
        "crew" => Some("crew"),
        "companyManagement" => Some("companyManagement"),
        "platoonManagement" => Some("platoonManagement"),
        "department" => Some("department"),
        "informationDepartment" => Some("informationDepartment"),
        "independent" => Some("independent"),
        "custom" => Some("custom"),
        "attached" => Some("attached"),
        "operationalSubordination" => Some("operationalSubordination"),
        "temporary" => Some("temporary"),
        "temporaryActing" => Some("temporaryActing"),
        "unassigned" => Some("unassigned"),
        _ => None,
    }
}

/// Same ordered list as the editor. Keys are language-independent XLSX identifiers.
#[derive(serde::Deserialize)]
struct BattalionUnit {
    id: String,
    name: String,
    #[serde(rename = "legacyName")]
    legacy_name: Option<String>,
}

fn battalion_units() -> &'static [BattalionUnit] {
    static UNITS: std::sync::OnceLock<Vec<BattalionUnit>> = std::sync::OnceLock::new();
    UNITS.get_or_init(|| {
        serde_json::from_str(include_str!("../../src/shared/battalion-units.json"))
            .expect("built-in battalion units must be valid JSON")
    })
}

pub(crate) fn battalion_unit(id: &str) -> Option<(usize, &'static str)> {
    battalion_units()
        .iter()
        .enumerate()
        .find(|(_, unit)| unit.id == id)
        .map(|(index, unit)| (index, unit.name.as_str()))
}

pub(crate) fn battalion_id_for_name(name: &str) -> Option<&'static str> {
    let index = battalion_order_for_name(name)?;
    Some(battalion_units()[index].id.as_str())
}

/// Only rewrite the former built-in labels. A custom name or a child of a
/// different parent must survive reimport unchanged.
pub(crate) fn current_battalion_label<'a>(name: &'a str, parent: Option<&str>) -> &'a str {
    battalion_units()
        .iter()
        .find(|u| u.legacy_name.as_deref() == Some(name) && parent.is_none_or(|id| id == u.id))
        .map_or(name, |u| u.name.as_str())
}

/// Match known external unit names conservatively. A leading number alone
/// is not a company identifier (e.g. a platoon starting with the same number).
pub(crate) fn battalion_order_for_name(name: &str) -> Option<usize> {
    let key = person_key(name);
    if let Some(index) = battalion_units()
        .iter()
        .position(|u| person_key(&u.name) == key)
    {
        return Some(index);
    }
    let compact = key.replace([' ', '-', '–', '‑', '.', '№'], "");
    let by_alias = match compact.as_str() {
        "УПРАВЛІННЯ" | "УПРАВЛІННЯБАТАЛЬЙОНУ" | "УПРАВЛІННЯБАТАЛЬЙОНА" => {
            "management"
        }
        "ШТАББАТАЛЬЙОНУ" => "staff",
        "ПУ" | "ПУНКТУПРАВЛІННЯБАТАЛЬЙОНУ" => "control",
        "ВО" | "ВЗВОДОХОРОНИ" => "guard",
        "МЕДИЧНИЙПУНКТ" | "МЕДПУНКТ" => "medical",
        _ => {
            for (number, id) in [("1", "company1"), ("2", "company2"), ("3", "company3")] {
                let Some(tail) = compact.strip_prefix(number) else {
                    if compact == format!("РОТА{number}") || compact == format!("РУБАК{number}")
                    {
                        return battalion_unit(id).map(|v| v.0);
                    }
                    continue;
                };
                let tail = tail
                    .strip_prefix('А')
                    .or_else(|| tail.strip_prefix('Я'))
                    .unwrap_or(tail);
                if tail == "Р"
                    || tail.starts_with("РОТА")
                    || tail.starts_with("РУБАК")
                    || tail.starts_with("РБПС")
                    || tail.starts_with("РБПАК")
                {
                    return battalion_unit(id).map(|v| v.0);
                }
            }
            return None;
        }
    };
    battalion_unit(by_alias).map(|v| v.0)
}

pub(crate) fn crew_strips() -> &'static [String] {
    static STRIPS: std::sync::OnceLock<Vec<String>> = std::sync::OnceLock::new();
    STRIPS.get_or_init(|| {
        let schema: serde_json::Value =
            serde_json::from_str(include_str!("../../src/shared/bcs-schema.json"))
                .expect("built-in BCS schema must be valid JSON");
        serde_json::from_value(schema["crewStrips"].clone()).expect("built-in crew strips")
    })
}

pub(crate) fn canonical_crew_strip(value: &str) -> Option<&'static str> {
    let key = person_key(value);
    crew_strips()
        .iter()
        .find(|s| person_key(s) == key)
        .map(String::as_str)
}

// Internally keep the legacy AK slot so both generations of XLSX use one reader.
// New workbooks place readiness in J directly after the crew status in I.
pub(crate) const CREW_READINESS_COLUMN: usize = 36;
const READY_AFTER_STATUS: usize = 9;

#[derive(Clone, Copy)]
pub(crate) struct BcsColumns(pub bool);

impl BcsColumns {
    pub(crate) fn out(self, logical: usize) -> usize {
        match logical {
            CREW_READINESS_COLUMN if self.0 => READY_AFTER_STATUS,
            READY_AFTER_STATUS..CREW_READINESS_COLUMN if self.0 => logical + 1,
            _ => logical,
        }
    }
}

pub(crate) enum ImportedColumns {
    Standard,
    WithoutStrip,
    ReadinessAfterStatus,
}

impl ImportedColumns {
    pub(crate) fn canonical(&self, column: usize) -> usize {
        match self {
            Self::WithoutStrip if column > 0 => column + 1,
            Self::ReadinessAfterStatus if column == READY_AFTER_STATUS => CREW_READINESS_COLUMN,
            Self::ReadinessAfterStatus
                if (READY_AFTER_STATUS + 1..=CREW_READINESS_COLUMN).contains(&column) =>
            {
                column - 1
            }
            _ => column,
        }
    }
}

/// Normalize spreadsheet cells before the editor and the consolidation reader
/// interpret them. Use the same mapping for the editor's merged ranges.
pub(crate) fn normalize_bcs_columns(rows: &mut [crate::xlsx::SheetRow]) -> ImportedColumns {
    let header_key = |text: &str| {
        text.chars()
            .filter(|c| c.is_alphanumeric())
            .flat_map(char::to_lowercase)
            .collect::<String>()
    };
    let Some(start) = rows.iter().position(|row| {
        row.cells
            .first()
            .is_some_and(|cell| header_key(&cell.value) == "підрозділипотипу")
    }) else {
        return ImportedColumns::Standard;
    };
    let header = &rows[start].cells;
    let matches = |index: usize, expected: &str| {
        header
            .get(index)
            .is_some_and(|cell| header_key(&cell.value) == expected)
    };
    if matches(1, "смуга") && matches(8, "статусекіпажу") && matches(READY_AFTER_STATUS, "бг")
    {
        // The heading and hidden helpers also move one place to the right.
        for row in rows {
            if row.cells.len() > READY_AFTER_STATUS {
                let readiness = row.cells.remove(READY_AFTER_STATUS);
                if !readiness.value.is_empty()
                    || readiness.has_formula
                    || row.cells.len() >= CREW_READINESS_COLUMN
                {
                    if row.cells.len() < CREW_READINESS_COLUMN {
                        row.cells
                            .resize(CREW_READINESS_COLUMN, crate::xlsx::Cell::default());
                    }
                    row.cells.insert(CREW_READINESS_COLUMN, readiness);
                }
            }
        }
        return ImportedColumns::ReadinessAfterStatus;
    }
    if !matches(1, "назвапозиції") {
        return ImportedColumns::Standard;
    }
    // Insert a blank B only in legacy personnel tables. Keep the original
    // title and strength inputs intact, moving just the reserved title metadata.
    for row in &mut rows[..start] {
        if row.number == 1
            && row
                .cells
                .get(16)
                .is_some_and(|cell| cell.value.trim() == BATTALION_HEADING_MARKER)
        {
            row.cells.insert(16, crate::xlsx::Cell::default());
        }
    }
    for row in &mut rows[start..] {
        if !row.cells.is_empty() {
            row.cells.insert(1, crate::xlsx::Cell::default());
        }
    }
    rows[start].cells[1].value = "Смуга".into();
    ImportedColumns::WithoutStrip
}

pub(crate) const CREW_READINESS: [&str; 2] = ["БГ", "Не БГ"];

/// Only column AA of a body row denotes a parent heading. R1 is reserved for
/// the separate title setting in ordinary files as well as battalion files.
pub(crate) const BATTALION_HEADING_MARKER: &str = "__BCS_BATTALION_HEADING_V1";

pub(crate) const BATTALION_HEADERS: [&str; 3] = [
    "__BCS_BATTALION_UNIT_V1",
    "__BCS_BATTALION_STRENGTH_V1",
    "__BCS_BATTALION_BLOCK_V1",
];

/// Y:AA are outside the visible 17-column form. Old workbooks may use
/// additional columns, so only a reserved marker opts into the format.
pub(crate) fn has_battalion_header(row: &crate::xlsx::SheetRow) -> Result<bool, String> {
    if !row
        .cells
        .iter()
        .skip(24)
        .take(3)
        .any(|c| c.value.starts_with("__BCS_BATTALION_"))
    {
        return Ok(false);
    }
    if !BATTALION_HEADERS.iter().enumerate().all(|(index, label)| {
        row.cells
            .get(24 + index)
            .is_some_and(|cell| !cell.has_formula && cell.value == *label)
    }) {
        return Err("Службові стовпці батальйонного БЧС пошкоджені. Повторно експортуйте файл із редактора.".into());
    }
    Ok(true)
}

pub(crate) fn battalion_row(row: &crate::xlsx::SheetRow) -> Result<(String, i64, String), String> {
    let invalid = || {
        format!("Рядок {}. Перевірте основний підрозділ, штат і назву внутрішнього підрозділу в батальйонному БЧС.", row.number)
    };
    let cells = row.cells.get(24..27).ok_or_else(invalid)?;
    let id = cells[0].value.trim();
    let name = cells[2].value.trim();
    if cells.iter().any(|c| c.has_formula)
        || battalion_unit(id).is_none()
        || name.is_empty()
        || name.chars().count() > 250
        || name.chars().any(char::is_control)
    {
        return Err(invalid());
    }
    let strength = cells[1]
        .value
        .trim()
        .parse::<f64>()
        .map_err(|_| invalid())?;
    if !(0.0..=20_000.0).contains(&strength) || strength.fract() != 0.0 {
        return Err(invalid());
    }
    Ok((id.into(), strength as i64, name.into()))
}

/// The merged A:Q bar is a boundary, never a personnel row. Never skip a
/// marked row containing other visible content or normal row helpers.
pub(crate) fn battalion_heading(
    row: &crate::xlsx::SheetRow,
) -> Result<Option<(String, i64)>, String> {
    if row
        .cells
        .get(26)
        .is_none_or(|c| c.value.trim() != BATTALION_HEADING_MARKER)
    {
        return Ok(None);
    }
    let (id, strength, _) = battalion_row(row)?;
    let valid_name = row.cells.first().is_some_and(|c| {
        !c.has_formula
            && battalion_unit(&id)
                .is_some_and(|(_, name)| current_battalion_label(c.value.trim(), Some(&id)) == name)
    });
    if !valid_name
        || row
            .cells
            .iter()
            .skip(1)
            .take(23)
            .any(|c| c.has_formula || !c.value.trim().is_empty())
    {
        return Err(format!("Видима назва й службові дані основного підрозділу в рядку {} не збігаються. Перевірте заголовок батальйонного БЧС.", row.number));
    }
    Ok(Some((id, strength)))
}

/// Legacy editor versions embedded the parent in column A. In the new format
/// that name appears only in its header. Column R always carries the section.
pub(crate) fn battalion_section_matches(
    visible: &str,
    section: &str,
    parent: &str,
    has_heading: bool,
) -> bool {
    let Some(unit) = battalion_units().iter().find(|u| u.id == parent) else {
        return false;
    };
    if section.trim().is_empty() {
        return false;
    }
    if has_heading {
        return person_key(visible) == person_key(section);
    }
    let (unit_label, child) = visible.split_once('\n').unwrap_or((visible, visible));
    let key = person_key(unit_label);
    (key == person_key(&unit.name)
        || unit
            .legacy_name
            .as_ref()
            .is_some_and(|old| key == person_key(old)))
        && person_key(child) == person_key(section)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn personnel_key_is_stable_for_case_and_unicode_spacing() {
        for name in [
            "тестовий іван",
            " ТЕСТОВИЙ  Іван ",
            "ТЕСТОВИЙ\u{a0}Іван",
            "\u{feff}ТЕСТОВИЙ\u{85}\tІван\n",
        ] {
            assert_eq!(person_key(name), "ТЕСТОВИЙ ІВАН");
        }
    }

    #[test]
    fn acting_assignment_requires_a_complete_abbreviation() {
        for position in [
            "ТВО командира",
            "(тво): водій",
            "водій — ТВО",
            "ТВО_командира",
        ] {
            assert!(is_tvo_position(position), "{position}");
        }
        for position in [
            "Відповідальний за діловодство",
            "Виконавець робіт (будівництво)",
            "Творчий працівник",
            "ТВО1",
            "ПРИТВО",
            "",
        ] {
            assert!(!is_tvo_position(position), "{position}");
        }
    }

    #[test]
    fn summary_import_resolves_canonical_and_legacy_battalion_names() {
        for unit in super::battalion_units() {
            for name in [Some(&unit.name), unit.legacy_name.as_ref()]
                .into_iter()
                .flatten()
            {
                assert_eq!(
                    super::battalion_id_for_name(&name.to_lowercase()),
                    Some(unit.id.as_str())
                );
            }
        }
        for (source, expected) in [
            ("1-а рота", "company1"),
            ("2РУБАК", "company2"),
            ("Рота № 3", "company3"),
            ("ПУ", "control"),
            ("Медичний пункт", "medical"),
        ] {
            assert_eq!(super::battalion_id_for_name(source), Some(expected));
        }
        for name in ["1 взвод", "10 РУБАК", "Група №2"] {
            assert_eq!(super::battalion_id_for_name(name), None);
        }
    }

    #[test]
    fn battalion_company_aliases_do_not_match_platoons_or_other_numbers() {
        for label in ["1 рота", "1-а рота", "1 РУБАК", "1РУБАК", "Рота №1"]
        {
            assert_eq!(super::battalion_order_for_name(label), Some(3));
        }
        assert_eq!(super::battalion_order_for_name("2 РУБАК"), Some(4));
        assert_eq!(super::battalion_order_for_name("3 РУБАК"), Some(5));
        assert_eq!(super::battalion_order_for_name("1 взвод"), None);
        assert_eq!(super::battalion_order_for_name("10 рота"), None);
        assert_eq!(super::battalion_order_for_name("Медпункт"), Some(11));
    }
}
