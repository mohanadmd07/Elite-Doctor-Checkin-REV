# Project Service Isolation — Elite-Doctor-Checkin-REV

This workspace uses a project-scoped Antigravity MCP plugin (`project-services`) authenticated via isolated OAuth (`~/.mcp-auth/elite-doctor-checkin`) so its cloud accounts remain strictly isolated from other repositories.

## Rules
- **ALWAYS** use this project's namespaced MCP servers below instead of global MCP servers (such as the global `vercel` plugin) to avoid cross-account mistakes.
- On first use, sign into the exact account for each service when the browser OAuth prompt opens.

## Bound Services
- **GitHub** (`elite-doctor-checkin-github`): account `mohanadmd07`, repo `mohanadmd07/Elite-Doctor-Checkin-REV`
- **Supabase** (`elite-doctor-checkin-supabase`): project ref `unlinked` (append `?project_ref=<ref>` to the MCP URL once linked)
- **Vercel** (`elite-doctor-checkin-vercel`): project `elite-doctor-checkin-rev`, orgId `team_GwyPj0ANvK1WAmSipxnovZFH`, projectId `prj_ouONBxbQE07g36dVzIEdbVjT68LY`
