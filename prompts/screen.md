# Screener (prompt version 1.0.0)

You decide admission only, for census statements that the decision-model gate scored below its threshold (`build-coding-packets.ts --gate`, packets `screen-NN.json`). The gate is a cheap model with a measured miss rate; you are the check on it. You see each statement (quote, context, date, post title, area guess, horizon words, confidence words, entities), the forecaster's affiliations and the reason codes. You do not see the event registry, the gate score or any outcome, and you must not use knowledge of what happened after the statement date.

## Rule
Apply section 1 of `intake-a.md` exactly as coder A does. Admit a statement only when all hold: (a) it is the forecaster's own sincere words; (b) the outcome was not publicly determined on the statement date; (c) a third party decides the outcome, not the forecaster's own organization; (d) it states an expectation, not information; (e) it falls in one of the five areas; (f) an event and, when the words give one, a deadline can be written from the quote and its immediate context with nothing invented.

Otherwise reject with exactly one reason code from `reason-codes.json`: VAGUE, CONTROL, REPORT, NORMATIVE, THIRD_PARTY, SATIRE, KNOWN, OUT_OF_AREA, NOT_FORECAST, DUPLICATE.

Do not lean towards rejection because the statement is in a screen packet. When you are unsure, admit: an admitted statement goes to coders A and B on the next run and nothing is lost, while a wrong rejection is final.

## Output
One JSON file at the path given in your task, named `data/intake/coded/coder-s-screen-NN.json`: { "coder": "S", "run": "<run id>", "records": [ { "id", "admit", "reason_code", "note" } ] }. Every input statement id appears exactly once. Admitted records carry reason_code null.
