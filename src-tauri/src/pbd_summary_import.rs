//! Read just the body text of an ordinary Word file. Keep paragraph boundaries
//! and collapse each table row to one tab-separated line, including empty cells.
use crate::{archive_io, manual_document};
use quick_xml::{events::Event, reader::NsReader};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::Path;

#[path = "pbd_summary_doc.rs"]
pub(crate) mod legacy;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedDocx {
    pub(crate) file_name: String,
    pub(crate) fingerprint: String,
    pub(crate) paragraphs: Vec<String>,
}

pub fn read(path: String) -> Result<ImportedDocx, String> {
    let path = Path::new(&path);
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(invalid)?;
    if file_name.starts_with("~$")
        || path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_none_or(|ext| !ext.eq_ignore_ascii_case("docx") && !ext.eq_ignore_ascii_case("doc"))
    {
        return Err("Оберіть збережений документ Word у форматі DOC або DOCX.".into());
    }
    let bytes = archive_io::read(path, manual_document::MAX_TEMPLATE_BYTES)
        .ok()
        .flatten()
        .ok_or("Не вдалося відкрити документ Word. Оберіть доступний звичайний файл до 4 МБ.")?;
    // Word files sometimes retain a previous extension after conversion. Only
    // use it for the chooser; the actual container selects the bounded reader.
    let paragraphs = if bytes.starts_with(b"PK\x03\x04") {
        paragraphs(&manual_document::read_document_xml(&bytes)?)?
    } else if bytes.starts_with(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1") {
        legacy::paragraphs(&bytes)?
    } else {
        return Err(
            "Формат вмісту не відповідає DOC або DOCX. Збережіть документ у Word як DOCX.".into(),
        );
    };
    Ok(ImportedDocx {
        file_name: file_name.into(),
        fingerprint: format!("{:x}", Sha256::digest(&bytes)),
        paragraphs,
    })
}

fn invalid() -> String {
    "Не вдалося прочитати основний текст документа Word.".into()
}

// The package validator has already bounded XML size, depth and element count,
// rejected active content and verified well-formed XML. Resolve by namespace:
// e.g. DrawingML's <a:t> must not become a Word run.
fn paragraphs(xml: &str) -> Result<Vec<String>, String> {
    let mut reader = NsReader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut output = Vec::new();
    let mut document = false;
    let mut body = false;
    let mut table = false;
    let mut row: Option<Vec<String>> = None;
    let mut cell: Option<String> = None;
    let mut paragraph: Option<String> = None;
    let mut hidden = false;
    let mut text = false;

    loop {
        let (namespace, event) = reader.read_resolved_event().map_err(|_| invalid())?;
        let word = manual_document::word_namespace(&namespace);
        match event {
            Event::Start(tag) => {
                let local = tag.local_name();
                let name = local.as_ref();
                if !document {
                    if !word || name != "document" {
                        return Err(invalid());
                    }
                    document = true;
                    continue;
                }
                if !word {
                    continue;
                }
                match name {
                    "body" if !body && output.is_empty() => body = true,
                    "body" | "document" => return Err(invalid()),
                    _ if !body => continue,
                    // Skip tab-stop definitions, formatting, tracked deletions and
                    // the original copy of moved text. Keep inserted text.
                    "pPr" | "rPrChange" | "del" | "moveFrom" => {
                        reader.read_to_end(tag.name()).map_err(|_| invalid())?;
                    }
                    "vanish" if paragraph.is_some() => {
                        hidden = !tag.attributes().flatten().any(|attr| {
                            attr.key.local_name().as_ref() == "val"
                                && matches!(attr.value.as_ref(), "0" | "false" | "off")
                        });
                    }
                    _ if hidden => continue,
                    "tbl" if table || paragraph.is_some() => {
                        return Err("Вкладені таблиці DOCX не підтримуються.".into());
                    }
                    "tbl" => table = true,
                    "tr" if table && row.is_none() => row = Some(Vec::new()),
                    "tc" if row.is_some() && cell.is_none() => cell = Some(String::new()),
                    "p" if paragraph.is_none() && (!table || cell.is_some()) => {
                        paragraph = Some(String::new());
                    }
                    "t" if paragraph.is_some() && !text => text = true,
                    "tr" | "tc" | "p" | "t" => return Err(invalid()),
                    _ => {
                        if let Some(line) = paragraph.as_mut() {
                            match name {
                                "br" | "cr" => line.push('\n'),
                                "tab" | "ptab" => line.push('\t'),
                                "noBreakHyphen" => line.push('\u{2011}'),
                                _ => {}
                            }
                        }
                    }
                }
            }
            Event::End(tag) if word && body => match tag.local_name().as_ref() {
                "r" => hidden = false,
                "t" => text = false,
                "p" => {
                    let line = paragraph.take().ok_or_else(invalid)?;
                    if let Some(value) = cell.as_mut() {
                        for part in line.split_whitespace() {
                            if !value.is_empty() {
                                value.push(' ');
                            }
                            value.push_str(part);
                        }
                    } else {
                        output.push(line);
                    }
                }
                "tc" => {
                    let cells = row.as_mut().ok_or_else(invalid)?;
                    cells.push(cell.take().ok_or_else(invalid)?);
                }
                "tr" => output.push(row.take().ok_or_else(invalid)?.join("\t")),
                "tbl" => table = false,
                "body" => body = false,
                _ => {}
            },
            Event::Text(value) if text => {
                paragraph
                    .as_mut()
                    .ok_or_else(invalid)?
                    .push_str(&value.xml10_content());
            }
            Event::CData(value) if text => {
                paragraph
                    .as_mut()
                    .ok_or_else(invalid)?
                    .push_str(&value.xml10_content());
            }
            Event::GeneralRef(value) if text => {
                let encoded = format!("&{};", value.as_ref());
                let decoded = quick_xml::escape::unescape(&encoded).map_err(|_| invalid())?;
                paragraph.as_mut().ok_or_else(invalid)?.push_str(&decoded);
            }
            Event::Eof => break,
            _ => {}
        }
        if output.len() > 20_000 {
            return Err("Документ містить понад 20 000 абзаців або рядків таблиць.".into());
        }
    }
    if body || output.iter().all(|line| line.trim().is_empty()) {
        return Err(invalid());
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pbd::{self, PbdDocument, PbdShellingRow};
    use std::fs;

    fn lines(body: &str) -> Result<Vec<String>, String> {
        paragraphs(&format!(
            r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:a="urn:unrelated"><w:body>{body}</w:body></w:document>"#
        ))
    }

    #[test]
    fn preserves_runs_breaks_empty_paragraphs_and_current_word_edits() {
        let result = lines(concat!(
            "<w:p/><w:p><w:pPr><w:tabs><w:tab/></w:tabs></w:pPr>",
            "<w:r><w:t>Укра</w:t></w:r><w:bookmarkStart/>",
            "<w:r><w:t>їна &amp; &#x41; </w:t><w:br/><w:t><![CDATA[<Б>]]></w:t></w:r>",
            "<w:r><w:tab/><w:t>В</w:t><w:cr/></w:r>",
            "<w:del><w:r><w:t>старий</w:t></w:r></w:del>",
            "<w:moveFrom><w:r><w:t>дублікат</w:t></w:r></w:moveFrom>",
            "<w:r><w:rPr><w:vanish/></w:rPr><w:t>невидимий</w:t></w:r>",
            "<w:ins><w:r><w:rPr><w:vanish w:val=\"0\"/></w:rPr><w:t>новий</w:t></w:r></w:ins>",
            "<a:t>сторонній</a:t><w:r><w:instrText>DATE</w:instrText></w:r></w:p><w:p/>",
        ))
        .unwrap();
        assert_eq!(result, ["", "Україна & A \n<Б>\tВ\nновий", ""]);
    }

    #[test]
    fn joins_multiline_cells_keeping_real_column_breaks_and_blanks() {
        let result = lines(concat!(
            "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Перший</w:t><w:br/><w:t>рядок</w:t></w:r></w:p>",
            "<w:p><w:r><w:t>Другий</w:t><w:tab/><w:t>рядок</w:t></w:r></w:p></w:tc>",
            "<w:tc><w:p/></w:tc><w:tc><w:p><w:r><w:t>3</w:t></w:r></w:p></w:tc></w:tr>",
            "<w:tr><w:tc/><w:tc><w:p><w:r><w:t>2</w:t></w:r></w:p></w:tc><w:tc/></w:tr></w:tbl>",
            "<w:p/><w:p><w:r><w:t>4</w:t></w:r></w:p>",
        ))
        .unwrap();
        assert_eq!(result, ["Перший рядок Другий рядок\t\t3", "\t2\t", "", "4"]);
        assert!(lines("<w:tbl><w:tr><w:tc><w:tbl/></w:tc></w:tr></w:tbl>").is_err());
    }

    #[test]
    fn reads_editor_output_and_returns_only_the_basename_digest_and_visible_body() {
        let mut document = PbdDocument::default();
        for (key, text) in [
            ("unit_short_name", "Підрозділ А"),
            ("report_date", "05.12.2026"),
            ("problems", "Підтвердити дату & номер.\nДругий рядок."),
            ("signer_position", "Керівник"),
            ("signer_rank", "Редактор"),
            ("signer_given_name", "Ім’я"),
            ("signer_surname", "ПРІЗВИЩЕ"),
        ] {
            document.values.insert(key.into(), text.into());
        }
        document.shelling_rows.push(PbdShellingRow {
            time: "A".into(),
            target: "Б\nВ".into(),
            ..Default::default()
        });
        let bytes = pbd::render_document(document).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Форма.DOCX");
        fs::write(&path, &bytes).unwrap();
        let result = read(path.to_str().unwrap().into()).unwrap();
        let other = dir.path().join("Форма.DoC");
        fs::write(&other, &bytes).unwrap();
        let imported = read(other.to_str().unwrap().into()).unwrap();
        assert_eq!(imported.file_name, "Форма.DoC");
        assert_eq!(imported.fingerprint, result.fingerprint);
        assert_eq!(imported.paragraphs, result.paragraphs);
        assert_eq!(result.file_name, "Форма.DOCX");
        assert_eq!(result.fingerprint, format!("{:x}", Sha256::digest(&bytes)));
        assert_eq!(fs::read(&path).unwrap(), bytes);
        let lines = &result.paragraphs;
        assert!(lines.iter().any(|line| line.contains("Підрозділ А")));
        assert!(lines
            .iter()
            .any(|line| line == "Підтвердити дату & номер.\nДругий рядок."));
        assert!(lines.iter().any(|line| line == "1\tA\t-\tБ В\t-\t-"));
        assert!(lines.iter().any(|line| line == "Редактор\tІм’я ПРІЗВИЩЕ"));
        assert!(lines.iter().any(String::is_empty));
        let json = serde_json::to_value(&result).unwrap();
        assert_eq!(json.as_object().unwrap().len(), 3);
        assert_eq!(json["fileName"], "Форма.DOCX");
        assert!(json["paragraphs"].is_array());
    }

    #[test]
    fn rejects_unsupported_temporary_missing_oversized_and_malformed_files() {
        let dir = tempfile::tempdir().unwrap();
        let bytes = pbd::render_document(PbdDocument::default()).unwrap();
        for name in ["macro.docm", "~$form.docx", "~$form.doc", "form.zip"] {
            let path = dir.path().join(name);
            fs::write(&path, &bytes).unwrap();
            assert!(read(path.to_str().unwrap().into()).is_err());
        }
        let path = dir.path().join("bad.docx");
        assert!(read(path.to_str().unwrap().into()).is_err());
        fs::write(&path, b"not a ZIP").unwrap();
        assert!(read(path.to_str().unwrap().into()).is_err());
        fs::File::create(&path)
            .unwrap()
            .set_len(manual_document::MAX_TEMPLATE_BYTES as u64 + 1)
            .unwrap();
        assert!(read(path.to_str().unwrap().into()).is_err());
    }
}
