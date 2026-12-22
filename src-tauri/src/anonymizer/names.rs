//! Derive the preview and the saved name from the same safe parts of the
//! original basename. A unit, person, serial, order number or arbitrary
//! filename fragment is never copied to the destination.
use super::Kind;
use serde::Serialize;
use std::path::Path;

#[derive(Serialize, Debug)]
pub(super) struct CopyTitle {
    label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    date: Option<String>,
}

fn date_in(stem: &str) -> Option<String> {
    // Includes the Summary export convention DD_MM_YY and ISO dates.
    let parts: Vec<_> = stem.split(['.', '_', '-', ' ', '(', ')']).collect();
    parts.windows(3).find_map(|p| {
        let (day, month, year) = if p[0].len() == 4 {
            (p[2], p[1], p[0])
        } else {
            (p[0], p[1], p[2])
        };
        if day.len() != 2
            || month.len() != 2
            || !matches!(year.len(), 2 | 4)
            || !p.iter().all(|s| s.bytes().all(|b| b.is_ascii_digit()))
        {
            return None;
        }
        let year = if year.len() == 2 {
            format!("20{year}")
        } else {
            year.to_owned()
        };
        crate::crew_register::validate_date(&format!("{year}-{month}-{day}")).ok()?;
        Some(format!("{day}.{month}.{year}"))
    })
}

impl CopyTitle {
    pub(super) fn from_source(path: &Path, kind: Kind) -> Self {
        let stem = path
            .file_stem()
            .and_then(|v| v.to_str())
            .unwrap_or_default();
        let upper = stem.to_uppercase();
        let words: Vec<_> = upper
            .split(|c: char| !c.is_alphabetic())
            .filter(|s| !s.is_empty())
            .collect();
        let has = |word: &str| words.contains(&word);
        let combined = has("ЗВЕДЕНИЙ") || has("ЗВЕДЕНЕ") || has("ЗВЕДЕНА") || has("ЗВЕДЕННЯ");
        let label = if kind == Kind::Act
            || has("АКТ") && (has("ПУСКУ") || has("ПУСКІВ") || has("ЗАПУСКУ") || has("ЗАПУСКІВ"))
        {
            "Акт_пусків"
        } else if has("ПБД") || (has("ПІДСУМКОВЕ") && has("ДОНЕСЕННЯ")) {
            if combined {
                "Зведене_ПБД"
            } else {
                "ПБД"
            }
        } else if has("БЧС") || (has("БОЙОВИЙ") && has("ЧИСЕЛЬНИЙ") && has("СКЛАД"))
        {
            if combined {
                "Зведений_БЧС"
            } else {
                "БЧС"
            }
        } else if has("ЖБД") || (has("ЖУРНАЛ") && has("БОЙОВИХ") && has("ДІЙ")) {
            "ЖБД"
        } else if has("БР") || (has("БОЙОВЕ") && has("РОЗПОРЯДЖЕННЯ")) {
            "БР"
        } else if has("ПЛАН") && has("ПОЛЬОТІВ") {
            "План_польотів"
        } else if has("РАПОРТ") {
            "Рапорт"
        } else if has("ВІДОМІСТЬ") {
            "Відомість"
        } else if has("СПИСОК") {
            "Список"
        } else if has("ДОВІДКА") {
            "Довідка"
        } else {
            match kind {
                Kind::Table => "Таблиця",
                Kind::Act => "Акт_пусків",
                Kind::Br => "БР",
                Kind::Pbd => "ПБД",
                Kind::Journal => "ЖБД",
                Kind::Word => "Документ",
            }
        };
        Self {
            label: label.to_string(),
            date: date_in(stem),
        }
    }

    pub(super) fn stem(&self, index: usize) -> String {
        let mut stem = format!("{}_ТЕСТ_{index:03}", self.label);
        if let Some(date) = &self.date {
            stem.push('_');
            stem.push_str(date);
        }
        stem
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_report_names_and_dates_without_carrying_private_values() {
        for (source, expected) in [
            (
                "Акт пуску ПБД № 123-ДСК 22.12.2026.docx",
                "Акт_пусків_ТЕСТ_001_22.12.2026",
            ),
            (
                "ПБД_НЕВІДОМИЙ-А0000_19.12.2026.doc",
                "ПБД_ТЕСТ_001_19.12.2026",
            ),
            (
                "19_12_26_Підсумкове_донесення_командира_МАКЕТ.doc",
                "ПБД_ТЕСТ_001_19.12.2026",
            ),
            (
                "БР № 003-125 А0000 2026-12-19.docx",
                "БР_ТЕСТ_001_19.12.2026",
            ),
            (
                "Зведений БЧС Назва 11.12.2026.xlsx",
                "Зведений_БЧС_ТЕСТ_001_11.12.2026",
            ),
            (
                "План польотів Макет 29.02.2024.xlsx",
                "План_польотів_ТЕСТ_001_29.02.2024",
            ),
            ("БЧС 1 РУБАК 31.02.2026.xlsx", "БЧС_ТЕСТ_001"),
            ("ЖБД 13.docx", "ЖБД_ТЕСТ_001"),
            ("НЕВІДОМИЙ №28429.docx", "Документ_ТЕСТ_001"),
        ] {
            assert_eq!(
                CopyTitle::from_source(Path::new(source), Kind::Word).stem(1),
                expected
            );
        }
    }
}
