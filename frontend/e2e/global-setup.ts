import { randomBytes } from 'node:crypto';
import { E2E_API_TOKEN } from '../playwright.config';

/** Creates a throwaway admin through the API (service token) and hands its credentials to the specs via env. */
export default async function globalSetup() {
  const username = 'e2e-admin';
  const password = randomBytes(18).toString('base64url');
  const res = await fetch('http://localhost:3100/api/users', {
    method: 'POST',
    headers: { Authorization: `Bearer ${E2E_API_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password, role: 'admin' }),
  });
  if (res.status !== 201) throw new Error(`creating the E2E admin failed: ${res.status} ${await res.text()}`);
  process.env.E2E_USER = username;
  process.env.E2E_PASS = password;
}
