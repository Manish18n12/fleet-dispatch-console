# Progress

**Now:** skeleton done on `phase-1/skeleton`; simulator agent building `/simulator`
**Next:** GPS ingest WebSocket, location history, live map
**Blocked by:** nothing

| When | What works now | Proof (command or file) |
|---|---|---|
| Tue 22 Dec 23:50 | `CONTRACTS.md` reviewed and fixed; `DECISIONS.md` started | `CONTRACTS.md`, `DECISIONS.md` |
| Tue 22 Dec 23:56 | `docker compose up` starts db (5433), backend, web; schema + 4 zones + 50 drivers seeded; `/health` reads the DB (503 when DB is down) | `docker compose ps`; `curl localhost:8000/health`; `backend/tests/test_skeleton.py` 2 passed |
