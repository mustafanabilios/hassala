import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useBalance, useBlock, useConnection, useReadContract, useReadContracts } from "wagmi";
import { readContract, switchChain, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { useQueryClient } from "@tanstack/react-query";
import {
  BaseError,
  ContractFunctionRevertedError,
  erc20Abi,
  formatUnits,
  parseUnits,
  zeroAddress,
  type Abi,
  type Address,
  type Hash,
  type TransactionReceipt,
} from "viem";
import artifacts from "./contracts/artifacts.json";
import { DEFAULT_CHAIN_ID, getDeployment, isSupportedChain, wagmiConfig } from "./config";

// ───────────── Contracts ─────────────
export const HASSALA_ABI = artifacts.Hassala.abi as Abi;
export const HASSALA_BYTECODE = artifacts.Hassala.bytecode as `0x${string}`;
export const MOCK_ABI = artifacts.MockERC20.abi as Abi;
export const MOCK_BYTECODE = artifacts.MockERC20.bytecode as `0x${string}`;
export const NATIVE = zeroAddress;

export type Vault = {
  id: bigint;
  owner: Address;
  token: Address;
  balance: bigint;
  target: bigint;
  unlockTime: bigint;
  emergencyRequestedAt: bigint;
  emergencyDelay: number;
  requireBoth: boolean;
  closed: boolean;
  beneficiary: Address;
  inactivityPeriod: bigint;
  lastActivity: bigint;
};

export type TokenInfo = { address: Address; symbol: string; decimals: number; native: boolean };

export const ETH_TOKEN: TokenInfo = { address: NATIVE, symbol: "ETH", decimals: 18, native: true };

// ───────────── Time & formatting ─────────────
export const DAY = 86_400;
export const YEAR = 365 * DAY;

/**
 * Current time in seconds, aligned to the BLOCKCHAIN clock (what the contract checks),
 * so a wrong phone clock can never show "ready" before the contract agrees.
 */
export function useNow(chainId?: number) {
  const block = useBlock({ chainId, query: { enabled: chainId !== undefined, refetchInterval: 30_000 } });
  const offset = block.data ? Number(block.data.timestamp) - Math.floor(block.dataUpdatedAt / 1000) : 0;
  const [tick, setTick] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setTick(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);
  return tick + offset;
}

export function fmtAmount(v: bigint, decimals: number, maxFrac?: number) {
  const frac = maxFrac ?? (decimals <= 6 ? 2 : 5);
  const n = Number(formatUnits(v, decimals));
  return n.toLocaleString("en-US", { maximumFractionDigits: frac, minimumFractionDigits: 0 });
}

export function parseAmount(s: string, decimals: number): bigint | null {
  const t = s.trim().replace(/,/g, "");
  if (!/^\d*\.?\d*$/.test(t) || t === "" || t === ".") return null;
  try {
    return parseUnits(t, decimals);
  } catch {
    return null;
  }
}

export function fmtDuration(secs: number) {
  if (secs <= 0) return "now";
  const d = Math.floor(secs / DAY);
  const h = Math.floor((secs % DAY) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (d >= 365) return `${Math.floor(d / 365)}y ${d % 365}d`;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${s}s`;
}

export const fmtDate = (sec: number | bigint) =>
  new Date(Number(sec) * 1000).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });

export const short = (a?: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");

// ───────────── Vault status (mirrors the contract exactly) ─────────────
export type VaultStatus =
  | { kind: "closed" }
  | { kind: "unlocked" }
  | { kind: "emergencyReady" }
  | { kind: "emergencyPending"; readyAt: number }
  | { kind: "locked" };

export function vaultStatus(v: Vault, now: number): VaultStatus {
  if (v.closed) return { kind: "closed" };
  const timeOk = v.unlockTime !== 0n && BigInt(now) >= v.unlockTime;
  const targetOk = v.target !== 0n && v.balance >= v.target;
  const unlocked = v.requireBoth ? timeOk && targetOk : timeOk || targetOk;
  if (unlocked) return { kind: "unlocked" };
  if (v.emergencyRequestedAt !== 0n) {
    const readyAt = Number(v.emergencyRequestedAt) + v.emergencyDelay;
    return now >= readyAt ? { kind: "emergencyReady" } : { kind: "emergencyPending", readyAt };
  }
  return { kind: "locked" };
}

// ───────────── Local, private labels (never on-chain) ─────────────
type Meta = { name?: string; createdAt?: number };
const metaKey = (chainId: number, id: bigint) => `hassala:meta:${chainId}:${id}`;
export function getMeta(chainId: number, id: bigint): Meta {
  try {
    return JSON.parse(localStorage.getItem(metaKey(chainId, id)) || "{}");
  } catch {
    return {};
  }
}
export function setMeta(chainId: number, id: bigint, m: Meta) {
  try {
    localStorage.setItem(metaKey(chainId, id), JSON.stringify({ ...getMeta(chainId, id), ...m }));
  } catch {
    /* ignore */
  }
}

// ───────────── Routing (hash based, works on GitHub Pages) ─────────────
function subscribeHash(cb: () => void) {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
}
export function useRoute() {
  const hash = useSyncExternalStore(subscribeHash, () => window.location.hash);
  return hash.replace(/^#/, "") || "/";
}
export const go = (path: string) => {
  window.location.hash = path;
  window.scrollTo({ top: 0 });
};

// ───────────── Toasts ─────────────
export type Toast = { id: number; kind: "ok" | "err" | "info"; text: string; link?: string };
let toasts: Toast[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
export function toast(kind: Toast["kind"], text: string, link?: string) {
  const id = Date.now() + Math.random();
  toasts = [...toasts, { id, kind, text, link }].slice(-1); // one message at a time
  emit();
  setTimeout(() => {
    toasts = toasts.filter((t) => t.id !== id);
    emit();
  }, kind === "err" ? 7000 : 3500);
}
export function useToasts() {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => toasts
  );
}

// ───────────── Errors → friendly text ─────────────
const FRIENDLY: Record<string, string> = {
  StillLocked: "This hassala is still locked.",
  NotVaultOwner: "Only the owner of this hassala can do that.",
  VaultClosed: "This hassala is already opened.",
  InvalidUnlockTime: "That date is not allowed (it must be later, and within 30 years).",
  InvalidTarget: "The new target must be higher than the current one.",
  NoUnlockCondition: "Choose a date, a target, or both.",
  InvalidEmergencyDelay: "Emergency delay must be between 1 and 365 days.",
  InvalidBeneficiary: "Invalid beneficiary or waiting period.",
  InvalidAmount: "Invalid amount.",
  EmergencyDisabled: "Emergency exit was disabled when this hassala was created.",
  EmergencyAlreadyRequested: "The emergency countdown is already running.",
  EmergencyNotRequested: "No emergency countdown is running.",
  OwnerStillActive: "The owner has been active recently.",
  NotBeneficiary: "You are not the beneficiary.",
  InvalidToken: "This token is not supported.",
};
export function errorText(e: unknown): string {
  if (e instanceof BaseError) {
    const revert = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName;
      if (name && FRIENDLY[name]) return FRIENDLY[name];
    }
    if (/user (rejected|denied)/i.test(e.shortMessage) || /rejected/i.test(e.message)) return "You cancelled in your wallet.";
    if (/insufficient funds/i.test(e.message)) return "Not enough ETH for the network fee.";
    return e.shortMessage;
  }
  return e instanceof Error ? e.message : String(e);
}

// ───────────── Chain & deployment ─────────────
export function useActiveChain() {
  const { chainId, isConnected, address } = useConnection();
  const active = isConnected && isSupportedChain(chainId) ? (chainId as number) : DEFAULT_CHAIN_ID;
  const deployment = getDeployment(active);
  return {
    chainId: active,
    walletChainId: chainId,
    wrongNetwork: isConnected && !isSupportedChain(chainId),
    address,
    isConnected,
    hassala: deployment?.hassala,
  };
}

// ───────────── Reads ─────────────
export function useTokens(chainId: number, hassala?: Address) {
  const supported = useReadContract({
    address: hassala,
    abi: HASSALA_ABI,
    functionName: "supportedTokens",
    chainId,
    query: { enabled: !!hassala, staleTime: Infinity },
  });
  const list = (supported.data as Address[] | undefined) ?? [];
  const meta = useReadContracts({
    contracts: list.flatMap((a) => [
      { address: a, abi: erc20Abi, functionName: "symbol", chainId } as const,
      { address: a, abi: erc20Abi, functionName: "decimals", chainId } as const,
    ]),
    query: { enabled: list.length > 0, staleTime: Infinity },
  });
  return useMemo(() => {
    const erc20: TokenInfo[] = list.map((a, i) => ({
      address: a,
      symbol: (meta.data?.[i * 2]?.result as string | undefined) ?? "…",
      decimals: Number(meta.data?.[i * 2 + 1]?.result ?? 6),
      native: false,
    }));
    return [...erc20, ETH_TOKEN];
  }, [list, meta.data]);
}

export function tokenOf(tokens: TokenInfo[], addr: Address): TokenInfo {
  return tokens.find((t) => t.address.toLowerCase() === addr.toLowerCase()) ?? { ...ETH_TOKEN, address: addr, symbol: "?" };
}

function toVault(id: bigint, r: Omit<Vault, "id">): Vault {
  return { id, ...r, emergencyDelay: Number(r.emergencyDelay) };
}

export function useMyVaults(chainId: number, hassala?: Address, owner?: Address) {
  const ids = useReadContract({
    address: hassala,
    abi: HASSALA_ABI,
    functionName: "vaultIdsOf",
    args: owner ? [owner] : undefined,
    chainId,
    query: { enabled: !!hassala && !!owner },
  });
  const idList = ((ids.data as bigint[] | undefined) ?? []).slice().reverse();
  const vaults = useReadContracts({
    contracts: idList.map((id) => ({ address: hassala!, abi: HASSALA_ABI, functionName: "getVault", args: [id], chainId })),
    query: { enabled: idList.length > 0 },
  });
  const list: Vault[] = idList
    .map((id, i) => {
      const r = vaults.data?.[i]?.result as Omit<Vault, "id"> | undefined;
      return r ? toVault(id, r) : null;
    })
    .filter((v): v is Vault => !!v);
  return { vaults: list, loading: ids.isLoading || vaults.isLoading };
}

export function useVault(chainId: number, hassala: Address | undefined, id: bigint) {
  const q = useReadContract({
    address: hassala,
    abi: HASSALA_ABI,
    functionName: "getVault",
    args: [id],
    chainId,
    query: { enabled: !!hassala, refetchInterval: 15_000 },
  });
  return { vault: q.data ? toVault(id, q.data as Omit<Vault, "id">) : undefined, loading: q.isLoading, error: q.error };
}

// ───────────── Transactions ─────────────
let busyText: string | null = null;
const busyListeners = new Set<() => void>();
function setBusy(t: string | null) {
  busyText = t;
  busyListeners.forEach((l) => l());
}
/** Global "transaction in progress" text, shown at the bottom of every page. */
export function useBusy() {
  return useSyncExternalStore(
    (cb) => {
      busyListeners.add(cb);
      return () => busyListeners.delete(cb);
    },
    () => busyText
  );
}
export type Step = { label: string; send: (previous: TransactionReceipt[]) => Promise<Hash> };

/**
 * Runs one or more wallet transactions in order. The app prepares everything;
 * the wallet only asks the user to confirm each one.
 */
export function useTx() {
  const qc = useQueryClient();
  const { chainId: walletChain } = useConnection();
  const busy = useBusy();

  const run = useCallback(
    async (chainId: number, steps: Step[], done?: string): Promise<TransactionReceipt[] | null> => {
      const receipts: TransactionReceipt[] = [];
      try {
        if (walletChain !== chainId) {
          setBusy("Switching network…");
          await switchChain(wagmiConfig, { chainId });
        }
        for (let i = 0; i < steps.length; i++) {
          const s = steps[i];
          const prefix = steps.length > 1 ? `Step ${i + 1}/${steps.length}: ` : "";
          setBusy(`${prefix}${s.label} — confirm in your wallet`);
          const hash = await s.send(receipts);
          setBusy(`${prefix}${s.label} — waiting for the network…`);
          const rc = await waitForTransactionReceipt(wagmiConfig, { hash, chainId });
          if (rc.status !== "success") throw new Error("Transaction failed on-chain.");
          receipts.push(rc);
        }
        if (done) toast("ok", done);
        return receipts;
      } catch (e) {
        toast("err", errorText(e));
        return null;
      } finally {
        setBusy(null);
        await qc.invalidateQueries();
      }
    },
    [qc, walletChain]
  );

  return { run, busy };
}

/** Exact-amount ERC-20 approval (never unlimited). Resets to 0 first if a different allowance exists (USDT rule). */
export async function approvalSteps(
  chainId: number,
  token: TokenInfo,
  owner: Address,
  spender: Address,
  amount: bigint
): Promise<Step[]> {
  if (token.native || amount === 0n) return [];
  const allowance = await readContract(wagmiConfig, {
    address: token.address,
    abi: erc20Abi,
    functionName: "allowance",
    args: [owner, spender],
    chainId,
  });
  if (allowance >= amount) return [];
  const steps: Step[] = [];
  if (allowance > 0n) {
    steps.push({
      label: `Reset ${token.symbol} permission`,
      send: () =>
        writeContract(wagmiConfig, { address: token.address, abi: erc20Abi, functionName: "approve", args: [spender, 0n], chainId }),
    });
  }
  steps.push({
    label: `Allow exactly ${fmtAmount(amount, token.decimals)} ${token.symbol}`,
    send: () =>
      writeContract(wagmiConfig, { address: token.address, abi: erc20Abi, functionName: "approve", args: [spender, amount], chainId }),
  });
  return steps;
}

/** Wallet balance of a token (or ETH). */
export function useBalanceOf(chainId: number, token: TokenInfo | undefined, owner?: Address) {
  const erc = useReadContract({
    address: token && !token.native ? token.address : undefined,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: owner ? [owner] : undefined,
    chainId,
    query: { enabled: !!token && !token.native && !!owner },
  });
  const eth = useBalance({ address: owner, chainId, query: { enabled: !!token?.native && !!owner } });
  return token?.native ? eth.data?.value : (erc.data as bigint | undefined);
}

export function useFeeBps(chainId: number, hassala?: Address) {
  const q = useReadContract({ address: hassala, abi: HASSALA_ABI, functionName: "feeBps", chainId, query: { enabled: !!hassala, staleTime: Infinity } });
  return (q.data as bigint | undefined) ?? 0n;
}

/** Exact progress ratio 0..1 from bigints (no float overflow for 18-decimal tokens). */
export const ratio = (a: bigint, b: bigint) => (b === 0n ? 0 : Number(((a > b ? b : a) * 10_000n) / b) / 10_000);
