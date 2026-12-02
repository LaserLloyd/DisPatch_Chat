# Web search

Bots that talk to an AI service directly can look things up on the web. The built-in
**web search** and **news search** lookups run on the DisPatch computer: the bot asks a
question, DisPatch sends the query to one search provider, and the bot gets back a short
numbered list of titles, links and snippets. A bot gets these lookups only when the install
switch for lookups is on, the bot lists them, and the person it is talking to may use lookups.

You pick the provider in **Settings, AI & Connections, Web search**.

## The five choices

| Provider | What it needs | Who can set it up |
|---|---|---|
| DuckDuckGo | Nothing. It is the default. | Nothing to set up |
| DeepSeek | The API key of your DeepSeek connection (the DeepSeek box on the same page) | Any Admin |
| SearXNG | The address of your own SearXNG server, for example `http://127.0.0.1:8888` | The Owner only |
| Brave Search | A Brave Search API key | Any Admin |
| Tavily | A Tavily API key | Any Admin |

Choosing which provider is used is open to any Admin. The SearXNG address is the Owner's
alone, because it names a server the DisPatch computer will contact for every search.

Keys are write-only: once saved, DisPatch never shows them again (Settings only says whether
one is saved). A key is sent only to its own provider, in the header that provider documents,
and never follows a redirect to another server.

Each provider publishes its own prices and free allowances, and they change. Check them on the
provider's own pages before you sign up:
[Brave Search API](https://brave.com/search/api/),
[Tavily](https://docs.tavily.com/documentation/api-credits),
[DeepSeek](https://api-docs.deepseek.com/guides/search).
SearXNG and DuckDuckGo cost nothing to use.

### Test

Each provider row has a **Test** button. It sends one harmless search ("weather today") to that
provider only and tells you whether it answered and how many results came back. It never shows
the results themselves, and it does not fall back to DuckDuckGo, so a failure is reported as a
failure. Each provider can be tested once every 10 seconds, because a test is a real search
that a keyed provider may bill. The last outcome of each provider (worked or not, when, and a plain message) is kept
in memory until DisPatch restarts.

## If the chosen provider is not ready, or fails

The search still happens: DisPatch asks DuckDuckGo instead, and the result starts with a note
that says why, for example:

> (Brave Search is not set up: No Brave Search API key is saved. These results are from DuckDuckGo.)

> (Tavily search failed: Tavily is having trouble (HTTP 500); try again shortly. These results are from DuckDuckGo.)

Such a fallback result is not kept in the short search cache, so the next search tries your
chosen provider again. When the chosen provider works but finds nothing, the answer is
"No results found." and DuckDuckGo is not asked.

## Using your own SearXNG server

[SearXNG](https://docs.searxng.org/) is a free metasearch engine you run yourself. DisPatch
asks it for results with `GET <address>/search?q=<query>&format=json` (news searches add
`categories=news`) and reads only the title, link, snippet and date of each result.

SearXNG answers with web pages only until JSON output is switched on. In the SearXNG
`settings.yml`, add `json` to the `formats` list of the `search` section, then restart SearXNG:

```yaml
search:
  formats:
    - html
    - json
```

Without it SearXNG answers 403 and DisPatch says "JSON output is switched off on that SearXNG
server." (SearXNG's [search API page](https://docs.searxng.org/dev/search_api.html) documents
the 403; its [settings page](https://docs.searxng.org/admin/settings/settings_search.html)
documents the `formats` list.) If the server's rate limiter is on, allow the DisPatch computer's
address in it, or searches may be refused with HTTP 429.

Enter the address without `/search` (DisPatch adds it). Addresses on this computer and on your
home network are allowed. Link-local and cloud metadata addresses are refused, both when the
address is saved and again on every search, and a redirect from the server is treated as an
error, not followed. On every search DisPatch resolves the name once, checks each address,
and connects to exactly those addresses, so a name cannot pass the check and then point
somewhere else. A name that does not resolve can still be saved (the server may be off); a
search then says the server cannot be reached and uses DuckDuckGo.

## What leaves the computer

The search query goes to the chosen provider (and to DuckDuckGo when DisPatch falls back to it).
For Brave Search and Tavily, so does the key, to that provider only. Nothing else about you, the
conversation or the household is sent. With SearXNG the query goes to your own server, which in
turn asks the search engines it is set up to use.

## Is there a standard API for web search?

No. No standards body has defined a web search API, and the closest attempt, OpenSearch 1.1,
never left draft and has no JSON results. MCP standardises how a program calls a tool, not what a
search tool is called or what it returns. Two conventions exist in practice. AI chat services
offer a search tool inside their chat APIs, but those return a written answer with citations, not
a list of results a server can hand to its own bot. Dedicated search APIs all look alike (one
HTTP call, one key header, a query and a count, a list of results with a title, a link and a text
field) but each names its fields differently, so every provider needs its own small adapter. That
is why DisPatch offers a short list of providers rather than a free-form "any search API" field.

## Provider details (for developers)

The adapters are in `backend/app/livetools/search_providers.py`.

| Provider | Request | Key header | Fields read |
|---|---|---|---|
| SearXNG | `GET {address}/search?q=&format=json` (+ `categories=news`) | none | `results[].title`, `url`, `content`, `publishedDate` |
| Brave Search | `GET https://api.search.brave.com/res/v1/web/search?q=&count=` ; news `GET .../res/v1/news/search?q=&count=&freshness=pw` | `X-Subscription-Token` | web `web.results[].title`, `url`, `description`, `age`; news `results[]` (same fields) |
| Tavily | `POST https://api.tavily.com/search` `{query, max_results, search_depth: "basic", topic: "general" or "news"}` (news adds `time_range: "week"`) | `Authorization: Bearer` | `results[].title`, `url`, `content`, `published_date` |
| DeepSeek | `POST https://api.deepseek.com/v1/tools/search` `{query, count, need_content: false}` | `Authorization: Bearer` | `results[].title`, `url`, `snippet` or `summary`, `date` |

Confirmed on the providers' own documentation on 2026-12-02: the SearXNG endpoint, parameters,
the 403 for an unset format, the `formats` list and the `news` category; the Brave endpoints, the
`X-Subscription-Token` header, `count` and the `title`/`url`/`description` fields, and `freshness=pw`
on news; the Tavily endpoint, the Bearer header, the request fields, the result fields and its
error statuses (401, 429, 432, 433). **Not confirmed:** what `age` means in a Brave web result
(it is read as an optional date line), and Brave's error statuses (DisPatch treats 401 and 403 as a
key problem, 402 as an empty account and 429 as a rate limit). SearXNG's `publishedDate` is
documented on its result type page.
