//! Compile the standard form from its fixed wording, editable fields and layout.
//! No local workbooks, user documents or filled examples are bundled.
use std::{env, fs::File, io::Write, path::PathBuf};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

const WORD: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const HEADER: &str = "Для службового користування";
const NOTICE: &str = concat!(
    "Звертаю увагу на персональну відповідальність командирів за невиконання бойових наказів ",
    "(розпоряджень, директив) підпорядкованими підрозділами під час утримання районів, рубежів, ",
    "позицій, від яких залежить стійкість оборони в умовах воєнного стану, а також на вимоги статей ",
    "17, 65 Конституції України, статті 17 Закону України «Про оборону України», частини 2 статті 8 ",
    "Закону України «Про правовий режим воєнного стану», абзаців 2, 4, 10 статті 11, статті 16, ",
    "абзацу 2 статті 30, абзацу 2 статті 37 Статуту внутрішньої служби Збройних Сил України, абзацу 2 ",
    "статті 4, статті 6 Дисциплінарного статуту Збройних Сил України.",
);
const COPY: &str = "Прим.№1";
use crate::form_style::paragraph;

fn document() -> String {
    // Keep the form's paragraph IDs stable for manual editing and signatures.
    let fields = [
        HEADER, COPY, "",
        "{{Кому адресована БР}} КОРОТКА_НАЗВА_ПІДРОЗДІЛУ.", "",
        "БОЙОВЕ РОЗПОРЯДЖЕННЯ {{Чия БР}} {{Старший підрозділ}} ({{Повна назва підрозділу}}) №{{Номер БР}}, КСП «{{Назва КСП}}» – н.п. {{Населений пункт КСП}} {{Час документа}} {{Дата документа}}р.", "",
        "1. КОРОТКІ ВИСНОВКИ ІЗ ОЦІНЮВАННЯ ПРОТИВНИКА І ХАРАКТЕРУ ЙОГО ДІЙ.", "{{Розділ 1}}", "",
        "2. ОБ’ЄКТИ, ЯКІ ВРАЖАЮТЬСЯ В ІНТЕРЕСАХ ВІЙСЬКОВОЇ ЧАСТИНИ СИЛАМИ І ЗАСОБАМИ СТАРШИХ НАЧАЛЬНИКІВ.", "{{Розділ 2}}", "",
        "3. БОЙОВЕ ЗАВДАННЯ", "{{Розділ 3}}", "", NOTICE, "",
        "4. ЗАВДАННЯ СУСІДАМ ТА РОЗМЕЖУВАЛЬНІ ЛІНІЇ З НИМИ.", "{{Розділ 4}}", "",
        "5. ТЕРМІНИ ГОТОВНОСТІ.", "{{Розділ 5}}", "",
        "{{Посада підписанта}}", "{{Звання підписанта}}                         {{Підписант}}", "",
        "Ознайомлений:", "{{Ознайомлені}}",
    ];
    let mut body = String::new();
    for (i, field) in fields.iter().enumerate() {
        body.push_str(&paragraph(i, field));
    }
    format!(
        r#"<w:document xmlns:w="{WORD}" xmlns:r="{REL}"><w:body>{body}<w:sectPr>
<w:headerReference w:type="default" r:id="rIdBrFormDefault"/>
<w:headerReference w:type="first" r:id="rIdBrFormFirst"/>
<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="851" w:right="567" w:bottom="993" w:left="1701" w:header="284" w:footer="0" w:gutter="0"/><w:titlePg/>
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
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/header-br-form-default.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
<Override PartName="/word/header-br-form-first.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
</Types>"#;
    let root = format!(
        r#"<Relationships xmlns="{PKG}"><Relationship Id="rId1" Type="{REL}/officeDocument" Target="word/document.xml"/></Relationships>"#
    );
    let relationships = format!(
        r#"<Relationships xmlns="{PKG}">
<Relationship Id="rIdBrFormStyles" Type="{REL}/styles" Target="styles.xml"/>
<Relationship Id="rIdBrFormSettings" Type="{REL}/settings" Target="settings.xml"/>
<Relationship Id="rIdBrFormDefault" Type="{REL}/header" Target="header-br-form-default.xml"/>
<Relationship Id="rIdBrFormFirst" Type="{REL}/header" Target="header-br-form-first.xml"/>
</Relationships>"#
    );
    let header = format!(
        r#"<w:hdr xmlns:w="{WORD}">{}</w:hdr>"#,
        paragraph(0, HEADER)
    );
    let first = format!(r#"<w:hdr xmlns:w="{WORD}"><w:p/></w:hdr>"#);
    let styles = format!(
        r#"<w:styles xmlns:w="{WORD}">
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="BrFormBody"><w:name w:val="Текст форми"/><w:basedOn w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="BrFormSignature"><w:name w:val="Рядок підпису"/><w:basedOn w:val="BrFormBody"/></w:style>
</w:styles>"#
    );
    let settings = format!(
        r#"<w:settings xmlns:w="{WORD}"><w:defaultTabStop w:val="708"/><w:autoHyphenation w:val="1"/></w:settings>"#
    );
    let content = document();
    for (name, xml) in [
        ("[Content_Types].xml", types),
        ("_rels/.rels", &root),
        ("word/_rels/document.xml.rels", &relationships),
        ("word/document.xml", &content),
        ("word/styles.xml", &styles),
        ("word/settings.xml", &settings),
        ("word/header-br-form-default.xml", &header),
        ("word/header-br-form-first.xml", &first),
    ] {
        zip.start_file(name, options)?;
        zip.write_all(xml.as_bytes())?;
    }
    zip.finish()?;
    Ok(())
}
