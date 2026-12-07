import { writeContract } from "wagmi/actions";
import { erc20Abi, parseUnits } from "viem";
import { Button, Card, ConnectButton, Progress, StatusBadge } from "../components";
import { chainById, TESTNET_IDS, wagmiConfig } from "../config";
import {
  fmtAmount,
  fmtDate,
  fmtDuration,
  getMeta,
  go,
  tokenOf,
  ratio,
  useActiveChain,
  useMyVaults,
  useNow,
  useTokens,
  useTx,
  vaultStatus,
  type TokenInfo,
  type Vault,
} from "../lib";

function VaultCard({ v, chainId, tokens, now }: { v: Vault; chainId: number; tokens: TokenInfo[]; now: number }) {
  const t = tokenOf(tokens, v.token);
  const s = vaultStatus(v, now);
  const name = getMeta(chainId, v.id).name || `Hassala #${v.id}`;
  const left = Number(v.unlockTime) - now;
  return (
    <button onClick={() => go(`/vault/${v.id}`)} className="block w-full text-left">
      <Card className="transition hover:border-gold/40">
        <div className="mb-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="truncate font-semibold">{name}</div>
            <div className="mt-0.5 text-xs text-mute">
              {v.unlockTime > 0n && (s.kind === "locked" ? `Opens ${fmtDate(v.unlockTime)} · in ${fmtDuration(left)}` : `Date ${fmtDate(v.unlockTime)}`)}
              {v.unlockTime > 0n && v.target > 0n && (v.requireBoth ? " and " : " or ")}
              {v.target > 0n && `goal ${fmtAmount(v.target, t.decimals)} ${t.symbol}`}
            </div>
          </div>
          <StatusBadge s={s} />
        </div>
        <div className="flex items-baseline gap-1.5">
          <span className="text-2xl font-bold">{fmtAmount(v.balance, t.decimals)}</span>
          <span className="text-sm text-mute">{t.symbol}</span>
        </div>
        {v.target > 0n && !v.closed && (
          <div className="mt-3">
            <Progress value={ratio(v.balance, v.target)} />
          </div>
        )}
      </Card>
    </button>
  );
}

function Faucet({ chainId, tokens }: { chainId: number; tokens: TokenInfo[] }) {
  const { address } = useActiveChain();
  const { run, busy } = useTx();
  const usdt = tokens.find((t) => !t.native);
  if (!TESTNET_IDS.has(chainId) || !usdt || !address) return null;
  return (
    <Button
      variant="soft"
      disabled={!!busy}
      className="w-full"
      onClick={() =>
        run(
          chainId,
          [
            {
              label: `Get 1,000 test ${usdt.symbol}`,
              send: () =>
                writeContract(wagmiConfig, {
                  address: usdt.address,
                  abi: [...erc20Abi, { type: "function", name: "mint", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] }],
                  functionName: "mint",
                  args: [address, parseUnits("1000", usdt.decimals)],
                  chainId,
                }),
            },
          ],
          `1,000 test ${usdt.symbol} added to your wallet.`
        )
      }
    >
      Get 1,000 free test {usdt.symbol}
    </Button>
  );
}

export default function Home() {
  const { chainId, hassala, address, isConnected } = useActiveChain();
  const now = useNow(chainId);
  const tokens = useTokens(chainId, hassala);
  const { vaults, loading } = useMyVaults(chainId, hassala, address);

  if (!hassala) {
    return (
      <Card>
        <h2 className="text-lg font-semibold">Not live on {chainById(chainId)?.name} yet</h2>
        <p className="mt-2 text-sm text-mute">The Hassala contract hasn't been deployed to this network.</p>
      </Card>
    );
  }

  if (!isConnected) {
    return (
      <div className="space-y-6 pt-6">
        <div className="space-y-3">
          <h1 className="text-[34px] leading-[1.1] font-extrabold tracking-tight">
            Savings you <span className="text-gold">can't touch.</span>
          </h1>
          <p className="text-[17px] leading-relaxed text-mute">
            Drop money into a hassala and it stays locked until the day you choose, or until you reach your goal. Not even we can open it.
          </p>
        </div>
        <div className="space-y-3">
          {[
            ["Locked by code", "A smart contract on Arbitrum holds the rules. No company holds your money."],
            ["Date, goal, or both", "Open it on a date, when you hit a target, or only when both are true."],
            ["A calm emergency exit", "Optional cooling-off: request it, wait a few days, then open. Impulses fade; real needs don't."],
          ].map(([t, d]) => (
            <Card key={t} className="!p-4">
              <div className="font-semibold">{t}</div>
              <div className="mt-1 text-sm text-mute">{d}</div>
            </Card>
          ))}
        </div>
        <div className="[&>button]:w-full">
          <ConnectButton label="Start saving" />
        </div>
      </div>
    );
  }

  const open = vaults.filter((v) => !v.closed);
  const totals = tokens
    .map((t) => ({ t, sum: open.filter((v) => v.token.toLowerCase() === t.address.toLowerCase()).reduce((a, v) => a + v.balance, 0n) }))
    .filter((x) => x.sum > 0n);

  return (
    <div className="space-y-5">
      <Card className="bg-gradient-to-br from-panel-2 to-panel">
        <div className="text-sm text-mute">Locked away</div>
        <div className="mt-1 space-y-0.5">
          {totals.length === 0 ? (
            <div className="text-3xl font-bold">0</div>
          ) : (
            totals.map(({ t, sum }) => (
              <div key={t.address} className="flex items-baseline gap-2">
                <span className="text-3xl font-bold">{fmtAmount(sum, t.decimals)}</span>
                <span className="text-mute">{t.symbol}</span>
              </div>
            ))
          )}
        </div>
        <div className="mt-1 text-xs text-mute">
          in {open.length} hassala{open.length === 1 ? "" : "s"}
        </div>
        <Button className="mt-5 w-full" onClick={() => go("/new")}>
          + New hassala
        </Button>
      </Card>

      <Faucet chainId={chainId} tokens={tokens} />

      <div className="space-y-3">
        {loading && <div className="text-center text-sm text-mute">Loading…</div>}
        {!loading && vaults.length === 0 && (
          <div className="rounded-2xl border border-dashed border-line p-8 text-center text-sm text-mute">
            No hassalas yet. Create your first one.
          </div>
        )}
        {[...vaults].sort((a, b) => Number(a.closed) - Number(b.closed)).map((v) => (
          <VaultCard key={String(v.id)} v={v} chainId={chainId} tokens={tokens} now={now} />
        ))}
      </div>
    </div>
  );
}
