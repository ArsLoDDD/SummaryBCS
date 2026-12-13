import { useRef, useState } from "react";

interface Props {
  value: string;
  label: string;
  validate: (value: string) => string;
  onChange: (value: string) => void;
  onError: (error: string) => void;
}

/** A matching prefix may become a longer valid name. Never publish the collision. */
export default function RosterNameField({ value, label, validate, onChange, onError }: Props) {
  const original = useRef(value);
  const [collision, setCollision] = useState<{ text: string; error: string } | null>(null);
  return <input aria-label={label} value={collision?.text ?? value} aria-invalid={!!collision}
    onFocus={() => { original.current = value; }}
    onChange={(event) => {
      const text = event.target.value;
      const error = validate(text);
      if (error) {
        if (value !== original.current) onChange(original.current);
        setCollision({ text, error });
      } else {
        setCollision(null);
        onChange(text);
      }
    }}
    onKeyDown={(event) => {
      if (event.key === "Enter" && !event.nativeEvent.isComposing) event.currentTarget.blur();
    }}
    onBlur={() => {
      if (collision) { onError(collision.error); setCollision(null); }
    }} />;
}
