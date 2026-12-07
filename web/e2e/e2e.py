"""End-to-end test of the real web app in Chrome.

Needs: a local Hardhat node on :8545 and the app built with VITE_ENABLE_LOCAL=1 served on :4173.
A tiny injected wallet forwards every request to the local node, so every click goes through the
same code path a MetaMask user would (connect, approve, create, deposit, emergency exit, withdraw).
"""
import json, os, re, urllib.request
from playwright.sync_api import sync_playwright, expect

RPC = "http://127.0.0.1:8545"
APP = "http://localhost:4173/"
SHOTS = os.environ.get("SHOTS_DIR", "e2e-shots")
_id = 0
def rpc(method, params=None):
    global _id; _id += 1
    req = urllib.request.Request(RPC, json.dumps({"jsonrpc":"2.0","id":_id,"method":method,"params":params or []}).encode(), {"content-type":"application/json"})
    with urllib.request.urlopen(req) as r:
        j = json.load(r)
    if "error" in j: raise RuntimeError(j["error"])
    return j["result"]

ACC = rpc("eth_accounts")[1]
INIT = """
(() => {
  const RPC = '%s', ACC = '%s'; let id = 0; const L = {};
  async function rpc(method, params) {
    const r = await fetch(RPC, {method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({jsonrpc:'2.0', id: ++id, method, params: params || []})});
    const j = await r.json();
    if (j.error) { const e = new Error(j.error.message); e.code = j.error.code; e.data = j.error.data; throw e; }
    return j.result;
  }
  window.ethereum = {
    isMetaMask: true,
    on(ev, cb) { (L[ev] = L[ev] || []).push(cb); },
    removeListener(ev, cb) { L[ev] = (L[ev] || []).filter(f => f !== cb); },
    async request({ method, params }) {
      (window.__sent = window.__sent || []).push(method);
      switch (method) {
        case 'eth_requestAccounts': case 'eth_accounts': return [ACC];
        case 'eth_chainId': return '0x7a69';
        case 'net_version': return '31337';
        case 'wallet_switchEthereumChain': if (params[0].chainId === '0x7a69') return null; { const e = new Error('Unrecognized chain'); e.code = 4902; throw e; }
        case 'wallet_requestPermissions': case 'wallet_getPermissions': return [{ parentCapability: 'eth_accounts' }];
        case 'eth_sendTransaction': return rpc('eth_sendTransaction', [{ ...params[0], from: ACC }]);
        default: return rpc(method, params);
      }
    }
  };
})();
""" % (RPC, ACC)

errors = []
def shot(page, name):
    os.makedirs(SHOTS, exist_ok=True)
    page.screenshot(path=f"{SHOTS}/{name}.png", full_page=True)
    print("shot", name)

def chain_time_jump(page, secs):
    rpc("evm_increaseTime", [secs]); rpc("evm_mine")


def run_flow(page, b, T):
    # 1) Deploy from the UI
    page.goto(APP + "#/deploy")
    page.get_by_role("button", name="Connect MetaMask").click()
    page.get_by_role("button", name="Deploy to Hardhat").click()
    expect(page.get_by_text("Deployed ✓")).to_be_visible(timeout=T)
    shot(page, "01-deploy")

    # 2) Home + faucet
    page.goto(APP + "#/"); page.reload()
    expect(page.get_by_text("Locked away")).to_be_visible(timeout=T)
    page.get_by_role("button", name="Get 1,000 free test tUSDT").click()
    expect(page.get_by_text("1,000 test tUSDT added")).to_be_visible(timeout=T)
    shot(page, "02-home-empty")

    # 3) Create USDT vault, date 3 months, deposit 100
    page.get_by_role("button", name="+ New hassala").click()
    page.get_by_placeholder("New laptop").fill("New laptop")
    page.get_by_placeholder("0", exact=True).fill("100")
    shot(page, "03-create")
    page.get_by_role("button", name="Review").click()
    shot(page, "04-review")
    page.get_by_role("button", name="Confirm & lock").click()
    expect(page).to_have_url(re.compile(r"#/vault/0$"), timeout=T)
    expect(page.get_by_text("Locked", exact=True)).to_be_visible(timeout=T)
    expect(page.locator("span.text-4xl")).to_have_text("100", timeout=T)
    shot(page, "05-vault")

    # 4) Deposit 50 more
    page.get_by_placeholder("0", exact=True).fill("50")
    page.get_by_role("button", name="Add", exact=True).click()
    expect(page.locator("span.text-4xl")).to_have_text("150", timeout=T)

    # 5) Withdraw is impossible while locked: no Open button
    assert page.get_by_role("button", name="Open hassala").count() == 0

    # 6) Emergency exit: request, 7-day cooling off
    page.get_by_role("button", name="Request emergency exit").click()
    page.get_by_role("button", name="Start countdown").click()
    expect(page.get_by_text("Cooling off:")).to_be_visible(timeout=T)
    shot(page, "06-cooling-off")
    chain_time_jump(page, 7 * 86400 + 60)
    page.reload()
    expect(page.get_by_text("Emergency exit ready")).to_be_visible(timeout=T)
    page.get_by_role("button", name="Open hassala").click()
    expect(page.get_by_text("149.25")).to_be_visible(timeout=T)   # 150 - 0.5% fee
    shot(page, "07-open-modal")
    page.get_by_role("button", name="Open & withdraw").click()
    expect(page.get_by_text("Opened", exact=True)).to_be_visible(timeout=T)
    shot(page, "08-opened")

    # 7) ETH goal vault: goal 1 ETH, start 0.4, add 0.6 → ready → open
    page.goto(APP + "#/new")
    page.get_by_role("button", name="ETH", exact=True).click()
    page.get_by_role("button", name="A goal", exact=True).click()
    page.get_by_placeholder("1,000").fill("1")
    page.get_by_placeholder("0", exact=True).fill("0.4")
    page.get_by_role("button", name="Review").click()
    page.get_by_role("button", name="Confirm & lock").click()
    expect(page).to_have_url(re.compile(r"#/vault/1$"), timeout=T)
    expect(page.get_by_text("Locked", exact=True)).to_be_visible(timeout=T)
    page.get_by_placeholder("0", exact=True).fill("0.6")
    page.get_by_role("button", name="Add", exact=True).click()
    expect(page.get_by_text("Ready to open")).to_be_visible(timeout=T)
    shot(page, "09-goal-ready")
    page.get_by_role("button", name="Open hassala").click()
    page.get_by_role("button", name="Open & withdraw").click()
    expect(page.get_by_text("Opened", exact=True)).to_be_visible(timeout=T)

    # 8) A third, long-locked vault with no emergency exit, then home list
    page.goto(APP + "#/new")
    page.get_by_placeholder("New laptop").fill("Hajj 2028")
    page.get_by_role("button", name="1 yr", exact=True).click()
    page.get_by_role("button", name="None", exact=True).click()
    page.get_by_placeholder("0", exact=True).fill("250")
    assert page.get_by_role("button", name="Review").is_disabled()
    page.get_by_text("I understand I can't open this early").click()
    page.get_by_role("button", name="Review").click()
    page.get_by_role("button", name="Confirm & lock").click()
    expect(page).to_have_url(re.compile(r"#/vault/2$"), timeout=T)
    expect(page.get_by_text("Emergency exit", exact=True)).to_be_visible(timeout=T)
    assert page.get_by_role("button", name="Request emergency exit").count() == 0
    page.goto(APP + "#/")
    expect(page.get_by_text("Hajj 2028")).to_be_visible(timeout=T)
    shot(page, "10-home-list")

    # 9) Landing page (disconnected visitor, same deployment)
    dep = page.evaluate("localStorage.getItem('hassala:deployment:31337')")
    ctx2 = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2)
    ctx2.add_init_script("localStorage.setItem('hassala:deployment:31337', %s)" % json.dumps(dep))
    p2 = ctx2.new_page(); p2.goto(APP + "#/")
    expect(p2.get_by_text("Savings you")).to_be_visible(timeout=T)
    shot(p2, "11-landing")

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get("CHROME_PATH", "/usr/bin/google-chrome"), args=["--no-sandbox"])
    ctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2)
    ctx.add_init_script(INIT)
    page = ctx.new_page()
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append(str(e)))
    T = 60000

    try:
      run_flow(page, b, T)
    except Exception:
      os.makedirs(SHOTS, exist_ok=True)
      page.screenshot(path=f"{SHOTS}/FAILED.png", full_page=True)
      print("errors so far:", errors[-5:])
      raise
    b.close()


real = [e for e in errors if "Failed to load resource" not in e]
print("console errors:", len(real))
for e in real[:10]: print("  ", e[:300])
if real:
    raise SystemExit("Console errors found")
print("E2E PASSED")
