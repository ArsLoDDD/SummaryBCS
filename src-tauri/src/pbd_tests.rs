use super::*;

fn part(bytes: &[u8], name: &str) -> Vec<u8> {
    let mut zip = ZipArchive::new(Cursor::new(bytes)).unwrap();
    let mut result = Vec::new();
    zip.by_name(name).unwrap().read_to_end(&mut result).unwrap();
    result
}

fn body(bytes: &[u8]) -> String {
    String::from_utf8(part(bytes, "word/document.xml")).unwrap()
}

fn complete_document() -> PbdDocument {
    let template = body(TEMPLATE);
    let values = marker_ranges(&template)
        .into_iter()
        .filter(|(_, key)| *key != "shelling_rows")
        .map(|(_, key)| (key.to_string(), format!("VALUE_{key}")))
        .collect();
    PbdDocument {
        values,
        ..PbdDocument::default()
    }
}

fn test_shelling(mark: &str) -> PbdShellingRow {
    PbdShellingRow {
        time: "12:30".into(),
        shelling_type: "ТЕСТ".into(),
        target: mark.into(),
        direction: "Умовний напрямок".into(),
        response: "Вжиті заходи".into(),
    }
}

fn no_partial_files(directory: &Path) {
    assert!(!fs::read_dir(directory).unwrap().any(|entry| {
        entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".pbd-export-")
    }));
}

#[test]
fn document_notice_uses_sentence_case_in_template_and_rendered_report() {
    let rendered = render_document(complete_document()).unwrap();
    for bytes in [TEMPLATE, rendered.as_slice()] {
        let xml = body(bytes);
        assert!(xml.contains("Для службового користування"));
        assert!(!xml.contains("ДЛЯ СЛУЖБОВОГО КОРИСТУВАННЯ"));
    }
}

#[test]
fn recipient_route_spans_word_runs_without_changing_run_or_paragraph_properties() {
    let original = concat!(
        "<w:document><w:body><w:p w:rsidR=\"1234\"><w:pPr><w:jc w:val=\"right\"/></w:pPr>",
        "<w:r><w:rPr><w:b/></w:rPr><w:t xml:space=\"preserve\">Командиру {{recipient}} (через </w:t></w:r>",
        "<w:bookmarkStart w:id=\"1\"/><w:r><w:rPr><w:i/></w:rPr><w:t>групу бойо</w:t></w:r>",
        "<w:r><w:rPr><w:color w:val=\"000000\"/></w:rPr><w:t>вого управління штабу)</w:t></w:r>",
        "<w:bookmarkEnd w:id=\"1\"/></w:p>",
        "<w:p><w:r><w:t>Інший текст: (через групу бойового управління штабу)</w:t></w:r></w:p>",
        "</w:body></w:document>"
    );
    let expected = original
        .replace(
            "Командиру {{recipient}} (через ",
            "Командиру {{recipient}} (через групу планування штабу)",
        )
        .replace("<w:t>групу бойо</w:t>", "<w:t></w:t>")
        .replace("<w:t>вого управління штабу)</w:t>", "<w:t></w:t>");
    let output = with_planning_recipient(original).unwrap();
    assert_eq!(output, expected);
    assert_eq!(with_planning_recipient(&output).unwrap(), output);
}

#[test]
fn generated_recipient_uses_planning_group_and_keeps_the_original_template_unchanged() {
    let original = TEMPLATE.to_vec();
    let source = body(TEMPLATE);
    assert!(source.contains("(через групу бойового управління штабу)"));
    let rendered = body(&render_document(complete_document()).unwrap());
    let paragraph =
        containing_element(&rendered, rendered.find("VALUE_recipient").unwrap(), "w:p").unwrap();
    assert!(rendered[paragraph.clone()].contains("(через групу планування штабу)"));
    assert!(!rendered.contains("(через групу бойового управління штабу)"));
    let source_paragraph =
        containing_element(&source, source.find("{{recipient}}").unwrap(), "w:p").unwrap();
    for tag in ["w:pPr", "w:rPr"] {
        assert_eq!(
            xml_element(&rendered[paragraph.clone()], tag),
            xml_element(&source[source_paragraph.clone()], tag),
            "{tag} formatting must stay unchanged"
        );
    }
    assert_eq!(TEMPLATE, original);
}

#[test]
fn only_yellow_highlights_and_shading_are_removed_without_changing_other_formatting() {
    let original = concat!(
        "<w:r><w:rPr><w:b/><w:highlight w:val=\"yellow\"/>",
        "<w:color w:val=\"FFFF00\"/><w:highlight w:val=\"green\"/>",
        "<w:highlight w:val='none'/><w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"FFFF00\"/>",
        "<w:shd w:fill='ffff00' w:val='clear'></w:shd>",
        "<w:highlight\n w:val = 'yellow'></w:highlight>",
        "<w:shd w:fill=\"156082\"/><w:shd w:fill=\"cad1d7\"/><w:shd w:fill=\"auto\"/>",
        "</w:rPr><w:t>Текст &lt;w:highlight w:val=&quot;yellow&quot;/&gt;</w:t></w:r>",
    );
    let expected = concat!(
        "<w:r><w:rPr><w:b/>",
        "<w:color w:val=\"FFFF00\"/><w:highlight w:val=\"green\"/>",
        "<w:highlight w:val='none'/>",
        "<w:shd w:fill=\"156082\"/><w:shd w:fill=\"cad1d7\"/><w:shd w:fill=\"auto\"/>",
        "</w:rPr><w:t>Текст &lt;w:highlight w:val=&quot;yellow&quot;/&gt;</w:t></w:r>",
    );
    assert_eq!(without_yellow_marking(original), expected);
    assert_eq!(without_yellow_marking(expected), expected);
}

#[test]
fn generated_word_parts_strip_yellow_marks_but_source_template_and_other_parts_stay_intact() {
    let source_before = TEMPLATE.to_vec();
    let mut source = ZipArchive::new(Cursor::new(TEMPLATE)).unwrap();
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let mut expected_parts = BTreeMap::new();
    for index in 0..source.len() {
        let mut entry = source.by_index(index).unwrap();
        let name = entry.name().to_string();
        let mut bytes = Vec::new();
        entry.read_to_end(&mut bytes).unwrap();
        if [
            "word/document.xml",
            "word/header1.xml",
            "word/footer1.xml",
            "word/styles.xml",
        ]
        .contains(&name.as_str())
        {
            let xml = String::from_utf8(bytes).unwrap();
            let marks = "<w:highlight w:val=\"yellow\"/><w:shd w:fill=\"FFFF00\"/>";
            let marked = if xml.contains("<w:rPr>") {
                xml.replacen("<w:rPr>", &format!("<w:rPr>{marks}"), 1)
            } else {
                xml.replacen("<w:r/>", &format!("<w:r><w:rPr>{marks}</w:rPr></w:r>"), 1)
            };
            assert_ne!(marked, xml, "a marked run is required in {name}");
            bytes = marked.into_bytes();
        }
        expected_parts.insert(name.clone(), bytes.clone());
        writer
            .start_file(name, SimpleFileOptions::default())
            .unwrap();
        writer.write_all(&bytes).unwrap();
    }
    let marked_template = writer.finish().unwrap().into_inner();
    let marked_before = marked_template.clone();
    let rendered = render_template(&marked_template, complete_document()).unwrap();
    for (name, original) in expected_parts {
        let mut actual = part(&rendered, &name);
        if name == "word/styles.xml" {
            let styles = String::from_utf8(actual).unwrap();
            actual = styles.replacen(IMPRINT_STYLE, "", 1).into_bytes();
        }
        if name == "word/document.xml" {
            let text = String::from_utf8(actual).unwrap();
            assert!(!text.contains("<w:highlight w:val=\"yellow\"/>"));
            assert!(!text.contains("<w:shd w:fill=\"FFFF00\"/>"));
            assert!(text.contains("VALUE_recipient"));
        } else if name.starts_with("word/") && name.ends_with(".xml") {
            assert_eq!(
                actual,
                without_yellow_marking(&String::from_utf8(original).unwrap()).as_bytes(),
                "{name}"
            );
        } else {
            assert_eq!(actual, original, "{name}");
        }
    }
    assert_eq!(marked_template, marked_before);
    assert_eq!(TEMPLATE, source_before);
}

#[test]
fn complete_original_template_is_rendered_without_markers_or_source_changes() {
    let source = TEMPLATE.to_vec();
    assert_eq!(
        marker_ranges(&body(TEMPLATE))
            .into_iter()
            .map(|(_, key)| key.to_string())
            .collect::<HashSet<_>>()
            .len(),
        131
    );
    let bytes = render_document(complete_document()).unwrap();
    let text = body(&bytes);
    assert!(!text.contains("{{"));
    assert!(text.contains("VALUE_recipient"));
    assert!(text.contains("VALUE_report_number"));
    assert!(text.contains("ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ"));
    assert!(text.contains("ВИСНОВКИ З ОЦІНКИ ПРОТИВНИКА"));
    assert!(text.contains("ПОЗИЦІЙ") || text.contains("Положення підрозділів"));
    assert!(text.contains("ІНШІ ПИТАННЯ"));
    assert_eq!(TEMPLATE, source);
    let template = ZipArchive::new(Cursor::new(TEMPLATE)).unwrap();
    let rendered = ZipArchive::new(Cursor::new(&bytes)).unwrap();
    assert_eq!(template.len(), rendered.len());
}

#[test]
fn equipment_heading_starts_after_the_unchanged_section_break_without_spacer_pages() {
    let original = body(TEMPLATE);
    let output = body(&render_document(complete_document()).unwrap());
    let original_sections = xml_element_ranges(&original, "w:sectPr")
        .into_iter()
        .map(|range| &original[range])
        .collect::<Vec<_>>();
    let output_sections = xml_element_ranges(&output, "w:sectPr")
        .into_iter()
        .map(|range| &output[range])
        .collect::<Vec<_>>();
    assert_eq!(original_sections.len(), 2);
    assert_eq!(output_sections.len(), 3);
    assert_eq!(&output_sections[..2], original_sections);
    let heading_position = output.find("6.2. ВТРАТИ ОВТ").unwrap();
    let heading = containing_element(&output, heading_position, "w:p").unwrap();
    let first_section = output.find("<w:sectPr>").unwrap();
    let section_paragraph = containing_element(&output, first_section, "w:p").unwrap();
    assert_eq!(section_paragraph.end, heading.start);
    assert!(output[heading.clone()].contains("<w:keepNext/>"));
    let equipment = output.find("VALUE_own_equipment_total").unwrap();
    assert!(first_section < heading_position && heading.end < equipment);
    assert!(!output[heading.end..equipment].contains("<w:p></w:p>"));
    assert!(output.find("СЗЧ – VALUE_own_personnel_szch").unwrap() < first_section);
    let original_heading =
        containing_element(&original, original.find("6.2. ВТРАТИ ОВТ").unwrap(), "w:p").unwrap();
    let original_section =
        containing_element(&original, original.find("<w:sectPr>").unwrap(), "w:p").unwrap();
    assert!(original_heading.end < original_section.start);
    assert_eq!(&output[section_paragraph], &original[original_section]);
}

#[test]
fn only_the_imprint_is_anchored_to_the_last_pages_lower_margin() {
    let mut document = complete_document();
    // This is ordinary body text and must not be used as the page boundary.
    document
        .values
        .insert("other_issues".into(), "Надруковано один примірник.".into());
    let rendered = render_document(document).unwrap();
    let xml = body(&rendered);
    let style = r#"<w:pStyle w:val="PbdImprint"/>"#;
    assert_eq!(xml.matches(style).count(), 1);
    assert!(!xml.contains("<w:pageBreakBefore/>"));
    assert!(!IMPRINT_STYLE.contains("pageBreakBefore"));
    assert_eq!(xml.matches(IMPRINT_FRAME).count(), 1);
    let first = containing_element(&xml, xml.find(style).unwrap(), "w:p").unwrap();
    let signed = containing_element(
        &xml,
        xml[..first.start].rfind("VALUE_report_date").unwrap(),
        "w:p",
    )
    .unwrap();
    assert_eq!(signed.end, first.start);
    assert!(xml[signed].contains("<w:sectPr>"));
    assert!(xml[first.clone()].contains("Надруковано"));
    let last_page = &xml[first.start..];
    assert_eq!(xml_element_ranges(last_page, "w:p").len(), 1);
    assert_eq!(last_page.matches("<w:br/>").count(), 5);
    assert!(last_page.contains("<w:keepLines/>"));
    assert!(last_page.contains(r#"w:vAnchor="margin""#));
    assert!(last_page.contains(r#"w:yAlign="bottom""#));
    assert!(last_page.contains(r#"<w:type w:val="nextPage"/>"#));
    assert!(last_page.contains(r#"<w:vAlign w:val="bottom"/>"#));
    assert!(last_page.contains(r#"w:bottom="1134""#));
    assert!(last_page.contains("<w:titlePg/>"));
    assert!(!last_page.contains("headerReference"));
    assert!(last_page.ends_with("</w:sectPr></w:body></w:document>"));
    assert!(last_page.contains("VALUE_report_date</w:t></w:r></w:p><w:sectPr>"));
    assert_eq!(last_page.matches("VALUE_report_date").count(), 1);
    assert!(!last_page.contains("VALUE_signer_rank"));
    assert!(!last_page.contains("VALUE_signer_position"));
    assert!(last_page.contains("VALUE_signer_surname"));
    assert!(last_page.contains("VALUE_arm_number"));
}

#[test]
fn blank_preview_has_empty_fields_not_invented_facts() {
    let text = body(&render_document(PbdDocument::default()).unwrap());
    assert!(!text.contains("{{"));
    assert!(!text.contains("не вказано"));
    assert!(!text.contains("78%"));
    assert!(!text.contains("південні околиці"));
}

#[test]
fn contextual_bro_and_sector_headings_stay_with_crew_but_participant_rows_do_not_chain() {
    let mut document = complete_document();
    let headings = [
        "У межах БРО УМОВНИЙ БАТАЛЬЙОН:",
        "У межах смуги оборони УМОВНИЙ СЕКТОР:",
    ];
    document.blocks.insert(
        "flight_operations".into(),
        headings
            .iter()
            .flat_map(|text| {
                [
                    PbdBlockLine {
                        text: text.to_string(),
                        bold: true,
                        kind: Some("paragraph".into()),
                        ..PbdBlockLine::default()
                    },
                    PbdBlockLine {
                        text: "Із стартової позиції УМОВНА виконується чергування у складі:".into(),
                        kind: Some("paragraph".into()),
                        ..PbdBlockLine::default()
                    },
                    PbdBlockLine {
                        text: "-солдат УМОВНИЙ Приклад;".into(),
                        kind: Some("item".into()),
                        ..PbdBlockLine::default()
                    },
                    PbdBlockLine {
                        text: "Противник не проводив наступальні дії;".into(),
                        bold: true,
                        kind: Some("paragraph".into()),
                        ..PbdBlockLine::default()
                    },
                ]
            })
            .collect(),
    );
    let output = body(&render_document(document).unwrap());
    for heading in headings {
        let range = containing_element(&output, output.find(heading).unwrap(), "w:p").unwrap();
        assert!(output[range].contains("<w:keepNext/>"));
    }
    for text in [
        "Із стартової позиції УМОВНА",
        "-солдат УМОВНИЙ Приклад;",
        "Противник не проводив наступальні дії;",
    ] {
        let range = containing_element(&output, output.find(text).unwrap(), "w:p").unwrap();
        assert!(!output[range].contains("<w:keepNext/>"), "{text}");
    }
    let properties = "<w:pPr><w:keepNext w:val=\"0\"/><w:spacing w:line=\"240\"/></w:pPr>";
    let heading = PbdBlockLine {
        text: headings[0].into(),
        bold: true,
        kind: Some("paragraph".into()),
        ..PbdBlockLine::default()
    };
    let paragraph = block_paragraph(&heading, properties, None);
    assert_eq!(paragraph.matches("<w:keepNext").count(), 1);
    assert!(!paragraph.contains("<w:keepNext w:val=\"0\"/>"));
    assert!(paragraph.contains("<w:spacing w:line=\"240\"/>"));
}

#[test]
fn source_styles_headers_page_fields_and_metadata_remain_byte_identical() {
    let bytes = render_document(complete_document()).unwrap();
    let styles = String::from_utf8(part(&bytes, "word/styles.xml")).unwrap();
    assert_eq!(styles.matches(IMPRINT_STYLE).count(), 1);
    assert_eq!(
        styles.replacen(IMPRINT_STYLE, "", 1).as_bytes(),
        part(TEMPLATE, "word/styles.xml"),
    );
    for name in [
        "word/numbering.xml",
        "word/theme/theme1.xml",
        "word/header1.xml",
        "word/header2.xml",
        "word/header3.xml",
        "word/header4.xml",
        "word/footer1.xml",
        "word/footer2.xml",
        "word/settings.xml",
        "docProps/core.xml",
        "word/_rels/document.xml.rels",
    ] {
        assert_eq!(part(&bytes, name), part(TEMPLATE, name), "{name}");
    }
    let original = body(TEMPLATE);
    let output = body(&bytes);
    assert_eq!(
        xml_element_ranges(&original, "w:sectPr")
            .into_iter()
            .map(|range| original[range].to_string())
            .collect::<Vec<_>>(),
        xml_element_ranges(&output, "w:sectPr")
            .into_iter()
            .take(2)
            .map(|range| output[range].to_string())
            .collect::<Vec<_>>()
    );
}

#[test]
fn user_xml_characters_newlines_tabs_and_marker_syntax_remain_literal() {
    let mut document = complete_document();
    document.values.insert(
        "recipient".into(),
        "A<&\"B>\nрядок\tтаб {{ksp_name}}".into(),
    );
    document
        .values
        .insert("ksp_name".into(), "NOT_RECURSIVELY_INSERTED".into());
    let text = body(&render_document(document).unwrap());
    assert!(text.contains("A&lt;&amp;&quot;B&gt;"));
    assert!(text.contains("<w:br/>"));
    assert!(text.contains("<w:tab/>"));
    assert!(text.contains("таб {{ksp_name}}"));
    assert!(!text.contains("таб NOT_RECURSIVELY_INSERTED"));
    assert!(!text.contains("A<&"));
}

#[test]
fn rich_events_keep_participant_paragraphs_formatting_and_user_text() {
    let mut document = complete_document();
    document.blocks.insert(
        "period_events".into(),
        vec![
            PbdBlockLine {
                text: "12:30 — тестова подія <без XML>".into(),
                bold: true,
                kind: Some("paragraph".into()),
                ..Default::default()
            },
            PbdBlockLine {
                text: "-солдат ПРИКЛАД Іван Іванович\nдруга строка".into(),
                kind: Some("item".into()),
                ..Default::default()
            },
            PbdBlockLine {
                text: "Продовження".into(),
                kind: Some("continuation".into()),
                ..Default::default()
            },
            PbdBlockLine {
                runs: vec![
                    PbdBlockRun {
                        text: "Жирний".into(),
                        bold: true,
                    },
                    PbdBlockRun {
                        text: " та звичайний & текст {{recipient}}".into(),
                        bold: false,
                    },
                ],
                ..Default::default()
            },
        ],
    );
    let text = body(&render_document(document).unwrap());
    assert!(text.contains("12:30 — тестова подія &lt;без XML&gt;"));
    assert!(text.contains("ПРИКЛАД Іван Іванович</w:t><w:br/>"));
    assert!(text.contains("<w:ind w:left=\"709\" w:hanging=\"283\"/>"));
    assert!(text.contains("<w:ind w:left=\"709\"/>"));
    assert!(text.contains("<w:b w:val=\"1\"/>"));
    assert!(text.contains("<w:b w:val=\"0\"/>"));
    assert!(text.contains("та звичайний &amp; текст {{recipient}}"));
    assert!(!text.contains("VALUE_period_events"));
}

#[test]
fn empty_rich_block_keeps_a_valid_empty_paragraph() {
    let mut document = complete_document();
    document.blocks.insert("period_events".into(), Vec::new());
    let text = body(&render_document(document).unwrap());
    assert!(!text.contains("VALUE_period_events"));
    assert!(text.contains("<w:t xml:space=\"preserve\"></w:t>"));
}

#[test]
fn shelling_table_keeps_header_and_has_zero_placeholder_or_two_numbered_rows() {
    for count in [0, 2] {
        let mut document = complete_document();
        document.shelling_rows = (0..count)
            .map(|index| test_shelling(&format!("ОБ’ЄКТ {index} <&>")))
            .collect();
        let text = body(&render_document(document).unwrap());
        let table = xml_element(&text, "w:tbl").unwrap();
        assert_eq!(xml_element_ranges(&table, "w:tr").len(), count.max(1) + 1);
        assert!(table.contains("w:val=\"1278\""));
        assert!(table.contains("w:val=\"402\""));
        assert!(!table.contains("{{shelling_rows}}"));
        if count == 2 {
            assert!(table.contains("ОБ’ЄКТ 0 &lt;&amp;&gt;"));
            assert!(table.contains("ОБ’ЄКТ 1 &lt;&amp;&gt;"));
            assert!(table.contains(">1</w:t>"));
            assert!(table.contains(">2</w:t>"));
        } else {
            assert!(table.matches(">-</w:t>").count() >= 6);
        }
    }
}

#[test]
fn signer_uses_fixed_width_borderless_two_cell_layout() {
    let mut document = complete_document();
    document
        .values
        .insert("signer_rank".into(), "капітан".into());
    document
        .values
        .insert("signer_given_name".into(), "Іван".into());
    document
        .values
        .insert("signer_surname".into(), "ПРИКЛАД".into());
    let text = body(&render_document(document).unwrap());
    let table = xml_element_ranges(&text, "w:tbl")
        .into_iter()
        .map(|range| &text[range])
        .find(|table| table.contains(">капітан</w:t>"))
        .unwrap();
    assert!(table.contains("<w:tblW w:w=\"9632\""));
    assert_eq!(table.matches("<w:gridCol w:w=\"4816\"/>").count(), 2);
    assert!(table.contains("<w:jc w:val=\"left\"/>"));
    assert!(table.contains("<w:jc w:val=\"right\"/>"));
    assert!(table.contains("Іван ПРИКЛАД"));
    assert!(table.contains("<w:top w:val=\"nil\"/>"));
}

#[test]
fn unknown_keys_reserved_table_marker_and_wrong_block_kinds_are_rejected() {
    for key in ["../path", "UNKNOWN", "not_a_template_key", "shelling_rows"] {
        let mut document = PbdDocument::default();
        document.values.insert(key.into(), "text".into());
        assert!(render_document(document).is_err(), "{key}");
    }
    for key in ["recipient", "report_date", "../period_events"] {
        let mut document = PbdDocument::default();
        document
            .blocks
            .insert(key.into(), vec![PbdBlockLine::default()]);
        assert!(render_document(document).is_err(), "{key}");
    }
    let mut document = PbdDocument::default();
    document.blocks.insert(
        "period_events".into(),
        vec![PbdBlockLine {
            kind: Some("invalid".into()),
            ..Default::default()
        }],
    );
    assert!(render_document(document).is_err());
}

#[test]
fn invalid_xml_characters_are_rejected_in_every_input_channel() {
    for value in ["bad\0text", "bad\u{fffe}text", "bad\u{1f}text"] {
        let mut document = PbdDocument::default();
        document.values.insert("recipient".into(), value.into());
        assert!(render_document(document).is_err());
        let mut document = PbdDocument::default();
        document.blocks.insert(
            "period_events".into(),
            vec![PbdBlockLine {
                text: value.into(),
                ..Default::default()
            }],
        );
        assert!(render_document(document).is_err());
        let mut document = PbdDocument::default();
        document.blocks.insert(
            "period_events".into(),
            vec![PbdBlockLine {
                runs: vec![PbdBlockRun {
                    text: value.into(),
                    bold: false,
                }],
                ..Default::default()
            }],
        );
        assert!(render_document(document).is_err());
        let mut document = PbdDocument::default();
        document.shelling_rows.push(test_shelling(value));
        assert!(render_document(document).is_err());
    }
}

#[test]
fn text_aggregate_and_structural_limits_are_enforced() {
    let mut document = PbdDocument::default();
    document
        .values
        .insert("recipient".into(), "x".repeat(MAX_TEXT_BYTES + 1));
    assert!(render_document(document).unwrap_err().contains("завелике"));
    let mut document = complete_document();
    for value in document.values.values_mut().take(9) {
        *value = "x".repeat(MAX_TEXT_BYTES);
    }
    assert!(render_document(document).unwrap_err().contains("8 МБ"));
    let document = PbdDocument {
        shelling_rows: vec![PbdShellingRow::default(); 1001],
        ..Default::default()
    };
    assert!(render_document(document).is_err());
    let mut document = PbdDocument::default();
    document
        .blocks
        .insert("period_events".into(), vec![PbdBlockLine::default(); 5001]);
    assert!(render_document(document).is_err());
    let mut document = PbdDocument::default();
    document.blocks.insert(
        "period_events".into(),
        vec![
            PbdBlockLine {
                runs: vec![PbdBlockRun::default(); 1000],
                ..Default::default()
            };
            21
        ],
    );
    assert!(render_document(document).is_err());
}

#[test]
fn docx_preview_and_saved_output_are_identical_and_existing_regular_file_can_be_replaced() {
    let directory = tempfile::tempdir().unwrap();
    let output = directory.path().join("report.docx");
    fs::write(&output, b"old user-confirmed document").unwrap();
    let document = complete_document();
    let expected = render_document(document.clone()).unwrap();
    export_document(document, output.to_string_lossy().into()).unwrap();
    assert_eq!(fs::read(&output).unwrap(), expected);
    no_partial_files(directory.path());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(&output).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
}

#[test]
fn invalid_document_and_wrong_extension_leave_existing_output_untouched() {
    let directory = tempfile::tempdir().unwrap();
    for name in ["report.docx", "report.xlsx"] {
        let output = directory.path().join(name);
        fs::write(&output, b"keep original").unwrap();
        let mut document = complete_document();
        document.values.insert("recipient".into(), "\0".into());
        assert!(export_document(document, output.to_string_lossy().into()).is_err());
        assert_eq!(fs::read(&output).unwrap(), b"keep original");
    }
    no_partial_files(directory.path());
}

#[test]
fn directories_missing_parents_and_template_copies_are_never_overwritten() {
    let directory = tempfile::tempdir().unwrap();
    let folder = directory.path().join("folder.docx");
    fs::create_dir(&folder).unwrap();
    assert!(export_document(complete_document(), folder.to_string_lossy().into()).is_err());
    assert!(folder.is_dir());
    let missing = directory.path().join("missing").join("report.docx");
    assert!(export_document(complete_document(), missing.to_string_lossy().into()).is_err());
    assert!(!missing.parent().unwrap().exists());
    let template = directory.path().join("template.docx");
    fs::write(&template, TEMPLATE).unwrap();
    assert!(
        export_document(complete_document(), template.to_string_lossy().into())
            .unwrap_err()
            .contains("шаблон")
    );
    assert_eq!(fs::read(&template).unwrap(), TEMPLATE);
    no_partial_files(directory.path());
}

#[cfg(unix)]
#[test]
fn symlink_output_is_rejected_without_following_or_replacing_it() {
    let directory = tempfile::tempdir().unwrap();
    let target = directory.path().join("target.docx");
    let output = directory.path().join("link.docx");
    fs::write(&target, b"keep target").unwrap();
    std::os::unix::fs::symlink(&target, &output).unwrap();
    assert!(export_document(complete_document(), output.to_string_lossy().into()).is_err());
    assert_eq!(fs::read(&target).unwrap(), b"keep target");
    assert!(fs::symlink_metadata(&output)
        .unwrap()
        .file_type()
        .is_symlink());
    no_partial_files(directory.path());
}

#[cfg(windows)]
#[test]
fn locked_existing_output_remains_intact_and_own_staging_is_cleaned() {
    use std::os::windows::fs::OpenOptionsExt;
    let directory = tempfile::tempdir().unwrap();
    let output = directory.path().join("locked.docx");
    fs::write(&output, b"keep locked original").unwrap();
    let lock = OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&output)
        .unwrap();
    assert!(export_document(complete_document(), output.to_string_lossy().into()).is_err());
    drop(lock);
    assert_eq!(fs::read(&output).unwrap(), b"keep locked original");
    no_partial_files(directory.path());
}
