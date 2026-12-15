/** Fields show and edit values to this many decimals. */
export const fieldDecimals = 3;

const rounded = (value: number) => Number(value.toFixed(fieldDecimals));

/**
 * What a number field should save when it commits `next` over the stored `value`: the
 * new number, or null when there's nothing to save. A field only ever shows the
 * rounded value, so committing that unchanged (tabbing through, a blur) is no edit;
 * an empty or invalid entry is no edit either, and the field goes back to the value.
 * Over a mixed (null) value, any number is an edit.
 */
export function committedValue(next: number | null, value: number | null): number | null {
  if (next === null || !Number.isFinite(next)) return null;
  if (value === null) return next;
  return Math.abs(next - rounded(value)) < 1e-9 ? null : next;
}
