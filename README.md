# Video Studio

Free video editor jo browser mein chalta hai. Phone par bhi, computer par bhi. Koi account nahi, koi upload nahi. Aap ki video phone se bahar nahi jaati.

## Kaise chalayein

1. GitHub Pages wala link kholen.
2. Browser ke menu se "Add to Home Screen" (iPhone) ya "Install app" (Android) choose karen.
3. Pehli baar load hone ke baad yeh bina internet ke bhi chalta hai.

## Kya kya hota hai

- Timeline par video, picture, music, voice, text aur shape ki multiple tracks
- Trim, split, delete, duplicate, order badalna
- Copy aur Paste (buttons, ya computer par Ctrl+C aur Ctrl+V): clip playhead par paste hoti hai
- Snap: clip ko dusri clips ke kinaron, playhead ya shuru (0) ke paas le jaayen to wo chipak jaati hai
- Ducking: jab voice (a2 track) chalti hai to music khud dheemi ho jati hai, phir wapas aati hai
- Speed, reverse (picture ulta chalta hai, preview aur export dono mein; is clip ki awaaz nahi aati), volume, fade in aur fade out
- Mic se voice recording
- Apni music file
- Text: Roman aur Urdu (Nastaliq font, right-to-left)
- Subtitles: text paste karen, har line alag subtitle, green box aur gold border, neeche, ek line mein
- Auto caption: Urdu, Hindi, English ya Arabic awaaz se captions, browser mein (Whisper model). Pehli baar model download hota hai (fast ~77 MB, better ~250 MB), phir browser mein save ho jata hai. Har caption line edit ho sakti hai aur kinetic text mein badli ja sakti hai. Phone ki awaaz pehchan bhi hai (Chrome par).
- Kinetic text: 15 looks (6 styles, 8 combos, aur apna combo)
- Template: title upar, picture left par, notes right par
- Zoom aur pan (Ken Burns)
- Transitions: fade, slide, zoom
- Filters: brightness, contrast, colour, blur, vignette, black and white
- Shapes aur arrows
- Frame: 9:16, 16:9, 1:1
- Undo aur redo
- Autosave (aap ka kaam is phone ki browser storage mein save hota hai)
- Export: WebM ya MP4, 720p ya 1080p, progress bar ke saath

## Files

- `index.html`, `style.css`, `app.js`: app
- `sw.js`, `manifest.webmanifest`: offline aur install ke liye
- `fonts/NotoNastaliqUrdu.ttf`: Urdu font (OFL licence, `fonts/OFL.txt` dekhen)

## Hadood (limits)

- Lambi ya bari videos phone par slow ho sakti hain.
- Export real time mein hota hai: 1 minute ki video ko lagbhag 1 minute lagta hai.
- Reverse wali clip ki awaaz export mein nahi aati. Reverse picture lambi clip par dheere chalta hai.
- Auto caption ki durustgi awaaz par depend karti hai: Urdu mein fast model ke kuch lafz ghalat ho sakte hain, better model behtar hai lekin slow hai.
- Auto caption lambi video par phone par bahut slow ho sakta hai.
- Kuch iPhone browsers mein filters ya kuch effects poori tarah kaam nahi karte.
- Export ke dauran screen khuli rakhen.
