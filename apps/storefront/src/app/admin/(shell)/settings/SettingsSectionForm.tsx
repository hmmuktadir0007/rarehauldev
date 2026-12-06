"use client";
/**
 * Generic settings form (Phase 8, spec §13): renders a field spec as
 * labelled inputs with validation feedback, a saving state, a success
 * confirmation and error display. Field names may be dotted
 * ("socialLinks.facebook") to build nested setting objects. Money
 * fields are entered in taka and converted to integer paisa on submit
 * (money is never a float in storage).
 */
import { useState } from "react";
import { toPaisa } from "@ecommerce/core/money";

export type SettingsField =
  | {
      name: string;
      label: string;
      type: "text" | "email" | "url" | "number" | "textarea" | "checkbox" | "select" | "lines" | "moneyBdt";
      help?: string;
      options?: Array<{ value: string; label: string }>;
      min?: number;
      max?: number;
      step?: number;
    }
  | {
      name: string;
      label: string;
      type: "multicheck";
      help?: string;
      options: Array<{ value: string; label: string }>;
    };

type SaveFn = (input: unknown) => Promise<{ ok: boolean; errors?: string[]; message?: string }>;

function getNested(obj: Record<string, unknown>, path: string): unknown {
  return path.split(".").reduce<unknown>((acc, part) => {
    if (acc && typeof acc === "object") return (acc as Record<string, unknown>)[part];
    return undefined;
  }, obj);
}

function setNested(obj: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split(".");
  let cur: Record<string, unknown> = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const next = cur[parts[i]];
    if (!next || typeof next !== "object") cur[parts[i]] = {};
    cur = cur[parts[i]] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]] = value;
}

export function SettingsSectionForm({
  fields,
  initial,
  save,
  disabled,
  submitLabel = "Save",
}: {
  fields: SettingsField[];
  initial: Record<string, unknown>;
  save: SaveFn;
  disabled?: boolean;
  submitLabel?: string;
}) {
  const [values, setValues] = useState<Record<string, unknown>>(() => {
    const out: Record<string, unknown> = {};
    for (const f of fields) {
      const v = getNested(initial, f.name);
      if (f.type === "lines") out[f.name] = Array.isArray(v) ? (v as string[]).join("\n") : "";
      else if (f.type === "moneyBdt") out[f.name] = typeof v === "number" ? (v / 100).toString() : "";
      else if (f.type === "multicheck") out[f.name] = Array.isArray(v) ? [...v] : [];
      else if (f.type === "checkbox") out[f.name] = Boolean(v);
      else out[f.name] = v ?? "";
    }
    return out;
  });
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function set(name: string, value: unknown) {
    setValues((prev) => ({ ...prev, [name]: value }));
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    setError(null);
    const payload: Record<string, unknown> = {};
    for (const f of fields) {
      const raw = values[f.name];
      if (f.type === "number") {
        const num = raw === "" ? undefined : Number(raw);
        if (raw !== "" && Number.isNaN(num)) {
          setError(`${f.label}: enter a number`);
          setBusy(false);
          return;
        }
        setNested(payload, f.name, num);
      } else if (f.type === "moneyBdt") {
        const text = String(raw ?? "").trim();
        if (text === "") setNested(payload, f.name, 0);
        else {
          try {
            setNested(payload, f.name, toPaisa(text));
          } catch {
            setError(`${f.label}: enter an amount in taka, e.g. 50`);
            setBusy(false);
            return;
          }
        }
      } else if (f.type === "lines") {
        setNested(
          payload,
          f.name,
          String(raw ?? "")
            .split("\n")
            .map((l) => l.trim())
            .filter(Boolean),
        );
      } else {
        setNested(payload, f.name, raw);
      }
    }
    const result = await save(payload);
    setBusy(false);
    if (result.ok) setMessage(result.message ?? "Saved");
    else setError(result.errors?.join(" ") ?? "Save failed.");
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {fields.map((f) => (
        <div key={f.name}>
          <label htmlFor={`sf-${f.name}`} className="block text-sm font-semibold">
            {f.label}
          </label>
          {f.type === "textarea" || f.type === "lines" ? (
            <textarea
              id={`sf-${f.name}`}
              value={String(values[f.name] ?? "")}
              onChange={(e) => set(f.name, e.target.value)}
              disabled={disabled || busy}
              rows={f.type === "lines" ? 4 : 3}
              className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2 bg-white"
            />
          ) : f.type === "checkbox" ? (
            <input
              id={`sf-${f.name}`}
              type="checkbox"
              checked={Boolean(values[f.name])}
              onChange={(e) => set(f.name, e.target.checked)}
              disabled={disabled || busy}
              className="mt-2 h-5 w-5"
            />
          ) : f.type === "select" ? (
            <select
              id={`sf-${f.name}`}
              value={String(values[f.name] ?? "")}
              onChange={(e) => set(f.name, e.target.value)}
              disabled={disabled || busy}
              className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2 bg-white"
            >
              {(f.options ?? []).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          ) : f.type === "multicheck" ? (
            <div className="mt-2 flex flex-wrap gap-4">
              {f.options.map((o) => {
                const selected = (values[f.name] as string[] | undefined) ?? [];
                return (
                  <label key={o.value} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={selected.includes(o.value)}
                      disabled={disabled || busy}
                      onChange={(e) => {
                        const next = e.target.checked
                          ? [...selected, o.value]
                          : selected.filter((v) => v !== o.value);
                        set(f.name, next);
                      }}
                    />
                    {o.label}
                  </label>
                );
              })}
            </div>
          ) : (
            <input
              id={`sf-${f.name}`}
              type={f.type === "moneyBdt" ? "text" : f.type}
              inputMode={f.type === "number" || f.type === "moneyBdt" ? "decimal" : undefined}
              value={String(values[f.name] ?? "")}
              onChange={(e) => set(f.name, e.target.value)}
              disabled={disabled || busy}
              min={f.min}
              max={f.max}
              step={f.step}
              className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2 bg-white"
            />
          )}
          {f.help && <p className="text-sm text-[var(--color-text-muted)] mt-1">{f.help}</p>}
        </div>
      ))}
      {message && (
        <p role="status" className="text-sm text-[#007D48]">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-[#D30005]">
          {error}
        </p>
      )}
      <button type="submit" disabled={disabled || busy} className="btn">
        {busy ? "Saving…" : submitLabel}
      </button>
      {disabled && <p className="text-sm text-[var(--color-text-muted)]">You do not have permission to change settings.</p>}
    </form>
  );
}
