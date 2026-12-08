import { NextResponse } from 'next/server';

export const runtime = 'nodejs';

const REQUEST_TIMEOUT_MS = 8_000;
const MAX_MESSAGE_LENGTH = 2_000;
const MAX_TRANSACTIONS = 8;

type AgentType = 'plan' | 'explain' | 'scam_check' | 'gas_tip';

type AgentPlan = {
  to: string;
  amount: string;
  gasEstimate: string;
  total: string;
  risk: string;
};

type AgentResponse = {
  type: AgentType;
  message: string;
  plan?: AgentPlan;
};

type AgentRequest = {
  message: string;
  address: string;
  balance: string;
  recentTransactions: unknown[];
};

function isSensitiveField(key: string) {
  return /private.?key|seed.?phrase|secret.?phrase|mnemonic|keystore/i.test(key);
}

function containsSensitiveField(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  for (const [key, nested] of Object.entries(value)) {
    if (isSensitiveField(key)) return true;
    if (containsSensitiveField(nested)) return true;
  }
  return false;
}

function cleanJsonText(value: string) {
  return value.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
}

function normalizeResponse(value: unknown): AgentResponse {
  if (!value || typeof value !== 'object') throw new Error('Invalid AI response');
  const item = value as Record<string, unknown>;
  const type: AgentType = item.type === 'plan' || item.type === 'explain' || item.type === 'scam_check' || item.type === 'gas_tip'
    ? item.type
    : 'explain';
  const message = typeof item.message === 'string' ? item.message.slice(0, 1_500) : 'AI response samajh nahi aayi. Dobara try karein.';
  const response: AgentResponse = { type, message };

  if (type === 'plan' && item.plan && typeof item.plan === 'object') {
    const plan = item.plan as Record<string, unknown>;
    response.plan = {
      to: typeof plan.to === 'string' ? plan.to : '',
      amount: typeof plan.amount === 'string' ? plan.amount : '',
      gasEstimate: typeof plan.gasEstimate === 'string' ? plan.gasEstimate : 'Unknown',
      total: typeof plan.total === 'string' ? plan.total : 'Review before sending',
      risk: typeof plan.risk === 'string' ? plan.risk : 'Review recipient carefully',
    };
  }
  return response;
}

async function fetchWithTimeout(url: string, init: RequestInit) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

function systemPrompt() {
  return `You are VaultX's testnet wallet safety assistant. Reply with JSON only.
You can explain balances and transactions, give gas tips, check recipient risk using only the supplied recent transaction history, or create a transaction PLAN.
You must NEVER send a transaction and must NEVER request or mention private keys, seed phrases, mnemonics, or keystores.
For a send request, return type "plan" and include plan.to, plan.amount, plan.gasEstimate, plan.total, and plan.risk. The user must approve separately.
Use easy Urdu + English. This is testnet only. If an address has no matching history, call it a new address and recommend sending 0.01 POL/ETH first. If it appears risky or suspicious, tell the user not to send.
Valid output shape: {"type":"plan|explain|scam_check|gas_tip","message":"...","plan":{"to":"...","amount":"...","gasEstimate":"...","total":"...","risk":"..."}}`;
}

function userPrompt(input: AgentRequest) {
  return JSON.stringify({
    userMessage: input.message,
    walletAddress: input.address,
    balance: input.balance,
    recentTransactions: input.recentTransactions,
  });
}

async function providerError(response: Response, provider: string) {
  let details = '';
  try {
    const body = await response.text();
    details = body ? `: ${body.slice(0, 800)}` : '';
  } catch {
    details = '';
  }
  return new Error(`${provider} returned ${response.status}${details}`);
}

async function callOpenAiCompatible(provider: string, baseUrl: string, apiKey: string, model: string, input: AgentRequest, extraHeaders: Record<string, string> = {}) {
  const response = await fetchWithTimeout(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}`, ...extraHeaders },
    body: JSON.stringify({
      model,
      temperature: 0.1,
      max_tokens: 500,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt() },
        { role: 'user', content: userPrompt(input) },
      ],
    }),
  });
  if (!response.ok) throw await providerError(response, provider);
  const data = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
  const text = data.choices?.[0]?.message?.content;
  if (!text) throw new Error(`${provider} returned no content`);
  return normalizeResponse(JSON.parse(cleanJsonText(text)));
}

async function callCloudflare(input: AgentRequest) {
  const apiKey = process.env.CLOUDFLARE_API_KEY;
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!apiKey || !accountId) throw new Error('Cloudflare credentials are not configured');
  const model = '@cf/openai/gpt-oss-120b';
  const response = await fetchWithTimeout(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      messages: [
        { role: 'system', content: systemPrompt() },
        { role: 'user', content: userPrompt(input) },
      ],
      temperature: 0.1,
      max_tokens: 500,
    }),
  });
  if (!response.ok) throw await providerError(response, 'Cloudflare');
  const data = await response.json() as { result?: { response?: string } };
  const text = data.result?.response;
  if (!text) throw new Error('Cloudflare returned no content');
  return normalizeResponse(JSON.parse(cleanJsonText(text)));
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as Record<string, unknown>;
    if (containsSensitiveField(body)) {
      return NextResponse.json({ error: 'Sensitive wallet material is not accepted by the AI Assistant.' }, { status: 400 });
    }

    const message = typeof body.message === 'string' ? body.message.trim() : '';
    const address = typeof body.address === 'string' ? body.address : '';
    const balance = typeof body.balance === 'string' ? body.balance : '0';
    const recentTransactions = Array.isArray(body.recentTransactions) ? body.recentTransactions.slice(0, MAX_TRANSACTIONS) : [];
    if (!message || message.length > MAX_MESSAGE_LENGTH) {
      return NextResponse.json({ error: 'Message is required and must be under 2,000 characters.' }, { status: 400 });
    }

    const input: AgentRequest = { message, address, balance, recentTransactions };
    const providers: Array<() => Promise<AgentResponse>> = [];
    if (process.env.GROQ_API_KEY) providers.push(() => callOpenAiCompatible('Groq', 'https://api.groq.com/openai/v1', process.env.GROQ_API_KEY as string, 'openai/gpt-oss-120b', input));
    if (process.env.OPENROUTER_API_KEY) providers.push(() => callOpenAiCompatible('OpenRouter', 'https://openrouter.ai/api/v1', process.env.OPENROUTER_API_KEY as string, 'nvidia/nemotron-3.5-super-vl:free', input, { 'HTTP-Referer': 'https://vaultx-mu.vercel.app', 'X-Title': 'VaultX AI Assistant' }));
    if (process.env.CLOUDFLARE_API_KEY && process.env.CLOUDFLARE_ACCOUNT_ID) providers.push(() => callCloudflare(input));

    if (providers.length === 0) {
      console.error('[VaultX AI] no provider configured; expected GROQ_API_KEY, OPENROUTER_API_KEY, or CLOUDFLARE_API_KEY + CLOUDFLARE_ACCOUNT_ID');
    }
    for (const [index, provider] of providers.entries()) {
      try {
        return NextResponse.json(await provider());
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : String(caught);
        console.error(`[VaultX AI] provider ${index + 1} failed: ${message}`);
        // Try the next configured provider. The real provider error stays in server logs.
      }
    }

    return NextResponse.json({ error: 'AI provider unavailable. Try again in a moment.' }, { status: 503 });
  } catch (caught) {
    console.error('[VaultX AI] request failed:', caught instanceof Error ? caught.message : caught);
    return NextResponse.json({ error: 'AI request could not be processed.' }, { status: 400 });
  }
}
