# VaultX

<div align="center">

![VaultX header](https://capsule-render.vercel.app/api?type=waving&height=230&section=header&text=VaultX&fontSize=70&fontColor=ffffff&animation=twinkling&desc=Your%20Keys,%20Your%20Crypto%20%E2%80%A2%20Multi-Chain%20Web3%20Wallet&descAlignY=72&color=gradient&customColorList=10)

[![LIVE DEMO](https://img.shields.io/badge/🚀_LIVE_DEMO-vaultx--mu.vercel.app-8B5CF6?style=for-the-badge&logo=vercel&logoColor=white)](https://vaultx-mu.vercel.app)

[![Next.js](https://img.shields.io/badge/Next.js-16-black?style=for-the-badge&logo=next.js)](https://nextjs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Web3](https://img.shields.io/badge/Web3-ethers.js%20v6-8B5CF6?style=for-the-badge)](https://docs.ethers.org)
[![Vercel](https://img.shields.io/badge/Vercel-Deployed-black?style=for-the-badge&logo=vercel)](https://vercel.com)
[![Tailwind](https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?style=for-the-badge&logo=tailwind-css&logoColor=white)](https://tailwindcss.com)

**A testnet-only Web3 wallet learning project for creating, importing, exploring, and sending assets across three EVM test networks.**

</div>

> ## ⚠️ TESTNET ONLY
> **Never use real funds · Never share Secret Phrase / Private Key · This is a learning project**

VaultX is a portfolio project focused on safe wallet UX, encrypted browser storage, server-side RPC routing, multi-chain switching, live market data, and verifiable testnet transactions. It is not a production wallet or a replacement for audited wallet software.

## 🚀 Live Demo

Try the deployed application at **[vaultx-mu.vercel.app](https://vaultx-mu.vercel.app)**. **Try Demo View** opens a safe read-only Demo Dashboard with sample `0.8756 POL`; it does not create a wallet, store secrets, sign transactions, or send funds. The demo still exposes the AI card, plan validation, history, risk score, and public portfolio card so the product flow can be reviewed safely.

## ✅ Tested Live — 3/3 PASS

- **Landing → Demo Dashboard:** sample Polygon Amoy balance renders as **POL**, never ETH.
- **AI Assistant + History:** safe sample prompts render plain text and persist demo history in LocalStorage.
- **Plan → Approve:** validation, Risk Score, caution state, and approval UI render; real execution is intentionally disabled in Demo Mode.

## ✨ Features

- 🆕 **Create wallet** with an ethers.js HD wallet and 12-word mnemonic flow.
- 📥 **Import wallet** from a mnemonic phrase or private key.
- 🔐 **Encrypted local vault** using a password-protected browser keystore.
- ⛓️ **Multi-chain switching** across Polygon Amoy, Ethereum Sepolia, and Base Sepolia.
- 💰 **Live balances and prices** with Binance REST/WebSocket market data.
- 💸 **Testnet transactions** with recipient validation, balance/error states, and explorer links.
- 📜 **Recent activity** through Routescan, Blockscout, and the server-side activity fallback.
- 🧪 **Faucet guidance** when a selected testnet balance is empty.
- 👀 **Read-only Demo Dashboard** for recruiters and visitors who want to understand the dashboard without creating a wallet.
- 📘 **OpenAPI contract** and generated TypeScript client for the RPC/activity API surface.

## 🖼️ Screenshots

| Demo Dashboard | AI Assistant |
|---|---|
| ![VaultX Demo Dashboard](frontend/public/screenshots/dashboard.png) | ![VaultX AI Assistant](frontend/public/screenshots/ai-assistant.png) |
| *Demo Dashboard with 0.8756 POL and public portfolio card* | *AI Assistant with plain-text reply and source badge* |

| Plan → Approve | AI History + Risk Score |
|---|---|
| ![VaultX Plan Approve](frontend/public/screenshots/plan-approve.png) | ![VaultX AI History and Risk](frontend/public/screenshots/history-risk.png) |
| *Validated sample plan with disabled demo execution* | *Persisted plan history and Risk Score 40/100 caution* |

## 🏗️ Architecture

```mermaid
flowchart LR
    U[User] --> N[Next.js App Router]
    N --> W[Wallet<br/>Encrypted Keystore]
    W --> R[RPC Proxy<br/>/api/rpc]
    R --> A[Polygon Amoy]
    R --> S[Ethereum Sepolia]
    R --> B[Base Sepolia]
    A --> P[Polygonscan Proof]
    W -. activity .-> H[Activity APIs]
    N -. live prices .-> X[Binance WebSocket]
```

The client calls the server route with a selected network ID. The RPC route resolves the configured Infura endpoint server-side, so the provider project ID is not shipped as a browser-side credential. Transaction signing still happens through the local ethers wallet, while the resulting hash can be checked on the relevant explorer.

## 🛠️ Tech Stack

| Layer | Technology | Role |
|---|---|---|
| Framework | Next.js 16 App Router | Pages, client UI, and API routes |
| Language | TypeScript | Typed UI, API contracts, and wallet flows |
| Web3 | ethers.js v6 | HD wallet creation, import, signing, balances, and formatting |
| Styling | Tailwind CSS 4 | Responsive carbon/glassmorphism interface |
| RPC | Infura through `/api/rpc` | Server-side JSON-RPC proxy for the three testnets |
| Activity | Routescan, Blockscout, server fallback | Recent transaction history |
| Prices | Binance REST + WebSocket | Live POL/ETH market price display |
| Contract | OpenAPI 3.0 + generated client | Documented RPC and activity calls |
| Deployment | Vercel | Public demo hosting |

## ▶️ How to Run

```bash
git clone https://github.com/AbbasFullstack/vaultx.git
cd vaultx/frontend
npm install
cp .env.example .env.local
# Add provider values to .env.local
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). For a production check:

```bash
npm run build
```

Keep provider credentials in `.env.local` or Vercel Environment Variables. Never commit `.env.local`, API keys, private keys, or seed phrases.

## 🚰 Testnet Faucet Links

- [Polygon Amoy Faucet](https://faucet.polygon.technology)
- [Ethereum Sepolia Faucet](https://cloud.google.com/application/web3/faucet/ethereum/sepolia)
- [Base Sepolia Faucet](https://www.coinbase.com/faucets/base-sepolia-faucet)

Only use test tokens with wallets created specifically for experimentation. Never paste a production wallet phrase into a demo or learning project.

## 🧠 What I Learned

- **Encrypted Keystore in the browser:** wallet material can be stored locally as a password-encrypted ethers keystore rather than as an unencrypted browser value.
- **Server-side RPC proxy to hide keys:** the browser calls `/api/rpc`, while Infura provider configuration stays on the server side.
- **Multi-chain switching:** one dashboard can route balance, activity, and transaction requests across Amoy, Sepolia, and Base Sepolia without changing the wallet UX.
- **WebSocket live prices:** Binance mini-ticker updates keep the market-price display responsive while the REST request provides an initial value.
- **Transaction proof through Polygonscan:** `0.1 POL` was sent from one test wallet to another and the resulting transaction was verified on-chain through Polygonscan.

## 📘 OpenAPI Contract

VaultX ke server-side API proxy contract ko OpenAPI 3.0 specification mein document kiya gaya hai:

- **Specification:** [`docs/openapi/vaultx-openapi.yaml`](docs/openapi/vaultx-openapi.yaml)
- **Covered endpoints:** `POST /api/rpc` aur `GET /api/activity`
- **Generated client:** [`frontend/lib/generated/vaultx-api-client.ts`](frontend/lib/generated/vaultx-api-client.ts)
- **OpenAPI Forge workflow:** spec ko OpenAPI Forge mein upload karein, validate karein, API documentation aur mock responses review karein, phir TypeScript client SDK generate karein.

VaultX dashboard ke RPC aur server-side activity fallback calls generated client methods (`proxyJsonRpcRequest` aur `getWalletActivity`) use karte hain. Jab specification change ho, client file ko OpenAPI Forge se regenerate karke update karein.

> Provider credentials specification mein intentionally included nahi hain. Document sirf request/response contract aur safe example values describe karta hai.

## 📁 Project Structure

```text
vaultx/
├── docs/
│   └── openapi/
│       └── vaultx-openapi.yaml      # API contract for OpenAPI Forge
└── frontend/
    ├── app/
    │   ├── api/
    │   │   ├── rpc/route.ts         # RPC proxy (3 testnet networks)
    │   │   └── activity/route.ts    # Activity-history fallback
    │   ├── create/page.tsx          # Wallet creation + mnemonic
    │   ├── import/page.tsx          # Import phrase/key
    │   ├── dashboard/page.tsx       # Testnet balances + send + activity
    │   └── page.tsx                 # Landing + unlock + Demo View
    ├── lib/
    │   ├── generated/
    │   │   └── vaultx-api-client.ts # Generated OpenAPI client
    │   └── wallet.ts                # Local keystore helpers
    └── public/screenshots/           # Real project screenshots
```

## ⚠️ Security Warning

VaultX is a **learning project** and is intentionally limited to testnet networks. Keys are handled through a password-encrypted local keystore, but browser storage and experimental code should never be treated as a production custody solution. **Never use real funds, never reuse a production seed phrase, and never share a Secret Phrase or Private Key.**

If provider credentials were ever committed or shared, revoke/rotate them in the relevant provider dashboards, replace them in Vercel Environment Variables, and redeploy before treating the project as publicly safe.

## 👨‍💻 About the Developer

<div align="center">

<img src="https://github.com/AbbasFullstack.png" width="120" height="120" alt="Abbas Hussain"/>

### **Abbas Hussain**
*Full-Stack & Web3 Developer*

[![GitHub](https://img.shields.io/badge/GitHub-AbbasFullstack-181717?style=for-the-badge&logo=github&logoColor=white)](https://github.com/AbbasFullstack)
[![Portfolio](https://img.shields.io/badge/Portfolio-Live_Projects-2563EB?style=for-the-badge&logo=vercel&logoColor=white)](https://abbas-portfolio-beta.vercel.app)
[![LinkedIn](https://img.shields.io/badge/LinkedIn-Abbas_Hussain-0A66C2?style=for-the-badge&logo=linkedin&logoColor=white)](https://www.linkedin.com/in/abbas-hussain-56a61338b/)

> 🎯 Self-taught full-stack developer building public learning projects across Web3, APIs, and developer tooling.
> ⛓️ Next.js • TypeScript • ethers.js • Supabase • WebSocket APIs

### 📊 Development Activity

![Contribution Graph](https://ghchart.rshah.org/8B5CF6/AbbasFullstack)

</div>

## 📄 License

<div align="center">

[![MIT License](https://img.shields.io/badge/License-MIT-yellow?style=for-the-badge)](#)

**Built by Abbas Hussain**

## 📌 Status and Final Commit

VaultX Demo Mode and README are finalized for portfolio review. The final change is committed as **`Finalize VaultX README with screenshots and fix Demo Mode`**. Wallet creation, import, keystore, RPC proxy, chain routing, and AI safety logic remain protected; only the demo entry flow and documentation/screenshots were changed.

⭐ *Star this repo if you find it helpful!*

</div>

![Footer](https://capsule-render.vercel.app/api?type=wave&height=110&section=footer&color=gradient&customColorList=10)
