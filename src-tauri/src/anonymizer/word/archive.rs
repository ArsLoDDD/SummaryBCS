//! Safely rebuild the OPC container, retaining only the reviewed stories and
//! the layout parts they use. Original ZIP metadata and detached text (e.g.
//! comments, document properties, revision history) must never be copied.
use super::*;
use std::collections::BTreeMap;

const MAIN: &str = "word/document.xml";
const DOC_RELS: &str = "word/_rels/document.xml.rels";
const TYPES: &str = "[Content_Types].xml";

#[derive(Default)]
struct Notices {
    images: bool,
    graphics: bool,
    fields: bool,
    extra: bool,
}

fn extra_story(name: &str) -> bool {
    matches!(name, "word/footnotes.xml" | "word/endnotes.xml")
        || ["word/header", "word/footer"].iter().any(|prefix| {
            name.strip_prefix(prefix)
                .and_then(|v| v.strip_suffix(".xml"))
                .is_some_and(|s| {
                    s.chars().all(|c| c.is_ascii_digit())
                        || matches!(s, "-br-form-first" | "-br-form-default")
                })
        })
}

fn extra_rels(name: &str) -> Option<String> {
    let story = format!(
        "word/{}",
        name.strip_prefix("word/_rels/")?.strip_suffix(".rels")?
    );
    (extra_story(&story) || story == "word/numbering.xml").then_some(story)
}

fn keep(name: &str) -> bool {
    matches!(
        name,
        TYPES
            | DOC_RELS
            | MAIN
            | "word/styles.xml"
            | "word/fontTable.xml"
            | "word/numbering.xml"
            | "word/settings.xml"
            | "word/webSettings.xml"
            | "word/footnotes.xml"
            | "word/endnotes.xml"
    ) || extra_story(name)
        || extra_rels(name).is_some()
        || name
            .strip_prefix("word/theme/theme")
            .and_then(|v| v.strip_suffix(".xml"))
            .is_some_and(|s| s.chars().all(|c| c.is_ascii_digit()))
}

fn target(tag: &BytesStart<'_>) -> Option<String> {
    let path = attribute(tag, "Target")?;
    Some(
        path.strip_prefix('/')
            .map(String::from)
            .unwrap_or_else(|| format!("word/{}", path.trim_start_matches("./"))),
    )
}

fn valid_reference(tag: &BytesStart<'_>, allowed: &HashSet<String>) -> bool {
    match tag.local_name().as_ref() {
        "Override" => {
            attribute(tag, "PartName").is_some_and(|p| allowed.contains(p.trim_start_matches('/')))
        }
        "Default" => attribute(tag, "Extension").is_some_and(|v| {
            matches!(
                v.to_ascii_lowercase().as_str(),
                "rels" | "xml" | "png" | "jpg" | "jpeg"
            )
        }),
        "Relationship" => {
            target(tag).is_some_and(|target| allowed.contains(&target))
                && attribute(tag, "Type").is_some_and(|kind| {
                    matches!(
                        kind.rsplit('/').next(),
                        Some(
                            "header"
                                | "footer"
                                | "footnotes"
                                | "endnotes"
                                | "styles"
                                | "settings"
                                | "webSettings"
                                | "fontTable"
                                | "numbering"
                                | "theme"
                                | "image"
                        )
                    )
                })
        }
        _ => true,
    }
}

const GRAPHIC: &str = "У Word є діаграма, непідтримуваний рисунок або текст у фігурі. Замініть рисунки на PNG чи JPEG, а текст перенесіть в абзац, щоб безпечно зберегти оформлення.";

fn linked_parts(
    xml: &str,
    linked: &mut HashSet<String>,
    removed: &revisions::Removed,
    media: &mut BTreeMap<String, String>,
) -> Result<(), String> {
    let mut reader = quick_xml::Reader::from_str(xml);
    loop {
        match reader.read_event().map_err(|_| INVALID)? {
            Event::Start(tag) | Event::Empty(tag)
                if tag.local_name().as_ref() == "Relationship" =>
            {
                if removed.header_link(&tag) {
                    continue;
                }
                let name = target(&tag).ok_or(INVALID)?;
                if attribute(&tag, "Type").is_some_and(|v| v.ends_with("/image")) {
                    let ext = name.rsplit('.').next().ok_or(GRAPHIC)?;
                    if !name.starts_with("word/media/")
                        || !matches!(ext.to_ascii_lowercase().as_str(), "png" | "jpeg" | "jpg")
                    {
                        return Err(GRAPHIC.into());
                    }
                    let alias = format!("word/media/image{}.{}", media.len() + 1, ext);
                    media.entry(name.clone()).or_insert(alias);
                }
                linked.insert(name);
            }
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(())
}

fn remove_attribute(key: &str) -> bool {
    let key = key.rsplit(':').next().unwrap_or(key);
    key.starts_with("rsid")
        || matches!(
            key,
            "author"
                | "date"
                | "dateUtc"
                | "userId"
                | "providerId"
                | "initials"
                | "paraId"
                | "textId"
                | "paraIdParent"
                | "editId"
                | "anchorId"
                | "authorId"
                | "createdBy"
                | "lastModifiedBy"
                | "lastEditedBy"
                | "dateTime"
                | "userName"
                | "durableId"
                | "tooltip"
                | "descr"
                | "title"
                | "anchor"
        )
}

fn sanitize(
    xml: &str,
    story: bool,
    allowed: &HashSet<String>,
    media: &BTreeMap<String, String>,
    notices: &mut Notices,
    removed: &revisions::Removed,
) -> Result<String, String> {
    let mut reader = NsReader::from_str(xml);
    let mut changes = story::Changes::new();
    let mut in_text = false;
    let mut in_position = false;
    let mut in_drawing = 0usize;
    loop {
        let start = reader.buffer_position() as usize;
        let (ns, event) = reader.read_resolved_event().map_err(|_| INVALID)?;
        let word = manual_document::word_namespace(&ns);
        let end = reader.buffer_position() as usize;
        let empty = matches!(event, Event::Empty(_));
        match event {
            Event::Start(tag) | Event::Empty(tag) => {
                let local = tag.local_name();
                let name = local.as_ref();
                let remove = match name {
                    "Relationship" if removed.header_link(&tag) => true,
                    "footnote" | "endnote" if word && removed.note(&tag) => true,
                    "Relationship" | "Override" | "Default" => !valid_reference(&tag, allowed),
                    "drawing" | "pict" | "background" if story => {
                        in_drawing += usize::from(!empty);
                        false
                    }
                    "p" if in_drawing > 0 && word => {
                        // A paragraph embedded directly under drawing is malformed.
                        notices.graphics = true;
                        true
                    }
                    "posOffset" | "pctHeight" | "pctWidth" | "align" => {
                        in_position = !empty;
                        false
                    }
                    "txbxContent" | "chart" | "relIds" | "textpath" | "oMath" | "oMathPara"
                        if !empty || name == "chart" || name == "relIds" || name == "textpath" =>
                    {
                        return Err(GRAPHIC.into())
                    }
                    "t" if story && !word => return Err(GRAPHIC.into()),
                    "imagedata" | "blip"
                        if attribute(&tag, "src").is_some()
                            || attribute(&tag, "link").is_some() =>
                    {
                        return Err(GRAPHIC.into())
                    }
                    "fldSimple" if story && word => {
                        let remove =
                            !attribute(&tag, "instr").is_some_and(|s| story::safe_field(&s));
                        notices.fields |= remove;
                        remove
                    }
                    "t" | "instrText" => {
                        in_text = story && word && !empty;
                        !story || !word
                    }
                    "bookmarkStart"
                    | "bookmarkEnd"
                    | "sdtPr"
                    | "sdtEndPr"
                    | "smartTagPr"
                    | "customXmlPr"
                    | "ffData"
                    | "fldData"
                    | "dataBinding"
                    | "mailMerge"
                    | "attachedTemplate"
                    | "docVars"
                    | "docVar"
                    | "writeProtection"
                    | "documentProtection"
                    | "recipientData"
                    | "printerSettings"
                    | "tblCaption"
                    | "tblDescription"
                    | "embedRegular"
                    | "embedBold"
                    | "embedItalic"
                    | "embedBoldItalic"
                    | "aliases"
                    | "attachedSchema"
                    | "stylePaneFormatFilter" => true,
                    _ => false,
                };
                if remove {
                    if !empty {
                        reader.read_to_end(tag.name()).map_err(|_| INVALID)?;
                    }
                    changes.push((start..reader.buffer_position() as usize, String::new()));
                } else {
                    let rewrite = match name {
                        "Relationship" => target(&tag)
                            .and_then(|p| media.get(&p))
                            .map(|alias| ("Target", alias.trim_start_matches("word/").to_owned())),
                        "Override" => attribute(&tag, "PartName")
                            .and_then(|p| media.get(p.trim_start_matches('/')))
                            .map(|alias| ("PartName", format!("/{alias}"))),
                        "docPr" | "cNvPr" => Some(("name", "Image".to_owned())),
                        _ => None,
                    };
                    if rewrite.is_none()
                        && !tag
                            .attributes()
                            .flatten()
                            .any(|a| remove_attribute(a.key.as_ref()))
                    {
                        continue;
                    }
                    let mut clean = BytesStart::new(tag.name().as_ref().to_string());
                    for attr in tag.attributes().flatten() {
                        if !remove_attribute(attr.key.as_ref())
                            && !rewrite
                                .as_ref()
                                .is_some_and(|(k, _)| attr.key.as_ref() == *k)
                        {
                            clean.push_attribute(attr);
                        }
                    }
                    if let Some((key, value)) = &rewrite {
                        clean.push_attribute((*key, value.as_str()));
                    }
                    changes.push((
                        start..end,
                        format!("<{}{}>", clean.as_ref(), if empty { "/" } else { "" }),
                    ));
                }
            }
            Event::End(tag) => {
                if matches!(tag.local_name().as_ref(), "drawing" | "pict" | "background") {
                    in_drawing = in_drawing.saturating_sub(1);
                }
                in_text = false;
                in_position = false;
            }
            Event::Text(text)
                if in_position
                    && (text.trim().parse::<i64>().is_ok()
                        || matches!(
                            text.trim(),
                            "left" | "right" | "center" | "top" | "bottom" | "inside" | "outside"
                        )) => {}
            Event::Comment(_) => changes.push((start..end, String::new())),
            Event::Text(text) if !in_text && !text.trim().is_empty() => {
                changes.push((start..end, String::new()))
            }
            Event::CData(_) | Event::GeneralRef(_) if !in_text => {
                changes.push((start..end, String::new()))
            }
            Event::Eof => break,
            _ => {}
        }
    }
    story::apply(xml, changes)
}

// A relationship alone does not imply that an illustration is still
// visible. Never repackage the pixels of an image retained only by revisions.
fn check_images(parts: &BTreeMap<String, String>) -> Result<(), String> {
    for (name, links) in parts {
        let owner = if name == DOC_RELS {
            MAIN.to_owned()
        } else if let Some(owner) = extra_rels(name) {
            owner
        } else {
            continue;
        };
        let mut used = HashSet::new();
        let mut reader = quick_xml::Reader::from_str(parts.get(&owner).ok_or(INVALID)?);
        loop {
            match reader.read_event().map_err(|_| INVALID)? {
                Event::Start(tag) | Event::Empty(tag) => {
                    let key = match tag.local_name().as_ref() {
                        "blip" => "embed",
                        "imagedata" | "fill" => "id",
                        _ => continue,
                    };
                    if let Some(id) = attribute(&tag, key) {
                        used.insert(id);
                    }
                }
                Event::Eof => break,
                _ => {}
            }
        }
        let mut reader = quick_xml::Reader::from_str(links);
        loop {
            match reader.read_event().map_err(|_| INVALID)? {
                Event::Start(tag) | Event::Empty(tag)
                    if attribute(&tag, "Type").is_some_and(|v| v.ends_with("/image"))
                        && !attribute(&tag, "Id").is_some_and(|id| used.contains(&id)) =>
                {
                    return Err("У файлі Word залишилося приховане або невикористане зображення. Прийміть виправлення у копії документа й перезбережіть її.".into());
                }
                Event::Eof => break,
                _ => {}
            }
        }
    }
    Ok(())
}

pub(super) fn process(bytes: &[u8], review: story::Review) -> Result<(Content, Vec<u8>), String> {
    // Validates all original parts, even those subsequently discarded, including
    // bounded decompression, macros, active fields, external links and DTDs.
    let main = manual_document::read_document_xml(bytes)?;
    let current = revisions::accept(&main)?;
    let removed = revisions::Removed::between(&main, &current)?;
    let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(|_| INVALID)?;
    let mut notices = Notices::default();
    let mut parts = BTreeMap::from([(MAIN.to_string(), current)]);
    for i in 0..archive.len() {
        let part = archive.by_index(i).map_err(|_| INVALID)?;
        let name = part.name().to_owned();
        if name == MAIN || !keep(&name) {
            continue;
        }
        let mut xml = String::new();
        part.take(MAX_XML as u64 + 1)
            .read_to_string(&mut xml)
            .map_err(|_| INVALID)?;
        if xml.len() > MAX_XML {
            return Err(LIMIT.into());
        }
        parts.insert(name, revisions::accept(&xml)?);
    }
    // Historical style changes can contain a prior w:vanish property. Only
    // current formatting determines whether a run is visible.
    let styles = parts
        .get("word/styles.xml")
        .map(|s| hidden_styles(s))
        .transpose()?
        .unwrap_or_default();

    // Limit images to linked PNG/JPEG data. Both ZIP names and relationship
    // targets are replaced together so a source filename cannot leak.
    let mut linked = HashSet::new();
    let mut aliases = BTreeMap::new();
    if let Some(xml) = parts.get(DOC_RELS) {
        linked_parts(xml, &mut linked, &removed, &mut aliases)?;
    }
    parts.retain(|name, _| {
        (!extra_story(name) || linked.contains(name))
            && extra_rels(name).is_none_or(|owner| linked.contains(&owner))
    });
    for (name, xml) in &parts {
        if extra_rels(name).is_some() {
            linked_parts(xml, &mut linked, &removed, &mut aliases)?;
        }
    }
    let mut images = BTreeMap::new();
    for (source, alias) in &aliases {
        let mut data = Vec::new();
        archive
            .by_name(source)
            .map_err(|_| GRAPHIC)?
            .take(MAX_XML as u64 + 1)
            .read_to_end(&mut data)
            .map_err(|_| GRAPHIC)?;
        if data.len() > MAX_XML {
            return Err(LIMIT.into());
        }
        let cleaned = media::clean(&data)?;
        if alias.to_ascii_lowercase().ends_with(".png") != cleaned.starts_with(b"\x89PNG\r\n\x1a\n")
        {
            return Err(GRAPHIC.into());
        }
        images.insert(alias, cleaned);
    }
    notices.images = !images.is_empty();
    let allowed = parts.keys().chain(aliases.keys()).cloned().collect();
    let mut rows = Vec::new();
    // Sort main story first. The remaining story order is independent of ZIP order.
    let mut names: Vec<_> = parts.keys().cloned().collect();
    names.sort_by_key(|name| name != MAIN);
    for name in names {
        let xml = parts.get_mut(&name).ok_or(INVALID)?;
        let story = name == MAIN || extra_story(&name);
        let clean = sanitize(xml, story, &allowed, &aliases, &mut notices, &removed)?;
        *xml = if story {
            let count = rows.len();
            let xml = story::parse(&clean, &styles, &mut rows, review, &mut notices.fields)?;
            if name != MAIN && rows[count..].iter().flatten().any(|v| !v.trim().is_empty()) {
                notices.extra = true;
            }
            xml
        } else {
            clean
        };
    }
    if notices.images {
        check_images(&parts)?;
    }
    if rows.iter().flatten().all(|v| v.trim().is_empty()) {
        return Err("У Word немає доступного тексту. Зображення та скани не розпізнаються.".into());
    }
    let mut warnings = vec![
        "З копії Word вилучено прихований текст, коментарі, історію змін і властивості документа."
            .to_owned(),
    ];
    if notices.extra {
        warnings.push("Після основного тексту перевірте також колонтитули та виноски.".into());
    }
    if notices.fields {
        warnings.push("Непідтримувані автоматичні поля Word та їх попередні значення вилучено. Перевірте ці місця.".into());
    }
    if notices.graphics {
        warnings.push(
            "Нестандартний текст усередині рисунка не перенесено. Перевірте оригінал.".into(),
        );
    }
    if notices.images {
        warnings.insert(0,"Увага! Зображення залишено у Word. Текст, підписи, печатки й координати на них не розпізнаються. Перевірте кожне зображення вручну перед передаванням копії.".into());
    }
    let content = Content {
        sheets: vec![rows],
        warnings,
    };
    let output = if review.is_some() {
        parts.insert("_rels/.rels".to_owned(), RELS.to_owned());
        let entries = parts
            .iter()
            .map(|(name, xml)| (name.as_str(), xml.as_bytes()))
            .chain(
                images
                    .iter()
                    .map(|(name, data)| (name.as_str(), data.as_slice())),
            );
        let bytes = write_archive(entries)?;
        manual_document::read_document_xml(&bytes)?;
        bytes
    } else {
        Vec::new()
    };
    Ok((content, output))
}
