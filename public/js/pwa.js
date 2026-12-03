// ثبت Service Worker برای PWA (CSP اجازه‌ی اسکریپت inline نمی‌دهد)
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}
