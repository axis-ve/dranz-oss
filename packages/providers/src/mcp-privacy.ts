import { isLoopbackUrl, isOfficialVeniceEndpoint, type McpServerSpec, type PrivacyTier } from "@dranz-oss/protocol";

/** Filters MCP servers according to thread privacy tier so strict_local / venice_plus_local never connect off-boundary. */
export function filterMcpServersForPrivacy(servers: McpServerSpec[] | undefined, tier: PrivacyTier | undefined): McpServerSpec[] {
  if (!servers?.length) return [];
  if (!tier || tier === "team_subscriptions") return servers;
  return servers.filter((spec) => {
    if (spec.url) {
      if (isLoopbackUrl(spec.url)) return true;
      return tier === "venice_plus_local" && isOfficialVeniceEndpoint(spec.url);
    }
    // External stdio commands (e.g. `npx mcp-remote https://...`) can make arbitrary network calls, so exclude under strict_local.
    return tier !== "strict_local";
  });
}
