/*
 * AI 비서실 — 공개 설정만 들어갑니다.
 * 이 파일은 GitHub Pages 로 그대로 공개됩니다. 비밀값(공용 키·토큰)은 절대 넣지 마세요.
 *
 * 1) GOOGLE_CLIENT_ID : Google Cloud Console → OAuth 2.0 클라이언트(웹) 의 클라이언트 ID.
 *    승인된 JavaScript 원본에 GitHub Pages 주소(예: https://<id>.github.io)와
 *    http://localhost:8000 을 추가해야 로그인이 됩니다.
 * 2) RELAY_URL        : Render 에 올린 ai-office-relay 주소(끝에 / 없이).
 */
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "265898092049-j3ahq7aos55vnuqj1og2qo5ene7msasc.apps.googleusercontent.com",
  RELAY_URL: "https://ai-office-relay-8pm4.onrender.com",

  // 아래는 그대로 두어도 됩니다.
  OFFICE_POLL_MS: 25000,   // 비서실 지시 폴링 주기
  ROOM_POLL_MS: 28000,     // 에이전트 채팅방 피드 동기화 주기
  DEFAULT_MEETING_TURNS: 4,
  MEETING_TURN_OPTIONS: [4, 6, 8]
};
