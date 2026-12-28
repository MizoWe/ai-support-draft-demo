# AI "Draft reply" for a support inbox

A small support inbox where agents press **Draft reply** and Claude writes a reply
based only on the store's refund policy. The agent edits the draft and sends it.
Nothing is ever sent automatically.

- Node.js server (no framework), plain HTML/CSS/JS front end
- Claude API key stays on the server (`.env`), never reaches the browser
- Only signed-in agents can request drafts (signed HttpOnly cookie), 10 drafts/min per agent
- Structured output (`covered`, `reply`, `policy_quotes`, `note_for_agent`) validated with Zod
- If the policy doesn't cover the question, the draft says a teammate will check, instead of guessing
- Quotes are checked against the policy and highlighted next to the draft
- The policy is prompt-cached, so repeated drafts are cheaper

## Run

```bash
npm install
cp .env.example .env   # add your ANTHROPIC_API_KEY
npm start              # http://localhost:3000, password from AGENT_PASSWORD
```

Sample data lives in `data/refund-policy.md` and `data/tickets.json`.
