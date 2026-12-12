use super::*;
use std::fs;
use tempfile::tempdir;

fn sheet(date: &str, text: &str) -> JournalSheet {
    let headings: Vec<Heading> = serde_json::from_str(HEADINGS).unwrap();
    let mut fields: BTreeMap<_, _> = headings
        .into_iter()
        .map(|h| (h.id, String::new()))
        .collect();
    fields.insert("5".into(), text.into());
    JournalSheet {
        date: date.into(),
        time: "23:59".into(),
        title: "ЖУРНАЛ • ПРИКЛАД".into(),
        note: "Примітка\nДругий рядок".into(),
        rank: "Підпис".into(),
        signer: "Ім’я ПРІЗВИЩЕ".into(),
        position: "Посада".into(),
        fields,
    }
}

fn verify_xml(xml: &str) {
    let mut reader = quick_xml::Reader::from_str(xml);
    loop {
        if let quick_xml::events::Event::Eof = reader.read_event().unwrap() {
            return;
        }
    }
}

#[test]
fn daily_preserves_geometry_and_literal_manual_lines() {
    let bytes = render(&sheet(
        "2026-12-03",
        "  A & <B>\r\n\tДругий рядок <!--day-->",
    ))
    .unwrap();
    let xml = read_xml(&bytes, MAX_XML).unwrap();
    verify_xml(&xml);
    for marker in [
        r#"<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>"#,
        r#"<w:pgMar w:top="426" w:right="850" w:bottom="426" w:left="850""#,
        r#"<w:gridCol w:w="1844"/>"#,
        r#"<w:gridCol w:w="12473"/>"#,
        r#"<w:gridCol w:w="1418"/>"#,
        "03.12.2026 року",
        "23 год. 59 хв.",
        "Times New Roman",
        r#"<w:sz w:val="24"/>"#,
        "  A &amp; &lt;B&gt;",
        "Другий рядок &lt;!--day--&gt;",
        "<w:tab/>",
        r#"<w:tab w:val="right""#,
        "ПРІЗВИЩЕ",
        "10.1 Втрати своїх військ:",
        "11. ",
        "<w:cantSplit/>",
    ] {
        assert!(xml.contains(marker), "{marker}");
    }
    assert_eq!(xml.matches("<w:tr>").count(), 4);
    assert_eq!(xml.matches("<w:tc>").count(), 12);
    assert_eq!(xml.matches("<w:b/>").count(), 32);
    assert_eq!(xml.matches(DAY_START).count(), 1);
    assert!(!xml.contains("<!--content-->"));
}

#[test]
fn daily_and_monthly_word_keep_template_text_and_section_ten_numbering() {
    let dir = tempdir().unwrap();
    let template: Vec<serde_json::Value> = serde_json::from_str(HEADINGS).unwrap();
    let mut day = sheet("2026-12-03", "");
    for section in template {
        if let Some(text) = section["defaultText"].as_str() {
            day.fields
                .insert(section["id"].as_str().unwrap().into(), text.into());
        }
    }
    export_monthly(dir.path(), &day).unwrap();
    let root = dir.path().join("ЖБД");
    for file in [
        root.join("Грудень 2026/ЖБД 03.12.2026.docx"),
        root.join("ЖБД Грудень 2026.docx"),
    ] {
        let xml = read_xml(&fs::read(file).unwrap(), BOOK_LIMIT).unwrap();
        verify_xml(&xml);
        let lines: Vec<_> = xml
            .split(r#"<w:t xml:space="preserve">"#)
            .skip(1)
            .map(|s| s.split_once("</w:t>").unwrap().0)
            .collect();
        assert!(!lines.iter().any(|s| s.starts_with("9.1")));
        assert_eq!(lines.iter().filter(|&&s| s == "Без змін.").count(), 4);
        for number in 1..=4 {
            let prefix = format!("{number}. ");
            let index = lines.iter().position(|s| s.starts_with(&prefix)).unwrap();
            assert_eq!(lines[index + 1], "Без змін.");
        }
        let i = lines.iter().position(|s| s.starts_with("10. ")).unwrap();
        assert_eq!(
            &lines[i + 1..i + 7],
            [
                "10.1 Втрати своїх військ:",
                "Відсутні.",
                "10.2. Втрати військ противника:",
                "Відсутні.",
                "10.3. Витрати засобів ураження:",
                "Відсутні.",
            ]
        );
        // The note column is serialized between the body and the closing row.
        assert_eq!(&lines[i + 7..i + 9], ["Примітка", "Другий рядок"]);
        assert!(lines[i + 9].starts_with("11. "));
    }
}

#[test]
fn real_monthly_docx_replaces_one_day_and_orders_rows_chronologically() {
    let temp = tempdir().unwrap();
    let root = temp.path().join("Редактор Підрозділу");
    fs::create_dir(&root).unwrap();
    let journal = root.join("ЖБД");
    let folder = journal.join("Грудень 2026");
    let monthly = journal.join("ЖБД Грудень 2026.docx");
    export_monthly(&root, &sheet("2026-12-31", "Пізніший запис")).unwrap();
    let first = folder.join("ЖБД 31.12.2026.docx");
    let preserved = fs::read(&first).unwrap();
    export_monthly(&root, &sheet("2026-12-03", "Попередня версія")).unwrap();
    let update = sheet("2026-12-03", "Виправлена версія");
    export_monthly(&root, &update).unwrap();
    let book_bytes = fs::read(&monthly).unwrap();
    export_monthly(&root, &update).unwrap();
    assert_eq!(book_bytes, fs::read(&monthly).unwrap());
    assert_eq!(preserved, fs::read(first).unwrap());
    let single = fs::read(folder.join("ЖБД 03.12.2026.docx")).unwrap();
    assert_eq!(single, render(&update).unwrap());
    assert_eq!(fs::read_dir(&journal).unwrap().count(), 2);
    assert_eq!(fs::read_dir(&folder).unwrap().count(), 3);
    let book = read_xml(&book_bytes, BOOK_LIMIT).unwrap();
    verify_xml(&book);
    for term in [
        "ЖУРНАЛ • ПРИКЛАД",
        "Дата, час",
        "<w:tbl>",
        "Виправлена версія",
        "Пізніший запис",
        "31.12.2026 року",
        "03.12.2026 року",
    ] {
        assert_eq!(book.matches(term).count(), 1, "{term}");
    }
    assert_eq!(book.matches("<w:tr>").count(), 6);
    assert!(book.find("Виправлена").unwrap() < book.find("Пізніший").unwrap());
    assert!(!book.contains("Попередня версія"));
}

#[test]
fn monthly_docx_books_are_separate_across_months_and_years() {
    let temp = tempdir().unwrap();
    let root = temp.path();
    let journal = root.join("ЖБД");
    let fixtures = [
        ("2026-12-31", "31.12.2026", "Грудень 2026", "Альфа"),
        ("2027-01-01", "01.01.2027", "Січень 2027", "Бета"),
        ("2027-02-01", "01.02.2027", "Лютий 2027", "Гама"),
        ("2027-12-31", "31.12.2027", "Грудень 2027", "Дельта"),
        ("2028-02-29", "29.02.2028", "Лютий 2028", "Епсилон"),
    ];
    for (date, _, _, text) in fixtures {
        export_monthly(root, &sheet(date, text)).unwrap();
    }
    for (_, stamp, month, text) in fixtures {
        let folder = journal.join(month);
        let daily = fs::read(folder.join(format!("ЖБД {stamp}.docx"))).unwrap();
        let book = fs::read(journal.join(format!("ЖБД {month}.docx"))).unwrap();
        assert!(folder.join(".zhbd-index.json").is_file());
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 2);
        for bytes in [daily, book] {
            let xml = read_xml(&bytes, BOOK_LIMIT).unwrap();
            verify_xml(&xml);
            assert_eq!(xml.matches(stamp).count(), 1);
            assert_eq!(xml.matches(text).count(), 1);
            assert_eq!(xml.matches("<w:tr>").count(), 4);
            for (_, _, _, other) in fixtures {
                if other != text {
                    assert!(!xml.contains(other));
                }
            }
        }
    }
    assert_eq!(fs::read_dir(journal).unwrap().count(), 2 * fixtures.len());
}

#[test]
fn missing_monthly_book_recovers_from_verified_days_only() {
    let temp = tempdir().unwrap();
    let root = temp.path();
    let journal = root.join("ЖБД");
    let folder = journal.join("Березень 2026");
    let book = journal.join("ЖБД Березень 2026.docx");
    let early = sheet("2026-03-01", "День один");
    let current = sheet("2026-03-02", "День два");
    export_monthly(root, &early).unwrap();
    export_monthly(root, &current).unwrap();
    let original = fs::read(&book).unwrap();
    fs::remove_file(&book).unwrap();
    export_monthly(root, &current).unwrap();
    assert_eq!(fs::read(&book).unwrap(), original);
    fs::remove_file(&book).unwrap();
    let earlier_path = folder.join("ЖБД 01.03.2026.docx");
    fs::write(&earlier_path, b"unrecognized").unwrap();
    assert!(export_monthly(root, &current).is_err());
    assert!(!book.exists());
    assert_eq!(fs::read(earlier_path).unwrap(), b"unrecognized");
}

#[test]
fn refuse_invalid_incomplete_or_excessive_documents_before_writing_files() {
    let dir = tempdir().unwrap();
    for (date, body) in [
        ("2026-02-29", "a"),
        ("2026-12-01", " \t"),
        ("2026-12-01", "\u{0}"),
    ] {
        assert!(export_monthly(dir.path(), &sheet(date, body)).is_err());
    }
    let mut current = sheet("2026-12-01", "a");
    current.time = "25:00".into();
    assert!(render(&current).is_err());
    current.time = "17:49".into();
    current.fields.remove("1");
    assert!(render(&current).is_err());
    assert!(render(&sheet("2026-12-01", &"\n".repeat(25000))).is_err());
    assert!(make_book(
        &[package("<w:document/>").unwrap()],
        &daily_xml(&sheet("2026-12-01", "A")).unwrap()
    )
    .is_err());
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
}

#[test]
fn book_only_accepts_known_layout_and_untrusted_input_as_literal_text() {
    let reference = daily_xml(&sheet("2026-12-01", "A")).unwrap();
    let mut old = sheet(
        "2026-11-30",
        "Примітка & <текст> з \tлапками \"' й літерами",
    );
    old.fields.insert("6".into(), "Загальний текст".into());
    let known = daily_xml(&old).unwrap();
    assert!(make_book(&[package(&known).unwrap()], &reference).is_ok());
    for forged in [
        known.replace("<w:r>", "<w:r extra=\"1\">"),
        known.replace("</w:r>", "<w:other/></w:r>"),
        known.replace("</w:tbl>", "<!--other--></w:tbl>"),
    ] {
        assert!(make_book(&[package(&forged).unwrap()], &reference).is_err());
    }
}
