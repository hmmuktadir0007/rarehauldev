"use client";
/**
 * New import form (Phase 5, spec §6.2): drag-drop + file picker, XHR
 * upload with a real progress bar, onExisting setting, create-categories
 * toggle, template links. Upload errors show inline with a retry button
 * that re-sends the same file; on success the admin goes to the job page.
 */
import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

export default function ImportUploadForm() {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [onExisting, setOnExisting] = useState("update");
  const [createCategories, setCreateCategories] = useState(true);
  const [progress, setProgress] = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [duplicateNote, setDuplicateNote] = useState<string | null>(null);

  const pickFile = (f: File | undefined | null) => {
    setError(null);
    setDuplicateNote(null);
    if (!f) return;
    const lower = f.name.toLowerCase();
    if (!lower.endsWith(".csv") && !lower.endsWith(".xlsx")) {
      setError("Only CSV (.csv) and Excel (.xlsx) files are accepted.");
      return;
    }
    if (f.size === 0) {
      setError("The file is empty.");
      return;
    }
    if (f.size > 5 * 1024 * 1024) {
      setError(
        `The file is ${(f.size / 1024 / 1024).toFixed(1)} MB — the limit is 5 MB. Split it into smaller files (at most 5,000 rows each) and upload them one at a time.`,
      );
      return;
    }
    setFile(f);
  };

  const upload = () => {
    if (!file || uploading) return;
    setError(null);
    setDuplicateNote(null);
    setUploading(true);
    setProgress(0);
    const form = new FormData();
    form.append("file", file);
    form.append("onExisting", onExisting);
    form.append("createCategories", createCategories ? "true" : "false");
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/admin/imports/upload");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) setProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      setUploading(false);
      try {
        const data = JSON.parse(xhr.responseText);
        if (xhr.status === 201 && data.jobId) {
          if (data.duplicateOfFile) {
            setDuplicateNote("This exact file was already imported once — re-uploading it updates the same products instead of duplicating them.");
          }
          router.push(`/admin/imports/${data.jobId}`);
        } else {
          setError(data.error ?? "Upload failed. Check the file and try again.");
          setProgress(null);
        }
      } catch {
        setError("Upload failed. Check the file and try again.");
        setProgress(null);
      }
    };
    xhr.onerror = () => {
      setUploading(false);
      setProgress(null);
      setError("Network error — the upload did not reach the server. Your file is still selected; try again.");
    };
    xhr.send(form);
  };

  return (
    <div className="max-w-2xl">
      {error && (
        <div role="alert" className="bg-[#D30005]/5 border border-[#D30005] rounded p-3 mt-6 text-sm">
          <p>{error}</p>
          {file && !uploading && (
            <button type="button" onClick={upload} className="btn !py-2 mt-3">Retry upload</button>
          )}
        </div>
      )}
      {duplicateNote && (
        <div role="status" className="bg-[#FFF8EC] border border-[#FFB703] rounded p-3 mt-6 text-sm">{duplicateNote}</div>
      )}

      <div
        role="button"
        tabIndex={0}
        aria-label="Drop a CSV or XLSX file here, or choose a file"
        className={`bg-white border-2 border-dashed rounded-lg p-10 mt-6 text-center cursor-pointer ${dragOver ? "border-[#111] bg-[#F5F5F5]" : "border-[#E5E5E5]"}`}
        onClick={() => inputRef.current?.click()}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") inputRef.current?.click(); }}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => { e.preventDefault(); setDragOver(false); pickFile(e.dataTransfer.files?.[0]); }}
      >
        <p className="font-semibold text-lg">{file ? file.name : "Drop a CSV or XLSX file here"}</p>
        <p className="text-[var(--color-text-muted)] text-sm mt-1">
          {file ? `${(file.size / 1024).toFixed(1)} KB — click to choose a different file` : "or click to choose a file · max 5 MB, max 5,000 rows"}
        </p>
        <input
          ref={inputRef}
          type="file"
          accept=".csv,.xlsx"
          className="hidden"
          onChange={(e) => pickFile(e.target.files?.[0])}
        />
      </div>

      {progress !== null && (
        <div className="mt-4">
          <div className="h-2 bg-[#E5E5E5] rounded-full overflow-hidden" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full bg-[#111] rounded-full" style={{ width: `${progress}%` }} />
          </div>
          <p className="text-sm text-[var(--color-text-muted)] mt-1">Uploading… {progress}%</p>
        </div>
      )}

      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6 space-y-4 text-sm">
        <div>
          <label htmlFor="on-existing" className="font-semibold block">When a product already exists</label>
          <select id="on-existing" value={onExisting} onChange={(e) => setOnExisting(e.target.value)} className="border border-[#E5E5E5] rounded px-3 py-2 bg-white mt-1 w-full max-w-xs">
            <option value="update">Update it with the file&apos;s values</option>
            <option value="skip">Skip it (leave it unchanged)</option>
            <option value="fail">Fail the row (report an error)</option>
          </select>
          <p className="text-[var(--color-text-muted)] mt-1">Products are matched by product_handle, variants by SKU. Re-uploading the same file updates instead of duplicating.</p>
        </div>
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={createCategories} onChange={(e) => setCreateCategories(e.target.checked)} className="mt-0.5" />
          <span>
            <span className="font-semibold">Create missing categories</span>
            <span className="block text-[var(--color-text-muted)]">When a category_path in the file does not exist yet, create it. When off, those rows error instead.</span>
          </span>
        </label>
      </div>

      <div className="flex gap-3 mt-6 items-center flex-wrap">
        <button type="button" disabled={!file || uploading} onClick={upload} className="btn !py-2.5">
          {uploading ? "Uploading…" : "Upload and parse"}
        </button>
        <Link href="/admin/imports" className="btn btn--secondary !py-2.5">Cancel</Link>
      </div>

      <p className="text-sm text-[var(--color-text-muted)] mt-6">
        No template yet?{" "}
        <a href="/api/admin/imports/template?format=csv" className="underline">Download the CSV template</a>
        {" or "}
        <a href="/api/admin/imports/template?format=xlsx" className="underline">the XLSX template</a>
        {" "}(example rows + column guide).
      </p>
    </div>
  );
}
