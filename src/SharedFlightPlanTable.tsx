import type { ComponentPropsWithRef, CSSProperties } from "react";
import { FLIGHT_PLAN_HEADERS, FLIGHT_PLAN_WIDTHS, type FlightPlanDocument } from "./flightPlan";
import { Pencil } from "lucide-react";

export function SharedFlightPlanTable({ document, zoom, onEditWeather, viewportProps }: {
  document: FlightPlanDocument;
  zoom: number;
  onEditWeather?: (crewId: string) => void;
  viewportProps?: Pick<ComponentPropsWithRef<"div">, "ref" | "onScroll">;
}) {
  return <div className="crew-register-sheet-viewport flight-plan-viewport" {...viewportProps} tabIndex={0} aria-label="Прокручування плану польотів">
    <table className="crew-register-sheet flight-plan-sheet" style={{ zoom: zoom / 100, width: FLIGHT_PLAN_WIDTHS.reduce((sum, width) => sum + width * 7 + 5, 0) } as CSSProperties} aria-label="План польотів">
      <colgroup>{FLIGHT_PLAN_WIDTHS.map((width, index) => <col key={index} style={{ width: width * 7 + 5 }} />)}</colgroup>
      <thead><tr>{FLIGHT_PLAN_HEADERS.map((header) => <th key={header} scope="col">{header}</th>)}</tr>
        <tr className="crew-register-column-numbers" aria-hidden="true">{FLIGHT_PLAN_HEADERS.map((_, index) => <td key={index}>{index + 1}</td>)}</tr></thead>
      <tbody>{document.rows.map((row) => <tr key={row.crewId}>{row.cells.map((value, index) => <td key={index}><div className={`crew-register-cell ${index === 7 ? "flight-weather-cell" : ""}`}>
        <span>{value || "—"}</span>
        {index === 7 && onEditWeather && <button type="button" className="flight-weather-edit" aria-label={`Змінити погоду: ${row.cells[3]}`} onClick={() => onEditWeather(row.crewId)}><Pencil size={14} />Змінити погоду</button>}
      </div></td>)}</tr>)}</tbody>
    </table>
    {!document.rows.length && <p className="shared-crew-register-empty">Оберіть екіпажі ліворуч. Дані для плану заповнюються у «Дані → Підрозділи → Редагувати».</p>}
  </div>;
}
