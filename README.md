# 🚀 Smart Business Agent

An AI-powered business advisor built on **IBM WatsonX** (Granite 4) with a full web UI.

---

## Features

- 💬 **AI Chat** — Conversational business advisor powered by IBM Granite 4
- 🏢 **Business Context** — Set your company profile for personalised advice
- 📊 **Dashboard** — Session stats and conversation history
- ⚡ **Quick Prompts** — One-click SWOT, revenue plans, market analysis, and more
- 🔄 **Session Memory** — 30-message conversation window

---

## Prerequisites

- [Node.js 18+](https://nodejs.org/en/download) — Install from https://nodejs.org

---

## Setup

### 1. Install Node.js
Download and install from https://nodejs.org/en/download (LTS recommended).
After installation, restart your terminal/PowerShell.

### 2. Install dependencies
```bash
npm install
```

### 3. Start the server
```bash
npm start
```

### 4. Open the app
Navigate to: **http://localhost:3000**

---

## Configuration

Credentials are stored in `config.js`:

| Field | Value |
|-------|-------|
| Model | `ibm/granite-4-h-small` |
| Region | `eu-de` (Frankfurt) |
| Project ID | `fb21d375-6747-4271-b546-666a600930fa` |

---

## Project Structure

```
smart-business/
├── server.js        # Express backend + WatsonX integration
├── config.js        # IBM credentials and settings
├── package.json     # Node dependencies
└── public/
    └── index.html   # Full-featured web UI
```

---

## API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| POST | `/api/session` | Create a new session |
| POST | `/api/session/:id/context` | Save business context |
| GET | `/api/session/:id/history` | Get chat history |
| DELETE | `/api/session/:id/history` | Clear chat history |
| POST | `/api/chat` | Send a message |
| GET | `/api/prompts` | Get quick prompt list |
| GET | `/api/health` | Check WatsonX connection |
