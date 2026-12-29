# session/

The harness's session store read and written as ATIF: where a session sits in a home, each way of the conversion, and the exemplars a foreign trajectory is written from.

```text
locate.ts       where a session sits under a home, by id or alone
read.ts         a session into an ATIF document
write.ts        an ATIF document into a session the harness resumes
exemplars.ts    the records a probe session yields, identity blanked, that the writer clones
```

A real harness adds `unsupported.ts`, the fields its store has no home for, and, when the two directions share helpers, `util.ts`. A store with files of its own (a schema, a descriptor, a row codec) keeps them in a fifth folder beside this one, `store/`.
