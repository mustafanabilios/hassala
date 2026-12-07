// Deploys Hassala.
//
//  Testnet (arbitrumSepolia / local hardhat): also deploys a freely mintable "Test USDT" (6 decimals).
//  Mainnet (arbitrumOne): uses the official USDT0 token and refuses to run unless CONFIRM_MAINNET=yes.
//
// Env:
//   DEPLOYER_PRIVATE_KEY  fresh wallet holding only a little ETH for gas (it gets NO power over the contract)
//   FEE_BPS               fee in basis points, 0–100 (default 0). 50 = 0.5%
//   FEE_RECIPIENT         address that can claim fees (required if FEE_BPS > 0)
//   CONFIRM_MAINNET       must be "yes" for arbitrumOne
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { ethers, network } = hre;

// Official USD₮0 on Arbitrum One. Double-check on https://arbiscan.io before mainnet deploys.
const ARBITRUM_ONE_USDT = "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9";

async function main() {
  const [deployer] = await ethers.getSigners();
  if (!deployer) throw new Error("No deployer: set DEPLOYER_PRIVATE_KEY");

  const feeBps = BigInt(process.env.FEE_BPS || "0");
  const feeRecipient = process.env.FEE_RECIPIENT || ethers.ZeroAddress;
  if (feeBps > 100n) throw new Error("FEE_BPS must be <= 100 (1%)");
  if (feeBps > 0n && !ethers.isAddress(feeRecipient)) throw new Error("FEE_RECIPIENT must be a valid address");
  if (feeBps > 0n && feeRecipient === ethers.ZeroAddress) throw new Error("FEE_RECIPIENT required when FEE_BPS > 0");

  const isMainnet = network.name === "arbitrumOne";
  if (isMainnet && process.env.CONFIRM_MAINNET !== "yes") {
    throw new Error("Refusing mainnet deploy without CONFIRM_MAINNET=yes");
  }

  console.log(`Network:   ${network.name} (chainId ${network.config.chainId ?? "local"})`);
  console.log(`Deployer:  ${deployer.address}`);
  console.log(`Balance:   ${ethers.formatEther(await ethers.provider.getBalance(deployer.address))} ETH`);
  console.log(`Fee:       ${feeBps} bps -> ${feeRecipient}`);

  const tokens = [];
  let testUsdt;
  if (isMainnet) {
    const code = await ethers.provider.getCode(ARBITRUM_ONE_USDT);
    if (code === "0x") throw new Error("USDT address has no code on this network");
    tokens.push(ARBITRUM_ONE_USDT);
  } else {
    testUsdt = await ethers.deployContract("MockERC20", ["Test USDT (no value)", "tUSDT", 6]);
    await testUsdt.waitForDeployment();
    tokens.push(await testUsdt.getAddress());
    console.log(`Test USDT: ${tokens[0]}`);
  }

  const hassala = await ethers.deployContract("Hassala", [tokens, feeBps, feeRecipient]);
  const receipt = await hassala.deploymentTransaction().wait(isMainnet ? 3 : 1);
  const address = await hassala.getAddress();
  console.log(`Hassala:   ${address}  (block ${receipt.blockNumber})`);

  const out = {
    network: network.name,
    chainId: Number((await ethers.provider.getNetwork()).chainId),
    hassala: address,
    deployBlock: receipt.blockNumber,
    tokens,
    testUsdt: testUsdt ? tokens[0] : null,
    feeBps: Number(feeBps),
    feeRecipient,
    deployedAt: new Date().toISOString(),
  };
  const dir = path.join(__dirname, "..", "deployments");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${network.name}.json`), JSON.stringify(out, null, 2));

  if (network.name !== "hardhat" && network.name !== "localhost") {
    console.log("Waiting before verification...");
    await new Promise((r) => setTimeout(r, 20_000));
    try {
      await hre.run("verify:verify", { address, constructorArguments: [tokens, feeBps, feeRecipient] });
    } catch (e) {
      console.warn("Verification skipped/failed (deployment is still fine):", e.message);
    }
    if (testUsdt) {
      try {
        await hre.run("verify:verify", {
          address: tokens[0],
          constructorArguments: ["Test USDT (no value)", "tUSDT", 6],
          contract: "contracts/test/Mocks.sol:MockERC20",
        });
      } catch (e) {
        console.warn("Test USDT verification skipped:", e.message);
      }
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
