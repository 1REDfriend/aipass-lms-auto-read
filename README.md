# AIPASS LMS Auto-Read — Violentmonkey / Tampermonkey Userscript

[![Userscript](https://img.shields.io/badge/userscript-v1.3.0-brightgreen)](aipass-auto-read.user.js)
[![Violentmonkey](https://img.shields.io/badge/Violentmonkey-supported-blue)](https://violentmonkey.github.io/)
[![Tampermonkey](https://img.shields.io/badge/Tampermonkey-supported-blue)](https://www.tampermonkey.net/)
[![No dependencies](https://img.shields.io/badge/dependencies-none-lightgrey)](aipass-auto-read.user.js)
[![Vanilla JS](https://img.shields.io/badge/vanilla-JS-yellow)](aipass-auto-read.user.js)

**A browser userscript that auto-advances AIPASS LMS lessons.** It plays each video at the fastest
speed the player allows, scrolls PDF viewers and image pages all the way to the end, clicks
*mark as read*, moves to the next lesson — and **stops safely when it reaches a quiz** so you answer
it yourself.

Built for `https://de.aipass.net/lms/lesson/*`. One file, no build step, no dependencies, no
tracking: **[`aipass-auto-read.user.js`](aipass-auto-read.user.js)**.

> **สคริปต์ auto read สำหรับ AIPASS LMS** — เล่นวิดีโอด้วยความเร็วสูงสุดที่ระบบยอมให้ เลื่อน PDF
> จนสุด กด "ทำเครื่องหมายว่าอ่านแล้ว" แล้วไปบทเรียนถัดไปอัตโนมัติ **เจอแบบทดสอบเมื่อไหร่จะหยุดและ
> แจ้งเตือน** ให้คุณทำเอง ไม่ตอบข้อสอบแทน ไม่ข้ามเนื้อหา

<img width="327" height="386" alt="image" src="https://github.com/user-attachments/assets/d6a809c5-52be-4265-adc8-4efb685b6b79" />


---

## Contents

- [Features](#features)
- [Install](#install)
- [The control panel](#the-control-panel)
- [Logging](#logging)
- [Tuning](#tuning)
- [How it works](#how-it-works)
- [Troubleshooting / FAQ](#troubleshooting--faq)
- [Verifying an install](#verifying-an-install)
- [Limits](#limits)

---

## Features

- ⏩ **Automatic video speed** — reads the rates the player's own menu offers and clicks the fastest
  one. No fake `playbackRate` that the player just reverts.
- 📄 **PDF and image pages** — scrolls the inner viewer to the last page, waits for the *mark as
  read* button to unlock, clicks it, then advances.
- 🛑 **Never touches a quiz** — detects a choice page and stops, with an on-screen banner, a beep and
  a desktop notification. It will not select an answer or press submit.
- 💬 **Closes the AI chat** automatically whenever the site pops it open.
- 📊 **Persistent JSON log** of every action, surviving reloads, exportable with one click.
- 🎛️ **Control panel** in the page — Start / Stop / Skip, a speed cap, and a live log view.
- 🙅 **Never seeks** — clips on this site disallow scrubbing, so it only ever plays and waits.
- 🧩 **SPA-aware** — survives the LMS's client-side navigation instead of needing a page reload.
- 🔒 **No network calls, no analytics, no credentials.** Everything stays in your browser.

---

## Install

1. Install [Violentmonkey](https://violentmonkey.github.io/) (or
   [Tampermonkey](https://www.tampermonkey.net/)) in your browser.
2. Open the dashboard → **+** → **New script**.
3. Delete the template, paste the whole contents of
   [`aipass-auto-read.user.js`](aipass-auto-read.user.js), then **Save**.
4. Confirm the script's *Matches* shows `https://de.aipass.net/*` with no metadata warnings.
5. Open any lesson page. A dark panel appears in the bottom-left corner.

Tampermonkey works too — the script only uses standard `GM_*` APIs (`GM_setValue`, `GM_getValue`,
`GM_deleteValue`, `GM_setClipboard`, `GM_notification`) and falls back to `localStorage` if none are
granted.

---

## The control panel

```
AIPASS Auto-Read                     [-]
 [idle]  type: video   step 0
 Press Start to begin.
 [ Start ] [ Stop ] [ Skip step ]
 Max speed [auto (fastest) v]  [x] mute video
 ────────────── log ──────────────
 [ Copy log ] [ Download ] [ Clear ]
```

- **Start** — begins the run. It never starts by itself on a cold page load.
- **Stop** — cooperative, takes effect within about a second even mid-wait.
- **Skip step** — clicks **ต่อไป** once, if it is currently clickable. Use it to step past
  something the script paused on.
- **Max speed** — caps the video speed. `auto` takes the fastest rate the player's own menu offers,
  which on this site is **2x**. Lower it if you ever suspect the LMS is not crediting fast views.
- **mute video** — on by default. Muting is what lets the script start playback without the
  browser's autoplay policy blocking it. Turn it off only if you want to hear the lesson.
- **[-]** — collapse the panel. Speed, mute and collapsed state are remembered.

### Panel states

| State | Meaning |
|---|---|
| `idle` | Loaded, nothing running. |
| `running` | Working through a step. |
| `paused` | Something went wrong or was unclear — see the banner and log. **You** continue from here. |
| `needs-you` | A quiz was reached. Answer it yourself. |
| `stopped` | Stopped by you, or the step limit was hit. |

### What it does per content type

| Step type | Behaviour |
|---|---|
| **Video** | Plays it, sets the fastest rate the player's menu offers, waits for the real end (never seeks), waits for **ต่อไป** to become enabled, clicks it. |
| **PDF viewer** | Scrolls the *inner* viewer container to the last page, waits for **ทำเครื่องหมายว่าอ่านเเล้ว** to enable, clicks it, then clicks **ต่อไป**. |
| **Image / text page** | Same as PDF, but scrolls the page's own scroll container. |
| **Quiz (choice)** | **Stops.** Never picks an answer, never submits. Red banner, beep, desktop notification. |
| **AI chat** | Whenever the chat panel opens by itself, it is closed once — automatically, in any state, even while the run is stopped. |

---

## Logging

Every action is logged with a timestamp, lesson id, step number and content type. The log is a ring
buffer of the last 2000 entries stored in GM storage, so **it survives page reloads and browser
restarts** — not just the current page.

- **Copy log** — full JSON to the clipboard.
- **Download** — full JSON as `aipass-auto-read-<timestamp>.json`.
- **Clear** — wipes the stored buffer (asks first).

Useful actions to look for when something goes wrong:

| Log action | Meaning |
|---|---|
| `lesson_page_entered` / `lesson_page_left` | The panel mounted / unmounted as you moved in and out of a lesson route. |
| `player_api` | What the script found to control speed with — `menuRates` lists the rates the player's menu offers. |
| `speed_set_via_menu` | The rate was set by clicking the player's own menu item. This is the path that works. |
| `speed_set_direct` | No menu was found; the rate was written onto the element instead. |
| `tab_hidden` / `tab_visible` | You switched away from / back to the tab. Runs crawl while hidden — see the FAQ. |
| `speed_locked` | The rate the player accepted for this video. |
| `speed_rejected` / `speed_reset_by_site` | The player refused or reverted a rate; the script stepped down. |
| `speed_adopted_higher` | The site or you set a *faster* rate than the script asked for — it took the faster one. |
| `speed_stuck_at_1x` | The player refused every faster rate. The lesson runs in real time. |
| `video_stalled` | Playback stopped advancing for 30 s while visible. Twice in a row aborts the step. |
| `next_never_enabled` | The video/PDF finished but the LMS did not unlock **ต่อไป**. |
| `mark_read_never_enabled` | Scrolled to the bottom twice and the read button stayed disabled. |
| `scroll_tick_cap_reached` | A very long document hit the 400-tick scroll cap. |
| `unknown_content` | The detector could not classify the step — the fingerprint is in `detail`. |
| `watchdog_timeout` | No progress at all for 120 s. |
| `chat_close_backing_off` | Three close attempts in a row did not stick; it waits 30 s and tries again. |

---

## Tuning

All knobs are in the `CONFIG` object at the top of the script.

| Key | Default | What it controls |
|---|---|---|
| `SPEED_LADDER` | `[16,8,4,3,2.5,2,1.5,1]` | Fallback rates, used only when the player exposes no rate menu. |
| `NEXT_ENABLE_TIMEOUT_MS` | `90000` | How long to wait for **ต่อไป** to unlock. |
| `MARK_READ_TIMEOUT_MS` | `45000` | How long to wait for the read button to unlock. |
| `SCROLL_MAX_TICKS` | `400` | Raise for very long PDFs. |
| `SCROLL_TICK_MS` | `300` | Lower to scroll faster, raise if pages render too slowly to keep up. |
| `VIDEO_STALL_MS` | `30000` | No-progress window before a visible tab counts a stall. |
| `WATCHDOG_MS` | `120000` | Idle time before the run pauses itself. |
| `MAX_STEPS` | `150` | Hard runaway guard per session. |
| `CLICK_JITTER_MIN/MAX` | `300` / `1200` ms | Delay before each click. |
| `RESUME_WINDOW_MS` | `60000` | See "Resume after reload". |

---

## How it works

**It loads on the whole site, not just lesson URLs.** Violentmonkey checks `@match` exactly once, at
page load. AIPASS is a single-page app, so if you open a course page and *then* click into a lesson,
the URL changes without a reload — and a `@match` scoped to `/lms/lesson/*` would never have been
tested against it, so the script would never be injected. (Violentmonkey says as much: *"the script
didn't exist or didn't match the URL when the page loaded… use @match for the entire site and then
detect changes"*.) So the script matches `https://de.aipass.net/*` and decides for itself: the panel
mounts only on `/lms/lesson/*`, unmounts when you leave, and a run in progress stops if you navigate
out. Route changes are caught three ways — patched `history.pushState`/`replaceState` + `popstate`,
the Navigation API where the browser has it, and a 2 s poll as a backstop.

**Speed comes from the player's own rate menu.** Assigning `video.playbackRate` directly does not
stick — the player reverts it within a second. So the script reads the rates the player actually
offers out of its menu (`li.vjs-menu-item` labelled `2x`, `1.75x`, …) and *clicks* the fastest one
within your cap, which is what the player honours. **On this site the menu tops out at 2x**, so 2x is
the real ceiling no matter what Max speed says; `auto` simply lands on it. Reading the menu also
means it no longer wastes ten seconds probing 16x/8x/4x against a player that was never going to
allow them. If no menu is found it falls back to the video.js player object and then the raw element.
The rate guard **only ever raises** the rate: if the site or you pick something faster than it asked
for, it adopts the faster value instead of dragging it back down.

**It never seeks.** Clips on this site do not allow scrubbing, so the script only ever plays and
waits. It will not skip ahead, and it will not fake `currentTime`.

**It never answers a quiz.** On a choice page it stops before touching anything. That is also how it
recognises the end of a lesson, since the **ส่งคำตอบ** button only appears there.

**Resume after reload.** Clicking **ต่อไป** normally navigates client-side, so the run continues
uninterrupted. If a click does trigger a full page reload, in-memory state would be lost — so before
each navigation click the script stamps a token in GM storage, and on load it resumes only if that
token is under 60 seconds old. A cold page open you did yourself will never auto-start. Pressing
**Stop** clears the token immediately.

**The AI chat close button is a toggle.** The script only clicks it when the chat is genuinely open
(the chat `iframe` is present, not `aria-hidden`, and has real size), debounces for 800 ms, and backs
off for 30 s after three consecutive attempts so it can never sit in a click loop with the site.

**The read button's label is misspelled on the site** (`อ่านเเล้ว`, with a doubled leading vowel).
The script matches a normalized prefix, so it keeps working whether or not the site fixes it.

---

## Troubleshooting / FAQ

### The panel doesn't appear at all

Violentmonkey may not have injected the script. If you see *"The script didn't exist or didn't match
the URL when the page loaded"*, you are on an older build — v1.3.0+ matches the whole site
specifically to fix that. Reload the tab once after installing, and check the *Matches* line reads
`https://de.aipass.net/*`.

### Everything is incredibly slow — about one action per minute

**Your tab is in the background.** Browsers throttle timers in hidden tabs to roughly once per
minute, and this video player stops advancing entirely while hidden. The panel shows a warning and
the log records `tab_hidden`. There is no way around this from inside a userscript — **keep the tab
visible while it runs.**

### Video speed stays at 1x

Check the log for `player_api`. If `menuRates` is empty, the player exposed no rate menu on that page
and the script fell back to writing `playbackRate` directly, which this player reverts. If
`menuRates` lists rates but you still see `speed_rejected`, open an issue with that log entry.

### It stopped and says "video_stalled_twice"

The video made no progress for two 30-second windows while the tab was visible. Usually a buffering
or network problem. If the tab was hidden, update to v1.3.0+ — older builds counted that as a stall.

### It paused on "next_never_enabled"

The LMS did not unlock **ต่อไป** after the content finished. The script deliberately does not force a
disabled button. Try setting **Max speed** to `2` or `1` — a progress-tracking LMS may decline to
credit a fast view.

### Does it answer quizzes for me?

**No.** By design it stops and alerts you when it reaches a choice page, and never selects an answer
or presses submit.

### Does it skip ahead in videos?

**No.** It never seeks. It plays and waits for the genuine end.

### Does it send my data anywhere?

**No.** There are no network requests, no analytics and no credential handling. The log lives in your
own browser's userscript storage and only leaves it if you press Download.

---

## Verifying an install

Run these in order the first time — each one is a checkpoint, and the early ones do not click
anything.

1. `node --check aipass-auto-read.user.js` — exits clean.
2. Open the course list, then click into a lesson **without reloading**. The panel must appear
   bottom-left, above the site's own bottom bar, state `idle`, nothing clicked. Navigate back out —
   the panel must disappear.
3. Open the AI chat by hand. It should close within about a second, **once**, with a single
   `chat_closed` line in the log.
4. Still stopped, walk to a video step, a PDF step and the quiz — the panel's `type:` should read
   `video`, `pdf` and `quiz` respectively.
5. Press **Start** on a video step. Expect `play_ok` → `speed_set_via_menu` → `video_ended` →
   `next_enabled` → `next_clicked`.
6. Press **Start** on a PDF step. Watch the inner viewer reach the last page, then
   `mark_read_enabled` → `mark_read_clicked` → `next_clicked`.
7. Let it run into the quiz. The run must halt with no radio button touched and no submit clicked,
   plus banner, beep and notification.
8. Press **Download** — the JSON opens with the full run. Reload the page and download again: the
   earlier entries must still be there.
9. Press **Start** on a long video and then **Stop** mid-wait. State reaches `stopped` within about
   a second and no further clicks appear in the log.

---

## Limits

- Built against one specific AIPASS deployment. If the markup changes, the attribute selectors
  (`data-gtm="lesson_content_next-lesson_btn"`, `#quiz-submit-slot`, `data-lesson-chat-iframe`) are
  the first things to re-check.
- The video path is well exercised; **the PDF, image and quiz paths have had less real-world use.**
- A content type the detector cannot classify pauses the run and logs a DOM fingerprint rather than
  guessing — open an issue with that fingerprint and a handler can be added from real data.
- No automated test suite in the repo: the target requires a live login, so verification is the
  manual checklist above.

---

## Contributing

Issues and pull requests are welcome. The most useful bug report is an **exported JSON log** —
press **Download** in the panel and attach it. It contains no credentials.

---

<sub>**Keywords:** AIPASS userscript · AIPASS LMS auto read · aipass.net automation · Violentmonkey
userscript · Tampermonkey userscript · Greasemonkey · LMS automation · e-learning automation ·
auto next lesson · video speed userscript · video.js playback rate · PDF auto scroll · auto mark as
read · course automation · สคริปต์ AIPASS · ออโต้เรียนออนไลน์ · เรียนออนไลน์อัตโนมัติ</sub>
