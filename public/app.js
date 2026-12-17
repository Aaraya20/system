const STATUS = ["ยังไม่ได้โทร", "โทรแล้ว", "รอส่งหนังสือ", "ส่งหนังสือแล้ว"];
const TABS = ["1 ข้อมูลหมู่บ้าน", "2 ตารางลงพื้นที่", "3 ติดตามการทดลองใช้", "4 ใบเสนอราคา/ใบเสร็จ"];
let tab = 0;
let db = { v: [], visits: [], trials: [], seller: "" };
let sel = null;
let cur = new Date();
cur.setDate(1);

let authToken = localStorage.getItem("vsys_token") || "";
let currentUser = null;
let evtSource = null;

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const iso = (d) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
const today = () => iso(new Date());
const addM = (s, n) => { const d = new Date(s + "T00:00:00"); d.setMonth(d.getMonth() + n); return iso(d); };
const fd = (s) => new Date(s + "T00:00:00").toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" });
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
const val = (id) => ($("#" + id)?.value || "").trim();

function fmtD(v) {
  if (!v) return "วว/ดด/ปปปป";
  const [y, m, d] = v.split("-");
  return d + "/" + m + "/" + (+y + 543);
}

function enhDates() {
  document.querySelectorAll("input[type=date]:not(.dtd)").forEach((inp) => {
    inp.classList.add("dtd");
    const w = document.createElement("span");
    w.className = "dtw";
    inp.parentNode.insertBefore(w, inp);
    const s = document.createElement("span");
    s.className = "dts";
    w.appendChild(s);
    w.appendChild(inp);
    const upd = () => {
      s.textContent = fmtD(inp.value);
      s.classList.toggle("ph", !inp.value);
      w.classList.toggle("dis", inp.disabled);
    };
    upd();
    inp.addEventListener("input", upd);
    inp.addEventListener("change", upd);
    inp.addEventListener("click", () => { try { inp.showPicker(); } catch (e) {} });
  });
}
new MutationObserver(() => enhDates()).observe(document.body, { childList: true, subtree: true });

let toastTimer = null;
function showToast(msg) {
  const el = $("#toast");
  if (!el) return;
  el.innerHTML = `<div class="toast">${esc(msg)}</div>`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.innerHTML = ""; }, 3000);
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  if (authToken) {
    headers["Authorization"] = "Bearer " + authToken;
  }
  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    logout(true);
    throw new Error(data.error || "กรุณาเข้าสู่ระบบใหม่");
  }
  if (!res.ok) {
    throw new Error(data.error || "เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์");
  }
  return data;
}

/* ---------- Auth & Sync ---------- */
function showAuthScreen(errMsg = "") {
  $("#auth-screen").style.display = "flex";
  $("#app-shell").style.display = "none";
  const errEl = $("#login-err");
  if (errMsg) {
    errEl.textContent = errMsg;
    errEl.style.display = "block";
  } else {
    errEl.style.display = "none";
  }
}

function showAppShell() {
  $("#auth-screen").style.display = "none";
  $("#app-shell").style.display = "block";
  const roleLabel = currentUser?.role === "admin" ? "แอดมิน" : "ทีมงาน";
  $("#user-badge").textContent = `👤 ${currentUser?.name || ""} (${roleLabel})`;
  $("#btn-team").style.display = currentUser?.role === "admin" ? "inline-block" : "none";
  $("#btn-import").style.display = localStorage.getItem("vsys") ? "inline-block" : "none";
}

async function handleLogin(e) {
  e.preventDefault();
  const btn = $("#login-btn");
  const email = val("login-email");
  const password = $("#login-pass")?.value || "";
  $("#login-err").style.display = "none";
  btn.disabled = true;
  btn.textContent = "กำลังเข้าสู่ระบบ...";
  try {
    const res = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
    authToken = res.token;
    currentUser = res.user;
    localStorage.setItem("vsys_token", authToken);
    $("#login-pass").value = "";
    showAppShell();
    await loadData(false);
    connectEvents();
  } catch (err) {
    showAuthScreen(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "เข้าสู่ระบบ";
  }
}

function logout(silent = false) {
  authToken = "";
  currentUser = null;
  localStorage.removeItem("vsys_token");
  if (evtSource) {
    evtSource.close();
    evtSource = null;
  }
  $("#modal").innerHTML = "";
  $("#dlg").innerHTML = "";
  showAuthScreen(silent ? "เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่" : "");
}

function connectEvents() {
  if (evtSource) evtSource.close();
  if (!authToken) return;
  evtSource = new EventSource("/api/events?token=" + encodeURIComponent(authToken));
  evtSource.addEventListener("connected", () => {
    const b = $("#sync-badge");
    if (b) b.textContent = "🟢 ซิงค์อัตโนมัติ";
  });
  evtSource.addEventListener("sync", async (ev) => {
    try {
      const info = JSON.parse(ev.data || "{}");
      await loadData(false);
      if (info.actor && info.actor !== currentUser?.name) {
        showToast(`🔄 ${info.actor} อัพเดตข้อมูลแล้ว`);
      }
    } catch {}
  });
  evtSource.onerror = () => {
    const b = $("#sync-badge");
    if (b) b.textContent = "🟡 กำลังเชื่อมต่อใหม่...";
  };
}

async function loadData(showNotify = false) {
  const data = await api("/api/data");
  db = {
    v: data.v || [],
    visits: data.visits || [],
    trials: data.trials || [],
    seller: data.seller || "",
  };
  render();
  if (showNotify) showToast("รีเฟรชข้อมูลล่าสุดแล้ว");
}

async function importLocalData() {
  const raw = localStorage.getItem("vsys");
  if (!raw) return;
  ask("ต้องการนำเข้าข้อมูลเดิมจากเบราว์เซอร์นี้เข้าสู่ฐานข้อมูลกลางใช่ไหม?", async () => {
    try {
      const parsed = JSON.parse(raw);
      const res = await api("/api/import", {
        method: "POST",
        body: JSON.stringify(parsed),
      });
      localStorage.removeItem("vsys");
      $("#btn-import").style.display = "none";
      await loadData(false);
      alert(`นำเข้าข้อมูลสำเร็จ (${res.imported || 0} รายการ)`);
    } catch (err) {
      alert(err.message);
    }
  });
}

/* ---------- Admin: Team & Password Modals ---------- */
async function openTeamModal() {
  try {
    const res = await api("/api/users");
    const rows = (res.users || []).map((u) => `
      <div class="row">
        <div>
          <b>${esc(u.name)}</b> <span class="tag ${u.role === "admin" ? "" : "m"}">${u.role === "admin" ? "แอดมิน" : "ทีมงาน"}</span><br>
          <span class="mu">${esc(u.email)}</span>
        </div>
        <div class="acts">
          ${u.id !== currentUser?.id ? `<button class="btn r s" onclick="deleteTeamUser('${u.id}','${esc(u.name)}')">ลบ</button>` : `<span class="mu">(บัญชีของคุณ)</span>`}
        </div>
      </div>
    `).join("");

    $("#modal").innerHTML = `
      <div class="modal" style="overflow:auto;align-items:flex-start">
        <div class="card" style="max-width:560px;width:100%;margin:auto">
          <h2>จัดการบัญชีทีมงาน</h2>
          <div class="grid">
            <div><label>ชื่อ</label><input id="nu-name" placeholder="เช่น สมชาย"></div>
            <div><label>อีเมล</label><input id="nu-email" type="email" placeholder="somchai@village.local"></div>
            <div><label>รหัสผ่าน (อย่างน้อย 6 ตัว)</label><input id="nu-pass" type="password"></div>
            <div><label>สิทธิ์</label><select id="nu-role"><option value="member">ทีมงาน</option><option value="admin">แอดมิน</option></select></div>
          </div>
          <p><button class="btn" onclick="createTeamUser()">+ เพิ่มบัญชี</button> <button class="btn g" onclick="$('#modal').innerHTML=''">ปิด</button></p>
          <h2 style="margin-top:14px">สมาชิกในทีม (${(res.users || []).length})</h2>
          <div>${rows}</div>
        </div>
      </div>`;
  } catch (err) {
    alert(err.message);
  }
}

async function createTeamUser() {
  try {
    await api("/api/users", {
      method: "POST",
      body: JSON.stringify({
        name: val("nu-name"),
        email: val("nu-email"),
        password: $("#nu-pass")?.value || "",
        role: $("#nu-role")?.value || "member",
      }),
    });
    showToast("เพิ่มบัญชีทีมงานแล้ว");
    openTeamModal();
  } catch (err) {
    alert(err.message);
  }
}

function deleteTeamUser(id, name) {
  ask(`ลบบัญชี "${esc(name)}" ออกจากระบบ?`, async () => {
    try {
      await api("/api/users/" + encodeURIComponent(id), { method: "DELETE" });
      showToast("ลบบัญชีแล้ว");
      openTeamModal();
    } catch (err) {
      alert(err.message);
    }
  });
}

function openPasswordModal() {
  $("#modal").innerHTML = `
    <div class="modal">
      <div class="card" style="max-width:380px;width:100%">
        <h2>เปลี่ยนรหัสผ่าน</h2>
        <div style="margin-bottom:10px"><label>รหัสผ่านเดิม</label><input id="cp-old" type="password"></div>
        <div style="margin-bottom:12px"><label>รหัสผ่านใหม่ (อย่างน้อย 6 ตัวอักษร)</label><input id="cp-new" type="password"></div>
        <p><button class="btn" onclick="submitChangePassword()">บันทึกรหัสผ่าน</button> <button class="btn g" onclick="$('#modal').innerHTML=''">ยกเลิก</button></p>
      </div>
    </div>`;
}

async function submitChangePassword() {
  try {
    await api("/api/auth/change-password", {
      method: "POST",
      body: JSON.stringify({
        currentPassword: $("#cp-old")?.value || "",
        newPassword: $("#cp-new")?.value || "",
      }),
    });
    $("#modal").innerHTML = "";
    alert("เปลี่ยนรหัสผ่านเรียบร้อยแล้ว");
  } catch (err) {
    alert(err.message);
  }
}

/* ---------- Core App ---------- */
function stage(t) {
  if (t.stage === "trial" || t.stage === "quoted") {
    if (today() >= addM(t.start, 3)) return "closed";
  }
  return t.stage;
}

function render() {
  $("#nav").innerHTML = TABS.map((t, i) => `<button class="${i === tab ? "on" : ""}" onclick="tab=${i};render()">${t}</button>`).join("");
  [p1, p2, p3, p4][tab]();
}

function ask(msg, fn) {
  window._ask = fn;
  $("#dlg").innerHTML = `<div class='modal' style='z-index:40'><div class='card' style='max-width:340px;width:100%'><p>${msg}</p><p><button class='btn r' onclick='dlgOk()'>ยืนยัน</button> <button class='btn g' onclick="$('#dlg').innerHTML=''">ยกเลิก</button></p></div></div>`;
}
function dlgOk() {
  const f = window._ask;
  $("#dlg").innerHTML = "";
  if (f) f();
}
window.alert = (m) => {
  $("#dlg").innerHTML = `<div class='modal' style='z-index:40'><div class='card' style='max-width:340px;width:100%'><p>${esc(m)}</p><p><button class='btn' onclick="$('#dlg').innerHTML=''">ตกลง</button></p></div></div>`;
};

/* ---------- หน้า 1 ---------- */
let editId = null, q = "", fs = "";
function p1() {
  const v0 = db.v.find((x) => x.id === editId) || {}, v = { ...v0 };
  if (v0.ph === undefined && v0.em === undefined) v.ph = v0.c || "";
  if (v0.tb === undefined && v0.am === undefined && v0.pv === undefined) v.tb = v0.a || "";
  const f = (id, l, k, t = "text") => `<div><label>${l}</label><input id='${id}' type='${t}' value="${esc(v[k] || "")}"></div>`;
  $("#app").innerHTML = `<style>.tb{width:100%;border-collapse:collapse;font-size:14px;min-width:1250px}.tb td,.tb th{padding:6px;border-top:1px solid var(--bd);text-align:left;vertical-align:top}.tb th{color:var(--mu);font-weight:500}.tb{--c0:#e5e7eb;--c1:#dbeafe;--c2:#fef3c7;--c3:#d1fae5}@media (prefers-color-scheme:dark){:root:not([data-theme="light"]) .tb{--c0:#3a3f48;--c1:#1e3a5f;--c2:#4a3b10;--c3:#14432c}}:root[data-theme="dark"] .tb{--c0:#3a3f48;--c1:#1e3a5f;--c2:#4a3b10;--c3:#14432c}.tb tr.s0>td{background:var(--c0)}.tb tr.s1>td{background:var(--c1)}.tb tr.s2>td{background:var(--c2)}.tb tr.s3>td{background:var(--c3)}.tb select{background:var(--card)}.tag.c0{background:#e5e7eb;color:#374151}.tag.c1{background:#dbeafe;color:#1e40af}.tag.c2{background:#fef3c7;color:#92400e}.tag.c3{background:#d1fae5;color:#047857}@media (prefers-color-scheme:dark){:root:not([data-theme="light"]) .tag.c0{background:#3a3f48;color:#d1d5db}:root:not([data-theme="light"]) .tag.c1{background:#1e3a5f;color:#93c5fd}:root:not([data-theme="light"]) .tag.c2{background:#4a3b10;color:#fcd34d}:root:not([data-theme="light"]) .tag.c3{background:#14432c;color:#6ee7b7}}:root[data-theme="dark"] .tag.c0{background:#3a3f48;color:#d1d5db}:root[data-theme="dark"] .tag.c1{background:#1e3a5f;color:#93c5fd}:root[data-theme="dark"] .tag.c2{background:#4a3b10;color:#fcd34d}:root[data-theme="dark"] .tag.c3{background:#14432c;color:#6ee7b7}.tb select{width:auto;min-width:180px;font-size:14px;padding:8px 10px}.tb td:nth-child(8){min-width:200px}.tb td:nth-child(9){min-width:220px}</style>
<div class='card'><h2>${editId ? "แก้ไขข้อมูล" : "เพิ่มข้อมูล"}</h2><div class='grid'>
${f("n", "เทศบาล", "n")}${f("tb", "ตำบล", "tb")}${f("am", "อำเภอ", "am")}${f("pv", "จังหวัด", "pv")}${f("em", "อีเมล", "em")}${f("ph", "เบอร์โทร", "ph")}${f("md", "วันที่ส่งเมล", "md", "date")}
<div><label>สถานะ</label><select id='s'>${STATUS.map((x) => `<option ${x === (v.s || STATUS[0]) ? "selected" : ""}>${x}</option>`).join("")}</select></div>
${editId ? "" : f("vd", "วันนัดลงพื้นที่ (ถ้ามี)", "vd", "date")}
</div><div style='margin-top:10px'><label>หมายเหตุ</label><textarea id='nt' rows='2'>${esc(v.nt || "")}</textarea></div>
<p><button class='btn' onclick='saveV()'>${editId ? "บันทึกการแก้ไข" : "เพิ่มข้อมูล"}</button> ${editId ? `<button class='btn g' onclick='editId=null;render()'>ยกเลิก</button>` : ""}</p></div>
<div class='card'><div class='grid' style='margin-bottom:10px'><input id='q' placeholder='ค้นหาชื่อ / ที่อยู่ / เบอร์ / หมายเหตุ' value="${esc(q)}" oninput='q=this.value;list()'><select onchange='fs=this.value;list()'><option value=''>ทุกสถานะ</option>${STATUS.map((x) => `<option ${x === fs ? "selected" : ""}>${x}</option>`).join("")}</select></div><div id='lst'></div></div>`;
  list();
}

async function saveV() {
  const n = val("n");
  if (!n) return alert("กรุณากรอกชื่อ");
  const d = { n, tb: val("tb"), am: val("am"), pv: val("pv"), em: val("em"), ph: val("ph"), md: val("md"), s: val("s"), nt: val("nt") };
  try {
    if (editId) {
      await api("/api/villages/" + encodeURIComponent(editId), { method: "PUT", body: JSON.stringify(d) });
    } else {
      await api("/api/villages", { method: "POST", body: JSON.stringify({ ...d, vd: val("vd") }) });
    }
    editId = null;
    await loadData(false);
    showToast("บันทึกข้อมูลเรียบร้อย");
  } catch (err) {
    alert(err.message);
  }
}

function editV(id) {
  editId = id;
  render();
  const c = document.querySelector("#app .card");
  if (c) c.scrollIntoView({ behavior: "smooth", block: "start" });
  window.scrollTo(0, 0);
  const n = $("#n");
  if (n) n.focus({ preventScroll: true });
}

async function setVisit(vid, d) {
  try {
    await api("/api/visits/" + encodeURIComponent(vid), { method: "PUT", body: JSON.stringify({ date: d }) });
    await loadData(false);
    showToast("อัพเดตวันนัดลงพื้นที่แล้ว");
  } catch (err) {
    alert(err.message);
  }
}

function list() {
  const k = q.trim().toLowerCase();
  const L = db.v.filter((v) => (!fs || v.s === fs) && (!k || [v.n, v.a, v.c, v.nt].join(" ").toLowerCase().includes(k)));
  const sum = STATUS.map((x) => `<span class='tag c${STATUS.indexOf(x)}'>${x} ${db.v.filter((a) => a.s === x).length}</span>`).join(" ");
  $("#lst").innerHTML = `<p>${sum} <span class='mu'>ทั้งหมด ${db.v.length} รายการ</span></p>` + (L.length ? `<div style='overflow-x:auto'><table class='tb'><tr>${["#", "เทศบาล", "ตำบล/อำเภอ/จังหวัด", "อีเมล", "เบอร์โทร", "ส่งเมล", "หมายเหตุ", "สถานะ", "นัดลงพื้นที่", ""].map((h) => `<th>${h}</th>`).join("")}</tr>${L.map((v, i) => `<tr class='s${STATUS.indexOf(v.s)}'><td>${i + 1}</td><td><b>${esc(v.n)}</b>${v.updated_by ? `<div class='mu' style='font-size:11px'>โดย ${esc(v.updated_by)}</div>` : ""}</td><td>${esc(v.a)}</td><td>${esc(v.em)}</td><td>${esc(v.ph || (v.em === undefined ? v.c : ""))}</td><td>${v.md ? fd(v.md) : ""}</td><td>${esc(v.nt)}</td><td><select onchange="setS('${v.id}',this.value)">${STATUS.map((x) => `<option ${x === v.s ? "selected" : ""}>${x}</option>`).join("")}</select></td><td><input type='date' style='width:auto' value="${((db.visits.filter((x) => x.vid === v.id).sort((a, b) => a.date.localeCompare(b.date)).pop()) || {}).date || ""}" onchange="setVisit('${v.id}',this.value)"></td><td><div class='acts'><button class='btn g s' onclick="editV('${v.id}')">แก้ไข</button><button class='btn g s' onclick="delV('${v.id}')">ลบ</button></div></td></tr>`).join("")}</table></div>` : `<p class='mu'>ไม่พบข้อมูล</p>`);
}

async function setS(id, s) {
  try {
    await api("/api/villages/" + encodeURIComponent(id), { method: "PUT", body: JSON.stringify({ s }) });
    const item = db.v.find((x) => x.id === id);
    if (item) item.s = s;
    if (tab === 0) list();
    showToast("อัพเดตสถานะแล้ว");
  } catch (err) {
    alert(err.message);
  }
}

function delV(id) {
  ask("ลบข้อมูลนี้?", async () => {
    try {
      await api("/api/villages/" + encodeURIComponent(id), { method: "DELETE" });
      await loadData(false);
      showToast("ลบข้อมูลแล้ว");
    } catch (err) {
      alert(err.message);
    }
  });
}

/* ---------- หน้า 2 ---------- */
function p2() {
  const y = cur.getFullYear(), m = cur.getMonth(), first = new Date(y, m, 1).getDay(), dim = new Date(y, m + 1, 0).getDate();
  let cells = "";
  for (let i = 0; i < first; i++) cells += "<div></div>";
  for (let d = 1; d <= dim; d++) {
    const k = iso(new Date(y, m, d));
    const vs = db.visits.filter((x) => x.date === k);
    cells += `<div class="day ${k === today() ? "t" : ""} ${k === sel ? "sel" : ""}" onclick="sel='${k}';render()"><span class="n">${d}</span>${vs.map((x) => { const v = db.v.find((a) => a.id === x.vid); return `<span class="dot">${esc(v ? v.n : "?")}</span>`; }).join("")}</div>`;
  }
  const visitList = db.visits.filter((x) => x.date === sel);
  $("#app").innerHTML = `<div class="card"><div class="row" style="border:0;padding-top:0;align-items:center"><h2 style="margin:0">${cur.toLocaleDateString("th-TH", { month: "long", year: "numeric" })}</h2>
  <div class="acts"><button class="btn g s" onclick="cur.setMonth(cur.getMonth()-1);render()">◀</button><button class="btn g s" onclick="cur=new Date();cur.setDate(1);render()">วันนี้</button><button class="btn g s" onclick="cur.setMonth(cur.getMonth()+1);render()">▶</button></div></div>
  <div class="cal">${["อา", "จ", "อ", "พ", "พฤ", "ศ", "ส"].map((x) => `<div class="h">${x}</div>`).join("")}${cells}</div></div>
  <div class="card"><h2>นัดลงพื้นที่${sel ? " วันที่ " + fd(sel) : ""}</h2>
  ${!sel ? '<p class="mu">คลิกวันที่ในปฏิทินเพื่อดูข้อมูลนัดลงพื้นที่</p>' : visitList.length ? "" : '<p class="mu">ไม่มีนัดลงพื้นที่ในวันนี้</p>'}
  ${visitList.map((x) => { const v = db.v.find((a) => a.id === x.vid) || {}; return `<div class="row"><div><b>${esc(v.n)}</b><br><span class="mu">📍 ${esc(v.a)}<br>📞 ${esc(v.c)}${v.nt ? `<br>📝 หมายเหตุ: ${esc(v.nt)}` : ""}</span></div></div>`; }).join("")}</div>`;
}

/* ---------- หน้า 3 ---------- */
let eT = null;
const newDr = () => ({ n: "", tb: "", am: "", pv: "", ph: "", em: "", d: "", p: "", vs: [{ n: "", m: "" }] });
let dr = newDr();
function tSync() {
  if (!$("#tn")) return;
  dr.n = val("tn"); dr.tb = val("ttb"); dr.am = val("tam"); dr.pv = val("tpv"); dr.ph = val("tph"); dr.em = val("tem"); dr.d = val("td"); dr.p = val("tp");
  dr.vs = [...document.querySelectorAll(".tvr")].map((r) => ({ n: r.querySelector(".tvn").value.trim(), m: r.querySelector(".tvm").value.trim() }));
}
function pickN(name) {
  const v = db.v.find((x) => x.n === name.trim());
  if (!v) return;
  tSync();
  const o = v.ph === undefined && v.em === undefined, oa = v.tb === undefined && v.am === undefined && v.pv === undefined;
  dr.n = v.n; dr.tb = oa ? (v.a || "") : (v.tb || ""); dr.am = v.am || ""; dr.pv = v.pv || ""; dr.ph = o ? (v.c || "") : (v.ph || ""); dr.em = v.em || "";
  p3();
  const n = $("#tn");
  if (n) n.focus({ preventScroll: true });
}
async function addT2() {
  tSync();
  if (!dr.n) return alert("กรุณากรอกชื่อเทศบาล");
  const vs = dr.vs.filter((x) => x.n || x.m);
  const area = [dr.tb && "ต." + dr.tb, dr.am && "อ." + dr.am, dr.pv && "จ." + dr.pv].filter(Boolean).join(" ");
  const o = {
    n: dr.n, tb: dr.tb, am: dr.am, pv: dr.pv, ph: dr.ph, em: dr.em, vs,
    a: [vs.map((x) => x.n + (x.m ? " หมู่ " + x.m : "")).join(", "), area].filter(Boolean).join(" "),
    c: [dr.ph, dr.em].filter(Boolean).join(", "),
    start: dr.d || today(), p: dr.p,
  };
  try {
    if (eT && db.trials.some((x) => x.id === eT)) {
      const { start, ...rest } = o;
      await api("/api/trials/" + encodeURIComponent(eT), {
        method: "PUT",
        body: JSON.stringify({ ...rest, edited: new Date().toISOString() }),
      });
    } else {
      await api("/api/trials", {
        method: "POST",
        body: JSON.stringify({ ...o, stage: "trial" }),
      });
    }
    eT = null;
    dr = newDr();
    await loadData(false);
    showToast("บันทึกการติดตามเรียบร้อย");
  } catch (err) {
    alert(err.message);
  }
}
function editTr(id) {
  const t = db.trials.find((x) => x.id === id);
  eT = id;
  const nw = [t.tb, t.am, t.pv, t.ph, t.em].some((x) => x !== undefined);
  dr = {
    n: t.n, tb: t.tb || "", am: t.am || "", pv: t.pv || "", ph: nw ? (t.ph || "") : (t.c || ""), em: t.em || "", d: t.start, p: t.p || "",
    vs: t.vs && t.vs.length ? t.vs.map((x) => ({ n: x.m !== undefined ? x.n : x.n + (x.a ? " (" + x.a + ")" : ""), m: x.m || "" })) : [{ n: !nw && t.a ? t.a : "", m: "" }],
  };
  p3();
  const c = document.querySelector("#app .card");
  if (c) c.scrollIntoView({ behavior: "smooth", block: "start" });
  window.scrollTo(0, 0);
  const n = $("#tn");
  if (n) n.focus({ preventScroll: true });
}
function cancelT() { eT = null; dr = newDr(); p3(); }
function p3() {
  if (!dr.d) dr.d = today();
  const fi = (id, l, k) => `<div><label>${l}</label><input id='${id}' value="${esc(dr[k])}"></div>`;
  $("#app").innerHTML = `<div class='card'><h2>${eT ? "แก้ไขข้อมูลลูกค้า" : "บันทึกลูกค้าที่กำลังทดลองใช้"}</h2><div class='grid'>
<div><label>ชื่อเทศบาล (เลือกจากหน้า 1 หรือพิมพ์เอง)</label><input id='tn' list='dlM' value="${esc(dr.n)}" oninput='pickN(this.value)'><datalist id='dlM'>${db.v.map((v) => `<option value="${esc(v.n)}">`).join("")}</datalist></div>${fi("ttb", "ตำบล", "tb")}${fi("tam", "อำเภอ", "am")}${fi("tpv", "จังหวัด", "pv")}${fi("tph", "เบอร์โทร", "ph")}${fi("tem", "อีเมล", "em")}
<div><label>วันที่กรอก/เริ่มทดลอง${eT ? " 🔒 (ล็อกวันแรกไว้ แก้ไม่ได้)" : ""}</label><input id='td' type='date' value='${dr.d}' ${eT ? "disabled" : ""}></div></div>
<h2 style='margin-top:14px'>หมู่บ้านที่ทดลองใช้</h2>
${dr.vs.map((x) => `<div class='tvr' style='display:grid;grid-template-columns:1fr 90px;gap:6px;margin-bottom:6px'><input class='tvn' placeholder='ชื่อหมู่บ้าน' value="${esc(x.n)}"><input class='tvm' placeholder='หมู่ที่' value="${esc(x.m)}"></div>`).join("")}
<div style='margin-top:10px'><label>ปัญหาการใช้งานที่พบ / บันทึกการติดตาม</label><textarea id='tp' rows='3'>${esc(dr.p)}</textarea></div>
<p><button class='btn' onclick='addT2()'>${eT ? "บันทึกการแก้ไข" : "บันทึก"}</button> ${eT ? `<button class='btn g' onclick='cancelT()'>ยกเลิก</button>` : ""}</p><p class='mu'>ระบบจะแจ้งเตือนให้ส่งใบเสนอราคาเมื่อครบ 2 เดือนนับจากวันที่กรอก</p></div>
<div class='card'><h2>ประวัติการติดตาม (${db.trials.length})</h2>${db.trials.length ? db.trials.map((t) => {
    const area = [t.tb && "ต." + t.tb, t.am && "อ." + t.am, t.pv && "จ." + t.pv].filter(Boolean).join(" ");
    return `<div class='row'><div><b>${esc(t.n)}</b> <span class='tag m'>${fd(t.start)}</span>${area ? `<br><span class='mu'>${esc(area)}</span>` : ""}<br>${t.vs && t.vs.length ? t.vs.map((x) => `<span class='tag'>🏘️ ${esc(x.n)}${x.m ? " · หมู่ " + esc(x.m) : ""}${x.a ? " · " + esc(x.a) : ""}</span>`).join(" ") : `<span class='mu'>📍 ${esc(t.a)}</span>`}<br><span class='mu'>📞 ${esc(t.ph || (t.em === undefined ? t.c : ""))}${t.em ? " · ✉️ " + esc(t.em) : ""}</span>${t.p ? `<br>${esc(t.p)}` : ""}</div><div style='text-align:right'><div class='acts' style='justify-content:flex-end'><button class='btn g s' onclick="editTr('${t.id}')">แก้ไข</button><button class='btn g s' onclick="delT('${t.id}')">ลบ</button></div>${t.edited ? `<div class='mu' style='margin-top:8px;font-size:12px'>แก้ไขล่าสุด: ${new Date(t.edited).toLocaleString("th-TH", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}</div>` : ""}${t.updated_by ? `<div class='mu' style='font-size:11px'>โดย ${esc(t.updated_by)}</div>` : ""}</div></div>`;
  }).join("") : `<p class='mu'>ยังไม่มีข้อมูล</p>`}</div>`;
}
function delT(id) {
  ask("ลบรายการนี้?", async () => {
    try {
      await api("/api/trials/" + encodeURIComponent(id), { method: "DELETE" });
      if (eT === id) eT = null;
      await loadData(false);
      showToast("ลบรายการแล้ว");
    } catch (err) {
      alert(err.message);
    }
  });
}

/* ---------- หน้า 4 ---------- */
function p4() {
  const T = db.trials.map((t) => ({ ...t, st: stage(t) }));
  const due = T.filter((t) => t.st === "trial" && today() >= addM(t.start, 2));
  const lab = { trial: ["อยู่ระหว่างทดลอง", ""], quoted: ["ส่งใบเสนอราคาแล้ว — รอลูกค้าตอบ", "w"], won: ["ลูกค้าตกลง", ""], closed: ["ปิดระบบ (ครบ 3 เดือน/ไม่ตกลง)", "e"] };
  $("#app").innerHTML = (due.length ? `<div class="alert">🔔 ถึงเวลาส่งใบเสนอราคา: <b>${due.map((t) => esc(t.n)).join(", ")}</b></div>` : "") +
    `<div class="card"><h2>สถานะลูกค้าทดลองใช้</h2>${T.length ? T.map((t) => {
      const qDate = addM(t.start, 2), cDate = addM(t.start, 3);
      const isDue = t.st === "trial" && today() >= qDate;
      return `<div class="row"><div><b>${esc(t.n)}</b> <span class="tag ${lab[t.st][1]}">${lab[t.st][0]}</span><br><span class="mu">เริ่ม ${fd(t.start)} · ส่งใบเสนอราคา ${fd(qDate)} · ปิดระบบ ${fd(cDate)}</span>${isDue ? '<br><span class="tag w">⚠ ครบ 2 เดือนแล้ว ต้องส่งใบเสนอราคา</span>' : ""}${t.rc ? `<br><span class="mu">ใบเสร็จเลขที่ ${t.rc}</span>` : ""}${t.voided && t.voided.length ? `<br><span class="mu">ใบเสร็จที่ยกเลิกแล้ว: ${t.voided.join(", ")}</span>` : ""}</div>
  <div class="acts">${t.st !== "closed" ? `<button class="btn g s" onclick="openQuote('${t.id}')">ใบเสนอราคา / PDF</button>` : ""}${t.st === "trial" ? `<button class="btn s" onclick="setSt('${t.id}','quoted')">ส่งใบเสนอราคาแล้ว</button>` : ""}${t.st === "quoted" ? `<button class="btn g s" onclick="setSt('${t.id}','trial')">ยกเลิกสถานะส่งแล้ว (กดผิด)</button>` : ""}${t.stage === "closed" ? `<button class="btn g s" onclick="setSt('${t.id}','trial')">กู้คืนสถานะ (กดผิด)</button>` : ""}
  ${t.st === "trial" || t.st === "quoted" ? `<button class="btn s" onclick="win('${t.id}')">ลูกค้าตกลง</button><button class="btn r s" onclick="setSt('${t.id}','closed')">ไม่ตกลง/ปิด</button>` : ""}
  ${t.st === "won" ? `<button class="btn g s" onclick="receipt('${t.id}')">ดู/พิมพ์ใบเสร็จ</button><button class="btn r s" onclick="ask('ยกเลิกการตกลงของลูกค้ารายนี้? ใบเสร็จจะถูกยกเลิกและสถานะกลับเป็น ส่งใบเสนอราคาแล้ว',()=>unwin('${t.id}'))">ยกเลิก (ลูกค้าเปลี่ยนใจ)</button>` : ""}</div></div>`;
    }).join("") : '<p class="mu">ยังไม่มีข้อมูลจากหน้า 3</p>'}</div>`;
}

let qId = null;
function qCollectLocal() {
  const t = db.trials.find((x) => x.id === qId);
  const qt = t.qt;
  qt.date = val("qd") || qt.date;
  qt.valid = parseInt(val("qv")) || 30;
  qt.seller = val("qs");
  qt.note = val("qn");
  qt.vat = $("#qvat").checked;
  qt.items = [...document.querySelectorAll(".qi")].map((r) => ({
    d: r.querySelector(".d").value.trim(),
    q: parseFloat(r.querySelector(".q").value) || 0,
    p: parseFloat(r.querySelector(".p").value) || 0,
  }));
  db.seller = qt.seller;
  return qt;
}

async function qSaveAnd(fn) {
  try {
    const qt = qCollectLocal();
    await api("/api/trials/" + encodeURIComponent(qId), { method: "PUT", body: JSON.stringify({ qt }) });
    await api("/api/settings/seller", { method: "PUT", body: JSON.stringify({ seller: qt.seller }) });
    if (fn) fn();
  } catch (err) {
    alert(err.message);
  }
}

async function openQuote(id) {
  qId = id;
  const t = db.trials.find((x) => x.id === id);
  if (!t.qt) {
    t.qt = {
      no: "QT" + new Date().getFullYear() + "-" + String(db.trials.filter((x) => x.qt).length + 1).padStart(3, "0"),
      date: today(),
      valid: 30,
      seller: db.seller || "",
      note: "",
      vat: false,
      items: [{ d: "", q: 1, p: 0 }],
    };
    try {
      await api("/api/trials/" + encodeURIComponent(id), { method: "PUT", body: JSON.stringify({ qt: t.qt }) });
    } catch (err) {
      alert(err.message);
      return;
    }
  }
  qEdit();
}

function qEdit() {
  const t = db.trials.find((x) => x.id === qId), qt = t.qt;
  $("#modal").innerHTML = `<div class='modal' style='overflow:auto;align-items:flex-start'><div class='card' style='max-width:640px;width:100%;margin:auto'>
<h2>ใบเสนอราคา ${qt.no} — ${esc(t.n)}</h2><div class='grid'>
<div><label>วันที่</label><input id='qd' type='date' value='${qt.date}'></div>
<div><label>ยืนราคา (วัน)</label><input id='qv' type='number' value='${qt.valid}'></div></div>
<div style='margin-top:10px'><label>ข้อมูลผู้เสนอราคา (ชื่อบริษัท ที่อยู่ เบอร์โทร)</label><textarea id='qs' rows='3'>${esc(qt.seller)}</textarea></div>
<h2 style='margin-top:12px'>รายการ</h2>
${qt.items.map((x, i) => `<div class='qi' style='display:grid;grid-template-columns:1fr 70px 100px auto;gap:6px;margin-bottom:6px'><input class='d' placeholder='รายละเอียด' value="${esc(x.d)}"><input class='q' type='number' placeholder='จำนวน' value='${x.q}'><input class='p' type='number' placeholder='ราคา/หน่วย' value='${x.p}'><button class='btn g s' onclick='qDel(${i})'>✕</button></div>`).join("")}
<button class='btn g s' onclick='qAdd()'>+ เพิ่มรายการ</button>
<p><label style='display:flex;gap:6px;align-items:center'><input id='qvat' type='checkbox' style='width:auto' ${qt.vat ? "checked" : ""}> บวกภาษีมูลค่าเพิ่ม 7%</label></p>
<div><label>หมายเหตุ / เงื่อนไข</label><textarea id='qn' rows='2'>${esc(qt.note)}</textarea></div>
<p><button class='btn' onclick='qSaveAnd(qShow)'>ดูตัวอย่าง / พิมพ์ PDF</button> <button class='btn g' onclick="qSaveAnd(()=>{$('#modal').innerHTML=''})">บันทึกและปิด</button></p></div></div>`;
}

function qAdd() {
  qCollectLocal().items.push({ d: "", q: 1, p: 0 });
  qEdit();
}

function qDel(i) {
  const qt = qCollectLocal();
  qt.items.splice(i, 1);
  if (!qt.items.length) qt.items.push({ d: "", q: 1, p: 0 });
  qEdit();
}

function qShow() {
  const t = db.trials.find((x) => x.id === qId), qt = t.qt;
  const m = (n) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const sub = qt.items.reduce((s, x) => s + x.q * x.p, 0), vat = qt.vat ? sub * 0.07 : 0;
  const d = new Date(qt.date + "T00:00:00"); d.setDate(d.getDate() + qt.valid); const until = iso(d);
  const rows = qt.items.map((x, i) => `<tr><td style='text-align:center'>${i + 1}</td><td>${esc(x.d)}</td><td style='text-align:right'>${x.q}</td><td style='text-align:right'>${m(x.p)}</td><td style='text-align:right'>${m(x.q * x.p)}</td></tr>`).join("");
  const tot = (l, v, b) => `<tr><td colspan='4' style='text-align:right;${b ? "font-weight:700" : ""}'>${l}</td><td style='text-align:right;${b ? "font-weight:700" : ""}'>${m(v)}</td></tr>`;
  const bt = "style='background:var(--card);color:var(--tx)'";
  $("#modal").innerHTML = `<div class='modal' style='overflow:auto;align-items:flex-start'><div style='max-width:720px;width:100%;margin:auto'>
<p><button class='btn' onclick='window.print()'>พิมพ์ / บันทึกเป็น PDF</button> <button class='btn g' ${bt} onclick='qEdit()'>แก้ไข</button> ${t.stage === "trial" ? `<button class='btn g' ${bt} onclick="setSt('${t.id}','quoted').then(qShow)">บันทึกว่าส่งแล้ว</button>` : ""}${t.stage === "quoted" ? `<button class='btn g' ${bt} onclick="setSt('${t.id}','trial').then(qShow)">ยกเลิกสถานะส่งแล้ว</button>` : ""} <button class='btn g' ${bt} onclick="$('#modal').innerHTML=''">ปิด</button></p>
<div class='rc' style='max-width:720px;padding:32px'><style>.qt{width:100%;border-collapse:collapse}.qt th,.qt td{border:1px solid #999;padding:6px 8px}.qt th{background:#eee}</style>
<h3 style='text-align:left;font-size:24px'>ใบเสนอราคา (Quotation)</h3>
<table width='100%'><tr><td style='white-space:pre-line;width:55%'>${esc(qt.seller)}</td><td style='text-align:right'>เลขที่: ${qt.no}<br>วันที่: ${fd(qt.date)}<br>ยืนราคาถึง: ${fd(until)}</td></tr></table>
<p style='margin:14px 0'><b>เรียน:</b> ${esc(t.n)}<br><b>ที่อยู่:</b> ${esc(t.a)}<br><b>ติดต่อ:</b> ${esc(t.c)}</p>
<table class='qt'><tr><th>ลำดับ</th><th>รายการ</th><th>จำนวน</th><th>ราคา/หน่วย</th><th>จำนวนเงิน (บาท)</th></tr>${rows}${tot("รวมเป็นเงิน", sub)}${qt.vat ? tot("ภาษีมูลค่าเพิ่ม 7%", vat) : ""}${tot("รวมทั้งสิ้น", sub + vat, 1)}</table>
${qt.note ? `<p style='white-space:pre-line;margin-top:12px'><b>หมายเหตุ:</b> ${esc(qt.note)}</p>` : ""}
<table width='100%' style='margin-top:48px;text-align:center'><tr><td>________________________<br>ผู้เสนอราคา</td><td>________________________<br>ผู้อนุมัติสั่งซื้อ</td></tr></table></div></div></div>`;
}

async function setSt(id, s) {
  try {
    await api("/api/trials/" + encodeURIComponent(id), { method: "PUT", body: JSON.stringify({ stage: s }) });
    await loadData(false);
  } catch (err) {
    alert(err.message);
  }
}

function win(id) {
  $("#dlg").innerHTML = `<div class='modal' style='z-index:40'><div class='card' style='max-width:340px;width:100%'><label>จำนวนเงินสำหรับใบเสร็จ (บาท)</label><input id='wa' type='number'><p><button class='btn' onclick="winGo('${id}')">ออกใบเสร็จ</button> <button class='btn g' onclick="$('#dlg').innerHTML=''">ยกเลิก</button></p></div></div>`;
}

async function unwin(id) {
  const t = db.trials.find((x) => x.id === id);
  const voided = t.rc ? [...(t.voided || []), t.rc] : (t.voided || []);
  try {
    await api("/api/trials/" + encodeURIComponent(id), {
      method: "PUT",
      body: JSON.stringify({ voided, rc: "", amt: null, rcDate: "", stage: "quoted" }),
    });
    await loadData(false);
  } catch (err) {
    alert(err.message);
  }
}

async function winGo(id) {
  const amt = parseFloat(val("wa")) || 0;
  $("#dlg").innerHTML = "";
  const rc = "RC" + new Date().getFullYear() + "-" + String(db.trials.flatMap((x) => [x.rc, ...(x.voided || [])]).filter(Boolean).length + 1).padStart(3, "0");
  const rcDate = today();
  try {
    await api("/api/trials/" + encodeURIComponent(id), {
      method: "PUT",
      body: JSON.stringify({ stage: "won", amt, rc, rcDate }),
    });
    await loadData(false);
    receipt(id);
  } catch (err) {
    alert(err.message);
  }
}

function receipt(id) {
  const t = db.trials.find((x) => x.id === id);
  $("#modal").innerHTML = `<div class="modal"><div class="rc"><h3>ใบเสร็จรับเงิน</h3><table width="100%">
  <tr><td>เลขที่</td><td>${t.rc}</td></tr><tr><td>วันที่</td><td>${fd(t.rcDate)}</td></tr><tr><td>ได้รับเงินจาก</td><td>${esc(t.n)}</td></tr>
  <tr><td>ที่อยู่</td><td>${esc(t.a)}</td></tr><tr><td>ติดต่อ</td><td>${esc(t.c)}</td></tr>
  <tr><td><b>จำนวนเงิน</b></td><td><b>${(t.amt || 0).toLocaleString("th-TH")} บาท</b></td></tr></table>
  <p style="text-align:right;margin-top:14px"><button class="btn" onclick="window.print()">พิมพ์</button> <button class="btn g" onclick="$('#modal').innerHTML=''">ปิด</button></p></div></div>`;
}

/* ---------- Boot ---------- */
async function init() {
  if (!authToken) {
    showAuthScreen();
    return;
  }
  try {
    const res = await api("/api/auth/me");
    currentUser = res.user;
    showAppShell();
    await loadData(false);
    connectEvents();
  } catch {
    showAuthScreen();
  }
}
init();