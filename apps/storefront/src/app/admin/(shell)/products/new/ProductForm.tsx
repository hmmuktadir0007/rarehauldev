"use client";
/**
 * Single product form (spec §6.1). Title + sanitised rich-text description,
 * drag-and-drop media with XHR progress + retry, pricing/inventory defaults,
 * option axes + editable variant grid (bulk edit, per-cell validation, add
 * value generates only new combinations), organisation, shipping, size
 * chart, SEO counters + handle preview, status Draft / Active / Schedule
 * publish (Asia/Dhaka), autosave draft every 30s + localStorage backup,
 * optimistic-lock conflict UI that keeps the user's edits.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { handleize } from "@ecommerce/core/slug";
import { generateVariantGrid } from "@ecommerce/core/variants";
import { toPaisa } from "@ecommerce/core/money";
import {
  autosaveProduct,
  saveProduct,
  type ActionResult,
} from "@/lib/admin-actions";
import { generateSkuAction } from "@/lib/admin-sku-codes";
import type { ProductSaveInput, VariantRowInput } from "@ecommerce/db/catalogue";

export interface FormCategory { id: string; name: string; slug: string; parentId: string | null }
export interface FormSizeChart { id: string; name: string }
export interface FormCollection { id: string; title: string; handle: string; kind: string }

export interface InitialProduct {
  id: string;
  version: number;
  title: string;
  handle: string;
  description: string;
  status: "draft" | "active" | "archived";
  brand: string;
  vendor: string;
  productType: string;
  tags: string[];
  gender: string;
  ageGroup: string;
  categoryId: string | null;
  sizeChartId: string | null;
  optionNames: string[];
  optionValues: Record<string, Array<{ value: string; swatchHex: string | null; order: number }>>;
  seoTitle: string;
  seoDescription: string;
  hsCode: string;
  scheduledPublishAt: string | null;
  collectionIds: string[];
  variants: Array<{
    id: string; variantKey: string; optionValues: Record<string, string>; sku: string;
    pricePaisa: number; compareAtPaisa: number | null; barcode: string | null;
    weightGrams: number; lengthCm: number | null; widthCm: number | null; heightCm: number | null;
    stock: number; status: string;
  }>;
  images: Array<{ id: string; url: string; altText: string; width: number; height: number; fileSize: number; sortOrder: number }>;
}

interface FormImage {
  id?: string;
  url: string;
  altText: string;
  width: number;
  height: number;
  fileSize: number;
  sortOrder: number;
}

interface FormRow extends VariantRowInput {
  selected?: boolean;
}

interface AxisDraft { name: string; valuesText: string }

interface UploadItem {
  name: string;
  progress: number;
  status: "uploading" | "done" | "error";
  error?: string;
  file?: File;
}

const inputCls = "mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2 bg-white";
const labelCls = "font-semibold text-sm";
const sectionCls = "bg-white border border-[#E5E5E5] rounded-lg p-5 space-y-4";

function emptyAxes(): AxisDraft[] {
  return [{ name: "Size", valuesText: "S, M, L, XL" }, { name: "Colour", valuesText: "Black, White" }];
}

function axesFromInitial(p: InitialProduct): AxisDraft[] {
  if (p.optionNames.length === 0) return [{ name: "Size", valuesText: "" }];
  return p.optionNames.map((name) => ({
    name,
    valuesText: (p.optionValues[name] ?? []).map((v) => v.value).join(", "),
  }));
}

function parseAxes(drafts: AxisDraft[]): Array<{ name: string; values: string[] }> {
  return drafts
    .map((d) => ({ name: d.name.trim(), values: d.valuesText.split(",").map((v) => v.trim()).filter(Boolean) }))
    .filter((a) => a.name && a.values.length > 0);
}

export default function ProductForm({
  mode,
  initial,
  categories,
  sizeCharts,
  collections,
  canPublish,
}: {
  mode: "create" | "edit";
  initial: InitialProduct | null;
  categories: FormCategory[];
  sizeCharts: FormSizeChart[];
  collections: FormCollection[];
  canPublish: boolean;
}) {
  const router = useRouter();
  const [productId, setProductId] = useState<string | null>(initial?.id ?? null);
  const [version, setVersion] = useState<number>(initial?.version ?? 0);

  const [title, setTitle] = useState(initial?.title ?? "");
  const [handle, setHandle] = useState(initial?.handle ?? "");
  const [handleTouched, setHandleTouched] = useState(mode === "edit");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [status, setStatus] = useState<"draft" | "active" | "archived">(initial?.status ?? "draft");
  const [scheduleAt, setScheduleAt] = useState(
    initial?.scheduledPublishAt ? toLocalInput(initial.scheduledPublishAt) : ""
  );
  const [brand, setBrand] = useState(initial?.brand ?? "Rarehaul");
  const [vendor, setVendor] = useState(initial?.vendor ?? "");
  const [productType, setProductType] = useState(initial?.productType ?? "");
  const [gender, setGender] = useState(initial?.gender ?? "unisex");
  const [ageGroup, setAgeGroup] = useState(initial?.ageGroup ?? "");
  const [categoryId, setCategoryId] = useState(initial?.categoryId ?? "");
  const [sizeChartId, setSizeChartId] = useState(initial?.sizeChartId ?? "");
  const [tagsText, setTagsText] = useState((initial?.tags ?? []).join(", "));
  const [collectionIds, setCollectionIds] = useState<string[]>(initial?.collectionIds ?? []);
  const [seoTitle, setSeoTitle] = useState(initial?.seoTitle ?? "");
  const [seoDescription, setSeoDescription] = useState(initial?.seoDescription ?? "");
  const [hsCode, setHsCode] = useState(initial?.hsCode ?? "");
  const [productCode, setProductCode] = useState("TEE");

  // Defaults for new variants.
  const [defaultPrice, setDefaultPrice] = useState("1250");
  const [defaultCompareAt, setDefaultCompareAt] = useState("");
  const [defaultStock, setDefaultStock] = useState("10");
  const [defaultWeight, setDefaultWeight] = useState("180");

  const [axes, setAxes] = useState<AxisDraft[]>(initial ? axesFromInitial(initial) : emptyAxes());
  const [rows, setRows] = useState<FormRow[]>(() => initialRows(initial));
  const [generatingSkuKey, setGeneratingSkuKey] = useState<string | null>(null);
  const [skuGenError, setSkuGenError] = useState<string | null>(null);
  const [pendingAxes, setPendingAxes] = useState<AxisDraft[] | null>(null);
  const [pendingCount, setPendingCount] = useState(0);

  const [images, setImages] = useState<FormImage[]>(initial?.images ?? []);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [errors, setErrors] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [lastAutosave, setLastAutosave] = useState<string | null>(null);
  const [backupAvailable, setBackupAvailable] = useState(false);
  const descRef = useRef<HTMLDivElement>(null);

  const backupKey = `rarehaul-product-form-${productId ?? "new"}`;

  const tags = useMemo(
    () => tagsText.split(",").map((t) => t.trim()).filter(Boolean),
    [tagsText]
  );

  const markDirty = useCallback(() => setDirty(true), []);

  // --- localStorage backup -------------------------------------------------
  useEffect(() => {
    try {
      if (localStorage.getItem(backupKey)) setBackupAvailable(true);
    } catch { /* storage unavailable */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const snapshot = useCallback(() => {
    return JSON.stringify({
      title, handle, description, status, scheduleAt, brand, vendor, productType,
      gender, ageGroup, categoryId, sizeChartId, tagsText, collectionIds,
      seoTitle, seoDescription, hsCode, productCode, defaultPrice, defaultCompareAt,
      defaultStock, defaultWeight, axes, rows, images, savedAt: new Date().toISOString(),
    });
  }, [title, handle, description, status, scheduleAt, brand, vendor, productType, gender, ageGroup, categoryId, sizeChartId, tagsText, collectionIds, seoTitle, seoDescription, hsCode, productCode, defaultPrice, defaultCompareAt, defaultStock, defaultWeight, axes, rows, images]);

  useEffect(() => {
    if (!dirty) return;
    const t = setTimeout(() => {
      try { localStorage.setItem(backupKey, snapshot()); } catch { /* ignore */ }
    }, 1000);
    return () => clearTimeout(t);
  }, [dirty, backupKey, snapshot]);

  const restoreBackup = () => {
    try {
      const raw = localStorage.getItem(backupKey);
      if (!raw) return;
      const b = JSON.parse(raw);
      setTitle(b.title ?? ""); setHandle(b.handle ?? ""); setDescription(b.description ?? "");
      setStatus(b.status ?? "draft"); setScheduleAt(b.scheduleAt ?? "");
      setBrand(b.brand ?? ""); setVendor(b.vendor ?? ""); setProductType(b.productType ?? "");
      setGender(b.gender ?? "unisex"); setAgeGroup(b.ageGroup ?? "");
      setCategoryId(b.categoryId ?? ""); setSizeChartId(b.sizeChartId ?? "");
      setTagsText(b.tagsText ?? ""); setCollectionIds(b.collectionIds ?? []);
      setSeoTitle(b.seoTitle ?? ""); setSeoDescription(b.seoDescription ?? "");
      setHsCode(b.hsCode ?? ""); setProductCode(b.productCode ?? "TEE");
      setDefaultPrice(b.defaultPrice ?? "1250"); setDefaultCompareAt(b.defaultCompareAt ?? "");
      setDefaultStock(b.defaultStock ?? "10"); setDefaultWeight(b.defaultWeight ?? "180");
      setAxes(b.axes ?? emptyAxes()); setRows(b.rows ?? []); setImages(b.images ?? []);
      setBackupAvailable(false);
      setNotice("Restored your unsaved draft from this browser.");
      setDirty(true);
    } catch {
      setErrors(["Could not restore the saved draft — it may be corrupted."]);
    }
  };

  // --- leave guard ----------------------------------------------------------
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (dirty) { e.preventDefault(); e.returnValue = ""; }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  // --- description editor ---------------------------------------------------
  useEffect(() => {
    if (descRef.current && descRef.current.innerHTML !== description) {
      descRef.current.innerHTML = description;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const execDesc = (cmd: string, value?: string) => {
    document.execCommand(cmd, false, value);
    setDescription(descRef.current?.innerHTML ?? "");
    markDirty();
  };

  // --- build the save payload ----------------------------------------------
  const buildInput = useCallback((): { input: ProductSaveInput; errors: string[] } => {
    const local: string[] = [];
    const parsedAxes = parseAxes(axes);
    const optionValues: Record<string, Array<{ value: string; swatchHex: string | null; order: number }>> = {};
    for (const a of parsedAxes) {
      optionValues[a.name] = a.values.map((value, order) => ({ value, swatchHex: null, order }));
    }
    const input: ProductSaveInput = {
      title: title.trim(),
      handle: handle.trim(),
      description,
      status,
      brand: brand.trim() || undefined,
      vendor: vendor.trim() || undefined,
      categoryId: categoryId || null,
      productType: productType.trim() || undefined,
      tags,
      gender: gender as never,
      ageGroup: ageGroup.trim() || undefined,
      sizeChartId: sizeChartId || null,
      optionNames: parsedAxes.map((a) => a.name),
      optionValues,
      seoTitle: seoTitle.trim() || undefined,
      seoDescription: seoDescription.trim() || undefined,
      hsCode: hsCode.trim() || undefined,
      scheduledPublishAt:
        status === "draft" && scheduleAt ? new Date(scheduleAt).toISOString() : null,
      variants: rows.map((r) => ({
        id: r.id,
        variantKey: r.variantKey,
        optionValues: r.optionValues,
        sku: r.sku.trim(),
        pricePaisa: r.pricePaisa,
        compareAtPaisa: r.compareAtPaisa ?? null,
        barcode: r.barcode?.trim() || null,
        weightGrams: r.weightGrams,
        lengthCm: r.lengthCm ?? null,
        widthCm: r.widthCm ?? null,
        heightCm: r.heightCm ?? null,
        stock: r.stock,
        status: r.status ?? "active",
        position: r.position ?? 0,
      })),
      images: images.map((img, i) => ({
        id: img.id,
        url: img.url,
        altText: img.altText.trim(),
        width: img.width,
        height: img.height,
        fileSize: img.fileSize,
        sortOrder: i,
      })),
    };
    return { input, errors: local };
  }, [axes, brand, categoryId, description, gender, ageGroup, handle, hsCode, images, productType, rows, scheduleAt, seoDescription, seoTitle, sizeChartId, status, tags, title, vendor]);

  const validateLocal = useCallback((): string[] => {
    const local: string[] = [];
    if (title.trim().length < 3 || title.trim().length > 150) local.push("Title must be 3 to 150 characters.");
    if (!handle.trim()) local.push("Handle is required.");
    if (tags.length > 50) local.push(`At most 50 tags (you have ${tags.length}).`);
    if (rows.length === 0) local.push("At least one variant is required — generate the variant grid first.");
    if (rows.length > 250) local.push("At most 250 variants per product.");
    const seen = new Set<string>();
    for (const r of rows) {
      if (!r.sku.trim()) local.push(`Variant ${r.variantKey} needs an SKU.`);
      const norm = r.sku.trim().toLowerCase();
      if (seen.has(norm)) local.push(`Duplicate SKU in this product: ${r.sku}`);
      seen.add(norm);
      if (r.pricePaisa <= 0) local.push(`Variant ${r.sku || r.variantKey}: price must be greater than 0.`);
      if (r.compareAtPaisa != null && r.compareAtPaisa < r.pricePaisa) local.push(`Variant ${r.sku || r.variantKey}: compare-at price must be greater than or equal to the price.`);
      if (r.stock < 0) local.push(`Variant ${r.sku || r.variantKey}: stock cannot be negative.`);
      if (!r.weightGrams || r.weightGrams <= 0) local.push(`Variant ${r.sku || r.variantKey}: weight is required.`);
      for (const [label, dim] of [["Length", r.lengthCm], ["Width", r.widthCm], ["Height", r.heightCm]] as const) {
        if (dim != null && (dim <= 0 || dim > 300)) local.push(`Variant ${r.sku || r.variantKey}: ${label} must be between 0.1 and 300 cm.`);
      }
    }
    if (status === "active") {
      if (images.length === 0) local.push("At least one image is required before a product can be Active.");
      const missingAlt = images.filter((i) => !i.altText.trim());
      if (missingAlt.length > 0) local.push(`${missingAlt.length} image${missingAlt.length === 1 ? "" : "s"} need${missingAlt.length === 1 ? "s" : ""} alt text before the product can be Active.`);
    }
    if (status === "draft" && scheduleAt && Number.isNaN(new Date(scheduleAt).getTime())) {
      local.push("Scheduled publish time is not a valid date.");
    }
    return local;
  }, [title, handle, tags, rows, status, images, scheduleAt]);

  const applyResult = (res: ActionResult, created: boolean) => {
    if (res.ok) {
      setErrors([]);
      setConflict(false);
      setDirty(false);
      setNotice(res.message ?? "Saved.");
      if (res.productId) setProductId(res.productId);
      // The service bumps the version on every save; refetch it cheaply by
      // assuming +1 (the edit page reloads the true value on navigation).
      setVersion((v) => v + 1);
      try { localStorage.removeItem(backupKey); } catch { /* ignore */ }
      if (created && res.productId) {
        router.replace(`/admin/products/${res.productId}`);
      }
      return true;
    }
    if (res.conflict) {
      setConflict(true);
      setErrors([res.message ?? "This product changed. Reload to see changes"]);
    } else {
      setErrors(res.errors ?? ["Save failed."]);
    }
    return false;
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrors([]);
    setNotice(null);
    const local = [...validateLocal()];
    const { input, errors: buildErrors } = buildInput();
    local.push(...buildErrors);
    if (local.length > 0) { setErrors(local); return; }
    setSaving(true);
    const res = await saveProduct(input, productId ? version : null, productId, collectionIds);
    setSaving(false);
    applyResult(res, productId == null);
  };

  // --- autosave every 30s ----------------------------------------------------
  useEffect(() => {
    const t = setInterval(async () => {
      if (!dirty || saving) return;
      if (title.trim().length < 3) return;
      const local = validateLocal().filter((e) => !e.includes("Active"));
      if (local.length > 0) return;
      const { input } = buildInput();
      const res = await autosaveProduct(input, productId ? version : null, productId, collectionIds);
      if (res.ok) {
        setDirty(false);
        setLastAutosave(new Date().toLocaleTimeString("en-GB", { timeZone: "Asia/Dhaka" }));
        if (res.productId && !productId) setProductId(res.productId);
        setVersion((v) => v + 1);
      }
    }, 30_000);
    return () => clearInterval(t);
  }, [dirty, saving, title, validateLocal, buildInput, productId, version]);

  // --- options / variant grid ------------------------------------------------
  const requestGenerate = () => {
    const next = parseAxes(axes);
    if (next.length === 0) { setErrors(["Add at least one option axis with values before generating variants."]); return; }
    if (next.length > 3) { setErrors(["At most 3 option axes."]); return; }
    try {
      const grid = generateVariantGrid(next, productCode.trim() || "PROD");
      const existing = new Set(rows.map((r) => r.variantKey));
      const newCount = grid.filter((g) => !existing.has(g.variantKey)).length;
      setPendingAxes(axes);
      setPendingCount(newCount);
      setErrors([]);
    } catch (e) {
      setErrors([e instanceof Error ? e.message : "Could not generate variants."]);
    }
  };

  const confirmGenerate = () => {
    if (!pendingAxes) return;
    const next = parseAxes(pendingAxes);
    let pricePaisa = 125000;
    let compareAt: number | null = null;
    let stock = 10;
    let weight = 180;
    try { pricePaisa = toPaisa(defaultPrice); } catch { /* keep default */ }
    try { compareAt = defaultCompareAt.trim() ? toPaisa(defaultCompareAt) : null; } catch { /* keep null */ }
    stock = Number(defaultStock) || 0;
    weight = Number(defaultWeight) || 180;
    const grid = generateVariantGrid(next, productCode.trim() || "PROD");
    const byKey = new Map(rows.map((r) => [r.variantKey, r]));
    const merged: FormRow[] = grid.map((g, i) => {
      const kept = byKey.get(g.variantKey);
      if (kept) return kept;
      return {
        variantKey: g.variantKey,
        optionValues: g.optionValues as Record<string, string>,
        sku: g.suggestedSku,
        pricePaisa,
        compareAtPaisa: compareAt,
        barcode: null,
        weightGrams: weight,
        stock,
        status: "active",
        position: i,
      };
    });
    // Rows whose combination no longer exists are dropped (they were
    // removed when an axis/value was deleted).
    setRows(merged);
    setPendingAxes(null);
    setPendingCount(0);
    markDirty();
  };

  const updateRow = (key: string, patch: Partial<FormRow>) => {
    setRows((prev) => prev.map((r) => (r.variantKey === key ? { ...r, ...patch } : r)));
    markDirty();
  };

  /** Fill one variant's SKU with the next generated item code
   * (RH-TSH-0001 style). The type is the product type field, else the
   * selected category, else "General". Each click consumes a number,
   * even if the form is never saved — gaps are expected. */
  const generateSkuForRow = async (key: string) => {
    const typeName = productType.trim()
      || categories.find((c) => c.id === categoryId)?.name
      || "General";
    setGeneratingSkuKey(key);
    setSkuGenError(null);
    const res = await generateSkuAction(typeName);
    setGeneratingSkuKey(null);
    if (res.ok && res.sku) {
      updateRow(key, { sku: res.sku });
    } else {
      setSkuGenError(res.errors?.[0] ?? "Could not generate an item code.");
    }
  };

  const deleteRow = (key: string) => {
    setRows((prev) => prev.filter((r) => r.variantKey !== key));
    markDirty();
  };

  const selectedRows = rows.filter((r) => r.selected);
  const bulkApply = (patch: { pricePaisa?: number; compareAtPaisa?: number | null; stock?: number; weightGrams?: number }) => {
    setRows((prev) => prev.map((r) => (r.selected ? { ...r, ...patch } : r)));
    markDirty();
  };

  const toggleAllRows = (checked: boolean) => {
    setRows((prev) => prev.map((r) => ({ ...r, selected: checked })));
  };

  // --- media upload ----------------------------------------------------------
  const uploadFiles = (files: FileList | File[]) => {
    const list = Array.from(files);
    if (images.length + list.length > 20) {
      setErrors([`At most 20 images per product (you have ${images.length} and tried to add ${list.length}).`]);
      return;
    }
    for (const file of list) {
      const item: UploadItem = { name: file.name, progress: 0, status: "uploading", file };
      setUploads((prev) => [...prev, item]);
      const form = new FormData();
      form.append("files", file);
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/admin/uploads");
      xhr.upload.onprogress = (e) => {
        if (!e.lengthComputable) return;
        const pct = Math.round((e.loaded / e.total) * 100);
        setUploads((prev) => prev.map((u) => (u.name === file.name && u.status === "uploading" ? { ...u, progress: pct } : u)));
      };
      xhr.onload = () => {
        try {
          const data = JSON.parse(xhr.responseText);
          const result = data.results?.[0];
          if (xhr.status === 200 && result?.ok) {
            setImages((prev) => [
              ...prev,
              { url: result.url, altText: "", width: result.width, height: result.height, fileSize: result.fileSize, sortOrder: prev.length },
            ]);
            setUploads((prev) => prev.map((u) => (u.name === file.name ? { ...u, status: "done", progress: 100 } : u)));
            if (result.warning) setNotice(result.warning);
            markDirty();
          } else {
            setUploads((prev) => prev.map((u) => (u.name === file.name ? { ...u, status: "error", error: result?.error ?? "Upload failed" } : u)));
          }
        } catch {
          setUploads((prev) => prev.map((u) => (u.name === file.name ? { ...u, status: "error", error: "Upload failed" } : u)));
        }
      };
      xhr.onerror = () => {
        setUploads((prev) => prev.map((u) => (u.name === file.name ? { ...u, status: "error", error: "Network error" } : u)));
      };
      xhr.send(form);
    }
  };

  const retryUpload = (name: string) => {
    const item = uploads.find((u) => u.name === name);
    if (item?.file) {
      setUploads((prev) => prev.filter((u) => u.name !== name));
      uploadFiles([item.file]);
    }
  };

  const moveImage = (idx: number, dir: -1 | 1) => {
    setImages((prev) => {
      const next = [...prev];
      const j = idx + dir;
      if (j < 0 || j >= next.length) return prev;
      [next[idx], next[j]] = [next[j], next[idx]];
      return next.map((img, i) => ({ ...img, sortOrder: i }));
    });
    markDirty();
  };

  const categoryDepth = (c: FormCategory): number => {
    let depth = 0;
    let parent = c.parentId;
    while (parent) {
      const p = categories.find((x) => x.id === parent);
      if (!p) break;
      depth++;
      parent = p.parentId;
    }
    return depth;
  };

  return (
    <form onSubmit={submit} className="mt-6 space-y-6 max-w-4xl">
      {backupAvailable && (
        <div role="status" className="bg-[#FFF8EC] border border-[#FFB703] rounded p-4 text-sm flex items-center gap-4">
          <p className="flex-1">An unsaved draft of this product was found in this browser.</p>
          <button type="button" onClick={restoreBackup} className="btn btn--secondary !py-1.5">Restore draft</button>
          <button type="button" onClick={() => setBackupAvailable(false)} className="underline text-sm">Dismiss</button>
        </div>
      )}
      {conflict && (
        <div role="alert" className="bg-[#D30005]/5 border border-[#D30005] rounded p-4">
          <p className="font-bold text-[#D30005]">This product changed. Reload to see changes</p>
          <p className="text-sm mt-1">Someone else saved this product after you opened it. Your edits are still in this form — they have not been lost.</p>
          <button type="button" onClick={() => router.refresh()} className="btn btn--secondary mt-3 !py-1.5">Reload latest version</button>
        </div>
      )}
      {errors.length > 0 && (
        <div role="alert" className="bg-[#D30005]/5 border border-[#D30005] rounded p-4">
          <p className="font-bold text-[#D30005]">Please fix the following:</p>
          <ul className="list-disc pl-5 mt-1 text-sm">{errors.map((e) => <li key={e}>{e}</li>)}</ul>
        </div>
      )}
      {notice && (
        <div role="status" className="bg-[#007D48]/5 border border-[#007D48] rounded p-4 text-sm flex justify-between gap-4">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss" className="font-bold">×</button>
        </div>
      )}
      {lastAutosave && (
        <p className="text-xs text-[var(--color-text-muted)]">Draft autosaved at {lastAutosave} (Asia/Dhaka).</p>
      )}

      {/* Title / description / handle / status */}
      <section className={sectionCls}>
        <h2 className="font-bold">Title and description</h2>
        <div>
          <label htmlFor="pf-title" className={labelCls}>Title *</label>
          <input id="pf-title" value={title} onChange={(e) => { setTitle(e.target.value); if (!handleTouched) setHandle(handleize(e.target.value)); markDirty(); }} required
            className={inputCls} />
          <p className="text-xs text-[var(--color-text-muted)] mt-1">{title.trim().length}/150 characters (3 minimum)</p>
        </div>
        <div>
          <label htmlFor="pf-handle" className={labelCls}>URL handle *</label>
          <input id="pf-handle" value={handle} onChange={(e) => { setHandle(handleize(e.target.value)); setHandleTouched(true); markDirty(); }}
            className={inputCls} />
          <p className="text-xs text-[var(--color-text-muted)] mt-1">Preview: rarehaul.store/products/{handle || "your-product"}</p>
        </div>
        <div>
          <span className={labelCls}>Description</span>
          <div className="mt-1 flex gap-1 border border-[#E5E5E5] rounded-t px-2 py-1 bg-[#F5F5F5]" role="toolbar" aria-label="Description formatting">
            <button type="button" onClick={() => execDesc("bold")} className="px-2 py-1 font-bold" title="Bold">B</button>
            <button type="button" onClick={() => execDesc("italic")} className="px-2 py-1 italic" title="Italic">I</button>
            <button type="button" onClick={() => execDesc("insertUnorderedList")} className="px-2 py-1" title="Bullet list">• List</button>
            <button type="button" onClick={() => execDesc("insertOrderedList")} className="px-2 py-1" title="Numbered list">1. List</button>
            <button type="button" onClick={() => { const url = window.prompt("Link URL:"); if (url) execDesc("createLink", url); }} className="px-2 py-1 underline" title="Link">Link</button>
          </div>
          <div
            ref={descRef}
            contentEditable
            suppressContentEditableWarning
            onInput={(e) => { setDescription((e.target as HTMLDivElement).innerHTML); markDirty(); }}
            className="border border-t-0 border-[#E5E5E5] rounded-b px-3 py-2 min-h-24"
            aria-label="Product description"
          />
          <p className="text-xs text-[var(--color-text-muted)] mt-1">Formatting is saved as HTML and sanitised on save.</p>
        </div>
        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="pf-status" className={labelCls}>Status</label>
            <select id="pf-status" value={status} onChange={(e) => { setStatus(e.target.value as never); markDirty(); }}
              className={inputCls}>
              <option value="draft">Draft</option>
              <option value="active" disabled={!canPublish}>Active now</option>
              <option value="archived">Archived</option>
            </select>
            {!canPublish && <p className="text-xs text-[var(--color-text-muted)] mt-1">Your role cannot publish products.</p>}
          </div>
          <div>
            <label htmlFor="pf-schedule" className={labelCls}>Schedule publish (Asia/Dhaka)</label>
            <input id="pf-schedule" type="datetime-local" value={scheduleAt}
              onChange={(e) => { setScheduleAt(e.target.value); if (e.target.value) setStatus("draft"); markDirty(); }}
              className={inputCls} />
            <p className="text-xs text-[var(--color-text-muted)] mt-1">Leave empty to publish immediately when set to Active. A scheduled product stays a draft until its time.</p>
          </div>
        </div>
      </section>

      {/* Media */}
      <section className={sectionCls}>
        <h2 className="font-bold">Media <span className="font-normal text-[var(--color-text-muted)] text-sm">({images.length}/20 images — first image is the primary)</span></h2>
        <div
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => { e.preventDefault(); setDragOver(false); uploadFiles(e.dataTransfer.files); }}
          className={`border-2 border-dashed rounded-lg p-6 text-center ${dragOver ? "border-[#111] bg-[#F5F5F5]" : "border-[#E5E5E5]"}`}
        >
          <p className="font-semibold">Drag images here, or</p>
          <button type="button" onClick={() => fileInputRef.current?.click()} className="btn btn--secondary mt-3">Choose files</button>
          <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp,image/avif" multiple hidden
            onChange={(e) => { if (e.target.files) uploadFiles(e.target.files); e.target.value = ""; }} />
          <p className="text-xs text-[var(--color-text-muted)] mt-2">JPG, PNG, WebP or AVIF only · max 10 MB per file · at least 800×800 (warning below 1200px longest side)</p>
        </div>
        {uploads.filter((u) => u.status !== "done").length > 0 && (
          <ul className="space-y-2">
            {uploads.filter((u) => u.status !== "done").map((u) => (
              <li key={u.name} className="flex items-center gap-3 text-sm">
                <span className="flex-1 truncate">{u.name}</span>
                {u.status === "uploading" ? (
                  <span className="w-32"><span className="block h-2 bg-[#E5E5E5] rounded"><span className="block h-2 bg-[#111] rounded" style={{ width: `${u.progress}%` }} /></span></span>
                ) : (
                  <>
                    <span role="alert" className="text-[#D30005] flex-1">{u.error}</span>
                    <button type="button" onClick={() => retryUpload(u.name)} className="underline">Retry</button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        {images.length === 0 ? (
          <p className="text-sm text-[var(--color-text-muted)]">No images yet. A product needs at least one image before it can be Active.</p>
        ) : (
          <ul className="space-y-3">
            {images.map((img, i) => (
              <li key={img.url} className="flex gap-3 items-start border border-[#E5E5E5] rounded p-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={img.url} alt={img.altText || "Product image"} width={80} height={80} className="w-20 h-20 object-cover bg-[#F5F5F5] shrink-0" />
                <div className="flex-1 space-y-2">
                  <p className="text-xs text-[var(--color-text-muted)]">{i === 0 ? "Primary image" : `Image ${i + 1}`} · {img.width}×{img.height} · {Math.round(img.fileSize / 1024)} KB</p>
                  <label className="sr-only" htmlFor={`alt-${i}`}>Alt text for image {i + 1}</label>
                  <input id={`alt-${i}`} value={img.altText} placeholder="Alt text (required before Active)"
                    onChange={(e) => { setImages((prev) => prev.map((x, j) => (j === i ? { ...x, altText: e.target.value } : x))); markDirty(); }}
                    className="w-full border border-[#E5E5E5] rounded px-3 py-1.5 text-sm" />
                </div>
                <div className="flex flex-col gap-1">
                  <button type="button" onClick={() => moveImage(i, -1)} disabled={i === 0} aria-label="Move image up" className="px-2 py-1 border border-[#E5E5E5] rounded disabled:opacity-30">↑</button>
                  <button type="button" onClick={() => moveImage(i, 1)} disabled={i === images.length - 1} aria-label="Move image down" className="px-2 py-1 border border-[#E5E5E5] rounded disabled:opacity-30">↓</button>
                  <button type="button" onClick={() => { setImages((prev) => prev.filter((_, j) => j !== i)); markDirty(); }} aria-label="Remove image" className="px-2 py-1 border border-[#E5E5E5] rounded text-[#D30005]">×</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Pricing / inventory defaults */}
      <section className={sectionCls}>
        <h2 className="font-bold">Pricing and inventory (defaults for new variants)</h2>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label htmlFor="pf-price" className={labelCls}>Price (BDT) *</label>
            <input id="pf-price" value={defaultPrice} onChange={(e) => { setDefaultPrice(e.target.value); markDirty(); }} className={inputCls} inputMode="decimal" />
          </div>
          <div>
            <label htmlFor="pf-compare" className={labelCls}>Compare-at (BDT)</label>
            <input id="pf-compare" value={defaultCompareAt} onChange={(e) => { setDefaultCompareAt(e.target.value); markDirty(); }} className={inputCls} inputMode="decimal" placeholder="Optional" />
          </div>
          <div>
            <label htmlFor="pf-stock" className={labelCls}>Stock per variant</label>
            <input id="pf-stock" type="number" min={0} value={defaultStock} onChange={(e) => { setDefaultStock(e.target.value); markDirty(); }} className={inputCls} />
          </div>
          <div>
            <label htmlFor="pf-weight" className={labelCls}>Weight (grams) *</label>
            <input id="pf-weight" type="number" min={1} value={defaultWeight} onChange={(e) => { setDefaultWeight(e.target.value); markDirty(); }} className={inputCls} />
          </div>
        </div>
      </section>

      {/* Options and variant grid */}
      <section className={sectionCls}>
        <h2 className="font-bold">Options and variants</h2>
        <p className="text-sm text-[var(--color-text-muted)]">Each variant needs its own SKU. Use Generate next to a SKU to fill the next item code for this product&apos;s type (e.g. RH-TSH-0001) — codes are sequential per type and never reused.</p>
        {skuGenError && <p className="text-sm text-[#D30005]" role="alert">{skuGenError}</p>}
        <div>
          <label htmlFor="pf-code" className={labelCls}>Product code (for SKU suggestions)</label>
          <input id="pf-code" value={productCode} onChange={(e) => { setProductCode(e.target.value); markDirty(); }} className={inputCls} placeholder="e.g. TEE" />
        </div>
        {axes.map((axis, ai) => (
          <div key={ai} className="grid sm:grid-cols-[160px_1fr_auto] gap-2 items-end">
            <div>
              <label htmlFor={`axis-name-${ai}`} className={labelCls}>Option {ai + 1}</label>
              <input id={`axis-name-${ai}`} value={axis.name} placeholder="Size"
                onChange={(e) => { setAxes((prev) => prev.map((a, j) => (j === ai ? { ...a, name: e.target.value } : a))); markDirty(); }}
                className={inputCls} />
            </div>
            <div>
              <label htmlFor={`axis-values-${ai}`} className={labelCls}>Values (comma-separated)</label>
              <input id={`axis-values-${ai}`} value={axis.valuesText} placeholder="S, M, L, XL"
                onChange={(e) => { setAxes((prev) => prev.map((a, j) => (j === ai ? { ...a, valuesText: e.target.value } : a))); markDirty(); }}
                className={inputCls} />
            </div>
            <button type="button" onClick={() => { setAxes((prev) => prev.filter((_, j) => j !== ai)); markDirty(); }}
              disabled={axes.length <= 1} className="px-3 py-2 border border-[#E5E5E5] rounded text-[#D30005] disabled:opacity-30">Remove</button>
          </div>
        ))}
        <div className="flex gap-3 flex-wrap">
          <button type="button" onClick={() => { if (axes.length < 3) { setAxes((prev) => [...prev, { name: "", valuesText: "" }]); markDirty(); } }}
            disabled={axes.length >= 3} className="btn btn--secondary !py-1.5">Add option axis</button>
          <button type="button" onClick={requestGenerate} className="btn !py-1.5">Generate variants</button>
        </div>
        <p className="text-xs text-[var(--color-text-muted)]">Maximum 3 axes, 100 values per axis, 250 variants per product. Adding a value generates only the new combinations — existing SKUs are kept.</p>
        {pendingAxes && (
          <div role="alert" className="bg-[#FFF8EC] border border-[#FFB703] rounded p-4">
            <p className="font-semibold">This will create {pendingCount} new variant{pendingCount === 1 ? "" : "s"}. Continue?</p>
            <p className="text-sm text-[var(--color-text-muted)] mt-1">Existing combinations keep their SKUs and prices.</p>
            <div className="flex gap-3 mt-3">
              <button type="button" onClick={confirmGenerate} className="btn !py-1.5">Continue — generate {pendingCount} variant{pendingCount === 1 ? "" : "s"}</button>
              <button type="button" onClick={() => setPendingAxes(null)} className="btn btn--secondary !py-1.5">Cancel</button>
            </div>
          </div>
        )}
        {rows.length > 0 && (
          <div>
            {selectedRows.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 bg-[#F5F5F5] rounded p-3 mb-2 text-sm">
                <span className="font-semibold">{selectedRows.length} selected</span>
                <BulkField label="Price (BDT)" onApply={(v) => { try { bulkApply({ pricePaisa: toPaisa(v) }); } catch { setErrors([`"${v}" is not a valid amount.`]); } }} />
                <BulkField label="Compare-at (BDT)" onApply={(v) => { try { bulkApply({ compareAtPaisa: v.trim() ? toPaisa(v) : null }); } catch { setErrors([`"${v}" is not a valid amount.`]); } }} />
                <BulkField label="Stock" onApply={(v) => bulkApply({ stock: Number(v) })} />
                <BulkField label="Weight (g)" onApply={(v) => bulkApply({ weightGrams: Number(v) })} />
                <button type="button" onClick={() => toggleAllRows(false)} className="underline text-sm">Clear selection</button>
              </div>
            )}
            <div className="overflow-x-auto max-h-96 overflow-y-auto border border-[#E5E5E5] rounded">
              <table className="w-full text-sm">
                <thead className="bg-[#F5F5F5] sticky top-0">
                  <tr>
                    <th className="p-2 text-left"><input type="checkbox" aria-label="Select all variants"
                      checked={rows.length > 0 && rows.every((r) => r.selected)}
                      onChange={(e) => toggleAllRows(e.target.checked)} /></th>
                    <th className="p-2 text-left">Combination</th>
                    <th className="p-2 text-left">SKU *</th>
                    <th className="p-2 text-left">Price (BDT) *</th>
                    <th className="p-2 text-left">Compare-at</th>
                    <th className="p-2 text-left">Stock</th>
                    <th className="p-2 text-left">Barcode</th>
                    <th className="p-2 text-left">Weight (g) *</th>
                    <th className="p-2 text-left">L (cm)</th>
                    <th className="p-2 text-left">W (cm)</th>
                    <th className="p-2 text-left">H (cm)</th>
                    <th className="p-2" aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.variantKey} className="border-t border-[#E5E5E5]">
                      <td className="p-2"><input type="checkbox" aria-label={`Select ${r.variantKey}`}
                        checked={!!r.selected}
                        onChange={(e) => updateRow(r.variantKey, { selected: e.target.checked })} /></td>
                      <td className="p-2 whitespace-nowrap">{r.variantKey}</td>
                      <td className="p-2"><div className="flex items-center gap-1">
                        <input value={r.sku} aria-label={`SKU for ${r.variantKey}`}
                          onChange={(e) => updateRow(r.variantKey, { sku: e.target.value })} className="w-36 border border-[#E5E5E5] rounded px-2 py-1 font-mono text-xs" />
                        <button type="button" onClick={() => generateSkuForRow(r.variantKey)} disabled={generatingSkuKey === r.variantKey}
                          title={`Generate the next item code for ${productType.trim() || categories.find((c) => c.id === categoryId)?.name || "General"}`}
                          className="shrink-0 text-xs border border-[#E5E5E5] rounded px-2 py-1 hover:bg-[#F5F5F5] disabled:opacity-50">
                          {generatingSkuKey === r.variantKey ? "…" : "Generate"}
                        </button>
                      </div></td>
                      <td className="p-2"><input value={(r.pricePaisa / 100).toFixed(2)} aria-label={`Price for ${r.variantKey}`} inputMode="decimal"
                        onChange={(e) => { const v = Number(e.target.value); if (!Number.isNaN(v)) updateRow(r.variantKey, { pricePaisa: Math.round(v * 100) }); }} className="w-20 border border-[#E5E5E5] rounded px-2 py-1" /></td>
                      <td className="p-2"><input value={r.compareAtPaisa != null ? (r.compareAtPaisa / 100).toFixed(2) : ""} aria-label={`Compare-at for ${r.variantKey}`} inputMode="decimal" placeholder="—"
                        onChange={(e) => { const v = e.target.value.trim() === "" ? null : Math.round(Number(e.target.value) * 100); if (v === null || !Number.isNaN(v)) updateRow(r.variantKey, { compareAtPaisa: v }); }} className="w-20 border border-[#E5E5E5] rounded px-2 py-1" /></td>
                      <td className="p-2"><input type="number" min={0} value={r.stock} aria-label={`Stock for ${r.variantKey}`}
                        onChange={(e) => updateRow(r.variantKey, { stock: Number(e.target.value) })} className="w-16 border border-[#E5E5E5] rounded px-2 py-1" /></td>
                      <td className="p-2"><input value={r.barcode ?? ""} aria-label={`Barcode for ${r.variantKey}`}
                        onChange={(e) => updateRow(r.variantKey, { barcode: e.target.value || null })} className="w-28 border border-[#E5E5E5] rounded px-2 py-1 font-mono text-xs" /></td>
                      <td className="p-2"><input type="number" min={1} value={r.weightGrams} aria-label={`Weight for ${r.variantKey}`}
                        onChange={(e) => updateRow(r.variantKey, { weightGrams: Number(e.target.value) })} className="w-16 border border-[#E5E5E5] rounded px-2 py-1" /></td>
                      <td className="p-2"><input type="number" min={0.1} max={300} step={0.1} value={r.lengthCm ?? ""} aria-label={`Length in cm for ${r.variantKey}`} placeholder="—"
                        onChange={(e) => updateRow(r.variantKey, { lengthCm: e.target.value === "" ? null : Number(e.target.value) })} className="w-16 border border-[#E5E5E5] rounded px-2 py-1" /></td>
                      <td className="p-2"><input type="number" min={0.1} max={300} step={0.1} value={r.widthCm ?? ""} aria-label={`Width in cm for ${r.variantKey}`} placeholder="—"
                        onChange={(e) => updateRow(r.variantKey, { widthCm: e.target.value === "" ? null : Number(e.target.value) })} className="w-16 border border-[#E5E5E5] rounded px-2 py-1" /></td>
                      <td className="p-2"><input type="number" min={0.1} max={300} step={0.1} value={r.heightCm ?? ""} aria-label={`Height in cm for ${r.variantKey}`} placeholder="—"
                        onChange={(e) => updateRow(r.variantKey, { heightCm: e.target.value === "" ? null : Number(e.target.value) })} className="w-16 border border-[#E5E5E5] rounded px-2 py-1" /></td>
                      <td className="p-2"><button type="button" onClick={() => deleteRow(r.variantKey)} aria-label={`Delete variant ${r.variantKey}`} className="text-[#D30005] px-1">×</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-[var(--color-text-muted)] mt-1">{rows.length} variant{rows.length === 1 ? "" : "s"}. Deleting a row removes it; rows already on orders are archived by the server instead.</p>
          </div>
        )}
      </section>

      {/* Organisation */}
      <section className={sectionCls}>
        <h2 className="font-bold">Organisation</h2>
        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="pf-category" className={labelCls}>Category</label>
            <select id="pf-category" value={categoryId} onChange={(e) => { setCategoryId(e.target.value); markDirty(); }} className={inputCls}>
              <option value="">No category</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>{`${"— ".repeat(categoryDepth(c))}${c.name}`}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="pf-sizechart" className={labelCls}>Size chart</label>
            <select id="pf-sizechart" value={sizeChartId} onChange={(e) => { setSizeChartId(e.target.value); markDirty(); }} className={inputCls}>
              <option value="">No size chart</option>
              {sizeCharts.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="pf-brand" className={labelCls}>Brand</label>
            <input id="pf-brand" value={brand} onChange={(e) => { setBrand(e.target.value); markDirty(); }} className={inputCls} />
          </div>
          <div>
            <label htmlFor="pf-vendor" className={labelCls}>Vendor</label>
            <input id="pf-vendor" value={vendor} onChange={(e) => { setVendor(e.target.value); markDirty(); }} className={inputCls} />
          </div>
          <div>
            <label htmlFor="pf-type" className={labelCls}>Product type</label>
            <input id="pf-type" value={productType} onChange={(e) => { setProductType(e.target.value); markDirty(); }} className={inputCls} placeholder="e.g. T-Shirt" />
          </div>
          <div>
            <label htmlFor="pf-gender" className={labelCls}>Gender</label>
            <select id="pf-gender" value={gender} onChange={(e) => { setGender(e.target.value); markDirty(); }} className={inputCls}>
              <option value="men">Men</option>
              <option value="women">Women</option>
              <option value="unisex">Unisex</option>
              <option value="kids">Kids</option>
            </select>
          </div>
          <div>
            <label htmlFor="pf-age" className={labelCls}>Age group</label>
            <input id="pf-age" value={ageGroup} onChange={(e) => { setAgeGroup(e.target.value); markDirty(); }} className={inputCls} placeholder="e.g. 4–7 years" />
          </div>
          <div>
            <label htmlFor="pf-tags" className={labelCls}>Tags (comma-separated, max 50)</label>
            <input id="pf-tags" value={tagsText} onChange={(e) => { setTagsText(e.target.value); markDirty(); }} className={inputCls} />
            <p className="text-xs text-[var(--color-text-muted)] mt-1">{tags.length}/50 tags</p>
          </div>
        </div>
        <fieldset>
          <legend className={labelCls}>Collections</legend>
          {collections.length === 0 ? (
            <p className="text-sm text-[var(--color-text-muted)] mt-1">No collections yet — create one from the Collections page.</p>
          ) : (
            <div className="flex flex-wrap gap-3 mt-2">
              {collections.map((c) => (
                <label key={c.id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={collectionIds.includes(c.id)}
                    onChange={(e) => {
                      setCollectionIds((prev) => e.target.checked ? [...prev, c.id] : prev.filter((id) => id !== c.id));
                      markDirty();
                    }} />
                  {c.title} <span className="text-[var(--color-text-muted)]">({c.kind})</span>
                </label>
              ))}
            </div>
          )}
          <p className="text-xs text-[var(--color-text-muted)] mt-1">Manual collections only — automated collections pick this product up by their rules.</p>
        </fieldset>
      </section>

      {/* Shipping */}
      <section className={sectionCls}>
        <h2 className="font-bold">Shipping</h2>
        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="pf-hs" className={labelCls}>HS code</label>
            <input id="pf-hs" value={hsCode} onChange={(e) => { setHsCode(e.target.value); markDirty(); }} className={inputCls} placeholder="e.g. 6109.10" />
          </div>
          <p className="text-sm text-[var(--color-text-muted)] self-end">Weight is set per variant in the grid (required). Dimensions are set per variant in the grid&apos;s bulk edit in a later phase.</p>
        </div>
      </section>

      {/* SEO */}
      <section className={sectionCls}>
        <h2 className="font-bold">Search engine listing</h2>
        <div>
          <label htmlFor="pf-seo-title" className={labelCls}>SEO title</label>
          <input id="pf-seo-title" value={seoTitle} maxLength={70} onChange={(e) => { setSeoTitle(e.target.value); markDirty(); }} className={inputCls} placeholder={title || "Product title"} />
          <p className="text-xs text-[var(--color-text-muted)] mt-1">{seoTitle.length}/60 characters recommended</p>
        </div>
        <div>
          <label htmlFor="pf-seo-desc" className={labelCls}>SEO description</label>
          <textarea id="pf-seo-desc" value={seoDescription} maxLength={170} rows={3} onChange={(e) => { setSeoDescription(e.target.value); markDirty(); }} className={inputCls} />
          <p className="text-xs text-[var(--color-text-muted)] mt-1">{seoDescription.length}/160 characters recommended</p>
        </div>
      </section>

      {dirty && (
        <div className="sticky bottom-4 bg-[#111] text-white rounded-lg px-5 py-3 flex items-center gap-4 shadow-lg" role="status">
          <p className="flex-1 text-sm font-semibold">You have unsaved changes</p>
          <button type="submit" className="px-5 py-2 rounded-full bg-white text-[#111] text-sm font-bold" disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      )}
      {!dirty && (
        <button type="submit" className="btn" disabled={saving}>{saving ? "Saving…" : "Save product"}</button>
      )}
    </form>
  );
}

function BulkField({ label, onApply }: { label: string; onApply: (v: string) => void }) {
  const [v, setV] = useState("");
  return (
    <span className="flex items-center gap-1">
      <label className="sr-only" htmlFor={`bulk-${label}`}>{label}</label>
      <input id={`bulk-${label}`} value={v} placeholder={label} onChange={(e) => setV(e.target.value)} className="w-28 border border-[#E5E5E5] rounded px-2 py-1 bg-white" />
      <button type="button" onClick={() => { if (v.trim()) onApply(v); setV(""); }} className="px-2 py-1 border border-[#111] rounded font-semibold">Apply</button>
    </span>
  );
}

function initialRows(p: InitialProduct | null): FormRow[] {
  if (!p) return [];
  return p.variants.map((v, i) => ({
    id: v.id,
    variantKey: v.variantKey,
    optionValues: v.optionValues,
    sku: v.sku,
    pricePaisa: v.pricePaisa,
    compareAtPaisa: v.compareAtPaisa,
    barcode: v.barcode,
    weightGrams: v.weightGrams,
    lengthCm: v.lengthCm,
    widthCm: v.widthCm,
    heightCm: v.heightCm,
    stock: v.stock,
    status: (v.status as "active" | "archived") ?? "active",
    position: i,
  }));
}

/** "2026-12-06T09:00" local value for a datetime-local input (Asia/Dhaka). */
function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}
