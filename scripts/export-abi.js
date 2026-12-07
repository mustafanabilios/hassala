// Copies the compiled ABI + bytecode used by the web app (deploy page and all contract calls).
// Run after `npx hardhat compile`. CI fails if the committed file differs from a fresh build,
// so the bytecode the deploy page sends is always exactly the tested code.
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const pick = (rel, name) => {
  const a = JSON.parse(fs.readFileSync(path.join(root, "artifacts", rel, `${name}.json`), "utf8"));
  return { abi: a.abi, bytecode: a.bytecode };
};

const out = {
  Hassala: pick("contracts/Hassala.sol", "Hassala"),
  MockERC20: pick("contracts/test/Mocks.sol", "MockERC20"),
};
const file = path.join(root, "web", "src", "contracts", "artifacts.json");
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
console.log("Wrote", path.relative(root, file));
