import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { openDb } from '../src/db.js';
import { startApp, signIn } from './helpers.js';
import { autoCategorize } from '../../shared/categorize.js';


const headers = { 'Content-Type': 'application/json' };
const json = async (res) => ({ status: res.status, body: await res.json() });
const get = (app, url) => app.fetch(url).then(json);
const post = (app, url, body) => app.fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });

function addTx(db, accountId, category) {
  db.prepare("INSERT INTO transactions (account_id, date, description, category, amount) VALUES (?, '2026-09-01', 'x', ?, -10)")
    .run(accountId, category);
}

const categoriesOf = (db, accountId) => db.prepare('SELECT category FROM transactions WHERE account_id = ? ORDER BY id')
  .all(accountId).map(r => r.category);

test('one category list, with counts across accounts, whichever budget account is loaded', async (t) => {
  const app = await startApp();
  t.after(app.close);
  const joint = (await json(await post(app, '/api/accounts', { name: 'Joint' }))).body.id;
  addTx(app.db, 'default', 'Groceries');
  addTx(app.db, 'default', 'Groceries');
  addTx(app.db, joint, 'Groceries');
  addTx(app.db, joint, 'Rent');
  assert.equal((await post(app, '/api/categories', { name: 'Gifts' })).status, 201);
  assert.equal((await post(app, '/api/categories', { name: 'Gifts' })).status, 201, 'adding twice is harmless');

  const expected = [
    { name: 'Gifts', count: 0, leftOut: false },
    { name: 'Groceries', count: 3, leftOut: false },
    { name: 'Rent', count: 1, leftOut: false },
  ];
  assert.deepEqual((await get(app, '/api/categories')).body, expected);
  assert.deepEqual((await get(app, '/api/accounts/default/data')).body.categories, expected);
  assert.deepEqual((await get(app, `/api/accounts/${joint}/data`)).body.categories, expected);

  assert.equal((await app.fetch(`/api/accounts/${joint}`, { method: 'DELETE' })).status, 204);
  assert.deepEqual((await get(app, '/api/categories')).body, [{ name: 'Gifts', count: 0, leftOut: false }, { name: 'Groceries', count: 2, leftOut: false }],
    'a custom category outlives the account it was added from');
});

test('rename and delete reach every budget account', async (t) => {
  const app = await startApp();
  t.after(app.close);
  const joint = (await json(await post(app, '/api/accounts', { name: 'Joint' }))).body.id;
  addTx(app.db, 'default', 'Groceries');
  addTx(app.db, joint, 'Groceries');
  addTx(app.db, joint, 'Rent');
  await post(app, '/api/rules', { pattern: 'carrefour', category: 'Groceries' });
  await post(app, '/api/categories', { name: 'Food' });

  // renaming onto an existing custom category merges into it
  const renamed = await json(await post(app, '/api/categories/rename', { from: 'Groceries', to: 'Food' }));
  assert.deepEqual(renamed.body, { transactions: 2, rules: 1 });
  assert.deepEqual(categoriesOf(app.db, 'default'), ['Food']);
  assert.deepEqual(categoriesOf(app.db, joint), ['Food', 'Rent']);
  assert.deepEqual(app.db.prepare('SELECT name FROM custom_categories').all(), [{ name: 'Food' }]);

  assert.equal((await post(app, '/api/categories/delete', { category: 'Food', replacement: 'Food' })).status, 400);
  const deleted = await json(await post(app, '/api/categories/delete', { category: 'Food', replacement: 'Uncategorized' }));
  assert.deepEqual(deleted.body, { transactions: 2, rules: 1 });
  assert.deepEqual(categoriesOf(app.db, 'default'), ['Uncategorized']);
  assert.deepEqual(categoriesOf(app.db, joint), ['Uncategorized', 'Rent']);
  assert.deepEqual((await get(app, '/api/categories')).body, [{ name: 'Rent', count: 1, leftOut: false }, { name: 'Uncategorized', count: 2, leftOut: false }]);
});

const leftOutOf = async (app) => Object.fromEntries((await get(app, '/api/categories')).body.map(c => [c.name, c.leftOut]));

test('a category can be left out of income and spending, and rename and delete carry the flag', async (t) => {
  const app = await startApp();
  t.after(app.close);
  addTx(app.db, 'default', 'Transfers');
  addTx(app.db, 'default', 'Groceries');
  assert.equal((await post(app, '/api/categories', { name: 'Savings top-up', leftOut: true })).status, 201);

  // a category only on transactions gets a custom row to hold the flag
  assert.deepEqual((await json(await post(app, '/api/categories/left-out', { name: 'Transfers', leftOut: true }))).body,
    { name: 'Transfers', leftOut: true });
  assert.deepEqual(await leftOutOf(app), { Groceries: false, 'Savings top-up': true, Transfers: true });
  assert.deepEqual((await get(app, '/api/accounts/default/data')).body.categories.find(c => c.name === 'Transfers'),
    { name: 'Transfers', count: 1, leftOut: true });

  await post(app, '/api/categories/left-out', { name: 'Savings top-up', leftOut: false });
  assert.equal((await leftOutOf(app))['Savings top-up'], false);

  await post(app, '/api/categories/rename', { from: 'Transfers', to: 'Moves' });
  assert.deepEqual(await leftOutOf(app), { Groceries: false, Moves: true, 'Savings top-up': false });
  // merging keeps it left out if either was, whichever way round
  await post(app, '/api/categories/rename', { from: 'Savings top-up', to: 'Moves' });
  assert.deepEqual(await leftOutOf(app), { Groceries: false, Moves: true });
  await post(app, '/api/categories/rename', { from: 'Groceries', to: 'Moves' });
  assert.deepEqual(await leftOutOf(app), { Moves: true });

  await post(app, '/api/categories/delete', { category: 'Moves', replacement: 'Uncategorized' });
  assert.deepEqual(await leftOutOf(app), { Uncategorized: false });
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM custom_categories').get().n, 0);

  for (const body of [{}, { name: 'X' }, { name: 'X', leftOut: 'yes' }, { name: ' ', leftOut: true }, { leftOut: true }]) {
    assert.equal((await post(app, '/api/categories/left-out', body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await post(app, '/api/categories', { name: 'Y', leftOut: 1 })).status, 400);
});

test("one household's flag does not reach another's category of the same name", async (t) => {
  const app = await startApp();
  t.after(app.close);
  const brother = signIn(app.db, 'brother');
  addTx(app.db, 'default', 'Transfers');
  await app.as(brother)('/api/categories/left-out', { method: 'POST', headers, body: JSON.stringify({ name: 'Transfers', leftOut: true }) });
  assert.deepEqual(await leftOutOf(app), { Transfers: false });
});

test('v9 migration adds the left-out flag to existing custom categories, off', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-categories-v9-'));
  const dbPath = path.join(dir, 'old.db');
  const schema = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/schema.sql'), 'utf8')
    .replace(/\n\s*-- money moved[^\n]*\n[^\n]*\n\s*left_out[^\n]*/, '');
  const old = new Database(dbPath);
  old.exec(schema);
  old.exec(`
    UPDATE meta SET value = '8' WHERE key = 'schema_version';
    INSERT INTO custom_categories (workspace_id, name) VALUES ('home', 'Gifts');
  `);
  assert.ok(!old.pragma('table_info(custom_categories)').some(c => c.name === 'left_out'), 'the v8 shape');
  old.close();

  const db = openDb(dbPath);
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  assert.deepEqual(db.prepare('SELECT name, left_out FROM custom_categories').all(), [{ name: 'Gifts', left_out: 0 }]);
  assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get().value, '9');
});

test('v4 migration merges the per-account custom categories into one list', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-categories-v4-'));
  const dbPath = path.join(dir, 'old.db');
  // a v3 database: today's schema with the per-account custom_categories table it replaced
  const schema = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/schema.sql'), 'utf8')
    .replace(/CREATE TABLE IF NOT EXISTS custom_categories \([\s\S]*?\n\);/, `
      CREATE TABLE IF NOT EXISTS custom_categories (
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        name       TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (account_id, name)
      );`);
  const old = new Database(dbPath);
  old.pragma('foreign_keys = ON');
  old.exec(schema);
  old.exec(`
    UPDATE meta SET value = '3' WHERE key = 'schema_version';
    INSERT INTO accounts (id, name) VALUES ('default', 'Main Account'), ('joint', 'Joint');
    INSERT INTO custom_categories (account_id, name, created_at) VALUES
      ('default', 'Gifts', '2026-09-02 00:00:00'),
      ('joint',   'Gifts', '2026-09-01 00:00:00'),
      ('joint',   'Pets',  '2026-09-03 00:00:00');
  `);
  old.close();

  const db = openDb(dbPath);
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  assert.deepEqual(db.pragma('table_info(custom_categories)').map(c => c.name), ['workspace_id', 'name', 'created_at', 'left_out']);
  assert.deepEqual(db.prepare('SELECT name, created_at FROM custom_categories ORDER BY name').all(), [
    { name: 'Gifts', created_at: '2026-09-01 00:00:00' },
    { name: 'Pets', created_at: '2026-09-03 00:00:00' },
  ]);
  assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get().value, '9');

  db.prepare("DELETE FROM accounts WHERE id = 'joint'").run();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM custom_categories').get().n, 2, 'no longer owned by an account');
});

test('a one-character rule is refused, and one already stored matches nothing', async (t) => {
  const app = await startApp();
  t.after(app.close);
  assert.equal((await post(app, '/api/rules', { pattern: 'a', category: 'Groceries' })).status, 400);
  assert.equal((await post(app, '/api/rules', { pattern: 'aldi', category: 'Groceries' })).status, 201);
  const rules = [{ pattern: 'e', category: 'Fun' }, { pattern: 'aldi', category: 'Groceries' }];
  assert.equal(autoCategorize('Netflix', rules), 'Uncategorized');
  assert.equal(autoCategorize('ALDI Nord', rules), 'Groceries');
});
