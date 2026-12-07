// Property-based (fuzz) and stateful invariant tests.
// Set FUZZ_RUNS to run more cases, e.g. FUZZ_RUNS=500 npx hardhat test test/Hassala.fuzz.test.js
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-toolbox/network-helpers");
const fc = require("fast-check");

const DAY = 24 * 60 * 60;
const NATIVE = ethers.ZeroAddress;
const RUNS = Number(process.env.FUZZ_RUNS || 60);
const FEE_BPS = 50n;

async function fixture() {
  const signers = await ethers.getSigners();
  const [, a, b, c, feeRecipient] = signers;
  const usdt = await ethers.deployContract("MockERC20", ["Tether USD", "USDT", 6]);
  const T = await usdt.getAddress();
  const hassala = await ethers.deployContract("Hassala", [[T], FEE_BPS, feeRecipient.address]);
  const H = await hassala.getAddress();
  for (const s of [a, b, c]) {
    await usdt.mint(s.address, 10n ** 30n);
    await usdt.connect(s).approve(H, ethers.MaxUint256);
  }
  return { hassala, H, usdt, T, users: [a, b, c], feeRecipient };
}

async function checkInvariants(f, openIds) {
  const { hassala, H, usdt, T } = f;
  for (const token of [NATIVE, T]) {
    const bal = token === NATIVE ? await ethers.provider.getBalance(H) : await usdt.balanceOf(H);
    const locked = await hassala.totalLocked(token);
    const fees = await hassala.feesAccrued(token);
    // Solvency: the contract always holds exactly what it owes.
    expect(bal).to.equal(locked + fees);
  }
  // totalLocked equals the sum of open vault balances.
  const sums = { [NATIVE]: 0n, [T]: 0n };
  const count = await hassala.vaultCount();
  for (let i = 0n; i < count; i++) {
    const v = await hassala.getVault(i);
    if (v.closed) {
      expect(v.balance).to.equal(0n);
    } else {
      sums[v.token] += v.balance;
    }
  }
  expect(await hassala.totalLocked(NATIVE)).to.equal(sums[NATIVE]);
  expect(await hassala.totalLocked(T)).to.equal(sums[T]);
}

describe("Hassala — fuzz & invariants", function () {
  this.timeout(600_000);

  it("isUnlocked always matches the reference model", async function () {
    const f = await loadFixture(fixture);
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          hasTime: fc.boolean(),
          lockSecs: fc.integer({ min: 1, max: 3 * 365 * DAY }),
          hasTarget: fc.boolean(),
          target: fc.bigInt({ min: 1n, max: 10n ** 12n }),
          requireBoth: fc.boolean(),
          deposit: fc.bigInt({ min: 0n, max: 2n * 10n ** 12n }),
          advance: fc.integer({ min: 0, max: 4 * 365 * DAY }),
        }),
        async (r) => {
          const hasTime = r.hasTime || !r.hasTarget; // at least one condition
          const requireBoth = r.requireBoth && hasTime && r.hasTarget;
          const now = await time.latest();
          const unlockTime = hasTime ? BigInt(now + 10 + r.lockSecs) : 0n;
          const target = r.hasTarget ? r.target : 0n;
          const [user] = f.users;
          const id = await f.hassala.vaultCount();
          await f.hassala.connect(user).createVault({
            token: f.T,
            amount: r.deposit,
            unlockTime,
            target,
            requireBoth,
            emergencyDelay: 0,
            beneficiary: NATIVE,
            inactivityPeriod: 0n,
          });
          if (r.advance > 0) await time.increase(r.advance);
          const model = (t) => {
            const timeOk = unlockTime !== 0n && t >= unlockTime;
            const targetOk = target !== 0n && r.deposit >= target;
            return requireBoth ? timeOk && targetOk : timeOk || targetOk;
          };
          const t = BigInt(await time.latest());
          expect(await f.hassala.isUnlocked(id)).to.equal(model(t));

          // The withdrawal is mined in the next block: evaluate the model at that exact timestamp.
          await time.setNextBlockTimestamp(t + 1n);
          const expected = model(t + 1n);
          const w = f.hassala.connect(user).withdraw(id, user.address);
          if (expected) {
            const fee = (r.deposit * FEE_BPS) / 10_000n;
            await expect(w).to.emit(f.hassala, "Withdrawn").withArgs(id, user.address, r.deposit - fee, fee, false);
          } else {
            await expect(w).to.be.revertedWithCustomError(f.hassala, "StillLocked");
          }
        }
      ),
      { numRuns: RUNS }
    );
    await checkInvariants(f);
  });

  it("no caller other than the owner can ever withdraw a locked or unlocked vault", async function () {
    const f = await loadFixture(fixture);
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 2 }), fc.bigInt({ min: 1n, max: 10n ** 18n }), async (who, amt) => {
        const [owner] = f.users;
        const attacker = f.users[who];
        const now = await time.latest();
        const id = await f.hassala.vaultCount();
        await f.hassala.connect(owner).createVault(
          {
            token: NATIVE,
            amount: amt,
            unlockTime: BigInt(now + DAY),
            target: 0n,
            requireBoth: false,
            emergencyDelay: DAY,
            beneficiary: NATIVE,
            inactivityPeriod: 0n,
          },
          { value: amt }
        );
        for (const fn of [
          () => f.hassala.connect(attacker).withdraw(id, attacker.address),
          () => f.hassala.connect(attacker).requestEmergencyUnlock(id),
          () => f.hassala.connect(attacker).setBeneficiary(id, attacker.address, 365 * DAY),
        ]) {
          await expect(fn()).to.be.revertedWithCustomError(f.hassala, "NotVaultOwner");
        }
        await time.increase(2 * DAY);
        await expect(f.hassala.connect(attacker).withdraw(id, attacker.address)).to.be.revertedWithCustomError(
          f.hassala,
          "NotVaultOwner"
        );
      }),
      { numRuns: Math.ceil(RUNS / 2) }
    );
    await checkInvariants(f);
  });

  it("stateful: random action sequences never break solvency or accounting", async function () {
    const actionArb = fc.oneof(
      fc.record({ kind: fc.constant("create"), user: fc.nat(2), native: fc.boolean(), amount: fc.bigInt({ min: 0n, max: 10n ** 20n }), lock: fc.integer({ min: 1, max: 90 * DAY }), target: fc.bigInt({ min: 0n, max: 10n ** 20n }), both: fc.boolean(), emergency: fc.boolean() }),
      fc.record({ kind: fc.constant("deposit"), user: fc.nat(2), pick: fc.nat(), amount: fc.bigInt({ min: 1n, max: 10n ** 20n }) }),
      fc.record({ kind: fc.constant("withdraw"), user: fc.nat(2), pick: fc.nat() }),
      fc.record({ kind: fc.constant("emergency"), user: fc.nat(2), pick: fc.nat() }),
      fc.record({ kind: fc.constant("cancel"), user: fc.nat(2), pick: fc.nat() }),
      fc.record({ kind: fc.constant("extend"), user: fc.nat(2), pick: fc.nat(), by: fc.integer({ min: 1, max: 30 * DAY }) }),
      fc.record({ kind: fc.constant("raise"), user: fc.nat(2), pick: fc.nat(), by: fc.bigInt({ min: 1n, max: 10n ** 18n }) }),
      fc.record({ kind: fc.constant("claimFees"), native: fc.boolean() }),
      fc.record({ kind: fc.constant("warp"), secs: fc.integer({ min: 1, max: 60 * DAY }) })
    );

    await fc.assert(
      fc.asyncProperty(fc.array(actionArb, { minLength: 5, maxLength: 30 }), async (actions) => {
        const f = await loadFixture(fixture);
        for (const a of actions) {
          const count = Number(await f.hassala.vaultCount());
          const pickId = (p) => (count === 0 ? 0 : p % count);
          const user = a.user !== undefined ? f.users[a.user] : undefined;
          let tx;
          switch (a.kind) {
            case "create": {
              const now = await time.latest();
              const target = a.target;
              const unlockTime = BigInt(now + 5 + a.lock);
              const requireBoth = a.both && target > 0n;
              tx = f.hassala.connect(user).createVault(
                {
                  token: a.native ? NATIVE : f.T,
                  amount: a.amount,
                  unlockTime,
                  target,
                  requireBoth,
                  emergencyDelay: a.emergency ? DAY : 0,
                  beneficiary: NATIVE,
                  inactivityPeriod: 0n,
                },
                { value: a.native ? a.amount : 0n }
              );
              break;
            }
            case "deposit": {
              if (count === 0) continue;
              const id = pickId(a.pick);
              const v = await f.hassala.getVault(id);
              tx = f.hassala.connect(user).deposit(id, a.amount, { value: v.token === NATIVE ? a.amount : 0n });
              break;
            }
            case "withdraw": {
              if (count === 0) continue;
              const id = pickId(a.pick);
              const v = await f.hassala.getVault(id);
              const tw = BigInt(await time.latest()) + 1n;
              await time.setNextBlockTimestamp(tw);
              const timeOk = v.unlockTime !== 0n && tw >= v.unlockTime;
              const targetOk = v.target !== 0n && v.balance >= v.target;
              const unlocked = v.requireBoth ? timeOk && targetOk : timeOk || targetOk;
              const emergencyReady = v.emergencyRequestedAt !== 0n && tw >= v.emergencyRequestedAt + v.emergencyDelay;
              const p = f.hassala.connect(user).withdraw(id, user.address);
              const allowed = !v.closed && v.owner === user.address && (unlocked || emergencyReady);
              if (allowed) await p;
              else await expect(p).to.be.reverted;
              continue;
            }
            case "emergency":
              if (count === 0) continue;
              tx = f.hassala.connect(user).requestEmergencyUnlock(pickId(a.pick));
              break;
            case "cancel":
              if (count === 0) continue;
              tx = f.hassala.connect(user).cancelEmergencyUnlock(pickId(a.pick));
              break;
            case "extend": {
              if (count === 0) continue;
              const id = pickId(a.pick);
              const v = await f.hassala.getVault(id);
              tx = f.hassala.connect(user).extendUnlockTime(id, v.unlockTime + BigInt(a.by));
              break;
            }
            case "raise": {
              if (count === 0) continue;
              const id = pickId(a.pick);
              const v = await f.hassala.getVault(id);
              tx = f.hassala.connect(user).increaseTarget(id, v.target + a.by);
              break;
            }
            case "claimFees":
              tx = f.hassala.connect(f.feeRecipient).claimFees(a.native ? NATIVE : f.T, f.feeRecipient.address);
              break;
            case "warp":
              await time.increase(a.secs);
              continue;
          }
          // Actions may legitimately revert (e.g. wrong owner); state must stay consistent either way.
          try {
            await (await tx).wait();
          } catch (_) {}
          await checkInvariants(f);
        }
      }),
      { numRuns: Math.max(10, Math.ceil(RUNS / 4)) }
    );
  });
});
