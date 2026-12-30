import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { event, hashPassword, now, openDatabase, priorities, seedDatabase, statuses, steps, transaction, verifyPassword } from './model.mjs';
import { parseRepository, protectToken, repositoryContents, repositoryKey, revealToken, validateRepositoryToken } from './github.mjs';

const directory = dirname(fileURLToPath(import.meta.url));
const local = process.argv.includes('--local') || process.argv.includes('--demo');
const dataDirectory = process.env.RESOLVE_DATA_DIR || join(directory, local ? 'data-demo' : 'data');
const db = openDatabase(dataDirectory);
seedDatabase(db, { local, bootstrapPath: process.env.RESOLVE_BOOTSTRAP_FILE,
  adminEmail: process.env.RESOLVE_ADMIN_EMAIL, adminPassword: process.env.RESOLVE_ADMIN_PASSWORD });
const githubKey = repositoryKey(dataDirectory);

const cookieName = 'resolve_session';
const sessionAge = 12 * 60 * 60;
const fileLimit = 10 * 1024 * 1024;
const lookup = `SELECT t.*,w.name AS workspace,p.name AS project,u.name AS requester,u.email AS requester_email,a.name AS assignee
  FROM tickets t JOIN workspaces w ON w.id=t.workspace_id JOIN projects p ON p.id=t.project_id
  JOIN users u ON u.id=t.requester_id LEFT JOIN users a ON a.id=t.assignee_id`;
const loginAttempts = new Map();
const fakePassword = hashPassword(randomUUID());
const supportRecipient = process.env.RESOLVE_SUPPORT_EMAIL || 'support@resolve.example';
const emailEnabled = !local && process.env.RESOLVE_EMAIL_DELIVERY === 'on';
const mailStatus = emailEnabled ? 'queued' : 'preview';
const emailConfig = {
  service_id: process.env.EMAILJS_SERVICE_ID,
  user_id: process.env.EMAILJS_PUBLIC_KEY,
  accessToken: process.env.EMAILJS_PRIVATE_KEY
};
const templates = { created: process.env.EMAILJS_CREATED_TEMPLATE_ID, resolved: process.env.EMAILJS_RESOLVED_TEMPLATE_ID };
if (emailEnabled && (![...Object.values(emailConfig), ...Object.values(templates)].every(Boolean) || !validEmail(process.env.RESOLVE_SUPPORT_EMAIL))) {
  throw new Error('Email delivery requires EmailJS server credentials, both template IDs and RESOLVE_SUPPORT_EMAIL.');
}
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']]
]);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
function fail(status, message) { throw new HttpError(status, message); }
function validEmail(value) { return typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value); }
function digest(value) { return createHash('sha256').update(value).digest('hex'); }
function clean(value, label, max, required = true) {
  const input = typeof value === 'string' ? value.trim() : '';
  if ((required && !input) || input.length > max) fail(400, label + ' must ' + (required ? 'contain 1 to ' : 'contain at most ') + max + ' characters.');
  return input;
}
function choice(value, allowed, label) {
  if (!allowed.includes(value)) fail(400, 'Choose a valid ' + label + '.');
  return value;
}
function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}
function cookie(value, age) {
  return cookieName + '=' + value + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + age +
    (process.env.RESOLVE_SECURE_COOKIE === 'on' ? '; Secure' : '');
}
function currentSession(request) {
  const match = /(?:^|;\s*)resolve_session=([a-f0-9]{64})(?:;|$)/.exec(request.headers.cookie || '');
  if (!match) return null;
  const tokenHash = digest(match[1]);
  return db.prepare(`SELECT u.*,s.token_hash,EXISTS (SELECT 1 FROM administrators a WHERE a.user_id=u.id) AS is_admin
    FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires>?`)
    .get(tokenHash, Date.now());
}
function scope(user, alias = 't') {
  if (user.role === 'support') return [alias + '.workspace_id IN (SELECT workspace_id FROM support_access WHERE user_id=?)', user.id];
  if (user.role === 'manager') return [alias + '.workspace_id=?', user.workspace_id];
  return [alias + '.workspace_id=? AND ' + alias + '.requester_id=?', user.workspace_id, user.id];
}
function workspaceScope(user) {
  return user.role === 'support'
    ? ['id IN (SELECT workspace_id FROM support_access WHERE user_id=?)', user.id]
    : ['id=?', user.workspace_id];
}
function requireAdmin(user) {
  if (user.role !== 'support' || !user.is_admin) fail(403, 'Administrator access required.');
}
function supportWorkspace(user, workspaceId) {
  if (user.role !== 'support') fail(404, 'Workspace not found.');
  const workspace = db.prepare(`SELECT w.id,w.name FROM workspaces w JOIN support_access a ON a.workspace_id=w.id
    WHERE w.id=? AND a.user_id=?`).get(workspaceId, user.id);
  if (!workspace) fail(404, 'Workspace not found.');
  return workspace;
}
function repositoryFor(workspaceId) {
  return db.prepare('SELECT owner,name,ref,token FROM repositories WHERE workspace_id=?').get(workspaceId);
}
function workspaceDetails(user, workspaceId) {
  const workspace = supportWorkspace(user, workspaceId);
  const repository = repositoryFor(workspaceId);
  return {
    ...workspace, repository: repository ? { owner: repository.owner, name: repository.name, ref: repository.ref, privateToken: Boolean(repository.token) } : null,
    accounts: user.is_admin?db.prepare("SELECT id,name,email,role FROM users WHERE workspace_id=? ORDER BY name,email").all(workspaceId):[]
  };
}
function storeRepository(workspaceId, repository, token) {
  const protectedToken = protectToken(token, githubKey, workspaceId);
  db.prepare(`INSERT INTO repositories(workspace_id,owner,name,ref,token,updated_at) VALUES (?,?,?,?,?,?)
    ON CONFLICT(workspace_id) DO UPDATE SET owner=excluded.owner,name=excluded.name,ref=excluded.ref,
    token=excluded.token,updated_at=excluded.updated_at`)
    .run(workspaceId, repository.owner, repository.name, repository.ref, protectedToken, now());
}
function connectionInput(input) {
  return { ...parseRepository(input.repository), ref: clean(input.branch, 'Branch', 200, false) };
}
async function createClient(user, input) {
  requireAdmin(user);
  const name = clean(input.workspace, 'Company name', 120);
  const project = clean(input.project, 'Project name', 120);
  const contact = clean(input.contact, 'Client name', 120);
  const email = clean(input.email, 'Client email', 250).toLowerCase();
  if (!validEmail(email)) fail(400, 'Enter a valid email for the client.');
  const repository = connectionInput(input);
  const token = validateRepositoryToken(input.token);
  const emailUsed = () => db.prepare('SELECT 1 FROM users WHERE email=?').get(email);
  const nameUsed = () => db.prepare('SELECT 1 FROM workspaces WHERE name=? COLLATE NOCASE').get(name);
  if (emailUsed()) fail(409, 'This email already has an account. Use a different client email.');
  if (nameUsed()) fail(409, 'A company with this name already exists.');
  const root = await repositoryContents(repository, '', token);
  if (root.type !== 'directory') fail(422, 'Choose a repository with files on the selected branch.');
  const password = randomBytes(18).toString('base64url');
  return transaction(db, () => {
    if (emailUsed() || nameUsed()) fail(409, 'The company name or client email already exists.');
    const id = Number(db.prepare('INSERT INTO workspaces(name) VALUES (?)').run(name).lastInsertRowid);
    db.prepare('INSERT INTO projects(workspace_id,name) VALUES (?,?)').run(id, project);
    db.prepare("INSERT INTO users(workspace_id,name,email,password,role) VALUES (?,?,?,?,'manager')")
      .run(id, contact, email, hashPassword(password));
    db.prepare('INSERT INTO support_access(user_id,workspace_id) VALUES (?,?)').run(user.id, id);
    storeRepository(id, repository, token);
    return { id, credentials: { email, password } };
  });
}
async function updateRepository(user, workspaceId, input) {
  requireAdmin(user);
  supportWorkspace(user, workspaceId);
  const repository = connectionInput(input);
  const original = repositoryFor(workspaceId);
  const supplied = validateRepositoryToken(input.token);
  const sameRepo = original && original.owner.toLowerCase() === repository.owner.toLowerCase() && original.name.toLowerCase() === repository.name.toLowerCase();
  const token = supplied || (sameRepo && input.removeToken !== true ? revealToken(original.token, githubKey, workspaceId) : '');
  const root = await repositoryContents(repository, '', token);
  if (root.type !== 'directory') fail(422, 'Choose a repository with files on the selected branch.');
  supportWorkspace(user, workspaceId);
  // Another administrator may have changed the connection during the GitHub check.
  if (JSON.stringify(repositoryFor(workspaceId)) !== JSON.stringify(original)) fail(409, 'The repository changed. Reload the workspace and try again.');
  storeRepository(workspaceId, repository, token);
  return workspaceDetails(user, workspaceId);
}
function resetClientPassword(user, workspaceId, accountId) {
  requireAdmin(user);
  return transaction(db, () => {
    supportWorkspace(user, workspaceId);
    const client = db.prepare("SELECT id,email FROM users WHERE id=? AND workspace_id=? AND role IN ('manager','client')").get(accountId, workspaceId);
    if (!client) fail(404, 'Client account not found.');
    const password = randomBytes(18).toString('base64url');
    db.prepare('UPDATE users SET password=? WHERE id=?').run(hashPassword(password), client.id);
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(client.id);
    return { email: client.email, password };
  });
}
function getTicket(user, id) {
  const [predicate, ...params] = scope(user);
  const ticket = db.prepare(lookup + ' WHERE t.id=? AND ' + predicate).get(id, ...params);
  if (!ticket) fail(404, 'Ticket not found.');
  return ticket;
}
function summary(ticket) {
  const checks = JSON.parse(ticket.checklist);
  return {
    id: ticket.id, ref: '#' + String(ticket.number).padStart(3, '0'), title: ticket.title,
    workspace: ticket.workspace, workspaceId: ticket.workspace_id, project: ticket.project, projectId: ticket.project_id,
    requester: ticket.requester, assignee: ticket.assignee, assigneeId: ticket.assignee_id, status: ticket.status, priority: ticket.priority,
    reminded: Boolean(ticket.reminder && !checks.includes('Attended') && ticket.status !== 'Resolved'), updatedAt: ticket.updated_at
  };
}
function detail(user, ticket) {
  const support = user.role === 'support';
  const events = db.prepare(`SELECT e.id,e.kind,e.title,e.body,e.created_at AS createdAt,u.name AS author,u.role
    FROM events e LEFT JOIN users u ON u.id=e.user_id WHERE e.ticket_id=? ${support ? '' : "AND e.kind <> 'note'"} ORDER BY e.id`).all(ticket.id);
  const view = {
    ...summary(ticket), revision: ticket.revision, description: ticket.description,
    category: ticket.category, resolution: ticket.status === 'Resolved' ? ticket.resolution : null,
    rating: ticket.rating, feedback: ticket.feedback, events,
    files: db.prepare('SELECT id,name,size FROM files WHERE ticket_id=? ORDER BY rowid').all(ticket.id)
  };
  if (!support) {
    view.canRemind = !JSON.parse(ticket.checklist).includes('Attended') && ticket.status !== 'Resolved' && !ticket.reminder;
    view.canRate = ticket.requester_id === user.id && ticket.status === 'Resolved' && !ticket.rating;
    return view;
  }
  view.checklist = JSON.parse(ticket.checklist);
  view.agents = db.prepare('SELECT u.id,u.name FROM users u JOIN support_access a ON a.user_id=u.id WHERE a.workspace_id=? ORDER BY u.name').all(ticket.workspace_id);
  view.emails = db.prepare('SELECT id,kind,recipient,subject,body,state,created_at AS createdAt FROM mail WHERE ticket_id=? ORDER BY id DESC').all(ticket.id);
  return view;
}

async function bytes(request, limit) {
  if (Number(request.headers['content-length']) > limit) fail(413, 'The request is too large.');
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) fail(413, 'The request is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function readJson(request) {
  if (!request.headers['content-type']?.startsWith('application/json')) fail(415, 'JSON is required.');
  const raw = await bytes(request, 128 * 1024);
  let value;
  try { value = JSON.parse(raw); } catch { fail(400, 'Invalid JSON.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, 'A JSON object is required.');
  return value;
}
async function readForm(request) {
  const type = request.headers['content-type'] || '';
  if (!type.startsWith('multipart/form-data;')) fail(415, 'A multipart form is required.');
  const raw = await bytes(request, 22 * 1024 * 1024);
  try { return await new Response(raw, { headers: { 'Content-Type': type } }).formData(); }
  catch { fail(400, 'Invalid multipart form.'); }
}
async function readFiles(form) {
  const files = form.getAll('attachments').filter(file => typeof file !== 'string' && file.name);
  if (files.length > 5) fail(400, 'Attach up to five files at a time.');
  let total = 0;
  const entries = [];
  for (const file of files) {
    if (!file.size || file.size > fileLimit) fail(400, 'Each file must be between 1 byte and 10 MB.');
    total += file.size;
    if (total > 20 * 1024 * 1024) fail(400, 'The selected files exceed 20 MB in total.');
    const name = clean(file.name.replace(/[\u0000-\u001f\u007f\\/]/g, '_').toWellFormed(), 'File name', 180);
    if (!/\.(pdf|png|jpe?g|webp|gif|txt|log|docx?|xlsx?|csv)$/i.test(name)) fail(400, 'Choose a document, image, spreadsheet or log file.');
    entries.push({ id: randomUUID(), name, size: file.size, content: Buffer.from(await file.arrayBuffer()) });
  }
  return entries;
}
function saveFiles(id, files) {
  const insert = db.prepare('INSERT INTO files(id,ticket_id,name,size,content) VALUES (?,?,?,?,?)');
  for (const file of files) insert.run(file.id, id, file.name, file.size, file.content);
}
function recordMail(ticket, kind, resolution = '') {
  const created = kind === 'created';
  const recipient = created ? supportRecipient : ticket.requester_email;
  const ref = '#' + String(ticket.number).padStart(3, '0');
  const subject = (created ? 'New support ticket ' : 'Your ticket was resolved ') + ref + ' · ' + ticket.title;
  const body = created
    ? ticket.requester + ' raised a ticket in ' + ticket.workspace + ' / ' + ticket.project + '.\n\n' + ticket.description
    : 'Hi ' + ticket.requester + ',\n\n' + resolution + '\n\nYou can see the update and rate your resolution in the support portal.';
  db.prepare('INSERT INTO mail(ticket_id,kind,recipient,subject,body,state,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(ticket.id, kind, recipient, subject, body, mailStatus, now());
}

async function signIn(request, response) {
  const peer = request.socket.remoteAddress;
  const realAddress = request.headers['x-real-ip'];
  const address = process.env.RESOLVE_TRUST_LOCAL_PROXY === 'on' && peer === '127.0.0.1'
    && typeof realAddress === 'string' && isIP(realAddress) ? realAddress : peer;
  const attempts = loginAttempts.get(address);
  if (attempts?.until > Date.now() && attempts.count >= 12) fail(429, 'Too many attempts. Try again in a few minutes.');
  const input = await readJson(request);
  const email = clean(input.email, 'Email', 250).toLowerCase();
  const password = typeof input.password === 'string' && input.password.length <= 256 ? input.password : '';
  const user = db.prepare('SELECT id,password FROM users WHERE email=?').get(email);
  if (!verifyPassword(password, user?.password || fakePassword) || !user || !password) {
    const recent = loginAttempts.get(address);
    loginAttempts.set(address, recent?.until > Date.now()
      ? { ...recent, count: recent.count + 1 } : { count: 1, until: Date.now() + 5 * 60_000 });
    fail(401, 'Email or password is incorrect.');
  }
  loginAttempts.delete(address);
  const old = currentSession(request);
  const token = randomBytes(32).toString('hex');
  transaction(db, () => {
    db.prepare('DELETE FROM sessions WHERE expires<? OR token_hash=?').run(Date.now(), old?.token_hash || '');
    db.prepare('INSERT INTO sessions(token_hash,user_id,expires) VALUES (?,?,?)')
      .run(digest(token), user.id, Date.now() + 1000 * sessionAge);
  });
  response.setHeader('Set-Cookie', cookie(token, sessionAge));
  json(response, 200, { ok: true });
}

function overview(user) {
  const [predicate, ...params] = scope(user);
  const [workspaces, ...workspaceParams] = workspaceScope(user);
  return {
    user: { id: user.id, email: user.email, name: user.name, role: user.role, workspaceId: user.workspace_id, admin: Boolean(user.is_admin) },
    workspaces: db.prepare('SELECT id,name FROM workspaces WHERE ' + workspaces + ' ORDER BY name').all(...workspaceParams),
    projects: db.prepare('SELECT p.id,p.workspace_id AS workspaceId,p.name FROM projects p WHERE p.workspace_id IN (SELECT id FROM workspaces WHERE ' + workspaces + ') ORDER BY p.name').all(...workspaceParams),
    tickets: db.prepare(lookup + ' WHERE ' + predicate + ' ORDER BY t.updated_at DESC,t.rowid DESC').all(...params).map(summary),
    mailMode: emailEnabled ? 'EmailJS delivery enabled' : 'Email preview'
  };
}
async function createTicket(user, request) {
  if (user.role === 'support') fail(403, 'Create client requests in the client portal.');
  const form = await readForm(request);
  const title = clean(form.get('title'), 'Title', 120);
  const description = clean(form.get('description'), 'Description', 5000);
  const category = choice(form.get('category'), ['Technical issue', 'Account access', 'Feature request', 'Other'], 'category');
  const project = db.prepare('SELECT id FROM projects WHERE id=? AND workspace_id=?').get(Number(form.get('project')), user.workspace_id);
  if (!project) fail(404, 'Project not found.');
  const files = await readFiles(form);
  const id = randomUUID();
  transaction(db, () => {
    const { number } = db.prepare('UPDATE workspaces SET next_ticket=next_ticket+1 WHERE id=? RETURNING next_ticket-1 AS number').get(user.workspace_id);
    db.prepare(`INSERT INTO tickets(id,workspace_id,number,project_id,requester_id,title,description,category,status,priority,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, user.workspace_id, number, project.id, user.id, title, description, category, 'Received', 'Normal', now(), now());
    saveFiles(id, files);
    event(db, id, 'status', user.id, 'Received', 'The ticket reached the support queue.');
    if (files.length) event(db, id, 'file', user.id, 'Evidence attached', files.map(file => file.name).join(', '));
    recordMail(getTicket(user, id), 'created');
  });
  return detail(user, getTicket(user, id));
}

function updateTicket(user, id, input) {
  return transaction(db, () => {
    const ticket = getTicket(user, id);
    const support = user.role === 'support';
    const checks = new Set(JSON.parse(ticket.checklist));
    switch (input.action) {
      case 'comment':
      case 'chat':
      case 'issue':
      case 'note': {
        if ((input.action === 'note' || input.action === 'issue') && !support) fail(403, 'Support access required.');
        const title = { comment: 'Public comment', chat: 'Chat message', issue: 'Issue report', note: 'Private note' }[input.action];
        event(db, id, input.action, user.id, title, clean(input.message, 'Message', 3000));
        break;
      }
      case 'remind':
        if (support) fail(403, 'Client access required.');
        if (ticket.reminder || checks.has('Attended') || ticket.status === 'Resolved') fail(409, 'This ticket already has an update or reminder.');
        db.prepare('UPDATE tickets SET reminder=1 WHERE id=?').run(id);
        event(db, id, 'reminder', user.id, 'Follow-up requested', 'The client asked support to review this unattended ticket.');
        break;
      case 'rating': {
        if (support || ticket.requester_id !== user.id) fail(403, 'Only the ticket requester can submit a rating.');
        if (ticket.status !== 'Resolved' || ticket.rating !== null) fail(409, 'A rating is available once per resolution.');
        if (!Number.isInteger(input.score) || input.score < 1 || input.score > 5) fail(400, 'Choose a rating from 1 to 5.');
        db.prepare('UPDATE tickets SET rating=?,feedback=? WHERE id=?')
          .run(input.score, clean(input.feedback, 'Feedback', 500, false), id);
        break;
      }
      case 'check': {
        if (!support) fail(403, 'Support access required.');
        const step = choice(input.step, steps, 'checklist step');
        if (step === 'Resolved') fail(400, 'Set ticket status to update the Resolved step.');
        if (typeof input.checked !== 'boolean') fail(400, 'Checklist value must be true or false.');
        if (input.checked) checks.add(step); else checks.delete(step);
        db.prepare('UPDATE tickets SET checklist=? WHERE id=?').run(JSON.stringify([...checks]), id);
        break;
      }
      case 'update': {
        if (!support) fail(403, 'Support access required.');
        if (input.revision !== ticket.revision) fail(409, 'This ticket changed. Refresh it and try again.');
        const status = choice(input.status, statuses, 'status');
        const priority = choice(input.priority, priorities, 'priority');
        const assignee = input.assigneeId ?? null;
        if (assignee !== null && (!Number.isInteger(assignee) || !db.prepare('SELECT 1 FROM support_access WHERE workspace_id=? AND user_id=?').get(ticket.workspace_id, assignee))) {
          fail(400, 'Choose a support agent with access to this workspace.');
        }
        const statusChanged = status !== ticket.status;
        const resolved = statusChanged && status === 'Resolved';
        const reopened = statusChanged && ticket.status === 'Resolved';
        let resolution = ticket.resolution;
        if (status !== 'Received') checks.add('Attended');
        if (resolved) {
          checks.add('Resolved');
          resolution = clean(input.resolution, 'Resolution summary', 2000);
          recordMail(ticket, 'resolved', resolution);
        }
        if (reopened) {
          checks.delete('Resolved');
          resolution = null;
        }
        db.prepare(`UPDATE tickets SET status=?,priority=?,assignee_id=?,checklist=?,resolution=?,
          rating=CASE WHEN ? THEN NULL ELSE rating END,feedback=CASE WHEN ? THEN NULL ELSE feedback END WHERE id=?`)
          .run(status, priority, assignee, JSON.stringify([...checks]), resolution, Number(reopened), Number(reopened), id);
        if (statusChanged) event(db, id, 'status', user.id, status, resolved ? resolution : 'Support updated the status.');
        if (priority !== ticket.priority) event(db, id, 'status', user.id, 'Priority updated', priority);
        break;
      }
      default: fail(400, 'Unknown ticket action.');
    }
    db.prepare('UPDATE tickets SET updated_at=?, revision=revision+1 WHERE id=?').run(now(), id);
    return detail(user, getTicket(user, id));
  });
}

let processingEmail = false;
if (emailEnabled) {
  db.prepare("UPDATE mail SET state='review',error='Delivery interrupted; check provider before retrying.' WHERE state='sending'").run();
  setInterval(async () => {
    if (processingEmail) return;
    const mail = db.prepare("SELECT * FROM mail WHERE state='queued' ORDER BY id LIMIT 1").get();
    if (!mail) return;
    processingEmail = true;
    db.prepare("UPDATE mail SET state='sending' WHERE id=?").run(mail.id);
    try {
      const reply = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(12_000),
        body: JSON.stringify({ ...emailConfig, template_id: templates[mail.kind], template_params: {
          to_email: mail.recipient, subject: mail.subject, message: mail.body
        } })
      });
      db.prepare('UPDATE mail SET state=?,error=? WHERE id=?').run(reply.ok ? 'sent' : 'failed', reply.ok ? null : 'EmailJS HTTP ' + reply.status, mail.id);
    } catch {
      db.prepare("UPDATE mail SET state='review',error='Provider response unavailable; verify before retrying.' WHERE id=?").run(mail.id);
    } finally {
      processingEmail = false;
    }
  }, 1500).unref();
}

const server = createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  try {
    const url = new URL(request.url, 'http://localhost');
    const port = server.address().port;
    const configuredHost = process.env.RESOLVE_ORIGIN ? new URL(process.env.RESOLVE_ORIGIN).host : '';
    if (!['127.0.0.1:'+port,'localhost:'+port,configuredHost].filter(Boolean).includes(request.headers.host)) {
      fail(403, 'Request host is not allowed.');
    }
    const path = url.pathname;
    const method = request.method;
    if (method === 'GET' && staticFiles.has(path)) {
      const [file, type] = staticFiles.get(path);
      response.writeHead(200, { 'Content-Type': type });
      return response.end(readFileSync(join(directory, 'public', file)));
    }
    if (!path.startsWith('/api/')) fail(404, 'Page not found.');
    if (method !== 'GET' && request.headers.origin) {
      const allowedOrigin = process.env.RESOLVE_ORIGIN || 'http://' + request.headers.host;
      if (request.headers.origin !== allowedOrigin) fail(403, 'Request origin is not allowed.');
    }
    if (method === 'POST' && path === '/api/session') return await signIn(request, response);
    const user = currentSession(request);
    if (!user) fail(401, 'Sign in to continue.');
    if (method === 'DELETE' && path === '/api/session') {
      db.prepare('DELETE FROM sessions WHERE token_hash=?').run(user.token_hash);
      response.setHeader('Set-Cookie', cookie('', 0));
      return json(response, 200, { ok: true });
    }
    if (method === 'GET' && path === '/api/overview') return json(response, 200, overview(user));
    if (method === 'POST' && path === '/api/clients') {
      requireAdmin(user);
      return json(response, 201, await createClient(user, await readJson(request)));
    }
    const workspaceMatch = /^\/api\/workspaces\/([1-9]\d{0,14})(?:\/(repository|accounts\/([1-9]\d{0,14})\/reset))?$/.exec(path);
    if (workspaceMatch) {
      const [, rawId, part, accountId] = workspaceMatch;
      const id = Number(rawId);
      supportWorkspace(user, id);
      if (method === 'GET' && !part) return json(response, 200, workspaceDetails(user, id));
      if (method === 'GET' && part === 'repository') {
        const repository = repositoryFor(id);
        if (!repository) fail(404, 'No GitHub repository connected.');
        const result = await repositoryContents(repository, url.searchParams.get('path') || '', revealToken(repository.token, githubKey, id));
        supportWorkspace(user, id);
        if (JSON.stringify(repositoryFor(id)) !== JSON.stringify(repository)) fail(409, 'Repository connection changed. Reload the workspace.');
        return json(response, 200, result);
      }
      if (method === 'PUT' && part === 'repository') {
        requireAdmin(user);
        return json(response, 200, await updateRepository(user, id, await readJson(request)));
      }
      if (method === 'POST' && accountId) return json(response, 200, resetClientPassword(user, id, Number(accountId)));
      fail(404, 'Page not found.');
    }
    if (method === 'POST' && path === '/api/tickets') return json(response, 201, await createTicket(user, request));
    const match = /^\/api\/tickets\/([\da-f-]{36})(?:\/(actions|files)(?:\/([\da-f-]{36}))?)?$/.exec(path);
    if (!match) fail(404, 'Page not found.');
    const [, id, part, fileId] = match;
    const ticket = getTicket(user, id);
    if (method === 'GET' && !part) return json(response, 200, detail(user, ticket));
    if (method === 'POST' && part === 'actions' && !fileId) return json(response, 200, updateTicket(user, id, await readJson(request)));
    if (method === 'POST' && part === 'files' && !fileId) {
      if (user.role === 'support') fail(403, 'Client access required.');
      const files = await readFiles(await readForm(request));
      if (!files.length) fail(400, 'Choose at least one file.');
      transaction(db, () => {
        getTicket(user, id);
        saveFiles(id, files);
        event(db, id, 'file', user.id, 'Evidence attached', files.map(file => file.name).join(', '));
        db.prepare('UPDATE tickets SET updated_at=?,revision=revision+1 WHERE id=?').run(now(), id);
      });
      return json(response, 201, detail(user, getTicket(user, id)));
    }
    if (method === 'GET' && part === 'files' && fileId) {
      const file = db.prepare('SELECT name,content,size FROM files WHERE id=? AND ticket_id=?').get(fileId, id);
      if (!file) fail(404, 'File not found.');
      const filename = encodeURIComponent(file.name).replace(/['()*]/g, char => '%' + char.charCodeAt(0).toString(16));
      response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': "attachment; filename*=UTF-8''" + filename, 'Content-Length': file.size });
      return response.end(Buffer.from(file.content));
    }
    fail(404, 'Page not found.');
  } catch (error) {
    if (!error.status) console.error(error);
    if (!response.headersSent && !response.destroyed) json(response, error.status || 500, { error: error.status ? error.message : 'Something went wrong on the server.' });
  }
});
server.listen(Number(process.env.PORT || 4317), '127.0.0.1', () => {
  console.log('Resolve is running at http://127.0.0.1:' + server.address().port + (local ? ' (local mode)' : ''));
});
