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
| Letters | Only the held vowel gets longer, and its strokes keep their thickness (`HOLD` in `held.woff2`, `hold.js`). Never `scaleX` on text. An i is held by its dot, which becomes a long bar over the stem, lifted a little. | Scaled letters look squashed; held ones look sung. A bar over a vowel is the old sign for a long one; bars at an i's foot looked like underscores, and a low short bar like a T. |
| Finished words | Keep the length they were sung at. | The page becomes a record of the performance. |
| Ground | The song's cover in six flat inks with clean edges, whole and larger than the window, sliding sideways as the song goes on (`ground.js`). On the start page the mouth slides while the long o is held. No blur, no gradients, never stretched. | A blurred cover is what every player has. A stretched one was only stripes and looked broken. |
| No cover | Our own: a singing mouth. The icon is the same mouth, whose lips are the letter o. | |
| Colour | Only from the cover. White is sung, 46% white isn't yet. No accent colour. | Colour means "this song", brightness means "now". |
| Glass | Only what can be pressed, in the shape of an o or a held o. Flat and clear in the middle, soft behind text, and it bends what's behind it at its rim (`glass.js`). Light catches the rim at the top left and comes out at the bottom right; between them there's none. A shadow close under it and a wide soft one give it weight. It gives way when pressed and springs back. It doesn't fade in or out: it gathers, bending more and more light, and then what's on it shows (`--glass`). | Glass on everything means nothing. A line of light all the way round looked like a white border. |
| Player | A long o for the song, then back, Play and forward as round ones. On a phone back and forward are on top of Play, under the thumb. For a single YouTube song they go by a line. | |
| Another song | A round button next to the title that's pulled open into the field for a link. | A field that's always there gets in the way of the lyrics. |
| Signs | Search and its cross are one sign, and so are Play and pause (`.sign`). It's made of pieces that slide and slant into the other, solid all the way. It answers the press, not the player, which takes a moment. | One picture dissolving into another looks like a glitch. |
| Name | What the song is called, once the lyrics confirm it. Until then what the upload is called. | Uploads name the singers first, so on a phone the song's name was cut off. |
| Cover | Not on the website, where the video shows it. In the apps and the floating window, yes. | |
| Title bar | In the apps, the cover's darkest colour, for as long as the song lasts (`dark` in `ground.js`). | The cover slides, so the colour along its top keeps changing, and a bar that followed it flickered. |
| Floating window | Its controls are there while the pointer is. They gather one after another from the left, and go back the other way. | Squeezed from the sides, each was a thin white line for a moment and came out of nowhere. |
| Update | Only in the apps: a pill at the right of the title once a newer version is ready. Pressed, the app restarts into it. | People don't come back to a website for a new app. |
| Motion | Sideways: things open, close and get longer. Even pace, soft start and end. Lyrics move up as one sheet. | Time runs sideways here. |
| Rest | A music break is two notes on a beam that closes until the singing starts. It always begins at the left. | It says how long, without words. Nobody's singing, so it's on nobody's side, and from the right it ran off the page. |
| Duet | Whoever starts is on the left, the other one on the right. | |
| Type | One typeface, Held. Size and brightness make the order, not more styles. | |

## Never

- Cards, panels with borders, or boxes around text
- A picture stretched out of its shape
- Blurred colour blobs, gradient text, glows, or a second typeface
- Things that fade in while rising, bounce, or move while nothing is sung
- Labels for what the page already shows ("Intro", "Now playing")
- Words that sell. Say what it does, in as few words as possible

## Traps

- **Glass needs an edge behind it.** Over one flat colour it's just a dark pill.
- **On the start page the field isn't glass.** It's the hole of the letter and shows the ground as it is. Bent, the tongue's edge became a loose stripe.
- **Keep the lens flat.** A round one turns letters into rows of blobs and cells, which some people can't stand to look at. For the same reason, no more small round buttons than there are now.
- What holds the filter has no size, or it catches the clicks meant for the button under it.
- Glass can't see through a parent that has a `clip-path`, a mask or less than full opacity. A round `overflow: clip` is fine.
- **What opens during a song slides.** Move it with `transform` and fade it with `opacity`: the graphics card does those by itself. A width or a mask that changes is laid out and painted again for every frame, in between the lyrics, and stutters on a phone. The search field gets its length at once and slides out of its round end.
- **Light slides, it's never squeezed.** Chromium leaves out a line that gets thinner than a point, so the rim blinked while the field opened. It keeps its full length and is cut off where it isn't needed (`#rim`).
- **A video's picture can have black bars.** They're cut off first (`withoutBars()`), or the ground is mostly black.
- Phones show a strip below the page when their own bars move. It goes on with the ground's bottom ink.
- **A keyboard can make the page shorter.** The browsers inside apps like Instagram do that, and the headline shrank until its o was a slit. `keepSize()` holds the page as it was. So heights on the website go by `--vh`, not `vh`, and what's only for short windows leaves out `.covered`.
- **Never set `style.cssText` on glass.** Its filter is an inline style and would be wiped.
- **Glass gathers through `--glass`.** Its bending is an SVG filter, which CSS can't change, so `glass.js` follows `--glass` every frame of a transition. Change it with a transition, or call `gather()` after changing it all at once.
- Only Chromium can bend: check that the plain version looks right too.
- Hindi and other scripts have marks above the line. Anything that clips or masks a line of text needs room for them, song titles too.
- Safari can leave out the slider's `change` after a touch, so letting go counts too.
- On a phone on its side the video goes next to the lyrics. Above them, it left room for one line.
- Tight letter spacing cuts off last letters when text is painted with a background. `.w` has padding for that.
- Rows are fixed before anyone sings (`lay()`), or a growing word pushes the next one to a new row. The page works them out itself: Safari's own balancing goes by how long words were before they grew.
- A canvas that moves to the floating window isn't shown until it's drawn on again (`ground.moved()`).
- A new file has to be in every app's list. `page.test.js` checks that.

## Before it's done

Look at it with: a bright, a dark and a grey cover, and none; a duet; lyrics without word times, without any times, and none at all; Hindi, Japanese and Arabic; 320 px, a phone, one with its keyboard up, a short window and the floating one, its controls coming and going; an update ready in the apps; reduced motion; the typeface missing. Keep every frame under 20 ms at 2880 by 1620.

`npm test` checks what a machine can see (`design.test.js`): one typeface, no stray colours, blur, shadows or borders, nothing that fades in while it moves. When someone corrects the design, add the rule and its reason here, and to that test if a machine can see it.
