//! Formula cells do not appear as editable values in the preview. Inspect
//! their original column labels before even collecting formula string literals.
use super::*;

fn key(label: &str) -> String {
    label
        .chars()
        .take(161)
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn money(label: &str) -> bool {
    let mut base = label;
    while let Some(stem) = ["грн", "коп", "гривнях", "гривень", "копійок", "uah"]
        .iter()
        .find_map(|unit| base.strip_suffix(unit))
    {
        base = stem.strip_suffix(['у', 'в']).unwrap_or(stem);
    }
    matches!(
        base,
        "ціна"
            | "сума"
            | "загальнасума"
            | "загальнавартість"
            | "вартістьвсього"
            | "сумавсього"
            | "сумапрописом"
            | "сумасловами"
            | "всьогонасуму"
            | "усьогонасуму"
            | "разомнасуму"
    ) || ["вартість", "ціна"].iter().any(|prefix| {
        label.strip_prefix(prefix).is_some_and(|s| {
            ["заодиниц", "за1од", "заод", "одиниці", "за1шт"]
                .iter()
                .any(|u| s.starts_with(u))
        })
    })
}

// A1-style references include digits. Keep reference formulas, including
// absolute addresses and totals, while treating literal values conservatively.
fn contains_literal(expression: &str) -> bool {
    expression.trim() != "0"
        && expression.split('"').enumerate().any(|(i, part)| {
            if i % 2 == 1 {
                return part.contains(|c: char| c.is_ascii_digit());
            }
            part.split(|c: char| !(c.is_alphanumeric() || matches!(c, '$' | '.' | '!')))
                .map(|s| s.rsplit('!').next().unwrap_or_default())
                .any(|s| s.contains(|c: char| c.is_ascii_digit()) && address(s).is_err())
        })
}

#[derive(Default)]
pub(super) struct Columns {
    row: usize,
    column: usize,
    prices: HashSet<usize>,
    table_price: bool,
}

impl Columns {
    pub(super) fn open(
        &mut self,
        path: &str,
        tag: &BytesStart<'_>,
        sheet: Option<&Sheet>,
    ) -> Check<()> {
        match path {
            "worksheet/sheetData/row" => {
                self.row = number(tag, "r", self.row + 1)?;
                self.column = 0;
                if let Some(row) = sheet.and_then(|data| data.get(self.row.checked_sub(1)?)) {
                    let mut heading = false;
                    for (i, cell) in row
                        .iter()
                        .enumerate()
                        .filter(|(_, s)| !s.is_empty() && s.len() <= 480)
                    {
                        let title = key(cell);
                        if money(&title) {
                            if !heading {
                                self.prices.clear();
                                heading = true;
                            }
                            self.prices.insert(i + 1);
                        } else if title == "коп" && self.prices.contains(&i) {
                            self.prices.insert(i + 1);
                        } else if !heading
                            && matches!(
                                title.as_str(),
                                "піб" | "посада" | "заводськийномер" | "назвавійськовогомайна"
                            )
                        {
                            self.prices.clear();
                        }
                    }
                }
            }
            "worksheet/sheetData/row/c" if !self.prices.is_empty() => {
                self.column = match attr(tag, "r")? {
                    Some(addr) => address(&addr)?.1,
                    None => self.column + 1,
                };
            }
            "table/tableColumns/tableColumn" => {
                self.table_price = attr(tag, "name")?.is_some_and(|name| money(&key(&name)));
            }
            _ => {}
        }
        Ok(())
    }

    pub(super) fn mask(&self, path: &str, expression: &str) -> bool {
        let target = match path {
            "worksheet/sheetData/row/c/f" => self.prices.contains(&self.column),
            "table/tableColumns/tableColumn/calculatedColumnFormula"
            | "table/tableColumns/tableColumn/totalsRowFormula" => self.table_price,
            _ => false,
        };
        target && contains_literal(expression)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removes_literal_prices_and_formula_caches_without_changing_references_or_other_columns() {
        let xml = r#"<worksheet><sheetData>
            <row><c t="inlineStr"><is><t>Кількість</t></is></c>
            <c t="inlineStr"><is><t>Вартість за одиницю, грн</t></is></c>
            <c t="inlineStr"><is><t>Сума, грн.</t></is></c></row>
            <row><c><f>2+3</f><v>5</v></c><c s="7"><f>876.54</f><v>876.54</v></c>
            <c s="6"><f>A2*$B$2</f><v>4382.70</v></c></row>
            <row r="4"><c r="B4" s="7"><f>VALUE(&quot;2034.51&quot;)</f></c>
            <c r="C4"><f t="shared" si="3" ref="C4:C5">A4*2034.51</f><v>4069.02</v></c></row>
            <row><c r="C5"><f t="shared" si="3"/><v>6103.53</v></c></row>
            <row><c r="C6"><f>SUM(C2:C5)</f><v>14555.25</v></c></row>
            </sheetData></worksheet>"#;
        let original = [worksheet(xml, &[], &mut Budget::default(), &mut false).unwrap()];
        let mut review = metadata::Review::new(&[], None, &original).unwrap();
        let cleaned = review.clean(xml, &[], Some(&original[0])).unwrap();
        assert!(review.masked_prices);
        assert!(review.rows.is_empty());
        let edits = Edits::new();
        let mut cells = cells::Apply::new(&original, &original, &edits, 0);
        let copy = cells.sheet(0, &cleaned).unwrap();
        assert!(
            copy.contains("<f>2+3</f>")
                && copy.contains("<f>A2*$B$2</f>")
                && copy.contains("<f>SUM(C2:C5)</f>")
        );
        assert!(copy.contains(r#"<c s="7"><f>0</f></c>"#));
        assert!(copy.contains(r#"<f t="shared" si="3" ref="C4:C5">0</f>"#));
        assert!(!copy.contains("876.54") && !copy.contains("2034.51") && !copy.contains("<v>"));
        assert_eq!(
            worksheet(&copy, &[], &mut Budget::default(), &mut false).unwrap(),
            original[0]
        );
    }

    #[test]
    fn protects_the_duplicate_expression_in_table_definitions_only_for_amounts() {
        assert!(!contains_literal("SUM(Sheet1!A1:$A$3)"));
        assert!(contains_literal(r#""USD123""#));
        let xml = r#"<table><tableColumns>
            <tableColumn name="Ціна"><calculatedColumnFormula>255.75</calculatedColumnFormula></tableColumn>
            <tableColumn name="Сума"><totalsRowFormula>A4*511.5</totalsRowFormula></tableColumn>
            <tableColumn name="Кількість"><calculatedColumnFormula>42</calculatedColumnFormula></tableColumn>
            </tableColumns></table>"#;
        let mut review = metadata::Review::new(&[], None, &[]).unwrap();
        let cleaned = review.clean(xml, &[], None).unwrap();
        assert_eq!(cleaned, xml.replace("255.75", "0").replace("A4*511.5", "0"));
    }
}
