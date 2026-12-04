import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MAX_DELIVERABLE_FILE_BYTES = 15 * 1024 * 1024; // 15 MB per file
export const MAX_DELIVERABLE_FILES_PER_UPLOAD = 10;

export const ALLOWED_DELIVERABLE_EXTENSIONS = new Set<string>([
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.svg',
  '.mp4',
  '.mov',
  '.webm',
  '.avi',
  '.mkv',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.txt',
  '.csv',
  '.zip',
  '.rar',
  '.7z',
  '.ai',
  '.psd',
  '.fig',
  '.eps',
]);

export type DeliverableFileCategory = 'pdf' | 'image' | 'video' | 'document' | 'archive' | 'design' | 'other';

export function getDeliverableUploadsDir(): string {
  const baseDir =
    process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME
      ? path.join(os.tmpdir(), 'socialyze-data')
      : path.resolve(process.cwd(), '.data');
  return path.join(baseDir, 'uploads');
}

export function sanitizeDisplayFilename(rawName: string): string {
  const base = path.basename(String(rawName || 'file'))
    .replace(/[\r\n\t\x00-\x1f\x7f"]/g, '')
    .replace(/[\\/]+/g, '_')
    .trim();
  if (!base || base === '.' || base === '..') {
    return 'hasil-project';
  }
  return base.slice(0, 180);
}

export function getSafeExtension(rawName: string): string {
  const clean = sanitizeDisplayFilename(rawName);
  const ext = path.extname(clean).toLowerCase();
  if (!ext || !/^\.[a-z0-9]{1,8}$/.test(ext)) return '';
  return ext;
}

export function validateDeliverableFile(input: {
  originalname: string;
  mimetype?: string;
  size: number;
}): { ok: true; ext: string; displayName: string } | { ok: false; error: string } {
  const displayName = sanitizeDisplayFilename(input.originalname);
  const ext = getSafeExtension(displayName);

  if (!ext || !ALLOWED_DELIVERABLE_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      error: `Format file "${displayName}" tidak didukung. Gunakan PDF, gambar, video, dokumen Office, desain, atau arsip ZIP/RAR.`,
    };
  }

  if (!Number.isFinite(input.size) || input.size <= 0) {
    return { ok: false, error: `File "${displayName}" kosong.` };
  }

  if (input.size > MAX_DELIVERABLE_FILE_BYTES) {
    return {
      ok: false,
      error: `Ukuran file "${displayName}" melebihi batas maksimal 15 MB.`,
    };
  }

  return { ok: true, ext, displayName };
}

export function resolveSafeUploadPath(
  storedName: string,
  uploadsDir: string = getDeliverableUploadsDir()
): string | null {
  const cleanName = path.basename(String(storedName || '').trim());
  if (!cleanName || cleanName !== storedName || !/^[a-f0-9-]+\.[a-z0-9]{1,8}$/i.test(cleanName)) {
    return null;
  }
  const resolvedRoot = path.resolve(uploadsDir);
  const resolvedTarget = path.resolve(resolvedRoot, cleanName);
  if (!resolvedTarget.startsWith(resolvedRoot + path.sep)) {
    return null;
  }
  return resolvedTarget;
}

export function saveDeliverableBuffer(
  buffer: Buffer,
  ext: string,
  uploadsDir: string = getDeliverableUploadsDir()
): { storedName: string; filePath: string } {
  const safeExt = ext.startsWith('.') ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
  const storedName = `${crypto.randomUUID()}${safeExt}`;
  const filePath = resolveSafeUploadPath(storedName, uploadsDir);
  if (!filePath) {
    throw new Error('Nama file penyimpanan tidak valid.');
  }
  fs.mkdirSync(uploadsDir, { recursive: true });
  fs.writeFileSync(filePath, buffer);
  return { storedName, filePath };
}

export function deleteDeliverableDiskFile(
  storedName: string,
  uploadsDir: string = getDeliverableUploadsDir()
): boolean {
  const filePath = resolveSafeUploadPath(storedName, uploadsDir);
  if (!filePath) return false;
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function buildContentDisposition(displayName: string): string {
  const safe = sanitizeDisplayFilename(displayName);
  const asciiFallback = safe.replace(/[^\x20-\x7e]/g, '_').replace(/["\\;]/g, '_') || 'hasil-project';
  const encoded = encodeURIComponent(safe);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

export function formatFileSize(bytes: number): string {
  const n = Number.isFinite(bytes) && bytes >= 0 ? bytes : 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function getDeliverableFileCategory(filename: string, mimeType = ''): DeliverableFileCategory {
  const ext = getSafeExtension(filename);
  const mime = mimeType.toLowerCase();
  if (ext === '.pdf' || mime === 'application/pdf') return 'pdf';
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(ext) || mime.startsWith('image/')) {
    return 'image';
  }
  if (['.mp4', '.mov', '.webm', '.avi', '.mkv'].includes(ext) || mime.startsWith('video/')) {
    return 'video';
  }
  if (['.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.txt', '.csv'].includes(ext)) {
    return 'document';
  }
  if (['.zip', '.rar', '.7z'].includes(ext)) return 'archive';
  if (['.ai', '.psd', '.fig', '.eps'].includes(ext)) return 'design';
  return 'other';
}

export function getDeliverableFileLabel(filename: string, mimeType = ''): string {
  const ext = getSafeExtension(filename);
  if (ext) return ext.slice(1).toUpperCase();
  const cat = getDeliverableFileCategory(filename, mimeType);
  return cat.toUpperCase();
}
