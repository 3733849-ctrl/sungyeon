/* 성연면 생활정보 — 최소 서비스워커 (홈 화면에 추가 설치 조건)
 *
 * 설치 조건(HTTPS + 서비스워커)만 채우기 위한 파일입니다.
 * 캐시에 아무것도 담지 않고, fetch 도 가로채지 않아요(fetch 이벤트 핸들러는 빈 껍데기).
 * → 매일 갱신되는 병의원·할인·버스 정보가 캐시에 굳는 일이 없습니다.
 */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
