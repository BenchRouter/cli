# Setup packet recordings

`env.example.txt` is the env example from the real-D1 setup packet test in the server repository.
`repos.json` is the repository list from the server's real-D1 GitHub grant-sync replay.
The replay uses example repositories. The recorded responses contain no credentials.

`runtime-key-create.json` records a real-D1 runtime key creation response. The key and prefix use fixture values.

`setup-session-create.json` records a real-D1 setup session response. The key,
session ID, and repository identifiers use fixture values.


`approved.json` keeps the manifest and package metadata from the server's real-D1
retired-model approval replay for example/exampleapp. The replay uses OPENAI_BASE_URL
and openai_chat_completions. Both preview and apply return the approved baseline.
