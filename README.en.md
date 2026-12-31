<p align="center">
  <b>English</b> · <a href="./README.md">简体中文</a>
</p>

<h1 align="center">Zuoyi Youyou · AI Hunter</h1>

<p align="center">
  An AI-native talent management system for headhunting teams — clients, projects, candidate pool, recommendation reports, interviews, offers and onboarding in one place.
</p>

<p align="center">
  <a href="./LICENSE"><img alt="License AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-4B67B4?style=flat-square"></a>
  <a href="./NOTICE.md"><img alt="Dual License" src="https://img.shields.io/badge/license-AGPL--3.0%20%7C%20Commercial-4B67B4?style=flat-square"></a>
  <img alt="Version" src="https://img.shields.io/badge/version-0.8.97.0-4B67B4?style=flat-square">
  <img alt="MCP tools" src="https://img.shields.io/badge/MCP-20%20tools-4B67B4?style=flat-square">
  <img alt="macOS local" src="https://img.shields.io/badge/macOS-11%2B%20arm64-4B67B4?style=flat-square">
  <a href="https://nextjs.org"><img alt="Next.js 15" src="https://img.shields.io/badge/Next.js-15-000?style=flat-square&logo=nextdotjs"></a>
</p>

<p align="center">
  <b>If this project helps you, a Star is appreciated</b> · <a href="https://github.com/zuoyiyouyou/ai-hunter-mvp/issues/new?template=bug.yml">Report a problem</a>
</p>

<p align="center">
  <img src="./docs/assets/demo.gif" alt="Demo: candidate hover preview and new recommendation report" width="90%">
</p>

<p align="center">
  <img src="./docs/assets/screenshot-home.png" alt="AI Hunter dashboard" width="90%">
</p>

> **This project processes personal data of candidates (name, phone, email, resume). Deployers are responsible for their own privacy compliance.** See [SECURITY.md](./SECURITY.md).

## What it is

One pipeline for the whole desk: **Client → Project → Candidate pool → Recommendation → Interview → Offer → Onboarding**.

Five roles: Consultant, Leader, Boss, Finance, Admin.

## Highlights

- **Resume processing**: drag PDF / Word resumes, parse into 30 structured fields, batch import up to 20, dedup by name+phone / name+company / experience section, three-level resume redaction
- **AI tools**: JD parsing, AI recommendation reports (7 sections + match score + interview stage + offer probability), 5-dimension scoring, duplicate check, offer advisor, interview scheduling, post-hire planning, Feishu calendar
- **Pipeline & CRM**: clients, projects, candidate stages + outcomes, communication logs bound to projects/stages, interview records, offer management, onboarding write-back and probation tracking
- **Finance & contracts**: invoices (request → approve → issue → paid), invoice-offer links, pay-step allocations, contract expiry reminders
- **Multi-role dashboards**: consultant workbench, leader pipeline & weekly report, boss business overview, finance invoice approval, admin model & audit
- **AI assistant & extension**: Xiaoyou assistant, browser extension for resume pages on Liepin/Maimai, optional Feishu notifications / calendar
- **MCP**: 20 tools (12 read + 8 write) over MCP Streamable HTTP; any compatible AI client can drive the system
- **Local macOS app**: DMG install, no Node/Docker/database required, data stays in `~/.ai-hunter`

<p align="center">
  <img src="./docs/assets/screenshot-login.png" alt="Login" width="46%">
  <img src="./docs/assets/screenshot-home.png" alt="Dashboard" width="46%">
</p>

## Download (macOS local app)

Download the latest DMG from [GitHub Releases](https://github.com/zuoyiyouyou/ai-hunter-mvp/releases/latest).

- macOS 11+, Apple Silicon (arm64); Intel needs a separate x64 build
- App is not notarized yet: first open via right-click → Open, or run `xattr -dr com.apple.quarantine "/Applications/AI Hunter.app"`
- Data directory: `~/.ai-hunter/`
- Docs: [docs/macos-local-install.md](./docs/macos-local-install.md)

## Run from source

Requirements: Node.js 22+, pnpm 9+.

```bash
pnpm install
cp .env.example .env
pnpm prisma db push
node scripts/init-db.mjs   # initialize database and create the admin account (the generated password is printed)
pnpm dev          # http://localhost:3000
```

Use `.env` (not `.env.local`): Prisma CLI only reads `.env`.

## MCP

Endpoint: `<your-domain>/api/mcp` (or `http://127.0.0.1:3000/api/mcp` for the local app). Auth: admin session cookie.
See [docs/mcp-client-setup.md](./docs/mcp-client-setup.md).

## Tech stack

Next.js 15 (App Router) + React 19 + TypeScript · Prisma (SQLite default / PostgreSQL) · OpenAI-compatible LLM endpoint with multi-key failover · Chrome/Edge MV3 extension · MCP Streamable HTTP · macOS app + DMG.

## Docs

- [MCP setup](./docs/mcp-client-setup.md)
- [macOS local install](./docs/macos-local-install.md)
- [Architecture](./docs/architecture.md)
- [Contributing](./CONTRIBUTING.md) · [Security](./SECURITY.md) · [Third-party notices](./THIRD_PARTY_NOTICES.md)

## Privacy

This system handles candidate personal data. Deployers must comply with applicable privacy laws (PIPL / GDPR). Do not import real resumes into public demo instances. Unrelated personal attributes (marital status, ethnicity, religion, etc.) are not collected.

## License

Dual license — see [NOTICE.md](./NOTICE.md):

- **AGPL-3.0** for personal / internal use and open-source derivatives (free)
- **Commercial license** for closed-source commercial distribution / white-label use (paid, contact via Issues)

<p align="center"><sub>AI Hunter is an independent open-source project, not affiliated with any model provider or recruiting platform.</sub></p>
