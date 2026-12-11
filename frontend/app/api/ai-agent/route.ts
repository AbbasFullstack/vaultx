import { NextResponse } from 'next/server';

export const runtime = 'nodejs';

const REQUEST_TIMEOUT_MS = 25_000;
const MAX_MESSAGE_LENGTH = 2_000;
const MAX_TRANSACTIONS = 8;

// The route may classify a request, but it can never execute a wallet action.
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
  recentTransactions: SanitizedTransaction[];
  network: string;
};

type SanitizedTransaction = {
  hash: string;
  from: string;
  to: string;
  value: string;
  timestamp: string;
  status?: string;
  gasUsed?: string;
  gasFee?: string;
};

type PlanDetails = {
  address: string;
  amountText: string;
  amount: number;
};

const NO_TRANSACTION_INFO =
  'Konsi tx explain karun? Latest tx ka exact hash bhejo ya list se choose karo. Main guess nahi karunga.';
const RECIPIENT_INFO = 'Recipient address (0x...) aur amount (POL) dono bhejo.';
const SENSITIVE_INFO =
  'Security ke liye private key, seed phrase, password, mnemonic ya keystore yahan share na karein. AI ko inki zarurat nahi hai.';

function isSensitiveField(key: string) {
  return /private.?key|seed.?phrase|secret.?phrase|mnemonic|keystore|password/i.test(key);
}

function containsSensitiveText(value: string) {
  return /private.?key|seed.?phrase|secret.?phrase|mnemonic|keystore|wallet.?password|password/i.test(value);
}

function containsSensitiveMaterial(value: unknown): boolean {
  if (typeof value === 'string') return containsSensitiveText(value);
  if (!value || typeof value !== 'object') return false;

  for (const [key, nested] of Object.entries(value)) {
    if (isSensitiveField(key) || containsSensitiveMaterial(nested)) return true;
  }
  return false;
}

function redactDiagnostic(value: string) {
  return value
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/\bgsk_[A-Za-z0-9_-]+/g, '[redacted-groq-key]')
    .replace(/\bsk-or-v1-[A-Za-z0-9_-]+/g, '[redacted-openrouter-key]')
    .slice(0, 800);
}

function cleanJsonText(value: string) {
  return value.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
}

function parseProviderResponse(value: string) {
  const cleaned = cleanJsonText(value);
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        // Fall through to a safe plain-text response below.
      }
    }
    return {
      type: 'info',
      message: cleaned || 'Provider ne empty response diya. Dobara try karein.',
    };
  }
}

function safeString(value: unknown, maxLength = 300) {
  return typeof value === 'string' ? value.slice(0, maxLength) : '';
}

function nestedAddress(value: unknown) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const entry = value as Record<string, unknown>;
    return safeString(entry.hash || entry.address, 100);
  }
  return '';
}

function sanitizeTransactions(value: unknown): SanitizedTransaction[] {
  if (!Array.isArray(value)) return [];

  return value.slice(0, MAX_TRANSACTIONS).flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const transaction = entry as Record<string, unknown>;
    const hash = safeString(transaction.hash, 100);
    if (!hash) return [];

    const result: SanitizedTransaction = {
      hash,
      from: nestedAddress(transaction.from),
      to: nestedAddress(transaction.to),
      value: safeString(transaction.value, 100) || '0',
      timestamp: safeString(transaction.timestamp || transaction.timeStamp, 100),
    };

    const status = safeString(transaction.status, 80);
    const gasUsed = safeString(transaction.gasUsed, 100);
    const gasFee = safeString(transaction.gasFee || transaction.gas, 100);
    if (status) result.status = status;
    if (gasUsed) result.gasUsed = gasUsed;
    if (gasFee) result.gasFee = gasFee;
    return [result];
  });
}

function isAmoyNetwork(network: string) {
  return /amoy|polygon/i.test(network);
}

function currencyForNetwork(network: string) {
  return isAmoyNetwork(network) ? 'POL' : 'ETH';
}

function normalizeNumber(value: string) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function formatUnits(value: string, decimals = 18) {
  try {
    const raw = value.trim().toLowerCase();
    const integer = raw.startsWith('0x') ? BigInt(raw) : BigInt(raw || '0');
    const negative = integer < BigInt(0);
    const absolute = negative ? -integer : integer;
    const base = BigInt(10) ** BigInt(decimals);
    const whole = absolute / base;
    const fraction = (absolute % base).toString().padStart(decimals, '0').replace(/0+$/, '');
    const result = fraction ? `${whole}.${fraction}` : whole.toString();
    return negative ? `-${result}` : result;
  } catch {
    return 'unknown';
  }
}

function transactionHashInMessage(message: string) {
  return message.match(/\b0x[a-fA-F0-9]{64}\b/)?.[0] || '';
}

function extractPlanDetails(message: string): PlanDetails {
  const address = message.match(/\b0x[a-fA-F0-9]{40}\b/)?.[0] || '';
  const withoutAddress = message.replace(address, ' ');
  const amountMatch = withoutAddress.match(/\b(?:0?\.\d+|\d+(?:\.\d+)?)\b/);
  const amountText = amountMatch?.[0] || '';
  const amount = normalizeNumber(amountText) ?? 0;
  return { address, amountText, amount };
}

function isPlanRequest(message: string) {
  return /\b(send|bhej|bhejo|transfer|pay|plan)\b/i.test(message);
}

function isExplainRequest(message: string) {
  return /^(?:explain|explain\s+tx|explain\s+latest|explain\s+latest\s+tx)$/i.test(message.trim());
}

function isBalanceRequest(message: string) {
  return /\bbalance\b|kitna\s+(?:balance|hai)|how\s+much|wallet\s+(?:balance|mein)/i.test(message);
}

function isGasRequest(message: string) {
  return /\bgas\b|\bfee\b|cheap(?:est)?|low\s+gas|normal\s+gas|fast\s+gas/i.test(message);
}

function isScamRequest(message: string) {
  return /scam|safe|safely|risk|risky|suspicious|trust(?:worthy)?|fraud/i.test(message);
}

function infoResponse(message: string): AgentResponse {
  return { type: 'info', message };
}

function balanceResponse(input: AgentRequest): AgentResponse {
  const currency = currencyForNetwork(input.network);
  const correction = isAmoyNetwork(input.network) && /\bETH\b/i.test(input.message)
    ? ' Amoy pe POL hota hai, ETH nahi.'
    : '';

  return {
    type: 'explain',
    message: `Aapka current balance ${input.balance || '0'} ${currency} hai on ${input.network || 'selected network'}.${correction} Send se pehle gas ke liye extra ${currency} zaroor rakhein.`,
  };
}

function planResponse(input: AgentRequest, details: PlanDetails): AgentResponse {
  const currency = currencyForNetwork(input.network);
  const balance = normalizeNumber(input.balance);
  const hasEnoughForAmount = balance !== null && balance >= details.amount;
  const risk = hasEnoughForAmount
    ? `Balance amount ke liye enough lag raha hai, lekin network gas approval se pehle wallet mein recheck karein.`
    : balance !== null
      ? `Balance amount ke liye enough nahi lag raha. Approve na karein jab tak balance aur gas confirm na ho.`
      : `Balance aur network gas approval se pehle wallet mein confirm karein.`;

  return {
    type: 'plan',
    message: `Plan ready. Step 1: recipient address validate hua. Step 2: ${currency} balance aur gas check hoga. Gas choices: Low / Normal / Fast — wallet approval screen par estimate compare hoga. Step 3: aap Approve karenge to existing wallet transaction execute karega. AI automatically send nahi karta.`,
    plan: {
      to: details.address,
      amount: details.amountText,
      gasEstimate: `Wallet approval par ${currency} mein estimate karega`,
      total: `${details.amountText} ${currency} + network gas`,
      risk,
    },
  };
}

function scamResponse(input: AgentRequest): AgentResponse {
  const address = input.message.match(/\b0x[a-fA-F0-9]{40}\b/)?.[0] || '';
  if (!address) return infoResponse('Jis address ko check karna hai woh 0x... format mein bhejo.');

  const normalized = address.toLowerCase();
  const hasHistory = input.recentTransactions.some(
    (transaction) => transaction.from.toLowerCase() === normalized || transaction.to.toLowerCase() === normalized,
  );

  if (!hasHistory) {
    return {
      type: 'scam_check',
      message: `CAUTION: Yeh address supplied transaction history mein new hai. 100% safe nahi keh sakta. Pehle sirf 0.01 ${currencyForNetwork(input.network)} ka test bhejo aur explorer par verify karo.`,
    };
  }

  return {
    type: 'scam_check',
    message: `CAUTION: Is address ki supplied history milti hai, lekin history alone safety guarantee nahi hoti. Contract, recipient aur explorer details khud verify karo; 100% safe assume mat karo.`,
  };
}

function gasResponse(input: AgentRequest): AgentResponse {
  const currency = currencyForNetwork(input.network);
  return {
    type: 'gas_tip',
    message: `Current live gas value AI ko supplied nahi hui, isliye main guess nahi karunga. Wallet approval screen par Low / Normal / Fast ${currency} estimate compare karo; normal ya low option choose karne se pehle transaction urgency aur balance check karo.`,
  };
}

function explainTransactionResponse(input: AgentRequest, hash: string): AgentResponse {
  const transaction = input.recentTransactions.find(
    (entry) => entry.hash.toLowerCase() === hash.toLowerCase(),
  );

  if (!transaction) {
    return infoResponse(`Is hash ki details meri supplied recent transaction list mein nahi mil rahi. Main guess nahi karunga; explorer link ya transaction list se exact tx choose karo.`);
  }

  const currency = currencyForNetwork(input.network);
  const direction = transaction.from.toLowerCase() === input.address.toLowerCase() ? 'aapke wallet se send hui' : 'aapke wallet mein receive hui';
  const amount = formatUnits(transaction.value);
  const status = transaction.status || 'supplied data mein status available nahi';
  const date = transaction.timestamp || 'supplied data mein date available nahi';
  const gas = transaction.gasFee || transaction.gasUsed || `supplied data mein gas detail available nahi`;
  const from = transaction.from || 'supplied data mein From available nahi';
  const to = transaction.to || 'supplied data mein To available nahi';

  return {
    type: 'explain',
    message: `Tx ${hash} ke mutabiq ${amount} ${currency} ${direction}. From: ${from}. To: ${to}. Status: ${status}. Date: ${date}. Gas: ${gas}. Main sirf supplied data explain kar raha hoon; missing detail guess nahi ki.`,
  };
}

function normalizeResponse(value: unknown): AgentResponse {
  if (!value || typeof value !== 'object') throw new Error('Invalid AI response');
  const item = value as Record<string, unknown>;
  const type: AgentType = item.type === 'plan' || item.type === 'explain' || item.type === 'scam_check' || item.type === 'gas_tip' || item.type === 'info'
    ? item.type
    : 'info';
  const message = typeof item.message === 'string'
    ? item.message.slice(0, 1_500)
    : 'AI response samajh nahi aayi. Dobara try karein.';
  const response: AgentResponse = { type, message };

  if (type === 'plan' && item.plan && typeof item.plan === 'object') {
    const plan = item.plan as Record<string, unknown>;
    response.plan = {
      to: safeString(plan.to, 100),
      amount: safeString(plan.amount, 100),
      gasEstimate: safeString(plan.gasEstimate, 200) || 'Unknown',
      total: safeString(plan.total, 200) || 'Review before sending',
      risk: safeString(plan.risk, 500) || 'Review recipient carefully',
    };
  }
  return response;
}

function enforceAmoyCurrency(response: AgentResponse, network: string) {
  if (!isAmoyNetwork(network)) return response;

  const replaceEth = (value: string) => value.replace(/\bETH\b/gi, 'POL');
  response.message = replaceEth(response.message);
  if (response.plan) {
    response.plan = {
      ...response.plan,
      amount: replaceEth(response.plan.amount),
      gasEstimate: replaceEth(response.plan.gasEstimate),
      total: replaceEth(response.plan.total),
      risk: replaceEth(response.plan.risk),
    };
  }
  return response;
}

function systemPrompt() {
  return `You are VaultX's testnet wallet safety assistant. Reply with JSON only.
You are an advisor, planner, and explainer. You never send transactions, never call a wallet, and never ask for private keys, seed phrases, passwords, mnemonics, or keystores.
For send requests, return type "plan" only if the user message has a valid 0x address with exactly 40 hexadecimal characters after 0x and a numeric amount greater than zero. Otherwise return type "info" with: "Recipient address (0x...) aur amount (POL) dono bhejo."
A plan must clearly list validation, balance/gas checking, and the separate human approval step. Never invent an address, amount, gas value, transaction hash, status, or safety guarantee.
For explain requests, use only the supplied transaction data. If the exact hash or relevant data is missing, ask for it instead of guessing.
For scam checks, use only supplied history and say CAUTION when evidence is incomplete. Never say an address is 100% safe.
For gas tips, say when live gas data is not supplied. Offer Low / Normal / Fast as wallet choices without inventing current prices.
On Polygon Amoy, always say POL, never ETH. If the user says ETH on Amoy, correct them: "Amoy pe POL hota hai, ETH nahi." On Ethereum Sepolia or Base Sepolia, the currency is ETH.
Use easy Urdu + English with direct, honest wording. Valid output shape: {"type":"plan|explain|scam_check|gas_tip|info","message":"...","plan":{"to":"...","amount":"...","gasEstimate":"...","total":"...","risk":"..."}}`;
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

async function fetchWithTimeout(url: string, init: RequestInit) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

async function providerError(response: Response, provider: string) {
  let details = '';
  try {
    const body = await response.text();
    details = body ? `: ${redactDiagnostic(body)}` : '';
  } catch {
    details = '';
  }
  return new Error(`${provider} returned ${response.status}${details}`);
}

async function callOpenAiCompatible(
  provider: string,
  baseUrl: string,
  apiKey: string | undefined,
  model: string,
  input: AgentRequest,
  extraHeaders: Record<string, string> = {},
) {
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
  return enforceAmoyCurrency(normalizeResponse(parseProviderResponse(text)), input.network);
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as Record<string, unknown>;
    if (containsSensitiveMaterial(body)) {
      return NextResponse.json({ error: SENSITIVE_INFO }, { status: 400 });
    }

    const message = typeof body.message === 'string' ? body.message.trim() : '';
    const address = typeof body.address === 'string' ? body.address : '';
    const balance = typeof body.balance === 'string' ? body.balance : '0';
    const network = typeof body.network === 'string' ? body.network : '';
    const recentTransactions = sanitizeTransactions(body.recentTransactions);

    if (!message || message.length > MAX_MESSAGE_LENGTH) {
      return NextResponse.json({ error: 'Message is required and must be under 2,000 characters.' }, { status: 400 });
    }
    if (containsSensitiveText(message)) {
      return NextResponse.json({ error: SENSITIVE_INFO }, { status: 400 });
    }

    const input: AgentRequest = { message, address, balance, recentTransactions, network };
    const hash = transactionHashInMessage(message);

    // These deterministic guards run before any provider. They make critical actions safe
    // even if a model is unavailable or returns malformed JSON.
    if (isExplainRequest(message) && !hash) {
      return NextResponse.json(infoResponse(NO_TRANSACTION_INFO));
    }

    if (isPlanRequest(message)) {
      const planDetails = extractPlanDetails(message);
      if (!planDetails.address || planDetails.amount <= 0) {
        return NextResponse.json(infoResponse(RECIPIENT_INFO));
      }
      return NextResponse.json(planResponse(input, planDetails));
    }

    if (isScamRequest(message)) {
      return NextResponse.json(scamResponse(input));
    }

    if (hash && /\bexplain\b/i.test(message)) {
      return NextResponse.json(explainTransactionResponse(input, hash));
    }

    if (isBalanceRequest(message)) {
      return NextResponse.json(balanceResponse(input));
    }

    if (isGasRequest(message)) {
      return NextResponse.json(gasResponse(input));
    }

    const providers: Array<{ name: string; call: () => Promise<AgentResponse> }> = [
      {
        name: 'Groq',
        call: () => callOpenAiCompatible(
          'Groq',
          'https://api.groq.com/openai/v1',
          process.env.GROQ_API_KEY,
          'openai/gpt-oss-120b',
          input,
        ),
      },
      {
        name: 'OpenRouter',
        call: () => callOpenAiCompatible(
          'OpenRouter',
          'https://openrouter.ai/api/v1',
          process.env.OPENROUTER_API_KEY,
          'nvidia/nemotron-3.5-super-vl:free',
          input,
          { 'HTTP-Referer': 'https://vaultx-mu.vercel.app', 'X-Title': 'VaultX AI Assistant' },
        ),
      },
    ];
    const providerErrors: string[] = [];

    for (const provider of providers) {
      try {
        const result = enforceAmoyCurrency(await provider.call(), input.network);
        // A provider can never create a plan for an unvalidated request. Critical send
        // requests were handled above, but this remains a second defensive boundary.
        if (result.type === 'plan') {
          return NextResponse.json(infoResponse(RECIPIENT_INFO));
        }
        return NextResponse.json(result);
      } catch (caught) {
        const errorMessage = redactDiagnostic(caught instanceof Error ? caught.message : String(caught));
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
    const message = redactDiagnostic(caught instanceof Error ? caught.message : String(caught));
    console.error(`[VaultX AI] request failed: ${message}`);
    return NextResponse.json({ error: 'AI request could not be processed.' }, { status: 400 });
  }
}
