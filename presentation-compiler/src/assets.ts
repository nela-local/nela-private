import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import type { AssetSpec, Diagnostic } from "./types.js";

export interface ResolvedAsset {
  id: string;
  path: string;
  alt?: string;
}

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"]);

export function resolveAssets(
  assets: AssetSpec[] | undefined,
  assetRoot: string,
  referenced: Set<string>,
): { assets: Map<string, ResolvedAsset>; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const resolved = new Map<string, ResolvedAsset>();
  const root = path.resolve(assetRoot);
  for (const asset of assets ?? []) {
    if (!asset || asset.type !== "image" || !asset.id || !asset.path) {
      diagnostics.push({
        code: "INVALID_ASSET",
        path: `assets.${asset?.id ?? "?"}`,
        message: "Asset requires id, type image, and a relative path",
        severity: "error",
      });
      continue;
    }
    if (path.isAbsolute(asset.path) || asset.path.split(/[\\/]/).includes("..")) {
      diagnostics.push({
        code: "UNSAFE_ASSET_PATH",
        path: `assets.${asset.id}.path`,
        message: "Asset paths must be relative to the asset root and must not contain ..",
        severity: "error",
      });
      continue;
    }
    const ext = path.extname(asset.path).toLowerCase();
    if (!IMAGE_EXT.has(ext)) {
      diagnostics.push({
        code: "UNSUPPORTED_ASSET",
        path: `assets.${asset.id}.path`,
        message: `Unsupported image type ${ext || "(none)"}`,
        severity: "error",
      });
      continue;
    }
    const full = path.resolve(root, asset.path);
    const relative = path.relative(root, full);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      diagnostics.push({
        code: "UNSAFE_ASSET_PATH",
        path: `assets.${asset.id}.path`,
        message: "Asset path escapes the asset root",
        severity: "error",
      });
      continue;
    }
    if (!existsSync(full)) {
      diagnostics.push({
        code: "MISSING_ASSET",
        path: `assets.${asset.id}`,
        message: `Asset file not found: ${asset.path}`,
        severity: "error",
      });
      continue;
    }
    resolved.set(asset.id, { id: asset.id, path: realpathSync(full), alt: asset.alt });
  }
  for (const id of referenced) {
    if (!resolved.has(id)) {
      diagnostics.push({
        code: "MISSING_ASSET",
        path: `asset:${id}`,
        message: `Slide references unknown asset ${id}`,
        severity: "error",
      });
    }
  }
  return { assets: resolved, diagnostics };
}

export function referencedAssetIds(slides: { asset_id?: string; asset_ids?: string[]; elements?: { asset_id?: string }[] }[]): Set<string> {
  const ids = new Set<string>();
  for (const slide of slides) {
    if (slide.asset_id) ids.add(slide.asset_id);
    slide.asset_ids?.forEach((id) => ids.add(id));
    slide.elements?.forEach((element) => {
      if (element.asset_id) ids.add(element.asset_id);
    });
  }
  return ids;
}
