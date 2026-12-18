import { _SHA256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

// The one-shot helper inspects prototypes, which n8n restricts. Use the
// pinned library's streaming implementation with runner-local bytes.
export default function castleHash(value) {
  const bytes = new Uint8Array(new TextEncoder().encode(value));
  return bytesToHex(new _SHA256().update(bytes).digest());
}
