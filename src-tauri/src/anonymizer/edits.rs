//! The UI sends the exact intervals shown in the reviewed preview. Verify
//! against freshly read cells before applying them to formatted text runs.
use serde::Deserialize;
use std::collections::HashMap;

const MISMATCH: &str = "Зміст документа не відповідає переглянутій копії. Додайте файл повторно.";
pub(super) type Edits = HashMap<(usize, usize, usize), Vec<Span>>;
type Sheet = Vec<Vec<String>>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Change {
    pub s: usize,
    pub r: usize,
    pub c: usize,
    pub start: usize,
    pub end: usize,
    pub text: String,
}

#[derive(Debug, Clone)]
pub(super) struct Span {
    pub start: usize,
    pub end: usize,
    pub text: String,
}

// UTF-16 offsets in the WebView -> UTF-8 offsets in OOXML. Walk each cell
// only once, rejecting even a single offset inside a surrogate pair.
fn advance(rest: &str, mut units: usize) -> Result<usize, String> {
    let mut bytes = 0;
    for ch in rest.chars() {
        if units == 0 {
            break;
        }
        units = units.checked_sub(ch.len_utf16()).ok_or(MISMATCH)?;
        bytes += ch.len_utf8();
    }
    if units != 0 {
        return Err(MISMATCH.into());
    }
    Ok(bytes)
}

// Only the generated issue list may introduce line breaks, including a
// single leading break when a caption and its first item share a paragraph.
pub(super) fn issue_lines(value: &str) -> bool {
    value
        .strip_prefix('\n')
        .unwrap_or(value)
        .split('\n')
        .all(|line| {
            line.strip_prefix("Пункт ").is_some_and(|n| {
                !n.is_empty() && !n.starts_with('0') && n.bytes().all(|b| b.is_ascii_digit())
            })
        })
}

pub(super) fn verify(
    original: &[Sheet],
    reviewed: &[Sheet],
    changes: &[Change],
    allow_issue_breaks: bool,
) -> Result<Edits, String> {
    if original.len() != reviewed.len() || changes.len() > 1_000_000 {
        return Err(MISMATCH.into());
    }
    let mut pending = changes.iter().peekable();
    let mut result = Edits::new();
    for (s, (sheet, copy)) in original.iter().zip(reviewed).enumerate() {
        if sheet.len() != copy.len() {
            return Err(MISMATCH.into());
        }
        for (r, (row, new_row)) in sheet.iter().zip(copy).enumerate() {
            if row.len() != new_row.len() {
                return Err(MISMATCH.into());
            }
            for (c, (cell, expected)) in row.iter().zip(new_row).enumerate() {
                let key = (s, r, c);
                let mut units = 0;
                let mut cursor = 0;
                let mut remaining = expected.as_str();
                while let Some(edit) = pending.next_if(|v| (v.s, v.r, v.c) == key) {
                    if edit.start < units
                        || edit.end <= edit.start
                        || edit.text.contains(['\r', '\t'])
                        || (edit.text.contains('\n')
                            && !(allow_issue_breaks && issue_lines(&edit.text)))
                    {
                        return Err(MISMATCH.into());
                    }
                    let start = cursor + advance(&cell[cursor..], edit.start - units)?;
                    let end = start + advance(&cell[start..], edit.end - edit.start)?;
                    if cell[start..end].contains(['\n', '\r', '\t']) {
                        return Err(MISMATCH.into());
                    }
                    remaining = remaining
                        .strip_prefix(&cell[cursor..start])
                        .and_then(|tail| tail.strip_prefix(&edit.text))
                        .ok_or(MISMATCH)?;
                    result.entry(key).or_default().push(Span {
                        start,
                        end,
                        text: edit.text.clone(),
                    });
                    cursor = end;
                    units = edit.end;
                }
                if remaining != &cell[cursor..] {
                    return Err(MISMATCH.into());
                }
            }
        }
    }
    if pending.next().is_some() {
        return Err(MISMATCH.into());
    }
    Ok(result)
}

// A single name can cross any number of styled runs. Preserve their XML,
// putting each replacement back into the same runs, proportionally by
// character count. Never shift the following text into a different style.
pub(super) fn patch_runs(parts: &[String], edits: &[Span]) -> Result<Vec<String>, String> {
    if edits.is_empty() {
        return Ok(parts.to_vec());
    }
    let original = parts.concat();
    let mut patched = vec![String::new(); parts.len()];
    let mut run = 0;
    let mut base = 0;
    let mut cursor = 0;
    for span in edits {
        if span.start < cursor || span.end <= span.start {
            return Err(MISMATCH.into());
        }
        let count = original
            .get(span.start..span.end)
            .ok_or(MISMATCH)?
            .chars()
            .count();
        let mut chars = span.text.chars();
        let size = span.text.chars().count();
        let mut consumed = 0;
        let mut written = 0;
        while cursor < span.end {
            let part = parts.get(run).ok_or(MISMATCH)?;
            let limit = base + part.len();
            let stop = span.start.min(limit);
            if cursor < stop {
                patched[run].push_str(&original[cursor..stop]);
                cursor = stop;
            }
            let stop = span.end.min(limit);
            if cursor < stop {
                consumed += original[cursor..stop].chars().count();
                let until = (consumed * size + count / 2) / count;
                patched[run].extend(chars.by_ref().take(until - written));
                written = until;
                cursor = stop;
            }
            if cursor == limit {
                base = limit;
                run += 1;
            }
        }
    }
    for i in run..parts.len() {
        let limit = base + parts[i].len();
        patched[i].push_str(&original[cursor..limit]);
        cursor = limit;
        base = limit;
    }
    Ok(patched)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn intervals_keep_formatting_outside_split_names_even_with_surrogate_pairs() {
        let parts: Vec<String> = ["📝\t", "до АБ", "", "В", "ГД, ", "наступний", " абзац"]
            .map(String::from)
            .to_vec();
        let reviewed = "📝\tдо 1234567890, інший абзац";
        let changes = vec![
            Change {
                s: 0,
                r: 0,
                c: 0,
                start: 6,
                end: 11,
                text: "1234567890".into(),
            },
            Change {
                s: 0,
                r: 0,
                c: 0,
                start: 13,
                end: 22,
                text: "інший".into(),
            },
        ];
        let src = vec![vec![vec![parts.concat()]]];
        let dest = vec![vec![vec![reviewed.to_string()]]];
        let map = verify(&src, &dest, &changes, false).unwrap();
        let runs = patch_runs(&parts, &map[&(0, 0, 0)]).unwrap();
        assert_eq!(
            runs,
            ["📝\t", "до 1234", "", "56", "7890, ", "інший", " абзац"]
        );
        assert_eq!(runs.concat(), reviewed);
        assert!(verify(&src, &dest, &[], false).is_err());
        assert!(advance(&parts[0], 1).is_err());
    }

    #[test]
    fn only_numbered_issue_labels_can_add_breaks_to_document_edits() {
        let check = |old: &str, new: &str, allow| {
            let src = vec![vec![vec![old.to_string()]]];
            let dest = vec![vec![vec![new.to_string()]]];
            let change = Change {
                s: 0,
                r: 0,
                c: 0,
                start: 0,
                end: old.encode_utf16().count(),
                text: new.to_string(),
            };
            verify(&src, &dest, &[change], allow).is_ok()
        };
        assert!(check("Опис", "\nПункт 1", true));
        assert!(check("Опис", "Пункт 1\nПункт 12", true));
        assert!(!check("Опис", "Пункт 1\nПункт 2", false));
        for bad in [
            "\n",
            "\nПункт 0",
            "\nПункт 2\n",
            "\n\nПункт 1",
            "А\nПункт 1",
            "Пункт 1\nінше",
            "\nПункт +2",
            "Пункт 2\r\nПункт 3",
            "\nПункт\t1",
        ] {
            assert!(!check("Опис", bad, true), "{bad:?}");
        }
        for old in ["Опис\nТекст", "Опис\tТекст", "Опис\rТекст"] {
            assert!(!check(old, "Пункт 1\nПункт 2", true));
        }
    }
}
