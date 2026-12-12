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
  riskScore: number;
};

type AgentResponse = {
  type: AgentType;
  message: string;
  plan?: AgentPlan;
  source?: 'calculator' | 'hybrid' | 'ai';
  durationMs?: number;
};

type AgentRequest = {
  message: string;
  address: string;
  balance: string;
  price?: string;
  task?: 'general' | 'testing_advice';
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
  addressCandidate: string;
  amountText: string;
  amount: number;
};

type RecipientValidation = {
  blocked: boolean;
  risk: 'SAFE' | 'CAUTION' | 'HIGH RISK';
  riskScore: number;
  summary: string;
  message?: string;
};

const NO_TRANSACTION_INFO =
  'Konsi tx explain karun? Latest tx ka exact hash bhejo ya list se choose karo. Main guess nahi karunga.';
const RECIPIENT_INFO = 'Recipient address (0x...) aur amount (POL) dono bhejo.';
const APPROXIMATE_GAS = 0.0015;
const INVALID_RECIPIENT_INFO =
  'BLOCKED: Invalid recipient address. Risk Score: 0/100 — HIGH RISK - BLOCK. Address must be 0x + 40 hexadecimal characters (42 characters total). Please give a correct recipient address and amount (POL).';
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const DEAD_ADDRESS = '0x000000000000000000000000000000000000dead';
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

function cleanDisplayText(value: string) {
  let current = cleanJsonText(value);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const parsed: unknown = JSON.parse(current);
      if (typeof parsed === 'string') {
        current = cleanJsonText(parsed);
        continue;
      }
      if (parsed && typeof parsed === 'object' && typeof (parsed as Record<string, unknown>).message === 'string') {
        current = cleanJsonText((parsed as Record<string, string>).message);
        continue;
      }
    } catch {
      // The provider returned normal text; keep it as-is.
    }
    break;
  }
  return current.replace(/^['"]|['"]$/g, '').trim();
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
  const addressCandidate = message.match(/\b0x[^\s,;!?]+/i)?.[0].replace(/[.]+$/, '') || '';
  const address = /^0x[a-fA-F0-9]{40}$/.test(addressCandidate) ? addressCandidate : '';
  const withoutAddress = message.replace(addressCandidate, ' ');
  const amountMatch = withoutAddress.match(/\b(?:0?\.\d+|\d+(?:\.\d+)?)\b/);
  const amountText = amountMatch?.[0] || '';
  const amount = normalizeNumber(amountText) ?? 0;
  return { address, addressCandidate, amountText, amount };
}

function validateRecipient(input: AgentRequest, details: PlanDetails): RecipientValidation {
  if (!details.addressCandidate || !/^0x[a-fA-F0-9]{40}$/.test(details.addressCandidate)) {
    return {
      blocked: true,
      risk: 'HIGH RISK',
      riskScore: 0,
      summary: 'Format = BLOCKED',
      message: INVALID_RECIPIENT_INFO,
    };
  }

  const normalizedRecipient = details.address.toLowerCase();
  if (normalizedRecipient === ZERO_ADDRESS) {
    return {
      blocked: true,
      risk: 'HIGH RISK',
      riskScore: 0,
      summary: 'Format = OK; Zero Address = BLOCKED',
      message: 'BLOCKED: This is Zero / Burn address. Risk Score: 0/100 — HIGH RISK - BLOCK. POL sent here will be lost forever. Please give a different recipient address.',
    };
  }

  if (normalizedRecipient === DEAD_ADDRESS) {
    return {
      blocked: true,
      risk: 'HIGH RISK',
      riskScore: 0,
      summary: 'Format = OK; Known Burn Address = BLOCKED',
      message: 'BLOCKED: This is a known burn / dead address. Risk Score: 0/100 — HIGH RISK - BLOCK. POL sent here will be lost forever. Please give a different recipient address.',
    };
  }

  if (input.address && normalizedRecipient === input.address.toLowerCase()) {
    return {
      blocked: true,
      risk: 'HIGH RISK',
      riskScore: 0,
      summary: 'Format = OK; Self Address = BLOCKED',
      message: 'BLOCKED: You cannot send to your own address. Risk Score: 0/100 — HIGH RISK - BLOCK.',
    };
  }

  const hasHistory = input.recentTransactions.some(
    (transaction) => transaction.from.toLowerCase() === normalizedRecipient || transaction.to.toLowerCase() === normalizedRecipient,
  );

  if (!hasHistory) {
    return {
      blocked: false,
      risk: 'CAUTION',
      riskScore: 40,
      summary: 'Format = OK; Zero Check = PASS; Self Check = PASS; Risk = CAUTION (new address, no history found); Risk Score = 40/100',
    };
  }

  return {
    blocked: false,
    risk: 'SAFE',
    riskScore: 80,
    summary: 'Format = OK; Zero Check = PASS; Self Check = PASS; Risk = SAFE (history found; still verify recipient); Risk Score = 80/100',
  };
}

function isPlanRequest(message: string) {
  return isRealSendRequest(message) || /\bplan\b/i.test(message);
}

function isHypotheticalSendRequest(message: string) {
  return /\b(?:agar|if|suppose|assuming)\b|kitna\s+(?:bachega|bachay?ga|left|remain)|how\s+much\s+will\s+(?:i|my)\s+balance\s+(?:be|remain)/i.test(message);
}

function hasTestingAdviceIntent(message: string) {
  return /\b(?:test(?:ing)?|testing\s+ke?li(?:e|a)|test\s+amount|small\s+amount|first\s+send)\b/i.test(message)
    || /kitna\s+amount\s+(?:acha|theek|best|safe)/i.test(message);
}

function isRealSendRequest(message: string) {
  if (isHypotheticalSendRequest(message)) return false;
  return /\b(?:send|bhej(?:\s+do|o)?|transfer|pay|forward|move)\b/i.test(message)
    || /\b(?:send|transfer|pay)\s+now\b/i.test(message)
    || /\b(?:bhej|transfer|pay)\s+kar(?:o|do)\b/i.test(message);
}

function isExplainRequest(message: string) {
  return /^(?:explain|explain\s+tx|explain\s+latest|explain\s+latest\s+tx)$/i.test(message.trim());
}

function isBalanceRequest(message: string) {
  return /\bbalance\b|kitna\s+(?:balance|hai)|how\s+much|wallet\s+(?:balance|mein)/i.test(message);
}

function extractAmountFromMessage(message: string) {
  const withoutAddress = message.replace(/\b0x[a-fA-F0-9]{40}\b/g, ' ');
  const match = withoutAddress.match(/\b(?:0?\.\d+|\d+(?:\.\d+)?)\b/);
  const amount = match ? normalizeNumber(match[0]) : null;
  return amount !== null && amount > 0 ? amount : null;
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

function withSource(response: AgentResponse, source: AgentResponse['source'], startedAt: number) {
  return { ...response, source, durationMs: Math.max(0, Date.now() - startedAt) };
}

function balanceSummary(input: AgentRequest) {
  const currency = currencyForNetwork(input.network);
  const amount = normalizeNumber(input.balance);
  const livePrice = normalizeNumber(input.price || '') ?? (isAmoyNetwork(input.network) ? 0.062 : 0);
  const usd = amount !== null && livePrice > 0 ? ` (≈ $${(amount * livePrice).toFixed(4)} USD at $${livePrice.toFixed(3)}/${currency})` : '';
  const correction = isAmoyNetwork(input.network) && /\bETH\b/i.test(input.message)
    ? ' Amoy pe POL hota hai, ETH nahi.'
    : '';
  return `Balance: Aapka current balance ${input.balance || '0'} ${currency}${usd} hai on ${input.network || 'selected network'}.${correction}`;
}

function thinkingLine(intents: string[]) {
  return `THINKING:\n${intents.map((intent, index) => `- Intent ${index + 1}: ${intent}`).join('\n')}`;
}

function hypotheticalResponse(input: AgentRequest, amount: number): AgentResponse {
  const currency = currencyForNetwork(input.network);
  const currentBalance = normalizeNumber(input.balance);
  if (currentBalance === null) {
    return infoResponse(`${thinkingLine(['Balance question', `Hypothetical calculation for ${amount} ${currency}`, 'No real send requested — address is not needed'])}\n\nBalance available nahi hai, isliye exact remaining amount calculate nahi kar sakta. Wallet balance load hone ke baad dobara try karein.`);
  }

  const afterAmount = currentBalance - amount;
  const afterGas = afterAmount - APPROXIMATE_GAS;
  const amountDecimals = amount.toString().split('.')[1]?.length || 0;
  const precision = Math.max(4, amountDecimals);
  const balanceText = balanceSummary(input);
  const gasText = `${APPROXIMATE_GAS.toFixed(4)} ${currency} approximate gas reserve`;
  return {
    type: 'explain',
    message: `${thinkingLine(['Balance question — current wallet balance use karunga', `Hypothetical calculation — ${amount} ${currency} send assume karunga`, 'No real send requested — address, Plan ya confirmation action ki zarurat nahi'])}\n\n${balanceText}\n\nCalculation:\n${currentBalance.toFixed(precision)} - ${amount.toFixed(precision)} = ${afterAmount.toFixed(precision)} ${currency}\nMinus approx. gas (${gasText}) = ~${Math.max(afterGas, 0).toFixed(precision)} ${currency} left\n\nYeh sirf estimate hai; actual gas wallet approval screen par confirm hogi. Jab asli mein bhejna ho to recipient address bhejo, tab Plan banaunga.`,
  };
}

function balanceResponse(input: AgentRequest): AgentResponse {
  return {
    type: 'explain',
    message: `${thinkingLine(['Balance question — current wallet balance use karunga', 'No real send request detected'])}\n\n${balanceSummary(input)}\nSend se pehle gas ke liye extra ${currencyForNetwork(input.network)} zaroor rakhein.`,
  };
}

function planResponse(input: AgentRequest, details: PlanDetails, validation: RecipientValidation, includeBalanceAnswer = false): AgentResponse {
  const currency = currencyForNetwork(input.network);
  const balance = normalizeNumber(input.balance);
  const hasEnoughForAmount = balance !== null && balance >= details.amount;
  const balanceStep = `Current balance ${input.balance || '0'} ${currency}; Amount ${details.amountText} ${currency}; Enough for amount? ${hasEnoughForAmount ? 'Yes, gas still needs checking' : 'No'}`;
  const risk = hasEnoughForAmount
    ? `${validation.risk}: Balance amount ke liye enough lag raha hai, lekin network gas approval se pehle wallet mein recheck karein.`
    : balance !== null
      ? `${validation.risk}: Balance amount ke liye enough nahi lag raha. Approve na karein jab tak balance aur gas confirm na ho.`
      : `${validation.risk}: Balance aur network gas approval se pehle wallet mein confirm karein.`;

  return {
    type: 'plan',
    message: `${includeBalanceAnswer ? `${thinkingLine(['Balance question — current wallet balance use karunga', 'Real send request — recipient, amount aur safety checks validate karunga'])}\n\n${balanceSummary(input)}\n\n` : ''}PLAN:\nStep 1 - Validation: ${validation.summary}\nStep 2 - Balance: ${balanceStep}\nStep 3 - Gas: Low / Normal / Fast in ${currency}; wallet approval screen par exact estimate compare hoga.\nStep 4 - Approval: User Approve ka wait hoga; AI auto-send nahi karega.`,
    plan: {
      to: details.address,
      amount: details.amountText,
      gasEstimate: `Low / Normal / Fast ${currency} estimate wallet approval par`,
      total: `${details.amountText} ${currency} + network gas`,
      risk: `${risk} Risk Score: ${validation.riskScore}/100.`,
      riskScore: validation.riskScore,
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
    ? cleanDisplayText(item.message).slice(0, 1_500)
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
      riskScore: typeof plan.riskScore === 'number' ? plan.riskScore : 0,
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
First decompose every message into all intents. If there are multiple questions, answer every intent in order and show a brief THINKING section internally. Understand Roman Urdu mixed with English and reply in the same simple Roman Urdu + English style.
When task is "testing_advice", answer only the testing-advice intent in simple Roman Urdu + English. Give practical, conservative testnet guidance, do not invent live gas or balances, and do not return a transaction plan.
Words such as agar, if, suppose, assuming, kitna bachega, or how much will remain indicate a hypothetical calculation, not a real send. For hypothetical sends, do not ask for an address, do not return a plan, and do not show an approval action. Use the supplied balance and clearly label gas as an estimate.
For send requests, return type "plan" only if the user message has a valid 0x address with exactly 40 hexadecimal characters after 0x and a numeric amount greater than zero. Reject the zero address, known burn/dead addresses, and the sender's own address. If any check fails, return type "info" with BLOCKED and never include a plan. A fresh address with no supplied history is CAUTION, not SAFE, and needs a 0.01 POL test recommendation.
A plan must use these four steps: Step 1 - Validation (format, zero, self, risk); Step 2 - Balance (current balance, amount, gas and enough/not enough); Step 3 - Gas (Low / Normal / Fast without invented live prices); Step 4 - Approval (wait for explicit user approval; AI never auto-sends). Never invent an address, amount, gas value, transaction hash, status, or safety guarantee.
For explain requests, use only the supplied transaction data. If the exact hash or relevant data is missing, ask for it instead of guessing.
For scam checks, use only supplied history and say CAUTION when evidence is incomplete. Never say an address is 100% safe.
For gas tips, say when live gas data is not supplied. Offer Low / Normal / Fast as wallet choices without inventing current prices.
On Polygon Amoy, always say POL, never ETH. If the user says ETH on Amoy, correct them: "Amoy pe POL hota hai, ETH nahi." On Ethereum Sepolia or Base Sepolia, the currency is ETH.
Use easy Urdu + English with direct, honest wording. Valid output shape: {"type":"plan|explain|scam_check|gas_tip|info","message":"...","plan":{"to":"...","amount":"...","gasEstimate":"...","total":"...","risk":"..."}}`;
}

function userPrompt(input: AgentRequest) {
  return JSON.stringify({
    userMessage: input.message,
    task: input.task || 'general',
    walletAddress: input.address,
    balance: input.balance,
    livePrice: input.price,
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

async function callProviders(input: AgentRequest) {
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
      return enforceAmoyCurrency(await provider.call(), input.network);
    } catch (caught) {
      const errorMessage = redactDiagnostic(caught instanceof Error ? caught.message : String(caught));
      providerErrors.push(`${provider.name}: ${errorMessage}`);
      console.error(`[VaultX AI] ${provider.name} failed: ${errorMessage}`);
    }
  }

  console.error(`[VaultX AI] all providers failed: ${providerErrors.join(' | ')}`);
  throw new Error(`AI busy hai. Groq/OpenRouter dono unavailable: ${providerErrors.join(' | ')}`);
}

export async function POST(request: Request) {
  try {
    const startedAt = Date.now();
    const body = await request.json() as Record<string, unknown>;
    if (containsSensitiveMaterial(body)) {
      return NextResponse.json({ error: SENSITIVE_INFO }, { status: 400 });
    }

    const message = typeof body.message === 'string' ? body.message.trim() : '';
    const address = typeof body.address === 'string' ? body.address : '';
    const balance = typeof body.balance === 'string' ? body.balance : '0';
    const price = typeof body.price === 'string' ? body.price : '';
    const network = typeof body.network === 'string' ? body.network : '';
    const recentTransactions = sanitizeTransactions(body.recentTransactions);

    if (!message || message.length > MAX_MESSAGE_LENGTH) {
      return NextResponse.json({ error: 'Message is required and must be under 2,000 characters.' }, { status: 400 });
    }
    if (containsSensitiveText(message)) {
      return NextResponse.json({ error: SENSITIVE_INFO }, { status: 400 });
    }

    const input: AgentRequest = { message, address, balance, price, recentTransactions, network };
    const hash = transactionHashInMessage(message);

    // These deterministic guards run before any provider. They make critical actions safe
    // even if a model is unavailable or returns malformed JSON.
    if (isExplainRequest(message) && !hash) {
      return NextResponse.json(withSource(infoResponse(NO_TRANSACTION_INFO), 'calculator', startedAt));
    }

    const hypotheticalAmount = extractAmountFromMessage(message);
    const hasBalanceIntent = isBalanceRequest(message);

    if (isHypotheticalSendRequest(message) && hypotheticalAmount !== null) {
      const calculatorResult = hypotheticalResponse(input, hypotheticalAmount);
      if (hasTestingAdviceIntent(message)) {
        const adviceInput: AgentRequest = { ...input, task: 'testing_advice' };
        try {
          const advice = await callProviders(adviceInput);
          if (advice.type === 'plan') throw new Error('Testing advice provider returned a transaction plan');
          return NextResponse.json(withSource({
            type: 'explain',
            message: `${calculatorResult.message}\n\nTesting Advice:\n${advice.message}`,
          }, 'hybrid', startedAt));
        } catch (caught) {
          console.error(`[VaultX AI] testing advice unavailable: ${redactDiagnostic(caught instanceof Error ? caught.message : String(caught))}`);
          return NextResponse.json({ error: 'AI busy hai. Testing advice ke liye Groq/OpenRouter se response nahi aaya. Dobara try karein.' }, { status: 503 });
        }
      }
      return NextResponse.json(withSource(calculatorResult, 'calculator', startedAt));
    }

    if (isPlanRequest(message) && isRealSendRequest(message)) {
      const planDetails = extractPlanDetails(message);
      if (planDetails.amount <= 0) {
        return NextResponse.json(withSource(infoResponse(`${hasBalanceIntent ? `${thinkingLine(['Balance question', 'Real send request detected, but amount is missing'])}\n\n${balanceSummary(input)}\n\n` : ''}${RECIPIENT_INFO}`), 'calculator', startedAt));
      }
      if (!planDetails.address) {
        return NextResponse.json(withSource(infoResponse(`${hasBalanceIntent ? `${thinkingLine(['Balance question', 'Real send request detected, but recipient address is missing or invalid'])}\n\n${balanceSummary(input)}\n\n` : ''}${planDetails.addressCandidate ? INVALID_RECIPIENT_INFO : RECIPIENT_INFO}`), 'calculator', startedAt));
      }
      const validation = validateRecipient(input, planDetails);
      if (validation.blocked) {
        return NextResponse.json(withSource(infoResponse(validation.message || INVALID_RECIPIENT_INFO), 'calculator', startedAt));
      }
      return NextResponse.json(withSource(planResponse(input, planDetails, validation, hasBalanceIntent), 'calculator', startedAt));
    }

    if (isScamRequest(message)) {
      return NextResponse.json(withSource(scamResponse(input), 'calculator', startedAt));
    }

    if (hash && /\bexplain\b/i.test(message)) {
      return NextResponse.json(withSource(explainTransactionResponse(input, hash), 'calculator', startedAt));
    }

    if (isBalanceRequest(message)) {
      return NextResponse.json(withSource(balanceResponse(input), 'calculator', startedAt));
    }

    if (isGasRequest(message)) {
      return NextResponse.json(withSource(gasResponse(input), 'calculator', startedAt));
    }

    const result = await callProviders(input);
    // A provider can never create a plan for an unvalidated request. Critical send
    // requests were handled above, but this remains a second defensive boundary.
    if (result.type === 'plan') {
      return NextResponse.json(withSource(infoResponse(RECIPIENT_INFO), 'ai', startedAt));
    }
    return NextResponse.json(withSource(result, 'ai', startedAt));
  } catch (caught) {
    const message = redactDiagnostic(caught instanceof Error ? caught.message : String(caught));
    console.error(`[VaultX AI] request failed: ${message}`);
    return NextResponse.json({ error: 'AI busy hai. Groq/OpenRouter se response nahi aaya. Dobara try karein.' }, { status: 503 });
  }
}
