# AI-GPMS

AI-Powered Graduation Project Management System for university graduation-project workflows.

## Current implementation status

The current implementation includes five seeded roles and a default catalogue of academic departments, JWT authentication, rotating refresh sessions, password changes and reset support, audit/login records, department and user administration, academic calendars, student registration and spreadsheet import, configurable eligibility rules and history, and department-scoped project groups. The Department Head project lifecycle includes student proposal submission and approval, similarity analysis, advisor/examiner management and matching, defense scheduling, examiner assessments, and department progress reports. Student project pages support local Ollama (Llama 3.2) title generation from a project idea, problem statement, objectives, description, proposed technologies, and domain; advisor messaging; private PDF/DOCX uploads; defense-correction uploads after a revision request; and viewing schedules and examiner outcomes. Automatically approved proposals are assigned to an active advisor using the configured similarity model and current advisor workload.

Project documents are stored outside the public web root in `backend\storage\project-documents` by default. Keep that folder private and backed up as needed; `PROJECT_DOCUMENT_ROOT` can point to another private local directory. Run `npm --prefix backend run db:migrate` after updating to create the collaboration tables, staff-interest columns, and student workflow fields. Similarity scores are advisory rather than automatic originality decisions.

API rate limits are disabled when `NODE_ENV=development` to simplify local testing. Rate limits remain enabled in other environments.

## Technology and local requirements

- Node.js 22.9+ and npm.
- MySQL 8+ or XAMPP MariaDB 10.4+ (the local academic migrations and core queries are verified with MariaDB 10.4).
- Python 3.11+.
- Redis, recommended through WSL2 on Windows.
- Celery worker running in WSL2/Linux, not as a native Windows process.

All services run as local processes. Frontend and API development servers bind to `127.0.0.1` by default.

## Windows setup

1. Install Node.js, Python 3.11+, XAMPP/MySQL, and WSL2 with Ubuntu. Start MySQL in XAMPP.
2. Create the local database in phpMyAdmin or a MySQL client:

   ```sql
   CREATE DATABASE ai_powerd_gpms_db
     CHARACTER SET utf8mb4
     COLLATE utf8mb4_unicode_ci;
   ```

   Create a dedicated account when possible, and set the same password in `backend\.env`:

   ```sql
   CREATE USER 'ai_gpms_app'@'127.0.0.1' IDENTIFIED BY 'replace-with-a-unique-password';
   GRANT ALL PRIVILEGES ON `ai_powerd_gpms_db`.* TO 'ai_gpms_app'@'127.0.0.1';
   ```

   For an existing local XAMPP installation, its configured MySQL account can also be used for development.

3. From the repository root, install the JavaScript packages and create the AI virtual environment:

   ```powershell
   .\scripts\setup-windows.ps1
   ```

   To also install the large AI/ML Python dependencies:

   ```powershell
   .\scripts\setup-windows.ps1 -InstallAiDependencies
   ```

4. Edit `backend\.env`. The setup script creates it from `.env.example` only when it does not already exist. Set `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, and `DB_PASSWORD` for your local database, and replace `JWT_ACCESS_SECRET` with a random value of at least 32 bytes. Keep this file private and do not commit it.

   Generate a JWT secret in PowerShell:

   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

5. Apply migrations, role seeds, and the default academic department catalog:

   ```powershell
   npm --prefix backend run db:setup
   ```

6. Create the initial System Administrator account once. Use a unique password of 12–72 UTF-8 bytes:

   ```powershell
   $env:BOOTSTRAP_ADMIN_EMAIL = "admin@example.edu"
   $env:BOOTSTRAP_ADMIN_NAME = "System Administrator"
   $env:BOOTSTRAP_ADMIN_PASSWORD = "replace-with-a-unique-password"
   npm --prefix backend run db:bootstrap-admin
   Remove-Item Env:BOOTSTRAP_ADMIN_EMAIL, Env:BOOTSTRAP_ADMIN_NAME, Env:BOOTSTRAP_ADMIN_PASSWORD
   ```

   The command refuses to run if a System Administrator already exists.

7. Start the frontend and backend:

   ```powershell
   .\scripts\start-development.ps1
   ```

   Or run `npm run dev`. The frontend is at `http://localhost:5173`, the API at `http://localhost:3000`, and database readiness at `http://localhost:3000/ready`.

### Seed local demo users

For role-by-role UI testing only, seed the five role accounts, three named demo advisors, three additional demo students with project groups and proposals, a demo department, and (when the database has no academic year yet) a demo calendar. Among the three added proposals, one is already approved and assigned to an advisor while two await review. This command is opt-in, refuses to run in production, and only resets the documented `*.example.test` demo accounts:

```powershell
$env:DEMO_SEED_ENABLED = "true"
$env:DEMO_SEED_PASSWORD = "Choose-a-local-demo-password"
npm --prefix backend run db:seed:demo
Remove-Item Env:DEMO_SEED_ENABLED, Env:DEMO_SEED_PASSWORD
```

All sample accounts use the password supplied in `DEMO_SEED_PASSWORD` (8–72 UTF-8 bytes; development-only). The role accounts are `admin.demo@example.test`, `head.demo@example.test`, `advisor.demo@example.test`, `examiner.demo@example.test`, and `student.demo@example.test`. The named demo advisors are Dr. Hana Tesfaye, Mr. Dawit Bekele, and Dr. Mekdes Alemu; the additional student accounts are `student.abel.demo@example.test`, `student.sara.demo@example.test`, and `student.yonas.demo@example.test`. These advisor names are fictional demo identities.

The additional demo proposals are “Campus Clinic Appointment and Patient Follow-up Portal,” “Smart Irrigation Advisory for Smallholder Farms,” and “Student Services Request and Tracking Platform.” Their descriptions are seeded with the proposals. The original “Smart Campus Resource Monitoring” proposal is also seeded when the current academic year and semester are active.

## Start the AI service

The setup script creates `ai-service\.venv`. Install its dependencies if you did not use `-InstallAiDependencies`, then start FastAPI in a separate terminal:

```powershell
.\scripts\start-ai-service.ps1
```

The launcher reads only `AI_SERVICE_TOKEN` from `backend\.env` into the AI service process and does not print the token. If you have not configured one yet, generate a random token with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` and set it as `AI_SERVICE_TOKEN` in `backend\.env`. Restart the backend and AI service after changing it. Check `http://127.0.0.1:8000/health` to verify the service started.

This enables local Ollama (Llama 3.2) title generation and document summarization, plus Sentence Transformer (`all-MiniLM-L6-v2`) similarity. Set `OLLAMA_URL` (default `http://localhost:11434`) and `OLLAMA_MODEL` (default `llama3.2`), along with `AI_EMBEDDING_MODEL` (defaults to `sentence-transformers/all-MiniLM-L6-v2`). Ensure Ollama is running (`ollama serve` and `ollama pull llama3.2`). Sentence Transformer weights are downloaded once if not cached and reused across requests with a SHA-256 embedding cache. Keep `AI_SERVICE_TOKEN` configured in both processes. When it is missing, title generation and summarization report an explicit configuration error, while similarity uses the clearly labeled local TF-IDF baseline.

## Start Redis and Celery on Windows

Install Redis in WSL2 Ubuntu and start it:

```powershell
wsl -d Ubuntu
```

Then in Ubuntu:

```bash
sudo apt update
sudo apt install -y redis-server python3-venv python3-pip
sudo service redis-server start
redis-cli ping
```

`redis-cli ping` should return `PONG`. Run Celery from the project in WSL2/Linux, using a Linux virtual environment:

```bash
cd /mnt/c/Codes/AI-GPMS/ai-service
python3 -m venv .venv-wsl
source .venv-wsl/bin/activate
python -m pip install -r requirements.txt
export REDIS_URL=redis://127.0.0.1:6379/0
celery -A app.celery_app:celery_app worker --loglevel=info
```

Redis and Celery support asynchronous document summarization (`ai_gpms.document.summarize`) with automatic retries and thread fallback when Redis is unavailable, as well as the worker health check. The project similarity endpoints run synchronously with MiniLM embeddings and a SHA-256 cache.

## Linux setup

From the repository root:

```bash
bash scripts/setup-linux.sh
```

Set the database values and JWT secret in `backend/.env`, start MySQL and Redis, then run `npm --prefix backend run db:setup`, bootstrap the administrator, and run `npm run dev`. To install the Python AI dependencies during setup, use:

```bash
INSTALL_AI_DEPENDENCIES=1 bash scripts/setup-linux.sh
```

Run FastAPI with the AI virtual environment and Celery in a separate Linux terminal:

```bash
cd ai-service
source .venv/bin/activate
python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

## Environment variables

Environment examples are templates, not credential files. Backend scripts load `backend/.env`; values already supplied by the shell take precedence. `AI_SERVICE_URL` and `AI_SERVICE_TOKEN` enable the AI service; the AI service process must receive the same token as the backend. `OLLAMA_URL` (default `http://localhost:11434`), `OLLAMA_MODEL` (default `llama3.2`), and `AI_EMBEDDING_MODEL` (default `sentence-transformers/all-MiniLM-L6-v2`) configure the local language and sentence-embedding models. `REDIS_URL` is used by Celery.

### Vercel deployment

Deploy `frontend/` and `backend/` as separate Vercel projects, setting each project's Root Directory to its respective folder.

- In the frontend project, set `VITE_API_URL` to the backend deployment URL followed by `/api` (for example, `https://your-backend-project.vercel.app/api`). This is a public build-time value, not a secret.
- In the backend project, configure the database variables, `JWT_ACCESS_SECRET`, and `FRONTEND_ORIGIN` from `backend/.env.example`. Set `FRONTEND_ORIGIN` to the exact frontend origin, such as `https://your-frontend-project.vercel.app`, without a trailing slash. Add any additional permitted origins as a comma-separated list.
- Set optional `SMTP_*` variables together if email is required. Set `AI_SERVICE_URL` and `AI_SERVICE_TOKEN` only when the AI service is deployed and reachable from the backend.
- Do not configure `HOST` or `PORT` for Vercel. Vercel provides the function runtime. Generate a unique `JWT_ACCESS_SECRET` of at least 32 bytes and keep all database and service credentials in backend-only environment settings.
- Vite embeds `VITE_*` values into the browser bundle. Never put secrets in frontend environment variables. Redeploy after changing environment values.

## Useful commands

```powershell
npm run dev
npm --prefix frontend run build
npm --prefix backend test
npm --prefix backend run db:migrate
npm --prefix backend run db:seed
npm --prefix backend start
```

Run the AI service's focused tests from the activated AI-service environment:

```powershell
Set-Location ai-service
python -m unittest discover -s tests -v
```

## Existing API foundation

- `POST /api/auth/login`, `POST /api/auth/refresh`, `POST /api/auth/logout`
- `GET /api/auth/me`, `POST /api/auth/change-password`
- `POST /api/auth/password-reset/request`, `POST /api/auth/password-reset/confirm`
- `/api/users`, `/api/departments`, and `/api/roles` (role-protected)
- `/api/academics/years` and `/api/academics/semesters` for academic calendar management
- `/api/students` for department-scoped student listing and individual student records
- `/api/students/imports/preview` and `/api/students/imports/:batchId/confirm` for validated, two-step imports
- `/api/students/rules/:departmentId`, `/api/students/eligibility`, and `/api/students/eligibility/evaluate`
- `POST /api/students/register` for Department Head student account and record creation
- `/api/students/groups` and `/api/students/groups/:groupId/members`
- `POST /api/students/:userId/graduate` and `POST /api/students/groups/:groupId/graduate` to graduate individual students or all current members of a group and revoke their login access; corresponding `/reinstate` routes restore active status and login access
- `/api/projects/mine` for student proposal submission, review status, and group-leader-only editing or withdrawal of approved proposals; edits create a new version subject to similarity review, while withdrawal retains proposal history
- `/api/projects/submissions` and `/api/projects/submissions/:submissionId/review` for Head review
- `/api/projects/staff` for Department Head advisor/examiner account management; staff profiles require areas of interest, allow optional specialization, and advisor assignments have no active-group cap
- `/api/projects/groups/:groupId/advisor` for Department Head manual advisor assignment and reassignment; approved projects are automatically matched to active advisors using project relevance and advisor workload
- `/api/projects/similarity` for department-scoped project title/description comparisons
- `/api/projects/defenses` and `/api/projects/defenses/:scheduleId/examiners/assign-ai` for defense scheduling and AI-based examiner assignment
- `/api/projects/assessments` and `/api/projects/examiner/defenses/:scheduleId/assessment` for submitted examiner evaluations
- `/api/projects/reports` for department statistics and project progress
- `POST /api/v1/similarity` on the internal AI service for authenticated sentence-embedding comparisons
- `GET /health`, `GET /ready`

Student imports accept Excel workbooks up to 5 MB . The first worksheet must have `Student ID`, `Full Name`, and `Email` columns; `Program`, `Cohort`/`Batch`, `Year Level`, `GPA`, `Phone`, `Credits`, and `Department` are optional. A matching active student account must already exist for each email. Invalid rows are reported in the preview and the batch cannot be confirmed until a corrected file is uploaded.

Graduating a student marks their enrollment status as graduated, disables the account, and revokes refresh tokens. The matching reinstate action restores the pre-graduation account and academic statuses; students whose accounts were active can log in again and must sign in to create a new session. Group and project records are retained.

New student accounts must change their temporary password before using the system. Individual registration uses the initial password set by the Department Head. Excel imports generate a unique temporary password per new account and show the credentials once after confirmation; pass them privately to each student. Project title recommendations use the student's interests, application area, and tools and generate project titles only. Proposal submission immediately compares against approved project work when available. Proposals whose highest similarity score is below 50% are automatically approved; proposals at or above 50% are automatically rejected with the closest approved project and similarity percentage in the reason. Students can revise and resubmit rejected proposals. If there are no approved projects to compare against, the proposal is automatically approved.

Students can message their assigned advisor and upload PDF/DOCX project documents. After an examiner requests revisions, students can upload defense corrections; an assigned examiner reviews the correction before submitting an outcome and an individual 0–100 grade for each group member. The Department Head assigns a chairperson from the active examiner panel. Students can view the defense date, venue, chairperson, and their own grade.

The student project workspace separates group details, project title recommendations, proposal submission, advisor chat, document uploads, and defense schedule into separate pages. A suggested title can be carried into the proposal form. The system automatically selects the current group member with the highest GPA as leader and refreshes the selection when membership or student GPA changes. Only the group leader can edit an approved proposal or withdraw it. An edit creates a new proposal version and repeats similarity review; a withdrawal preserves prior versions and ends the current advisor assignment. Students and assigned advisors can view the leader and all group members.

Only the five specified login roles exist: System Administrator, Department Head, Academic Advisor, Examiner, and Student. Academic policy values remain department-configurable. The transformer model's semantic-analysis quality depends on the configured model being available; the local baseline compares lexical overlap and must not be interpreted as a plagiarism decision.
