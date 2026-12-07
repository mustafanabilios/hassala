import { BusyOverlay, Header, NetworkBanner, Toasts } from "./components";
import { explorer } from "./config";
import { useActiveChain, useBusy, useRoute } from "./lib";
import Home from "./pages/Home";
import Create from "./pages/Create";
import VaultPage from "./pages/Vault";
import Deploy from "./pages/Deploy";

function Page() {
  const route = useRoute();
  const m = route.match(/^\/vault\/(\d+)$/);
  if (m) return <VaultPage key={m[1]} id={BigInt(m[1])} />;
  if (route === "/new") return <Create />;
  if (route === "/deploy") return <Deploy />;
  return <Home />;
}

export default function App() {
  const { chainId, hassala } = useActiveChain();
  return (
    <div className="min-h-dvh pb-[calc(env(safe-area-inset-bottom)+5rem)]">
      <Toasts />
      <Header />
      <main className="mx-auto max-w-xl px-4 pt-2">
        <NetworkBanner />
        <Page />
      </main>
      <footer className="mx-auto mt-12 max-w-xl px-4 text-center text-xs leading-relaxed text-mute">
        Non-custodial. Your funds are held by an open-source smart contract with no owner, not by us.
        <div className="mt-1 space-x-3">
          {hassala && explorer(chainId) && (
            <a className="underline" target="_blank" rel="noreferrer" href={`${explorer(chainId)}/address/${hassala}`}>
              Contract
            </a>
          )}
          <a className="underline" target="_blank" rel="noreferrer" href="https://github.com/mustafanabilios/hassala">
            Source code
          </a>
        </div>
      </footer>
      <BusyHost />
    </div>
  );
}

function BusyHost() {
  return <BusyOverlay text={useBusy()} />;
}
