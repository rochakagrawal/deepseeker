/**
 * A card fence usually puts its JSON on the next line:
 *
 *   ```infographic
 *   {"title":"…"}
 *   ```
 *
 * A model sometimes puts it on the fence line instead:
 *
 *   ```infographic {"title":"…"}
 *
 * Markdown then parses the JSON as the info string and leaves the body empty,
 * which made the card receive an empty value and render nothing. Read both.
 */
export const fenceValue = (value: string, meta?: string | null): string =>
  value && value.trim() ? value : String(meta || "").trim();
