# Hassala (حصّالة)

A non-custodial savings lock. Put money in a hassala, and it stays locked until **a date**, **a target amount**, or **both**. Nobody can open it early, not even the developer.

Deployed on Arbitrum (Ethereum Layer 2). It holds **USDT** and **ETH**.

## How it works

| Action | Who | Rule |
| --- | --- | --- |
| `createVault` | anyone | Choose token, date and/or target, AND/OR mode, optional emergency delay and beneficiary |
| `deposit` | anyone | Add funds any time (gifts allowed) |
| `withdraw` | owner | Only when unlocked, or after the emergency cooling-off has finished |
| `extendUnlockTime` / `increaseTarget` | owner | Can only make the lock stricter |
| `requestEmergencyUnlock` / `cancelEmergencyUnlock` | owner | Starts or stops a 1–365 day cooling-off, chosen at creation |
| `setBeneficiary` / `ping` | owner | Backup heir and proof of life |
| `claimAsBeneficiary` | beneficiary | After unlock **and** ≥ 1 year of owner inactivity |
| `claimFees` | fee recipient | Pulls accrued fees (fee fixed at deploy, max 1%) |

See [SECURITY.md](SECURITY.md) for the full threat model.

## Run everything from your phone (no computer needed)

1. **Create the repo:** push these files to a new GitHub repository. The **CI** workflow runs tests, fuzzing, coverage, Solhint and Slither automatically on every push.
2. **Make a fresh deployer wallet** in MetaMask or Trust Wallet. Use it only for deploying. Send it a little Arbitrum Sepolia test ETH from a faucet.
3. **Add secrets** (GitHub → repo → Settings → Secrets and variables → Actions):
   - Secret `DEPLOYER_PRIVATE_KEY`: the fresh wallet's private key.
   - Secret `ETHERSCAN_API_KEY` (optional): for Arbiscan verification. Sourcify verification needs no key.
   - Variables `FEE_BPS` (e.g. `50` = 0.5%) and `FEE_RECIPIENT` (your fee wallet).
4. **Create environments** (Settings → Environments): `arbitrumSepolia` and `arbitrumOne`. On `arbitrumOne`, enable **Required reviewers** so mainnet needs your second approval.
5. **Deploy:** Actions → **Deploy** → Run workflow → `arbitrumSepolia`. The contract addresses appear in the run summary and in the `deployment-…` artifact.

The deployer key has **no power** over the contract after deployment. There is no owner.

## Web app

The app lives in [`web/`](web/) (React + wagmi + viem). Every action happens inside the app; the wallet only asks the user to confirm.

- **Wallets:** MetaMask, Trust and any browser wallet. Add a free Reown project id as the repo variable `REOWN_PROJECT_ID` to also enable 500+ wallets via WalletConnect and **email / Google / Apple login** (an embedded non-custodial wallet; no MetaMask needed). In the Reown dashboard, allow the domain `mustafanabilios.github.io`.
- **Deploy page:** open `…/#/deploy`, connect MetaMask and press Deploy. The deployment is signed in your wallet; no private key is stored anywhere. Then put the address in `web/src/contracts/deployments.json` so every visitor uses it.
- **Test money:** on Arbitrum Sepolia the app has a "Get 1,000 free test USDT" button.
- **Hosting:** the `Publish web app` workflow publishes to GitHub Pages on every push (Settings → Pages → Source: GitHub Actions).
- **Safety:** exact-amount token approvals (never unlimited), time taken from the blockchain clock (not the phone), names stored only on the device, no backend, no analytics, no cookies.

CI also runs a real-browser end-to-end test (`web/e2e/e2e.py`) against a local chain: deploy → faucet → create → deposit → emergency exit → withdraw → goal vault → no-exit vault.

## Local commands (any machine with Node 20+)

```bash
npm ci
npm test            # unit + fuzz tests
npm run test:fuzz   # 2000 runs per property
npm run coverage
npm run lint
```

In a sandbox without internet access to solc binaries, prefix commands with `USE_SOLCJS=1` to use the bundled compiler.

## Addresses

| Network | Token | Address |
| --- | --- | --- |
| Arbitrum One | USD₮0 | `0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9` |
| Arbitrum Sepolia | Test USDT (no value) | Deployed by the script, see `deployments/arbitrumSepolia.json` |

License: MIT
