import { useState } from "react";
import { writeContract } from "wagmi/actions";
import { isAddress, zeroAddress, type Address } from "viem";
import { Button, Card, Collapse, Field, Input, Modal, Progress, Segmented, StatusBadge } from "../components";
import { explorer, wagmiConfig } from "../config";
import {
  DAY,
  HASSALA_ABI,
  YEAR,
  approvalSteps,
  fmtAmount,
  fmtDate,
  fmtDuration,
  getMeta,
  go,
  parseAmount,
  setMeta,
  short,
  toast,
  tokenOf,
  ratio,
  useActiveChain,
  useBalanceOf,
  useFeeBps,
  useNow,
  useTokens,
  useTx,
  useVault,
  vaultStatus,
  type Step,
} from "../lib";

export default function VaultPage({ id }: { id: bigint }) {
  const { chainId, hassala, address } = useActiveChain();
  const tokens = useTokens(chainId, hassala);
  const { vault: v, loading } = useVault(chainId, hassala, id);
  const now = useNow(chainId);
  const feeBps = useFeeBps(chainId, hassala);
  const { run, busy } = useTx();
  const t = v ? tokenOf(tokens, v.token) : undefined;
  const balance = useBalanceOf(chainId, t, address);

  const [depositStr, setDepositStr] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmEmergency, setConfirmEmergency] = useState(false);
  const [newDate, setNewDate] = useState("");
  const [newTarget, setNewTarget] = useState("");
  const [benef, setBenef] = useState("");
  const [benefYears, setBenefYears] = useState(1);
  const [, force] = useState(0);

  if (!hassala) return null;
  if (loading) return <div className="pt-10 text-center text-mute">Loading…</div>;
  if (!v || !t) return <Card>This hassala doesn't exist on this network.</Card>;

  const s = vaultStatus(v, now);
  const isOwner = !!address && address.toLowerCase() === v.owner.toLowerCase();
  const isBeneficiary = !!address && v.beneficiary !== zeroAddress && address.toLowerCase() === v.beneficiary.toLowerCase();
  const meta = getMeta(chainId, id);
  const name = meta.name || `Hassala #${id}`;
  const sym = t.symbol;
  const fee = (v.balance * feeBps) / 10_000n;
  const canOpen = isOwner && (s.kind === "unlocked" || s.kind === "emergencyReady");
  const depositAmt = parseAmount(depositStr, t.decimals);
  const call = (functionName: string, args: unknown[], value?: bigint) => () =>
    writeContract(wagmiConfig, { address: hassala, abi: HASSALA_ABI, functionName, args, value, chainId });
  const tx = (steps: Step[], done: string) => run(chainId, steps, done);

  const inactiveSince = Math.max(Number(v.lastActivity), Number(v.unlockTime));
  const benefReadyAt = inactiveSince + Number(v.inactivityPeriod);

  async function deposit() {
    if (!address || !depositAmt || !t || !v) return;
    const steps = [
      ...(await approvalSteps(chainId, t, address, hassala!, depositAmt)),
      { label: `Add ${fmtAmount(depositAmt, t.decimals)} ${t.symbol}`, send: call("deposit", [id, depositAmt], t.native ? depositAmt : 0n) },
    ];
    if (await tx(steps, "Added to your hassala.")) setDepositStr("");
  }

  return (
    <div className="space-y-4">
      <button onClick={() => go("/")} className="text-sm text-mute hover:text-white">
        ← My hassalas
      </button>

      <Card className="bg-gradient-to-br from-panel-2 to-panel">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            {isOwner ? (
              <input
                defaultValue={meta.name || ""}
                placeholder={name}
                onBlur={(e) => {
                  setMeta(chainId, id, { name: e.target.value.trim() || undefined });
                  force((x) => x + 1);
                }}
                className="w-full bg-transparent text-lg font-semibold outline-none placeholder:text-white"
                aria-label="Name"
              />
            ) : (
              <div className="text-lg font-semibold">{name}</div>
            )}
            <div className="text-xs text-mute">Owner {short(v.owner)}</div>
          </div>
          <StatusBadge s={s} />
        </div>

        <div className="mt-5 flex items-baseline gap-2">
          <span className="text-4xl font-extrabold tracking-tight">{fmtAmount(v.balance, t.decimals)}</span>
          <span className="text-mute">{sym}</span>
        </div>

        <div className="mt-4 space-y-3 text-sm">
          {v.target > 0n && (
            <div>
              <div className="mb-1.5 flex justify-between text-mute">
                <span>Goal</span>
                <span>
                  {fmtAmount(v.balance, t.decimals)} / {fmtAmount(v.target, t.decimals)} {sym}
                </span>
              </div>
              <Progress value={ratio(v.balance, v.target)} />
            </div>
          )}
          {v.unlockTime > 0n && (
            <div className="flex justify-between text-mute">
              <span>Unlock date</span>
              <span className="text-white">
                {fmtDate(v.unlockTime)}
                {Number(v.unlockTime) > now && <span className="text-mute"> · {fmtDuration(Number(v.unlockTime) - now)}</span>}
              </span>
            </div>
          )}
          {v.unlockTime > 0n && v.target > 0n && (
            <div className="flex justify-between text-mute">
              <span>Rule</span>
              <span className="text-white">{v.requireBoth ? "Date and goal" : "Date or goal, whichever first"}</span>
            </div>
          )}
          <div className="flex justify-between text-mute">
            <span>Emergency exit</span>
            <span className="text-white">{v.emergencyDelay ? `${Math.round(v.emergencyDelay / DAY)}-day cooling-off` : "None"}</span>
          </div>
        </div>

        {s.kind === "emergencyPending" && (
          <div className="mt-4 rounded-xl border border-warn/30 bg-warn/10 p-3 text-sm text-warn">
            Cooling off: you can open it in <b>{fmtDuration(s.readyAt - now)}</b>.
          </div>
        )}

        {canOpen && (
          <Button className="mt-5 w-full" onClick={() => setConfirmOpen(true)} disabled={!!busy}>
            Open hassala
          </Button>
        )}
      </Card>

      {!v.closed && (
        <Card className="space-y-3">
          <div className="font-semibold">{isOwner ? "Add money" : "Add to this hassala"}</div>
          {!isOwner && <p className="text-xs text-mute">You're adding to someone else's hassala. Only its owner can open it.</p>}
          <Input inputMode="decimal" value={depositStr} onChange={(e) => setDepositStr(e.target.value)} placeholder="0" suffix={sym} />
          {balance !== undefined && address && (
            <div className="text-xs text-mute">
              Wallet: {fmtAmount(balance, t.decimals)} {sym}
            </div>
          )}
          <Button
            className="w-full"
            variant="soft"
            disabled={!address || !depositAmt || (balance !== undefined && depositAmt > balance) || !!busy}
            onClick={() => deposit().catch((e) => toast("err", String(e)))}
          >
            {address ? "Add" : "Connect a wallet to add"}
          </Button>
        </Card>
      )}

      {isOwner && !v.closed && (
        <>
          {s.kind === "locked" && v.emergencyDelay > 0 && (
            <Card className="space-y-3">
              <div className="font-semibold">Emergency exit</div>
              <p className="text-sm text-mute">
                Starts a {Math.round(v.emergencyDelay / DAY)}-day countdown. When it ends you can open this hassala. Cancel any time.
              </p>
              <Button variant="danger" className="w-full" disabled={!!busy} onClick={() => setConfirmEmergency(true)}>
                Request emergency exit
              </Button>
            </Card>
          )}
          {(s.kind === "emergencyPending" || s.kind === "emergencyReady") && (
            <Card className="space-y-3">
              <div className="font-semibold">Changed your mind?</div>
              <Button
                variant="soft"
                className="w-full"
                disabled={!!busy}
                onClick={() => tx([{ label: "Cancel emergency exit", send: call("cancelEmergencyUnlock", [id]) }], "Emergency exit cancelled. Stay strong 💪")}
              >
                Cancel emergency exit
              </Button>
            </Card>
          )}

          {(v.unlockTime > 0n || v.target > 0n) && (
            <Collapse title="Make it stricter">
              {v.unlockTime > 0n && (
                <Field label="Push the unlock date later">
                  <Input type="date" value={newDate} onChange={(e) => setNewDate(e.target.value)} />
                  <Button
                    variant="soft"
                    className="mt-2 w-full"
                    disabled={!newDate || !!busy}
                    onClick={() => {
                      const ts = Math.floor(new Date(`${newDate}T00:00:00`).getTime() / 1000);
                      if (ts <= Number(v.unlockTime)) return toast("err", "The new date must be later than the current one.");
                      tx([{ label: "Extend lock", send: call("extendUnlockTime", [id, BigInt(ts)]) }], "Unlock date extended.");
                    }}
                  >
                    Extend
                  </Button>
                </Field>
              )}
              {v.target > 0n && (
                <Field label="Raise the goal">
                  <Input inputMode="decimal" value={newTarget} onChange={(e) => setNewTarget(e.target.value)} placeholder={fmtAmount(v.target, t.decimals)} suffix={sym} />
                  <Button
                    variant="soft"
                    className="mt-2 w-full"
                    disabled={!!busy}
                    onClick={() => {
                      const nt = parseAmount(newTarget, t.decimals);
                      if (!nt || nt <= v.target) return toast("err", "The new goal must be higher than the current one.");
                      tx([{ label: "Raise goal", send: call("increaseTarget", [id, nt]) }], "Goal raised.");
                    }}
                  >
                    Raise goal
                  </Button>
                </Field>
              )}
            </Collapse>
          )}

          <Collapse title={v.beneficiary === zeroAddress ? "Add a backup beneficiary" : `Beneficiary: ${short(v.beneficiary)}`}>
            {v.beneficiary !== zeroAddress && (
              <div className="text-sm text-mute">
                Can claim after unlock and {Number(v.inactivityPeriod) / YEAR} year(s) of your inactivity. Any action you take here resets the clock.
              </div>
            )}
            <Field label="Wallet address">
              <Input value={benef} onChange={(e) => setBenef(e.target.value)} placeholder="0x…" spellCheck={false} />
            </Field>
            <Segmented
              value={benefYears}
              onChange={setBenefYears}
              options={[
                { value: 1, label: "1 year" },
                { value: 2, label: "2 years" },
                { value: 5, label: "5 years" },
              ]}
            />
            <div className="flex gap-2">
              <Button
                variant="soft"
                className="flex-1"
                disabled={!!busy}
                onClick={() => {
                  if (!isAddress(benef) || benef.toLowerCase() === address?.toLowerCase()) return toast("err", "Enter another valid wallet address.");
                  tx([{ label: "Set beneficiary", send: call("setBeneficiary", [id, benef as Address, BigInt(benefYears * YEAR)]) }], "Beneficiary saved.");
                }}
              >
                Save
              </Button>
              {v.beneficiary !== zeroAddress && (
                <>
                  <Button variant="soft" disabled={!!busy} onClick={() => tx([{ label: "Proof of life", send: call("ping", [id]) }], "Clock reset.")}>
                    I'm here
                  </Button>
                  <Button
                    variant="danger"
                    disabled={!!busy}
                    onClick={() => tx([{ label: "Remove beneficiary", send: call("setBeneficiary", [id, zeroAddress, 0n]) }], "Beneficiary removed.")}
                  >
                    Remove
                  </Button>
                </>
              )}
            </div>
          </Collapse>
        </>
      )}

      {isBeneficiary && !v.closed && (
        <Card className="space-y-3">
          <div className="font-semibold">You are the beneficiary</div>
          {s.kind !== "unlocked" ? (
            <p className="text-sm text-mute">This hassala is still locked by its rules.</p>
          ) : now < benefReadyAt ? (
            <p className="text-sm text-mute">The owner was active recently. You can claim in {fmtDuration(benefReadyAt - now)}.</p>
          ) : (
            <Button
              className="w-full"
              disabled={!!busy}
              onClick={() => tx([{ label: "Claim as beneficiary", send: call("claimAsBeneficiary", [id, address]) }], "Claimed.")}
            >
              Claim {fmtAmount(v.balance - fee, t.decimals)} {sym}
            </Button>
          )}
        </Card>
      )}

      <div className="flex items-center justify-between px-1 text-xs text-mute">
        <button
          onClick={() => {
            navigator.clipboard?.writeText(window.location.href).then(() => toast("ok", "Link copied. Anyone can use it to add to this hassala."));
          }}
          className="underline"
        >
          Copy gift link
        </button>
        {explorer(chainId) && (
          <a className="underline" target="_blank" rel="noreferrer" href={`${explorer(chainId)}/address/${hassala}`}>
            Contract ↗
          </a>
        )}
      </div>

      <Modal open={confirmOpen} onClose={() => setConfirmOpen(false)} title="Open your hassala">
        <div className="space-y-2 text-sm">
          <div className="flex justify-between">
            <span className="text-mute">Balance</span>
            <span>
              {fmtAmount(v.balance, t.decimals, 6)} {sym}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-mute">Service fee ({Number(feeBps) / 100}%)</span>
            <span>
              −{fmtAmount(fee, t.decimals, 6)} {sym}
            </span>
          </div>
          <div className="flex justify-between border-t border-line pt-2 font-semibold">
            <span>You receive</span>
            <span>
              {fmtAmount(v.balance - fee, t.decimals, 6)} {sym}
            </span>
          </div>
          <div className="pt-1 text-xs text-mute">Sent to your connected wallet {short(address)}. The whole balance is withdrawn and this hassala closes.</div>
        </div>
        <Button
          className="mt-4 w-full"
          onClick={() => {
            setConfirmOpen(false);
            tx([{ label: "Open hassala", send: call("withdraw", [id, address]) }], "Opened! The money is in your wallet. 🎉");
          }}
        >
          Open & withdraw
        </Button>
      </Modal>

      <Modal open={confirmEmergency} onClose={() => setConfirmEmergency(false)} title="Are you sure?">
        <p className="text-sm leading-relaxed text-mute">
          You set this rule to protect yourself from moments like this. If it's a real need, start the {Math.round(v.emergencyDelay / DAY)}-day countdown. If it's an
          impulse, it will pass before the countdown does.
        </p>
        <div className="mt-4 flex gap-2">
          <Button variant="soft" className="flex-1" onClick={() => setConfirmEmergency(false)}>
            Keep it locked
          </Button>
          <Button
            variant="danger"
            className="flex-1"
            onClick={() => {
              setConfirmEmergency(false);
              tx([{ label: "Start emergency countdown", send: call("requestEmergencyUnlock", [id]) }], "Countdown started.");
            }}
          >
            Start countdown
          </Button>
        </div>
      </Modal>
    </div>
  );
}
