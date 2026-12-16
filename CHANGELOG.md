# Changelog

> **Origin**: Independent development of AIM Knowledge Base began on **2026-11-24**, based on [Zleap-AI/SAG](https://github.com/Zleap-AI/SAG) commit [`cc784f5`](https://github.com/Zleap-AI/SAG/commit/cc784f54203b6b2e169cf4c3100a4f158712a888). That commit is the second commit after SAG **v1.9.2** (`v1.9.2-2-gcc784f5`) and the parent of the first AIM commit [`eb71426`](https://github.com/boyanilu/AIM-Knowledge-Base/commit/eb714268e5cb6e2c3adf3c342494c12546876e55).
>
> This file tracks changes in AIM Knowledge Base only and does not include SAG historical changelogs.

AIM Knowledge Base follows Semantic Versioning independently of SAG. Each [release](https://github.com/boyanilu/AIM-Knowledge-Base/releases) uses a `vX.Y.Z` tag. The API, Web app and desktop client share that version.

## [Unreleased]

### Changed

- Closing the Knowledge Bundle export dialog now cancels a pending export. Once the ZIP is ready, closing the dialog stops any download still being prepared and keeps the completed ZIP available until it expires.
- The KG plugin 0.0.4, Web branding plugin 0.1.3 and no-web-search preset 1.0.2 were tested with DeepSeek Harness `0.3.0-rc.2`. Install each integration you use once in your existing profile. Later DSH 0.x releases, including prereleases, no longer require a new package just because the host version changed.

### Fixed

- Bundle exports now clean up temporary files when they finish, fail or are cancelled. The server checks for expired transfers at startup and every 15 minutes. Windows cleanup handles read-only ZIPs and retries locked files without blocking other transfers.

## [0.0.4] - 2026-12-14

### Upgrade notes

- Docker Compose now defaults to DashScope’s `qwen3-vl-embedding` with 2560 dimensions. Keep your existing model, endpoint, API key and dimensions until you rebuild the index. If you relied on the old defaults, set `SAG_EMBEDDING_MODEL=Qwen/Qwen3-Embedding-4B`, `SAG_EMBEDDING_BASE_URL=https://api.302ai.cn/v1` and `SAG_EMBEDDING_DIMENSIONS=1024` in the root `.env` before upgrading (#32).
- Embeddings can reuse an OpenAI-compatible LLM key only when both endpoints share the same scheme, host and effective port. Otherwise, set `SAG_EMBEDDING_API_KEY` or save a separate key in Settings (#32).
- Docker Compose now allows two hours for MinerU polling by default. API proxy forwarding is opt-in through `SAG_HTTP_PROXY` and `SAG_HTTPS_PROXY` (#32).
- AIM now supports self-hosted MinerU 4.4.6 and remains compatible with 4.2.3. Existing V1 Tasks API connections need no configuration changes. Upgrading MinerU leaves cached parsing results unchanged (#36).
- The KG plugin 0.0.3, Web branding plugin 0.1.2 and no-web-search preset 1.0.1 now target DeepSeek Harness (DSH) `0.3.0-rc.1`. Use Node.js `^24.22.3` or `>=26.13.1` and reinstall the integrations you use in your existing profile (#37).

### Added

- Track document processing by stage, see how many chunks have been extracted and follow deletion through five stages (#25, #29, #31).
- Hide sources from default search, chat, agent and MCP queries while keeping them available for explicit selection (#27).
- Configure public URLs, upload limits, job concurrency, search settings and knowledge bundle limits through Docker Compose (#32).
- Disable the built-in `web_search` and `web_fetch` tools with an optional DSH preset (#33).
- Configure self-hosted MinerU in Web settings. AIM clears the old API key when you change the self-hosted URL or switch between hosted and self-hosted MinerU (#36).

### Fixed

- OCTX exports skip events without entities (#28). Imports can reuse vectors across endpoints when normalized model names, dimensions and other compatibility settings match. Model name comparisons ignore case and provider prefixes (#30).
- Deleting documents and sources now cleans up associated files and image vectors more reliably (#31).
- The Web and desktop sidebars now show the version from the Web package. Release checks, README badges and desktop updates use AIM Knowledge Base versions and the project's own GitHub repository (#35).
- When MinerU splits long PDF pages, AIM uses the pagination plan to restore the original page numbers in the heading index (#36).

### Maintenance

- Updated all stages of the Web Docker image to Node.js 24 (#32).
- Stabilized API tests for job queues, streaming and teardown (#33).
- Updated the agent guide for DSH packaging, presets and skills (#34).

## [0.0.3] - 2026-12-10

### Added

- **Multimodal Image Parsing, Rendering, and Cross-Modal Search** (#3, #12, #14, #15):
  - Safely persist, serve, and render Markdown asset images produced during document parsing (e.g., MinerU) scoped by document publication (#3).
  - Implemented comprehensive multimodal embedding and search powered by `qwen3-vl-embedding`; added sidecar LanceDB image vector indexing and multimodal retrieval (text-to-image, image-to-image), decoupling image vectors from text vectors with generational isolation and rebuild support (#12, #14).
  - Added drag-and-drop image upload in Web search and chat inputs; enabled related image displays in both list and graph search views, and embedded retrieved knowledge base images in chat agent answers; stabilized streaming image placeholders (#12, #15).
- **Full Knowledge Bundle Export and Import** (#18, #19, #20):
  - Supported export and import of self-contained knowledge bundles (`.zip`) containing original files, parsing artifacts, and vector data, complete with a structured transfer task list and interactive decision UI (#18).
  - Added an optional vector reset (`reset_vectors`) trigger during bundle import when vector configurations mismatch, aligning preflight checks with execution-stage reuse decisions (#19).
- **One-Click Vector Rebuild and Model Provenance** (#11, #13):
  - Recorded and displayed processing model provenance (extraction and embedding models) for sources and documents, differentiating current configurations from historical models (#11, #17).
  - Added full knowledge base vector rebuild capability in Settings, displaying vector dimensions and rebuild statuses to regenerate all text and image vectors upon model or parameter changes (#13, #14).
- **DSH Plugin Ecosystem Evolution: `dsh-brand` and `@aim-lab/dsh-kg`** (#4, #17, #21, #23):
  - Added AIM-Lab branding plugin `integrations/dsh-brand` (#4).
  - Added and polished knowledge graph QA plugin `@aim-lab/dsh-kg` (formerly `dsh-kg`) along with the `kg-knowledge-qa` Skill, supporting local connection discovery, document ingestion/search/reading, multimodal image hits, `hasMore` truncation hints, and displaying retrieved knowledge base images as DSH attachments (#17, #21, #23).
  - Upgraded `@aim-lab/dsh-kg` to adapt to DSH Host `0.2.2-rc.5`, and removed the deprecated `dsh-sag` plugin and obsolete CI/release workflows (#23).
- **Configuration and Runtime Environment Updates** (#15, #21, #23):
  - Added `SAG_EMBEDDING_MAX_TOKENS` environment variable to configure the per-input token limit for embedding models (#23).
  - Updated environment defaults: increased `SAG_MAX_UPLOAD_MB=256`, added `SAG_LLM_EXTRA_BODY` pass-through, set `SAG_EMBEDDING_DIMENSIONS=2560`, and adjusted self-hosted MinerU tier and polling timeout defaults (#15, #21, #23).

### Fixed & Changed

- **Web Interface and UX Enhancements** (#9, #17, #23):
  - Refined workspace UI, navigation shell modes, and Knowledge Universe graph rendering budgets; improved layout measurement and login redirect handling (#17).
  - Fixed rendering issues caused by fused display math delimiters (`$$$$`) (#23).
  - Improved chat message text selection contrast (#9).
- **Knowledge Bundle Transfer Lifecycle and Long-Path Hardening** (#20):
  - Added ASGI request body size limit middleware to reject oversized bundle uploads before disk staging with HTTP `413`; trimmed polling payloads and exposed skipped source warnings in export dialogs.
  - Implemented cleanup (GC) for expired export artifacts and reclaimed documents/partitions when updating existing sources; resolved long path issues on Windows during bundle archive inspection and extraction.
- **Windows and Cross-Platform Reliability** (#5, #22):
  - Resolved `[WinError 5] Access is denied` on Windows during MinerU sidecar directory replacement by quarantining old directories before cleanup (#22).
  - Unified line endings via `.gitattributes` and ensured cross-platform compatibility for text parsing and plugin package checks (#5, #17).
- **Test and CI Stability** (#6, #18, #21, #23):
  - Added retry logic for source MCP engine timeouts, pruned redundant coverage, and stabilized bundle roundtrip and DSH-KG CI/acceptance suites (#6, #18, #21, #23).

## [0.0.2] - 2026-11-30

> Corresponding release PR #2 (`boyanilu/dev` merged into `main`), featuring MinerU 4.2 Tasks API, Qwen3-VL text embeddings, and AIMLab branding.

### Added

- **Qwen3-VL Text Embeddings** (#2):
  - Added pure-text embedding support for `qwen3-vl-embedding`; switching embedding models requires rebuilding existing knowledge base vectors even when dimensions match.
- **MinerU 4.2 Tasks API Support** (#2):
  - Migrated self-hosted MinerU client to the 4.2 Tasks API, improving parsing job recovery and robustness.
- **AIMLab Branding** (#2):
  - Branded the knowledge base for AIMLab and renamed the default assistant to AIDesigner.
