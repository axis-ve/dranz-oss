import { createRoot } from "react-dom/client";

const STYLES = { without: () => import("./without.css"), first: () => import("./first.css"), last: () => import("./last.css") };
const kit = new URLSearchParams(location.search).get("kit") as keyof typeof STYLES;
await STYLES[kit]();

const { Assistant } = kit === "without" ? { Assistant: () => null } : await import("./Assistant");

createRoot(document.getElementById("root")!).render(
  <>
    <div data-theirs>
      <header className="flex items-center gap-6 border-b px-8 py-4">
        <b className="text-xl">Kim’s Bakery</b>
        <a href="#menu">Menu</a>
        <button className="ml-auto rounded-lg bg-primary px-4 py-2 text-primary-foreground">Order</button>
      </header>
      <main className="px-8 py-10">
        <h1 className="text-4xl font-bold">Bread worth waking up for</h1>
        <p className="mt-4 text-lg text-muted-foreground">Baked at four, sold by noon.</p>
        <ul className="mt-6 list-disc pl-6"><li>Rye with caraway</li><li>Cinnamon knots</li></ul>
        <label className="mt-6 block">Your mail <input className="ml-2 rounded-lg border bg-card px-3 py-2" placeholder="you@example.com" /></label>
        <div className="mt-8 rounded-lg border bg-card p-6"><h2 className="text-2xl font-bold">Today</h2><p>Plum cake until it is gone.</p></div>
      </main>
    </div>
    <div className="px-8 pb-8"><Assistant /></div>
  </>,
);
document.documentElement.dataset.ready = "";
