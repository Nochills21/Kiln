# Skill Index — KILN x CONVIO

**Total: 4171 skills from 103 publishers across 19 packs** (per live `list_packs`, re-checked 2026-12-15). This index lists every distinct skill ID actually obtained in this audit from `list_packs(pack)` top lists and systematic `find_skills(query, pack, limit:25)` searches across all 19 packs, deduplicated. No ID was invented. Full enumeration of 4171 IDs is not possible through the MCP: `find_skills` returns at most 25 per call, has no offset/cursor, and `list_packs(pack)` shows only ~20 top skills; there is no bulk export (see `reports/DISCOVERY_REPORT.md`).

**Accounting (adds up to the live total): 4171 live total = 8 retrieved on disk + 626 discovered but not retrieved + 3537 undiscovered (MCP limit). Discovered IDs listed below: 634 unique (the 8 retrieved IDs are part of this set).**

## Retrieved skills on disk (8 folders, saved verbatim via get_skill download:true tarballs)

| Skill ID | Pack | License | Supporting files | Compatibility |
|---|---|---|---|---|
| mukul975/performing-api-inventory-and-discovery | backend | Apache-2.0 | scripts/agent.py, references/api-reference.md, LICENSE.txt | ADAPTER_REQUIRED |
| browserbase/company-research | data-science | MIT | profiles/example.json, references/ (4 files), scripts/ (4 files inc. package.json), LICENSE.txt | MCP_DEPENDENCY |
| anthropics/seo-audit | marketing | Apache-2.0 | LICENSE.txt only | NATIVE_IMPORT |
| anthropics/testing-strategy | testing | Apache-2.0 | SKILL.md + LICENSE.txt | NATIVE_IMPORT |
| anthropics/statistical-analysis | data-science | Apache-2.0 | SKILL.md + LICENSE.txt | NATIVE_IMPORT |
| expo/expo-overview | mobile | MIT | SKILL.md + agents/openai.yaml + references/launch-without-dev-menu.md + LICENSE.txt | NATIVE_IMPORT |
| anthropics/create-viz | documents | Apache-2.0 | SKILL.md + LICENSE.txt | NATIVE_IMPORT |
| anthropics/explore-data | data-science | Apache-2.0 | SKILL.md + LICENSE.txt | NATIVE_IMPORT |

> Note: `anthropics/explore-data` was first read via `get_skill(id)`; its first `download:true` call returned HTTP 429. A retry on 2026-12-15 succeeded (2-file tarball, Apache-2.0), so it IS counted as retrieved on disk (8th folder).

## Packs

| Pack | Title | Skills (live `list_packs`) | IDs listed in this index |
|---|---|---:|---:|
| web-design | Web Design & UI | 152 | 20 |
| frontend | Frontend Engineering | 87 | 20 |
| backend | Backend & APIs | 312 | 20 |
| data-db | Databases & Data | 139 | 20 |
| cloud-devops | Cloud & DevOps | 461 | 20 |
| security | Cybersecurity | 641 | 70 |
| testing | Testing & QA | 165 | 45 |
| mobile | Mobile Apps | 101 | 42 |
| ai-agents | AI, Agents & Automation | 600 | 46 |
| data-science | Data Science & Research | 235 | 46 |
| documents | Documents & Office | 172 | 41 |
| marketing | Marketing & Growth | 141 | 43 |
| product-business | Product & Business | 287 | 47 |
| workflow | Engineering Workflow | 391 | 41 |
| media | Media & Creative | 94 | 45 |
| games | Game Development | 101 | 20 |
| 3d-modelling | 3D Modelling & Rendering | 8 | 8 |
| commerce | Commerce & Payments | 35 | 20 |
| writing | Writing & Content | 49 | 20 |

Live pack total: 4171. IDs listed in this index: 634 unique.

## web-design — Web Design & UI (152)

- `anthropics/build-dashboard`
- `anthropics/data-visualization`
- `greensock/gsap-core`
- `greensock/gsap-scrolltrigger`
- `greensock/gsap-timeline`
- `addyosmani/accessibility`
- `anthropics/design-system`
- `minimax-ai/slide-making-skill`
- `nvidia/tao-route-visual-changenet-samples`
- `google-labs-code/enhance-prompt`
- `google-labs-code/shadcn-ui`
- `greensock/gsap-react`
- `minimax-ai/android-native-dev`
- `google-labs-code/stitch-generate-design`
- `greensock/gsap-plugins`
- `anthropics/accessibility-review`
- `anthropics/design-critique`
- `anthropics/design-handoff`
- `anthropics/fsi-strip-profile`
- `flutter/flutter-build-responsive-layout`

## frontend — Frontend Engineering (87)

- `browserbase/browser`
- `browserbase/browser-trace`
- `get-convex/convex-create-component`
- `nvidia/dynamo-router-starter`
- `nvidia/dynamo-troubleshoot`
- `datadog-labs/setup-browser-sdk-sourcemaps`
- `getsentry/triage-frontend-issues`
- `browserbase/browser-use-to-stagehand`
- `greensock/gsap-frameworks`
- `addyosmani/core-web-vitals`
- `netlify/netlify-frameworks`
- `vercel-labs/core`
- `anthropics/zoom-meeting-sdk-web`
- `getsentry/sentry-react-sdk`
- `browserbase/safe-browser`
- `nvidia/cuopt-routing-api-python`
- `vercel-labs/vercel-react-view-transitions`
- `addyosmani/performance-optimization`
- `cloudflare/web-perf`
- `expo/expo-dom`

## backend — Backend & APIs (312)

- `apollographql/apollo-router-plugin-creator`
- `apollographql/skill-creator`
- `getsentry/django-access-review`
- `google/application-integration-authoring`
- `google/gemini-api`
- `minimax-ai/fullstack-dev`
- `nvidia/amc-run-rtsp-calibration`
- `nvidia/nemo-rl-session-memory`
- `resend/agent-email-inbox`
- `resend/resend-cli`
- `trailofbits/devcontainer-setup`
- `apollographql/apollo-connectors`
- `browserbase/browser-to-api`
- `nvidia/amc-run-video-calibration`
- `google/gke-workload-scaling`
- `neondatabase/neon-functions`
- `anthropics/build-zoom-rest-api-app`
- `apollographql/apollo-mcp-server`
- `apollographql/apollo-server`
- `mukul975/performing-api-inventory-and-discovery`

## data-db — Databases & Data (139)

- `neondatabase/neon-postgres-branches`
- `anthropics/write-query`
- `netlify/netlify-database`
- `nvidia/msa-search-nim`
- `prisma/prisma-upgrade-v7`
- `redis/redis-search`
- `neondatabase/neon-object-storage`
- `prisma/prisma-client-api`
- `anthropics/search`
- `anthropics/sql-queries`
- `clickhouse/clickhouse-best-practices`
- `getsentry/django-perf-review`
- `google/dbt-sf-to-bq-translator`
- `hashicorp/provider-framework-migration`
- `mongodb/mongodb-mcp-setup`
- `nvidia/nvidia-ontology-query`
- `neondatabase/neon-postgres`
- `orchestra-research/pinecone`
- `prisma/prisma-driver-adapter-implementation`
- `wshobson/sql-optimization-patterns`

## cloud-devops — Cloud & DevOps (461)

- `anthropics/nextflow-development`
- `getsentry/sentry-sdk-skill-creator`
- `google/gke-service-networking`
- `google/google-cloud-scc-query`
- `hashicorp/terraform-search-import`
- `hashicorp/terraform-stacks`
- `hashicorp/terraform-style-guide`
- `nvidia/dali-dynamic-mode`
- `nvidia/deepstream-generate-pipeline`
- `nvidia/dynamo-recipe-runner`
- `nvidia/nvidia-ontology-setup`
- `datadog-labs/agent-observability-experiment-analyzer`
- `datadog-labs/upgrade-browser-sdk-v7`
- `expo/eas-hosting`
- `google/gke-storage`
- `hashicorp/push-to-registry`
- `anthropics/incident-response`
- `datadog-labs/dd-orchestrator`
- `google/application-integration-basics`
- `google/assuredworkloads-frameworks-navigator`

## security — Cybersecurity (641)

- `addyosmani/best-practices`
- `google/secops-investigate`
- `trailofbits/audit-augmentation`
- `trailofbits/graph-evolution`
- `trailofbits/mermaid-to-proverif`
- `trailofbits/modern-python`
- `trailofbits/semgrep-rule-creator`
- `trailofbits/sharp-edges`
- `trailofbits/yara-rule-authoring`
- `trailofbits/diagramming-code`
- `trailofbits/address-sanitizer`
- `trailofbits/aflpp`
- `trailofbits/audit-prep-assistant`
- `trailofbits/burpsuite-project-parser`
- `trailofbits/constant-time-testing`
- `trailofbits/fuzzing-dictionary`
- `trailofbits/fuzzing-obstacles`
- `trailofbits/harness-writing`
- `trailofbits/libafl`
- `trailofbits/libfuzzer`
- `mukul975/performing-ot-vulnerability-assessment-with-claroty`
- `mukul975/performing-external-network-penetration-test`
- `jeffallan/security-reviewer`
- `alirezarezvani/security-pen-testing`
- `mukul975/conducting-network-penetration-test`
- `mukul975/building-vulnerability-scanning-workflow`
- `mukul975/scanning-network-with-nmap-advanced`
- `mukul975/performing-vulnerability-scanning-with-nessus`
- `mukul975/exploiting-vulnerabilities-with-metasploit-framework`
- `mukul975/exploiting-smb-vulnerabilities-with-metasploit`
- `mukul975/exploiting-ms17-010-eternalblue-vulnerability`
- `mukul975/performing-ot-vulnerability-scanning-safely`
- `mukul975/performing-android-app-static-analysis-with-mobsf`
- `alirezarezvani/senior-secops`
- `mukul975/performing-web-application-penetration-test`
- `mukul975/conducting-mobile-app-penetration-test`
- `mukul975/implementing-api-security-testing-with-42crunch`
- `alirezarezvani/senior-security`
- `mukul975/performing-ip-reputation-analysis-with-shodan`
- `mukul975/exploiting-server-side-request-forgery`
- `alirezarezvani/ai-security`
- `mukul975/exploiting-sql-injection-with-sqlmap`
- `trailofbits/solana-vulnerability-scanner`
- `mukul975/performing-kubernetes-penetration-testing`
- `trailofbits/codeql`
- `mukul975/conducting-cyber-risk-assessment-with-nist-800-30`
- `trailofbits/vulnerability-triage-brocards`
- `mukul975/conducting-internal-network-penetration-test`
- `getsentry/security-review`
- `google/gke-platform-security`
- `convio/web-security-review`
- `addyosmani/security-and-hardening`
- `google/gke-workload-security`
- `trailofbits/zeroize-audit`
- `getsentry/find-bugs`
- `mukul975/performing-kubernetes-etcd-security-assessment`
- `getsentry/gha-security-review`
- `jeffallan/secure-code-guardian`
- `getsentry/skill-scanner`
- `mukul975/securing-github-actions-workflows`
- `mukul975/performing-cryptographic-audit-of-application`
- `mukul975/implementing-github-advanced-security-for-code-scanning`
- `mukul975/testing-for-json-web-token-vulnerabilities`
- `mukul975/auditing-azure-active-directory-configuration`
- `jeffallan/code-reviewer`
- `mukul975/performing-serverless-function-security-review`
- `firebase/firebase-security-rules-auditor`
- `cloudflare/security-audit`
- `mukul975/auditing-foundry-smart-contract-security`
- `mukul975/testing-jwt-token-security`

## testing — Testing & QA (165)

- `browserbase/ui-test`
- `hashicorp/terraform-test`
- `nvidia/amc-run-sample-calibration`
- `trailofbits/genotoxic`
- `trailofbits/testing-handbook-generator`
- `vercel-labs/dogfood`
- `vercel-labs/slack`
- `trailofbits/vector-forge`
- `trailofbits/coverage-analysis`
- `trailofbits/wycheproof`
- `browserbase/cookie-sync`
- `vercel-labs/electron`
- `nvidia/tilegym-converting-cutile-to-triton`
- `nvidia/tilegym-adding-cutile-kernel`
- `anthropics/sox-testing`
- `browserbase/webmcp-gen`
- `flutter/flutter-add-integration-test`
- `anthropics/debug`
- `datadog-labs/triage-flaky-test`
- `flutter/dart-add-unit-test`
- `alirezarezvani/senior-qa`
- `lambdatest/jest-skill`
- `wshobson/temporal-python-testing`
- `wshobson/javascript-testing-patterns`
- `wshobson/dependency-upgrade`
- `anthropics/testing-strategy`
- `wshobson/web3-testing`
- `jeffallan/test-master`
- `wshobson/python-testing-patterns`
- `nvidia/mcore-testing`
- `lambdatest/testunit-skill`
- `lambdatest/junit-5-skill`
- `convio/thorough-testing`
- `lambdatest/nunit-skill`
- `lambdatest/phpunit-skill`
- `lambdatest/pytest-skill`
- `lambdatest/codeception-skill`
- `wshobson/bats-testing-patterns`
- `antfu/vitest`
- `wshobson/airflow-dag-patterns`
- `lambdatest/rook-skill`
- `flutter/dart-generate-test-mocks`
- `cypress-io/cypress-docs`
- `wshobson/debugging-strategies`
- `alirezarezvani/tdd-guide`

## mobile — Mobile Apps (101)

- `expo/eas-update-insights`
- `expo/expo-module`
- `expo/expo-data-fetching`
- `google/developing-genkit-dart`
- `flutter/dart-write-documentation`
- `flutter/flutter-setup-declarative-routing`
- `expo/expo-examples`
- `flutter/flutter-fix-layout-issues`
- `expo/eas-simulator`
- `expo/expo-app-clip`
- `flutter/dart-resolve-package-conflicts`
- `flutter/dart-use-pattern-matching`
- `callstackincubator/assess-react-native-migration`
- `expo/eas-app-stores`
- `expo/eas-workflows`
- `flutter/dart-build-cli-app`
- `flutter/flutter-add-widget-preview`
- `flutter/flutter-apply-architecture-best-practices`
- `flutter/flutter-implement-json-serialization`
- `flutter/flutter-setup-localization`
- `expo/expo-brownfield`
- `jeffallan/react-native-expert`
- `expo/expo-migrate-module`
- `wshobson/react-native-architecture`
- `callstackincubator/react-native-brownfield-migration`
- `callstackincubator/upgrading-react-native`
- `expo/expo-overview`
- `getsentry/sentry-flutter-sdk`
- `wshobson/react-native-design`
- `expo/expo-upgrade`
- `anthropics/zoom-meeting-sdk-react-native`
- `expo/expo-ui`
- `vercel-labs/vercel-react-native-skills`
- `callstackincubator/react-native-tv-best-practices`
- `expo/expo-animation`
- `emilkowalski/animate-expo`
- `mukul975/reverse-engineering-android-malware-with-jadx`
- `anthropics/virtual-agent-android`
- `minimax-ai/react-native-dev`
- `expo/expo-dev-client`
- `datadog-labs/dd-android-sdk-v3-upgrade`
- `emilkowalski/mobile-native`

## ai-agents — AI, Agents & Automation (600)

- `browserbase/autobrowse`
- `datadog-labs/agent-observability-trace-rca`
- `google-gemini/gemini-live-api-dev`
- `google/agent-platform-eval-flywheel`
- `google/agent-platform-inference`
- `google/agent-platform-tuning`
- `google/gke-cluster-creation`
- `google/gke-inference`
- `huggingface/huggingface-community-evals`
- `huggingface/huggingface-llm-trainer`
- `huggingface/huggingface-spaces`
- `microsoft/entra-agent-id`
- `nvidia/earth2studio-create-diagnostic`
- `nvidia/jetson-build-source`
- `nvidia/nvshmem-get-started`
- `nvidia/physical-ai-video-data-augmentation`
- `google/developing-genkit-python`
- `google/gke-reliability`
- `nvidia/complexa-sweep`
- `nvidia/tao-train-depth-anything-v2`
- `datadog-labs/dd-instrument-llmo`
- `orchestra-research/langchain`
- `datadog-labs/agent-observability-eval-bootstrap`
- `lambdatest/api-ai-augmented`
- `anthropics/mcp-builder`
- `google/apigee-agent-gateway-governance`
- `anthropics/claude-api`
- `orchestra-research/phoenix-observability`
- `nvidia/nemoclaw-user-guide`
- `czlonkowski/n8n-agents`
- `orchestra-research/sglang`
- `orchestra-research/evolving-ai-agents`
- `microsoft/azure-aigateway`
- `obra/mcp-cli`
- `nvidia/jetson-llm-benchmark`
- `datadog-labs/agent-observability-replay-trace`
- `datadog-labs/agent-observability-session-classify`
- `orchestra-research/llamaindex`
- `muratcankoylan/tool-design`
- `datadog-labs/dd-audit-ai-activity`
- `datadog-labs/agent-observability-auto-experiment`
- `mukul975/implementing-llm-guardrails-for-security`
- `netlify/netlify-mcp-servers`
- `nvidia/jetson-llm-serve`
- `wshobson/llm-evaluation`
- `getsentry/sentry-setup-ai-monitoring`

## data-science — Data Science & Research (235)

- `anthropics/single-cell-rna-qc`
- `anthropics/statistical-analysis`
- `anthropics/validate-data`
- `nvidia/digital-health-clinical-asr-build`
- `nvidia/digital-health-clinical-asr-finetune`
- `browserbase/event-prospecting`
- `nvidia/complexa-target`
- `nvidia/digital-health-clinical-asr-setup`
- `anthropics/competitive-analysis`
- `anthropics/earnings-analysis`
- `firecrawl/firecrawl`
- `huggingface/huggingface-paper-publisher`
- `trailofbits/dimensional-analysis`
- `anthropics/scientific-problem-selection`
- `anthropics/comp-analysis`
- `anthropics/research-synthesis`
- `k-dense-ai/aeon`
- `k-dense-ai/astropy`
- `k-dense-ai/cellxgene-census`
- `k-dense-ai/cirq`
- `browserbase/company-research`
- `k-dense-ai/geomaster`
- `alirezarezvani/senior-data-scientist`
- `k-dense-ai/statistical-analysis`
- `k-dense-ai/scikit-learn`
- `google/bigquery-bigframes`
- `k-dense-ai/vaex`
- `orchestra-research/creative-thinking-for-research`
- `k-dense-ai/statsmodels`
- `mukul975/detecting-anomalies-in-industrial-control-systems`
- `anthropics/user-research`
- `phuryn/cohort-analysis`
- `k-dense-ai/scientific-critical-thinking`
- `sanity-io/content-experimentation-best-practices`
- `k-dense-ai/shap`
- `k-dense-ai/statistical-power`
- `k-dense-ai/bulk-rnaseq`
- `k-dense-ai/infographics`
- `anthropics/start-knowledge-work-plugins`
- `k-dense-ai/umap-learn`
- `k-dense-ai/scientific-brainstorming`
- `anthropics/scvi-tools`
- `orchestra-research/ara-compiler`
- `nvidia/nvflare-fed-stats`
- `orchestra-research/pytorch-lightning`
- `k-dense-ai/pyhealth`

## documents — Documents & Office (172)

- `anthropics/funding-digest`
- `anthropics/instrument-data-to-allotrope`
- `anthropics/pitch-deck`
- `anthropics/create-viz`
- `getsentry/presentation-creator`
- `anthropics/initiating-coverage`
- `anthropics/signature-request`
- `makenotion/sync-guide`
- `anthropics/lead-triage`
- `makenotion/custom-blocks`
- `netlify/netlify-forms`
- `anthropics/digest`
- `anthropics/people-report`
- `firecrawl/firecrawl-scrape`
- `k-dense-ai/liteparse`
- `k-dense-ai/markdown-mermaid-writing`
- `kepano/obsidian-bases`
- `kepano/obsidian-markdown`
- `orchestra-research/presenting-conference-talks`
- `anthropics/ib-check-deck`
- `convio/anthropic-document-skills`
- `intellectronica/markdown-converter`
- `minimax-ai/pptx-generator`
- `anthropics/pptx-author`
- `zarazhangrui/frontend-slides`
- `k-dense-ai/scientific-slides`
- `minimax-ai/minimax-xlsx`
- `mblode/presentation-creator`
- `k-dense-ai/pptx-posters`
- `alirezarezvani/md-slides`
- `wshobson/pptx-visual-assets`
- `wshobson/pptx-quality-gates`
- `wshobson/pptx-slide-specification`
- `wshobson/pptx-deck-context`
- `anthropics/xlsx-author`
- `firecrawl/firecrawl-parse`
- `wshobson/pptx-reference-deck-analysis`
- `duckdb/convert-file`
- `anthropics/deck-refresh`
- `mukul975/analyzing-macro-malware-in-office-documents`
- `k-dense-ai/markitdown`

## marketing — Marketing & Growth (141)

- `typefully/typefully`
- `google/gke-app-onboarding`
- `addyosmani/seo`
- `nvidia/nemo-automodel-model-onboarding`
- `google/google-ads-api-mcp-setup`
- `anthropics/onboarding`
- `anthropics/ux-copy`
- `nvidia/amc-setup-calibration-stack`
- `nvidia/tilegym-converting-cutile-to-julia`
- `wshobson/hermes-tweet`
- `anthropics/email-sequence`
- `google/google-ads-api-account-diagnostics`
- `nvidia/tao-launch-workflow`
- `anthropics/seo-audit`
- `coreyhaines31/churn-prevention`
- `coreyhaines31/ad-creative`
- `coreyhaines31/paywalls`
- `google/google-ads-api-quickstart`
- `coreyhaines31/analytics`
- `nvidia/doca-dpa`
- `alirezarezvani/marketing-skills`
- `alirezarezvani/marketing-ops`
- `alirezarezvani/marketing-demand-acquisition`
- `coreyhaines31/seo-audit`
- `coreyhaines31/marketing-plan`
- `coreyhaines31/programmatic-seo`
- `alirezarezvani/free-tool-strategy`
- `alirezarezvani/marketing-ideas`
- `anthropics/performance-report`
- `coreyhaines31/competitors`
- `coreyhaines31/content-strategy`
- `coreyhaines31/marketing-ideas`
- `alirezarezvani/seo-audit`
- `coreyhaines31/free-tools`
- `mblode/seo`
- `firecrawl/firecrawl-seo-audit`
- `agricidaniel/seo-local`
- `coreyhaines31/competitor-profiling`
- `anthropics/marketing-monday`
- `agricidaniel/seo-audit`
- `coreyhaines31/marketing-loops`
- `agricidaniel/seo-technical`
- `agricidaniel/seo-firecrawl`

## product-business — Product & Business (287)

- `anthropics/dcf-model`
- `anthropics/draft-response`
- `anthropics/explore-data`
- `anthropics/stakeholder-update`
- `anthropics/ticket-triage`
- `anthropics/update`
- `anthropics/variance-analysis`
- `anthropics/financial-statements`
- `anthropics/legal-response`
- `anthropics/analyze`
- `anthropics/tear-sheet`
- `anthropics/cash-flow-snapshot`
- `anthropics/customer-research`
- `anthropics/policy-lookup`
- `anthropics/review-contract`
- `anthropics/vendor-check`
- `anthropics/contract-review`
- `anthropics/start`
- `nvidia/earth2studio-deterministic-forecast`
- `anthropics/competitive-brief`
- `alirezarezvani/research-finance`
- `alirezarezvani/research-ops-skills`
- `phuryn/identify-assumptions-new`
- `alirezarezvani/product-manager-toolkit`
- `phuryn/stakeholder-map`
- `anthropics/competitive-brief-knowledge-work-plugins`
- `wshobson/defi-protocol-templates`
- `phuryn/gtm-strategy`
- `phuryn/identify-assumptions-existing`
- `anthropics/process-letter`
- `wshobson/kpi-dashboard-design`
- `alirezarezvani/finance-skills`
- `alirezarezvani/pricing-strategy`
- `alirezarezvani/marketing-strategy-pmm`
- `anthropics/synthesize-research`
- `phuryn/privacy-policy`
- `phuryn/beachhead-segment`
- `alirezarezvani/boardroom`
- `wshobson/startup-financial-modeling`
- `alirezarezvani/product-skills`
- `alirezarezvani/cfo-advisor`
- `wshobson/competitive-landscape`
- `anthropics/deal-tracker`
- `alirezarezvani/competitive-teardown`
- `wshobson/team-composition-analysis`
- `firecrawl/firecrawl-workflows`
- `mukul975/performing-privileged-account-discovery`

## workflow — Engineering Workflow (391)

- `anthropics/create-cowork-plugin`
- `coderabbitai/code-review`
- `google/iam-helper-for-privileged-access-management`
- `nvidia/earth2studio-create-prognostic`
- `nvidia/nvmolkit-usage`
- `trailofbits/crypto-protocol-diagram`
- `trailofbits/github-triage`
- `getsentry/pr-writer`
- `nvidia/i4h-workflow-scene-edit`
- `trailofbits/differential-review`
- `getsentry/code-simplifier`
- `nvidia/i4h-workflow-train-rl`
- `trailofbits/rust-review`
- `anthropics/performance-review`
- `getsentry/iterate-pr`
- `google/iam-helper-for-policy-simulator`
- `nvidia/i4h-workflow-validate`
- `anthropics/code-review`
- `anthropics/zoom-meeting-sdk-windows`
- `coderabbitai/autofix`
- `addyosmani/git-workflow-and-versioning`
- `antfu/antfu-create-pr`
- `dimillian/review-and-simplify-changes`
- `mcollina/octocat`
- `nvidia/nemo-rl-auto-research`
- `trailofbits/trailmark-review-gate`
- `addyosmani/code-review-and-quality`
- `trailofbits/pr-improver`
- `hashicorp/refactor-module`
- `nvidia/cdf-auto-labeling`
- `obra/requesting-code-review`
- `nvidia/mcore-split-pr`
- `addyosmani/code-simplification`
- `dimillian/app-store-changelog`
- `getsentry/code-review`
- `dimillian/orchestrate-batch-refactor`
- `wshobson/architecture-patterns`
- `mattpocock/code-review`
- `trailofbits/review-walkthrough`
- `jeffallan/cpp-pro`
- `wshobson/code-review-excellence`

## media — Media & Creative (94)

- `anthropics/slack-gif-creator`
- `heygen-com/remotion-to-hyperframes`
- `coreyhaines31/image`
- `minimax-ai/frontend-dev`
- `heygen-com/hyperframes`
- `replicate/prompt-videos`
- `minimax-ai/gif-sticker-maker`
- `google-gemini/gemini-omni-flash-api`
- `alirezarezvani/demo-video`
- `coreyhaines31/video`
- `nvidia/nemo-retriever`
- `heygen-com/orbit-card`
- `anthropics/social-content-engine`
- `nvidia/jetson-video-recipe`
- `heygen-com/hyperframes-registry`
- `heygen-com/slideshow`
- `heygen-com/hyperframes-cli`
- `nvidia/cdf-image-attribute-augmentation`
- `nvidia/tao-generate-video-reasoning-annotations`
- `anthropics/video-sdk-web`
- `anthropics/build-zoom-video-sdk-app`
- `anthropics/video-sdk-windows`
- `nvidia/tao-finetune-video-clip`
- `nvidia/cdf-event-video-generation`
- `anthropics/zoom-video-sdk-unity`
- `nvidia/cdf-video-data-augmentation`
- `anthropics/zoom-video-sdk-macos`
- `anthropics/video-sdk-linux`
- `orchestra-research/audiocraft-audio-generation`
- `heygen-com/media-use`
- `jame581/audio-system`
- `gamedev-skills/godot-audio`
- `gamedev-skills/audio-design`
- `minimax-ai/minimax-music-gen`
- `minimax-ai/minimax-music-playlist`
- `minimax-ai/buddy-sings`
- `jame581/assets-pipeline`
- `minimax-ai/mmx-cli`
- `mukul975/detecting-deepfake-audio-in-vishing-attacks`
- `anthropics/algorithmic-art`
- `k-dense-ai/generate-image`
- `orchestra-research/stable-diffusion-image-generation`
- `minimax-ai/shader-dev`
- `replicate/build-models`
- `mukul975/acquiring-disk-image-with-dd-and-dcfldd`

## games — Game Development (101)

- `convio/game-development`
- `wshobson/unity-ecs-patterns`
- `wshobson/godot-gdscript-patterns`
- `gamedev-skills/bevy-ecs`
- `gamedev-skills/defold-core`
- `gamedev-skills/pixijs-rendering`
- `gamedev-skills/roblox-datastores`
- `gamedev-skills/steam-publish`
- `jame581/2d-essentials`
- `gamedev-skills/camera-systems`
- `gamedev-skills/game-feel`
- `gamedev-skills/godot-signals-groups`
- `gamedev-skills/performance-optimization`
- `gamedev-skills/phaser-arcade-physics`
- `gamedev-skills/phaser-core`
- `gamedev-skills/pygame-core`
- `gamedev-skills/godot-shaders`
- `gamedev-skills/dialogue-systems`
- `gamedev-skills/game-ai`
- `gamedev-skills/game-jam`

## 3d-modelling — 3D Modelling & Rendering (8)

- `convio/blender-python`
- `convio/blender-materials-lighting-render`
- `convio/3d-assets-web-games`
- `convio/blender-rigging-animation`
- `convio/3d-printing-cad`
- `convio/3d-modelling-craft`
- `convio/ultima3d-asset-workflow`
- `gamedev-skills/threejs-gltf-loading`

## commerce — Commerce & Payments (35)

- `anthropics/invoice-chase`
- `stripe/connect-recommend`
- `anthropics/ticket-deflector`
- `wshobson/paypal-integration`
- `stripe/stripe-projects`
- `wshobson/billing-automation`
- `wshobson/stripe-integration`
- `firecrawl/firecrawl-shop`
- `wshobson/event-store-design`
- `firecrawl/firecrawl-competitive-intel`
- `anthropics/tax-season-organizer`
- `mukul975/hunting-for-persistence-via-wmi-subscriptions`
- `mukul975/testing-for-business-logic-vulnerabilities`
- `stripe/stripe-directory`
- `anthropics/tax-prep`
- `mukul975/analyzing-ransomware-payment-wallets`
- `stripe/stripe-apps`
- `alirezarezvani/stripe-integration-expert`
- `anthropics/ap-processor`
- `anthropics/inventory-planner`

## writing — Writing & Content (49)

- `nvidia/jetson-customize-fan`
- `nvidia/jetson-customize-nvpmodel`
- `anthropics/kb-article`
- `trailofbits/writing-lean-proofs`
- `nvidia/cdf-orchestration-write-dag`
- `orchestra-research/ml-paper-writing`
- `google/datalineage-summary`
- `nvidia/doca-gpunetio-ib-write-lat`
- `wshobson/python-code-style`
- `wshobson/postmortem-writing`
- `nvidia/jetson-customize-clocks`
- `nvidia/doca-gpunetio-ib-write-bw`
- `getsentry/sred-work-summary`
- `trailofbits/trailmark-summary`
- `wshobson/data-storytelling`
- `anthropics/setup`
- `anthropics/call-summary`
- `k-dense-ai/pysam`
- `phuryn/grammar-check`
- `anthropics/documentation`

## Counts in this file

- Skill ID mentions listed above: 634
- Unique skill IDs: 634
- Duplicates across packs: none
- Server-reported total (all packs): 4171; retrieved on disk: 8; discovered but not retrieved: 626; undiscovered (MCP limit): 3537; unretrieved total: 4163
- Check: 8 + 626 + 3537 = 4171
