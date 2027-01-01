# Village bus

A tiny HTTP server for the village bus timetable. No dependencies.

```
npm start            # listens on PORT, default 8080
npm test
```

The timetable is read once at start from `data/timetable.json`
(set `TIMETABLE` to use another file).

## Endpoints

| Path                 | Returns                                    |
| -------------------- | ------------------------------------------ |
| `GET /health`        | `{ "ok": true }`                           |
| `GET /stops`         | all stops                                  |
| `GET /stops/:id`     | one stop and the routes that call there    |
| `GET /routes`        | all routes                                 |
| `GET /routes/:id`    | one route with its trips                   |
| `GET /stops/:id/next` | not written yet (`?at=` is already checked) |

Errors are `{ "error": "..." }` with a matching status code.

## The data file

It is the parish clerk's export, used as it comes.

```json
{ "service": "weekday", "calls": [["square", "06:40"], ["harbour", "07:05"]] }
```

`service` is `weekday`, `saturday` or `sunday`. The last call of a trip is the
arrival. The server refuses to start on an unknown stop, a repeated stop id, a
badly written time, times that run backwards, or JSON that does not parse
(watch for a trailing comma).
