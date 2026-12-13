import type { BcsEditorData } from "./bcsEditorData";
import { groupDisplay, positionFields } from "./documentDirectory";
import { positionExamplePattern } from "./documentPlaceFields";
import { editablePlaceList, fillDocumentText, independentPersonPattern, type FieldText } from "./documentTextFields";

/** Convert older fields only in an editable copy. Keep saved field snapshots
 * and never resolve an ambiguous record by display name. */
export function editableDocumentText(value: FieldText, max: number, data?: BcsEditorData): FieldText {
  const original = value.fill ?? { pattern: value.text };
  const fill = editablePlaceList(original);
  const positionPattern = positionExamplePattern(fill.pattern);
  const pattern = independentPersonPattern(positionPattern);
  if (fill === original && pattern === original.pattern) return value;
  const next = { ...fill, pattern };
  if (positionPattern !== fill.pattern && !fill.coordinates?.trim()) {
    const position = fill.position ?? (fill.crew && groupDisplay(data, fill.crew.id).position);
    if (position) {
      const linked = positionFields(data?.positions.find(({ id }) => id === position.id));
      next.position = position;
      next.coordinates = linked.coordinates;
      next.locality ||= linked.locality;
    }
  }
  try {
    return fillDocumentText(next, max);
  } catch {
    // An old text already at the document limit must still open for editing.
    return value;
  }
}
