# Card types

Pick the type by what the card produces, not by how hard it is.

- **research**: answers a question before code changes. Output is knowledge, recorded in the completion summary. Example: "Find where upload retries are configured".
- **planning**: decides between approaches or designs an interface. Output is a decision other cards rely on. Example: "Choose the retry backoff policy".
- **create**: adds new files or modules. Example: "Add a RetryQueue class".
- **edit**: changes existing code. Example: "Use RetryQueue in the uploader".
- **test**: adds or runs tests that prove earlier cards work. Example: "Cover retry limits and backoff in upload tests".

A card that creates one file and edits another is usually an **edit** card; use **create** when the new code is the point.
