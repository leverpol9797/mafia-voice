import { describe, it, expect } from 'vitest';
import { narratorKeyOk } from '../src/server/auth.js';

describe('narratorKeyOk', () => {
  it('کلید درست می‌پذیرد', () => {
    expect(narratorKeyOk('secret-key', 'secret-key')).toBe(true);
  });

  it('کلید اشتباه رد می‌شود', () => {
    expect(narratorKeyOk('secret-key', 'secret-keX')).toBe(false);
  });

  it('طول متفاوت رد می‌شود', () => {
    expect(narratorKeyOk('secret-key', 'secret-key!')).toBe(false);
    expect(narratorKeyOk('secret-key', 'secret-ke')).toBe(false);
  });

  it('رشته‌ی خالی رد می‌شود', () => {
    expect(narratorKeyOk('secret-key', '')).toBe(false);
  });

  it('اگر کلید تنظیم نشده باشد محدودیتی نیست', () => {
    expect(narratorKeyOk('', '')).toBe(true);
    expect(narratorKeyOk('', 'anything')).toBe(true);
  });
});
