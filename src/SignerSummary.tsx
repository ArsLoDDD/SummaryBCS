import "./SignerSummary.css";

export default function SignerSummary({ name, rank, position, primary, configured, onOpenSettings }: {
  name?: string; rank?: string; position?: string; primary: boolean; configured: boolean; onOpenSettings?: () => void;
}) {
  const details = [rank?.trim(), position?.trim()].filter(Boolean).join(" · ");
  const status = primary ? "Основний підписант" : name || details ? "Підписант цього документа"
    : configured ? "Щоб додати основного підписанта, натисніть «З параметрів»" : "Вкажіть основного підписанта в «Дані → Параметри»";
  return <div className="signer-summary">
    <div aria-live="polite">
      <small>{status}</small>
      {name && <strong>{name}</strong>}
      {details && <span>{details}</span>}
    </div>
    {onOpenSettings && <button type="button" className="crew-button" onClick={onOpenSettings}
      aria-label="Відкрити параметри основного підписанта">Налаштування</button>}
  </div>;
}
