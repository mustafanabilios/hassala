import { useMemo, useState } from "react";
import { writeContract } from "wagmi/actions";
import { isAddress, parseEventLogs, zeroAddress, type Address } from "viem";
import { Button, Card, Collapse, Field, Input, Modal, Segmented } from "../components";
import { wagmiConfig } from "../config";
import {
  DAY,
  HASSALA_ABI,
  YEAR,
  approvalSteps,
  fmtAmount,
  fmtDate,
  go,
  parseAmount,
  setMeta,
  toast,
  useActiveChain,
  useBalanceOf,
  useNow,
  useTokens,
  useTx,
} from "../lib";

type Mode = "date" | "goal" | "both";
const PRESETS = [
  { value: "1m", label: "1 mo", secs: 30 * DAY },
  { value: "3m", label: "3 mo", secs: 91 * DAY },
  { value: "6m", label: "6 mo", secs: 182 * DAY },
  { value: "1y", label: "1 yr", secs: YEAR },
  { value: "custom", label: "Date", secs: 0 },
] as const;
type Preset = (typeof PRESETS)[number]["value"];

export default function Create() {
  const { chainId, hassala, address } = useActiveChain();
  const tokens = useTokens(chainId, hassala);
  const { run, busy } = useTx();

  const [name, setName] = useState("");
  const [tokenAddr, setTokenAddr] = useState<Address | null>(null);
  const token = tokens.find((t) => t.address === tokenAddr) ?? tokens[0];
  const [mode, setMode] = useState<Mode>("date");
  const [preset, setPreset] = useState<Preset>("3m");
  const [customDate, setCustomDate] = useState("");
  const [targetStr, setTargetStr] = useState("");
  const [bothRule, setBothRule] = useState<"all" | "first">("all");
  const [amountStr, setAmountStr] = useState("");
  const [emergencyDays, setEmergencyDays] = useState(7);
  const [noExitAck, setNoExitAck] = useState(false);
  const [beneficiary, setBeneficiary] = useState("");
  const [inactivityYears, setInactivityYears] = useState(1);
  const [review, setReview] = useState(false);

  const balance = useBalanceOf(chainId, token, address);
  const chainNow = useNow(chainId);
  const usesDate = mode !== "goal";
  const usesGoal = mode !== "date";

  const unlockTime = useMemo(() => {
    if (!usesDate) return 0;
    const now = chainNow;
    if (preset === "custom") {
      if (!customDate) return null;
      const t = Math.floor(new Date(`${customDate}T00:00:00`).getTime() / 1000);
      return Number.isFinite(t) ? t : null;
    }
    return now + PRESETS.find((p) => p.value === preset)!.secs;
  }, [usesDate, preset, customDate, Math.floor(chainNow / 60)]);

  const target = usesGoal ? parseAmount(targetStr, token?.decimals ?? 6) : 0n;
  const amount = amountStr.trim() === "" ? 0n : parseAmount(amountStr, token?.decimals ?? 6);

  const errors: string[] = [];
  const now = chainNow;
  if (usesDate && (unlockTime === null || unlockTime <= now + 60)) errors.push("Pick a date in the future.");
  if (usesDate && unlockTime && unlockTime > now + 30 * YEAR) errors.push("The date can be at most 30 years away.");
  if (usesGoal && (!target || target === 0n)) errors.push("Enter a goal amount.");
  if (amount === null) errors.push("Enter a valid starting amount.");
  if (amount && balance !== undefined && amount > balance) errors.push(`Not enough ${token?.symbol} in your wallet.`);
  if (emergencyDays === 0 && !noExitAck) errors.push("Confirm that you understand there is no early exit.");
  const benef = beneficiary.trim();
  if (benef && (!isAddress(benef) || benef.toLowerCase() === address?.toLowerCase())) errors.push("Beneficiary must be another valid wallet address.");

  if (!hassala || !token) return null;

  async function submit() {
    if (!address || !hassala || !token || errors.length) return;
    setReview(false);
    const params = {
      token: token.address,
      amount: amount ?? 0n,
      unlockTime: BigInt(usesDate ? unlockTime! : 0),
      target: target ?? 0n,
      requireBoth: mode === "both" && bothRule === "all",
      emergencyDelay: emergencyDays * DAY,
      beneficiary: (benef || zeroAddress) as Address,
      inactivityPeriod: BigInt(benef ? inactivityYears * YEAR : 0),
    };
    const steps = [
      ...(await approvalSteps(chainId, token, address, hassala, params.amount)),
      {
        label: "Create your hassala",
        send: () =>
          writeContract(wagmiConfig, {
            address: hassala,
            abi: HASSALA_ABI,
            functionName: "createVault",
            args: [params],
            value: token.native ? params.amount : 0n,
            chainId,
          }),
      },
    ];
    const receipts = await run(chainId, steps, "Your hassala is locked. 🔒");
    if (!receipts) return;
    const logs = parseEventLogs({ abi: HASSALA_ABI, logs: receipts[receipts.length - 1].logs, eventName: "VaultCreated" });
    const id = (logs[0] as unknown as { args: { id: bigint } } | undefined)?.args.id;
    if (id === undefined) return go("/");
    setMeta(chainId, id, { name: name.trim() || undefined, createdAt: Math.floor(Date.now() / 1000) });
    go(`/vault/${id}`);
  }

  const sym = token.symbol;
  return (
    <div className="space-y-4">
      <button onClick={() => go("/")} className="text-sm text-mute hover:text-white">
        ← Back
      </button>
      <h1 className="text-2xl font-bold">New hassala</h1>

      <Card className="space-y-5">
        <Field label="What are you saving for?" hint="Only stored on this device. Never on the blockchain.">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="New laptop, wedding, emergency fund…" maxLength={40} />
        </Field>

        <Field label="Currency">
          <Segmented value={token.address} onChange={(v) => setTokenAddr(v)} options={tokens.map((t) => ({ value: t.address, label: t.symbol }))} />
        </Field>

        <Field label="It opens when…">
          <Segmented
            value={mode}
            onChange={setMode}
            options={[
              { value: "date", label: "A date" },
              { value: "goal", label: "A goal" },
              { value: "both", label: "Both" },
            ]}
          />
        </Field>

        {usesDate && (
          <Field label="Lock until" hint={unlockTime ? `Opens on ${fmtDate(unlockTime)}` : undefined}>
            <Segmented value={preset} onChange={setPreset} options={PRESETS.map((p) => ({ value: p.value, label: p.label }))} />
            {preset === "custom" && (
              <div className="mt-2">
                <Input type="date" value={customDate} onChange={(e) => setCustomDate(e.target.value)} />
              </div>
            )}
          </Field>
        )}

        {usesGoal && (
          <Field label="Goal amount">
            <Input inputMode="decimal" value={targetStr} onChange={(e) => setTargetStr(e.target.value)} placeholder="1,000" suffix={sym} />
          </Field>
        )}

        {mode === "both" && (
          <Field label="Rule">
            <Segmented
              value={bothRule}
              onChange={setBothRule}
              options={[
                { value: "all", label: "Both must be met" },
                { value: "first", label: "Whichever first" },
              ]}
            />
          </Field>
        )}

        <Field
          label="Put in now (optional)"
          hint={balance !== undefined ? `Wallet: ${fmtAmount(balance, token.decimals)} ${sym}. You can add more any time.` : "You can add more any time."}
        >
          <Input inputMode="decimal" value={amountStr} onChange={(e) => setAmountStr(e.target.value)} placeholder="0" suffix={sym} />
        </Field>

        <Field
          label="Emergency exit"
          hint={
            emergencyDays > 0
              ? `If you really need it, request it, wait ${emergencyDays} days, then open. You can cancel while waiting. No penalty.`
              : "No early exit at all. Funds open only by your rules."
          }
        >
          <Segmented
            value={emergencyDays}
            onChange={(v) => {
              setEmergencyDays(v);
              setNoExitAck(false);
            }}
            options={[
              { value: 3, label: "3 days" },
              { value: 7, label: "1 week" },
              { value: 30, label: "1 month" },
              { value: 0, label: "None" },
            ]}
          />
          {emergencyDays === 0 && (
            <label className="mt-3 flex items-start gap-2 rounded-xl border border-bad/30 bg-bad/10 p-3 text-sm text-bad">
              <input type="checkbox" checked={noExitAck} onChange={(e) => setNoExitAck(e.target.checked)} className="mt-0.5" />
              I understand I can't open this early for any reason, including emergencies.
            </label>
          )}
        </Field>

        <Collapse title="Backup beneficiary (optional)">
          <Field label="Wallet address" hint="Can claim only after the hassala is unlocked AND you've been inactive for the period below.">
            <Input value={beneficiary} onChange={(e) => setBeneficiary(e.target.value)} placeholder="0x…" spellCheck={false} />
          </Field>
          <Field label="After inactivity of">
            <Segmented
              value={inactivityYears}
              onChange={setInactivityYears}
              options={[
                { value: 1, label: "1 year" },
                { value: 2, label: "2 years" },
                { value: 5, label: "5 years" },
              ]}
            />
          </Field>
        </Collapse>

        {errors.length > 0 && (amountStr || targetStr || customDate) && <div className="text-sm text-warn">{errors[0]}</div>}

        <Button className="w-full" disabled={errors.length > 0 || !!busy} onClick={() => setReview(true)}>
          Review
        </Button>
      </Card>

      <Modal open={review} onClose={() => setReview(false)} title="Lock it in?">
        <div className="space-y-2 text-sm">
          {[
            ["Saving for", name.trim() || "—"],
            ["Currency", sym],
            ...(usesDate && unlockTime ? [["Unlock date", fmtDate(unlockTime)]] : []),
            ...(usesGoal && target ? [["Goal", `${fmtAmount(target, token.decimals)} ${sym}`]] : []),
            ...(mode === "both" ? [["Rule", bothRule === "all" ? "Both must be met" : "Whichever comes first"]] : []),
            ["Starting amount", `${fmtAmount(amount ?? 0n, token.decimals)} ${sym}`],
            ["Emergency exit", emergencyDays ? `${emergencyDays}-day cooling-off` : "None"],
            ...(benef ? [["Beneficiary", `${benef.slice(0, 8)}… after ${inactivityYears}y inactive`]] : []),
          ].map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4 border-b border-line pb-2">
              <span className="text-mute">{k}</span>
              <span className="text-right font-medium">{v}</span>
            </div>
          ))}
        </div>
        <p className="mt-4 text-xs leading-relaxed text-mute">
          These rules are written to the blockchain and can only be made stricter later, never looser. Your wallet will ask you to confirm
          {token.native || !amount ? " once." : " the exact amount, then the lock."}
        </p>
        <Button
          className="mt-4 w-full"
          onClick={() => submit().catch((e) => toast("err", String(e)))}
        >
          Confirm & lock
        </Button>
      </Modal>
    </div>
  );
}
