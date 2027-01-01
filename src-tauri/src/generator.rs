use crate::{
    bcs_rules::{
        assignment_key, attachment_note, battalion_unit, crew_strips, format_full_name,
        is_tvo_position, is_valid_attached_from, person_key, tvo_delimiters, BcsColumns,
        ATTACHED_FROM_COLUMN, ATTACHED_FROM_MARKER, BATTALION_HEADERS, BATTALION_HEADING_MARKER,
        CREW_READINESS, CREW_READINESS_COLUMN, EXCLUDE_FROM_COUNTS_COLUMN,
        EXCLUDE_FROM_COUNTS_MARKER,
    },
    xlsx,
};
use serde::Deserialize;
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
};

const CREW_STATUSES: [&str; 3] = ["Працюючий", "Формується", "Не активний"];
const UAV_TYPES: [&str; 7] = [
    "ФПВ",
    "ФПВ Перехоплювач",
    "Коптер",
    "Бомбер",
    "Літаковий Розвідувальний",
    "Літаковий Ударний",
    "НРК",
];
const SUMMARY_UAV_TYPES: [&str; 7] = [
    "Бомбер",
    "Коптер",
    "Літаковий Розвідувальний",
    "Літаковий Ударний",
    "НРК",
    "ФПВ",
    "ФПВ Перехоплювач",
];
const RANKS: [&str; 19] = [
    "рекрут",
    "рядовий",
    "солдат",
    "старший солдат",
    "молодший сержант",
    "сержант",
    "старший сержант",
    "головний сержант",
    "штаб-сержант",
    "майстер-сержант",
    "старший майстер-сержант",
    "головний майстер-сержант",
    "молодший лейтенант",
    "лейтенант",
    "старший лейтенант",
    "капітан",
    "майор",
    "підполковник",
    "полковник",
];
const ABSENT_LOCATIONS: [&str; 8] = [
    "ВІДП",
    "ЛІК",
    "ВЛК",
    "НАВЧ",
    "ВІДР",
    "Відкомандировані",
    "СЗЧ",
    "ПТЗ Новостав",
];

#[derive(Debug, Clone, Deserialize)]
struct Schema {
    headers: Vec<String>,
    widths: Vec<f64>,
    locations: Vec<String>,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum StructureType {
    Battalion,
    Company,
    Platoon,
    #[serde(alias = "separate")]
    Independent,
    Custom,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
pub enum BlockKind {
    #[serde(rename = "companyManagement", alias = "company")]
    CompanyManagement,
    #[serde(rename = "platoonManagement", alias = "platoon")]
    PlatoonManagement,
    #[serde(rename = "crew")]
    Crew,
    #[serde(rename = "department", alias = "section")]
    Department,
    #[serde(rename = "informationDepartment", alias = "informationSection")]
    InformationDepartment,
    #[serde(rename = "independent", alias = "separate")]
    Independent,
    #[serde(rename = "attached")]
    Attached,
    #[serde(rename = "operationalSubordination")]
    OperationalSubordination,
    #[serde(rename = "temporary")]
    Temporary,
    #[serde(rename = "temporaryActing")]
    TemporaryActing,
    #[serde(rename = "unassigned")]
    Unassigned,
    #[serde(rename = "custom", alias = "other")]
    Custom,
}

fn kind_code(kind: BlockKind) -> &'static str {
    match kind {
        BlockKind::CompanyManagement => "companyManagement",
        BlockKind::PlatoonManagement => "platoonManagement",
        BlockKind::Crew => "crew",
        BlockKind::Department => "department",
        BlockKind::InformationDepartment => "informationDepartment",
        BlockKind::Independent => "independent",
        BlockKind::Attached => "attached",
        BlockKind::OperationalSubordination => "operationalSubordination",
        BlockKind::Temporary => "temporary",
        BlockKind::TemporaryActing => "temporaryActing",
        BlockKind::Unassigned => "unassigned",
        BlockKind::Custom => "custom",
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StructureBlock {
    id: String,
    battalion_unit: Option<String>,
    battalion_strength: Option<u32>,
    kind: BlockKind,
    name: String,
    #[serde(default)]
    crew_strip: String,
    #[serde(default)]
    position_name: String,
    slots: u32,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    uav_type: Option<String>,
    #[serde(default)]
    bro: String,
    #[serde(default)]
    work_sector: String,
    #[serde(default)]
    uav_name: String,
    #[serde(default)]
    crew_actual: u32,
    readiness: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateRequest {
    unit_name: String,
    report_date: String,
    structure_type: StructureType,
    authorized_strength: u32,
    blocks: Vec<StructureBlock>,
    output_path: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonInput {
    #[serde(default)]
    block_id: String,
    #[serde(default)]
    position: String,
    #[serde(default)]
    rank: String,
    #[serde(default)]
    full_name: String,
    #[serde(default)]
    duties: String,
    #[serde(default)]
    location: String,
    #[serde(default)]
    housing_location: String,
    #[serde(default)]
    note: String,
    attached_from: Option<String>,
    #[serde(default)]
    exclude_from_counts: bool,
    // Editor-only fields still distinguish a partial record from an empty slot.
    callsign: Option<String>,
    phone: Option<String>,
}

impl PersonInput {
    // The visible roster and duplicate checks use the actual full name.
    // Only the counting helpers treat a display-only row as blank.
    fn counted_name(&self) -> &str {
        if self.exclude_from_counts {
            ""
        } else {
            &self.full_name
        }
    }

    fn is_vacant(&self) -> bool {
        if self.exclude_from_counts {
            return false;
        }
        [
            self.position.as_str(),
            &self.rank,
            &self.full_name,
            &self.duties,
            &self.location,
            &self.housing_location,
            &self.note,
            self.callsign.as_deref().unwrap_or_default(),
            self.phone.as_deref().unwrap_or_default(),
            self.attached_from.as_deref().unwrap_or_default(),
        ]
        .iter()
        .all(|value| value.chars().all(is_space))
    }
}

fn is_space(character: char) -> bool {
    character.is_whitespace() || character == '\u{feff}'
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilledBcsRequest {
    housing_locations: Option<Vec<String>>,
    unit_name: String,
    report_date: String,
    structure_type: StructureType,
    authorized_strength: u32,
    blocks: Vec<StructureBlock>,
    #[serde(default)]
    people: Vec<PersonInput>,
    output_path: String,
}

#[derive(Debug, Clone)]
struct ParentUnit {
    id: String,
    order: usize,
    name: &'static str,
    strength: u32,
}

#[derive(Debug, Clone)]
struct PreparedBlock {
    id: String,
    parent: Option<ParentUnit>,
    kind: BlockKind,
    name: String,
    crew_strip: String,
    position_name: String,
    section: String,
    slots: usize,
    status: String,
    uav_type: String,
    bro: String,
    work_sector: String,
    uav_name: String,
    crew_actual: u32,
    readiness: String,
    people: Vec<PersonInput>,
    start_row: usize,
    end_row: usize,
}

#[derive(Debug)]
struct PreparedRequest {
    housing_locations: Option<Vec<String>>,
    unit_name: String,
    battalion_heading: String,
    report_date: String,
    authorized_strength: u32,
    blocks: Vec<PreparedBlock>,
    output_path: PathBuf,
}

pub fn export_template(request: TemplateRequest) -> Result<String, String> {
    export_template_with_heading(request, String::new())
}

pub fn export_template_with_heading(
    request: TemplateRequest,
    heading: String,
) -> Result<String, String> {
    let mut prepared = prepare(
        request.unit_name,
        request.report_date,
        request.structure_type,
        request.authorized_strength,
        request.blocks,
        Vec::new(),
        false,
        request.output_path,
    )?;
    prepared.battalion_heading = validate_battalion_heading(&heading)?;
    export_prepared(&prepared)
}

pub fn export_filled(request: FilledBcsRequest) -> Result<String, String> {
    export_filled_with_heading(request, String::new())
}

pub fn export_filled_with_heading(
    request: FilledBcsRequest,
    heading: String,
) -> Result<String, String> {
    let mut prepared = prepare(
        request.unit_name,
        request.report_date,
        request.structure_type,
        request.authorized_strength,
        request.blocks,
        request.people,
        true,
        request.output_path,
    )?;
    prepared.housing_locations = request.housing_locations;
    prepared.battalion_heading = validate_battalion_heading(&heading)?;
    export_prepared(&prepared)
}

fn validate_battalion_heading(value: &str) -> Result<String, String> {
    if value.chars().any(char::is_control) {
        return Err("Старший підрозділ у заголовку БЧС містить недопустимий символ.".into());
    }
    validate_text(value, "Старший підрозділ у заголовку БЧС", 500, false)
}

fn schema() -> Result<Schema, String> {
    serde_json::from_str(include_str!("../../src/shared/bcs-schema.json"))
        .map_err(|_| "Вбудована схема БЧС пошкоджена.".to_string())
}

fn normalize(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn validate_text(
    value: &str,
    label: &str,
    max_chars: usize,
    required: bool,
) -> Result<String, String> {
    let value = value.trim_matches(is_space);
    if required && value.is_empty() {
        return Err(format!("Поле «{label}» обов’язкове."));
    }
    let count = value.chars().count();
    if count > max_chars {
        return Err(format!(
            "Поле «{label}» задовге (введено {count}, максимум {max_chars} символів)."
        ));
    }
    if value
        .chars()
        .any(|character| character < '\u{20}' && !matches!(character, '\n' | '\r' | '\t'))
    {
        return Err(format!("Поле «{label}» містить недопустимий символ."));
    }
    Ok(value.to_string())
}

fn valid_date(value: &str) -> bool {
    let parts = value.split('.').collect::<Vec<_>>();
    if parts.len() != 3 || parts[0].len() != 2 || parts[1].len() != 2 || parts[2].len() != 4 {
        return false;
    }
    let (Ok(day), Ok(month), Ok(year)) = (
        parts[0].parse::<u8>(),
        parts[1].parse::<u8>(),
        parts[2].parse::<u16>(),
    ) else {
        return false;
    };
    (1..=31).contains(&day) && (1..=12).contains(&month) && year >= 2000
}

fn canonical(value: &str, allowed: &[&str], label: &str) -> Result<String, String> {
    let normalized = normalize(value);
    allowed
        .iter()
        .find(|candidate| normalize(candidate) == normalized)
        .map(|value| (*value).to_string())
        .ok_or_else(|| {
            format!("Невідоме значення «{value}» у полі «{label}». Оберіть значення зі списку.")
        })
}

fn canonical_location(value: &str, locations: &[String]) -> Result<String, String> {
    let normalized = normalize(value);
    locations
        .iter()
        .find(|candidate| normalize(candidate) == normalized)
        .cloned()
        .ok_or_else(|| {
            format!("Невідоме місце «{value}». Оберіть значення зі списку «Де знаходиться».")
        })
}

fn block_order(kind: BlockKind) -> u8 {
    match kind {
        BlockKind::Crew => 0,
        BlockKind::CompanyManagement => 1,
        BlockKind::PlatoonManagement => 2,
        BlockKind::Department | BlockKind::InformationDepartment => 3,
        BlockKind::Independent => 4,
        BlockKind::Custom => 5,
        BlockKind::Attached => 6,
        BlockKind::OperationalSubordination => 7,
        BlockKind::Temporary => 8,
        BlockKind::TemporaryActing => 9,
        BlockKind::Unassigned => 10,
    }
}

fn default_block_name(kind: BlockKind) -> &'static str {
    match kind {
        BlockKind::CompanyManagement => "Управління роти",
        BlockKind::PlatoonManagement => "Управління взводу",
        BlockKind::Crew => "Екіпаж",
        BlockKind::Department => "Відділення",
        BlockKind::InformationDepartment => "Відділення збору та обробки інформації",
        BlockKind::Independent => "Окремий підрозділ",
        BlockKind::Attached => "Прикомандировані",
        BlockKind::OperationalSubordination => "Оперативне підпорядкування",
        BlockKind::Temporary => "Тимчасово прибулі",
        BlockKind::TemporaryActing => "Тимчасові з ТВО",
        BlockKind::Unassigned => "Не розподілені",
        BlockKind::Custom => "Інші",
    }
}

#[allow(clippy::too_many_arguments)]
fn prepare(
    unit_name: String,
    report_date: String,
    structure_type: StructureType,
    authorized_strength: u32,
    blocks: Vec<StructureBlock>,
    people: Vec<PersonInput>,
    require_complete_people: bool,
    output_path: String,
) -> Result<PreparedRequest, String> {
    let schema = schema()?;
    let unit_name = validate_text(&unit_name, "Назва підрозділу", 200, true)?;
    let report_date = report_date.trim().to_string();
    if !valid_date(&report_date) {
        return Err("Дата має бути у форматі ДД.ММ.РРРР.".into());
    }
    let is_battalion = structure_type == StructureType::Battalion;
    if !(1..=20_000).contains(&authorized_strength) {
        return Err("Чисельність за штатом має бути від 1 до 20 000.".into());
    }
    if blocks.is_empty() {
        return Err("Додайте хоча б один блок структури.".into());
    }
    if blocks.len() > 2_000 {
        return Err("У структурі забагато блоків (максимум 2 000).".into());
    }
    for (kind, label) in [
        (BlockKind::CompanyManagement, "Управління роти"),
        (BlockKind::PlatoonManagement, "Управління взводу"),
        (BlockKind::Custom, "Інші"),
    ] {
        let mut parents = HashSet::new();
        for block in blocks.iter().filter(|block| block.kind == kind) {
            let scope = if is_battalion {
                block.battalion_unit.as_deref()
            } else {
                None
            };
            if !parents.insert(scope) {
                let limit = if is_battalion {
                    " у межах підрозділу"
                } else {
                    ""
                };
                return Err(format!("Блок «{label}» можна додати лише один раз{limit}."));
            }
        }
    }
    let company_management_count = blocks
        .iter()
        .filter(|block| block.kind == BlockKind::CompanyManagement)
        .count();
    let platoon_management_count = blocks
        .iter()
        .filter(|block| block.kind == BlockKind::PlatoonManagement)
        .count();
    match structure_type {
        StructureType::Company if company_management_count != 1 => {
            return Err("Структура роти повинна містити одне управління роти.".into());
        }
        StructureType::Platoon if platoon_management_count != 1 => {
            return Err("Структура взводу повинна містити одне управління взводу.".into());
        }
        StructureType::Platoon if company_management_count != 0 => {
            return Err("У структурі взводу не може бути управління роти.".into());
        }
        _ => {}
    }

    let output_path = PathBuf::from(output_path.trim());
    if output_path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| !value.eq_ignore_ascii_case("xlsx"))
        .unwrap_or(true)
    {
        return Err("Файл БЧС повинен мати розширення .xlsx.".into());
    }

    let mut ids = HashSet::new();
    let mut parent_strengths = HashMap::new();
    let mut slots_total = 0u32;
    let mut normalized_blocks = Vec::with_capacity(blocks.len());
    for (index, block) in blocks.into_iter().enumerate() {
        let block_error = |error: String| format!("БЧС, блок №{}. {error}", index + 1);
        let id = validate_text(&block.id, "ID блоку", 100, true)?;
        if !ids.insert(id.clone()) {
            return Err(format!("ID блоку «{id}» повторюється."));
        }
        let parent = if is_battalion {
            let unit_id = block.battalion_unit.unwrap_or_default();
            let (order, name) = battalion_unit(&unit_id)
                .ok_or_else(|| block_error("Виберіть основний підрозділ батальйону.".into()))?;
            // Older drafts may have a subtotal per parent. Preserve it for
            // round trips only. The authoritative battalion total is global.
            let strength = block.battalion_strength.unwrap_or_default();
            if strength > 20_000 {
                return Err(block_error(format!(
                    "Для «{name}» вкажіть чисельність за штатом від 0 до 20 000."
                )));
            }
            if parent_strengths
                .insert(order, strength)
                .is_some_and(|old| old != strength)
            {
                return Err(block_error(format!(
                    "Різна чисельність за штатом у блоках «{name}»."
                )));
            }
            Some(ParentUnit {
                id: unit_id,
                order,
                name,
                strength,
            })
        } else {
            None
        };
        let raw_name = if block.name.trim().is_empty() {
            default_block_name(block.kind)
        } else {
            &block.name
        };
        let name = validate_text(raw_name, "Назва блоку", 200, true).map_err(block_error)?;
        if is_battalion && name == BATTALION_HEADING_MARKER {
            return Err(block_error(
                "Цю назву зарезервовано для заголовка основного підрозділу.".into(),
            ));
        }
        if is_battalion && name.chars().any(char::is_control) {
            return Err(block_error(
                "Назва внутрішнього підрозділу має бути в один рядок.".into(),
            ));
        }
        if block.slots == 0 || block.slots > 2_000 {
            return Err(format!(
                "У блоці «{name}» кількість місць має бути від 1 до 2 000."
            ));
        }
        slots_total = slots_total
            .checked_add(block.slots)
            .ok_or_else(|| "Загальна кількість місць завелика.".to_string())?;
        if slots_total > 20_000 {
            return Err(
                "Загальна кількість рядків у структурі не може перевищувати 20 000.".into(),
            );
        }

        let (status, uav_type) = if block.kind == BlockKind::Crew {
            let raw_status = block.status.as_deref().unwrap_or("").trim();
            let raw_uav_type = block.uav_type.as_deref().unwrap_or("").trim();
            if raw_status.is_empty() {
                return Err(format!("Оберіть статус для екіпажу «{name}»."));
            }
            if raw_uav_type.is_empty() {
                return Err(format!("Оберіть тип БпАК для екіпажу «{name}»."));
            }
            (
                canonical(raw_status, &CREW_STATUSES, "Статус екіпажу")?,
                canonical(raw_uav_type, &UAV_TYPES, "Тип БпАК")?,
            )
        } else {
            (String::new(), String::new())
        };
        // Ignore stale position data for non-crew blocks from older editors.
        let crew_strip = if block.kind == BlockKind::Crew {
            let strip = block.crew_strip.trim();
            if !strip.is_empty() && !crew_strips().iter().any(|choice| choice == strip) {
                return Err(block_error(
                    "Оберіть значення поля «Смуга» зі списку.".into(),
                ));
            }
            strip.to_owned()
        } else {
            String::new()
        };
        let (position_name, bro, work_sector) = if block.kind == BlockKind::Crew {
            (
                validate_text(&block.position_name, "Назва позиції", 200, false)
                    .map_err(block_error)?,
                validate_text(&block.bro, "БРО позиції", 200, false).map_err(block_error)?,
                validate_text(&block.work_sector, "Сектор роботи позиції", 200, false)
                    .map_err(block_error)?,
            )
        } else {
            (String::new(), String::new(), String::new())
        };
        let uav_name = if block.kind == BlockKind::Crew {
            validate_text(&block.uav_name, "Назва БпАК екіпажу", 250, false).map_err(block_error)?
        } else {
            String::new()
        };
        let crew_actual = if block.kind == BlockKind::Crew {
            if block.crew_actual > 2_000 {
                return Err(format!(
                    "В екіпажі «{name}» фактична кількість осіб має бути від 0 до 2 000."
                ));
            }
            block.crew_actual
        } else {
            0
        };

        let readiness = match block.readiness.as_deref().map(str::trim) {
            Some(value)
                if require_complete_people
                    && block.kind == BlockKind::Crew
                    && !value.is_empty() =>
            {
                canonical(value, &CREW_READINESS, "БГ").map_err(block_error)?
            }
            _ => String::new(),
        };
        normalized_blocks.push(PreparedBlock {
            id,
            parent,
            kind: block.kind,
            section: section_for(block.kind, &name),
            name,
            crew_strip,
            position_name,
            slots: block.slots as usize,
            status,
            uav_type,
            bro,
            work_sector,
            uav_name,
            crew_actual,
            readiness,
            people: Vec::new(),
            start_row: 0,
            end_row: 0,
        });
    }
    // Validate against the original editor order before sorting rows for Excel.
    let block_indices = normalized_blocks
        .iter()
        .enumerate()
        .map(|(index, block)| (block.id.clone(), index))
        .collect::<HashMap<_, _>>();
    let mut assignments = HashMap::new();
    for mut person in people {
        let block_id = person.block_id.trim().to_string();
        let Some(&block_index) = block_indices.get(&block_id) else {
            return Err(format!(
                "Запис людини посилається на невідомий блок «{block_id}»."
            ));
        };
        person.block_id = block_id;
        let row = normalized_blocks[block_index].people.len() + 1;
        let block_no = block_index + 1;
        let row_error = |error: String| format!("БЧС, блок №{block_no}, рядок №{row}. {error}");
        let field = |value: &str, label: &str, limit: usize| {
            validate_text(value, label, limit, false).map_err(row_error)
        };
        person.position = field(&person.position, "Посада по штату", 250)?;
        person.rank = field(&person.rank, "Військове звання", 100)?;
        person.full_name = format_full_name(&field(&person.full_name, "П.І.Б.", 250)?);
        person.duties = field(&person.duties, "Функціональні обов’язки", 1_000)?;
        person.location = field(&person.location, "Де знаходиться", 200)?;
        if !person.location.is_empty() {
            person.location =
                canonical_location(&person.location, &schema.locations).map_err(row_error)?;
        }
        person.note = field(&person.note, "Примітка", 1_000)?;
        if require_complete_people && !person.is_vacant() {
            if matches!(normalized_blocks[block_index].kind, BlockKind::Unassigned) {
                return Err(row_error(
                    "Виберіть підрозділ для цієї людини або виключіть її з БЧС.".into(),
                ));
            }
            let mut missing = Vec::new();
            if person.rank.trim().is_empty() {
                missing.push("Звання");
            }
            if person.full_name.trim().is_empty() {
                missing.push("П.І.Б.");
            }
            if person.location.trim().is_empty() {
                missing.push("Де знаходиться");
            }
            if !missing.is_empty() {
                return Err(row_error(format!(
                    "Заповніть поля «{}» або повністю очистьте місце.",
                    missing.join("», «")
                )));
            }
            if let Some((first_block, first_row)) =
                assignments.insert(assignment_key(&person.full_name), (block_no, row))
            {
                return Err(format!(
                    "БЧС. Однакове ПІБ у двох місцях — блок №{first_block}, рядок №{first_row} та блок №{block_no}, рядок №{row}. Залиште людину лише в одному місці."
                ));
            }
        }
        // Retain the original block kind: a crew member can also be attached.
        // Only the attachment and crew blocks export this card field.
        if let Some(origin) = person.attached_from.take().filter(|_| {
            matches!(
                normalized_blocks[block_index].kind,
                BlockKind::Attached | BlockKind::Crew
            )
        }) {
            if !is_valid_attached_from(&origin) {
                return Err(row_error(
                    "Поле «Звідки прикомандировано» має містити один рядок до 250 символів.".into(),
                ));
            }
            let origin = origin.trim_matches(is_space);
            if !origin.is_empty() {
                person.note = attachment_note(&person.note, origin);
                person.attached_from = Some(origin.to_owned());
            }
        }
        normalized_blocks[block_index].people.push(person);
    }

    // Stable sort: a battalion's children are already in the user's chosen
    // order. An ordinary roster retains its historical sorting by kind.
    if is_battalion {
        normalized_blocks.sort_by_key(|block| block.parent.as_ref().map(|parent| parent.order));
    } else {
        normalized_blocks.sort_by_key(|block| block_order(block.kind));
    }
    let mut previous_parent = None;
    let mut occupied_parents = HashSet::new();
    let mut cursor = 7usize;
    for block in &mut normalized_blocks {
        if block.people.len() > block.slots {
            return Err(format!(
                "Для блоку «{}» додано {} записів, але передбачено лише {} місць.",
                block.name,
                block.people.len(),
                block.slots
            ));
        }
        if require_complete_people && block.people.len() < block.slots {
            return Err(format!(
                "У блоці «{}» передано {} з {} рядків. Передайте всі рядки, включно з вільними місцями.",
                block.name,
                block.people.len(),
                block.slots
            ));
        }
        if let Some(parent) = &block.parent {
            if previous_parent != Some(parent.order) {
                cursor += 1; // reserve a merged A:Q heading, never a person slot
                previous_parent = Some(parent.order);
            }
            if block.people.iter().any(|person| !person.is_vacant()) {
                occupied_parents.insert(parent.order);
            }
        }
        block.people.resize(block.slots, PersonInput::default());
        block.start_row = cursor;
        block.end_row = cursor + block.slots - 1;
        cursor = block.end_row + 1;
    }

    if require_complete_people && is_battalion {
        if let Some(parent) = normalized_blocks
            .iter()
            .filter_map(|block| block.parent.as_ref())
            .find(|parent| !occupied_parents.contains(&parent.order))
        {
            return Err(format!(
                "У «{}» немає людей. Заповніть або вимкніть цей підрозділ.",
                parent.name
            ));
        }
    }
    Ok(PreparedRequest {
        housing_locations: None,
        unit_name,
        battalion_heading: String::new(),
        report_date,
        authorized_strength,
        blocks: normalized_blocks,
        output_path,
    })
}

fn section_for(kind: BlockKind, name: &str) -> String {
    match kind {
        BlockKind::CompanyManagement => "Управління роти".into(),
        BlockKind::PlatoonManagement => "Управління взводу".into(),
        BlockKind::Crew => "Екіпаж".into(),
        BlockKind::Department
        | BlockKind::InformationDepartment
        | BlockKind::Independent
        | BlockKind::Custom => capitalize_first_letter(name),
        BlockKind::Attached => "Прикомандировані".into(),
        BlockKind::OperationalSubordination => "Оперативне підпорядкування".into(),
        BlockKind::Temporary => "Тимчасово прибулі".into(),
        BlockKind::TemporaryActing => "Тимчасові з ТВО".into(),
        BlockKind::Unassigned => "Не розподілені".into(),
    }
}

fn export_prepared(request: &PreparedRequest) -> Result<String, String> {
    let schema = schema()?;
    let bcs_sheet = build_bcs_sheet(request, &schema)?;
    let mut styles = bcs_styles();
    let people = request
        .blocks
        .iter()
        .flat_map(|block| &block.people)
        .filter(|p| !p.exclude_from_counts);
    // A missing directory denotes a legacy request or a blank template.
    // An explicit empty directory still gets a sheet, preserving a cleared roster.
    let locations = if request.housing_locations.is_some()
        || people
            .clone()
            .any(|p| !p.housing_location.trim().is_empty())
    {
        Some(crate::bcs_locations::render(
            request.housing_locations.as_deref().unwrap_or_default(),
            people.map(|p| {
                (
                    p.housing_location.as_str(),
                    p.full_name.as_str(),
                    p.location.as_str(),
                )
            }),
            &request.report_date,
            &mut styles,
        )?)
    } else {
        None
    };
    let settings = crate::bcs_settings::render(request.blocks.iter().flat_map(|block| {
        block
            .people
            .iter()
            .enumerate()
            .filter_map(move |(offset, person)| {
                person
                    .exclude_from_counts
                    .then_some((block.start_row + offset, person.full_name.as_str()))
            })
    }))?;
    xlsx::write_bcs_with_extras(
        &request.output_path,
        &bcs_sheet,
        &styles,
        include_str!("../resources/bcs-reference-theme.xml"),
        xlsx::BcsExtras {
            locations: locations.as_deref(),
            settings: settings.as_deref(),
        },
    )?;
    Ok(request.output_path.to_string_lossy().into_owned())
}

fn esc(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn column(mut index: usize) -> String {
    let mut letters = Vec::new();
    loop {
        letters.push((b'A' + (index % 26) as u8) as char);
        if index < 26 {
            break;
        }
        index = index / 26 - 1;
    }
    letters.into_iter().rev().collect()
}

fn text_cell(column_index: usize, row: usize, value: &str, style: usize) -> String {
    if value.is_empty() {
        return format!("<c r=\"{}{row}\" s=\"{style}\"/>", column(column_index));
    }
    format!(
        "<c r=\"{}{row}\" s=\"{style}\" t=\"inlineStr\"><is><t xml:space=\"preserve\">{}</t></is></c>",
        column(column_index),
        esc(value)
    )
}

fn number_cell(column_index: usize, row: usize, value: i64, style: usize) -> String {
    format!(
        "<c r=\"{}{row}\" s=\"{style}\"><v>{value}</v></c>",
        column(column_index)
    )
}

fn formula_cell(
    column_index: usize,
    row: usize,
    formula: &str,
    cached: i64,
    style: usize,
) -> String {
    format!(
        "<c r=\"{}{row}\" s=\"{style}\"><f>{}</f><v>{cached}</v></c>",
        column(column_index),
        esc(formula)
    )
}

enum FormulaCache<'a> {
    Number(i64),
    Text(&'a str),
}

fn shared_formula_cell(
    column_index: usize,
    row: usize,
    formula: &str,
    (start, end): (usize, usize),
    shared_id: usize,
    cached: FormulaCache<'_>,
) -> String {
    let column = column(column_index);
    let node = if start == end && start != 7 {
        format!("<f>{}</f>", esc(formula))
    } else if row == start {
        format!(
            "<f t=\"shared\" si=\"{shared_id}\" ref=\"{column}{start}:{column}{end}\">{}</f>",
            esc(formula)
        )
    } else {
        format!("<f t=\"shared\" si=\"{shared_id}\"/>")
    };
    let (kind, value) = match cached {
        FormulaCache::Number(value) => ("", value.to_string()),
        FormulaCache::Text(value) => (" t=\"str\"", esc(value)),
    };
    format!("<c r=\"{column}{row}\" s=\"0\"{kind}>{node}<v>{value}</v></c>")
}

fn normalize_tvo_spaces(value: &str) -> String {
    value
        .to_uppercase()
        .chars()
        .map(|character| {
            if character.is_whitespace() || character == '\u{feff}' {
                ' '
            } else {
                character
            }
        })
        .collect()
}

fn whitespace_formula(source: &str) -> String {
    let mut spaces = format!("UPPER({source})");
    for delimiter in tvo_delimiters()
        .chars()
        .filter(|value| *value != ' ' && (value.is_whitespace() || *value == '\u{feff}'))
    {
        let code = delimiter as u32;
        let character = if code < 32 {
            format!("CHAR({code})")
        } else {
            // Excel versions without UNICHAR would invalidate every name on
            // recalculation. XLSX can store these Unicode spaces directly.
            format!(r#""{delimiter}""#)
        };
        spaces = format!("SUBSTITUTE({spaces},{character},\" \")");
    }
    spaces
}

fn temporary_acting_formulas(row: usize, layout: BcsColumns) -> (String, String) {
    let spaces = whitespace_formula(&format!("${}{row}", column(layout.out(11))));
    let mut punctuation = format!("${}{row}", column(layout.out(22)));
    for delimiter in tvo_delimiters().chars() {
        if !delimiter.is_whitespace() && delimiter != '\u{feff}' {
            let character = match delimiter {
                '"' => "CHAR(34)".to_string(),
                '\\' => "CHAR(92)".to_string(),
                _ => format!(r#""{delimiter}""#),
            };
            punctuation = format!(r#"SUBSTITUTE({punctuation},{character}," ")"#);
        }
    }
    (
        spaces,
        format!("IF(ISNUMBER(SEARCH(\" ТВО \",\" \"&{punctuation}&\" \")),1,0)"),
    )
}

fn literal_criterion(value: &str) -> String {
    format!(
        "={}",
        value
            .replace('~', "~~")
            .replace('*', "~*")
            .replace('?', "~?")
    )
}

fn bcs_styles() -> String {
    let fills = [
        "D7E48D", "FDEADA", "E6B8B7", "CCC0DA", "C7BED0", "DBEEF4", "D7E4BD", "F2DCDB",
        "FCD5B4",
    ]
    .iter()
    .map(|color| format!("<fill><patternFill patternType=\"solid\"><fgColor rgb=\"FF{color}\"/><bgColor indexed=\"64\"/></patternFill></fill>"))
    .collect::<String>();
    let formats = (10..=18)
        .map(|fill| format!("<xf numFmtId=\"0\" fontId=\"7\" fillId=\"{fill}\" borderId=\"7\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyBorder=\"1\" applyAlignment=\"1\"><alignment horizontal=\"center\" vertical=\"center\" wrapText=\"1\"/></xf>"))
        .collect::<String>();
    let extra_dxfs = ["D7E48D", "E6B8B7", "C7BED0", "FCD5B4"]
        .iter()
        .map(|color| format!("<dxf><fill><patternFill patternType=\"solid\"><fgColor rgb=\"FF{color}\"/><bgColor rgb=\"FF{color}\"/></patternFill></fill></dxf>"))
        .collect::<String>();
    let mut styles = include_str!("../resources/bcs-reference-styles.xml")
        .replace("<fills count=\"10\">", "<fills count=\"19\">")
        .replace("</fills>", &format!("{fills}</fills>"))
        .replace("<cellXfs count=\"171\">", "<cellXfs count=\"180\">")
        .replace("</cellXfs>", &format!("{formats}</cellXfs>"))
        .replace("<dxfs count=\"8\">", "<dxfs count=\"12\">")
        .replace("</dxfs>", &format!("{extra_dxfs}</dxfs>"));

    // Apple Numbers may use bgColor instead of fgColor for conditional fills.
    // Keep both colors identical so status colors render consistently.
    for color in [
        "CCC0DA", "D7E4BD", "DBEEF4", "F2DCDB", "FDEADA", "00B0F0", "D7E48D", "E6B8B7", "C7BED0",
        "FCD5B4",
    ] {
        styles = styles.replace(
            &format!("<fgColor rgb=\"FF{color}\"/><bgColor rgb=\"FF000000\"/>"),
            &format!("<fgColor rgb=\"FF{color}\"/><bgColor rgb=\"FF{color}\"/>"),
        );
    }
    styles
}

fn style_for(block: &PreparedBlock) -> usize {
    match block.kind {
        BlockKind::Crew => match block.status.as_str() {
            "Працюючий" => 171,
            "Формується" => 172,
            _ => 173,
        },
        BlockKind::CompanyManagement => 174,
        BlockKind::PlatoonManagement => 175,
        BlockKind::Department | BlockKind::InformationDepartment | BlockKind::Independent => 176,
        BlockKind::Custom | BlockKind::Unassigned => 177,
        BlockKind::Attached | BlockKind::OperationalSubordination => 178,
        BlockKind::Temporary | BlockKind::TemporaryActing => 179,
    }
}

// The first hidden column after the three battalion fields on personnel rows.
const COUNTED_COLUMN: usize = 27;

fn build_bcs_sheet(request: &PreparedRequest, schema: &Schema) -> Result<String, String> {
    let (anchor, data_end, is_battalion) = request
        .blocks
        .first()
        .zip(request.blocks.last())
        .map(|(first, last)| (first.start_row, last.end_row, first.parent.is_some()))
        .ok_or_else(|| "Структура порожня.".to_string())?;
    let with_readiness = request
        .blocks
        .iter()
        .any(|block| !block.readiness.is_empty());
    let with_origins = request
        .blocks
        .iter()
        .flat_map(|block| &block.people)
        .any(|person| person.attached_from.is_some());
    let with_exclusions = request
        .blocks
        .iter()
        .flat_map(|block| &block.people)
        .any(|person| person.exclude_from_counts);
    // Reserve space for uppercase Cyrillic names in the wrapped note.
    let note_width = (schema.widths[16] as usize / 2).max(1);
    let layout = BcsColumns(with_readiness);
    let col = |i| column(layout.out(i));
    let readiness = layout.out(CREW_READINESS_COLUMN);
    let readiness_col = column(readiness);
    let [last_visible, kind, full_name, name_key] = [16, 20, 13, 23].map(col);
    let mut merges = vec![format!("A1:{}2", col(15)), format!("A6:{last_visible}6")];
    let mut sheet = String::from(
        "<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetViews><sheetView workbookViewId=\"0\"><pane ySplit=\"6\" topLeftCell=\"A7\" activePane=\"bottomLeft\" state=\"frozen\"/></sheetView></sheetViews><cols>",
    );
    let mut widths = schema.widths.clone();
    let mut headers = schema
        .headers
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>();
    if with_readiness {
        widths.insert(readiness, 12.0);
        headers.insert(readiness, "БГ");
    }
    for (index, width) in widths.iter().enumerate() {
        sheet.push_str(&format!(
            "<col min=\"{}\" max=\"{}\" width=\"{width}\" customWidth=\"1\"/>",
            index + 1,
            index + 1
        ));
    }
    let hidden_start = layout.out(17) + 1;
    let hidden_end = if with_exclusions {
        layout.out(EXCLUDE_FROM_COUNTS_COLUMN) + 1
    } else if with_origins {
        layout.out(ATTACHED_FROM_COLUMN) + 1
    } else {
        layout.out((17 + RANKS.len()).max(24 + BATTALION_HEADERS.len()) - 1) + 1
    };
    sheet.push_str(&format!(
        r#"<col min="{hidden_start}" max="{hidden_end}" width="0" hidden="1" customWidth="1"/>"#
    ));
    sheet.push_str(r#"</cols><sheetData><row r="1" ht="18" customHeight="1">"#);
    sheet.push_str(&text_cell(
        0,
        1,
        &format!(
            "БЧС\n{}{}\nстаном на 08:00 год {} року",
            request.unit_name,
            if request.battalion_heading.is_empty() {
                String::new()
            } else {
                format!(" {}", request.battalion_heading)
            },
            request.report_date
        ),
        2,
    ));
    sheet.push_str(&text_cell(
        layout.out(17),
        1,
        "__BCS_BATTALION_HEADING_V1",
        0,
    ));
    sheet.push_str(&text_cell(layout.out(18), 1, &request.battalion_heading, 0));
    sheet.push_str("</row><row r=\"2\" ht=\"44.25\" customHeight=\"1\"/><row r=\"3\">");
    // The full rank list exceeds Excel's 255-character inline limit. Keep it
    // on the existing sheet, entirely outside the visible/printed area.
    for (index, rank) in RANKS.iter().enumerate() {
        sheet.push_str(&text_cell(layout.out(17 + index), 3, rank, 0));
    }
    sheet.push_str("</row><row r=\"4\" ht=\"30\" customHeight=\"1\">");
    for (index, &header) in headers.iter().enumerate() {
        sheet.push_str(&text_cell(index, 4, header, 3));
        merges.push(format!("{}4:{}5", column(index), column(index)));
    }
    sheet.push_str(&text_cell(layout.out(20), 4, "__BCS_KIND_V1", 0));
    if is_battalion {
        for (offset, marker) in BATTALION_HEADERS.iter().enumerate() {
            sheet.push_str(&text_cell(layout.out(24 + offset), 4, marker, 0));
        }
    }
    if with_origins {
        sheet.push_str(&text_cell(
            layout.out(ATTACHED_FROM_COLUMN),
            4,
            ATTACHED_FROM_MARKER,
            0,
        ));
    }
    if with_exclusions {
        sheet.push_str(&text_cell(
            layout.out(EXCLUDE_FROM_COUNTS_COLUMN),
            4,
            EXCLUDE_FROM_COUNTS_MARKER,
            0,
        ));
    }
    sheet.push_str("</row><row r=\"5\" ht=\"30\" customHeight=\"1\">");
    for index in 0..headers.len() {
        sheet.push_str(&text_cell(index, 5, "", 3));
    }
    sheet.push_str("</row><row r=\"6\" ht=\"20\" customHeight=\"1\">");
    sheet.push_str(&text_cell(0, 6, &request.unit_name, 6));
    // Preserve the merged band's right edge in viewers that do not infer it.
    sheet.push_str(&text_cell(layout.out(16), 6, "", 6));
    sheet.push_str("</row>");

    let mut crew_validation_cells = Vec::new();
    let mut seen_crew_people = HashSet::new();
    // Excel shared formulas must never cross a heading row. Assign each
    // contiguous personnel range its own group of four formula IDs.
    let mut personnel_ranges = Vec::new();
    for (index, group) in request
        .blocks
        .chunk_by(|left, right| {
            left.parent.as_ref().map(|parent| parent.order)
                == right.parent.as_ref().map(|parent| parent.order)
        })
        .enumerate()
    {
        let Some((first, last)) = group.first().zip(group.last()) else {
            continue;
        };
        let start = first.start_row;
        let range = (start, last.end_row);
        personnel_ranges.push(range);
        if let Some(parent) = &first.parent {
            let row = start - 1;
            // Use the existing blue, centred unit style. Helpers stay blank so
            // every summary formula ignores this row, including after edits.
            merges.push(format!("A{row}:{last_visible}{row}"));
            sheet.push_str(&format!("<row r=\"{row}\" ht=\"20\" customHeight=\"1\">"));
            sheet.push_str(&text_cell(0, row, parent.name, 6));
            sheet.push_str(&text_cell(layout.out(16), row, "", 6));
            sheet.push_str(&text_cell(layout.out(24), row, &parent.id, 0));
            sheet.push_str(&number_cell(
                layout.out(25),
                row,
                i64::from(parent.strength),
                0,
            ));
            sheet.push_str(&text_cell(layout.out(26), row, BATTALION_HEADING_MARKER, 0));
            sheet.push_str("</row>");
        }
        let formula_id = index * 4;
        let unique_formula = format!(
            r#"IF(AND(${kind}{start}="crew",${name_key}{start}<>""),IF(COUNTIFS(${kind}$7:${kind}{start},"crew",${name_key}$7:${name_key}{start},"="&SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(${name_key}{start},"~","~~"),"*","~*"),"?","~?"))=1,1,0),0)"#
        );
        let (normalized_position_formula, acting_token_formula) =
            temporary_acting_formulas(start, layout);
        let acting_formula = format!(
            r#"IF(${kind}{start}="temporaryActing",1,IF(${kind}{start}="temporary",{acting_token_formula},0))"#
        );
        let canonical_name_formula = format!(
            "TRIM(IFERROR({},UPPER(${full_name}{start})))",
            whitespace_formula(&format!("${full_name}{start}"))
        );
        // Mask the key before both the crew deduplication and headcount checks.
        let canonical_name_formula = if with_exclusions {
            let exclusion = col(EXCLUDE_FROM_COUNTS_COLUMN);
            format!(r#"IF(TRIM(${exclusion}{start})="1","",{canonical_name_formula})"#)
        } else {
            canonical_name_formula
        };
        for block in group {
            let style = style_for(block);
            if block.slots > 1 {
                for index in 0..=layout.out(10) {
                    merges.push(format!(
                        "{}{}:{}{}",
                        column(index),
                        block.start_row,
                        column(index),
                        block.end_row
                    ));
                }
            }
            if block.kind == BlockKind::Crew {
                crew_validation_cells.push(block.start_row);
            }
            let row_height = if is_battalion {
                let lines = block.section.chars().count().div_ceil(12);
                (lines * 18).div_ceil(block.slots).clamp(40, 409)
            } else {
                40
            };
            for (offset, person) in block.people.iter().enumerate() {
                let row = block.start_row + offset;
                let row_height = if person.attached_from.is_some() {
                    let lines = person
                        .note
                        .lines()
                        .map(|line| line.chars().count().div_ceil(note_width).max(1))
                        .sum::<usize>();
                    (lines * 18 + 6).clamp(row_height, 409)
                } else {
                    row_height
                };
                sheet.push_str(&format!(
                    "<row r=\"{row}\" ht=\"{row_height}\" customHeight=\"1\">"
                ));
                if offset == 0 {
                    sheet.push_str(&text_cell(0, row, &block.section, style));
                    sheet.push_str(&text_cell(1, row, &block.crew_strip, style));
                    let crew_name = block.name.to_uppercase();
                    sheet.push_str(&text_cell(
                        2,
                        row,
                        &block.position_name.to_uppercase(),
                        style,
                    ));
                    sheet.push_str(&text_cell(3, row, &block.bro.to_uppercase(), style));
                    sheet.push_str(&text_cell(4, row, &block.work_sector.to_uppercase(), style));
                    sheet.push_str(&text_cell(
                        5,
                        row,
                        if block.kind == BlockKind::Crew {
                            &crew_name
                        } else {
                            ""
                        },
                        style,
                    ));
                    if block.kind == BlockKind::Crew {
                        sheet.push_str(&number_cell(6, row, block.crew_actual as i64, style));
                    } else {
                        sheet.push_str(&text_cell(6, row, "", style));
                    }
                    sheet.push_str(&number_cell(7, row, block.slots as i64, style));
                    sheet.push_str(&text_cell(8, row, &block.status, style));
                    if with_readiness {
                        sheet.push_str(&text_cell(readiness, row, &block.readiness, style));
                    }
                    sheet.push_str(&text_cell(layout.out(9), row, &block.uav_name, style));
                    sheet.push_str(&text_cell(layout.out(10), row, &block.uav_type, style));
                } else {
                    // Keep a styled cell in every merged row. Excel, Numbers and
                    // LibreOffice then render the vertical and bottom borders of
                    // consistently instead of relying on merged-cell inference.
                    for column_index in 0..=layout.out(10) {
                        sheet.push_str(&text_cell(column_index, row, "", style));
                    }
                }
                sheet.push_str(&text_cell(layout.out(11), row, &person.position, style));
                sheet.push_str(&text_cell(layout.out(12), row, &person.rank, style));
                sheet.push_str(&text_cell(
                    layout.out(13),
                    row,
                    &format_full_name(&person.full_name),
                    style,
                ));
                sheet.push_str(&text_cell(layout.out(14), row, &person.duties, style));
                sheet.push_str(&text_cell(layout.out(15), row, &person.location, style));
                sheet.push_str(&text_cell(layout.out(16), row, &person.note, style));
                // Repeat the section on every personnel row for the summary formulas.
                sheet.push_str(&text_cell(layout.out(17), row, &block.section, 0));
                // Mark the first occurrence of every person in a crew. This
                // keeps the visible summary formula simple and compatible with
                // desktop Excel while still preventing duplicate P.I.B. counts.
                let unique_crew_person = block.kind == BlockKind::Crew
                    && !person.counted_name().is_empty()
                    && seen_crew_people.insert(person_key(person.counted_name()));
                sheet.push_str(&shared_formula_cell(
                    layout.out(18),
                    row,
                    &unique_formula,
                    range,
                    formula_id,
                    FormulaCache::Number(i64::from(unique_crew_person)),
                ));
                // A stable header marker is 1 exactly once per crew,
                // so exported crew totals never depend on merged visible cells.
                sheet.push_str(&number_cell(
                    layout.out(19),
                    row,
                    i64::from(block.kind == BlockKind::Crew && offset == 0),
                    0,
                ));
                // Semantic category is independent of its editable display name.
                sheet.push_str(&text_cell(layout.out(20), row, kind_code(block.kind), 0));
                let acting = block.kind == BlockKind::TemporaryActing
                    || (block.kind == BlockKind::Temporary && is_tvo_position(&person.position));
                sheet.push_str(&shared_formula_cell(
                    layout.out(21),
                    row,
                    &acting_formula,
                    range,
                    formula_id + 1,
                    FormulaCache::Number(i64::from(acting)),
                ));
                // Shared formulas keep large workbooks small; splitting text
                // normalization keeps each formula below Excel's nesting limit.
                sheet.push_str(&shared_formula_cell(
                    layout.out(22),
                    row,
                    &normalized_position_formula,
                    range,
                    formula_id + 2,
                    FormulaCache::Text(&normalize_tvo_spaces(&person.position)),
                ));
                sheet.push_str(&shared_formula_cell(
                    layout.out(23),
                    row,
                    &canonical_name_formula,
                    range,
                    formula_id + 3,
                    FormulaCache::Text(&person_key(person.counted_name())),
                ));
                if let Some(parent) = &block.parent {
                    sheet.push_str(&text_cell(layout.out(24), row, &parent.id, 0));
                    sheet.push_str(&number_cell(
                        layout.out(25),
                        row,
                        i64::from(parent.strength),
                        0,
                    ));
                    sheet.push_str(&text_cell(layout.out(26), row, &block.name, 0));
                }
                // A numeric flag avoids wildcard matching on formula-generated
                // empty strings and still tracks edits to the visible name.
                sheet.push_str(&formula_cell(
                    layout.out(COUNTED_COLUMN),
                    row,
                    &format!("IF(LEN(${name_key}{row})>0,1,0)"),
                    i64::from(!person.counted_name().is_empty()),
                    0,
                ));
                if let Some(origin) = person.attached_from.as_deref() {
                    sheet.push_str(&text_cell(layout.out(ATTACHED_FROM_COLUMN), row, origin, 0));
                }
                if person.exclude_from_counts {
                    sheet.push_str(&text_cell(
                        layout.out(EXCLUDE_FROM_COUNTS_COLUMN),
                        row,
                        "1",
                        0,
                    ));
                }
                sheet.push_str("</row>");
                // Avoid materializing a very large worksheet before the writer
                // applies its XML size limit. The destination is still untouched.
                xlsx::validate_export_sheet_size(&sheet)?;
            }
        }
    }

    let summary_row = data_end + 3;
    write_summary(&mut sheet, summary_row, data_end, request, schema, layout)?;
    sheet.push_str("</sheetData>");
    sheet.push_str(&format!(
        "<mergeCells count=\"{}\">{}</mergeCells>",
        merges.len(),
        merges
            .iter()
            .map(|range| format!("<mergeCell ref=\"{range}\"/>"))
            .collect::<String>()
    ));

    let rows_for = |left: &str, right: &str| {
        personnel_ranges
            .iter()
            .map(|(first, last)| format!("{left}{first}:{right}{last}"))
            .collect::<Vec<_>>()
            .join(" ")
    };
    let format_range = rows_for("A", &last_visible);
    let lookup = format!("IFERROR(LOOKUP(2,1/($I${anchor}:$I{anchor}&lt;&gt;&quot;&quot;),$I${anchor}:$I{anchor}),&quot;&quot;)");
    sheet.push_str(&format!(
        "<conditionalFormatting sqref=\"{format_range}\"><cfRule type=\"expression\" dxfId=\"8\" priority=\"1\"><formula>AND(${kind}{anchor}=&quot;crew&quot;,{lookup}=&quot;Працюючий&quot;)</formula></cfRule><cfRule type=\"expression\" dxfId=\"4\" priority=\"2\"><formula>AND(${kind}{anchor}=&quot;crew&quot;,{lookup}=&quot;Формується&quot;)</formula></cfRule><cfRule type=\"expression\" dxfId=\"9\" priority=\"3\"><formula>AND(${kind}{anchor}=&quot;crew&quot;,{lookup}=&quot;Не активний&quot;)</formula></cfRule></conditionalFormatting>"
    ));

    let mut validations = Vec::new();
    if !crew_validation_cells.is_empty() {
        let crew_cells = |column: &str| {
            crew_validation_cells
                .iter()
                .map(|row| format!("{column}{row}"))
                .collect::<Vec<_>>()
                .join(" ")
        };
        validations.push(inline_data_validation(
            &crew_cells("B"),
            crew_strips().iter().map(String::as_str),
            "Оберіть смугу зі списку.",
        )?);
        validations.push(inline_data_validation(
            &crew_cells("I"),
            CREW_STATUSES.iter().copied(),
            "Оберіть статус зі списку.",
        )?);
        if with_readiness {
            validations.push(inline_data_validation(
                &crew_cells(&readiness_col),
                CREW_READINESS,
                "Оберіть БГ або Не БГ.",
            )?);
        }
        validations.push(inline_data_validation(
            &crew_cells(&col(10)),
            UAV_TYPES.iter().copied(),
            "Оберіть тип БпАК зі списку.",
        )?);
    }
    validations.push(data_validation(
        &rows_for(&col(12), &col(12)),
        &format!("${}$3:${}$3", col(17), col(17 + RANKS.len() - 1)),
        "Оберіть військове звання зі списку.",
    ));
    validations.push(inline_data_validation(
        &rows_for(&col(15), &col(15)),
        schema.locations.iter().map(String::as_str),
        "Оберіть місце зі списку.",
    )?);
    sheet.push_str(&format!(
        "<dataValidations count=\"{}\">{}</dataValidations>",
        validations.len(),
        validations.concat()
    ));

    sheet.push_str("<pageMargins left=\"0.25\" right=\"0.25\" top=\"0.3\" bottom=\"0.3\" header=\"0\" footer=\"0\"/><pageSetup paperSize=\"8\" orientation=\"landscape\" fitToWidth=\"1\" fitToHeight=\"0\"/></worksheet>");
    Ok(sheet)
}

fn inline_data_validation<'a>(
    cells: &str,
    values: impl IntoIterator<Item = &'a str>,
    error: &str,
) -> Result<String, String> {
    let values = values.into_iter().collect::<Vec<_>>();
    if values.is_empty() {
        return Err("Випадаючий список не може бути порожнім.".into());
    }
    if values
        .iter()
        .any(|value| value.contains(',') || value.contains('"'))
    {
        return Err("Значення випадаючого списку не може містити кому або лапки.".into());
    }

    // Excel limits a literal data-validation list (including its surrounding
    // quotes) to 255 UTF-16 code units. Longer lists use a same-sheet range.
    let formula = format!("\"{}\"", values.join(","));
    if formula.encode_utf16().count() > 255 {
        return Err("Випадаючий список перевищує обмеження Excel у 255 символів.".into());
    }

    Ok(data_validation(cells, &formula, error))
}

fn data_validation(cells: &str, formula: &str, error: &str) -> String {
    format!(
        "<dataValidation type=\"list\" allowBlank=\"1\" showErrorMessage=\"1\" errorStyle=\"stop\" errorTitle=\"Недопустиме значення\" error=\"{}\" sqref=\"{}\"><formula1>{}</formula1></dataValidation>",
        esc(error),
        esc(cells),
        esc(formula),
    )
}

fn countifs_formula(
    layout: BcsColumns,
    data_end: usize,
    extra_pairs: &[(usize, &str)],
    exclude_absent: bool,
) -> String {
    let counted = column(layout.out(COUNTED_COLUMN));
    let place = column(layout.out(15));
    let mut formula = format!("COUNTIFS(${counted}$7:${counted}${data_end},1");
    for &(index, criterion) in extra_pairs {
        let column = column(layout.out(index));
        formula.push_str(&format!(
            ",${column}$7:${column}${data_end},\"{}\"",
            formula_text(criterion)
        ));
    }
    if exclude_absent {
        for location in ABSENT_LOCATIONS {
            formula.push_str(&format!(
                ",${place}$7:${place}${data_end},\"{}\"",
                formula_text(&format!("<>{location}"))
            ));
        }
    }
    formula.push(')');
    formula
}

fn formula_text(value: &str) -> String {
    value.replace('"', "\"\"")
}

fn capitalize_first_letter(value: &str) -> String {
    let mut result = String::with_capacity(value.len());
    let mut capitalized = false;
    for character in value.chars() {
        if !capitalized && character.is_alphabetic() {
            result.extend(character.to_uppercase());
            capitalized = true;
        } else {
            result.push(character);
        }
    }
    result
}

fn is_external_kind(kind: BlockKind) -> bool {
    matches!(
        kind,
        BlockKind::Attached
            | BlockKind::OperationalSubordination
            | BlockKind::Temporary
            | BlockKind::TemporaryActing
    )
}

fn crew_status_group(status: &str) -> &'static str {
    let normalized = status.to_uppercase().replace(' ', "");
    if normalized.starts_with("ФОРМ") {
        "forming"
    } else if normalized.starts_with("ПРАЦ") || normalized == "АКТИВНИЙ" {
        "working"
    } else {
        "inactive"
    }
}

fn crew_status_formulas(layout: BcsColumns, data_end: usize) -> (String, String, String) {
    let crew = column(layout.out(19));
    let crew_count = crew_count_formula(layout, data_end);
    let forming =
        format!("COUNTIFS(${crew}$7:${crew}${data_end},1,$I$7:$I${data_end},\"Формується\")");
    let working = format!(
        "COUNTIFS(${crew}$7:${crew}${data_end},1,$I$7:$I${data_end},\"Працюючий\")+COUNTIFS(${crew}$7:${crew}${data_end},1,$I$7:$I${data_end},\"Активний\")"
    );
    let inactive = format!("({crew_count})-({forming})-({working})");
    (forming, working, inactive)
}

fn crew_count_formula(layout: BcsColumns, data_end: usize) -> String {
    let crew = column(layout.out(19));
    format!("SUM(${crew}$7:${crew}${data_end})")
}

fn crew_personnel_formula(layout: BcsColumns, data_end: usize) -> String {
    let first_person = column(layout.out(18));
    format!("SUM(${first_person}$7:${first_person}${data_end})")
}

fn write_summary(
    sheet: &mut String,
    summary: usize,
    data_end: usize,
    request: &PreparedRequest,
    schema: &Schema,
    layout: BcsColumns,
) -> Result<(), String> {
    let [aircraft, crew, acting, counted] =
        [10, 19, 21, COUNTED_COLUMN].map(|i| column(layout.out(i)));
    let all_people = request
        .blocks
        .iter()
        .flat_map(|block| block.people.iter().map(move |person| (block, person)))
        .filter(|(_, person)| !person.counted_name().is_empty())
        .collect::<Vec<_>>();
    let temp_acting = |block: &&PreparedBlock, person: &&PersonInput| {
        block.kind == BlockKind::TemporaryActing
            || (block.kind == BlockKind::Temporary && is_tvo_position(&person.position))
    };
    let is_temporary = |block: &&PreparedBlock| {
        matches!(
            block.kind,
            BlockKind::Temporary | BlockKind::TemporaryActing
        )
    };
    let is_own = |block: &&PreparedBlock, person: &&PersonInput| {
        !is_external_kind(block.kind) && person.attached_from.is_none()
    };
    let by_list = all_people
        .iter()
        .filter(|(block, person)| is_own(block, person) || temp_acting(block, person))
        .count() as i64;
    let present = all_people
        .iter()
        .filter(|(block, person)| {
            is_own(block, person) && !ABSENT_LOCATIONS.contains(&person.location.as_str())
        })
        .count() as i64;
    let count_own_location = |location: &str| {
        all_people
            .iter()
            .filter(|(block, person)| is_own(block, person) && person.location == location)
            .count() as i64
    };
    let count_all_location = |location: &str| {
        all_people
            .iter()
            .filter(|(_, person)| person.location == location)
            .count() as i64
    };

    // Match the cached totals without changing the hidden crew category.
    // Keep legacy sheets free of references to an unused origin column.
    let mut own_criteria = vec![
        (20, "<>attached"),
        (20, "<>operationalSubordination"),
        (20, "<>temporary"),
        (20, "<>temporaryActing"),
    ];
    let mut attached_formula = countifs_formula(layout, data_end, &[(20, "attached")], false);
    if all_people
        .iter()
        .any(|(block, person)| block.kind == BlockKind::Crew && person.attached_from.is_some())
    {
        own_criteria.push((ATTACHED_FROM_COLUMN, ""));
        attached_formula.push('+');
        attached_formula.push_str(&countifs_formula(
            layout,
            data_end,
            &[(20, "crew"), (ATTACHED_FROM_COLUMN, "?*")],
            false,
        ));
    }
    let own_normal_formula = countifs_formula(layout, data_end, &own_criteria, false);
    let temp_acting_formula =
        format!("SUMIFS(${acting}$7:${acting}${data_end},${counted}$7:${counted}${data_end},1)");
    let temporary_formula = format!(
        "{}+{}",
        countifs_formula(layout, data_end, &[(20, "temporary")], false),
        countifs_formula(layout, data_end, &[(20, "temporaryActing")], false),
    );
    let present_normal_formula = countifs_formula(layout, data_end, &own_criteria, true);
    let own_location_formula = |location: &str| {
        let mut criteria = own_criteria.clone();
        criteria.insert(0, (15, location));
        countifs_formula(layout, data_end, &criteria, false)
    };
    let main = vec![
        (
            "По штату".to_string(),
            None,
            request.authorized_strength as i64,
        ),
        (
            "По списку".to_string(),
            Some(format!("{own_normal_formula}+{temp_acting_formula}")),
            by_list,
        ),
        (
            "В наявності".to_string(),
            Some(present_normal_formula),
            present,
        ),
        (
            "Відпустка".to_string(),
            Some(own_location_formula("ВІДП")),
            count_own_location("ВІДП"),
        ),
        (
            "Шпиталь".to_string(),
            Some(format!(
                "{}+{}",
                own_location_formula("ЛІК"),
                own_location_formula("ВЛК")
            )),
            count_own_location("ЛІК") + count_own_location("ВЛК"),
        ),
        (
            "Відрядження".to_string(),
            Some(format!(
                "{}+{}",
                own_location_formula("НАВЧ"),
                own_location_formula("ВІДР")
            )),
            count_own_location("НАВЧ") + count_own_location("ВІДР"),
        ),
        (
            "Відкомандировані".to_string(),
            Some(own_location_formula("Відкомандировані")),
            count_own_location("Відкомандировані"),
        ),
        (
            "Прикомандировані".to_string(),
            Some(attached_formula),
            all_people
                .iter()
                .filter(|(block, person)| {
                    block.kind == BlockKind::Attached || person.attached_from.is_some()
                })
                .count() as i64,
        ),
        (
            "Оперативне підпорядкування".to_string(),
            Some(countifs_formula(
                layout,
                data_end,
                &[(20, "operationalSubordination")],
                false,
            )),
            all_people
                .iter()
                .filter(|(block, _)| block.kind == BlockKind::OperationalSubordination)
                .count() as i64,
        ),
        (
            "ПТЗ Новостав".to_string(),
            Some(own_location_formula("ПТЗ Новостав")),
            count_own_location("ПТЗ Новостав"),
        ),
        (
            "СЗЧ".to_string(),
            Some(own_location_formula("СЗЧ")),
            count_own_location("СЗЧ"),
        ),
        (
            "Тимчасово прибулі".to_string(),
            Some(temporary_formula),
            all_people
                .iter()
                .filter(|(block, _)| is_temporary(block))
                .count() as i64,
        ),
        (
            "Тимчасово прибулі з ТВО".to_string(),
            Some(temp_acting_formula),
            all_people
                .iter()
                .filter(|(block, person)| temp_acting(block, person))
                .count() as i64,
        ),
    ];

    let unique_crew_personnel = all_people
        .iter()
        .filter(|(block, _)| block.kind == BlockKind::Crew)
        .map(|(_, person)| person_key(&person.full_name))
        .collect::<HashSet<_>>()
        .len() as i64;
    let crew_personnel_formula = crew_personnel_formula(layout, data_end);
    let crew_count_formula = crew_count_formula(layout, data_end);
    let total_crews = request
        .blocks
        .iter()
        .filter(|block| block.kind == BlockKind::Crew)
        .count() as i64;
    let forming_crews = request
        .blocks
        .iter()
        .filter(|block| {
            block.kind == BlockKind::Crew && crew_status_group(&block.status) == "forming"
        })
        .count() as i64;
    let working_crews = request
        .blocks
        .iter()
        .filter(|block| {
            block.kind == BlockKind::Crew && crew_status_group(&block.status) == "working"
        })
        .count() as i64;
    let inactive_crews = total_crews - forming_crews - working_crews;

    let mut functional = vec![
        (
            "Екіпажів (ос-загально)".to_string(),
            crew_personnel_formula,
            unique_crew_personnel,
        ),
        (
            "Екіпажів (загально)".to_string(),
            crew_count_formula,
            total_crews,
        ),
    ];
    for uav_type in SUMMARY_UAV_TYPES {
        let crew_count = request
            .blocks
            .iter()
            .filter(|block| block.kind == BlockKind::Crew && block.uav_type == uav_type)
            .count() as i64;
        if crew_count == 0 {
            continue;
        }
        functional.push((
            format!("Екіпажів — {uav_type}"),
            format!(
                "COUNTIFS(${crew}$7:${crew}${data_end},1,${aircraft}$7:${aircraft}${data_end},\"{}\")",
                formula_text(uav_type)
            ),
            crew_count,
        ));
    }
    let (forming_formula, working_formula, inactive_formula) =
        crew_status_formulas(layout, data_end);
    functional.push((
        "Екіпажів — Формуються".to_string(),
        forming_formula.clone(),
        forming_crews,
    ));
    functional.push((
        "Екіпажів — Працюючі".to_string(),
        working_formula.clone(),
        working_crews,
    ));
    functional.push((
        "Екіпажів — Не активні".to_string(),
        inactive_formula,
        inactive_crews,
    ));
    // Cached totals need only a single pass even for many distinct sections.
    let mut present_by_section = HashMap::new();
    for (block, person) in &all_people {
        if block.kind != BlockKind::Crew
            && !is_external_kind(block.kind)
            && !ABSENT_LOCATIONS.contains(&person.location.as_str())
        {
            *present_by_section
                .entry(block.section.as_str())
                .or_insert(0i64) += 1;
        }
    }
    let mut seen_sections = HashSet::new();
    for block in &request.blocks {
        if block.kind == BlockKind::Crew
            || is_external_kind(block.kind)
            || !seen_sections.insert(block.section.clone())
        {
            continue;
        }
        functional.push((
            block.section.clone(),
            countifs_formula(
                layout,
                data_end,
                &[
                    (17, &literal_criterion(&block.section)),
                    (20, "<>crew"),
                    (20, "<>attached"),
                    (20, "<>operationalSubordination"),
                    (20, "<>temporary"),
                    (20, "<>temporaryActing"),
                ],
                true,
            ),
            present_by_section
                .get(block.section.as_str())
                .copied()
                .unwrap_or(0),
        ));
    }

    sheet.push_str(&format!(
        "<row r=\"{summary}\" ht=\"25\" customHeight=\"1\">{}{}</row>",
        text_cell(5, summary, &format!("БЧС {}:", request.unit_name), 5),
        text_cell(layout.out(9), summary, "БЧС по функціоналу:", 5)
    ));
    // The third title is appended separately to keep the format string readable.
    let insert_at = sheet
        .rfind("</row>")
        .ok_or_else(|| "Не вдалося сформувати підсумок.".to_string())?;
    sheet.insert_str(
        insert_at,
        &text_cell(layout.out(12), summary, "Де знаходиться", 5),
    );

    let row_count = main
        .len()
        .max(functional.len())
        .max(schema.locations.len() + 2);
    for index in 0..row_count {
        let row = summary + index + 1;
        sheet.push_str(&format!("<row r=\"{row}\" ht=\"24\" customHeight=\"1\">"));
        if let Some((label, formula, cached)) = main.get(index) {
            sheet.push_str(&text_cell(5, row, label, 3));
            if let Some(formula) = formula {
                sheet.push_str(&formula_cell(6, row, formula, *cached, 3));
            } else {
                sheet.push_str(&number_cell(6, row, *cached, 3));
            }
        }
        if let Some((label, formula, cached)) = functional.get(index) {
            sheet.push_str(&text_cell(layout.out(9), row, label, 3));
            sheet.push_str(&formula_cell(layout.out(10), row, formula, *cached, 3));
        }
        if let Some(location) = schema.locations.get(index) {
            let cached = count_all_location(location);
            let formula = countifs_formula(layout, data_end, &[(15, location)], false);
            sheet.push_str(&text_cell(layout.out(12), row, location, 3));
            sheet.push_str(&formula_cell(layout.out(13), row, &formula, cached, 3));
        } else if index == schema.locations.len() {
            let cached = all_people
                .iter()
                .filter(|(_, person)| {
                    person.location.is_empty() || !schema.locations.contains(&person.location)
                })
                .count() as i64;
            let known_total = schema
                .locations
                .iter()
                .map(|location| countifs_formula(layout, data_end, &[(15, location)], false))
                .collect::<Vec<_>>()
                .join("+");
            let formula = format!("SUM(${counted}$7:${counted}${data_end})-({known_total})");
            sheet.push_str(&text_cell(layout.out(12), row, "Не вказано / інше", 3));
            sheet.push_str(&formula_cell(layout.out(13), row, &formula, cached, 3));
        } else if index == schema.locations.len() + 1 {
            sheet.push_str(&text_cell(layout.out(12), row, "Загалом", 3));
            sheet.push_str(&formula_cell(
                layout.out(13),
                row,
                &format!("SUM(${counted}$7:${counted}${data_end})"),
                all_people.len() as i64,
                3,
            ));
        }
        sheet.push_str("</row>");
    }
    Ok(())
}

#[cfg(test)]
#[path = "generator_calculation_tests.rs"]
mod calculation_regression_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs::File,
        io::Read,
        path::{Path, PathBuf},
    };
    use zip::ZipArchive;

    fn blocks() -> Vec<StructureBlock> {
        vec![
            StructureBlock {
                id: "management".into(),
                battalion_unit: None,
                battalion_strength: None,
                kind: BlockKind::CompanyManagement,
                name: "Управління".into(),
                crew_strip: String::new(),
                position_name: String::new(),
                slots: 2,
                status: None,
                uav_type: None,
                bro: String::new(),
                work_sector: String::new(),
                uav_name: String::new(),
                crew_actual: 0,
                readiness: None,
            },
            StructureBlock {
                id: "crew-1".into(),
                battalion_unit: None,
                battalion_strength: None,
                kind: BlockKind::Crew,
                name: "екіпаж альфа".into(),
                crew_strip: String::new(),
                position_name: "позиція альфа".into(),
                slots: 3,
                status: Some("Працюючий".into()),
                uav_type: Some("ФПВ".into()),
                bro: "бро-1".into(),
                work_sector: "сектор-1".into(),
                uav_name: "Назва БпАК".into(),
                crew_actual: 4,
                readiness: None,
            },
        ]
    }

    fn complete_people() -> Vec<PersonInput> {
        [
            ("management", "КОМАНДИРЕНКО Один"),
            ("management", "СЕРЖАНТЕНКО Два"),
            ("crew-1", "ІВАНОВ Три"),
            ("crew-1", "ПЕТРЕНКО Чотири"),
            ("crew-1", "СИДОРЕНКО П’ять"),
        ]
        .into_iter()
        .map(|(block_id, full_name)| PersonInput {
            block_id: block_id.into(),
            rank: "солдат".into(),
            full_name: full_name.into(),
            location: "На позиції".into(),
            ..PersonInput::default()
        })
        .collect()
    }

    fn read_entry(path: &Path, name: &str) -> String {
        let file = File::open(path).unwrap();
        let mut archive = ZipArchive::new(file).unwrap();
        let mut value = String::new();
        archive
            .by_name(name)
            .unwrap()
            .read_to_string(&mut value)
            .unwrap();
        value
    }

    fn entry_names(path: &Path) -> Vec<String> {
        let file = File::open(path).unwrap();
        let mut archive = ZipArchive::new(file).unwrap();
        (0..archive.len())
            .map(|index| archive.by_index(index).unwrap().name().to_string())
            .collect()
    }

    #[test]
    fn worksheet_columns_continue_past_z_for_hidden_rank_values() {
        for (index, expected) in [
            (0, "A"),
            (25, "Z"),
            (26, "AA"),
            (34, "AI"),
            (701, "ZZ"),
            (702, "AAA"),
            (16383, "XFD"),
        ] {
            assert_eq!(column(index), expected);
        }
    }

    fn summary_value(xml: &str, label: &str) -> i64 {
        let marker = format!(">{}</t>", esc(label));
        let label_at = xml
            .rfind(&marker)
            .unwrap_or_else(|| panic!("missing label: {label}"));
        let after_label = &xml[label_at + marker.len()..];
        let value_start = after_label.find("<v>").unwrap() + 3;
        let value_end = after_label[value_start..].find("</v>").unwrap() + value_start;
        after_label[value_start..value_end].parse().unwrap()
    }

    #[test]
    fn configurable_battalion_heading_roundtrips_through_xlsx_without_replacing_data() {
        let directory = tempfile::tempdir().unwrap();
        for (index, heading) in [
            "419 Окремого Полку Безпілотних Систем",
            "",
            "2 Батальйон Безпілотних Авіаційних Комплексів",
        ]
        .into_iter()
        .enumerate()
        {
            let path = directory.path().join(format!("heading-{index}.xlsx"));
            export_template_with_heading(
                TemplateRequest {
                    unit_name: "УМОВНА РОТА".into(),
                    report_date: "09.12.2026".into(),
                    structure_type: StructureType::Company,
                    authorized_strength: 5,
                    blocks: blocks(),
                    output_path: path.to_string_lossy().into_owned(),
                },
                heading.into(),
            )
            .unwrap();
            let sheet = read_entry(&path, "xl/worksheets/sheet1.xml");
            let title = format!("УМОВНА РОТА {heading}");
            assert!(sheet.contains(&format!("БЧС\n{}\nстаном на", title.trim())));
            assert!(sheet.contains("__BCS_BATTALION_HEADING_V1"));
            let imported =
                crate::editor_import::import_bcs_editor(path.to_string_lossy().into_owned())
                    .unwrap();
            let imported = serde_json::to_value(imported).unwrap();
            assert_eq!(imported["battalionHeading"], heading);
            assert_eq!(imported["unitName"], "УМОВНА РОТА");
        }
        for heading in ["x".repeat(501), "УМОВНИЙ\nПІДРОЗДІЛ".into()] {
            let output = directory.path().join("invalid.xlsx");
            assert!(export_template_with_heading(
                TemplateRequest {
                    unit_name: "УМОВНА РОТА".into(),
                    report_date: "09.12.2026".into(),
                    structure_type: StructureType::Company,
                    authorized_strength: 5,
                    blocks: blocks(),
                    output_path: output.to_string_lossy().into_owned(),
                },
                heading
            )
            .is_err());
            assert!(!output.exists());
        }
    }

    #[test]
    fn exports_blank_template_with_validations_and_formulas() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("template.xlsx");
        export_template(TemplateRequest {
            unit_name: "ТЕСТОВИЙ ПІДРОЗДІЛ".into(),
            report_date: "08.10.2026".into(),
            structure_type: StructureType::Company,
            authorized_strength: 5,
            blocks: blocks(),
            output_path: path.to_string_lossy().into_owned(),
        })
        .unwrap();

        let workbook = read_entry(&path, "xl/workbook.xml");
        let sheet = read_entry(&path, "xl/worksheets/sheet1.xml");
        let styles = read_entry(&path, "xl/styles.xml");
        let names = entry_names(&path);
        assert!(workbook.contains("<sheet name=\"БЧС\""));
        assert!(workbook.contains("calcMode=\"auto\""));
        assert!(!workbook.contains("Довідники"));
        assert!(!workbook.contains("Аналітика"));
        assert_eq!(workbook.matches("<sheet ").count(), 1);
        assert!(!workbook.contains("<definedNames>"));
        assert!(!workbook.contains("name=\"Locations\""));
        assert!(!workbook.contains("name=\"Ranks\""));
        assert_eq!(
            names
                .iter()
                .filter(|name| name.starts_with("xl/worksheets/sheet"))
                .count(),
            1
        );
        assert!(!names.iter().any(|name| name == "xl/worksheets/sheet2.xml"));
        assert!(sheet.contains(&text_cell(1, 4, "Смуга", 3)));
        assert!(sheet.contains(&text_cell(2, 4, "Назва позиції", 3)));
        assert!(sheet.contains(r#"<mergeCell ref="B7:B9"/>"#));
        assert!(sheet.contains(r#"sqref="B7"><formula1>&quot;119 обр ТрО,115 обр ТрО,105 обр ТрО,4 прикз,22 ОМБр&quot;</formula1>"#));
        assert!(sheet.contains(r#"sqref="I7""#));
        assert!(sheet.contains(r#"sqref="K7""#));
        assert!(sheet.contains("sqref=\"M7:M11\""));
        assert!(sheet.contains("sqref=\"P7:P11\""));
        assert!(sheet.contains("<formula1>&quot;Працюючий,Формується,Не активний&quot;</formula1>"));
        assert!(sheet.contains("Літаковий Ударний"));
        assert!(sheet.contains("ПТЗ Новостав"));
        assert!(sheet.contains("старший майстер-сержант"));
        assert!(sheet.contains("<formula1>$R$3:$AJ$3</formula1>"));
        for (index, rank) in RANKS.iter().enumerate() {
            assert!(sheet.contains(&text_cell(17 + index, 3, rank, 0)));
        }
        assert!(!sheet.contains("<formula1>CrewStatuses</formula1>"));
        assert!(!sheet.contains("<formula1>UavTypes</formula1>"));
        assert!(!sheet.contains("<formula1>Locations</formula1>"));
        assert!(!sheet.contains("<formula1>Ranks</formula1>"));
        assert!(!sheet.contains("COUNTA(N9:N11)"));
        assert!(sheet.contains("<c r=\"G7\" s=\"171\"><v>4</v></c>"));
        assert!(sheet.contains("SUM($S$7:$S$11)"));
        assert!(sheet.contains("COUNTIFS($U$7:$U7,&quot;crew&quot;,$X$7:$X7"));
        assert!(sheet.contains("Оперативне підпорядкування"));
        assert!(sheet.contains("SUMIFS($V$7:$V$11,$AB$7:$AB$11,1)"));
        assert!(sheet.contains("ЕКІПАЖ АЛЬФА"));
        assert!(sheet.contains("ПОЗИЦІЯ АЛЬФА"));
        assert!(sheet.contains("БРО-1"));
        assert!(sheet.contains("СЕКТОР-1"));
        assert!(sheet.contains("Назва БпАК"));
        assert!(sheet.contains("conditionalFormatting"));
        assert!(sheet.contains("<row r=\"1\" ht=\"18\" customHeight=\"1\">"));
        assert!(sheet.contains("<row r=\"2\" ht=\"44.25\" customHeight=\"1\"/>"));
        assert!(sheet.contains("БЧС\nТЕСТОВИЙ ПІДРОЗДІЛ\nстаном на"));
        assert!(sheet.contains("<c r=\"Q6\" s=\"6\""));
        assert!(styles.contains("<fgColor rgb=\"FFD7E48D\"/><bgColor rgb=\"FFD7E48D\"/>"));
        assert!(styles.contains("<fgColor rgb=\"FFFDEADA\"/><bgColor rgb=\"FFFDEADA\"/>"));
        assert!(!styles.contains("<fgColor rgb=\"FFD7E48D\"/><bgColor rgb=\"FF000000\"/>"));
        assert!(!sheet.contains("ТЕСТОВИЙ ПІДРОЗДІЛ (Рота)"));
        assert!(sheet.contains("<col min=\"18\" max=\"36\" width=\"0\" hidden=\"1\""));
        assert!(sheet.contains("<mergeCell ref=\"A7:A9\"/>"));
        assert!(sheet.contains("<c r=\"A8\" s=\"171\""));
        assert!(sheet.contains("<c r=\"K9\" s=\"171\""));
        assert!(sheet.contains("$U$7:$U$11"));
        assert!(!sheet.contains("Реко та облаштування"));
        assert!(sheet.contains("Реко"));
        assert!(sheet.contains("Облаштування"));
        assert!(!sheet.contains("ОСОБА-"));
        assert!(sheet.contains("<c r=\"F14\" s=\"5\""));
        assert!(sheet.contains("<c r=\"F15\" s=\"3\""));
        assert!(sheet.contains("<c r=\"G15\" s=\"3\""));
        assert!(!sheet.contains("<c r=\"H15\" s=\"3\""));

        let crew_position = sheet.find("ПОЗИЦІЯ АЛЬФА").unwrap();
        let management = sheet.find("Управління роти").unwrap();
        assert!(crew_position < management);
    }

    #[test]
    fn exports_empty_template_with_default_block_names_and_blank_crew_details() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("empty.xlsx");
        let mut empty_blocks = blocks();
        for block in &mut empty_blocks {
            block.name.clear();
            block.position_name.clear();
            block.bro.clear();
            block.work_sector.clear();
            block.uav_name.clear();
        }

        export_template(TemplateRequest {
            unit_name: "1 РУБАК".into(),
            report_date: "08.10.2026".into(),
            structure_type: StructureType::Company,
            authorized_strength: 5,
            blocks: empty_blocks,
            output_path: path.to_string_lossy().into_owned(),
        })
        .unwrap();

        let sheet = read_entry(&path, "xl/worksheets/sheet1.xml");
        assert!(sheet.contains("ЕКІПАЖ"));
        assert!(sheet.contains("Управління роти"));
    }

    #[test]
    fn exports_position_metadata_only_for_crews_and_preserves_personnel_jobs() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("noncrew-positions.xlsx");
        let mut positioned_blocks = blocks();
        positioned_blocks[0].crew_strip = "115 обр ТрО".into();
        positioned_blocks[1].crew_strip = "22 ОМБр".into();
        positioned_blocks[0].position_name = " позиція управління ".into();
        positioned_blocks[0].bro = " бро управління ".into();
        positioned_blocks[0].work_sector = " сектор управління ".into();
        positioned_blocks[0].uav_name = "Зайві дані БпАК".into();
        positioned_blocks.push(StructureBlock {
            id: "department".into(),
            battalion_unit: None,
            battalion_strength: None,
            kind: BlockKind::Department,
            name: "Відділення".into(),
            crew_strip: String::new(),
            position_name: "позиція відділення".into(),
            slots: 1,
            status: None,
            uav_type: None,
            bro: "бро відділення".into(),
            work_sector: "сектор відділення".into(),
            uav_name: "Ще зайві дані БпАК".into(),
            crew_actual: 0,
            readiness: None,
        });
        let mut people = complete_people();
        people[0].position = "Командир".into();
        people.push(PersonInput {
            position: "Механік".into(),
            block_id: "department".into(),
            rank: "солдат".into(),
            full_name: "КОВАЛЬ Іван".into(),
            location: "ПУ".into(),
            ..PersonInput::default()
        });
        let prepared = prepare(
            "1 РУБАК".into(),
            "08.10.2026".into(),
            StructureType::Company,
            6,
            positioned_blocks,
            people,
            true,
            path.to_string_lossy().into_owned(),
        )
        .unwrap();

        export_prepared(&prepared).unwrap();
        let sheet = read_entry(&path, "xl/worksheets/sheet1.xml");
        for (id, name, bro, sector, job) in [
            ("management", "", "", "", "Командир"),
            ("department", "", "", "", "Механік"),
            ("crew-1", "позиція альфа", "бро-1", "сектор-1", ""),
        ] {
            let block = prepared.blocks.iter().find(|block| block.id == id).unwrap();
            let strip = if block.kind == BlockKind::Crew {
                "22 ОМБр"
            } else {
                ""
            };
            assert_eq!(block.crew_strip, strip);
            assert!(sheet.contains(&text_cell(1, block.start_row, strip, style_for(block))));
            assert_eq!(block.position_name, name);
            assert_eq!(block.bro, bro);
            assert_eq!(block.work_sector, sector);
            if block.kind != BlockKind::Crew {
                assert!(block.uav_name.is_empty());
            }
            assert!(sheet.contains(&text_cell(11, block.start_row, job, style_for(block))));
            for (column_index, expected) in [(2, name), (3, bro), (4, sector)] {
                assert!(sheet.contains(&text_cell(
                    column_index,
                    block.start_row,
                    &expected.to_uppercase(),
                    style_for(block),
                )));
            }
        }
        assert!(!sheet.contains("Зайві дані БпАК"));
        assert!(!sheet.contains("Ще зайві дані БпАК"));
        assert_eq!(summary_value(&sheet, "По списку"), 6);
    }

    #[test]
    fn field_lengths_use_characters_and_locate_the_original_block_and_row() {
        let validate = |blocks, people| {
            prepare(
                "Тест".into(),
                "03.12.2026".into(),
                StructureType::Company,
                5,
                blocks,
                people,
                true,
                "output.xlsx".into(),
            )
        };
        let boundary = "І".repeat(250);
        let mut data = blocks();
        let mut people = complete_people();
        data[1].uav_name = boundary.clone();
        people[3].position = format!(" {boundary} ");
        people[3].full_name = boundary.clone();
        let result = validate(data.clone(), people.clone()).unwrap();
        assert_eq!(result.blocks[0].uav_name, boundary);
        assert_eq!(result.blocks[0].people[1].position, boundary);
        assert_eq!(result.blocks[0].people[1].full_name, boundary);

        let too_long = "І".repeat(251);
        for label in ["Посада по штату", "П.І.Б.", "Назва БпАК екіпажу"]
        {
            let mut input = people.clone();
            let mut sections = data.clone();
            match label {
                "Посада по штату" => input[3].position = too_long.clone(),
                "П.І.Б." => input[3].full_name = too_long.clone(),
                _ => sections[1].uav_name = too_long.clone(),
            }
            let error = validate(sections, input).unwrap_err();
            assert!(error.contains("БЧС, блок №2"));
            if label != "Назва БпАК екіпажу" {
                assert!(error.contains("рядок №2"));
            }
            assert!(error.contains(label));
            assert!(error.contains("введено 251, максимум 250 символів"));
            assert!(!error.contains(&boundary));
            assert!(!error.contains(&data[1].name));
        }
    }

    #[test]
    fn rejects_unknown_crew_strip_before_creating_template() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("invalid-strip.xlsx");
        let mut structure = blocks();
        structure[0].crew_strip = "Застаріле поле".into();
        structure[1].crew_strip = "БРО-1".into();
        let error = export_template(TemplateRequest {
            unit_name: "ТЕСТ".into(),
            report_date: "08.10.2026".into(),
            structure_type: StructureType::Company,
            authorized_strength: 5,
            blocks: structure,
            output_path: path.to_string_lossy().into_owned(),
        })
        .unwrap_err();
        assert!(error.contains("блок №2"));
        assert!(error.contains("Смуга"));
        assert!(!path.exists());
    }

    #[test]
    fn validates_position_metadata_only_for_crews_in_templates() {
        let directory = tempfile::tempdir().unwrap();
        for invalid_bro in [true, false] {
            let mut positioned_blocks = blocks();
            positioned_blocks[0].position_name = "Стара позиція\u{1}".into();
            positioned_blocks[0].bro = "БРО\u{1}".into();
            positioned_blocks[0].work_sector = "Сектор\u{1}".into();
            if invalid_bro {
                positioned_blocks[1].bro = "БРО\u{1}".into();
            } else {
                positioned_blocks[1].work_sector = "Сектор\u{1}".into();
            }
            let error = export_template(TemplateRequest {
                unit_name: "1 РУБАК".into(),
                report_date: "08.10.2026".into(),
                structure_type: StructureType::Company,
                authorized_strength: 5,
                blocks: positioned_blocks,
                output_path: directory
                    .path()
                    .join("invalid.xlsx")
                    .to_string_lossy()
                    .into_owned(),
            })
            .unwrap_err();
            assert!(error.contains("БЧС, блок №2"));
            assert!(error.contains(if invalid_bro {
                "БРО позиції"
            } else {
                "Сектор роботи позиції"
            }));
            assert!(error.contains("містить недопустимий символ"));
        }
    }

    #[test]
    fn keeps_other_block_single_sentence_cased_and_reference_colored() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("other-block.xlsx");
        let mut other_blocks = blocks();
        other_blocks.push(StructureBlock {
            id: "other".into(),
            battalion_unit: None,
            battalion_strength: None,
            kind: BlockKind::Custom,
            name: "інші підрозділи".into(),
            crew_strip: String::new(),
            position_name: String::new(),
            slots: 1,
            status: None,
            uav_type: None,
            bro: String::new(),
            work_sector: String::new(),
            uav_name: String::new(),
            crew_actual: 0,
            readiness: None,
        });

        export_template(TemplateRequest {
            unit_name: "1 РУБАК".into(),
            report_date: "08.10.2026".into(),
            structure_type: StructureType::Company,
            authorized_strength: 6,
            blocks: other_blocks.clone(),
            output_path: path.to_string_lossy().into_owned(),
        })
        .unwrap();

        let sheet = read_entry(&path, "xl/worksheets/sheet1.xml");
        let styles = read_entry(&path, "xl/styles.xml");
        assert!(sheet.contains("<c r=\"A12\" s=\"177\""));
        assert!(sheet.contains("Інші підрозділи"));
        assert!(!sheet.contains("ІНШІ ПІДРОЗДІЛИ"));
        assert!(styles.contains("<fgColor rgb=\"FFD7E4BD\"/><bgColor indexed=\"64\"/>"));

        other_blocks.push(StructureBlock {
            id: "other-duplicate".into(),
            ..other_blocks.last().unwrap().clone()
        });
        let error = export_template(TemplateRequest {
            unit_name: "1 РУБАК".into(),
            report_date: "08.10.2026".into(),
            structure_type: StructureType::Company,
            authorized_strength: 7,
            blocks: other_blocks,
            output_path: path.to_string_lossy().into_owned(),
        })
        .unwrap_err();
        assert!(error.contains("Блок «Інші» можна додати лише один раз"));
    }

    #[test]
    fn exported_summary_matches_the_editor_for_seven_multi_person_crews() {
        let directory = tempfile::tempdir().unwrap();
        let path = std::env::var_os("BCS_PARITY_OUTPUT")
            .map(PathBuf::from)
            .unwrap_or_else(|| directory.path().join("crew-parity.xlsx"));
        let mut parity_blocks = vec![StructureBlock {
            id: "management".into(),
            battalion_unit: None,
            battalion_strength: None,
            kind: BlockKind::CompanyManagement,
            name: "Управління роти".into(),
            crew_strip: String::new(),
            position_name: String::new(),
            slots: 1,
            status: None,
            uav_type: None,
            bro: String::new(),
            work_sector: String::new(),
            uav_name: String::new(),
            crew_actual: 0,
            readiness: None,
        }];
        for index in 0..7 {
            parity_blocks.push(StructureBlock {
                id: format!("crew-{index}"),
                battalion_unit: None,
                battalion_strength: None,
                kind: BlockKind::Crew,
                name: format!("Екіпаж {}", index + 1),
                crew_strip: crew_strips()[index % crew_strips().len()].clone(),
                position_name: String::new(),
                slots: 2,
                status: Some(
                    if index < 4 {
                        "Працюючий"
                    } else {
                        "Не активний"
                    }
                    .into(),
                ),
                uav_type: Some("Літаковий Розвідувальний".into()),
                bro: String::new(),
                work_sector: String::new(),
                uav_name: String::new(),
                crew_actual: 2,
                readiness: None,
            });
        }
        let mut people = vec![PersonInput {
            block_id: "management".into(),
            rank: "капітан".into(),
            full_name: "КОМАНДИР Роти".into(),
            location: "ПУ".into(),
            ..PersonInput::default()
        }];
        for crew_index in 0..7 {
            for person_index in 0..2 {
                people.push(PersonInput {
                    block_id: format!("crew-{crew_index}"),
                    rank: "солдат".into(),
                    full_name: format!("ОСОБА-{crew_index}-{person_index}"),
                    location: "На позиції".into(),
                    ..PersonInput::default()
                });
            }
        }

        export_filled(FilledBcsRequest {
            housing_locations: None,
            unit_name: "1 РУБАК".into(),
            report_date: "08.10.2026".into(),
            structure_type: StructureType::Company,
            authorized_strength: 15,
            blocks: parity_blocks,
            people,
            output_path: path.to_string_lossy().into_owned(),
        })
        .unwrap();

        let workbook = read_entry(&path, "xl/workbook.xml");
        let sheet = read_entry(&path, "xl/worksheets/sheet1.xml");
        assert!(workbook.contains("calcMode=\"auto\""));
        assert!(sheet.contains(r#"sqref="B7 B9 B11 B13 B15 B17 B19""#));
        for (index, strip) in crew_strips().iter().enumerate() {
            let row = 7 + index * 2;
            assert!(sheet.contains(&text_cell(1, row, strip, if index < 4 { 171 } else { 173 })));
        }
        assert_eq!(summary_value(&sheet, "Екіпажів (ос-загально)"), 14);
        assert_eq!(summary_value(&sheet, "Екіпажів (загально)"), 7);
        assert_eq!(
            summary_value(&sheet, "Екіпажів — Літаковий Розвідувальний"),
            7
        );
        assert_eq!(summary_value(&sheet, "Екіпажів — Формуються"), 0);
        assert_eq!(summary_value(&sheet, "Екіпажів — Працюючі"), 4);
        assert_eq!(summary_value(&sheet, "Екіпажів — Не активні"), 3);
        assert!(sheet.contains("SUM($T$7:$T$21)"));
        assert!(sheet
            .contains("COUNTIFS($T$7:$T$21,1,$K$7:$K$21,&quot;Літаковий Розвідувальний&quot;)"));
    }

    #[test]
    fn vacant_slots_keep_their_structure_and_do_not_count_as_people() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("empty-filled.xlsx");
        let people = ["management", "management", "crew-1", "crew-1", "crew-1"]
            .into_iter()
            .map(|block_id| PersonInput {
                block_id: block_id.into(),
                ..PersonInput::default()
            })
            .collect();
        export_filled(FilledBcsRequest {
            housing_locations: None,
            unit_name: "1 РУБАК".into(),
            report_date: "08.10.2026".into(),
            structure_type: StructureType::Company,
            authorized_strength: 5,
            blocks: blocks(),
            people,
            output_path: path.to_string_lossy().into_owned(),
        })
        .unwrap();
        let sheet = read_entry(&path, "xl/worksheets/sheet1.xml");
        assert_eq!(summary_value(&sheet, "По списку"), 0);
        assert_eq!(summary_value(&sheet, "Загалом"), 0);
        assert_eq!(summary_value(&sheet, "Екіпажів (ос-загально)"), 0);
        assert_eq!(summary_value(&sheet, "По штату"), 5);
        let imported =
            crate::editor_import::import_bcs_editor(path.to_string_lossy().into_owned()).unwrap();
        let imported = serde_json::to_value(imported).unwrap();
        assert_eq!(imported["battalionHeading"], "");
        assert_eq!(imported["blocks"][0]["slots"], 3);
        assert_eq!(imported["blocks"][1]["slots"], 2);
        assert_eq!(imported["peopleBySlot"].as_object().unwrap().len(), 5);
        assert_eq!(imported["warnings"], serde_json::json!([]));
    }

    #[test]
    fn rejects_filled_export_when_created_people_slots_are_omitted() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("omitted-filled.xlsx");
        let error = export_filled(FilledBcsRequest {
            housing_locations: None,
            unit_name: "1 РУБАК".into(),
            report_date: "08.10.2026".into(),
            structure_type: StructureType::Company,
            authorized_strength: 5,
            blocks: blocks(),
            people: Vec::new(),
            output_path: path.to_string_lossy().into_owned(),
        })
        .unwrap_err();

        assert!(error.contains("передано 0 з 3 рядків"));
        assert!(!path.exists());
    }

    #[test]
    fn rejects_an_incomplete_person_without_rank_name_or_location() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("incomplete-person.xlsx");
        let error = export_filled(FilledBcsRequest {
            housing_locations: None,
            unit_name: "1 РУБАК".into(),
            report_date: "08.10.2026".into(),
            structure_type: StructureType::Company,
            authorized_strength: 5,
            blocks: blocks(),
            people: vec![PersonInput {
                block_id: "crew-1".into(),
                position: "Оператор".into(),
                rank: "солдат".into(),
                ..PersonInput::default()
            }],
            output_path: path.to_string_lossy().into_owned(),
        })
        .unwrap_err();

        assert!(error.contains("П.І.Б."));
        assert!(error.contains("Де знаходиться"));
        assert!(!path.exists());
    }

    #[test]
    fn accepts_information_department_as_a_standard_block_type() {
        let kind: BlockKind = serde_json::from_str("\"informationDepartment\"").unwrap();
        assert_eq!(kind, BlockKind::InformationDepartment);
        let operational: BlockKind = serde_json::from_str("\"operationalSubordination\"").unwrap();
        assert_eq!(operational, BlockKind::OperationalSubordination);
        let temporary_acting: BlockKind = serde_json::from_str("\"temporaryActing\"").unwrap();
        assert_eq!(temporary_acting, BlockKind::TemporaryActing);
    }

    #[test]
    fn exports_temporary_acting_as_a_separate_block_and_counts_it_in_summary() {
        let directory = tempfile::tempdir().unwrap();
        let path = std::env::var_os("BCS_TEMP_ACTING_OUTPUT")
            .map(PathBuf::from)
            .unwrap_or_else(|| directory.path().join("temporary-acting.xlsx"));
        let mut source_blocks = blocks();
        source_blocks.push(StructureBlock {
            id: "temporary".into(),
            battalion_unit: None,
            battalion_strength: None,
            kind: BlockKind::Temporary,
            name: "Тимчасово прибулі".into(),
            crew_strip: String::new(),
            position_name: String::new(),
            slots: 1,
            status: None,
            uav_type: None,
            bro: String::new(),
            work_sector: String::new(),
            uav_name: String::new(),
            crew_actual: 0,
            readiness: None,
        });
        source_blocks.push(StructureBlock {
            id: "temporary-acting".into(),
            battalion_unit: None,
            battalion_strength: None,
            kind: BlockKind::TemporaryActing,
            name: "Тимчасові з ТВО".into(),
            crew_strip: String::new(),
            position_name: String::new(),
            slots: 1,
            status: None,
            uav_type: None,
            bro: String::new(),
            work_sector: String::new(),
            uav_name: String::new(),
            crew_actual: 0,
            readiness: None,
        });
        let mut people = complete_people();
        people.push(PersonInput {
            block_id: "temporary".into(),
            position: "Оператор".into(),
            rank: "солдат".into(),
            full_name: "ТИМЧАСОВИЙ Один".into(),
            location: "ПУ".into(),
            ..PersonInput::default()
        });
        people.push(PersonInput {
            block_id: "temporary-acting".into(),
            position: "Оператор".into(),
            rank: "солдат".into(),
            full_name: "ТИМЧАСОВИЙ Два".into(),
            location: "ПУ".into(),
            ..PersonInput::default()
        });

        export_filled(FilledBcsRequest {
            housing_locations: None,
            unit_name: "1 РУБАК".into(),
            report_date: "08.10.2026".into(),
            structure_type: StructureType::Company,
            authorized_strength: 5,
            blocks: source_blocks,
            people,
            output_path: path.to_string_lossy().into_owned(),
        })
        .unwrap();

        let sheet = read_entry(&path, "xl/worksheets/sheet1.xml");
        assert!(sheet.contains("Тимчасові з ТВО"));
        assert_eq!(summary_value(&sheet, "По списку"), 6);
        assert_eq!(summary_value(&sheet, "Тимчасово прибулі"), 2);
        assert_eq!(summary_value(&sheet, "Тимчасово прибулі з ТВО"), 1);
        assert!(sheet.contains("$U$7:$U$13,&quot;temporaryActing&quot;"));
    }

    #[test]
    fn formats_only_the_surname_in_uppercase() {
        assert_eq!(
            format_full_name("іванов іВАН іванович"),
            "ІВАНОВ Іван Іванович"
        );
        assert_eq!(format_full_name("петренко о.п."), "ПЕТРЕНКО О.П.");
        assert_eq!(
            format_full_name("дем’яненко лУК’ЯН мАР’ЯНОВИЧ"),
            "ДЕМ’ЯНЕНКО Лук’ян Мар’янович"
        );
    }

    #[test]
    fn crew_formulas_handle_blank_rows_and_active_status_without_false_inactive_count() {
        assert_eq!(crew_status_group("Активний"), "working");

        assert_eq!(
            crew_personnel_formula(BcsColumns(false), 11),
            "SUM($S$7:$S$11)"
        );
        assert_eq!(crew_count_formula(BcsColumns(false), 11), "SUM($T$7:$T$11)");

        let (forming, working, inactive) = crew_status_formulas(BcsColumns(false), 11);
        assert_eq!(
            working,
            "COUNTIFS($T$7:$T$11,1,$I$7:$I$11,\"Працюючий\")+COUNTIFS($T$7:$T$11,1,$I$7:$I$11,\"Активний\")"
        );
        assert_eq!(
            inactive,
            format!(
                "({})-({forming})-({working})",
                crew_count_formula(BcsColumns(false), 11)
            )
        );
        assert!(inactive.ends_with(&format!("-({working})")));
    }

    #[test]
    fn inline_validations_fit_excel_limit_and_reject_oversized_sources() {
        let schema = schema().unwrap();
        assert!(inline_data_validation("A1", CREW_STATUSES.iter().copied(), "Помилка").is_ok());
        assert!(inline_data_validation("A1", UAV_TYPES.iter().copied(), "Помилка").is_ok());
        // The complete ranks are retained as a range rather than truncated or
        // emitted as an inline list that Excel would reject.
        assert!(inline_data_validation("A1", RANKS.iter().copied(), "Помилка").is_err());
        assert!(inline_data_validation(
            "A1",
            schema.locations.iter().map(String::as_str),
            "Помилка"
        )
        .is_ok());

        let oversized = "а".repeat(254);
        let error = inline_data_validation("A1", [oversized.as_str()], "Помилка").unwrap_err();
        assert!(error.contains("255"));
    }

    #[test]
    fn exports_filled_bcs_and_keeps_personal_values_as_plain_text() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("filled.xlsx");
        let mut people = complete_people();
        people[2] = PersonInput {
            block_id: "crew-1".into(),
            position: "Оператор".into(),
            rank: "солдат".into(),
            full_name: "іванов іВАН іванович".into(),
            duties: "Оператор".into(),
            location: "На позиції".into(),
            note: "=НЕ ФОРМУЛА".into(),
            ..PersonInput::default()
        };
        export_filled(FilledBcsRequest {
            housing_locations: None,
            unit_name: "ТЕСТОВИЙ ПІДРОЗДІЛ".into(),
            report_date: "08.10.2026".into(),
            structure_type: StructureType::Company,
            authorized_strength: 5,
            blocks: blocks(),
            people,
            output_path: path.to_string_lossy().into_owned(),
        })
        .unwrap();
        let sheet = read_entry(&path, "xl/worksheets/sheet1.xml");
        assert!(sheet.contains("ІВАНОВ Іван Іванович"));
        assert!(sheet.contains("<t xml:space=\"preserve\">=НЕ ФОРМУЛА</t>"));
        assert!(sheet.contains("<c r=\"G7\" s=\"171\"><v>4</v></c>"));
    }

    #[test]
    fn readiness_after_status_preserves_formulas_and_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        for kind in [StructureType::Company, StructureType::Battalion] {
            let mut paths = Vec::new();
            for ready in [None, Some("БГ"), Some("Не БГ")] {
                let mut structure = blocks();
                if kind == StructureType::Battalion {
                    for block in &mut structure {
                        block.battalion_unit = Some("company1".into());
                        block.battalion_strength = Some(5);
                    }
                }
                structure[1].crew_strip = "105 обр ТрО".into();
                structure[1].readiness = ready.map(String::from);
                let path = dir.path().join(format!("{kind:?}-{}.xlsx", paths.len()));
                export_filled_with_heading(
                    FilledBcsRequest {
                        housing_locations: None,
                        unit_name: "ТЕСТ".into(),
                        report_date: format!("0{}.10.2026", paths.len() + 1),
                        structure_type: kind,
                        authorized_strength: 5,
                        blocks: structure,
                        people: complete_people(),
                        output_path: path.to_string_lossy().into_owned(),
                    },
                    "Заголовок".into(),
                )
                .unwrap();
                let sheet = read_entry(&path, "xl/worksheets/sheet1.xml");
                if ready.is_some() {
                    assert!(
                        sheet.contains(r#"<col min="10" max="10" width="12" customWidth="1"/>"#)
                    );
                    assert!(sheet.contains(r#"<col min="19" max="37" width="0" hidden="1""#));
                    assert!(sheet.contains(r#"mergeCell ref="J4:J5""#));
                    assert!(sheet.contains(r#"mergeCell ref="A6:R6""#));
                    assert!(sheet.contains(&text_cell(9, 4, "БГ", 3)));
                    assert!(sheet.contains(&text_cell(10, 4, "Назва БпАК", 3)));
                    assert!(sheet.contains(&text_cell(14, 4, "П.І.Б.", 3)));
                    assert!(sheet.contains("БГ,Не БГ"));
                    assert!(sheet.contains("<formula1>$S$3:$AK$3</formula1>"));
                    assert!(sheet.contains("SUM($T$7:$T$"));
                    assert!(sheet.contains("SUM($U$7:$U$"));
                    assert!(sheet.contains("SUMIFS($W$7:$W$"));
                    assert!(sheet.contains("COUNTIFS($AC$7:$AC$"));
                    assert!(sheet.contains("$Q$7:$Q$"));
                    assert!(sheet.contains("$V$7:$V$"));
                    assert!(sheet.contains("COUNTIFS($U$7:$U$"));
                    assert!(sheet.contains(",$L$7:$L$"));
                    // A battalion keeps the two management places before this crew.
                    let first = if kind == StructureType::Company {
                        7
                    } else {
                        10
                    };
                    assert!(sheet.contains(&format!(r#"mergeCell ref="J{first}:J{}""#, first + 2)));
                } else {
                    assert!(!sheet.contains(r#"<col min="37""#));
                    assert!(!sheet.contains(r#"r="AK"#));
                    assert!(sheet.contains(r#"<col min="18" max="36" width="0" hidden="1""#));
                    assert!(sheet.contains("<formula1>$R$3:$AJ$3</formula1>"));
                }
                let imported =
                    crate::editor_import::import_bcs_editor(path.to_string_lossy().into_owned())
                        .unwrap();
                let result = serde_json::to_value(imported).unwrap();
                assert_eq!(result["battalionHeading"], "Заголовок");
                assert_eq!(result["peopleBySlot"].as_object().unwrap().len(), 5);
                for block in result["blocks"].as_array().unwrap() {
                    if block["kind"] == "crew" {
                        assert_eq!(block["crewStrip"], "105 обр ТрО");
                        assert_eq!(block["readiness"].as_str(), ready);
                    } else {
                        assert!(block.get("readiness").is_none());
                    }
                }
                let snapshot = crate::bcs::snapshot_comparison_paths(vec![path
                    .to_string_lossy()
                    .into_owned()])
                .unwrap();
                assert_eq!(
                    crate::bcs::comparison_snapshot_info(&snapshot)
                        .unwrap()
                        .personnel_count,
                    5
                );
                if kind == StructureType::Battalion {
                    let preview = serde_json::to_value(
                        crate::bcs::preview_files(std::slice::from_ref(&path)).unwrap(),
                    )
                    .unwrap();
                    assert_eq!(preview["totalRows"], 5);
                    assert_eq!(preview["totalPersonnel"], 5);
                }
                paths.push(path);
            }
            let comparison = crate::bcs::compare_request(
                serde_json::from_value(serde_json::json!({
                    "beforePaths":[paths[0]], "afterPaths":[paths[2]],
                }))
                .unwrap(),
            )
            .unwrap();
            assert_eq!(
                serde_json::to_value(comparison).unwrap()["hasChanges"],
                false
            );
        }
    }

    #[test]
    fn new_rank_survives_filled_bcs_export_and_reimport_without_hidden_lookup_people() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("rank.xlsx");
        let mut people = complete_people();
        people[2].rank = "рядовий".into();
        export_filled(FilledBcsRequest {
            housing_locations: None,
            unit_name: "ТЕСТОВИЙ ПІДРОЗДІЛ".into(),
            report_date: "08.10.2026".into(),
            structure_type: StructureType::Company,
            authorized_strength: 5,
            blocks: blocks(),
            people,
            output_path: path.to_string_lossy().into_owned(),
        })
        .unwrap();
        let imported =
            crate::editor_import::import_bcs_editor(path.to_string_lossy().into_owned()).unwrap();
        let imported = serde_json::to_value(imported).unwrap();
        let people = imported["peopleBySlot"].as_object().unwrap();
        assert_eq!(people.len(), 5);
        assert_eq!(
            people
                .values()
                .find(|person| person["fullName"] == "ІВАНОВ Три")
                .unwrap()["rank"],
            "рядовий"
        );
    }

    #[test]
    fn exports_macro_free_one_sheet_bcs_without_helpers_and_keeps_nonzero_uav_rows() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("one-sheet.xlsx");
        let mut people = complete_people();
        people[2] = PersonInput {
            block_id: "crew-1".into(),
            position: "Оператор".into(),
            rank: "солдат".into(),
            full_name: "іванов іван іванович".into(),
            duties: "Оператор БпАК".into(),
            location: "На позиції".into(),
            note: "Тест".into(),
            ..PersonInput::default()
        };
        export_filled(FilledBcsRequest {
            housing_locations: None,
            unit_name: "1 РУБАК".into(),
            report_date: "08.10.2026".into(),
            structure_type: StructureType::Company,
            authorized_strength: 5,
            blocks: blocks(),
            people,
            output_path: path.to_string_lossy().into_owned(),
        })
        .unwrap();

        let content_types = read_entry(&path, "[Content_Types].xml");
        let workbook = read_entry(&path, "xl/workbook.xml");
        let relationships = read_entry(&path, "xl/_rels/workbook.xml.rels");
        let bcs = read_entry(&path, "xl/worksheets/sheet1.xml");
        let styles = read_entry(&path, "xl/styles.xml");
        let names = entry_names(&path);

        assert!(content_types.contains(
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"
        ));
        assert!(!content_types.contains("sheet.macroEnabled.main+xml"));
        assert!(!content_types.contains("vbaProject"));
        assert!(!content_types.contains("activeX"));
        assert!(!content_types.contains("vmlDrawing"));
        assert!(!content_types.contains("/xl/worksheets/sheet2.xml"));
        assert!(workbook.contains("<sheet name=\"БЧС\""));
        assert!(!workbook.contains("Довідники"));
        assert!(!workbook.contains("Аналітика"));
        assert!(!workbook.contains("Фільтр за місцем"));
        assert!(!workbook.contains("<definedNames>"));
        assert_eq!(workbook.matches("<sheet ").count(), 1);
        assert!(!relationships.contains("Target=\"worksheets/sheet2.xml\""));
        assert!(!relationships.contains("vbaProject"));
        assert!(!bcs.contains("<autoFilter"));
        assert!(!bcs.contains("<sheetPr codeName="));
        assert!(!bcs.contains("<legacyDrawing"));
        assert!(!bcs.contains("<controls>"));
        assert!(!bcs.contains("<hyperlinks>"));
        assert!(!bcs.contains("<hyperlink "));
        assert!(bcs.contains("Екіпажів — ФПВ"));
        assert!(!bcs.contains("Екіпажів — Бомбер"));
        assert!(bcs.contains("COUNTIFS($T$7:$T$11,1,$I$7:$I$11,&quot;Працюючий&quot;)"));
        assert!(!bcs.contains("#DIV/0!"));
        assert!(styles.contains("<cellXfs count=\"180\">"));
        assert_eq!(
            names
                .iter()
                .filter(|name| name.starts_with("xl/worksheets/sheet"))
                .count(),
            1
        );
        assert!(!names.iter().any(|name| name == "xl/worksheets/sheet2.xml"));
        assert!(!names.iter().any(|name| name == "xl/vbaProject.bin"));
        assert!(!names.iter().any(|name| name.starts_with("xl/activeX/")));
        assert!(!names.iter().any(|name| name.ends_with(".vml")));
    }
    #[test]
    fn requires_the_management_block_for_company_and_platoon() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("required-management.xlsx");

        let company_blocks = blocks()
            .into_iter()
            .filter(|block| block.kind != BlockKind::CompanyManagement)
            .collect::<Vec<_>>();
        let missing_company = export_template(TemplateRequest {
            unit_name: "ТЕСТ".into(),
            report_date: "08.10.2026".into(),
            structure_type: StructureType::Company,
            authorized_strength: 3,
            blocks: company_blocks,
            output_path: path.to_string_lossy().into_owned(),
        })
        .unwrap_err();
        assert!(missing_company.contains("одне управління роти"));

        let missing_platoon = export_template(TemplateRequest {
            unit_name: "ТЕСТ".into(),
            report_date: "08.10.2026".into(),
            structure_type: StructureType::Platoon,
            authorized_strength: 5,
            blocks: blocks(),
            output_path: path.to_string_lossy().into_owned(),
        })
        .unwrap_err();
        assert!(missing_platoon.contains("одне управління взводу"));
    }

    #[test]
    fn accepts_nominal_staffing_independent_from_rows_and_rejects_unknown_dropdown_values() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("invalid.xlsx");
        export_template(TemplateRequest {
            unit_name: "ТЕСТ".into(),
            report_date: "08.10.2026".into(),
            structure_type: StructureType::Company,
            authorized_strength: 6,
            blocks: blocks(),
            output_path: path.to_string_lossy().into_owned(),
        })
        .unwrap();
        assert!(path.exists());

        let mut invalid_blocks = blocks();
        invalid_blocks[1].uav_type = Some("Невідомий тип".into());
        let invalid_type = export_template(TemplateRequest {
            unit_name: "ТЕСТ".into(),
            report_date: "08.10.2026".into(),
            structure_type: StructureType::Company,
            authorized_strength: 5,
            blocks: invalid_blocks,
            output_path: path.to_string_lossy().into_owned(),
        })
        .unwrap_err();
        assert!(invalid_type.contains("Оберіть значення зі списку"));
    }

    #[test]
    fn requires_macro_free_output_extension() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("macro-enabled.xlsm");
        let error = export_template(TemplateRequest {
            unit_name: "ТЕСТ".into(),
            report_date: "08.10.2026".into(),
            structure_type: StructureType::Company,
            authorized_strength: 5,
            blocks: blocks(),
            output_path: path.to_string_lossy().into_owned(),
        })
        .unwrap_err();

        assert!(error.contains(".xlsx"));
        assert!(!path.exists());
    }
}
