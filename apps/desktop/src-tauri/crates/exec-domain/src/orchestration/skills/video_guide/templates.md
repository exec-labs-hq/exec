# Templates

Start from a template when the person wants a film that already looks designed.
A template is one `video_timeline_edit` batch for an empty timeline: it sets the size, adds the tracks and places every scene as a motion block, in one undo step.
Pick the closest one, send its batch, then change the words, colors and timing to fit the person's story.
Scene colors are set for the template's own look; when the project has a brand, change them to the brand colors with `set` ops.

1. Check the timeline is empty with `video_timeline_read`. Templates never merge into an existing cut.
2. Send the batch below, with the real canvas id.
3. Replace the placeholder words with `set` ops that change each clip's `params`; keep every line short enough to read in its scene.
4. When the template includes a music brief, generate it onto the `a_music` track, starting at 0.
5. Run `video_motion_check` on the text-heavy scenes, `video_timeline_verify`, then `video_timeline_look` at each scene.

## Agent platform (`agent-platform`, 16:9, 30 s)

An agents product film: connected apps feed an agent, a prompt builds a plan, a chat answers with sources.
Music brief: Uplifting modern corporate electronic, 104 BPM, bright arpeggios, warm pads, steady kick, instrumental, builds to a confident finish.

```call
video_timeline_edit {"canvas":"<canvas>","ops":[{"op":"settings","width":1920,"height":1080,"fps":30,"require_empty":true},{"op":"track_add","id":"t_backdrop","kind":"motion","name":"Backdrop"},{"op":"track_add","id":"t_main","kind":"motion","name":"Scenes"},{"op":"track_add","id":"t_accent","kind":"motion","name":"Accents"},{"op":"track_add","id":"a_music","kind":"music","name":"Music"},{"op":"place","track":"t_backdrop","start":0,"clip":{"type":"motion","blockId":"bg-mesh","name":"Soft Mesh Background","dur":900,"params":{}}},{"op":"place","track":"t_main","start":0,"clip":{"type":"motion","blockId":"title-kinetic","name":"Kinetic Title","dur":96,"params":{"text":"Agents that know your work","color":"#2b1d63","accent":"#7c5cff","size":112}}},{"op":"place","track":"t_main","start":96,"clip":{"type":"motion","blockId":"graph-flow","name":"Connected Systems Graph","dur":246,"params":{"hub":"Agents","nodes":"Slack\nDrive\nJira\nSalesforce\nNotion\nGitHub","accent":"#7c5cff"}}},{"op":"place","track":"t_main","start":342,"clip":{"type":"motion","blockId":"card-prompt","name":"Prompt to Result Card","dur":228,"params":{"prompt":"Build an agent that preps every customer call","title":"Call prep agent","lines":"Pulls the account history\nSummarizes open tickets\nDrafts three talking points","accent":"#7c5cff"}}},{"op":"place","track":"t_main","start":570,"clip":{"type":"motion","blockId":"chat-thread","name":"Assistant Chat","dur":255,"params":{"title":"Call prep","messages":"you: Prep me for the Acme renewal call\nai: Acme renewed twice, has two open tickets and asked about SSO last week. Lead with the roadmap. | Salesforce, Jira, Slack","accent":"#7c5cff"}}},{"op":"place","track":"t_main","start":825,"clip":{"type":"motion","blockId":"title-kinetic","name":"Kinetic Title","dur":75,"params":{"text":"Work, finally in one place","color":"#2b1d63","accent":"#7c5cff","size":100}}},{"op":"place","track":"t_accent","start":90,"clip":{"type":"motion","blockId":"transition-wipe-bar","name":"Wipe Bar Transition","dur":18,"params":{"color":"#7c5cff","direction":"right"}}},{"op":"place","track":"t_accent","start":336,"clip":{"type":"motion","blockId":"transition-wipe-bar","name":"Wipe Bar Transition","dur":18,"params":{"color":"#7c5cff","direction":"right"}}},{"op":"place","track":"t_accent","start":564,"clip":{"type":"motion","blockId":"transition-wipe-bar","name":"Wipe Bar Transition","dur":18,"params":{"color":"#7c5cff","direction":"right"}}},{"op":"place","track":"t_accent","start":819,"clip":{"type":"motion","blockId":"transition-wipe-bar","name":"Wipe Bar Transition","dur":18,"params":{"color":"#7c5cff","direction":"right"}}}]}
```

```call
video_generate_audio {"canvas":"<canvas>","kind":"music","prompt":"Uplifting modern corporate electronic, 104 BPM, bright arpeggios, warm pads, steady kick, instrumental, builds to a confident finish","params":{"length_s":32},"place":{"track":"a_music","start":0}}
```

## Assistant intro (`assistant-intro`, 16:9, 18 s)

A soft pastel product intro: a prompt becomes a result card, then proof and a wipe-led close.
Music brief: Warm optimistic light electronic, 100 BPM, soft pads and plucks, gentle build, instrumental.

```call
video_timeline_edit {"canvas":"<canvas>","ops":[{"op":"settings","width":1920,"height":1080,"fps":30,"require_empty":true},{"op":"track_add","id":"t_backdrop","kind":"motion","name":"Backdrop"},{"op":"track_add","id":"t_main","kind":"motion","name":"Scenes"},{"op":"track_add","id":"t_accent","kind":"motion","name":"Accents"},{"op":"track_add","id":"a_music","kind":"music","name":"Music"},{"op":"place","track":"t_backdrop","start":0,"clip":{"type":"motion","blockId":"bg-mesh","name":"Soft Mesh Background","dur":540,"params":{}}},{"op":"place","track":"t_main","start":0,"clip":{"type":"motion","blockId":"title-kinetic","name":"Kinetic Title","dur":90,"params":{"text":"Your work, understood","color":"#2b1d63","accent":"#7c5cff","size":120}}},{"op":"place","track":"t_main","start":90,"clip":{"type":"motion","blockId":"card-prompt","name":"Prompt to Result Card","dur":240,"params":{"prompt":"Plan next week for the launch team","title":"Launch week","lines":"Mon: align product, design and sales\nWed: ship the beta to 200 teams\nFri: share results with customers","accent":"#7c5cff"}}},{"op":"place","track":"t_main","start":330,"clip":{"type":"motion","blockId":"stat-countup","name":"Stat Count-Up","dur":96,"params":{"value":4,"suffix":" hrs","label":"saved every week","decimals":0,"color":"#c9b8ff"}}},{"op":"place","track":"t_main","start":426,"clip":{"type":"motion","blockId":"title-kinetic","name":"Kinetic Title","dur":114,"params":{"text":"Work, finally in one place","color":"#2b1d63","accent":"#7c5cff","size":112}}},{"op":"place","track":"t_accent","start":81,"clip":{"type":"motion","blockId":"transition-wipe-bar","name":"Wipe Bar Transition","dur":18,"params":{"color":"#7c5cff","direction":"right"}}},{"op":"place","track":"t_accent","start":321,"clip":{"type":"motion","blockId":"transition-wipe-bar","name":"Wipe Bar Transition","dur":18,"params":{"color":"#7c5cff","direction":"right"}}},{"op":"place","track":"t_accent","start":417,"clip":{"type":"motion","blockId":"transition-wipe-bar","name":"Wipe Bar Transition","dur":18,"params":{"color":"#7c5cff","direction":"right"}}}]}
```

```call
video_generate_audio {"canvas":"<canvas>","kind":"music","prompt":"Warm optimistic light electronic, 100 BPM, soft pads and plucks, gentle build, instrumental","params":{"length_s":20},"place":{"track":"a_music","start":0}}
```

## Feature spotlight (`feature-spotlight`, 16:9, 15 s)

Three features as a stacked title, a callout card and a closing line over a pastel field.
Music brief: Bright confident pop-electronic, 110 BPM, bouncy bass, light claps, instrumental.

```call
video_timeline_edit {"canvas":"<canvas>","ops":[{"op":"settings","width":1920,"height":1080,"fps":30,"require_empty":true},{"op":"track_add","id":"t_backdrop","kind":"motion","name":"Backdrop"},{"op":"track_add","id":"t_main","kind":"motion","name":"Scenes"},{"op":"track_add","id":"t_accent","kind":"motion","name":"Accents"},{"op":"track_add","id":"a_music","kind":"music","name":"Music"},{"op":"place","track":"t_backdrop","start":0,"clip":{"type":"motion","blockId":"bg-mesh","name":"Soft Mesh Background","dur":450,"params":{"bg":"#e8f0ff","accent":"#b9d0ff","warm":"#ffe8d6"}}},{"op":"place","track":"t_main","start":0,"clip":{"type":"motion","blockId":"title-stack","name":"Stacked Title","dur":120,"params":{"lines":"FASTER DRAFTS\nCLEANER HANDOFFS\nONE SOURCE OF TRUTH","color":"#14305f","accent":"#3b82f6"}}},{"op":"place","track":"t_main","start":120,"clip":{"type":"motion","blockId":"card-prompt","name":"Prompt to Result Card","dur":225,"params":{"prompt":"Summarize the customer feedback","title":"What customers said","lines":"Setup takes minutes, not days\nHandoffs feel effortless","accent":"#3b82f6"}}},{"op":"place","track":"t_main","start":345,"clip":{"type":"motion","blockId":"title-kinetic","name":"Kinetic Title","dur":105,"params":{"text":"Start with what you already have","color":"#14305f","accent":"#3b82f6","size":100}}},{"op":"place","track":"t_accent","start":0,"clip":{"type":"motion","blockId":"progress-bar","name":"Progress Bar","dur":450,"params":{"color":"#3b82f6","position":"bottom"}}}]}
```

```call
video_generate_audio {"canvas":"<canvas>","kind":"music","prompt":"Bright confident pop-electronic, 110 BPM, bouncy bass, light claps, instrumental","params":{"length_s":16},"place":{"track":"a_music","start":0}}
```

## Launch film (`launch-film`, 16:9, 15 s)

A fast dark release film: bold type, one stat, a quote and an end card.
Music brief: Driving cinematic electronic, 120 BPM, pulsing bass, rising energy with one lift, instrumental.

```call
video_timeline_edit {"canvas":"<canvas>","ops":[{"op":"settings","width":1920,"height":1080,"fps":30,"require_empty":true},{"op":"track_add","id":"t_backdrop","kind":"motion","name":"Backdrop"},{"op":"track_add","id":"t_main","kind":"motion","name":"Scenes"},{"op":"track_add","id":"t_accent","kind":"motion","name":"Accents"},{"op":"track_add","id":"a_music","kind":"music","name":"Music"},{"op":"place","track":"t_backdrop","start":0,"clip":{"type":"motion","blockId":"bg-night","name":"Night Glow Background","dur":255,"params":{}}},{"op":"place","track":"t_main","start":0,"clip":{"type":"motion","blockId":"title-stack","name":"Stacked Title","dur":105,"params":{"lines":"BUILT FOR SPEED\nMADE TO LAST","color":"#f8fafc","accent":"#ff5a1f"}}},{"op":"place","track":"t_main","start":105,"clip":{"type":"motion","blockId":"stat-countup","name":"Stat Count-Up","dur":90,"params":{"value":3,"suffix":"x","label":"faster than last year","decimals":0,"color":"#ff5a1f"}}},{"op":"place","track":"t_main","start":195,"clip":{"type":"motion","blockId":"title-kinetic","name":"Kinetic Title","dur":60,"params":{"text":"See it in action","color":"#f8fafc","accent":"#ff5a1f","size":112}}},{"op":"place","track":"t_main","start":255,"clip":{"type":"motion","blockId":"quote-card","name":"Quote Card","dur":105,"params":{"quote":"It changed how our whole team ships.","author":"Maya Lin, Head of Product","accent":"#ff5a1f"}}},{"op":"place","track":"t_main","start":360,"clip":{"type":"motion","blockId":"end-card","name":"End Card","dur":90,"params":{"headline":"Ready when you are","cta":"Get started","url":"example.com"}}},{"op":"place","track":"t_accent","start":96,"clip":{"type":"motion","blockId":"transition-wipe-bar","name":"Wipe Bar Transition","dur":18,"params":{"color":"#ff5a1f","direction":"right"}}},{"op":"place","track":"t_accent","start":186,"clip":{"type":"motion","blockId":"transition-wipe-bar","name":"Wipe Bar Transition","dur":18,"params":{"color":"#ff5a1f","direction":"right"}}},{"op":"place","track":"t_accent","start":246,"clip":{"type":"motion","blockId":"transition-wipe-bar","name":"Wipe Bar Transition","dur":18,"params":{"color":"#ff5a1f","direction":"right"}}},{"op":"place","track":"t_accent","start":351,"clip":{"type":"motion","blockId":"transition-wipe-bar","name":"Wipe Bar Transition","dur":18,"params":{"color":"#ff5a1f","direction":"right"}}}]}
```

```call
video_generate_audio {"canvas":"<canvas>","kind":"music","prompt":"Driving cinematic electronic, 120 BPM, pulsing bass, rising energy with one lift, instrumental","params":{"length_s":16},"place":{"track":"a_music","start":0}}
```

## Data story (`data-story`, 16:9, 16 s)

A chart-led story: a headline, a bar chart, two big numbers and a close.
Music brief: Calm modern electronic, 95 BPM, warm synth pulses, subtle build, instrumental.

```call
video_timeline_edit {"canvas":"<canvas>","ops":[{"op":"settings","width":1920,"height":1080,"fps":30,"require_empty":true},{"op":"track_add","id":"t_backdrop","kind":"motion","name":"Backdrop"},{"op":"track_add","id":"t_main","kind":"motion","name":"Scenes"},{"op":"track_add","id":"t_accent","kind":"motion","name":"Accents"},{"op":"track_add","id":"a_music","kind":"music","name":"Music"},{"op":"place","track":"t_backdrop","start":0,"clip":{"type":"motion","blockId":"bg-night","name":"Night Glow Background","dur":480,"params":{"accent":"#22c55e","glow2":"#38bdf8"}}},{"op":"place","track":"t_main","start":0,"clip":{"type":"motion","blockId":"title-kinetic","name":"Kinetic Title","dur":90,"params":{"text":"The year in numbers","color":"#f8fafc","accent":"#22c55e","size":112}}},{"op":"place","track":"t_main","start":90,"clip":{"type":"motion","blockId":"bar-chart","name":"Bar Chart","dur":150,"params":{"title":"Teams onboarded","data":"Q1:120\nQ2:310\nQ3:640\nQ4:1180","color":"#22c55e"}}},{"op":"place","track":"t_main","start":240,"clip":{"type":"motion","blockId":"stat-countup","name":"Stat Count-Up","dur":105,"params":{"value":98.4,"suffix":"%","label":"on-time delivery","decimals":1,"color":"#22c55e"}}},{"op":"place","track":"t_main","start":345,"clip":{"type":"motion","blockId":"stat-countup","name":"Stat Count-Up","dur":81,"params":{"value":12,"suffix":"k","label":"active teams","decimals":0,"color":"#38bdf8"}}},{"op":"place","track":"t_main","start":426,"clip":{"type":"motion","blockId":"end-card","name":"End Card","dur":54,"params":{"headline":"Next year, twice as fast","cta":"Read the report","url":"example.com"}}}]}
```

```call
video_generate_audio {"canvas":"<canvas>","kind":"music","prompt":"Calm modern electronic, 95 BPM, warm synth pulses, subtle build, instrumental","params":{"length_s":18},"place":{"track":"a_music","start":0}}
```

## Vertical teaser (`vertical-teaser`, 9:16, 12 s)

A 9:16 social teaser: three punchy lines on a night field and a closing card.
Music brief: Punchy electronic pop, 124 BPM, tight kick, bright arps, instrumental.

```call
video_timeline_edit {"canvas":"<canvas>","ops":[{"op":"settings","width":1080,"height":1920,"fps":30,"require_empty":true},{"op":"track_add","id":"t_backdrop","kind":"motion","name":"Backdrop"},{"op":"track_add","id":"t_main","kind":"motion","name":"Scenes"},{"op":"track_add","id":"t_accent","kind":"motion","name":"Accents"},{"op":"track_add","id":"a_music","kind":"music","name":"Music"},{"op":"place","track":"t_backdrop","start":0,"clip":{"type":"motion","blockId":"bg-night","name":"Night Glow Background","dur":270,"params":{"accent":"#a855f7","glow2":"#f43f5e"}}},{"op":"place","track":"t_main","start":0,"clip":{"type":"motion","blockId":"title-kinetic","name":"Kinetic Title","dur":75,"params":{"text":"Stop scrolling","color":"#f8fafc","accent":"#a855f7","size":140}}},{"op":"place","track":"t_main","start":75,"clip":{"type":"motion","blockId":"title-kinetic","name":"Kinetic Title","dur":75,"params":{"text":"This changes everything","color":"#f8fafc","accent":"#f43f5e","size":120}}},{"op":"place","track":"t_main","start":150,"clip":{"type":"motion","blockId":"title-kinetic","name":"Kinetic Title","dur":75,"params":{"text":"Ships today","color":"#f8fafc","accent":"#a855f7","size":150}}},{"op":"place","track":"t_main","start":225,"clip":{"type":"motion","blockId":"stat-countup","name":"Stat Count-Up","dur":45,"params":{"value":10,"suffix":"x","label":"faster","decimals":0,"color":"#f43f5e"}}},{"op":"place","track":"t_main","start":270,"clip":{"type":"motion","blockId":"end-card","name":"End Card","dur":90,"params":{"headline":"Try it now","cta":"Link in bio","url":"example.com"}}},{"op":"place","track":"t_accent","start":69,"clip":{"type":"motion","blockId":"transition-wipe-bar","name":"Wipe Bar Transition","dur":18,"params":{"color":"#a855f7","direction":"up"}}},{"op":"place","track":"t_accent","start":144,"clip":{"type":"motion","blockId":"transition-wipe-bar","name":"Wipe Bar Transition","dur":18,"params":{"color":"#a855f7","direction":"up"}}},{"op":"place","track":"t_accent","start":219,"clip":{"type":"motion","blockId":"transition-wipe-bar","name":"Wipe Bar Transition","dur":18,"params":{"color":"#a855f7","direction":"up"}}},{"op":"place","track":"t_accent","start":264,"clip":{"type":"motion","blockId":"transition-wipe-bar","name":"Wipe Bar Transition","dur":18,"params":{"color":"#a855f7","direction":"up"}}}]}
```

```call
video_generate_audio {"canvas":"<canvas>","kind":"music","prompt":"Punchy electronic pop, 124 BPM, tight kick, bright arps, instrumental","params":{"length_s":13},"place":{"track":"a_music","start":0}}
```

## Agent Relay (`agent-relay`, 16:9, 16 s)

Dispersed terminals connect to a shared status board. Review a request and see the whole workspace update.
```call
video_timeline_edit {"canvas":"<canvas>","ops":[{"op":"settings","width":1920,"height":1080,"fps":30,"require_empty":true},{"op":"track_add","id":"t_backdrop","kind":"motion","name":"Backdrop"},{"op":"track_add","id":"t_main","kind":"motion","name":"Scenes"},{"op":"track_add","id":"t_accent","kind":"motion","name":"Accents"},{"op":"place","track":"t_main","start":0,"clip":{"type":"motion","blockId":"agent-relay","name":"Dispersed terminals","dur":96,"params":{"phase":"scatter","headline":"Parallel by design.","subtitle":"Three sessions, each on a different track."}}},{"op":"place","track":"t_main","start":96,"clip":{"type":"motion","blockId":"agent-relay","name":"Tether and gather","dur":135,"params":{"phase":"gather","headline":"Bring it together.","subtitle":"Connect scattered work in one place."}}},{"op":"place","track":"t_main","start":231,"clip":{"type":"motion","blockId":"agent-relay","name":"Focus on a request","dur":129,"params":{"phase":"focus","headline":"Decide in context.","subtitle":"Find the session that needs input and review its work."}}},{"op":"place","track":"t_main","start":360,"clip":{"type":"motion","blockId":"agent-relay","name":"Resolve and return","dur":120,"params":{"phase":"resolve","headline":"Keep work moving.","subtitle":"Act on the request and return to the updated overview."}}}]}
```
