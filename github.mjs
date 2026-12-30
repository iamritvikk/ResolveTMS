import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const contentLimit = 256 * 1024;
const api = 'https://api.github.com';
const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function parseRepository(value) {
  const input = typeof value === 'string' ? value.trim() : '';
  const match = /^(?:https:\/\/github\.com\/)?([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9_.-]{1,100})\/?$/i.exec(input);
  const name = match?.[2].replace(/\.git$/i, '');
  if (!name || name === '.' || name === '..') fail(400, 'Enter a GitHub repository URL or owner/repository.');
  return { owner: match[1], name };
}

export function validateRepositoryToken(value) {
  const token = typeof value === 'string' ? value.trim() : '';
  if (token && !/^[a-z0-9_]{1,512}$/i.test(token)) fail(400, 'Enter a valid GitHub access token.');
  return token;
}

export function repositoryKey(directory) {
  const file = join(directory, 'github.key');
  return () => {
    const supplied = process.env.RESOLVE_GITHUB_KEY;
    if (supplied) {
      if (!/^[a-f0-9]{64}$/i.test(supplied)) fail(500, 'The GitHub credential key is misconfigured.');
      return Buffer.from(supplied, 'hex');
    }
    try { return readFileSync(file); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const key = randomBytes(32);
    try {
      writeFileSync(file, key, { flag: 'wx', mode: 0o600 });
      return key;
    } catch (error) {
      if (error.code === 'EEXIST') return readFileSync(file);
      throw error;
    }
  };
}

export function protectToken(token, key, workspaceId) {
  if (!token) return null;
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), nonce);
  cipher.setAAD(Buffer.from(String(workspaceId)));
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString('base64');
}

export function revealToken(protectedToken, key, workspaceId) {
  if (!protectedToken) return '';
  const packed = Buffer.from(protectedToken, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key(), packed.subarray(0, 12));
  decipher.setAAD(Buffer.from(String(workspaceId)));
  decipher.setAuthTag(packed.subarray(12, 28));
  return Buffer.concat([decipher.update(packed.subarray(28)), decipher.final()]).toString('utf8');
}

export async function repositoryContents(repository, path, token, request = fetch) {
  const segments = path ? path.split('/') : [];
  if (path.length > 2048 || segments.some(segment => !segment || segment === '.' || segment === '..' || /[\\\u0000-\u001f\u007f]/.test(segment))) {
    fail(400, 'Enter a valid repository path.');
  }
  const encodedPath = segments.map(encodeURIComponent).join('/');
  const url = new URL('/repos/' + encodeURIComponent(repository.owner) + '/' + encodeURIComponent(repository.name) + '/contents' + (encodedPath ? '/' + encodedPath : ''), api);
  if (repository.ref) url.searchParams.set('ref', repository.ref);
  let response;
  try {
    response = await request(url, {
      headers: token ? { ...headers, Authorization: 'Bearer ' + token } : headers,
      redirect: 'error', signal: AbortSignal.timeout(9000)
    });
  } catch {
    fail(502, 'Could not reach GitHub. Try again.');
  }
  if (response.status === 401) fail(422, 'GitHub rejected the token. Check the token and its expiry.');
  if (response.status === 429 || response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0') {
    fail(429, 'GitHub rate limit reached. Try again later.');
  }
  if (response.status === 403) fail(422, 'GitHub denied access. Check the token’s Contents read permission.');
  if (response.status === 404) fail(404, 'GitHub content was not found. Check the repository, branch, path, and token access.');
  if (!response.ok) fail(502, 'GitHub could not load this repository.');
  let result;
  try { result = await response.json(); }
  catch { fail(502, 'GitHub returned an unreadable response.'); }
  if (Array.isArray(result)) {
    const entries = result.filter(item => item.type === 'file' || item.type === 'dir').map(item => ({
      name: item.name, type: item.type, size: item.size
    }));
    // Sorting folders first keeps nested navigation predictable.
    entries.sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
    return { type: 'directory', path, entries, limited: result.length === 1000 };
  }
  if (result?.type !== 'file' || result.encoding !== 'base64' || result.size > contentLimit) {
    return { type: 'unsupported', path, reason: 'This item is beyond the viewer’s 256 KB text preview limit or is not a regular file.' };
  }
  const buffer = Buffer.from(result.content, 'base64');
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    if (buffer.length > contentLimit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) throw new Error();
    return { type: 'file', path, text };
  } catch {
    return { type: 'unsupported', path, reason: 'This file is not readable UTF-8 text.' };
  }
}
