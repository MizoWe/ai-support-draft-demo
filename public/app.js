const $ = (s) => document.querySelector(s);
const state = { tickets: [], current: null, policy: "", sent: new Set() };

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || "Something went wrong"), { status: res.status });
  return data;
}

function toast(text) {
  const t = $("#toast");
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 2600);
}

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function renderPolicy(quotes = []) {
  let html = "";
  for (const line of state.policy.split("\n")) {
    if (!line.trim() || line.startsWith("# ")) continue;
    if (line.startsWith("## ")) { html += `<h4>${esc(line.slice(3))}</h4>`; continue; }
    let p = esc(line);
    for (const q of quotes) {
      const eq = esc(q.trim());
      if (eq && p.includes(eq)) p = p.replace(eq, `<mark>${eq}</mark>`);
    }
    html += `<p>${p}</p>`;
  }
  $("#policyText").innerHTML = html;
  $("#policyText mark")?.scrollIntoView({ block: "center", behavior: "smooth" });
}

function renderList() {
  $("#ticketList").innerHTML = state.tickets.map((t) => `
    <li><button class="ticket${state.sent.has(t.id) ? " sent" : ""}" data-id="${t.id}" aria-current="${state.current?.id === t.id}">
      <span class="row">${esc(t.customer)} <span class="time">${t.received}</span></span>
      <span class="subj">${esc(t.subject)}</span>
      <span class="prev">${esc(t.body)}</span>
    </button></li>`).join("");
  $("#openCount").textContent = state.tickets.length - state.sent.size;
}

function openTicket(id) {
  state.current = state.tickets.find((t) => t.id === id);
  const t = state.current;
  $("#ticketView").innerHTML = `
    <div class="msg-head"><h1>${esc(t.subject)}</h1><span class="meta">${t.id}</span></div>
    <div class="meta">${esc(t.customer)} · Order ${esc(t.order)} · today ${t.received}</div>
    <div class="bubble">${esc(t.body)}</div>`;
  $("#reply").value = "";
  $("#coverage").hidden = true;
  $("#agentNote").hidden = true;
  renderPolicy();
  renderList();
}

async function draft() {
  const btn = $("#draftBtn");
  btn.disabled = true;
  btn.classList.add("loading");
  btn.querySelector("span").textContent = "Drafting…";
  try {
    const d = await api("/api/draft", { ticketId: state.current.id });
    const area = $("#reply");
    area.value = d.reply;
    area.classList.remove("fresh"); void area.offsetWidth; area.classList.add("fresh");
    const cov = $("#coverage");
    cov.hidden = false;
    cov.className = "coverage " + (d.covered ? "ok" : "no");
    cov.textContent = d.covered
      ? "✓ Answered from the refund policy. Check it, then send."
      : "! The policy doesn't cover this. The draft says a teammate will check.";
    const note = $("#agentNote");
    note.hidden = !d.note_for_agent;
    note.innerHTML = `<b>Note for you:</b>${esc(d.note_for_agent || "")}`;
    renderPolicy(d.policy_quotes);
    area.focus();
  } catch (e) {
    if (e.status === 401) return showLogin();
    toast(e.message);
  } finally {
    btn.disabled = false;
    btn.classList.remove("loading");
    btn.querySelector("span").textContent = "Draft reply";
  }
}

function sendReply() {
  if (!$("#reply").value.trim()) return toast("Write or draft a reply first.");
  state.sent.add(state.current.id);
  toast(`Reply to ${state.current.customer} sent (demo: nothing leaves this page).`);
  const next = state.tickets.find((t) => !state.sent.has(t.id));
  next ? openTicket(next.id) : renderList();
}

function showLogin() { $("#app").hidden = true; $("#login").hidden = false; }

async function start() {
  try {
    const me = await api("/api/me");
    $("#login").hidden = true;
    $("#app").hidden = false;
    $("#agentName").textContent = me.name;
    const pill = $("#aiStatus");
    pill.className = "pill " + (me.ai ? "on" : "off");
    pill.textContent = me.ai ? `AI on · ${me.model}` : "AI off · no API key";
    state.tickets = await api("/api/tickets");
    state.policy = (await api("/api/policy")).policy;
    openTicket(state.tickets[0].id);
  } catch (e) {
    if (e.status === 401) showLogin(); else toast(e.message);
  }
}

$("#loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    await api("/api/login", { name: f.get("name"), password: f.get("password") });
    $("#loginError").textContent = "";
    start();
  } catch (err) { $("#loginError").textContent = err.message; }
});
$("#logout").addEventListener("click", async () => { await api("/api/logout", {}); showLogin(); });
$("#ticketList").addEventListener("click", (e) => { const b = e.target.closest(".ticket"); if (b) openTicket(b.dataset.id); });
$("#draftBtn").addEventListener("click", draft);
$("#sendBtn").addEventListener("click", sendReply);

start();
