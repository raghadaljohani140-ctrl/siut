'use strict';
// Extract plain text from an uploaded CV: PDF (via poppler's pdftotext), DOCX (built-in zip reader) or TXT.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');

class ExtractError extends Error { constructor(status, message) { super(message); this.status = status; } }

function cleanText(t) {
  return String(t)
    .replace(/[‎‏‪-‮⁦-⁩﻿]/g, '') // bidi controls
    .replace(/­/g, '')
    // pdftotext splits the lam-alef ligature as alef + lam ("األمن" → "الأمن", "مجاالت" → "مجالات")
    .replace(/ا([أإآا])ل/g, 'ال$1')
    .replace(/\f/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function pdfToText(buf) {
  return new Promise((resolve, reject) => {
    const tmp = path.join(os.tmpdir(), `siut-${crypto.randomBytes(8).toString('hex')}.pdf`);
    fs.writeFileSync(tmp, buf, { mode: 0o600 });
    execFile('pdftotext', ['-enc', 'UTF-8', '-q', tmp, '-'], { timeout: 20000, maxBuffer: 5 * 1024 * 1024 }, (err, stdout) => {
      fs.rm(tmp, { force: true }, () => {});
      if (err && err.code === 'ENOENT') return reject(new ExtractError(501, 'قراءة ملفات PDF غير مفعّلة على الخادم (poppler-utils غير مثبّت)'));
      if (err) return reject(new ExtractError(422, 'تعذّرت قراءة ملف PDF — تأكد أنه ليس صورة ممسوحة ضوئياً'));
      resolve(stdout);
    });
  });
}

// Minimal ZIP reader: finds one entry via the central directory and inflates it.
function readZipEntry(buf, name) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new ExtractError(422, 'ملف Word غير صالح');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const entry = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (entry === name) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + csize);
      if (method === 0) return data;
      if (method === 8) return zlib.inflateRawSync(data, { maxOutputLength: 20 * 1024 * 1024 });
      throw new ExtractError(422, 'صيغة ضغط غير مدعومة في ملف Word');
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  throw new ExtractError(422, 'ملف Word غير صالح');
}

function docxToText(buf) {
  const xml = readZipEntry(buf, 'word/document.xml').toString('utf8');
  return xml
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:br\/>|<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

async function extractCv(buf, filename = '') {
  if (!buf || !buf.length) throw new ExtractError(400, 'الملف فارغ');
  const ext = path.extname(String(filename)).toLowerCase();
  let text;
  if (buf.subarray(0, 5).toString() === '%PDF-') text = await pdfToText(buf);
  else if (buf.readUInt32LE(0) === 0x04034b50 && (ext === '.docx' || ext === '')) text = docxToText(buf);
  else if (['.txt', '.md', ''].includes(ext) && !buf.includes(0)) text = buf.toString('utf8');
  else throw new ExtractError(415, 'الصيغة غير مدعومة — ارفع PDF أو Word (docx) أو نص');
  text = cleanText(text);
  if (text.length < 30) throw new ExtractError(422, 'لم أجد نصاً في الملف — ربما هو صورة ممسوحة ضوئياً. الصق النص يدوياً');
  return text.slice(0, 30000);
}

module.exports = { extractCv, cleanText, ExtractError };
