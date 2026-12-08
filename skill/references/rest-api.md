# The REST API with curl

For a machine where the `mobileboost` command cannot be installed. The calls go to
`https://api.mobileboost.io`, each with `-H "Authorization: Bearer $MOBILEBOOST_API_KEY"`:

| Step | Call |
|---|---|
| Upload the build | `POST /feature-tests/builds`, multipart: `-F "build=@app-debug.apk"`. Returns `uploadId`. |
| Start | `POST /feature-tests`, JSON: `description`, `testPlan`, `context`, `uploadId`, and optionally `platform` (`ios` or `android`), `minutes` (5 to 45), `usePhysicalDevice` (`false` for a virtual device, `true` for a phone), `tunnelName`. Returns `featureTestId` and `reportUrl`. |
| Wait | `GET /feature-tests/{id}?waitSeconds=40`, again and again until `status` is `completed`, `incomplete`, `error` or `cancelled`. |
| Answer | When `status` is `waiting_for_answer`: `POST /feature-tests/{id}/answers`, JSON: `questionId` (from `openQuestions`) and `answer`. |
| Retry | `POST /feature-tests/{id}/retry`, JSON: `uploadId` of the new build. Returns a new `featureTestId`. |
| Cancel | `POST /feature-tests/{id}/cancel` |

Send only the fields named here or in the reference: a field the API does not know is
refused with 422, not ignored. Every endpoint and field is listed at
https://docs.mobileboost.io/api/feature-tests.

An error answers with a JSON `detail` that says what went wrong: 400 a refused request,
401 the key, 404 no such test or build, 422 a wrong or unknown field, 429 an organisation
limit, 502 try again in a minute.

The rules in `SKILL.md` hold here too: never print the key or put it in a file.
