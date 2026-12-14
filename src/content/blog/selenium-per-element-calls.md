---
title: "Why reading 500 links in Selenium takes 4 seconds"
description: "Every element call is a round trip to the browser. Measured on 500 links: 4.4 s with get_attribute, 12 ms with one execute_script."
date: 2026-12-14
---

A common Selenium pattern:

```python
links = driver.find_elements(By.CSS_SELECTOR, "a")
hrefs = [a.get_attribute("href") for a in links]
```

On a page with 500 links this took 4.4 seconds on my laptop (Selenium 4.55, headless Chrome 158).

## Where the time goes

Each `get_attribute` call is one HTTP request from Python to ChromeDriver, and ChromeDriver then talks to Chrome. 500 elements means 500 round trips.

`get_attribute` is also heavier than it looks. To behave like the old Selenium 2 method, it sends a 5 KB JavaScript function to the browser on every call and runs it there. `.text` is a separate command that works out the visible text of the element, which is slower still.

The same 500 links, read five ways:

| Code | Time |
|---|---|
| `get_attribute("href")` in a loop | 4,369 ms |
| `get_dom_attribute("href")` in a loop | 3,822 ms |
| `.text` in a loop | 5,460 ms |
| one `execute_script` call | 12 ms |
| `page_source` parsed with lxml | 7 ms |

## Read everything in one call

```python
rows = driver.execute_script("""
    return Array.from(document.querySelectorAll('a'), a => [a.href, a.innerText]);
""")
```

One request, and the browser does the loop. `a.href` gives the absolute URL, like `get_attribute("href")`. `a.getAttribute('href')` gives the value as written in the HTML, like `get_dom_attribute`. `innerText` is close to `.text`. `textContent` is faster but includes hidden text.

## Or parse the HTML yourself

```python
from lxml import html
tree = html.fromstring(driver.page_source)
hrefs = tree.xpath("//a/@href")
```

`page_source` is the current DOM, after JavaScript has run, so this sees the same links. It doesn't include iframes or shadow DOM.

## When the loop is fine

Clicking, typing and reading a handful of elements. The cost is per call, so it only shows up when you read many elements one by one, which is most scraping.
