#!/usr/bin/env python3
"""메타 뮤즈용 AI 비서실 릴레이 헬퍼.

    export RELAY_URL="https://<내-릴레이>.onrender.com"
    export RELAY_SHARED_KEY="..."        # 금고(vault) 값, 절대 출력되지 않음

    ./muse_relay.py signal
    ./muse_relay.py pending --source pickle
    ./muse_relay.py reply <id> --text "답변 내용"
    ./muse_relay.py feed --limit 20

표준 라이브러리만 씁니다(pip 설치 필요 없음).
공용 키는 환경변수에서만 읽고, 어떤 출력에도 찍지 않습니다.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

TIMEOUT = 30


def fail(message: str, code: int = 1) -> "NoReturn":  # noqa: F821
    print(message, file=sys.stderr)
    raise SystemExit(code)


def base_url() -> str:
    url = (os.environ.get("RELAY_URL") or "").strip().rstrip("/")
    if not url:
        fail("RELAY_URL 환경변수가 필요합니다. 예: https://my-relay.onrender.com")
    return url


def shared_key() -> str:
    key = (os.environ.get("RELAY_SHARED_KEY") or "").strip()
    if not key:
        fail("RELAY_SHARED_KEY 환경변수가 필요합니다. (금고에 저장된 공용 키)")
    return key


def call(method: str, path: str, body: dict | None = None) -> dict:
    url = base_url() + path
    data = json.dumps(body).encode("utf-8") if body is not None else None
    request = urllib.request.Request(url, data=data, method=method)
    request.add_header("X-API-Key", shared_key())
    request.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
            return json.loads(response.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        fail(f"HTTP {exc.code}: {detail}")
    except urllib.error.URLError as exc:
        fail(f"연결 실패: {exc.reason}")
    except json.JSONDecodeError:
        fail("응답을 JSON 으로 읽지 못했습니다.")
    return {}


def show(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False, indent=2))


def read_text(args) -> str:
    if getattr(args, "text_file", None):
        with open(args.text_file, "r", encoding="utf-8") as handle:
            return handle.read().strip()
    if args.text == "-":
        return sys.stdin.read().strip()
    return (args.text or "").strip()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="AI 비서실 릴레이 헬퍼 (메타 뮤즈용)",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__,
    )
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("signal", help="대기 여부만 가볍게 확인")
    pending = sub.add_parser("pending", help="대기 중인 지시 목록")
    pending.add_argument("--source", choices=["web", "agent-room", "pickle"])
    pending.add_argument("--limit", type=int, default=20)

    reply = sub.add_parser("reply", help="답변 등록 (pending → done)")
    reply.add_argument("id", help="항목 id")
    reply.add_argument("--text", default="", help="답변 내용 ('-' 이면 표준입력)")
    reply.add_argument("--text-file", help="답변 내용이 담긴 파일")

    feed = sub.add_parser("feed", help="에이전트 채팅방 피드")
    feed.add_argument("--since", help="이 시각 이후 항목만 (예: 2026-12-12T10:00:00Z)")
    feed.add_argument("--meeting-id")
    feed.add_argument("--limit", type=int, default=50)

    send = sub.add_parser("send", help="지시/회의 시작 (선택)")
    send.add_argument("--message", required=True)
    send.add_argument("--source", default="web", choices=["web", "agent-room", "pickle"])
    send.add_argument("--turns", type=int, default=1, help="1~10, 2 이상이면 자동 회의")
    send.add_argument("--topic")

    ack = sub.add_parser("ack", help="확인 표시 (선택)")
    ack.add_argument("ids", nargs="+")

    args = parser.parse_args(argv)

    if args.command == "signal":
        show(call("GET", "/api/muse-chat/signal"))
    elif args.command == "pending":
        query = {"limit": str(args.limit)}
        if args.source:
            query["source"] = args.source
        show(call("GET", "/api/muse-chat/pending?" + urllib.parse.urlencode(query)))
    elif args.command == "reply":
        text = read_text(args)
        if not text:
            fail("답변 내용이 비어 있습니다. --text 또는 --text-file 로 넘겨 주세요.")
        show(call("POST", "/api/muse-chat/reply", {"id": args.id, "reply": text}))
    elif args.command == "feed":
        query = {"limit": str(args.limit)}
        if args.since:
            query["since"] = args.since
        if args.meeting_id:
            query["meeting_id"] = args.meeting_id
        show(call("GET", "/api/agent-chat/feed?" + urllib.parse.urlencode(query)))
    elif args.command == "send":
        body = {
            "message": args.message,
            "source": args.source,
            "meeting_turns": args.turns,
        }
        if args.topic:
            body["topic"] = args.topic
        show(call("POST", "/api/muse-chat/send", body))
    elif args.command == "ack":
        show(call("POST", "/api/muse-chat/ack", {"ids": args.ids}))

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
