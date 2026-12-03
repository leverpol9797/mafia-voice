import { timingSafeEqual } from 'node:crypto';

/** مقایسه‌ی constant-time کلید راوی؛ طول‌های متفاوت همیشه false */
export function narratorKeyOk(expected: string, provided: string): boolean {
  if (!expected) return true; // NARRATOR_KEY تنظیم نشده → بدون محدودیت (dev)
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(provided, 'utf8'), Buffer.from(expected, 'utf8'));
}
