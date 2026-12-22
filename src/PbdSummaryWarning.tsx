import { ChevronRight, Search } from "lucide-react";
import type { PartResult } from "./pbdSummaryModel";
import type { SummaryIssue } from "./pbdSummaryChecks";

export type InspectSummary = (section: string, issue?: SummaryIssue) => void;

export function PbdSummaryWarning({ part, inspect, edit }: {
  part: PartResult; inspect: InspectSummary; edit?: (id: string) => void;
}) {
  const { id, label, warning, details = [] } = part;
  return <div className="ps-warning ps-check">
    {edit && <button type="button" className="ps-review" onClick={() => edit(id)}>
      {id}. {label}<ChevronRight size={15} />
    </button>}
    <span>{warning}</span>
    {details.length ? <details className="ps-check-details">
      <summary>Деталі перевірки · {details.length}</summary>
      <ol>
        {details.map((row, i) => <li key={i}>
          <strong>{row.unit || "Зведення"} · п. {row.section}, рядок {row.lineNumber}</strong>
          <span>{row.message}</span>
          <blockquote>{row.line}</blockquote>
          <button type="button" className="ps-link" onClick={() => inspect(row.section, row)}>
            <Search size={14} />Показати у перегляді
          </button>
        </li>)}
      </ol>
    </details> : <button type="button" className="ps-link" onClick={() => inspect(id)}>
      <Search size={14} />Показати розділ у перегляді
    </button>}
  </div>;
}
