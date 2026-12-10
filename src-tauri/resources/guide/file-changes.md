# File changes

Each card lists the files it will change. A file change can carry more or less detail, and the graph shows its level:

- **intent**: only `summary`, one sentence saying what changes. Use this when planning: it is cheap, and the user can review the plan before any code exists.
- **snippet**: `hunks` with only `after`: the new code and where it goes (`anchor`, such as a function signature, or `start_line`).
- **diff**: `hunks` with `before` and `after`. `before` must be the exact current text, so FlowPlan can place it in the file on disk and show a real diff.
- **full**: `content`, the whole new file. Use it for new files and small ones.

`change_type` is create, edit, delete or rename (with `old_path`). Add `rationale` when the reason is not obvious.

Start at intent. Raise a file to diff or full with `set_file_change` when the user asks for the code, or when the change is subtle enough that words would mislead. `update_card` merges file changes by path, so sending one file keeps the others; `remove_file_changes` drops files.

Example of a diff-level change:

```json
{
  "path": "src/upload/client.ts",
  "change_type": "edit",
  "summary": "Retry failed chunk uploads up to three times",
  "hunks": [
    {
      "anchor": "async function uploadChunk(",
      "before": "  return fetch(url, { method: \"PUT\", body });",
      "after": "  return withRetry(() => fetch(url, { method: \"PUT\", body }), { attempts: 3 });"
    }
  ]
}
```
