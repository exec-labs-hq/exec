# HeyClicky screen-aware explanations

Checked 2026-11-09. Product documentation describes current behavior; the public source is a historical predecessor. It is not the current private renderer.

## Verified behavior

HeyClicky says it takes screen snapshots on invocation rather than continuously watching. It sends requests to cloud providers and says raw screenshots are discarded after processing, while analysis and prompts are retained. These are its published claims, not an independent backend audit. [Trust](https://www.heyclicky.com/trust), [privacy](https://www.heyclicky.com/privacy-policy).

Its changelog describes drawings over the screen, interactive 2D/3D explanations, user scribbles as spatial context, and refreshed screen context for later instructions and follow-up messages. These are separate capabilities: seeing the source screen helps grounding; drawing helps explaining. A drawing alone does not give a model vision. [Changelog](https://www.heyclicky.com/changelog).

## Historical source evidence

The official repository says new development became private on April 27, 2026. The inspected revision is `e71105ce091d71dff4d89cf5d8d37ea1df460961`. [Repository](https://github.com/farzaa/clicky).

- `CompanionScreenCaptureUtility.swift`: one-shot ScreenCaptureKit images, own windows excluded, JPEG with long edge 1280 pixels. Multiple displays are labelled, pointer display first.
- `ClaudeAPI.swift`: image content blocks and transcript go to a cloud proxy. Prior exchanges are text, not a continuous video feed.
- `CompanionManager.swift`: final dictation triggers capture; a returned POINT tag maps screenshot pixels into display points, flips the vertical origin and adds the monitor origin.
- `OverlayWindow.swift`: click-through cursor overlay. The historical pointer is placed before TTS; it is not a word-synchronized modern drawing timeline.

[Capture source](https://github.com/farzaa/clicky/blob/e71105ce091d71dff4d89cf5d8d37ea1df460961/leanring-buddy/CompanionScreenCaptureUtility.swift), [request source](https://github.com/farzaa/clicky/blob/e71105ce091d71dff4d89cf5d8d37ea1df460961/leanring-buddy/ClaudeAPI.swift), [coordination source](https://github.com/farzaa/clicky/blob/e71105ce091d71dff4d89cf5d8d37ea1df460961/leanring-buddy/CompanionManager.swift).

The public source does not establish how today's 3D renderer, scribble input or step-completion detection works. Do not describe those internals as verified.

## Exec application of the findings

```text
Talk shortcut
      |
      v
[ Baymax | Listening | mic | end ]
      |
      +-- General concept --> voice + explanation board
      |
      +-- About this screen --> existing Task / project chat
                                    |
                             scoped screen_read
                                    |
                       permission + privacy checks
                                    |
                     image + text + owned frameId
                                    |
                             coding-agent model
                                    |
                      validated explanation steps
                         /                    \
              on-screen marks           separate board window
                         \                    /
                          audible narration
                                    |
                  explanation attached to the same chat
```

Use normalized 0..1 coordinates across the exact display captured, independent of JPEG size and Retina scaling. Take a fresh snapshot when explaining a changed screen. Keep coding-agent admission, task ownership and lesson grants as the authority. Do not put encoded image data inside a bounded text-only voice tool result.

Exec's native frame cache should retain geometry only. MCP image content can still be retained by the selected harness and provider; Pi's transcript artifact path explicitly supports this. Exec must disclose that rather than copying HeyClicky's screenshot-retention claim.

This design adds actual visual context to the existing explanation system. It does not imply continuous video, automatic recognition that a person completed a step, user scribble capture or interactive 3D support. Those require separate contracts and acceptance tests.
