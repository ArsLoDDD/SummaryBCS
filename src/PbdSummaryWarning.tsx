import { ChevronRight, Search } from "lucide-react";
import type { PartResult } from "./pbdSummaryModel";
import type { SummaryIssue } from "./pbdSummaryChecks";

export type InspectSummary = (section: string, issue?: SummaryIssue) => void;

export function PbdSummaryWarning({ part, inspect, edit }: {
  part: PartResult; inspect: InspectSummary; edit?: (id: string) => void;
}) {
  const { id, label, warning, details = [] } = part;
  const first = details[0];
  return <div className="ps-warning ps-check">
    <button type="button" className="pbd-show-issue" onClick={() => inspect(first?.section ?? id, first)}>
      <Search size={15} aria-hidden />
      <span>{edit && <strong>{id}. {label}<br /></strong>}{warning}
        <small>{details.length > 1 ? "Показати першу помилку у перегляді" : "Показати у перегляді"}</small>
      </span>
    </button>
    {!!details.length && <details className="ps-check-details" open={details.length <= 4}>
      <summary>Деталі перевірки · {details.length}</summary>
      <ol>
        {details.map((row, i) => <li key={i}>
          <button type="button" className="pbd-show-issue" onClick={() => inspect(row.section, row)}>
            <Search size={14} aria-hidden />
            <span><strong>{row.unit || "Зведення"} · п. {row.section}, рядок {row.lineNumber}</strong><br />
              {row.message}
              <span className="ps-issue-line">{row.line}</span>
            </span>
          </button>
        </li>)}
      </ol>
    </details>}
    {edit && <button type="button" className="ps-link" onClick={() => edit(id)}>
      Редагувати п. {id}<ChevronRight size={15} />
    </button>}
  </div>;
}
