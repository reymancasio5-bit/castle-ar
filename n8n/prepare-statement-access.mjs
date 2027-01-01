// Run locally with Node 22.13+ and --experimental-strip-types. Never put the
// team code in the browser build, the workflow definition, or the repository.
import { randomBytes, createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { statementToken } from '../src/statement-access.ts';

const [endpoint, file, mode] = process.argv.slice(2);
if (!endpoint || !file || !['create','reuse'].includes(mode)) {
  throw new Error('Expected production webhook URL, private code file path, and create or reuse.');
}
const url = new URL(endpoint);
if (url.protocol !== 'https:' || url.origin + url.pathname !== endpoint ||
    !/\/webhook\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\/?$/.test(url.pathname)) {
  throw new Error('Use the exact HTTPS production webhook URL from the deployed configuration.');
}
const root = fileURLToPath(new URL('../', import.meta.url));
const path = resolve(file);
const location = relative(root, path);
if (!isAbsolute(location) && !/^\.\.[/\\]/.test(location)) {
  throw new Error('Choose a private code file outside the repository.');
}
if (mode === 'create') {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, randomBytes(32).toString('base64url'), { flag: 'wx', mode: 0o600 });
}
const code = readFileSync(path, 'utf8').trim();
if (!/^[A-Za-z0-9_-]{43}$/.test(code)) throw new Error('Invalid access code file.');
const verifier = createHash('sha256').update(await statementToken(endpoint, code)).digest('hex');
// Only the verifier belongs in the private Castle Settings node.
console.log(verifier);
