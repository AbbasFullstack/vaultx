import { NextResponse } from 'next/server';

export const runtime = 'nodejs';

const REQUEST_TIMEOUT_MS = 25_000;
const MAX_MESSAGE_LENGTH = 2_000;
const MAX_TRANSACTIONS = 8;

type AgentType = 'plan' | 'explain' | 'scam_check' | 'gas_tip' | 'info';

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
  network: string;
};

const NO_TRANSACTION_INFO = 'Konsi tx explain karun? Latest tx ka hash bhejo ya list se choose karo. Mere paas abhi koi recent tx nahi hai.';
const RECIPIENT_INFO = 'Recipient address (0x...) aur amount (POL) dono bhejo.';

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

function parseProviderJson(value: string) {
  const cleaned = cleanJsonText(value);
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
    return { type: 'info', message: cleaned };
  }
}

function infoResponse(message: string): AgentResponse {
  return { type: 'info', message };
}

function transactionHashInMessage(message: string) {
  return /\b0x[a-fA-F0-9]{64}\b/.test(message);
}

function extractPlanDetails(message: string) {
  const addressMatch = message.match(/\b0x[a-fA-F0-9]{40}\b/);
  const withoutAddress = message.replace(addressMatch?.[0] ?? '', '');
  const amountMatch = withoutAddress.match(/\b\d+(?:\.\d+)?\b/);
  return {
    address: addressMatch?.[0] ?? '',
    amount: amountMatch ? Number(amountMatch[0]) : 0,
  };
}

function isPlanRequest(message: string) {
  return /\b(send|bhej|bhejo|transfer|pay|plan)\b/i.test(message);
}

function isExplainRequest(message: string) {
  return /^(explain|explain tx|explain latest|explain latest tx)$/i.test(message.trim());
}

function normalizeResponse(value: unknown): AgentResponse {
  if (!value || typeof value !== 'object') throw new Error('Invalid AI response');
  const item = value as Record<string, unknown>;
  const type: AgentType = item.type === 'plan' || item.type === 'explain' || item.type === 'scam_check' || item.type === 'gas_tip' || item.type === 'info'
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
For a send request, return type "plan" only when the user message contains a valid 0x address with exactly 40 hexadecimal characters after 0x and a numeric amount greater than zero. Otherwise return type "info" with: "Recipient address (0x...) aur amount (POL) dono bhejo."
The user must approve a plan separately. Never send a transaction automatically.
Use easy Urdu + English with a little Chinese-style directness. This is testnet only. On Polygon Amoy, always call the currency POL, never ETH. If the user says ETH on Amoy, correct them: "Amoy pe POL hota hai, ETH nahi." On Ethereum Sepolia or Base Sepolia, the currency is ETH.
If the user asks only "explain", "explain tx", "explain latest", or "explain latest tx", do not guess or invent a transaction. Ask for a transaction hash or selection from the recent list.
If an address has no matching history, call it a new address and recommend sending 0.01 POL first. If it appears risky or suspicious, tell the user not to send.
Valid output shape: {"type":"plan|explain|scam_check|gas_tip|info","message":"...","plan":{"to":"...","amount":"...","gasEstimate":"...","total":"...","risk":"..."}}`;
}

function userPrompt(input: AgentRequest) {
  return JSON.stringify({
    userMessage: input.message,
    walletAddress: input.address,
    balance: input.balance,
    recentTransactions: input.recentTransactions,
    network: input.network,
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

async function callOpenAiCompatible(provider: string, baseUrl: string, apiKey: string | undefined, model: string, input: AgentRequest, extraHeaders: Record<string, string> = {}) {
  if (!apiKey) throw new Error(`${provider} API key is not configured`);
  const response = await fetchWithTimeout(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}`, ...extraHeaders },
    body: JSON.stringify({
      model,
      temperature: 0.1,
      max_tokens: 500,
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
  return normalizeResponse(parseProviderJson(text));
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
    const network = typeof body.network === 'string' ? body.network : '';
    const recentTransactions = Array.isArray(body.recentTransactions) ? body.recentTransactions.slice(0, MAX_TRANSACTIONS) : [];
    if (!message || message.length > MAX_MESSAGE_LENGTH) {
      return NextResponse.json({ error: 'Message is required and must be under 2,000 characters.' }, { status: 400 });
    }

    if (isExplainRequest(message) && (recentTransactions.length === 0 || !transactionHashInMessage(message))) {
      return NextResponse.json(infoResponse(NO_TRANSACTION_INFO));
    }

    const planDetails = extractPlanDetails(message);
    if (isPlanRequest(message) && (!planDetails.address || planDetails.amount <= 0)) {
      return NextResponse.json(infoResponse(RECIPIENT_INFO));
    }

    const input: AgentRequest = { message, address, balance, recentTransactions, network };
    const providers: Array<{ name: string; call: () => Promise<AgentResponse> }> = [
      { name: 'Groq', call: () => callOpenAiCompatible('Groq', 'https://api.groq.com/openai/v1', process.env.GROQ_API_KEY, 'openai/gpt-oss-120b', input) },
      { name: 'OpenRouter', call: () => callOpenAiCompatible('OpenRouter', 'https://openrouter.ai/api/v1', process.env.OPENROUTER_API_KEY, '【entity-nvidia¦canonical_name=NVIDIA】/nemotron-3.5-super-vl:free', input, { 'HTTP-Referer': 'https://vaultx-mu.vercel.app', 'X-Title': 'VaultX AI Assistant' }) },
    ];
    const providerErrors: string[] = [];

    for (const provider of providers) {
      try {
        const result = await provider.call();
        if (result.type === 'plan' && (!planDetails.address || planDetails.amount <= 0)) {
          return NextResponse.json(infoResponse(RECIPIENT_INFO));
        }
        return NextResponse.json(result);
      } catch (caught) {
        const errorMessage = caught instanceof Error ? caught.message : String(caught);
        providerErrors.push(`${provider.name}: ${errorMessage}`);
        console.error(`[VaultX AI] ${provider.name} failed: ${errorMessage}`);
      }
    }

    console.error(`[VaultX AI] all providers failed: ${providerErrors.join(' | ')}`);
    return NextResponse.json({
      error: 'AI provider unavailable',
      debug: providerErrors.join(' | '),
    }, { status: 503 });
  } catch (caught) {
    console.error('[VaultX AI] request failed:', caught instanceof Error ? caught.message : caught);
    return NextResponse.json({ error: 'AI request could not be processed.' }, { status: 400 });
  }
}
