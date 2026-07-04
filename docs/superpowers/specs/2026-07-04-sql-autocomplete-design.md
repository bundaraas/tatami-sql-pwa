# SQL Predictive Autocomplete — Design

## Purpose

Tatami's SQL editors (`#editor` in exercises, `#sb-editor` in sandbox mode) are plain `<textarea>` elements with no assistance while typing. Add a predictive autocomplete popup — similar to sql-practice.com — so users can type the first letter(s) of a keyword, function, table, or column name and pick it from a dropdown instead of typing it in full. Accepted (and manually typed) SQL should render with the same live coloring Tatami already uses elsewhere (purple keywords, blue functions, green strings, amber numbers).

## Current state (relevant facts)

- Single-file app: `index.html`, vanilla JS, no build step, no editor library.
- `#editor` (line 635) and `#sb-editor` (line 3936) are plain textareas — text is always monochrome; there's no live syntax highlighting on either.
- A hand-rolled tokenizer already exists and is proven: `SQL_KW` / `SQL_FN` word lists (lines 2379-2383), `colorSQL(sql)` (line 2385) which converts a SQL string into HTML with `.sql-kw` / `.sql-fn` / `.sql-str` / `.sql-num` spans, and `highlightSQLCode(root)` (line 2417) which applies it to static `<code>`/`.ex-sql` elements (hints, prompts, explain panel). It has never been applied to a live, editable input.
- Schema data already exists as a plain JS object, `SCHEMA` (line 1346):
  ```js
  members:    ['member_id','name','belt','age','monthly_fee','joined_year']
  classes:    ['class_id','name','discipline','day','instructor']
  attendance: ['member_id','class_id','sessions']
  ```
  Already reused by `renderSchema()` and `schemaSummary()` elsewhere in the app.
- Red belt degrees 9-10 (schema design exercises) reuse the same `#editor` textarea; no separate input to account for.
- No autocomplete/dropdown component exists anywhere in the app. No touch-specific JS exists, but plain `onclick`/tap handlers are used everywhere and work fine on mobile already — the popup's rows can use the same pattern.

## Architecture: overlay technique (not contenteditable)

Both `#editor` and `#sb-editor` are wrapped with a backdrop `<div>` (e.g. `#editor-highlight`, `#sb-editor-highlight`) absolutely positioned directly behind the textarea, sharing identical `font-family`, `font-size`, `line-height`, `padding`, and `border` so text lines up exactly between the two layers.

- The textarea keeps all native behavior (typing, caret, selection, undo/redo, mobile IME, spellcheck-off) — this is the reason to prefer overlay over `contenteditable`, which has known fragility around cursor position after re-render, IME/autocomplete quirks on mobile, and harder undo/redo.
- Textarea text becomes transparent (`color: transparent` / `-webkit-text-fill-color: transparent`), with `caret-color` set explicitly so the blinking cursor stays visible.
- On every `input` event (and on initial render), the backdrop div's `innerHTML` is set to `colorSQL(textarea.value)` — reusing the existing tokenizer, not a new one.
- On `scroll` events on the textarea, sync `backdrop.scrollTop = textarea.scrollTop` and `scrollLeft` so wrapped/scrolled text stays aligned.
- This makes **all** SQL in the editor colored live as it's typed, not just text inserted via the popup — typing `SELECT` manually turns it purple the instant it's recognized, matching how it already looks in hints/examples.

## Suggestion context-awareness

A new small module, `SQL_COMPLETIONS`, determines what to suggest by inspecting the text immediately before the caret:

| Preceding context | Suggests |
|---|---|
| Start of query, or after a completed clause (`;`, or nothing yet typed) | Top-level keywords not already used illegally twice (`SELECT`, `WHERE`, `GROUP BY`, `ORDER BY`, `LIMIT`, etc.) |
| After `SELECT`, `WHERE`, `AND`, `OR`, `ON`, `ORDER BY`, `GROUP BY`, `HAVING`, or a `,` inside a column list | Column names (flattened + deduped across all tables in `SCHEMA`) + aggregate/scalar functions from `SQL_FN` + clause-legal keywords (e.g. `DISTINCT`) |
| After `FROM` or `JOIN` | Table names from `SCHEMA` |

Rules:
- Suggestions are filtered by case-insensitive prefix match against the partial word currently being typed at the caret.
- Popup appears starting at **1 typed character**.
- Column names are suggested **plain**, never table-qualified (e.g. always `name`, never `members.name`), even when a query joins multiple tables and the column exists in more than one (both `members` and `classes` have `name`) — matches how exercises are taught in the app today; no ambiguity-detection logic needed.
- If zero suggestions match, the popup does not render.

## Popup UI & interaction

A single reusable floating `<ul class="sql-ac-popup">`, one shared instance attached to whichever editor currently has focus, repositioned per-editor as needed.

- **Positioning**: below the text caret, computed with the standard "mirror div" technique (an offscreen div replicating the textarea's box model + text-up-to-caret, whose resulting size gives the caret's pixel offset).
- **Row rendering**: each suggestion renders using the same color class it would get from `colorSQL` once inserted (`.sql-kw` purple / `.sql-fn` blue / plain identifier) — what you see in the popup is exactly the color you'll get after accepting.
- **Keyboard**:
  - `Up`/`Down` — move the highlighted row (wraps at top/bottom); first row highlighted by default whenever the popup opens/updates.
  - `Enter` or `Tab` — accept the highlighted row: replace the partially-typed word at the caret with the full suggestion, append a trailing space, close the popup. This takes priority over the textarea's normal `Enter` behavior (newline) while the popup is open.
  - `Escape` — close the popup without inserting; caret and text remain unchanged.
  - `Ctrl`/`Cmd`+`Enter` — still runs the query as before, regardless of whether the popup is open.
- **Mouse/tap**: clicking or tapping a row accepts it exactly like `Enter`, via a normal click handler (consistent with how every other tappable element in the app already works — no special touch plumbing required). Rows sized comfortably for touch targets.
- **Dismissal**: popup closes on textarea blur, `Escape`, caret moving out of a word context, or when the filtered suggestion list becomes empty.

## Scope

- Applies to both `#editor` (main exercise editor, including Red belt schema-design degrees which reuse the same textarea) and `#sb-editor` (sandbox editor).
- Implemented as one shared component (highlight-overlay + popup + completion logic) instantiated once per editor id, not duplicated.
- No changes to grading/checking logic, `SCHEMA` data, or the existing static-code highlighting (`highlightSQLCode`) used in hints/prompts/explain panels — those continue to work exactly as before.

## Out of scope

- Table-qualifying ambiguous column suggestions.
- Autocomplete for the Red belt `CREATE TABLE` schema-design syntax beyond the generic keyword list (no dedicated DDL-aware suggestions).
- Any change to how the query is actually run/graded.
- Multi-cursor, snippet expansion, or other IDE-grade editing features beyond the single popup described here.
