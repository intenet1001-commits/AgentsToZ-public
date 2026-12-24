# A2UI v1.0 fixtures

The upstream Basic catalog and wire schemas come from a2ui-project/a2ui at
`642b3e0be42085ab958842341adfe15042a54146` under Apache License 2.0.
The catalog is `catalogs/basic/v1/catalog.json` in the upstream tree, and the
wire schemas are in `specification/v1_0/json/`. To validate agent messages,
resolve their `catalog.json` reference to the pinned Basic catalog.

`examples.json` contains the three AgentsToZ question cards checked against
these schemas. The upstream schemas serve as fixtures only.

The title example uses “화면 등록 워크룸과 재인증” so its button also meets
the Workroom catalog's restriction on credential-related prompts.
