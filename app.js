'use strict';
/* 성경통독 시험판
 * - 본문: ../bible-data/bible.json (PC에서 시험할 때) 또는 기기에 한 번 불러온 파일(IndexedDB)
 * - 진행 기록: localStorage (이 기기에만)
 * - 받아쓰기: 브라우저 음성 인식(ko-KR), 끊기면 자동으로 다시 켬
 */

const PLAN_DAYS = 365;
const LS_SETTINGS = 'tongdok.settings';
const LS_READ = 'tongdok.read';
const $ = (id) => document.getElementById(id);

/* ---------- 저장 ---------- */
function lsGet(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}
function lsSet(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}
function idb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('tongdok', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbGet(key) {
  try {
    const db = await idb();
    return await new Promise((res, rej) => {
      const r = db.transaction('kv').objectStore('kv').get(key);
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  } catch { return undefined; }
}
async function idbSet(key, value) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(value, key);
    tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
  });
}

/* ---------- 날짜 ---------- */
function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function dayDiff(a, b) { // b - a, 날짜 문자열
  const [y1, m1, d1] = a.split('-').map(Number), [y2, m2, d2] = b.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}
function addDays(s, n) {
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCMonth() + 1}월 ${t.getUTCDate()}일`;
}

/* ---------- 상태 ---------- */
const settings = Object.assign({ start: null, font: 20 }, lsGet(LS_SETTINGS, {}));
if (!settings.start) { settings.start = todayStr(); lsSet(LS_SETTINGS, settings); }
let readMap = lsGet(LS_READ, {});           // "권.장.절" -> 1
let bible = null;
let plan = [];                               // [[{b,c}...] x 365]
let day = 1;
let items = [];                              // 오늘 읽을 절 목록
let pos = 0;                                 // 지금 읽을 차례인 절(items 번호)

function key(it) { return `${it.b}.${it.c}.${it.v}`; }
function isRead(it) { return !!readMap[key(it)]; }
function saveRead() { lsSet(LS_READ, readMap); scheduleSync(); }

/* ---------- 통독표: 1189장을 365일에 3~4장씩 ---------- */
function buildPlan() {
  const chapters = [];
  bible.books.forEach((bk, bi) => bk.chapters.forEach((ch) => chapters.push({ b: bi + 1, c: ch.c })));
  plan = [];
  for (let d = 0; d < PLAN_DAYS; d++) {
    const s = Math.floor(d * chapters.length / PLAN_DAYS), e = Math.floor((d + 1) * chapters.length / PLAN_DAYS);
    plan.push(chapters.slice(s, e));
  }
}
function rangeText(chs) {
  const parts = [];
  for (const x of chs) {
    const last = parts[parts.length - 1];
    if (last && last.b === x.b && last.e === x.c - 1) last.e = x.c; else parts.push({ b: x.b, s: x.c, e: x.c });
  }
  return parts.map((p) => {
    const bk = bible.books[p.b - 1];
    const unit = p.b === 19 ? '편' : '장';
    return `${bk.name} ${p.s}${p.e !== p.s ? '–' + p.e : ''}${unit}`;
  }).join(', ');
}

/* ---------- 글자 맞추기 ---------- */
const DIG = '영일이삼사오육칠팔구';
function under1e4(x) {
  let r = '';
  for (const [u, v] of [['천', 1000], ['백', 100], ['십', 10]]) {
    const d = Math.floor(x / v) % 10;
    if (d) r += (d === 1 ? '' : DIG[d]) + u;
  }
  if (x % 10) r += DIG[x % 10];
  return r;
}
function numToKo(n) {
  if (!Number.isFinite(n)) return '';
  if (n === 0) return '영';
  const eok = Math.floor(n / 1e8), man = Math.floor(n / 1e4) % 1e4, rest = n % 1e4;
  let r = '';
  if (eok) r += under1e4(eok) + '억';
  if (man) r += (man === 1 ? '' : under1e4(man)) + '만';
  return r + under1e4(rest);
}
function isHangul(c) { const k = c.charCodeAt(0); return k >= 0xAC00 && k <= 0xD7A3; }
function normWithMap(text) { // 한글 음절만 남기고, 원래 글자 위치를 기억
  let s = ''; const map = [];
  for (let i = 0; i < text.length; i++) if (isHangul(text[i])) { s += text[i]; map.push(i); }
  return { s, map };
}
function normSpeech(t) {
  t = t.replace(/\d[\d,]*/g, (m) => numToKo(parseInt(m.replace(/,/g, ''), 10)));
  let s = '';
  for (const c of t) if (isHangul(c)) s += c;
  return s;
}
// 절(V) 안의 글자와 받아쓴 글(U)의 가장 잘 맞는 부분을 찾는다(지역 정렬).
function align(V, U) {
  const n = V.length, m = U.length;
  let pH = new Int32Array(m + 1), pM = new Int32Array(m + 1), pS = new Int32Array(m + 1);
  let cH = new Int32Array(m + 1), cM = new Int32Array(m + 1), cS = new Int32Array(m + 1);
  const best = { score: 0, matched: 0, vStart: 0, vEnd: 0, uEnd: 0 };
  for (let i = 1; i <= n; i++) {
    const vc = V[i - 1];
    cH[0] = 0; cM[0] = 0; cS[0] = i;
    for (let j = 1; j <= m; j++) {
      const eq = vc === U[j - 1];
      let h, mm, st;
      if (pH[j - 1] > 0) { h = pH[j - 1] + (eq ? 2 : -1); mm = pM[j - 1] + (eq ? 1 : 0); st = pS[j - 1]; }
      else { h = eq ? 2 : -1; mm = eq ? 1 : 0; st = i - 1; }
      const up = pH[j] - 1;   // 받아쓰기가 이 글자를 놓침
      if (up > h) { h = up; mm = pM[j]; st = pS[j]; }
      const left = cH[j - 1] - 1; // 받아쓰기에 다른 글자가 끼어듦
      if (left > h) { h = left; mm = cM[j - 1]; st = cS[j - 1]; }
      if (h <= 0) { h = 0; mm = 0; st = i; }
      cH[j] = h; cM[j] = mm; cS[j] = st;
      if (h > best.score || (h === best.score && h > 0 && i > best.vEnd)) {
        best.score = h; best.matched = mm; best.vStart = st; best.vEnd = i; best.uEnd = j;
      }
    }
    [pH, cH] = [cH, pH]; [pM, cM] = [cM, pM]; [pS, cS] = [cS, pS];
  }
  return best;
}
function isDone(it, r, strict) {
  const n = it.norm.s.length;
  if (!n) return false;
  const need = strict ? 0.7 : 0.6;
  const tail = Math.max(2, Math.round(n * 0.12));
  return r.matched >= Math.min(n, 4) && r.matched / n >= need && r.vEnd >= n - tail;
}

/* ---------- 화면 ---------- */
function applyFont() {
  document.documentElement.style.setProperty('--font', settings.font + 'px');
  $('fontSize').textContent = settings.font;
}
let mode = 'day';        // 'day' = 오늘 통독, 'chapter' = 골라 읽기
let sel = null;          // 골라 읽는 장 {b, c}
let chapterList = [];    // 전체 1189장 순서

function setDay(d) {
  mode = 'day';
  day = Math.min(PLAN_DAYS, Math.max(1, d));
  const chs = plan[day - 1];
  $('dayLabel').textContent = `${day}일째 · ${addDays(settings.start, day - 1)}`;
  $('rangeLabel').textContent = rangeText(chs);
  $('prevDay').disabled = day <= 1;
  $('nextDay').disabled = day >= PLAN_DAYS;
  $('prevDay').setAttribute('aria-label', '전날');
  $('nextDay').setAttribute('aria-label', '다음날');
  $('modeRow').hidden = true;
  renderChapters(chs);
}
function openChapter(b, c) {
  mode = 'chapter';
  sel = { b, c };
  const idx = chapterList.findIndex((x) => x.b === b && x.c === c);
  const bk = bible.books[b - 1];
  $('dayLabel').textContent = '골라 읽기';
  $('rangeLabel').textContent = `${bk.name} ${c}${b === 19 ? '편' : '장'}`;
  $('prevDay').disabled = idx <= 0;
  $('nextDay').disabled = idx >= chapterList.length - 1;
  $('prevDay').setAttribute('aria-label', '앞 장');
  $('nextDay').setAttribute('aria-label', '다음 장');
  $('modeRow').hidden = false;
  showReader();
  renderChapters([{ b, c }]);
}
function stepChapter(delta) {
  const idx = chapterList.findIndex((x) => x.b === sel.b && x.c === sel.c) + delta;
  if (idx >= 0 && idx < chapterList.length) openChapter(chapterList[idx].b, chapterList[idx].c);
}
function renderChapters(chs) {
  items = [];
  const reader = $('reader');
  reader.textContent = '';
  for (const { b, c } of chs) {
    const bk = bible.books[b - 1];
    const ch = bk.chapters[c - 1];
    const h = document.createElement('div');
    h.className = 'chapter-title';
    h.textContent = `${bk.name} ${c}${b === 19 ? '편' : '장'}`;
    reader.appendChild(h);
    for (const v of ch.verses) {
      if (v.h) {
        const hd = document.createElement('div');
        hd.className = 'heading';
        hd.textContent = v.h;
        reader.appendChild(hd);
      }
      const it = { b, c, v: v.v, e: v.e, text: v.t, omitted: !!v.x };
      it.norm = normWithMap(v.t.replace(/\([^)]*없음[^)]*\)/g, (m) => ' '.repeat(m.length)));
      const el = document.createElement('div');
      el.className = 'verse' + (it.omitted ? ' omitted' : '');
      const chk = document.createElement('button');
      chk.className = 'chk'; chk.type = 'button'; chk.setAttribute('aria-label', '읽음 표시');
      const num = document.createElement('span');
      num.className = 'num'; num.textContent = it.e ? `${it.v}-${it.e}` : it.v;
      const txt = document.createElement('span');
      txt.className = 'txt'; txt.textContent = v.t;
      el.append(chk, num, txt);
      it.el = el; it.txt = txt;
      const idx = items.length;
      if (!it.omitted) {
        chk.addEventListener('click', (ev) => { ev.stopPropagation(); toggleRead(idx); });
        el.addEventListener('click', () => { setPos(idx, true); });
      }
      items.push(it);
      reader.appendChild(el);
    }
  }
  const done = document.createElement('div');
  done.className = 'done-msg'; done.id = 'doneMsg';
  reader.appendChild(done);
  pos = nextUnread(0);
  resetStream();
  refresh(true);
  window.scrollTo(0, 0);
}
function nextUnread(from) {
  for (let i = from; i < items.length; i++) if (!items[i].omitted && !isRead(items[i])) return i;
  return items.length;
}
function setPos(i, userAction) {
  pos = i;
  if (userAction) resetStream();
  refresh(userAction);
}
// 두 절이 합쳐진 곳(예: 신 6:18-19)은 번역을 바꿔도 맞도록 절마다 따로 기록한다.
function verseKeys(it) {
  const ks = [];
  for (let v = it.v; v <= (it.e || it.v); v++) ks.push(`${it.b}.${it.c}.${v}`);
  return ks;
}
function toggleRead(i) {
  const it = items[i];
  const on = !isRead(it);
  const was = chapterState(it.b, it.c);
  for (const k of verseKeys(it)) { if (on) readMap[k] = 1; else delete readMap[k]; }
  logIfFinished(it, was);
  saveRead();
  if (i === pos && isRead(it)) pos = nextUnread(i);
  refresh(false);
}
function markRead(i) {
  const it = items[i];
  const was = chapterState(it.b, it.c);
  for (const k of verseKeys(it)) readMap[k] = 1;
  logIfFinished(it, was);
  saveRead();
}
/* 날짜별로 그날 다 읽은 장을 적어 둔다(매일 체크의 말씀묵상 3장 판정용) */
const LS_LOG = 'tongdok.log', LS_DAILY = 'tongdok.daily';
let logMap = lsGet(LS_LOG, {});     // "2026-12-12" -> [장 순번...]
let daily = lsGet(LS_DAILY, {});    // "2026-12-12" -> { pray: "07:25" }
function logIfFinished(it, was) {
  if (was === 2 || chapterState(it.b, it.c) !== 2) return;
  const i = chapterList.findIndex((x) => x.b === it.b && x.c === it.c);
  if (i < 0) return;
  const d = todayStr();
  const arr = logMap[d] || (logMap[d] = []);
  if (!arr.includes(i)) { arr.push(i); lsSet(LS_LOG, logMap); }
}
function refresh(scroll) {
  let total = 0, got = 0;
  items.forEach((it, i) => {
    it.el.classList.toggle('read', isRead(it));
    it.el.classList.toggle('current', i === pos);
    if (i !== pos && it.partial) { it.txt.textContent = it.text; it.partial = 0; }
    if (!it.omitted) { total++; if (isRead(it)) got++; }
  });
  $('progressBar').style.width = (total ? got / total * 100 : 0) + '%';
  $('progressText').textContent = `${got} / ${total}절 읽음`;
  $('doneMsg').textContent = !(total && got === total) ? ''
    : mode === 'day' ? '오늘 읽기를 마쳤어요. 수고하셨어요!' : '이 장을 다 읽었어요.';
  if (scroll && items[pos]) items[pos].el.scrollIntoView({ block: 'center', behavior: 'smooth' });
}
function showPartial(it, r) {
  const n = it.norm.s.length;
  if (r.matched < 4 || r.vStart > n * 0.3) { if (it.partial) { it.txt.textContent = it.text; it.partial = 0; } return; }
  const cut = it.norm.map[r.vEnd - 1] + 1;
  if (it.partial === cut) return;
  it.partial = cut;
  const a = document.createElement('span'); a.className = 'got'; a.textContent = it.text.slice(0, cut);
  it.txt.textContent = '';
  it.txt.append(a, document.createTextNode(it.text.slice(cut)));
}

/* ---------- 받아쓰기 ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, want = false, baseNorm = '', sessNorm = '', sessRaw = '', cursor = 0;
let restarts = [], gotResultThisSession = false, wakeLock = null;

function stream() { return baseNorm + sessNorm; }
function resetStream() { cursor = baseNorm.length + sessNorm.length; trimBase(); }
function trimBase() {
  if (baseNorm.length > 3000) {
    const cut = Math.min(cursor, baseNorm.length) - 300;
    if (cut > 0) { baseNorm = baseNorm.slice(cut); cursor -= cut; }
  }
}
function processSpeech() {
  let s = stream();
  if (cursor > s.length) cursor = s.length;
  if (s.length - cursor > 600) cursor = s.length - 600;
  let moved = false;
  for (let guard = 0; guard < 20; guard++) {
    if (pos >= items.length) break;
    const U = s.slice(cursor);
    if (U.length < 2) break;
    const cur = items[pos];
    const r = align(cur.norm.s, U);
    if (isDone(cur, r, false)) {
      markRead(pos); cursor += r.uEnd; pos = nextUnread(pos + 1); moved = true; continue;
    }
    // 한두 절을 건너뛰고 읽은 경우
    let jumped = false;
    for (let k = pos + 1, seen = 0; k < items.length && seen < 2; k++) {
      if (items[k].omitted || isRead(items[k])) continue;
      seen++;
      const r2 = align(items[k].norm.s, U);
      if (isDone(items[k], r2, true)) {
        markRead(k); cursor += r2.uEnd; pos = nextUnread(k + 1); moved = jumped = true; break;
      }
    }
    if (jumped) continue;
    showPartial(cur, r);
    break;
  }
  if (moved) refresh(true);
}
function setMic(on, label) {
  $('micBtn').classList.toggle('on', on);
  $('micLabel').textContent = label || (on ? '멈춤' : '읽기 시작');
}
function status(t) { $('status').textContent = t; }
function showLive(raw) {
  const t = raw.slice(-60);
  $('live').innerHTML = '';
  const sp = document.createElement('span'); sp.textContent = t; $('live').appendChild(sp);
}
async function keepAwake() {
  try { if ('wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } } catch { /* 지원 안 함 */ }
}
function releaseAwake() { try { wakeLock && wakeLock.release(); } catch { } wakeLock = null; }

function makeRec() {
  const r = new SR();
  r.lang = 'ko-KR';
  r.continuous = true;
  r.interimResults = true;
  r.maxAlternatives = 1;
  r.onstart = () => { gotResultThisSession = false; sessNorm = ''; sessRaw = ''; status('듣고 있어요. 천천히 소리 내 읽어 주세요.'); };
  r.onresult = (ev) => {
    gotResultThisSession = true;
    let fin = '', inter = '';
    for (let i = 0; i < ev.results.length; i++) {
      const t = ev.results[i][0].transcript;
      if (ev.results[i].isFinal) fin += t + ' '; else inter += t;
    }
    sessRaw = fin + inter;
    sessNorm = normSpeech(sessRaw);
    showLive(sessRaw);
    processSpeech();
  };
  r.onerror = (ev) => {
    if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
      want = false;
      setMic(false);
      status('마이크나 음성 인식이 허용되지 않았어요. 아이폰이면 설정 › 일반 › 키보드 › 받아쓰기 활성화를 켜고, 사파리에서 마이크를 허용해 주세요.');
    } else if (ev.error === 'network') {
      status('음성 인식 서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요. 다시 시도할게요…');
    } else if (ev.error === 'audio-capture') {
      want = false; setMic(false);
      status('마이크를 찾지 못했어요.');
    }
    // no-speech, aborted 등은 onend에서 다시 켬
  };
  r.onend = () => {
    // 이번 회차에 받은 글은 확정된 것으로 쌓아 둔다
    baseNorm += sessNorm; sessNorm = ''; sessRaw = '';
    trimBase();
    if (!want) { setMic(false); releaseAwake(); return; }
    const now = Date.now();
    restarts = restarts.filter((t) => now - t < 15000);
    restarts.push(now);
    if (restarts.length > 8 && !gotResultThisSession) {
      want = false; setMic(false); releaseAwake();
      status('음성 인식이 자꾸 끊겨요. 마이크 버튼을 다시 눌러 주세요.');
      return;
    }
    setTimeout(() => {
      if (!want) return;
      try { rec.start(); } catch { setMic(false, '다시 시작'); want = false; status('인식이 멈췄어요. 버튼을 눌러 다시 시작해 주세요.'); }
    }, 250);
  };
  return r;
}
function startListening() {
  if (!SR) {
    status('이 브라우저는 음성 인식을 지원하지 않아요. 크롬, 엣지, 아이폰 사파리에서 열어 주세요. 절을 눌러 직접 읽음 표시를 할 수도 있어요.');
    return;
  }
  if (pos >= items.length) { status('오늘 본문을 다 읽었어요.'); return; }
  if (!rec) rec = makeRec();
  want = true;
  resetStream();
  restarts = [];
  setMic(true);
  keepAwake();
  try { rec.start(); } catch { /* 이미 켜져 있음 */ }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  refresh(true);
}
/* ---------- 진도표 ---------- */
function chapterState(b, c) { // 0 안 읽음, 1 읽는 중, 2 다 읽음
  let total = 0, got = 0;
  for (const v of bible.books[b - 1].chapters[c - 1].verses) {
    if (v.x) continue;
    total++;
    if (readMap[`${b}.${c}.${v.v}`]) got++;
  }
  return got === 0 ? 0 : got >= total ? 2 : 1;
}
function todayPlanSet() {
  const d = dayDiff(settings.start, todayStr()) + 1;
  const s = new Set();
  if (d >= 1 && d <= PLAN_DAYS) for (const x of plan[d - 1]) s.add(`${x.b}.${x.c}`);
  return s;
}
function drawChart() {
  const box = $('books');
  box.textContent = '';
  const today = todayPlanSet();
  let doneCh = 0;
  bible.books.forEach((bk, bi) => {
    const b = bi + 1;
    if (b === 1 || b === 40) {
      const t = document.createElement('div');
      t.className = 'testament';
      t.textContent = b === 1 ? '구약 · 39권' : '신약 · 27권';
      box.appendChild(t);
    }
    const row = document.createElement('div'); row.className = 'bookrow';
    const title = document.createElement('div'); title.className = 'bname';
    const nm = document.createElement('span');
    const cnt = document.createElement('span');
    const circles = document.createElement('div'); circles.className = 'chapters';
    let bookDone = 0;
    for (const ch of bk.chapters) {
      const st = chapterState(b, ch.c);
      if (st === 2) { bookDone++; doneCh++; }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = ch.c;
      btn.className = 'circle' + (st === 2 ? ' done' : st === 1 ? ' partial' : '') + (today.has(`${b}.${ch.c}`) ? ' today' : '');
      btn.title = `${bk.name} ${ch.c}${b === 19 ? '편' : '장'} · ${st === 2 ? '다 읽음' : st === 1 ? '읽는 중' : '안 읽음'}`;
      btn.onclick = () => { openChapter(b, ch.c); };
      circles.appendChild(btn);
    }
    nm.textContent = bk.name; nm.style.cssText = 'font-weight:700;font-size:16px;color:var(--text)';
    cnt.textContent = `${bookDone} / ${bk.chapters.length}${b === 19 ? '편' : '장'}`;
    title.append(nm, cnt);
    row.append(title, circles);
    box.appendChild(row);
  });
  $('chartSummary').textContent = `전체 1,189장 중 ${doneCh.toLocaleString()}장을 다 읽었어요 (${(doneCh / 1189 * 100).toFixed(1)}%).`;
}
function showChart() {
  stopIfOn();
  leaveHome();
  drawChart();
  drawBoard();
  syncNow();
  $('reader').hidden = true;
  $('chart').hidden = false;
  document.querySelector('.bar').hidden = true;
  window.scrollTo(0, 0);
}
function showReader() {
  leaveHome();
  $('chart').hidden = true;
  $('reader').hidden = false;
  document.querySelector('.bar').hidden = false;
}

function stopListening() {
  want = false;
  setMic(false);
  status('멈췄어요. 다시 읽으려면 버튼을 누르세요.');
  try { rec && rec.stop(); } catch { }
  releaseAwake();
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden && want) {
    stopListening();
    setMic(false, '다시 시작');
    status('화면을 벗어나서 멈췄어요. 버튼을 눌러 다시 시작하세요.');
  }
});

/* ---------- 내보내기 / 가져오기 ---------- */
function exportProgress() {
  const data = { format: 'tongdok-progress-1', exported: new Date().toISOString(), settings, read: readMap };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `성경통독-기록-${todayStr()}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
async function importProgress(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.format !== 'tongdok-progress-1') throw new Error('형식');
    const n = Object.keys(data.read || {}).length;
    if (!confirm(`기록 ${n}절을 가져와 지금 기록과 합칠까요?`)) return;
    Object.assign(readMap, data.read || {});
    if (data.settings && data.settings.start) { settings.start = data.settings.start; settings.startAt = Date.now(); }
    lsSet(LS_SETTINGS, settings); saveRead();
    $('startDate').value = settings.start;
    goToday();
  } catch { alert('기록 파일을 읽지 못했어요.'); }
}

/* ---------- 함께 읽기(구글 시트로 기록 모으기) ---------- */
// 구글 Apps Script 웹 앱 주소. 비어 있으면 함께 읽기 기능은 숨긴다.
const SYNC_URL = 'https://script.google.com/macros/s/AKfycbwa46nOBmCJjctu4pca02T-utMsvym4r9pfqH3J8r-RNQ4XKtKsLx0_yPj0tHW8W5pe/exec';
let board = null, syncTimer = null, syncing = false;

// 사람 구분: 이름 + 휴대폰 뒷 4자리 (셀은 1월에 바뀌므로 구분에 쓰지 않는다)
function joined() { return !!(settings.name && /^\d{4}$/.test(settings.phone || '')); }
function chapterIndexMap() {
  const m = new Map();
  chapterList.forEach((x, i) => m.set(`${x.b}.${x.c}`, i));
  return m;
}
function doneChapterSet() {
  const s = new Set();
  chapterList.forEach((x, i) => { if (chapterState(x.b, x.c) === 2) s.add(i); });
  return s;
}
function toRanges(set) {
  const a = [...set].sort((x, y) => x - y), parts = [];
  for (let i = 0; i < a.length; i++) {
    const s = a[i];
    while (i + 1 < a.length && a[i + 1] === a[i] + 1) i++;
    parts.push(s === a[i] ? String(s) : `${s}-${a[i]}`);
  }
  return parts.join(',');
}
function fromRanges(str) {
  const s = new Set();
  for (const part of String(str || '').split(',')) {
    const m = part.trim().match(/^(\d+)(?:-(\d+))?$/);
    if (!m) continue;
    for (let i = +m[1]; i <= +(m[2] || m[1]) && i < 1189; i++) s.add(i);
  }
  return s;
}
// 읽다 만 장의 읽은 절: "장번호:절범위;…"
function partialString() {
  const parts = [];
  chapterList.forEach((x, i) => {
    if (chapterState(x.b, x.c) !== 1) return;
    const vs = new Set();
    for (const v of bible.books[x.b - 1].chapters[x.c - 1].verses) {
      for (let n = v.v; n <= (v.e || v.v); n++) if (readMap[`${x.b}.${x.c}.${n}`]) vs.add(n);
    }
    if (vs.size) parts.push(`${i}:${toRanges(vs)}`);
  });
  return parts.join(';');
}
function lastPlace() {
  if (!bible) return '';
  if (mode === 'chapter' && sel) return `${bible.books[sel.b - 1].name} ${sel.c}${sel.b === 19 ? '편' : '장'}`;
  return rangeText(plan[day - 1] || []);
}
async function callSync(payload) {
  const r = await fetch(SYNC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },  // 미리 묻는 요청(preflight) 없이 보내기
    body: JSON.stringify(payload),
  });
  return r.json();
}
function scheduleSync() {
  if (!SYNC_URL || !joined()) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, 4000);
}
async function syncNow() {
  if (!SYNC_URL || !joined() || !bible || syncing) return;
  syncing = true;
  try {
    const res = await callSync({
      action: 'sync', name: settings.name, phone: settings.phone, group: settings.group || '', code: settings.code || '',
      done: toRanges(doneChapterSet()), partial: partialString(),
      start: settings.start, startAt: settings.startAt || 0, last: lastPlace(),
    });
    if (!res.ok) {
      if (res.error === 'code') { settings.code = ''; lsSet(LS_SETTINGS, settings); openJoin('교회 코드가 바뀌었어요. 다시 넣어 주세요.'); }
      return;
    }
    // 다른 기기에서 다 읽은 장은 이 기기에도 표시한다
    const server = fromRanges(res.done);
    let changed = false;
    server.forEach((i) => {
      const x = chapterList[i];
      if (!x || chapterState(x.b, x.c) === 2) return;
      for (const v of bible.books[x.b - 1].chapters[x.c - 1].verses) {
        for (let n = v.v; n <= (v.e || v.v); n++) readMap[`${x.b}.${x.c}.${n}`] = 1;
      }
      changed = true;
    });
    // 읽다 만 장의 절 표시도 되살린다
    for (const part of String(res.partial || '').split(';')) {
      const m = part.match(/^(\d+):(.+)$/);
      if (!m || !chapterList[+m[1]]) continue;
      const x = chapterList[+m[1]];
      fromRanges(m[2]).forEach((v) => {
        const k = `${x.b}.${x.c}.${v}`;
        if (!readMap[k]) { readMap[k] = 1; changed = true; }
      });
    }
    if (changed) { lsSet(LS_READ, readMap); refresh(false); }
    // 통독 시작일: 시트에 있는 것이 이 기기 것보다 나중에 정한 것이면 따른다
    if (res.start && res.start !== settings.start && (res.startAt || 0) >= (settings.startAt || 0)) {
      settings.start = res.start; settings.startAt = res.startAt || 0; lsSet(LS_SETTINGS, settings);
      if (mode === 'day' && !want) goToday();
      status(`통독 시작일을 ${res.start.replace(/-/g, '.')}로 맞췄어요.`);
    }
    board = res;
    if (!$('chart').hidden) { drawBoard(); if (changed) drawChart(); }
  } catch { /* 인터넷이 안 되면 다음에 다시 보낸다 */ }
  finally { syncing = false; }
}
function drawBoard() {
  const box = $('cellBoard');
  box.textContent = '';
  if (!SYNC_URL) { box.hidden = true; return; }
  box.hidden = false;
  if (!joined()) {
    const p = document.createElement('p'); p.className = 'small'; p.style.margin = '0 0 8px';
    p.textContent = '이름과 휴대폰 뒷자리를 넣으면 같은 사역 사람들의 진도를 함께 볼 수 있어요.';
    const b = document.createElement('button'); b.type = 'button'; b.textContent = '함께 읽기 입장';
    b.onclick = () => openJoin();
    box.append(p, b);
    return;
  }
  const h = document.createElement('h3');
  h.textContent = settings.group ? `${settings.group} 진도` : '내 진도';
  box.appendChild(h);
  if (!board) {
    const p = document.createElement('p'); p.className = 'sub'; p.style.margin = '0';
    p.textContent = '기록을 불러오는 중이에요… (인터넷이 연결돼 있어야 해요)';
    box.appendChild(p);
    return;
  }
  for (const m of board.members) {
    const row = document.createElement('div');
    row.className = 'member' + ((m.me ?? m.name === settings.name) ? ' me' : '');
    const nm = document.createElement('div'); nm.textContent = m.name;
    const bar = document.createElement('div'); bar.className = 'bar2';
    const fill = document.createElement('div'); fill.style.width = (m.count / 1189 * 100).toFixed(1) + '%';
    bar.appendChild(fill);
    const info = document.createElement('div');
    info.textContent = `${m.count}장`;
    const sub = document.createElement('div'); sub.className = 'sub';
    sub.textContent = [m.last, m.date].filter(Boolean).join(' · ');
    sub.style.gridColumn = '2 / 4';
    row.append(nm, bar, info, sub);
    box.appendChild(row);
  }
  if (!settings.group) {
    const p = document.createElement('p'); p.className = 'sub';
    p.textContent = '설정 › 이름·사역 바꾸기에서 사역을 고르면 같은 사역 사람들의 진도가 보여요.';
    box.appendChild(p);
  }
  const ch = board.church;
  if (ch && ch.people) {
    const p = document.createElement('div'); p.className = 'church';
    p.textContent = `교회 전체: ${ch.people}명이 함께 읽고 있어요 · 한 사람당 평균 ${Math.round(ch.chapters / ch.people)}장`;
    box.appendChild(p);
  }
}
// 사역 목록 채우기
function fillGroups(list, pick) {
  const s = $('joinGroup');
  const want = pick !== undefined ? pick : s.value;
  s.textContent = '';
  const none = document.createElement('option'); none.value = ''; none.textContent = '없음';
  s.appendChild(none);
  const all = [...new Set([...(list || []), ...(want ? [want] : [])])];
  for (const g of all) { const o = document.createElement('option'); o.value = g; o.textContent = g; s.appendChild(o); }
  s.value = want || '';
}
async function openJoin(msg) {
  $('joinName').value = settings.name || '';
  $('joinPhone').value = settings.phone || '';
  $('joinCode').value = settings.code || '';
  $('joinMsg').textContent = msg || '';
  $('joinCodeRow').hidden = !settings.needCode;
  $('joinInstall').hidden = !canInstall();
  $('addGroupRow').hidden = true;
  $('joinCancel').hidden = !joined();
  fillGroups(settings.groups || [], settings.group || '');
  if (!$('joinDialog').open) $('joinDialog').showModal();
  try {
    const r = await fetch(SYNC_URL + '?action=info').then((x) => x.json());
    settings.needCode = !!r.needCode; settings.groups = r.groups || []; lsSet(LS_SETTINGS, settings);
    $('joinCodeRow').hidden = !r.needCode;
    fillGroups(settings.groups);
  } catch { }
}
$('addGroupBtn').onclick = () => { $('addGroupRow').hidden = false; $('addGroupName').focus(); };
$('addGroupOk').onclick = async () => {
  const g = $('addGroupName').value.trim();
  if (!g) { $('addGroupName').focus(); return; }
  $('joinMsg').textContent = '사역을 추가하는 중…';
  try {
    const r = await callSync({ action: 'addGroup', group: g, code: $('joinCode').value.trim() });
    if (!r.ok) { $('joinMsg').textContent = r.error === 'code' ? '교회 코드를 먼저 넣어 주세요.' : '추가하지 못했어요.'; return; }
    settings.groups = r.groups; lsSet(LS_SETTINGS, settings);
    fillGroups(r.groups, r.group);
    $('addGroupName').value = ''; $('addGroupRow').hidden = true;
    $('joinMsg').textContent = r.group === g ? `'${g}'을(를) 추가했어요.` : `이미 있는 '${r.group}'을(를) 골랐어요.`;
  } catch { $('joinMsg').textContent = '인터넷 연결을 확인해 주세요.'; }
};
$('joinForm').onsubmit = async (e) => {
  e.preventDefault();
  const name = $('joinName').value.trim(), code = $('joinCode').value.trim();
  const phone = $('joinPhone').value.replace(/\D/g, ''), group = $('joinGroup').value;
  if (!name) { $('joinMsg').textContent = '이름을 넣어 주세요.'; return; }
  if (phone.length !== 4) { $('joinMsg').textContent = '휴대폰 번호 뒷자리 4개를 숫자로 넣어 주세요.'; return; }
  $('joinMsg').textContent = '확인하는 중…';
  try {
    const res = await callSync({ action: 'board', name, phone, group, code });
    if (!res.ok) { $('joinMsg').textContent = res.error === 'code' ? '교회 코드가 맞지 않아요.' : '입장하지 못했어요. 다시 해 주세요.'; if (res.error === 'code') $('joinCodeRow').hidden = false; return; }
    Object.assign(settings, { name, phone, group, code });
    lsSet(LS_SETTINGS, settings);
    $('joinDialog').close();
    updateWho();
    await syncNow();
    if (!$('chart').hidden) drawBoard();
  } catch {
    // 인터넷이 안 돼도 막히지 않게: 이 폰에 먼저 저장하고, 연결되면 시트로 보낸다
    Object.assign(settings, { name, phone, group, code });
    lsSet(LS_SETTINGS, settings);
    $('joinDialog').close();
    updateWho();
    status('인터넷이 연결되면 기록을 교회 기록표로 보낼게요.');
  }
};
// 입장해야만 쓸 수 있다(2026-12-12 결정). 이미 입장한 사람이 이름·사역을 바꾸러 왔을 때만 닫을 수 있다.
$('joinCancel').onclick = () => $('joinDialog').close();
$('joinDialog').addEventListener('cancel', (e) => { if (!joined()) e.preventDefault(); });
$('changeJoin').onclick = () => { $('settings').close(); openJoin(); };
function updateWho() {
  $('whoAmI').textContent = joined() ? [settings.group, settings.name].filter(Boolean).join(' · ') : '함께 읽기: 아직 입장하지 않았어요';
  $('changeJoin').textContent = joined() ? '이름·사역 바꾸기' : '함께 읽기 입장';
  $('changeJoin').parentElement.hidden = !SYNC_URL;
  if (!$('home').hidden) renderHome();
}

/* ---------- 시작 ---------- */
const KRV = '개역한글', NKRV = '개역개정';
const loaded = {};   // 번역 이름 -> 본문
async function loadBible(name) {
  if (loaded[name]) return loaded[name];
  let d = null;
  if (name === KRV) {
    // 개역한글(1961)은 저작권이 끝난 본문이라 페이지와 함께 올려 둔다.
    try { const r = await fetch('krv.json?v=1'); if (r.ok) d = await r.json(); } catch { }
  } else {
    // 개역개정은 페이지에 넣지 않는다. PC 시험용 폴더나, 이 기기에 불러온 파일에서만 읽는다.
    try {
      const r = await fetch('../bible-data/bible.json', { cache: 'no-cache' });
      if (r.ok) d = await r.json();
    } catch { }
    if (!d) d = await idbGet('bible');
  }
  if (d && d.format === 'bible-tongdok-1' && d.books && d.books.length === 66) { loaded[name] = d; return d; }
  return null;
}
async function chooseTranslation(name) {
  stopIfOn();
  settings.translation = name; lsSet(LS_SETTINGS, settings);
  $('translation').value = name;
  status('본문을 불러오는 중…');
  const d = await loadBible(name);
  if (!d) {
    if (name === NKRV) showImport('개역개정 본문은 이 페이지에 들어 있지 않아요. 가지고 계신 bible.json을 한 번 불러오면 이 기기에서 쓸 수 있어요.');
    else showImport('개역한글 본문을 불러오지 못했어요. 인터넷 연결을 확인하고 다시 열어 주세요.');
    return;
  }
  const keep = bible && mode === 'chapter' ? sel : null;
  start(d);
  if (keep) openChapter(keep.b, keep.c);
  status('마이크 버튼을 누르고 소리 내 읽어 보세요.');
}
function showImport(msg) {
  $('importPanel').hidden = false;
  $('reader').hidden = true;
  $('micBtn').disabled = true;
  $('prevDay').disabled = true;
  $('nextDay').disabled = true;
  $('openChart').disabled = true;
  $('chart').hidden = true;
  $('modeRow').hidden = true;
  $('dayLabel').textContent = '본문이 필요해요';
  $('rangeLabel').textContent = '';
  $('importMsg').textContent = msg || '';
  $('backToKrv').hidden = settings.translation === KRV;
}
async function importBible(file) {
  try {
    $('importMsg').textContent = '불러오는 중…';
    const d = JSON.parse(await file.text());
    if (d.format !== 'bible-tongdok-1' || !Array.isArray(d.books) || d.books.length !== 66) throw new Error('형식');
    if (d.translation === KRV) throw new Error('형식');
    await idbSet('bible', d);
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    loaded[NKRV] = d;
    settings.translation = NKRV; lsSet(LS_SETTINGS, settings);
    $('translation').value = NKRV;
    start(d);
  } catch { $('importMsg').textContent = '이 파일은 본문 파일이 아니에요. bible.json을 골라 주세요.'; }
}
function goToday() {
  const d = dayDiff(settings.start, todayStr()) + 1;
  setDay(d < 1 ? 1 : d);
}
function start(d) {
  bible = d;
  $('importPanel').hidden = true;
  $('reader').hidden = false;
  $('micBtn').disabled = false;
  $('openChart').disabled = false;
  $('translationNote').textContent = d.translation === KRV
    ? '본문: 개역한글(1961, 대한성서공회). 저작권이 끝난 본문으로, 위키문헌에 공개된 것을 가져왔어요.'
    : '본문: 개역개정 (ⓒ 대한성서공회). 이 기기에서 개인적으로만 써요.';
  buildPlan();
  chapterList = plan.flat();
  const d0 = dayDiff(settings.start, todayStr()) + 1;
  if (d0 > PLAN_DAYS) status('1년 통독표를 모두 지났어요. 설정에서 시작일을 바꿀 수 있어요.');
  goToday();
  updateWho();
  if (!startedOnce) {
    startedOnce = true;
    showHome();   // 첫 화면은 '하나님 앞에서'
    const needJoin = SYNC_URL && !joined();
    // 홈 화면 추가 안내는 저절로 띄우지 않는다(사용자 결정). 위쪽 띠와 설정에서만 연다.
    if (inAppBrowser()) showInApp(needJoin ? () => openJoin() : null);
    else if (needJoin) openJoin(settings.name ? '이제 휴대폰 뒷자리 4개도 넣어 주세요. 지금까지 읽은 기록은 그대로 이어져요.' : '');
    if (!needJoin) syncNow();
  }
  updateInstallBar();
}
let startedOnce = false;

/* ---------- 홈 화면에 추가 ---------- */
const UA = navigator.userAgent;
const IS_IOS = /iPhone|iPad|iPod/.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const IS_ANDROID = /Android/i.test(UA);
const IS_MOBILE = IS_IOS || IS_ANDROID;
const IN_KAKAO = /KAKAOTALK/i.test(UA);
let installEvent = null;   // 안드로이드 크롬이 주는 '설치' 기회
let afterSheet = null;
function inAppBrowser() {
  return IN_KAKAO || /NAVER\(inapp|Instagram|FBAN|FBAV|FB_IAB|Line\/|BAND\/|DaumApps|KAKAOSTORY|everytimeApp|; wv\)/i.test(UA);
}
function standalone() {
  return (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
}
function canInstall() { return !standalone() && (IS_MOBILE || !!installEvent) && !inAppBrowser(); }
function iosBrowserName() { return /CriOS/.test(UA) ? '크롬' : /EdgiOS/.test(UA) ? '엣지' : /FxiOS/.test(UA) ? '파이어폭스' : '사파리'; }

function updateInstallBar() {
  const show = canInstall() && !sessionStorage.getItem('tongdok.installBarClosed');
  $('installBar').hidden = !show;
  $('installRow').hidden = !canInstall();
}
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; updateInstallBar(); });
window.addEventListener('appinstalled', () => {
  installEvent = null; updateInstallBar();
  if ($('installDialog').open) $('installDialog').close();
  status('홈 화면에 추가됐어요. 다음부터는 성경통독 아이콘으로 열어 주세요.');
});
$('installBtn').onclick = () => openInstall();
$('joinInstall').onclick = () => openInstall();   // 입장 창 위에 겹쳐 띄우고, 닫으면 입장 창으로 돌아온다
$('installFromSettings').onclick = () => { $('settings').close(); openInstall(); };
$('installClose').onclick = () => { sessionStorage.setItem('tongdok.installBarClosed', '1'); updateInstallBar(); };

function openInstall(then) {
  afterSheet = then || null;
  const steps = $('installSteps');
  const share = '<span class="ico">⬆</span>';
  let html = '', arrow = false;
  $('installGo').hidden = true;
  if (installEvent) {
    // 안드로이드 크롬: 버튼 하나로 끝
    html = '<li>아래 <b>지금 추가하기</b>를 누르세요.</li><li>나오는 창에서 <b>설치</b>(또는 <b>추가</b>)를 누르면 끝이에요.</li>';
    $('installGo').hidden = false;
  } else if (IS_IOS) {
    const b = iosBrowserName();
    if (b === '사파리') {
      html = `<li>화면 아래쪽 <b>공유 버튼</b> ${share} 을 누르세요.<br><span class="small muted">안 보이면 아래쪽 <b>⋯</b> 버튼을 먼저 누르세요. 화면을 살짝 위로 올리면 아래쪽 막대가 나타나요.</span></li>`
        + '<li>메뉴를 아래로 내려서 <b>홈 화면에 추가</b>를 누르세요.</li>'
        + '<li>오른쪽 위 <b>추가</b>를 누르면 끝이에요.</li>';
      arrow = true;
    } else {
      html = `<li>주소창 옆 <b>공유 버튼</b> ${share} 을 누르세요.</li><li><b>홈 화면에 추가</b>를 누르세요.</li><li><b>추가</b>를 누르면 끝이에요.</li>`
        + `<li class="small muted">잘 안 되면 사파리에서 이 주소를 열어 주세요.</li>`;
    }
  } else if (IS_ANDROID) {
    html = '<li>오른쪽 위 <b>⋮</b> (점 세 개) 버튼을 누르세요.</li><li><b>홈 화면에 추가</b> 또는 <b>앱 설치</b>를 누르세요.</li><li><b>추가</b>(또는 <b>설치</b>)를 누르면 끝이에요.</li>'
      + '<li class="small muted">삼성 인터넷은 아래쪽 <b>≡</b> 메뉴 › 현재 페이지 추가 › 홈 화면이에요.</li>';
  } else {
    html = '<li>주소창 오른쪽의 <b>설치</b> 아이콘을 누르거나, 브라우저 메뉴에서 <b>앱 설치</b>를 고르세요.</li>';
  }
  steps.innerHTML = html;
  $('installArrow').hidden = !arrow;
  if (!$('installDialog').open) $('installDialog').showModal();
}
$('installGo').onclick = async () => {
  if (!installEvent) return;
  installEvent.prompt();
  const r = await installEvent.userChoice.catch(() => null);
  installEvent = null;
  if (r && r.outcome === 'accepted') { $('installDialog').close(); }
  updateInstallBar();
};
$('installLater').onclick = () => $('installDialog').close();
$('installDialog').addEventListener('close', () => { const f = afterSheet; afterSheet = null; if (f) f(); });

/* 카톡 같은 앱 안에서 열었을 때: 사파리·크롬으로 넘긴다 */
function openOutside() {
  const url = location.href.split('#')[0];
  if (IN_KAKAO) location.href = 'kakaotalk://web/openExternal?url=' + encodeURIComponent(url);
  else if (IS_ANDROID) location.href = 'intent://' + url.replace(/^https?:\/\//, '') + '#Intent;scheme=https;package=com.android.chrome;end';
}
function showInApp(then) {
  afterSheet = then || null;
  const browser = IS_IOS ? '사파리' : '크롬';
  $('inappTitle').textContent = `${browser}에서 열어 주세요`;
  $('inappOpen').textContent = `${browser}로 열기`;
  const canJump = IN_KAKAO || IS_ANDROID;
  $('inappText').textContent = canJump
    ? `지금은 ${IN_KAKAO ? '카톡' : '다른 앱'} 안에서 열려 있어요. 여기서는 마이크와 홈 화면 추가가 잘 안 돼요. 아래 버튼을 누르면 ${browser}로 열려요.`
    : `지금은 다른 앱 안에서 열려 있어요. 화면 오른쪽 위나 아래의 메뉴(⋯)에서 '${browser}로 열기'를 눌러 주세요.`;
  $('inappOpen').hidden = !canJump;
  $('inappHelp').textContent = canJump ? `${browser}가 열리면, 거기서 홈 화면에 추가하기를 안내해 드려요.` : '';
  if (!$('inappDialog').open) $('inappDialog').showModal();
  // 카톡은 처음 한 번 저절로 넘겨 본다
  if (IN_KAKAO && !sessionStorage.getItem('tongdok.jumped')) { sessionStorage.setItem('tongdok.jumped', '1'); setTimeout(openOutside, 400); }
}
$('inappOpen').onclick = openOutside;
$('inappStay').onclick = () => $('inappDialog').close();
$('inappDialog').addEventListener('close', () => { const f = afterSheet; afterSheet = null; if (f) f(); });

/* ---------- 홈: 하나님 앞에서 ---------- */
// 개인 기도 목록. 바꾸려면 여기만 고치면 된다.
const PRAYERS = [
  '예배를 위해 기도합니다.',
  '담임 목사님을 위해 기도합니다.',
  '예배사역팀을 위해 기도합니다.',
  '개인을 위해 기도합니다.',
];
const WORD_MIN = 3;   // 하루 3장 이상 다 읽으면 말씀묵상 완료
const WEEK = '일월화수목금토';
function dateLabel(s, withDay) {
  const [y, m, d] = s.split('-').map(Number);
  const w = WEEK[new Date(y, m - 1, d).getDay()];
  return withDay ? `${m}월 ${d}일 (${w})` : `${m}/${d}(${w})`;
}
function dayKey(offset) {
  const t = new Date(); t.setDate(t.getDate() + offset);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}
function wordCount(d) { return (logMap[d] || []).length; }
function prayedAt(d) { return (daily[d] && daily[d].pray) || ''; }
function nowHM() { const t = new Date(); return `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`; }

function leaveHome() {
  document.body.classList.remove('on-home', 'on-sub');
  $('home').hidden = true; $('prayView').hidden = true; $('history').hidden = true;
}
function showSub(id) {
  stopIfOn(); leaveHome();
  document.body.classList.add('on-sub');
  $(id).hidden = false;
  window.scrollTo(0, 0);
}
function showHome() {
  stopIfOn(); leaveHome();
  document.body.classList.add('on-home');
  $('home').hidden = false;
  renderHome();
  window.scrollTo(0, 0);
}
function renderHome() {
  const d = todayStr();
  $('homeDate').textContent = dateLabel(d, true);
  const n = wordCount(d), wDone = n >= WORD_MIN;
  $('wordSub').textContent = wDone ? `오늘 ${n}장 읽었어요` : `오늘 ${n} / ${WORD_MIN}장`;
  $('wordCheck').textContent = wDone ? '✓' : '›';
  $('cardWord').classList.toggle('done', wDone);
  const p = prayedAt(d);
  $('praySub').textContent = p ? `${p}에 기도했어요` : `${PRAYERS.length}가지 기도`;
  $('prayCheck').textContent = p ? '✓' : '›';
  $('cardPray').classList.toggle('done', !!p);
  $('cardTeam').hidden = !settings.group;
  $('teamTitle').textContent = `${settings.group || ''} 중보요청 기도제목`;
}
function renderPray() {
  const box = $('prayList'); box.textContent = '';
  for (const t of PRAYERS) { const li = document.createElement('li'); li.textContent = t; box.appendChild(li); }
  const p = prayedAt(todayStr());
  $('prayDone').textContent = p ? '오늘 기도 완료 ✓' : '기도했어요';
  $('prayDone').classList.toggle('done', !!p);
  $('prayDoneNote').textContent = p ? '잘못 눌렀으면 한 번 더 누르면 취소돼요.' : '기도를 마치면 눌러 주세요.';
}
$('prayDone').onclick = () => {
  const d = todayStr();
  daily[d] = daily[d] || {};
  if (daily[d].pray) delete daily[d].pray; else daily[d].pray = nowHM();
  lsSet(LS_DAILY, daily);
  renderPray();
};
function renderHistory() {
  const box = $('historyMine'); box.textContent = '';
  const total = bible ? doneChapterSet().size : 0;
  let wDays = 0, pDays = 0;
  const rows = [];
  for (let i = 0; i < 14; i++) {
    const d = dayKey(-i), n = wordCount(d), p = prayedAt(d);
    if (n >= WORD_MIN) wDays++;
    if (p) pDays++;
    rows.push([d, n, p]);
  }
  const sum = document.createElement('div'); sum.className = 'hist-sum';
  sum.innerHTML = `<div><b>${total}</b>다 읽은 장</div><div><b>${wDays}</b>말씀묵상 날</div><div><b>${pDays}</b>기도한 날</div>`;
  const cap = document.createElement('p'); cap.className = 'muted small'; cap.textContent = '최근 14일 기록이에요. (말씀묵상: 그날 3장 이상 다 읽음)';
  const tb = document.createElement('table'); tb.className = 'hist-table';
  tb.innerHTML = '<tr><th>날짜</th><th>말씀묵상</th><th>개인 기도</th></tr>';
  for (const [d, n, p] of rows) {
    const tr = document.createElement('tr');
    const td = (html) => { const c = document.createElement('td'); c.innerHTML = html; tr.appendChild(c); };
    td(dateLabel(d));
    td(n >= WORD_MIN ? `<span class="ok">✓</span> ${n}장` : n ? `${n}장` : '·');
    td(p ? `<span class="ok">✓</span>` : '·');
    tb.appendChild(tr);
  }
  box.append(sum, cap, tb);
  $('historyTeamTitle').textContent = settings.group ? `${settings.group} 팀원 기록` : '';
  $('historyTeam').textContent = settings.group ? '팀원 기록은 다음 단계에서 보여 드려요.' : '';
}
$('cardWord').onclick = () => { showReader(); if (mode === 'day') goToday(); refresh(true); };
$('cardPray').onclick = () => { showSub('prayView'); renderPray(); };
$('cardTeam').onclick = () => { $('teamTitle').nextElementSibling.textContent = '다음 단계에서 열려요'; };
$('openHistory').onclick = () => { showSub('history'); renderHistory(); };
document.querySelectorAll('[data-home]').forEach((b) => { b.onclick = showHome; });
$('goHome').onclick = showHome;
$('homeSettings').onclick = () => $('openSettings').click();

$('prevDay').onclick =() => { stopIfOn(); showReader(); if (mode === 'chapter') stepChapter(-1); else setDay(day - 1); };
$('nextDay').onclick = () => { stopIfOn(); showReader(); if (mode === 'chapter') stepChapter(1); else setDay(day + 1); };
$('openChart').onclick = () => { if ($('chart').hidden) showChart(); else showReader(); };
$('closeChart').onclick = () => { showReader(); refresh(true); };
$('backToday').onclick = () => { stopIfOn(); showReader(); goToday(); };
function stopIfOn() { if (want) stopListening(); }
$('micBtn').onclick = () => { if (want) stopListening(); else startListening(); };
$('openSettings').onclick = () => { $('startDate').value = settings.start; $('settings').showModal(); };
$('startDate').onchange = (e) => {
  if (!e.target.value) return;
  settings.start = e.target.value; settings.startAt = Date.now(); lsSet(LS_SETTINGS, settings);
  if (bible) goToday();
  scheduleSync();
};
$('fontDown').onclick = () => { settings.font = Math.max(15, settings.font - 1); lsSet(LS_SETTINGS, settings); applyFont(); };
$('fontUp').onclick = () => { settings.font = Math.min(32, settings.font + 1); lsSet(LS_SETTINGS, settings); applyFont(); };
$('exportBtn').onclick = exportProgress;
$('importProgress').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importProgress(f); };
$('bibleFile').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importBible(f); };
$('reimportBible').onclick = () => { $('settings').close(); stopIfOn(); settings.translation = NKRV; $('translation').value = NKRV; showImport('개역개정 bible.json을 골라 주세요.'); };
$('translation').onchange = (e) => chooseTranslation(e.target.value);
$('backToKrv').onclick = () => chooseTranslation(KRV);

applyFont();
if (settings.translation !== NKRV) settings.translation = KRV;
$('translation').value = settings.translation;
chooseTranslation(settings.translation);
