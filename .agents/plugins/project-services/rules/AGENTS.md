# Project Service Isolation — Elite-Doctor-Checkin-REV

This workspace uses a project-scoped Antigravity MCP plugin (`project-services`) so its cloud accounts remain strictly isolated from other repositories.

## Rules
- **ALWAYS** use this project's namespaced MCP servers below instead of global MCP servers (such as the global `vercel` plugin) to avoid cross-account mistakes.
- **NEVER** commit `.agents/plugins/project-services/mcp_config.json` (it is gitignored and contains account tokens).

## Bound Services
- **GitHub** (`elite-doctor-checkin-github`): account `mohanadmd07`, repo `mohanadmd07/Elite-Doctor-Checkin-REV`
- **Supabase** (`elite-doctor-checkin-supabase`): project ref `unlinked (set `--project-ref` once linked)`
- **Vercel** (`elite-doctor-checkin-vercel`): project `elite-doctor-checkin-rev`, orgId `team_GwyPj0ANvK1WAmSipxnovZFH`, projectId `prj_ouONBxbQE07g36dVzIEdbVjT68LY`
