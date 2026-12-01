---
title: "What broke when I ran 17 browser setups on AWS Lambda"
description: "Selenium, Playwright, Camoufox, nodriver and eight more libraries on real Lambda: the renderer crash, the timeouts, the crash dumps and the leaks, measured."
date: 2026-12-01
---

Running a headless browser on AWS Lambda is one of those things that works on your machine, works in Docker, and then fails on Lambda with an error that tells you nothing. The GitHub issues about it are full of people trying random Chrome flags until something sticks.

So I built [headless-on-lambda](https://github.com/tugayabdulla/headless-on-lambda): 17 recipes for 12 Python libraries (Selenium, SeleniumBase, Playwright, Patchright, Camoufox, nodriver, zendriver, pydoll, crawl4ai, DrissionPage, botasaurus and undetected-chromedriver) across Chrome, Chromium, Firefox and WebKit. Every week, CI deploys each one to a real Lambda function, calls it once cold and five times warm, and records the times, the peak memory and what each call leaves behind. A full run costs well under a cent.

These are the things that broke, and why.

## 1. Chrome's renderers crash, but only on Lambda

The browser starts, then the connection drops on the first page. Every call fails, cold or warm. The same image works fine in Docker and in the local Lambda emulator.

Chrome normally starts a "zygote" process that forks a renderer for each page. On Lambda those renderers crash. I tested the usual flags with zendriver, three calls each:

| Extra Chrome flags | Result |
| --- | --- |
| none | 0/3 |
| `--disable-gpu` | 0/3 |
| `--no-zygote` | 3/3 |
| `--single-process` | 3/3 |

`--disable-gpu`, which every Lambda guide recommends, does nothing here. `--no-zygote` is the fix.

## 2. The first call is slow, and the libraries give up first

Lambda loads a container image's files on demand. The first time Chrome starts after a deploy, its files are still being fetched: I measured 26 seconds for Chrome alone to start, against half a second once warm, and first calls up to 57 seconds for a full recipe.

Most libraries wait far less than that for the browser:

| Library | Default wait for the browser |
| --- | --- |
| zendriver | 2.5 s |
| nodriver | about 2.75 s, not configurable |
| pydoll | 10 s |
| botasaurus | 15 s, not configurable |
| DrissionPage | 30 s |

So the first call after a deploy fails with "Failed to connect to browser", and it looks like a broken setup when it's really a timeout. The recipes wait up to 90 seconds. For the two libraries that don't let you change it, the recipe starts Chrome itself and attaches, or replaces the waiting function.

## 3. Crash dumps fill /tmp

`/tmp` is the only writable place on Lambda, it's 512 MB by default, and it survives between warm calls. Each Chrome crash writes a core dump of 80 to 320 MB.

The surprising part is that Chrome's helper processes still crash every time the browser shuts down, even with everything above fixed. Most setups never notice, because a core dump goes into the crashing process's working directory, which on Lambda is `/var/task`, and that's read-only. The dump just isn't written.

SeleniumBase is different: it insists on creating a `downloaded_files` folder in the working directory, so its recipe has to move to `/tmp`. Chrome's crash dumps followed. After the first call there were 863 MB of `core.chrome.N` files in `/tmp`, and 2.4 GB by the fifth warm call. An earlier run of the same recipe had a warm call fail with "Unable to receive message from renderer" while its memory use grew on every call. One line fixes it, and Chrome inherits it:

```python
import resource
resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
```

## 4. quit() doesn't always mean quit

undetected-chromedriver starts Chrome as a detached process, and its `quit()` sends Chrome a SIGTERM and returns straight away. Lambda freezes the environment the moment the handler returns, so Chrome doesn't always finish shutting down. By the fifth warm call, leftover Chrome processes held 1.2 GB of the function's 2 GB.

Killing Chrome's process group wasn't enough either: in the next run, six helpers holding 871 MB had escaped it. What worked was waiting up to five seconds for Chrome to exit, then killing every process still running from Chrome's directory. On Lambda the function runs nothing else, so that's safe.

## 5. Smaller things

- **No `HOME`.** Lambda leaves it unset. Chrome doesn't care, but Firefox and Playwright's Node.js driver exit on start. Set it to `/tmp`.
- **No `/dev/shm`.** Python's `multiprocessing.Lock` needs it, and undetected-chromedriver creates one as soon as it's imported, so the import itself fails.
- **Read-only files.** SeleniumBase's UC Mode patches its driver inside its own package folder, and SeleniumBase with Firefox ignores the Firefox you point it at and downloads another one on every cold start.

## What I'd tell someone starting out

Use a container image, add `--no-zygote`, wait at least 90 seconds for the browser on the first call, set `HOME=/tmp`, and turn off core dumps. Then measure what your function leaves behind after a few warm calls, because the leaks only show up there, and they don't show up in the local emulator at all.

All 17 recipes, the measurements and the details are in the [repo](https://github.com/tugayabdulla/headless-on-lambda), and [WHY.md](https://github.com/tugayabdulla/headless-on-lambda/blob/main/WHY.md) has every failure with its fix.
