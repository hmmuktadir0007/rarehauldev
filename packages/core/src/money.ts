/**
 * Money — spec §10: money is stored as integer minor units (paisa).
 * NEVER use floating-point arithmetic on money. All functions take and
 * return integer paisa. Parsing a decimal string is done on the string,
 * never via parseFloat.
 */

/** Parse a decimal BDT amount ("1250", "1,250.50", "1250.5") into integer paisa. */
export function toPaisa(input: string | number): number {
  if (typeof input === "number") {
    if (!Number.isFinite(input)) throw new Error("Invalid amount: not a finite number");
    // Numbers only arrive from already-validated internal paths; convert via string.
    return toPaisa(String(input));
  }
  const cleaned = input.trim().replace(/,/g, "").replace(/^(?:Tk|৳)\s*/, "");
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    throw new Error(`Invalid amount: "${input}" (expected e.g. 1250 or 1250.50)`);
  }
  const [whole, frac = ""] = cleaned.split(".");
  const paisa = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  if (!Number.isSafeInteger(paisa)) throw new Error(`Amount out of range: "${input}"`);
  return paisa;
}

/** Format integer paisa as BDT display text. Default: ৳1,250. */
export function formatBDT(paisa: number, style: "symbol" | "code" = "symbol"): string {
  if (!Number.isInteger(paisa)) throw new Error("formatBDT requires integer paisa");
  const negative = paisa < 0;
  const abs = Math.abs(paisa);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const amount = frac === 0 ? grouped : `${grouped}.${String(frac).padStart(2, "0")}`;
  const prefix = style === "symbol" ? "৳" : "Tk ";
  return `${negative ? "-" : ""}${prefix}${amount}`;
}

/** Format paisa with Bengali digits (bn locale strings). */
export function formatBDTBn(paisa: number): string {
  const bn = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];
  return formatBDT(paisa).replace(/\d/g, (d) => bn[Number(d)]);
}

export function addMoney(a: number, b: number): number {
  assertPaisa(a);
  assertPaisa(b);
  return a + b;
}

export function multiplyMoney(paisa: number, quantity: number): number {
  assertPaisa(paisa);
  if (!Number.isInteger(quantity) || quantity < 0) throw new Error("Quantity must be a non-negative integer");
  return paisa * quantity;
}

/** Integer percentage of an amount, rounded half-up to the nearest paisa. */
export function percentOf(paisa: number, percent: number): number {
  assertPaisa(paisa);
  if (!Number.isInteger(percent) || percent < 0 || percent > 100) {
    throw new Error("Percent must be an integer between 0 and 100");
  }
  return Math.floor((paisa * percent + 50) / 100);
}

export function assertPaisa(value: number): void {
  if (!Number.isInteger(value)) throw new Error(`Money must be integer paisa, got ${value}`);
}
