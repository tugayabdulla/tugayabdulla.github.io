---
title: "Running browsers on AWS Lambda: what broke"
description: "I put 12 Python browser libraries on real Lambda. Notes on the crashes, timeouts, crash dumps and leftover processes I hit."
date: 2026-12-01
---

I've had Selenium running on Lambda in production for a while, and getting it there was mostly trial and error. Looking at GitHub issues, everyone else is doing the same thing: trying Chrome flags until one works.

So I set up [headless-on-lambda](https://github.com/tugayabdulla/headless-on-lambda). It has 17 setups for 12 libraries (Selenium, SeleniumBase, Playwright, Patchright, Camoufox, nodriver, zendriver, pydoll, crawl4ai, DrissionPage, botasaurus, undetected-chromedriver). Once a week CI deploys each one to a real Lambda function, calls it once cold and 5 times warm, and saves the timings. A full run costs less than a cent.

Here's what broke.

## Chrome crashes on the first page

The browser starts fine, then the connection drops as soon as it opens a page. Every call fails. The same image works in Docker and in the local Lambda emulator, which makes this one annoying.

It's Chrome's zygote process. On Lambda the renderers it forks crash. I tried the flags people usually suggest with zendriver, 3 calls each:

| Flags | Worked |
| --- | --- |
| none | 0/3 |
| `--disable-gpu` | 0/3 |
| `--no-zygote` | 3/3 |
| `--single-process` | 3/3 |

`--disable-gpu` is in pretty much every Lambda guide and does nothing here. `--no-zygote` fixes it.

## The first call times out

Lambda loads the image lazily, so right after a deploy Chrome's files aren't there yet. I saw Chrome take 26 seconds to start the first time (half a second when warm), and the first call of a full setup take up to 57 seconds.

The libraries don't wait that long. zendriver gives up after 2.5 seconds, nodriver after about 2.75, pydoll after 10, botasaurus after 15, DrissionPage after 30. nodriver and botasaurus don't let you change it. So you get "Failed to connect to browser" and it looks like your setup is broken.

I set the wait to 90 seconds everywhere. For nodriver I start Chrome myself and attach to it, and for botasaurus I replace the function that waits.

## Crash dumps fill up /tmp

This one took a while. `/tmp` is the only writable folder on Lambda, it's 512 MB, and it stays around between warm calls. Every time a Chrome process crashes it can write a core dump, and those were 80 to 320 MB each.

Turns out Chrome's helper processes crash every time the browser closes, even after the zygote fix. Most setups never see it because the dump goes to the working directory, which is `/var/task`, and that's read-only, so nothing gets written.

SeleniumBase wants to create a `downloaded_files` folder in the working directory, so I had to `chdir` to `/tmp` for it. Then the dumps started landing in `/tmp`: 863 MB after the first call, 2.4 GB after the fifth. An earlier run had a warm call fail with "Unable to receive message from renderer" and memory going up on every call, which is how I started looking.

Fix is turning off core dumps before starting the browser:

```python
import resource
resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
```

## Chrome keeps running after quit()

undetected-chromedriver starts Chrome as a separate process, and `quit()` just sends it SIGTERM and returns. Lambda freezes everything as soon as the handler returns, so sometimes Chrome never finishes closing. By the fifth warm call there was 1.2 GB of leftover Chrome on a 2 GB function.

My first fix killed Chrome's process group, and the next run still had 6 helpers (871 MB) left over, because they weren't in that group. What finally worked was waiting a few seconds for Chrome to exit, then killing anything still running from Chrome's folder. Nothing else runs in the function, so that's fine.

## Smaller things

- Lambda doesn't set `HOME`. Chrome doesn't care, but Firefox and Playwright's Node driver crash on start. `HOME=/tmp` fixes it.
- There's no `/dev/shm`, so `multiprocessing.Lock` fails. undetected-chromedriver creates one when you import it, so the import itself fails.
- SeleniumBase writes into its own package folder, which is read-only. With Firefox it also ignores the Firefox you give it and downloads another one on every cold start.

If you just want something that works: container image, `--no-zygote`, wait at least 90 seconds for the browser on the first call, `HOME=/tmp`, core dumps off. And check what's left running after a few warm calls, because the local emulator won't show you.

The setups and all the numbers are in the [repo](https://github.com/tugayabdulla/headless-on-lambda). [WHY.md](https://github.com/tugayabdulla/headless-on-lambda/blob/main/WHY.md) goes into more detail.
