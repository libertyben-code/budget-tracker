import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// password.js picks its hasher once, when it is imported, by trying to load argon2.
// Hide argon2 from this file's process so it takes the scrypt fallback.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'argon2') throw new Error('argon2 hidden for this test');
    return nextResolve(specifier, context);
  },
});
const { hashPassword, verifyPassword, usingArgon2 } = await import('../src/auth/password.js');

test('without argon2, a password hashes with scrypt and verifies', async () => {
  assert.equal(usingArgon2(), false);
  const stored = await hashPassword('long enough pass');
  assert.match(stored, /^scrypt\$32768\$8\$1\$/);
  assert.equal(await verifyPassword(stored, 'long enough pass'), true);
  assert.equal(await verifyPassword(stored, 'wrong password'), false);
});
