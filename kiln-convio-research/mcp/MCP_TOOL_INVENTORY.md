# MCP Tool Inventory — KILN × CONVIO

## Remote MCP server: Convio (remote:08da74d4-83a4-44ec-b34b-81065ea33781)

### Discovery tools

| Tool | Description | Input |
|---|---|---|
| `find_skills` | Search Convio's skill library for the task at hand and get back the few that fit, plus any tools worth running. | `query` (plain words), `pack` (optional), `limit` (default 8) |
| `list_packs` | Browse Convio's skill library by speciality, with how many skills each pack holds and which the user has installed. | `pack` (optional) |
| `search_capabilities` | Find Convio services for a task, for example "screenshot my deployed site", "a Postgres database" or "read a web page". Leave the query empty to list everything. | `query` (optional) |

### Skill management tools

| Tool | Description | Input |
|---|---|---|
| `find_skills` | Search Convio's skill library for the task at hand and get back the few that fit, plus any tools worth running. | `query` (plain words), `pack` (optional), `limit` (default 8) |
| `get_skill` | Read a skill's full instructions, or one of its supporting files. Always read a skill before following it. | `id` (skill id from find_skills), `file` (supporting file, optional), `offset` (character offset, optional), `download` (true to download whole skill folder) |
| `start_project` | Begin building something with Convio: a website, online store, web app, API, mobile app, AI feature, game, 3D model or asset, security audit, a new feature or a bug fix. | `goal` (required), `mode` (optional: recommended/ask), `fresh` (optional), `pipeline` (optional) |
| `project_status` | Show a project's progress, the stage it is on and the answers recorded so far. | `run_id` (optional, defaults to most recent unfinished) |
| `next_stage` | Record what you did (and the user's answers) for the current stage, then get the next stage's instructions, skills and tools. | `mode` (recommended/ask), `stay` (optional), `run_id` (optional), `answers` (optional), `summary` (optional), `evidence` (optional) |
| `install_pack` | Install a speciality pack so its skills rank first in every find_skills result for this user. | `pack` (required), `remove` (optional) |

### MCP search discovery tools

| Tool | Description | Input |
|---|---|---|
| `find_references` | Get detailed breakdowns of well-made real websites that fit what you're building: layout section by section, type, colour, motion and what to borrow. | `query` (required), `kind` (optional, e.g. saas, landing, ecommerce), `limit` (default 4), `screenshots` (0-3) |

### Supabase device tools (on user's computer)

| Tool | Description | Input |
|---|---|---|
| `list_organizations` | Lists all organizations that the user is a member of. | (none) |
| `list_projects` | Lists all Supabase projects for the user. | (none) |
| `get_organization` | Gets details for an organization. Includes subscription plan. | `id` (organization ID) |
| `get_project` | Gets details for a Supabase project. | `id` (project ID) |
| `get_cost` | Gets the cost of creating a new project or branch. | `type` (project/branch), `organization_id` (required) |
| `get_advisors` | Gets a list of advisory notices for the Supabase project. | `project_id` (required), `type` (security/performance, optional) |
| `get_project_url` | Gets the API URL for a project. | `project_id` (required) |
| `list_tables` | Lists all tables in one or more schemas. | `project_id` (required), `schemas` (default ["public"]), `verbose` (optional) |
| `list_extensions` | Lists all extensions in the database. | `project_id` (required) |
| `list_migrations` | Lists all migrations in the database. | `project_id` (required) |
| `list_edge_functions` | Lists all Edge Functions in a Supabase project. | `project_id` (required) |
| `list_branches` | Lists all development branches of a Supabase project. | `project_id` (required) |

### Total MCP tool count

- Remote (Convio): 12 tools (find_skills, list_packs, search_capabilities, find_skills, get_skill, start_project, project_status, next_stage, install_pack, find_references — with 2 find_skills entries noted separately)
- Device (Supabase): 13 tools (list_organizations, list_projects, get_organization, get_project, get_cost, get_advisors, get_project_url, list_tables, list_extensions, list_migrations, list_edge_functions, list_branches)
- **Grand total: 25 tools**

## Device MCP server: supabase (device:a4a82b8a-eee7-44e1-bad8-8417e5484f7a:supabase)

Tool count: 13 (listed above).
