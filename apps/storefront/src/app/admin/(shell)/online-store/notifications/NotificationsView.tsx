"use client";
/**
 * Notification templates (Phase 3A): list templates (key, channel, subject),
 * edit the Liquid body + subject, save, and test-render with sample data.
 * Sending is not connected yet — templates only.
 */
import { useCallback, useEffect, useState } from "react";
import { api, formatDhaka, type NotificationTemplate } from "../theme-lib";
import { Notice } from "../ui-bits";

export default function NotificationsView() {
  const [templates, setTemplates] = useState<NotificationTemplate[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [subject, setSubject] = useState("");
  const [bodyLiquid, setBodyLiquid] = useState("");
  const [saving, setSaving] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [rendered, setRendered] = useState<{ subject: string | null; body: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api<{ templates: NotificationTemplate[] }>("/api/admin/themes/notifications");
      setTemplates(data.templates);
      if (data.templates.length > 0 && !selectedKey) {
        selectTemplate(data.templates[0]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load notification templates.");
      setTemplates([]);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const selectTemplate = (t: NotificationTemplate) => {
    setSelectedKey(t.key);
    setSubject(t.subject ?? "");
    setBodyLiquid(t.bodyLiquid);
    setRendered(null);
    setNotice(null);
    setError(null);
  };

  const selected = templates?.find((t) => t.key === selectedKey) ?? null;
  const dirty = selected ? subject !== (selected.subject ?? "") || bodyLiquid !== selected.bodyLiquid : false;

  const save = async () => {
    if (!selected) return;
    if (!bodyLiquid.trim()) {
      setError("Body Liquid cannot be empty.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api(`/api/admin/themes/notifications/${encodeURIComponent(selected.key)}`, {
        method: "PUT",
        body: JSON.stringify({ bodyLiquid, subject: subject.trim() ? subject : null }),
      });
      setNotice(`Template “${selected.key}” saved.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed.");
    } finally {
      setSaving(false);
    }
  };

  const testRender = async () => {
    if (!selected) return;
    setRendering(true);
    setError(null);
    try {
      const res = await api<{ key: string; channel: string; subject: string | null; body: string }>(
        `/api/admin/themes/notifications/${encodeURIComponent(selected.key)}`,
        { method: "POST", body: JSON.stringify({ scope: {} }) }
      );
      setRendered({ subject: res.subject, body: res.body });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Test render failed.");
    } finally {
      setRendering(false);
    }
  };

  if (loading) {
    return <div className="bg-white border border-[#E5E5E5] rounded-lg p-10 mt-6 text-center" role="status"><p className="font-semibold">Loading templates…</p></div>;
  }

  return (
    <div>
      {notice && <Notice kind="ok">{notice}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}

      {!templates || templates.length === 0 ? (
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-10 mt-6 text-center">
          <p className="font-semibold text-lg">No notification templates</p>
          <p className="text-[var(--color-text-muted)] mt-1">Templates are seeded automatically — try reloading the page.</p>
        </div>
      ) : (
        <div className="grid lg:grid-cols-[320px_1fr] gap-4 mt-6 items-start">
          <div className="bg-white border border-[#E5E5E5] rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[#E5E5E5] text-left text-[var(--color-text-muted)]">
                  <th className="p-3">Template</th>
                  <th className="p-3">Channel</th>
                </tr>
              </thead>
              <tbody>
                {templates.map((t) => (
                  <tr
                    key={t.key}
                    className={`border-b border-[#E5E5E5] last:border-0 cursor-pointer ${selectedKey === t.key ? "bg-[#F5F5F5]" : ""}`}
                    onClick={() => selectTemplate(t)}
                  >
                    <td className="p-3">
                      <span className="font-mono text-xs font-bold">{t.key}</span>
                      <span className="block text-[var(--color-text-muted)] text-xs mt-0.5">{t.subject ?? "No subject"}</span>
                      <span className="block text-[var(--color-text-muted)] text-xs">Updated {formatDhaka(t.updatedAt)}</span>
                    </td>
                    <td className="p-3">{t.channel}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {selected && (
            <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
              <h2 className="font-bold font-mono text-sm">{selected.key}</h2>
              <p className="text-sm text-[var(--color-text-muted)]">Channel: {selected.channel} · Locale: {selected.locale}</p>

              <label className="block text-sm font-semibold mt-4">
                Subject
                <input
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="Subject (Liquid allowed)"
                  className="border border-[#E5E5E5] rounded px-3 py-2 bg-white w-full mt-1 font-normal"
                />
              </label>

              <label className="block text-sm font-semibold mt-4">
                Body (Liquid)
                <textarea
                  value={bodyLiquid}
                  onChange={(e) => setBodyLiquid(e.target.value)}
                  rows={16}
                  spellCheck={false}
                  className="border border-[#E5E5E5] rounded px-3 py-2 bg-white w-full mt-1 font-mono text-sm font-normal whitespace-pre overflow-auto"
                />
              </label>

              <div className="flex gap-3 mt-4 flex-wrap items-center">
                <button type="button" onClick={() => void save()} disabled={!dirty || saving} className="btn !py-2">
                  {saving ? "Saving…" : "Save template"}
                </button>
                <button type="button" onClick={() => void testRender()} disabled={rendering} className="btn btn--secondary !py-2">
                  {rendering ? "Rendering…" : "Test render"}
                </button>
                {dirty && <span className="text-sm text-[var(--color-text-muted)]">Unsaved changes</span>}
              </div>

              {rendered && (
                <div className="mt-5 border-t border-[#E5E5E5] pt-4">
                  <h3 className="font-bold">Test render (sample data)</h3>
                  {rendered.subject !== null && (
                    <p className="text-sm mt-2"><strong>Subject:</strong> {rendered.subject}</p>
                  )}
                  <div className="bg-[#F5F5F5] border border-[#E5E5E5] rounded p-4 mt-2 text-sm whitespace-pre-wrap break-words">
                    {rendered.body}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
