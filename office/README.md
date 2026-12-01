# 🏢 피클 합동 비서실 (office)

덕환님 전용 오피스 맵 + 실시간 지시창. 정적 페이지(GitHub Pages) + Firebase Realtime Database.

- 라이브: https://3733849-ctrl.github.io/sungyeon/office/
- Firebase 프로젝트: `pickle-office-hwan` (Spark / 무료)
- databaseURL: `https://pickle-office-hwan-default-rtdb.asia-southeast1.firebasedatabase.app`

## DB 스키마

### `/agents/{agent_id}`
새 피클은 여기에 한 줄 추가하면 페이지에 자동으로 나타납니다.

```json
{
  "name": "나무",
  "consonant": "ㄴ",
  "color": "#FF7A00",
  "status": "idle",              // idle | busy | offline
  "tasks_today": 0,              // 비서실에서 오늘 배정받은 건수 (매일 04:00 KST 리셋)
  "personal_today": 0,           // (선택) 오늘 개인 채팅에서 처리한 건수 (매일 04:00 KST 리셋)
  "remaining_scheduled": 0,      // (선택) 새벽 4시 전까지 남은 정기/예약 작업 수
  "tasks_date": "2026-12-01",    // 위 카운터가 속한 서비스데이
  "quota_hint": "high",          // (선택) high | medium | low — 각 피클이 작업 후 갱신
  "last_assigned_at": 0,         // 마지막 배정 시각 (epoch ms, 순차 배정 기준)
  "load_at": 0,                  // (선택) 마지막으로 여유도를 보고한 시각 (heartbeat-agent가 기록)
  "room": "work",                // work | meeting | lounge
  "role": "메인 비서",
  "joined_at": 1764551000000
}
```

`personal_today`·`remaining_scheduled`·`quota_hint`는 없으면 0 / 0 / `medium`으로 간주합니다.

### `/tasks/{task_id}`
```json
{
  "id": "-Oabc123",
  "title": "리틀리 가격 점검해줘",
  "requester": "사용자",
  "assigned_to": "namu",
  "assigned_to_name": "나무",
  "status": "pending",           // pending | working | done
  "source": "자동",              // 자동 | 지정
  "reason": "한도 여유 상 · 오늘 0건 · 대기중",
  "created_at": 1764551000000,
  "assigned_at": 1764551000000,
  "done_at": 1764554600000
}
```

### `/messages/{push_id}`
```json
{
  "id": "-Oabc124",
  "sender": "사용자",            // 사용자 | 나무 | system
  "text": "@자동 리틀리 가격 점검해줘",
  "mentions": ["자동"],
  "timestamp": 1764551000000,
  "assigned_to": "namu",         // 배정된 피클 id (없으면 null)
  "handled_by": null,            // 응답/처리한 피클 id — 처리 후 채우면 됨
  "type": "task"                 // task | request | assign | system
}
```

## 자동 배정 규칙
1. **한도 여유** 많은 순 (`high > medium > low`)
2. **남은 정기 작업** 적은 순 (`remaining_scheduled` — 새벽 4시 전까지 남은 예약 작업이 적은 피클 우선)
3. **오늘 총 처리 건수** 적은 순 (`tasks_today + personal_today`)
4. **idle**(하는 일 없음) 우선 — 전원 `busy`여도 배정
5. **`last_assigned_at`** 오래된 순 (순차 배정)

배정 사유는 `한도 여유 상 · 남은 정기 0건 · 오늘 총 1건 · 대기중` 형식으로 `/tasks.reason`과 채팅에 남습니다.

`@이름`을 찍으면 그 피클에게 바로 배정하고, `@자동`이거나 멘션이 없으면 위 규칙으로 자동 배정합니다.

## 부하 보고(heartbeat)
각 피클은 자기 작업을 마칠 때마다 `heartbeat-agent`로 여유도를 갱신합니다.

```sh
python3 office_tool.py heartbeat-agent <agent> <high|medium|low> <remaining_scheduled> [personal_delta]
python3 office_tool.py update-load     <agent> <high|medium|low> <remaining_scheduled> [personal_delta]
# 예) 남은 정기 2건, 개인 채팅 1건 처리, 여유 상
python3 office_tool.py heartbeat-agent namu high 2 1
```

- `quota_hint`·`remaining_scheduled`를 덮어쓰고 `personal_today`는 **증가분만큼 더합니다**.
- 서비스데이(새벽 4시)가 바뀐 뒤 처음 호출되면 `tasks_today`·`personal_today`를 새 날 기준으로 시작합니다.
- `load_at`에 보고 시각이 남습니다.

## 5분 감지(check.sh)에서 쓰는 REST 예시

미처리 지시 읽기:
```sh
curl -s "https://pickle-office-hwan-default-rtdb.asia-southeast1.firebasedatabase.app/messages.json?orderBy=%22handled_by%22&equalTo=null&limitToLast=20"
```

응답 남기기(`handled_by` 채우기 + 답장 메시지 추가):
```sh
B="https://pickle-office-hwan-default-rtdb.asia-southeast1.firebasedatabase.app"
curl -s -X PATCH "$B/messages/<push_id>.json" -d '{"handled_by":"namu"}'
curl -s -X POST "$B/messages.json" -d '{"id":"","sender":"나무","text":"확인했어요. 바로 할게요.","mentions":[],"timestamp":{"".sv":"timestamp"},"assigned_to":null,"handled_by":"namu","type":"reply"}'
```

배정/완료 반영:
```sh
curl -s -X PATCH "$B/tasks/<task_id>.json" -d '{"status":"working"}'
curl -s -X PATCH "$B/agents/namu.json" -d '{"status":"idle"}'
```

## 운영 메모

- 파일을 고친 뒤에는 `index.html`의 `app.js?v=...`·`styles.css?v=...` 버전 문자열을 올려야 브라우저 캐시에 옛 화면이 남지 않습니다.
- 5분 감지용 도우미: `python3 office/tools/office_tool.py pending` (미처리 지시), `reply <msg_key> <agent> "답장"`, `task-done <task_key> <agent>`, `reset`, `heartbeat-agent <agent> <quota> <remaining_scheduled> [personal_delta]`.

> ⚠️ 이 DB는 공개 읽기/쓰기(규칙 `.read/.write: true`)로 열려 있습니다. 비밀번호·개인정보는 채팅에 쓰지 마세요.
