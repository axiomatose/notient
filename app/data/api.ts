/**
 * Component: requests to the Notient server (Exact 3)
 * Documentation: documentation/frontend/exact3-data.md
 */
import { keep, kept, request, signedOut } from 'local/notient';

const DEFAULT_SERVER: string = import.meta.env.API_BASE_URL ?? 'http://127.0.0.1:8787';

export const OFFLINE = 'Can’t reach the server. Check your connection and try again.';
export type Answered = { ok: true; body: unknown } | { ok: false; error: string };

// The address typed on the sign-in page, else the build's own.
export async function serverAddress(): Promise<string> {
  const own = await kept({ key: 'server' });
  return own === '' ? DEFAULT_SERVER : own;
}

export const friendly = (code: string): string => {
  if (code === 'invalid_credentials' || code === 'user_not_found') return 'Wrong email or password.';
  if (code === 'email_in_use') return 'That email is already registered.';
  if (code === 'too_many_attempts') return 'Too many attempts. Wait a minute and try again.';
  if (code === 'invalid_body' || code === 'invalid_query') return 'Check what you entered and try again.';
  return 'The server had a problem. Try again.';
};

export async function call(method: string, path: string, body?: unknown): Promise<Answered> {
  const got = await request({ server: await serverAddress(), method, path, body: body === undefined ? '' : JSON.stringify(body) });
  if (got.status === 0) return { ok: false, error: OFFLINE };
  let answer: unknown = {};
  try {
    answer = JSON.parse(got.body);
  } catch { /* an empty or non-JSON answer */ }
  if (got.status >= 200 && got.status < 300) return { ok: true, body: answer };
  const said = (typeof answer === 'object' && answer !== null ? answer : {}) as { error?: unknown; message?: unknown };
  const code = typeof said.error === 'string' ? said.error : '';
  if (code === 'invalid_credentials') return { ok: false, error: friendly(code) };
  if (got.status === 401) {
    // The server does not know this login any more (`invalid_token`, `user_not_found`, `device_not_recognized`): forget it, so the app goes back to sign-in.
    await signedOut();
    await keep({ key: 'name', value: '' });
    await keep({ key: 'email', value: '' });
    return { ok: false, error: 'Sign in again.' };
  }
  if (typeof said.message === 'string' && said.message !== '') return { ok: false, error: said.message };
  return { ok: false, error: friendly(code) };
}

// The message is for the screen; the code is what `failure(x).code` reads.
export const failure = (message: string): Error => Object.assign(new Error(message), { code: message === OFFLINE ? 'offline' : 'error' });
