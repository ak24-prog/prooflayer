import express from "express";
import helmet from "helmet";
import cors from "cors";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import "dotenv/config";

const required = ["ADMIN_EMAIL", "ADMIN_PASSWORD_HASH", "JWT_SECRET", "FRONTEND_ORIGIN"];
for (const key of required) {
  if (!process.env[key]) throw new Error(`Missing required environment variable: ${key}`);
}
if (process.env.JWT_SECRET.length < 32) throw new Error("JWT_SECRET must be at least 32 characters.");

const app = express();
const port = Number(process.env.PORT || 4000);
const frontendOrigin = process.env.FRONTEND_ORIGIN;
const dbPath = resolve(process.env.DB_PATH || "./data/prooflayer.sqlite");
mkdirSync(dirname(dbPath), { recursive: true });
const db = new Database(dbPath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT 'Web', status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS test_cases (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL, steps TEXT NOT NULL DEFAULT '', expected_result TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'medium', status TEXT NOT NULL DEFAULT 'not_run',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bugs (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', severity TEXT NOT NULL DEFAULT 'medium',
  status TEXT NOT NULL DEFAULT 'open', steps_to_reproduce TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS test_runs (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL, environment TEXT NOT NULL DEFAULT '', result TEXT NOT NULL DEFAULT 'in_progress',
  notes TEXT NOT NULL DEFAULT '', executed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cases_project ON test_cases(project_id);
CREATE INDEX IF NOT EXISTS idx_bugs_project ON bugs(project_id);
CREATE INDEX IF NOT EXISTS idx_runs_project ON test_runs(project_id);
`);

app.disable("x-powered-by");
app.use(helmet());
app.use(cors({
  origin(origin, callback) {
    if (!origin || origin === frontendOrigin) return callback(null, true);
    return callback(new Error("Origin not allowed by ProofLayer API."));
  },
  methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"]
}));
app.use(express.json({ limit: "1mb" }));

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: "draft-7", legacyHeaders: false });
const now = () => new Date().toISOString();
const clean = (v, max = 5000) => typeof v === "string" ? v.trim().slice(0, max) : "";
const fail = (res, status, message) => res.status(status).json({ error: message });
const validEnum = (value, allowed, fallback) => allowed.includes(value) ? value : fallback;

function authenticate(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return fail(res, 401, "Sign in to access your private workspace.");
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET, { issuer: "prooflayer-api", audience: "prooflayer-private-app" });
    if (payload.sub !== process.env.ADMIN_EMAIL.toLowerCase()) return fail(res, 401, "Invalid session.");
    req.user = payload;
    next();
  } catch {
    return fail(res, 401, "Your session has expired. Please sign in again.");
  }
}

app.get("/api/health", (_req, res) => res.json({ ok: true, service: "ProofLayer API", version: "1.0.0" }));
app.post("/api/auth/login", loginLimiter, async (req, res) => {
  const email = clean(req.body?.email, 254).toLowerCase();
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!email || !password || email !== process.env.ADMIN_EMAIL.toLowerCase()) return fail(res, 401, "Email or password is incorrect.");
  const match = await bcrypt.compare(password, process.env.ADMIN_PASSWORD_HASH);
  if (!match) return fail(res, 401, "Email or password is incorrect.");
  const token = jwt.sign({ sub: email, role: "owner" }, process.env.JWT_SECRET, { expiresIn: "8h", issuer: "prooflayer-api", audience: "prooflayer-private-app" });
  res.json({ token, tokenType: "Bearer", expiresIn: 28800, user: { email, role: "owner" } });
});
app.use("/api", authenticate);
app.get("/api/auth/me", (req, res) => res.json({ user: { email: req.user.sub, role: "owner" } }));

// Projects
app.get("/api/projects", (_req, res) => res.json(db.prepare("SELECT * FROM projects ORDER BY updated_at DESC").all()));
app.post("/api/projects", (req, res) => {
  const name = clean(req.body?.name, 120);
  if (!name) return fail(res, 400, "Project name is required.");
  const timestamp = now(), id = randomUUID();
  db.prepare("INSERT INTO projects (id,name,description,platform,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)")
    .run(id, name, clean(req.body.description, 2000), validEnum(req.body.platform, ["Web","Mobile","Game","API","Web3"], "Web"), "active", timestamp, timestamp);
  res.status(201).json(db.prepare("SELECT * FROM projects WHERE id=?").get(id));
});
app.patch("/api/projects/:id", (req, res) => {
  const old = db.prepare("SELECT * FROM projects WHERE id=?").get(req.params.id);
  if (!old) return fail(res, 404, "Project not found.");
  const name = req.body.name === undefined ? old.name : clean(req.body.name, 120);
  if (!name) return fail(res, 400, "Project name cannot be empty.");
  db.prepare("UPDATE projects SET name=?,description=?,platform=?,status=?,updated_at=? WHERE id=?")
    .run(name, req.body.description === undefined ? old.description : clean(req.body.description, 2000),
      validEnum(req.body.platform, ["Web","Mobile","Game","API","Web3"], old.platform),
      validEnum(req.body.status, ["active","archived"], old.status), now(), old.id);
  res.json(db.prepare("SELECT * FROM projects WHERE id=?").get(old.id));
});
app.delete("/api/projects/:id", (req, res) => {
  const result = db.prepare("DELETE FROM projects WHERE id=?").run(req.params.id);
  if (!result.changes) return fail(res, 404, "Project not found.");
  res.status(204).end();
});

// Test cases
app.get("/api/projects/:id/test-cases", (req, res) => {
  if (!db.prepare("SELECT id FROM projects WHERE id=?").get(req.params.id)) return fail(res, 404, "Project not found.");
  res.json(db.prepare("SELECT * FROM test_cases WHERE project_id=? ORDER BY created_at DESC").all(req.params.id));
});
app.post("/api/projects/:id/test-cases", (req, res) => {
  if (!db.prepare("SELECT id FROM projects WHERE id=?").get(req.params.id)) return fail(res, 404, "Project not found.");
  const title = clean(req.body?.title, 180);
  if (!title) return fail(res, 400, "Test case title is required.");
  const id = randomUUID(), timestamp = now();
  db.prepare("INSERT INTO test_cases (id,project_id,title,steps,expected_result,priority,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(id, req.params.id, title, clean(req.body.steps), clean(req.body.expectedResult), validEnum(req.body.priority, ["low","medium","high","critical"], "medium"), "not_run", timestamp, timestamp);
  res.status(201).json(db.prepare("SELECT * FROM test_cases WHERE id=?").get(id));
});
app.patch("/api/test-cases/:id", (req, res) => {
  const old = db.prepare("SELECT * FROM test_cases WHERE id=?").get(req.params.id);
  if (!old) return fail(res, 404, "Test case not found.");
  db.prepare("UPDATE test_cases SET title=?,steps=?,expected_result=?,priority=?,status=?,updated_at=? WHERE id=?")
    .run(req.body.title === undefined ? old.title : clean(req.body.title, 180),
      req.body.steps === undefined ? old.steps : clean(req.body.steps),
      req.body.expectedResult === undefined ? old.expected_result : clean(req.body.expectedResult),
      validEnum(req.body.priority, ["low","medium","high","critical"], old.priority),
      validEnum(req.body.status, ["not_run","passed","failed","blocked"], old.status), now(), old.id);
  res.json(db.prepare("SELECT * FROM test_cases WHERE id=?").get(old.id));
});
app.delete("/api/test-cases/:id", (req, res) => {
  const result = db.prepare("DELETE FROM test_cases WHERE id=?").run(req.params.id);
  if (!result.changes) return fail(res, 404, "Test case not found.");
  res.status(204).end();
});

// Bugs
app.get("/api/projects/:id/bugs", (req, res) => {
  if (!db.prepare("SELECT id FROM projects WHERE id=?").get(req.params.id)) return fail(res, 404, "Project not found.");
  res.json(db.prepare("SELECT * FROM bugs WHERE project_id=? ORDER BY created_at DESC").all(req.params.id));
});
app.post("/api/projects/:id/bugs", (req, res) => {
  if (!db.prepare("SELECT id FROM projects WHERE id=?").get(req.params.id)) return fail(res, 404, "Project not found.");
  const title = clean(req.body?.title, 180);
  if (!title) return fail(res, 400, "Bug title is required.");
  const id = randomUUID(), timestamp = now();
  db.prepare("INSERT INTO bugs (id,project_id,title,description,severity,status,steps_to_reproduce,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(id, req.params.id, title, clean(req.body.description), validEnum(req.body.severity, ["low","medium","high","critical"], "medium"), "open", clean(req.body.stepsToReproduce), timestamp, timestamp);
  res.status(201).json(db.prepare("SELECT * FROM bugs WHERE id=?").get(id));
});
app.patch("/api/bugs/:id", (req, res) => {
  const old = db.prepare("SELECT * FROM bugs WHERE id=?").get(req.params.id);
  if (!old) return fail(res, 404, "Bug not found.");
  db.prepare("UPDATE bugs SET title=?,description=?,severity=?,status=?,steps_to_reproduce=?,updated_at=? WHERE id=?")
    .run(req.body.title === undefined ? old.title : clean(req.body.title, 180),
      req.body.description === undefined ? old.description : clean(req.body.description),
      validEnum(req.body.severity, ["low","medium","high","critical"], old.severity),
      validEnum(req.body.status, ["open","in_progress","resolved","closed"], old.status),
      req.body.stepsToReproduce === undefined ? old.steps_to_reproduce : clean(req.body.stepsToReproduce), now(), old.id);
  res.json(db.prepare("SELECT * FROM bugs WHERE id=?").get(old.id));
});
app.delete("/api/bugs/:id", (req, res) => {
  const result = db.prepare("DELETE FROM bugs WHERE id=?").run(req.params.id);
  if (!result.changes) return fail(res, 404, "Bug not found.");
  res.status(204).end();
});

// Test runs
app.get("/api/projects/:id/runs", (req, res) => {
  if (!db.prepare("SELECT id FROM projects WHERE id=?").get(req.params.id)) return fail(res, 404, "Project not found.");
  res.json(db.prepare("SELECT * FROM test_runs WHERE project_id=? ORDER BY executed_at DESC").all(req.params.id));
});
app.post("/api/projects/:id/runs", (req, res) => {
  if (!db.prepare("SELECT id FROM projects WHERE id=?").get(req.params.id)) return fail(res, 404, "Project not found.");
  const name = clean(req.body?.name, 180);
  if (!name) return fail(res, 400, "Test run name is required.");
  const id = randomUUID();
  db.prepare("INSERT INTO test_runs (id,project_id,name,environment,result,notes,executed_at) VALUES (?,?,?,?,?,?,?)")
    .run(id, req.params.id, name, clean(req.body.environment, 120), validEnum(req.body.result, ["in_progress","passed","failed","blocked"], "in_progress"), clean(req.body.notes), now());
  res.status(201).json(db.prepare("SELECT * FROM test_runs WHERE id=?").get(id));
});

app.use((err, _req, res, _next) => {
  if (err.message?.includes("Origin not allowed")) return fail(res, 403, "This website is not allowed to call the ProofLayer API.");
  console.error(err);
  return fail(res, 500, "Unexpected server error.");
});
app.listen(port, "0.0.0.0", () => console.log(`ProofLayer API listening on port ${port}`));
