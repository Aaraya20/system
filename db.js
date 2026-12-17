const fs = require('fs');
const path = require('path');

const usePostgres = Boolean(process.env.DATABASE_URL);

let pgPool = null;
let sqliteDb = null;

function convertPlaceholders(sql) {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

async function query(sql, params = []) {
  if (usePostgres) {
    const res = await pgPool.query(convertPlaceholders(sql), params);
    return res.rows;
  }
  const stmt = sqliteDb.prepare(sql);
  const trimmed = sql.trim().toUpperCase();
  if (trimmed.startsWith('SELECT') || trimmed.startsWith('PRAGMA')) {
    return stmt.all(...params);
  }
  stmt.run(...params);
  return [];
}

async function getOne(sql, params = []) {
  const rows = await query(sql, params);
  return rows[0] || null;
}

async function run(sql, params = []) {
  if (usePostgres) {
    return pgPool.query(convertPlaceholders(sql), params);
  }
  const stmt = sqliteDb.prepare(sql);
  return stmt.run(...params);
}

async function initDb() {
  if (usePostgres) {
    const { Pool } = require('pg');
    const isLocal = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL);
    pgPool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: isLocal ? false : { rejectUnauthorized: false },
    });
  } else {
    const { DatabaseSync } = require('node:sqlite');
    const dbPath = process.env.SQLITE_PATH || path.join(__dirname, 'data', 'village.db');
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    sqliteDb = new DatabaseSync(dbPath);
    sqliteDb.exec('PRAGMA journal_mode = WAL;');
    sqliteDb.exec('PRAGMA foreign_keys = ON;');
  }

  const schemaStatements = [
    `CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member',
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS villages (
      id TEXT PRIMARY KEY,
      n TEXT NOT NULL,
      tb TEXT NOT NULL DEFAULT '',
      am TEXT NOT NULL DEFAULT '',
      pv TEXT NOT NULL DEFAULT '',
      em TEXT NOT NULL DEFAULT '',
      ph TEXT NOT NULL DEFAULT '',
      md TEXT NOT NULL DEFAULT '',
      s TEXT NOT NULL DEFAULT 'ยังไม่ได้โทร',
      nt TEXT NOT NULL DEFAULT '',
      a TEXT NOT NULL DEFAULT '',
      c TEXT NOT NULL DEFAULT '',
      updated_by TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT ''
    )`,
    `CREATE TABLE IF NOT EXISTS visits (
      id TEXT PRIMARY KEY,
      vid TEXT NOT NULL,
      date TEXT NOT NULL,
      updated_by TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT ''
    )`,
    `CREATE TABLE IF NOT EXISTS trials (
      id TEXT PRIMARY KEY,
      n TEXT NOT NULL,
      tb TEXT NOT NULL DEFAULT '',
      am TEXT NOT NULL DEFAULT '',
      pv TEXT NOT NULL DEFAULT '',
      ph TEXT NOT NULL DEFAULT '',
      em TEXT NOT NULL DEFAULT '',
      vs_json TEXT NOT NULL DEFAULT '[]',
      a TEXT NOT NULL DEFAULT '',
      c TEXT NOT NULL DEFAULT '',
      start_date TEXT NOT NULL,
      p TEXT NOT NULL DEFAULT '',
      stage TEXT NOT NULL DEFAULT 'trial',
      edited TEXT NOT NULL DEFAULT '',
      qt_json TEXT NOT NULL DEFAULT '',
      rc TEXT NOT NULL DEFAULT '',
      amt REAL DEFAULT NULL,
      rc_date TEXT NOT NULL DEFAULT '',
      voided_json TEXT NOT NULL DEFAULT '[]',
      updated_by TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT ''
    )`,
    `CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT ''
    )`
  ];

  for (const stmt of schemaStatements) {
    await run(stmt);
  }
}

async function closeDb() {
  if (pgPool) {
    await pgPool.end();
    pgPool = null;
  }
  if (sqliteDb) {
    sqliteDb.close();
    sqliteDb = null;
  }
}

module.exports = {
  usePostgres,
  initDb,
  closeDb,
  query,
  getOne,
  run,
};