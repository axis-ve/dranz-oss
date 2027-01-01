import { describe, expect, it } from "vitest";
import { onlyNamesText } from "../src/search-pattern.js";

describe("a pattern for file names", () => {
  it.each(["*.js", "**/*.ts", "*.{js,ts}", "src/**/*.{ts,{js,jsx}}", "*.md"])("stands only for code and text: %s", (pattern) => expect(onlyNamesText(pattern)).toEqual({ safe: true, overflow: false }));
  it.each(["*", "**/*", ".*", ".env*", "*.env", "*.json", "*.pem", "src/**", "{.env,*.js}", "*.{js,env}", "!*.js", "{!*.js,*.ts}"])("can stand for keys too: %s", (pattern) => expect(onlyNamesText(pattern).safe).toBe(false));
});
