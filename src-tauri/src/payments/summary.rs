//! Summary uses the existing six-column workbook layouts, fonts and print settings.
//! Inline text keeps unselected sections and sample values out of the package.
use super::*;

const SECTIONS: [&str; 4] = ["100", "30", "10", "sanctions"];

pub(super) fn ten_only(report: &PaymentReport) -> bool {
    report.sections == ["10"]
}

pub(super) fn validate(report: &PaymentReport, total: &mut usize) -> Result<(), String> {
    let mut selected = HashSet::new();
    for key in &report.sections {
        if !SECTIONS.contains(&key.as_str()) || !selected.insert(key) {
            return Err("Невідомий або повторний розділ рапорту виплат.".into());
        }
    }
    if report.approvals.len() > 5 {
        return Err("У шаблоні передбачено п’ять погоджень.".into());
    }
    validate_text(&report.petition, total)?;
    validate_text(&report.ten_basis, total)?;
    for entry in &report.approvals {
        for text in [&entry.text, &entry.position, &entry.rank, &entry.full_name] {
            validate_text(text, total)?;
        }
    }
    for person in &report.people {
        if person.included_in_report
            && !person.discipline.is_empty()
            && (person.discipline.trim().is_empty()
                || !person.days.values().any(|status| status == "ПУСТО"))
        {
            return Err("Перевірте реквізити стягнення і дати без виплати.".into());
        }
    }
    Ok(())
}

pub(super) fn clean_part(name: &str) -> Option<&'static str> {
    match name {
        "xl/sharedStrings.xml" => Some(
            r#"<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="0" uniqueCount="0"/>"#,
        ),
        "docProps/core.xml" => Some(
            r#"<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"/>"#,
        ),
        "docProps/app.xml" => Some(
            r#"<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"/>"#,
        ),
        _ => None,
    }
}

fn basis(report: &PaymentReport) -> String {
    let p = &report.parameters;
    let mut orders = Vec::new();
    if !p.corps_order_reference.trim().is_empty() {
        let code = p.corps_unit_code.trim();
        let order = p.corps_order_reference.trim();
        orders.push(if code.is_empty() {
            order.to_string()
        } else {
            format!("Бойове розпорядження командира військової частини {code} {order}")
        });
    }
    if !p.unit_order_reference.trim().is_empty() {
        let label = if orders.is_empty() {
            "Бойовий"
        } else {
            "бойовий"
        };
        orders.push(format!(
            "{label} наказ командира військової частини {} {}",
            report.military_unit,
            p.unit_order_reference.trim()
        ));
    }
    let first = orders.join(", ");
    let mut result = String::new();
    for (i, point) in [first.as_str(), p.basis_second.trim(), p.basis_third.trim()]
        .into_iter()
        .filter(|point| !point.is_empty())
        .enumerate()
    {
        if i == 0 {
            result.push_str("Підстава:");
        }
        result.push_str(&format!("\n{}. {point}", i + 1));
    }
    if !report.petition.trim().is_empty() {
        if !result.is_empty() {
            result.push('\n');
        }
        result.push_str(report.petition.trim());
    }
    result
}

struct Sheet {
    template: BTreeMap<usize, String>,
    data: String,
    merges: Vec<String>,
    last: usize,
}

fn lines(text: &str, width: usize) -> usize {
    text.split('\n')
        .map(|line| line.chars().count().div_ceil(width).max(1))
        .sum()
}

impl Sheet {
    // Copy template styles and heights, but never old shared-string values.
    fn row(&mut self, old: usize, values: &[(&str, &str)], height: usize) -> Result<usize, String> {
        self.last += 1;
        let r = self.last;
        let raw = self
            .template
            .get(&old)
            .ok_or("Відсутній рядок шаблону рапорту.")?;
        let mut row = cleaned_shifted_row(raw, r)?;
        for (col, text) in values {
            row = replace_row_cell(&row, &format!("{col}{r}"), text)?;
        }
        if row.contains(" t=\"s\"") {
            return Err("Непідставлене поле шаблону рапорту.".into());
        }
        if height > 409 {
            return Err("Забагато рядків у клітинці рапорту Excel. Скоротіть запис або розділіть його на абзаци.".into());
        }
        if height != 0 {
            row = replace_xml_attribute(&row, "ht", &height.to_string());
        }
        self.data.push_str(&row);
        Ok(r)
    }

    fn merged(&mut self, old: usize, text: &str, height: usize) -> Result<(), String> {
        let r = self.row(old, &[("A", text)], height)?;
        self.merges.push(format!("A{r}:F{r}"));
        Ok(())
    }

    // Large blocks can exceed Excel's single-row print limit. Keep whole
    // paragraphs together and use additional rows with the same style.
    fn paragraph(&mut self, old: usize, text: &str) -> Result<(), String> {
        if text.is_empty() {
            return self.merged(old, "", 0);
        }
        let mut chunk = String::new();
        let mut count = 0;
        for paragraph in text.split('\n') {
            let size = lines(paragraph, 96);
            if count > 0 && count + size > 25 {
                self.merged(old, &chunk, 16 * count + 6)?;
                chunk.clear();
                count = 0;
            }
            if count > 0 {
                chunk.push('\n');
            }
            chunk.push_str(paragraph);
            count += size;
        }
        self.merged(old, &chunk, 16 * count + 6)
    }

    fn header(&mut self, old: usize, ten: bool) -> Result<(), String> {
        let label = if ten {
            "Період виконання"
        } else {
            "Періоди участі"
        };
        let r = self.row(
            old,
            &[
                ("A", "№\n з/п"),
                ("B", "Військове \nзвання"),
                ("C", "Прізвище, ім'я, по-батькові"),
                ("D", "Ідентифікаційний код"),
                ("E", label),
            ],
            0,
        )?;
        let end = self.row(old + 1, &[("E", "з"), ("F", "до")], 0)?;
        self.merges.push(format!("E{r}:F{r}"));
        for col in ["A", "B", "C", "D"] {
            self.merges.push(format!("{col}{r}:{col}{end}"));
        }
        Ok(())
    }

    fn paid(&mut self, people: &[PersonMonth], code: &str, old: usize) -> Result<(), String> {
        let ten = old == 7;
        self.header(old, code == "30У")?;
        let styles = if ten {
            [21, 21, 21, 22, 23, 23]
        } else {
            [20, 21, 21, 23, 21, 21]
        };
        for (i, line) in report_lines(people, code).iter().enumerate() {
            self.last += 1;
            let count = line
                .starts
                .len()
                .max(lines(&line.rank, 12))
                .max(lines(&line.full_name, 36));
            let line_height = if ten { 17 } else { 14 };
            let height = (line_height * count + 4).clamp(18, 409);
            let raw = report_row(self.last, i + 1, line, styles, true);
            self.data
                .push_str(&replace_xml_attribute(&raw, "ht", &height.to_string()));
        }
        Ok(())
    }

    fn sanctions(&mut self, people: &[PaymentPerson]) -> Result<(), String> {
        self.row(
            14,
            &[
                ("A", "№ з/п"),
                ("B", "Військове звання"),
                ("C", "Прізвище, ім'я, по-батькові"),
                ("D", "Ідентифікаційний код"),
                ("E", "Період виконання"),
                ("F", "Дисциплінарне стягнення, номер та дата наказу"),
            ],
            0,
        )?;
        let sanctioned = people
            .iter()
            .filter(|p| p.included_in_report && !p.discipline.is_empty());
        for (index, person) in sanctioned.enumerate() {
            let dates = person
                .days
                .iter()
                .filter(|(_, status)| *status == "ПУСТО")
                .map(|(s, _)| ReportDate::parse(s))
                .collect::<Result<Vec<_>, _>>()?;
            let periods = contiguous_periods(dates)
                .into_iter()
                .map(|(start, end)| {
                    format!(
                        "з {}\nпо {}",
                        start.format("%d.%m.%Y"),
                        end.format("%d.%m.%Y")
                    )
                })
                .collect::<Vec<_>>()
                .join("\n");
            let height = 15
                * lines(&person.discipline, 15)
                    .max(lines(&person.rank, 12))
                    .max(lines(&person.full_name, 36))
                    .max(periods.lines().count())
                + 6;
            if height > 409 {
                return Err("Запис про стягнення не вміщається у рядок Excel. Перевірте реквізити та періоди.".into());
            }
            self.last += 1;
            let r = self.last;
            self.data
                .push_str(&format!(r#"<row r="{r}" ht="{height}" customHeight="1">"#));
            for (col, value, style) in [
                ("A", &(index + 1).to_string(), 20),
                ("B", &person.rank, 21),
                ("C", &person.full_name, 21),
                ("D", &person.tax_id, 23),
                ("E", &periods, 21),
                ("F", &person.discipline, 21),
            ] {
                self.data.push_str(&inline_cell(col, r, value, style));
            }
            self.data.push_str("</row>");
        }
        self.row(15, &[], 0)?;
        Ok(())
    }

    fn signature_line(&mut self, old: usize, rank: &str, full_name: &str) -> Result<(), String> {
        let name = signer_name(full_name);
        // The name normally spans E:F. For double surnames, make use of
        // the empty space before E without changing the table widths.
        if name.chars().count() > 23 {
            self.last += 1;
            let r = self.last;
            let (rank_style, name_style) = if old == 15 { (30, 34) } else { (37, 41) };
            let rank_cell = inline_cell("A", r, rank, rank_style);
            let name_cell = inline_cell("D", r, &name, name_style);
            self.data.push_str(&format!(
                r#"<row r="{r}" ht="18" customHeight="1">{rank_cell}{name_cell}</row>"#
            ));
            self.merges.push(format!("D{r}:F{r}"));
        } else {
            let r = self.row(old, &[("A", rank), ("E", &name)], 18)?;
            self.merges.push(format!("E{r}:F{r}"));
        }
        Ok(())
    }

    fn signer(&mut self, report: &PaymentReport, old: usize) -> Result<(), String> {
        if lines(&report.signer_position, 99) > 1 {
            self.paragraph(if old == 14 { 9 } else { 21 }, &report.signer_position)?;
        } else {
            self.merged(old, &report.signer_position, 0)?;
        }
        self.signature_line(old + 1, &report.signer_rank, &report.signer_full_name)
    }

    fn approvals(&mut self, entries: &[PaymentApproval]) -> Result<(), String> {
        let empty = PaymentApproval::default();
        let mut next = 25;
        for (index, (start, position, sign)) in [
            (27, 29, 30),
            (35, 37, 38),
            (43, 44, 45),
            (50, 51, 52),
            (57, 58, 60),
        ]
        .into_iter()
        .enumerate()
        {
            let approval = entries.get(index).unwrap_or(&empty);
            let mut text = approval.text.splitn(position - start, '\n');
            for old in next..=sign {
                let mut values = Vec::new();
                if old == sign {
                    self.signature_line(old, &approval.rank, &approval.full_name)?;
                    continue;
                }
                if old == 26 {
                    values.push(("A", "ПОГОДЖЕНО:"));
                }
                if old >= start && old < position {
                    let line = text.next().unwrap_or("");
                    if lines(line, 99) > 1 {
                        self.merged(19, line, 17 * lines(line, 99) + 3)?;
                        continue;
                    }
                    values.push(("A", line));
                }
                if old == position {
                    if lines(&approval.position, 99) > 1 {
                        self.merged(
                            21,
                            &approval.position,
                            17 * lines(&approval.position, 99) + 3,
                        )?;
                        continue;
                    }
                    values.push(("A", approval.position.as_str()));
                }
                let r = self.row(old, &values, 0)?;
                if matches!(old, 25 | 31 | 39 | 46) {
                    self.merges.push(format!("A{r}:B{r}"));
                }
            }
            next = sign + 1;
        }
        self.row(61, &[], 0)?;
        self.last += 2; // 62 and 63 are implicit blank rows in the original.
        self.row(64, &[], 0)?;
        Ok(())
    }
}

pub(super) fn sheet(
    source: &str,
    report: &PaymentReport,
    people: &[PersonMonth],
) -> Result<(String, usize), String> {
    let ten = ten_only(report);
    let selected =
        |code: &str| report.sections.is_empty() || report.sections.iter().any(|s| s == code);
    let present = |code: &str| {
        people
            .iter()
            .any(|p| p.statuses.values().any(|s| s.report_code == code))
    };
    let regular = selected("100") && present("100");
    let subordinate = selected("100") && present("III");
    let thirty = selected("30") && present("30");
    let ten_paid = selected("10") && present("30У");
    let sanctions = selected("sanctions")
        && report
            .people
            .iter()
            .any(|p| p.included_in_report && !p.discipline.is_empty());
    if !(regular || subordinate || thirty || ten_paid || sanctions) {
        return Err("В обраних розділах рапорту немає записів.".into());
    }
    let mut output = Sheet {
        template: sheet_rows(source, if ten { 19 } else { 64 })?
            .into_iter()
            .collect(),
        data: String::new(),
        merges: Vec::new(),
        last: 0,
    };
    let unit = &report.military_unit;
    output.row(
        1,
        &[("D", &format!("Командиру військової частини {unit}"))],
        0,
    )?;
    output.merges.push("D1:F1".to_owned());
    output.row(2, &[], 0)?;
    let p = &report.parameters;
    let month = ukrainian_month_title(&report.month)?.to_lowercase();
    let ten_heading = format!("Відомості щодо додаткової винагороди 10 000 грн військовослужбовців {} військової частини {unit} за {month} року.", p.unit_full_name_genitive);
    let ten_basis = if ten_paid && !report.ten_basis.trim().is_empty() {
        format!("Підстава для 10 000 грн: {}", report.ten_basis.trim())
    } else {
        String::new()
    };
    if ten {
        output.merged(3, "РАПОРТ", 0)?;
        output.row(4, &[], 0)?;
        output.paragraph(5, &ten_heading)?;
        output.row(6, &[], 0)?;
        output.paid(people, "30У", 7)?;
        output.paragraph(9, &ten_basis)?;
        output.merged(10, "", 0)?;
        output.row(13, &[], 0)?;
        output.signer(report, 14)?;
        for old in 16..=19 {
            output.row(old, &[], 0)?;
        }
    } else {
        output.row(3, &[], 0)?;
        output.merged(4, "РАПОРТ", 0)?;
        let text = duty_report_text_rows(&report.month, unit, p, true)?;
        if regular {
            output.paragraph(5, &text[&5])?;
            output.paid(people, "100", 6)?;
        }
        if thirty {
            output.paragraph(9, &text[&9])?;
            output.paid(people, "30", 10)?;
        }
        if ten_paid {
            output.paragraph(9, &ten_heading)?;
            output.paid(people, "30У", 10)?;
            if !ten_basis.is_empty() {
                output.paragraph(12, &ten_basis)?;
            }
        }
        if thirty {
            let grounds = basis(report);
            if !grounds.is_empty() {
                output.paragraph(12, &grounds)?;
            }
        }
        if sanctions {
            output.paragraph(13, &text[&13])?;
            output.sanctions(&report.people)?;
        }
        if subordinate {
            output.paragraph(16, &text[&16])?;
            output.paid(people, "III", 17)?;
        }
        if regular || subordinate {
            for old in 19..=21 {
                if !text[&old].trim().is_empty() {
                    output.paragraph(old, &text[&old])?;
                }
            }
        }
        output.row(22, &[], 0)?;
        output.signer(report, 23)?;
        output.approvals(&report.approvals)?;
    }

    let sheet = replace_element(source, "headerFooter", "")?;
    let sheet = if ten {
        sheet
    } else {
        replace_element(&sheet, "rowBreaks", "")?
    };
    let sheet = replace_empty_element_attribute(&sheet, "selection", "activeCell", "A1")?;
    let sheet = replace_empty_element_attribute(&sheet, "selection", "sqref", "A1")?;
    let sheet = replace_sheet_data(&sheet, output.data)?;
    let sheet = replace_element(&sheet, "mergeCells", &merge_cells(&output.merges))?;
    let r = output.last;
    let sheet = replace_empty_element_attribute(&sheet, "dimension", "ref", &format!("A1:F{r}"))?;
    Ok((sheet, r))
}
