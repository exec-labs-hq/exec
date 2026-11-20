# Recipes

Five end-to-end sequences. Every one follows the ladder in `SKILL.md`: pending shape first, check, then hand over.
Every recipe ends with the same check loop: `canvas_motion_check` per motion clip, `timeline_verify` through `canvas_call`, then `canvas_timeline_look`. Offer export, never start it.

## Product teaser (15 s, 9:16)

1. Shape: settings, tracks, a pending music clip and a pending opening shot in one batch (about 1 s).
```call
canvas_timeline_edit {"canvas":"<canvas>","ops":[{"op":"settings","width":1080,"height":1920,"fps":30},{"op":"track_add","id":"v_main","kind":"video","name":"Shots"},{"op":"track_add","id":"m_bed","kind":"music","name":"Music"},{"op":"place","track":"v_main","start":0,"clip":{"type":"media","mediaKind":"image","src":null,"pending":"<generation>","dur":90,"inMs":0,"speed":1,"gain":1,"fadeInF":0,"fadeOutF":0,"fit":"cover","muteSource":false,"stillMotion":"zoom-in"}}]}
```
2. Music at the same time, placed on the bed (about 20 s to arrive).
```call
canvas_generate_audio {"canvas":"<canvas>","kind":"music","prompt":"Driving electronic, 120 BPM, punchy bass, rising energy, instrumental","params":{"length_s":17},"place":{"track":"m_bed","start":0}}
```
3. Title and end card from blocks, then check each clip.
```call
canvas_motion_write {"canvas":"<canvas>","from_block":"title-kinetic","params":{"text":"Run faster"},"place":{"start":0,"dur":75}}
```
```call
canvas_motion_check {"canvas":"<canvas>","clip":"<title clip>"}
```
4. Run `timeline_verify`, look, then hand over: length, what to review, offer export.
```call
canvas_timeline_look {"canvas":"<canvas>","times":[0,4,8,12,14.5]}
```

## Explainer (30 s, 16:9)

1. Shape first: settings and a voice track. Then write the script at 2.5 words per second and generate the voice onto it.
```call
canvas_timeline_edit {"canvas":"<canvas>","ops":[{"op":"settings","width":1920,"height":1080,"fps":30},{"op":"track_add","id":"a_voice","kind":"voice","name":"Voice"},{"op":"track_add","id":"m_bed","kind":"music","name":"Music"}]}
```
```call
canvas_generate_audio {"canvas":"<canvas>","kind":"voice","text":"Most teams lose a day a week to handoffs. Exec Canvas keeps design, motion and sound in one place.","params":{"speed":1},"place":{"track":"a_voice","start":0}}
```
2. Stat and chart blocks on the motion track, checked one by one.
```call
canvas_motion_write {"canvas":"<canvas>","from_block":"stat-countup","params":{"value":20,"suffix":"%","label":"Time saved"},"place":{"start":120,"dur":90}}
```
```call
canvas_motion_check {"canvas":"<canvas>","clip":"<stat clip>"}
```
3. Captions from the voice clip once the voice is placed, then edit the shape.
```call
canvas_media_transcribe {"canvas":"<canvas>","clip":"<voice clip>","to_captions":true}
```
```call
canvas_timeline_edit {"canvas":"<canvas>","ops":[{"op":"track_set","id":"<music track>","gainDb":-14,"duck":true}]}
```
4. Check with `timeline_verify`, look at 6 times, hand over.
```call
canvas_timeline_look {"canvas":"<canvas>","times":[0,6,12,18,24,29]}
```

## UI demo (12 s, 16:9)

1. Name every layer in both screen frames first, see `ui-demo.md`. One `ui-demo` clip per screen.
```call
canvas_timeline_edit {"canvas":"<canvas>","ops":[{"op":"settings","width":1920,"height":1080,"fps":30},{"op":"track_add","id":"t_motion","kind":"motion","name":"Demo"}]}
```
```call
canvas_motion_write {"canvas":"<canvas>","from_block":"ui-demo","params":{"frame":"<screen 1>","zoom":1},"place":{"track":"t_motion","start":0,"dur":180}}
```
2. Check the clip and fix `findings` first, then the second screen at start 180 and a wipe over the cut.
```call
canvas_motion_check {"canvas":"<canvas>","clip":"<demo clip>","at":[0,0.5,1]}
```
3. Verify with `timeline_verify`, look at both screens, hand over.
```call
canvas_timeline_look {"canvas":"<canvas>","times":[1,4,7,10]}
```

## B-roll montage (20 s, to music)

1. Generate or read the music first, so the cut can fit it. Place from nodes in canvas order.
```call
canvas_timeline_edit {"canvas":"<canvas>","ops":[{"op":"track_add","id":"v_main","kind":"video","name":"Main"},{"op":"place","track":"v_main","start":0,"from_nodes":["<clip 1>","<still 1>","<clip 2>"],"layout":"sequence","stillMotion":"zoom-in","transition":{"kind":"dissolve","frames":10},"fit_to_music":"<music clip>"}]}
```
2. Probe a clip that looks wrong before you trim it.
```call
canvas_media_probe {"canvas":"<canvas>","node":"<clip 1>"}
```
3. Verify with `timeline_verify`, look at the cuts, hand over.
```call
canvas_timeline_look {"canvas":"<canvas>","times":[0,5,10,15,19]}
```

## Logo sting plus lower third on an existing clip

1. Read the timeline for the clip id and length. Never guess ids.
```call
canvas_timeline_read {"canvas":"<canvas>","include":["settings","tracks","clips"]}
```
2. Sting at the start, lower third from 1 s to 5 s on the overlay.
```call
canvas_motion_write {"canvas":"<canvas>","from_block":"lower-third-bar","params":{"name":"Maya Lin","role":"Founder"},"place":{"start":30,"dur":120}}
```
```call
canvas_motion_check {"canvas":"<canvas>","clip":"<lower third clip>"}
```
3. Verify with `timeline_verify`, look at 1, 3 and 5 s, hand over.
```call
canvas_timeline_look {"canvas":"<canvas>","times":[1,3,5]}
```
