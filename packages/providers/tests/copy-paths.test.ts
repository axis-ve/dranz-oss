import path from "node:path";
import { describe, expect, it } from "vitest";
import { commandFromFolder, fromFolder, jsonFromFolder, movePath } from "../src/copy-paths.js";

const folder = "/private/tmp/dranz-worktrees/sw_1-slot-0-ab12";

describe("short paths for a temporary copy", () => {
  it.each([
    [`${folder}/src/a.ts`, "src/a.ts"],
    [folder, "."],
    [`${folder}/`, "."],
    [`Read "${folder}/a b.ts" and ${folder}`, 'Read "a b.ts" and .'],
    [`${folder}-2/a.ts`, `${folder}-2/a.ts`],
    [`/evil${folder}/a.ts`, `/evil${folder}/a.ts`],
    [`${folder}/../x`, "../x"],
  ])("%s", (text, short) => expect(fromFolder(text, folder)).toBe(short));

  it.each([
    [`cd ${folder} && npm test`, "cd . && npm test"],
    [`cat ${folder}/src/a.ts`, "cat src/a.ts"],
    [`cd src && cat ${folder}/a.ts`, undefined],
    [`cd ${folder}/src && cat ${folder}/a.ts`, undefined],
    [`cat > x <<EOF\n${folder}/a\nEOF`, undefined],
  ])("%s", (command, short) => expect(commandFromFolder(command, folder)).toBe(short ?? command));

  it("shortens where a file is, never what is written to it", () => {
    const input = { file_path: `${folder}/a.txt`, content: `${folder}/b.txt` };
    expect(JSON.parse(jsonFromFolder(JSON.stringify(input), folder))).toEqual({ file_path: "a.txt", content: `${folder}/b.txt` });
    expect(jsonFromFolder("not json", folder)).toBe("not json");
  });

  it("finds the same file in the other folder", () => {
    expect(movePath(path.join(folder, "src/a.ts"), folder, "/repo")).toBe(path.join("/repo", "src/a.ts"));
    expect(movePath("/repo-2/a.ts", "/repo", folder)).toBe("/repo-2/a.ts");
    expect(movePath("npm test", "/repo", folder)).toBe("npm test");
  });
});
