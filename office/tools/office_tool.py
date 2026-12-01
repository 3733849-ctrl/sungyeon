#!/usr/bin/env python3
"""🏢 피클 합동 비서실 — 5분 감지·부하 갱신용 DB 도우미 (표준 라이브러리만 사용)

사용:
  python3 office_tool.py pending                 # 미처리 지시 목록(JSON)
  python3 office_tool.py reply <msg_key> <agent> "<답장>"   # 처리 표시 + 답장 남기기
  python3 office_tool.py task-done <task_key> <agent>       # 작업 완료 + 피클 대기 전환
  python3 office_tool.py agents                  # 피클 현황
  python3 office_tool.py reset                   # 새벽 4시 기준 오늘 건수·개인 건수 리셋
  python3 office_tool.py heartbeat-agent <agent> <high|medium|low> <remaining_scheduled> [personal_delta]
  python3 office_tool.py update-load <agent> <high|medium|low> <remaining_scheduled> [personal_delta]
        # 자기 여유도(quota_hint)·남은 정기 작업 수를 갱신하고, 개인 처리 건수를 증가분만큼 더한다.
        # 예) python3 office_tool.py heartbeat-agent namu high 2 1
"""
import json
import sys
import time
import urllib.error
import urllib.request

BASE = "https://pickle-office-hwan-default-rtdb.asia-southeast1.firebasedatabase.app"
QUOTA_HINTS = ("high", "medium", "low")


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
            call(f"agents/{aid}", "PATCH", {
                "tasks_today": 0,
                "personal_today": 0,
                "tasks_date": today,
            })
            changed[aid] = today
    return {"ok": True, "service_day": today, "reset": changed}


def _int0(v):
    try:
        return max(0, int(v))
    except (TypeError, ValueError):
        return None


def heartbeat_agent(agent, quota_hint, remaining_scheduled, personal_delta=0):
    """quota_hint·remaining_scheduled를 갱신하고 personal_today를 개인 처리 증가분만큼 더한다.

    서비스데이가 바뀐 뒤 처음 호출되면 tasks_today/personal_today를 새 날 기준으로 시작한다.
    """
    agent = str(agent or "").strip()
    quota_hint = str(quota_hint or "").strip().lower()
    if not agent:
        return {"ok": False, "error": "agent(피클 id)가 필요합니다."}
    if quota_hint not in QUOTA_HINTS:
        return {"ok": False, "error": "quota_hint는 high / medium / low 중 하나여야 합니다.", "given": quota_hint}
    rem = _int0(remaining_scheduled)
    if rem is None:
        return {"ok": False, "error": "remaining_scheduled는 0 이상의 정수여야 합니다.", "given": remaining_scheduled}
    delta = _int0(personal_delta if personal_delta not in (None, "") else 0)
    if delta is None:
        return {"ok": False, "error": "personal_delta는 0 이상의 정수여야 합니다.", "given": personal_delta}

    cur = call(f"agents/{agent}")
    if not isinstance(cur, dict):
        return {"ok": False, "error": f"/agents/{agent}에 등록된 피클이 없습니다."}

    today = service_day()
    fresh_day = cur.get("tasks_date") != today
    before_personal = 0 if fresh_day else _int0(cur.get("personal_today")) or 0
    before_tasks = 0 if fresh_day else _int0(cur.get("tasks_today")) or 0
    after_personal = before_personal + delta

    patch = {
        "quota_hint": quota_hint,
        "remaining_scheduled": rem,
        "personal_today": after_personal,
        "load_at": {".sv": "timestamp"},
    }
    if fresh_day:                       # 새 서비스데이 첫 호출 → 오늘 카운터도 새 날로
        patch["tasks_today"] = 0
        patch["tasks_date"] = today
    call(f"agents/{agent}", "PATCH", patch)

    return {
        "ok": True,
        "agent": agent,
        "name": cur.get("name", agent),
        "service_day": today,
        "quota_hint": quota_hint,
        "remaining_scheduled": rem,
        "personal_today": after_personal,
        "tasks_today": patch.get("tasks_today", before_tasks),
        "personal_delta": delta,
        "day_rolled": fresh_day,
    }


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
    try:
        if cmd == "pending":
            print(json.dumps(pending(), ensure_ascii=False, indent=2))
        elif cmd == "reply":
            if len(sys.argv) < 5:
                print("사용: reply <msg_key> <agent> \"<답장>\"")
                return 1
            print(json.dumps(reply(sys.argv[2], sys.argv[3], sys.argv[4]), ensure_ascii=False))
        elif cmd == "task-done":
            if len(sys.argv) < 4:
                print("사용: task-done <task_key> <agent>")
                return 1
            print(json.dumps(task_done(sys.argv[2], sys.argv[3]), ensure_ascii=False))
        elif cmd == "agents":
            print(json.dumps(call("agents"), ensure_ascii=False, indent=2))
        elif cmd == "reset":
            print(json.dumps(reset(), ensure_ascii=False))
        elif cmd in ("heartbeat-agent", "heartbeat", "update-load"):
            if len(sys.argv) < 5:
                print("사용: heartbeat-agent <agent> <high|medium|low> <remaining_scheduled> [personal_delta]")
                return 1
            delta = sys.argv[5] if len(sys.argv) > 5 else 0
            out = heartbeat_agent(sys.argv[2], sys.argv[3], sys.argv[4], delta)
            print(json.dumps(out, ensure_ascii=False))
            return 0 if out.get("ok") else 1
        else:
            print(__doc__)
            return 1
    except urllib.error.URLError as e:
        print(json.dumps({"ok": False, "error": f"DB 연결 실패: {e}"}, ensure_ascii=False))
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
