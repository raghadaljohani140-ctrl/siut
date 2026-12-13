'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL,
      pass_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS profiles (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      full_name TEXT DEFAULT '',
      headline TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      contact_email TEXT DEFAULT '',
      linkedin_url TEXT DEFAULT '',
      city TEXT DEFAULT '',
      years_experience TEXT DEFAULT '',
      expected_salary TEXT DEFAULT '',
      notice_period TEXT DEFAULT '',
      work_authorization TEXT DEFAULT '',
      cv_text TEXT DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      company TEXT DEFAULT '',
      url TEXT DEFAULT '',
      description TEXT DEFAULT '',
      questions TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'saved',
      score INTEGER DEFAULT 0,
      matched TEXT DEFAULT '[]',
      missing TEXT DEFAULT '[]',
      summary TEXT DEFAULT '',
      cover_letter TEXT DEFAULT '',
      answers TEXT DEFAULT '[]',
      notes TEXT DEFAULT '',
      follow_up_on TEXT DEFAULT '',
      applied_at TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS jobs_user ON jobs(user_id, updated_at);
  `);
  return db;
}

module.exports = { openDb };
