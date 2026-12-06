"use client";
/**
 * Batch image upload (Phase 5, spec §6.2): drag-drop + file picker for
 * many images, XHR upload with a real progress bar. Per-file validation
 * feedback comes back with the response (non-image / oversize files are
 * rejected with a reason, the rest continue); on success the admin goes
 * to the job page for the match preview and confirm step.
 */
import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

interface RejectedFile {
  name: string;
  reason: string;
}

export default function ImageBatchForm() {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rejected, setRejected] = useState<RejectedFile[]>([]);
  const [jobId, setJobId] = useState<string | null>(null);

  const addFiles = (list: FileList | File[] | undefined | null) => {
    if (!list) return;
    setError(null);
    setRejected([]);
    setJobId(null);
    const next = [...files];
    for (const f of Array.from(list)) {
      if (next.some((x) => x.name === f.name && x.size === f.size)) continue;
      if (next.length >= 50) {
        setError("At most 50 images per batch. Split the upload into smaller batches.");
        break;
      }
      next.push(f);
    }
    setFiles(next);
  };

  const upload = () => {
    if (files.length === 0 || uploading) return;
    setError(null);
    setRejected([]);
    setUploading(true);
    setProgress(0);
    const form = new FormData();
    for (const f of files) form.append("files", f);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/admin/imports/images");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) setProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      setUploading(false);
      try {
        const data = JSON.parse(xhr.responseText);
        if (xhr.status === 201 && data.jobId) {
          setJobId(data.jobId);
          setRejected(data.rejected ?? []);
          setProgress(100);
          if ((data.rejected ?? []).length === 0) {
            router.push(`/admin/imports/${data.jobId}`);
          }
        } else {
          setError(data.error ?? "Upload failed. Check the files and try again.");
          setProgress(null);
        }
      } catch {
        setError("Upload failed. Check the files and try again.");
        setProgress(null);
      }
    };
    xhr.onerror = () => {
      setUploading(false);
      setProgress(null);
      setError("Network error — the upload did not reach the server. Your files are still selected; try again.");
    };
    xhr.send(form);
  };

  return (
    <div className="max-w-2xl">
      {error && (
        <div role="alert" className="bg-[#D30005]/5 border border-[#D30005] rounded p-3 mt-6 text-sm">
          <p>{error}</p>
          {files.length > 0 && !uploading && (
            <button type="button" onClick={upload} className="btn !py-2 mt-3">Retry upload</button>
          )}
        </div>
      )}
      {jobId && (
        <div role="status" className="bg-[#007D48]/5 border border-[#007D48] rounded p-3 mt-6 text-sm">
          <p>Images uploaded — matching started.</p>
          <Link href={`/admin/imports/${jobId}`} className="underline font-semibold">View the match preview →</Link>
        </div>
      )}
      {rejected.length > 0 && (
        <div role="alert" className="bg-[#FFF8EC] border border-[#FFB703] rounded p-3 mt-6 text-sm">
          <p className="font-semibold">{rejected.length} file{rejected.length === 1 ? "" : "s"} rejected — the rest continued:</p>
          <ul className="mt-2 space-y-1">
            {rejected.map((r) => (
              <li key={r.name}><span className="font-semibold">{r.name}</span> — {r.reason}</li>
            ))}
          </ul>
        </div>
      )}

      <div
        role="button"
        tabIndex={0}
        aria-label="Drop images here, or choose files"
        className={`bg-white border-2 border-dashed rounded-lg p-10 mt-6 text-center cursor-pointer ${dragOver ? "border-[#111] bg-[#F5F5F5]" : "border-[#E5E5E5]"}`}
        onClick={() => inputRef.current?.click()}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") inputRef.current?.click(); }}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => { e.preventDefault(); setDragOver(false); addFiles(e.dataTransfer.files); }}
      >
        <p className="font-semibold text-lg">
          {files.length > 0 ? `${files.length} image${files.length === 1 ? "" : "s"} selected` : "Drop images here"}
        </p>
        <p className="text-[var(--color-text-muted)] text-sm mt-1">or click to choose files · at most 50 per batch, 10 MB per image</p>
        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => addFiles(e.target.files)}
        />
      </div>

      {files.length > 0 && (
        <ul className="bg-white border border-[#E5E5E5] rounded-lg mt-4 divide-y divide-[#E5E5E5] text-sm max-h-64 overflow-y-auto">
          {files.map((f) => (
            <li key={`${f.name}-${f.size}`} className="p-3 flex justify-between gap-3">
              <span className="font-semibold break-all">{f.name}</span>
              <span className="text-[var(--color-text-muted)] whitespace-nowrap">{(f.size / 1024).toFixed(0)} KB</span>
            </li>
          ))}
        </ul>
      )}

      {progress !== null && (
        <div className="mt-4">
          <div className="h-2 bg-[#E5E5E5] rounded-full overflow-hidden" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full bg-[#111] rounded-full" style={{ width: `${progress}%` }} />
          </div>
          <p className="text-sm text-[var(--color-text-muted)] mt-1">Uploading… {progress}%</p>
        </div>
      )}

      <div className="flex gap-3 mt-6 items-center flex-wrap">
        <button type="button" disabled={files.length === 0 || uploading} onClick={upload} className="btn !py-2.5">
          {uploading ? "Uploading…" : `Upload ${files.length > 0 ? `${files.length} image${files.length === 1 ? "" : "s"}` : "images"}`}
        </button>
        <Link href="/admin/imports" className="btn btn--secondary !py-2.5">Cancel</Link>
      </div>

      <p className="text-sm text-[var(--color-text-muted)] mt-6">
        File names are matched against variant SKUs first, then product handles — name a file
        {" "}<code>TEE-BLK-M.jpg</code> to attach it to that variant, or <code>classic-cotton-tee.jpg</code> to
        attach it to the product. Unmatched files are listed on the job page and skipped.
      </p>
    </div>
  );
}
