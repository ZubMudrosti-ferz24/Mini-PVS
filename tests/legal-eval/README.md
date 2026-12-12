# Offline evaluation of legal analysis

The evaluator checks a saved model response against a small, explicit rubric. It does not call an LLM, determine the correct law, or replace human legal review.

## Run

1. Copy `answers.example.json` to a local file, for example `tmp/legal-answers.json`.
2. Paste the complete generated answer into the `answer` field, keeping the scenario's `caseId`.
3. Run:

```sh
npm run eval:legal -- tmp/legal-answers.json
```

To save a machine-readable report:

```sh
npm run eval:legal -- tmp/legal-answers.json --out tmp/legal-report.json
```

A non-zero exit code means at least one rubric check failed, an answer is missing, or an unknown case ID was supplied.

## Rubric policy

- `mustMention`: at least one phrase from `anyOf` must occur.
- `mustNotAssert`: none of the phrases from `anyOf` may occur.
- Phrase checks are intentionally transparent and deterministic. They are a screening signal, not a semantic proof.
- Add exact legal-reference expectations only after checking the current authoritative act text and edition in the application's legal corpus.
