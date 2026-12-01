#!/usr/bin/env python3
"""🏢 피클 합동 비서실 — 5분 감지용 DB 도우미 (표준 라이브러리만 사용)

사용:
  python3 office_tool.py pending                 # 미처리 지시 목록(JSON)
  python3 office_tool.py reply <msg_key> <agent> "<답장>"   # 처리 표시 + 답장 남기기
  python3 office_tool.py task-done <task_key> <agent>       # 작업 완료 + 피클 대기 전환
  python3 office_tool.py agents                  # 피클 현황
  python3 office_tool.py reset                   # 새벽 4시 기준 오늘 건수 리셋
"""
import json
import sys
import time
import urllib.request

BASE = "https://pickle-office-hwan-default-rtdb.asia-southeast1.firebasedatabase.app"


def call(path, method="GET", data=None):
    base, _, qs = path.partition("?")
    if not base.endswith(".json"):
        base += ".json"
    url = f"{BASE}/{base}" + (f"?{qs}" if qs else "")
    body = None if data is None else json.dumps(data, ensure_ascii=False).encode()
    req = urllib.request.Request(url, data=body, method=method)
    if body:
        req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, timeout=20) as r:
        raw = r.read().decode()
    return json.loads(raw) if raw else None


def service_day(ts=None):
    """한국시간(KST) 기준 새벽 4시에 하루가 바뀌는 '서비스데이' 문자열."""
    t = time.time() if ts is None else ts / 1000.0
    t += 9 * 3600              # KST
    t -= 4 * 3600              # 04:00 기준
    return time.strftime("%Y-%m-%d", time.gmtime(t))


def reset():
    today = service_day()
    changed = {}
    for aid, a in (call("agents") or {}).items():
        if not isinstance(a, dict):
            continue
        if a.get("tasks_date") != today:
            call(f"agents/{aid}", "PATCH", {"tasks_today": 0, "tasks_date": today})
            changed[aid] = today
    return {"ok": True, "service_day": today, "reset": changed}


def pending():
    data = call("messages.json?orderBy=%22timestamp%22&limitToLast=50") or {}
    items, seen = [], set()
    for key, m in data.items():
        if not isinstance(m, dict):
            continue
        if m.get("type") not in ("task", "request"):
            continue
        if m.get("handled_by"):
            continue
        msg_id = m.get("id") or key
        if msg_id in seen:
            continue
        seen.add(msg_id)
        items.append({
            "key": key,
            "text": m.get("text", ""),
            "mentions": m.get("mentions", []),
            "assigned_to": m.get("assigned_to"),
            "timestamp": m.get("timestamp"),
        })
    items.sort(key=lambda x: x["timestamp"] or 0)
    return items


def reply(msg_key, agent, text):
    call(f"messages/{msg_key}", "PATCH", {"handled_by": agent})
    call("messages", "POST", {
        "id": "",
        "sender": (call(f"agents/{agent}") or {}).get("name", agent),
        "text": text,
        "mentions": [],
        "timestamp": {".sv": "timestamp"},
        "assigned_to": None,
        "handled_by": agent,
        "type": "reply",
    })
    return {"ok": True, "replied_to": msg_key, "by": agent}


def task_done(task_key, agent):
    call(f"tasks/{task_key}", "PATCH", {"status": "done", "done_at": {".sv": "timestamp"}})
    rest = [k for k, t in (call("tasks") or {}).items()
            if isinstance(t, dict) and t.get("assigned_to") == agent and t.get("status") != "done"]
    if not rest:
        call(f"agents/{agent}", "PATCH", {"status": "idle"})
    return {"ok": True, "task": task_key, "remaining_for_agent": len(rest)}


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 1
    cmd = sys.argv[1]
    if cmd == "pending":
        print(json.dumps(pending(), ensure_ascii=False, indent=2))
    elif cmd == "reply":
        print(json.dumps(reply(sys.argv[2], sys.argv[3], sys.argv[4]), ensure_ascii=False))
    elif cmd == "task-done":
        print(json.dumps(task_done(sys.argv[2], sys.argv[3]), ensure_ascii=False))
    elif cmd == "agents":
        print(json.dumps(call("agents"), ensure_ascii=False, indent=2))
    elif cmd == "reset":
        print(json.dumps(reset(), ensure_ascii=False))
    else:
        print(__doc__)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
