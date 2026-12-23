# Fleet Dispatch Console: absolute rules

48-hour take-home for BuildableLabs. Submit by **Thu 24 Dec 2026, 8:00 pm IST** (hard limit 8:30 pm).
Late or incomplete means rejected. The work is judged on four things:
does it work, is it clean, can Manish explain it, and were AI tools used well.

## Read first, every session
1. `docs/brief.txt`: the assignment. **The brief always wins.**
2. `CONTRACTS.md`: tables and message shapes.
3. `PLAN.md`: design, timeline, checklist.
4. `PROGRESS.md`: what is done and what is next.

If two of these disagree, stop, tell Manish, and fix the lower one.

## Absolute rules
1. **Required before bonus.** Phase 1, then Phase 2, then Phase 3. No extras until every required checklist line passes.
2. **Never say "done" without proof.** Run it, show the command and the real output, then tick the box in `PLAN.md`.
3. **Never invent results.** Latency, driver limit and AI vs rule numbers come only from files in `docs/results/` made by real runs. If the rule beats the AI, report that.
4. **Never weaken a test to make it pass.** Fix the code.
5. **One command.** `docker compose up` from a fresh clone starts everything with seed data, even with no API key.
6. **Free tools only.** No paid service, no card.
7. **Secrets only in `.env`.** Never print, log or commit a key. Keep `.env.example` up to date.
8. **Contracts first.** Change `CONTRACTS.md` before changing a table or message, and tell Manish why.
9. **Stay simple.** Smallest design that meets the brief. No new library without a line in `DECISIONS.md`.
10. **Check current docs** for model names, library versions and APIs. Do not trust memory.

## Must be true in the code
- Assignment: the driver and order updates are in one database transaction. Both happen or neither does. The loser gets 409.
- Race test: 20 different orders, one driver, sent at the same time, exactly one 200.
- `sim_ts` is for speed checks, trail, ETA and deadlines. `sent_at` is for latency only.
- A taken-over driver's GPS comes from the browser tab, not the simulator, and is queued on the device when offline.
- Offline messages carry `(driver_id, seq)`. The server ignores repeats and applies them in order.
- Dispatcher reconnect sends `last_event_id` and gets every missed order event.
- Copilot: facts come only from tool results. Every driver or order ID in an answer must exist in that turn's tool results, or the answer is rejected.
- Same scenario and same seed give the same result.
- Text from users, voice notes and the LLM is untrusted: validate it, and use SQL parameters.

## Clean code
- Small functions, clear names, type hints in Python, TypeScript in `/web`.
- Comments say why, not what. No dead code, no leftover debug prints.
- Every error shows the user a clear message. Handle loading, empty and error states.
- Tests for assignment, offer timeout, offline order, event replay and the copilot ID check.

## Git
- Work on a branch per part (for example `phase-1/ingest-and-map`), open a pull request, then merge. Never push straight to `main`.
- Commit after every working step with a clear message. Only the lead session commits.
- Push after every commit (`git push`), always to the working branch. Never push to `main`: it changes only through a merged pull request.
- Update `PROGRESS.md` in the same commit.

## Prompts (required for submission)
Add every prompt Manish writes to `PROMPTS.md`, word for word, with the time and one line on what came out of it. Remove any key or password.

## Helper agents
- At most 3 at once. Each edits only its own folder. They never change `CONTRACTS.md`, run `docker compose` or commit.
- The lead writes the assignment logic itself and explains it to Manish line by line.
- Run `reviewer` after each phase and fix what it finds before moving on.

## Teach Manish as you build
He must be able to explain every part without help. He is relearning SQL, Git, APIs and React.
- When a part works, open the matching file in `learn/` and fill in **In our code**: the real files and lines, in very simple words, step by step. Do not change the rest of the lesson.
- Then ask him the two questions from that lesson. Do not give the answers first.
- Before a big step, say in 2 or 3 simple sentences what you will do and why.
- `learn/` is private. Never commit it.

## Time
- If one bug takes more than 30 minutes, stop, tell Manish, and give 2 options.
- **Thu 4:00 pm: feature freeze.** After that, only bug fixes, a fresh-clone check, the video and the submission.

## This laptop
Windows, PowerShell, 16 GB RAM. Our Postgres is in Docker on port **5433** because 5432 may be taken. Do not run Ollama with the stack.
