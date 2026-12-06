/**
 * Money formatting — spec §3A.4. All money is stored as integer minor
 * units (paisa); no floating-point arithmetic on money anywhere.
 * BDT formatting: ৳1,250.00 (grouping, 2 decimals, taka sign first).
 */

/** Format integer paisa as BDT, e.g. 125000 -> "৳1,250.00". */
export function formatMoney(paisa: unknown): string {
  const n = toPaisa(paisa);
  return `৳${formatGrouped(n / 100, 2)}`;
}

/** Same amount without the currency sign: "1,250.00". */
export function formatMoneyWithoutCurrency(paisa: unknown): string {
  return formatGrouped(toPaisa(paisa) / 100, 2);
}

/** With currency code: "৳1,250.00 BDT". */
export function formatMoneyWithCurrency(paisa: unknown): string {
  return `${formatMoney(paisa)} BDT`;
}

/** Without trailing zeros: 125000 -> "৳1,250"; 125050 -> "৳1,250.50". */
export function formatMoneyWithoutTrailingZeros(paisa: unknown): string {
  const n = toPaisa(paisa);
  if (n % 100 === 0) return `৳${formatGrouped(n / 100, 0)}`;
  if (n % 10 === 0) return `৳${formatGrouped(n / 100, 1)}`;
  return formatMoney(paisa);
}

function toPaisa(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n);
}

function formatGrouped(value: number, decimals: number): string {
  return value.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}
