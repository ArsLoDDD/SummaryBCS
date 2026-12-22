//! Text-only reader for Word 97–2003. MS-DOC's piece table maps character
//! positions to file offsets. Raw stream scanning would include stale edits,
//! headers and footnotes. Never execute fields or load external objects.
use cfb::CompoundFile;
use std::{
    borrow::Cow,
    io::{Cursor, Read},
};

const INVALID: &str = "Не вдалося прочитати DOC. Перезбережіть документ у форматі DOCX.";
const LOCKED: &str = "Документ Word зашифрований. Для імпорту потрібна копія без пароля.";

fn u16_at(bytes: &[u8], at: usize) -> Result<u16, &'static str> {
    let value = bytes
        .get(at..)
        .and_then(<[u8]>::first_chunk)
        .ok_or(INVALID)?;
    Ok(u16::from_le_bytes(*value))
}

fn u32_at(bytes: &[u8], at: usize) -> Result<u32, &'static str> {
    let value = bytes
        .get(at..)
        .and_then(<[u8]>::first_chunk)
        .ok_or(INVALID)?;
    Ok(u32::from_le_bytes(*value))
}

fn container(bytes: &[u8]) -> Result<Cow<'_, [u8]>, &'static str> {
    // At the importer's 4 MiB limit every FAT sector fits in the header.
    // Don't let spurious external DIFAT chains amplify a small input.
    if bytes.len() < 512
        || bytes.len() > 4 * 1024 * 1024
        || u32_at(bytes, 68)? < 0xffff_fffe
        || u32_at(bytes, 72)? != 0
    {
        return Err(INVALID);
    }
    // macOS TextEdit/textutil writes a single unused, zero-filled MiniFAT
    // rather than marking its unused entries FREESECT. Normalize only this
    // case in a private copy. The file on disk is never modified.
    if u16_at(bytes, 30)? == 9 && u32_at(bytes, 64)? == 1 {
        let sector = u32_at(bytes, 60)? as usize;
        if sector < bytes.len() / 512 - 1 {
            let start = (sector + 1) * 512;
            if bytes[start..start + 512].iter().all(|&b| b == 0) {
                let mut copy = bytes.to_vec();
                copy[start..start + 512].fill(0xff);
                return Ok(Cow::Owned(copy));
            }
        }
    }
    Ok(Cow::Borrowed(bytes))
}

fn stream(
    file: &mut CompoundFile<Cursor<&[u8]>>,
    name: &str,
    limit: usize,
) -> Result<Vec<u8>, &'static str> {
    let size = file.entry(name).map_err(|_| INVALID)?.len();
    if size == 0 || size > limit as u64 {
        return Err(INVALID);
    }
    let mut data = vec![0; size as usize];
    file.open_stream(name)
        .and_then(|mut input| input.read_exact(&mut data))
        .map_err(|_| INVALID)?;
    Ok(data)
}

// CLX consists of optional formatting records (Prc) and one Pcdt. The latter
// contains n+1 CP positions followed by n eight-byte piece descriptors.
fn piece_table(mut clx: &[u8]) -> Result<&[u8], &'static str> {
    while clx.first() == Some(&1) {
        let size = u16_at(clx, 1)? as usize;
        clx = clx.get(3 + size..).ok_or(INVALID)?;
    }
    if clx.first() != Some(&2) || u32_at(clx, 1)? as usize != clx.len() - 5 {
        return Err(INVALID);
    }
    let plc = &clx[5..];
    if plc.len() < 16 || !(plc.len() - 4).is_multiple_of(12) || u32_at(plc, 0)? != 0 {
        return Err(INVALID);
    }
    Ok(plc)
}

fn compressed(byte: u8) -> u16 {
    // MS-DOC FcCompressed, including the Windows punctuation exceptions.
    const EXTRA: [u16; 32] = [
        0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039,
        0x152, 0x8d, 0x17d, 0x8f, 0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014,
        0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178,
    ];
    if (0x80..0xa0).contains(&byte) {
        EXTRA[(byte - 0x80) as usize]
    } else {
        byte as u16
    }
}

#[derive(Clone, Copy, PartialEq)]
enum ReadMode {
    Body,
    BeforeConversion,
}

fn stories(word: &[u8], table: &[u8], mode: ReadMode) -> Result<(String, String), &'static str> {
    // FibRgLw97.ccpText excludes every secondary story. Only use the
    // FibRgFcLcb97.fcClx/lcbClx offsets after validating the FIB layout.
    if u16_at(word, 32)? != 14 || u16_at(word, 62)? != 22 || u16_at(word, 152)? < 34 {
        return Err(INVALID);
    }
    let body_len = u32_at(word, 76)? as usize;
    if body_len == 0 || body_len > word.len() {
        return Err(INVALID);
    }
    let start = u32_at(word, 418)? as usize;
    let len = u32_at(word, 422)? as usize;
    let plc = piece_table(
        table
            .get(start..)
            .and_then(|tail| tail.get(..len))
            .ok_or(INVALID)?,
    )?;
    let pieces = (plc.len() - 4) / 12;
    // A converter sees headers, notes, text boxes etc. as well as the body.
    // Only follow the live pieces, never unused bytes left by fast saves.
    let count = match mode {
        ReadMode::Body => body_len,
        ReadMode::BeforeConversion => u32_at(plc, pieces * 4)? as usize,
    };
    if count < body_len || count > word.len() {
        return Err(INVALID);
    }
    let descriptors = (pieces + 1) * 4;
    let mut text = Vec::with_capacity(count);
    for i in 0..pieces {
        let end = u32_at(plc, (i + 1) * 4)? as usize;
        if mode == ReadMode::BeforeConversion && (end > count || (end == count && i + 1 != pieces))
        {
            return Err(INVALID);
        }
        let until = count.min(end);
        if until <= text.len() {
            return Err(INVALID);
        }
        let n = until - text.len();
        let raw = u32_at(plc, descriptors + i * 8 + 2)?;
        let single = raw & 0x4000_0000 != 0;
        let offset = (raw & 0x3fff_ffff) as usize;
        let (at, size) = if single {
            (offset / 2, n)
        } else {
            (offset, 2 * n)
        };
        // Reject pointers into the FIB itself and malformed compressed offsets.
        if at < 426 || (single && !offset.is_multiple_of(2)) || raw & 0x8000_0000 != 0 {
            return Err(INVALID);
        }
        let data = word.get(at..at + size).ok_or(INVALID)?;
        if single {
            text.extend(data.iter().copied().map(compressed));
        } else {
            text.extend(
                data.as_chunks::<2>()
                    .0
                    .iter()
                    .copied()
                    .map(u16::from_le_bytes),
            );
        }
        if until == count {
            let (body, rest) = text.split_at(body_len);
            return Ok((
                String::from_utf16(body).map_err(|_| INVALID)?,
                String::from_utf16(rest).map_err(|_| INVALID)?,
            ));
        }
    }
    Err(INVALID)
}

fn lines(text: &str) -> Result<Vec<String>, &'static str> {
    let mut result = Vec::new();
    let mut line = String::new();
    let mut fields = Vec::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            // Field instruction, separator, end. Keep only the printed result.
            '\x13' if fields.len() < 32 => fields.push(false),
            '\x13' => return Err(INVALID),
            '\x14' => *fields.last_mut().ok_or(INVALID)? = true,
            '\x15' => {
                fields.pop().ok_or(INVALID)?;
            }
            _ if fields.contains(&false) => continue,
            '\x07' if chars.peek() != Some(&'\x07') => line.push('\t'),
            '\x07' | '\r' | '\n' | '\x0c' => {
                if c == '\x07' || (c == '\r' && chars.peek() == Some(&'\n')) {
                    chars.next();
                }
                result.push(std::mem::take(&mut line));
            }
            '\x0b' => line.push('\n'),
            '\x1e' => line.push('‑'),
            '\t' => line.push(c),
            _ if c.is_control() => continue,
            _ => line.push(c),
        }
        if result.len() > 20_000 {
            return Err("Документ містить понад 20 000 абзаців або рядків таблиць.");
        }
    }
    if !line.is_empty() {
        result.push(line);
    }
    if !fields.is_empty() || result.len() > 20_000 || result.iter().all(|s| s.trim().is_empty()) {
        return Err(INVALID);
    }
    Ok(result)
}

const MACROS: &str = "У DOC виявлено структуру макросів Word. Видаліть макроси в копії документа та збережіть її як DOCX без макросів.";
const EMBEDDED: &str = "У DOC виявлено вбудований об’єкт. У копії документа замініть його статичним текстом або зображенням і збережіть як DOCX.";

fn check_storage(file: &CompoundFile<Cursor<&[u8]>>) -> Result<(), &'static str> {
    for entry in file.walk() {
        // Bound traversal of malformed or excessively nested containers.
        if entry.path().components().count() > 32 {
            return Err(INVALID);
        }
        match entry.name().to_ascii_uppercase().as_str() {
            "VBA" | "MACROS" | "_VBA_PROJECT" | "_VBA_PROJECT_CUR" | "PROJECTWM" => {
                return Err(MACROS);
            }
            // Word can leave this storage empty after deleting the last
            // object. Storage length is always zero; inspect its children.
            "OBJECTPOOL" if entry.is_storage() => {
                if file
                    .read_storage(entry.path())
                    .map_err(|_| INVALID)?
                    .next()
                    .is_some()
                {
                    return Err(EMBEDDED);
                }
            }
            "OBJECTPOOL" | "\x01OLE" | "\x01OLE10NATIVE" | "PACKAGE" => return Err(EMBEDDED),
            _ => {}
        }
    }
    Ok(())
}

fn check_fields(text: &str) -> Result<(), String> {
    let mut depth = 0;
    for (at, marker) in text.match_indices(['\x13', '\x14', '\x15']) {
        match marker {
            "\x13" if depth < 32 => depth += 1,
            "\x14" if depth > 0 => continue,
            "\x15" if depth > 0 => {
                depth -= 1;
                continue;
            }
            _ => return Err(INVALID.into()),
        }
        // The first word after a field start is the instruction. A printed
        // result or a mention of that word in ordinary prose is not a field.
        // Ignore zero-width formatting characters inside the keyword too.
        // Never include file paths or the rest of an instruction in an error.
        let invisible =
            |c: char| matches!(c, '\0' | '\u{feff}' | '\u{200b}' | '\u{00ad}' | '\u{2060}');
        let code = text[at + 1..].trim_start_matches(|c: char| c.is_whitespace() || invisible(c));
        let end = code
            .find(|c: char| !c.is_ascii_alphabetic() && !invisible(c))
            .unwrap_or(code.len());
        let name: String = code[..end]
            .chars()
            .filter(char::is_ascii_alphabetic)
            .take(16)
            .map(|c| c.to_ascii_uppercase())
            .collect();
        match name.as_str() {
            "EMBED" | "CONTROL" => return Err(EMBEDDED.into()),
            "MACROBUTTON" => return Err("У DOC є поле MACROBUTTON для запуску макросу. Видаліть це поле в копії документа й збережіть її як DOCX.".into()),
            // A link to a bookmark in this same document is local.
            "HYPERLINK" if matches!(code[end..].split_whitespace().next(), Some("\\l" | "\\L")) => {}
            "DDE" | "DDEAUTO" | "LINK" | "DATABASE" | "IMPORT" | "INCLUDEPICTURE"
            | "INCLUDETEXT" | "HYPERLINK" => {
                return Err(format!("У DOC є поле зовнішнього зв’язку {name}. У копії документа замініть це поле його статичним значенням і збережіть як DOCX."));
            }
            _ => {}
        }
    }
    if depth != 0 {
        return Err(INVALID.into());
    }
    Ok(())
}

pub(crate) fn paragraphs(bytes: &[u8]) -> Result<Vec<String>, String> {
    read(bytes, ReadMode::Body).map(|doc| doc.paragraphs)
}

#[derive(Debug)]
pub(crate) struct CheckedDoc {
    pub paragraphs: Vec<String>,
    pub page: Option<Page>,
}

pub(crate) fn check_conversion(bytes: &[u8]) -> Result<CheckedDoc, String> {
    read(bytes, ReadMode::BeforeConversion)
}

// A converter that only handles simple text must not silently flatten
// tables, drawings, multiple sections, headers or other stories.
#[derive(Debug, PartialEq)]
pub(crate) struct Page {
    pub width: u16,
    pub height: u16,
    pub landscape: bool,
    pub left: u16,
    pub right: u16,
    pub top: u16,
    pub bottom: u16,
}

fn single_page_layout(word: &[u8], table: &[u8], body: &str, other: &str) -> Option<Page> {
    if !other.is_empty()
        || body
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\r' | '\n' | '\t' | '\x0b'))
    {
        return None;
    }
    // FibRgFcLcb97.fcPlcfSed / lcbPlcfSed. One section has two CPs and
    // one 12-byte SED. fcSepx == -1 means Word's default section properties.
    let at = u32_at(word, 202).ok()? as usize;
    let sed = table.get(at..)?.get(..20)?;
    if u32_at(word, 206).ok()? != 20
        || u32_at(sed, 0).ok()? != 0
        || u32_at(sed, 4).ok()? != u32_at(word, 76).ok()?
    {
        return None;
    }
    let mut page = Page {
        width: 12240,
        height: 15840,
        landscape: false,
        left: 1800,
        right: 1800,
        top: 1440,
        bottom: 1440,
    };
    let fc = u32_at(sed, 10).ok()?;
    if fc != u32::MAX {
        if fc < 426 {
            return None;
        }
        let sepx = word.get(fc as usize..)?;
        let mut props = sepx.get(2..)?.get(..u16_at(sepx, 0).ok()? as usize)?;
        // Only the fixed-width section properties we can reproduce safely.
        // Any unknown setting requires the full Writer converter.
        while !props.is_empty() {
            let op = u16_at(props, 0).ok()?;
            if op == 0x301d {
                page.landscape = match props.get(2)? {
                    1 => false,
                    2 => true,
                    _ => return None,
                };
                props = props.get(3..)?;
                continue;
            }
            let val = u16_at(props, 2).ok()?;
            match op {
                0xb01f => page.width = val,
                0xb020 => page.height = val,
                0xb021 => page.left = val,
                0xb022 => page.right = val,
                0x9023 => page.top = val,
                0x9024 => page.bottom = val,
                _ => return None,
            }
            props = props.get(4..)?;
        }
    }
    (page.width <= 31680
        && page.height <= 31680
        && page.left.checked_add(page.right)? < page.width
        && page.top.checked_add(page.bottom)? < page.height
        && page.landscape == (page.width > page.height))
        .then_some(page)
}

fn read(bytes: &[u8], mode: ReadMode) -> Result<CheckedDoc, String> {
    let data = container(bytes)?;
    let mut file = CompoundFile::open(Cursor::new(data.as_ref())).map_err(|_| INVALID)?;
    if file.exists("EncryptedPackage") || file.exists("EncryptionInfo") {
        return Err(LOCKED.into());
    }
    let word = stream(&mut file, "WordDocument", bytes.len())?;
    if u16_at(&word, 0)? != 0xa5ec || u16_at(&word, 2)? < 0xc1 {
        return Err("Підтримується DOC Word 97–2003. Перезбережіть старіший файл у DOCX.".into());
    }
    let flags = u16_at(&word, 10)?;
    if flags & 0x8100 != 0 {
        return Err(LOCKED.into());
    }
    let name = if flags & 0x0200 == 0 {
        "0Table"
    } else {
        "1Table"
    };
    let table = stream(&mut file, name, bytes.len())?;
    if mode == ReadMode::BeforeConversion {
        check_storage(&file)?;
    }
    let (body, other) = stories(&word, &table, mode)?;
    if mode == ReadMode::BeforeConversion {
        check_fields(&body)?;
        check_fields(&other)?;
    }
    Ok(CheckedDoc {
        paragraphs: lines(&body)?,
        page: if mode == ReadMode::BeforeConversion {
            single_page_layout(&word, &table, &body, &other)
        } else {
            None
        },
    })
}

#[cfg(test)]
pub(crate) use tests::document as test_document;

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    // A Word main story can use both encodings, in non-physical order.
    // Include a formatting record, an unreferenced fragment and a trailing
    // header in the same piece as the last character of the main story.
    pub(crate) fn document(flags: u16, edit: impl FnOnce(&mut [u8], &mut [u8])) -> Vec<u8> {
        let mut word = vec![0; 4096];
        for (at, value) in [
            (0, 0xa5ec_u16),
            (2, 0xc1),
            (10, flags),
            (32, 14),
            (62, 22),
            (152, 93),
        ] {
            word[at..at + 2].copy_from_slice(&value.to_le_bytes());
        }
        let prefix = b"3.3. \x96 ";
        let body = "ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ\rІ Ї Є Ґ ’\r";
        let header = "Інший текст";
        let mid = prefix.len() as u32;
        let count = mid + body.encode_utf16().count() as u32;
        let end = count + header.encode_utf16().count() as u32;
        word[76..80].copy_from_slice(&count.to_le_bytes());
        word[2048..2048 + prefix.len()].copy_from_slice(prefix);
        word[1700..1705].copy_from_slice(b"PAST!");
        for (i, c) in (body.to_owned() + header).encode_utf16().enumerate() {
            word[1024 + i * 2..1026 + i * 2].copy_from_slice(&c.to_le_bytes());
        }
        let mut table = vec![1, 2, 0, 0, 0, 2, 28, 0, 0, 0];
        for x in [0, mid, end] {
            table.extend_from_slice(&x.to_le_bytes());
        }
        for x in [0x4000_1000_u32, 1024] {
            table.extend_from_slice(&[0, 0]);
            table.extend_from_slice(&x.to_le_bytes());
            table.extend_from_slice(&[0, 0]);
        }
        word[422..426].copy_from_slice(&(table.len() as u32).to_le_bytes());
        edit(&mut word, &mut table);
        let mut file = CompoundFile::create(Cursor::new(Vec::new())).unwrap();
        file.create_stream("WordDocument")
            .unwrap()
            .write_all(&word)
            .unwrap();
        let name = if flags & 0x200 != 0 {
            "1Table"
        } else {
            "0Table"
        };
        file.create_stream(name).unwrap().write_all(&table).unwrap();
        file.into_inner().into_inner()
    }

    fn write_utf16(word: &mut [u8], at: usize, value: &str) {
        for (i, c) in value.encode_utf16().enumerate() {
            word[at + i * 2..at + i * 2 + 2].copy_from_slice(&c.to_le_bytes());
        }
    }

    #[test]
    fn simple_converter_requires_complete_and_supported_page_properties() {
        let mut w = vec![0; 1024];
        let mut table = [0; 20];
        w[206] = 20;
        table[10..14].copy_from_slice(&u32::MAX.to_le_bytes());
        assert_eq!(
            single_page_layout(&w, &table, "Test", "").unwrap().width,
            12240
        );
        assert!(single_page_layout(&w, &table, "A\x0bB\tC", "").is_some());
        assert!(single_page_layout(&w, &table, "A\x07B", "").is_none());
        assert!(single_page_layout(&w, &table, "Test", "footer").is_none());
        table[10..14].copy_from_slice(&512_u32.to_le_bytes());
        let props = [
            0x1d, 0x30, 2, 0x1f, 0xb0, 0xc6, 0x41, 0x20, 0xb0, 0x82, 0x2e, 0x21, 0xb0, 0xb0, 0x04,
        ];
        w[512] = props.len() as u8;
        w[514..514 + props.len()].copy_from_slice(&props);
        let page = single_page_layout(&w, &table, "Test", "").unwrap();
        assert_eq!(
            (page.landscape, page.width, page.height, page.left),
            (true, 16838, 11906, 1200)
        );
        w[514] = 0xff;
        assert!(single_page_layout(&w, &table, "Test", "").is_none());
        table[10..14].copy_from_slice(&1023_u32.to_le_bytes());
        assert!(single_page_layout(&w, &table, "Test", "").is_none());
    }

    #[test]
    fn converter_distinguishes_empty_word_storage_from_embedded_objects() {
        let bytes = document(0, |word, _| {
            write_utf16(word, 1024, "DDEAUTO INCLUDEPICTURE _VBA_PROJECT");
            write_utf16(word, 1700, "\x13INCLUDETEXT\x15");
        });
        let mut file = CompoundFile::open(Cursor::new(bytes)).unwrap();
        file.create_storage("ObjectPool").unwrap();
        file.create_stream("\x01CompObj")
            .unwrap()
            .write_all(b"Word")
            .unwrap();
        let empty = file.into_inner().into_inner();
        assert!(check_conversion(&empty).is_ok());

        let mut file = CompoundFile::open(Cursor::new(empty)).unwrap();
        file.create_storage("ObjectPool/_123").unwrap();
        file.create_stream("ObjectPool/_123/\x01Ole")
            .unwrap()
            .write_all(b"example")
            .unwrap();
        let embedded = file.into_inner().into_inner();
        assert_eq!(check_conversion(&embedded).unwrap_err(), EMBEDDED);
        assert!(paragraphs(&embedded).is_ok());
    }

    #[test]
    fn converter_rejects_macro_streams_and_password_protection() {
        for name in ["_VBA_Project", "Macros/VBA/_VBA_PROJECT", "\x01Ole10Native"] {
            let mut file = CompoundFile::open(Cursor::new(document(0, |_, _| {}))).unwrap();
            if name.contains('/') {
                file.create_storage_all("Macros/VBA").unwrap();
            }
            file.create_stream(name)
                .unwrap()
                .write_all(b"example")
                .unwrap();
            let expected = if name.contains("Ole") {
                EMBEDDED
            } else {
                MACROS
            };
            assert_eq!(
                check_conversion(&file.into_inner().into_inner()).unwrap_err(),
                expected
            );
        }
        assert_eq!(
            check_conversion(&document(0x100, |_, _| {})).unwrap_err(),
            LOCKED
        );
    }

    #[test]
    fn converter_checks_fields_across_pieces_and_after_main_story() {
        let split = document(0x200, |word, _| {
            word[2048..2055].copy_from_slice(b"\x13 DdEaU");
            write_utf16(word, 1024, "To private\x14result\x15");
        });
        let error = check_conversion(&split).unwrap_err();
        assert!(error.contains("DDEAUTO") && !error.contains("private"));
        assert!(paragraphs(&split).unwrap()[0].starts_with("result"));

        let header = document(0, |word, _| {
            let count = u32_at(word, 76).unwrap() as usize;
            write_utf16(word, 1024 + (count - 7) * 2, "\x13 LiNk x\x15");
        });
        assert!(check_conversion(&header).unwrap_err().contains("LINK"));
        assert_eq!(
            paragraphs(&header).unwrap(),
            paragraphs(&document(0, |_, _| {})).unwrap()
        );
        let huge = document(0, |_, table| table[18..22].fill(0xff));
        assert!(check_conversion(&huge).is_err());
    }

    #[test]
    fn converter_checks_only_instructions_and_rejects_malformed_fields() {
        check_fields(
            "ObjectPool \x13PAGE\x141\x15 \x13NUMPAGES\x142\x15 \x13DATE\x14INCLUDETEXT\x15",
        )
        .unwrap();
        check_fields("\x13HYPERLINK \\l \"Bookmark\"\x14Текст\x15").unwrap();
        for name in [
            "DDE",
            "DDEAUTO",
            "IMPORT",
            "INCLUDETEXT",
            "INCLUDEPICTURE",
            "DATABASE",
            "MACROBUTTON",
            "HYPERLINK",
        ] {
            let error =
                check_fields(&format!("\x13IF \x13\t{name} private\x15\x14x\x15")).unwrap_err();
            assert!(error.contains(name) && !error.contains("private"));
        }
        assert!(check_fields("\x13 D\0DE\u{200b}AUTO\x15")
            .unwrap_err()
            .contains("DDEAUTO"));
        for invalid in ["\x13DATE", "\x14", "\x15", "\x13IF \x13PAGE\x15"] {
            assert!(check_fields(invalid).is_err());
        }
    }

    #[test]
    fn reads_both_table_streams_and_only_main_story() {
        for flags in [0, 0x200] {
            let bytes = document(flags, |_, _| {});
            assert_eq!(
                paragraphs(&bytes).unwrap(),
                ["3.3. – ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ", "І Ї Є Ґ ’"]
            );
        }
    }

    #[test]
    fn preserves_line_breaks_cells_and_only_displayed_field_values() {
        assert_eq!(
            lines("Рядок\x0bдва\r\x13DATE\x1401.11.2026\x15\rА\x07Б\x07\x07").unwrap(),
            ["Рядок\nдва", "01.11.2026", "А\tБ"]
        );
        assert!(lines("\x13DATE\r").is_err());
        assert!(lines(&"X\r".repeat(20_001)).is_err());
    }

    #[test]
    fn rejects_password_protection_oversized_counts_and_invalid_offsets() {
        for flags in [0x100, 0x8000] {
            assert_eq!(paragraphs(&document(flags, |_, _| {})).unwrap_err(), LOCKED);
        }
        for at in [76, 418, 422] {
            assert!(paragraphs(&document(0, |word, _| word[at..at + 4].fill(0xff))).is_err());
        }
        for at in [6, 10, 24] {
            assert!(paragraphs(&document(0, |_, table| table[at..at + 4].fill(0xff))).is_err());
        }
        assert!(paragraphs(&[0; 20]).is_err());
    }

    #[test]
    fn tolerates_zero_filled_unused_apple_minifat_only_in_memory() {
        let mut bytes = vec![0; 1024];
        bytes[30] = 9;
        bytes[64] = 1;
        bytes[68..72].copy_from_slice(&0xffff_fffe_u32.to_le_bytes());
        let data = container(&bytes).unwrap();
        assert_eq!(&data[512..], &[0xff; 512]);
        assert_eq!(&bytes[512..], &[0; 512]);
        bytes[512] = 1;
        assert!(matches!(container(&bytes), Ok(Cow::Borrowed(_))));
    }
}
