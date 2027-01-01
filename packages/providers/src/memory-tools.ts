import type { AgentMemoryInput, ConversationMatch, RuleProposal } from "@dranz-oss/handoff";
import { memoryRows } from "@dranz-oss/handoff/context";
import {
  MemoryCategorySchema,
  MemoryKindSchema,
  MemoryScopeSchema,
  type MemoryRetrievalHit,
  type MemoryWriteOutcome,
  type ProviderTurnCallbacks,
} from "@dranz-oss/protocol";
import { z } from "zod";
import { LOCAL_CODING_TOOLS, type OpenAiToolDefinition } from "./tool-definitions.js";

const text = z.string().trim().min(1);
const texts = z.array(text).optional();

const RememberSchema = z.object({
  scope: MemoryScopeSchema.describe("Every project, or only this one."),
  kind: MemoryKindSchema.describe("What it is. A standard, preference, workflow or errand applies on every turn once the user says yes to it. They are asked when they said it in this conversation. Until then it is a suggestion, shown when it matches, like the others."),
  key: text.describe("A short name, such as package_manager. Saving under the same name replaces what it said."),
  value: text.describe("What to remember. For a rule the user asked for, copy their sentence word for word, in their language."),
  tags: texts.describe("Other words to find it by."),
  ttlHours: z.number().positive().optional().describe("Forget it after this many hours."),
  anchorPaths: texts.describe("Files it is about. You are told when they have changed since."),
  relationHint: z.enum(["updates", "extends"]).optional().describe("`extends` adds to what the name already says."),
});
const Remember = RememberSchema.extend({
  kind: MemoryKindSchema.optional(),
  category: MemoryCategorySchema.optional(),
}).refine((m) => m.kind ?? m.category, { message: "kind is required" });
const Recall = z.object({
  query: text.describe("Words, a file path or a name."),
  scope: MemoryScopeSchema.optional().describe("Search only here."),
  limit: z.number().int().min(1).max(25).optional().describe("At most this many (default 8, max 25)."),
  includeHistory: z.boolean().optional().describe("Also search versions that were replaced."),
});
const Forget = z.object({
  idOrKey: text.describe("Its id or its name."),
  scope: MemoryScopeSchema.optional().describe("Look only here."),
});

const SearchConversation = z.object({
  query: text.describe("Words that were used, a file or a name."),
  limit: z.number().int().min(1).max(10).optional().describe("At most this many (default 5)."),
});

export type SearchConversationInput = z.infer<typeof SearchConversation>;
export type RecallMemoryInput = z.infer<typeof Recall>;
export type ForgetMemoryInput = z.infer<typeof Forget>;

/** Turn callbacks plus the memory tools. A tool whose callback is missing is not offered to the model. */
export interface ExtendedTurnCallbacks extends ProviderTurnCallbacks {
  /** `agreed` is the rule the user said yes to, as `onProposeRule` gave it. */
  onRememberPreference?: (memory: AgentMemoryInput, agreed?: RuleProposal) => MemoryWriteOutcome | Promise<MemoryWriteOutcome>;
  /** What to ask the user before this is saved, when it would be a rule for every later agent. */
  onProposeRule?: (memory: AgentMemoryInput) => RuleProposal | undefined;
  onRecallMemory?: (input: RecallMemoryInput) => MemoryRetrievalHit[] | Promise<MemoryRetrievalHit[]>;
  /** Looks back in this conversation, also at what no longer fits in the prompt. */
  onSearchConversation?: (input: SearchConversationInput) => ConversationMatch[] | Promise<ConversationMatch[]>;
  onForgetMemory?: (input: ForgetMemoryInput) => { ok: boolean; reason?: string } | Promise<{ ok: boolean; reason?: string }>;
}

const zodTool = (name: string, description: string, schema: z.ZodType): OpenAiToolDefinition => {
  const { $schema: _s, additionalProperties: _a, ...parameters } = z.toJSONSchema(schema) as Record<string, unknown>;
  return { type: "function", function: { name, description, parameters } };
};

const MEMORY_TOOLS = {
  onRememberPreference: zodTool(
    "remember_preference",
    "Save something worth knowing in later conversations: a preference, a rule, a fact or a way of working. Do not save secrets or what the code already says.",
    RememberSchema,
  ),
  onRecallMemory: zodTool("recall_memory", "Search what was saved in earlier conversations.", Recall),
  onSearchConversation: zodTool(
    "search_conversation",
    "Look up what was said earlier in this conversation, word for word. Use it when something you need was left out.",
    SearchConversation,
  ),
  onForgetMemory: zodTool(
    "forget_memory",
    "Stop using a saved memory that is wrong or out of date. Only the user can remove one the user set.",
    Forget,
  ),
} as const;

export type MemoryToolCallbacks = Pick<ExtendedTurnCallbacks, keyof typeof MEMORY_TOOLS | "onProposeRule">;

/** The tools a turn can really use: the memory ones are offered only when something answers them. */
export function localToolsFor(callbacks: MemoryToolCallbacks): OpenAiToolDefinition[] {
  const memory = Object.entries(MEMORY_TOOLS).filter(([name]) => callbacks[name as keyof MemoryToolCallbacks]);
  return [...LOCAL_CODING_TOOLS, ...memory.map(([, tool]) => tool)];
}

interface MemoryToolResult {
  ok: boolean;
  isError: boolean;
  output: Record<string, unknown>;
}

const refuse = (error: string): MemoryToolResult => ({ ok: false, isError: true, output: { ok: false, error } });
const problem = (error: z.ZodError) => error.issues.map((i) => [i.path.join("."), i.message].filter(Boolean).join(": ")).join("; ");

async function invokeMemory<T, Fn>(
  callback: Fn | undefined,
  schema: z.ZodType<T>,
  args: unknown,
  run: (fn: Fn, data: T) => Promise<MemoryToolResult>,
): Promise<MemoryToolResult> {
  if (!callback) return refuse("Memory is not available in this turn.");
  const input = schema.safeParse(args);
  return input.success ? run(callback, input.data) : refuse(problem(input.error));
}

/** The rule a call of `remember_preference` would make, for the question before it. Undefined when it makes none. */
export function ruleProposedBy(callbacks: MemoryToolCallbacks, name: string, args: unknown): RuleProposal | undefined {
  const input = name === "remember_preference" && callbacks.onRememberPreference ? Remember.safeParse(args) : undefined;
  return input?.success ? callbacks.onProposeRule?.(input.data) : undefined;
}

/** Runs one of the memory tools. Undefined for any other tool. */
export async function runMemoryTool(callbacks: MemoryToolCallbacks, name: string, args: unknown, agreed?: RuleProposal): Promise<MemoryToolResult | undefined> {
  switch (name) {
    case "remember_preference":
      return invokeMemory(callbacks.onRememberPreference, Remember, args, async (fn, data) => {
        const { action, memory, reason, findings } = await fn(data, agreed);
        const ok = action !== "quarantined" && action !== "conflict";
        return { ok, isError: !ok, output: { ok, action, id: memory.id, ...(reason ? { reason } : {}), ...(findings.length > 0 ? { findings } : {}) } };
      });
    case "recall_memory":
      return invokeMemory(callbacks.onRecallMemory, Recall, args, async (fn, data) => {
        const memories = memoryRows(await fn(data));
        return { ok: true, isError: false, output: { ok: true, count: memories.length, memories } };
      });
    case "search_conversation":
      return invokeMemory(callbacks.onSearchConversation, SearchConversation, args, async (fn, data) => {
        const matches = await fn(data);
        return { ok: true, isError: false, output: { ok: true, count: matches.length, matches } };
      });
    case "forget_memory":
      return invokeMemory(callbacks.onForgetMemory, Forget, args, async (fn, data) => {
        const { ok, reason } = await fn(data);
        return { ok, isError: !ok, output: { ok, ...(reason ? { reason } : {}) } };
      });
    default:
      return undefined;
  }
}
