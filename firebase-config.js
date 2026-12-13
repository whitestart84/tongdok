// Firebase 웹 앱 설정(공개해도 되는 값). Firebase 콘솔 > 프로젝트 설정 > 내 앱 에서 복사한다.
// 비공개 키(서비스 계정)는 여기에 넣지 않는다. 그건 Apps Script 스크립트 속성 FCM_SA 에만 둔다.
self.FIREBASE_CONFIG = {
  apiKey: '',
  authDomain: '',
  projectId: '',
  storageBucket: '',
  messagingSenderId: '',
  appId: '',
};
// 프로젝트 설정 > 클라우드 메시징 > 웹 푸시 인증서 > 키 쌍(공개 키)
self.FIREBASE_VAPID = '';
