# Picovale API fixtures (discovery, 2026-11-18)

These are verbatim responses from `GET https://picovale.com/api/api.cfc?method=getdata&sitekey=…&namekey=…[&from=MM/DD/YY&to=MM/DD/YY]`,
captured on 2026-11-18 between 13:19 and 13:25 UTC during the read-only discovery for
`docs/picovale-pipeline-plan.md`. The discovery used 19 calls in total (2 more re-pulls at 13:30 UTC are not saved as fixtures).

- **Redaction.** The sitekey was never written to disk. Each `*.meta.json` records the namekey,
  `from`/`to`, HTTP status, latency, size and response headers (minus `Set-Cookie`), but never the
  URL. A scan of the repo for the key (literal and URL-encoded) found 0 files.
- **Bodies are unmodified.** The XML is WDDX 1.0 exactly as served, and `bad_namekey_500.html` is IIS's
  generic error page.

| File | Request |
|---|---|
| `latest_{marsw,marssm1,marssm2}.xml` | no `from`/`to` → the last reported reading (1 row) |
| `range_2026-11-12_2026-11-18_{station}.xml` | `from=11/12/26&to=11/18/26`, which holds everything the stations have reported (first row 2026-11-12) |
| `oneday_marsw.xml` | `from=11/14/26&to=11/14/26` → 96 rows, which shows both bounds are inclusive local days |
| `fromonly_marsw.xml` | `from=10/01/26` only → **ignored**, returns the latest row |
| `toonly_marsw.xml` | `to=11/14/26` only → **ignored**, returns the latest row |
| `empty_marsw.xml` | `from=01/01/26&to=01/02/26` → HTTP 200, `rowCount='0'`, empty `<field>`s |
| `bad_namekey_500.html` | `namekey=marsxx` → HTTP 500, `text/html`, IIS "500 - Internal server error." |

The timestamps are Pacific local wall-clock time (YEAR/MONTH/DAY/HOUR/MIN, no offset). See the
plan for the evidence.
