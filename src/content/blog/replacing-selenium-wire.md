---
title: "selenium-wire is archived, so I wrote a replacement"
description: "selenium-wire still gets 600k downloads a month and breaks on new Python. Notes on rebuilding it on Chrome's DevTools protocol, and the Chrome quirks I hit."
date: 2026-12-02
---

[selenium-wire](https://github.com/wkeeling/selenium-wire) lets you see what a Selenium browser sends and receives: `driver.requests`, response bodies, interceptors, proxies with a username and password. It was archived in January 2024. It still gets around 600,000 downloads a month.

If you install it today on a recent setup, you get this:

```
ModuleNotFoundError: No module named 'blinker._saferef'
```

The usual fix is pinning `blinker<1.8`. That works until the next thing breaks, and nobody is going to fix the next thing.

So I wrote [selenium-netwire](https://github.com/tugayabdulla/selenium-netwire). Same API, you change one import:

```diff
- from seleniumwire import webdriver
+ from netwire import webdriver
```

`seleniumwire_options`, `driver.requests`, `wait_for_request`, interceptors, `request.abort()`, `create_response`, HAR: all the same.

## Why not just fix selenium-wire

selenium-wire runs a proxy inside your Python process and sends all browser traffic through it. To read HTTPS it decrypts everything with its own certificate. That one design choice is behind most of its problems:

- It bundles its own copy of mitmproxy, along with mitmproxy's dependencies. That's where `blinker` comes from.
- Every request goes through Python, so pages load slower.
- The proxy opens its own TLS connections to the site. The site sees Python's TLS fingerprint, not Chrome's. Anti-bot systems check that, so scraping with selenium-wire gets you blocked more.

Chrome already reports every request over its DevTools protocol, and it can pause, change or answer requests there too. netwire connects to that. Chrome makes all the connections itself, so there's no certificate, and the site sees the same browser it would see without netwire.

## Why not Selenium's own network API

Selenium 4 has `driver.network` over WebDriver BiDi, so the obvious question is why not use that. Capturing works. Changing requests doesn't mix with normal Selenium yet: once you add a request handler, `driver.get()` hangs in Chrome, because ChromeDriver doesn't process "continue this request" while a `get()` is running ([selenium#17373](https://github.com/SeleniumHQ/selenium/issues/17373), [selenium#18116](https://github.com/SeleniumHQ/selenium/issues/18116)). netwire talks to Chrome's DevTools socket directly, so it doesn't go through ChromeDriver and doesn't hit that.

## Proxies with a login

This is the reason a lot of people used selenium-wire. Chrome has no flag for a proxy username and password.

For HTTP proxies netwire answers Chrome's login prompt over DevTools. Chrome asks, netwire gives the credentials, nothing else changes.

SOCKS is harder because Chrome doesn't support SOCKS with a login at all. For that netwire starts a small local SOCKS server without a login and points Chrome at it, and that server connects through your real proxy with the credentials. It only passes bytes through, it doesn't decrypt anything. The same relay is what lets you switch proxies in the middle of a session with `driver.proxy = {...}`.

## Chrome quirks I hit

I ported selenium-wire's own end-to-end tests and ran them against netwire. They found two bugs on the first run, and both came from Chrome doing something I didn't expect.

**Duplicate headers.** If an interceptor sends the same header twice, Chrome keeps only the last one. netwire now joins them with commas, which is what HTTP says they mean anyway.

**Content-Length.** If an interceptor sets `Content-Length` and you pass it back to Chrome, the request just hangs. No error. Chrome calculates it itself, so netwire now leaves it out.

Then I ran a long session: one browser, 300 pages, about 30,000 requests. Every response was correct and speed stayed flat, but one number kept going up: requests netwire thought were still loading. One per page.

It was `/favicon.ico`. Chrome loads it, gets the response, and never sends the "finished loading" event for it. And when the next page starts, Chrome cancels the pending favicon request without telling anyone. A scraper running for days would slowly fill up with them. netwire now treats a request as done a few seconds after its response arrives, and drops ones that never got a response after two minutes.

Smaller ones:

- Chrome upgrades `http://` to `https://` on its own now. If you're testing a plain HTTP site, you need `--disable-features=HttpsUpgrades`.
- Chrome drops a `Referer` header that isn't a URL, even if your interceptor sets it.
- When Chrome blocks a request, `request.error` used to just say "failed". Now it says why, like `mixed-content` when a page loads a script over HTTP.

## Testing on real proxies

Local tests use a fake proxy, which proves very little. So I ran 14 cases through a real residential proxy: HTTP, HTTPS and SOCKS5 with login, the relay, sticky sessions, switching mid-session, interceptors on top of a proxy, a wrong password (fails in about 5 seconds and doesn't leak your IP), websockets over SOCKS. All of them pass.

On page load time, plain Selenium and netwire capture are the same (0.25 vs 0.26 seconds median). Through the proxy pages take about a second longer, but that's the proxy.

## What it doesn't do

- Chrome, Edge and Firefox. Firefox has a few limits (a response interceptor can't touch the body, and websocket messages aren't captured), listed in the [README](https://github.com/tugayabdulla/selenium-netwire#firefox).
- No Selenium Grid or remote drivers yet.
- I've only tested it on Linux.

```bash
pip install selenium-netwire
```

If you're on selenium-wire, try swapping the import, and if something breaks, [open an issue](https://github.com/tugayabdulla/selenium-netwire/issues).
