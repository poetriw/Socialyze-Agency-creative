import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MAX_DELIVERABLE_FILE_BYTES,
  validateDeliverableFile,
  resolveSafeUploadPath,
  saveDeliverableBuffer,
  deleteDeliverableDiskFile,
  buildContentDisposition,
  formatFileSize,
  getDeliverableFileCategory,
  getDeliverableFileLabel,
} from './deliverables';

test('validateDeliverableFile accepts safe deliverable formats and rejects executable or oversized files', () => {
  for (const name of ['brand-guide.pdf', 'logo.png', 'reel-final.mp4', 'brief.docx', 'assets.zip', 'ui.fig']) {
    const res = validateDeliverableFile({ originalname: name, size: 1024 });
    assert.equal(res.ok, true, `expected ${name} to be allowed`);
  }

  for (const bad of ['payload.html', 'shell.js', 'virus.exe', 'index.php', 'noext']) {
    const res = validateDeliverableFile({ originalname: bad, size: 1024 });
    assert.equal(res.ok, false, `expected ${bad} to be rejected`);
  }

  const empty = validateDeliverableFile({ originalname: 'empty.pdf', size: 0 });
  assert.equal(empty.ok, false);

  const oversized = validateDeliverableFile({
    originalname: 'huge.mp4',
    size: MAX_DELIVERABLE_FILE_BYTES + 1,
  });
  assert.equal(oversized.ok, false);
});

test('resolveSafeUploadPath confines UUID filenames and rejects path traversal', () => {
  const root = path.join(os.tmpdir(), 'socialyze-test-uploads');
  const valid = resolveSafeUploadPath('123e4567-e89b-12d3-a456-426614174000.pdf', root);
  assert.ok(valid);
  assert.equal(valid!.startsWith(path.resolve(root) + path.sep), true);

  assert.equal(resolveSafeUploadPath('../secret.pdf', root), null);
  assert.equal(resolveSafeUploadPath('sub/123e4567-e89b-12d3-a456-426614174000.pdf', root), null);
  assert.equal(resolveSafeUploadPath('arbitrary_name.pdf', root), null);
  assert.equal(resolveSafeUploadPath('', root), null);
});

test('saveDeliverableBuffer and deleteDeliverableDiskFile manage disk files safely', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'socialyze-deliv-'));
  try {
    const saved = saveDeliverableBuffer(Buffer.from('PDF-TEST-CONTENT'), '.pdf', tempRoot);
    assert.match(saved.storedName, /^[a-f0-9-]+\.pdf$/i);
    assert.equal(fs.existsSync(saved.filePath), true);
    assert.equal(fs.readFileSync(saved.filePath, 'utf8'), 'PDF-TEST-CONTENT');

    const deleted = deleteDeliverableDiskFile(saved.storedName, tempRoot);
    assert.equal(deleted, true);
    assert.equal(fs.existsSync(saved.filePath), false);
    assert.equal(deleteDeliverableDiskFile(saved.storedName, tempRoot), false);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('buildContentDisposition enforces attachment and strips header injection characters', () => {
  const header = buildContentDisposition('Brand Guide\r\nX-Injected: "bad".pdf');
  assert.ok(header.startsWith('attachment; filename="'));
  assert.equal(header.includes('\r'), false);
  assert.equal(header.includes('\n'), false);
  assert.ok(header.includes("filename*=UTF-8''"));
});

test('formatFileSize and deliverable file category/label helpers format cleanly', () => {
  assert.equal(formatFileSize(512), '512 B');
  assert.equal(formatFileSize(2048), '2.0 KB');
  assert.equal(formatFileSize(2 * 1024 * 1024), '2.00 MB');

  assert.equal(getDeliverableFileCategory('guide.pdf'), 'pdf');
  assert.equal(getDeliverableFileCategory('banner.png'), 'image');
  assert.equal(getDeliverableFileCategory('promo.mp4'), 'video');
  assert.equal(getDeliverableFileCategory('deck.pptx'), 'document');
  assert.equal(getDeliverableFileCategory('assets.zip'), 'archive');
  assert.equal(getDeliverableFileCategory('logo.ai'), 'design');
  assert.equal(getDeliverableFileLabel('guide.pdf'), 'PDF');
});
