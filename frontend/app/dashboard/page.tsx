'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { Wallet, JsonRpcProvider, parseEther, formatEther, isAddress } from 'ethers';
import { KeyRound, Copy, Check, ExternalLink, Send, LogOut, Droplets, Activity, History, ArrowUpRight, ArrowDownLeft, Eye, EyeOff } from 'lucide-react';
import { ApiClient } from '@/lib/generated/vaultx-api-client';

type ActivityTransaction = {
  hash: string;
  from?: { hash?: string };
  to?: { hash?: string };
  value?: string;
  timestamp: string;
};

type JsonRpcResponse = {
  result?: unknown;
  error?: { message?: string };
};

type AiPlan = {
  to: string;
  amount: string;
  gasEstimate: string;
  total: string;
  risk: string;
  riskScore: number;
};

type AiReply = {
  type: 'plan' | 'explain' | 'scam_check' | 'gas_tip' | 'info';
  message: string;
  plan?: AiPlan;
  source?: 'calculator' | 'hybrid' | 'ai';
  durationMs?: number;
};

type AiHistoryLog = {
  id: string;
  createdAt: string;
  prompt: string;
  responseType: AiReply['type'] | 'error';
  message: string;
  plan?: AiPlan;
  status: 'completed' | 'pending' | 'approved' | 'rejected' | 'error';
  decision?: 'approved' | 'rejected';
  txHash?: string;
  source?: AiReply['source'];
  durationMs?: number;
  networkId: string;
  networkName: string;
  explorer: string;
};

const AI_HISTORY_LIMIT = 20;
const AI_HISTORY_KEY_PREFIX = 'vaultx_ai_history_v1:';

function aiHistoryKey(walletAddress: string) {
  return `${AI_HISTORY_KEY_PREFIX}${walletAddress.toLowerCase() || 'default'}`;
}

function makeAiLogId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function riskLabel(score: number) {
  if (score <= 30) return 'HIGH RISK - BLOCK';
  if (score <= 70) return 'CAUTION - First send only 0.01 POL test';
  return 'SAFE - Can send with Approve';
}

function visibleAiMessage(message: string) {
  let cleanMessage = message.trim();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const parsed: unknown = JSON.parse(cleanMessage);
      if (typeof parsed === 'string') {
        cleanMessage = parsed.trim();
        continue;
      }
      if (parsed && typeof parsed === 'object' && typeof (parsed as { message?: unknown }).message === 'string') {
        cleanMessage = ((parsed as { message: string }).message).trim();
        continue;
      }
    } catch {
      // Normal Urdu/English text is already display-safe.
    }
    break;
  }

  return cleanMessage
    .split('\n')
    .filter((line) => !/^thinking:\s*$/i.test(line.trim()) && !/^-\s*intent\s+\d+:/i.test(line.trim()))
    .join('\n')
    .replace(/\*\*([\s\S]*?)\*\*/g, '$1')
    .replace(/^\s*-\s+/gm, '• ')
    .replace(/^\n+|\n+$/g, '')
    .replace(/\n{3,}/g, '\n\n');
}

function renderAiMessage(message: string): ReactNode {
  return visibleAiMessage(message).split('\n').map((line, index, lines) => (
    <span key={`${index}-${line.slice(0, 12)}`}>
      {line.startsWith('Balance:') || line.startsWith('Calculation:') ? <strong>{line}</strong> : line}
      {index < lines.length - 1 && <br />}
    </span>
  ));
}

function sourceBadge(source?: AiReply['source'], durationMs?: number) {
  if (!source || typeof durationMs !== 'number') return '';
  if (source === 'hybrid') return `Source: Calculator for numbers + AI for advice | Time: ${durationMs} ms`;
  if (source === 'ai') return `Source: AI (Groq/OpenRouter) | Time: ${(durationMs / 1000).toFixed(1)} sec`;
  return `Source: Calculator | Time: ${durationMs} ms`;
}

const NETWORKS = [
  { id: 'amoy', short: 'AMOY', name: 'Polygon Amoy', symbol: 'POL', binance: 'POLUSDT', explorer: 'https://amoy.polygonscan.com', faucet: 'https://faucet.polygon.technology' },
  { id: 'sepolia', short: 'SEPOLIA', name: 'Ethereum Sepolia', symbol: 'ETH', binance: 'ETHUSDT', explorer: 'https://sepolia.etherscan.io', faucet: 'https://cloud.google.com/application/web3/faucet/ethereum/sepolia' },
  { id: 'base', short: 'BASE', name: 'Base Sepolia', symbol: 'ETH', binance: 'ETHUSDT', explorer: 'https://sepolia.basescan.org', faucet: 'https://www.coinbase.com/faucets/base-sepolia-faucet' },
];

function toActivityTransaction(value: unknown): ActivityTransaction | null {
  if (!value || typeof value !== 'object') return null;

  const transaction = value as Record<string, unknown>;
  const hash = typeof transaction.hash === 'string' ? transaction.hash : '';
  if (!hash) return null;

  const getAddress = (entry: unknown) => {
    if (typeof entry === 'string') return entry;
    if (entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>).hash === 'string') {
      return (entry as Record<string, unknown>).hash as string;
    }
    return '';
  };

  const timestampValue = transaction.timestamp ?? transaction.timeStamp;
  const timestamp = typeof timestampValue === 'string' && Number.isNaN(Number(timestampValue))
    ? timestampValue
    : new Date(Number(timestampValue ?? 0) * 1000).toISOString();

  return {
    hash,
    from: { hash: getAddress(transaction.from) },
    to: { hash: getAddress(transaction.to) },
    value: String(transaction.value ?? '0'),
    timestamp,
  };
}

async function rpcCall(netId: string, method: string, params: unknown[]): Promise<unknown> {
  const api = new ApiClient(window.location.origin);
  const json = await api.proxyJsonRpcRequest({
    query: { net: netId },
    body: { jsonrpc: '2.0', id: 1, method, params },
  }) as JsonRpcResponse;
  if (json.error) throw new Error(json.error.message || 'RPC request failed');
  return json.result;
}

export default function Dashboard() {
  const router = useRouter();
  const [netIndex, setNetIndex] = useState(0);
  const network = NETWORKS[netIndex];
  const [demoMode] = useState(() => typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('demo') === '1');
  const demoAddress = '0xDemoReadOnly000000000000000000000000000000';

  const [address, setAddress] = useState(() => demoMode ? demoAddress : '');
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [privateKey, setPrivateKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [balance, setBalance] = useState<string | null>(() => demoMode ? '0.875550294651667' : null);
  const [price, setPrice] = useState(() => demoMode ? 0.062 : 0);
  const [activity, setActivity] = useState<ActivityTransaction[]>([]);
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [sending, setSending] = useState(false);
  const [txHash, setTxHash] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(0);
  const [aiInput, setAiInput] = useState('');
  const [aiReply, setAiReply] = useState<AiReply | null>(null);
  const [aiPlan, setAiPlan] = useState<AiPlan | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState('');
  const [aiHistory, setAiHistory] = useState<AiHistoryLog[]>([]);
  const [activeAiLogId, setActiveAiLogId] = useState<string | null>(null);

  useEffect(() => {
    if (!address) return;
    const timer = window.setTimeout(() => {
      try {
        const stored = window.localStorage.getItem(aiHistoryKey(address));
        const parsed = stored ? JSON.parse(stored) : [];
        const cleaned = Array.isArray(parsed)
          ? parsed.slice(0, AI_HISTORY_LIMIT).map((entry) => (
            entry && typeof entry === 'object' && typeof (entry as AiHistoryLog).message === 'string'
              ? { ...entry, message: visibleAiMessage((entry as AiHistoryLog).message) }
              : entry
          ))
          : [];
        setAiHistory(cleaned);
        if (Array.isArray(parsed)) window.localStorage.setItem(aiHistoryKey(address), JSON.stringify(cleaned));
      } catch {
        setAiHistory([]);
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [address]);

  const persistAiHistory = (nextOrUpdater: AiHistoryLog[] | ((previous: AiHistoryLog[]) => AiHistoryLog[])) => {
    setAiHistory((previous) => {
      const next = typeof nextOrUpdater === 'function' ? nextOrUpdater(previous) : nextOrUpdater;
      const trimmed = next.slice(0, AI_HISTORY_LIMIT);
      if (address) window.localStorage.setItem(aiHistoryKey(address), JSON.stringify(trimmed));
      return trimmed;
    });
  };

  const addAiHistory = (entry: Omit<AiHistoryLog, 'id' | 'createdAt'>) => {
    const log: AiHistoryLog = { ...entry, id: makeAiLogId(), createdAt: new Date().toISOString() };
    persistAiHistory((previous) => [log, ...previous]);
    return log.id;
  };

  const updateAiHistory = (id: string, patch: Partial<AiHistoryLog>) => {
    persistAiHistory((previous) => previous.map((entry) => entry.id === id ? { ...entry, ...patch } : entry));
  };

  const clearAiHistory = () => {
    persistAiHistory([]);
    if (address) window.localStorage.removeItem(aiHistoryKey(address));
  };

  const loadActivity = async (netId: string, addr: string) => {
    const chainIds: Record<string, string> = { amoy: '80002', sepolia: '11155111', base: '84532' };
    const blockscout: Record<string, string> = {
      amoy: 'https://polygon-amoy.blockscout.com',
      sepolia: 'https://eth-sepolia.blockscout.com',
      base: 'https://base-sepolia.blockscout.com',
    };
    // 1) Routescan (browser se)
    try {
      const r = await fetch(`https://api.routescan.io/v2/network/testnet/evm/${chainIds[netId]}/etherscan?module=account&action=txlist&address=${addr}&page=1&offset=10&sort=desc`);
      const j = await r.json() as { result?: unknown };
      if (Array.isArray(j.result) && j.result.length > 0) {
        const items = j.result.map(toActivityTransaction).filter((item): item is ActivityTransaction => item !== null);
        setActivity(items);
        return;
      }
    } catch {}
    // 2) Blockscout (browser se)
    try {
      const r = await fetch(`${blockscout[netId]}/api/v2/addresses/${addr}/transactions?limit=10`);
      const j = await r.json() as { items?: unknown };
      if (Array.isArray(j.items) && j.items.length > 0) {
        const items = j.items.map(toActivityTransaction).filter((item): item is ActivityTransaction => item !== null);
        setActivity(items.slice(0, 8));
        return;
      }
    } catch {}
    // 3) Server proxy fallback
    try {
      const api = new ApiClient(window.location.origin);
      const j = await api.getWalletActivity({ query: { net: netId, address: addr } }) as { items?: unknown };
      const items = Array.isArray(j.items) ? j.items.map(toActivityTransaction).filter((item): item is ActivityTransaction => item !== null) : [];
      setActivity(items.slice(0, 8));
    } catch {
      setActivity([]);
    }
  };

  useEffect(() => {
    const pk = sessionStorage.getItem('vaultx_pk');
    if (demoMode) {
      return;
    }
    if (!pk) {
      router.push('/');
      return;
    }
    const provider = new JsonRpcProvider(window.location.origin + `/api/rpc?net=${network.id}`);
    const walletInstance = new Wallet(pk, provider);
    const initializeWallet = async () => {
      setWallet(walletInstance);
      setAddress(walletInstance.address);
      setPrivateKey(pk);
      setBalance(null);
      setTxHash('');
      setError('');
      try {
        const hex = await rpcCall(network.id, 'eth_getBalance', [walletInstance.address, 'latest']);
        setBalance(formatEther(BigInt(String(hex))));
      } catch {
        setBalance('0');
        setError('Network error - Try again');
      }
      loadActivity(network.id, walletInstance.address);
    };
    void initializeWallet();
  }, [demoMode, network.id, router]);

  useEffect(() => {
    const updateTime = () => setNow(Date.now());
    const frame = window.requestAnimationFrame(updateTime);
    const interval = window.setInterval(updateTime, 60_000);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    fetch(`https://api.binance.com/api/v3/ticker/price?symbol=${network.binance}`)
      .then(r => r.json())
      .then((data: { price?: string }) => setPrice(parseFloat(data.price || '0')))
      .catch(() => {});
    const ws = new WebSocket(`wss://stream.binance.com:9443/ws/${network.binance.toLowerCase()}@miniTicker`);
    ws.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data) as { c?: string };
        setPrice(parseFloat(data.c || '0'));
      } catch {}
    };
    return () => ws.close();
  }, [network.binance]);

  const copyAddress = () => {
    navigator.clipboard.writeText(address);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const copyKey = () => {
    navigator.clipboard.writeText(privateKey);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const logout = () => {
    sessionStorage.removeItem('vaultx_pk');
    router.push('/');
  };

  const sendTx = async (approvedTo = to, approvedAmount = amount): Promise<string | null> => {
    if (demoMode) {
      setError('Demo Mode is read-only - no real transactions can be sent.');
      return null;
    }
    setError('');
    setTxHash('');
    if (!isAddress(approvedTo)) {
      setError('Invalid address');
      return null;
    }
    if (!approvedAmount || parseFloat(approvedAmount) <= 0) {
      setError('Sahi amount daalein');
      return null;
    }
    setSending(true);
    let sentHash: string | null = null;
    try {
      const tx = await wallet!.sendTransaction({ to: approvedTo, value: parseEther(approvedAmount) });
      setTxHash(tx.hash);
      sentHash = tx.hash;
      setTo('');
      setAmount('');
      setTimeout(async () => {
        try {
          const hex = await rpcCall(network.id, 'eth_getBalance', [address, 'latest']);
          setBalance(formatEther(BigInt(String(hex))));
        } catch {}
        loadActivity(network.id, address);
      }, 6000);
    } catch (caught: unknown) {
      const details = caught && typeof caught === 'object' ? caught as { shortMessage?: unknown; message?: unknown } : {};
      const message = typeof details.shortMessage === 'string' ? details.shortMessage : typeof details.message === 'string' ? details.message : 'Transaction fail ho gayi';
      const normalized = message.toLowerCase();
      if (normalized.includes('insufficient') || normalized.includes('balance') || normalized.includes('funds')) setError('Not enough POL');
      else if (normalized.includes('network') || normalized.includes('rpc') || normalized.includes('failed to fetch')) setError('Network error - Try again');
      else setError(message);
    }
    setSending(false);
    return sentHash;
  };

  const askAi = async (message = aiInput) => {
    const trimmed = message.trim();
    if (!trimmed || aiLoading) return;
    setAiLoading(true);
    setAiError('');
    setAiPlan(null);
    let logId: string | null = null;
    try {
      const recentTransactions = activity.slice(0, 8).map((tx) => ({
        hash: tx.hash,
        from: tx.from?.hash || '',
        to: tx.to?.hash || '',
        value: tx.value || '0',
        timestamp: tx.timestamp,
      }));
      logId = addAiHistory({
        prompt: trimmed,
        responseType: 'info',
        message: 'AI response pending…',
        status: 'pending',
        networkId: network.id,
        networkName: network.name,
        explorer: network.explorer,
      });
      setActiveAiLogId(logId);
      const response = await fetch('/api/ai-agent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: trimmed, address, balance: balance || '0', price: price ? String(price) : '', recentTransactions, network: network.name }),
      });
      const data = await response.json() as AiReply & { error?: string };
      if (!response.ok) throw new Error(data.error || 'AI Assistant unavailable');
      const publicReply = { ...data, message: visibleAiMessage(data.message) };
      setAiReply(publicReply);
      if (data.type === 'plan' && data.plan) setAiPlan(data.plan);
      updateAiHistory(logId, {
        responseType: data.type,
        message: publicReply.message,
        plan: data.plan,
        source: publicReply.source,
        durationMs: publicReply.durationMs,
        status: data.type === 'plan' ? 'pending' : 'completed',
      });
      setAiInput('');
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'AI Assistant unavailable';
      setAiError(message);
      if (logId) updateAiHistory(logId, { responseType: 'error', message, status: 'error' });
    } finally {
      setAiLoading(false);
    }
  };

  const approveAiPlan = async () => {
    if (demoMode) {
      setAiError('Demo Mode is read-only - Approve & Send is disabled.');
      return;
    }
    if (!aiPlan || !isAddress(aiPlan.to)) {
      setAiError('AI plan has an invalid recipient address. Cancel it and try again.');
      return;
    }
    const planLogId = activeAiLogId;
    if (planLogId) updateAiHistory(planLogId, { status: 'approved', decision: 'approved' });
    const approvedPlan = aiPlan;
    setAiPlan(null);
    const sentHash = await sendTx(approvedPlan.to, approvedPlan.amount);
    if (planLogId) updateAiHistory(planLogId, sentHash ? { status: 'completed', decision: 'approved', txHash: sentHash } : { status: 'error', decision: 'approved' });
  };

  const usdValue = balance ? parseFloat(balance) * price : 0;

  const shortAddr = (a: string) => (a ? `${a.slice(0, 6)}...${a.slice(-4)}` : 'Contract');

  const timeAgo = (ts: string) => {
    if (!now) return 'abhi abhi';
    const m = Math.floor((now - new Date(ts).getTime()) / 60000);
    if (m < 1) return 'abhi abhi';
    if (m < 60) return `${m} min pehle`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h} ghante pehle`;
    return `${Math.floor(h / 24)} din pehle`;
  };

  return (
    <main className="min-h-screen bg-[#050505] text-white relative">
      <div className="fixed inset-0 pointer-events-none">
        <div className="absolute -top-40 left-1/2 -translate-x-1/2 w-[900px] h-[500px] bg-purple-500/[0.07] blur-[140px] rounded-full" />
        <div className="absolute top-1/3 -left-40 w-[400px] h-[400px] bg-blue-500/[0.05] blur-[120px] rounded-full" />
        <div className="absolute bottom-0 -right-40 w-[500px] h-[400px] bg-emerald-500/[0.05] blur-[120px] rounded-full" />
        <div className="absolute inset-0 bg-[linear-gradient(to_right,rgba(255,255,255,0.025)_1px,transparent_1px),linear-gradient(to_bottom,rgba(255,255,255,0.025)_1px,transparent_1px)] bg-[size:56px_56px]" />
      </div>

      <header className="sticky top-0 z-20 border-b border-white/5 bg-black/30 backdrop-blur-2xl">
        <div className="max-w-2xl mx-auto px-4 py-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-purple-500 to-blue-600 flex items-center justify-center">
              <KeyRound className="w-4 h-4 text-white" />
            </div>
            <span className="text-sm font-semibold">VaultX</span>
          </div>
          <div className="flex items-center gap-2">
          {demoMode && <span className="rounded-lg border border-amber-300/25 bg-amber-300/[0.08] px-3 py-2 text-[10px] font-bold text-amber-200">DEMO · READ ONLY</span>}
          <button onClick={logout} className="flex items-center gap-2 px-3 py-2 rounded-xl border border-white/10 bg-white/5 text-xs font-semibold text-white/70 hover:bg-red-500/10 hover:border-red-500/30 hover:text-red-400 transition-all">
            <LogOut className="w-3.5 h-3.5" /> Logout
          </button>
          </div>
        </div>
      </header>

      <div className="relative max-w-2xl mx-auto px-4 py-8 space-y-4">
        {/* Network Switcher */}
        <div className="flex gap-2">
          {NETWORKS.map((n, i) => (
            <button
              key={n.id}
              onClick={() => { if (!demoMode) setNetIndex(i); }}
              className={`flex-1 py-2.5 rounded-xl text-xs font-bold tracking-wider transition-all ${
                i === netIndex
                  ? 'bg-gradient-to-r from-purple-500 to-blue-600 text-white shadow-lg shadow-purple-500/20'
                  : 'bg-white/5 border border-white/10 text-white/50 hover:bg-white/10'
              }`}
            >
              {n.short}
            </button>
          ))}
        </div>

        {/* Public Portfolio Card */}
        <div className="bg-white/[0.03] border border-white/[0.06] rounded-2xl p-4 backdrop-blur-xl">
          <p className="text-[10px] uppercase tracking-widest font-bold text-cyan-300/70">Built by Abbas Hussain</p>
          <p className="mt-2 text-sm font-semibold text-white/85">Full Stack AI Engineer</p>
          <p className="mt-2 text-xs leading-5 text-white/50">DevDesk V2 - 100% Live · VaultX - 100% Live · Oracle Agentic AI Foundations - 1Z0-1157-26</p>
        </div>

        {/* Balance Card */}
        <div className="bg-gradient-to-br from-purple-500/10 to-blue-600/10 border border-purple-500/20 rounded-3xl p-6 backdrop-blur-xl">
          <div className="flex items-center justify-between mb-4">
            <span className="text-xs text-white/40 uppercase tracking-widest font-bold">{network.name}</span>
            <span className="flex items-center gap-1.5 text-[10px] font-bold text-emerald-400">
              <span className="relative flex h-1.5 w-1.5">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-emerald-500"></span>
              </span>
              LIVE {network.symbol}: ${price.toLocaleString()}
            </span>
          </div>
          <div className="flex items-end gap-3 mb-1">
            <p className="text-4xl font-bold font-mono">
              {balance === null ? '...' : parseFloat(balance).toFixed(4)}
            </p>
            <span className="text-white/50 font-semibold mb-1">{network.symbol}</span>
          </div>
          <p className="text-sm text-white/40 font-mono mb-5">≈ ${usdValue.toFixed(4)} USD</p>

          <div className="flex items-center gap-2 bg-black/30 border border-white/10 rounded-xl p-3">
            <span className="font-mono text-xs text-white/60 break-all flex-1">{address}</span>
            <button onClick={copyAddress} className="p-2 rounded-lg bg-white/5 hover:bg-white/10 transition">
              {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4 text-white/60" />}
            </button>
            <a href={`${network.explorer}/address/${address}`} target="_blank" className="p-2 rounded-lg bg-white/5 hover:bg-white/10 transition">
              <ExternalLink className="w-4 h-4 text-white/60" />
            </a>
          </div>

          {/* Export Private Key */}
          {!demoMode && <div className="flex items-center gap-2 mt-3">
            <button
              onClick={() => setShowKey(!showKey)}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white/5 border border-white/10 text-[10px] font-bold text-white/60 hover:text-red-400 hover:border-red-500/30 transition"
            >
              {showKey ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
              {showKey ? 'Hide Private Key' : 'Export Private Key'}
            </button>
            {showKey && (
              <button
                onClick={copyKey}
                className="px-3 py-2 rounded-lg bg-white/5 border border-white/10 text-[10px] font-bold text-white/60 hover:text-white transition"
              >
                {copied ? '✓ Copied' : 'Copy Key'}
              </button>
            )}
          </div>}
          {!demoMode && showKey && (
            <div className="bg-red-500/10 border border-red-500/30 rounded-xl p-3 mt-2">
              <p className="text-[10px] text-red-300 mb-1 font-bold">⚠️ SECRET - kisi ko mat dikhana!</p>
              <p className="font-mono text-[10px] text-red-200 break-all">{privateKey}</p>
            </div>
          )}
        </div>

        {/* AI Assistant */}
        <div className="bg-white/[0.03] border border-cyan-400/20 rounded-3xl p-6 backdrop-blur-xl shadow-lg shadow-cyan-950/10">
          <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
            <div>
              <h2 className="flex items-center gap-2 text-sm font-bold uppercase tracking-widest text-white/70"><span className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-cyan-400/25 to-purple-500/25 text-cyan-200">✦</span> AI Assistant</h2>
              <p className="mt-2 text-xs leading-5 text-white/45">Ask about your balance, a transaction, gas, or a recipient address.</p>
            </div>
            {activity.length > 0 && <button onClick={() => { const latestTx = activity[0]; void askAi(`Explain tx ${latestTx.hash}`); }} className="rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-[11px] font-semibold text-white/65 transition hover:border-cyan-300/30 hover:text-cyan-100">Explain latest tx</button>}
          </div>
          <div className="mb-4 flex items-start gap-2 rounded-xl border border-amber-300/20 bg-amber-300/[0.06] p-3 text-[11px] leading-5 text-amber-100/75">
            <span className="shrink-0 text-amber-300">⚠</span><span><strong className="text-amber-100">TESTNET ONLY</strong> - AI never sees your Private Key. AI plans, YOU approve, then it sends.</span>
          </div>
          <form onSubmit={(event) => { event.preventDefault(); void askAi(); }} className="flex gap-2">
            <input value={aiInput} onChange={(event) => setAiInput(event.target.value)} placeholder="Mera balance kitna hai? / 0.1 POL is address pe bhejo" className="min-w-0 flex-1 rounded-xl border border-white/10 bg-black/25 px-4 py-3 text-xs text-white placeholder:text-white/30 outline-none transition focus:border-cyan-300/50" />
            <button type="submit" disabled={aiLoading || !aiInput.trim()} className="rounded-xl bg-gradient-to-r from-cyan-500 to-purple-600 px-4 py-3 text-xs font-bold transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40">{aiLoading ? 'Thinking…' : 'Ask'}</button>
          </form>
          {aiError && <p className="mt-3 rounded-xl border border-red-400/20 bg-red-400/[0.06] p-3 text-xs text-red-200">{aiError}</p>}
          {aiReply && <div className="mt-4 rounded-2xl border border-white/10 bg-black/20 p-4"><p className="text-[10px] font-bold uppercase tracking-widest text-cyan-300/70">{aiReply.type.replace('_', ' ')}</p><p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-white/80">{renderAiMessage(aiReply.message)}</p>{sourceBadge(aiReply.source, aiReply.durationMs) && <p className="mt-3 text-[10px] text-cyan-200/60">{sourceBadge(aiReply.source, aiReply.durationMs)}</p>}</div>}
          {aiPlan && (
            <div className="mt-4 rounded-2xl border border-amber-300/25 bg-amber-300/[0.06] p-4">
              <div className="flex items-center justify-between gap-3"><p className="text-xs font-bold uppercase tracking-widest text-amber-200">Transaction Plan</p><span className="rounded-full bg-amber-300/15 px-2 py-1 text-[10px] font-semibold text-amber-100">Approval required</span></div>
              <div className="mt-3 grid gap-2 text-xs sm:grid-cols-2"><p className="rounded-lg bg-black/20 p-2"><span className="text-white/40">To</span><br /><span className="break-all font-mono text-white/80">{aiPlan.to}</span></p><p className="rounded-lg bg-black/20 p-2"><span className="text-white/40">Amount</span><br /><span className="font-mono text-white/80">{aiPlan.amount} {network.symbol}</span></p><p className="rounded-lg bg-black/20 p-2"><span className="text-white/40">Gas</span><br /><span className="text-white/80">{aiPlan.gasEstimate}</span></p><p className="rounded-lg bg-black/20 p-2"><span className="text-white/40">Total</span><br /><span className="text-white/80">{aiPlan.total}</span></p></div>
              <p className="mt-3 text-xs text-amber-100/75"><strong>Risk:</strong> {aiPlan.risk}</p>
              <p className="mt-2 text-xs font-semibold text-cyan-200">Risk Score: {aiPlan.riskScore}/100 — {riskLabel(aiPlan.riskScore)}</p>
              <div className="mt-4 flex gap-2"><button onClick={() => void approveAiPlan()} disabled={demoMode || sending || aiPlan.riskScore <= 30} className="flex-1 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-600 px-3 py-3 text-xs font-bold transition hover:opacity-90 disabled:opacity-40">{demoMode ? 'Demo: Send Disabled' : 'Approve & Send'}</button><button onClick={() => { if (activeAiLogId) updateAiHistory(activeAiLogId, { status: 'rejected', decision: 'rejected' }); setAiPlan(null); }} className="rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-xs font-semibold text-white/65 transition hover:bg-white/10">Cancel</button></div>
            </div>
          )}
        </div>

        {/* AI History */}
        <div className="bg-white/[0.03] border border-white/[0.06] rounded-3xl p-6 backdrop-blur-xl">
          <div className="flex items-center justify-between gap-3 mb-5">
            <h2 className="flex items-center gap-2 text-sm font-bold uppercase tracking-widest text-white/40">
              <History className="w-4 h-4 text-cyan-400" /> AI History
            </h2>
            <button onClick={clearAiHistory} disabled={aiHistory.length === 0} className="rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-[10px] font-semibold text-white/60 transition hover:border-red-400/30 hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-30">Clear History</button>
          </div>
          {aiHistory.length === 0 ? (
            <p className="text-xs text-white/40 text-center py-4">AI prompts, Plans, approvals aur Tx Hash yahan save honge.</p>
          ) : (
            <div className="space-y-3">
              {aiHistory.slice(0, AI_HISTORY_LIMIT).map((entry) => (
                <div key={entry.id} className="rounded-xl border border-white/[0.06] bg-black/20 p-3">
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-[10px] text-white/35">{new Date(entry.createdAt).toLocaleString()} · {entry.status}{entry.decision ? ` · ${entry.decision}` : ''}</p>
                    <span className="text-[10px] uppercase tracking-wider text-cyan-300/70">{entry.responseType.replace('_', ' ')}</span>
                  </div>
                  <p className="mt-2 text-xs text-white/80 break-words">{entry.prompt}</p>
                  <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-5 text-white/50">{renderAiMessage(entry.message)}</p>
                  {sourceBadge(entry.source, entry.durationMs) && <p className="mt-2 text-[10px] text-cyan-200/60">{sourceBadge(entry.source, entry.durationMs)}</p>}
                  {entry.plan && <p className="mt-2 text-[10px] text-amber-200/75">Risk Score: {entry.plan.riskScore}/100 — {riskLabel(entry.plan.riskScore)}</p>}
                  {entry.txHash && <a href={`${entry.explorer}/tx/${entry.txHash}`} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-[10px] text-emerald-300 underline break-all">Tx Hash: {entry.txHash} <ExternalLink className="w-3 h-3" /></a>}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Faucet */}
        {balance !== null && parseFloat(balance) === 0 && (
          <div className="bg-amber-500/[0.08] border border-amber-500/20 rounded-2xl p-5 backdrop-blur-xl">
            <div className="flex items-start gap-3">
              <Droplets className="w-5 h-5 text-amber-400 flex-shrink-0 mt-0.5" />
              <div>
                <h3 className="font-semibold text-sm text-amber-300 mb-1">Free Test {network.symbol} Lein</h3>
                <p className="text-xs text-white/50 mb-3">Balance khali hai - {network.name} faucet se free test tokens lein.</p>
                <a href={network.faucet} target="_blank" className="inline-block px-3 py-1.5 rounded-lg bg-amber-500/20 border border-amber-500/30 text-[11px] font-bold text-amber-300 hover:bg-amber-500/30 transition">
                  Faucet Kholein
                </a>
              </div>
            </div>
          </div>
        )}

        {/* Send */}
        <div className="bg-white/[0.03] border border-white/[0.06] rounded-3xl p-6 backdrop-blur-xl">
          <h2 className="flex items-center gap-2 text-sm font-bold uppercase tracking-widest text-white/40 mb-5">
            <Send className="w-4 h-4 text-purple-400" /> Send {network.symbol}
          </h2>

          <div className="space-y-3 mb-4">
            <input
              type="text"
              placeholder="Recipient address (0x...)"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="w-full px-4 py-3 bg-white/5 border border-white/10 rounded-xl text-sm font-mono focus:outline-none focus:border-purple-500 transition"
            />
            <input
              type="number"
              step="any"
              placeholder={`Amount (${network.symbol})`}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="w-full px-4 py-3 bg-white/5 border border-white/10 rounded-xl text-sm font-mono focus:outline-none focus:border-purple-500 transition"
            />
          </div>

          {error && (
            <div className="bg-red-500/10 border border-red-500/30 rounded-xl p-3 mb-4">
              <p className="text-red-400 text-xs">{error}</p>
            </div>
          )}

          {txHash && (
            <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-3 mb-4">
              <p className="text-emerald-400 text-xs mb-2">✅ Transaction sent!</p>
              <a href={`${network.explorer}/tx/${txHash}`} target="_blank" className="font-mono text-[10px] text-emerald-300 underline break-all">
                {txHash}
              </a>
            </div>
          )}

          <button
            onClick={() => void sendTx()}
            disabled={sending}
            className="w-full py-3.5 rounded-xl bg-gradient-to-r from-purple-500 to-blue-600 font-bold disabled:opacity-50 hover:scale-[1.01] transition-all"
          >
            {sending ? 'Sending...' : 'Send Transaction →'}
          </button>
        </div>

        {/* Recent Activity */}
        <div className="bg-white/[0.03] border border-white/[0.06] rounded-3xl p-6 backdrop-blur-xl">
          <h2 className="flex items-center gap-2 text-sm font-bold uppercase tracking-widest text-white/40 mb-5">
            <History className="w-4 h-4 text-purple-400" /> Recent Activity
          </h2>
          {activity.length === 0 ? (
            <p className="text-xs text-white/40 text-center py-4">
              Abhi koi transaction nahi - pehli transaction bhejein!
            </p>
          ) : (
            <div className="space-y-3">
              {activity.map((tx) => {
                const isSent = (tx.from?.hash || '').toLowerCase() === address.toLowerCase();
                return (
                  <a
                    key={tx.hash}
                    href={`${network.explorer}/tx/${tx.hash}`}
                    target="_blank"
                    className="flex items-center gap-3 bg-white/[0.03] border border-white/[0.06] rounded-xl p-3 hover:bg-white/[0.06] transition"
                  >
                    <div className={`w-9 h-9 rounded-full flex items-center justify-center ${isSent ? 'bg-red-500/10 text-red-400' : 'bg-emerald-500/10 text-emerald-400'}`}>
                      {isSent ? <ArrowUpRight className="w-4 h-4" /> : <ArrowDownLeft className="w-4 h-4" />}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-bold">{isSent ? 'Sent' : 'Received'}</p>
                      <p className="text-[10px] text-white/40 font-mono">
                        {isSent ? shortAddr(tx.to?.hash || '') : shortAddr(tx.from?.hash || '')}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className={`text-xs font-bold font-mono ${isSent ? 'text-red-400' : 'text-emerald-400'}`}>
                        {isSent ? '-' : '+'}{parseFloat(formatEther(BigInt(tx.value || '0'))).toFixed(4)} {network.symbol}
                      </p>
                      <p className="text-[10px] text-white/30">{timeAgo(tx.timestamp)}</p>
                    </div>
                  </a>
                );
              })}
            </div>
          )}
        </div>

        <p className="text-center text-[11px] text-white/30 flex items-center justify-center gap-1.5">
          <Activity className="w-3 h-3" /> 3 Networks · 1 Wallet · Powered by Infura + Binance
        </p>
      </div>
    </main>
  );
}
