import { useState, type ReactNode } from "react";
import { useConnect, useConnection, useConnectors, useDisconnect } from "wagmi";
import { switchChain } from "wagmi/actions";
import { useAppKit } from "@reown/appkit/react";
import { appKitEnabled, chainById, DEFAULT_CHAIN_ID, TESTNET_IDS, wagmiConfig } from "./config";
import { errorText, go, short, toast, useActiveChain, useToasts, type VaultStatus } from "./lib";

// ───────────── Primitives ─────────────
export function Logo({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden>
      <path d="M14 30c0-9.4 8.1-16 18-16s18 6.6 18 16v8c0 7.2-6.3 12-18 12S14 45.2 14 38z" fill="#E8B04B" />
      <rect x="25" y="20" width="14" height="3.5" rx="1.75" fill="#0A1020" />
      <circle cx="32" cy="10" r="5" fill="#F5D38A" stroke="#0A1020" strokeWidth="2" />
    </svg>
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-2xl border border-line bg-panel p-5 ${className}`}>{children}</div>;
}

type BtnProps = {
  children: ReactNode;
  onClick?: () => void;
  variant?: "primary" | "ghost" | "danger" | "soft";
  disabled?: boolean;
  className?: string;
  type?: "button" | "submit";
};
export function Button({ children, onClick, variant = "primary", disabled, className = "", type = "button" }: BtnProps) {
  const v = {
    primary: "bg-gold text-ink hover:bg-gold-soft",
    soft: "bg-panel-2 text-white hover:bg-white/10 border border-line",
    ghost: "text-mute hover:text-white",
    danger: "bg-bad/15 text-bad hover:bg-bad/25 border border-bad/30",
  }[variant];
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-[15px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${v} ${className}`}
    >
      {children}
    </button>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium text-white/90">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-xs leading-relaxed text-mute">{hint}</span>}
    </label>
  );
}

export function Input(props: React.InputHTMLAttributes<HTMLInputElement> & { suffix?: string }) {
  const { suffix, className = "", ...rest } = props;
  return (
    <div className="flex items-center rounded-xl border border-line bg-ink/60 focus-within:border-gold/60">
      <input
        {...rest}
        className={`w-full bg-transparent px-4 py-3 text-[16px] text-white outline-none placeholder:text-white/25 ${className}`}
      />
      {suffix && <span className="pr-4 text-sm font-medium text-mute">{suffix}</span>}
    </div>
  );
}

export function Segmented<T extends string | number>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
}) {
  return (
    <div className="flex gap-1 rounded-xl border border-line bg-ink/60 p-1">
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          onClick={() => onChange(o.value)}
          className={`flex-1 rounded-lg px-2 py-2 text-sm font-medium transition ${
            value === o.value ? "bg-gold text-ink" : "text-mute hover:text-white"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Progress({ value }: { value: number }) {
  const pct = Math.max(0, Math.min(100, value * 100));
  return (
    <div className="h-2 overflow-hidden rounded-full bg-white/8">
      <div className="h-full rounded-full bg-gradient-to-r from-gold to-gold-soft transition-all" style={{ width: `${pct}%` }} />
    </div>
  );
}

export function StatusBadge({ s }: { s: VaultStatus }) {
  const map = {
    closed: ["Opened", "bg-white/8 text-mute"],
    unlocked: ["Ready to open", "bg-ok/15 text-ok"],
    emergencyReady: ["Emergency exit ready", "bg-warn/15 text-warn"],
    emergencyPending: ["Cooling off", "bg-warn/15 text-warn"],
    locked: ["Locked", "bg-gold/15 text-gold"],
  } as const;
  const [label, cls] = map[s.kind];
  return <span className={`shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ${cls}`}>{label}</span>;
}

export function Modal({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/60 p-3 backdrop-blur-sm sm:items-center" onClick={onClose}>
      <div className="w-full max-w-md rounded-2xl border border-line bg-panel p-5" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-lg font-semibold">{title}</h3>
          <button onClick={onClose} className="text-2xl leading-none text-mute hover:text-white" aria-label="Close">
            ×
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Spinner() {
  return <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />;
}

export function BusyOverlay({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <div className="fixed inset-x-0 bottom-0 z-50 p-3">
      <div className="mx-auto flex max-w-md items-center gap-3 rounded-2xl border border-gold/30 bg-panel-2 p-4 text-sm shadow-2xl">
        <span className="text-gold">
          <Spinner />
        </span>
        <span>{text}</span>
      </div>
    </div>
  );
}

export function Toasts() {
  const list = useToasts();
  return (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-50 flex flex-col items-center gap-2 px-3">
      {list.map((t) => (
        <div
          key={t.id}
          className={`pointer-events-auto w-full max-w-md rounded-xl border p-3 text-sm shadow-xl ${
            t.kind === "ok" ? "border-ok/30 bg-[#0f2a22] text-ok" : t.kind === "err" ? "border-bad/30 bg-[#2a1214] text-bad" : "border-line bg-panel-2"
          }`}
        >
          {t.text}
          {t.link && (
            <a href={t.link} target="_blank" rel="noreferrer" className="ml-2 underline">
              View
            </a>
          )}
        </div>
      ))}
    </div>
  );
}

// ───────────── Wallet ─────────────
function AppKitConnect({ label }: { label: string }) {
  const { open } = useAppKit();
  const { isConnected, address } = useConnection();
  return isConnected ? (
    <button onClick={() => open({ view: "Account" })} className="rounded-xl border border-line bg-panel px-3 py-2 text-sm font-medium">
      {short(address)}
    </button>
  ) : (
    <Button onClick={() => open()} className="!py-2 text-sm">
      {label}
    </Button>
  );
}

function InjectedConnect({ label }: { label: string }) {
  const connectors = useConnectors();
  const connect = useConnect();
  const { disconnect } = useDisconnect();
  const { isConnected, address } = useConnection();
  if (isConnected)
    return (
      <button
        onClick={() => disconnect()}
        title="Disconnect"
        className="rounded-xl border border-line bg-panel px-3 py-2 text-sm font-medium"
      >
        {short(address)}
      </button>
    );
  return (
    <Button
      className="!py-2 text-sm"
      onClick={async () => {
        const c = connectors[0];
        if (!c) return toast("err", "No wallet found. Open this page inside MetaMask or Trust Wallet.");
        try {
          await connect.mutateAsync({ connector: c, chainId: DEFAULT_CHAIN_ID });
        } catch (e) {
          toast("err", /provider not found/i.test(String(e)) ? "No wallet found. Open this page inside MetaMask or Trust Wallet." : errorText(e));
        }
      }}
    >
      {label}
    </Button>
  );
}

export const ConnectButton = appKitEnabled ? AppKitConnect : InjectedConnect;

export function NetworkBanner() {
  const { wrongNetwork, chainId, isConnected, walletChainId } = useActiveChain();
  if (!isConnected || (!wrongNetwork && walletChainId === chainId)) return null;
  const target = chainById(chainId);
  return (
    <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-warn/30 bg-warn/10 p-3 text-sm text-warn">
      <span>Your wallet is on another network.</span>
      <button
        className="shrink-0 rounded-lg bg-warn px-3 py-1.5 font-semibold text-ink"
        onClick={() => switchChain(wagmiConfig, { chainId }).catch((e) => toast("err", errorText(e)))}
      >
        Switch to {target?.name}
      </button>
    </div>
  );
}

export function Header() {
  const { chainId } = useActiveChain();
  return (
    <header className="mx-auto flex max-w-xl items-center justify-between px-4 pt-5 pb-3">
      <button onClick={() => go("/")} className="flex items-center gap-2.5">
        <Logo />
        <span className="text-lg font-bold tracking-tight">Hassala</span>
        {TESTNET_IDS.has(chainId) && <span className="rounded-md bg-warn/15 px-1.5 py-0.5 text-[10px] font-bold uppercase text-warn">Testnet</span>}
      </button>
      <ConnectButton label="Connect" />
    </header>
  );
}

export function Collapse({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-xl border border-line">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center justify-between px-4 py-3 text-sm font-medium">
        {title}
        <span className={`text-mute transition ${open ? "rotate-180" : ""}`}>⌄</span>
      </button>
      {open && <div className="space-y-4 border-t border-line p-4">{children}</div>}
    </div>
  );
}
