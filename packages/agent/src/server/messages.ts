import type { DranzStore } from "@dranz-oss/handoff";
import type { SwarmSnapshot } from "@dranz-oss/protocol";
import type { AgentMessage } from "../shared.js";

/**
 * The conversation as it was shown. The store keeps what the models need, which has no order between
 * steps and text.
 */
export class MessageTable {
  constructor(private readonly db: DranzStore["db"]) {
    db.exec(`CREATE TABLE IF NOT EXISTS agent_messages (
      position INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      thread_id TEXT NOT NULL,
      message_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS agent_messages_thread ON agent_messages (thread_id, position);`);
    // Whatever was running when the server last stopped is not running now.
    const cutOff = db.prepare("SELECT message_json FROM agent_messages WHERE json_extract(message_json, '$.status') = 'running'").all();
    for (const row of cutOff) {
      const message = JSON.parse(String(row.message_json)) as AgentMessage;
      db.prepare("UPDATE agent_messages SET message_json = ? WHERE id = ?").run(JSON.stringify(stopped(message)), message.id);
    }
  }

  list(threadId: string): AgentMessage[] {
    return this.db
      .prepare("SELECT message_json FROM agent_messages WHERE thread_id = ? ORDER BY position")
      .all(threadId)
      .map((row) => JSON.parse(String(row.message_json)) as AgentMessage);
  }

  save(threadId: string, message: AgentMessage): void {
    this.db
      .prepare(
        "INSERT INTO agent_messages (id, thread_id, message_json) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET message_json = excluded.message_json",
      )
      .run(message.id, threadId, JSON.stringify(message));
  }
}

/** Marks a message, and any step still running in it, as cut short. */
export function stopped(message: AgentMessage): AgentMessage {
  return {
    ...message,
    status: "stopped",
    ...(message.steps
      ? {
          steps: message.steps.map((step) =>
            step.status === "running" ? { ...step, status: "failed", output: "Stopped before it finished." } : step,
          ),
        }
      : {}),
    ...(message.swarm ? { swarm: stoppedSwarm(message.swarm) } : {}),
  };
}

/** Agents that had not finished did not finish. What the others did stays. */
function stoppedSwarm(swarm: SwarmSnapshot): SwarmSnapshot {
  const over = swarm.phase === "done" || swarm.phase === "failed" || swarm.phase === "stopped";
  return over
    ? swarm
    : { ...swarm, phase: "stopped", tasks: swarm.tasks.map((task) => (task.state === "done" || task.state === "failed" ? task : { ...task, state: "stopped" })) };
}
