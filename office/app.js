// 🏢 피클 합동 비서실 — Firebase Realtime Database 연동
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getDatabase, ref, onValue, push, set, update, get,
  serverTimestamp, query, limitToLast, runTransaction
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

/* ───────── Firebase 설정 ───────── */
const firebaseConfig = {
  apiKey: "AIzaSyBETa3QXP1t9f3ccPbqb8cLLlxBlYG4UUg",
  authDomain: "pickle-office-hwan.firebaseapp.com",
  databaseURL: "https://pickle-office-hwan-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "pickle-office-hwan",
  storageBucket: "pickle-office-hwan.firebasestorage.app",
  messagingSenderId: "667070053361",
  appId: "1:667070053361:web:92e668232251018c22e250"
};
const db = getDatabase(initializeApp(firebaseConfig));

/* ───────── 규칙 상수 ───────── */
const SVC_RESET_HOUR = 4;                 // 매일 새벽 4시 tasks_today 리셋
const QUOTA_RANK = { high: 3, medium: 2, low: 1 };
const QUOTA_LABEL = { high: "상", medium: "중", low: "하" };
const QUOTA_BASE = { high: 92, medium: 62, low: 28 };   // 예상 잔여 % 근사치
const STATUS_LABEL = { idle: "대기중", busy: "작업중", offline: "오프라인" };
const ROOMS = ["work", "meeting", "lounge"];
const ROOM_LABEL = { work: "작업실", meeting: "회의실", lounge: "휴게실" };
const ROOM_ICON = { work: "💻", meeting: "🗣️", lounge: "☕" };

/* ───────── 상태 ───────── */
let agents = {};
let tasks = [];
let messages = [];
let seeded = false;
let loaded = false;  // 첫 agents 값이 도착했는가
let bob = false;   // 사용자가 위로 올려 읽는 중이면 자동 스크롤 멈춤

/* 진단: 오류를 화면에 남긴다 */
function showErr(where, e) {
  console.error(where, e);
  const c = document.getElementById("connText");
  if (c) c.textContent = `오류(${where}): ${(e && e.message) || e}`;
}
window.addEventListener("error", (e) => showErr("window", e.error || e.message));
window.addEventListener("unhandledrejection", (e) => showErr("promise", e.reason));

/* ───────── 유틸 ───────── */
const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
};
function serviceDayKey(d = new Date()) {
  const x = new Date(d.getTime());
  if (x.getHours() < SVC_RESET_HOUR) x.setDate(x.getDate() - 1);
  const p = (n) => String(n).padStart(2, "0");
  return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}`;
}
function hhmm(ts) {
  if (!ts) return "…";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "…";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
function ago(ts) {
  if (!ts) return "배정 이력 없음";
  const m = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (m < 1) return "방금 배정";
  if (m < 60) return `${m}분 전`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}시간 전`;
  return `${Math.round(h / 24)}일 전`;
}
const qRank = (q) => QUOTA_RANK[q] || 2;
const qLabel = (q) => QUOTA_LABEL[q] || "중";
const statusOf = (a) => (a.status === "busy" ? "busy" : a.status === "offline" ? "offline" : "idle");
const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
const remScheduled = (a) => num(a.remaining_scheduled);          // 새벽 4시 전까지 남은 정기/예약 작업
const personalToday = (a) => num(a.personal_today);              // 오늘 개인 채팅 처리 건수
const totalToday = (a) => num(a.tasks_today) + personalToday(a); // 오늘 총 처리 건수
function estRemain(a) {
  const base = QUOTA_BASE[a.quota_hint] ?? QUOTA_BASE.medium;
  return Math.max(5, Math.min(100, Math.round(base - totalToday(a) * 9)));
}
function agentList() {
  return Object.entries(agents).filter(([, a]) => a && typeof a === "object");
}
function agentName(id) {
  return (id && agents[id] && agents[id].name) || id || "";
}

/* ───────── 자동 배정 (스마트 큐) ─────────
   1순위 한도 여유(high > medium > low)
   2순위 남은 정기 작업 적은 순 (새벽 4시 전까지 남은 예약 작업)
   3순위 오늘 총 처리 건수 적은 순 (비서실 tasks_today + 개인 personal_today)
   4순위 idle(대기중) 우선 (전원 busy여도 배정)
   5순위 last_assigned_at 오래된 순 (순차 배정)                          */
function cmpAgents([, x], [, y]) {
  const q = qRank(y.quota_hint) - qRank(x.quota_hint);                 // 1) 한도 여유
  if (q) return q;
  const r = remScheduled(x) - remScheduled(y);                        // 2) 남은 정기 적은 순
  if (r) return r;
  const t = totalToday(x) - totalToday(y);                            // 3) 오늘 총 건수 적은 순
  if (t) return t;
  const idle = (statusOf(x) === "idle" ? 0 : 1) - (statusOf(y) === "idle" ? 0 : 1); // 4) 먼저 노는 피클
  if (idle) return idle;
  return (x.last_assigned_at || 0) - (y.last_assigned_at || 0);        // 5) 순차(오래된 순)
}
function reasonFor(a) {
  return `한도 여유 ${qLabel(a.quota_hint)} · 남은 정기 ${remScheduled(a)}건 · 오늘 총 ${totalToday(a)}건 · ${STATUS_LABEL[statusOf(a)]}`;
}
function pickAgent() {
  const pool = agentList().filter(([, a]) => statusOf(a) !== "offline");
  if (!pool.length) return null;
  pool.sort(cmpAgents);
  const [id, a] = pool[0];
  return { id, agent: a, reason: reasonFor(a) };
}

/* ───────── 시드: 나무 ───────── */
const SEED_AGENT = () => ({
  name: "나무",
  consonant: "ㄴ",
  color: "#FF7A00",
  status: "idle",
  tasks_today: 0,
  personal_today: 0,
  remaining_scheduled: 0,
  tasks_date: serviceDayKey(),
  quota_hint: "high",
  last_assigned_at: 0,
  room: "work",
  role: "메인 비서",
  joined_at: Date.now()
});

let ensuring = false;
async function ensureSeed() {
  if (ensuring || seeded) return;
  ensuring = true;
  try {
    const snap = await get(ref(db, "agents"));
    if (snap.exists()) {
      seeded = true;
      loaded = true;
      agents = snap.val() || {};
      renderAll();
      resetDailyCounters();
    } else {
      const seed = SEED_AGENT();
      await set(ref(db, "agents/namu"), seed);
      seeded = true;
      loaded = true;
      agents = { namu: seed };     // 로컬에 쓴 값으로 즉시 반영
      renderAll();
      resetDailyCounters();
      try {                        // 서버 값으로 한 번 더 맞춘다
        const after = await get(ref(db, "agents"));
        if (after.exists()) { agents = after.val() || {}; renderAll(); }
      } catch (_) { /* 무시 */ }
    }
  } catch (e) {
    showErr("seed", e);
  } finally {
    ensuring = false;
  }
}

/* ───────── 날짜 리셋(새벽 4시 기준) ───────── */
function resetDailyCounters() {
  const today = serviceDayKey();
  const patch = {};
  let dirty = false;
  for (const [id, a] of agentList()) {
    if (a.tasks_date !== today) {
      patch[`agents/${id}/tasks_today`] = 0;
      patch[`agents/${id}/personal_today`] = 0;
      patch[`agents/${id}/tasks_date`] = today;
      dirty = true;
    }
  }
  if (dirty) update(ref(db), patch).catch((e) => console.warn("리셋 실패", e));
}

/* ───────── 연결 상태 ───────── */
onValue(ref(db, ".info/connected"), (s) => {
  const on = s.val() === true;
  const c = $("#conn");
  c.className = "conn " + (on ? "on" : "off");
  $("#connText").textContent = on ? "실시간 연결됨" : "연결 끊김";
});

/* ───────── 데이터 구독 ───────── */
onValue(ref(db, "agents"), (snap) => {
  try {
    if (!snap.exists()) {
      ensureSeed();
      return;
    }
    seeded = true;
    loaded = true;
    agents = snap.val() || {};
    renderAll();
    resetDailyCounters();
  } catch (e) { showErr("agents", e); }
});

/* 연결이 살아나면 한 번 더 확인 (빈 화면 고정 방지) */
onValue(ref(db, ".info/connected"), (s) => {
  if (s.val() === true) setTimeout(() => { if (!agentList().length) { seeded = false; ensureSeed(); } }, 1200);
});

onValue(query(ref(db, "messages"), limitToLast(200)), (snap) => {
  const v = snap.val() || {};
  messages = Object.entries(v)
    .map(([k, m]) => Object.assign({ id: (m && m.id) || k, _k: k }, m))
    .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0) || String(a._k).localeCompare(String(b._k)));
  renderMessages();
});

onValue(ref(db, "tasks"), (snap) => {
  try {
    const v = snap.val() || {};
    tasks = Object.entries(v).map(([k, t]) => Object.assign({ id: (t && t.id) || k, _k: k }, t));
    renderTasks();
    renderAll();
  } catch (e) { showErr("tasks", e); }
});

setInterval(() => {
  resetDailyCounters();
  renderOffice();
  renderAgentCards();
}, 60000);

/* ───────── 렌더: 오피스 맵 ───────── */
function renderOffice() {
  const byRoom = { work: [], meeting: [], lounge: [] };
  for (const [id, a] of agentList()) {
    const r = byRoom[a.room] ? a.room : "work";
    byRoom[r].push([id, a]);
  }
  for (const room of ROOMS) {
    const box = document.getElementById(`room-${room}`);
    if (!box) continue;
    box.textContent = "";
    const list = byRoom[room].sort(([, a], [, b]) => (a.name || "").localeCompare(b.name || ""));
    if (!list.length) {
      box.appendChild(el("div", "empty-room", loaded ? "비어 있음" : "…"));
      continue;
    }
    for (const [id, a] of list) {
      const st = statusOf(a);
      const t = el("div", `token ${st}`);
      t.dataset.id = id;
      const av = el("div", "av", a.consonant || (a.name || "?").slice(0, 1));
      av.style.background = a.color || "#FF7A00";
      av.style.borderColor = st === "busy" ? "#ffb469" : "transparent";
      av.appendChild(el("span", "st"));
      t.appendChild(av);
      t.appendChild(el("div", "nm", `${a.name || id}${a.consonant ? `(${a.consonant})` : ""}`));
      t.addEventListener("click", () => focusCard(id));
      box.appendChild(t);
    }
  }
}

function focusCard(id) {
  const card = document.querySelector(`.agent-card[data-id="${CSS.escape(id)}"]`);
  if (!card) return;
  card.scrollIntoView({ behavior: "smooth", block: "center" });
  card.classList.add("flash");
  setTimeout(() => card.classList.remove("flash"), 900);
}

/* ───────── 렌더: 피클 카드 ───────── */
function renderAgentCards() {
  const box = $("#agentCards");
  box.textContent = "";
  const list = agentList().sort(cmpAgents);
  if (!list.length) {
    box.appendChild(el("div", "empty", loaded ? "등록된 피클이 없습니다." : "피클 불러오는 중…"));
    return;
  }
  for (const [id, a] of list) {
    const st = statusOf(a);
    const card = el("div", "agent-card");
    card.dataset.id = id;

    const top = el("div", "ag-top");
    const av = el("div", "ag-av", a.consonant || (a.name || "?").slice(0, 1));
    av.style.background = a.color || "#FF7A00";
    top.appendChild(av);

    const mid = el("div");
    const nm = el("div", "ag-name", a.name || id);
    if (a.role) nm.appendChild(el("span", "role", a.role));
    mid.appendChild(nm);
    mid.appendChild(el("div", "ag-sub", `${STATUS_LABEL[st]} · ${ROOM_LABEL[a.room] || "작업실"} · ${ago(a.last_assigned_at)}`));
    top.appendChild(mid);

    const cnt = el("div", "ag-count");
    cnt.appendChild(el("b", null, totalToday(a)));
    cnt.appendChild(document.createTextNode("오늘 총"));
    const load = el("div", "load");
    const rem = remScheduled(a);
    load.appendChild(el("span", "rem" + (rem > 0 ? " hot" : ""), `남은 정기 ${rem}건`));
    load.appendChild(el("span", "sep", "·"));
    load.appendChild(el("span", "per", `개인 ${personalToday(a)}건`));
    cnt.appendChild(load);
    cnt.title = `오늘 총 ${totalToday(a)}건 = 비서실 ${num(a.tasks_today)}건 + 개인 ${personalToday(a)}건 / 남은 정기 ${rem}건`;
    top.appendChild(cnt);
    card.appendChild(top);

    const row = el("div", "ag-row");
    const qBtn = el("button", `chip q-${a.quota_hint || "medium"}`, `한도 여유 ${qLabel(a.quota_hint)} · 예상 ${estRemain(a)}%`);
    qBtn.title = "탭하면 상→중→하 순으로 바뀝니다";
    qBtn.addEventListener("click", () => cycleQuota(id, a));
    row.appendChild(qBtn);

    const sBtn = el("button", `chip st-${st}`, STATUS_LABEL[st]);
    sBtn.title = "탭하면 대기중→작업중→오프라인";
    sBtn.addEventListener("click", () => cycleStatus(id, a));
    row.appendChild(sBtn);

    const rBtn = el("button", "chip", ROOM_LABEL[a.room] || "작업실");
    rBtn.title = "탭하면 방을 옮깁니다";
    rBtn.addEventListener("click", () => cycleRoom(id, a));
    row.appendChild(rBtn);

    card.appendChild(row);

    const bar = el("div", "bar");
    const fill = el("i");
    fill.style.width = `${estRemain(a)}%`;
    bar.appendChild(fill);
    card.appendChild(bar);

    box.appendChild(card);
  }
}

async function cycleQuota(id, a) {
  const order = ["high", "medium", "low"];
  const next = order[(order.indexOf(a.quota_hint || "medium") + 1) % order.length];
  try { await update(ref(db, `agents/${id}`), { quota_hint: next }); }
  catch (e) { console.warn(e); }
}
async function cycleStatus(id, a) {
  const order = ["idle", "busy", "offline"];
  const next = order[(order.indexOf(statusOf(a)) + 1) % order.length];
  try { await update(ref(db, `agents/${id}`), { status: next }); }
  catch (e) { console.warn(e); }
}
async function cycleRoom(id, a) {
  const idx = ROOMS.indexOf(a.room);
  const next = ROOMS[(idx < 0 ? 0 : idx + 1) % ROOMS.length];
  try { await update(ref(db, `agents/${id}`), { room: next }); }
  catch (e) { console.warn(e); }
}

/* ───────── 렌더: 작업 목록 ───────── */
function renderTasks() {
  const box = $("#taskList");
  if (!box) return;
  box.textContent = "";
  const all = Array.isArray(tasks) ? tasks : [];
  const list = all.slice().sort((a, b) => (b.created_at || 0) - (a.created_at || 0)).slice(0, 8);
  const open = all.filter((t) => t.status !== "done").length;
  $("#taskCount").textContent = all.length ? `진행 ${open} / 전체 ${all.length}` : "";
  if (!list.length) {
    box.appendChild(el("div", "empty", "아직 배정된 일이 없습니다. 지시창에서 한 줄 보내 보세요."));
    return;
  }
  for (const t of list) {
    const row = el("div", "task");
    const body = el("div", "body");
    body.appendChild(el("div", "tt", t.title || "(내용 없음)"));
    const meta = el("div", "meta");
    const stt = t.status === "done" ? "done" : t.status === "working" ? "working" : "pending";
    meta.appendChild(el("span", `pill ${stt}`, stt === "done" ? "완료" : stt === "working" ? "진행중" : "대기"));
    meta.appendChild(el("span", null, `→ ${agentName(t.assigned_to) || "미배정"}`));
    if (t.source) meta.appendChild(el("span", null, t.source === "지정" ? "지정 호출" : "자동 배정"));
    meta.appendChild(el("span", null, hhmm(t.created_at)));
    body.appendChild(meta);
    row.appendChild(body);
    if (t.status !== "done") {
      const b = el("button", "donebtn", "✓");
      b.title = "완료 처리";
      b.addEventListener("click", () => completeTask(t));
      row.appendChild(b);
    }
    box.appendChild(row);
  }
}

async function completeTask(t) {
  try {
    await update(ref(db, `tasks/${t._k}`), { status: "done", done_at: serverTimestamp() });
    const restOpen = tasks.some(
      (x) => x._k !== t._k && x.assigned_to === t.assigned_to && x.status !== "done"
    );
    if (!restOpen && t.assigned_to) {
      await update(ref(db, `agents/${t.assigned_to}`), { status: "idle" });
    }
  } catch (e) { console.warn(e); }
}

/* ───────── 렌더: 채팅 ───────── */
function renderMessages() {
  const box = $("#chatList");
  box.textContent = "";
  if (!messages.length) {
    box.appendChild(el("div", "empty", "아직 대화가 없습니다. 아래에 할 일을 적어 보내면 한도 많은 피클부터 배정합니다."));
  }
  for (const m of messages) {
    const isMe = m.sender === "사용자" || m.sender === "user";
    const isSys = m.sender === "system" || m.type === "assign" || m.type === "system";
    const div = el("div", "msg" + (isMe ? " me" : isSys ? " sys" : ""));
    if (isSys) {
      div.appendChild(mentionNodes(m.text || ""));
      if (m.assigned_to) {
        const s = el("div");
        s.appendChild(el("span", "asg", `→ ${agentName(m.assigned_to)}`));
        div.appendChild(s);
      }
    } else {
      const who = el("div", "who");
      who.appendChild(el("span", null, m.sender || "?"));
      who.appendChild(el("span", "tm", hhmm(m.timestamp)));
      div.appendChild(who);
      div.appendChild(mentionNodes(m.text || ""));
      if (m.assigned_to) {
        const s = el("div");
        s.style.marginTop = "4px";
        s.appendChild(el("span", "asg", `${agentName(m.assigned_to)} 담당`));
        div.appendChild(s);
      }
      if (m.handled_by) {
        const h = el("div", "tm", `완료: ${agentName(m.handled_by) || m.handled_by}`);
        h.style.marginTop = "3px";
        div.appendChild(h);
      }
    }
    box.appendChild(div);
  }
  if (!bob) box.scrollTop = box.scrollHeight;
}

function mentionNodes(text) {
  const frag = document.createDocumentFragment();
  const re = /@([가-힣A-Za-z0-9_.]+)/g;
  let last = 0, m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
    frag.appendChild(el("span", "mention", `@${m[1]}`));
    last = m.index + m[0].length;
  }
  if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
  return frag;
}

/* ───────── 빠른 버튼 ───────── */
function renderQuick() {
  const box = $("#quick");
  box.textContent = "";
  const auto = el("button", "auto", "⚡ 자동 배정");
  auto.addEventListener("click", () => send("", true));
  box.appendChild(auto);
  for (const [id, a] of agentList()) {
    const b = el("button", null, `@${a.name || id}`);
    b.addEventListener("click", () => {
      const input = $("#input");
      input.value = (`@${a.name || id} ` + input.value).trim();
      input.focus();
    });
    box.appendChild(b);
  }
}

function renderAll() {
  renderOffice();
  renderAgentCards();
  renderQuick();
  renderTasks();
}

/* ───────── 보내기 + 자동 배정 ───────── */
async function send(textArg, forceAuto) {
  const input = $("#input");
  const text = String(textArg ?? input.value ?? "").trim();
  if (!text && !forceAuto) return;

  const mentioned = [...text.matchAll(/@([가-힣A-Za-z0-9_.]+)/g)].map((m) => m[1]);
  const autoWords = mentioned.some((w) => ["자동", "auto", "아무나", "전체"].includes(w));

  let targetId = null, explicit = false;
  for (const w of mentioned) {
    const hit = agentList().find(([id, a]) => (a.name && a.name === w) || (a.consonant && a.consonant === w));
    if (hit) { targetId = hit[0]; explicit = true; break; }
  }

  let reason = "";
  if (!targetId) {
    const pick = pickAgent();
    if (pick) { targetId = pick.id; reason = pick.reason; }
  } else {
    reason = reasonFor(agents[targetId]);
  }

  const msgText = text || "⚡ 자동 배정 요청";
  const msgRef = push(ref(db, "messages"));
  const msg = {
    id: msgRef.key,
    sender: "사용자",
    text: msgText,
    mentions: mentioned,
    timestamp: serverTimestamp(),
    assigned_to: targetId || null,
    handled_by: null,
    type: explicit ? "request" : "task"
  };
  try {
    await set(msgRef, msg);
    input.value = "";

    if (!targetId) {
      await set(push(ref(db, "messages")), {
        id: "", sender: "system", type: "system", text: "등록된 피클이 없어 배정하지 못했습니다.",
        timestamp: serverTimestamp(), mentions: [], assigned_to: null, handled_by: null
      });
      return;
    }

    const now = Date.now();
    const day = serviceDayKey();
    const taskRef = push(ref(db, "tasks"));
    await set(taskRef, {
      id: taskRef.key,
      title: msgText,
      requester: "사용자",
      assigned_to: targetId,
      assigned_to_name: agentName(targetId),
      status: "pending",
      source: explicit ? "지정" : "자동",
      reason,
      created_at: serverTimestamp(),
      assigned_at: now
    });
    await runTransaction(ref(db, `agents/${targetId}/tasks_today`), (v) => (Number(v) || 0) + 1);
    await update(ref(db, `agents/${targetId}`), {
      last_assigned_at: now,
      status: "busy",
      tasks_date: day
    });
    await set(push(ref(db, "messages")), {
      id: "", sender: "system", type: "assign", text: `배정 완료 → ${agentName(targetId)}`,
      timestamp: serverTimestamp(), mentions: [], assigned_to: targetId, handled_by: null,
      reason
    });
  } catch (e) {
    console.error("전송 실패", e);
    alert("전송 실패: " + (e && e.message ? e.message : e));
  }
}

/* ───────── 이벤트 ───────── */
$("#composer").addEventListener("submit", (e) => {
  e.preventDefault();
  send();
});
$("#input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
});
$("#scrollBottom").addEventListener("click", () => {
  bob = false;
  const box = $("#chatList");
  box.scrollTop = box.scrollHeight;
});
$("#chatList").addEventListener("scroll", () => {
  const box = $("#chatList");
  bob = box.scrollHeight - box.scrollTop - box.clientHeight > 80;
});

/* 시작 시 등록된 피클 확인용 1회 읽기(시드 보장) */
renderAll();
ensureSeed();
