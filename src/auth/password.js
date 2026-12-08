'use strict';
// Password generation and hashing (scrypt, random salt, constant-time compare).
const crypto = require('crypto');

// Unambiguous alphabet (no 0/O, 1/l/I). 24 chars * log2(56) ~= 139 bits of entropy.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

function generatePassword(length = 24) {
  const out = [];
  const max = 256 - (256 % ALPHABET.length); // rejection sampling: no modulo bias
  while (out.length < length) {
    for (const b of crypto.randomBytes(length * 2)) {
      if (b < max && out.length < length) out.push(ALPHABET[b % ALPHABET.length]);
    }
  }
  // Group for readability: xxxxxx-xxxxxx-xxxxxx-xxxxxx
  return out.join('').match(/.{1,6}/g).join('-');
}

const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password).normalize('NFKC'), salt, 32, SCRYPT);
  return { salt, hash };
}

function verifyPassword(password, record) {
  return new Promise((resolve) => {
    if (typeof password !== 'string' || password.length === 0 || password.length > 1024) return resolve(false);
    crypto.scrypt(password.normalize('NFKC'), record.salt, 32, SCRYPT, (err, derived) => {
      if (err) return resolve(false);
      resolve(crypto.timingSafeEqual(derived, record.hash));
    });
  });
}

module.exports = { generatePassword, hashPassword, verifyPassword };
