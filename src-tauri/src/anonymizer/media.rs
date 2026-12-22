//! Keep raster samples and structural colour information. Never copy a whole
//! text/profile block, application segment or TIFF directory from an attachment.
const ERROR: &str =
    "Пошкоджене або непідтримуване зображення. Збережіть зображення у звичайному PNG або JPEG.";
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";

pub(super) fn clean(bytes: &[u8]) -> Result<Vec<u8>, String> {
    if bytes.len() > 32 * 1024 * 1024 {
        return Err(ERROR.into());
    }
    if bytes.starts_with(PNG) {
        png(bytes)
    } else if bytes.starts_with(b"\xff\xd8") {
        jpeg(bytes)
    } else {
        None
    }
    .ok_or_else(|| ERROR.into())
}

// Read only Orientation in IFD0 and reconstruct a minimal TIFF. No GPS,
// thumbnails, private tags, offsets or strings survive.
fn orientation(tiff: &[u8]) -> Option<u8> {
    let le = match tiff.get(..4)? {
        b"II*\0" => true,
        b"MM\0*" => false,
        _ => return None,
    };
    let short = |b: &[u8]| {
        if le {
            u16::from_le_bytes([b[0], b[1]])
        } else {
            u16::from_be_bytes([b[0], b[1]])
        }
    };
    let offset = tiff.get(4..8)?.try_into().ok()?;
    let dir = tiff.get(
        (if le {
            u32::from_le_bytes(offset)
        } else {
            u32::from_be_bytes(offset)
        }) as usize..,
    )?;
    for e in dir
        .get(2..)?
        .as_chunks::<12>()
        .0
        .iter()
        .take(short(dir) as usize)
    {
        if short(e) == 0x112
            && short(&e[2..]) == 3
            && e[4..8] == if le { [1, 0, 0, 0] } else { [0, 0, 0, 1] }
        {
            let v = short(&e[8..]);
            return (1..=8).contains(&v).then_some(v as u8);
        }
    }
    None
}
fn tiff(v: u8) -> [u8; 26] {
    [
        73, 73, 42, 0, 8, 0, 0, 0, 1, 0, 18, 1, 3, 0, 1, 0, 0, 0, v, 0, 0, 0, 0, 0, 0, 0,
    ]
}

fn dimensions(w: u32, h: u32) -> bool {
    w > 0 && h > 0 && w <= 32768 && h <= 32768 && u64::from(w) * u64::from(h) <= 100_000_000
}

fn crc(data: &[u8]) -> u32 {
    const TABLE: [u32; 16] = [
        0, 0x1db71064, 0x3b6e20c8, 0x26d930ac, 0x76dc4190, 0x6b6b51f4, 0x4db26158, 0x5005713c,
        0xedb88320, 0xf00f9344, 0xd6d6a3e8, 0xcb61b38c, 0x9b64c2b0, 0x86d3d2d4, 0xa00ae278,
        0xbdbdf21c,
    ];
    let mut c = u32::MAX;
    for &b in data {
        c ^= u32::from(b);
        c = (c >> 4) ^ TABLE[(c & 15) as usize];
        c = (c >> 4) ^ TABLE[(c & 15) as usize];
    }
    !c
}
fn chunk(out: &mut Vec<u8>, kind: &[u8], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    let at = out.len();
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    out.extend_from_slice(&crc(&out[at..]).to_be_bytes());
}
fn png(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut out = PNG.to_vec();
    let mut input = &bytes[8..];
    let mut color = None;
    let mut palette = 0;
    let mut data = 0;
    let mut closed = false;
    let mut orientation_written = false;
    let mut zlib = Vec::new();
    let mut transparency = false;
    for _ in 0..100_000 {
        let len = u32::from_be_bytes(input.get(..4)?.try_into().ok()?) as usize;
        if len > input.len().checked_sub(12)? {
            return None;
        }
        let kind = &input[4..8];
        let value = &input[8..8 + len];
        let end = len + 12;
        if !kind.iter().all(u8::is_ascii_alphabetic)
            || crc(&input[4..8 + len]).to_be_bytes() != input[8 + len..end]
        {
            return None;
        }
        if color.is_none() && kind != b"IHDR" {
            return None;
        }
        if data > 0 && kind != b"IDAT" {
            closed = true;
        }
        let keep = match kind {
            b"IHDR" if color.is_none() && len == 13 => {
                if !dimensions(
                    u32::from_be_bytes(value[..4].try_into().ok()?),
                    u32::from_be_bytes(value[4..8].try_into().ok()?),
                ) || !matches!(
                    (value[9], value[8]),
                    (0, 1 | 2 | 4 | 8 | 16) | (2 | 4 | 6, 8 | 16) | (3, 1 | 2 | 4 | 8)
                ) || value[10] != 0
                    || value[11] != 0
                    || value[12] > 1
                {
                    return None;
                }
                color = Some(value[9]);
                true
            }
            b"PLTE"
                if data == 0
                    && palette == 0
                    && (3..=768).contains(&len)
                    && len.is_multiple_of(3)
                    && !matches!(color, Some(0 | 4)) =>
            {
                palette = len / 3;
                true
            }
            b"tRNS"
                if data == 0
                    && !transparency
                    && match color? {
                        0 => len == 2,
                        2 => len == 6,
                        3 => len > 0 && len <= palette,
                        _ => false,
                    } =>
            {
                transparency = true;
                true
            }
            b"IDAT" if !closed && (color != Some(3) || palette > 0) => {
                zlib.extend(value.iter().take(2 - zlib.len()).copied());
                data += len;
                true
            }
            b"IEND"
                if len == 0
                    && end == input.len()
                    && data >= 8
                    && zlib[0] & 15 == 8
                    && zlib[0] >> 4 <= 7
                    && zlib[1] & 32 == 0
                    && u16::from_be_bytes([zlib[0], zlib[1]]) % 31 == 0 =>
            {
                out.extend_from_slice(input);
                return Some(out);
            }
            b"acTL" | b"fcTL" | b"fdAT" | b"tRNS" => return None,
            b"sRGB" => len == 1 && value[0] <= 3,
            b"gAMA" => len == 4,
            b"cHRM" => len == 32,
            b"pHYs" => len == 9 && value[8] <= 1,
            b"eXIf" if !orientation_written && data == 0 => {
                if let Some(v) = orientation(value) {
                    chunk(&mut out, b"eXIf", &tiff(v));
                    orientation_written = true;
                }
                false
            }
            _ if kind[0].is_ascii_lowercase() => false,
            _ => return None,
        };
        if keep {
            out.extend_from_slice(&input[..end]);
        }
        input = &input[end..];
    }
    None
}

fn segment(out: &mut Vec<u8>, id: u8, data: &[u8]) {
    out.extend_from_slice(&[255, id]);
    out.extend_from_slice(&((data.len() + 2) as u16).to_be_bytes());
    out.extend_from_slice(data);
}
fn jpeg(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut out = vec![255, 216];
    let mut pos = 2;
    let mut frame = 0;
    let mut scan = false;
    let mut orient = false;
    let mut quant = false;
    let mut huffman = false;
    for _ in 0..65536 {
        if *bytes.get(pos)? != 255 {
            return None;
        }
        while bytes.get(pos) == Some(&255) {
            pos += 1;
        }
        let id = *bytes.get(pos)?;
        pos += 1;
        if id == 217 {
            if !scan || pos != bytes.len() {
                return None;
            }
            out.extend_from_slice(&[255, 217]);
            return Some(out);
        }
        let n = u16::from_be_bytes(bytes.get(pos..pos + 2)?.try_into().ok()?) as usize;
        let value = bytes.get(pos + 2..pos + n)?;
        pos += n;
        match id {
            0xe0 if value.starts_with(b"JFIF\0") && value.len() >= 14 => {
                let mut jfif = value[..14].to_vec();
                jfif[12..].fill(0);
                segment(&mut out, id, &jfif);
                continue;
            }
            0xe1 if value.starts_with(b"Exif\0\0") && !orient => {
                if let Some(v) = orientation(&value[6..]) {
                    let mut minimal = b"Exif\0\0".to_vec();
                    minimal.extend(tiff(v));
                    segment(&mut out, id, &minimal);
                    orient = true;
                }
                continue;
            }
            0xee if value.starts_with(b"Adobe") && value.len() == 12 && value[11] <= 2 => {
                let mut adobe = *b"Adobe\0d\0\0\0\0\0";
                adobe[11] = value[11];
                segment(&mut out, id, &adobe);
                continue;
            }
            0xe0..=0xef | 0xfe => continue,
            0xc0..=0xc2 if frame == 0 && value.len() >= 6 => {
                frame = value[5] as usize;
                if !matches!(frame, 1 | 3 | 4)
                    || value.len() != 6 + 3 * frame
                    || value[0] != 8
                    || !dimensions(
                        u16::from_be_bytes([value[3], value[4]]) as u32,
                        u16::from_be_bytes([value[1], value[2]]) as u32,
                    )
                {
                    return None;
                }
            }
            0xdb if value.len() >= 65 => quant = true,
            0xc4 if value.len() >= 18 => huffman = true,
            0xdd if value.len() == 2 => (),
            0xda if frame > 0
                && quant
                && huffman
                && value.len() >= 6
                && (1..=frame).contains(&(value[0] as usize))
                && value.len() == 4 + 2 * (value[0] as usize) =>
            {
                segment(&mut out, id, value);
                let start = pos;
                loop {
                    if *bytes.get(pos)? != 255 {
                        pos += 1;
                        continue;
                    }
                    match *bytes.get(pos + 1)? {
                        0 | 0xd0..=0xd7 => pos += 2,
                        _ => break,
                    }
                }
                if pos == start {
                    return None;
                }
                out.extend_from_slice(&bytes[start..pos]);
                scan = true;
                continue;
            }
            _ => return None,
        }
        segment(&mut out, id, value);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    // One-pixel grayscale images. No decoder or network is needed by the tests.
    const SAMPLE_PNG: &[u8] = &[
        137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 0,
        0, 0, 0, 58, 126, 155, 85, 0, 0, 0, 10, 73, 68, 65, 84, 120, 218, 99, 240, 5, 0, 0, 79, 0,
        78, 196, 3, 123, 225, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
    ];
    const SAMPLE_JPEG: &[u8] = &[
        255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 255, 219, 0, 67,
        0, 8, 6, 6, 7, 6, 5, 8, 7, 7, 7, 9, 9, 8, 10, 12, 20, 13, 12, 11, 11, 12, 25, 18, 19, 15,
        20, 29, 26, 31, 30, 29, 26, 28, 28, 32, 36, 46, 39, 32, 34, 44, 35, 28, 28, 40, 55, 41, 44,
        48, 49, 52, 52, 52, 31, 39, 57, 61, 56, 50, 60, 46, 51, 52, 50, 255, 192, 0, 11, 8, 0, 1,
        0, 1, 1, 1, 17, 0, 255, 196, 0, 20, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 6,
        255, 196, 0, 20, 16, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 218, 0, 8, 1,
        1, 0, 0, 63, 0, 24, 255, 217,
    ];

    #[test]
    fn png_discards_comments_and_profiles_but_keeps_idat() {
        let mut png = SAMPLE_PNG[..33].to_vec();
        for key in [b"tEXt", b"zTXt", b"iTXt", b"iCCP"] {
            chunk(&mut png, key, b"Author\0SECRET");
        }
        png.extend_from_slice(&SAMPLE_PNG[33..]);
        assert_eq!(clean(&png).unwrap(), SAMPLE_PNG);
        png[50] ^= 1;
        assert!(clean(&png).is_err());
    }

    #[test]
    fn jpeg_strips_comments_xmp_and_thumbnail_preserving_orientation() {
        let mut jpeg = SAMPLE_JPEG[..2].to_vec();
        let mut exif = b"Exif\0\0".to_vec();
        exif.extend(tiff(6));
        let mut expected = jpeg.clone();
        segment(&mut expected, 0xe1, &exif);
        exif.extend_from_slice(b"SECRET thumbnail");
        segment(&mut jpeg, 0xe1, &exif);
        for id in [0xe1, 0xe2, 0xed, 0xfe] {
            segment(&mut jpeg, id, b"SECRET");
        }
        jpeg.extend_from_slice(&SAMPLE_JPEG[2..]);
        expected.extend_from_slice(&SAMPLE_JPEG[2..]);
        assert_eq!(clean(&jpeg).unwrap(), expected);
        assert_eq!(clean(&expected).unwrap(), expected);
    }

    #[test]
    fn incomplete_structures_and_active_content_are_rejected() {
        for image in [SAMPLE_PNG, SAMPLE_JPEG] {
            for i in 0..image.len() {
                assert!(clean(&image[..i]).is_err());
            }
            let mut trailer = image.to_vec();
            trailer.extend_from_slice(b"<script/>");
            assert!(clean(&trailer).is_err());
        }
        assert!(clean(b"<svg/>").is_err());
        assert!(clean(b"\xff\xd8\xff\xe1\0\0").is_err());
    }
}
