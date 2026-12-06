"use client";
/**
 * Theme editor (Phase 3A): visual section editor for a draft theme.
 * Left: section list (drag to reorder) + add picker + per-section settings
 * + global settings. Right: live preview iframe of the draft (saved via
 * PUT files, debounced 500 ms, then the iframe reloads with the preview
 * token). Undo/redo (50 steps, in-memory), autosave every 10 s when dirty.
 *
 * NOTE: PUT /api/admin/themes/[id]/files replaces the theme's whole file
 * set and creates a new version on every save, so the editor always sends
 * the full file set — frequent preview saves create many versions.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  api,
  collectHandles,
  formatDhaka,
  parseAllSectionSchemas,
  parseTemplateJson,
  schemaDefaults,
  sectionUsableOn,
  TEMPLATES,
  type CheckResult,
  type SchemaSetting,
  type SectionSchema,
  type TemplateJson,
  type ThemeDetail,
  type ThemeFiles,
} from "../../theme-lib";
import { CheckResults, Modal, Notice } from "../../ui-bits";

type SaveState = "saved" | "saving" | "unsaved";
type Panel = "sections" | "settings";

interface Snapshot {
  templates: Record<string, TemplateJson>;
  settingsData: Record<string, unknown>;
}

const HISTORY_LIMIT = 50;
const LOCALE_COOKIE = "rarehaul-locale";

/** One setting control, chosen by the schema setting type. */
function SettingControl({
  setting,
  value,
  onChange,
  disabled,
  handles,
  sibling,
}: {
  setting: SchemaSetting;
  value: unknown;
  onChange: (v: unknown) => void;
  disabled?: boolean;
  handles?: string[];
  sibling?: { value: unknown; onChange: (v: unknown) => void };
}) {
  const label = setting.label ?? setting.id ?? setting.type;
  const hint = setting.info ? <span className="block text-xs text-[var(--color-text-muted)] font-normal">{setting.info}</span> : null;
  const id = `setting-${setting.id ?? setting.type}-${label}`;
  const inputCls = "border border-[#E5E5E5] rounded px-3 py-2 bg-white w-full text-sm disabled:opacity-50";

  if (setting.type === "header") {
    return <h4 className="font-bold text-sm mt-4 first:mt-0">{setting.content ?? label}</h4>;
  }
  if (setting.type === "paragraph") {
    return <p className="text-sm text-[var(--color-text-muted)]">{setting.content ?? ""}</p>;
  }
  if (setting.type === "checkbox") {
    return (
      <label htmlFor={id} className="flex items-center gap-2 text-sm py-1">
        <input
          id={id}
          type="checkbox"
          checked={value === true}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span>{label}</span>
        {hint}
      </label>
    );
  }
  if (setting.type === "select" && setting.options) {
    return (
      <label htmlFor={id} className="block text-sm font-semibold mt-3">
        {label}
        <select
          id={id}
          value={typeof value === "string" ? value : String(setting.default ?? "")}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          className={`${inputCls} mt-1`}
        >
          {setting.options.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
        {hint}
      </label>
    );
  }
  if (setting.type === "range") {
    const num = typeof value === "number" ? value : typeof setting.default === "number" ? setting.default : setting.min ?? 0;
    return (
      <label htmlFor={id} className="block text-sm font-semibold mt-3">
        {label}: {num}{setting.unit ?? ""}
        <span className="flex gap-2 items-center mt-1">
          <input
            id={id}
            type="range"
            min={setting.min ?? 0}
            max={setting.max ?? 100}
            step={setting.step ?? 1}
            value={num}
            disabled={disabled}
            onChange={(e) => onChange(Number(e.target.value))}
            className="flex-1"
            aria-label={label}
          />
          <input
            type="number"
            value={num}
            min={setting.min}
            max={setting.max}
            step={setting.step}
            disabled={disabled}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (!Number.isNaN(n)) onChange(n);
            }}
            className="border border-[#E5E5E5] rounded px-2 py-1 bg-white w-20 text-sm font-normal"
            aria-label={`${label} value`}
          />
        </span>
        {hint}
      </label>
    );
  }
  if (setting.type === "color") {
    const hex = typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value) ? value : "#000000";
    return (
      <label htmlFor={id} className="block text-sm font-semibold mt-3">
        {label}
        <span className="flex gap-2 items-center mt-1">
          <input
            id={id}
            type="color"
            value={hex}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
            className="w-10 h-9 p-0 border border-[#E5E5E5] rounded bg-white"
          />
          <input
            type="text"
            value={typeof value === "string" ? value : ""}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
            placeholder="#111111"
            pattern="#[0-9a-fA-F]{6}"
            className={`${inputCls} font-mono`}
            aria-label={`${label} hex value`}
          />
        </span>
        {hint}
      </label>
    );
  }
  if (setting.type === "color_scheme") {
    const scheme = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
    const def = (setting.default && typeof setting.default === "object" ? setting.default : {}) as Record<string, unknown>;
    const keys = ["background", "text", "button", "border"];
    return (
      <fieldset className="mt-3">
        <legend className="text-sm font-semibold">{label}</legend>
        {keys.map((k) => {
          const hex =
            typeof scheme[k] === "string" && /^#[0-9a-fA-F]{6}$/.test(scheme[k] as string)
              ? (scheme[k] as string)
              : typeof def[k] === "string"
                ? (def[k] as string)
                : "#000000";
          return (
            <label key={k} className="flex gap-2 items-center mt-1 text-sm font-normal">
              <span className="w-24 capitalize">{k}</span>
              <input
                type="color"
                value={hex}
                disabled={disabled}
                onChange={(e) => onChange({ ...scheme, [k]: e.target.value })}
                className="w-10 h-9 p-0 border border-[#E5E5E5] rounded bg-white"
                aria-label={`${label} ${k}`}
              />
              <input
                type="text"
                value={typeof scheme[k] === "string" ? (scheme[k] as string) : ""}
                disabled={disabled}
                onChange={(e) => onChange({ ...scheme, [k]: e.target.value })}
                className={`${inputCls} font-mono`}
                aria-label={`${label} ${k} hex value`}
              />
            </label>
          );
        })}
      </fieldset>
    );
  }
  if (setting.type === "image_picker") {
    return (
      <div className="mt-3">
        <label htmlFor={id} className="block text-sm font-semibold">
          {label}
          <input
            id={id}
            type="text"
            value={typeof value === "string" ? value : ""}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
            placeholder="Image URL or product image handle"
            className={`${inputCls} mt-1 font-normal`}
          />
        </label>
        {sibling && (
          <label htmlFor={`${id}-alt`} className="block text-sm font-semibold mt-2">
            Alt text
            <input
              id={`${id}-alt`}
              type="text"
              value={typeof sibling.value === "string" ? sibling.value : ""}
              disabled={disabled}
              onChange={(e) => sibling.onChange(e.target.value)}
              placeholder="Describe the image"
              className={`${inputCls} mt-1 font-normal`}
            />
          </label>
        )}
        {hint}
      </div>
    );
  }
  if (setting.type === "link_list" || setting.type === "product" || setting.type === "collection") {
    return (
      <label htmlFor={id} className="block text-sm font-semibold mt-3">
        {label}
        <input
          id={id}
          type="text"
          value={typeof value === "string" ? value : ""}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          placeholder="handle, e.g. new"
          className={`${inputCls} mt-1 font-normal`}
        />
        <span className="block text-xs text-[var(--color-text-muted)] font-normal mt-1">
          Enter a {setting.type === "link_list" ? "menu" : setting.type} handle
          {handles && handles.length > 0 ? ` — used in this theme: ${handles.join(", ")}` : " (e.g. new, sale, men)"}.
        </span>
        {hint}
      </label>
    );
  }
  if (setting.type === "font_picker") {
    return (
      <label htmlFor={id} className="block text-sm font-semibold mt-3">
        {label}
        <input
          id={id}
          type="text"
          list={`${id}-fonts`}
          value={typeof value === "string" ? value : ""}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          className={`${inputCls} mt-1 font-normal`}
        />
        <datalist id={`${id}-fonts`}>
          {["Inter", "Georgia", "Times New Roman", "Arial", "Helvetica", "system-ui"].map((f) => (
            <option key={f} value={f} />
          ))}
        </datalist>
        {hint}
      </label>
    );
  }
  if (setting.type === "textarea") {
    return (
      <label htmlFor={id} className="block text-sm font-semibold mt-3">
        {label}
        <textarea
          id={id}
          rows={3}
          value={typeof value === "string" ? value : ""}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          className={`${inputCls} mt-1 font-normal`}
        />
        {hint}
      </label>
    );
  }
  // text, url and anything unknown fall back to a plain text input.
  return (
    <label htmlFor={id} className="block text-sm font-semibold mt-3">
      {label}
      <input
        id={id}
        type={setting.type === "url" ? "url" : "text"}
        value={typeof value === "string" ? value : value === undefined || value === null ? "" : String(value)}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className={`${inputCls} mt-1 font-normal`}
      />
      {hint}
    </label>
  );
}

export default function ThemeEditor({ themeId }: { themeId: string }) {
  const [theme, setTheme] = useState<ThemeDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [templates, setTemplates] = useState<Record<string, TemplateJson>>({});
  const [templateErrors, setTemplateErrors] = useState<Record<string, string>>({});
  const [settingsData, setSettingsData] = useState<Record<string, unknown>>({});
  const [settingsSchema, setSettingsSchema] = useState<Array<{ name: string; settings: SchemaSetting[] }>>([]);
  const [sectionSchemas, setSectionSchemas] = useState<Record<string, SectionSchema>>({});
  const [handles, setHandles] = useState<string[]>([]);

  const [currentTemplate, setCurrentTemplate] = useState("index");
  const [panel, setPanel] = useState<Panel>("sections");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showPicker, setShowPicker] = useState(false);

  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [history, setHistory] = useState<Snapshot[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [deviceWidth, setDeviceWidth] = useState(1440);
  const [locale, setLocale] = useState<"en" | "bn">("en");
  const [previewToken, setPreviewToken] = useState<{ token: string; expiresAt: string } | null>(null);
  const [previewNonce, setPreviewNonce] = useState(0);
  const [shareLink, setShareLink] = useState<string | null>(null);

  const [removeToast, setRemoveToast] = useState<{ label: string } | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishCheck, setPublishCheck] = useState<CheckResult | null>(null);
  const [publishBusy, setPublishBusy] = useState(false);
  const [publishSummary, setPublishSummary] = useState("");

  const baseFilesRef = useRef<ThemeFiles>({});
  const templatesRef = useRef(templates);
  const settingsDataRef = useRef(settingsData);
  const dirtyRef = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savingRef = useRef(false);
  const lastPushRef = useRef(0);
  const removeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRemovalRef = useRef<{ templateId: string; sectionId: string; section: TemplateJson["sections"][string]; index: number } | null>(null);
  const dragIdRef = useRef<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  templatesRef.current = templates;
  settingsDataRef.current = settingsData;

  const readOnly = theme?.status === "LIVE";
  const currentDef = TEMPLATES.find((t) => t.id === currentTemplate) ?? TEMPLATES[0];
  const current = templates[currentTemplate];
  const selected = selectedId && current ? current.sections[selectedId] : undefined;
  const selectedSchema = selected ? sectionSchemas[selected.type] : undefined;

  // --- load theme ---------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await api<{ theme: ThemeDetail }>(`/api/admin/themes/${themeId}`);
        if (cancelled) return;
        const t = data.theme;
        setTheme(t);
        baseFilesRef.current = t.files;
        const parsed: Record<string, TemplateJson> = {};
        const errs: Record<string, string> = {};
        for (const def of TEMPLATES) {
          const raw = t.files[def.file];
          if (raw === undefined) {
            parsed[def.id] = { sections: {}, order: [] };
            continue;
          }
          const res = parseTemplateJson(raw);
          if (res.ok) parsed[def.id] = res.template;
          else {
            errs[def.id] = res.error;
            parsed[def.id] = { sections: {}, order: [] };
          }
        }
        setTemplates(parsed);
        setTemplateErrors(errs);
        try {
          setSettingsData(JSON.parse(t.files["config/settings_data.json"] ?? "{}") as Record<string, unknown>);
        } catch {
          setSettingsData({});
        }
        try {
          setSettingsSchema(JSON.parse(t.files["config/settings_schema.json"] ?? "[]") as Array<{ name: string; settings: SchemaSetting[] }>);
        } catch {
          setSettingsSchema([]);
        }
        setSectionSchemas(parseAllSectionSchemas(t.files));
        setHandles(collectHandles(t.files));
        setHistory([{ templates: parsed, settingsData: JSON.parse(t.files["config/settings_data.json"] ?? "{}") as Record<string, unknown> }]);
        setHistoryIndex(0);
        // One preview token per editor session.
        const tok = await api<{ token: string; expiresAt: string }>(`/api/admin/themes/${themeId}/preview-token`, { method: "POST" });
        if (!cancelled) setPreviewToken(tok);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load theme.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [themeId]);

  // --- files assembly + save ----------------------------------------------
  const buildFiles = useCallback((tpls: Record<string, TemplateJson>, settings: Record<string, unknown>): ThemeFiles => {
    const out: ThemeFiles = { ...baseFilesRef.current };
    for (const def of TEMPLATES) {
      if (templateErrors[def.id]) continue; // keep the original bytes of an unparseable template
      const tpl = tpls[def.id];
      if (tpl) out[def.file] = JSON.stringify(tpl, null, 2);
    }
    out["config/settings_data.json"] = JSON.stringify(settings, null, 2);
    return out;
  }, [templateErrors]);

  const doSave = useCallback(async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaveState("saving");
    setError(null);
    try {
      const files = buildFiles(templatesRef.current, settingsDataRef.current);
      const res = await api<{ version: number; summary: string; changedFiles: number }>(
        `/api/admin/themes/${themeId}/files`,
        { method: "PUT", body: JSON.stringify({ files }) }
      );
      baseFilesRef.current = files;
      dirtyRef.current = false;
      setSaveState("saved");
      setPublishSummary(res.summary);
      setPreviewNonce((n) => n + 1); // reload the preview iframe
    } catch (err) {
      setSaveState("unsaved");
      setError(err instanceof Error ? err.message : "Save failed — your changes are still in the editor, not on the server.");
    } finally {
      savingRef.current = false;
    }
  }, [buildFiles, themeId]);

  const scheduleSave = useCallback(() => {
    dirtyRef.current = true;
    setSaveState("unsaved");
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => void doSave(), 500);
  }, [doSave]);

  // Autosave backstop: at least every 10 s while dirty.
  useEffect(() => {
    const id = setInterval(() => {
      if (dirtyRef.current && !savingRef.current) void doSave();
    }, 10_000);
    return () => clearInterval(id);
  }, [doSave]);

  useEffect(() => () => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    if (removeTimerRef.current) clearTimeout(removeTimerRef.current);
  }, []);

  // --- history --------------------------------------------------------------
  const pushHistory = useCallback(() => {
    // Coalesce rapid pushes (e.g. slider drags) into one step.
    if (Date.now() - lastPushRef.current < 800) return;
    lastPushRef.current = Date.now();
    const snap: Snapshot = {
      templates: JSON.parse(JSON.stringify(templatesRef.current)) as Record<string, TemplateJson>,
      settingsData: JSON.parse(JSON.stringify(settingsDataRef.current)) as Record<string, unknown>,
    };
    setHistory((prev) => {
      const base = prev.slice(0, historyIndex + 1);
      const next = [...base, snap];
      return next.length > HISTORY_LIMIT ? next.slice(next.length - HISTORY_LIMIT) : next;
    });
    setHistoryIndex((i) => Math.min(i + 1, HISTORY_LIMIT - 1));
  }, [historyIndex]);

  const restoreSnapshot = useCallback((snap: Snapshot) => {
    setTemplates(JSON.parse(JSON.stringify(snap.templates)) as Record<string, TemplateJson>);
    setSettingsData(JSON.parse(JSON.stringify(snap.settingsData)) as Record<string, unknown>);
    scheduleSave();
  }, [scheduleSave]);

  const undo = useCallback(() => {
    if (historyIndex <= 0) return;
    const idx = historyIndex - 1;
    setHistoryIndex(idx);
    restoreSnapshot(history[idx]);
  }, [history, historyIndex, restoreSnapshot]);

  const redo = useCallback(() => {
    if (historyIndex >= history.length - 1) return;
    const idx = historyIndex + 1;
    setHistoryIndex(idx);
    restoreSnapshot(history[idx]);
  }, [history, historyIndex, restoreSnapshot]);

  // --- mutations ------------------------------------------------------------
  const mutateTemplates = useCallback((fn: (t: Record<string, TemplateJson>) => Record<string, TemplateJson>) => {
    pushHistory();
    setTemplates((prev) => fn(JSON.parse(JSON.stringify(prev)) as Record<string, TemplateJson>));
    scheduleSave();
  }, [pushHistory, scheduleSave]);

  const mutateSettingsData = useCallback((fn: (s: Record<string, unknown>) => Record<string, unknown>) => {
    pushHistory();
    setSettingsData((prev) => fn(JSON.parse(JSON.stringify(prev)) as Record<string, unknown>));
    scheduleSave();
  }, [pushHistory, scheduleSave]);

  const uniqueSectionId = useCallback((type: string, tpl: TemplateJson) => {
    let id = type;
    let n = 2;
    while (tpl.sections[id]) {
      id = `${type}-${n}`;
      n += 1;
    }
    return id;
  }, []);

  const addSection = (type: string) => {
    const schema = sectionSchemas[type];
    if (!schema || !current) return;
    const id = uniqueSectionId(type, current);
    mutateTemplates((tpls) => {
      const tpl = tpls[currentTemplate];
      tpl.sections[id] = { type, settings: schemaDefaults(schema), blocks: {}, block_order: [] };
      tpl.order.push(id);
      return tpls;
    });
    setSelectedId(id);
    setShowPicker(false);
  };

  const duplicateSection = (sectionId: string) => {
    mutateTemplates((tpls) => {
      const tpl = tpls[currentTemplate];
      const src = tpl.sections[sectionId];
      if (!src) return tpls;
      const id = uniqueSectionId(src.type, tpl);
      tpl.sections[id] = JSON.parse(JSON.stringify(src)) as TemplateJson["sections"][string];
      const at = tpl.order.indexOf(sectionId);
      tpl.order.splice(at + 1, 0, id);
      return tpls;
    });
  };

  const removeSection = (sectionId: string) => {
    if (!current) return;
    const section = current.sections[sectionId];
    const index = current.order.indexOf(sectionId);
    pendingRemovalRef.current = { templateId: currentTemplate, sectionId, section, index };
    mutateTemplates((tpls) => {
      const tpl = tpls[currentTemplate];
      delete tpl.sections[sectionId];
      tpl.order = tpl.order.filter((id) => id !== sectionId);
      return tpls;
    });
    if (selectedId === sectionId) setSelectedId(null);
    if (removeTimerRef.current) clearTimeout(removeTimerRef.current);
    setRemoveToast({ label: `Removed “${sectionSchemas[section.type]?.name ?? section.type}”.` });
    removeTimerRef.current = setTimeout(() => {
      setRemoveToast(null);
      pendingRemovalRef.current = null;
    }, 30_000);
  };

  const undoRemove = () => {
    const pending = pendingRemovalRef.current;
    if (!pending) return;
    if (removeTimerRef.current) clearTimeout(removeTimerRef.current);
    setRemoveToast(null);
    pendingRemovalRef.current = null;
    mutateTemplates((tpls) => {
      const tpl = tpls[pending.templateId];
      tpl.sections[pending.sectionId] = pending.section;
      tpl.order.splice(Math.min(pending.index, tpl.order.length), 0, pending.sectionId);
      return tpls;
    });
    setSelectedId(pending.sectionId);
  };

  const toggleDisabled = (sectionId: string) => {
    mutateTemplates((tpls) => {
      const tpl = tpls[currentTemplate];
      const s = tpl.sections[sectionId];
      if (s) s.disabled = s.disabled ? undefined : true;
      return tpls;
    });
  };

  const moveSection = (fromId: string, toId: string) => {
    if (fromId === toId) return;
    mutateTemplates((tpls) => {
      const tpl = tpls[currentTemplate];
      const order = tpl.order.filter((id) => id !== fromId);
      const at = order.indexOf(toId);
      order.splice(at < 0 ? order.length : at, 0, fromId);
      tpl.order = order;
      return tpls;
    });
  };

  const updateSectionSetting = (sectionId: string, key: string, value: unknown) => {
    mutateTemplates((tpls) => {
      const tpl = tpls[currentTemplate];
      const s = tpl.sections[sectionId];
      if (!s) return tpls;
      s.settings = { ...(s.settings ?? {}), [key]: value };
      return tpls;
    });
  };

  // --- publish --------------------------------------------------------------
  const openPublish = async () => {
    setPublishOpen(true);
    setPublishCheck(null);
    setPublishBusy(true);
    try {
      const check = await api<CheckResult>(`/api/admin/themes/${themeId}/validate`, { method: "POST", body: JSON.stringify({}) });
      setPublishCheck(check);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Theme check failed.");
      setPublishOpen(false);
    } finally {
      setPublishBusy(false);
    }
  };

  const doPublish = async () => {
    setPublishBusy(true);
    try {
      const res = await fetch(`/api/admin/themes/${themeId}/publish`, { method: "POST", credentials: "same-origin" });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; check?: CheckResult; error?: string } | null;
      if (res.status === 422 && body?.check) {
        setPublishCheck(body.check);
        return;
      }
      if (!res.ok || !body?.ok) throw new Error(body?.error ?? `Publish failed (${res.status}).`);
      setPublishOpen(false);
      setNotice("Theme published — it is now live on the storefront.");
      setTheme((t) => (t ? { ...t, status: "LIVE" } : t));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Publish failed.");
    } finally {
      setPublishBusy(false);
    }
  };

  const previewUrl = useMemo(() => {
    if (!previewToken) return null;
    const base = currentDef.previewPath ?? "/";
    const sep = base.includes("?") ? "&" : "?";
    return `${base}${sep}preview_theme=${previewToken.token}&pv=${previewNonce}`;
  }, [previewToken, previewNonce, currentDef.previewPath]);

  const setPreviewLocale = (loc: "en" | "bn") => {
    setLocale(loc);
    document.cookie = `${LOCALE_COOKIE}=${loc}; path=/; max-age=31536000`;
    setPreviewNonce((n) => n + 1);
  };

  const pickerGroups = useMemo(() => {
    const groups = new Map<string, SectionSchema[]>();
    for (const schema of Object.values(sectionSchemas)) {
      const list = groups.get(schema.category) ?? [];
      list.push(schema);
      groups.set(schema.category, list);
    }
    return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [sectionSchemas]);

  if (loading) {
    return <div className="bg-white border border-[#E5E5E5] rounded-lg p-10 text-center" role="status"><p className="font-semibold">Loading theme…</p></div>;
  }
  if (!theme) {
    return <div>{error && <Notice kind="error">{error}</Notice>}<p className="mt-4"><Link href="/admin/online-store" className="underline">← Back to themes</Link></p></div>;
  }

  return (
    <div>
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-extrabold">Theme editor — {theme.name}</h1>
          <p className="text-[var(--color-text-muted)] mt-1">
            {theme.status} theme · last updated {formatDhaka(theme.updatedAt)} · by {theme.updatedBy}
          </p>
        </div>
        <div className="flex gap-2 flex-wrap">
          <Link href="/admin/online-store" className="btn btn--secondary !py-2">← Themes</Link>
          <Link href={`/admin/online-store/${themeId}/code`} className="btn btn--secondary !py-2">Edit code</Link>
          <Link href={`/admin/online-store/${themeId}/versions`} className="btn btn--secondary !py-2">Versions</Link>
        </div>
      </div>

      {notice && <Notice kind="ok">{notice}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}

      {readOnly && (
        <Notice kind="warn">
          This theme is <strong>live</strong> — it cannot be edited directly.{" "}
          <Link href="/admin/online-store" className="underline font-semibold">Duplicate it from the theme library</Link> to edit a draft copy.
        </Notice>
      )}

      {/* Toolbar */}
      <div className="bg-white border border-[#E5E5E5] rounded-lg p-3 mt-4 flex items-center gap-2 flex-wrap text-sm">
        <button type="button" onClick={undo} disabled={historyIndex <= 0 || readOnly} className="btn btn--secondary !py-1.5 !px-3 disabled:opacity-40">↩ Undo</button>
        <button type="button" onClick={redo} disabled={historyIndex >= history.length - 1 || readOnly} className="btn btn--secondary !py-1.5 !px-3 disabled:opacity-40">↪ Redo</button>
        <span className="text-[var(--color-text-muted)]">History: {historyIndex + 1}/{history.length} steps (max 50)</span>
        <span className="ml-2 font-semibold" role="status">
          {saveState === "saving" ? "Saving…" : saveState === "unsaved" ? "Unsaved changes" : "Saved"}
        </span>
        <button type="button" onClick={() => void doSave()} disabled={readOnly || saveState === "saving"} className="btn btn--secondary !py-1.5 !px-3">Save now</button>
        <button
          type="button"
          onClick={() => {
            if (!previewToken) return;
            const url = `${window.location.origin}/?preview_theme=${previewToken.token}`;
            setShareLink(url);
            void navigator.clipboard?.writeText(url).catch(() => undefined);
          }}
          disabled={!previewToken}
          className="btn btn--secondary !py-1.5 !px-3"
        >
          Copy preview link
        </button>
        <button type="button" onClick={() => void openPublish()} disabled={readOnly} className="btn !py-1.5 !px-4 ml-auto">Publish…</button>
      </div>
      {shareLink && (
        <div role="status" className="bg-white border border-[#E5E5E5] rounded-lg p-3 mt-3 text-sm">
          <p className="font-semibold">Shareable preview link (copied to clipboard)</p>
          <p className="font-mono text-xs break-all mt-1">{shareLink}</p>
          <p className="text-[var(--color-text-muted)] mt-1">Expires {previewToken ? formatDhaka(previewToken.expiresAt) : "—"} (Asia/Dhaka). Anyone with the link sees this draft.</p>
        </div>
      )}
      {removeToast && (
        <div role="status" className="bg-[#FFF8EC] border border-[#FFB703] rounded p-3 mt-3 text-sm flex gap-4 items-center">
          <span className="flex-1">{removeToast.label} You have 30 seconds to undo.</span>
          <button type="button" onClick={undoRemove} className="underline font-semibold">Undo</button>
          <button type="button" onClick={() => { if (removeTimerRef.current) clearTimeout(removeTimerRef.current); setRemoveToast(null); pendingRemovalRef.current = null; }} aria-label="Dismiss" className="font-bold">×</button>
        </div>
      )}

      {/* Template switcher */}
      <div className="flex gap-2 mt-4 flex-wrap" role="tablist" aria-label="Template">
        {TEMPLATES.map((def) => (
          <button
            key={def.id}
            type="button"
            role="tab"
            aria-selected={currentTemplate === def.id}
            onClick={() => {
              setCurrentTemplate(def.id);
              setSelectedId(null);
              setShowPicker(false);
              setPanel("sections");
            }}
            className={`px-4 py-2 rounded-full border text-sm font-semibold ${currentTemplate === def.id ? "bg-[#111] text-white border-[#111]" : "bg-white border-[#E5E5E5]"}`}
          >
            {def.label}
          </button>
        ))}
      </div>
      {templateErrors[currentTemplate] && (
        <Notice kind="error">Template “{currentDef.label}” could not be parsed ({templateErrors[currentTemplate]}). It is left unchanged on save — fix it in the code editor.</Notice>
      )}

      <div className="grid lg:grid-cols-[380px_1fr] gap-4 mt-4 items-start">
        {/* Left panel */}
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-4">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setPanel("sections")}
              className={`flex-1 py-2 rounded font-semibold text-sm border ${panel === "sections" ? "bg-[#111] text-white border-[#111]" : "border-[#E5E5E5]"}`}
            >
              Sections
            </button>
            <button
              type="button"
              onClick={() => setPanel("settings")}
              className={`flex-1 py-2 rounded font-semibold text-sm border ${panel === "settings" ? "bg-[#111] text-white border-[#111]" : "border-[#E5E5E5]"}`}
            >
              Theme settings
            </button>
          </div>

          {panel === "sections" && (
            <div className="mt-4">
              {!current || current.order.length === 0 ? (
                <div className="text-center py-8">
                  <p className="font-semibold">Start with a section</p>
                  <p className="text-sm text-[var(--color-text-muted)] mt-1">This template has no sections yet.</p>
                  <button type="button" disabled={readOnly} onClick={() => setShowPicker(true)} className="btn mt-4 !py-2">Add your first section</button>
                </div>
              ) : (
                <ul className="space-y-2">
                  {current.order.map((sectionId) => {
                    const section = current.sections[sectionId];
                    if (!section) return null;
                    const schema = sectionSchemas[section.type];
                    const isSelected = selectedId === sectionId;
                    return (
                      <li
                        key={sectionId}
                        draggable={!readOnly}
                        onDragStart={() => {
                          dragIdRef.current = sectionId;
                        }}
                        onDragOver={(e) => {
                          e.preventDefault();
                          setDropTarget(sectionId);
                        }}
                        onDragLeave={() => setDropTarget((t) => (t === sectionId ? null : t))}
                        onDrop={(e) => {
                          e.preventDefault();
                          const from = dragIdRef.current;
                          dragIdRef.current = null;
                          setDropTarget(null);
                          if (from) moveSection(from, sectionId);
                        }}
                        className={`border rounded-lg p-3 cursor-pointer ${dropTarget === sectionId ? "border-[#111] border-2" : "border-[#E5E5E5]"} ${isSelected ? "bg-[#F5F5F5] ring-1 ring-[#111]" : "bg-white"} ${section.disabled ? "opacity-60" : ""}`}
                        onClick={() => setSelectedId(sectionId)}
                      >
                        <div className="flex items-center gap-2">
                          <span className="text-[var(--color-text-muted)] cursor-grab" title="Drag to reorder" aria-hidden>⠿</span>
                          <span className="font-semibold text-sm flex-1">{schema?.name ?? section.type}</span>
                          {section.disabled && <span className="text-xs font-bold text-[var(--color-text-muted)]">HIDDEN</span>}
                          <button
                            type="button"
                            disabled={readOnly}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleDisabled(sectionId);
                            }}
                            className="text-xs underline"
                            title={section.disabled ? "Show section" : "Hide section"}
                          >
                            {section.disabled ? "Show" : "Hide"}
                          </button>
                          <button
                            type="button"
                            disabled={readOnly}
                            onClick={(e) => {
                              e.stopPropagation();
                              duplicateSection(sectionId);
                            }}
                            className="text-xs underline"
                          >
                            Duplicate
                          </button>
                          <button
                            type="button"
                            disabled={readOnly}
                            onClick={(e) => {
                              e.stopPropagation();
                              removeSection(sectionId);
                            }}
                            className="text-xs underline text-[#D30005]"
                          >
                            Remove
                          </button>
                        </div>
                        <p className="text-xs text-[var(--color-text-muted)] mt-1 font-mono">{section.type} · id {sectionId}</p>
                      </li>
                    );
                  })}
                </ul>
              )}

              {!showPicker && current && current.order.length > 0 && (
                <button type="button" disabled={readOnly} onClick={() => setShowPicker(true)} className="btn btn--secondary w-full mt-3 !py-2">
                  + Add section
                </button>
              )}

              {showPicker && (
                <div className="mt-4 border-t border-[#E5E5E5] pt-3">
                  <div className="flex justify-between items-center">
                    <h3 className="font-bold text-sm">Add a section</h3>
                    <button type="button" onClick={() => setShowPicker(false)} className="text-sm underline">Close</button>
                  </div>
                  {pickerGroups.map(([category, schemas]) => (
                    <div key={category} className="mt-3">
                      <h4 className="text-xs font-bold uppercase tracking-wide text-[var(--color-text-muted)]">{category}</h4>
                      <ul className="mt-1 space-y-1">
                        {schemas.map((schema) => {
                          const usable = sectionUsableOn(schema, currentTemplate);
                          return (
                            <li key={schema.type}>
                              <button
                                type="button"
                                disabled={!usable || readOnly}
                                onClick={() => addSection(schema.type)}
                                className="w-full text-left px-3 py-2 rounded border border-[#E5E5E5] text-sm hover:bg-[#F5F5F5] disabled:opacity-50 disabled:cursor-not-allowed"
                              >
                                <span className="font-semibold">{schema.name}</span>
                                {!usable && <span className="block text-xs text-[var(--color-text-muted)]">Not available on the {currentDef.label} template</span>}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ))}
                  {pickerGroups.length === 0 && <p className="text-sm text-[var(--color-text-muted)] mt-2">No sections found in this theme.</p>}
                </div>
              )}

              {/* Selected section settings */}
              {selected && selectedSchema && (
                <div className="mt-5 border-t border-[#E5E5E5] pt-4">
                  <h3 className="font-bold">{selectedSchema.name} settings</h3>
                  {selectedSchema.settings.length === 0 && (
                    <p className="text-sm text-[var(--color-text-muted)] mt-2">This section has no editable settings.</p>
                  )}
                  {selectedSchema.settings.map((s) => (
                    <SettingControl
                      key={s.id ?? s.type + (s.content ?? "")}
                      setting={s}
                      value={selected.settings?.[s.id ?? ""] ?? s.default}
                      disabled={readOnly}
                      handles={handles}
                      sibling={
                        s.type === "image_picker" && s.id
                          ? {
                              value: selected.settings?.[`${s.id}_alt`],
                              onChange: (v) => updateSectionSetting(selectedId!, `${s.id}_alt`, v),
                            }
                          : undefined
                      }
                      onChange={(v) => {
                        if (s.id) updateSectionSetting(selectedId!, s.id, v);
                      }}
                    />
                  ))}
                </div>
              )}
              {selected && !selectedSchema && (
                <div className="mt-5 border-t border-[#E5E5E5] pt-4">
                  <p className="text-sm text-[var(--color-text-muted)]">No schema found for section type “{selected.type}” — edit it in the code editor.</p>
                </div>
              )}
            </div>
          )}

          {panel === "settings" && (
            <div className="mt-4">
              <p className="text-sm text-[var(--color-text-muted)]">Global theme settings (colours, typography, layout). Saved to config/settings_data.json.</p>
              {settingsSchema.length === 0 && (
                <p className="text-sm text-[var(--color-text-muted)] mt-2">No settings schema found — edit config/settings_schema.json in the code editor.</p>
              )}
              {settingsSchema.map((group) => (
                <div key={group.name} className="mt-4">
                  <h3 className="font-bold text-sm">{group.name}</h3>
                  {group.settings.map((s) => (
                    <SettingControl
                      key={s.id ?? s.type + (s.content ?? "")}
                      setting={s}
                      value={settingsData[s.id ?? ""] ?? s.default}
                      disabled={readOnly}
                      handles={handles}
                      sibling={
                        s.type === "image_picker" && s.id
                          ? {
                              value: settingsData[`${s.id}_alt`],
                              onChange: (v) => mutateSettingsData((prev) => ({ ...prev, [`${s.id}_alt`]: v })),
                            }
                          : undefined
                      }
                      onChange={(v) => {
                        if (s.id) mutateSettingsData((prev) => ({ ...prev, [s.id!]: v }));
                      }}
                    />
                  ))}
                </div>
              ))}
              <p className="text-xs text-[var(--color-text-muted)] mt-4">
                Settings in settings_data.json that have no schema entry (e.g. hero slides) are kept as-is and can be edited in the code editor.
              </p>
            </div>
          )}
        </div>

        {/* Right: live preview */}
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-4 lg:sticky lg:top-20">
          <div className="flex items-center gap-2 flex-wrap text-sm">
            <span className="font-bold">Preview</span>
            <span className="text-[var(--color-text-muted)]">— {currentDef.label} template</span>
            {[360, 768, 1440].map((w) => (
              <button
                key={w}
                type="button"
                onClick={() => setDeviceWidth(w)}
                className={`px-3 py-1 rounded-full border font-semibold ${deviceWidth === w ? "bg-[#111] text-white border-[#111]" : "border-[#E5E5E5]"}`}
                aria-pressed={deviceWidth === w}
              >
                {w}px
              </button>
            ))}
            <span className="ml-auto flex gap-1 items-center">
              <span className="text-[var(--color-text-muted)] mr-1">Language:</span>
              {(["en", "bn"] as const).map((loc) => (
                <button
                  key={loc}
                  type="button"
                  onClick={() => setPreviewLocale(loc)}
                  className={`px-3 py-1 rounded-full border font-semibold ${locale === loc ? "bg-[#111] text-white border-[#111]" : "border-[#E5E5E5]"}`}
                  aria-pressed={locale === loc}
                >
                  {loc === "en" ? "EN" : "বাংলা"}
                </button>
              ))}
            </span>
          </div>
          <p className="text-xs text-[var(--color-text-muted)] mt-2">
            Language follows the storefront locale cookie — the buttons above set it and reload the preview.
            {currentDef.previewPath === null && (
              <> The {currentDef.label} template has no draft preview page yet, so the preview shows the home page; the template is still saved to the draft.</>
            )}
          </p>
          <div className="mt-3 overflow-x-auto border border-[#E5E5E5] rounded-lg bg-[#F5F5F5] p-2">
            {previewUrl ? (
              <iframe
                key={`${deviceWidth}-${locale}`}
                title={`Draft preview — ${currentDef.label}`}
                src={previewUrl}
                style={{ width: deviceWidth, maxWidth: "100%", height: 640 }}
                className="bg-white mx-auto block border border-[#E5E5E5]"
                sandbox="allow-scripts allow-same-origin allow-forms"
              />
            ) : (
              <p className="text-sm text-[var(--color-text-muted)] p-6 text-center" role="status">Creating a preview link…</p>
            )}
          </div>
          <p className="text-xs text-[var(--color-text-muted)] mt-2">Preview updates about a second after a change (500 ms debounced save, then the frame reloads).</p>
        </div>
      </div>

      {/* Publish dialog */}
      {publishOpen && (
        <Modal title={`Publish “${theme.name}”?`} onClose={() => setPublishOpen(false)} wide>
          {publishBusy && !publishCheck ? (
            <p className="text-sm text-[var(--color-text-muted)] mt-2" role="status">Running the theme check…</p>
          ) : publishCheck ? (
            <>
              <CheckResults check={publishCheck} />
              {publishCheck.ok ? (
                <div className="text-sm mt-3 space-y-2">
                  <p>The theme check passed. Publishing makes this the <strong>live theme</strong> — shoppers see it immediately and the current live theme becomes a draft.</p>
                  {publishSummary && <p className="text-[var(--color-text-muted)] break-words"><strong>Latest draft change:</strong> {publishSummary}</p>}
                </div>
              ) : (
                <p className="text-sm text-[#D30005] mt-3">Fix the errors above before publishing — nothing has gone live.</p>
              )}
              <div className="flex gap-3 mt-5 justify-end">
                <button type="button" onClick={() => setPublishOpen(false)} className="btn btn--secondary">Cancel</button>
                {publishCheck.ok && (
                  <button type="button" disabled={publishBusy} onClick={() => void doPublish()} className="btn">
                    {publishBusy ? "Publishing…" : "Publish now"}
                  </button>
                )}
              </div>
            </>
          ) : null}
        </Modal>
      )}
    </div>
  );
}
