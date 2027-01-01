// Splits the kit's stylesheets into what each registry item needs.
import postcss from "postcss";
import selectorParser from "postcss-selector-parser";

const KIT_CLASS = /^lit-/;
// Class names a library writes at runtime, so they never appear in our sources.
const RUNTIME_CLASS = /^hljs/;
const RUNTIME_PACKAGE = "highlight.js";

const oneLine = (text) => text.replace(/\s+/g, " ").replace(/\( | \)/g, (gap) => gap.trim()).trim();

/** postcss nodes -> the object shape of a registry item's `css` field. */
export function toObject(nodes, renameTokens = (text) => text) {
  const out = {};
  for (const node of nodes) {
    if (node.type === "comment") continue;
    if (node.type === "decl") {
      out[node.prop] = renameTokens(oneLine(node.value)) + (node.important ? " !important" : "");
      continue;
    }
    const key = node.type === "rule" ? oneLine(node.selector) : oneLine(`@${node.name} ${node.params}`);
    out[key] = { ...out[key], ...toObject(node.nodes ?? [], renameTokens) };
  }
  return out;
}

/** Tokens, Tailwind theme entries and other top-level rules of tokens.css and theme.css. */
export function readTheme(tokensCss, themeCss) {
  const modes = {};
  // Heights, shape and pace are the same by day and by night. Corner radius is left to the project.
  const base = {};
  for (const rule of postcss.parse(tokensCss).nodes) {
    if (rule.type === "atrule") Object.assign(base, toObject([rule], (text) => text));
    // Our own corners and letters are for a page that asks for our look.
    if (rule.type !== "rule" || rule.selector.includes(":root[data-theme") || rule.selector.startsWith(":root:is(") || !rule.nodes.some((n) => n.prop?.startsWith("--"))) continue;
    if (rule.selector === ":root") {
      rule.walkDecls("--radius", (decl) => decl.remove());
      Object.assign(base, toObject([rule], (text) => text));
      continue;
    }
    const mode = ["dark", "light"].find((name) => rule.selectors.includes(`[data-theme="${name}"]`));
    if (!mode) throw new Error(`tokens.css: unexpected selector ${oneLine(rule.selector)}`);
    modes[mode] = Object.fromEntries(rule.nodes.filter((n) => n.prop?.startsWith("--")).map((n) => [n.prop.slice(2), oneLine(n.value)]));
  }
  if (!modes.dark || !modes.light) throw new Error("tokens.css must define a [data-theme=\"light\"] and a [data-theme=\"dark\"] rule");

  // --ink: var(--foreground) is a second name for a token: use the real one instead of shipping both.
  const aliases = new Map();
  for (const [name, value] of Object.entries(modes.dark)) {
    const target = value.match(/^var\(--([\w-]+)\)$/)?.[1];
    if (target) aliases.set(name, target);
  }
  const renameTokens = (text) => text.replace(/(?<![\w-])--([\w-]+)/g, (all, name) => (aliases.has(name) ? `--${aliases.get(name)}` : all));

  // Fonts and corner radius would restyle the whole project, and the kit's components follow the project's.
  const own = (name) => !aliases.has(name) && !/^(font|radius)(-|$)/.test(name);
  const theme = {};
  const css = Object.keys(base).length ? { "@layer base": base } : {};
  for (const node of postcss.parse(themeCss).nodes) {
    if (node.type === "comment" || (node.type === "atrule" && ["import", "source"].includes(node.name))) continue;
    if (node.type === "atrule" && node.name === "theme") {
      for (const child of node.nodes) {
        if (child.type === "decl" && own(child.prop.slice(2))) theme[child.prop.slice(2)] = renameTokens(oneLine(child.value));
        if (child.type === "atrule") Object.assign(css, toObject([child], renameTokens));
      }
    } else if (node.type === "atrule" && ["keyframes", "utility", "property", "custom-variant", "supports"].includes(node.name)) {
      Object.assign(css, toObject([node], renameTokens));
    } else {
      throw new Error(`theme.css: the registry cannot ship ${oneLine(node.toString()).slice(0, 80)}`);
    }
  }

  const light = {};
  const dark = {};
  for (const [name, value] of Object.entries(modes.dark)) {
    if (!own(name)) continue;
    const day = modes.light[name] ?? value;
    if (day === value && !/^(#|rgb|hsl|oklch)/.test(value)) theme[name] = value;
    else {
      light[name] = day;
      dark[name] = value;
    }
  }
  // Glass windows stay dark in a light page: they set data-theme="night" on themselves.
  const night = { '[data-theme="night"]': Object.fromEntries(Object.entries(dark).map(([name, value]) => [`--${name}`, value])) };
  return { cssVars: { theme, light, dark }, css, night, renameTokens };
}

/** The rules of classic.css. As in shadcn/ui, a page is light until something is .dark. */
export function readClassic(classicCss) {
  const [day, night, shape] = postcss.parse(classicCss).nodes.filter((node) => node.type === "rule");
  if (!shape) throw new Error("classic.css must define the light colours, the dark ones and the shape");
  const own = (rule) => Object.values(toObject([rule], (text) => text))[0];
  const dark = ".dark, [data-theme=\"night\"], [data-theme=\"dark\"]";
  return {
    '[data-look="classic"]': { ...own(shape), ...own(day) },
    [`:is(${dark}) [data-look="classic"], [data-look="classic"]:is(${dark}), [data-look="classic"] :is(${dark})`]: own(night),
  };
}

const classesIn = (node) => {
  const names = [];
  node.walkClasses((cls) => {
    for (let up = cls.parent; up; up = up.parent) if (up.type === "pseudo" && up.value === ":not") return;
    names.push(cls.value);
  });
  return names;
};

/** `:is(.lit-a, .lit-b) i` -> `:is(.lit-a) i`, `:is(.lit-b) i`, so each part can go to its own item. */
function expand(selector) {
  const isKit = (node) => classesIn(node).some((name) => KIT_CLASS.test(name));
  const at = selector.nodes.findIndex((n) => n.type === "pseudo" && [":is", ":where"].includes(n.value) && n.nodes.length > 1 && n.nodes.some(isKit));
  if (at < 0) return [selector];
  const members = selector.nodes[at].nodes;
  const groups = [...members.filter(isKit).map((m) => [m]), members.filter((m) => !isKit(m))].filter((g) => g.length > 0);
  return groups.flatMap((group) => {
    const copy = selector.clone();
    const pseudo = copy.nodes[at];
    pseudo.removeAll();
    for (const member of group) pseudo.append(member.clone());
    return expand(copy);
  });
}

/** Kit classes named in an item's string literals. */
function kitClasses(item, styled) {
  const found = new Set();
  for (const { text, open } of item.literals) {
    const tokens = text.split(/\s+/);
    tokens.forEach((token, i) => {
      if (!KIT_CLASS.test(token)) return;
      const cut = open && i === tokens.length - 1; // `lit-row-${x}`: the rest of the name is unknown
      if (cut && !styled.has(token) && [...styled].some((name) => name.startsWith(token))) {
        throw new Error(`${item.path} builds a class name from "${token}\${...}". Write the full class names so the registry can find their rules.`);
      }
      found.add(token);
    });
  }
  return found;
}

export function closure(items, name, seen = new Set()) {
  if (seen.has(name)) return seen;
  seen.add(name);
  for (const sibling of items.get(name).siblings) closure(items, sibling, seen);
  return seen;
}

/**
 * Gives every rule of styles.css that a component uses to one item: the one that uses its classes,
 * or the theme when unrelated items share it. Rules for unused classes are dropped.
 * Throws when a used class has rules that no item can ship. Returns item name -> `css` field.
 */
export function splitStyles(stylesCss, items, { themeName, renameTokens }) {
  const root = postcss.parse(stylesCss);
  const styled = new Set();
  root.walkRules((rule) => {
    if (rule.parent.type === "atrule" && rule.parent.name === "keyframes") return;
    if (rule.nodes.some((n) => n.type === "rule" || n.type === "atrule")) throw new Error(`styles.css: nested rules are not supported (${oneLine(rule.selector)})`);
    selectorParser((s) => s.walkClasses((c) => void (KIT_CLASS.test(c.value) && styled.add(c.value)))).processSync(rule.selector);
  });

  const uses = new Map([...items.values()].map((item) => [item.name, kitClasses(item, styled)]));
  const usedAnywhere = new Set([...uses.values()].flatMap((names) => [...names]));
  const closures = new Map([...items.keys()].map((name) => [name, closure(items, name)]));
  const reach = new Map([...closures].map(([name, names]) => [name, new Set([...names].flatMap((n) => [...uses.get(n)]))]));

  const orphans = new Set();

  function ownerOf(selector, rule) {
    const classes = classesIn(selector);
    let candidates;
    if (classes.some((c) => RUNTIME_CLASS.test(c))) {
      candidates = [...items.values()].filter((i) => [...i.npm].some((dep) => dep.startsWith(`${RUNTIME_PACKAGE}@`))).map((i) => i.name);
    } else {
      const kit = classes.filter((c) => KIT_CLASS.test(c));
      if (kit.length === 0) {
        // Rules that only set custom properties style nothing themselves, and these wait for an attribute the app sets.
        // Other global rules would restyle the project.
        if (rule.selector.startsWith("[data-scrollbars=")) return themeName;
        return rule.nodes.every((n) => n.type === "comment" || n.prop?.startsWith("--")) ? themeName : null;
      }
      const covering = (wanted) => [...items.keys()].filter((name) => wanted.some((c) => uses.get(name).has(c)) && wanted.every((c) => reach.get(name).has(c)));
      candidates = covering(kit);
      if (candidates.length === 0 && kit.every((c) => usedAnywhere.has(c))) {
        // `.lit-composer-bar .lit-model-trigger`: two items that meet through a slot. The styled element's item ships it.
        const subject = selector.nodes.slice(selector.nodes.findLastIndex((n) => n.type === "combinator") + 1);
        candidates = covering(subject.filter((n) => n.type === "class" && KIT_CLASS.test(n.value)).map((n) => n.value));
        if (candidates.length === 0) orphans.add(String(selector).trim());
      }
    }
    const owners = candidates.filter((name) => !candidates.some((other) => other !== name && closures.get(name).has(other)));
    return owners.length > 1 ? themeName : (owners[0] ?? null);
  }

  const parts = new Map(); // item name -> postcss root with its share, in source order
  const partOf = (name) => parts.get(name) ?? parts.set(name, postcss.root()).get(name);

  function place(rule) {
    const byOwner = new Map();
    selectorParser((list) => {
      for (const selector of list.nodes.flatMap(expand)) {
        const owner = ownerOf(selector, rule);
        if (owner) byOwner.set(owner, [...(byOwner.get(owner) ?? []), String(selector).trim()]);
      }
    }).processSync(rule.selector);
    for (const [owner, selectors] of byOwner) {
      let copy = rule.clone({ selector: selectors.join(", ") });
      for (let up = rule.parent; up.type === "atrule"; up = up.parent) copy = postcss.atRule({ name: up.name, params: up.params, nodes: [copy] });
      partOf(owner).append(copy);
    }
  }
  root.walkRules((rule) => {
    if (!(rule.parent.type === "atrule" && rule.parent.name === "keyframes")) place(rule);
  });

  const keyframes = root.nodes.filter((n) => n.type === "atrule" && n.name === "keyframes");
  for (const item of items.values()) {
    for (const frames of keyframes) if (item.literals.some(({ text }) => text.includes(frames.params))) partOf(item.name).prepend(frames.clone());
  }
  for (const part of parts.values()) {
    const moving = [];
    const names = new Set();
    part.walkDecls(/^(animation|transition)/, (decl) => {
      if (decl.value === "none" || decl.parent.type !== "rule") return;
      moving.push(decl.parent.selector);
      for (const frames of keyframes) if (decl.value.includes(frames.params)) names.add(frames);
    });
    for (const frames of names) {
      if (!part.nodes.some((n) => n.name === "keyframes" && n.params === frames.params)) part.prepend(frames.clone());
    }
    // The kit stops all motion with a global `*` rule; an item stops only its own.
    if (moving.length > 0) {
      part.append(`@media (prefers-reduced-motion: reduce) { ${[...new Set(moving)].join(", ")} { transition: none !important; animation: none !important; } }`);
    }
  }

  if (orphans.size > 0) {
    throw new Error(
      `styles.css has rules for classes the components use, but no single item uses all of them, so none can ship them:\n  ${[...orphans].join("\n  ")}\nMove the styles to Tailwind classes in the component.`,
    );
  }

  return new Map([...parts].map(([name, part]) => [name, toObject(part.nodes, renameTokens)]));
}
