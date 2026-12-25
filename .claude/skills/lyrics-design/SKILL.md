---
name: lyrics-design
description: The design language of this app - the lyrics page, the start page, and the Windows and Mac windows. Read it before adding or changing anything people see.
---

# How Lyrics looks, and why

One idea: **a word is as long as it's sung.** Time is width. Everything below follows from that, so before adding something, ask what it says about the song. If it says nothing, leave it out.

It comes from Massin, who printed Édith Piaf's "La Foule" with its letters stretched to how she sang them.

## The parts

| Part | Rule | Why |
| --- | --- | --- |
| Letters | Only the held vowel gets longer, and its strokes keep their thickness (`HOLD` in `held.woff2`, `hold.js`). Never `scaleX` on text. | Scaled letters look squashed; held ones look sung. |
| Finished words | Keep the length they were sung at. | The page becomes a record of the performance. |
| Ground | The song's cover in six flat inks with clean edges, a thin slice of it pulled wide (`ground.js`). No blur, no gradients. | A blurred cover is what every player has. |
| No cover | Our own: a singing mouth. The icon is the same mouth, whose lips are the letter o. | |
| Colour | Only from the cover. White is sung, 46% white isn't yet. No accent colour. | Colour means "this song", brightness means "now". |
| Glass | Only what can be pressed, in the shape of a held o. Clear, with a rim that bends what's behind it (`glass.js`). | Glass on everything means nothing. |
| Motion | Sideways: things open, close and get longer. Even pace, soft start and end. Lyrics move up as one sheet. | Time runs sideways here. |
| Rest | A music break is two notes on a beam that closes until the singing starts. | It says how long, without words. |
| Type | One typeface, Held. Size and brightness make the order, not more styles. | |

## Never

- Cards, panels with borders, or boxes around text
- Blurred colour blobs, gradient text, glows, or a second typeface
- Things that fade in while rising, bounce, or move while nothing is sung
- Labels for what the page already shows ("Intro", "Now playing")
- Words that sell. Say what it does, in as few words as possible

## Traps

- **Glass needs an edge behind it.** Over one flat colour it's just a dark pill. On the start page the tongue's edge runs behind the field for that reason.
- **Never set `style.cssText` on glass.** Its filter is an inline style and would be wiped.
- Only Chromium can bend. Elsewhere `.bent` is missing: check that the plain version looks right too.
- Tight letter spacing cuts off last letters when text is painted with a background. `.w` has padding for that.
- Rows are fixed before anyone sings (`lay()`), or a growing word pushes the next one to a new row. The page works them out itself: Safari's own balancing goes by how long words were before they grew.
- A canvas that moves to the floating window isn't shown until it's drawn on again (`ground.moved()`).
- A new file has to be in every app's list. `page.test.js` checks that.

## Before it's done

Look at it with: a bright, a dark and a grey cover, and none; a duet; lyrics without word times, without any times, and none at all; Hindi, Japanese and Arabic; 320 px, a phone, a short window and the floating one; reduced motion; the typeface missing. Keep every frame under 20 ms at 2880 by 1620.

`npm test` checks what a machine can see (`design.test.js`): one typeface, no stray colours, blur, shadows or borders, nothing that fades in while it moves. When someone corrects the design, add the rule and its reason here, and to that test if a machine can see it.
