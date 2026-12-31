# session/

The harness's session store read and written as ATIF: where a session sits in a home, each way of the conversion, and the exemplars a foreign trajectory is written from.

```text
locate.ts       where a session sits under a home, by id or alone
read.ts         a session into an ATIF document
write.ts        an ATIF document into a session the harness resumes
exemplars.ts    the records a probe session yields, identity blanked, that the writer clones
file-shape.ts   a behavior: how the file spells a session, one rule per range of versions, asked by the reader with the file's stamp
```

The fields the store has no home for are the walk's, in `walk/` beside this folder; a real harness adds `util.ts` here when the two directions share helpers. A store with files of its own (a schema, a descriptor, a row codec) keeps them in a sixth folder, `store/`.
