// Firebase 웹 앱 설정(공개해도 되는 값). Firebase 콘솔 > 프로젝트 설정 > 내 앱 에서 복사한다.
// 비공개 키(서비스 계정)는 여기에 넣지 않는다. 그건 Apps Script 스크립트 속성 FCM_SA 에만 둔다.
self.FIREBASE_CONFIG = {
  apiKey: 'AIzaSyBGBIEVqVyx7qwr2p9utzGQ9GeDKW5hezo',
  authDomain: 'dongsan-worshiper.firebaseapp.com',
  projectId: 'dongsan-worshiper',
  storageBucket: 'dongsan-worshiper.firebasestorage.app',
  messagingSenderId: '267385473030',
  appId: '1:267385473030:web:5407196e706f36f1c39b87',
};
// 프로젝트 설정 > 클라우드 메시징 > 웹 푸시 인증서 > 키 쌍(공개 키)
self.FIREBASE_VAPID = 'BO3Gxn0ziunt98NsIGuFDwR7GHtJcDKSFTw6uwD76yYFVFoMUFr_UwgPTI6SLk2U6jfk7cZ-tvu0euoerdz-Kz4';
