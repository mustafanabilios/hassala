const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-toolbox/network-helpers");

const DAY = 24 * 60 * 60;
const YEAR = 365 * DAY;
const NATIVE = ethers.ZeroAddress;
const FEE_BPS = 50n; // 0.5%
const U = (n) => ethers.parseUnits(String(n), 6); // USDT has 6 decimals

async function deployFixture() {
  const [deployer, alice, bob, carol, feeRecipient] = await ethers.getSigners();

  const usdt = await ethers.deployContract("MockERC20", ["Tether USD", "USDT", 6]);
  const noRet = await ethers.deployContract("NoReturnToken");
  const feeTok = await ethers.deployContract("FeeOnTransferToken");
  const hassala = await ethers.deployContract("Hassala", [
    [await usdt.getAddress(), await noRet.getAddress(), await feeTok.getAddress()],
    FEE_BPS,
    feeRecipient.address,
  ]);
  const H = await hassala.getAddress();

  for (const s of [alice, bob, carol]) {
    await usdt.mint(s.address, U(1_000_000));
    await usdt.connect(s).approve(H, ethers.MaxUint256);
    await noRet.mint(s.address, U(1_000_000));
    await noRet.connect(s).approve(H, ethers.MaxUint256);
    await feeTok.mint(s.address, U(1_000_000));
    await feeTok.connect(s).approve(H, ethers.MaxUint256);
  }
  return { hassala, H, usdt, noRet, feeTok, deployer, alice, bob, carol, feeRecipient };
}

async function params(overrides = {}) {
  const now = await time.latest();
  return {
    token: NATIVE,
    amount: 0n,
    unlockTime: BigInt(now + 30 * DAY),
    target: 0n,
    requireBoth: false,
    emergencyDelay: 0,
    beneficiary: NATIVE,
    inactivityPeriod: 0n,
    ...overrides,
  };
}

async function create(hassala, signer, overrides = {}) {
  const p = await params(overrides);
  const value = p.token === NATIVE ? p.amount : 0n;
  const id = await hassala.vaultCount();
  await hassala.connect(signer).createVault(p, { value });
  return id;
}

async function expectSolvent(f) {
  const { hassala, H, usdt } = f;
  const ethBal = await ethers.provider.getBalance(H);
  expect(ethBal).to.equal((await hassala.totalLocked(NATIVE)) + (await hassala.feesAccrued(NATIVE)));
  const uBal = await usdt.balanceOf(H);
  expect(uBal).to.equal(
    (await hassala.totalLocked(await usdt.getAddress())) + (await hassala.feesAccrued(await usdt.getAddress()))
  );
}

describe("Hassala", function () {
  describe("constructor", function () {
    it("stores immutable config and supported tokens", async function () {
      const f = await loadFixture(deployFixture);
      expect(await f.hassala.feeBps()).to.equal(FEE_BPS);
      expect(await f.hassala.feeRecipient()).to.equal(f.feeRecipient.address);
      expect(await f.hassala.isSupportedToken(await f.usdt.getAddress())).to.equal(true);
      expect((await f.hassala.supportedTokens()).length).to.equal(3);
    });

    it("rejects fee above 1%", async function () {
      const [a] = await ethers.getSigners();
      const F = await ethers.getContractFactory("Hassala");
      await expect(ethers.deployContract("Hassala", [[], 101, a.address])).to.be.revertedWithCustomError(F, "InvalidFee");
    });

    it("rejects fee without recipient, allows zero fee without recipient", async function () {
      const F = await ethers.getContractFactory("Hassala");
      await expect(ethers.deployContract("Hassala", [[], 10, NATIVE])).to.be.revertedWithCustomError(F, "InvalidFee");
      const h = await ethers.deployContract("Hassala", [[], 0, NATIVE]);
      expect(await h.feeBps()).to.equal(0n);
    });

    it("rejects zero, non-contract and duplicate tokens", async function () {
      const [a] = await ethers.getSigners();
      const F = await ethers.getContractFactory("Hassala");
      const t = await ethers.deployContract("MockERC20", ["T", "T", 6]);
      const T = await t.getAddress();
      await expect(ethers.deployContract("Hassala", [[NATIVE], 0, NATIVE])).to.be.revertedWithCustomError(F, "InvalidToken");
      await expect(ethers.deployContract("Hassala", [[a.address], 0, NATIVE])).to.be.revertedWithCustomError(F, "InvalidToken");
      await expect(ethers.deployContract("Hassala", [[T, T], 0, NATIVE])).to.be.revertedWithCustomError(F, "InvalidToken");
    });

    it("has no receive/fallback: plain ETH transfers revert", async function () {
      const f = await loadFixture(deployFixture);
      await expect(f.alice.sendTransaction({ to: f.H, value: 1n })).to.be.reverted;
    });
  });

  describe("createVault", function () {
    it("creates a native vault with initial deposit", async function () {
      const f = await loadFixture(deployFixture);
      const id = await create(f.hassala, f.alice, { amount: ethers.parseEther("1") });
      const v = await f.hassala.getVault(id);
      expect(v.owner).to.equal(f.alice.address);
      expect(v.balance).to.equal(ethers.parseEther("1"));
      expect(await f.hassala.totalLocked(NATIVE)).to.equal(ethers.parseEther("1"));
      expect(await f.hassala.vaultIdsOf(f.alice.address)).to.deep.equal([id]);
      await expectSolvent(f);
    });

    it("creates a USDT vault with initial deposit", async function () {
      const f = await loadFixture(deployFixture);
      const id = await create(f.hassala, f.alice, { token: await f.usdt.getAddress(), amount: U(100) });
      expect((await f.hassala.getVault(id)).balance).to.equal(U(100));
      expect(await f.usdt.balanceOf(f.H)).to.equal(U(100));
    });

    it("creates an empty vault", async function () {
      const f = await loadFixture(deployFixture);
      const id = await create(f.hassala, f.alice);
      expect((await f.hassala.getVault(id)).balance).to.equal(0n);
    });

    it("rejects unsupported token", async function () {
      const f = await loadFixture(deployFixture);
      const other = await ethers.deployContract("MockERC20", ["X", "X", 6]);
      await expect(create(f.hassala, f.alice, { token: await other.getAddress() })).to.be.revertedWithCustomError(
        f.hassala,
        "InvalidToken"
      );
    });

    it("rejects unlock time in the past, now, or beyond 30 years", async function () {
      const f = await loadFixture(deployFixture);
      const now = await time.latest();
      await expect(create(f.hassala, f.alice, { unlockTime: BigInt(now - 1) })).to.be.revertedWithCustomError(
        f.hassala,
        "InvalidUnlockTime"
      );
      await expect(create(f.hassala, f.alice, { unlockTime: BigInt(now + 31 * YEAR) })).to.be.revertedWithCustomError(
        f.hassala,
        "InvalidUnlockTime"
      );
    });

    it("requires at least one unlock condition", async function () {
      const f = await loadFixture(deployFixture);
      await expect(create(f.hassala, f.alice, { unlockTime: 0n, target: 0n })).to.be.revertedWithCustomError(
        f.hassala,
        "NoUnlockCondition"
      );
    });

    it("requireBoth needs both a date and a target", async function () {
      const f = await loadFixture(deployFixture);
      await expect(create(f.hassala, f.alice, { requireBoth: true, target: 0n })).to.be.revertedWithCustomError(
        f.hassala,
        "NoUnlockCondition"
      );
      await expect(
        create(f.hassala, f.alice, { requireBoth: true, unlockTime: 0n, target: 10n })
      ).to.be.revertedWithCustomError(f.hassala, "NoUnlockCondition");
    });

    it("validates emergency delay range", async function () {
      const f = await loadFixture(deployFixture);
      await expect(create(f.hassala, f.alice, { emergencyDelay: DAY - 1 })).to.be.revertedWithCustomError(
        f.hassala,
        "InvalidEmergencyDelay"
      );
      await expect(create(f.hassala, f.alice, { emergencyDelay: YEAR + 1 })).to.be.revertedWithCustomError(
        f.hassala,
        "InvalidEmergencyDelay"
      );
      await create(f.hassala, f.alice, { emergencyDelay: 7 * DAY });
    });

    it("validates beneficiary", async function () {
      const f = await loadFixture(deployFixture);
      await expect(
        create(f.hassala, f.alice, { beneficiary: f.alice.address, inactivityPeriod: BigInt(YEAR) })
      ).to.be.revertedWithCustomError(f.hassala, "InvalidBeneficiary");
      await expect(
        create(f.hassala, f.alice, { beneficiary: f.bob.address, inactivityPeriod: BigInt(YEAR - 1) })
      ).to.be.revertedWithCustomError(f.hassala, "InvalidBeneficiary");
      await expect(
        create(f.hassala, f.alice, { beneficiary: f.bob.address, inactivityPeriod: BigInt(10 * YEAR + 1) })
      ).to.be.revertedWithCustomError(f.hassala, "InvalidBeneficiary");
      await expect(create(f.hassala, f.alice, { inactivityPeriod: BigInt(YEAR) })).to.be.revertedWithCustomError(
        f.hassala,
        "InvalidBeneficiary"
      );
    });

    it("rejects msg.value mismatches", async function () {
      const f = await loadFixture(deployFixture);
      const p = await params({ amount: 100n });
      await expect(f.hassala.connect(f.alice).createVault(p, { value: 99n })).to.be.revertedWithCustomError(
        f.hassala,
        "InvalidAmount"
      );
      const p2 = await params({ token: await f.usdt.getAddress(), amount: 100n });
      await expect(f.hassala.connect(f.alice).createVault(p2, { value: 1n })).to.be.revertedWithCustomError(
        f.hassala,
        "InvalidAmount"
      );
    });
  });

  describe("deposit", function () {
    it("anyone can deposit; only owner deposits count as activity", async function () {
      const f = await loadFixture(deployFixture);
      const T = await f.usdt.getAddress();
      const id = await create(f.hassala, f.alice, { token: T });
      const before = (await f.hassala.getVault(id)).lastActivity;
      await time.increase(100);
      await f.hassala.connect(f.bob).deposit(id, U(5));
      expect((await f.hassala.getVault(id)).lastActivity).to.equal(before);
      await f.hassala.connect(f.alice).deposit(id, U(5));
      const v = await f.hassala.getVault(id);
      expect(v.balance).to.equal(U(10));
      expect(v.lastActivity).to.be.greaterThan(before);
      await expectSolvent(f);
    });

    it("rejects zero, unknown, closed and mismatched deposits", async function () {
      const f = await loadFixture(deployFixture);
      const id = await create(f.hassala, f.alice, { amount: 1n });
      await expect(f.hassala.deposit(id, 0, { value: 0 })).to.be.revertedWithCustomError(f.hassala, "InvalidAmount");
      await expect(f.hassala.deposit(99, 1, { value: 1 })).to.be.revertedWithCustomError(f.hassala, "UnknownVault");
      await expect(f.hassala.deposit(id, 2, { value: 1 })).to.be.revertedWithCustomError(f.hassala, "InvalidAmount");
      const T = await f.usdt.getAddress();
      const id2 = await create(f.hassala, f.alice, { token: T });
      await expect(f.hassala.connect(f.alice).deposit(id2, 1, { value: 1 })).to.be.revertedWithCustomError(
        f.hassala,
        "InvalidAmount"
      );
      await time.increase(31 * DAY);
      await f.hassala.connect(f.alice).withdraw(id, f.alice.address);
      await expect(f.hassala.deposit(id, 1, { value: 1 })).to.be.revertedWithCustomError(f.hassala, "VaultClosed");
    });

    it("credits only what was actually received (fee-on-transfer token)", async function () {
      const f = await loadFixture(deployFixture);
      const T = await f.feeTok.getAddress();
      const id = await create(f.hassala, f.alice, { token: T, amount: 1000n });
      expect((await f.hassala.getVault(id)).balance).to.equal(990n);
      expect(await f.feeTok.balanceOf(f.H)).to.equal(990n);
    });

    it("works with USDT-style tokens that return nothing", async function () {
      const f = await loadFixture(deployFixture);
      const T = await f.noRet.getAddress();
      const id = await create(f.hassala, f.alice, { token: T, amount: U(50) });
      await time.increase(31 * DAY);
      await f.hassala.connect(f.alice).withdraw(id, f.alice.address);
      expect(await f.noRet.balanceOf(f.alice.address)).to.equal(U(1_000_000) - (U(50) * FEE_BPS) / 10_000n);
    });
  });

  describe("withdraw", function () {
    it("is locked before the date, open after it, and charges the fee", async function () {
      const f = await loadFixture(deployFixture);
      const T = await f.usdt.getAddress();
      const id = await create(f.hassala, f.alice, { token: T, amount: U(1000) });
      await expect(f.hassala.connect(f.alice).withdraw(id, f.alice.address)).to.be.revertedWithCustomError(
        f.hassala,
        "StillLocked"
      );
      await time.increase(30 * DAY);
      const fee = (U(1000) * FEE_BPS) / 10_000n;
      await expect(f.hassala.connect(f.alice).withdraw(id, f.alice.address))
        .to.emit(f.hassala, "Withdrawn")
        .withArgs(id, f.alice.address, U(1000) - fee, fee, false);
      expect(await f.usdt.balanceOf(f.alice.address)).to.equal(U(1_000_000) - fee);
      expect(await f.hassala.feesAccrued(T)).to.equal(fee);
      expect((await f.hassala.getVault(id)).closed).to.equal(true);
      await expectSolvent(f);
    });

    it("only the owner can withdraw, only once", async function () {
      const f = await loadFixture(deployFixture);
      const id = await create(f.hassala, f.alice, { amount: 100n });
      await time.increase(31 * DAY);
      await expect(f.hassala.connect(f.bob).withdraw(id, f.bob.address)).to.be.revertedWithCustomError(
        f.hassala,
        "NotVaultOwner"
      );
      await f.hassala.connect(f.alice).withdraw(id, f.alice.address);
      await expect(f.hassala.connect(f.alice).withdraw(id, f.alice.address)).to.be.revertedWithCustomError(
        f.hassala,
        "VaultClosed"
      );
      await expect(f.hassala.connect(f.alice).withdraw(42, f.alice.address)).to.be.revertedWithCustomError(
        f.hassala,
        "UnknownVault"
      );
    });

    it("rejects the zero recipient and can send to another address", async function () {
      const f = await loadFixture(deployFixture);
      const id = await create(f.hassala, f.alice, { amount: ethers.parseEther("1") });
      await time.increase(31 * DAY);
      await expect(f.hassala.connect(f.alice).withdraw(id, NATIVE)).to.be.revertedWithCustomError(
        f.hassala,
        "InvalidRecipient"
      );
      await expect(f.hassala.connect(f.alice).withdraw(id, f.carol.address)).to.changeEtherBalance(
        f.carol,
        ethers.parseEther("1") - (ethers.parseEther("1") * FEE_BPS) / 10_000n
      );
    });

    it("target-only vault opens when the balance reaches the target", async function () {
      const f = await loadFixture(deployFixture);
      const T = await f.usdt.getAddress();
      const id = await create(f.hassala, f.alice, { token: T, unlockTime: 0n, target: U(500) });
      await f.hassala.connect(f.alice).deposit(id, U(499));
      expect(await f.hassala.isUnlocked(id)).to.equal(false);
      await f.hassala.connect(f.alice).deposit(id, U(1));
      expect(await f.hassala.isUnlocked(id)).to.equal(true);
      await f.hassala.connect(f.alice).withdraw(id, f.alice.address);
    });

    it("requireBoth needs the date AND the target", async function () {
      const f = await loadFixture(deployFixture);
      const T = await f.usdt.getAddress();
      const id = await create(f.hassala, f.alice, { token: T, target: U(100), requireBoth: true, amount: U(100) });
      expect(await f.hassala.isUnlocked(id)).to.equal(false); // target met, date not
      const id2 = await create(f.hassala, f.alice, { token: T, target: U(100), requireBoth: true, amount: U(10) });
      await time.increase(31 * DAY);
      expect(await f.hassala.isUnlocked(id)).to.equal(true);
      expect(await f.hassala.isUnlocked(id2)).to.equal(false); // date met, target not
    });

    it("OR mode opens on whichever condition comes first", async function () {
      const f = await loadFixture(deployFixture);
      const T = await f.usdt.getAddress();
      const id = await create(f.hassala, f.alice, { token: T, target: U(100), amount: U(10) });
      expect(await f.hassala.isUnlocked(id)).to.equal(false);
      await time.increase(31 * DAY);
      expect(await f.hassala.isUnlocked(id)).to.equal(true);
    });

    it("closes empty vaults without transfers", async function () {
      const f = await loadFixture(deployFixture);
      const id = await create(f.hassala, f.alice);
      await time.increase(31 * DAY);
      await f.hassala.connect(f.alice).withdraw(id, f.alice.address);
      expect((await f.hassala.getVault(id)).closed).to.equal(true);
    });

    it("a recipient that rejects ETH reverts the whole withdrawal; funds stay safe", async function () {
      const f = await loadFixture(deployFixture);
      const rej = await ethers.deployContract("RejectEther");
      const id = await create(f.hassala, f.alice, { amount: 100n });
      await time.increase(31 * DAY);
      await expect(f.hassala.connect(f.alice).withdraw(id, await rej.getAddress())).to.be.revertedWithCustomError(
        f.hassala,
        "NativeTransferFailed"
      );
      expect((await f.hassala.getVault(id)).balance).to.equal(100n);
      await f.hassala.connect(f.alice).withdraw(id, f.alice.address);
    });

    it("blocks re-entrancy from a malicious owner contract", async function () {
      const f = await loadFixture(deployFixture);
      const atk = await ethers.deployContract("ReentrantOwner", [f.H]);
      const p = await params({ amount: 1000n });
      const id = await f.hassala.vaultCount();
      await atk.call(f.H, f.hassala.interface.encodeFunctionData("createVault", [p]), { value: 1000n });
      await atk.setVault(id);
      await time.increase(31 * DAY);
      await atk.call(f.H, f.hassala.interface.encodeFunctionData("withdraw", [id, await atk.getAddress()]));
      expect(await atk.attacked()).to.equal(true);
      expect(await atk.reentrySucceeded()).to.equal(false);
      expect(await ethers.provider.getBalance(await atk.getAddress())).to.equal(1000n - 5n);
      await expectSolvent(f);
    });
  });

  describe("rules can only get stricter", function () {
    it("extends unlock time, never shortens", async function () {
      const f = await loadFixture(deployFixture);
      const id = await create(f.hassala, f.alice, { amount: 1n });
      const v = await f.hassala.getVault(id);
      await expect(f.hassala.connect(f.alice).extendUnlockTime(id, v.unlockTime - 1n)).to.be.revertedWithCustomError(
        f.hassala,
        "InvalidUnlockTime"
      );
      await expect(f.hassala.connect(f.alice).extendUnlockTime(id, v.unlockTime)).to.be.revertedWithCustomError(
        f.hassala,
        "InvalidUnlockTime"
      );
      const now = await time.latest();
      await expect(
        f.hassala.connect(f.alice).extendUnlockTime(id, BigInt(now + 31 * YEAR))
      ).to.be.revertedWithCustomError(f.hassala, "InvalidUnlockTime");
      await f.hassala.connect(f.alice).extendUnlockTime(id, v.unlockTime + BigInt(30 * DAY));
      await time.increase(31 * DAY);
      await expect(f.hassala.connect(f.alice).withdraw(id, f.alice.address)).to.be.revertedWithCustomError(
        f.hassala,
        "StillLocked"
      );
      await expect(f.hassala.connect(f.bob).extendUnlockTime(id, v.unlockTime + 1n)).to.be.revertedWithCustomError(
        f.hassala,
        "NotVaultOwner"
      );
    });

    it("cannot add a date to a target-only vault (that would loosen it)", async function () {
      const f = await loadFixture(deployFixture);
      const id = await create(f.hassala, f.alice, { unlockTime: 0n, target: 100n });
      const now = await time.latest();
      await expect(f.hassala.connect(f.alice).extendUnlockTime(id, BigInt(now + DAY))).to.be.revertedWithCustomError(
        f.hassala,
        "InvalidUnlockTime"
      );
    });

    it("raises the target, never lowers; cannot add a target to a date-only vault", async function () {
      const f = await loadFixture(deployFixture);
      const id = await create(f.hassala, f.alice, { unlockTime: 0n, target: 100n });
      await expect(f.hassala.connect(f.alice).increaseTarget(id, 100n)).to.be.revertedWithCustomError(
        f.hassala,
        "InvalidTarget"
      );
      await f.hassala.connect(f.alice).increaseTarget(id, 200n);
      expect((await f.hassala.getVault(id)).target).to.equal(200n);
      const id2 = await create(f.hassala, f.alice);
      await expect(f.hassala.connect(f.alice).increaseTarget(id2, 1n)).to.be.revertedWithCustomError(
        f.hassala,
        "InvalidTarget"
      );
    });
  });

  describe("emergency cooling-off", function () {
    it("is unavailable when disabled", async function () {
      const f = await loadFixture(deployFixture);
      const id = await create(f.hassala, f.alice);
      await expect(f.hassala.connect(f.alice).requestEmergencyUnlock(id)).to.be.revertedWithCustomError(
        f.hassala,
        "EmergencyDisabled"
      );
      expect(await f.hassala.emergencyAvailableIn(id)).to.equal(ethers.MaxUint256);
    });

    it("opens only after the full delay, then pays out with the flag set", async function () {
      const f = await loadFixture(deployFixture);
      const id = await create(f.hassala, f.alice, {
        unlockTime: BigInt((await time.latest()) + 5 * YEAR),
        emergencyDelay: 7 * DAY,
        amount: 10_000n,
      });
      await f.hassala.connect(f.alice).requestEmergencyUnlock(id);
      await expect(f.hassala.connect(f.alice).requestEmergencyUnlock(id)).to.be.revertedWithCustomError(
        f.hassala,
        "EmergencyAlreadyRequested"
      );
      await time.increase(7 * DAY - 10);
      expect(await f.hassala.emergencyAvailableIn(id)).to.be.greaterThan(0n);
      await expect(f.hassala.connect(f.alice).withdraw(id, f.alice.address)).to.be.revertedWithCustomError(
        f.hassala,
        "StillLocked"
      );
      await time.increase(10);
      expect(await f.hassala.emergencyAvailableIn(id)).to.equal(0n);
      await expect(f.hassala.connect(f.alice).withdraw(id, f.alice.address))
        .to.emit(f.hassala, "Withdrawn")
        .withArgs(id, f.alice.address, 9_950n, 50n, true);
    });

    it("can be cancelled, which restarts the full delay next time", async function () {
      const f = await loadFixture(deployFixture);
      const id = await create(f.hassala, f.alice, { emergencyDelay: 2 * DAY, amount: 1n });
      await expect(f.hassala.connect(f.alice).cancelEmergencyUnlock(id)).to.be.revertedWithCustomError(
        f.hassala,
        "EmergencyNotRequested"
      );
      await f.hassala.connect(f.alice).requestEmergencyUnlock(id);
      await time.increase(DAY);
      await f.hassala.connect(f.alice).cancelEmergencyUnlock(id);
      await time.increase(2 * DAY);
      await expect(f.hassala.connect(f.alice).withdraw(id, f.alice.address)).to.be.revertedWithCustomError(
        f.hassala,
        "StillLocked"
      );
      await f.hassala.connect(f.alice).requestEmergencyUnlock(id);
      await expect(f.hassala.connect(f.bob).cancelEmergencyUnlock(id)).to.be.revertedWithCustomError(
        f.hassala,
        "NotVaultOwner"
      );
    });
  });

  describe("beneficiary", function () {
    async function setup(f) {
      return create(f.hassala, f.alice, {
        amount: 1_000n,
        beneficiary: f.bob.address,
        inactivityPeriod: BigInt(YEAR),
      });
    }

    it("cannot claim while the vault is locked, even if the owner is inactive", async function () {
      const f = await loadFixture(deployFixture);
      const id = await create(f.hassala, f.alice, {
        amount: 1_000n,
        unlockTime: BigInt((await time.latest()) + 5 * YEAR),
        beneficiary: f.bob.address,
        inactivityPeriod: BigInt(YEAR),
      });
      await time.increase(4 * YEAR);
      await expect(f.hassala.connect(f.bob).claimAsBeneficiary(id, f.bob.address)).to.be.revertedWithCustomError(
        f.hassala,
        "StillLocked"
      );
    });

    it("cannot claim until the owner has been inactive for the period after unlock", async function () {
      const f = await loadFixture(deployFixture);
      const id = await setup(f);
      await time.increase(30 * DAY + YEAR - 100);
      await expect(f.hassala.connect(f.bob).claimAsBeneficiary(id, f.bob.address)).to.be.revertedWithCustomError(
        f.hassala,
        "OwnerStillActive"
      );
      await time.increase(100);
      await expect(f.hassala.connect(f.bob).claimAsBeneficiary(id, f.bob.address))
        .to.emit(f.hassala, "BeneficiaryClaimed")
        .withArgs(id, f.bob.address, f.bob.address, 995n, 5n);
      await expectSolvent(f);
    });

    it("owner ping resets the clock", async function () {
      const f = await loadFixture(deployFixture);
      const id = await setup(f);
      await time.increase(30 * DAY + YEAR - 100);
      await f.hassala.connect(f.alice).ping(id);
      await time.increase(200);
      await expect(f.hassala.connect(f.bob).claimAsBeneficiary(id, f.bob.address)).to.be.revertedWithCustomError(
        f.hassala,
        "OwnerStillActive"
      );
    });

    it("only the beneficiary can claim, to a non-zero address, once", async function () {
      const f = await loadFixture(deployFixture);
      const id = await setup(f);
      await time.increase(2 * YEAR);
      await expect(f.hassala.connect(f.carol).claimAsBeneficiary(id, f.carol.address)).to.be.revertedWithCustomError(
        f.hassala,
        "NotBeneficiary"
      );
      await expect(f.hassala.connect(f.bob).claimAsBeneficiary(id, NATIVE)).to.be.revertedWithCustomError(
        f.hassala,
        "InvalidRecipient"
      );
      await expect(f.hassala.connect(f.bob).claimAsBeneficiary(99, f.bob.address)).to.be.revertedWithCustomError(
        f.hassala,
        "UnknownVault"
      );
      await f.hassala.connect(f.bob).claimAsBeneficiary(id, f.bob.address);
      await expect(f.hassala.connect(f.bob).claimAsBeneficiary(id, f.bob.address)).to.be.revertedWithCustomError(
        f.hassala,
        "VaultClosed"
      );
    });

    it("owner can change or remove the beneficiary", async function () {
      const f = await loadFixture(deployFixture);
      const id = await setup(f);
      await f.hassala.connect(f.alice).setBeneficiary(id, f.carol.address, BigInt(2 * YEAR));
      expect((await f.hassala.getVault(id)).beneficiary).to.equal(f.carol.address);
      await f.hassala.connect(f.alice).setBeneficiary(id, NATIVE, 0n);
      await time.increase(5 * YEAR);
      await expect(f.hassala.connect(f.carol).claimAsBeneficiary(id, f.carol.address)).to.be.revertedWithCustomError(
        f.hassala,
        "NotBeneficiary"
      );
      await expect(f.hassala.connect(f.bob).setBeneficiary(id, f.bob.address, BigInt(YEAR))).to.be.revertedWithCustomError(
        f.hassala,
        "NotVaultOwner"
      );
    });
  });

  describe("fees", function () {
    it("only the fee recipient can claim, and only non-zero amounts", async function () {
      const f = await loadFixture(deployFixture);
      const T = await f.usdt.getAddress();
      await expect(f.hassala.connect(f.feeRecipient).claimFees(T, f.feeRecipient.address)).to.be.revertedWithCustomError(
        f.hassala,
        "InvalidAmount"
      );
      const id = await create(f.hassala, f.alice, { token: T, amount: U(1000) });
      await time.increase(31 * DAY);
      await f.hassala.connect(f.alice).withdraw(id, f.alice.address);
      await expect(f.hassala.connect(f.alice).claimFees(T, f.alice.address)).to.be.revertedWithCustomError(
        f.hassala,
        "NotFeeRecipient"
      );
      await expect(f.hassala.connect(f.feeRecipient).claimFees(T, NATIVE)).to.be.revertedWithCustomError(
        f.hassala,
        "InvalidRecipient"
      );
      await f.hassala.connect(f.feeRecipient).claimFees(T, f.feeRecipient.address);
      expect(await f.usdt.balanceOf(f.feeRecipient.address)).to.equal(U(5));
      expect(await f.hassala.feesAccrued(T)).to.equal(0n);
      await expectSolvent(f);
    });

    it("a broken fee recipient can never block user withdrawals", async function () {
      const rej = await ethers.deployContract("RejectEther");
      const [, alice] = await ethers.getSigners();
      const h = await ethers.deployContract("Hassala", [[], 100, await rej.getAddress()]);
      const p = await params({ amount: 1000n });
      await h.connect(alice).createVault(p, { value: 1000n });
      await time.increase(31 * DAY);
      await expect(h.connect(alice).withdraw(0, alice.address)).to.changeEtherBalance(alice, 990n);
    });

    it("zero-fee deployment charges nothing", async function () {
      const [, alice] = await ethers.getSigners();
      const h = await ethers.deployContract("Hassala", [[], 0, NATIVE]);
      const p = await params({ amount: 1000n });
      await h.connect(alice).createVault(p, { value: 1000n });
      await time.increase(31 * DAY);
      await expect(h.connect(alice).withdraw(0, alice.address)).to.changeEtherBalance(alice, 1000n);
    });
  });

  describe("views", function () {
    it("reverts on unknown ids", async function () {
      const f = await loadFixture(deployFixture);
      await expect(f.hassala.getVault(0)).to.be.revertedWithCustomError(f.hassala, "UnknownVault");
      await expect(f.hassala.isUnlocked(0)).to.be.revertedWithCustomError(f.hassala, "UnknownVault");
      await expect(f.hassala.emergencyAvailableIn(0)).to.be.revertedWithCustomError(f.hassala, "UnknownVault");
    });

    it("emergencyAvailableIn returns 0 for closed or unlocked vaults", async function () {
      const f = await loadFixture(deployFixture);
      const id = await create(f.hassala, f.alice, { amount: 1n });
      await time.increase(31 * DAY);
      expect(await f.hassala.emergencyAvailableIn(id)).to.equal(0n);
      await f.hassala.connect(f.alice).withdraw(id, f.alice.address);
      expect(await f.hassala.emergencyAvailableIn(id)).to.equal(0n);
    });
  });
});
