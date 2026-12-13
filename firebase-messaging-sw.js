// 저녁 8시 알림 "동산"을 받는 서비스 워커. 앱이 꺼져 있을 때 알림을 띄운다.
importScripts('firebase-config.js?v=1');
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js');
firebase.initializeApp(self.FIREBASE_CONFIG);
firebase.messaging();
// 알림을 누르면 앱을 연다(이미 열려 있으면 그 창으로)
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) if ('focus' in c) return c.focus();
    return clients.openWindow('./');
  }));
});
