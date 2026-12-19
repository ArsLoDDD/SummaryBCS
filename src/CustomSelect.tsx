import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { useMenuScroll } from "./useMenuScroll";

export interface CustomSelectOption<T extends string = string> {
  value: T;
  label: string;
  disabled?: boolean;
}

interface Props<T extends string> {
  ariaLabel: string;
  value: T | "";
  options: ReadonlyArray<CustomSelectOption<T>>;
  onChange: (value: T) => void;
  placeholder?: string;
  disabled?: boolean;
  portal?: boolean;
}

export default function CustomSelect<T extends string>({
  ariaLabel,
  value,
  options,
  onChange,
  placeholder = "Оберіть",
  disabled = false,
  portal = false,
}: Props<T>) {
  const [open, setOpen] = useState(false);
  const [activeValue, setActiveValue] = useState<T | null>(null);
  const [portalStyle, setPortalStyle] = useState<CSSProperties>({});
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const selectedIndex = options.findIndex((option) => option.value === value);
  const selected = options[selectedIndex];
  const current = !open || activeValue === null ? -1 : options.findIndex((option) => option.value === activeValue && !option.disabled);
  const activeIndex = current >= 0 ? current : selectedIndex >= 0 ? selectedIndex : options.findIndex((option) => !option.disabled);
  const { activeRef, hovered } = useMenuScroll(menuRef, open, activeIndex, options.length, portal ? portalStyle : undefined);

  useEffect(() => {
    if (!open) return;
    function closeOutside(event: MouseEvent) {
      const target = event.target as Node;
      if (!rootRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    }
    document.addEventListener("mousedown", closeOutside);
    return () => document.removeEventListener("mousedown", closeOutside);
  }, [open]);

  const updatePortalPosition = useCallback((event?: Event) => {
    if (event?.target === menuRef.current) return;
    if (!portal || !open || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const viewportWidth = document.documentElement.clientWidth;
    const viewportHeight = document.documentElement.clientHeight;
    const edge = 8;
    const gap = 5;
    const width = Math.min(Math.max(rect.width, 250), Math.max(0, viewportWidth - edge * 2));
    const left = Math.min(Math.max(edge, rect.left), Math.max(edge, viewportWidth - width - edge));
    const availableBelow = viewportHeight - rect.bottom - edge;
    const availableAbove = rect.top - edge;
    const estimatedHeight = Math.min(260, options.length * 42 + 10);
    const placeAbove = availableBelow < Math.min(estimatedHeight, 160) && availableAbove > availableBelow;
    const maxHeight = Math.max(96, Math.min(260, (placeAbove ? availableAbove : availableBelow) - gap));

    setPortalStyle(placeAbove
      ? {
          position: "fixed",
          top: "auto",
          right: "auto",
          bottom: viewportHeight - rect.top + gap,
          left,
          width,
          maxHeight,
        }
      : {
          position: "fixed",
          top: rect.bottom + gap,
          right: "auto",
          bottom: "auto",
          left,
          width,
          maxHeight,
        });
  }, [open, options.length, portal]);

  useLayoutEffect(() => {
    if (!portal || !open) return;
    updatePortalPosition();
    window.addEventListener("resize", updatePortalPosition);
    window.addEventListener("scroll", updatePortalPosition, true);
    return () => {
      window.removeEventListener("resize", updatePortalPosition);
      window.removeEventListener("scroll", updatePortalPosition, true);
    };
  }, [open, portal, updatePortalPosition]);

  function openMenu() {
    if (disabled) return;
    triggerRef.current?.focus({ preventScroll: true });
    setActiveValue(null);
    setOpen(true);
  }

  function choose(option: CustomSelectOption<T>) {
    if (option.disabled) return;
    onChange(option.value);
    setOpen(false);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    if (event.key === "Tab" && open) setOpen(false);
    if (event.key === "Escape") {
      if (!open) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!open) openMenu();
      else if (options[activeIndex]) choose(options[activeIndex]);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        openMenu();
        return;
      }
      const direction = event.key === "ArrowDown" ? 1 : -1;
      for (let step = 1; step <= options.length; step++) {
        const next = (activeIndex + direction * step + options.length) % options.length;
        if (!options[next].disabled) {
          setActiveValue(options[next].value);
          break;
        }
      }
    }
  }

  const menu = open ? (
    <div
      ref={menuRef}
      id={listId}
      className={`custom-select-menu${portal ? " custom-select-menu-portal" : ""}`}
      role="listbox"
      aria-label={ariaLabel}
      style={portal ? portalStyle : undefined}
    >
      {options.map((option, index) => {
        const isSelected = option.value === value;
        const active = index === activeIndex;
        return (
          <button
            type="button"
            key={option.value}
            ref={active ? activeRef : undefined}
            tabIndex={-1}
            role="option"
            aria-selected={isSelected}
            disabled={option.disabled}
            className={`custom-select-option${isSelected ? " selected" : ""}${active ? " active" : ""}`}
            onMouseDown={(event) => event.preventDefault()}
            onMouseMove={() => {
              if (!option.disabled && !active) {
                hovered.current = true;
                setActiveValue(option.value);
              }
            }}
            onClick={() => choose(option)}
          >
            <span>{option.label}</span>
            {isSelected && <Check size={16} aria-hidden="true" />}
          </button>
        );
      })}
    </div>
  ) : null;

  return (
    <div ref={rootRef} className={`custom-select${open ? " open" : ""}`}>
      <button
        ref={triggerRef}
        type="button"
        className="custom-select-trigger"
        title={selected?.label}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        disabled={disabled}
        onClick={() => open ? setOpen(false) : openMenu()}
        onKeyDown={onKeyDown}
      >
        <span className={selected ? "" : "custom-select-placeholder"}>
          {selected?.label ?? placeholder}
        </span>
        <ChevronDown size={17} aria-hidden="true" />
      </button>
      {portal && typeof document !== "undefined" ? createPortal(menu, document.body) : menu}
    </div>
  );
}
