/**
 * Component: what the data functions stand on in Exact 3: settings, requests, the offline copy, date labels
 * Documentation: documentation/frontend/exact3-data.md
 */
import { findNotes, loadCache, newId, pickImages, prepareLive, readText, request, saveCache, saveExport, saveSettings, sendShared, settings, settleShared, shared, signedIn, signedOut, setBadge, softenBlur, swapCache, tellShare, upload } from 'local/notient';

export { findNotes, loadCache, newId, pickImages, prepareLive, readText, saveCache, saveExport, sendShared, setBadge, settleShared, shared, softenBlur, swapCache, tellShare, upload };

// Never asked on the web, which has no build settings: there `home` answers.
// @ts-ignore
const defaultServer = (): string => import.meta.env.API_BASE_URL ?? 'http://127.0.0.1:8787';

// The kept settings as one call sees them. Reads and writes are at once, as in Exact 2; `finish` saves what changed.
// `token` reads as "kept" or "": the real one stays in the native module.
export type Store = {
  get(key: string): string;
  set(key: string, value: string): void;
  readonly server: string;
  readonly fallback: string;
  finish(): Promise<void>;
};

export async function openStore(): Promise<Store> {
  const all = new Map<string, string>(Object.entries(JSON.parse(await settings()) as Record<string, string>));
  const changed = new Map<string, string>();
  const get = (key: string): string => all.get(key) ?? '';
  // On the web the page comes from its server (`home`).
  const fallback = (): string => (get('home') === '' ? defaultServer() : get('home'));
  const server = (): string => (get('server') === '' ? fallback() : get('server'));
  return {
    get,
    set(key: string, value: string): void {
      if (get(key) === value) return;
      all.set(key, value === '' || key !== 'token' ? value : 'kept');
      changed.set(key, value);
    },
    get server(): string {
      return server();
    },
    get fallback(): string {
      return fallback();
    },
    async finish(): Promise<void> {
      const token = changed.get('token');
      changed.delete('token');
      if (token === '') await signedOut();
      else if (token !== undefined) await signedIn({ server: server(), token });
      if (changed.size > 0) await saveSettings({ changes: JSON.stringify(Object.fromEntries(changed)) });
      changed.clear();
    },
  };
}

export const send = (store: Store, method: string, path: string, body: string): Promise<{ status: number; body: string }> =>
  request({ server: store.server, method, path, body });

// Exact 3 gives app.ts no Intl. Times are the device's own zone, as `Date` reads them; the words are English.
const DAYS = Object.freeze(['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']);
const MONTHS = Object.freeze(['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']);
// A Date, as these read it: the web's check of app.ts takes no `Date` that is not made or asked on the spot.
type Moment = { getDay(): number; getDate(): number; getMonth(): number; getFullYear(): number; getHours(): number; getMinutes(): number };
const dayName = (d: Moment): string => DAYS.at(d.getDay()) ?? '';
const monthName = (d: Moment): string => MONTHS.at(d.getMonth()) ?? '';
const two = (n: number): string => String(n).padStart(2, '0');
export const labelWeekday = (d: Moment): string => dayName(d).slice(0, 3); // Tue
export const labelMonth = (d: Moment): string => `${monthName(d).slice(0, 3)} ${d.getDate()}`; // Dec 22
export const labelMonthYear = (d: Moment): string => `${monthName(d)} ${d.getFullYear()}`; // December 2026
export const labelLong = (d: Moment): string => `${dayName(d)}, ${monthName(d)} ${d.getDate()}`; // Tuesday, December 22
export const labelTime = (d: Moment): string => `${d.getHours() % 12 === 0 ? 12 : d.getHours() % 12}:${two(d.getMinutes())} ${d.getHours() < 12 ? 'AM' : 'PM'}`; // 9:05 AM
export const labelClock = (d: Moment): string => `${two(d.getHours())}:${two(d.getMinutes())}`; // 09:05
export const labelDay = (d: Moment): string => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; // 2026-12-22
