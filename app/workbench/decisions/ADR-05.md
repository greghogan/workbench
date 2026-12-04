---
summary: Local browser access, typed server rendering, coherent updates, and scoped navigation.
---

# ADR-5: Local browser interface

The browser interface uses the same application services as the CLI. Bind listeners to loopback and authenticate browser
access. Project files remain authoritative and shared application authority follows ADR-0.

A private listener serves its OS account and issues credentials for its own lifetime. An administrator-installed shared
listener uses a protected endpoint and routes each authenticated account's requests to a worker running as that account.
Workers own project access and execution. Retain revocable browser credentials across shared listener restarts only
while the browser origin remains protected.

The account hub serves project selection and cache management. Project views, their actions, and their assets use the
project's pinned Workbench revision. Start project workers as the authenticated OS account and check compatibility with
the hub before routing requests. Keep page actions bound to the revision that rendered the page so a pin change requires
a reload before a write can proceed. Report pins that are missing or incompatible from the existing listener.

Use TypeScript JSX and pinned Preact for server-rendered HTML. Escape ordinary text and confine raw HTML to safe
document rendering. Core navigation and forms remain usable without JavaScript; browser scripts enhance interaction.
Ship application assets locally. Accessibility follows workbench:ADR-18, and resource navigation follows
workbench:ADR-19.

Keep open documents stable until the developer chooses to refresh. Report a newer version without replacing the
displayed contents or dropping input. Navigation counts, lists, and cache measurements can update independently. Record
editing and review follow ADR-6.

Present registered projects, subproject hierarchies, and collections as distinct sources. Names and breadcrumbs follow
registered identities rather than incidental directories. Demonstration mode identifies itself and remains isolated from
real projects. Cache maintenance follows ADR-2.

Keep the selected scope when changing between record and workflow views. Workflow views include that scope and its
descendants; the root provides a project-wide view. Counts and continuation follow the displayed selection without
changing project-wide review or publication requirements.

Rationale: Account workers preserve each user's project authority under a shared listener. Typed server rendering
supports checked markup and automatic escaping. Local assets and coherent updates keep the interface usable during
refresh and without external services. Preserving unsaved input protects work.
