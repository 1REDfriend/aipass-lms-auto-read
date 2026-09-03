# THAI AI PASS LMS Auto Violentmonkey / Tampermonkey Userscript

[![Userscript](https://img.shields.io/badge/userscript-v1.4.0-brightgreen)](aipass-auto-read.user.js)
[![Violentmonkey](https://img.shields.io/badge/Violentmonkey-supported-blue)](https://violentmonkey.github.io/)
[![Tampermonkey](https://img.shields.io/badge/Tampermonkey-supported-blue)](https://www.tampermonkey.net/)
[![No dependencies](https://img.shields.io/badge/dependencies-none-lightgrey)](aipass-auto-read.user.js)
[![Vanilla JS](https://img.shields.io/badge/vanilla-JS-yellow)](aipass-auto-read.user.js)

A userscript that clicks through AI PASS LMS lessons for you. It plays each video at the fastest rate
the player will actually accept, scrolls PDF viewers and image pages to the bottom, presses *mark as
read*, and moves on. On a quiz it will tick the options from an answer key you paste in, then stop so
you can look at what it did.

It does not work out answers. It replays a list of numbers you gave it, and the submit button is
always your click.

Built for `https://de.aipass.net/lms/lesson/*`. One file, no build step, no dependencies, no network
calls: [`aipass-auto-read.user.js`](aipass-auto-read.user.js).

> **สคริปต์ auto read สำหรับ AIPASS LMS** — เล่นวิดีโอด้วยความเร็วสูงสุดที่ระบบยอมให้ เลื่อน PDF
> จนสุด กด "ทำเครื่องหมายว่าอ่านแล้ว" แล้วไปบทเรียนถัดไปอัตโนมัติ ถ้าเจอแบบทดสอบ วางเฉลยแบบ
> `2,4,1,3,...` แล้วให้สคริปต์เลือกตามให้ได้ เลือกเสร็จแล้วหยุดรอ ให้คุณตรวจและกดส่งเอง
> ไม่คิดคำตอบให้ ไม่กดส่งให้ ไม่ข้ามเนื้อหา

<img width="327" height="554" alt="image" src="https://github.com/user-attachments/assets/d0fef292-0544-48f3-a745-762ec231ddbb" />

---

## Contents

- [What it does](#what-it-does)
- [Install](#install)
- [The control panel](#the-control-panel)
- [The answer key](#the-answer-key)
- [Logging](#logging)
- [Tuning](#tuning)
- [How it works](#how-it-works)
- [Troubleshooting / FAQ](#troubleshooting--faq)
- [Verifying an install](#verifying-an-install)
- [Limits](#limits)

---

## What it does

Videos get played at whatever rate the player's own menu offers, picked by clicking that menu rather
than by assigning `playbackRate` and hoping. PDF and image pages get scrolled to the last page, then
*mark as read*, then next. Quizzes get filled from your key and then left alone. The AI chat panel
gets closed every time the site pops it open, which over a long session is more often than you would
think.

Everything it does goes into a JSON log that survives reloads, so when something breaks you have the
sequence of events instead of a vague memory of it.

Two things it will not do, both deliberate: it never seeks inside a video, because clips on this site
disallow scrubbing and a seek risks invalidating the view, and it never presses submit.

It also survives the LMS's client-side navigation. Clicking into a lesson from the course list does
not reload the page, and getting that wrong is what broke the first version entirely.

---

## Install

1. Install [Violentmonkey](https://violentmonkey.github.io/) (or
   [Tampermonkey](https://www.tampermonkey.net/)) in your browser.
2. Open the dashboard, then **+**, then **New script**.
3. Delete the template, paste the whole of
   [`aipass-auto-read.user.js`](aipass-auto-read.user.js), and save.
4. Check that the script's *Matches* line reads `https://de.aipass.net/*` with no metadata warnings.
5. Open any lesson page. A dark panel appears bottom-left.

Tampermonkey works too. The script only uses standard `GM_*` APIs (`GM_setValue`, `GM_getValue`,
`GM_deleteValue`, `GM_setClipboard`, `GM_notification`) and falls back to `localStorage` if none of
them are granted.

---

## The control panel

```
AIPASS Auto-Read                     [-]
 [idle]  type: video   step 0
 Press Start to begin.
 [ Start ] [ Stop ] [ Skip step ]
 Max speed [auto (fastest) v]  [x] mute video
 ── Answer key ──────────  [ Capture ]
 [ 2,4,1,3,5,2,1,4,3,2,5,1,3,4,2,1,… ]
 55 answers, page has 55 questions. Ready.
 [ Fill answers ] [ Clear key ]
 ────────────── log ──────────────
 [ Copy log ] [ Download ] [ Clear ]
```

**Start** begins the run. It never starts by itself on a cold page load, so opening a lesson just to
read it is safe.

**Stop** is cooperative and lands within about a second, even in the middle of a 90-second wait.

**Skip step** clicks **ต่อไป** once, if it is currently clickable. Use it to get past whatever the
script paused on.

**Max speed** caps the video rate. `auto` takes the fastest the player's menu offers, which on this
site is 2x. Lower it if you suspect the LMS is not crediting fast views.

**mute video** is on by default, and you probably want to leave it that way. Muting is what lets the
script start playback without the browser's autoplay policy blocking it.

The answer-key controls have [their own section](#the-answer-key). **[-]** collapses the panel. Speed,
mute and collapsed state are remembered between sessions.

### Panel states

| State | Meaning |
|---|---|
| `idle` | Loaded, nothing running. |
| `running` | Working through a step. |
| `paused` | Something went wrong or was unclear. See the banner and log; you continue from here. |
| `needs-you` | A quiz was reached. Answers may have been filled in, but checking them and submitting is yours. |
| `stopped` | Stopped by you, or the step limit was hit. |

### What it does per content type

| Step type | Behaviour |
|---|---|
| **Video** | Plays it, sets the fastest rate the player's menu offers, waits for the real end (never seeks), waits for **ต่อไป** to become enabled, clicks it. |
| **PDF viewer** | Scrolls the *inner* viewer container to the last page, waits for **ทำเครื่องหมายว่าอ่านเเล้ว** to enable, clicks it, then clicks **ต่อไป**. |
| **Image / text page** | Same as PDF, but scrolls the page's own scroll container. |
| **Quiz (choice)** | Ticks the options from the saved answer key if there is a valid one, then stops. Never works out an answer itself, never submits. Banner, beep, desktop notification. |
| **AI chat** | Whenever the chat panel opens by itself, it is closed once. This happens in any state, even while the run is stopped. |

---

## The answer key

A quiz is the one place the script cannot work out what to do on its own, so it replays a list you
give it. One number per question, counting options from the top of that question:

```
2,4,1,3,5,2,1,4,3,2,5,1,3,4,2,1,5,3,2,4,1,2,3,5,4,1,3,2,4,5,2,1,4,3,1,5,2,3,4,1,3,2,5,4,2,1,3,4,5,2,1,3,2,4,5
```

Made-up numbers, but that is the shape: 55 of them for a 55-question quiz. `3` means the
third option, `1` means the first. Commas, spaces and newlines all work as separators.

### Getting a key

Don't type one by hand. Answer the quiz once yourself, or open a completed attempt, and press
**Capture**. The script reads the current selection off the page and writes the key into the box in
exactly the format above.

Questions with nothing selected come back as `0`, and the panel names them, so a half-finished
capture can't be replayed by accident.

### Filling

Press **Fill answers**. It scrolls to each question, clicks the option your key names, and checks the
button actually flipped to *checked* before moving on, retrying once if it didn't. Questions already
sitting on the right option get skipped rather than clicked again.

This works whether or not a run is going. During a run, hitting a quiz that has a valid key saved
fills it automatically. Either way the script then lands in `needs-you` and stops. It does not press
ส่งคำตอบ. A graded submission can't be taken back, so that click stays yours, and there's no setting
to change it. **Stop** interrupts a fill mid-way like any other wait.

### Validation is strict on purpose

If the key doesn't fit the page, nothing at all gets selected. No partial fills. A key that is off by
one question would answer everything after that point with the previous question's answer, and you
would probably not notice until the score came back.

So the panel tells you exactly what is wrong instead:

| What it says | What happened |
|---|---|
| `got 110 numbers, this page has 55 questions - looks like the same list was pasted 2 times; keep only the first 55` | The classic copy-paste doubling. |
| `answer #55 is 13 but question 55 has only 5 options` | A missing comma glued two numbers together. |
| `entry #12 is "x", which is not a number` | Something non-numeric in the list. |
| `answer #7 is 0 - question 7 has no choice recorded` | Captured from an attempt where question 7 was blank. |

Those first two aren't hypothetical. They're the two things wrong with the very first key this
feature was built against, in a single paste.

### Storage and safety rails

Keys are stored per lesson, so every quiz keeps its own and a key can never land on the wrong one.
Come back to a quiz later and its key is already in the box.

A captured key also records a fingerprint of the questions. If the quiz has changed since, reordered
or reworded, the script refuses to fill and says so, because positional numbers would line up against
the wrong questions. Press **Fill answers** twice within 10 seconds to override that.

One thing no amount of validation covers: nothing here checks whether the answers are *right*. The
script replays what it is given. A wrong key produces a confidently wrong attempt, all 55 questions
of it. That's the main reason it stops before submitting.

---

## Logging

Every action is logged with a timestamp, lesson id, step number and content type. The log is a ring
buffer of the last 2000 entries in GM storage, so it survives page reloads and browser restarts, not
just the current page.

- **Copy log** puts the full JSON on the clipboard.
- **Download** saves it as `aipass-auto-read-<timestamp>.json`.
- **Clear** wipes the stored buffer, after asking.

Actions worth looking for when something goes wrong:

| Log action | Meaning |
|---|---|
| `lesson_page_entered` / `lesson_page_left` | The panel mounted / unmounted as you moved in and out of a lesson route. |
| `player_api` | What the script found to control speed with. `menuRates` lists the rates the player's menu offers. |
| `speed_set_via_menu` | The rate was set by clicking the player's own menu item. This is the path that works. |
| `speed_set_direct` | No menu was found; the rate was written onto the element instead. |
| `tab_hidden` / `tab_visible` | You switched away from / back to the tab. Runs crawl while hidden, see the FAQ. |
| `speed_locked` | The rate the player accepted for this video. |
| `speed_rejected` / `speed_reset_by_site` | The player refused or reverted a rate; the script stepped down. |
| `speed_adopted_higher` | The site or you set a *faster* rate than the script asked for, so it took the faster one. |
| `speed_stuck_at_1x` | The player refused every faster rate. The lesson runs in real time. |
| `video_stalled` | Playback stopped advancing for 30 s while visible. Twice in a row aborts the step. |
| `next_never_enabled` | The video or PDF finished but the LMS did not unlock **ต่อไป**. |
| `mark_read_never_enabled` | Scrolled to the bottom twice and the read button stayed disabled. |
| `scroll_tick_cap_reached` | A very long document hit the 400-tick scroll cap. |
| `unknown_content` | The detector could not classify the step. The fingerprint is in `detail`. |
| `watchdog_timeout` | No progress at all for 120 s. |
| `chat_close_backing_off` | Three close attempts in a row did not stick; it waits 30 s and tries again. |
| `answers_captured` | A key was read off the page. `unanswered` counts the blanks. |
| `answers_invalid` | The key did not fit the page, so nothing was clicked. The reason is in `detail`. |
| `answers_signature_mismatch` | The questions changed since this key was captured; the fill was refused. |
| `answers_fill_start` / `answers_filled` | A fill began / finished. The summary carries `set`, `skipped` and `failed`. |
| `answer_set` / `answer_already_set` | One question was ticked / was already on the right option. |
| `answer_failed` | The option would not take after a retry. The question number is in `detail`. |
| `answers_fill_aborted` | You pressed **Stop** during a fill. |

---

## Tuning

All knobs live in the `CONFIG` object at the top of the script.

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
| `ANSWER_CLICK_JITTER_MIN/MAX` | `120` / `350` ms | Delay between quiz answers. At the normal jitter a 55-question quiz would take about 45 seconds. |
| `ANSWER_VERIFY_MS` | `1500` | How long to wait for a clicked option to actually read as checked. |
| `ANSWER_RETRIES` | `1` | Extra attempts per question before it is reported as failed. |
| `RESUME_WINDOW_MS` | `60000` | See "Resume after reload". |

---

## How it works

### It loads on the whole site, not just lesson URLs

Violentmonkey checks `@match` exactly once, at page load. AIPASS is a single-page app, so if you open
a course page and *then* click into a lesson, the URL changes without a reload. A `@match` scoped to
`/lms/lesson/*` would never have been tested against that URL, and the script would never be
injected. Violentmonkey says as much when it happens: *"the script didn't exist or didn't match the
URL when the page loaded… use @match for the entire site and then detect changes"*.

So the script matches `https://de.aipass.net/*` and decides for itself. The panel mounts only on
`/lms/lesson/*`, unmounts when you leave, and a run in progress stops if you navigate out. Route
changes get caught three ways: patched `history.pushState`/`replaceState` plus `popstate`, the
Navigation API where the browser has it, and a 2-second poll as a backstop.

### Speed comes from the player's own rate menu

Assigning `video.playbackRate` directly doesn't stick. The player reverts it within a second. So the
script reads the rates the player actually offers out of its menu (`li.vjs-menu-item` labelled `2x`,
`1.75x`, and so on) and clicks the fastest one within your cap, which is what the player honours.

On this site the menu tops out at 2x. That's the real ceiling regardless of what Max speed says, and
`auto` simply lands on it. Reading the menu also stopped it wasting ten seconds per video probing
16x, 8x and 4x against a player that was never going to allow any of them.

If no menu turns up it falls back to the video.js player object, then to the raw element. The rate
guard only ever raises the rate: if the site or you pick something faster than it asked for, it
adopts the faster value rather than dragging it back down.

### It never seeks, and it never submits

Clips here don't allow scrubbing, so the script only plays and waits. It will not skip ahead and it
will not fake `currentTime`.

On a quiz it will tick options, but only the ones your own key names, and it always stops before
**ส่งคำตอบ**. That button appearing is also how it recognises the end of a lesson, since it exists
nowhere else.

### Resume after reload

Clicking **ต่อไป** normally navigates client-side and the run continues uninterrupted. If a click does
trigger a full page reload, in-memory state would be lost, so before each navigation click the script
stamps a token in GM storage, and on load it resumes only if that token is under 60 seconds old. A
cold page open you did yourself never auto-starts. Pressing **Stop** clears the token immediately.

### Two site quirks worth knowing

The AI chat close button is a toggle, so clicking it blindly would *open* the chat. The script only
clicks when the chat is genuinely open: the `iframe` present, not `aria-hidden`, and with real size.
It debounces for 800 ms and backs off for 30 s after three consecutive attempts, so it can never sit
in a click loop with the site.

And the read button's label is misspelled on the site itself: `อ่านเเล้ว`, with a doubled leading
vowel. The script matches a normalized prefix, so it keeps working whether or not that ever gets
fixed.

---

## Troubleshooting / FAQ

### The panel doesn't appear at all

Violentmonkey probably didn't inject the script. If you saw *"The script didn't exist or didn't match
the URL when the page loaded"*, you're on an older build; v1.3.0+ matches the whole site specifically
to fix that. Reload the tab once after installing, and check the *Matches* line reads
`https://de.aipass.net/*`.

### Everything is incredibly slow, about one action per minute

Your tab is in the background. Browsers throttle timers in hidden tabs to roughly once per minute,
and this video player stops advancing entirely while hidden. The panel shows a warning and the log
records `tab_hidden`. There's no way around this from inside a userscript, so keep the tab visible
while it runs.

### Video speed stays at 1x

Check the log for `player_api`. If `menuRates` is empty, the player exposed no rate menu on that page
and the script fell back to writing `playbackRate` directly, which this player reverts. If
`menuRates` lists rates and you still see `speed_rejected`, open an issue with that log entry.

### It stopped and says "video_stalled_twice"

The video made no progress across two 30-second windows while the tab was visible. Usually buffering
or a network problem. If the tab was hidden, update to v1.3.0+; older builds counted that as a stall.

### It paused on "next_never_enabled"

The LMS didn't unlock **ต่อไป** after the content finished. The script won't force a disabled button.
Try setting **Max speed** to `2` or `1`, since a progress-tracking LMS may decline to credit a fast
view.

### Does it answer quizzes for me?

It has no idea what the right answer is. What it can do is tick the options from a key you paste in
yourself, and it always stops before submitting so you can check the result. With no key saved it
does what it always did: stops and alerts you.

### I pasted my key and it says "got 110 numbers"

The list got duplicated on its way into the clipboard. Very common paste accident. Keep only the
first 55 numbers, or press **Capture** and regenerate the key from the page instead of pasting.

### It filled the answers but didn't submit

Deliberate, and not configurable. A graded submission can't be undone, so the last click is yours.

### Does it skip ahead in videos?

No. It never seeks. It plays and waits for the genuine end.

### Does it send my data anywhere?

No. There are no network requests, no analytics and no credential handling. The log lives in your own
browser's userscript storage and only leaves it if you press Download.

---

## Verifying an install

Run these in order the first time. Each one is a checkpoint, and the early ones don't click anything.

1. `node --check aipass-auto-read.user.js` exits clean.
2. Open the course list, then click into a lesson *without reloading*. The panel must appear
   bottom-left, above the site's own bottom bar, state `idle`, nothing clicked. Navigate back out and
   the panel must disappear.
3. Open the AI chat by hand. It should close within about a second, once, with a single
   `chat_closed` line in the log.
4. Still stopped, walk to a video step, a PDF step and the quiz. The panel's `type:` should read
   `video`, `pdf` and `quiz` respectively.
5. Press **Start** on a video step. Expect `play_ok` → `speed_set_via_menu` → `video_ended` →
   `next_enabled` → `next_clicked`.
6. Press **Start** on a PDF step. Watch the inner viewer reach the last page, then
   `mark_read_enabled` → `mark_read_clicked` → `next_clicked`.
7. On the quiz, before running anything: paste a key and confirm the panel reads
   `N answers, page has N questions. Ready.` Then paste it twice over and confirm it refuses and
   clicks nothing. Press **Fill answers** and every question should tick, the state should reach
   `needs-you`, and ส่งคำตอบ should be untouched. Reload and confirm the key is still in the box.
8. Let a run reach the quiz. It must fill from the saved key, or halt untouched if there isn't one,
   then stop with banner, beep and notification. It must never submit.
9. Press **Download**. The JSON opens with the full run. Reload the page and download again: the
   earlier entries must still be there.
10. Press **Start** on a long video, then **Stop** mid-wait. State reaches `stopped` within about a
    second and no further clicks appear in the log.

---

## Limits

Built against one specific AIPASS deployment. If the markup changes, the attribute selectors
(`data-gtm="lesson_content_next-lesson_btn"`, `#quiz-submit-slot`, `data-lesson-chat-iframe`) are the
first things to re-check.

The video path is the well-exercised one. The PDF, image and quiz paths have had a lot less
real-world use, and the answer-key feature in particular has been verified against a scripted copy of
the quiz markup rather than the live site.

Answer keys are positional. If the LMS ever shuffles the options *within* a question between
attempts, a key will quietly point at the wrong choices, and the fingerprint check can't see that
kind of shuffle. Nothing suggests it does this, but it's the failure mode to watch for.

A content type the detector can't classify pauses the run and logs a DOM fingerprint rather than
guessing. Open an issue with that fingerprint and a handler can be added from real data.

There's no automated test suite in the repo. The target needs a live login, so verification is the
manual checklist above.

---

## Contributing

Issues and pull requests are welcome. The most useful bug report is an exported JSON log: press
**Download** in the panel and attach it. It contains no credentials.

---

<sub>**Keywords:** AI PASS userscript · AI PASS LMS auto read · aipass.net automation · Violentmonkey
userscript · Tampermonkey userscript · Greasemonkey · LMS automation · e-learning automation ·
auto next lesson · quiz answer key userscript · video speed userscript · video.js playback rate ·
PDF auto scroll · auto mark as read · course automation · สคริปต์ AIPASS · ออโต้เรียนออนไลน์ ·
เรียนออนไลน์อัตโนมัติ</sub>
