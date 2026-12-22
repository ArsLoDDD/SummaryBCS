//! Apply reviewed worksheet edits. One shared string can appear in several
//! unrelated columns. If they were reviewed differently generate separate
//! rich strings, leaving every other cell's storage type and index intact.
use super::{
    copy::{escaped, opening, Patch},
    *,
};

type Key = (usize, usize, usize);

pub(super) struct Apply<'a> {
    original: &'a [Sheet],
    reviewed: &'a [Sheet],
    edits: &'a Edits,
    shared_len: usize,
    owners: HashMap<usize, Key>,
    extra: Vec<(usize, Key)>,
    variants: HashMap<(usize, &'a str), usize>,
}

fn get(sheets: &[Sheet], (s, r, c): Key) -> &str {
    sheets[s]
        .get(r)
        .and_then(|row| row.get(c))
        .map_or("", String::as_str)
}

fn encode(value: &str) -> String {
    escaped(&value.replace("_x", "_x005F_x").replace("_X", "_x005F_X"))
}

impl<'a> Apply<'a> {
    pub(super) fn new(
        original: &'a [Sheet],
        reviewed: &'a [Sheet],
        edits: &'a Edits,
        shared_len: usize,
    ) -> Self {
        Self {
            original,
            reviewed,
            edits,
            shared_len,
            owners: HashMap::new(),
            extra: Vec::new(),
            variants: HashMap::new(),
        }
    }

    fn reference(&mut self, index: usize, key: Key) -> Check<usize> {
        if index >= self.shared_len {
            return Err(BAD);
        }
        let lookup = (index, get(self.reviewed, key));
        if let Some(&target) = self.variants.get(&lookup) {
            return Ok(target);
        }
        let target =
            if let std::collections::hash_map::Entry::Vacant(owner) = self.owners.entry(index) {
                owner.insert(key);
                index
            } else {
                self.extra.push((index, key));
                self.shared_len + self.extra.len() - 1
            };
        self.variants.insert(lookup, target);
        Ok(target)
    }

    fn rich(&self, xml: &str, key: Key) -> Check<String> {
        let before = get(self.original, key);
        let after = get(self.reviewed, key);
        if after == before {
            return Ok(xml.to_string());
        }
        if after.encode_utf16().count() > 32767 {
            return Err(LARGE);
        }
        let mut spans = Vec::new();
        let mut runs = Vec::new();
        let mut current = String::new();
        let mut start = 0;
        let mut open = None;
        walk(xml, "", |path, tag, range| {
            if matches!(path, "is/t" | "is/r/t" | "si/t" | "si/r/t" | "v") {
                match tag {
                    Tag::Open(t) => {
                        start = range.end;
                        open = if path != "v" && attr(t, "space")?.as_deref() != Some("preserve") {
                            Some((
                                range,
                                opening(t, false, vec![("xml:space", Some("preserve".into()))])?,
                            ))
                        } else {
                            None
                        };
                    }
                    Tag::Text(text) => current.push_str(text),
                    Tag::Close => {
                        spans.push((start..range.start, open.take()));
                        runs.push(cell_text(&current)?);
                        current.clear();
                    }
                    _ => {}
                }
            }
            Ok(())
        })?;
        // An _xHHHH_ escape can cross a run boundary. Decode it once and
        // distribute by the old run lengths only in this exceptional case.
        let split_escape = runs.concat() != before;
        if split_escape {
            let mut chars = before.chars();
            let n = runs.len();
            for (i, run) in runs.iter_mut().enumerate() {
                let len = if i + 1 == n {
                    usize::MAX
                } else {
                    run.chars().count()
                };
                *run = chars.by_ref().take(len).collect();
            }
        }
        let result = patch_runs(&runs, self.edits.get(&key).ok_or(WRITE)?).map_err(|_| WRITE)?;
        if result.concat() != after {
            return Err(WRITE);
        }
        let mut patch = Patch::new(xml);
        for ((old, value), (range, open)) in runs.iter().zip(result).zip(spans) {
            if &value != old || (split_escape && !old.is_empty()) {
                if value.trim() != value {
                    if let Some((r, tag)) = open {
                        patch.replace(r, &tag)?
                    }
                }
                patch.replace(range, &encode(&value))?;
            }
        }
        patch.finish()
    }

    pub(super) fn sheet(&mut self, index: usize, xml: &str) -> Check<String> {
        let mut patch = Patch::new(xml);
        let (mut row, mut column) = (0, 0);
        let mut kind = String::new();
        let mut numeric = None;
        let mut value = String::new();
        let mut start = 0;
        let mut seen = false;
        walk(xml, "worksheet", |path, tag, range| {
            match (path, tag) {
                ("worksheet/sheetData/row", Tag::Open(t)) => {
                    row = number(t, "r", row + 1)?;
                    column = 0;
                }
                ("worksheet/sheetData/row/c", Tag::Open(t)) => {
                    column = if let Some(addr) = attr(t, "r")? {
                        address(&addr)?.1
                    } else {
                        column + 1
                    };
                    if row == 0 || column == 0 {
                        return Err(BAD);
                    }
                    kind = attr(t, "t")?.unwrap_or_default();
                    let key = (index, row - 1, column - 1);
                    numeric = if !matches!(kind.as_str(), "s" | "str" | "inlineStr")
                        && self.edits.contains_key(&key)
                    {
                        let prefix = t.name().as_ref().strip_suffix('c').ok_or(BAD)?.to_owned();
                        Some((
                            range,
                            opening(t, false, vec![("t", Some("inlineStr".into()))])?,
                            prefix,
                        ))
                    } else {
                        None
                    };
                    seen = false;
                }
                ("worksheet/sheetData/row/c/is" | "worksheet/sheetData/row/c/v", Tag::Open(_)) => {
                    if seen || (path.ends_with("/is") != (kind == "inlineStr")) {
                        return Err(BAD);
                    }
                    seen = true;
                    start = range.start;
                    value.clear();
                }
                (
                    "worksheet/sheetData/row/c/v"
                    | "worksheet/sheetData/row/c/is/t"
                    | "worksheet/sheetData/row/c/is/r/t",
                    Tag::Text(s),
                ) => value.push_str(s),
                ("worksheet/sheetData/row/c/is" | "worksheet/sheetData/row/c/v", Tag::Close) => {
                    let key = (index, row - 1, column - 1);
                    let before = get(self.original, key);
                    let after = get(self.reviewed, key);
                    let whole = start..range.end;
                    if before.is_empty() {
                        // Includes merged-away values and stale formula caches.
                        if !value.is_empty() {
                            patch.replace(whole, "")?
                        }
                    } else if kind == "s" {
                        let id = value.trim().parse().map_err(|_| BAD)?;
                        let target = self.reference(id, key)?;
                        if target != id {
                            let mut node = Patch::new(&xml[whole.clone()]);
                            let mut inner = 0;
                            walk(&xml[whole.clone()], "v", |_, tag, span| {
                                match tag {
                                    Tag::Open(_) => inner = span.end,
                                    Tag::Close => {
                                        node.replace(inner..span.start, &target.to_string())?
                                    }
                                    _ => {}
                                }
                                Ok(())
                            })?;
                            patch.replace(whole, &node.finish()?)?;
                        }
                    } else if before != after {
                        if matches!(kind.as_str(), "" | "n")
                            && matches!(after, "0" | "0.0" | "0.00")
                        {
                            // Masked money must remain numeric for currency
                            // formats and totals that refer to this cell.
                            let text = self.rich(&xml[whole.clone()], key)?;
                            patch.replace(whole, &text)?;
                        } else if let Some((cell, opening, p)) = numeric.take() {
                            // A replacement such as 00000 must retain every
                            // zero, even in a previously numeric cell.
                            patch.replace(cell, &opening)?;
                            patch.replace(
                                whole,
                                &format!(
                                    "<{p}is><{p}t xml:space=\"preserve\">{}</{p}t></{p}is>",
                                    encode(after)
                                ),
                            )?;
                        } else {
                            let edited = self.rich(&xml[whole.clone()], key)?;
                            patch.replace(whole, &edited)?;
                        }
                    }
                }
                _ => {}
            }
            Ok(())
        })?;
        patch.finish()
    }

    pub(super) fn shared(&self, xml: &str) -> Check<String> {
        let mut patch = Patch::new(xml);
        let mut items = Vec::new();
        let mut start = 0;
        let mut inner = 0;
        walk(xml, "sst", |path, tag, range| {
            match (path, tag) {
                ("sst", Tag::Open(t)) => {
                    // Both counts are optional. Clearing them also accounts
                    // for removed formula and merged-away references.
                    if !self.extra.is_empty() || self.owners.len() < self.shared_len {
                        let tag = opening(
                            t,
                            xml[range.clone()].ends_with("/>"),
                            vec![("count", None), ("uniqueCount", None)],
                        )?;
                        patch.replace(range, &tag)?;
                    }
                }
                ("sst/si", Tag::Open(_)) => {
                    start = range.start;
                    inner = range.end;
                }
                ("sst/si", Tag::Close) => {
                    let item = start..range.end;
                    if let Some(&key) = self.owners.get(&items.len()) {
                        if self.edits.contains_key(&key) {
                            let edited = self.rich(&xml[item.clone()], key)?;
                            patch.replace(item.clone(), &edited)?;
                        }
                    } else {
                        // Excel keeps deleted values in unreferenced slots.
                        patch.replace(inner..range.start, "")?;
                    }
                    items.push(item);
                }
                ("sst", Tag::Close) => {
                    if items.len() != self.shared_len {
                        return Err(BAD);
                    }
                    for &(id, key) in &self.extra {
                        let edited = self.rich(&xml[items[id].clone()], key)?;
                        patch.replace(range.start..range.start, &edited)?;
                    }
                }
                _ => {}
            }
            Ok(())
        })?;
        patch.finish()
    }
}
