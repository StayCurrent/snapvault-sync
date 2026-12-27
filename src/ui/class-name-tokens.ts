/** Split a space-separated class string into individual DOMTokenList-safe tokens. */
export function splitClassTokens(value: string): string[] {
  return value.split(/\s+/).filter(Boolean);
}
