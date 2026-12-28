// Support inbox demo: a "Draft reply" button powered by Claude.
// The API key stays on this server; the browser only talks to /api/*.
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const MODEL = process.env.CLAUDE_MODEL || "claude-opus-5-5";
const AGENT_PASSWORD = process.env.AGENT_PASSWORD || "demo";
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
const hasKey = Boolean(process.env.ANTHROPIC_API_KEY);
const client = hasKey ? new Anthropic() : null;

const POLICY = await fs.readFile(path.join(here, "data", "refund-policy.md"), "utf8");
const TICKETS = JSON.parse(await fs.readFile(path.join(here, "data", "tickets.json"), "utf8"));

// ---------- the Claude call ----------
const DraftSchema = z.object({
  covered: z.boolean().describe("true only if the policy clearly answers the customer's question"),
  reply: z.string().describe("the draft reply to the customer, ready for the agent to edit"),
  policy_quotes: z.array(z.string()).describe("exact sentences from the policy the reply relies on"),
  note_for_agent: z.string().describe("one short internal note for the support agent, never shown to the customer"),
});

const SYSTEM = `You draft replies for a customer support team. A human agent reads and edits every draft before anything is sent.

Rules:
- Answer only from the refund policy below. Never invent deadlines, fees, exceptions or promises that are not written in it.
- If the policy does not cover the question, or covers it only partly, set "covered" to false. Then write a short, polite reply that says a team member will check and get back, and explain in "note_for_agent" what the policy is missing.
- "policy_quotes" holds the exact sentences you relied on, copied word for word. Leave it empty when nothing applies.
- Write in the customer's language, warm and short (under 120 words), signed "{{agent_name}}".

<refund_policy>
${POLICY}
</refund_policy>`;

async function draftReply(ticket, agentName) {
  const response = await client.messages.parse({
    model: MODEL,
    max_tokens: 4000,
    output_config: { effort: "low", format: zodOutputFormat(DraftSchema) },
    // The policy is the same for every request, so it is cached.
    system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
    messages: [{
      role: "user",
      content: `Customer: ${ticket.customer}\nOrder: ${ticket.order}\nSubject: ${ticket.subject}\n\n<customer_message>\n${ticket.body}\n</customer_message>`,
    }],
  });
  if (response.stop_reason === "refusal" || !response.parsed_output) {
    throw Object.assign(new Error("Claude could not draft this one. Please reply by hand."), { status: 422 });
  }
  const out = response.parsed_output;
  // Keep only quotes that really are in the policy, so the agent can trust them.
  out.policy_quotes = out.policy_quotes.filter((q) => POLICY.includes(q.trim()));
  out.reply = out.reply.replaceAll("{{agent_name}}", agentName);
  return { ...out, usage: response.usage, model: MODEL };
}

// ---------- tiny session: only logged-in agents may draft ----------
const sign = (v) => crypto.createHmac("sha256", SESSION_SECRET).update(v).digest("base64url");
function readAgent(req) {
  const m = /(?:^|;\s*)agent=([^;]+)/.exec(req.headers.cookie || "");
  if (!m) return null;
  const [name, sig] = decodeURIComponent(m[1]).split(".");
  if (!name || !sig) return null;
  const good = sign(name);
  return sig.length === good.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))
    ? Buffer.from(name, "base64url").toString() : null;
}

// ---------- simple per-agent rate limit (10 drafts a minute) ----------
const hits = new Map();
function limited(key) {
  const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < 60_000);
  list.push(now);
  hits.set(key, list);
  return list.length > 10;
}

// ---------- http ----------
const send = (res, status, data, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers });
  res.end(JSON.stringify(data));
};
const readJson = (req) => new Promise((resolve, reject) => {
  let body = "";
  req.on("data", (c) => { body += c; if (body.length > 20_000) req.destroy(); });
  req.on("end", () => { try { resolve(body ? JSON.parse(body) : {}); } catch { reject(new Error("bad json")); } });
});
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png" };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  try {
    if (url.pathname === "/api/login" && req.method === "POST") {
      const { name = "", password = "" } = await readJson(req);
      const clean = String(name).trim().slice(0, 40);
      if (!clean || password !== AGENT_PASSWORD) return send(res, 401, { error: "Wrong name or password." });
      const id = Buffer.from(clean).toString("base64url");
      return send(res, 200, { name: clean }, {
        "set-cookie": `agent=${encodeURIComponent(id + "." + sign(id))}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800`,
      });
    }
    if (url.pathname === "/api/logout" && req.method === "POST") {
      return send(res, 200, { ok: true }, { "set-cookie": "agent=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0" });
    }

    if (url.pathname.startsWith("/api/")) {
      const agent = readAgent(req);
      if (!agent) return send(res, 401, { error: "Please log in as an agent." });

      if (url.pathname === "/api/me") return send(res, 200, { name: agent, ai: hasKey, model: MODEL });
      if (url.pathname === "/api/tickets") return send(res, 200, TICKETS);
      if (url.pathname === "/api/policy") return send(res, 200, { policy: POLICY });

      if (url.pathname === "/api/draft" && req.method === "POST") {
        if (!hasKey) return send(res, 503, { error: "AI is off: add ANTHROPIC_API_KEY to the server's .env file." });
        if (limited(agent)) return send(res, 429, { error: "Too many drafts in a minute. Try again shortly." });
        const { ticketId } = await readJson(req);
        const ticket = TICKETS.find((t) => t.id === ticketId);
        if (!ticket) return send(res, 404, { error: "Ticket not found." });
        return send(res, 200, await draftReply(ticket, agent));
      }
      return send(res, 404, { error: "Not found" });
    }

    // static files
    const file = path.join(here, "public", url.pathname === "/" ? "index.html" : path.normalize(url.pathname));
    if (!file.startsWith(path.join(here, "public"))) return send(res, 403, { error: "Forbidden" });
    const data = await fs.readFile(file);
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
    res.end(data);
  } catch (err) {
    if (err.code === "ENOENT") return send(res, 404, { error: "Not found" });
    if (err instanceof Anthropic.APIError) {
      console.error("Claude API error", err.status, err.message);
      return send(res, 502, { error: "The AI service did not answer. Please try again." });
    }
    console.error(err);
    send(res, err.status || 500, { error: err.status ? err.message : "Server error" });
  }
});

server.listen(PORT, () => {
  console.log(`Support inbox: http://localhost:${PORT}  (model ${MODEL}, AI ${hasKey ? "on" : "off - no ANTHROPIC_API_KEY"})`);
});
