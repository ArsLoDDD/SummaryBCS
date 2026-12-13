//! Layout shared by the built-in DOCX template and its editable paragraphs.
//! Positions in this table are stable paragraph IDs, dimensions are twips.
pub fn paragraph(index: usize, line: &str) -> String {
    let block_title = index == 14
        && line
            .strip_prefix("3.")
            .and_then(|s| s.split_once('.'))
            .is_some_and(|(n, rest)| {
                !n.is_empty()
                    && n.bytes().all(|b| b.is_ascii_digit())
                    && (rest.is_empty() || rest.starts_with(char::is_whitespace))
            });
    let signed = matches!(index, 25 | 28) && line.contains('\t');
    let (style, tabs) = if signed {
        (
            "BrFormSignature",
            r#"<w:tabs><w:tab w:val="right" w:pos="9600"/></w:tabs>"#,
        )
    } else {
        ("BrFormBody", "")
    };
    let align = match index {
        0 => "right",
        3 | 5 | 7 | 8 | 10 | 11 | 13 | 14 | 16 | 19 | 22 => "both",
        _ => "left",
    };
    let (first, right) = match index {
        1 | 2 | 4 | 6 | 9 | 12 | 15 | 17 | 20 | 23 | 26 => (6521, 0),
        0 | 7 | 10 | 13 | 18 | 21 => (709, 0),
        8 | 11 | 19 | 22 => (708, -108),
        14 if !block_title => (709, 0),
        14 | 16 => (708, 0),
        _ => (0, 0),
    };
    let keep = if block_title
        || (index == 14 && line.trim() == "НАКАЗУЮ:")
        || matches!(index, 7 | 10 | 13 | 18 | 21 | 24 | 27)
    {
        "<w:keepNext/>"
    } else {
        ""
    };
    let size = if index <= 1 || line.is_empty() {
        24
    } else {
        28
    };
    let weight = if block_title {
        "<w:b/><w:bCs/>"
    } else {
        r#"<w:b w:val="0"/><w:bCs w:val="0"/>"#
    };
    let font = format!(
        r#"<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="Times New Roman" w:cs="Times New Roman"/>{weight}<w:i w:val="0"/><w:iCs w:val="0"/><w:color w:val="000000"/><w:sz w:val="{size}"/><w:szCs w:val="{size}"/><w:lang w:val="uk-UA"/></w:rPr>"#
    );
    let text = line
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('\t', r#"</w:t><w:tab/><w:t xml:space="preserve">"#);
    format!(
        r#"<w:p><w:pPr><w:pStyle w:val="{style}"/>{keep}{tabs}<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:right="{right}" w:firstLine="{first}"/><w:jc w:val="{align}"/>{font}</w:pPr><w:r>{font}<w:t xml:space="preserve">{text}</w:t></w:r></w:p>"#
    )
}
