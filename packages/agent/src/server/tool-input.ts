import type { StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

type Input = StandardSchemaWithJSON<Record<string, unknown>>;

/**
 * A tool's input as the MCP SDK takes it: a check, and a description as JSON Schema.
 *
 * The SDK leaves the description to zod, which has made one since 4.2. An app brings its own zod, and with an older one it
 * would lose all its tools, or every word of `.describe()`. So it is made here. Zod 3 is described the way the SDK used to.
 */
export function toolInput(object: z.ZodObject): Input {
  const describe = () =>
    "_zod" in object
      ? z.toJSONSchema(object, { io: "input", target: "draft-2020-12", override: addWhatOlderZodKnows })
      : zodToJsonSchema(object, { strictUnions: true, pipeStrategy: "input" });
  return { "~standard": { ...object["~standard"], jsonSchema: { input: describe, output: describe } } } as Input;
}

/** Before 4.2 every copy of zod kept titles and descriptions to itself. */
const addWhatOlderZodKnows: z.core.ToJSONSchemaParams["override"] = ({ zodSchema, jsonSchema }) => {
  const schema = zodSchema as unknown as z.ZodType;
  if ("jsonSchema" in schema["~standard"]) return;
  const { id: _, ...said } = schema.meta() ?? {};
  Object.assign(jsonSchema, said);
};
