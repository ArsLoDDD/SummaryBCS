use super::{Content, LIMIT_CELLS, TOO_LARGE};

const LEGACY: &str = "ЂЃ‚ѓ„…†‡€‰Љ‹ЊЌЋЏђ‘’“”•–—�™љ›њќћџ\u{a0}ЎўЈ¤Ґ¦§Ё©Є«¬\u{ad}®Ї°±Ііґµ¶·ё№є»јЅѕї";
fn decode(bytes: &[u8]) -> Result<(String, bool), String> {
    let invalid = "Невідоме кодування. Збережіть як текст UTF-8 або таблицю XLSX.";
    if bytes.starts_with(&[0xff, 0xfe]) || bytes.starts_with(&[0xfe, 0xff]) {
        let (units, end) = bytes[2..].as_chunks::<2>();
        if !end.is_empty() {
            return Err(invalid.into());
        }
        let little = bytes[0] == 0xff;
        let output = char::decode_utf16(units.iter().map(|pair| {
            if little {
                u16::from_le_bytes(*pair)
            } else {
                u16::from_be_bytes(*pair)
            }
        }))
        .collect::<Result<String, _>>()
        .map_err(|_| invalid)?;
        return Ok((output, false));
    }
    let raw = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    if raw.contains(&0) {
        return Err(invalid.into());
    }
    if let Ok(s) = std::str::from_utf8(raw) {
        return Ok((s.to_owned(), false));
    }
    // CSV "ANSI" on a Ukrainian Windows installation.
    let low: Vec<char> = LEGACY.chars().collect();
    let mut out = String::new();
    for &b in raw {
        let c = match b {
            0..=127 => b as char,
            128..=191 => low[(b - 128) as usize],
            _ => char::from_u32(0x410 + u32::from(b) - 192).ok_or(invalid)?,
        };
        if c == '�' {
            return Err(invalid.into());
        }
        out.push(c);
    }
    Ok((out, true))
}

fn separator(s: &str) -> char {
    let mut counts = [0; 3];
    let choices = [';', ',', '\t'];
    let mut quoted = false;
    for c in s.chars() {
        if c == '"' {
            quoted = !quoted;
        } else if !quoted && matches!(c, '\n' | '\r') {
            break;
        } else if !quoted {
            if let Some(index) = choices.iter().position(|&v| v == c) {
                counts[index] += 1;
            }
        }
    }
    choices[(0..3).max_by_key(|i| counts[*i]).unwrap_or(0)]
}

fn csv(
    s: &str,
    sep: char,
    mut record: impl FnMut(usize, usize, usize, usize),
) -> Result<Vec<Vec<String>>, String> {
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut field = String::new();
    let mut chars = s.char_indices().peekable();
    let mut start = 0;
    let mut quote = false;
    let mut ended = false;
    let mut count = 0;
    let invalid = "Перевірте лапки в CSV або збережіть таблицю в XLSX.";
    while let Some((at, c)) = chars.next() {
        if quote {
            if c == '"' {
                if matches!(chars.peek(), Some((_, '"'))) {
                    chars.next();
                    field.push('"');
                } else {
                    quote = false;
                    ended = true;
                }
            } else {
                field.push(c);
            }
        } else if c == sep || matches!(c, '\r' | '\n') {
            record(rows.len(), row.len(), start, at);
            start = at + c.len_utf8();
            row.push(std::mem::take(&mut field));
            count += 1;
            ended = false;
            if count > LIMIT_CELLS || row.len() > 1024 || rows.len() >= 50_000 {
                return Err(TOO_LARGE.into());
            }
            if c != sep {
                if c == '\r' && matches!(chars.peek(), Some((_, '\n'))) {
                    start += 1;
                    chars.next();
                }
                rows.push(std::mem::take(&mut row));
            }
        } else if ended {
            if !c.is_whitespace() {
                return Err(invalid.into());
            }
        } else if c == '"' && field.is_empty() {
            quote = true;
        } else {
            field.push(c);
        }
    }
    if quote {
        return Err(invalid.into());
    }
    if !row.is_empty() || !field.is_empty() || ended {
        record(rows.len(), row.len(), start, s.len());
        row.push(field);
        rows.push(row);
    }
    Ok(rows)
}

pub(super) fn read(bytes: &[u8], ext: &str) -> Result<Content, String> {
    let (s, ansi) = decode(bytes)?;
    let mut warnings = Vec::new();
    if ansi {
        warnings.push("Текст прочитано як Windows-1251. Перевірте відображення літер.".into());
    }
    let rows = if ext == "txt" {
        let s = s.replace("\r\n", "\n").replace('\r', "\n");
        s.lines()
            .take(50_001)
            .map(|s| vec![s.to_string()])
            .collect()
    } else {
        let sep = if ext == "tsv" { '\t' } else { separator(&s) };
        let data = csv(&s, sep, |_, _, _, _| {})?;
        if data
            .iter()
            .flatten()
            .any(|v| v.trim_start().starts_with('='))
        {
            warnings.push(
                "У таблиці є формули. Перевірте їхній текст перед передаванням копії.".into(),
            );
        }
        data
    };
    Ok(Content {
        sheets: vec![rows],
        warnings,
    })
}

fn encode(source: &[u8], s: &str, ansi: bool) -> Result<Vec<u8>, String> {
    if ansi {
        let low: std::collections::HashMap<char, u8> = LEGACY
            .chars()
            .enumerate()
            .map(|(i, ch)| (ch, (128 + i) as u8))
            .collect();
        return s
            .chars()
            .map(|c| match c {
                '\0'..='\u{7f}' => Ok(c as u8),
                'А'..='я' => Ok((c as u32 - 0x410 + 192) as u8),
                _ => low
                    .get(&c)
                    .copied()
                    .ok_or_else(|| "Заміну неможливо записати у Windows-1251.".into()),
            })
            .collect();
    }
    if source.starts_with(&[255, 254]) || source.starts_with(&[254, 255]) {
        let mut out = source[..2].to_vec();
        for code in s.encode_utf16() {
            out.extend(if source[0] == 255 {
                code.to_le_bytes()
            } else {
                code.to_be_bytes()
            });
        }
        return Ok(out);
    }
    let mut out = Vec::new();
    if source.starts_with(b"\xef\xbb\xbf") {
        out.extend(b"\xef\xbb\xbf");
    }
    out.extend_from_slice(s.as_bytes());
    Ok(out)
}

pub(super) fn render_copy(
    bytes: &[u8],
    ext: &str,
    reviewed: &[Vec<String>],
) -> Result<Vec<u8>, String> {
    let (s, ansi) = decode(bytes)?;
    let mut out = String::with_capacity(s.len());
    let mismatch = "Не вдалося зберегти структуру тексту.";
    if ext == "txt" {
        let mut lines = reviewed.iter();
        let mut rest = s.as_str();
        let mut eol = "\n";
        while !rest.is_empty() {
            let end = rest.find(['\n', '\r']).unwrap_or(rest.len());
            let after = &rest[end..];
            let len = if after.starts_with("\r\n") {
                2
            } else {
                usize::from(!after.is_empty())
            };
            // Use the source line's separator for generated issue lines,
            // falling back to the preceding one on an unterminated last row.
            if len != 0 {
                eol = &after[..len];
            }
            let value = lines.next().and_then(|r| r.first()).ok_or(mismatch)?;
            for (i, part) in value.split('\n').enumerate() {
                if i != 0 {
                    out.push_str(eol);
                }
                out.push_str(part);
            }
            out.push_str(&after[..len]);
            rest = &after[len..];
        }
    } else {
        let sep = if ext == "tsv" { '\t' } else { separator(&s) };
        let mut last = 0;
        csv(&s, sep, |r, c, start, end| {
            let raw = &s[start..end];
            let text = &reviewed[r][c];
            out.push_str(&s[last..start]);
            if raw.starts_with('"') || text.contains([sep, '"', '\n', '\r']) {
                out.push('"');
                out.push_str(&text.replace('"', "\"\""));
                out.push('"');
                if raw.starts_with('"') {
                    out.push_str(&raw[raw.trim_end().len()..]);
                }
            } else {
                out.push_str(text);
            }
            last = end;
        })?;
        out.push_str(&s[last..]);
    }
    let encoded = encode(bytes, &out, ansi)?;
    let copy = read(&encoded, ext)?;
    let matches = if ext == "txt" {
        reviewed.iter().all(|row| row.len() == 1)
            && copy.sheets[0]
                .iter()
                .map(|row| row[0].as_str())
                .eq(reviewed.iter().flat_map(|row| row[0].split('\n')))
    } else {
        copy.sheets[0] == reviewed
    };
    if !matches {
        return Err(mismatch.into());
    }
    Ok(encoded)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn generated_issue_lines_follow_the_original_txt_encoding_and_newlines() {
        for eol in ["\r\n", "\n", "\r"] {
            let original = format!("8. Проблемні питання: запис{eol}1) текст 2) текст");
            let expected = format!("8. Проблемні питання:{eol}Пункт 1{eol}Пункт 2{eol}Пункт 3");
            let reviewed = vec![
                vec!["8. Проблемні питання:\nПункт 1".to_string()],
                vec!["Пункт 2\nПункт 3".to_string()],
            ];
            for (prefix, ansi) in [(&[][..], false), (&[255, 254][..], false), (&[][..], true)] {
                let src = encode(prefix, &original, ansi).unwrap();
                assert_eq!(
                    render_copy(&src, "txt", &reviewed).unwrap(),
                    encode(prefix, &expected, ansi).unwrap()
                );
            }
        }
    }

    #[test]
    fn text_copy_preserves_encoding_quotes_and_line_terminators() {
        for (ext, original) in [
            ("txt", "   Перший\r\nДругий\r\nНазва\n"),
            ("tsv", "ПІБ\tЧас\r\n\"Назва\"\t10:00\r\n"),
            (
                "csv",
                "\"ПІБ\";Час;\"ще; один\"\n\"Назва\"   ;10:00;\"два\"\" три\"\r\n",
            ),
        ] {
            for (prefix, ansi) in [
                (&[][..], false),
                (&[255, 254][..], false),
                (&[254, 255][..], false),
                (&[239, 187, 191][..], false),
                (&[][..], true),
            ] {
                let bytes = encode(prefix, original, ansi).unwrap();
                let expected = encode(prefix, &original.replace("Назва", "Зразок"), ansi).unwrap();
                let copy = read(&expected, ext).unwrap();
                assert_eq!(render_copy(&bytes, ext, &copy.sheets[0]).unwrap(), expected);
            }
        }
    }
    #[test]
    fn supports_quoted_fields_and_explicit_legacy_encodings() {
        let table = read(
            "ПІБ;Примітка\r\n\"А;Б\";\"дві\"\" лапки\nдругий рядок\"\r\n=SUM(1);".as_bytes(),
            "csv",
        )
        .unwrap();
        assert_eq!(table.sheets[0][1], ["А;Б", "дві\" лапки\nдругий рядок"]);
        assert_eq!(table.sheets[0][2], ["=SUM(1)", ""]);
        assert_eq!(
            read(&[0xcf, 0xb2, 0xc1, 0x09, 0xaa, 0xaf, 0xa5], "tsv")
                .unwrap()
                .sheets[0][0],
            ["ПІБ", "ЄЇҐ"]
        );
        let utf: Vec<u8> = "\u{feff}ПІБ\tА"
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
        assert_eq!(read(&utf, "tsv").unwrap().sheets[0][0], ["ПІБ", "А"]);
        assert!(read(b"\"bad", "csv").is_err());
    }
}
