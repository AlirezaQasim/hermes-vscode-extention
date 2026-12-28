# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.4.0] - 2026-12-29

### Added
- **Dual-Mode Remote Control Across All Hermes Messaging Platforms (`Models & Settings → Remote`):**
  - Dynamically discovers all messaging platforms from Hermes Core (`hermes-agent/plugins/platforms/` + installed `kind: platform` plugins + non-secret `.env`/`config.yaml` presence flags — zero hardcoded list, zero tokens/secrets read into the UI).
  - **Method A (Native Handoff):** Connects via `src/utils/hermesGatewayBridge.py` using Hermes's own authenticated `connect_gateway()` RPC (`handoff.request`, `handoff.state`) to hand ownership of a session to any configured messaging platform's `home_channel` (`Send to Mobile` button on session cards when enabled).
  - **Method B (Live Mirror Plugin):** Optional, default-OFF `hermes-vscode-remote-mirror` plugin managed inside shared `%LOCALAPPDATA%\hermes\plugins\` routing redacted alerts through Hermes `cron.delivery_queue.enqueue` (no duplicate bot token or polling loop).
  - **Security Controls:** Explicit warning banner when `approvals.approvers` is missing or contains `"*"`, inline `approvals.approvers` editor writing directly to shared `config.yaml`, granular privacy toggles (`mirrorApprovals`, `mirrorTurnSummary`, `mirrorToolProgress`, `mirrorIncludeDetails` — all OFF/minimal by default), and `Send Test Alert` verification action.
- **Authoritative Persisted Tool & Session Lifecycle Status (`hermesDb.py`):** Replaced hardcoded `"status": "done"` on historical tool calls with real pairing against `role="tool"` rows (`error` aligned with Hermes `_tool_result_failed`, including trailing warning text after JSON payloads; `done`; `interrupted` when no tool result exists and session is closed/idle; `running` only for active `session_admissions`). Surfaces `errorToolCount`, `interruptedToolCount`, `handoffPlatform`/`handoffState`, and `endReason` across `SessionsPanel`, `TasksActivityStrip`, and `ChatTimeline`.
- **Dynamic Extension Version Capsule (`ModelsPanel` → `System`):** Added a live `Extension Version` item inside `Hermes Core & Native Tools Status` reading directly from VS Code `extension.packageJSON.version` (`$appVersion`, zero hardcoding).

### Fixed
- **False `Responding...` / `90 done · 12 error` Replay Leak (`client.ts`, `chatView.ts`, `App.svelte`):** Raised `session/load` timeout (`30s → 60s`), added a post-settle/timeout replay grace window keeping `usage_update` open, tracked `isTurnActive` (`liveTurn`), and added cross-message `toolCall.id` deduplication across both extension host and Svelte store.
- **Panel Margins & `Sessions` Card Redesign (`chatView.css`):** Added `display: flex; flex-direction: column; gap: 8px;` to `.panel-header` (fixing `0px` touching boxes in `Skills`, `Plugins`, `Connectors`, and `Sessions`), increased `.cards-list` gap to `8px`, and added full `.session-card` surface/border/hover/archived styling matching the rest of the Hermes Portal panels.

## [1.3.1] - 2026-12-28

### Fixed
- **Marketplace Capsule Unstyled White Buttons (`Skills` / `Plugins` / `Connectors`):** Added complete Hermes Portal styling (dark & light themes) for `.marketplace-capsule-trigger`, `.marketplace-hover-panel`, `.mkt-sort-pill`, `.mkt-sort-pill.active`, `.mkt-refresh-btn`, `.mkt-count`, `.mkt-caret`, and `.mkt-meta-num`, plus 2-line description clamping in the capsule and 4-line clamping on long plugin descriptions (`PluginsPanel.svelte`) with full-text `title` tooltips.
- **`Tools` / `Tasks` Drawer Separation in Light & Dark Modes:** Gave `.tasks-drawer-body` an elevated contrasting fill (`#eef0f6` on light theme, `--p-card-solid` on dark), a stronger `2px` bottom border, and a soft downward drop shadow so expanded drawers never blend into the chat timeline.
- **Duplicate `{"output": ...}` Rows in `Tools` Count (`hermesDb.py`, `TasksActivityStrip.svelte`):** Stopped `query_messages()` from converting `role="tool"` output rows into synthetic `toolCalls` objects (which doubled `51` calls into `102`), and added a defensive filter for cached `{"output": ...}` entries in `TasksActivityStrip.svelte`.
- **Internal Gateway Notice Display (`ChatTimeline.svelte`):** Messages containing `[INTERNAL NOTIFICATION` or `[IMPORTANT: Background process` now render as distinct `Background / Gateway Notice` cards instead of human user chat bubbles.
- **Composer Size, Margins & Micro-Animations (`chatView.css`, `CommandCapsule.svelte`):** Tightened horizontal padding on `.composer-shell-dock`, enlarged `#prompt-input` (`rows="2"`, `min-height: 44px`), and added smooth `140–160ms` hover transitions and `popIn`/`drawerDrop` open animations across menus, drawers, cards, and popovers (respecting `prefers-reduced-motion`).
- **Docs Sync (`README.md`):** Updated version badges (`1.3.1`), design system description (`Hermes Portal`), test count badge (`85 Passed`), compatibility matrix, and VSIX install command.

## [1.3.0] - 2026-12-28

### Added
- **Hermes Portal Design System & Flex-Column Shell:** Replaced the patched `6,073`-line `chatView.css` (`212` `!important`, `31` `backdrop-filter`) with a compact flat-surface stylesheet derived directly from Nous Research Hermes Desktop (`Portal` navy ladder `#0a0a17`/`#0d0d1c`/`#171731`/`#202033`, signature `1px` composer bottom spectrum rim, AA status pairs, `.vscode-light` support, and CSS logical properties). Migrated `App.svelte` to a true `flex-direction: column` layout (zero clipping behind headers, zero bleed-through behind composer, zero `backdrop-filter` containing-block traps).
- **Unified Inline SVG Icon Set (`Icon.svelte`):** Replaced broken Windows Chromium emojis (`🗜️`, `📌`, etc.) with crisp `currentColor` inline SVGs across navbar, composer, Run Plan Bar, and timeline.
- **Goal Mode Architecture, Guardrails & Memory Manager (`ModelsPanel` 4 Sub-Tabs):** Added `Provider & Model`, `Goal & Guardrails`, `Memory & Rules`, and `System`:
  - Physically persisted Goal Mode options (`injectEnvContext`, `requireVerification`, `proposeBeforeOutOfScope`, `injectAgentsMdSummary`, UI Circuit Breaker thresholds) injected directly into real ACP prompts.
  - Direct surgical editor for shared `%LOCALAPPDATA%\hermes\config.yaml` (`compression.enabled`, `compression.threshold`, `tool_loop_guardrails.warnings_enabled`, `hard_stop_enabled`, `hard_stop_after.*`).
  - Direct disk editor for shared Hermes `MEMORY.md`, `USER.md`, and workspace `<cwd>/AGENTS.md` with char-limit visibility and strict containment path validation (zero separate DB).

### Fixed
- **CRITICAL — `session/cancel` JSON-RPC Notification (`src/acp/client.ts`):** `session/cancel` is now sent as a notification (no `id`) matching Hermes `acp/agent/router.py:112`, so the `Stop` button actually cancels running gateway turns.
- **`cancelTurn()` & Pending Approval Lock (`chatView.ts`, `permissionHandler.ts`):** Added `cancelAllPending()`, `try/catch`, buffer reset, `turnComplete` emission, and instant locking of pending `Approval needed` cards to `Cancelled`.
- **Context Window vs. Cumulative Billing Mixing (`sessionController.ts`, `client.ts`):** Strictly separated live single-request `contextUsed / maxContext` (`usage_update`) from cumulative `sessionInputTokens / Output / Total` (`state.db` / `PromptResponse.usage`), fixing `550.3k/262.1k (100%)` false overflow banners.
- **Timeline & Plan Bar Bug Fixes:** Fixed `47 running` counter bug (now displays separate `running · done · failed` counts), eliminated `{"locations":[]}` noise, pretty-printed `todo` payloads, wrapped full `Plan` task labels, added `Tools` filters with jump-to-timeline highlight, stopped `setupCodeBlocks()` from creating empty `code [Copy]` boxes while streaming `Thinking`, and distinguished `Approve Command` vs `Approve Edit` with risk indicators — keeping full live visibility of all commands and thinking.

## [1.2.1] - 2026-12-27

### Fixed
- **CRITICAL — Invisible Quick Action Dock (`+`) & Floating Menus (`backdrop-filter` Containing-Block Fix):** Added a `portal` Svelte action in `floatingPosition.ts` that mounts `#capsule-action-dock`, `#hud-nav-drawer`, `#telemetry-hud-window`, and `.cwd-dropdown-menu` directly onto `#app-container` (outside blurred `.command-capsule` and `#dashboard-navbar` ancestors) so `position: fixed` coordinates are always viewport-relative and never clipped off-screen. Also added a hover-to-click debounce guard so clicking `+` or `Chat ▾` right after hover never instantly closes the menu.
- **Alert Banners & Non-Chat Tabs Never Clip Behind Floating Navbar:** Moved `#cli-disconnected-banner` (red disconnected alert) and `.context-alert-banner` inside `#top-overlay-stack`, synced reactive `panelTopPad` for all secondary tabs (`Sessions`, `Skills`, `Plugins`, `Connectors`, `MCP`, `Models`), and synced dynamic `top` offset on `#notif-tray-panel` and `.notif-toast-stack`.
- **Tasks & Activity Strip Polish:** Fixed the mismatched background seam between the header arrow (`▴`) and the `📌` Pin button by unifying `.tasks-header-row:hover` and making `.pin-btn` flush inside the row. Added descriptive tool labels (`command` / `path` / `url` / `query`) so `Tools` no longer shows duplicate bare `terminal` rows, and refined drawer padding/scroll bounds.
- **Glass Opacity & Composer Pill Readability:** Increased frosted overlay opacity (`#command-capsule` `92%`/`95%`, `#dashboard-navbar` `86%`, `.tasks-strip` `90%`/`96%`) so scrolling text/Thinking blocks never bleed unreadably through the prompt input; removed the `max-width: 85px` truncation cutting off the context pill (`28.3k / 1M (2...`); normalized model/reasoning pills to neutral `chrome-pill` borders.

## [1.2.0] - 2026-12-27

### Added
- **Floating Frosted-Glass Chrome & Sticky `Tasks & Activity` Strip:** Chat timeline now spans full height behind floating frosted-glass `HudNavbar` and `CommandCapsule` (with `ResizeObserver` padding sync and the redundant bottom version strip removed). Replaced the single-purpose subagent bar with a sticky 1-line `Tasks & Activity` strip featuring 3 tabs (`Plan / Tasks` live from ACP `plan` & Hermes `todo`, `Tools`, `Subagents`), bounded high-opacity drawer (`max-height: 220px`), `📌` Pin mode docking chat underneath, and deliberate-scroll auto-collapse (`>40px`, ignoring streaming auto-scroll) when unpinned.
- **Clamped Floating Popovers & CSS Container Queries:** Added `src/ui/webview/utils/floatingPosition.ts` (`position: fixed` horizontal clamping, vertical flip, and `ResizeObserver` sync) across `+` Action Dock, `HudNavbar` drawer, `Telemetry HUD`, and `CWD` dropdown, plus `@container hermes-app` breakpoints (`260px` / `360px` / `540px` / `720px`).
- **Modular Webview Host Architecture:** Decomposed `src/ui/chatView.ts` (`2,059` → `~730` lines) into focused controllers (`webviewHtmlBuilder`, `syncController`, `marketplaceController`, `voiceController`, `sessionController`, `watcherCoordinator`) and strict runtime RPC guard (`rpcGuard.ts`).
- **Interactive Inline Diff Approval (`edit_approval`):** `PermissionHandler` now routes visible tool/edit requests directly into full-width Diff approval cards in the chat timeline with `Deny`, `Allow Session` (scoped per session), and `Approve Edit` actions (with safe fallback to VS Code prompts when hidden).
- **Autonomous Goal Mode, Live `@` Context, MCP Servers & Sketch → PNG:** Added toggleable workspace-scoped Goal Mode (`🚀`), live VS Code context collectors (`@file`, `@selection`, `@problems`, `@git`), shared `config.yaml` `MCP Servers` panel (`McpService` + `McpPanel.svelte`, zero separate DB), and lightweight native HTML5 `<canvas>` `Sketch / Wireframe → PNG` modal with Vision-capability warning.
- **Quick Model Swap Recovery:** Added one-click inline model swap dropdown on `404` / `401` / `429` error cards plus non-blocking stale-model warnings before sending.

### Fixed
- **Cohesive Palette & Border Hierarchy:** Unified resting `1px` neutral borders with hover-only Obsidian-Gold glow on clickable chrome, Violet accents for AI/actions, semantic-only status hues, warm Gold user bubble tint, zero neon hover on message bubbles/static Diff cards, and eliminated jarring bright-blue `--primary` clashes and the vanishing `.tasks-strip` hover border bug.
- **Resolved `${workspaceFolder}` CWD Pill & Dead Code Cleanup:** Resolved workspace folder path properly via `getHermesSafeCwd()` so raw `${workspaceFolder}` never appears in the UI, deleted obsolete `src/ui/chatView.js` (`1,364` lines), and removed deprecated `ts-jest` config options.

## [1.0.6] - 2026-12-27

### Added
- **Live Hermes Update Watcher (`install-stamp.json`):** Watches `%LOCALAPPDATA%\hermes\hermes-agent\install-stamp.json` plus model caches so in-terminal Hermes updates trigger a non-blocking background sync inside the dynamic status capsule without restarting VS Code.
- **Purple Neon Hover Action Dock (`+`):** Decluttered the prompt capsule by consolidating Attach, Voice Note, Skills, Plugins, Connectors, New Chat, and Clear History inside a purple neon hover menu with staggered dynamic animations (and full click/keyboard support).
- **Compact Hover Navigation Drawer (`HudNavbar`):** Streamlined the top navbar into a minimal bar with an animated hover/click drawer revealing all views (`Chat`, `Sessions`, `Skills`, `Plugins`, `Connectors`, `Models & Settings`) with live badge counters and a Notification Bell.
- **Connectors Tab (Live OAuth via `hermes connectors`):** Added `ConnectorService` and `ConnectorsPanel` driven directly by `hermes connectors` (`list`, `accounts`, `connect` opening the official browser OAuth URL via `vscode.env.openExternal` with copy-link & cancel controls, `disconnect`, `enable/disable`, and `hermes auth upgrade` guidance). Zero hardcoding, zero separate DB.
- **Live Contextual Marketplace Hover Capsules:** Added `MarketplaceService` reading `skills-index.json` and upgraded `PluginService` to support official mirrors with a `16 MB` cap (fixing truncation past `2 MiB`), HTTPS host allowlisting, `ETag` caching, and honest offline/cached fallbacks across `Skills`, `Plugins`, and `Connectors`.
- **Subagent Summary & Notification Tray:** Added collapsible live `session-subagent-summary` tracking for delegated tasks and a lightweight Notification Tray + capped non-overlapping toast stack.

### Fixed
- **Provider Parser & Empty Model Dropdown:** Sanitized `model.provider` in `ConfigService.ts`, scoped `model:` block parsing in `hermesDb.py` to prevent `api_mode` bleed, and added reactive provider auto-snap in `ModelsPanel.svelte` to eliminate `(0 models)` empty dropdowns.
- **RTL Operator Rows & Card Hover Consistency:** Fixed `#rank` bidi ordering beside English operator names in RTL mode and added matching Obsidian-Gold neon `:hover` glow + `backdrop-filter` to `.config-form-card.obsidian-card`.

## [1.0.5] - 2026-12-24

### Added
- **Non-Blocking Sync Architecture & Dynamic Capsule:** Full blocking setup modal now appears **only on first-ever activation** (`hermes.initialActivationSyncDone` in `globalState`). Subsequent launches run non-blocking background sync inside the `#hud-status-pill` dynamic capsule (`hermes.autoSyncOnStartup`), and local refreshes (`refreshSessions`, `refreshSkills`, `refreshUsage`) never trigger blocking modals or live catalog syncs.
- **Explicit Environment Sync & System Status in Settings:** Added dedicated `Sync All Environments (CLI / GUI / VS Code)` card showing `lastSyncedAt` and a `Hermes Core & Native Tools Status` panel displaying shared `hermesVersion`, `configFormat`, `acpAvailable`, `chromiumAvailable`, `cuaDriverVersion`, `nodeVersion`, `anydocReady`, `nemoRelayReady`, and `pluginsCount`.
- **Custom Skills CRUD (Shared Storage):** Create, read/edit, and delete custom skills directly inside `%LOCALAPPDATA%\hermes\skills\<category>\<name>\SKILL.md` with path-traversal protection, bundled vs. custom vs. revoked badges, and bidirectional `fs.watch` sync with CLI/GUI.
- **Plugins Tab (Shared Storage + Official Catalog):** Added `PluginService` and `PluginsPanel` reading `%LOCALAPPDATA%\hermes\plugins\` and `.install-metadata.json` directly alongside the official Hermes catalog (`https://hermes-assets.nousresearch.com/api/plugin-catalog.json`), supporting install/update/enable/disable/remove via Hermes CLI with sanitized env and `fs.watch` sync.
- **Hermes Agent v1.1.0+ Alignment & HUD Enhancements:** Added `probeHealth()` in `HermesACPClient` compatible with `_BenignProbeMethodFilter` (`-32601`), Prompt Cache Hit % display in Telemetry HUD, diff line highlighting, scroll-stability guards, and UX Movement modal anatomy (header + close X, short body, explicit footer actions).

### Fixed
- **Complete Reactive i18n (`en` / `fa`) & Dual-Layer RTL/LTR Rebuild:** Eliminated hardcoded Persian strings across all Svelte components, stores, `chatView.ts`, and `extension.ts` using reactive `$t(...)` (`tStore`) and backend `stageKey` identifiers. Converted chrome styling to CSS Logical Properties while preserving natural per-block bidi (`dir="auto"` / `unicode-bidi: plaintext` + `<bdi>`) for chat content and strict LTR isolation for code/URLs/IDs.
- **Security Hardening:** Replaced `Math.random()` CSP nonce generation with `crypto.randomBytes(16).toString('hex')`, added HTML sanitization prior to `{@html ...}`, validated webview-to-host message payloads, and restricted `openSkillFile` / skill CRUD strictly inside the Hermes skills directory.

## [1.0.4] - 2026-11-19

### Fixed
- **SQLite Trigger Deletion Guard:** Fixed error `Refused to delete a session that has gateway runtime history` caused by SQLite trigger `sessions_runtime_ledger_delete_guard` firing when deleting sessions. Explicitly cascades deletions through `session_admissions` (`target_session_id`), `worker_executions` (`session_id`), `messages`, and gateway ledger tables before safely removing sessions.
- **Permanent Session Deletion & Chat Clear:** Ensures physical deletion of sessions and all associated messages from `state.db` when deleting from Sessions tab (Active & Archived) or clearing history from the Chat tab, preventing session resurrection upon resume or reload.
- **Daemon Lifecycle Synchronization:** Terminated stale Python daemon instances during extension initialization and reload, ensuring up-to-date database handlers execute without IPC protocol mismatch.

## [1.0.3] - 2026-11-19

### Fixed
- **Session Deletion & Database Locking:** Fixed SQLite file locking issue in `hermesDb.py` and persistent daemon IPC where unclosed database connections prevented deletions (`database is locked`), causing session deletion failures in Active and Archived tabs. Added dynamic multi-table cascading cleanup and seamless CLI execution fallback.
- **Clear Chat Confirmation Modal:** Added a mandatory confirmation dialog to the Clear Chat button (🧹) in CommandCapsule with clear warning of irreversibility before any clearing occurs.
- **Permanent Chat Reset:** Resolved ghost session resurrection where cleared conversations could be reloaded from the Sessions tab. Clearing chat history now permanently deletes past messages from the database and initializes a fresh, isolated session ID.
- **Daemon IPC Responsiveness:** Switched Python daemon from buffered `for line in sys.stdin` to unbuffered `sys.stdin.readline()`, ensuring immediate line-by-line processing without pipe buffering latency.

## [1.0.2] - 2026-11-14

### Fixed
- **API Key Persistence:** Fixed duplicate `OPENROUTER_API_KEY` entries in `.env` and updated configuration updater to prune all previous duplicates, ensuring new keys persist and display correctly with updated masked tags.
- **OpenRouter Model Catalog & Free Tier Filter:** Added Hermes curated static models to OpenRouter model list, ensuring free models like `nvidia/nemotron-3-ultra-550b-a55b:free`, `nvidia/nemotron-3.5-lightning:free`, and others are indexed, categorized, and visible when the Free Tier filter is active.
- **Dynamic Model Selection:** Automatically snaps model selection to valid options upon changing operators or filters, preventing empty model select fields.
- **Conditional Skill Learning Card:** Fixed the purple learning card ("از این پروژه یاد می‌گیرم") so it only appears when the agent is actively learning or writing a skill, rather than unconditionally on every assistant response.

## [1.0.1] - 2026-11-14

### Added
- Native voice notes and audio recording pipeline with PowerShell engine and Google Gemini STT integration
- Direct sync with authoritative Hermes registry (`models_dev_cache.json`) for exact live models per provider (including all 19 native Google Gemini models)
- Reasoning effort level selection integrated with `config.yaml` and live ACP prompt parameters
- Real-time token and thought streaming with millisecond responsiveness
- Responsive multi-row layout for command capsule controls across compact screens and sidebars

### Fixed
- Fixed model list discrepancy where Google AI Studio displayed OpenRouter catalog entries
- Fixed turn hang and perpetual thinking timer when submitting voice notes or encountering API failures
- Fixed `base_url` contamination when switching from aggregator providers to native API endpoints
- Fixed button collision and overlapping in CommandCapsule on narrow screens
- Fixed icon differentiation between Model Switcher and New Chat buttons
- Fixed auto-approve permission bypass for file operations and workspace editing

## [1.0.0] - 2026-09-18

### Added
- Initial release of Hermes Agent VS Code Extension
- Full ACP (Agent Client Protocol) integration with Hermes Agent
- Rich chat webview with streaming markdown rendering
- Session management (create, load, list, fork, delete)
- Skills tree view with category organization
- Tools tree view showing available Hermes tools
- Status bar with connection status, token usage, mode, auto-approve indicator
- Slash command support with grouped menu
- File system integration (read, write, edit, delete, search)
- Terminal integration for command execution
- Permission handling with approval dialogs
- Model and provider switching
- Token usage tracking with visual warnings
- Queue and interrupt support for concurrent prompts
- Configuration via VS Code settings
- Keybindings for common actions
- Multi-platform support (Windows, macOS, Linux)

### Features
- Streaming responses with real-time updates
- Tool call visualization with status indicators
- Thinking/reasoning display
- Image rendering from Hermes MEDIA protocol
- Copy buttons on code blocks
- Syntax highlighting in chat
- Session persistence across reloads
- Skills multi-select injection
- Auto-approve permissions toggle
- Comprehensive command palette integration

## [Unreleased]

### Planned
- MCP server configuration UI
- Custom theme/skin support
- Pet mascot integration
- Voice input/output support
- Web dashboard integration
- Bot mode UI
- Collaborative session sharing
- Advanced permission policies
- Export/import sessions
- Workspace-specific configurations