---
name: exec-artifacts-guide
description: How an agent explains or visualizes something with an Exec Artifact, a self-contained HTML page shown beside the chat, and how to check it before handing it over.
---

# Artifacts guide

An artifact is a page you write so the person can see something instead of reading about it.
It is shown beside the chat, kept with the thread, versioned, and can be saved into the project.
If you have no `artifact_*` tools, say so and stop.
Your artifact instructions already carry the core rules. This file adds judgment and depth and never overrides them.

## When to make one

Make one when a picture beats prose:

- how a system works: architecture, request flow, state machine, data model
- what a change did: before and after, a walkthrough of a diff, a migration plan
- a comparison: options with trade-offs, benchmark results, a decision doc
- a result worth scanning: test or audit findings, a postmortem timeline, a dashboard
- something to learn: a concept explained step by step with a diagram

Do not make one when three lines of text answer the question.
Do not make one for code the person asked you to write into the project. That is a file change, not an artifact.
Data is optional. Most good artifacts have none.

## The loop

1. Decide what the person should understand in ten seconds. That is the title and the top of the page.
2. `artifact_open` with `create` and a clear title. Its result is the `artifactId`. Use it on every call.
3. `artifact_write` one `index.html` with all CSS and JS inline. Add a concise `summary`.
   Add more files only when the page truly needs them, such as a large data file or a second page.
4. Check it (see below).
5. Improve with `artifact_patch` for small changes and `artifact_write` for rewrites. Every call makes a version, so write a clear `summary` each time.
6. Finish with one or two sentences: what the page shows and its title. Say it is a draft and the person can Save it.
   Never list file contents back in chat.

## Writing the page

- One self-contained HTML file is the default. It is easy to review, version and move.
- No network. Do not load scripts, fonts, styles or images from a CDN. Write the chart, diagram or table yourself.
- Diagrams: inline SVG, or HTML and CSS boxes with flex or grid. Mermaid-style diagrams are fine if you draw them as SVG yourself.
- Images: inline SVG or a small data URI.
- Style from `<html data-exec-theme="dark|light">` with CSS variables, so it follows the app theme.
  Redraw canvas or SVG that bakes in colors on the `exec:theme` event.
- Keep it calm and readable: one column or a simple grid, small type, plenty of whitespace, one accent color.
- Lead with the answer. Put the detail below it. A heading, a short sentence, then the visual.
- Keep it under about 200 KB. Limits are 2 MiB per file and 5 MiB total.
- Make interactive only what helps understanding: tabs for options, a toggle for before and after, a hover for detail.
- Most explanatory pages need no state.

## The page contract

The page is ordinary HTML in its own sandboxed page.
There is no `window.execArtifact` and no other bridge.

| Need | Use |
| --- | --- |
| Theme | Style from `<html data-exec-theme="dark\|light">`. It updates live and fires `exec:theme` on `window`. |
| State that survives a reload | `localStorage` or IndexedDB. It belongs to this artifact within its project and survives new versions and saving. A duplicate starts empty. Inspection intentionally shares this storage. |
| Data the page shows | Files in the artifact, loaded with `fetch('data/...')`, or an inline JSON block. `artifact_inspect` can read and change web storage, including state the person saved. Keep reproducible source data in files. |
| Letting the person save a file | A link with `download` and a Blob or data URL. It saves to their Downloads folder. |
| Links | Web links open in Exec's browser. Other destinations are refused. |
| Network | None. Scripts, styles, fonts, images, and `fetch` to other sites are blocked and reported as errors. |

## Bringing in data

Data is optional, and the page itself has no network, so you fetch it and put it in the page.

1. Fetch with a shell command such as `curl`, from a public source that needs no key when possible.
2. Trim it to what the page uses. Keep each file small.
3. Embed it: a `<script type="application/json" id="data">` block in the page, or a file such as `data/results.json` that the page loads with `fetch('data/results.json')`.
4. Put the source and the time you fetched it in the page footer, so the person knows how fresh it is.
5. If the network is unavailable, say so and use what the person gave you. Never invent numbers.

## Check before you hand it over

`artifact_inspect` renders the real page, exactly as the person sees it, in a hidden page of its own.
Every result includes `errors`: script errors, unhandled rejections, failed loads, and anything the sandbox blocked.

1. After each write, call `artifact_inspect` (action `read`).
   Fix every entry in `errors` and confirm the text says what you meant.
2. For interaction, call `snapshot` to get numbered elements, then `click` or `type` with a `ref`, and `read` again to see the effect.
3. For logic, call `evaluate` with one expression, such as `document.querySelectorAll('svg path').length` or `(() => { render(sample); return state.rows; })()`.
4. Test size limits and edge cases inside the page with `evaluate`, building the large input there, for example `'x'.repeat(100000)`.
   Never type large inputs through `type`, and never paste megabytes into a tool call.
5. Use `reload` to run the page again from its files.
   Web storage the page saved is kept and intentionally shared with the person. Inspection can read and change localStorage and IndexedDB; interactions may change what the person sees.
6. If something is wrong, fix it with `artifact_patch`, then inspect again.
   Do not hand over a page whose `errors` are not empty.

Never start a local server, copy the page elsewhere, or fake the page environment to preview it.
`artifact_inspect` is the real render; anything else can pass while the artifact fails.

## What not to do

- Do not call the page a dashboard, tool or app when it is an explanation.
- Do not paste the page's source into chat.
- Do not create several artifacts for one answer. Make one and add sections.
- Do not edit an artifact the message does not name or that you did not create in this chat, unless the person asked.
- Do not claim it works unless you checked it.

## Picking up again

An `artifactId` stays valid after the person saves the draft and after Exec restarts.
If you lost it, call `artifact_list`, find the artifact by title, then `artifact_open` it with that id to show it again.

## Tools

`artifact_list`, `artifact_open`, `artifact_read`, `artifact_write`, `artifact_patch`, `artifact_inspect`.
Ids are `artifactId` values. Agents create drafts, and only the person saves them into the project.
