//! Produce the public editor's empty DOCX at compile time. The only inputs are
//! field names and formatting constants in this file. No local documents are read.
use std::{env, fs::File, io::Write, path::PathBuf};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

const WORD: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const HEADER: &str = "Для службового користування";
const FONT: &str = r#"<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/><w:sz w:val="28"/><w:lang w:val="uk-UA"/>"#;

fn paragraph(text: &str, align: &str, title: bool) -> String {
    let keep = if title { "<w:keepNext/>" } else { "" };
    let weight = if title { "<w:b/>" } else { "" };
    let spacing = if text.is_empty() { 130 } else { 290 };
    let text = text
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    format!(
        r#"<w:p><w:pPr>{keep}<w:spacing w:after="0" w:line="{spacing}" w:lineRule="exact"/><w:jc w:val="{align}"/><w:rPr>{FONT}</w:rPr></w:pPr><w:r><w:rPr>{weight}{FONT}</w:rPr><w:t xml:space="preserve">{text}</w:t></w:r></w:p>"#
    )
}

fn document() -> String {
    // Keep the form's paragraph IDs stable for manual editing and signatures.
    let fields = [
        HEADER, "Прим. № 1", "",
        "{{Кому адресована БР}} КОРОТКА_НАЗВА_ПІДРОЗДІЛУ.", "",
        "БР {{Чия БР}} {{Старший підрозділ}} {{Повна назва підрозділу}} №{{Номер БР}}. {{Назва КСП}} {{Населений пункт КСП}}. {{Час документа}} {{Дата документа}}", "",
        "1.", "{{Розділ 1}}", "",
        "2.", "{{Розділ 2}}", "",
        "3. Завдання", "{{Розділ 3}}", "", "", "",
        "4.", "{{Розділ 4}}", "",
        "5.", "{{Розділ 5}}", "",
        "{{Посада підписанта}}", "{{Звання підписанта}}                         {{Підписант}}", "",
        "Ознайомлений:", "{{Ознайомлені}}",
    ];
    let mut body = String::new();
    for (i, field) in fields.iter().enumerate() {
        let alignment = match i {
            0 | 1 | 3 => "right",
            5 => "center",
            8 | 11 | 14 | 19 | 22 | 25 | 28 => "both",
            _ => "left",
        };
        body.push_str(&paragraph(
            field,
            alignment,
            matches!(i, 5 | 7 | 10 | 13 | 18 | 21 | 27),
        ));
    }
    format!(
        r#"<w:document xmlns:w="{WORD}" xmlns:r="{REL}"><w:body>{body}<w:sectPr>
<w:headerReference w:type="default" r:id="rIdBrFormDefault"/>
<w:headerReference w:type="first" r:id="rIdBrFormFirst"/>
<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="567" w:bottom="1134" w:left="1701" w:header="510" w:footer="510" w:gutter="0"/><w:titlePg/>
</w:sectPr></w:body></w:document>"#
    )
}

pub fn generate() -> Result<(), Box<dyn std::error::Error>> {
    let destination = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("blank-form.docx");
    let mut zip = ZipWriter::new(File::create(destination)?);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let types = r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/header-br-form-default.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
<Override PartName="/word/header-br-form-first.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
</Types>"#;
    let root = format!(
        r#"<Relationships xmlns="{PKG}"><Relationship Id="rId1" Type="{REL}/officeDocument" Target="word/document.xml"/></Relationships>"#
    );
    let relationships = format!(
        r#"<Relationships xmlns="{PKG}">
<Relationship Id="rIdBrFormDefault" Type="{REL}/header" Target="header-br-form-default.xml"/>
<Relationship Id="rIdBrFormFirst" Type="{REL}/header" Target="header-br-form-first.xml"/>
</Relationships>"#
    );
    let header = format!(
        r#"<w:hdr xmlns:w="{WORD}">{}</w:hdr>"#,
        paragraph(HEADER, "right", false)
    );
    let first = format!(r#"<w:hdr xmlns:w="{WORD}"><w:p/></w:hdr>"#);
    let content = document();
    for (name, xml) in [
        ("[Content_Types].xml", types),
        ("_rels/.rels", &root),
        ("word/_rels/document.xml.rels", &relationships),
        ("word/document.xml", &content),
        ("word/header-br-form-default.xml", &header),
        ("word/header-br-form-first.xml", &first),
    ] {
        zip.start_file(name, options)?;
        zip.write_all(xml.as_bytes())?;
    }
    zip.finish()?;
    Ok(())
}
