'use strict';
// AES-256-GCM encryption for secrets stored in the database (e.g. the Gmail app password).
// The key lives in a file next to the database (created on first use, readable only by the app).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

let cachedKey = null;

function key() {
  if (cachedKey) return cachedKey;
  if (process.env.SECRET_KEY) return (cachedKey = crypto.createHash('sha256').update(process.env.SECRET_KEY).digest());
  const dbFile = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'siut.db');
  const file = path.join(dbFile === ':memory:' ? require('node:os').tmpdir() : path.dirname(dbFile), 'secret.key');
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, crypto.randomBytes(32).toString('base64'), { mode: 0o600, flag: 'wx' });
  }
  return (cachedKey = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64'));
}

function encrypt(text) {
  if (!text) return '';
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join(':');
}

// Returns '' when the value cannot be decrypted (e.g. the key file was replaced); the user re-enters it.
function decrypt(blob) {
  if (!blob) return '';
  try {
    const [v, iv, tag, enc] = String(blob).split(':');
    if (v !== 'v1') return '';
    const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(enc, 'base64')), d.final()]).toString('utf8');
  } catch {
    return '';
  }
}

module.exports = { encrypt, decrypt };
