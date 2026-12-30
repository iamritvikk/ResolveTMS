import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const statuses = ['Received', 'Investigating', 'Verifying fix', 'Waiting for client', 'Resolved'];
export const priorities = ['Low', 'Normal', 'High', 'Urgent'];
export const steps = ['Attended', 'Resolved', 'Checked', 'Sent', 'Deployed'];
export const now = () => new Date().toISOString();

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  return salt + ':' + scryptSync(password, salt, 64).toString('hex');
}

export function verifyPassword(password, stored) {
  const [salt, expected] = stored.split(':');
  return timingSafeEqual(scryptSync(password, salt, 64), Buffer.from(expected, 'hex'));
}

export function openDatabase(directory) {
  mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(join(directory, 'resolve.sqlite'));
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS workspaces (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, next_ticket INTEGER NOT NULL DEFAULT 1
    ) STRICT;
    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      name TEXT NOT NULL, UNIQUE(workspace_id, name)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY, workspace_id INTEGER REFERENCES workspaces(id), name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE, password TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('client', 'manager', 'support')),
      CHECK((role = 'support') = (workspace_id IS NULL))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS support_access (
      user_id INTEGER NOT NULL REFERENCES users(id), workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      PRIMARY KEY(user_id, workspace_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS administrators (
      user_id INTEGER PRIMARY KEY REFERENCES users(id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS repositories (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id),
      owner TEXT NOT NULL, name TEXT NOT NULL, ref TEXT NOT NULL DEFAULT '',
      token TEXT, updated_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS tickets (
      id TEXT PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      number INTEGER NOT NULL, project_id INTEGER NOT NULL REFERENCES projects(id),
      requester_id INTEGER NOT NULL REFERENCES users(id), assignee_id INTEGER REFERENCES users(id),
      title TEXT NOT NULL, description TEXT NOT NULL, category TEXT NOT NULL, status TEXT NOT NULL,
      priority TEXT NOT NULL, checklist TEXT NOT NULL DEFAULT '[]', reminder INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
      resolution TEXT, rating INTEGER CHECK(rating BETWEEN 1 AND 5), feedback TEXT,
      UNIQUE(workspace_id, number)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY, ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      kind TEXT NOT NULL, user_id INTEGER REFERENCES users(id), title TEXT NOT NULL,
      body TEXT NOT NULL, created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS ticket_events ON events(ticket_id, id);
    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      name TEXT NOT NULL, size INTEGER NOT NULL, content BLOB NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS ticket_files ON files(ticket_id);
    CREATE TABLE IF NOT EXISTS mail (
      id INTEGER PRIMARY KEY, ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      kind TEXT NOT NULL, recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
      state TEXT NOT NULL, created_at TEXT NOT NULL, error TEXT
    ) STRICT;
  `);
  return db;
}

export function transaction(db, operation) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function event(db, ticket, kind, user, title, body) {
  db.prepare('INSERT INTO events(ticket_id,kind,user_id,title,body,created_at) VALUES (?,?,?,?,?,?)')
    .run(ticket, kind, user, title, body, now());
}

export function seedDatabase(db, { local, bootstrapPath, adminEmail, adminPassword }) {
  if (!db.prepare('SELECT COUNT(*) AS total FROM users').get().total && bootstrapPath) seedWorkspaces(db, bootstrapPath);
  if (db.prepare('SELECT 1 FROM administrators LIMIT 1').get()) return;
  if (adminEmail || adminPassword) {
    if (!validEmail(adminEmail) || !validPassword(adminPassword)) {
      throw new Error('Set RESOLVE_ADMIN_EMAIL and a RESOLVE_ADMIN_PASSWORD of 12 to 256 characters for first setup.');
    }
    transaction(db, () => {
      const email = adminEmail.trim().toLowerCase();
      let user = db.prepare('SELECT id,role FROM users WHERE email=?').get(email);
      if (user && user.role !== 'support') throw new Error('Use a separate admin email, distinct from client accounts.');
      if (user) {
        db.prepare('UPDATE users SET password=? WHERE id=?').run(hashPassword(adminPassword), user.id);
        db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);
      } else {
        const id = db.prepare("INSERT INTO users(name,email,password,role) VALUES (?,?,?,'support')")
          .run('Administrator', email, hashPassword(adminPassword)).lastInsertRowid;
        user = { id: Number(id) };
      }
      db.prepare('INSERT INTO administrators(user_id) VALUES (?)').run(user.id);
      db.prepare('INSERT OR IGNORE INTO support_access(user_id,workspace_id) SELECT ?,id FROM workspaces').run(user.id);
    });
    return;
  }
  if (local) {
    const existing = db.prepare("SELECT id FROM users WHERE email='support@resolve.example' AND role='support'").get();
    if (existing) {
      db.prepare('INSERT INTO administrators(user_id) VALUES (?)').run(existing.id);
      return;
    }
  }
  throw new Error('Configure first-run admin credentials with RESOLVE_ADMIN_EMAIL and RESOLVE_ADMIN_PASSWORD, or mark a support account admin in the bootstrap file.');
}

function validEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 250;
}
function validPassword(password) {
  return typeof password === 'string' && password.length >= 12 && password.length <= 256;
}
function seedWorkspaces(db, bootstrapPath) {
  const configuration = JSON.parse(readFileSync(bootstrapPath, 'utf8'));
  if (!configuration.workspaces?.length || !configuration.users?.some(user => user.role === 'support')) {
    throw new Error('Bootstrap needs at least one workspace and one support user.');
  }
  transaction(db, () => {
    const insertWorkspace = db.prepare('INSERT INTO workspaces(name) VALUES (?)');
    const insertProject = db.prepare('INSERT INTO projects(workspace_id,name) VALUES (?,?)');
    const insertUser = db.prepare('INSERT INTO users(workspace_id,name,email,password,role) VALUES (?,?,?,?,?)');
    const grant = db.prepare('INSERT INTO support_access(user_id,workspace_id) VALUES (?,?)');
    const workspaceIds = new Map();
    for (const workspace of configuration.workspaces) {
      if (!workspace.name?.trim() || !workspace.projects?.length) throw new Error('Each workspace needs a name and project.');
      const id = Number(insertWorkspace.run(workspace.name).lastInsertRowid);
      workspaceIds.set(workspace.name, id);
      for (const project of workspace.projects) {
        insertProject.run(id, project);
      }
    }
    for (const user of configuration.users) {
      if (!user.name?.trim() || !validEmail(user.email) || !validPassword(user.password)) {
        throw new Error('Bootstrap users need a name, email and a password of 12 to 256 characters.');
      }
      if (user.role === 'support' ? !user.workspaces?.length : !workspaceIds.has(user.workspace)) {
        throw new Error('Every bootstrap user needs workspace access.');
      }
      const email = user.email.trim().toLowerCase();
      const id = Number(insertUser.run(workspaceIds.get(user.workspace) ?? null, user.name, email, hashPassword(user.password), user.role).lastInsertRowid);
      if (user.role === 'support') for (const workspace of user.workspaces) grant.run(id, workspaceIds.get(workspace));
      if (user.admin === true && user.role === 'support') db.prepare('INSERT INTO administrators(user_id) VALUES (?)').run(id);
    }
  });
}
