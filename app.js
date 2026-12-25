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

/* 오늘의 말씀: 1년 통독표 대신, 아직 안 읽은 다음 장부터 3장(2026-12-12 결정. 3장은 권장).
   그날 처음 열 때 시작 장을 정해 두고, 다음 날은 다 못 읽은 장부터 이어서 읽는다. */
const BLOCK = 3;
let blockStart = 0;
function todayStartIdx() {
  const t = todayStr();
  // 오늘 정한 묶음이 있으면 그대로(읽는 도중에 바뀌지 않게). 다만 그 묶음을 다 읽었으면 읽은 곳 다음으로 새로 정한다.
  if (settings.today && settings.today.date === t && chapterList[settings.today.idx]) {
    const block = chapterList.slice(settings.today.idx, settings.today.idx + BLOCK);
    if (!block.every((x) => chapterState(x.b, x.c) === 2)) return settings.today.idx;
  }
  let idx = chapterList.findIndex((x) => chapterState(x.b, x.c) !== 2);
  if (idx < 0) idx = 0;   // 다 읽었으면 창세기부터 다시
  settings.today = { date: t, idx }; lsSet(LS_SETTINGS, settings);
  return idx;
}
function setBlock(idx) {
  mode = 'day';
  blockStart = Math.max(0, Math.min(chapterList.length - 1, idx));
  const chs = chapterList.slice(blockStart, blockStart + BLOCK);
  const isToday = blockStart === todayStartIdx();
  $('dayLabel').textContent = isToday ? `오늘의 말씀 · ${dateLabel(todayStr())}` : '다른 말씀 보기';
  $('rangeLabel').textContent = rangeText(chs);
  $('prevDay').disabled = blockStart <= 0;
  $('nextDay').disabled = blockStart + BLOCK >= chapterList.length;
  $('prevDay').setAttribute('aria-label', '이전 장');
  $('nextDay').setAttribute('aria-label', '다음 장');
  $('modeRow').hidden = isToday;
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
  // 맨 아래 이전·다음 버튼(다 읽고 위로 올라가지 않아도 넘어가게). 위쪽 ‹ › 버튼과 똑같이 움직인다.
  const nav = document.createElement('div'); nav.className = 'bottom-nav';
  const pb = document.createElement('button'); pb.type = 'button'; pb.id = 'bottomPrev';
  pb.textContent = '‹ 이전 장';
  pb.disabled = $('prevDay').disabled; pb.onclick = () => $('prevDay').click();
  const nb = document.createElement('button'); nb.type = 'button'; nb.id = 'bottomNext';
  nb.textContent = '다음 장 ›';
  nb.disabled = $('nextDay').disabled; nb.onclick = () => $('nextDay').click();
  nav.append(pb, nb);
  reader.appendChild(nav);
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
  if (!arr.includes(i)) { arr.push(i); lsSet(LS_LOG, logMap); scheduleDaily(); }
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
  if ($('bottomNext')) $('bottomNext').classList.toggle('primary', !!(total && got === total));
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
/* iOS 27 사파리 버그(WebKit 321436): 음성 인식을 한 번 끄면 1분쯤 지나기 전에는 다시 켜도 아무것도 못 듣는다.
   설정에서 '멈춰도 마이크 켜 두기'를 켠 기기만, 멈춤 때 마이크를 끄지 않고 들은 말을 버린다(최대 1분). 기본은 끔. */
const LS_MICKEEP = 'tongdok.micKeep';
const MIC_REST = 60000, PAUSE_MAX = 60000;
let paused = false, pauseTimer = 0, micOffAt = 0, restTimer = 0;
function isIOS27() { const m = /Version\/(\d+)/.exec(navigator.userAgent); return IS_IOS && !!m && +m[1] >= 27; }
function micKeep() { return isIOS27() && lsGet(LS_MICKEEP, false) === true; }
function restLeft() { return isIOS27() && micOffAt ? Math.max(0, Math.ceil((micOffAt + MIC_REST - Date.now()) / 1000)) : 0; }
function clearPause() { paused = false; clearTimeout(pauseTimer); }
function pauseListening() {
  want = false; paused = true;
  setMic(false, '이어 읽기');
  status('잠깐 멈췄어요. 마이크는 켜져 있지만 들은 말은 쓰지 않아요. 1분 뒤에 꺼져요.');
  $('live').textContent = '';
  releaseAwake();
  clearTimeout(pauseTimer);
  pauseTimer = setTimeout(() => { if (paused) stopListening(); }, PAUSE_MAX);
}
function showRest() { // 마이크가 쉬는 동안 남은 시간을 보여 준다
  clearInterval(restTimer);
  const tick = () => {
    if (want || paused) { clearInterval(restTimer); return; }
    const n = restLeft();
    if (n) { status(`아이폰(iOS 27) 문제로 ${n}초 뒤에 다시 켜야 잘 들려요. 그래도 지금 켜려면 한 번 더 누르세요.`); return; }
    clearInterval(restTimer);
    status('이제 다시 읽을 수 있어요. 버튼을 누르세요.');
  };
  tick();
  restTimer = setInterval(tick, 1000);
  showRest.on = Date.now();
}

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
  r.onstart = () => { if (rec !== r) return; gotResultThisSession = false; sessNorm = ''; sessRaw = ''; status('듣고 있어요. 천천히 소리 내 읽어 주세요.'); };
  r.onresult = (ev) => {
    if (rec !== r) return;   // 멈춘 뒤 버린 인식기에서 늦게 온 결과는 무시
    gotResultThisSession = true;
    let fin = '', inter = '';
    for (let i = 0; i < ev.results.length; i++) {
      const t = ev.results[i][0].transcript;
      if (ev.results[i].isFinal) fin += t + ' '; else inter += t;
    }
    sessRaw = fin + inter;
    sessNorm = normSpeech(sessRaw);
    if (paused) return;   // 멈춘 동안 들은 말은 버린다(이어 읽을 때 resetStream이 건너뛴다)
    showLive(sessRaw);
    processSpeech();
  };
  r.onerror = (ev) => {
    if (rec !== r) return;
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
    if (rec !== r) return;
    // 이번 회차에 받은 글은 확정된 것으로 쌓아 둔다
    baseNorm += sessNorm; sessNorm = ''; sessRaw = '';
    trimBase();
    if (!want) {
      micOffAt = Date.now();
      if (paused) { clearPause(); status('멈췄어요. 다시 읽으려면 버튼을 누르세요.'); }
      setMic(false); releaseAwake(); return;
    }
    const now = Date.now();
    restarts = restarts.filter((t) => now - t < 15000);
    restarts.push(now);
    if (restarts.length > 8 && !gotResultThisSession) {
      want = false; setMic(false); releaseAwake();
      status('음성 인식이 자꾸 끊겨요. 마이크 버튼을 다시 눌러 주세요.');
      return;
    }
    setTimeout(() => {
      if (!want || rec !== r) return;
      if (isIOS27()) { // 저절로 끊긴 뒤 다시 켜져도 못 듣는 일이 있다
        gotResultThisSession = false;
        setTimeout(() => { if (want && rec === r && !gotResultThisSession) status('읽고 있는데 표시가 안 되면, 멈추고 1분 뒤에 다시 켜거나 앱을 껐다 켜 주세요.'); }, 10000);
      }
      try { r.start(); } catch { setMic(false, '다시 시작'); want = false; status('인식이 멈췄어요. 버튼을 눌러 다시 시작해 주세요.'); }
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
  if (paused && rec) {   // 마이크를 켜 둔 채 멈췄으면 그대로 이어 듣는다
    clearPause(); want = true;
    resetStream(); restarts = [];
    setMic(true); keepAwake();
    status('듣고 있어요. 천천히 소리 내 읽어 주세요.');
    refresh(true);
    return;
  }
  if (restLeft() && !showRest.on) { showRest(); return; }
  clearInterval(restTimer); showRest.on = 0;
  // 누를 때마다 새 인식기로 시작한다. 아이폰 사파리는 멈췄던 인식기를 다시 켜면 아무것도 받아쓰지 않는 일이 있다(2026-12-23).
  if (rec) {
    const old = rec; rec = null;
    baseNorm += sessNorm; sessNorm = ''; sessRaw = '';
    try { old.abort(); } catch { }
  }
  rec = makeRec();
  want = true;
  resetStream();
  restarts = [];
  setMic(true);
  keepAwake();
  const r = rec;
  try { r.start(); } catch {
    // 앞 인식기가 아직 마이크를 놓지 않았으면 잠깐 뒤에 한 번 더
    setTimeout(() => {
      if (!want || rec !== r) return;
      try { r.start(); } catch { want = false; setMic(false, '다시 시작'); releaseAwake(); status('인식이 켜지지 않았어요. 버튼을 다시 눌러 주세요.'); }
    }, 500);
  }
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
  const s = new Set();
  const i = todayStartIdx();
  for (const x of chapterList.slice(i, i + BLOCK)) s.add(`${x.b}.${x.c}`);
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
  want = false; clearPause();
  if (rec) micOffAt = Date.now();
  showRest.on = 0;
  setMic(false);
  status('멈췄어요. 다시 읽으려면 버튼을 누르세요.');
  try { rec && rec.stop(); } catch { }
  releaseAwake();
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden && (want || paused)) {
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
// 비밀번호가 없거나 틀렸다는 답이 오면 입장 창을 다시 띄운다
const PIN_MSG = {
  needpin: '이제 나만 아는 비밀번호 4자리를 정해 주세요. 처음 한 번만 정하면 돼요.',
  pin: '비밀번호가 맞지 않아요. 다시 넣어 주세요.',
  locked: '비밀번호를 여러 번 틀려서 10분 동안 막혔어요. 잠시 뒤에 다시 해 주세요.',
};
function pinProblem(r) {
  if (!r || r.ok || !PIN_MSG[r.error]) return false;
  if (r.error !== 'locked') { settings.pin = ''; lsSet(LS_SETTINGS, settings); }
  if (!$('joinDialog').open) openJoin(PIN_MSG[r.error]);
  return true;
}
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
  return rangeText(chapterList.slice(blockStart, blockStart + BLOCK));
}
async function callSync(payload) {
  const r = await fetch(SYNC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },  // 미리 묻는 요청(preflight) 없이 보내기
    body: JSON.stringify(Object.assign({ pin: settings.pin || '' }, payload)),
  });
  const res = await r.json();
  pinProblem(res);
  return res;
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
  $('joinPin').value = '';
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
  const pin = $('joinPin').value.replace(/\D/g, '');
  if (!name) { $('joinMsg').textContent = '이름을 넣어 주세요.'; return; }
  if (phone.length !== 4) { $('joinMsg').textContent = '휴대폰 번호 뒷자리 4개를 숫자로 넣어 주세요.'; return; }
  if (pin.length !== 4) { $('joinMsg').textContent = '비밀번호 4자리를 숫자로 넣어 주세요.'; $('joinPin').focus(); return; }
  // 입장을 누른 바로 그 순간에 알림 허용을 묻는다(휴대폰은 버튼을 누를 때만 물을 수 있다). 등록은 입장이 끝난 뒤에.
  const permAsk = askPushPermission();
  $('joinMsg').textContent = '확인하는 중…';
  try {
    const res = await callSync({ action: 'board', name, phone, group, code, pin });
    if (!res.ok) {
      $('joinMsg').textContent = res.error === 'code' ? '교회 코드가 맞지 않아요.' : PIN_MSG[res.error] || '입장하지 못했어요. 다시 해 주세요.';
      if (res.error === 'pin') $('joinMsg').textContent += ' 잊었으면 관리자에게 말해 주세요.';
      if (res.error === 'code') $('joinCodeRow').hidden = false;
      return;
    }
    Object.assign(settings, { name, phone, group, code, pin });
    lsSet(LS_SETTINGS, settings);
    $('joinDialog').close();
    updateWho();
    const before = doneChapterSet().size, beforeDays = Object.keys(daily).length;
    await syncNow();
    await loadHistory();
    const got = doneChapterSet().size - before, gotDays = Object.keys(daily).length - beforeDays;
    if (got > 0 || gotDays > 0) {
      const parts = [];
      if (got > 0) parts.push(`읽은 장 ${got}장`);
      if (gotDays > 0) parts.push(`${gotDays}일 치 기록`);
      showNote(`전에 쓰던 기록(${parts.join(', ')})을 불러왔어요.`);
    }
    permAsk.then((perm) => { if (perm === 'granted' && !pushOnNow()) pushRegister().then(renderPushUi); });
    if (!$('chart').hidden) drawBoard();
  } catch {
    // 인터넷이 안 돼도 막히지 않게: 이 폰에 먼저 저장하고, 연결되면 시트로 보낸다
    Object.assign(settings, { name, phone, group, code, pin });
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
  if (typeof renderPushUi === 'function' && $('pushRow')) renderPushUi();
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
function goToday() { setBlock(todayStartIdx()); }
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
  status('홈 화면에 추가됐어요. 다음부터는 DONGSAN WORSHIPER 아이콘으로 열어 주세요.');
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
      // 아이폰 사파리(새 버전): 주소창 왼쪽 ≡ → 공유 → 홈 화면에 추가. 헷갈리지 않게 한 길만 알려 준다.
      const ipad = /iPad/.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
      html = ipad
        ? `<li>오른쪽 위 <b>공유 버튼</b> ${share} 을 누르세요.</li>`
        : '<li>맨 아래 주소창 <b>왼쪽의 ≡</b> 를 누르세요. (화살표가 가리키는 곳)</li><li><b>공유</b>를 누르세요.</li>';
      html += '<li><b>홈 화면에 추가</b>를 누르세요.<br><span class="small muted">안 보이면 아래로 내리거나 <b>더 보기</b>를 누르세요.</span></li>'
        + '<li>오른쪽 위 <b>추가</b>를 누르면 끝이에요.</li>';
      arrow = !ipad;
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
// 기도 목록. 바꾸려면 여기만 고치면 된다. 맨 끝에 '중보기도'가 붙는다.
const PRAYERS = [
  '오늘 말씀으로 주신 마음을 위해 기도합니다.',
  '교회와 목사님을 위해 기도합니다.',
  '예배사역팀의 사역을 위해 기도합니다.',
  '자신을 위해, 지체를 위해 기도합니다.',
]
// 예배사역팀만: 예배준비 카드와 3번 기도(예배사역팀의 사역). 다른 사역은 숨긴다(2026-12-13 사용자 결정).
// 기도 번호(시트에 1~4로 남는 값)는 그대로 두고, 보여 주는 항목만 고른다.
function isWorshipTeam() { return (settings.group || '').replace(/\s/g, '') === '예배사역팀'; }
function prayerIdx() { return isWorshipTeam() ? [0, 1, 2, 3] : [0, 1, 3]; }
const WORD_MIN = 1;   // 1장이라도 다 읽으면 말씀묵상 완료
const WORD_GOAL = 3;  // 하루 권장 장 수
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
// 다른 폰에서 읽은 장 수(시트에서 받아 온 w)도 함께 본다
function wordCount(d) { return Math.max((logMap[d] || []).length, (daily[d] && daily[d].w) || 0); }
function prayedAt(d) { return (daily[d] && daily[d].pray) || ''; }
// 기도한 항목(0~3). 예전 기록처럼 항목 없이 '기도했어요'만 있으면 모두 한 것으로 본다.
function praysOf(d) {
  const x = daily[d];
  if (!x) return [];
  if (Array.isArray(x.prays)) return x.prays;
  return x.pray ? prayerIdx() : [];
}
function setPrays(d, arr) {
  const x = daily[d] || (daily[d] = {});
  x.prays = [...new Set(arr)].sort();
  if (x.prays.length && !x.pray) x.pray = nowHM();
  if (!x.prays.length) delete x.pray;
  lsSet(LS_DAILY, daily);
}
function actOf(d) { return (daily[d] && daily[d].act) || ''; }
// 셀은 1월까지 고르지 않으므로 아직 보내지 않는다
function ident() { return { name: settings.name, phone: settings.phone, group: settings.group || '', cell: settings.cellPicked || '', code: settings.code || '' }; }

/* 매일 체크를 시트로 보낸다(팀원끼리 보기, 폰을 바꿔도 되살리기) */
let dailyTimer = null;
function scheduleDaily() {
  if (!SYNC_URL || !joined()) return;
  clearTimeout(dailyTimer);
  dailyTimer = setTimeout(sendDaily, 2500);
}
async function sendDaily() {
  const d = todayStr();
  try {
    await callSync(Object.assign(ident(), { action: 'daily', date: d, word: wordCount(d), pray: prayedAt(d), prays: praysOf(d).map((i) => i + 1).join(','), grace: graceOf(d), act: actOf(d), prep: prepOf(d).join(',') }));
  } catch { /* 다음에 다시 보낸다 */ }
}
let teamHistory = null, prayers = null, interOpen = false, teamOpen = '';
async function loadHistory() {
  if (!SYNC_URL || !joined()) return;
  try {
    const r = await callSync(Object.assign(ident(), { action: 'history' }));
    if (!r.ok) return;
    // 시트에 있는 내 기록으로 이 폰에 없는 날을 채운다
    let changed = false;
    for (const [d, m] of Object.entries(r.mine || {})) {
      const x = daily[d] || (daily[d] = {});
      if (m.w > (x.w || 0)) { x.w = m.w; changed = true; }
      if (m.p && !x.pray) { x.pray = '기록'; changed = true; }
      if (m.q && !Array.isArray(x.prays)) { x.prays = m.q.split(',').map((n) => n - 1).filter((n) => n >= 0 && n < PRAYERS.length); changed = true; }
      if (m.a && !x.act) { x.act = m.a; changed = true; }
      if (m.g && !x.grace) { x.grace = m.g; x.graceAsked = 1; changed = true; }
      if (m.r && !(x.prep && x.prep.length)) { x.prep = PREP.filter((t) => m.r.split(',').includes(t)); changed = true; }
    }
    if (changed) lsSet(LS_DAILY, daily);
    teamHistory = r.team || [];
    if (!$('home').hidden) renderHome();
    if (!$('history').hidden) renderHistory();
  } catch { }
}
function nowHM() { const t = new Date(); return `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`; }

function leaveHome() {
  document.body.classList.remove('on-home', 'on-sub');
  $('home').hidden = true; $('prayView').hidden = true; $('prepView').hidden = true; $('history').hidden = true;
}
function showSub(id) {
  stopIfOn(); leaveHome();
  document.body.classList.add('on-sub');
  $(id).hidden = false;
  window.scrollTo(0, 0);
}
function showNote(t) {
  const n = $('homeNote');
  n.textContent = t; n.hidden = false;
  clearTimeout(showNote.t); showNote.t = setTimeout(() => { n.hidden = true; }, 15000);
}
function showHome() {
  stopIfOn(); leaveHome();
  document.body.classList.add('on-home');
  $('home').hidden = false;
  renderHome();
  window.scrollTo(0, 0);
  loadHistory();
}
function renderHome() {
  const d = todayStr();
  $('homeDate').textContent = dateLabel(d, true);
  const n = wordCount(d), wDone = n >= WORD_MIN;
  $('wordSub').textContent = wDone ? `오늘 ${n}장 읽었어요${n < WORD_GOAL ? ` (권장 ${WORD_GOAL}장)` : ''}` : `하루 ${WORD_GOAL}장 권장`;
  $('wordCheck').textContent = wDone ? '✓' : '›';
  $('cardWord').classList.toggle('done', wDone);
  const g = graceOf(d);
  $('graceLine').hidden = n < 1;
  $('graceLine').innerHTML = '';
  $('graceLine').append(g ? '오늘 주신 마음: ' : '오늘 주신 마음 고르기 ›');
  if (g) { const b = document.createElement('b'); b.textContent = g.replace(/^기타:\s*/, ''); $('graceLine').append(b, ' (바꾸기)'); }
  const act = actOf(d);
  if (act) { const a = document.createElement('span'); a.className = 'act'; a.textContent = `실천: ${act}`; $('graceLine').append(a); }
  const pIdx = prayerIdx(), p = prayedAt(d), pn = praysOf(d).filter((i) => pIdx.includes(i)).length;
  $('praySub').textContent = !p ? `${pIdx.length}가지 기도와 중보기도` : pn < pIdx.length ? `${pIdx.length}가지 중 ${pn}가지 기도했어요` : /^\d/.test(p) ? `${p}에 기도했어요` : '오늘 기도했어요';
  $('prayCheck').textContent = p ? '✓' : '›';
  $('cardPray').classList.toggle('done', !!p);
  const pr = prepOf(d), pDone = pr.length === PREP.length;
  $('prepSub').textContent = pDone ? '오늘 예배준비 완료' : pr.length ? `${pr.length} / ${PREP.length} 했어요` : PREP.join(' · ');
  $('prepCheck').textContent = pDone ? '✓' : '›';
  $('cardPrep').classList.toggle('done', pDone);
  $('cardPrep').hidden = !isWorshipTeam();
}

/* 기도 화면: 1~4 기도, 5. 중보기도(누르면 중보요청 목록), 기도했어요, 맨 아래 중보요청 올리기 */
async function prayerCall(payload) {
  const r = await callSync(Object.assign(ident(), payload));
  if (r.ok && r.prayers) { prayers = r.prayers; renderPray(); }
  return r;
}
async function loadPrayers() {
  if (!SYNC_URL || !joined()) return;
  try { await prayerCall({ action: 'prayers' }); } catch { }
}
function renderPray() {
  const box = $('prayList'); box.textContent = '';
  const today = todayStr(), done = praysOf(today);
  prayerIdx().forEach((i) => {
    const t = PRAYERS[i];
    const li = document.createElement('li'); li.className = 'pray-item' + (done.includes(i) ? ' on' : '');
    const pt = document.createElement('span'); pt.className = 'pt'; pt.textContent = t;
    const pc = document.createElement('span'); pc.className = 'pc'; pc.textContent = done.includes(i) ? '✓' : '';
    li.append(pt, pc);
    li.onclick = () => {
      const cur = praysOf(today);
      setPrays(today, cur.includes(i) ? cur.filter((n) => n !== i) : cur.concat(i));
      renderPray(); scheduleDaily();
    };
    box.appendChild(li);
  });
  const li = document.createElement('li'); li.className = 'inter';
  const head = document.createElement('div');
  const open = prayers ? prayers.filter((x) => !x.done).length : 0;
  head.innerHTML = `중보기도${prayers ? ` <small class="muted">(${open}명)</small>` : ''} <span class="arrow">${interOpen ? '▲' : '▼'}</span>`;
  li.appendChild(head);
  li.onclick = (e) => { if (e.target.closest('button')) return; interOpen = !interOpen; renderPray(); if (interOpen) loadPrayers(); };
  if (interOpen) {
    const list = document.createElement('div'); list.className = 'inter-list';
    if (!prayers) list.innerHTML = '<p class="muted small">불러오는 중…</p>';
    else if (!prayers.length) list.innerHTML = '<p class="muted small">지금 올라온 중보요청이 없어요.</p>';
    for (const x of prayers || []) {
      const it = document.createElement('div'); it.className = 'inter-item' + (x.done ? ' done' : '');
      const who = document.createElement('div'); who.className = 'who';
      who.textContent = `${x.author} · ${x.to === 'cell' ? '셀' : x.where}${x.date ? ' · ' + dateLabel(x.date) : ''}${x.done ? ' · 완료' : ''}`;
      const row = document.createElement('div'); row.className = 'row2';
      const t = document.createElement('div'); t.className = 't'; t.textContent = x.text;
      row.appendChild(t);
      if (x.mine) {
        const ed = document.createElement('button'); ed.type = 'button'; ed.textContent = '수정';
        ed.onclick = () => openPrayerDialog(x);
        row.appendChild(ed);
        const b = document.createElement('button'); b.type = 'button';
        b.textContent = x.done ? '완료 취소' : '완료';
        b.onclick = async () => {
          if (!x.done && !confirm('기도가 응답됐나요? 완료하면 다른 사람 목록에서는 빠져요.')) return;
          b.disabled = true;
          try { await prayerCall({ action: 'prayerDone', id: x.id }); } catch { b.disabled = false; }
        };
        row.appendChild(b);
      }
      it.append(who, row);
      list.appendChild(it);
    }
    li.appendChild(list);
  }
  box.appendChild(li);
  $('addPrayer').hidden = !joined();
}
// 올리기와 고치기를 같은 창으로. 고칠 때는 올릴 곳을 숨기고 삭제 버튼을 보여 준다.
let editingPrayer = null;
function openPrayerDialog(x) {
  editingPrayer = x || null;
  $('prayerTitle').textContent = x ? '중보요청 고치기' : '중보요청 올리기';
  $('prayerSubmit').textContent = x ? '저장' : '올리기';
  $('prayerToRow').hidden = !!x;
  $('prayerDelete').hidden = !x;
  $('prayerText').value = x ? x.text : '';
  $('prayerCount').textContent = $('prayerText').value.length;
  $('prayerMsg').textContent = '';
  if (x) $('prayerDialog').showModal();
}
$('prayerDelete').onclick = async () => {
  if (!editingPrayer || !confirm('이 중보요청을 지울까요? 다른 사람 목록에서도 사라져요.')) return;
  $('prayerMsg').textContent = '지우는 중…';
  try {
    const r = await prayerCall({ action: 'prayerDelete', id: editingPrayer.id });
    if (!r.ok) { $('prayerMsg').textContent = '지우지 못했어요. 다시 해 주세요.'; return; }
    $('prayerDialog').close();
  } catch { $('prayerMsg').textContent = '인터넷 연결을 확인해 주세요.'; }
};
$('addPrayer').onclick = () => {
  openPrayerDialog(null);
  $('toGroupName').textContent = settings.group || '사역팀(사역을 먼저 골라 주세요)';
  $('toGroup').disabled = !settings.group;
  $('toGroup').checked = !!settings.group;
  $('toCell').disabled = !settings.cellPicked;
  $('toCell').parentElement.classList.toggle('off', !settings.cellPicked);
  $('prayerDialog').showModal();
};
$('prayerText').oninput = () => { $('prayerCount').textContent = $('prayerText').value.length; };
$('prayerCancel').onclick = () => $('prayerDialog').close();
$('prayerForm').onsubmit = async (e) => {
  e.preventDefault();
  const text = $('prayerText').value.trim();
  if (editingPrayer) {
    if (!text) return;
    $('prayerMsg').textContent = '저장하는 중…';
    try {
      const r = await prayerCall({ action: 'prayerEdit', id: editingPrayer.id, text });
      if (!r.ok) { $('prayerMsg').textContent = '저장하지 못했어요. 다시 해 주세요.'; return; }
      $('prayerDialog').close();
    } catch { $('prayerMsg').textContent = '인터넷 연결을 확인해 주세요.'; }
    return;
  }
  const to = $('toCell').checked ? 'cell' : $('toGroup').checked ? 'group' : '';
  if (!to) { $('prayerMsg').textContent = '올릴 곳을 골라 주세요. 사역이 없으면 설정 › 이름·사역 바꾸기에서 먼저 골라 주세요.'; return; }
  if (!text) return;
  $('prayerMsg').textContent = '올리는 중…';
  try {
    const r = await prayerCall({ action: 'prayerAdd', text, to });
    if (!r.ok) { $('prayerMsg').textContent = '올리지 못했어요. 다시 해 주세요.'; return; }
    $('prayerDialog').close();
    interOpen = true; renderPray();
  } catch { $('prayerMsg').textContent = '인터넷 연결을 확인해 주세요.'; }
};
/* 나의 기록: 주 단위(7줄 표)와 월 단위(달력)로 나눠 보고, ‹ › 로 앞뒤를 넘긴다 */
let histMode = 'week', histOffset = 0;
function ymd(t) { return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; }
function histDays() {
  const now = new Date(); now.setHours(0, 0, 0, 0);
  const days = [];
  let label;
  if (histMode === 'week') {
    const s = new Date(now); s.setDate(s.getDate() - s.getDay() + histOffset * 7);   // 일요일부터
    for (let i = 0; i < 7; i++) { const t = new Date(s); t.setDate(s.getDate() + i); days.push(ymd(t)); }
    const e = new Date(s); e.setDate(s.getDate() + 6);
    label = histOffset === 0 ? '이번 주' : histOffset === -1 ? '지난주' : `${s.getMonth() + 1}/${s.getDate()} ~ ${e.getMonth() + 1}/${e.getDate()}`;
  } else {
    const s = new Date(now.getFullYear(), now.getMonth() + histOffset, 1);
    const n = new Date(s.getFullYear(), s.getMonth() + 1, 0).getDate();
    for (let i = 1; i <= n; i++) days.push(ymd(new Date(s.getFullYear(), s.getMonth(), i)));
    label = `${s.getFullYear()}년 ${s.getMonth() + 1}월`;
  }
  return { days, label, today: ymd(now) };
}
function renderHistory() {
  const box = $('historyMine'); box.textContent = '';
  const total = bible ? doneChapterSet().size : 0;
  const { days, label, today } = histDays();
  let wDays = 0, pDays = 0;
  for (const d of days) { if (wordCount(d) >= WORD_MIN) wDays++; if (prayedAt(d)) pDays++; }
  // 주·월 고르기
  const tabs = document.createElement('div'); tabs.className = 'hist-tabs';
  for (const [k, t] of [['week', '주별'], ['month', '월별']]) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = t;
    b.className = histMode === k ? 'on' : '';
    b.onclick = () => { histMode = k; histOffset = 0; renderHistory(); };
    tabs.appendChild(b);
  }
  // ‹ 기간 ›
  const nav = document.createElement('div'); nav.className = 'hist-nav';
  const prev = document.createElement('button'); prev.type = 'button'; prev.textContent = '‹'; prev.setAttribute('aria-label', '앞으로');
  const next = document.createElement('button'); next.type = 'button'; next.textContent = '›'; next.setAttribute('aria-label', '뒤로');
  next.disabled = histOffset >= 0;
  prev.onclick = () => { histOffset--; renderHistory(); };
  next.onclick = () => { if (histOffset < 0) { histOffset++; renderHistory(); } };
  const lab = document.createElement('b'); lab.textContent = label;
  nav.append(prev, lab, next);
  const sum = document.createElement('div'); sum.className = 'hist-sum';
  sum.innerHTML = `<div><b>${wDays}</b>말씀묵상 날</div><div><b>${pDays}</b>기도한 날</div><div><b>${total}</b>지금까지 읽은 장</div>`;
  box.append(tabs, nav, sum);
  if (histMode === 'week') {
    const tb = document.createElement('table'); tb.className = 'hist-table';
    const wt = isWorshipTeam();
    tb.innerHTML = `<tr><th>날짜</th><th>말씀</th><th>주신 마음</th><th>기도</th>${wt ? '<th>준비</th>' : ''}</tr>`;
    for (const d of days) {
      const n = wordCount(d), p = prayedAt(d);
      const tr = document.createElement('tr'); if (d === today) tr.className = 'me';
      const td = (html) => { const c = document.createElement('td'); c.innerHTML = html; tr.appendChild(c); };
      td(dateLabel(d));
      if (d > today) { td(''); td(''); td(''); if (wt) td(''); tb.appendChild(tr); continue; }
      td(n >= WORD_MIN ? `<span class="ok">✓</span> ${n}장` : '·');
      const gc = document.createElement('td'); gc.className = 'small'; gc.textContent = graceOf(d).replace(/^기타:\s*/, '') || '·'; tr.appendChild(gc);
      if (actOf(d)) { const a = document.createElement('span'); a.className = 'act'; a.textContent = actOf(d); gc.appendChild(a); }
      td(p ? `<span class="ok">✓</span>` : '·');
      const pc = prepOf(d).length;
      if (wt) td(pc === PREP.length ? `<span class="ok">✓</span>` : pc ? `${pc}/${PREP.length}` : '·');
      tb.appendChild(tr);
    }
    box.appendChild(tb);
  } else {
    const cal = document.createElement('div'); cal.className = 'hist-cal';
    for (const w of WEEK) { const h = document.createElement('div'); h.className = 'wd'; h.textContent = w; cal.appendChild(h); }
    const [y, m] = days[0].split('-').map(Number);
    const pad = new Date(y, m - 1, 1).getDay();
    for (let i = 0; i < pad; i++) cal.appendChild(document.createElement('div'));
    for (const d of days) {
      const c = document.createElement('div'); c.className = 'day' + (d === today ? ' today' : '') + (d > today ? ' future' : '');
      const n = wordCount(d), p = prayedAt(d), g = graceOf(d).replace(/^기타:\s*/, '');
      c.innerHTML = `<span class="dn">${Number(d.slice(8))}</span><span class="mk">${n >= WORD_MIN ? '📖' : ''}${p ? '🙏' : ''}${isWorshipTeam() && prepOf(d).length === PREP.length ? '🎵' : ''}</span>`;
      if (g) { const gs = document.createElement('span'); gs.className = 'gr'; gs.textContent = g; c.appendChild(gs); }
      cal.appendChild(c);
    }
    const cap = document.createElement('p'); cap.className = 'muted small'; cap.textContent = isWorshipTeam() ? '📖 말씀묵상 · 🙏 기도 · 🎵 예배준비 · 글자는 그날 주신 마음' : '📖 말씀묵상 · 🙏 기도 · 글자는 그날 주신 마음';
    box.append(cal, cap);
  }
  // 팀원 기록: 제목 아래 내 사역팀·셀 버튼. 누르면 그 팀 표가 펼쳐진다(목록이 길어지지 않게).
  $('historyTeamTitle').textContent = '팀원 기록';
  const tbox = $('historyTeam'); tbox.textContent = '';
  const groups = [];
  if (settings.group) groups.push({ key: 'group', label: settings.group });
  groups.push({ key: 'cell', label: settings.cellPicked || '셀', off: !settings.cellPicked });
  for (const g of groups) {
    const open = teamOpen === g.key;
    const btn = document.createElement('button'); btn.type = 'button';
    btn.className = 'team-toggle' + (open ? ' open' : '');
    btn.disabled = !!g.off;
    btn.innerHTML = '<span></span><span class="arrow"></span>';
    btn.firstChild.textContent = g.off ? `${g.label} (1월부터)` : g.label;
    btn.lastChild.textContent = g.off ? '' : open ? '▲' : '▼';
    btn.onclick = () => { teamOpen = open ? '' : g.key; renderHistory(); if (teamOpen) loadHistory(); };
    tbox.appendChild(btn);
    if (!open) continue;
    const panel = document.createElement('div'); panel.className = 'team-panel';
    tbox.appendChild(panel);
    if (!teamHistory) { panel.innerHTML = '<p class="muted small">불러오는 중…</p>'; continue; }
    const cap2 = document.createElement('p'); cap2.className = 'muted small';
    cap2.textContent = isWorshipTeam() ? '오늘 말씀묵상·기도·예배준비를 했는지예요.' : '오늘 말씀묵상·기도를 했는지예요.';
    const t2 = document.createElement('table'); t2.className = 'hist-table team-table';
    const wt2 = isWorshipTeam();
    t2.innerHTML = `<tr><th>이름</th><th>말씀</th><th>기도</th>${wt2 ? '<th>준비</th>' : ''}</tr>`;
    const mark = (x) => (x ? '<span class="ok">✓</span>' : '·');
    // 점수·순위처럼 보이지 않게 이름 순으로 보여 준다
    for (const m of [...teamHistory].sort((a, b) => a.name.localeCompare(b.name, 'ko'))) {
      const tr = document.createElement('tr'); if (m.me) tr.className = 'me';
      const nm = document.createElement('td'); nm.textContent = m.name;
      tr.appendChild(nm);
      tr.insertAdjacentHTML('beforeend', `<td>${mark(m.today.w)}</td><td>${mark(m.today.p)}</td>${wt2 ? `<td>${mark(m.today.r)}</td>` : ''}`);
      t2.appendChild(tr);
    }
    panel.append(cap2, t2);
  }
}
/* 주신 마음: 그날 1장이라도 다 읽고 홈으로 오면 하루 한 번 묻는다. 하나를 고르고, 없으면 기타에 적는다. */
const GRACES = ['감사', '은혜', '소망', '회개', '결단', '평안', '위로', '기쁨', '사랑', '믿음',
  '순종', '경외', '찬양', '용서', '겸손', '인내', '담대함', '깨달음', '기타'];
/* 예배준비: 예배곡 확인·묵상·숙지 세 가지를 체크만 한다(2026-12-13) */
const PREP = ['예배곡 확인', '묵상', '숙지'];
function prepOf(d) { return (daily[d] && daily[d].prep) || []; }
function renderPrep() {
  const box = $('prepList'); box.textContent = '';
  const d = todayStr(), on = prepOf(d);
  for (const t of PREP) {
    const b = document.createElement('button'); b.type = 'button';
    const done = on.includes(t);
    b.className = 'prep-item' + (done ? ' on' : '');
    b.innerHTML = '<span class="box"></span><span></span>';
    b.firstChild.textContent = done ? '✓' : '';
    b.lastChild.textContent = t;
    b.onclick = () => {
      daily[d] = daily[d] || {};
      const cur = prepOf(d).filter((x) => x !== t);
      if (!done) cur.push(t);
      daily[d].prep = PREP.filter((x) => cur.includes(x));
      lsSet(LS_DAILY, daily);
      renderPrep(); scheduleDaily();
    };
    box.appendChild(b);
  }
}
$('cardPrep').onclick = () => { showSub('prepView'); renderPrep(); renderConti(); loadConti(); };
function graceOf(d) { return (daily[d] && daily[d].grace) || ''; }
let gracePick = '';
function openGrace() {
  const now = graceOf(todayStr());
  gracePick = now.startsWith('기타') ? '기타' : now;
  const box = $('graceChips'); box.textContent = '';
  for (const g of GRACES) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = g;
    b.className = g === gracePick ? 'on' : '';
    b.onclick = () => {
      gracePick = g;
      box.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      $('graceEtc').hidden = g !== '기타';
      if (g === '기타') $('graceEtc').focus();
    };
    box.appendChild(b);
  }
  $('graceEtc').value = now.startsWith('기타') ? now.replace(/^기타:?\s*/, '') : '';
  $('graceEtc').hidden = gracePick !== '기타';
  $('graceAct').value = actOf(todayStr());
  $('graceMsg').textContent = '';
  if (!$('graceDialog').open) $('graceDialog').showModal();
}
$('graceForm').onsubmit = (e) => {
  e.preventDefault();
  if (!gracePick) { $('graceMsg').textContent = '하나를 골라 주세요.'; return; }
  let v = gracePick;
  if (v === '기타') {
    const t = $('graceEtc').value.trim();
    if (!t) { $('graceMsg').textContent = '기타 마음을 적어 주세요.'; $('graceEtc').focus(); return; }
    v = `기타: ${t}`;
  }
  const d = todayStr();
  daily[d] = daily[d] || {};
  daily[d].grace = v; daily[d].graceAsked = 1;
  const act = $('graceAct').value.replace(/\s+/g, ' ').trim().slice(0, 60);
  if (act) daily[d].act = act; else delete daily[d].act;
  lsSet(LS_DAILY, daily);
  $('graceDialog').close();
  renderHome(); scheduleDaily();
};
$('graceLater').onclick = () => {
  const d = todayStr();
  daily[d] = daily[d] || {}; daily[d].graceAsked = 1; lsSet(LS_DAILY, daily);
  $('graceDialog').close(); renderHome();
};
$('graceLine').onclick = openGrace;
// 본문에서 홈으로 올 때: 오늘 1장 이상 읽었고 아직 안 물었으면 묻는다
function maybeAskGrace() {
  const d = todayStr();
  if (wordCount(d) >= 1 && !graceOf(d) && !(daily[d] && daily[d].graceAsked)) openGrace();
}

$('cardWord').onclick = () => { showReader(); if (mode === 'day') goToday(); refresh(true); };
$('cardPray').onclick = () => { showSub('prayView'); renderPray(); loadPrayers(); };
$('openHistory').onclick = () => { showSub('history'); renderHistory(); loadHistory(); };
document.querySelectorAll('[data-home]').forEach((b) => { b.onclick = showHome; });
$('goHome').onclick = () => { showHome(); maybeAskGrace(); };
$('barHome').onclick = () => $('goHome').click();
$('homeSettings').onclick = () => $('openSettings').click();

// 한 장씩 넘어간다. 오늘의 말씀(3장 묶음)에서는 묶음 바로 앞 장이나 바로 다음 장을 연다.
function stepFromBlock(delta) {
  const x = chapterList[delta > 0 ? blockStart + BLOCK : blockStart - 1];
  if (x) openChapter(x.b, x.c);
}
$('prevDay').onclick = () => { pauseIfOn(); showReader(); if (mode === 'chapter') stepChapter(-1); else stepFromBlock(-1); };
$('nextDay').onclick = () => { pauseIfOn(); showReader(); if (mode === 'chapter') stepChapter(1); else stepFromBlock(1); };
$('openChart').onclick = () => { if ($('chart').hidden) showChart(); else showReader(); };
$('closeChart').onclick = () => { showReader(); refresh(true); };
$('backToday').onclick = () => { pauseIfOn(); showReader(); goToday(); };
function stopIfOn() { if (want || paused) stopListening(); }
function pauseIfOn() { if (want) { if (micKeep()) pauseListening(); else stopListening(); } }   // 장을 넘길 때
$('micBtn').onclick = () => { if (want) pauseIfOn(); else startListening(); };
$('micKeepRow').hidden = !isIOS27();
$('micKeep').checked = lsGet(LS_MICKEEP, false) === true;
$('micKeep').onchange = (e) => { lsSet(LS_MICKEEP, e.target.checked); if (!e.target.checked && paused) stopListening(); };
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


/* ---------- 저녁 9시 알림 "동산" ----------
 * 켜고 끄는 게 아니라, 알림을 한 번 허용하면 그날 안 한 날에만 온다(2026-12-13 사용자 결정).
 * 허용하면 이 기기의 알림 토큰을 시트 '알림' 탭에 보낸다.
 * 매일 21시에 시트 스크립트가 오늘 말씀묵상이나 기도를 안 한 사람에게 보낸다.
 * 아이폰은 홈 화면에 추가한 앱(iOS 16.4 이상)에서만 받을 수 있다.
 */
const FB_VER = '10.12.2';
let fbReady = null;
function pushConfigured() { return !!(self.FIREBASE_CONFIG && FIREBASE_CONFIG.apiKey && self.FIREBASE_VAPID); }
function pushSupported() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
function pushOnNow() { return !!settings.pushToken && pushSupported() && Notification.permission === 'granted'; }
function loadScript(src) {
  return new Promise((ok, no) => { const el = document.createElement('script'); el.src = src; el.onload = ok; el.onerror = no; document.head.appendChild(el); });
}
function fbMessaging() {
  if (!fbReady) fbReady = (async () => {
    await loadScript(`https://www.gstatic.com/firebasejs/${FB_VER}/firebase-app-compat.js`);
    await loadScript(`https://www.gstatic.com/firebasejs/${FB_VER}/firebase-messaging-compat.js`);
    if (!firebase.apps.length) firebase.initializeApp(FIREBASE_CONFIG);
    const reg = await navigator.serviceWorker.register('firebase-messaging-sw.js');
    await navigator.serviceWorker.ready;
    const m = firebase.messaging();
    // 앱을 보고 있을 때 온 알림도 띄운다
    m.onMessage((pl) => {
      const n = pl.notification || {};
      reg.showNotification(n.title || '동산', { body: n.body || '', icon: 'icons/icon-192.png?v=2' });
    });
    return { m, reg };
  })().catch((e) => { fbReady = null; throw e; });
  return fbReady;
}
async function pushTokenNow() {
  const { m, reg } = await fbMessaging();
  return m.getToken({ vapidKey: FIREBASE_VAPID, serviceWorkerRegistration: reg });
}
async function pushEnable() {
  if (!pushConfigured()) { alert('알림 준비가 아직 안 됐어요. 조금만 기다려 주세요.'); return; }
  if (IS_IOS && !standalone()) { alert('아이폰은 홈 화면에 추가한 DONGSAN WORSHIPER 앱에서 알림을 켤 수 있어요.\n먼저 홈 화면에 추가하고, 그 아이콘으로 열어 주세요.'); return; }
  if (!pushSupported()) { alert('이 브라우저는 알림을 받을 수 없어요. 아이폰은 iOS 16.4 이상이 필요해요.'); return; }
  if (!joined()) { openJoin('알림을 받으려면 먼저 입장해 주세요.'); return; }
  if (inAppBrowser()) { alert('카톡 같은 앱 안에서는 알림을 받을 수 없어요. 크롬이나 사파리로 열어 주세요.'); return; }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') { alert(pushBlockedHelp(perm)); renderPushUi(); return; }
  if (await pushRegister()) {
    renderPushUi();
    alert('알림을 허용했어요. 그날 말씀묵상이나 기도를 아직 안 했으면 저녁 9시에 "동산" 알림이 와요.');
  } else alert('알림을 켜지 못했어요. 잠시 뒤에 다시 해 주세요.');
}
// 이 기기 토큰을 받아 시트에 등록한다(묻지 않고 조용히)
async function pushRegister() {
  try {
    const token = await pushTokenNow();
    const r = await callSync(Object.assign(ident(), { action: 'pushOn', token }));
    if (!r.ok) return false;
    settings.pushToken = token; lsSet(LS_SETTINGS, settings);
    return true;
  } catch { return false; }
}
// 묻을 수 있는 상황이면 허용 창을 띄운다. 결과(granted/denied/default)를 돌려준다.
function askPushPermission() {
  try {
    if (!pushConfigured() || !pushSupported() || inAppBrowser() || (IS_IOS && !standalone())) return Promise.resolve('');
    if (Notification.permission !== 'default') return Promise.resolve(Notification.permission);
    return Notification.requestPermission();
  } catch { return Promise.resolve(''); }
}
// 이미 막혀 있으면 앱이 다시 물을 수 없다. 기기별로 푸는 법을 알려 준다.
function pushBlockedHelp(perm) {
  if (perm === 'default') return '알림 허용 창이 닫혔어요. 다시 눌러서 "허용"을 골라 주세요.\n(주소창 오른쪽에 종 모양이 보이면 그걸 눌러도 돼요)';
  if (IS_ANDROID) return standalone()
    ? '이 앱의 알림이 막혀 있어요. 이렇게 풀어 주세요.\n\n휴대폰 설정 › 애플리케이션(앱) › DONGSAN WORSHIPER › 알림 › 허용\n\n(바탕화면 아이콘을 길게 눌러 "앱 정보"로 가도 돼요)'
    : '크롬에서 이 사이트의 알림이 막혀 있어요. 이렇게 풀어 주세요.\n\n주소창 왼쪽 아이콘(자물쇠나 설정 모양) › 권한(사이트 설정) › 알림 › 허용\n\n그다음 이 화면을 새로고침하고 다시 눌러 주세요.';
  if (IS_IOS) return '이 앱의 알림이 막혀 있어요. 이렇게 풀어 주세요.\n\n아이폰 설정 › 알림 › DONGSAN WORSHIPER › 알림 허용';
  return '이 브라우저에서 알림이 막혀 있어요. 주소창 왼쪽 자물쇠 › 사이트 설정 › 알림 › 허용으로 바꿔 주세요.';
}
function renderPushUi() {
  const on = pushOnNow(), show = pushConfigured() && SYNC_URL;
  $('pushHome').hidden = !show || on || !joined();
  $('pushRow').hidden = !show;
  const denied = pushSupported() && Notification.permission === 'denied';
  $('pushState').textContent = on ? '🔔 저녁 9시 알림 받는 중' : denied ? '🔕 알림이 막혀 있어요(휴대폰 설정에서 허용)' : '🔕 저녁 9시 알림을 아직 허용하지 않았어요';
  $('pushToggle').hidden = on;
  $('pushTestBtn').hidden = !on;
}
$('pushHome').onclick = pushEnable;
$('pushToggle').onclick = pushEnable;
// 홈에 올 때, 아직 허용하지 않은 사람에게 하루 한 번 안내 창을 띄운다(허용은 버튼을 눌러야 물을 수 있다)
function maybeAskPush() {
  if (!pushConfigured() || !joined() || pushOnNow() || !pushSupported()) return;
  if (Notification.permission === 'denied') return;
  if (IS_IOS && !standalone()) return;
  if (document.querySelector('dialog[open]')) return;
  const t = todayStr();
  if (settings.pushAsked === t) return;
  settings.pushAsked = t; lsSet(LS_SETTINGS, settings);
  $('pushDialog').showModal();
}
$('pushAllow').onclick = () => { $('pushDialog').close(); pushEnable(); };
$('pushLater').onclick = () => $('pushDialog').close();
$('pushTestBtn').onclick = async () => {
  try {
    const r = await callSync(Object.assign(ident(), { action: 'pushTest' }));
    alert(r.ok ? '시험 알림을 보냈어요. 잠시 뒤에 와요.' : '시험 알림을 보내지 못했어요.');
  } catch { alert('인터넷 연결을 확인해 주세요.'); }
};
// 켜 둔 기기는 열 때마다 토큰이 바뀌었는지 확인해서 시트에 다시 알린다
(async () => {
  renderPushUi();
  setTimeout(() => { if (!$('home').hidden) maybeAskPush(); }, 1500);
  if (!pushOnNow() || !pushConfigured() || !joined()) return;
  try {
    const token = await pushTokenNow();
    if (token && token !== settings.pushToken) {
      await callSync(Object.assign(ident(), { action: 'pushOff', token: settings.pushToken }));
      await callSync(Object.assign(ident(), { action: 'pushOn', token }));
      settings.pushToken = token; lsSet(LS_SETTINGS, settings);
    }
  } catch { }
})();

/* ---------- 이번 주 콘티 (예배준비 아래) ----------
 * 예배는 금요철야, 2부, 오후예배. 다가오는 금요일과 주일(오늘이면 오늘)을 보여 준다.
 * 인도자가 카톡 콘티를 붙여 넣으면 parseConti가 '번호 제목 키'로 통일한다. 악보는 카톡방에 둔다.
 */
// 카톡 콘티 글 → [{t:제목, k:키}]  (인도자마다 쓰는 모양이 달라도 '번호. 제목 (키)'로 통일)
function parseConti(text) {
  const KEY = '[A-Ga-g](?:#|b|♯|♭)?(?:m(?!a))?';
  const KEYS = `${KEY}(?:\\s*(?:→|->|>|~|-)\\s*${KEY})?`;
  const normKey = (k) => k.replace(/♯/g, '#').replace(/♭/g, 'b').replace(/\s*(?:->|>|~|-)\s*/g, '→').replace(/\s*→\s*/g, '→')
    .replace(/(^|→)([a-g])/g, (m, a, b) => a + b.toUpperCase());
  const out = [];
  for (let line of String(text || '').split(/\r?\n/)) {
    line = line.replace(/https?:\/\/\S+/g, '').replace(/[\u200b\ufeff]/g, '').trim();
    if (!line) continue;
    // 머리글: 날짜, 콘티/송리스트, 예배 이름, 인도자 표시
    if (/콘티|송\s*리스트|찬양\s*리스트|set\s*list|순서/i.test(line)) continue;
    if (/^\(?\s*\d{1,2}\s*[\/.월]\s*\d{1,2}/.test(line)) continue;
    const bare = line.replace(/^[\s\[(<\-*•·▶▷♬♪🎵🎶]+/u, '');
    if (/^(금요|철야|주일|2부|오후|인카운터)|(금요철야|오후예배|2부\s*예배|주일\s*예배)/.test(bare) && !/[A-G](?:#|b)?m?\s*[\])]?\s*$/.test(bare)) continue;
    if (/^(인도|인도자|보컬|싱어|건반|드럼|기타|베이스|엔지|메인)\s*[:：]/.test(line)) continue;
    // 앞 번호·기호
    line = line.replace(/^(?:\d{1,2}\s*[.)\]:．、]\s*|\d{1,2}\s+(?=\D)|[①-⑳]\s*|[-*•·▶▷♬♪🎵🎶✔️✅☑️]+\s*)/u, '').trim();
    let k = '';
    let m = line.match(new RegExp(`[\\(\\[\\{]\\s*(?:key\\s*[:=]?\\s*)?(${KEYS})\\s*(?:키|key)?\\s*[\\)\\]\\}]`, 'i'));
    if (!m) m = line.match(new RegExp(`(?:key|키)\\s*[:=]?\\s*(${KEYS})(?![A-Za-z가-힣])`, 'i'));
    if (!m) m = line.match(new RegExp(`(?<![A-Za-z])(${KEYS})\\s*(?:키|key)`, 'i'));
    if (!m) m = line.match(new RegExp(`(?:^|\\s|[-–—/|:,])(${KEYS})\\s*$`));
    if (m) { k = normKey(m[1].trim()); line = line.replace(m[0], ' '); }
    const t = line.replace(/[\(\[\{]\s*[\)\]\}]/g, '').replace(/^[\s"'「『“]+|[\s"'」』”\-–—|/:,.]+$/g, '').replace(/\s{2,}/g, ' ').trim();
    if (!t || t.length > 60) continue;
    out.push({ t, k });
    if (out.length >= 20) break;
  }
  return out;
}

const SERVICES = [{ name: '금요철야', dow: 5, label: '금요철야 예배' }, { name: '2부', dow: 0, label: '주일 2부 예배' }, { name: '오후예배', dow: 0, label: '주일 오후예배' }];
// 특별 예배: 그날은 원래 예배 대신 이 예배를 보여 준다. 새 특별 예배가 생기면 여기에 한 줄 더한다.
const SPECIAL_DAYS = {
  '2026-12-25': { replaces: '금요철야', name: '성탄예배', label: '성탄예배' },
};
let contiData = null, contiEditing = null;
function nextDow(dow) {
  const t = new Date(); t.setDate(t.getDate() + ((dow - t.getDay() + 7) % 7));
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}
function weekServices() {
  return SERVICES.map((x, i) => {
    const date = nextDow(x.dow), sp = SPECIAL_DAYS[date];
    return sp && sp.replaces === x.name ? { ...x, i, date, name: sp.name, label: sp.label } : { ...x, i, date };
  })
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.i - b.i));
}
async function loadConti() {
  if (!SYNC_URL || !joined()) return;
  try {
    const r = await callSync(Object.assign(ident(), { action: 'contiList', dates: weekServices().map((x) => x.date) }));
    if (r.ok) { contiData = r.conti || []; renderConti(); }
  } catch { }
}
function contiOf(sv) { return (contiData || []).find((c) => c.date === sv.date && c.service === sv.name); }
function songList(songs, ol) {
  ol.textContent = '';
  for (const x of songs) {
    const li = document.createElement('li');
    const t = document.createElement('span'); t.className = 't'; t.textContent = x.t;
    li.appendChild(t);
    if (x.k) { const k = document.createElement('span'); k.className = 'k'; k.textContent = x.k; li.appendChild(k); }
    ol.appendChild(li);
  }
}
function renderConti() {
  const box = $('contiList'); box.textContent = '';
  if (!joined()) { box.innerHTML = '<p class="muted small">입장하면 이번 주 콘티를 볼 수 있어요.</p>'; return; }
  for (const sv of weekServices()) {
    const c = contiOf(sv);
    const card = document.createElement('div'); card.className = 'conti-card';
    const ch = document.createElement('div'); ch.className = 'ch';
    const b = document.createElement('b'); b.textContent = sv.label;
    const d = document.createElement('span'); d.className = 'd'; d.textContent = dateLabel(sv.date);
    ch.append(b, d); card.appendChild(ch);
    if (c && c.songs.length) { const ol = document.createElement('ol'); ol.className = 'conti-songs'; songList(c.songs, ol); card.appendChild(ol); }
    else { const p = document.createElement('p'); p.className = 'empty'; p.textContent = contiData ? '아직 올라온 콘티가 없어요.' : '불러오는 중…'; card.appendChild(p); }
    const cf = document.createElement('div'); cf.className = 'cf';
    const who = document.createElement('span'); who.textContent = c && c.by ? `${c.by} · ${c.at}` : '';
    const btn = document.createElement('button'); btn.type = 'button'; btn.textContent = c ? '고치기' : '콘티 올리기';
    btn.onclick = () => openContiDialog(sv);
    cf.append(who, btn); card.appendChild(cf);
    box.appendChild(card);
  }
}
function openContiDialog(sv) {
  contiEditing = sv;
  const c = contiOf(sv);
  $('contiHead').textContent = `${dateLabel(sv.date)} ${sv.label}`;
  $('contiRaw').value = c ? c.songs.map((x, i) => `${i + 1}. ${x.t}${x.k ? ` (${x.k})` : ''}`).join('\n') : '';
  $('contiClear').hidden = !c;
  $('contiMsg').textContent = '';
  songList(parseConti($('contiRaw').value), $('contiPreview'));
  $('contiDialog').showModal();
}
$('contiRaw').oninput = () => songList(parseConti($('contiRaw').value), $('contiPreview'));
$('contiCancel').onclick = () => $('contiDialog').close();
async function saveConti(songs) {
  const sv = contiEditing;
  $('contiMsg').textContent = '올리는 중…';
  try {
    const r = await callSync(Object.assign(ident(), { action: 'contiSave', date: sv.date, service: sv.name, songs: JSON.stringify(songs), raw: $('contiRaw').value, dates: weekServices().map((x) => x.date) }));
    if (!r.ok) { $('contiMsg').textContent = '올리지 못했어요. 다시 해 주세요.'; return; }
    contiData = r.conti || []; renderConti(); $('contiDialog').close();
  } catch { $('contiMsg').textContent = '인터넷 연결을 확인해 주세요.'; }
}
$('contiForm').onsubmit = (e) => {
  e.preventDefault();
  const songs = parseConti($('contiRaw').value);
  if (!songs.length) { $('contiMsg').textContent = '곡을 찾지 못했어요. 한 줄에 한 곡씩 적어 주세요.'; return; }
  saveConti(songs);
};
$('contiClear').onclick = () => { if (confirm('이 예배 콘티를 지울까요?')) saveConti([]); };
