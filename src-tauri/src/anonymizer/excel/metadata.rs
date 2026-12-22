//! Additional text is reviewed in a virtual final sheet. It never creates
//! an extra tab in the output. Formula expressions are not editable as code.
use super::{
    copy::{escaped, opening, Patch},
    *,
};
use quick_xml::name::{QName, ResolveResult};

pub(super) struct Review<'a> {
    pub rows: Sheet,
    pub removed: bool,
    size: usize,
    edited: Option<&'a Sheet>,
    names: HashMap<String, String>,
    defined: HashMap<String, String>,
    tabs: &'a [(String, String)],
    sheets: &'a [Sheet],
    pub cleared_chart: bool,
    pub masked_prices: bool,
}

const TAB_NAME:&str="Після заміни перевірте назви аркушів. Вони мають бути різними, до 31 символу, без знаків [ ] * / : ? \\.";
const RANGE_NAME:&str="Після заміни перевірте імена діапазонів Excel. Використайте унікальні імена з літер, цифр та підкреслень.";

fn identifier(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '_' | '.' | '\\' | '$')
}

// Excel uses several independently numbered revision namespaces. A workbook
// can bind them to arbitrary prefixes, including inside an extension.
fn history_namespace(uri: &str) -> bool {
    uri.contains("/spreadsheetml/")
        && uri.rsplit('/').next().is_some_and(|last| {
            matches!(
                last.trim_end_matches(|c: char| c.is_ascii_digit()),
                "revision" | "threadedcomments" | "person" | "coauthoring"
            )
        })
}

fn historical(ns: ResolveResult<'_>) -> bool {
    matches!(ns, ResolveResult::Bound(uri) if history_namespace(uri.0))
}

fn history_prefix(ns: &NamespaceResolver, token: &str) -> bool {
    let prefix = token.split(':').next().unwrap_or_default();
    historical(ns.resolve_attribute(QName(&format!("{prefix}:id"))).0)
}

impl<'a> Review<'a> {
    pub(super) fn new(
        tabs: &'a [(String, String)],
        edited: Option<&'a Sheet>,
        sheets: &'a [Sheet],
    ) -> Check<Self> {
        let mut state = Self {
            rows: Vec::new(),
            removed: false,
            size: 0,
            edited,
            names: HashMap::new(),
            defined: HashMap::new(),
            tabs,
            sheets,
            cleared_chart: false,
            masked_prices: false,
        };
        let mut unique = HashSet::new();
        for (_, name) in tabs {
            let value = state.take(name)?;
            if value.trim().is_empty()
                || value.encode_utf16().count() > 31
                || value.contains(['[', ']', '*', '/', ':', '?', '\\'])
                || value.starts_with('\'')
                || value.ends_with('\'')
                || !unique.insert(value.to_uppercase())
            {
                return Err(TAB_NAME);
            }
            state.names.insert(name.to_uppercase(), value);
        }
        Ok(state)
    }

    fn take(&mut self, source: &str) -> Check<String> {
        if source.trim().is_empty() {
            return Ok(source.into());
        }
        self.size += source.len();
        if self.rows.len() >= ROWS || self.size > TEXT {
            return Err(LARGE);
        }
        let value = match self.edited {
            Some(sheet) => sheet
                .get(self.rows.len())
                .and_then(|row| row.first())
                .ok_or(BAD)?
                .clone(),
            None => source.to_owned(),
        };
        self.rows.push(vec![source.to_owned()]);
        Ok(value)
    }

    fn sheet(&self, name: &str) -> Check<&str> {
        self.names
            .get(&name.to_uppercase())
            .map(String::as_str)
            .ok_or(BAD)
    }

    fn formula(&mut self, source: &str) -> Check<String> {
        let upper = source
            .to_ascii_uppercase()
            .replace([' ', '\n', '\r', '\t'], "");
        if [
            "HYPERLINK(",
            "WEBSERVICE(",
            "RTD(",
            "CALL(",
            "REGISTER.ID(",
            "EXEC(",
            "DDE(",
            "IMAGE(",
            "|",
            "[1]",
            "[0]",
        ]
        .iter()
        .any(|s| upper.contains(s))
            || upper.split('[').skip(1).any(|s| {
                s.split_once(']')
                    .is_some_and(|(s, _)| s.parse::<usize>().is_ok())
            })
        {
            self.removed = true;
            return Ok("\"\"".into());
        }
        let mut patch = Patch::new(source);
        let mut rest = source;
        while let Some(c) = rest.chars().next() {
            let start = source.len() - rest.len();
            rest = &rest[c.len_utf8()..];
            if c == '"' || c == '\'' {
                let mut text = String::new();
                loop {
                    let Some((piece, tail)) = rest.split_once(c) else {
                        return Err(BAD);
                    };
                    text.push_str(piece);
                    rest = tail;
                    if let Some(tail) = rest.strip_prefix(c) {
                        text.push(c);
                        rest = tail
                    } else {
                        break;
                    }
                }
                let end = source.len() - rest.len();
                if c == '"' {
                    let new = self.take(&text)?;
                    if text != new {
                        patch.replace(start..end, &format!("\"{}\"", new.replace('"', "\"\"")))?
                    }
                } else if rest.starts_with('!') {
                    let mut renamed = Vec::new();
                    for name in text.split(':') {
                        renamed.push(self.sheet(name)?)
                    }
                    let new = renamed.join(":");
                    if text != new {
                        patch.replace(start..end, &format!("'{}'", new.replace('\'', "''")))?
                    }
                }
            } else if identifier(c) {
                rest = rest.trim_start_matches(identifier);
                let end = source.len() - rest.len();
                let token = &source[start..end];
                if rest.starts_with('!') && !source[..start].ends_with('#') {
                    let new = self.sheet(token)?;
                    if new != token {
                        patch.replace(start..end, &format!("'{}'", new.replace('\'', "''")))?
                    }
                } else if !self.defined.is_empty() && !rest.starts_with('(') {
                    if let Some(new) = self.defined.get(&token.to_uppercase()) {
                        if new != token {
                            patch.replace(start..end, new)?
                        }
                    }
                }
            }
        }
        patch.finish()
    }

    fn omit(
        &mut self,
        t: &BytesStart<'_>,
        name: &str,
        files: &[String],
        ns: &NamespaceResolver,
    ) -> Check<bool> {
        if historical(ns.resolve_element(t.name()).0) {
            self.removed = true;
            return Ok(true);
        }
        let remove = match name {
            "Relationship" => {
                let ty = attr(t, "Type")?.ok_or(BAD)?;
                let target = attr(t, "Target")?.ok_or(BAD)?;
                if attr(t, "TargetMode")?.is_some_and(|s| s != "Internal")
                    || target.contains([':', '\\'])
                    || target.starts_with("//")
                {
                    true
                } else if ty.ends_with("-properties") || ty.ends_with("/calcChain") {
                    return Ok(true);
                } else {
                    !matches!(
                        ty.rsplit('/').next(),
                        Some(
                            "officeDocument"
                                | "worksheet"
                                | "styles"
                                | "sharedStrings"
                                | "theme"
                                | "drawing"
                                | "chart"
                                | "table"
                                | "image"
                        )
                    ) || !files.iter().any(|f| {
                        f.ends_with(target.trim_start_matches("../").trim_start_matches('/'))
                    })
                }
            }
            "Override" => {
                return Ok(!attr(t, "PartName")?
                    .is_some_and(|s| files.iter().any(|f| f == s.trim_start_matches('/'))))
            }
            "Default" => !attr(t, "Extension")?.is_some_and(|s| {
                matches!(
                    s.to_ascii_lowercase().as_str(),
                    "xml" | "rels" | "png" | "jpg" | "jpeg"
                )
            }),
            "Choice" => attr(t, "Requires")?.is_some_and(|s| {
                s.split_whitespace()
                    .any(|prefix| history_prefix(ns, prefix))
            }),
            "fileVersion"
            | "docId"
            | "creationId"
            | "revisionHeaders"
            | "revisionLog"
            | "threadedComments"
            | "personList"
            | "hyperlinks"
            | "legacyDrawing"
            | "legacyDrawingHF"
            | "externalReferences"
            | "externalData"
            | "oleObjects"
            | "controls"
            | "customSheetViews"
            | "customWorkbookViews"
            | "webPublishItems"
            | "webPublishing"
            | "absPath"
            | "hlinkClick"
            | "hlinkHover"
            | "objectPr"
            | "rPh"
            | "phoneticPr"
            | "dataConsolidate"
            | "userInfo"
            | "revisionPtr"
            | "fileSharing"
            | "dataBinding"
            | "customXmlMappings" => true,

            "ext" => {
                attr(t, "uri")?.is_some_and(|v| v.contains("external") || v.contains("person"))
            }
            _ => false,
        };
        self.removed |= remove;
        Ok(remove)
    }

    fn changes<'t>(
        &mut self,
        t: &'t BytesStart<'_>,
        name: &str,
        ns: &NamespaceResolver,
    ) -> Check<Vec<(&'t str, Option<String>)>> {
        let mut changes = Vec::new();
        for a in t.attributes() {
            let a = a.map_err(|_| BAD)?;
            let key = a.key.0;
            let local = a.key.local_name();
            let remove = if a.key.as_namespace_binding().is_some() {
                history_namespace(
                    &a.normalized_value(XmlVersion::Implicit1_0)
                        .map_err(|_| BAD)?,
                )
            } else {
                (a.key.prefix().is_some() && historical(ns.resolve_attribute(a.key).0))
                    || matches!(
                        (name, key),
                        ("definedName" | "table", "comment")
                        // Cell metadata points into the omitted xl/metadata.xml.
                        | ("c", "cm" | "vm")
                    )
            };
            if remove {
                self.removed = true;
                changes.push((key, None));
            } else if matches!(
                local.as_ref(),
                "Ignorable"
                    | "MustUnderstand"
                    | "ProcessContent"
                    | "PreserveAttributes"
                    | "PreserveElements"
            ) {
                let original = a
                    .normalized_value(XmlVersion::Implicit1_0)
                    .map_err(|_| BAD)?;
                let mut removed = false;
                let retained: Vec<_> = original
                    .split_whitespace()
                    .filter(|token| {
                        let drop = history_prefix(ns, token);
                        removed |= drop;
                        !drop
                    })
                    .collect();
                if removed {
                    changes.push((key, (!retained.is_empty()).then(|| retained.join(" "))));
                }
            }
        }
        let review: &[&'static str] = match name {
            "sheet" => {
                let current = attr(t, "name")?.ok_or(BAD)?;
                let renamed = self.sheet(&current)?;
                if renamed != current {
                    changes.push(("name", Some(renamed.to_owned())))
                }
                &[]
            }
            "definedName" => {
                let old = attr(t, "name")?.ok_or(BAD)?;
                if !old.starts_with("_xlnm.") {
                    let value = self.take(&old)?;
                    if old != value {
                        if value.is_empty()
                            || !value.chars().all(identifier)
                            || value.starts_with(|c: char| c.is_ascii_digit())
                        {
                            return Err(RANGE_NAME);
                        }
                        self.defined.insert(old.to_uppercase(), value.clone());
                        changes.push(("name", Some(value)));
                    }
                }
                &["description"]
            }
            "dataValidation" => &["prompt", "promptTitle", "error", "errorTitle"],
            "cfRule" => &["text"],
            "filter" | "customFilter" => &["val"],
            "cNvPr" => &["name", "title", "descr"],
            "tableColumn" => &["name", "totalsRowLabel"],
            "table" => &["name", "displayName"],
            "cellStyle" if attr(t, "builtinId")?.is_none() => &["name"],
            _ => &[],
        };
        for &key in review {
            if let Some(old) = attr(t, key)? {
                let value = self.take(&old)?;
                if old != value {
                    changes.push((key, Some(value)))
                }
            }
        }
        if matches!(name, "workbookPr" | "sheetPr") && attr(t, "codeName")?.is_some() {
            changes.push(("codeName", None));
        }
        if name == "pageSetup" && attr(t, "id")?.is_some() {
            changes.push(("r:id", None))
        }
        if name == "calcPr" && attr(t, "fullCalcOnLoad")?.as_deref() != Some("1") {
            changes.push(("fullCalcOnLoad", Some("1".into())));
        }
        Ok(changes)
    }

    pub(super) fn clean(
        &mut self,
        xml: &str,
        files: &[String],
        sheet: Option<&Sheet>,
    ) -> Check<String> {
        let mut patch = Patch::new(xml);
        let mut prices = prices::Columns::default();
        let mut skip: Option<(usize, String)> = None;
        let mut field = None;
        let mut clean_field = false;
        let mut series = None;
        let mut point = 0;
        let mut text = String::new();
        walk_resolved(xml, "", |path, tag, range, ns| {
            if let Some((start, ignored)) = &skip {
                if matches!(tag, Tag::Close) && path == ignored {
                    patch.replace(*start..range.end, "")?;
                    skip = None;
                }
                return Ok(());
            }
            let name = path.rsplit('/').next().ok_or(BAD)?;
            match tag {
                Tag::Open(t) => {
                    if field.is_some() {
                        return Err(BAD);
                    }
                    match name {
                        "strRef" | "numRef" | "multiLvlStrRef" => series = None,
                        "strCache" | "numCache" | "multiLvlStrCache"
                            if series.is_none() || name == "multiLvlStrCache" =>
                        {
                            self.cleared_chart = true;
                            skip = Some((range.start, path.to_owned()));
                            return Ok(());
                        }
                        "pt" if path.contains("Cache/") => point = number(t, "idx", 0)?,
                        _ => {}
                    }
                    if self.omit(t, name, files, ns)? {
                        skip = Some((range.start, path.to_owned()));
                        return Ok(());
                    }
                    prices.open(path, t, sheet)?;
                    let changes = self.changes(t, name, ns)?;
                    if !changes.is_empty() {
                        let start = opening(t, xml[range.clone()].ends_with("/>"), changes)?;
                        patch.replace(range.clone(), &start)?;
                    }
                    let formula = matches!(
                        name,
                        "f" | "formula"
                            | "formula1"
                            | "formula2"
                            | "definedName"
                            | "calculatedColumnFormula"
                            | "totalsRowFormula"
                    );
                    let caption = matches!(
                        name,
                        "oddHeader"
                            | "evenHeader"
                            | "firstHeader"
                            | "oddFooter"
                            | "evenFooter"
                            | "firstFooter"
                    ) || (matches!(name, "t" | "v")
                        && !path.starts_with("sst/")
                        && !path.starts_with("worksheet/sheetData/"));
                    if caption || formula {
                        field = Some((range.end, formula));
                        clean_field = false;
                        text.clear();
                    }
                }
                Tag::Text(value) if field.is_some() => text.push_str(value),
                Tag::Close => {
                    if let Some((start, formula)) = field.take() {
                        let value = if formula && prices.mask(path, &text) {
                            // Keep the enclosing formula (shared/array attributes
                            // and all), but remove any embedded price constants.
                            self.masked_prices = true;
                            "0".to_owned()
                        } else if formula {
                            if path.ends_with("strRef/f") || path.ends_with("numRef/f") {
                                series = Series::parse(&text, self.tabs);
                            }
                            self.formula(&text)?
                        } else if path.ends_with("Cache/pt/v") {
                            let data = series
                                .as_ref()
                                .and_then(|reference| reference.value(self.sheets, point));
                            let numeric = path.ends_with("numCache/pt/v");
                            match data {
                                Some(v) if !numeric => v.to_owned(),
                                Some(v) if v.parse::<f64>().is_ok_and(f64::is_finite) => {
                                    if v.parse::<f64>() == text.parse::<f64>() {
                                        text.clone()
                                    } else {
                                        v.to_owned()
                                    }
                                }
                                _ => {
                                    self.cleared_chart = true;
                                    String::new()
                                }
                            }
                        } else {
                            self.take(&text)?
                        };
                        if clean_field || value != text {
                            patch.replace(start..range.start, &escaped(&value))?
                        }
                    }
                }
                Tag::Ignored => {
                    if field.is_some() {
                        // Rewrite this field from its decoded text once,
                        // omitting XML comments and processing instructions.
                        clean_field = true;
                    } else {
                        patch.replace(range, "")?;
                    }
                }
                _ => {}
            }
            Ok(())
        })?;
        patch.finish()
    }
}

// Native chart caches repeat worksheet values, including labels. Rewrite
// each point from the reviewed source cell rather than trusting stale XML.
struct Series {
    tab: usize,
    first: (usize, usize),
    last: (usize, usize),
}
impl Series {
    fn parse(formula: &str, tabs: &[(String, String)]) -> Option<Self> {
        let (name, refs) = formula.trim_start_matches('=').rsplit_once('!')?;
        let name = name
            .strip_prefix('\'')
            .and_then(|v| v.strip_suffix('\''))
            .unwrap_or(name)
            .replace("''", "'")
            .to_uppercase();
        let tab = tabs.iter().position(|(_, v)| v.to_uppercase() == name)?;
        let (start, end) = refs.split_once(':').unwrap_or((refs, refs));
        let first = address(start).ok()?;
        let last = address(end).ok()?;
        (first.0 == last.0 || first.1 == last.1).then_some(Self { tab, first, last })
    }
    fn value<'a>(&self, sheets: &'a [Sheet], point: usize) -> Option<&'a str> {
        let (mut r, mut c) = self.first;
        if r == self.last.0 {
            c = c.checked_add(point)?
        } else {
            r = r.checked_add(point)?
        }
        if r > self.last.0 || c > self.last.1 {
            return None;
        }
        let value = sheets.get(self.tab)?.get(r - 1)?.get(c - 1)?;
        (!value.is_empty()).then_some(value)
    }
}
