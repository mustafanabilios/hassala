import { useState } from "react";
import { deployContract, getBytecode } from "wagmi/actions";
import { isAddress, keccak256, type Address } from "viem";
import { Button, Card, ConnectButton, Field, Input, Segmented } from "../components";
import { CHAINS, chainById, explorer, getDeployment, saveLocalDeployment, TESTNET_IDS, USDT_ARBITRUM_ONE, wagmiConfig, type Deployment } from "../config";
import { HASSALA_ABI, HASSALA_BYTECODE, MOCK_ABI, MOCK_BYTECODE, toast, useActiveChain, useTx } from "../lib";

const PHRASE = "I UNDERSTAND THIS IS PERMANENT";

export default function Deploy() {
  const { address, isConnected, walletChainId } = useActiveChain();
  const [target, setTarget] = useState<number>(CHAINS[0].id);
  const [feePct, setFeePct] = useState("0.5");
  const [recipient, setRecipient] = useState("");
  const [phrase, setPhrase] = useState("");
  const [result, setResult] = useState<(Deployment & { chainId: number; tokens: Address[] }) | null>(null);
  const { run, busy } = useTx();

  const chain = chainById(target)!;
  const isTestnet = TESTNET_IDS.has(target);
  const existing = getDeployment(target);
  const feeBps = Math.round(Number(feePct) * 100);
  const feeTo = (recipient.trim() || address || "") as Address;
  const fingerprint = keccak256(HASSALA_BYTECODE);

  const problems: string[] = [];
  if (!Number.isFinite(feeBps) || feeBps < 0 || feeBps > 100) problems.push("Fee must be between 0 and 1%.");
  if (feeBps > 0 && !isAddress(feeTo)) problems.push("Fee recipient must be a valid address.");
  if (!isTestnet && phrase !== PHRASE) problems.push(`Type "${PHRASE}" to deploy on mainnet.`);

  async function deploy() {
    if (!address) return;
    const tokens: Address[] = [];
    const steps = [];
    if (isTestnet) {
      steps.push({
        label: "Deploy Test USDT (no real value)",
        send: () => deployContract(wagmiConfig, { abi: MOCK_ABI, bytecode: MOCK_BYTECODE, args: ["Test USDT (no value)", "tUSDT", 6], chainId: target }),
      });
    } else {
      const code = await getBytecode(wagmiConfig, { address: USDT_ARBITRUM_ONE, chainId: target });
      if (!code || code === "0x") return toast("err", "USDT contract not found on this network.");
      tokens.push(USDT_ARBITRUM_ONE);
    }
    steps.push({
      label: "Deploy Hassala",
      send: (prev: { contractAddress?: Address | null }[]) => {
        if (isTestnet) tokens.push(prev[0].contractAddress as Address);
        return deployContract(wagmiConfig, {
          abi: HASSALA_ABI,
          bytecode: HASSALA_BYTECODE,
          args: [tokens, BigInt(feeBps), feeBps > 0 ? feeTo : "0x0000000000000000000000000000000000000000"],
          chainId: target,
        });
      },
    });
    const receipts = await run(target, steps, "Hassala deployed!");
    if (!receipts) return;
    const last = receipts[receipts.length - 1];
    const d = { hassala: last.contractAddress as Address, deployBlock: Number(last.blockNumber) };
    saveLocalDeployment(target, d);
    setResult({ ...d, chainId: target, tokens });
  }

  const json = result ? JSON.stringify({ [String(result.chainId)]: { hassala: result.hassala, deployBlock: result.deployBlock } }, null, 2) : "";

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Deploy contract</h1>
      <p className="text-sm text-mute">
        Your wallet signs the deployment. No private key ever leaves it. After deployment the contract has <b className="text-white">no owner</b>: this wallet gets no
        special power.
      </p>

      {!isConnected ? (
        <ConnectButton label="Connect MetaMask" />
      ) : (
        <Card className="space-y-5">
          <Field label="Network">
            <Segmented value={target} onChange={setTarget} options={CHAINS.map((c) => ({ value: c.id, label: c.name.replace("Arbitrum ", "Arb ") }))} />
          </Field>

          {existing && (
            <div className="rounded-xl border border-ok/30 bg-ok/10 p-3 text-sm text-ok">
              Already deployed here: <span className="break-all font-mono">{existing.hassala}</span>
            </div>
          )}

          <Field label="Fee on withdrawal" hint="Fixed forever. Max 1%. 0.5% = 50 basis points.">
            <Input inputMode="decimal" value={feePct} onChange={(e) => setFeePct(e.target.value)} suffix="%" />
          </Field>
          <Field label="Fee recipient" hint="Only this address can collect fees. Defaults to your connected wallet.">
            <Input value={recipient} onChange={(e) => setRecipient(e.target.value)} placeholder={address} spellCheck={false} />
          </Field>

          {isTestnet ? (
            <div className="rounded-xl border border-line p-3 text-xs text-mute">
              Testnet: a free test USDT is deployed first, so you can try everything without real money.
            </div>
          ) : (
            <Field label="Mainnet confirmation" hint={`Real money. Type: ${PHRASE}`}>
              <Input value={phrase} onChange={(e) => setPhrase(e.target.value)} autoCapitalize="characters" />
            </Field>
          )}

          <div className="text-[11px] break-all text-mute">
            Bytecode fingerprint: <span className="font-mono">{fingerprint}</span>
          </div>

          {problems.length > 0 && <div className="text-sm text-warn">{problems[0]}</div>}
          <Button className="w-full" disabled={problems.length > 0 || !!busy} onClick={() => deploy().catch((e) => toast("err", String(e)))}>
            Deploy to {chain.name}
          </Button>
          {walletChainId !== target && <div className="text-center text-xs text-mute">Your wallet will be asked to switch network.</div>}
        </Card>
      )}

      {result && (
        <Card className="space-y-3">
          <div className="font-semibold text-ok">Deployed ✓</div>
          <div className="text-sm">
            Hassala:{" "}
            <a className="break-all font-mono underline" target="_blank" rel="noreferrer" href={`${explorer(result.chainId)}/address/${result.hassala}`}>
              {result.hassala}
            </a>
          </div>
          {isTestnet && <div className="text-sm">Test USDT: <span className="break-all font-mono">{result.tokens[0]}</span></div>}
          <p className="text-xs text-mute">
            {isTestnet ? "This browser will use it right away. " : ""}To make it live for everyone, add this to{" "}
            <span className="font-mono">web/src/contracts/deployments.json</span>:
          </p>
          <pre className="overflow-x-auto rounded-xl bg-ink p-3 text-xs">{json}</pre>
          <Button variant="soft" className="w-full" onClick={() => navigator.clipboard?.writeText(json).then(() => toast("ok", "Copied."))}>
            Copy
          </Button>
        </Card>
      )}
    </div>
  );
}
