# Village library

Loan tracking for the desk computer. Data lives in one JSON file
(`data/library.json`, or wherever `LIBRARY_DATA` points).

    node bin/library.js lend <card> <book> [date]
    node bin/library.js return <book> [date]
    node bin/library.js renew <book> [date]
    node bin/library.js overdue [date]
    node bin/library.js member <card>

Dates are optional and default to today.

Run the tests with `npm test`.
