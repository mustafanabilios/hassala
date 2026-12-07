import { createConfig, http, injected, type Config } from "wagmi";
import { arbitrum, arbitrumSepolia, hardhat, type Chain } from "viem/chains";
import { isAddress, type Address } from "viem";
import { WagmiAdapter } from "@reown/appkit-adapter-wagmi";
import { createAppKit } from "@reown/appkit/react";
import committed from "./contracts/deployments.json";

// ───────────── Networks ─────────────
const LOCAL = import.meta.env.VITE_ENABLE_LOCAL === "1";

export const CHAINS: [Chain, ...Chain[]] = LOCAL ? [hardhat, arbitrumSepolia, arbitrum] : [arbitrumSepolia, arbitrum];
export const TESTNET_IDS = new Set<number>([arbitrumSepolia.id, hardhat.id]);
export const DEFAULT_CHAIN_ID: number = LOCAL
  ? hardhat.id
  : import.meta.env.VITE_DEFAULT_CHAIN === "arbitrum"
    ? arbitrum.id
    : arbitrumSepolia.id;

export const chainById = (id: number | undefined) => CHAINS.find((c) => c.id === id);
export const isSupportedChain = (id: number | undefined) => !!chainById(id);
export const explorer = (chainId: number) => chainById(chainId)?.blockExplorers?.default.url;

/** Official USD₮0 on Arbitrum One. */
export const USDT_ARBITRUM_ONE: Address = "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9";

// ───────────── Wallets ─────────────
const projectId = (import.meta.env.VITE_REOWN_PROJECT_ID as string | undefined)?.trim();
/** With a Reown project id: MetaMask & 500+ wallets + email / Google / Apple login. Without: browser wallets only. */
export const appKitEnabled = !!projectId;

function buildConfig(): Config {
  if (projectId) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const networks = CHAINS as any;
    const adapter = new WagmiAdapter({ networks, projectId, ssr: false });
    createAppKit({
      adapters: [adapter],
      networks,
      projectId,
      defaultNetwork: chainById(DEFAULT_CHAIN_ID),
      allowUnsupportedChain: false,
      metadata: {
        name: "Hassala",
        description: "Lock your savings until a date or a goal.",
        url: window.location.origin,
        icons: [new URL("icon.svg", window.location.href).href],
      },
      features: {
        email: true,
        socials: ["google", "apple"],
        emailShowWallets: true,
        analytics: false,
        swaps: false,
        onramp: false,
        send: false,
        history: false,
      },
      themeMode: "dark",
      themeVariables: { "--apkt-accent": "#E8B04B", "--apkt-border-radius-master": "3px" },
    });
    return adapter.wagmiConfig;
  }
  return createConfig({
    chains: CHAINS,
    connectors: [injected()],
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    transports: Object.fromEntries(CHAINS.map((c) => [c.id, http()])) as any,
  });
}

export const wagmiConfig = buildConfig();

// ───────────── Deployments ─────────────
export type Deployment = { hassala: Address; deployBlock?: number };

const localKey = (chainId: number) => `hassala:deployment:${chainId}`;

/**
 * Committed addresses (src/contracts/deployments.json) always win.
 * On TESTNETS ONLY, a deployment made from the Deploy page is remembered in this browser so it can be used at once.
 */
export function getDeployment(chainId: number | undefined): Deployment | null {
  if (!chainId) return null;
  const c = (committed as Record<string, Deployment | null>)[String(chainId)];
  if (c && isAddress(c.hassala)) return c;
  if (!TESTNET_IDS.has(chainId)) return null;
  try {
    const raw = localStorage.getItem(localKey(chainId));
    if (!raw) return null;
    const d = JSON.parse(raw) as Deployment;
    return isAddress(d.hassala) ? d : null;
  } catch {
    return null;
  }
}

export function saveLocalDeployment(chainId: number, d: Deployment) {
  if (!TESTNET_IDS.has(chainId)) return;
  try {
    localStorage.setItem(localKey(chainId), JSON.stringify(d));
  } catch {
    /* storage unavailable */
  }
}
