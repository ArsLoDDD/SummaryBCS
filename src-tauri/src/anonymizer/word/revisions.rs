//! Accept the visible revision before examining styles, notes or tables.
//! Work against the original XML spans so accepted content retains its runs.
use super::*;

#[derive(Default)]
struct TablePart {
    start: usize,
    first_change: usize,
    cell: bool,
    deleted: bool,
    visible_cells: usize,
}

fn insertion(name: &str, word: bool) -> bool {
    (word && matches!(name, "ins" | "moveTo")) || name == "conflictIns"
}

fn history(name: &str) -> bool {
    name.ends_with("PrChange")
        || (name.starts_with("customXml")
            && (name.ends_with("RangeStart") || name.ends_with("RangeEnd")))
        || matches!(
            name,
            "del"
                | "delText"
                | "delInstrText"
                | "moveFrom"
                | "conflictDel"
                | "moveFromRangeStart"
                | "moveFromRangeEnd"
                | "moveToRangeStart"
                | "moveToRangeEnd"
                | "cellDel"
                | "cellIns"
                | "cellMerge"
                | "numberingChange"
                | "tblPrExChange"
                | "tblGridChange"
                | "commentRangeStart"
                | "commentRangeEnd"
                | "commentReference"
                | "annotationRef"
                | "permStart"
                | "permEnd"
                | "rsid"
                | "rsidRoot"
                | "rsids"
                | "docId"
                | "trackRevisions"
                | "revisionView"
                | "doNotTrackMoves"
                | "doNotTrackFormatting"
                | "conflictMode"
                | "savePreviewPicture"
                | "saveThroughXslt"
        )
}

pub(super) fn accept(xml: &str) -> Result<String, String> {
    let mut reader = NsReader::from_str(xml);
    let mut changes = story::Changes::new();
    let mut parts = Vec::<TablePart>::new();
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
                // Track the owning table element. A deletion in trPr/tcPr
                // marks a whole row/cell, even when the runs use ordinary w:t.
                if word && !empty && matches!(name, "tr" | "tc") {
                    parts.push(TablePart {
                        start,
                        first_change: changes.len(),
                        cell: name == "tc",
                        ..TablePart::default()
                    });
                }
                if word {
                    if let Some(part) = parts.last_mut() {
                        if (part.cell && name == "cellDel") || (!part.cell && name == "del") {
                            part.deleted = true;
                        }
                    }
                }
                if insertion(name, word) {
                    changes.push((start..end, String::new()));
                } else if history(name) {
                    if !empty {
                        reader.read_to_end(tag.name()).map_err(|_| INVALID)?;
                    }
                    changes.push((start..reader.buffer_position() as usize, String::new()));
                }
            }
            Event::End(tag) => {
                let local = tag.local_name();
                let name = local.as_ref();
                if insertion(name, word) {
                    changes.push((start..end, String::new()));
                } else if word && matches!(name, "tr" | "tc") {
                    let part = parts.pop().ok_or(INVALID)?;
                    if part.deleted || (!part.cell && part.visible_cells == 0) {
                        changes.truncate(part.first_change);
                        changes.push((part.start..end, String::new()));
                    } else if part.cell {
                        parts.last_mut().ok_or(INVALID)?.visible_cells += 1;
                    }
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    story::apply(xml, changes)
}

// A removed section may have used an old header or footer. Its relationship
// survives in Word even after the inline revision markup has been removed.
#[derive(Default)]
pub(super) struct Removed {
    headers: HashSet<String>,
    notes: HashSet<(bool, String)>,
}

impl Removed {
    fn references(xml: &str) -> Result<Self, String> {
        let mut reader = NsReader::from_str(xml);
        let mut result = Self::default();
        loop {
            let (ns, event) = reader.read_resolved_event().map_err(|_| INVALID)?;
            match event {
                Event::Start(tag) | Event::Empty(tag) if manual_document::word_namespace(&ns) => {
                    let local = tag.local_name();
                    let name = local.as_ref();
                    match name {
                        "headerReference" | "footerReference" => {
                            if let Some(id) = attribute(&tag, "id") {
                                result.headers.insert(id);
                            }
                        }
                        "footnoteReference" | "endnoteReference" => {
                            if let Some(id) = attribute(&tag, "id") {
                                result.notes.insert((name == "endnoteReference", id));
                            }
                        }
                        _ => {}
                    }
                }
                Event::Eof => break,
                _ => {}
            }
        }
        Ok(result)
    }

    pub(super) fn between(original: &str, current: &str) -> Result<Self, String> {
        if original == current {
            return Ok(Self::default());
        }
        let mut old = Self::references(original)?;
        let live = Self::references(current)?;
        old.headers.retain(|id| !live.headers.contains(id));
        old.notes.retain(|key| !live.notes.contains(key));
        Ok(old)
    }

    pub(super) fn header_link(&self, tag: &BytesStart<'_>) -> bool {
        attribute(tag, "Id").is_some_and(|id| self.headers.contains(&id))
            && attribute(tag, "Type")
                .is_some_and(|kind| kind.ends_with("/header") || kind.ends_with("/footer"))
    }

    pub(super) fn note(&self, tag: &BytesStart<'_>) -> bool {
        let local = tag.local_name();
        let name = local.as_ref();
        matches!(name, "footnote" | "endnote")
            && attribute(tag, "id").is_some_and(|id| self.notes.contains(&(name == "endnote", id)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exported_docx_contains_current_text_and_no_revision_trail() {
        let binding = r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main""#;
        let types = TYPES.replace(
            "</Types>",
            r#"<Override PartName="/word/comments.xml" ContentType="OLD"/>
            <Override PartName="/word/header2.xml" ContentType="OLD"/>
            <Override PartName="/docProps/core.xml" ContentType="OLD"/></Types>"#,
        );
        let main = format!(
            r#"{START}<w:p xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" w14:paraId="OLD" w:rsidR="OLD">
            <w:pPr><w:pStyle w:val="Current"/><w:numPr><w:numId w:val="2"/>
                <w:numberingChange w:id="2" w:original="OLD"/></w:numPr>
                <w:pPrChange w:author="OLD"><w:pPr><w:pStyle w:val="OLD"/></w:pPr></w:pPrChange>
            </w:pPr>
            <w:permStart w:id="3" w:ed="OLD"/>
            <w:commentRangeStart w:id="1"/>
            <w:ins w:id="4" w:author="OLD"><w:r><w:rPr><w:b/></w:rPr><w:t>Поточна</w:t></w:r></w:ins>
            <w:del w:id="5"><w:r><w:delText>OLD</w:delText><w:footnoteReference w:id="3"/></w:r></w:del>
            <w14:conflictDel w:author="OLD"><w:r><w:t>OLD</w:t></w:r></w14:conflictDel>
            <w14:conflictIns w:author="OLD"><w:r><w:t xml:space="preserve"> версія</w:t></w:r></w14:conflictIns>
            <w:r><w:footnoteReference w:id="1"/></w:r>
            <w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r>
            <w:permEnd w:id="3"/><w:customXmlInsRangeStart w:id="5" w:author="OLD"/><w:customXmlInsRangeEnd w:id="5"/>
            </w:p>
            <w:tbl><w:tr><w:trPr><w:del w:id="42" w:author="OLD"/></w:trPr>
                <w:tc><w:p><w:r><w:t>OLD</w:t></w:r></w:p></w:tc></w:tr>
                <w:tr><w:tblPrEx><w:tblPrExChange w:id="1"><w:tblPrEx><w:jc w:val="OLD"/></w:tblPrEx></w:tblPrExChange></w:tblPrEx>
                <w:tc><w:tcPr><w:cellDel w:id="9"/></w:tcPr><w:p><w:r><w:t>OLD</w:t></w:r></w:p></w:tc>
                <w:tc><w:tcPr><w:tcW w:w="4800" w:type="dxa"/><w:cellIns w:id="10"/></w:tcPr>
                <w:p><w:r><w:t>Клітинка</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
            <w:sectPr xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
                <w:headerReference w:type="default" r:id="rId1"/>
                <w:sectPrChange w:id="1"><w:sectPr><w:headerReference w:type="default" r:id="rId2"/></w:sectPr></w:sectPrChange>
            </w:sectPr></w:body></w:document>"#
        );
        let rels = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
            <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
            <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header2.xml"/>
            <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>
            <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>"#;
        let bytes = package(&[
            ("[Content_Types].xml", &types), ("_rels/.rels", RELS),
            ("word/document.xml", &main), ("word/_rels/document.xml.rels", rels),
            ("word/header1.xml", &format!(r#"<w:hdr {binding}><w:p><w:moveTo w:id="2"><w:r><w:t>Колонтитул</w:t></w:r></w:moveTo></w:p></w:hdr>"#)),
            ("word/header2.xml", &format!(r#"<w:hdr {binding}><w:p><w:r><w:t>OLD</w:t></w:r></w:p></w:hdr>"#)),
            ("word/footnotes.xml", &format!(r#"<w:footnotes {binding}>
                <w:footnote w:id="3"><w:p><w:r><w:t>OLD</w:t></w:r></w:p></w:footnote>
                <w:footnote w:id="1"><w:p><w:r><w:t>Виноска</w:t></w:r></w:p></w:footnote></w:footnotes>"#)),
            ("word/styles.xml",&format!(r#"<w:styles {binding}><w:style w:styleId="Current"><w:rsid w:val="OLD"/><w:rPr>
                <w:rPrChange w:id="1"><w:rPr><w:vanish/></w:rPr></w:rPrChange></w:rPr></w:style></w:styles>"#)),
            ("word/settings.xml",&format!(r#"<w:settings {binding}><w:trackRevisions/><w:doNotTrackFormatting/><w:rsids>
                <w:rsidRoot w:val="OLD"/></w:rsids><w:docId w:val="OLD"/></w:settings>"#)),
            ("word/comments.xml","<comments>OLD</comments>"), ("word/commentsExtended.xml","<commentsEx>OLD</commentsEx>"),
            ("word/people.xml","<people>OLD</people>"),("docProps/core.xml","<revision>OLD</revision>"),
            ("docProps/custom.xml","<properties>OLD</properties>"),("word/versions/1.xml","<history>OLD</history>"),
        ]).unwrap();
        let current = read(&bytes).unwrap().sheets;
        assert_eq!(
            current[0],
            [
                vec!["Поточна версія"],
                vec!["Клітинка"],
                vec!["Виноска"],
                vec!["Колонтитул"]
            ]
        );
        let output = render_copy(&bytes, &current, &current, &Edits::new()).unwrap();
        assert_eq!(read(&output).unwrap().sheets, current);
        let mut zip = ZipArchive::new(Cursor::new(&output)).unwrap();
        assert!(zip.comment().is_empty());
        for index in 0..zip.len() {
            let mut part = zip.by_index(index).unwrap();
            assert!(part.comment().is_empty());
            let mut xml = String::new();
            part.read_to_string(&mut xml).unwrap();
            for removed in [
                "OLD",
                "w:author",
                "rsid",
                "numberingChange",
                "PrChange",
                "tblPrExChange",
                "trackRevisions",
                "doNotTrack",
                "conflictIns",
                "conflictDel",
                "w:cellIns",
                "w:cellDel",
                "w:del",
                "w:ins",
                "w:perm",
                "customXmlIns",
                "w:moveTo",
                "header2.xml",
                "docProps/",
                "versions/",
                "people.xml",
                "comment",
            ] {
                assert!(
                    !part.name().contains(removed) && !xml.contains(removed),
                    "{} retained {removed}",
                    part.name()
                );
            }
            if part.name() == "word/document.xml" {
                assert!(xml.contains("<w:b/>"));
                assert!(xml.contains(r#"<w:tcW w:w="4800" w:type="dxa"/>"#));
                assert_eq!(xml.matches("<w:tr>").count(), 1);
                assert_eq!(xml.matches("<w:tc>").count(), 1);
            }
        }
    }
}
