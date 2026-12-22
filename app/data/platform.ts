/**
 * Component: what the data functions stand on in Exact 3: settings, requests, the offline copy, date labels
 * Documentation: documentation/frontend/exact3-data.md
 */
import { findNotes, loadCache, pickImages, prepareLive, readText, request, saveCache, saveExport, saveSettings, settings, signedIn, signedOut, upload } from 'local/notient';

export { findNotes, loadCache, pickImages, prepareLive, readText, saveCache, saveExport, upload };

const DEFAULT_SERVER: string = import.meta.env.API_BASE_URL ?? 'http://127.0.0.1:8787';
export const origin = DEFAULT_SERVER;

// The kept settings as one call sees them. Reads and writes are at once, as in Exact 2; `finish` saves what changed.
// `token` reads as "kept" or "": the real one stays in the native module.
export class Store {
  private changed = new Map<string, string>();
  private constructor(private all: Map<string, string>) {}

  static async open(): Promise<Store> {
    return new Store(new Map(Object.entries(JSON.parse(await settings()) as Record<string, string>)));
  }
  get(key: string): string {
    return this.all.get(key) ?? '';
  }
  set(key: string, value: string): void {
    if (this.get(key) === value) return;
    this.all.set(key, value === '' || key !== 'token' ? value : 'kept');
    this.changed.set(key, value);
  }
  get server(): string {
    const own = this.get('server');
    return own === '' ? DEFAULT_SERVER : own;
  }
  async finish(): Promise<void> {
    const token = this.changed.get('token');
    this.changed.delete('token');
    if (token === '') await signedOut();
    else if (token !== undefined) await signedIn({ server: this.server, token });
    if (this.changed.size > 0) await saveSettings({ changes: JSON.stringify(Object.fromEntries(this.changed)) });
    this.changed.clear();
  }
}

export const send = (store: Store, method: string, path: string, body: string): Promise<{ status: number; body: string }> =>
  request({ server: store.server, method, path, body });

// Exact 3 gives app.ts no Intl. Times are the device's own zone, as `Date` reads them; the words are English.
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const dayName = (d: Date): string => DAYS.at(d.getDay()) ?? '';
const monthName = (d: Date): string => MONTHS.at(d.getMonth()) ?? '';
const two = (n: number): string => String(n).padStart(2, '0');
export const label = {
  weekday: (d: Date): string => dayName(d).slice(0, 3), // Tue
  month: (d: Date): string => `${monthName(d).slice(0, 3)} ${d.getDate()}`, // Dec 22
  monthYear: (d: Date): string => `${monthName(d)} ${d.getFullYear()}`, // December 2026
  long: (d: Date): string => `${dayName(d)}, ${monthName(d)} ${d.getDate()}`, // Tuesday, December 22
  time: (d: Date): string => `${d.getHours() % 12 === 0 ? 12 : d.getHours() % 12}:${two(d.getMinutes())} ${d.getHours() < 12 ? 'AM' : 'PM'}`, // 9:05 AM
  clock: (d: Date): string => `${two(d.getHours())}:${two(d.getMinutes())}`, // 09:05
  day: (d: Date): string => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`, // 2026-12-22
};
