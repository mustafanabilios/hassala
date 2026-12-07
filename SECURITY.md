# Hassala — Security model

## What the contract guarantees

| Guarantee | How it is enforced |
| --- | --- |
| Nobody but the saver can withdraw | `onlyVaultOwner` on `withdraw`; no admin, no owner, no proxy, no `selfdestruct`, no `delegatecall` |
| The lock cannot be loosened | `extendUnlockTime` / `increaseTarget` only accept stricter values; a date cannot be added to a target-only vault and vice versa |
| Rules are fixed at deploy | Supported tokens, fee (≤ 1%) and fee recipient are immutable |
| The beneficiary cannot bypass the lock | `claimAsBeneficiary` requires the vault to be unlocked by its own rules **and** ≥ 365 days of owner inactivity after unlock |
| The fee recipient cannot block withdrawals | Fees are accrued and *pulled* with `claimFees`, never pushed |
| Re-entrancy safe | `ReentrancyGuard` + Checks-Effects-Interactions (state is closed before any transfer) |
| Accounting is exact | Deposits are credited by actual balance change; invariant `balance == totalLocked + feesAccrued` per token is fuzz-tested |
| Non-standard tokens (USDT) | OpenZeppelin `SafeERC20` |
| Funds never stuck on a bad recipient | Owner chooses `to` on withdrawal; a failing transfer reverts the whole call and the vault stays intact |

## Known, accepted risks (disclose to users)

- **Token issuer freeze:** Tether can freeze any address, including this contract. Offer ETH as an alternative.
- **Lost wallet keys:** if the owner loses their key, only the beneficiary (if set) can recover funds, after unlock + inactivity.
- **No emergency exit if disabled:** a vault created with `emergencyDelay = 0` is unbreakable until its rules are met. The UI must warn clearly.
- **Timestamps:** Arbitrum block timestamps can drift by minutes; locks are measured in days, so this is acceptable.
- **Immutability cuts both ways:** a bug cannot be patched. Mitigations: tiny code surface, 100% line coverage, fuzzing, static analysis, and a capped beta (UI-level deposit limits) before wide launch.

## Free tooling used

| Tool | Result |
| --- | --- |
| Hardhat unit tests (44) | All passing |
| Property-based fuzzing (fast-check, ≥1000 runs) + stateful invariant test | All passing |
| solidity-coverage | 100% lines / 100% functions / 96% branches on `Hassala.sol` |
| Slither 0.11.6 | 0 medium/high findings |
| Solhint (recommended rules) | 0 errors, 0 warnings |

### Slither triage

| Detector | Location | Verdict |
| --- | --- | --- |
| `arbitrary-send-eth` | `_send` | False positive. Recipient is chosen only by an authenticated owner, beneficiary or fee recipient after access checks. Suppressed inline. |
| `incorrect-equality` | `_pullDeposit` (`received == 0`) | Intentional rejection of zero-value deposits. Suppressed inline. |
| `timestamp` (informational) | lock checks | By design; day-scale locks. |
| `low-level-calls` (informational) | `_send` | Required to send native ETH; return value is checked. |

## Before mainnet (recommended, free)

1. Deploy to Arbitrum Sepolia and use it yourself for 2–4 weeks.
2. Publish the verified source and ask for free community review (e.g. post the repo on X / Ethereum security forums).
3. Optionally run Aderyn, Mythril or Medusa for a second opinion.
4. Launch with a UI-level deposit cap (e.g. 500 USDT per vault) and raise it gradually.

## Reporting a vulnerability

Please open a private GitHub security advisory on this repository. Do not open a public issue.
