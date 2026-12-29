# AI Voice Interviewer

Real-time voice-driven AI job interviewer powered by **Gemini Live API**, **React 19**, **Bun**, **Express**, and **PostgreSQL (Prisma)**.

Built with Gemini Live native audio, structured 4-stage interviewing, optional Job Description tailoring, and strict PDF-backed company Q&A (RAG) — no OpenAI or Deepgram keys required.

## Features

- **Real-time Voice Interview (Gemini Live):** Native bidirectional PCM audio streaming (`16kHz` mic in, `24kHz` voice out) with live captions, barge-in interruption handling, and English-only transcription sanitization (`en-IN` browser `SpeechRecognition` with Gemini fallback).
- **No GitHub URL Required:** Start immediately with optional **Name**, **Target Role**, **Company Info**, and **Job Description (JD)**.
- **4-Stage Structured Flow:**
  1. **Introduction** — Background, passions, and motivation.
  2. **Technical / JD Fit** — Standard technical questions, or **1–2 tailored questions** based on a pasted Job Description.
  3. **Significant Challenge** — Behavioral problem-solving walkthrough.
  4. **Company Q&A (PDF RAG)** — Answers company questions strictly from `apps/backend/data/company_info.pdf` (parsed via `unpdf`), or custom company info pasted in the form. Out-of-scope questions default to: *"I have no details on that; this will be answered in further discussion with the HR team."*
- **Automatic Answer Recording & Auto-End:** Uses Gemini Live tool calling (`record_answer`, `search_company_info`, `end_interview`) plus a closing-phrase safety check to automatically end the call after the farewell audio finishes playing.
- **Instant Evaluation:** Scores the interview out of 10 with structured feedback, recorded stage answers, and full chronological transcript.

## Tech Stack

- **Runtime & Monorepo:** Bun + Turborepo
- **Frontend:** React 19, Tailwind CSS v4, Lucide icons, Web Audio API
- **Backend:** Express 5, `ws` WebSocket proxy, `@google/genai`, `unpdf`, Prisma 7, PostgreSQL

## Getting Started

### 1. Install dependencies
```bash
# On Windows, --linker=hoisted avoids path-length issues with @deepgram/sdk
bun install --linker=hoisted
```

### 2. Configure environment variables
Copy `apps/backend/.env.example` to `apps/backend/.env` and fill in:
```env
DATABASE_URL="postgresql://user:password@host:5432/dbname"
GEMINI_API_KEY="your-gemini-api-key"
```

### 3. Generate Prisma client & run migrations
```bash
cd apps/backend
bunx prisma generate
bunx prisma migrate deploy
```

### 4. Run locally
In two terminals:
```bash
# Backend (http://localhost:3001 + ws://localhost:3001/ws/interview)
cd apps/backend
bun run index.ts

# Frontend (http://localhost:3000)
cd apps/frontend
bun run dev
```

*(Recommended: Chrome or Edge for best `en-IN` Web Speech API transcription.)*

## Customizing the Company Knowledge PDF

Replace `apps/backend/data/company_info.pdf` with your own PDF — the backend watches the file modification time and reloads it automatically without a restart.

## Optional Environment Overrides

| Variable | Default | Description |
| --- | --- | --- |
| `GEMINI_LIVE_MODEL` | `gemini-2.5-flash-native-audio-latest` | Live audio model |
| `GEMINI_LIVE_VOICE` | `Aoede` | Prebuilt Gemini voice |
| `GEMINI_LIVE_LANGUAGE` | `en-US` | Speech language code |
| `GEMINI_RESULT_MODEL` | `gemini-2.5-flash` | Preferred post-interview evaluator |
| `COMPANY_INFO_PDF_PATH` | `./data/company_info.pdf` | Path to company knowledge PDF |
