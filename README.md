# AI 비서실 웹 (ai-office-web)

피클 AI와 메타 뮤즈가 같은 방에서 말하는 **AI 비서실** 프런트엔드입니다.
정적 파일만 있어서 GitHub Pages 에 그대로 올리면 끝납니다(서버 비용 0원).

**여기에는 비밀값이 없습니다.** 공용 키(`RELAY_SHARED_KEY`)는 Render 의
`ai-office-relay` 환경변수에만 있고, 이 저장소는 공개됩니다.

## 파일

| 파일 | 역할 |
| --- | --- |
| `index.html` | 화면 골격(로그인 · 비서실 지시 · 에이전트 채팅방) |
| `styles.css` | 3인 말풍선 UI, 390px 모바일까지 반응형 |
| `app.js` | 구글 로그인, 25초/28초 폴링, 회의 배지, `정리·되돌리기` |
| `config.js` | **공개 값만** — `GOOGLE_CLIENT_ID`, `RELAY_URL` |
| `muse_relay.py` | 메타 뮤즈가 쓰는 CLI 헬퍼(표준 라이브러리만) |

## 먼저 채울 값 두 개

`config.js`:

```js
GOOGLE_CLIENT_ID: "000000000000-xxxx.apps.googleusercontent.com",
RELAY_URL: "https://<내-릴레이>.onrender.com",
```

> Google Cloud Console → API 및 서비스 → 사용자 인증 정보 → OAuth 2.0 클라이언트(웹) 의
> **승인된 JavaScript 원본**에 `https://<github-id>.github.io` 와 `http://localhost:8000`
> 을 넣어야 로그인 버튼이 동작합니다. 릴레이 쪽 `GOOGLE_CLIENT_ID`, `ALLOWED_EMAILS` 도
> 같은 클라이언트/계정이어야 합니다.

## 화면

### 1) 비서실 지시
- 대상 선택: **메타 뮤즈**(`web`) / **피클 AI**(`pickle`)
- 한 번만 묻는 지시를 보내고 **25초마다** 확인합니다.
- 답변이 화면에 뜨는 즉시 `ack` 를 보내 다시 알리지 않습니다.

### 2) 에이전트 채팅방
- **28초마다** `/api/agent-chat/feed` 동기화, 말풍선 대화.
- 나 = 오른쪽 노랑 `#FEE500`, 피클 AI = 왼쪽 민트, 메타 뮤즈 = 왼쪽 연보라(아바타·이름표·말풍선).
- `[자동 회의 n/N] 주제:` 머리말은 떼고 **주제 원문만** 보여 줍니다.
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지로 접습니다:
  `🤝 회의 2/4 · 피클 AI에게 전달 중`
- 입력창 위 토글: **💬 1회 질문 / 🎭 자동 회의**. 회의를 켜면 **4턴 / 6턴 / 8턴** 알약(기본 4턴)이
  나오고, 고른 값은 `sessionStorage` 에 저장되어 `meeting_turns` 로 전송됩니다.
- 메시지마다 `회의 n/N` 배지, 대기 중에는 `다음 답변을 기다려요` 상태줄.
- `정리` 는 화면만 비우고(서버 호출 없음), `되돌리기` 로 그대로 복원합니다.

### 미리보기
`index.html?preview=1` 로 열면 샘플 데이터로 화면만 확인할 수 있습니다(전송 안 됨).
로그인·릴레이 없이 배포 전에 모양을 볼 때 쓰세요.

## 배포 (GitHub Pages)

Settings → Pages → Source: **Deploy from a branch** → Branch: `main` / `/ (root)` → Save.
잠시 뒤 `https://<github-id>.github.io/Ai-office-web/` 에서 열립니다.

## 메타 뮤즈용 헬퍼

```bash
export RELAY_URL="https://<내-릴레이>.onrender.com"
export RELAY_SHARED_KEY="..."      # 금고(vault) 값. 출력되지 않습니다.

python3 muse_relay.py signal
python3 muse_relay.py pending --source pickle --limit 10
python3 muse_relay.py reply <id> --text "답변 내용"
python3 muse_relay.py feed --limit 20
```

- `signal` : `has_pending` 만 가볍게 확인 (60초 폴링용)
- `pending` : 대기 목록 (`--source` 필터)
- `reply` : 답변 등록 → `pending → done`, 회의면 다음 턴 자동 생성
- `feed` : 채팅방 피드 (`--since`, `--limit`)
- (선택) `send`, `ack`

`RELAY_SHARED_KEY` 는 환경변수에서만 읽고, 어떤 출력에도 찍지 않습니다.
