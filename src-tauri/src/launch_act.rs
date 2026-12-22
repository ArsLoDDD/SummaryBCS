//! An editable draft based solely on the selected report and asset register.
//! Publishing a document never changes the register or replaces an earlier file.
use crate::crew_register::{validate_date, validate_text};
use quick_xml::escape::escape;
use serde::Deserialize;
use std::{collections::HashSet, fmt::Write as _, io::Write, path::Path};
use zip::{write::SimpleFileOptions, ZipWriter};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct LaunchActDocument {
    unit: String,
    date: String,
    report_date: String,
    act_number: String,
    report_number: String,
    signer: String,
    rows: Vec<Property>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Property {
    name: String,
    serial: String,
    code: String,
    quantity: u32,
    price: String,
}

// A4 landscape. Each width includes the cell padding.
const WIDTHS: [u16; 7] = [620, 4200, 2460, 2200, 1260, 2120, 1995];
const HEADINGS: [&str; 7] = [
    "№ з/п",
    "Назва військового майна",
    "Заводський номер",
    "Код номенклатури",
    "Кількість, шт.",
    "Вартість за одиницю, грн",
    "Сума, грн",
];
const TYPES: &str = r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>"#;
const ROOT_RELS: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#;
const RELS: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>"#;
const STYLES: &str = r#"<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:style w:type="paragraph" w:default="1" w:styleId="Normal">
<w:name w:val="Normal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>
<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/><w:sz w:val="26"/><w:lang w:val="uk-UA"/></w:rPr>
</w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/>
<w:pPr><w:keepNext/><w:jc w:val="center"/></w:pPr><w:rPr><w:b/><w:sz w:val="30"/></w:rPr></w:style></w:styles>"#;
const TOO_LARGE: &str = "Сума в акті завелика. Перевірте кількість і вартість.";
const WRITE_ERROR: &str = "Не вдалося записати акт. Перевірте права на папку й вільне місце.";

// Store exact integer kopecks throughout. An omitted price is not a zero price.
fn kopecks(price: &str) -> Result<Option<u64>, String> {
    let price = price.trim();
    if price.is_empty() {
        return Ok(None);
    }
    let (whole, decimals) = price.split_once([',', '.']).unwrap_or((price, "00"));
    if whole.is_empty()
        || !whole.bytes().all(|b| b.is_ascii_digit())
        || !(1..=2).contains(&decimals.len())
        || !decimals.bytes().all(|b| b.is_ascii_digit())
    {
        return Err("Введіть вартість у гривнях, наприклад 125,50.".into());
    }
    let cents =
        decimals.parse::<u64>().map_err(|_| TOO_LARGE)? * if decimals.len() == 1 { 10 } else { 1 };
    whole
        .parse::<u64>()
        .ok()
        .and_then(|h| h.checked_mul(100))
        .and_then(|h| h.checked_add(cents))
        .map(Some)
        .ok_or_else(|| TOO_LARGE.into())
}

fn money(value: Option<u64>) -> String {
    value.map_or_else(String::new, |v| format!("{},{:02}", v / 100, v % 100))
}

fn reference(number: &str) -> String {
    let value = number.trim().trim_start_matches('№').trim();
    if value.is_empty() {
        return String::new();
    }
    if value.to_uppercase().ends_with("ДСК") {
        format!(" № {value}")
    } else {
        format!(" № {value}/ДСК")
    }
}

fn row(xml: &mut String, cells: [&str; 7], header: bool, total: bool) {
    xml.push_str("<w:tr><w:trPr><w:cantSplit/>");
    if header {
        xml.push_str("<w:tblHeader/>");
    }
    xml.push_str("</w:trPr>");
    for (i, (value, width)) in cells.into_iter().zip(WIDTHS).enumerate() {
        let align = match (header, i) {
            (false, 1) => "left",
            (false, 5 | 6) => "right",
            _ => "center",
        };
        let bold = if header || total { "<w:b/>" } else { "" };
        let _ = write!(
            xml,
            r#"<w:tc><w:tcPr><w:tcW w:w="{width}" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr><w:p><w:pPr><w:wordWrap w:val="0"/><w:jc w:val="{align}"/></w:pPr><w:r><w:rPr>{bold}<w:sz w:val="22"/></w:rPr><w:t>{}</w:t></w:r></w:p></w:tc>"#,
            escape(value.trim())
        );
    }
    xml.push_str("</w:tr>");
}

fn document_xml(doc: &LaunchActDocument) -> Result<String, String> {
    validate_date(&doc.date)?;
    validate_date(&doc.report_date)?;
    validate_text(&doc.unit, "Підрозділ", 500)?;
    validate_text(&doc.act_number, "Номер акта", 150)?;
    validate_text(&doc.report_number, "Номер ПБД", 150)?;
    validate_text(&doc.signer, "Підписант", 1000)?;
    if doc.unit.trim().is_empty() || doc.rows.is_empty() {
        return Err("Вкажіть підрозділ і додайте майно до акта.".into());
    }
    if doc.rows.len() > 5000 {
        return Err("До одного акта можна включити до 5000 рядків.".into());
    }
    let display_date = |iso: &str| iso.split('-').rev().collect::<Vec<_>>().join(".");
    let day = display_date(&doc.date);
    let report_day = display_date(&doc.report_date);
    let mut xml = format!(
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr><w:keepNext/><w:spacing w:after="120"/><w:jc w:val="right"/></w:pPr><w:r><w:t>Проєкт</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>АКТ ПУСКІВ{}</w:t></w:r></w:p>
<w:p><w:pPr><w:keepNext/><w:spacing w:after="180"/><w:jc w:val="center"/></w:pPr><w:r><w:t>за {day}</w:t></w:r></w:p>
<w:p><w:pPr><w:keepNext/><w:spacing w:after="60"/></w:pPr><w:r><w:t>Підрозділ — {}</w:t></w:r></w:p>
<w:p><w:pPr><w:keepNext/><w:spacing w:after="180"/></w:pPr><w:r><w:t>Підстава — підсумкове бойове донесення{} від {report_day}</w:t></w:r></w:p>
<w:tbl><w:tblPr><w:tblW w:w="14855" w:type="dxa"/><w:jc w:val="center"/><w:tblBorders>"#,
        escape(reference(&doc.act_number)),
        escape(doc.unit.trim()),
        escape(reference(&doc.report_number))
    );
    for side in ["top", "left", "bottom", "right", "insideH", "insideV"] {
        let _ = write!(
            xml,
            r#"<w:{side} w:val="single" w:sz="4" w:color="000000"/>"#
        );
    }
    xml.push_str(r#"</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="75" w:type="dxa"/><w:left w:w="80" w:type="dxa"/><w:bottom w:w="75" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>"#);
    for width in WIDTHS {
        let _ = write!(xml, r#"<w:gridCol w:w="{width}"/>"#);
    }
    xml.push_str("</w:tblGrid>");
    row(&mut xml, HEADINGS, true, false);
    let mut serials = HashSet::new();
    let mut total = Some(0_u64);
    for (index, item) in doc.rows.iter().enumerate() {
        let n = index + 1;
        validate_text(&item.name, HEADINGS[1], 500)?;
        validate_text(&item.serial, HEADINGS[2], 200)?;
        validate_text(&item.code, HEADINGS[3], 200)?;
        if item.name.trim().is_empty() || item.quantity == 0 {
            return Err(format!(
                "У рядку {n} вкажіть назву майна і додатну кількість."
            ));
        }
        let serial = item
            .serial
            .split_whitespace()
            .collect::<String>()
            .replace(['\u{00ad}', '\u{200b}', '\u{feff}'], "")
            .replace(['‐', '‑', '‒', '–', '—', '−'], "-")
            .to_uppercase();
        if !serial.is_empty() && (item.quantity != 1 || !serials.insert(serial)) {
            return Err(format!("Перевірте рядок {n}. Заводський номер має відповідати одній одиниці майна й не повторюватися."));
        }
        let price = kopecks(&item.price).map_err(|e| format!("Рядок {n}. {e}"))?;
        let sum = price
            .map(|v| v.checked_mul(u64::from(item.quantity)).ok_or(TOO_LARGE))
            .transpose()?;
        total = match (total, sum) {
            (Some(t), Some(v)) => Some(t.checked_add(v).ok_or(TOO_LARGE)?),
            _ => None,
        };
        row(
            &mut xml,
            [
                &n.to_string(),
                &item.name,
                &item.serial,
                &item.code,
                &item.quantity.to_string(),
                &money(price),
                &money(sum),
            ],
            false,
            false,
        );
        if xml.len() > 20 * 1024 * 1024 {
            return Err("Документ завеликий. Скоротіть текст у таблиці.".into());
        }
    }
    row(
        &mut xml,
        ["", "Разом", "", "", "", "", &money(total)],
        false,
        true,
    );
    xml.push_str(r#"</w:tbl><w:p><w:pPr><w:keepLines/><w:spacing w:before="360"/></w:pPr><w:r>"#);
    for (index, line) in doc.signer.trim().lines().enumerate() {
        if index > 0 {
            xml.push_str("<w:br/>");
        }
        let _ = write!(xml, r#"<w:t xml:space="preserve">{}</w:t>"#, escape(line));
    }
    xml.push_str(r#"</w:r></w:p><w:sectPr><w:pgSz w:w="16840" w:h="11900" w:orient="landscape"/><w:pgMar w:top="1020" w:right="851" w:bottom="1020" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>"#);
    Ok(xml)
}

pub(crate) fn export_launch_act(path: String, document: LaunchActDocument) -> Result<(), String> {
    let path = Path::new(&path);
    if path.as_os_str().len() > 4096
        || !path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("docx"))
    {
        return Err("Збережіть акт у форматі DOCX.".into());
    }
    let body = document_xml(&document)?;
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut file = tempfile::Builder::new()
        .prefix(".launch-act-")
        .tempfile_in(parent)
        .map_err(|_| WRITE_ERROR)?;
    let mut zip = ZipWriter::new(file.as_file_mut());
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    for (name, xml) in [
        ("[Content_Types].xml", TYPES),
        ("_rels/.rels", ROOT_RELS),
        ("word/document.xml", &body),
        ("word/_rels/document.xml.rels", RELS),
        ("word/styles.xml", STYLES),
    ] {
        zip.start_file(name, options).map_err(|_| WRITE_ERROR)?;
        zip.write_all(xml.as_bytes()).map_err(|_| WRITE_ERROR)?;
    }
    zip.finish()
        .map_err(|_| WRITE_ERROR)?
        .sync_all()
        .map_err(|_| WRITE_ERROR)?;
    file.persist_noclobber(path).map_err(|e| {
        if e.error.kind() == std::io::ErrorKind::AlreadyExists {
            "Файл з такою назвою вже існує. Виберіть іншу назву."
        } else {
            WRITE_ERROR
        }
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        io::{Cursor, Read},
    };

    fn example() -> LaunchActDocument {
        serde_json::from_value(serde_json::json!({
            "unit":"Група А & Б", "date":"2026-12-21", "reportDate":"2026-12-22",
            "actNumber":"№ ТЕСТ-001", "reportNumber":"952-ДСК", "signer":"Керівник\nІван УМОВНИЙ",
            "rows":[
                {"name":"Майно «А»", "serial":"SN-001", "code":"010", "quantity":1, "price":"0,10"},
                {"name":"Майно <Б>", "serial":"", "code":"020", "quantity":3, "price":"0.2"}
            ]
        }))
        .unwrap()
    }

    #[test]
    fn creates_an_editable_table_with_separate_calendar_and_report_dates() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("Акт.DOCX");
        export_launch_act(path.to_string_lossy().into_owned(), example()).unwrap();
        let bytes = fs::read(&path).unwrap();
        let mut zip = zip::ZipArchive::new(Cursor::new(&bytes)).unwrap();
        assert_eq!(zip.len(), 5);
        for i in 0..zip.len() {
            let mut part = zip.by_index(i).unwrap();
            let mut xml = String::new();
            part.read_to_string(&mut xml).unwrap();
            let mut reader = quick_xml::Reader::from_str(&xml);
            while !matches!(reader.read_event().unwrap(), quick_xml::events::Event::Eof) {}
            assert!(!xml.contains("TargetMode="));
            if part.name() != "word/document.xml" {
                continue;
            }
            assert!(xml.contains("Проєкт"));
            assert!(xml.contains("АКТ ПУСКІВ № ТЕСТ-001/ДСК"));
            assert!(xml.contains("за 21.12.2026"));
            assert!(xml.contains("донесення № 952-ДСК від 22.12.2026"));
            assert!(xml.contains("Група А &amp; Б"));
            assert!(xml.contains("Майно &lt;Б&gt;"));
            assert!(xml.contains("<w:br/>"));
            assert_eq!(xml.matches("<w:tr>").count(), 4);
            assert_eq!(xml.matches("<w:tc>").count(), 28);
            assert_eq!(xml.matches("<w:tblHeader/>").count(), 1);
            assert_eq!(xml.matches("<w:cantSplit/>").count(), 4);
            assert!(HEADINGS.iter().all(|h| xml.contains(h)));
            assert_eq!(WIDTHS.iter().sum::<u16>(), 14855);
            assert!(xml.contains("<w:t>0,60</w:t>"));
            assert!(xml.contains("<w:t>0,70</w:t>"));
        }
        let parsed = crate::pbd_summary_import::read(path.to_string_lossy().into_owned()).unwrap();
        assert!(parsed
            .paragraphs
            .iter()
            .any(|line| line == "1\tМайно «А»\tSN-001\t010\t1\t0,10\t0,10"));
    }

    #[test]
    fn never_replaces_an_existing_file_or_leaves_a_partial_document() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("ПБД.docx");
        fs::write(&path, b"original").unwrap();
        let error = export_launch_act(path.to_string_lossy().into_owned(), example()).unwrap_err();
        assert!(error.contains("вже існує"));
        assert_eq!(fs::read(&path).unwrap(), b"original");
        assert!(export_launch_act(
            path.with_extension("doc").to_string_lossy().into_owned(),
            example()
        )
        .is_err());
        let mut doc = example();
        doc.report_date = "2025-02-29".into();
        assert!(export_launch_act(
            tmp.path().join("Новий.docx").to_string_lossy().into_owned(),
            doc
        )
        .is_err());
        assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 1);
    }

    #[test]
    fn distinguishes_missing_amounts_from_zero_and_rejects_bad_prices() {
        let mut doc = example();
        doc.rows[1].price.clear();
        let xml = document_xml(&doc).unwrap();
        assert!(!xml.contains("<w:t>0,00</w:t>"));
        assert_eq!(xml.matches("<w:t>0,10</w:t>").count(), 2);
        doc.rows[1].price = "0".into();
        let xml = document_xml(&doc).unwrap();
        assert_eq!(xml.matches("<w:t>0,00</w:t>").count(), 2);
        assert_eq!(xml.matches("<w:t>0,10</w:t>").count(), 3);
        for invalid in [
            "12.",
            "-1",
            "1.002",
            "1,2,3",
            "NaN",
            "1e4",
            "184467440737095516",
            "184467440737095517",
        ] {
            doc.rows[1].price = invalid.into();
            assert!(document_xml(&doc).is_err(), "{invalid}");
        }
        doc.rows[1].quantity = 1;
        doc.rows[1].price = "184467440737095516.15".into();
        assert!(document_xml(&doc).is_err());
    }

    #[test]
    fn rejects_duplicate_serials_and_invalid_rows() {
        let mut doc = example();
        doc.rows[1].serial = " sn‑ \u{200b}001".into();
        doc.rows[1].quantity = 1;
        assert!(document_xml(&doc).is_err());
        doc.rows[1].serial.clear();
        doc.rows[0].quantity = 2;
        assert!(document_xml(&doc).is_err());
        doc.rows[0].quantity = 1;
        doc.rows[1].quantity = 0;
        assert!(document_xml(&doc).is_err());
        doc.rows[1].quantity = 1;
        doc.rows[1].code = "\0".into();
        assert!(document_xml(&doc).is_err());
        doc.rows.clear();
        assert!(document_xml(&doc).is_err());
    }

    #[test]
    fn keeps_supplied_numbers_without_adding_a_second_suffix() {
        for (input, expected) in [
            ("", ""),
            ("№", ""),
            ("123", " № 123/ДСК"),
            ("№ ТЕСТ-001", " № ТЕСТ-001/ДСК"),
            ("№ 015/ДСК", " № 015/ДСК"),
            ("001-ДСК", " № 001-ДСК"),
            ("123 дск", " № 123 дск"),
        ] {
            assert_eq!(reference(input), expected);
        }
    }
}
