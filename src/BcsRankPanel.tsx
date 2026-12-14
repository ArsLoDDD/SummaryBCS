import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { rankTotal, type RankBreakdown, type RankCounts } from "./bcsRanks";
import "./bcsRanks.css";

type Scope = keyof RankBreakdown;
const scopes: Array<[Scope, string]> = [["all", "Усі картки"], ["listed", "За списком"], ["present", "У наявності"]];
type Props = {
  total?: RankBreakdown;
  units?: readonly { id: string; unitName: string; ranks?: RankBreakdown }[];
};

function RankRow({ label, counts }: { label: string; counts: RankCounts }) {
  return <tr>
    <th scope="row">{label}</th>
    <td>{counts.soldiers}</td><td>{counts.sergeants}</td><td>{counts.officers}</td>
    <td className={counts.unknown ? "bcs-rank-unknown" : undefined}>{counts.unknown}</td>
    <td>{rankTotal(counts)}</td>
  </tr>;
}

export default function BcsRankPanel({ total, units }: Props) {
  const [scope, setScope] = useState<Scope>("all");
  if (!total) return null;
  return <details className="bcs-ranks">
    <summary>
      <ChevronDown aria-hidden="true" size={16} />
      <strong>Склад за званнями</strong>
      <span>Усі картки</span>
      <span>Солдати <b>{total.all.soldiers}</b></span>
      <span>Сержанти <b>{total.all.sergeants}</b></span>
      <span>Офіцери <b>{total.all.officers}</b></span>
      {total.all.unknown > 0 && <span className="bcs-rank-unknown">Не визначено <b>{total.all.unknown}</b></span>}
    </summary>
    <div className="bcs-ranks-content">
      {units && <div className="bcs-rank-switch" role="group" aria-label="Показник за званнями">
        {scopes.map(([key, label]) => <button key={key} type="button" aria-pressed={scope === key}
          onClick={() => setScope(key)}>{label}</button>)}
      </div>}
      <div className="bcs-rank-scroll">
        <table aria-label="Чисельність за званнями">
          <thead><tr><th scope="col">{units ? "Підрозділ" : "Показник"}</th>
            {["Солдати", "Сержанти", "Офіцери", "Не визначено", "Усього"].map((name) => <th key={name} scope="col">{name}</th>)}
          </tr></thead>
          <tbody>{units
            ? units.map((unit) => unit.ranks && <RankRow key={unit.id} label={unit.unitName} counts={unit.ranks[scope]} />)
            : scopes.map(([key, label]) => <RankRow key={key} label={label} counts={total[key]} />)}</tbody>
          {units && <tfoot><RankRow label="Усі підрозділи" counts={total[scope]} /></tfoot>}
        </table>
      </div>
      {total.all.unknown > 0 && <p>У колонці «Не визначено» враховані картки з порожнім або нерозпізнаним званням.</p>}
    </div>
  </details>;
}
