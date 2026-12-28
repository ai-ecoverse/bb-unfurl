// Preview and image cache in the plugin's own SQLite database.
//
// Both successes and failures are kept, with their own lifetimes, so a page
// that never unfurls costs one request a day instead of one per render.
import type Database from "better-sqlite3";

export const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS previews (
     key TEXT PRIMARY KEY,
     ok INTEGER NOT NULL,
     data TEXT,
     reason TEXT,
     fetched_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS previews_expires ON previews (expires_at)`,
  `CREATE TABLE IF NOT EXISTS images (
     key TEXT PRIMARY KEY,
     ok INTEGER NOT NULL,
     content_type TEXT,
     bytes BLOB,
     size INTEGER NOT NULL DEFAULT 0,
     fetched_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL,
     used_at INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS images_expires ON images (expires_at)`,
  `CREATE INDEX IF NOT EXISTS images_used ON images (used_at)`,
  // 0.3 asks other sources for these: the cards kept from their pages are poorer.
  `DELETE FROM previews WHERE key LIKE 'https://github.com/%' OR key LIKE 'https://www.github.com/%'
     OR key LIKE 'https://x.com/%' OR key LIKE 'https://twitter.com/%' OR key LIKE 'https://developer.apple.com/%'`,
  // Which pages a picture came with: one that several share is the site's.
  `CREATE TABLE IF NOT EXISTS pictures (
     url TEXT PRIMARY KEY,
     page TEXT NOT NULL,
     title TEXT NOT NULL,
     shared INTEGER NOT NULL DEFAULT 0,
     seen_at INTEGER NOT NULL
   )`,
  // More is read from pages now than when these were kept.
  `DELETE FROM previews WHERE key NOT LIKE 'https://github.com/%'`,
];

/** How long to remember which pages had a picture after it was last shown. */
const PICTURES_MS = 90 * 24 * 60 * 60 * 1000;

export type CachedPreview<T> =
  | { ok: true; data: T; fetchedAt: number; expiresAt: number }
  | { ok: false; reason: string; fetchedAt: number; expiresAt: number };

export interface CachedImage {
  ok: boolean;
  contentType: string | null;
  bytes: Buffer | null;
  expiresAt: number;
}

export class UnfurlCache<T> {
  private readonly getPreview;
  private readonly putPreview;
  private readonly getImageStmt;
  private readonly putImageStmt;
  private readonly touchImage;
  private readonly seePicture;

  constructor(
    private readonly db: Database.Database,
    private readonly now: () => number = Date.now,
  ) {
    this.getPreview = db.prepare<[string], { ok: number; data: string | null; reason: string | null; fetched_at: number; expires_at: number }>(
      "SELECT ok, data, reason, fetched_at, expires_at FROM previews WHERE key = ?",
    );
    this.putPreview = db.prepare(
      `INSERT INTO previews (key, ok, data, reason, fetched_at, expires_at) VALUES (@key, @ok, @data, @reason, @fetchedAt, @expiresAt)
       ON CONFLICT (key) DO UPDATE SET ok = excluded.ok, data = excluded.data, reason = excluded.reason,
         fetched_at = excluded.fetched_at, expires_at = excluded.expires_at`,
    );
    this.getImageStmt = db.prepare<[string], { ok: number; content_type: string | null; bytes: Buffer | null; expires_at: number }>(
      "SELECT ok, content_type, bytes, expires_at FROM images WHERE key = ?",
    );
    this.putImageStmt = db.prepare(
      `INSERT INTO images (key, ok, content_type, bytes, size, fetched_at, expires_at, used_at)
       VALUES (@key, @ok, @contentType, @bytes, @size, @now, @expiresAt, @now)
       ON CONFLICT (key) DO UPDATE SET ok = excluded.ok, content_type = excluded.content_type, bytes = excluded.bytes,
         size = excluded.size, fetched_at = excluded.fetched_at, expires_at = excluded.expires_at, used_at = excluded.used_at`,
    );
    this.seePicture = db.prepare<[string, string, string, number], { shared: number }>(
      `INSERT INTO pictures (url, page, title, seen_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (url) DO UPDATE SET shared = shared OR (page <> excluded.page AND title <> excluded.title), seen_at = excluded.seen_at
       RETURNING shared`,
    );
    this.touchImage = db.prepare("UPDATE images SET used_at = ? WHERE key = ?");
  }

  /** A fresh entry, or null when there is none or it expired. */
  preview(key: string): CachedPreview<T> | null {
    const row = this.getPreview.get(key);
    if (row === undefined || row.expires_at <= this.now()) return null;
    if (row.ok === 1 && row.data !== null) {
      try {
        return { ok: true, data: JSON.parse(row.data) as T, fetchedAt: row.fetched_at, expiresAt: row.expires_at };
      } catch {
        return null;
      }
    }
    return { ok: false, reason: row.reason ?? "unknown", fetchedAt: row.fetched_at, expiresAt: row.expires_at };
  }

  storePreview(key: string, entry: { ok: true; data: T } | { ok: false; reason: string }, ttlMs: number): void {
    const now = this.now();
    this.putPreview.run({
      key,
      ok: entry.ok ? 1 : 0,
      data: entry.ok ? JSON.stringify(entry.data) : null,
      reason: entry.ok ? null : entry.reason,
      fetchedAt: now,
      expiresAt: now + ttlMs,
    });
  }

  dropPreview(key: string): void {
    this.db.prepare("DELETE FROM previews WHERE key = ?").run(key);
  }

  /** Notes that `page` shows the picture at `url`, and says whether a page of another title does, too. */
  isSharedPicture(url: string, page: string, title: string): boolean {
    return this.seePicture.get(url, page, title, this.now())?.shared === 1;
  }

  image(key: string): CachedImage | null {
    const row = this.getImageStmt.get(key);
    const now = this.now();
    if (row === undefined || row.expires_at <= now) return null;
    this.touchImage.run(now, key);
    return { ok: row.ok === 1, contentType: row.content_type, bytes: row.bytes, expiresAt: row.expires_at };
  }

  storeImage(key: string, entry: { ok: true; contentType: string; bytes: Buffer } | { ok: false }, ttlMs: number): void {
    const now = this.now();
    this.putImageStmt.run({
      key,
      ok: entry.ok ? 1 : 0,
      contentType: entry.ok ? entry.contentType : null,
      bytes: entry.ok ? entry.bytes : null,
      size: entry.ok ? entry.bytes.length : 0,
      now,
      expiresAt: now + ttlMs,
    });
  }

  /** Drop expired rows, then the least recently shown images past `maxImageBytes`. */
  prune(maxImageBytes: number): { previews: number; images: number } {
    const now = this.now();
    const previews = this.db.prepare("DELETE FROM previews WHERE expires_at <= ?").run(now).changes;
    let images = this.db.prepare("DELETE FROM images WHERE expires_at <= ?").run(now).changes;
    this.db.prepare("DELETE FROM pictures WHERE seen_at <= ?").run(now - PICTURES_MS);
    const total = (this.db.prepare("SELECT COALESCE(SUM(size), 0) AS total FROM images").get() as { total: number }).total;
    if (total > maxImageBytes) {
      let excess = total - maxImageBytes;
      const rows = this.db.prepare("SELECT key, size FROM images ORDER BY used_at ASC").all() as { key: string; size: number }[];
      const remove = this.db.prepare("DELETE FROM images WHERE key = ?");
      const drop = this.db.transaction((keys: string[]) => {
        for (const key of keys) remove.run(key);
      });
      const keys: string[] = [];
      for (const row of rows) {
        if (excess <= 0) break;
        keys.push(row.key);
        excess -= row.size;
      }
      drop(keys);
      images += keys.length;
    }
    return { previews, images };
  }

  clear(): void {
    this.db.exec("DELETE FROM previews; DELETE FROM images; DELETE FROM pictures;");
  }

  stats(): { previews: number; failures: number; images: number; imageBytes: number } {
    const p = this.db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(ok = 0), 0) AS failed FROM previews").get() as { n: number; failed: number };
    const i = this.db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM images").get() as { n: number; bytes: number };
    return { previews: p.n, failures: p.failed, images: i.n, imageBytes: i.bytes };
  }
}
